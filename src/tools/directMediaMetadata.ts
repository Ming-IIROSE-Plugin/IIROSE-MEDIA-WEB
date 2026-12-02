import type { DirectMediaFormat } from "./UrlExtractor";

export const DEFAULT_AUDIO_BITRATE = 320;
export const DEFAULT_VIDEO_BITRATE = 1080;

/**
 * 容器码率上限（kbps）：网上能见到的 PCM 最高约 9216 kbps（24 位、192 kHz、立体声）。
 * 10000 / 20000 / 30000 是 `Media.parseBitrate` 特殊映射的值，容器码率不能撞上，所以按取整后的值比较。
 */
const MAX_CONTAINER_BITRATE = 9999;

/** M3U8 标题候选（`NAME` / `#EXTINF`）规整后超过这个字符数就不当标题，也不再去跑后面的正则 */
const M3U8_TITLE_CANDIDATE_MAX_CHARS = 200;

/** 卡片 `m` 与 `&1` 的标题、歌手上限：超出时保留前 99 个字符再加「…」 */
const DISPLAY_TEXT_MAX_CHARS = 100;

/**
 * 标题、歌手里不该出现的不可见字符：C0/C1 控制符与 DEL、零宽空格（U+200B）、U+2060–2064、
 * 双向控制符（U+061C、U+200E/F、U+202A–202E、U+2066–2069）、BOM。
 * 制表、换行这类空白控制符（U+0009–000D）不在其中，交给 `normalizeWhitespace` 折成空格；
 * ZWJ（U+200D）与 ZWNJ（U+200C）也不在其中，表情序列和连写要用。
 */
const INVISIBLE_DISPLAY_CHARS_REGEX =
  /[\x00-\x08\x0e-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

export interface DirectMediaEmbeddedCover {
  data: Uint8Array;
  mimeType: string;
}

export interface DirectMediaContainerTags {
  title?: string;
  artist?: string;
  album?: string;
  /** 音频/容器码率（kbps）：取整后为正、有限且 ≤ 9999 才采用，否则用默认码率 */
  bitRate?: number;
  /** 容器解析出的时长（秒）：探测时长缺失或不可信时兜底，自身也须有限、> 0 且 ≤ 86400 */
  duration?: number;
  /** 音频采样率（Hz） */
  sampleRate?: number;
  /** 预留内嵌封面字节钩子（APIC / covr / PICTURE），由 Entry 7 消费 */
  cover?: DirectMediaEmbeddedCover;
}

export type DirectMediaTitleSource =
  | "user"
  | "container"
  | "m3u8"
  | "content-disposition"
  | "query"
  | "path"
  | "fallback";

export interface DirectMediaMetadataInput {
  url: string;
  titleHint?: string;
  type: "music" | "video";
  format?: DirectMediaFormat;
  isLive?: boolean;
  contentDisposition?: string;
  m3u8Text?: string;
  containerTags?: DirectMediaContainerTags;
}

export interface ResolvedDirectMediaMetadata {
  title: string;
  singer: string;
  bitRate: number;
  host?: string;
  formatLabel: string;
  titleSource: DirectMediaTitleSource;
}

const SECOND_LEVEL_PUBLIC_SUFFIXES = new Set([
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "ac.cn",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "go.jp",
  "ac.jp",
  "com.hk",
  "org.hk",
  "edu.hk",
  "com.tw",
  "org.tw",
  "edu.tw",
  "com.au",
  "net.au",
  "org.au",
  "com.sg",
  "com.br",
  "co.kr",
  "co.in",
  "co.nz",
]);

const MEDIA_EXTENSION_REGEX =
  /\.(?:mp3|wav|m4a|ogg|oga|opus|flac|aac|weba|mp4|m3u8|m3u|webm|flv|mov|m4v|mkv|ts|m4s|f4v|avi|mpg|mpeg|3gp|aif|aiff|alac|caf|mp2|wma|ape|amr|dsf|dff|mpd|ogv)$/i;

const GENERIC_PLACEHOLDER_NAMES = new Set([
  "index",
  "playlist",
  "master",
  "manifest",
  "stream",
  "live",
  "video",
  "audio",
  "media",
  "play",
  "hls",
  "vod",
  "chunklist",
  "prog_index",
  "default",
  "m3u8",
  "dash",
  "segment",
  "chunk",
  "frag",
  "init",
  "untitled",
  "unknown",
  "no desc",
  "no title",
  "none",
  "null",
  "undefined",
]);

// 每段后缀只能有一种匹配方式：`b1280000`、`w123456` 归 `[a-z]\d+`，再单列 `b\d+|w\d+` 会让回溯翻倍
const PLACEHOLDER_PREFIX_REGEX =
  /^(?:index|playlist|master|manifest|chunklist|prog_index|stream|seg|segment|chunk|frag|part|ts|seq)(?:(?:\d{3,4}[pi](?:\d{2})?|\d+)(?:[-_.](?:\d{3,4}[pi](?:\d{2})?|\d+|[a-z]\d+))*|(?:[-_.](?:\d{3,4}[pi](?:\d{2})?|\d+|[a-z]\d+))+)$/i;

const TECH_DIRECTORY_SEGMENTS = new Set([
  "hls",
  "vod",
  "video",
  "videos",
  "audio",
  "audios",
  "media",
  "files",
  "file",
  "stream",
  "streams",
  "live",
  "static",
  "assets",
  "cdn",
  "public",
  "upload",
  "uploads",
  "download",
  "downloads",
  "content",
  "storage",
  "api",
  "proxy",
  "raw",
  "play",
  "watch",
  "m3u8",
  "mp4",
  "mp3",
  "flac",
  "webm",
  "flv",
  "ogg",
  "aac",
  "wav",
  "m4a",
  "hd",
  "sd",
  "uhd",
  "fhd",
  "ld",
  "v1",
  "v2",
  "v3",
  "source",
  "original",
  "transcode",
  "encoded",
  "output",
  "share",
  "shares",
  "resource",
  "resources",
  "music",
  "songs",
  "tracks",
  "movies",
  "clips",
]);

const RESOLUTION_OR_CODEC_REGEX =
  /^(?:\d{3,4}[pi](?:\d{2})?|\d{3,4}x\d{3,4}|[248]k|uhd4k|hd|fhd|uhd|sd|ld|\d{2,5}k(?:bps)?|h\.?26[45]|hevc|avc1?|av1|vp[89])$/i;

const DATE_PATTERNS = [
  /^\d{4}[-_.]\d{1,2}(?:[-_.]\d{1,2})?(?:[T _-]\d{1,2}[-_.:]\d{2}(?:[-_.:]\d{2})?Z?)?$/i,
  /^\d{1,2}[-_.]\d{1,2}[-_.]\d{2,4}$/,
];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LANGUAGE_CODES = new Set([
  "en",
  "eng",
  "zh",
  "zho",
  "chi",
  "cmn",
  "yue",
  "ja",
  "jpn",
  "ko",
  "kor",
  "fr",
  "fra",
  "fre",
  "de",
  "deu",
  "ger",
  "es",
  "spa",
  "ru",
  "rus",
  "pt",
  "por",
  "it",
  "ita",
  "ar",
  "ara",
  "hi",
  "hin",
  "th",
  "tha",
  "vi",
  "vie",
  "id",
  "ind",
  "ms",
  "msa",
  "nl",
  "nld",
  "pl",
  "pol",
  "tr",
  "tur",
  "sv",
  "swe",
  "da",
  "dan",
  "no",
  "nor",
  "nb",
  "nn",
  "fi",
  "fin",
  "cs",
  "ces",
  "cze",
  "uk",
  "ukr",
  "he",
  "heb",
  "el",
  "ell",
  "gre",
  "hu",
  "hun",
  "ro",
  "ron",
  "rum",
  "ca",
  "cat",
  "bg",
  "bul",
  "hr",
  "hrv",
  "sr",
  "srp",
  "sk",
  "slk",
  "sl",
  "slv",
  "fa",
  "fas",
  "per",
  "ur",
  "urd",
  "bn",
  "ben",
  "ta",
  "tam",
  "te",
  "tel",
  "und",
  "mul",
  "zxx",
  "cn",
  "jp",
  "kr",
  "tw",
  "hk",
]);

const GENERIC_LANGUAGE_OR_TRACK_NAMES = new Set([
  "english",
  "chinese",
  "mandarin",
  "cantonese",
  "japanese",
  "korean",
  "french",
  "german",
  "spanish",
  "russian",
  "portuguese",
  "italian",
  "arabic",
  "hindi",
  "thai",
  "vietnamese",
  "dutch",
  "polish",
  "turkish",
  "swedish",
  "indonesian",
  "malay",
  "hebrew",
  "ukrainian",
  "czech",
  "finnish",
  "norwegian",
  "danish",
  "greek",
  "hungarian",
  "romanian",
  "catalan",
  "latin",
  "中文",
  "简体",
  "繁体",
  "简体中文",
  "繁体中文",
  "国语",
  "普通话",
  "粤语",
  "英语",
  "英文",
  "日语",
  "日文",
  "韩语",
  "韩文",
  "法语",
  "德语",
  "西班牙语",
  "俄语",
  "意大利语",
  "葡萄牙语",
  "泰语",
  "越南语",
  "阿拉伯语",
  "日本語",
  "한국어",
  "français",
  "deutsch",
  "español",
  "русский",
  "português",
  "italiano",
  "audio",
  "audio track",
  "video",
  "video track",
  "main",
  "main audio",
  "main video",
  "default",
  "original",
  "stereo",
  "mono",
  "surround",
  "dolby",
  "aac",
  "ac3",
  "eac3",
  "atmos",
  "pcm",
  "flac",
  "mp3",
  "opus",
  "track",
  "subtitle",
  "subtitles",
  "sub",
  "subs",
  "caption",
  "captions",
  "cc",
  "sdh",
  "forced",
  "commentary",
  "descriptive",
  "dub",
  "dubbed",
  "原声",
  "原音",
  "配音",
  "解说",
  "字幕",
  "中文字幕",
  "英文字幕",
  "双语字幕",
  "默认",
  "主音轨",
  "音轨",
  "声道",
  "立体声",
]);

const EXTINF_SEGMENT_EXT_REGEX =
  /\.(?:ts|m4s|m4v|m4a|mp4|aac|mp3|m3u8|vtt|webvtt|cmfv|cmfa|fmp4|key|seg|bin|frag)(?:[?#].*)?$/i;

const EXTINF_SEGMENT_NAME_REGEX =
  /^(?:seg|segment|chunk|chunklist|frag|part|file|media|stream|ts|seq)[-_.]?\d+(?:[-_.]\d+)*$/i;

const FORMAT_LABELS: Partial<Record<DirectMediaFormat, string>> = {
  m3u8: "HLS",
  mp3: "MP3",
  wav: "WAV",
  m4a: "M4A",
  ogg: "OGG",
  oga: "OGA",
  opus: "OPUS",
  flac: "FLAC",
  aac: "AAC",
  weba: "WEBA",
  mp4: "MP4",
  webm: "WEBM",
  flv: "FLV",
  mov: "MOV",
  m4v: "M4V",
  mkv: "MKV",
};

const URL_EXT_TO_FORMAT: Record<string, DirectMediaFormat> = {
  mp3: "mp3",
  wav: "wav",
  m4a: "m4a",
  ogg: "ogg",
  oga: "oga",
  opus: "opus",
  flac: "flac",
  aac: "aac",
  weba: "weba",
  mp4: "mp4",
  m3u8: "m3u8",
  webm: "webm",
  flv: "flv",
  mov: "mov",
  m4v: "m4v",
  mkv: "mkv",
};

function normalizeWhitespace(value: string | undefined): string {
  if (!value) return "";
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 先去掉不可见字符，再规整空白；结果为空即视为缺失 */
function sanitizeDisplayText(value: string | undefined): string {
  if (!value) return "";
  return normalizeWhitespace(value.replace(INVISIBLE_DISPLAY_CHARS_REGEX, ""));
}

/** 字符数按码点计（`Array.from`），与截断同一口径；码元数没超过上限时码点数也不会超过 */
function exceedsCharLimit(value: string, limit: number): boolean {
  return value.length > limit && Array.from(value).length > limit;
}

/** 按码点截断，不劈开代理对：超过上限时保留前 limit - 1 个字符再加「…」 */
function truncateChars(value: string, limit: number): string {
  if (!exceedsCharLimit(value, limit)) return value;
  return `${Array.from(value)
    .slice(0, limit - 1)
    .join("")}…`;
}

/** 出口统一处理：卡片 `m` 与 `&1` 原样展示标题和歌手 */
function toDisplayText(value: string): string {
  return truncateChars(sanitizeDisplayText(value), DISPLAY_TEXT_MAX_CHARS);
}

export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function decodeLatin1Percent(value: string): string {
  return value.replace(/%([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

function stripDirectory(value: string): string {
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : "";
}

function stripMediaExtension(value: string): string {
  return value.replace(MEDIA_EXTENSION_REGEX, "").trim();
}

function countAlnumTransitions(token: string): number {
  let transitions = 0;
  let prevIsDigit: boolean | null = null;
  for (let i = 0; i < token.length; i++) {
    const code = token.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isDigit && !isLetter) {
      prevIsDigit = null;
      continue;
    }
    if (prevIsDigit !== null && prevIsDigit !== isDigit) {
      transitions++;
    }
    prevIsDigit = isDigit;
  }
  return transitions;
}

function isRandomHash(value: string): boolean {
  const s = value.trim();
  if (!s) return false;
  if (/[^\x00-\x7f]/.test(s) || /\s/.test(s)) return false;
  if (UUID_REGEX.test(s)) return true;

  const compact = s.replace(/[-_]/g, "");
  if (/^[0-9a-f]+$/i.test(compact)) {
    if (compact.length >= 12) return true;
    if (compact.length >= 8 && /\d/.test(compact) && /[a-f]/i.test(compact)) {
      return true;
    }
  }

  if (/^[A-Za-z0-9]+$/.test(s)) {
    const hasDigit = /\d/.test(s);
    const hasLower = /[a-z]/.test(s);
    const hasUpper = /[A-Z]/.test(s);
    const hasLetter = hasLower || hasUpper;
    if (hasDigit && hasLetter) {
      const transitions = countAlnumTransitions(s);
      if (s.length >= 12 && transitions >= 3) return true;
      if (s.length >= 16 && hasUpper && hasLower && transitions >= 2) {
        return true;
      }
      if (s.length >= 24 && transitions >= 2) return true;
    }
  }

  if (s.length >= 12 && /^[A-Za-z0-9_-]+$/.test(s) && /[-_]/.test(s)) {
    const parts = s.split(/[-_]+/).filter(Boolean);
    if (
      parts.length >= 2 &&
      /\d/.test(s) &&
      /[A-Za-z]/.test(s) &&
      parts.every(
        (part) =>
          /^\d+$/.test(part) ||
          (/^[0-9a-f]{4,}$/i.test(part) && /\d/.test(part)) ||
          (/\d/.test(part) && /[A-Za-z]/.test(part)),
      )
    ) {
      return true;
    }
  }

  return false;
}

function isDateLike(value: string): boolean {
  return DATE_PATTERNS.some((re) => re.test(value));
}

function isMeaningfulAutoTitle(
  value: string,
  options: { isDirectory?: boolean } = {},
): boolean {
  // 与出口同一口径先去不可见字符：否则零宽空格能把 `index` 伪装成标题，出口清洗后又露出 `index`
  const s = sanitizeDisplayText(value);
  if (!s) return false;
  if (!/[\p{L}\p{N}]/u.test(s)) return false;
  if (/^\d+$/.test(s)) return false;

  const lower = s.toLowerCase();
  if (GENERIC_PLACEHOLDER_NAMES.has(lower)) return false;
  if (PLACEHOLDER_PREFIX_REGEX.test(lower)) return false;
  if (RESOLUTION_OR_CODEC_REGEX.test(lower)) return false;
  if (isDateLike(s)) return false;
  if (isRandomHash(s)) return false;

  if (options.isDirectory) {
    if (TECH_DIRECTORY_SEGMENTS.has(lower)) return false;
    if (/^[a-z]$/i.test(s)) return false;
    if (/^[va]\d+$/i.test(s)) return false;
  }

  return true;
}

const BCP47_SCRIPTS = new Set([
  "hans",
  "hant",
  "latn",
  "cyrl",
  "arab",
  "jpan",
  "kore",
  "grek",
  "hebr",
  "deva",
  "thai",
]);

function isLanguageTag(value: string): boolean {
  const normalized = value.toLowerCase().replace(/_/g, "-");
  const parts = normalized.split("-");
  if (parts.length === 0 || parts.length > 3) return false;
  if (!LANGUAGE_CODES.has(parts[0])) return false;
  if (parts.length === 1) return true;

  let idx = 1;
  if (idx < parts.length && BCP47_SCRIPTS.has(parts[idx])) {
    idx++;
  }
  if (idx < parts.length && /^(?:[a-z]{2}|\d{3})$/.test(parts[idx])) {
    idx++;
  }
  return idx === parts.length;
}

const GENERIC_TRACK_SUFFIX_ZH = /(?:字幕|音轨|声道|配音|原声|原音|解说)$/;

function isGenericTrackOrLanguageName(
  name: string,
  languageAttr?: string,
): boolean {
  const normalized = normalizeWhitespace(name);
  if (!normalized) return true;

  const lower = normalized.toLowerCase();
  if (
    languageAttr &&
    lower === normalizeWhitespace(languageAttr).toLowerCase()
  ) {
    return true;
  }
  if (isLanguageTag(lower) || GENERIC_LANGUAGE_OR_TRACK_NAMES.has(lower)) {
    return true;
  }

  // 剥离尾部括号说明与音轨编号/声道/编解码后缀后再判定（如 "English (US)", "Audio 1", "音轨 2"）
  // 括号剥离与 `\d+$` 是平方级：调用方已跳过超长候选（M3U8_TITLE_CANDIDATE_MAX_CHARS）
  let stripped = normalized
    .replace(/\s*[\(\[（【][^)\]）】]*[\)\]）】]\s*/g, " ")
    .trim();
  // 声道 5.1 / 2.0 归 `\d+(?:\.\d+)?`，再单列会让每段多一种匹配方式、回溯翻倍
  stripped = stripped
    .replace(
      /(?:[\s_-]+(?:ch\d*|aac|ac3|eac3|stereo|mono|sdh|cc\d*|forced|simplified|traditional|us|uk|gb|cn|tw|hk|hans|hant|\d+(?:\.\d+)?))+$/i,
      "",
    )
    .replace(/\d+$/, "")
    .trim();

  if (!stripped) return true;
  const strippedLower = stripped.toLowerCase();
  if (
    isLanguageTag(strippedLower) ||
    GENERIC_LANGUAGE_OR_TRACK_NAMES.has(strippedLower)
  ) {
    return true;
  }

  // 英文多词组合全部由语言/轨道通用词组成（如 "English Audio"、"Japanese Dub"）
  const tokens = strippedLower.split(/[\s/_-]+/).filter(Boolean);
  if (
    tokens.length >= 2 &&
    tokens.every(
      (t) =>
        isLanguageTag(t) ||
        GENERIC_LANGUAGE_OR_TRACK_NAMES.has(t) ||
        /^\d+(?:\.\d+)?$/.test(t),
    )
  ) {
    return true;
  }

  // 中文语言 + 轨道后缀组合（如 "日语原声"、"中文配音"、"国语音轨"）
  if (GENERIC_TRACK_SUFFIX_ZH.test(stripped)) {
    const prefix = stripped.replace(GENERIC_TRACK_SUFFIX_ZH, "").trim();
    if (!prefix || GENERIC_LANGUAGE_OR_TRACK_NAMES.has(prefix.toLowerCase())) {
      return true;
    }
  }

  return false;
}

function parseM3U8Attributes(attrList: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  // 属性名限 64 个字符：不限的话，一长串属性名字符（后面没有 `=`）每个起点都要扫到串尾，平方级
  // 引号串里的反斜杠只走 `\\.`：`[^"]` 也吃反斜杠的话，不闭合的 `\a\a…` 每对两种拆法，指数级回溯
  const regex = /([A-Z0-9-]{1,64})\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^,\r\n]*))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrList)) !== null) {
    const key = match[1].toUpperCase();
    const rawVal =
      match[2] !== undefined
        ? match[2].replace(/\\(.)/g, "$1")
        : (match[3] ?? "").trim();
    attrs[key] = rawVal;
  }
  return attrs;
}

function extractExtInfTitle(line: string): string {
  const rest = line.slice("#EXTINF:".length);
  let inQuotes = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === '"' && rest[i - 1] !== "\\") {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      return normalizeWhitespace(rest.slice(i + 1));
    }
  }
  return "";
}

function isSegmentPathLike(value: string): boolean {
  if (/^https?:\/\//i.test(value)) return true;
  if (EXTINF_SEGMENT_EXT_REGEX.test(value)) return true;
  if (EXTINF_SEGMENT_NAME_REGEX.test(value)) return true;

  if (!/\s/.test(value) && /[\\/]/.test(value)) {
    if (/^(?:\.?\.?[\\/])/.test(value)) return true;
    const parts = value.split(/[\\/]/).filter(Boolean);
    if (parts.length >= 3) return true;
    if (
      parts.some(
        (p) =>
          /^\d+$/.test(p) ||
          EXTINF_SEGMENT_NAME_REGEX.test(p) ||
          TECH_DIRECTORY_SEGMENTS.has(p.toLowerCase()) ||
          GENERIC_PLACEHOLDER_NAMES.has(p.toLowerCase()),
      )
    ) {
      return true;
    }
  }

  return false;
}

export function extractTitleFromM3U8(
  m3u8Text: string | undefined,
): string | undefined {
  if (!m3u8Text) return undefined;

  const lines = m3u8Text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let fallbackMediaName: string | undefined;
  let extInfTitle: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-MEDIA:")) {
      const attrs = parseM3U8Attributes(line.slice("#EXT-X-MEDIA:".length));
      const type = (attrs.TYPE || "").toUpperCase();
      if (type !== "AUDIO" && type !== "VIDEO") continue;

      const candidate = normalizeWhitespace(attrs.NAME);
      if (!candidate) continue;
      if (exceedsCharLimit(candidate, M3U8_TITLE_CANDIDATE_MAX_CHARS)) continue;
      if (isGenericTrackOrLanguageName(candidate, attrs.LANGUAGE)) continue;
      if (!isMeaningfulAutoTitle(candidate)) continue;

      if ((attrs.DEFAULT || "").toUpperCase() === "YES") {
        return candidate;
      }
      if (!fallbackMediaName) {
        fallbackMediaName = candidate;
      }
      continue;
    }

    if (!extInfTitle && line.startsWith("#EXTINF:")) {
      const candidate = extractExtInfTitle(line);
      if (!candidate) continue;
      if (exceedsCharLimit(candidate, M3U8_TITLE_CANDIDATE_MAX_CHARS)) continue;
      if (isSegmentPathLike(candidate)) continue;
      if (!isMeaningfulAutoTitle(candidate)) continue;
      extInfTitle = candidate;
    }
  }

  return fallbackMediaName || extInfTitle;
}

function cleanFilenameCandidate(
  raw: string,
  options: { decode?: boolean } = {},
): string | undefined {
  const decoded = options.decode === false ? raw : safeDecodeURIComponent(raw);
  const base = stripDirectory(decoded);
  const withoutExt = stripMediaExtension(base);
  const normalized = normalizeWhitespace(withoutExt);
  return isMeaningfulAutoTitle(normalized) ? normalized : undefined;
}

function decodeRfc5987Value(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^([^']*)'[^']*'(.*)$/);
  if (!match) {
    return safeDecodeURIComponent(trimmed);
  }
  const charset = match[1].trim().toLowerCase();
  const encoded = match[2];
  if (charset === "iso-8859-1" || charset === "latin1") {
    return decodeLatin1Percent(encoded);
  }
  return safeDecodeURIComponent(encoded);
}

export function extractTitleFromContentDisposition(
  header: string | undefined,
): string | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;

  const semiIdx = trimmed.indexOf(";");
  if (semiIdx < 0) {
    // 裸 attachment / inline 等无参数头直接忽略
    return undefined;
  }

  const paramsPart = trimmed.slice(semiIdx);
  let filenameStar: string | undefined;
  let filenamePlain: string | undefined;

  // 引号串里的反斜杠只走 `\\.`，理由同 parseM3U8Attributes
  const paramRegex =
    /;\s*([a-zA-Z0-9_-]+\*?)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]*))/g;
  let match: RegExpExecArray | null;
  while ((match = paramRegex.exec(paramsPart)) !== null) {
    const key = match[1].toLowerCase();
    const val =
      match[2] !== undefined
        ? match[2].replace(/\\(.)/g, "$1").trim()
        : (match[3] ?? "").trim();
    if (!val) continue;
    if (key === "filename*" && filenameStar === undefined) {
      filenameStar = val;
    } else if (key === "filename" && filenamePlain === undefined) {
      filenamePlain = val;
    }
  }

  if (filenameStar) {
    const decoded = decodeRfc5987Value(filenameStar);
    const cleaned = cleanFilenameCandidate(decoded, { decode: false });
    if (cleaned) return cleaned;
  }

  if (filenamePlain) {
    const cleaned = cleanFilenameCandidate(filenamePlain);
    if (cleaned) return cleaned;
  }

  return undefined;
}

const QUERY_FILENAME_PARAMS = [
  "response-content-disposition",
  "filename",
  "attname",
  "name",
  "title",
] as const;

export function extractTitleFromQuery(urlStr: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return undefined;
  }

  const lowerParams = new Map<string, string[]>();
  for (const [k, v] of parsed.searchParams.entries()) {
    const lk = k.toLowerCase();
    const list = lowerParams.get(lk);
    if (list) list.push(v);
    else lowerParams.set(lk, [v]);
  }

  for (const key of QUERY_FILENAME_PARAMS) {
    const values = lowerParams.get(key);
    if (!values) continue;
    for (const raw of values) {
      if (!raw || !raw.trim()) continue;
      if (key === "response-content-disposition") {
        const fromCd = extractTitleFromContentDisposition(raw);
        if (fromCd) return fromCd;
      } else {
        const cleaned = cleanFilenameCandidate(raw);
        if (cleaned) return cleaned;
      }
    }
  }

  return undefined;
}

export function extractTitleFromPath(urlStr: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return undefined;
  }

  const endsWithSlash = parsed.pathname.endsWith("/");
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return undefined;

  for (let i = segments.length - 1; i >= 0; i--) {
    const isFileSegment = !endsWithSlash && i === segments.length - 1;
    const decoded = safeDecodeURIComponent(segments[i]);
    const candidate = isFileSegment ? stripMediaExtension(decoded) : decoded;
    const normalized = normalizeWhitespace(candidate);
    if (isMeaningfulAutoTitle(normalized, { isDirectory: !isFileSegment })) {
      return normalized;
    }
  }

  return undefined;
}

export function extractMainDomain(urlStr: string): string | undefined {
  let hostname = "";
  try {
    hostname = new URL(urlStr).hostname.toLowerCase().replace(/\.+$/, "");
  } catch {
    return undefined;
  }
  if (!hostname) return undefined;
  if (/^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(":")) {
    return hostname;
  }
  const labels = hostname.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (SECOND_LEVEL_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }
  return lastTwo;
}

function inferFormatFromUrl(urlStr: string): DirectMediaFormat | undefined {
  try {
    const pathname = new URL(urlStr).pathname;
    const match = pathname.match(/\.([a-z0-9]+)$/i);
    if (match) {
      return URL_EXT_TO_FORMAT[match[1].toLowerCase()];
    }
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function resolveFormatLabel(
  urlStr: string,
  type: "music" | "video",
  format?: DirectMediaFormat,
): string {
  const effectiveFormat =
    format && format !== "audio" && format !== "video"
      ? format
      : inferFormatFromUrl(urlStr);
  if (effectiveFormat && FORMAT_LABELS[effectiveFormat]) {
    return FORMAT_LABELS[effectiveFormat]!;
  }
  return type === "video" ? "视频直链" : "音频直链";
}

function buildFallbackTitle(
  host: string | undefined,
  type: "music" | "video",
  isLive: boolean,
): string {
  const kind = isLive ? "直播流" : type === "video" ? "视频直链" : "音频直链";
  return host ? `${host} · ${kind}` : kind;
}

function resolveBitRate(
  type: "music" | "video",
  containerTags?: DirectMediaContainerTags,
): number {
  if (type === "video") {
    return DEFAULT_VIDEO_BITRATE;
  }
  const rawBitRate = containerTags?.bitRate;
  if (
    typeof rawBitRate === "number" &&
    Number.isFinite(rawBitRate) &&
    rawBitRate > 0
  ) {
    const rounded = Math.round(rawBitRate);
    if (rounded > 0 && rounded <= MAX_CONTAINER_BITRATE) return rounded;
  }
  return DEFAULT_AUDIO_BITRATE;
}

export function resolveDirectMediaMetadata(
  input: DirectMediaMetadataInput,
): ResolvedDirectMediaMetadata {
  const isLive = Boolean(input.isLive);
  const host = extractMainDomain(input.url);
  const formatLabel = resolveFormatLabel(input.url, input.type, input.format);

  let title: string;
  let titleSource: DirectMediaTitleSource;

  // 在来源层清洗：去掉不可见字符后为空的用户标题、容器标题、容器歌手按缺失处理，落到下一个来源
  const userTitle = sanitizeDisplayText(input.titleHint);
  const containerTitle = sanitizeDisplayText(input.containerTags?.title);

  if (userTitle) {
    title = userTitle;
    titleSource = "user";
  } else if (containerTitle) {
    title = containerTitle;
    titleSource = "container";
  } else {
    const fromM3U8 = extractTitleFromM3U8(input.m3u8Text);
    if (fromM3U8) {
      title = fromM3U8;
      titleSource = "m3u8";
    } else {
      const fromCd = extractTitleFromContentDisposition(
        input.contentDisposition,
      );
      if (fromCd) {
        title = fromCd;
        titleSource = "content-disposition";
      } else {
        const fromQuery = extractTitleFromQuery(input.url);
        if (fromQuery) {
          title = fromQuery;
          titleSource = "query";
        } else {
          const fromPath = extractTitleFromPath(input.url);
          if (fromPath) {
            title = fromPath;
            titleSource = "path";
          } else {
            title = buildFallbackTitle(host, input.type, isLive);
            titleSource = "fallback";
          }
        }
      }
    }
  }

  const containerArtist = sanitizeDisplayText(input.containerTags?.artist);
  let singer: string;
  if (isLive) {
    singer = host ? `直播 · ${host}` : "直播流";
  } else if (containerArtist) {
    singer = containerArtist;
  } else {
    singer = host ? `${host} · ${formatLabel}` : formatLabel;
  }

  const bitRate = resolveBitRate(input.type, input.containerTags);

  // 出口再清洗一次并截断：M3U8、响应头、query、路径来的标题也不得带控制符或刷屏
  return {
    title: toDisplayText(title),
    singer: toDisplayText(singer),
    bitRate,
    host,
    formatLabel,
    titleSource,
  };
}
