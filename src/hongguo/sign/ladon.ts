/**
 * x-ladon（播放取链用的真签名），对应 `playback.go` 的 `ladonHeader`。
 * 34 轮 ARX 加密 "<ts>-<license>-<aid>"，key 由 md5(nonce || aid) 派生，
 * nonce 以小端明文放在最前面。
 */
import {
  base64Encode,
  concat,
  hexEncode,
  le32,
  md5,
  pkcs7,
  readLe64,
  rol64,
  ror64,
  utf8,
  writeLe64,
} from "./prim";
import { PLAYBACK_LICENSE_ID } from "./const";

const MASK64 = (1n << 64n) - 1n;

/** `ladonHeader`：ts 为 x-khronos 秒，aid 是查询里的应用 id。 */
export function ladonHeader(ts: number, nonce: number, aid: string): string {
  const seed = le32(nonce);
  const digest = md5(concat(seed, utf8(aid)));
  const hexKey = utf8(hexEncode(digest));

  const keys: bigint[] = [];
  let k = readLe64(hexKey, 0);
  let pending = [
    readLe64(hexKey, 8),
    readLe64(hexKey, 16),
    readLe64(hexKey, 24),
  ];
  for (let i = 0; i < 34; i++) {
    keys.push(k);
    const sum = (ror64(pending[0], 8) + k) & MASK64;
    const x = sum ^ BigInt(i);
    pending = [pending[1], pending[2], x];
    k = x ^ rol64(k, 3);
  }

  const plain = pkcs7(utf8(`${ts}-${PLAYBACK_LICENSE_ID}-${aid}`));
  for (let at = 0; at < plain.length; at += 16) {
    let a = readLe64(plain, at);
    let b = readLe64(plain, at + 8);
    for (const round of keys) {
      b = round ^ ((a + ror64(b, 8)) & MASK64);
      a = b ^ rol64(a, 3);
    }
    plain.set(writeLe64(a), at);
    plain.set(writeLe64(b), at + 8);
  }
  return base64Encode(concat(seed, plain));
}
