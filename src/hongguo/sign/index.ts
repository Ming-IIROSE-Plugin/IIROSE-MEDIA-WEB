/**
 * 红果 App 请求签名的对外入口：`signHeaders()`。
 *
 * 浏览器里没有 Node API，也不调签名服务；随机数只走 `crypto.getRandomValues`。
 * 与参考实现（openhongguo 的 `internal/protocol/sign`）逐字节对齐，回归由
 * `vectors.test.ts` 用固定向量守护。14.2 起的搜索 / 详情 / 取链都从这里进。
 */
import type { Bytes, Pair } from "./prim";
import {
  signGet,
  signPost,
  type SignedRequest,
  type SignOptions,
} from "./request";
import { signPlaybackV5, signPlaybackPost } from "./playback";
import { utf8 } from "./prim";

export type { Pair, Bytes } from "./prim";
export type { SignedRequest, SignOptions } from "./request";
export type { Entropy, MedusaEnv, MedusaDevice, MedusaRandom } from "./medusa";
export { drawEntropy } from "./request";

export interface SignHeadersInput {
  method: "GET" | "POST";
  /** 接口路径，只影响调用方自己的 URL；签名覆盖的是查询串与 body。 */
  path: string;
  /** 查询参数，按数组顺序编码。`ts` 与 `_rticket` 由签名器追加。 */
  pairs: readonly Pair[];
  /** 毫秒时间戳；缺省用当前时间。 */
  nowMillis?: number;
  /**
   * 设备 id。必须与 `pairs` 里的 `device_id` 一致：x-medusa 的字段用它，
   * 设备布局则从查询串读型号后按同一个 id 派生。
   */
  deviceId: string;
  versionName: string;
  /** POST 的 body；GET 不传。字符串按 UTF-8 编码后签名；不传表示没有 body。 */
  body?: string | Bytes;
  options?: SignOptions;
}

/** 签名一次 GET/POST：返回查询串与全部签名头。 */
export function signHeaders(input: SignHeadersInput): SignedRequest {
  const nowMillis = input.nowMillis ?? Date.now();
  if (input.method === "GET") {
    return signGet(
      input.pairs,
      nowMillis,
      input.deviceId,
      input.versionName,
      input.options,
    );
  }
  const body = typeof input.body === "string" ? utf8(input.body) : input.body;
  return signPost(
    input.path,
    input.pairs,
    nowMillis,
    input.deviceId,
    input.versionName,
    body,
    input.options,
  );
}

/**
 * 播放取链（v04.10.03）：body 必须是实际发送的字节（空字节串等同没有 body）。
 *
 * 设备 id 只有一个来源：`pairs` 里的 `device_id`。签名器从查询串读它派生设备
 * 布局，所以这里不另收一个参数。
 */
export interface SignPlaybackV5Input {
  /** 必须包含 `device_id`（以及 `device_type`/`device_brand`/`os_version`）：x-medusa 的设备从查询串读。 */
  pairs: readonly Pair[];
  nowMillis?: number;
  body?: string | Bytes;
  options?: SignOptions;
}

export function signHeadersPlaybackV5(
  input: SignPlaybackV5Input,
): SignedRequest {
  const body = typeof input.body === "string" ? utf8(input.body) : input.body;
  return signPlaybackV5(
    input.pairs,
    input.nowMillis ?? Date.now(),
    body,
    input.options,
  );
}

/** 老的 video_model 取链：真 x-argus + x-ladon。 */
export function signHeadersPlaybackPost(
  input: Omit<SignHeadersInput, "method"> & { body: string | Bytes },
): SignedRequest {
  const body = typeof input.body === "string" ? utf8(input.body) : input.body;
  return signPlaybackPost(
    input.path,
    input.pairs,
    input.nowMillis ?? Date.now(),
    input.deviceId,
    input.versionName,
    body,
    input.options,
  );
}
