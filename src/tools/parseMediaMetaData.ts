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

export interface MediaDurationProbeResult {
  duration: number;
  isLive: boolean;
  timedOut: boolean;
  /** HTTP 状态码（仅 fetch 路径可获得，例如 404 / 410） */
  httpStatus?: number;
  /** 非超时但未能读出有效元信息 */
  failed?: boolean;
  /** M3U8 播放列表原始文本（经 Master 跳转时合并各层 Master 与最终 Media 文本，供下游 13.3 提取 #EXT-X-MEDIA / #EXTINF 元数据，避免二次请求） */
  m3u8Text?: string;
  /**
   * 任一层播放列表直连被浏览器拦下（reject，不是中止或超时）、而代理回了 2xx（1 MB 截断也算）：
   * 源站没开跨域，宿站 hls.js 读不到（Entry 9）。列表照旧走完，只在结果里带上这个标记。
   */
  corsBlocked?: true;
}

/**
 * FLV 轻读结果（Entry 9）：
 * - `timedOut`：超时或被中止；
 * - `httpStatus`：直连拿到的状态码（拿到什么都原样带回），或直连被拦后代理回的非 2xx 状态码；
 * - `corsBlocked`：直连被拦、代理回了 2xx，即源站没开跨域。
 * 直连被拦、代理也 reject 时三项都没有。
 */
export interface FlvReachabilityResult {
  timedOut?: true;
  httpStatus?: number;
  corsBlocked?: true;
}

export interface MediaProbeOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  corsProxy?: string;
}

export function getEffectiveCorsProxy(): string {
  if (typeof window !== "undefined" && window.iirosemedia?.cors) {
    return window.iirosemedia.cors;
  }
  return SendFetch.cors;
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

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const flags: M3U8WalkFlags = { corsBlocked: false };

    try {
      const result = await this.walkM3U8(
        url,
        0,
        new Set<string>(),
        controller.signal,
        corsProxy,
        flags,
      );
      // 列表走完才并进标记、不提前返回：getM3U8Duration 照旧靠代理拿到时长，判不判没开跨域由调用方定
      return flags.corsBlocked ? { ...result, corsBlocked: true } : result;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onExternalAbort);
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
        try {
          const text = await directRes.text();
          return {
            ok: true,
            text,
            baseUrl: directRes.url || url,
          };
        } catch (err) {
          if (signal.aborted || isAbortLikeError(err)) {
            return { ok: false, timedOut: true };
          }
          // 拿到了响应、读正文失败：跨域是开的，照旧回退代理，不记被拦
        }
      } else if (directRes.status === 404 || directRes.status === 410) {
        return { ok: false, status: directRes.status };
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
      return { ok: false, status: proxyRes.status };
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
    const finalUrl = proxyRes.headers?.get?.("x-final-url");
    let baseUrl = url;
    try {
      const parsed = finalUrl ? new URL(finalUrl) : undefined;
      if (parsed?.protocol === "http:" || parsed?.protocol === "https:") {
        baseUrl = parsed.href;
      }
    } catch {
      // 不是合法地址：当作没有这个头
    }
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
   * FLV 轻读（Entry 9）：宿站 flv.js 要求源站开跨域，这里只做两次请求。
   * 1. 直连原地址一次：不带 `Range`（和 flv.js 的首个请求一样是不带自定义头的 GET；带上部分浏览器会先发预检，
   *    只对 GET 开了跨域的源会被误判成没开跨域），拿到响应头就取消响应体（直播 FLV 不一直读），拿到什么状态都原样带回。
   * 2. 只在直连 reject 时经代理查一次（`maxBytes=1` + `Range: bytes=0-0`）：代理 2xx 记没开跨域，
   *    其他状态带回状态码，reject 返回空结果。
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
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      try {
        const directRes = await fetch(url, { signal });
        directRes.body?.cancel?.().catch(() => {});
        return { httpStatus: directRes.status };
      } catch (err) {
        if (signal.aborted || isAbortLikeError(err)) {
          return { timedOut: true };
        }
        // 直连被拦、拿不到任何响应：经代理确认源站读不读得到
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
          : { httpStatus: proxyRes.status };
      } catch (err) {
        if (signal.aborted || isAbortLikeError(err)) {
          return { timedOut: true };
        }
        return {};
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onExternalAbort);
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
