/**
 * x-medusa 字段 13 的摘要，对应 `f13_v5.go` 与 `f13.go`。
 *
 * SDK 有 16 个变体，按请求的 SM3/MD5/时间戳哈希挑一个；这里只实现变体 5
 * （改造 MD5）与 12（类 SHA-256 压缩）。签名器遇到其它变体时会把 `_rticket`
 * 往后挪一毫秒再试，直到落到已实现的变体上。
 */
import type { Bytes } from "./prim";
import { concat, le32, readBe32, readLe32, rol32, ror32 } from "./prim";

/** 变体 1 表：64 个轮常量（`f13.go` 的 `branch0TT`）。 */
const BRANCH0_TT = [
  0xebb64faf, 0x07aadcc2, 0xcf3187bf, 0xe01138ff, 0x6d0bfcff, 0x5a30a3be,
  0xb41ad638, 0x34180eb8, 0xf233eb6f, 0xb1a584cc, 0xccc30dc7, 0x47d1db51,
  0xd55653de, 0x70a84fa1, 0x57473c12, 0xf76f0288, 0x2c077f0a, 0xda0dcad0,
  0xfbb86f6c, 0xfdc4cf00, 0x688a020d, 0xe676c6a6, 0x8cd6338b, 0x1a3c8d0e,
  0xcce8b06b, 0x6ad0ed0b, 0xa0522717, 0xdc71ac83, 0x2285db71, 0xd5b4dda6,
  0x736f8650, 0x6560306c, 0x617ce2a6, 0xe423417e, 0x0a40e143, 0x544e4032,
  0x88dffb2a, 0x716c1ae0, 0x4c467a88, 0x05b23bb3, 0xe1d0b866, 0xbaa3dcb8,
  0xae3374d3, 0xc3381a50, 0x1702f75b, 0xfe6da368, 0xf0b4cf48, 0x4e0ffbb8,
  0x72aad10d, 0x26c53a3d, 0xf2bce0f6, 0xb4557581, 0x4a257fdd, 0x8c3182a2,
  0xab0b3b86, 0x3d5dfb14, 0x4f103634, 0xd37b52d7, 0x444eff16, 0xeb0a33d1,
  0x6ca86f6e, 0x00284ba7, 0x08387cfa, 0x5fb37586,
];

const BRANCH0_INIT = [
  0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f, 984304912, 3005047866,
  2874125293, 2152413264,
];

const F13_V5_IV = [0x79e0f2fb, 0xc8b52570, 0xebc2f8cd, 0x7c104d93];
const F13_V5_FINAL = [0x19be4866, 0xe85986b4, 0xe19b326e, 0x71d1d7d4];
const F13_V5_PAD = [0x84, 0x96, 0x77, 0x9d, 0xd4, 0x15, 0x0b, 0xf8];
const F13_V5_K = [
  0xa7aefe20, 0x7149f1d6, 0x47e4ca07, 0xe9b58f67, 0x93b924de, 0xc614d0f5,
  0x38afe0ef, 0xb2bbad73, 0xe24444c3, 0x9d3aec9b, 0xdf7b37e4, 0xd8b16d40,
  0xf8ac31b8, 0x76b9a90b, 0x31d833ee, 0x953fce64, 0x6a6b2b48, 0x8c138276,
  0x6d24a010, 0x18da124b, 0xbbeb82ee, 0x39f7ea56, 0x149f4fe1, 0x229946bc,
  0x0327f309, 0xf4f50e66, 0x62d569aa, 0x78419f92, 0x4db088a7, 0x7430a018,
  0xf31d88f4, 0x2f4ed651, 0x9b13fe59, 0x45c5910d, 0x374bf0ec, 0xd5a5b69e,
  0xefaceb16, 0x714f4811, 0x4c98233b, 0xc9e6e7b1, 0xd0623b3f, 0xdf5e4f6f,
  0xccb31244, 0xaddab856, 0x6faf9c9e, 0x62804e10, 0x6fa7e29d, 0x7e429d51,
  0xcdb31e01, 0xb339e419, 0xe497a8a3, 0xebeca6bc, 0x1746cd57, 0xfbf4f54a,
  0xd5ea2a8b, 0xb4f02ed2, 0x0512b192, 0xefad4d29, 0xd59bec05, 0x2a1436e2,
  0xfaea73c1, 0x1ebdbae8, 0x8ff257bd, 0x2d59351d,
];
const F13_V5_ORDER = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0, 10, 5, 14, 3, 4, 15,
  13, 6, 1, 12, 8, 9, 7, 11, 2, 8, 10, 3, 1, 14, 3, 7, 2, 5, 0, 13, 9, 11, 4,
  15, 12, 8, 9, 15, 10, 2, 6, 5, 13, 13, 1, 7, 3, 11, 14, 4, 12,
];
const F13_V5_SHIFT = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5,
  9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11,
  16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15,
  21,
];

function ror8(value: number, count: number): number {
  const n = count & 7;
  return ((value >>> n) | (value << (8 - n))) & 0xff;
}

/** `getIV`：四个字节滚动混合，用于挑变体。 */
export function getIV(iv: number, data: Bytes): number {
  let value = iv >>> 0;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if ((i & 1) === 0) {
      value = ((value >>> 4) ^ value ^ (value << 6) ^ b) >>> 0;
      continue;
    }
    const inner = ((value >>> 7) ^ value ^ (b | (value << 12))) >>> 0;
    value = ~inner >>> 0;
  }
  return value;
}

/** 请求落到哪个字段 13 变体（0–15）。 */
export function f13V5Variant(
  querySM3: Bytes,
  bodyMD5: Bytes,
  ts: number,
): number {
  return getIV(getIV(getIV(0x20230928, querySM3), bodyMD5), le32(ts)) & 15;
}

/** 本包实现了哪些变体；签名器据此决定要不要挪 `_rticket`。 */
export function f13V5Supported(variant: number): boolean {
  return variant === 5 || variant === 12;
}

export interface F13V5Result {
  digest: Bytes;
  supported: boolean;
}

/** 字段 13：16 字节 head + 4 字节公共尾。变体不支持时 `supported` 为 false。 */
export function f13V5(
  querySM3: Bytes,
  bodyMD5: Bytes,
  ts: number,
): F13V5Result {
  let head: Bytes;
  switch (f13V5Variant(querySM3, bodyMD5, ts)) {
    case 5:
      head = f13V5HeadMd5(querySM3, bodyMD5, ts);
      break;
    case 12:
      head = f13V5HeadSha(querySM3, bodyMD5, ts);
      break;
    default:
      return { digest: new Uint8Array(20), supported: false };
  }
  return { digest: concat(head, f13V5Tail(head)), supported: true };
}

/** 每个变体共用的 4 字节尾：APHash 变体加两处位修正。 */
export function f13V5Tail(head: Bytes): Bytes {
  let h = 0x20220420;
  for (let i = 0; i < 8; i++) {
    const cb = head[i];
    if ((i & 1) === 0) {
      h = ((h << 7) ^ cb ^ (h >>> 3) ^ h) >>> 0;
    } else {
      h = ~(((h << 11) | cb) ^ (h >>> 5) ^ h) >>> 0;
    }
  }
  const out = le32(h);
  out[0] &= 0xdb;
  out[3] ^= 1;
  return out;
}

/** 变体 5：改造 MD5 压缩（IV、轮常量、填充字与末轮白化都按时间戳旋转）。 */
export function f13V5HeadMd5(
  querySM3: Bytes,
  bodyMD5: Bytes,
  ts: number,
): Bytes {
  const input = new Uint8Array(52);
  input.set(querySM3, 0);
  input.set(bodyMD5, 32);
  input.set(le32(ts), 48);
  const at = (offset: number) => readLe32(input, offset);

  const pad = new Uint8Array(8);
  for (let i = 0; i < 8; i++) pad[i] = ror8(F13_V5_PAD[i], (ts - 1) & 7);
  const padWord = (offset: number) => readLe32(pad, offset);

  const m = [
    at(36),
    at(32),
    padWord(0),
    at(24),
    at(40),
    at(28),
    padWord(4),
    at(44),
    at(0),
    at(4),
    at(8),
    0x1a0,
    at(48),
    at(16),
    at(20),
    at(12),
  ];

  const iv = new Uint32Array(4);
  for (let i = 0; i < 4; i++) iv[i] = ror32(F13_V5_IV[i], (ts + 2) & 31);
  let a = iv[0];
  let b = iv[1];
  let c = iv[2];
  let d = iv[3];
  for (let i = 0; i < 64; i++) {
    let f: number;
    const group = Math.floor(i / 16);
    if (group === 0) {
      f = d ^ (b & (c ^ d));
    } else if (group === 1) {
      f = c ^ (d & (b ^ c));
    } else if (group === 2) {
      f = b ^ c ^ d;
    } else {
      f = c ^ (b | ~d);
    }
    const k = ror32(F13_V5_K[i], (ts + 3 + group) & 31);
    const x = (a + f + m[F13_V5_ORDER[i]] + k) >>> 0;
    const next = (b + rol32(x, F13_V5_SHIFT[i])) >>> 0;
    a = d;
    d = c;
    c = b;
    b = next;
  }
  const state = [a, b, c, d];

  const out = new Uint8Array(16);
  for (let i = 0; i < 4; i++) {
    out.set(
      le32((iv[i] + state[i]) ^ ror32(F13_V5_FINAL[i], (ts + 8) & 31)),
      i * 4,
    );
  }
  return out;
}

/** `expandWords`：把 64 字节块扩成 128 个字的变体 1 消息调度。 */
function expandWords(data: Bytes): number[] {
  const di: number[] = [];
  for (let off = 0; off + 4 <= data.length; off += 4)
    di.push(readBe32(data, off));
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1];
    const di14 = di[i + 14];
    const r1 = rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3);
    const r2 = rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10);
    di.push((di0 + di[i + 9] + r1 + r2) >>> 0);
    di0 = di1;
  }
  return di;
}

const MIX_ROUNDS = [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7];

/** `mixRounds`：96 轮压缩，状态每轮左移一位（`f13.go`）。 */
function mixRounds(
  initial: number[],
  di: number[],
  tt: number[],
  ivV1: number,
): number[] {
  let state = initial.slice();
  const idx = (k: number) => MIX_ROUNDS[k];
  for (let i = 0; i < MIX_ROUNDS[0]; i++) {
    const base = (ivV1 + i) >>> 0;
    const w = di[base % 128];
    const n1 =
      (((state[idx(3)] ^ state[idx(4)]) & state[idx(1)]) ^ state[idx(3)]) >>> 0;
    const n2 =
      (rol32(state[idx(1)], 26) ^
        rol32(state[idx(1)], 21) ^
        rol32(state[idx(1)], 7)) >>>
      0;
    const n4 = (w + n1 + n2 + tt[base % 64] + state[idx(5)]) >>> 0;
    const n5 =
      (rol32(state[idx(2)], 30) ^
        rol32(state[idx(2)], 19) ^
        rol32(state[idx(2)], 10)) >>>
      0;
    const n6 =
      ((state[idx(2)] & state[idx(6)]) |
        ((state[idx(2)] | state[idx(6)]) & state[idx(7)])) >>>
      0;
    const n7 = (n5 + n6) >>> 0;
    const old = state[idx(9)];
    const last = state[state.length - 1];
    state = [last, ...state.slice(0, state.length - 1)];
    state[idx(10)] = (n7 + n4) >>> 0;
    state[idx(8)] = (old + n4) >>> 0;
  }
  return state;
}

/** 变体 12：类 SHA-256 的 96 轮压缩。 */
export function f13V5HeadSha(
  querySM3: Bytes,
  bodyMD5: Bytes,
  ts: number,
): Bytes {
  const seed = 0x9d4a97c2;
  const count = (seed + ts) >>> 0;
  const table = BRANCH0_TT.map((v) => ror32(v, count + 1));
  const pad = [0xfa, 0x45, 0x61, 0xd7].map(
    (v) => ((v | (v << 8)) >>> ((count + 2) & 7)) & 0xff,
  );
  const words = expandWords(
    concat(
      querySM3,
      bodyMD5,
      le32(ts),
      new Uint8Array(pad),
      new Uint8Array([0, 0, 0, 0, 0, 0, 1, 0xa0]),
    ),
  );
  const initial = BRANCH0_INIT.map((v) => ror32(v, count));
  const state = mixRounds(initial.slice(), words, table, seed);

  const result = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    // 大端写出每个字的累加结果（等价于 Go 的 be32）。
    const word = (state[i] + initial[i]) >>> 0;
    for (let b = 0; b < 4; b++)
      result[i * 4 + b] = (word >>> ((3 - b) * 8)) & 0xff;
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = result[i] ^ result[i + 16];
  return out;
}
