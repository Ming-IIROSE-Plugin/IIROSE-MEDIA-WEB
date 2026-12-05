/**
 * 播放路径的签名，对应 `playback.go` 与 `playback_v5.go`。
 *
 * 两条路径：
 *   - `signPlaybackPost`：老的 video_model 取链。x-argus 是真信封（Simon 64/128
 *     + 掩码帧 + AES-128-CBC），x-ladon 是真签名，并且不再带 x-medusa——服务端
 *     两者同时出现时回空体（2026-11-10 观测）。
 *   - `signPlaybackV5`：v04.10.03 SDK 的播放签名。查询串不加 ts，只在
 *     `_rticket` 原位挪动；只产出 x-khronos / x-helios / x-medusa / x-ss-stub。
 */
import type { Bytes, Pair } from "./prim";
import {
  base64Encode,
  concat,
  hexUpper,
  md5,
  pkcs7,
  queryValue,
  randomBytes,
  readLe32,
  readLe64,
  rol64,
  ror64,
  utf8,
  varint,
  writeLe64,
  protoKey,
} from "./prim";
import { sm3 } from "./sm3";
import {
  assembleMedusaV5,
  medusaRandomOf,
  newMedusaV5Input,
  nextMedusaCount,
} from "./medusa";
import { heliosV5 } from "./helios";
import { ladonHeader } from "./ladon";
import { aes128CbcEncrypt } from "./aes";
import {
  ARGUS_AES_IV,
  ARGUS_AES_KEY,
  ARGUS_MASK,
  ARGUS_SIGN_KEY,
  ARGUS_TAIL,
  PLAYBACK_LICENSE_ID,
} from "./const";
import {
  drawEntropy,
  encodeQuery,
  requestMedusaEnv,
  signRequest,
  type SignOptions,
  type SignedRequest,
} from "./request";

const MASK64 = (1n << 64n) - 1n;

/** Argus bean 用的普通 varint（不做 zig-zag），空字段也照写。 */
function pbVarint(tag: number, value: number): Bytes {
  return concat(protoKey(tag, 0), varint(value));
}

function pbBytes(tag: number, body: Bytes): Bytes {
  return concat(protoKey(tag, 2), varint(body.length), body);
}

function pbString(tag: number, value: string): Bytes {
  return pbBytes(tag, utf8(value));
}

/** 取查询里的 aid，缺省用播放器自己的 1967。 */
export function playbackAid(query: string): string {
  const aid = queryValue(query, "aid");
  return aid === "" ? "1967" : aid;
}

/** `simonKeySchedule`：32 字节 sign key 扩成 72 个轮密钥。 */
export function simonKeySchedule(): bigint[] {
  const k: bigint[] = [];
  for (let i = 0; i < 4; i++) k.push(readLe64(ARGUS_SIGN_KEY, i * 8));
  const z = 0x3dc94c3a046d678bn;
  for (let i = 4; i < 72; i++) {
    let x = ror64(k[i - 1], 3) ^ k[i - 3];
    x ^= ror64(x, 1);
    const bit = (z >> BigInt((i - 4) % 62)) & 1n;
    k.push((~k[i - 4] & MASK64) ^ x ^ bit ^ 3n);
  }
  return k;
}

/** `simonEncrypt`：每个 16 字节块用 Simon 64/128 原地加密。 */
export function simonEncrypt(plain: Bytes): void {
  const keys = simonKeySchedule();
  for (let at = 0; at < plain.length; at += 16) {
    let a = readLe64(plain, at);
    let b = readLe64(plain, at + 8);
    for (const rk of keys) {
      const next = b;
      b = a ^ ((rol64(b, 1) & rol64(b, 8)) ^ rol64(b, 2) ^ rk);
      a = next;
    }
    plain.set(writeLe64(a), at);
    plain.set(writeLe64(b), at + 8);
  }
}

/** `argusHeader`：把 bean 封成 Argus 551 信封。 */
export function argusHeader(
  query: string,
  bodyMD5: Bytes,
  ts: number,
  nonce: number,
  aid: string,
  deviceId: string,
  installId: string,
): string {
  const bodyHash = sm3(bodyMD5);
  const queryHash = sm3(query === "" ? new Uint8Array(16) : utf8(query));

  const counters = concat(
    pbVarint(1, 1),
    pbVarint(2, 1),
    pbVarint(3, 1),
    pbVarint(7, 0xc792eccc),
  );
  const device = concat(
    pbString(1, "NX551J"),
    pbVarint(2, 8196),
    pbVarint(4, 0x80e0d800),
  );
  const bean = concat(
    pbVarint(1, 1077940818),
    pbVarint(2, 2),
    pbVarint(3, nonce),
    pbString(4, aid),
    pbString(5, deviceId),
    pbString(6, PLAYBACK_LICENSE_ID),
    pbString(7, queryValue(query, "version_name")),
    pbString(8, "v04.04.05-ov-android"),
    pbVarint(9, 134744640),
    pbBytes(10, new Uint8Array(8)),
    pbVarint(11, 0),
    pbVarint(12, (ts << 1) >>> 0),
    pbBytes(13, bodyHash.slice(0, 6)),
    pbBytes(14, queryHash.slice(0, 6)),
    pbBytes(15, counters),
    pbString(16, installId),
    pbString(20, "none"),
    pbVarint(21, 738),
    pbBytes(23, device),
    pbVarint(25, 2),
  );

  const plain = pkcs7(bean);
  simonEncrypt(plain);

  let frame = concat(ARGUS_MASK, plain, ARGUS_TAIL);
  for (let i = ARGUS_MASK.length; i < frame.length; i++) {
    frame[i] ^= ARGUS_MASK[i % ARGUS_MASK.length];
  }
  frame = frame.slice().reverse();
  frame = pkcs7(concat(frame, new Uint8Array([0x61, 0x6f])));
  const encrypted = aes128CbcEncrypt(ARGUS_AES_KEY, ARGUS_AES_IV, frame);
  return base64Encode(concat(new Uint8Array([0xf2, 0x81]), encrypted));
}

function randomUint32(): number {
  return readLe32(randomBytes(4), 0);
}

/** `SignPlaybackPOST`：真 x-argus + x-ladon，不带 x-medusa。 */
export function signPlaybackPost(
  path: string,
  pairs: readonly Pair[],
  nowMillis: number,
  deviceId: string,
  versionName: string,
  body: Bytes | undefined,
  options: SignOptions = {},
): SignedRequest {
  // 空的 body 视为没有 body：Go 的播放取链用 len(body) > 0 决定要不要算 MD5。
  const present = body !== undefined && body.length > 0 ? body : undefined;
  const { query, headers } = signRequest(
    path,
    pairs,
    nowMillis,
    deviceId,
    versionName,
    present,
    options,
  );
  // signRequest 可能为了让字段 13 落地而把时间戳挪了几毫秒，回读实际值。
  const ts = Number(headers["x-khronos"]);
  const bodyMD5 = present ? md5(present) : new Uint8Array(16);
  const aid = playbackAid(query);
  const nonces = options.nonces ?? [randomUint32(), randomUint32()];
  headers["x-argus"] = argusHeader(
    query,
    bodyMD5,
    ts,
    nonces[0],
    aid,
    queryValue(query, "device_id"),
    queryValue(query, "iid"),
  );
  headers["x-ladon"] = ladonHeader(ts, nonces[1], aid);
  delete headers["x-medusa"];
  return { query, headers };
}

/**
 * `PlaybackV5Signer.Sign`：查询串不加 ts，`_rticket` 原位填值（保持客户端参数
 * 顺序），返回 x-khronos / x-helios / x-medusa 与 body 相关的两个头。
 */
export function signPlaybackV5(
  pairs: readonly Pair[],
  nowMillis: number,
  body: Bytes | undefined,
  options: SignOptions = {},
): SignedRequest {
  const ts = Math.floor(nowMillis / 1000) >>> 0;
  const present = body !== undefined && body.length > 0 ? body : undefined;
  const bodyMD5 = present ? md5(present) : new Uint8Array(16);
  const withTicket: Pair[] = [...pairs];
  let slot = withTicket.findIndex(([key]) => key === "_rticket");
  if (slot < 0) {
    withTicket.push(["_rticket", ""]);
    slot = withTicket.length - 1;
  }
  const attempts = options.ticketAttempts ?? 1024;
  for (let offset = 0; offset < attempts; offset++) {
    const copy: Pair[] = withTicket.map((pair) => [pair[0], pair[1]] as Pair);
    copy[slot] = ["_rticket", String(nowMillis + offset)];
    const query = encodeQuery(copy);
    const parsed = newMedusaV5Input(query, present, ts);
    if (!parsed.supported) continue;

    const entropy = options.entropy ?? drawEntropy(nowMillis);
    const deviceId = queryValue(query, "device_id");
    const env = requestMedusaEnv(query, deviceId, options, nowMillis);
    const count = env.device ? (options.medusaCount ?? nextMedusaCount()) : 0;
    const headers: Record<string, string> = {
      "x-helios": heliosV5(ts, entropy.heliosRandom),
      "x-khronos": String(ts),
      "x-medusa": assembleMedusaV5(
        parsed.input,
        deviceId,
        env,
        medusaRandomOf(entropy),
        count,
      ),
    };
    if (present) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      headers["x-ss-stub"] = hexUpper(bodyMD5);
    }
    return { query, headers };
  }
  throw new Error("hongguo sign: playback V5 signing branch unavailable");
}
