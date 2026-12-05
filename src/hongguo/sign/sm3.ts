/**
 * SM3（GM/T 0004-2012），对应 `internal/protocol/sign/sm3.go`。
 * 浏览器没有原生 SM3，x-medusa 的 key 派生与请求摘要都要用它。
 */
import type { Bytes } from "./prim";
import { be32, readBe32, rol32 } from "./prim";

const IV = [
  0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa,
  0xe38dee4d, 0xb0fb0e4e,
];

function sm3Pad(msg: Bytes): Bytes {
  const padded = new Uint8Array(Math.ceil((msg.length + 9) / 64) * 64);
  padded.set(msg);
  padded[msg.length] = 0x80;
  // 末尾 8 字节是消息位数的大端表示；签名输入远小于 512MB，高 32 位为 0。
  const bitLen = BigInt(msg.length) * 8n;
  const at = padded.length - 8;
  for (let i = 0; i < 8; i++) {
    padded[at + i] = Number((bitLen >> BigInt((7 - i) * 8)) & 0xffn);
  }
  return padded;
}

function ff(j: number, x: number, y: number, z: number): number {
  return j < 16 ? (x ^ y ^ z) >>> 0 : ((x & y) | (x & z) | (y & z)) >>> 0;
}

function gg(j: number, x: number, y: number, z: number): number {
  return j < 16 ? (x ^ y ^ z) >>> 0 : ((x & y) | (~x & z)) >>> 0;
}

const p0 = (x: number) => (x ^ rol32(x, 9) ^ rol32(x, 17)) >>> 0;
const p1 = (x: number) => (x ^ rol32(x, 15) ^ rol32(x, 23)) >>> 0;

/** SM3 摘要。"abc" 的摘要即标准发布的测试向量。 */
export function sm3(msg: Bytes): Bytes {
  const h = new Uint32Array(IV);
  const padded = sm3Pad(msg);
  const w = new Uint32Array(68);
  const wp = new Uint32Array(64);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = readBe32(padded, off + i * 4);
    for (let j = 16; j < 68; j++) {
      const x = (w[j - 16] ^ w[j - 9] ^ rol32(w[j - 3], 15)) >>> 0;
      w[j] = (p1(x) ^ rol32(w[j - 13], 7) ^ w[j - 6]) >>> 0;
    }
    for (let j = 0; j < 64; j++) wp[j] = (w[j] ^ w[j + 4]) >>> 0;

    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];

    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rol32((rol32(a, 12) + e + rol32(tj, j)) >>> 0, 7);
      const ss2 = (ss1 ^ rol32(a, 12)) >>> 0;
      const tt1 = (ff(j, a, b, c) + d + ss2 + wp[j]) >>> 0;
      const tt2 = (gg(j, e, f, g) + hh + ss1 + w[j]) >>> 0;
      d = c;
      c = rol32(b, 9);
      b = a;
      a = tt1;
      hh = g;
      g = rol32(f, 19);
      f = e;
      e = p0(tt2);
    }

    h[0] = (h[0] ^ a) >>> 0;
    h[1] = (h[1] ^ b) >>> 0;
    h[2] = (h[2] ^ c) >>> 0;
    h[3] = (h[3] ^ d) >>> 0;
    h[4] = (h[4] ^ e) >>> 0;
    h[5] = (h[5] ^ f) >>> 0;
    h[6] = (h[6] ^ g) >>> 0;
    h[7] = (h[7] ^ hh) >>> 0;
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) out.set(be32(h[i]), i * 4);
  return out;
}
