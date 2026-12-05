/**
 * x-gorgon，对应 `gorgon.go`。
 * flags 是 x-medusa 消息字段 10；前两个字节既进 key，也原样写进头部的第 4、5 字节
 * （模拟器 08 00、真机 04 05）。
 */
import type { Bytes } from "./prim";
import { be32, hexEncode, le32, md5, reverseBits } from "./prim";
import { MEDUSA_V5_SDK_CODE } from "./const";

/** 改造过的 RC4：KSA 只做单向覆盖，PRGA 用两倍下标取值。 */
export function rc4Gorgon(data: Bytes, key: Bytes): Bytes {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    s[i] = s[j];
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  let k = 0;
  for (let at = 0; at < data.length; at++) {
    i++;
    const x = s[i & 255];
    k += x;
    const y = s[k & 255];
    s[i & 255] = y;
    out[at] = data[at] ^ s[(y + y) & 255];
  }
  return out;
}

/** `xGorgonFlags`：query 与 body 的 MD5、SDK 版本、khronos 与 flags 一起进密文。 */
export function xGorgonFlags(
  query: string,
  body: Bytes | undefined,
  khronos: number,
  random: number,
  flags: Bytes,
): string {
  const queryMD5 = md5(new TextEncoder().encode(query));
  const bodyMD5 = body ? md5(body) : new Uint8Array(16);
  const input = new Uint8Array(20);
  input.set(queryMD5.slice(0, 4), 0);
  input.set(bodyMD5.slice(0, 4), 4);
  input.set(le32(MEDUSA_V5_SDK_CODE), 12);
  input.set(be32(khronos), 16);

  const key = new Uint8Array([
    0x4a,
    flags[0],
    0x16,
    (random >>> 8) & 255,
    0x47,
    0x6c,
    flags[1],
    random & 255,
  ]);
  const out = rc4Gorgon(input, key);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const value = out[i];
    const swapped = ((value >>> 4) | (value << 4)) & 0xff;
    const next = i + 1 < n ? out[i + 1] : out[0];
    out[i] = ~(reverseBits(next ^ swapped) ^ 20) & 0xff;
  }
  const result = new Uint8Array(6);
  result.set([
    0x84,
    0x04,
    random & 255,
    (random >>> 8) & 255,
    flags[0],
    flags[1],
  ]);
  return hexEncode(new Uint8Array([...result, ...out]));
}
