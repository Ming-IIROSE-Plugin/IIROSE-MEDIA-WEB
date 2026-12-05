/**
 * 请求签名入口，对应 `request.go`。
 *
 * 查询串按调用方给的顺序编码，末尾追加 `ts` 与 `_rticket`。字段 13 的变体由
 * 请求摘要决定，本包只实现其中两个，所以 `_rticket` 会按 Go 的规则逐毫秒后挪，
 * 直到落在一个实现的变体上；256 次仍找不到就抛错（Go 会静默带一个无效摘要）。
 */
import type { Bytes, Pair } from "./prim";
import {
  base64Encode,
  be32,
  hexUpper,
  le32,
  md5,
  randomBytes,
  readLe32,
} from "./prim";
import type { Entropy, MedusaEnv, MedusaV5Input } from "./medusa";
import {
  assembleMedusaV5,
  defaultMedusaEnv,
  drawMedusaEnvValues,
  medusaDeviceOf,
  medusaFlags,
  medusaRandomOf,
  newMedusaV5Input,
  nextMedusaCount,
} from "./medusa";
import { xGorgonFlags } from "./gorgon";
import { heliosV5 } from "./helios";

/** 一次签名里可以钉死的输入；生产调用不需要传。 */
export interface SignOptions {
  /** 固定随机熵（回放与向量测试）。 */
  entropy?: Entropy;
  /** 固定进程环境（向量测试）。 */
  env?: MedusaEnv;
  /** 固定字段 15 的计数器（向量测试）。 */
  medusaCount?: number;
  /** 固定 x-argus / x-ladon 的 nonce，按调用顺序取（向量测试）。 */
  nonces?: number[];
  /** 固定 `_rticket` 试探上限（只测试用）。 */
  ticketAttempts?: number;
}

export interface SignedRequest {
  query: string;
  headers: Record<string, string>;
}

/** 缺省熵：16 个随机字节按 `drawEntropy` 的槽位切开。 */
export function drawEntropy(nowMillis: number): Entropy {
  const buf = randomBytes(16);
  const n = BigInt(readLe32(buf, 0)) | (BigInt(readLe32(buf, 4)) << 32n);
  return {
    envLaunch: 100 + Number(n % 21n),
    envPid: 10001 + (((buf[8] | (buf[9] << 8)) >>> 0) % 2000),
    nowSecs: Math.floor(nowMillis / 1000),
    messageRandom: readLe32(buf, 0),
    random: readLe32(buf, 4),
    packedRandom: readLe32(buf, 8),
    gorgonRandom: buf[12] | (buf[13] << 8),
    heliosRandom: readLe32(buf, 12),
  };
}

/** 参数按给定顺序编码，用与 Go 相同的未保留字符集。 */
export function encodeQuery(pairs: readonly Pair[]): string {
  return pairs
    .map(([key, value]) => `${encodeComponent(key)}=${encodeComponent(value)}`)
    .join("&");
}

export function encodeComponent(value: string): string {
  return encodeURIComponent(value);
}

let processEnvCache: MedusaEnv | null = null;

/** 一个进程只报一次进程环境；PID / PPID 用随机字节模拟 zygote 分叉。 */
export function processMedusaEnv(nowMillis: number): MedusaEnv {
  if (processEnvCache) return processEnvCache;
  const env = defaultMedusaEnv(nowMillis);
  const r = randomBytes(8);
  const values = drawMedusaEnvValues(readLe32(r, 0), readLe32(r, 4), nowMillis);
  env.launchMillis = values.launchMillis;
  env.pid = values.pid;
  env.ppid = values.ppid;
  processEnvCache = env;
  return env;
}

/** 测试用：清掉缓存，让下一签名重新建进程环境。 */
export function resetProcessMedusaEnv(): void {
  processEnvCache = null;
}

/** 进程环境按签名查询描述的设备换成真机布局。 */
export function requestMedusaEnv(
  query: string,
  deviceId: string,
  options: SignOptions,
  nowMillis: number,
): MedusaEnv {
  const base = options.env ?? processMedusaEnv(nowMillis);
  return { ...base, device: medusaDeviceOf(query, deviceId) };
}

const PUBLIC_HEADERS = {
  Accept: "application/json; charset=utf-8,application/x-protobuf",
  "x-xs-from-web": "0",
  "x-tt-request-tag": "t=0;n=0",
  "sdk-version": "2",
  "passport-sdk-version": "50561",
  "x-vc-bdturing-sdk-version": "3.7.2.cn",
};

/** GET：查询串与全部签名头（参考实现固定用搜索路径）。 */
export function signGet(
  pairs: readonly Pair[],
  nowMillis: number,
  deviceId: string,
  versionName: string,
  options: SignOptions = {},
): SignedRequest {
  return signRequest(
    "/reading/bookapi/search/tab/v",
    pairs,
    nowMillis,
    deviceId,
    versionName,
    undefined,
    options,
  );
}

/** POST：body 必须原样发送，签名覆盖的就是这些字节。 */
export function signPost(
  path: string,
  pairs: readonly Pair[],
  nowMillis: number,
  deviceId: string,
  versionName: string,
  body: Bytes | undefined,
  options: SignOptions = {},
): SignedRequest {
  return signRequest(
    path,
    pairs,
    nowMillis,
    deviceId,
    versionName,
    body,
    options,
  );
}

export function signRequest(
  path: string,
  pairs: readonly Pair[],
  nowMillis: number,
  deviceId: string,
  versionName: string,
  body: Bytes | undefined,
  options: SignOptions = {},
): SignedRequest {
  void path;
  void versionName; // 版本号只出现在查询串里，签名不额外使用
  const entropy = options.entropy ?? drawEntropy(nowMillis);
  const attempts = options.ticketAttempts ?? 256;
  let query = "";
  let ticket = 0;
  let khronos = 0;
  let input: MedusaV5Input | null = null;

  for (let offset = 0; offset < attempts; offset++) {
    ticket = nowMillis + offset;
    khronos = Math.trunc(ticket / 1000) >>> 0;
    const withTicket: Pair[] = [
      ...pairs,
      ["ts", String(khronos)],
      ["_rticket", String(ticket)],
    ];
    query = encodeQuery(withTicket);
    const parsed = newMedusaV5Input(query, body, khronos);
    if (parsed.supported) {
      input = parsed.input;
      break;
    }
  }
  if (!input) {
    throw new Error(
      `hongguo sign: no supported field-13 variant within ${attempts} tickets`,
    );
  }

  const env = requestMedusaEnv(query, deviceId, options, nowMillis);
  const count = env.device ? (options.medusaCount ?? nextMedusaCount()) : 0;
  const headers: Record<string, string> = {
    ...PUBLIC_HEADERS,
    "x-ss-req-ticket": String(ticket),
    "x-khronos": String(khronos),
    "x-ladon": base64Encode(be32(khronos)),
    "x-argus": base64Encode(le32(khronos)),
    "x-gorgon": xGorgonFlags(
      query,
      body,
      khronos,
      entropy.gorgonRandom,
      medusaFlags(env),
    ),
    "x-helios": heliosV5(khronos, entropy.heliosRandom),
    "x-medusa": assembleMedusaV5(
      input,
      deviceId,
      env,
      medusaRandomOf(entropy),
      count,
    ),
    "x-tt-dt": "",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json; charset=UTF-8";
    headers["x-ss-stub"] = hexUpper(md5(body));
  }
  return { query, headers };
}
