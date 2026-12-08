import {
  buildCorsProxyUrl,
  createTimeoutSignal,
  DEFAULT_MEDIA_PROBE_TIMEOUT_MS,
  getEffectiveCorsProxy,
  isAbortLikeError,
  parseHttpUrl,
  ParseMediaMetaData,
  parsePositiveInt,
} from "./parseMediaMetaData";

declare const GM_xmlhttpRequest: any;

export interface ExtractedUrlInfo {
  url: string;
  titleHint?: string;
  originalInput: string;
}

export type DirectMediaFormat =
  | "mp3"
  | "wav"
  | "m4a"
  | "ogg"
  | "oga"
  | "opus"
  | "flac"
  | "aac"
  | "weba"
  | "mp4"
  | "m3u8"
  | "webm"
  | "flv"
  | "mov"
  | "m4v"
  | "mkv"
  | "audio"
  | "video";

/**
 * 房间里播不了、要在发送前拦下的原因：
 * - `cors`：HLS / FLV 直连被浏览器拦下、代理读得到，即源站没开跨域，宿站 hls.js / flv.js 读不到；
 * - `gone`：直连确认读到 404 / 410，已失效（经代理拿到的不算——机房出口 IP 可能 geo-404 误杀可播直链）；
 * - `unreadable`：直连与代理都读不到（双拒、经代理 404/410、列表无媒体标签、超 1 MiB 上限），照发必是死点播；
 * - `invalid`：直连 2xx 但内容解不出合法媒体体（如非 FLV 字节），宿站播放器播不了这个响应；
 * - `unsupported`：宿站/浏览器明确不支持的媒体格式（如 MPD / WMA / WMV / AVI 等）。
 */
export type DirectMediaBlock =
  | { reason: "cors" }
  | { reason: "gone"; status: 404 | 410 }
  | { reason: "unreadable" }
  | { reason: "invalid" }
  | { reason: "unsupported"; format?: string };

export interface DirectMediaProbeResult {
  isMedia: boolean;
  type?: "music" | "video";
  duration?: number;
  timedOut?: boolean;
  /** 实际传给宿站播放器的 URL（按宿站分发规则补齐 #ext=.xxx） */
  playbackUrl?: string;
  /** 是否为直播流或持续音频流 */
  isLive?: boolean;
  /** 识别到的格式标识 */
  format?: DirectMediaFormat;
  /** 探测阶段拿到的 HTTP 元信息（供下游元数据与容器解析消费） */
  contentType?: string;
  contentDisposition?: string;
  contentLength?: number;
  /** 明确收到的 HTTP 状态码（如 404/410） */
  httpStatus?: number;
  /** 已拉取的 M3U8 文本（供下游提取标题，零重复拉取） */
  m3u8Text?: string;
  /** 有值时不发卡片和 `&1`，也不交还宿站，只提示点播者（此时 isMedia 为 false） */
  blocked?: DirectMediaBlock;
}

const SHORT_LINK_HOSTS = new Set([
  "b23.tv",
  "www.b23.tv",
  "163cn.tv",
  "www.163cn.tv",
]);

/** GM 短链请求的连接超时：只注册 ontimeout 不设 timeout 字段时，连接僵死永不 settle */
const GM_SHORT_LINK_TIMEOUT_MS = 5000;

/** 短链三级解析（GM 5s + b23.wtf 4s + 代理 5s）最坏串行约 14 秒，加余量整体兜底 ~16 秒 */
const SHORT_LINK_OVERALL_TIMEOUT_MS = 16000;

/** 无扩展名直链 HEAD 被这些状态拒绝时，降级为 Range: bytes=0-0 的 GET 探测（429 与 500/502/503 为 2026-12-07 扩充） */
const HEAD_FALLBACK_STATUSES = new Set([
  403, 404, 405, 429, 500, 502, 503, 501,
]);

const UNSUPPORTED_MIME_RULES: ReadonlyArray<readonly [string, string]> = [
  ["dash+xml", "DASH"],
  ["mpeg.dash", "DASH"],
  ["wma", "WMA"],
  ["x-ms-wmv", "WMV"],
  ["x-msvideo", "AVI"],
  ["video/avi", "AVI"],
  ["vnd.rn-realmedia", "RMVB"],
  ["amr", "AMR"],
  ["monkeys-audio", "APE"],
  ["x-ape", "APE"],
  ["audio/ape", "APE"],
  ["x-dsf", "DSF"],
  ["audio/dsf", "DSF"],
  ["x-dff", "DFF"],
  ["audio/dff", "DFF"],
  ["audio/dsd", "DSD"],
  ["audio/midi", "MIDI"],
  ["audio/x-midi", "MIDI"],
];

function stripQueryAndHash(url: string): string {
  return url.split("?")[0].split("#")[0];
}

/** 已失效：只认 404 / 410（401 / 403 可能只是防盗链或签名过期） */
function isGoneStatus(status: number | undefined): status is 404 | 410 {
  return status === 404 || status === 410;
}

function extractContentLength(response: Response): number | undefined {
  // 206 Partial Content 的 Content-Length / X-Proxy-Content-Length 仅是分片长度（如 1 字节），
  // 只能从 Content-Range 读取数字总量；缺失或为 * 时返回 undefined。
  if (response.status === 206) {
    const contentRange = response.headers.get("content-range");
    if (!contentRange) return undefined;
    const match = contentRange.match(/\/(\d+)$/);
    return parsePositiveInt(match?.[1]);
  }
  // 响应被代理截断时，Content-Length 是截断后的字节数，只能信任 X-Proxy-Content-Length。
  const proxyLen = parsePositiveInt(
    response.headers.get("x-proxy-content-length"),
  );
  if (response.headers.get("x-proxy-truncated") === "1") {
    return proxyLen;
  }
  // SCF 函数 URL 网关会改写 HEAD 的 Content-Length 为 0，优先读 X-Proxy-Content-Length。
  if (proxyLen !== undefined) return proxyLen;
  return parsePositiveInt(response.headers.get("content-length"));
}

function matchUnsupportedMime(mime: string): string | undefined {
  return UNSUPPORTED_MIME_RULES.find(([frag]) => mime.includes(frag))?.[1];
}

function inferAudioFormat(mime: string): DirectMediaFormat {
  // 基类型先行：audio/mp4 / audio/webm 等容器不看 codecs 参数，只有 audio/ogg
  // 家族在完整串里带 opus 时按 opus 对待（裸 audio/opus 流走基类型分支同样返回 opus）
  const base = mime.split(";")[0];
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("opus")) return "opus";
  if (base.includes("ogg")) return mime.includes("opus") ? "opus" : "ogg";
  if (base.includes("flac")) return "flac";
  if (base.includes("wav")) return "wav";
  if (base.includes("aac")) return "aac";
  if (base.includes("mp4") || base.includes("m4a")) return "m4a";
  if (base.includes("webm")) return "weba";
  return "audio";
}

function inferVideoFormat(mime: string): DirectMediaFormat {
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime")) return "mov";
  if (mime.includes("m4v")) return "m4v";
  if (mime.includes("matroska")) return "mkv";
  return "video";
}

const HTTP_URL_REGEX =
  /https?:\/\/[^\s"'<>\u4e00-\u9fa5\)\]\}（）《》【】“”‘’，。！？：]+/gi;

const KNOWN_DOMAIN_URL_REGEX =
  /(?:www\.)?(?:bilibili\.com|b23\.tv|music\.163\.com|163cn\.tv)[^\s"'<>\u4e00-\u9fa5\)\]\}（）《》【】“”‘’，。！？：]+/gi;

const TRAILING_URL_PUNCT_REGEX = /[\)\]\}\>,\.;（）《》【】“”‘’，。！？：]+$/;

const BRACKET_PAIRS: ReadonlyArray<[string, string]> = [
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["<", ">"],
  ["（", "）"],
  ["【", "】"],
  ["《", "》"],
  ["「", "」"],
  ["『", "』"],
];

const OPENING_TO_CLOSING = new Map(BRACKET_PAIRS);
const CLOSING_TO_OPENING = new Map(BRACKET_PAIRS.map(([o, c]) => [c, o]));

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) count++;
  }
  return count;
}

function cleanNaturalTitleSegment(rawSegment: string): string {
  let s = rawSegment
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";

  let changed = true;
  while (changed && s.length > 0) {
    changed = false;

    const strippedEdges = s
      .replace(/^[\s,:;.|/\\\-—–~·•'"“”‘’、，。；：]+/, "")
      .replace(/[\s,:;.|/\\\-—–~·•'"“”‘’、，。；：]+$/, "");
    if (strippedEdges !== s) {
      s = strippedEdges;
      changed = true;
      continue;
    }

    const first = s[0];
    const last = s[s.length - 1];
    if (CLOSING_TO_OPENING.has(first)) {
      // 开头出现闭合括号必然未配对，先于计数失衡检查直接剥离
      s = s.slice(1).trim();
      changed = true;
      continue;
    }
    if (OPENING_TO_CLOSING.has(last)) {
      // 结尾出现开启括号必然未配对，先于计数失衡检查直接剥离
      s = s.slice(0, -1).trim();
      changed = true;
      continue;
    }

    const matchingCloseForFirst = OPENING_TO_CLOSING.get(first);
    if (
      matchingCloseForFirst &&
      countChar(s, first) > countChar(s, matchingCloseForFirst)
    ) {
      s = s.slice(1).trim();
      changed = true;
      continue;
    }

    const matchingOpenForLast = CLOSING_TO_OPENING.get(last);
    if (
      matchingOpenForLast &&
      countChar(s, last) > countChar(s, matchingOpenForLast)
    ) {
      s = s.slice(0, -1).trim();
      changed = true;
      continue;
    }
  }

  return /[\p{L}\p{N}]/u.test(s) ? s : "";
}

function collectUrlSpans(text: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  const addMatches = (regex: RegExp) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      const cleaned = m[0].replace(TRAILING_URL_PUNCT_REGEX, "");
      if (!cleaned) continue;
      const start = m.index;
      const end = start + cleaned.length;
      if (
        !spans.some((existing) => start < existing.end && end > existing.start)
      ) {
        spans.push({ start, end });
      }
    }
  };
  addMatches(HTTP_URL_REGEX);
  addMatches(KNOWN_DOMAIN_URL_REGEX);
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

function extractNaturalTitleHint(raw: string): string | undefined {
  const spans = collectUrlSpans(raw);
  if (spans.length === 0) return undefined;

  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      const cleaned = cleanNaturalTitleSegment(raw.slice(cursor, span.start));
      if (cleaned) parts.push(cleaned);
    }
    cursor = span.end;
  }
  if (cursor < raw.length) {
    const cleaned = cleanNaturalTitleSegment(raw.slice(cursor));
    if (cleaned) parts.push(cleaned);
  }

  const joined = parts.join(" ").trim();
  return joined || undefined;
}

export class UrlExtractor {
  /**
   * 常见音视频扩展名正则（支持 .m4v / .opus / .oga；明确不支持的媒体扩展名直接拦下提示，不列 .ts 以免误拦代码链接）
   */
  private static audioExtRegex = /\.(mp3|wav|m4a|ogg|oga|opus|flac|aac|weba)$/i;
  private static videoExtRegex = /\.(mp4|m3u8|webm|flv|mov|m4v|mkv)$/i;
  private static unsupportedExtRegex =
    /\.(mpd|wma|ape|amr|dsf|dff|wmv|avi|rmvb|rm|mid|midi)$/i;
  private static m3u8ExtRegex = /\.m3u8$/i;

  /**
   * 从用户输入的 @ 文本中提取 URL 及可能的标题提示
   */
  public static extract(input: string): ExtractedUrlInfo | null {
    if (!input || !input.startsWith("@")) return null;

    const raw = input.slice(1).trim();
    if (!raw) return null;

    // 1. 优先匹配带协议的 http/https URL，其次匹配未带协议的知名域名 URL
    let url: string | null = null;
    HTTP_URL_REGEX.lastIndex = 0;
    const urlMatch = HTTP_URL_REGEX.exec(raw);
    if (urlMatch) {
      url = urlMatch[0].replace(TRAILING_URL_PUNCT_REGEX, "");
    } else {
      KNOWN_DOMAIN_URL_REGEX.lastIndex = 0;
      const domainMatch = KNOWN_DOMAIN_URL_REGEX.exec(raw);
      if (domainMatch) {
        url = domainMatch[0].replace(TRAILING_URL_PUNCT_REGEX, "");
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
          url = `https://${url}`;
        }
      }
    }

    if (!url) return null;

    // 2. 优先保留显式结构化标题线索（【标题】、《歌名》、分享歌单: xxx），其余提取自然前后缀标题
    let titleHint: string | undefined;
    let naturalSource = raw;
    const isValidStructuredCandidate = (candidate: string): boolean =>
      candidate.length > 0 && collectUrlSpans(candidate).length === 0;

    const btitleMatch = raw.match(/【([^】]+)】/);
    if (btitleMatch) {
      const candidate = btitleMatch[1].replace(/#.*$/, "").trim();
      if (isValidStructuredCandidate(candidate)) titleHint = candidate;
    }
    if (!titleHint) {
      const neteaseSongMatch = raw.match(/《([^》]+)》/);
      if (neteaseSongMatch) {
        const candidate = neteaseSongMatch[1].trim();
        if (isValidStructuredCandidate(candidate)) titleHint = candidate;
      }
    }
    if (!titleHint) {
      const playlistMatch = raw.match(
        /分享歌单[:：]\s*(.*?)(?=\s*(?:https?:\/\/|(?:www\.)?(?:bilibili\.com|b23\.tv|music\.163\.com|163cn\.tv)\b)|$)/i,
      );
      if (playlistMatch) {
        const candidate = playlistMatch[1].trim();
        if (isValidStructuredCandidate(candidate)) {
          titleHint = candidate;
        } else if (!candidate) {
          // 裸「分享歌单:」紧跟 URL 且无歌单名时，避免回退自然标题把「分享歌单」当标题
          naturalSource = raw.replace(playlistMatch[0], " ");
        }
      }
    }
    if (!titleHint) {
      titleHint = extractNaturalTitleHint(naturalSource);
    }

    return {
      url,
      titleHint,
      originalInput: input,
    };
  }

  /**
   * 仅显式白名单短链域名（b23.tv / 163cn.tv）才允许走短链重定向追踪
   */
  public static isShortLinkUrl(url: string): boolean {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return SHORT_LINK_HOSTS.has(host);
    } catch {
      return false;
    }
  }

  /**
   * 判断是否是显式音频扩展名
   */
  public static isAudioExtension(url: string): boolean {
    return this.audioExtRegex.test(stripQueryAndHash(url));
  }

  /**
   * 判断是否是显式视频扩展名
   */
  public static isVideoExtension(url: string): boolean {
    return this.videoExtRegex.test(stripQueryAndHash(url));
  }

  /**
   * 判断是否是明确不支持的媒体扩展名（.mpd / .wma / .ape / .amr / .dsf / .dff / .wmv / .avi / .rmvb / .rm / .mid / .midi）
   */
  public static isUnsupportedExtension(url: string): boolean {
    return this.unsupportedExtRegex.test(stripQueryAndHash(url));
  }

  private static matchUnsupportedExtension(url: string): string | undefined {
    const match = stripQueryAndHash(url).match(this.unsupportedExtRegex);
    return match ? match[1].toUpperCase() : undefined;
  }

  /**
   * 判断是否是显式 .m3u8 扩展名（大小写不敏感）
   */
  public static isM3U8Extension(url: string): boolean {
    return this.m3u8ExtRegex.test(stripQueryAndHash(url));
  }

  /**
   * 按宿站 Utils.getUrlFileType / Utils.mediaType 规则为直链补齐 #ext=.xxx。
   * 用户自带的 `#ext=.xxx`（点扩展名、位于末尾，与宿站 getUrlFileType 同一识别形态）是
   * 最强意图，原样尊重不覆盖；其余普通 `#` 片段（含 `#ext=30` 这类同名普通参数）先剥离
   * （宿站 getUrlFileType 本就会剥掉它，带着补缀等于永远补不上）；
   * opus/oga → `#ext=.ogg` 提到 hasExplicitExt 判定之前，显式扩展名与 MIME 推断两路共用；
   * 不使用已证实失效的 `#.m3u8` / `#.mp3`。
   */
  public static buildPlaybackUrl(
    url: string,
    info: {
      type: "music" | "video";
      format?: DirectMediaFormat;
      hasExplicitExt: boolean;
    },
  ): string {
    if (/#ext=\.[a-z0-9]+$/i.test(url)) return url;

    const withoutFragment = url.split("#")[0];
    if (info.format === "opus" || info.format === "oga") {
      return `${withoutFragment}#ext=.ogg`;
    }

    if (info.hasExplicitExt) {
      return withoutFragment;
    }

    if (info.format === "m3u8") return `${withoutFragment}#ext=.m3u8`;
    if (info.format === "flv") return `${withoutFragment}#ext=.flv`;
    if (info.type === "music") return `${withoutFragment}#ext=.mp3`;
    return withoutFragment;
  }

  /**
   * 从 URL 提取文件名作为默认标题
   */
  public static getFilenameFromUrl(urlStr: string): string {
    try {
      const u = new URL(urlStr);
      const segments = u.pathname.split("/").filter(Boolean);
      if (segments.length > 0) {
        const last = decodeURIComponent(segments[segments.length - 1]);
        const dotIdx = last.lastIndexOf(".");
        return dotIdx > 0 ? last.slice(0, dotIdx) : last;
      }
    } catch {
      // ignore
    }
    return "直链媒体";
  }

  /**
   * 获取当前有效 CORS 代理地址（优先动态环境配置）
   */
  public static getCorsUrl(): string {
    return getEffectiveCorsProxy();
  }

  /**
   * FLV 发送前检查：宿站 flv.js 要求源站开跨域，且宿站对 `d: 0` 会立即停播。
   * 判定顺序：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到（双拒 / 直连被拦后经代理任意非 2xx）→ 非法体（2xx 解不出 FLV）；
   * 检查通过时带回直连响应开头解出的时长/直播态（不再额外跑 `<video>` 探测）。
   */
  private static async checkFlvPlayable(
    url: string,
    options: {
      hasExplicitExt: boolean;
      timeoutMs: number;
      signal: AbortSignal;
      corsProxy: string;
    },
  ): Promise<
    | { stop: DirectMediaProbeResult }
    | { stop?: undefined; duration: number; isLive: boolean }
  > {
    const reach = await ParseMediaMetaData.probeFlvReachability(url, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      corsProxy: options.corsProxy,
    });
    if (reach.timedOut || options.signal.aborted) {
      return { stop: { isMedia: false, timedOut: true } };
    }
    // 失效只认直连确认的 404 / 410：经代理（机房出口 IP）拿到的可能是 geo-404，可播直链不能误杀
    if (isGoneStatus(reach.httpStatus) && reach.statusVia === "direct") {
      // 只有带扩展名的判失效；无扩展名的照旧交还宿站、不提示
      return {
        stop: options.hasExplicitExt
          ? {
              isMedia: false,
              httpStatus: reach.httpStatus,
              blocked: { reason: "gone", status: reach.httpStatus },
            }
          : { isMedia: false, httpStatus: reach.httpStatus },
      };
    }
    if (reach.corsBlocked) {
      return { stop: { isMedia: false, blocked: { reason: "cors" } } };
    }
    // 读不到：直连与代理都拒绝，或直连被拦后经代理拿到任意非 2xx（404/410 的 geo-404
    // 不再误判失效，403/5xx 同为读不到——与 m3u8 半边对称，flv.js 同样读不到，照发必是 d:0 死点播）
    if (reach.unreadable || reach.statusVia === "proxy") {
      return { stop: { isMedia: false, blocked: { reason: "unreadable" } } };
    }
    // 直连 2xx 但开头解不出合法 FLV：宿站 flv.js 播不了这个响应，不再按 d: 0 发出
    if (reach.invalidBody) {
      return { stop: { isMedia: false, blocked: { reason: "invalid" } } };
    }
    return {
      duration: reach.duration ?? 0,
      isLive: reach.isLive ?? false,
    };
  }

  /**
   * 探测直链媒体类型与元数据（显式扩展名与无扩展名统一共享 8 秒总超时预算）
   */
  public static async probeDirectMedia(
    url: string,
    timeoutMs: number = DEFAULT_MEDIA_PROBE_TIMEOUT_MS,
  ): Promise<DirectMediaProbeResult> {
    // 0. 明确不支持的媒体格式零请求拦下并提示，不再交还宿站公屏
    const unsupportedExt = this.matchUnsupportedExtension(url);
    if (unsupportedExt) {
      return {
        isMedia: false,
        blocked: { reason: "unsupported", format: unsupportedExt },
      };
    }

    const deadline = Date.now() + timeoutMs;
    const remainingMs = () => Math.max(0, deadline - Date.now());
    const { signal, cleanup } = createTimeoutSignal(timeoutMs);

    try {
      const cleanPath = stripQueryAndHash(url);

      // 1. 显式音频扩展名
      const audioMatch = cleanPath.match(this.audioExtRegex);
      if (audioMatch) {
        const format = audioMatch[1].toLowerCase() as DirectMediaFormat;
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "music",
          format,
          hasExplicitExt: true,
        });
        const meta = await ParseMediaMetaData.probeAudioDuration(url, {
          timeoutMs: remainingMs(),
          signal,
        });
        if (meta.timedOut || signal.aborted) {
          return { isMedia: false, timedOut: true };
        }
        return {
          isMedia: true,
          type: "music",
          duration: meta.duration,
          isLive: meta.isLive,
          playbackUrl,
          format,
        };
      }

      // 2. 显式视频扩展名（.m3u8 大小写不敏感）
      const videoMatch = cleanPath.match(this.videoExtRegex);
      if (videoMatch) {
        const format = videoMatch[1].toLowerCase() as DirectMediaFormat;
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "video",
          format,
          hasExplicitExt: true,
        });

        if (format === "m3u8") {
          const meta = await ParseMediaMetaData.probeM3U8(url, {
            timeoutMs: remainingMs(),
            signal,
            corsProxy: this.getCorsUrl(),
          });
          // 判定顺序固定：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到（既失效又没开跨域时只提示失效）
          if (meta.timedOut || signal.aborted) {
            return { isMedia: false, timedOut: true };
          }
          if (isGoneStatus(meta.httpStatus) && meta.statusVia === "direct") {
            return {
              isMedia: false,
              httpStatus: meta.httpStatus,
              blocked: { reason: "gone", status: meta.httpStatus },
            };
          }
          if (meta.corsBlocked) {
            return { isMedia: false, blocked: { reason: "cors" } };
          }
          // 直连与代理都读不到（双拒、经代理 404/410、列表无媒体标签、超 1 MiB）：照发必是死点播，拦下
          if (meta.failed) {
            return { isMedia: false, blocked: { reason: "unreadable" } };
          }
          return {
            isMedia: true,
            type: "video",
            duration: meta.duration,
            isLive: meta.isLive,
            playbackUrl,
            format: "m3u8",
            m3u8Text: meta.m3u8Text,
          };
        }

        if (format === "flv") {
          const flv = await this.checkFlvPlayable(url, {
            hasExplicitExt: true,
            timeoutMs: remainingMs(),
            signal,
            corsProxy: this.getCorsUrl(),
          });
          if (flv.stop) return flv.stop;
          return {
            isMedia: true,
            type: "video",
            duration: flv.duration,
            isLive: flv.isLive,
            playbackUrl,
            format,
          };
        }

        const meta = await ParseMediaMetaData.probeVideoDuration(url, {
          timeoutMs: remainingMs(),
          signal,
        });
        if (meta.timedOut || signal.aborted) {
          return { isMedia: false, timedOut: true };
        }
        return {
          isMedia: true,
          type: "video",
          duration: meta.duration,
          isLive: meta.isLive,
          playbackUrl,
          format,
        };
      }

      // 3. 无扩展名直链：优先 HEAD，遇 403/404/405/429/500/502/503/501 降级为 Range: bytes=0-0 的 GET
      const cors = this.getCorsUrl();
      let response = await fetch(buildCorsProxyUrl(url, cors), {
        method: "HEAD",
        signal,
      });

      if (response && HEAD_FALLBACK_STATUSES.has(response.status)) {
        if (signal.aborted || remainingMs() <= 0) {
          return { isMedia: false, timedOut: true };
        }
        response = await fetch(buildCorsProxyUrl(url, cors, 1), {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal,
        });
        response.body?.cancel?.().catch(() => {});
      }

      if (!response || !response.ok) {
        return { isMedia: false, httpStatus: response?.status };
      }

      const contentType = (response.headers.get("content-type") || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      const contentDisposition =
        response.headers.get("content-disposition") || undefined;
      const contentLength = extractContentLength(response);

      if (!contentType) {
        return { isMedia: false, contentType: undefined };
      }
      const unsupportedMimeFormat = matchUnsupportedMime(contentType);
      if (unsupportedMimeFormat) {
        return {
          isMedia: false,
          contentType,
          blocked: { reason: "unsupported", format: unsupportedMimeFormat },
        };
      }

      if (signal.aborted || remainingMs() <= 0) {
        return { isMedia: false, timedOut: true };
      }

      // 3a. 无后缀 HLS
      if (contentType.includes("mpegurl") || contentType.includes("m3u8")) {
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "video",
          format: "m3u8",
          hasExplicitExt: false,
        });
        const meta = await ParseMediaMetaData.probeM3U8(url, {
          timeoutMs: remainingMs(),
          signal,
          corsProxy: cors,
        });
        if (meta.timedOut || signal.aborted) {
          return { isMedia: false, timedOut: true };
        }
        // 无扩展名直连确认的 404 / 410 照旧交还宿站、不提示；经代理拿到的不交还，按读不到拦下
        if (isGoneStatus(meta.httpStatus) && meta.statusVia === "direct") {
          return { isMedia: false, httpStatus: meta.httpStatus };
        }
        if (meta.corsBlocked) {
          return { isMedia: false, blocked: { reason: "cors" } };
        }
        // HEAD 已判型为 m3u8 却读不到列表（双拒、经代理 404/410、无媒体标签、超 1 MiB）：照发必是死点播，拦下
        if (meta.failed) {
          return { isMedia: false, blocked: { reason: "unreadable" } };
        }
        return {
          isMedia: true,
          type: "video",
          duration: meta.duration,
          isLive: meta.isLive,
          playbackUrl,
          format: "m3u8",
          contentType,
          contentDisposition,
          contentLength,
          m3u8Text: meta.m3u8Text,
        };
      }

      // 3b. 无后缀 FLV
      if (contentType === "video/x-flv" || contentType === "video/flv") {
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "video",
          format: "flv",
          hasExplicitExt: false,
        });
        const flv = await this.checkFlvPlayable(url, {
          hasExplicitExt: false,
          timeoutMs: remainingMs(),
          signal,
          corsProxy: cors,
        });
        if (flv.stop) return flv.stop;
        return {
          isMedia: true,
          type: "video",
          duration: flv.duration,
          isLive: flv.isLive,
          playbackUrl,
          format: "flv",
          contentType,
          contentDisposition,
          contentLength,
        };
      }

      // 3c. 无后缀音频
      if (contentType.startsWith("audio/")) {
        // 完整 content-type（含 codecs 参数）进推断：audio/ogg 家族带 opus 认成 opus，
        // 其余容器基类型先行、不被 codecs 里的 opus 重分类——细则见 inferAudioFormat，
        // 否则 opus 映射 `#ext=.ogg` 只覆盖显式扩展名一路，无后缀会误贴 `#ext=.mp3`
        const format = inferAudioFormat(
          (response.headers.get("content-type") || "").toLowerCase(),
        );
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "music",
          format,
          hasExplicitExt: false,
        });
        const meta = await ParseMediaMetaData.probeAudioDuration(url, {
          timeoutMs: remainingMs(),
          signal,
        });
        if (meta.timedOut || signal.aborted) {
          return { isMedia: false, timedOut: true };
        }
        return {
          isMedia: true,
          type: "music",
          duration: meta.duration,
          isLive: meta.isLive,
          playbackUrl,
          format,
          contentType,
          contentDisposition,
          contentLength,
        };
      }

      // 3d. 无后缀视频
      if (contentType.startsWith("video/")) {
        const format = inferVideoFormat(contentType);
        const playbackUrl = this.buildPlaybackUrl(url, {
          type: "video",
          format,
          hasExplicitExt: false,
        });
        const meta = await ParseMediaMetaData.probeVideoDuration(url, {
          timeoutMs: remainingMs(),
          signal,
        });
        if (meta.timedOut || signal.aborted) {
          return { isMedia: false, timedOut: true };
        }
        return {
          isMedia: true,
          type: "video",
          duration: meta.duration,
          isLive: meta.isLive,
          playbackUrl,
          format,
          contentType,
          contentDisposition,
          contentLength,
        };
      }

      return { isMedia: false, contentType };
    } catch (error: unknown) {
      if (signal.aborted || isAbortLikeError(error)) {
        return { isMedia: false, timedOut: true };
      }
      return { isMedia: false };
    } finally {
      cleanup();
    }
  }

  /**
   * 追踪短链（仅限 b23.tv / 163cn.tv）重定向并获取真实目标 URL。
   * 三级最坏串行约 14 秒（GM 5 + b23.wtf 4 + 代理 5），整体 ~16 秒兜底：
   * 到点返回原 URL（短链本身交给探测管线，失败自然交还宿站），不再无限挂起、不弹新提示。
   */
  public static async resolveShortUrl(url: string): Promise<string> {
    if (!this.isShortLinkUrl(url)) {
      return url;
    }

    let overallTimer: ReturnType<typeof setTimeout> | undefined;
    const overallFallback = new Promise<string>((resolve) => {
      overallTimer = setTimeout(
        () => resolve(url),
        SHORT_LINK_OVERALL_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([
        this.resolveShortUrlSteps(url),
        overallFallback,
      ]);
    } finally {
      if (overallTimer !== undefined) clearTimeout(overallTimer);
    }
  }

  /** GM → b23.wtf → 代理三级解析；每级失败静默落下一级，全失败返回原 URL */
  private static async resolveShortUrlSteps(url: string): Promise<string> {
    // 1. 如果在 Tampermonkey / 油猴环境下运行，首选 GM_xmlhttpRequest（直接绕过任何 CORS 阻断）
    const gmXhr =
      (typeof GM_xmlhttpRequest !== "undefined" ? GM_xmlhttpRequest : null) ||
      (window as any).GM_xmlhttpRequest ||
      (parent as any)?.GM_xmlhttpRequest;

    if (typeof gmXhr === "function") {
      try {
        const resolved = await new Promise<string>((resolve, reject) => {
          gmXhr({
            method: "GET",
            url: url,
            // 只注册 ontimeout 不设 timeout 时连接僵死永不回调（2026-12-07 审查），必须配套超时字段
            timeout: GM_SHORT_LINK_TIMEOUT_MS,
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/117.0.0.0 Safari/537.36",
            },
            onload: (res: any) => {
              if (res.finalUrl && res.finalUrl !== url) {
                resolve(res.finalUrl);
                return;
              }
              const locMatch = res.responseHeaders?.match(
                /location:\s*([^\r\n]+)/i,
              );
              if (locMatch) {
                resolve(locMatch[1].trim());
                return;
              }
              resolve(res.finalUrl || url);
            },
            onerror: (err: any) => reject(err),
            ontimeout: () => reject(new Error("GM_xmlhttpRequest timeout")),
          });
        });
        if (resolved && resolved !== url) {
          return resolved;
        }
      } catch (e) {
        console.warn("[UrlExtractor] GM_xmlhttpRequest resolve error:", e);
      }
    }

    // 2. 如果是 b23.tv 短链，尝试社区 b23.wtf 直解服务作为轻量兜底
    let hostname = "";
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      return url;
    }
    if (hostname === "b23.tv" || hostname === "www.b23.tv") {
      try {
        const wtfUrl = url.replace(/b23\.tv\//i, "b23.wtf/");
        const res = await fetch(wtfUrl, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const text = await res.text();
          const cleanUrl = text.trim();
          if (cleanUrl.startsWith("http")) {
            return cleanUrl;
          }
        }
      } catch {
        // ignore
      }
    }

    // 3. 走项目配置的腾讯云 CORS 代理追踪重定向（带 maxBytes 保护）
    try {
      const cors = this.getCorsUrl();
      const targetUrl = buildCorsProxyUrl(url, cors, 65536);
      const res = await fetch(targetUrl, { signal: AbortSignal.timeout(5000) });
      // 代理自己跟随跳转时用 X-Final-Url 告诉最终地址：最终那一跳回什么状态码都取它。
      // 跟随后响应体是最终页面，第一个链接不是目标，所以有这个头就不再看响应体
      const finalUrl = parseHttpUrl(res.headers?.get?.("x-final-url"));
      if (finalUrl) {
        res.body?.cancel?.().catch(() => {});
        return finalUrl;
      }
      const html = await res.text();
      // 兼容未返回 X-Final-Url 的旧代理：302 响应体可能为 <a href="目标长链">Found</a>；
      // 被劫持页面的首链接可能是 javascript: 等非 http(s) 协议，必须过 parseHttpUrl 校验才返回
      const hrefMatch = html.match(/<a\s+href="([^"]+)">/i);
      if (hrefMatch) {
        const cleanHref = parseHttpUrl(hrefMatch[1].replace(/&amp;/g, "&"));
        if (cleanHref) {
          return cleanHref;
        }
      }
      if (res.url && res.url !== targetUrl) {
        return res.url;
      }
    } catch (e) {
      console.warn("[UrlExtractor] CORS proxy resolve error:", e);
    }

    return url;
  }
}
