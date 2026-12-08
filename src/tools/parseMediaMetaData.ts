import { SendFetch } from "../Api";

export const LIVE_STREAM_DEFAULT_DURATION = 21600;
/**
 * 直链点播可信时长上限（24 小时）：探测或容器给出的时长不是有限数、≤ 0 或超过它，按「未知」处理发 `d: 0`。
 * 直播走自己的 6 小时（LIVE_STREAM_DEFAULT_DURATION），不受影响。
 */
export const MAX_DIRECT_MEDIA_DURATION = 86400;
export const DEFAULT_MEDIA_PROBE_TIMEOUT_MS = 8000;
export const MAX_M3U8_REDIRECT_DEPTH = 3;
const M3U8_PROXY_MAX_BYTES = 1024 * 1024;
const FLV_HEADER_MAX_BYTES = 16 * 1024;
const AMF0_MAX_DEPTH = 8;
const AMF0_MAX_PROPS = 256;
const AMF0_MAX_ARRAY_LEN = 4096;

export interface MediaDurationProbeResult {
  duration: number;
  isLive: boolean;
  timedOut: boolean;
  /** HTTP 状态码（仅 fetch 路径可获得，例如 404 / 410） */
  httpStatus?: number;
  /**
   * httpStatus 的传输来源：`direct` = 直连确认（404 / 410 可判失效）；
   * `proxy` = 直连被拦后经代理拿到（机房出口视角，可能是 geo-404，不判失效）。
   */
  statusVia?: "direct" | "proxy";
  /** 非超时但未能读出有效元信息 */
  failed?: boolean;
  /** M3U8 播放列表原始文本（经 Master 跳转时合并各层 Master 与最终 Media 文本，供下游提取 #EXT-X-MEDIA / #EXTINF 元数据，避免二次请求） */
  m3u8Text?: string;
  /**
   * 任一层播放列表直连被浏览器拦下（reject，不是中止或超时）、而代理回了 2xx（1 MB 截断也算）：
   * 源站没开跨域，宿站 hls.js 读不到。列表照旧走完，只在结果里带上这个标记。
   */
  corsBlocked?: true;
}

/**
 * FLV 轻读结果：
 * - `timedOut`：超时或被中止；
 * - `statusVia`：状态码的来源（`direct` = 直连确认，404 / 410 可判失效；`proxy` = 直连被拦后经代理拿到，可能是 geo-404，不判失效）；
 * - `httpStatus`：直连拿到的状态码（拿到什么都原样带回），或直连被拦后代理回的非 2xx 状态码；
 * - `corsBlocked`：直连被拦、代理回了 2xx，即源站没开跨域；
 * - `unreadable`：读不到——直连与代理都拒绝（reject），或直连 2xx 但响应体读不出结论（不可流式读 / 读流中断），flv.js 同样读不到；
 * - `invalidBody`：直连 2xx 且字节解析判非 FLV（连 9 字节签名都过不了才算非法体；签名已过、后续截断归 `unreadable` 读不到），宿站 flv.js 播不了这个响应；
 * - `duration` / `isLive`：直连拿到 2xx 合法 FLV 响应时，从开头 ≤16 KiB 的 AMF0 `onMetaData` 解出的点播时长（秒，已取整），或无有效时长时的直播兜底（21600s / `isLive: true`）。
 */
export interface FlvReachabilityResult {
  timedOut?: true;
  statusVia?: "direct" | "proxy";
  httpStatus?: number;
  corsBlocked?: true;
  unreadable?: true;
  invalidBody?: true;
  duration?: number;
  isLive?: boolean;
}

export type FlvHeaderParseResult =
  | { kind: "need_more" }
  | { kind: "not_flv" }
  | { kind: "vod"; duration: number }
  | { kind: "live" };

const amf0TextDecoder = new TextDecoder("utf-8");

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint24BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readFloat64BE(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  return view.getFloat64(0, false);
}

/**
 * 跳过一个 AMF0 值：返回跳过后的偏移；`-1` 表示字节不足，`-2` 表示不支持或损坏。
 */
function skipAmf0Value(
  bytes: Uint8Array,
  valType: number,
  offset: number,
  depth: number,
): number {
  switch (valType) {
    case 0x00: // Number (8B)
      return offset + 8 <= bytes.length ? offset + 8 : -1;
    case 0x01: // Boolean (1B)
      return offset + 1 <= bytes.length ? offset + 1 : -1;
    case 0x02: {
      // String (UI16 len + bytes)
      if (offset + 2 > bytes.length) return -1;
      const len = readUint16BE(bytes, offset);
      return offset + 2 + len <= bytes.length ? offset + 2 + len : -1;
    }
    case 0x05: // Null
    case 0x06: // Undefined
      return offset;
    case 0x07: // Reference (UI16)
      return offset + 2 <= bytes.length ? offset + 2 : -1;
    case 0x0b: // Date (8B double + 2B tz)
      return offset + 10 <= bytes.length ? offset + 10 : -1;
    case 0x0c: // Long String
    case 0x0f: {
      // XML Document
      if (offset + 4 > bytes.length) return -1;
      const len = readUint32BE(bytes, offset);
      return offset + 4 + len <= bytes.length ? offset + 4 + len : -1;
    }
    case 0x03: // Object
    case 0x08: {
      // ECMA Array
      if (depth >= AMF0_MAX_DEPTH) return -2;
      let pos = offset;
      if (valType === 0x08) {
        if (pos + 4 > bytes.length) return -1;
        pos += 4;
      }
      for (let i = 0; i < AMF0_MAX_PROPS; i++) {
        if (pos + 2 > bytes.length) return -1;
        const keyLen = readUint16BE(bytes, pos);
        pos += 2;
        if (keyLen === 0) {
          if (pos + 1 > bytes.length) return -1;
          return bytes[pos] === 0x09 ? pos + 1 : -2;
        }
        if (pos + keyLen + 1 > bytes.length) return -1;
        pos += keyLen;
        const propType = bytes[pos++];
        const next = skipAmf0Value(bytes, propType, pos, depth + 1);
        if (next < 0) return next;
        pos = next;
      }
      return -2;
    }
    case 0x0a: {
      // Strict Array
      if (depth >= AMF0_MAX_DEPTH) return -2;
      if (offset + 4 > bytes.length) return -1;
      const count = readUint32BE(bytes, offset);
      if (count > AMF0_MAX_ARRAY_LEN) return -2;
      let pos = offset + 4;
      for (let i = 0; i < count; i++) {
        if (pos + 1 > bytes.length) return -1;
        const itemType = bytes[pos++];
        const next = skipAmf0Value(bytes, itemType, pos, depth + 1);
        if (next < 0) return next;
        pos = next;
      }
      return pos;
    }
    default:
      return -2;
  }
}

/**
 * 从 ScriptData 标签体解析 AMF0 `onMetaData` 的 `duration` 字段。
 * 只要读到有效 `duration` 立即返回，不必等尾部可能很大的 `keyframes` 数组。
 */
function parseAmf0OnMetaDataDuration(
  payload: Uint8Array,
  tagComplete: boolean,
): "not_metadata" | FlvHeaderParseResult {
  const doneOrNeedMore = (): FlvHeaderParseResult =>
    tagComplete ? { kind: "live" } : { kind: "need_more" };

  if (payload.length < 3) return doneOrNeedMore();
  if (payload[0] !== 0x02) return "not_metadata";
  const nameLen = readUint16BE(payload, 1);
  if (3 + nameLen > payload.length) return doneOrNeedMore();
  const eventName = amf0TextDecoder.decode(payload.subarray(3, 3 + nameLen));
  if (eventName !== "onMetaData") return "not_metadata";

  let pos = 3 + nameLen;
  if (pos >= payload.length) return doneOrNeedMore();
  const containerType = payload[pos++];
  if (containerType === 0x08) {
    if (pos + 4 > payload.length) return doneOrNeedMore();
    pos += 4;
  } else if (containerType !== 0x03) {
    return { kind: "live" };
  }

  for (let i = 0; i < AMF0_MAX_PROPS; i++) {
    if (pos + 2 > payload.length) return doneOrNeedMore();
    const keyLen = readUint16BE(payload, pos);
    pos += 2;
    if (keyLen === 0) {
      if (pos + 1 > payload.length) return doneOrNeedMore();
      return { kind: "live" };
    }
    if (pos + keyLen + 1 > payload.length) return doneOrNeedMore();
    const key = amf0TextDecoder.decode(payload.subarray(pos, pos + keyLen));
    pos += keyLen;
    const valType = payload[pos++];

    if (key === "duration" && valType === 0x00) {
      if (pos + 8 > payload.length) return doneOrNeedMore();
      const raw = readFloat64BE(payload, pos);
      if (Number.isFinite(raw) && raw > 0 && raw <= MAX_DIRECT_MEDIA_DURATION) {
        return { kind: "vod", duration: Math.max(1, Math.round(raw)) };
      }
      return { kind: "live" };
    }

    const next = skipAmf0Value(payload, valType, pos, 1);
    if (next === -1) return doneOrNeedMore();
    if (next === -2) return { kind: "live" };
    pos = next;
  }

  return { kind: "live" };
}

/**
 * 解析 FLV 响应开头字节中的时长信息：
 * - 非 `FLV\x01` 头返回 `not_flv`；
 * - 在 `onMetaData` 中读到 `(0, 24h]` 有限时长返回 `vod`（已取整，最小 1 秒）；
 * - 合法 FLV 头但无有效点播时长（`duration === 0`、缺 `duration`、或直接以音视频 tag 开头）返回 `live`；
 * - 字节尚不足以判定时返回 `need_more`（`isFinal` 为 true 时不返回 `need_more`）。
 */
export function parseFlvHeaderDuration(
  bytes: Uint8Array,
  isFinal: boolean = false,
): FlvHeaderParseResult {
  const sig = [0x46, 0x4c, 0x56]; // "FLV"
  const checkLen = Math.min(bytes.length, 3);
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] !== sig[i]) return { kind: "not_flv" };
  }
  if (bytes.length < 9) {
    return isFinal ? { kind: "not_flv" } : { kind: "need_more" };
  }
  if (bytes[3] !== 0x01) return { kind: "not_flv" };

  const dataOffset = readUint32BE(bytes, 5);
  if (dataOffset < 9 || dataOffset > FLV_HEADER_MAX_BYTES) {
    return { kind: "not_flv" };
  }

  let pos = dataOffset + 4; // 跳过 PreviousTagSize0
  for (let tagIndex = 0; tagIndex < 4; tagIndex++) {
    if (bytes.length < pos + 11) {
      return isFinal ? { kind: "live" } : { kind: "need_more" };
    }
    const tagType = bytes[pos] & 0x1f;
    const dataSize = readUint24BE(bytes, pos + 1);
    if (tagType === 8 || tagType === 9) {
      // 首个有效 tag 直接是音频/视频：常见 HTTP-FLV 直播流无 onMetaData
      return { kind: "live" };
    }
    if (tagType !== 18) {
      return tagIndex === 0 ? { kind: "not_flv" } : { kind: "live" };
    }

    const payloadStart = pos + 11;
    const payloadEnd = payloadStart + dataSize;
    const tagComplete = isFinal || bytes.length >= payloadEnd;
    const payload = bytes.subarray(
      payloadStart,
      Math.min(bytes.length, payloadEnd),
    );
    const meta = parseAmf0OnMetaDataDuration(payload, tagComplete);
    if (meta !== "not_metadata") return meta;

    if (bytes.length < payloadEnd + 4) {
      return isFinal ? { kind: "live" } : { kind: "need_more" };
    }
    pos = payloadEnd + 4;
  }

  return { kind: "live" };
}

/**
 * 从直连 2xx FLV 响应流中增量读取开头 ≤16 KiB 解析时长，拿到结论或达上限后立即取消流（不下载整文件、不挂死直播流）。
 * 返回 `notFlv: true` 表示字节解析判非 FLV（invalid）；除此之外的空结果（无 reader、读流抛错、
 * 读头 catch）是「读不出结论」，由调用方按读不到（unreadable）归类，不与非法体混谈。
 */
async function readFlvHeaderDuration(
  res: Response,
  signal: AbortSignal,
): Promise<
  | { timedOut: true }
  | {
      timedOut?: undefined;
      duration?: number;
      isLive?: boolean;
      /** 字节解析判非 FLV（区别于无 reader / 读流失败等「读不出结论」的空结果） */
      notFlv?: true;
    }
> {
  if (typeof res.body?.getReader !== "function") {
    res.body?.cancel?.().catch(() => {});
    return {};
  }

  const reader = res.body.getReader();
  let resolveAbort!: () => void;
  const abortedPromise = new Promise<{ value: undefined; done: true }>(
    (resolve) => {
      resolveAbort = () => resolve({ value: undefined, done: true });
    },
  );
  const onAbort = () => {
    reader.cancel().catch(() => {});
    resolveAbort();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const chunks: Uint8Array[] = [];
  let total = 0;

  const concat = (): Uint8Array => {
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  };

  try {
    while (total < FLV_HEADER_MAX_BYTES) {
      if (signal.aborted) return { timedOut: true };
      const { value, done } = await Promise.race([
        reader.read(),
        abortedPromise,
      ]);
      if (signal.aborted) return { timedOut: true };
      if (value && value.byteLength > 0) {
        const remain = FLV_HEADER_MAX_BYTES - total;
        const slice =
          value.byteLength > remain ? value.subarray(0, remain) : value;
        chunks.push(slice);
        total += slice.byteLength;
      }
      const isFinal = done || total >= FLV_HEADER_MAX_BYTES;
      const parsed = parseFlvHeaderDuration(concat(), isFinal);
      if (parsed.kind === "vod") {
        return { duration: parsed.duration, isLive: false };
      }
      if (parsed.kind === "live") {
        return { duration: LIVE_STREAM_DEFAULT_DURATION, isLive: true };
      }
      if (parsed.kind === "not_flv" || isFinal) {
        return parsed.kind === "not_flv" ? { notFlv: true } : {};
      }
    }
    return {};
  } catch (err) {
    if (signal.aborted || isAbortLikeError(err)) {
      return { timedOut: true };
    }
    // 已拿到 2xx 响应头（说明跨域是开的），读头失败属「读不出结论」，交给调用方按读不到归类
    return {};
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader.cancel().catch(() => {});
  }
}

export interface MediaProbeOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  corsProxy?: string;
}

/**
 * 代理基址白名单：只认 Environment 异步写入的两个已知 SCF 节点（2026-12-07 审查 #10）。
 * 页面脚本运行期改写 `window.iirosemedia.cors` 为任意地址会被这里拦下、回退默认节点——
 * 平台 API 流量走 `SendFetch` 静态常量本就免疫，此守卫覆盖直链探测这一唯一实时读取点。
 */
const TRUSTED_PROXY_URLS: ReadonlySet<string> = new Set([
  SendFetch.cncors,
  SendFetch.malaysiacors,
]);

export function getEffectiveCorsProxy(): string {
  const override =
    typeof window !== "undefined" ? window.iirosemedia?.cors : undefined;
  return typeof override === "string" && TRUSTED_PROXY_URLS.has(override)
    ? override
    : // 回退用 cncors 常量而非 SendFetch.cors：两者同值（广州），但 cncors 语义上是
      // 纯节点常量，避免把「可配置默认」与「固定节点」混用；白名单见上方注释（对抗 #10）
      SendFetch.cncors;
}

export function buildCorsProxyUrl(
  targetUrl: string,
  corsProxy: string = getEffectiveCorsProxy(),
  maxBytes?: number,
): string {
  const base = `${corsProxy}${encodeURIComponent(targetUrl)}`;
  if (maxBytes === undefined) return base;
  return corsProxy.includes("?") ? `${base}&maxBytes=${maxBytes}` : base;
}

export function parseHttpUrl(
  raw: string | null | undefined,
): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    // 非法地址按缺失处理
  }
  return undefined;
}

export function parsePositiveInt(
  raw: string | null | undefined,
): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  if (externalSignal?.aborted) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  };
  const onExternalAbort = () => {
    cleanup();
    controller.abort();
  };
  const timer = setTimeout(() => {
    cleanup();
    controller.abort();
  }, timeoutMs);
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  return { signal: controller.signal, cleanup };
}

/**
 * 直连 m3u8 正文读取（1 MiB 封顶，与代理路径同值，维护者 2026-12-07 决定）：
 * 无长度声明时流式封顶，读满上限立即 cancel（不再继续拉）。
 * 返回 undefined 表示超过上限（按读不到处理）；读取异常原样抛出，由调用方归类。
 */
async function readM3U8TextCapped(
  res: Response,
  maxBytes: number,
): Promise<string | undefined> {
  const reader = res.body?.getReader?.();
  if (!reader) {
    // 无 ReadableStream 的响应（部分测试桩）：退回 text()，按编码后字节数封顶（字符数对多字节正文会低估 2–3 倍）
    const text = await res.text();
    return new TextEncoder().encode(text).length > maxBytes ? undefined : text;
  }
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      if (!value?.byteLength) continue;
      const remaining = maxBytes - received;
      if (value.byteLength > remaining) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      received += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function extractMasterStreamUri(text: string): string | null {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const candidate = lines[j].trim();
      if (!candidate || candidate.startsWith("#")) continue;
      return candidate;
    }
  }
  return null;
}

function sumExtInfDuration(text: string): number {
  let total = 0;
  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("#EXTINF:")) continue;
    const durationPart = line.substring(8).split(",")[0];
    const d = parseFloat(durationPart);
    if (Number.isFinite(d) && d > 0) {
      total += d;
    }
  }
  return total;
}

interface M3U8FetchOutcome {
  ok: boolean;
  text?: string;
  baseUrl?: string;
  status?: number;
  /** status 的传输来源：直连确认才允许判失效（经代理拿到的可能是 geo-404） */
  statusVia?: "direct" | "proxy";
  timedOut?: boolean;
  /** 直连被拦、代理回了 2xx（截断时 ok 为 false 也带着） */
  corsBlocked?: true;
}

/** 随 walkM3U8 一路传下去的标记：任一层记下，probeM3U8 走完列表再并进结果 */
interface M3U8WalkFlags {
  corsBlocked: boolean;
}

export class ParseMediaMetaData {
  /**
   * 富探测：解析 m3u8 时长与直播态（直连失败回退 SCF 代理、Master ≤3 层、无 ENDLIST 判直播 21600s）
   */
  public static async probeM3U8(
    url: string,
    options: MediaProbeOptions = {},
  ): Promise<MediaDurationProbeResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_MEDIA_PROBE_TIMEOUT_MS;
    if (options.signal?.aborted || timeoutMs <= 0) {
      return { duration: 0, isLive: false, timedOut: true };
    }

    const corsProxy = options.corsProxy ?? getEffectiveCorsProxy();
    const { signal, cleanup } = createTimeoutSignal(timeoutMs, options.signal);
    const flags: M3U8WalkFlags = { corsBlocked: false };

    try {
      const result = await this.walkM3U8(
        url,
        0,
        new Set<string>(),
        signal,
        corsProxy,
        flags,
      );
      // 列表走完才并进标记、不提前返回：getM3U8Duration 照旧靠代理拿到时长，判不判没开跨域由调用方定
      return flags.corsBlocked ? { ...result, corsBlocked: true } : result;
    } finally {
      cleanup();
    }
  }

  private static async fetchM3U8Text(
    url: string,
    signal: AbortSignal,
    corsProxy: string,
  ): Promise<M3U8FetchOutcome> {
    if (signal.aborted) return { ok: false, timedOut: true };

    // 1. 优先直连。直连 reject（不是中止或超时）说明浏览器拿不到任何响应：没开跨域、
    //    跳转链上有一跳没开跨域、https 页面里读 http:// 都是这样。只要拿到 HTTP 状态，跨域就是开的
    let directBlocked = false;
    let directRes: Response | undefined;
    try {
      directRes = await fetch(url, { signal });
    } catch (err) {
      if (signal.aborted || isAbortLikeError(err)) {
        return { ok: false, timedOut: true };
      }
      directBlocked = true;
    }

    if (directRes) {
      if (directRes.ok) {
        // 直连 1 MiB 封顶（与代理路径同值）：读前先校验 content-length，超限不拉正文
        const declared = parsePositiveInt(
          directRes.headers?.get?.("content-length"),
        );
        if (declared !== undefined && declared > M3U8_PROXY_MAX_BYTES) {
          directRes.body?.cancel?.().catch(() => {});
          return { ok: false };
        }
        try {
          const text = await readM3U8TextCapped(
            directRes,
            M3U8_PROXY_MAX_BYTES,
          );
          // 实读超过 1 MiB：读满即 cancel、不再继续拉，也不经代理把超限列表再拉一遍
          if (text !== undefined) {
            return {
              ok: true,
              text,
              baseUrl: directRes.url || url,
            };
          }
          return { ok: false };
        } catch (err) {
          if (signal.aborted || isAbortLikeError(err)) {
            return { ok: false, timedOut: true };
          }
          // 拿到了响应、读正文失败：跨域是开的，照旧回退代理，不记被拦
        }
      } else if (directRes.status === 404 || directRes.status === 410) {
        return { ok: false, status: directRes.status, statusVia: "direct" };
      }
    }

    if (signal.aborted) return { ok: false, timedOut: true };

    // 2. 回退 CORS 代理
    let proxyRes: Response;
    try {
      const proxyUrl = buildCorsProxyUrl(url, corsProxy, M3U8_PROXY_MAX_BYTES);
      proxyRes = await fetch(proxyUrl, { signal });
    } catch (err) {
      if (signal.aborted || isAbortLikeError(err)) {
        return { ok: false, timedOut: true };
      }
      return { ok: false };
    }
    if (!proxyRes.ok) {
      return { ok: false, status: proxyRes.status, statusVia: "proxy" };
    }

    // 代理回 2xx 就算读得到（被 1 MB 截断也算）：直连又被拦了，说明源站没开跨域
    const blocked = directBlocked ? { corsBlocked: true as const } : {};
    if (proxyRes.headers?.get?.("x-proxy-truncated") === "1") {
      return { ok: false, ...blocked };
    }
    let text: string;
    try {
      text = await proxyRes.text();
    } catch (err) {
      if (signal.aborted || isAbortLikeError(err)) {
        return { ok: false, timedOut: true };
      }
      return { ok: false, ...blocked };
    }
    // 代理跟随了跳转时，相对路径按它回的最终地址（X-Final-Url）解析；没有这个头或不是 http(s) 就按原地址
    const baseUrl = parseHttpUrl(proxyRes.headers?.get?.("x-final-url")) ?? url;
    return {
      ok: true,
      text,
      baseUrl,
      ...blocked,
    };
  }

  private static async walkM3U8(
    url: string,
    depth: number,
    visited: Set<string>,
    signal: AbortSignal,
    corsProxy: string,
    flags: M3U8WalkFlags,
    collectedTexts: string[] = [],
  ): Promise<MediaDurationProbeResult> {
    if (signal.aborted) {
      return { duration: 0, isLive: false, timedOut: true };
    }
    if (visited.has(url)) {
      return { duration: 0, isLive: false, timedOut: false, failed: true };
    }
    visited.add(url);

    const fetched = await this.fetchM3U8Text(url, signal, corsProxy);
    // 主列表、子列表任一层被拦都记下；列表照旧往下走
    if (fetched.corsBlocked) flags.corsBlocked = true;
    if (fetched.timedOut || signal.aborted) {
      return { duration: 0, isLive: false, timedOut: true };
    }
    if (!fetched.ok || typeof fetched.text !== "string") {
      return {
        duration: 0,
        isLive: false,
        timedOut: false,
        httpStatus: fetched.status,
        statusVia: fetched.statusVia,
        failed: true,
      };
    }

    const text = fetched.text;

    // 1. Master Playlist：精确取 #EXT-X-STREAM-INF 后下一条非注释 URI，限制递归深度 ≤ 3 层
    if (/^#EXT-X-STREAM-INF\b/m.test(text)) {
      if (depth >= MAX_M3U8_REDIRECT_DEPTH) {
        return { duration: 0, isLive: false, timedOut: false, failed: true };
      }
      const subUri = extractMasterStreamUri(text);
      if (!subUri) {
        return { duration: 0, isLive: false, timedOut: false, failed: true };
      }
      let fullSubUrl: string;
      try {
        fullSubUrl = new URL(subUri, fetched.baseUrl || url).href;
      } catch {
        return { duration: 0, isLive: false, timedOut: false, failed: true };
      }
      return this.walkM3U8(
        fullSubUrl,
        depth + 1,
        visited,
        signal,
        corsProxy,
        flags,
        [...collectedTexts, text],
      );
    }

    // 2. Media Playlist：区分 VOD 与直播流
    const isVod =
      /^#EXT-X-ENDLIST\b/m.test(text) ||
      /^#EXT-X-PLAYLIST-TYPE\s*:\s*VOD\b/im.test(text);
    const hasMediaTags =
      /^#EXTINF:/m.test(text) ||
      /^#EXT-X-TARGETDURATION:/m.test(text) ||
      /^#EXT-X-MEDIA-SEQUENCE:/m.test(text);
    const combinedText =
      collectedTexts.length > 0 ? [...collectedTexts, text].join("\n") : text;

    if (isVod) {
      const total = sumExtInfDuration(text);
      const duration = total > 0 ? Math.max(1, Math.round(total)) : 0;
      return {
        duration,
        isLive: false,
        timedOut: false,
        m3u8Text: combinedText,
      };
    }

    if (hasMediaTags) {
      // 缺少 #EXT-X-ENDLIST 且非 VOD 声明：判定为直播流，按 6 小时上限不累加滑动窗口
      return {
        duration: LIVE_STREAM_DEFAULT_DURATION,
        isLive: true,
        timedOut: false,
        m3u8Text: combinedText,
      };
    }

    return { duration: 0, isLive: false, timedOut: false, failed: true };
  }

  /**
   * 兼容旧签名（影视平台逐集取时长）：累加 `#EXTINF` 取整（秒），读取失败返回 0。
   * 缺 `#EXT-X-ENDLIST` 的列表也照样累加、合计为 0 时返回 0：直播判定（21600）只留给直链 `@` 点播，
   * 漏写 ENDLIST 的剧集不能按 6 小时点播。
   */
  public static async getM3U8Duration(url: string): Promise<number> {
    try {
      const result = await this.probeM3U8(url);
      if (!result.isLive) return result.duration;
      const total = sumExtInfDuration(result.m3u8Text ?? "");
      return total > 0 ? Math.max(1, Math.round(total)) : 0;
    } catch (e) {
      console.error("解析m3u8时长失败", e);
      return 0;
    }
  }

  /**
   * FLV 轻读：宿站 flv.js 要求源站开跨域，且宿站收到 `d: 0` 会立即停播，这里最多做两次请求。
   * 1. 直连原地址一次：不带 `Range`（和 flv.js 的首个请求一样是不带自定义头的 GET；带上部分浏览器会先发预检，
   *    只对 GET 开了跨域的源会被误判成没开跨域）。2xx 时顺手读开头 ≤16 KiB 解析 AMF0 `onMetaData` 时长（点播取整、
   *    无有效时长的合法 FLV 按直播 21600s），拿到结论立即取消响应体（直播 FLV 不一直读）；字节解析判非 FLV 带
   *    `invalidBody`、读不出结论（响应体不可流式读 / 读流中断）带 `unreadable`（判定层都拦下，不再按 `d: 0` 发出）；
   *    非 2xx 直接取消并原样带回状态码（`statusVia: "direct"`）。
   * 2. 只在直连 reject 时经代理查一次（`maxBytes=1` + `Range: bytes=0-0`）：代理 2xx 记没开跨域，
   *    其他状态带回状态码（`statusVia: "proxy"`，仅 direct 确认的 404 / 410 才可判失效），reject 记 `unreadable`（双拒）。
   * 中止或超时一律返回 `timedOut`。
   */
  public static async probeFlvReachability(
    url: string,
    options: MediaProbeOptions = {},
  ): Promise<FlvReachabilityResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_MEDIA_PROBE_TIMEOUT_MS;
    if (options.signal?.aborted || timeoutMs <= 0) {
      return { timedOut: true };
    }

    const corsProxy = options.corsProxy ?? getEffectiveCorsProxy();
    const { signal, cleanup } = createTimeoutSignal(timeoutMs, options.signal);

    try {
      let directRes: Response | undefined;
      try {
        directRes = await fetch(url, { signal });
      } catch (err) {
        if (signal.aborted || isAbortLikeError(err)) {
          return { timedOut: true };
        }
        // 直连被拦、拿不到任何响应：经代理确认源站读不读得到
      }

      if (directRes) {
        if (!directRes.ok) {
          directRes.body?.cancel?.().catch(() => {});
          return { httpStatus: directRes.status, statusVia: "direct" };
        }
        const header = await readFlvHeaderDuration(directRes, signal);
        if (header.timedOut) return { timedOut: true };
        if (header.duration !== undefined) {
          return {
            httpStatus: directRes.status,
            statusVia: "direct",
            duration: header.duration,
            isLive: header.isLive,
          };
        }
        if (header.notFlv) {
          // 2xx 且字节解析判非 FLV：内容不是 FLV（invalidBody），交给判定层拦下
          return {
            httpStatus: directRes.status,
            statusVia: "direct",
            invalidBody: true,
          };
        }
        // 2xx 但读不出结论（响应体不可流式读 / 读流中断）：读不到，不误标非法体
        return {
          httpStatus: directRes.status,
          statusVia: "direct",
          unreadable: true,
        };
      }

      try {
        const proxyRes = await fetch(buildCorsProxyUrl(url, corsProxy, 1), {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal,
        });
        proxyRes.body?.cancel?.().catch(() => {});
        return proxyRes.ok
          ? { corsBlocked: true }
          : { httpStatus: proxyRes.status, statusVia: "proxy" };
      } catch (err) {
        if (signal.aborted || isAbortLikeError(err)) {
          return { timedOut: true };
        }
        // 直连与代理都拒绝：谁也读不到这个流（flv.js 同样读不到）
        return { unreadable: true };
      }
    } finally {
      cleanup();
    }
  }

  private static probeMediaElement(
    tag: "audio" | "video",
    url: string,
    options: MediaProbeOptions = {},
  ): Promise<MediaDurationProbeResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_MEDIA_PROBE_TIMEOUT_MS;
    if (options.signal?.aborted || timeoutMs <= 0) {
      return Promise.resolve({ duration: 0, isLive: false, timedOut: true });
    }

    return new Promise((resolve) => {
      const el = document.createElement(tag);
      el.muted = true;
      el.preload = "metadata";

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        options.signal?.removeEventListener("abort", onAbort);
        el.onloadedmetadata = null;
        el.onerror = null;
        try {
          el.pause?.();
        } catch {
          /* jsdom ignore */
        }
        el.removeAttribute("src");
        try {
          el.load?.();
        } catch {
          /* jsdom ignore */
        }
      };

      const settle = (result: MediaDurationProbeResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const onAbort = () => {
        settle({ duration: 0, isLive: false, timedOut: true });
      };

      el.onloadedmetadata = () => {
        const rawDuration = el.duration;
        if (rawDuration === Infinity) {
          settle({
            duration: LIVE_STREAM_DEFAULT_DURATION,
            isLive: true,
            timedOut: false,
          });
          return;
        }
        if (Number.isFinite(rawDuration) && rawDuration > 0) {
          settle({
            duration: Math.max(1, Math.round(rawDuration)),
            isLive: false,
            timedOut: false,
          });
          return;
        }
        settle({ duration: 0, isLive: false, timedOut: false, failed: true });
      };

      el.onerror = () => {
        console.error(
          tag === "audio" ? "解析音频时长失败" : "解析视频时长失败",
          url,
        );
        settle({ duration: 0, isLive: false, timedOut: false, failed: true });
      };

      timer = setTimeout(() => {
        settle({ duration: 0, isLive: false, timedOut: true });
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });
      el.src = url;
    });
  }

  /**
   * 富探测：获取普通音频或持续音频流的时长与直播态（Infinity 判直播 21600s，超时清理 src）
   */
  public static probeAudioDuration(
    url: string,
    options?: MediaProbeOptions,
  ): Promise<MediaDurationProbeResult> {
    return this.probeMediaElement("audio", url, options);
  }

  /**
   * 富探测：获取普通视频或持续视频流的时长与直播态（超时清理 src）
   */
  public static probeVideoDuration(
    url: string,
    options?: MediaProbeOptions,
  ): Promise<MediaDurationProbeResult> {
    return this.probeMediaElement("video", url, options);
  }

  /**
   * 兼容旧签名：获取普通音频文件 (MP3/OGG/WAV) 的时长
   */
  public static getAudioDuration = async (
    url: string,
    options?: MediaProbeOptions,
  ): Promise<number> => {
    const result = await ParseMediaMetaData.probeAudioDuration(url, options);
    return result.duration;
  };

  /**
   * 兼容旧签名：获取普通视频文件 (MP4/WebM) 的时长
   */
  public static getVideoDuration = async (
    url: string,
    options?: MediaProbeOptions,
  ): Promise<number> => {
    const result = await ParseMediaMetaData.probeVideoDuration(url, options);
    return result.duration;
  };
}
