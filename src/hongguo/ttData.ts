/**
 * tt-data 信封（对应 openhongguo 的 `internal/protocol/tt_encrypt.go`）与 gzip。
 *
 * 注册请求体必须原样发出去：`74 63 05 10 00 00` + 32 字节前缀 + AES-128-CBC 密文，
 * 服务端先用固定常量解信封、再按 `log-encode-type: gzip` 解压。信封是二进制，
 * 浏览器经 CORS 代理发送时按 base64 文本给代理（见 `device.ts` 的 `bodyEncoding`）。
 *
 * 前缀与常量是信封格式的算法常量，不是设备凭据。
 */
import type { Bytes } from "./sign/prim";
import { concat, hexDecode, pkcs7 } from "./sign/prim";
import { aes128CbcEncrypt } from "./sign/aes";
import { sha512 } from "./sha512";

const TT_ENCRYPT_CONSTANT = hexDecode(
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524" +
    "f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
);
const TT_ENCRYPT_PREFIX = hexDecode(
  "3176c9b6d71579d7e82179c9e7cbde787b54d541bad3b15f2e8fed92293fa25a",
);

/** `TTEncrypt`：SHA-512 摘要 + 原文 → PKCS#7 → AES-128-CBC → 信封。 */
export function ttEncrypt(input: Bytes): Bytes {
  const prefixHash = sha512(TT_ENCRYPT_PREFIX);
  const keyIv = sha512(concat(prefixHash, TT_ENCRYPT_CONSTANT));
  const digest = sha512(input);
  const plain = pkcs7(concat(digest, input));
  const cipher = aes128CbcEncrypt(
    keyIv.slice(0, 16),
    keyIv.slice(16, 32),
    plain,
  );
  return concat(
    new Uint8Array([0x74, 0x63, 0x05, 0x10, 0x00, 0x00]),
    TT_ENCRYPT_PREFIX,
    cipher,
  );
}

/**
 * gzip 一段字节。浏览器用 `CompressionStream`（Chrome 80+ / Safari 16.4+）；
 * 服务端只要求是合法 gzip，因此不追求与 Go 的字节一致（ModTime / OS 字段不同）。
 *
 * 也接受外部注入：测试用 `identity` 以固定向量校验信封层。
 */
export type Deflate = (input: Bytes) => Promise<Bytes>;

export const gzipDeflate: Deflate = async (input) => {
  if (typeof CompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 压缩（CompressionStream）");
  }
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  await writer.write(input as unknown as BufferSource);
  await writer.close();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};
