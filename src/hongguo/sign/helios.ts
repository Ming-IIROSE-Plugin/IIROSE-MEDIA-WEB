/**
 * x-helios，对应 `helios.go`。
 * 34 轮 ARX 加密 "<ts>-<license>-<aid>"，key 由 md5(random || aid) 派生；
 * random 以明文放在最前面 4 字节。
 */
import {
  base64Encode,
  concat,
  hexEncode,
  le32,
  md5,
  readLe64,
  ror64,
  writeLe64,
} from "./prim";
import { APP_ID, PLAYBACK_V5_LICENSE } from "./const";

const MASK64 = (1n << 64n) - 1n;

/** `diffuse`：从四个种子字扩出 34 个轮密钥。 */
export function diffuse(words: bigint[]): bigint[] {
  const table = [words[0]];
  let b0 = words[0];
  let b8 = words[1];
  const queue = words.slice(2);
  for (let i = 0n; i < 34n; i++) {
    const x8 = (ror64(b8, 8) + b0) & MASK64;
    const mixed = x8 ^ i;
    queue.push(mixed);
    const key = mixed ^ ror64(b0, 61);
    table.push(key & MASK64);
    b0 = key & MASK64;
    b8 = queue.shift()!;
  }
  return table;
}

/** `heliosV5`：把时间戳、license 与 aid 加密成 x-helios。 */
export function heliosV5(ts: number, random: number): string {
  const seed = md5(concat(le32(random), new TextEncoder().encode(APP_ID)));
  const ascii = new TextEncoder().encode(hexEncode(seed));
  const words: bigint[] = [];
  for (let i = 0; i < 4; i++) words.push(readLe64(ascii, i * 8));
  const table = diffuse(words);

  const text = new TextEncoder().encode(
    `${ts}-${PLAYBACK_V5_LICENSE}-${APP_ID}`,
  );
  const padding = 16 - (text.length % 16);
  const padded = concat(text, new Uint8Array(padding).fill(padding));

  let out = le32(random);
  for (let at = 0; at < padded.length; at += 16) {
    let a = readLe64(padded, at);
    let b = readLe64(padded, at + 8);
    for (let i = 0; i < 34; i++) {
      const key = table[i];
      b = key ^ ((a + ror64(b, 8)) & MASK64);
      a = b ^ ror64(a, 61);
    }
    out = concat(out, writeLe64(a), writeLe64(b));
  }
  return base64Encode(out);
}
