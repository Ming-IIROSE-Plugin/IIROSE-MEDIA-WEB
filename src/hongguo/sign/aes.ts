/**
 * 两套 AES：
 *   - `AesV3` 是 `aes.go` 的改造轮函数（自定义 S 盒、行序与位映射），播放 v5 的
 *     x-medusa 用它把 protobuf 消息封进线格式；
 *   - `aes128CbcEncrypt` 是标准 AES-128-CBC，x-argus 的外层信封用它。
 *
 * Go 侧用 `aesV3.encrypt` 的那条普通路径（`newAESV3` + `encrypt`）本仓库不调用，
 * 因此只移植共用的轮函数与 v5 的位映射。
 */
import type { Bytes } from "./prim";
import { concat, le32, xorInto } from "./prim";
import { PLAYBACK_V5_SBOX } from "./const";

/** 12 组轮密钥，每组 4 字节。 */
export type AesKeys = Bytes[];

/** `expandAESWith`：把 16 字节 key 扩成 12 组轮密钥。 */
export function expandAesWith(key: Bytes, init: number, box: Bytes): AesKeys {
  const initial = new Uint8Array(16);
  for (let i = 0; i < 4; i++) initial.set(le32(init), i * 4);
  const expanded = new Uint8Array(48);
  expanded.set(xorInto(initial, key));
  let rounds = 8;
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1);
    let a = expanded[at];
    let b = expanded[at + 1];
    let c = expanded[at + 2];
    let d = expanded[at + 3];
    if ((i & 3) === 0) {
      const t = (((init >>> (rounds & 24)) ^ box[b]) & 255) >>> 0;
      b = box[c];
      c = box[d];
      d = box[a];
      a = t & 0xff;
    }
    rounds += 2;
    expanded[at + 4] = a ^ expanded[at - 12];
    expanded[at + 5] = b ^ expanded[at - 11];
    expanded[at + 6] = c ^ expanded[at - 10];
    expanded[at + 7] = d ^ expanded[at - 9];
  }
  const keys: AesKeys = [];
  for (let i = 0; i < 12; i++) keys.push(expanded.slice(i * 4, i * 4 + 4));
  return keys;
}

type Block = number[][];

function addCon(state: Block, keys: AesKeys, con2: number[]): void {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      state[i][j] ^= keys[i][con2[j]];
    }
  }
}

function subCell(state: Block, box: Bytes, con2: number[]): void {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      state[i][j] = box[state[i][j]];
    }
  }
  const old = state.map((row) => row.slice());
  for (let i = 0; i < 4; i++) {
    state[i] = old[con2[i]];
  }
}

function shiftRows(state: Block, order: number[]): void {
  const flat = new Array<number>(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) flat[i * 4 + j] = state[i][j];
  }
  for (let i = 0; i < 16; i++) {
    state[Math.floor(i / 4)][i % 4] = flat[order[i]];
  }
}

function shiftCon(state: Block, con2: number[]): void {
  const old = state.map((row) => row.slice());
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      state[i][j] = old[i][con2[j]];
    }
  }
}

function xt(x: number): number {
  return ((x << 1) ^ (x & 128 ? 0x1b : 0)) & 0xff;
}

function mixColumns(state: Block): void {
  for (let i = 0; i < 4; i++) {
    const t = state[0][i] ^ state[1][i] ^ state[2][i] ^ state[3][i];
    const u = state[0][i];
    state[0][i] ^= t ^ xt(state[0][i] ^ state[1][i]);
    state[1][i] ^= t ^ xt(state[1][i] ^ state[2][i]);
    state[2][i] ^= t ^ xt(state[2][i] ^ state[3][i]);
    state[3][i] ^= t ^ xt(state[3][i] ^ u);
  }
}

/** `aesV3` 的实例状态。 */
export interface AesV3 {
  box: Bytes;
  con2: number[];
  order: number[];
  keys: AesKeys;
}

export function aesBlock(cipher: AesV3, value: Bytes): Bytes {
  const state: Block = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) state[i][j] = value[i * 4 + j];
  }
  addCon(state, cipher.keys.slice(0, 4), cipher.con2);
  for (let i = 1; i < 3; i++) {
    subCell(state, cipher.box, cipher.con2);
    shiftRows(state, cipher.order);
    if (i === 1) {
      shiftCon(state, cipher.con2);
      mixColumns(state);
    }
    addCon(state, cipher.keys.slice(i * 4, i * 4 + 4), cipher.con2);
  }
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) state[i][j] ^= cipher.keys[4 + i][j];
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) out[i * 4 + j] = state[i][j] & 0xff;
  }
  return out;
}

const V5_CON2 = [
  [2, 0, 3, 1],
  [1, 3, 2, 0],
  [3, 2, 1, 0],
  [2, 3, 1, 0],
];

const V5_ORDER = [
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
  [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
  [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
];

const V5_INIT = [0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9];

const V5_WIRE = [6, 5, 3, 4, 2, 7, 1, 0];
const V5_COMPACT = [1, 7, 3, 6, 2, 0, 4, 5];

/** `encryptPlaybackV5`：既有轮函数 + V5 的 S 盒、轮密钥与位映射。 */
export function encryptPlaybackV5(
  data: Bytes,
  key: Bytes,
  iv: Bytes,
  timestamp: number,
): Bytes {
  const word = timestamp & 3;
  const box = PLAYBACK_V5_SBOX.slice(word * 256, (word + 1) * 256);
  const cipher: AesV3 = {
    box,
    con2: V5_CON2[word],
    order: V5_ORDER[word],
    keys: expandAesWith(key, V5_INIT[word], box),
  };

  const plain = new Uint8Array(32);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      const at = i * 8 + j;
      if (at < data.length) {
        plain[i] |= ((data[at] >>> V5_WIRE[j]) & 1) << V5_COMPACT[j];
      }
    }
  }
  plain[31] = 1;

  const first = aesBlock(cipher, xorInto(plain.slice(0, 16), iv));
  const bits = concat(
    first,
    aesBlock(cipher, xorInto(plain.slice(16, 32), first)),
  );

  const out = new Uint8Array(data);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      const at = i * 8 + j;
      if (at < out.length) {
        const bit = (bits[i] >>> V5_COMPACT[j]) & 1;
        out[at] = (out[at] & ~(1 << V5_WIRE[j])) | (bit << V5_WIRE[j]);
      }
    }
  }
  return concat(new Uint8Array([bits[31]]), out);
}

// ---------------------------------------------------------------- 标准 AES-128

const STD_SBOX = new Uint8Array(256);
{
  // 标准 S 盒 = GF(2^8) 乘法逆元 + 仿射变换。用 3 的本原幂表求逆，避免再抄表。
  const exp = new Uint8Array(255);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    let doubled = x << 1;
    if (doubled & 0x100) doubled ^= 0x11b;
    x = (x ^ doubled) & 0xff;
  }
  const rotl = (value: number, bits: number) =>
    ((value << bits) | (value >> (8 - bits))) & 0xff;
  for (let i = 0; i < 256; i++) {
    const inv = i === 0 ? 0 : exp[(255 - log[i]) % 255];
    STD_SBOX[i] =
      inv ^ rotl(inv, 1) ^ rotl(inv, 2) ^ rotl(inv, 3) ^ rotl(inv, 4) ^ 0x63;
  }
}

function aes128Expand(key: Bytes): Uint8Array {
  const words = new Uint8Array(176);
  words.set(key);
  let rcon = 1;
  for (let i = 4; i < 44; i++) {
    const prev = (i - 1) * 4;
    let t0 = words[prev];
    let t1 = words[prev + 1];
    let t2 = words[prev + 2];
    let t3 = words[prev + 3];
    if (i % 4 === 0) {
      const first = t0;
      t0 = STD_SBOX[t1] ^ rcon;
      t1 = STD_SBOX[t2];
      t2 = STD_SBOX[t3];
      t3 = STD_SBOX[first];
      rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
    }
    const back = (i - 4) * 4;
    words[i * 4] = words[back] ^ t0;
    words[i * 4 + 1] = words[back + 1] ^ t1;
    words[i * 4 + 2] = words[back + 2] ^ t2;
    words[i * 4 + 3] = words[back + 3] ^ t3;
  }
  return words;
}

function aes128Block(words: Uint8Array, input: Bytes): Bytes {
  const s = new Uint8Array(input);
  const mix = (a: number, b: number) => {
    let r = 0;
    for (let bit = 0; bit < 8; bit++) {
      if (b & (1 << bit)) r ^= a << bit;
    }
    for (let bit = 8; bit < 15; bit++) {
      if (r & (1 << bit)) r ^= 0x11b << (bit - 8);
    }
    return r & 0xff;
  };
  const addRoundKey = (round: number) => {
    for (let i = 0; i < 16; i++) s[i] ^= words[round * 16 + i];
  };

  addRoundKey(0);
  for (let round = 1; round <= 10; round++) {
    for (let i = 0; i < 16; i++) s[i] = STD_SBOX[s[i]];
    // ShiftRows：行 r 左移 r 位（状态按列主序排列）。
    const shifted = new Uint8Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) shifted[c * 4 + r] = s[((c + r) % 4) * 4 + r];
    }
    s.set(shifted);
    if (round !== 10) {
      for (let c = 0; c < 4; c++) {
        const a0 = s[c * 4];
        const a1 = s[c * 4 + 1];
        const a2 = s[c * 4 + 2];
        const a3 = s[c * 4 + 3];
        s[c * 4] = mix(a0, 2) ^ mix(a1, 3) ^ a2 ^ a3;
        s[c * 4 + 1] = a0 ^ mix(a1, 2) ^ mix(a2, 3) ^ a3;
        s[c * 4 + 2] = a0 ^ a1 ^ mix(a2, 2) ^ mix(a3, 3);
        s[c * 4 + 3] = mix(a0, 3) ^ a1 ^ a2 ^ mix(a3, 2);
      }
    }
    addRoundKey(round);
  }
  return s;
}

/** 标准 AES-128-CBC；调用方负责 PKCS#7 填充。 */
export function aes128CbcEncrypt(key: Bytes, iv: Bytes, data: Bytes): Bytes {
  const words = aes128Expand(key);
  const out = new Uint8Array(data.length);
  let chain = new Uint8Array(iv);
  for (let off = 0; off < data.length; off += 16) {
    const block = new Uint8Array(16);
    for (let i = 0; i < 16; i++) block[i] = data[off + i] ^ chain[i];
    chain = aes128Block(words, block);
    out.set(chain, off);
  }
  return out;
}
