/**
 * 位运算、哈希与 protobuf 编码基元。
 *
 * 与 `internal/protocol/sign/prim.go`、`proto.go` 一一对应：Go 侧是无符号
 * 32/64 位整型，这里一律用 `>>> 0` 或 BigInt 来复现同样的回绕。散列用纯 TS
 * 实现——浏览器 WebCrypto 不提供 MD5，SM3 也没有原生实现，而我们要求输出与
 * Go 参考实现逐字节一致。
 */

export type Bytes = Uint8Array;
/** protobuf 字段与查询参数都用「名字 + 值」的二元组，顺序即编码顺序。 */
export type Pair = readonly [string, string];

const MASK64 = (1n << 64n) - 1n;

export function u32(value: number): number {
  return value >>> 0;
}

export function rol32(value: number, count: number): number {
  const n = count & 31;
  if (n === 0) return value >>> 0;
  return ((value << n) | (value >>> (32 - n))) >>> 0;
}

export function ror32(value: number, count: number): number {
  const n = count & 31;
  if (n === 0) return value >>> 0;
  return ((value >>> n) | (value << (32 - n))) >>> 0;
}

export function rol64(value: bigint, count: number): bigint {
  const n = BigInt(count & 63);
  if (n === 0n) return value & MASK64;
  return ((value << n) | (value >> (64n - n))) & MASK64;
}

export function ror64(value: bigint, count: number): bigint {
  const n = BigInt(count & 63);
  if (n === 0n) return value & MASK64;
  return ((value >> n) | (value << (64n - n))) & MASK64;
}

export function reverseBits(value: number): number {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    result = ((result << 1) | ((value >>> i) & 1)) & 0xff;
  }
  return result;
}

/** Go 的 `uint64((value << 1) ^ (value >> 63))`：负数映射成 `-2v-1`。 */
export function zigzag(value: number): number {
  return value < 0 ? -value * 2 - 1 : value * 2;
}

export function le32(value: number): Bytes {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = (value >>> (i * 8)) & 0xff;
  return out;
}

export function be32(value: number): Bytes {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = (value >>> ((3 - i) * 8)) & 0xff;
  return out;
}

export function readLe32(data: Bytes, at: number): number {
  return (
    (data[at] |
      (data[at + 1] << 8) |
      (data[at + 2] << 16) |
      (data[at + 3] << 24)) >>>
    0
  );
}

export function readBe32(data: Bytes, at: number): number {
  return (
    ((data[at] << 24) |
      (data[at + 1] << 16) |
      (data[at + 2] << 8) |
      data[at + 3]) >>>
    0
  );
}

export function readLe64(data: Bytes, at: number): bigint {
  return BigInt(readLe32(data, at)) | (BigInt(readLe32(data, at + 4)) << 32n);
}

/** float32 位模式，供 protobuf 的 fixed32 字段使用。 */
const floatBuf = new Float32Array(1);
const floatBits = new Uint32Array(floatBuf.buffer);

export function float32(value: number): number {
  floatBuf[0] = value;
  return floatBuf[0];
}

export function float32Bits(value: number): number {
  floatBuf[0] = float32(value);
  return floatBits[0] >>> 0;
}

export function concat(...parts: Bytes[]): Bytes {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function xorInto(left: Bytes, right: Bytes): Bytes {
  const out = new Uint8Array(right.length);
  for (let i = 0; i < right.length; i++) out[i] = left[i] ^ right[i];
  return out;
}

// ---------------------------------------------------------------- 编码

export function varint(value: number): Bytes {
  const out: number[] = [];
  let rest = value;
  while (rest > 127) {
    out.push((rest % 128) | 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest & 127);
  return Uint8Array.from(out);
}

export function hexEncode(data: Bytes): string {
  let out = "";
  for (const byte of data) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function hexUpper(data: Bytes): string {
  return hexEncode(data).toUpperCase();
}

export function hexDecode(text: string): Bytes {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64Encode(data: Bytes): string {
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i];
    const b = i + 1 < data.length ? data[i + 1] : 0;
    const c = i + 2 < data.length ? data[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < data.length ? B64[((b & 15) << 2) | (c >> 6)] : "=";
    out += i + 2 < data.length ? B64[c & 63] : "=";
  }
  return out;
}

export function base64Decode(text: string): Bytes {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor(clean.length / 4) * 3);
  let at = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = B64.indexOf(clean[i + 1]);
    const c = B64.indexOf(clean[i + 2]);
    const d = B64.indexOf(clean[i + 3]);
    if (at < out.length) out[at++] = (a << 2) | (b >> 4);
    if (at < out.length) out[at++] = ((b & 15) << 4) | (c >> 2);
    if (at < out.length) out[at++] = ((c & 3) << 6) | d;
  }
  return out;
}

// ---------------------------------------------------------------- protobuf

export function protoKey(tag: number, wire: number): Bytes {
  return varint((tag << 3) | wire);
}

/** 长度分隔字段；空 body 与 Go 一样整个字段丢弃。 */
export function protoBytes(tag: number, body: Bytes): Bytes {
  if (body.length === 0) return new Uint8Array(0);
  return concat(protoKey(tag, 2), varint(body.length), body);
}

export function protoString(tag: number, value: string): Bytes {
  return protoBytes(tag, utf8(value));
}

/** varint(sint64)：先 zig-zag，再按 varint 写出。 */
export function protoSInt(tag: number, value: number): Bytes {
  return concat(protoKey(tag, 0), varint(zigzag(value)));
}

export function protoFloat(tag: number, value: number): Bytes {
  return concat(protoKey(tag, 5), le32(float32Bits(value)));
}

export function protoEmpty(tag: number): Bytes {
  return concat(protoKey(tag, 2), new Uint8Array([0]));
}

const encoder = new TextEncoder();

export function utf8(value: string): Bytes {
  return encoder.encode(value);
}

// ---------------------------------------------------------------- MD5

const MD5_K: number[] = [];
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
];
for (let i = 0; i < 64; i++) {
  MD5_K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
}

/** 标准 MD5（RFC 1321），返回 16 字节小端摘要。 */
export function md5(data: Bytes): Bytes {
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const bitLen = data.length * 8;
  padded[padded.length - 8] = bitLen & 0xff;
  padded[padded.length - 7] = (bitLen >>> 8) & 0xff;
  padded[padded.length - 6] = (bitLen >>> 16) & 0xff;
  padded[padded.length - 5] = (bitLen >>> 24) & 0xff;

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;

  for (let off = 0; off < padded.length; off += 64) {
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const m = readLe32(padded, off + g * 4);
      const sum = (a + ((f >>> 0) + MD5_K[i] + m)) >>> 0;
      const rotated = rol32(sum, MD5_S[i]);
      const next = (b + rotated) >>> 0;
      a = d;
      d = c;
      c = b;
      b = next;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
  }

  return concat(le32(h0), le32(h1), le32(h2), le32(h3));
}

// ---------------------------------------------------------------- SHA-256

const SHA_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** 标准 SHA-256，返回 32 字节摘要（x-medusa 设备派生用）。 */
export function sha256(data: Bytes): Bytes {
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const bitLen = data.length * 8;
  padded[padded.length - 4] = (bitLen >>> 24) & 0xff;
  padded[padded.length - 3] = (bitLen >>> 16) & 0xff;
  padded[padded.length - 2] = (bitLen >>> 8) & 0xff;
  padded[padded.length - 1] = bitLen & 0xff;

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = readBe32(padded, off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = ror32(w[i - 15], 7) ^ ror32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = ror32(w[i - 2], 17) ^ ror32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = ror32(e, 6) ^ ror32(e, 11) ^ ror32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + s1 + ch + SHA_K[i] + w[i]) >>> 0;
      const s0 = ror32(a, 2) ^ ror32(a, 13) ^ ror32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) out.set(be32(h[i]), i * 4);
  return out;
}

// ---------------------------------------------------------------- 杂项

/** 取查询参数，语义同 Go 的 `url.ParseQuery(q).Get(name)`；无效转义按空串。 */
export function queryValue(query: string, name: string): string {
  try {
    return new URLSearchParams(query).get(name) ?? "";
  } catch {
    return "";
  }
}

/**
 * 随机字节：缺省熵只从 `crypto.getRandomValues` 取。宿主没有 WebCrypto 时
 * 直接抛错，而不是退回 `Math.random`——签名随机数弱化不会报错，只会被服务端
 * 静默拒绝。
 */
export function randomBytes(count: number): Bytes {
  const source = (globalThis as { crypto?: Crypto }).crypto;
  if (!source || typeof source.getRandomValues !== "function") {
    throw new Error("hongguo sign: crypto.getRandomValues is unavailable");
  }
  const out = new Uint8Array(count);
  source.getRandomValues(out);
  return out;
}

export function writeLe64(value: bigint): Bytes {
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) out[i] = Number((value >> BigInt(i * 8)) & 0xffn);
  return out;
}

/** PKCS#7 填充：对齐时补一整块，Argus 与 Ladon 的信封都要求如此。 */
export function pkcs7(data: Bytes): Bytes {
  const pad = 16 - (data.length % 16);
  return concat(data, new Uint8Array(pad).fill(pad));
}
