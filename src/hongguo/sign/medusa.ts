/**
 * x-medusa：消息构造、设备布局与线格式加密。
 * 对应 `medusa_v5.go`、`medusa_device.go`、`medusa.go`。
 *
 * 两种布局：查询里没有 `device_type` 时用模拟器的占位布局；有型号时按请求
 * 陈述的设备派生出真机布局（安装时间、存储与内存由 device_id 的 SHA-256 定）。
 * 后者才是服务端接受播放取链的前提。
 */
import type { Bytes } from "./prim";
import {
  base64Encode,
  concat,
  le32,
  md5,
  protoBytes,
  protoEmpty,
  protoFloat,
  protoSInt,
  protoString,
  readLe32,
  sha256,
  float32 as f32,
  queryValue,
  randomBytes,
  utf8,
} from "./prim";
import { sm3 } from "./sm3";
import { f13V5 } from "./f13";
import { encryptPlaybackV5 } from "./aes";
import {
  APP_ID,
  MEDUSA_DEVICE_FLAGS,
  MEDUSA_DEVICE_STATUS,
  MEDUSA_EMULATOR_FLAGS,
  MEDUSA_INSTALL_ANCHOR,
  MEDUSA_V5_ENV_VERSION,
  MEDUSA_V5_PACKED_HEAD,
  MEDUSA_V5_SDK_CODE,
  MEDUSA_V5_SDK_VERSION,
  MEDUSA_V5_VERSION,
  NOT_SET,
  NO_PERM,
  NO_PERM_INT,
  PLAYBACK_V5_LICENSE,
  PLAYBACK_V5_MAGIC,
  PLAYBACK_V5_SIGN_KEY,
  UNSET_INT,
} from "./const";

/** SDK 每次请求抽的三个 rand() 值。 */
export interface MedusaRandom {
  message: number;
  key: number;
  packed: number;
}

/** 请求自带的熵；测试与回放用它固定签名输出。 */
export interface Entropy {
  envLaunch: number;
  envPid: number;
  nowSecs: number;
  messageRandom: number;
  random: number;
  packedRandom: number;
  gorgonRandom: number;
  heliosRandom: number;
}

/** 请求声明的手机；字段只来自请求本身与 device_id 的派生。 */
export interface MedusaDevice {
  appVersion: string;
  model: string;
  brand: string;
  osVersion: string;
  installMillis: number;
  storageGB: number;
  storageFreeGB: number;
  memoryGB: number;
  memoryFreeGB: number;
}

/** 进程环境：一次进程内保持不变。 */
export interface MedusaEnv {
  pid: number;
  ppid: number;
  launchMillis: number;
  clock18: number;
  clock19: number;
  clock20: number;
  channel: string;
  unH: number;
  fkd: number;
  pd: number;
  sts: number;
  lp: string;
  fl: string;
  status: number;
  device: MedusaDevice | null;
}

/** 模拟器布局的进程环境；status 用真机的 369（377 会被播放接口回空体）。 */
export function defaultMedusaEnv(launchMillis: number): MedusaEnv {
  return {
    pid: 4321,
    ppid: 1234,
    launchMillis,
    clock18: 766353820,
    clock19: 16,
    clock20: -1072050540,
    channel: "xiaomi_8662_64",
    unH: 2398682137,
    fkd: 1963693275,
    pd: 1442983616,
    sts: 27,
    lp: "2|520830913092|521433182354|2078052786776|1081701896",
    fl: "0|0|2523408538|2586339478|997724116|0|0|0|0|606600138",
    status: MEDUSA_DEVICE_STATUS,
    device: null,
  };
}

const STORAGE_GB = [106.83, 108.57, 229.36, 233.91, 487.62];
const MEMORY_GB = [5.37, 7.42, 11.18, 15.07];

/** 进程环境的 pid / ppid / 启动时间，由随机字节与当前时间决定。 */
export function drawMedusaEnvValues(
  r0: number,
  r1: number,
  nowMillis: number,
): { pid: number; ppid: number; launchMillis: number } {
  return {
    pid: 3000 + (r0 % 25000),
    ppid: 500 + (r1 % 700),
    launchMillis: nowMillis,
  };
}

/** 从查询读设备；没有 `device_type` 时保持模拟器布局（返回 null）。 */
export function medusaDeviceOf(
  query: string,
  deviceId: string,
): MedusaDevice | null {
  const model = queryValue(query, "device_type");
  if (model === "") return null;
  const hash = sha256(utf8("medusa-device\u0000" + deviceId));
  const pick = (i: number, n: number) => readLe32(hash, i * 4) % n;
  const day = 24 * 60 * 60 * 1000;

  const storage = f32(
    f32(STORAGE_GB[pick(0, 5)]) + f32(f32(pick(1, 400)) / 1000),
  );
  const memory = f32(f32(MEMORY_GB[pick(2, 4)]) + f32(f32(pick(3, 90)) / 1000));
  return {
    appVersion: queryValue(query, "version_name"),
    model,
    brand: queryValue(query, "device_brand"),
    osVersion: queryValue(query, "os_version"),
    installMillis: MEDUSA_INSTALL_ANCHOR - day - pick(4, 20 * day),
    storageGB: storage,
    storageFreeGB: f32(
      storage * f32(f32(0.25) + f32(f32(pick(5, 500)) / 1000)),
    ),
    memoryGB: memory,
    memoryFreeGB: f32(f32(0.35) + f32(f32(pick(6, 900)) / 1000)),
  };
}

/** 消息字段 10：真机 04 05，模拟器 08 00。 */
export function medusaFlags(env: MedusaEnv): Bytes {
  return env.device ? MEDUSA_DEVICE_FLAGS : MEDUSA_EMULATOR_FLAGS;
}

/** `xmxor`：按 32 位 key 窗口做字节置换与链式混洗。 */
export function xmxor(data: Bytes, key: Bytes): Bytes {
  const n = data.length;
  const encoded = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28;
    const d0 = key[at];
    const d1 = key[at + 1];
    let d2 = ((((data[i] << 4) | (data[i] >>> 4)) & 0xff) + d0) & 0xff;
    d2 = ((~d2 & 0xff) ^ d1) & 0xff;
    d2 = ((d2 << 3) | (d2 >>> 5)) & 0xff;
    d2 = (d2 + d1) & 0xff;
    d2 ^= d0;
    encoded[n - i - 1] = ~d2 & 0xff;
  }
  const last = encoded[n - 1] ^ encoded[n - 2];
  const first = encoded[0];
  encoded[0] = ((~last & 0xff) + first) & 0xff;
  encoded[1] =
    (((encoded[0] ^ encoded[n - 1] ^ 254) & 0xff) + encoded[1]) & 0xff;
  const shifted = ((encoded[1] << 3) | (encoded[1] >>> 5)) & 0xff;
  const fix2 = ((last - first) ^ (shifted ^ 2)) & 0xff;
  encoded[2] = (encoded[2] + fix2) & 0xff;
  for (let i = 0; i < n - 4; i++) {
    const sh = ((encoded[i + 2] << 3) | (encoded[i + 2] >>> 5)) & 0xff;
    const temp = sh ^ encoded[i + 1] ^ ((i + 3) & 0xff);
    encoded[i + 3] = ((~temp & 0xff) + encoded[i + 3]) & 0xff;
  }
  encoded[n - 1] ^= encoded[n - 2];
  let sum = 0;
  for (let i = 1; i < n; i++) sum += encoded[i];
  encoded[0] = (((encoded[0] ^ encoded[1]) & 0xff) + (sum & 0xff)) & 0xff;
  return encoded;
}

/** SM3(signKey || le32(random) || signKey) 与 4 字节种子。 */
export function keyHash(
  signKey: Bytes,
  random: number,
): { hash: Bytes; seed: Bytes } {
  const buf = concat(signKey, le32(random), signKey);
  const hash = sm3(buf);
  const d1 = (random >>> 16) & 255;
  let d2 = ((d1 << 11) | (random >>> 24)) >>> 0;
  d2 = (d2 ^ (d1 >>> 5)) >>> 0;
  d2 = (d2 ^ d1) >>> 0;
  d2 = ~d2 >>> 0;
  return { hash, seed: le32(d2) };
}

/** x-medusa 消息的输入：查询 SM3、body MD5、字段 13 摘要与时间戳。 */
export interface MedusaV5Input {
  querySM3: Bytes;
  bodyMD5: Bytes;
  digest: Bytes;
  ts: number;
}

/**
 * 把请求哈希成签名输入；变体不受支持时 `supported` 为 false，签名器据此把
 * `_rticket` 往后挪再试。
 */
export function newMedusaV5Input(
  query: string,
  body: Bytes | undefined,
  ts: number,
): { input: MedusaV5Input; supported: boolean } {
  const querySM3 = sm3(utf8(query));
  const bodyMD5 = body ? md5(body) : new Uint8Array(16);
  const { digest, supported } = f13V5(querySM3, bodyMD5, ts);
  return { input: { querySM3, bodyMD5, digest, ts }, supported };
}

/** 熵 → SDK 的三个 rand() 值（31 位）。 */
export function medusaRandomOf(entropy: Entropy): MedusaRandom {
  return {
    message: entropy.messageRandom & 0x7fffffff,
    key: entropy.random & 0x7fffffff,
    packed: entropy.packedRandom & 0x7fffffff,
  };
}

let processCounter: number | null = null;

/** 消息字段 15 的第一个计数器：真机上每签一次加一。 */
export function nextMedusaCount(): number {
  if (processCounter === null) {
    processCounter = 20 + (randomBytes(1)[0] % 100);
  }
  processCounter += 1;
  return processCounter;
}

/** 测试用：把进程计数器归零，让下一签名重新抽样。 */
export function resetMedusaCount(): void {
  processCounter = null;
}

/** 组装并加密 x-medusa。`count` 是真机布局时字段 15 的计数器。 */
export function assembleMedusaV5(
  input: MedusaV5Input,
  deviceId: string,
  env: MedusaEnv,
  rnd: MedusaRandom,
  count: number,
): string {
  return sealMedusaV5(
    medusaV5Message(input, deviceId, env, rnd, count),
    input,
    rnd,
    medusaFlags(env),
  );
}

/** 未加密的消息字节。 */
export function medusaV5Message(
  input: MedusaV5Input,
  deviceId: string,
  env: MedusaEnv,
  rnd: MedusaRandom,
  count: number,
): Bytes {
  const ts = input.ts;
  const unset = 694367;
  let counters = concat(
    protoSInt(1, unset),
    protoSInt(2, unset),
    protoSInt(3, unset),
    protoSInt(5, unset),
  );
  let appVersion = new Uint8Array(0);
  if (env.device) {
    counters = concat(
      protoSInt(1, count),
      protoSInt(2, 5),
      protoSInt(3, unset),
      protoSInt(5, unset),
    );
    appVersion = protoString(7, env.device.appVersion);
  }
  return concat(
    protoBytes(1, PLAYBACK_V5_MAGIC),
    protoSInt(2, MEDUSA_V5_VERSION),
    protoSInt(3, rnd.message),
    protoString(4, APP_ID),
    protoString(5, deviceId),
    protoString(6, PLAYBACK_V5_LICENSE),
    appVersion,
    protoString(8, MEDUSA_V5_SDK_VERSION),
    protoSInt(9, MEDUSA_V5_SDK_CODE),
    protoBytes(10, medusaFlags(env)),
    protoSInt(12, ts),
    protoBytes(13, input.digest),
    protoBytes(14, input.querySM3.slice(0, 6)),
    protoBytes(15, counters),
    protoSInt(17, ts),
    protoString(20, "none"),
    protoSInt(21, env.status),
    protoBytes(23, medusaV5Env(ts, deviceId, env, rnd)),
    protoString(24, medusaV5Json(env)),
  );
}

/** 环境字段：字段 12 是设备块。 */
export function medusaV5Env(
  ts: number,
  deviceId: string,
  env: MedusaEnv,
  rnd: MedusaRandom,
): Bytes {
  if (env.device) {
    let uptime = ts - Math.trunc(env.launchMillis / 1000);
    if (uptime < 1) uptime = 1;
    const version =
      env.device.appVersion === "" ? NOT_SET : env.device.appVersion;
    return concat(
      protoSInt(1, uptime),
      protoString(6, MEDUSA_V5_ENV_VERSION),
      protoSInt(7, env.pid),
      protoString(8, env.channel),
      protoBytes(
        12,
        medusaV5DeviceBlock(deviceId, env, ts * 1000 + (rnd.message % 1000)),
      ),
      protoEmpty(13),
      protoString(14, version),
      protoSInt(15, env.ppid),
      protoSInt(18, ts + env.clock18),
      protoSInt(19, ts + env.clock19),
      protoSInt(20, ts + env.clock20),
    );
  }
  return concat(
    protoString(6, MEDUSA_V5_ENV_VERSION),
    protoSInt(7, env.pid),
    protoString(8, env.channel),
    protoBytes(12, medusaV5Device(deviceId, env)),
    protoEmpty(13),
    protoString(14, NOT_SET),
    protoSInt(15, env.ppid),
    protoSInt(18, ts + env.clock18),
    protoSInt(19, ts + env.clock19),
    protoSInt(20, ts + env.clock20),
  );
}

/** 真机布局的环境字段 12。 */
export function medusaV5DeviceBlock(
  deviceId: string,
  env: MedusaEnv,
  nowMillis: number,
): Bytes {
  const d = env.device!;
  const str = (tag: number, value: string) =>
    protoString(tag, value === "" ? NOT_SET : value);
  return concat(
    protoSInt(1, 1),
    protoString(3, APP_ID),
    protoString(4, deviceId),
    protoString(5, NOT_SET),
    protoString(6, NO_PERM),
    protoSInt(7, NO_PERM_INT),
    protoSInt(8, NO_PERM_INT),
    protoSInt(9, 2),
    protoSInt(10, NO_PERM_INT),
    protoString(11, NOT_SET),
    protoString(12, "Asia/Shanghai,8"),
    protoString(13, "zh_CN"),
    protoSInt(14, 8),
    protoFloat(16, d.storageGB),
    protoFloat(17, d.storageFreeGB),
    protoFloat(18, d.memoryGB),
    protoFloat(19, d.memoryFreeGB),
    protoFloat(20, d.storageGB * 2),
    protoFloat(21, d.storageFreeGB * 2),
    str(22, d.osVersion),
    protoSInt(23, 60),
    protoSInt(24, 10),
    protoSInt(25, d.installMillis),
    protoSInt(26, env.launchMillis + 540),
    protoSInt(27, d.installMillis),
    protoSInt(28, nowMillis),
    protoSInt(29, 1),
    str(30, d.model),
    str(31, d.brand),
    protoString(32, NOT_SET),
    protoString(33, NOT_SET),
    protoString(34, NOT_SET),
    str(35, d.brand),
    protoString(36, NOT_SET),
    protoSInt(38, 3),
    protoSInt(40, env.launchMillis),
  );
}

/** 模拟器布局的环境字段 12：SDK 取不到的字段带占位符。 */
export function medusaV5Device(deviceId: string, env: MedusaEnv): Bytes {
  let out: Bytes = concat(
    protoSInt(1, 1),
    protoString(3, APP_ID),
    protoString(4, deviceId),
  );
  for (let tag = 5; tag <= 40; tag++) {
    if (
      tag === 5 ||
      tag === 6 ||
      (tag >= 11 && tag <= 13) ||
      tag === 15 ||
      tag === 22 ||
      (tag >= 30 && tag <= 37)
    ) {
      out = concat(out, protoString(tag, NOT_SET));
    } else if (
      (tag >= 7 && tag <= 10) ||
      tag === 14 ||
      (tag >= 23 && tag <= 25) ||
      tag === 27 ||
      tag === 29 ||
      tag === 38
    ) {
      out = concat(out, protoSInt(tag, UNSET_INT));
    } else if (tag >= 16 && tag <= 21) {
      out = concat(out, protoFloat(tag, UNSET_INT));
    } else if (tag === 26 || tag === 28 || tag === 40) {
      out = concat(out, protoSInt(tag, env.launchMillis));
    }
  }
  return out;
}

/** 消息字段 24 的 JSON blob。 */
export function medusaV5Json(env: MedusaEnv): string {
  return (
    '{"cmr":16777216,"cmr2":16777216,' +
    `"un_h":${env.unH},"vpn":0,"sts":${env.sts},"kd":0,` +
    `"fkd":${env.fkd},"pd":${env.pd},` +
    `"lp":${JSON.stringify(env.lp)},"fl":${JSON.stringify(env.fl)},` +
    '"dyn":"","do":0,"tk":true}'
  );
}

/** 加密成 x-medusa 的线格式。 */
export function sealMedusaV5(
  message: Bytes,
  input: MedusaV5Input,
  rnd: MedusaRandom,
  flags: Bytes,
): string {
  const ts = input.ts;
  const { hash, seed } = keyHash(PLAYBACK_V5_SIGN_KEY, rnd.key);
  let transformed = concat(flags, xmxor(message, hash));
  transformed = transformed.slice().reverse();
  for (let i = 0; i < transformed.length; i++) {
    transformed[i] ^= seed[~i & 3];
  }
  const check =
    (0x18000001 |
      ((input.querySM3[0] & 63) << 14) |
      ((input.digest[0] & 63) << 8)) >>>
    0;
  const packed = concat(
    new Uint8Array([MEDUSA_V5_PACKED_HEAD]),
    le32(rnd.packed),
    le32(check),
    transformed,
    new Uint8Array([(rnd.key >>> 16) & 0xff, (rnd.key >>> 24) & 0xff]),
  );
  const key = md5(PLAYBACK_V5_SIGN_KEY.slice(0, 16));
  const iv = md5(PLAYBACK_V5_SIGN_KEY.slice(16));
  const encrypted = encryptPlaybackV5(packed, key, iv, ts);
  const prefix = concat(le32(MEDUSA_V5_VERSION), PLAYBACK_V5_MAGIC);
  for (let i = 0; i < prefix.length; i++) {
    prefix[i] ^= (ts >>> ((i & 3) * 8)) & 0xff;
  }
  return base64Encode(
    concat(
      prefix,
      new Uint8Array([rnd.key & 0xff, (rnd.key >>> 8) & 0xff, 0, 1]),
      encrypted,
    ),
  );
}
