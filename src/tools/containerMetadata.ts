import type {
  DirectMediaContainerTags,
  DirectMediaEmbeddedCover,
} from "./directMediaMetadata";
import {
  buildCorsProxyUrl,
  DEFAULT_MEDIA_PROBE_TIMEOUT_MS,
  getEffectiveCorsProxy,
} from "./parseMediaMetaData";
import type { DirectMediaFormat } from "./UrlExtractor";

export const CONTAINER_HEAD_MAX_BYTES = 256 * 1024;
export const CONTAINER_TAIL_MAX_BYTES = 64 * 1024;
export const ID3V1_TAIL_BYTES = 128;

export type ContainerFamily = "mp3" | "isobmff" | "flac" | "ogg";

export interface ContainerProbeOptions {
  format?: DirectMediaFormat;
  contentType?: string;
  contentLength?: number;
  isLive?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  corsProxy?: string;
  /** 是否提取内嵌封面字节（APIC / covr / PICTURE），默认 false，供 Entry 7 复用 */
  includeCover?: boolean;
  /**
   * 头读（直连或经代理）拿到 404 / 410 时回调，把状态码交给调用方判失效（Entry 9）。
   * 续读、尾读不回调：它们在头读拿到 2xx 之后才发，请求的可能是跳转后的一次性地址。
   */
  onGone?: (status: 404 | 410) => void;
}

export interface ContainerParseOptions {
  includeCover?: boolean;
  /** 已知文件总字节数（用于 FLAC 平均码率或 MP3 估算等，仅在明确已知时传入） */
  totalSize?: number;
  /** 当前缓冲是否已包含完整文件（为 true 时可直接从内存末尾读 ID3v1） */
  isCompleteFile?: boolean;
}

const EXCLUDED_FORMATS = new Set<DirectMediaFormat>([
  "m3u8",
  "flv",
  "webm",
  "weba",
  "wav",
  "aac",
  "mkv",
]);

const EXT_TO_FAMILY: Record<string, ContainerFamily> = {
  mp3: "mp3",
  mp4: "isobmff",
  m4a: "isobmff",
  mov: "isobmff",
  m4v: "isobmff",
  flac: "flac",
  ogg: "ogg",
  oga: "ogg",
  opus: "ogg",
};

const EXCLUDED_MIME_FRAGMENTS = [
  "mpegurl",
  "m3u8",
  "flv",
  "webm",
  "wav",
  "aac",
  "matroska",
];

const MAX_ID3_FRAMES = 512;
const MAX_ID3_STACK = 4;
const MAX_ISO_BOXES = 1024;
const MAX_ISO_DEPTH = 12;
const MAX_FLAC_BLOCKS = 128;
const MAX_OGG_PAGES = 256;
const MAX_VORBIS_COMMENTS = 1024;
const MAX_MPEG_SCAN_BYTES = 32 * 1024;

// ================= 通用字节与文本工具 =================

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const utf16LeDecoder = new TextDecoder("utf-16le", { fatal: false });
const utf16BeDecoder = new TextDecoder("utf-16be", { fatal: false });

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint24BE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] << 16) | (bytes[offset + 1] << 8) | bytes[offset + 2]
  );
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

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

function readUint64BE(bytes: Uint8Array, offset: number): number | undefined {
  const hi = readUint32BE(bytes, offset);
  const lo = readUint32BE(bytes, offset + 4);
  if (hi > 0x1fffff) return undefined;
  return hi * 0x100000000 + lo;
}

function readSynchsafe32(bytes: Uint8Array, offset: number): number | undefined {
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];
  if ((b0 | b1 | b2 | b3) & 0x80) return undefined;
  return (b0 << 21) | (b1 << 14) | (b2 << 7) | b3;
}

function readRawLatin1(
  bytes: Uint8Array,
  start: number,
  length: number,
): string {
  const end = Math.min(bytes.length, start + length);
  let out = "";
  for (let i = start; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function cleanTagText(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/^\uFEFF/, "")
    .replace(/\0+/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || undefined;
}

function decodeUtf8(bytes: Uint8Array, start: number, end: number): string {
  if (end <= start) return "";
  return utf8Decoder.decode(bytes.subarray(start, end));
}

function decodeUtf16(
  bytes: Uint8Array,
  start: number,
  end: number,
  bigEndian: boolean,
): string {
  const len = (end - start) & ~1;
  if (len <= 0) return "";
  const slice = bytes.subarray(start, start + len);
  return (bigEndian ? utf16BeDecoder : utf16LeDecoder).decode(slice);
}

function decodeUtf16WithBom(
  bytes: Uint8Array,
  start: number,
  end: number,
): string {
  if (end - start < 2) return "";
  const b0 = bytes[start];
  const b1 = bytes[start + 1];
  if (b0 === 0xfe && b1 === 0xff) {
    return decodeUtf16(bytes, start + 2, end, true);
  }
  if (b0 === 0xff && b1 === 0xfe) {
    return decodeUtf16(bytes, start + 2, end, false);
  }
  return decodeUtf16(bytes, start, end, false);
}

function sniffImageMime(bytes: Uint8Array, start: number, end: number): string | undefined {
  const len = end - start;
  if (len < 4) return undefined;
  if (bytes[start] === 0xff && bytes[start + 1] === 0xd8 && bytes[start + 2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[start] === 0x89 &&
    bytes[start + 1] === 0x50 &&
    bytes[start + 2] === 0x4e &&
    bytes[start + 3] === 0x47
  ) {
    return "image/png";
  }
  if (
    len >= 12 &&
    bytes[start] === 0x52 &&
    bytes[start + 1] === 0x49 &&
    bytes[start + 2] === 0x46 &&
    bytes[start + 3] === 0x46 &&
    bytes[start + 8] === 0x57 &&
    bytes[start + 9] === 0x45 &&
    bytes[start + 10] === 0x42 &&
    bytes[start + 11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes[start] === 0x47 &&
    bytes[start + 1] === 0x49 &&
    bytes[start + 2] === 0x46 &&
    bytes[start + 3] === 0x38
  ) {
    return "image/gif";
  }
  if (bytes[start] === 0x42 && bytes[start + 1] === 0x4d) {
    return "image/bmp";
  }
  return undefined;
}

function normalizeImageMime(
  rawMime: string | undefined,
  bytes: Uint8Array,
  start: number,
  end: number,
): string | undefined {
  const normalized = (rawMime || "").trim().toLowerCase();
  if (normalized === "-->") return undefined; // 外部链接而非内嵌字节
  if (normalized === "image/jpg" || normalized === "jpg" || normalized === "jpeg") {
    return "image/jpeg";
  }
  if (normalized === "png") return "image/png";
  if (normalized === "webp") return "image/webp";
  if (normalized === "gif") return "image/gif";
  if (normalized.startsWith("image/")) return normalized;
  return sniffImageMime(bytes, start, end);
}

function hasAnyTag(tags: DirectMediaContainerTags): boolean {
  return Boolean(
    tags.title ||
      tags.artist ||
      tags.album ||
      tags.bitRate ||
      tags.duration ||
      tags.sampleRate ||
      tags.cover,
  );
}

function finalizeTags(
  tags: DirectMediaContainerTags,
): DirectMediaContainerTags | undefined {
  const out: DirectMediaContainerTags = {};
  const title = cleanTagText(tags.title);
  const artist = cleanTagText(tags.artist);
  const album = cleanTagText(tags.album);
  if (title) out.title = title;
  if (artist) out.artist = artist;
  if (album) out.album = album;
  if (
    typeof tags.bitRate === "number" &&
    Number.isFinite(tags.bitRate) &&
    tags.bitRate > 0
  ) {
    const rounded = Math.round(tags.bitRate);
    if (rounded > 0) out.bitRate = rounded;
  }
  if (
    typeof tags.duration === "number" &&
    Number.isFinite(tags.duration) &&
    tags.duration > 0
  ) {
    out.duration = tags.duration;
  }
  if (
    typeof tags.sampleRate === "number" &&
    Number.isFinite(tags.sampleRate) &&
    tags.sampleRate > 0
  ) {
    out.sampleRate = Math.round(tags.sampleRate);
  }
  if (tags.cover && tags.cover.data.byteLength > 0 && tags.cover.mimeType) {
    out.cover = tags.cover;
  }
  return hasAnyTag(out) ? out : undefined;
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0].byteLength === totalLength) {
    return chunks[0];
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

// ================= 格式识别 =================

export function resolveContainerFamily(
  url: string,
  format?: DirectMediaFormat,
  contentType?: string,
): ContainerFamily | null {
  if (format) {
    if (EXCLUDED_FORMATS.has(format)) return null;
    if (format in EXT_TO_FAMILY) {
      return EXT_TO_FAMILY[format];
    }
  }

  if (contentType) {
    const mime = contentType.split(";")[0].trim().toLowerCase();
    if (mime) {
      if (EXCLUDED_MIME_FRAGMENTS.some((frag) => mime.includes(frag))) {
        return null;
      }
      if (
        mime.startsWith("audio/") &&
        (mime.includes("mpeg") || mime.includes("mp3"))
      ) {
        return "mp3";
      }
      if (
        mime.includes("mp4") ||
        mime.includes("m4a") ||
        mime.includes("quicktime") ||
        mime.includes("m4v")
      ) {
        return "isobmff";
      }
      if (mime.includes("flac")) return "flac";
      if (mime.includes("ogg") || mime.includes("opus")) return "ogg";
    }
  }

  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-z0-9]+)$/i);
    if (match) {
      const ext = match[1].toLowerCase();
      if (ext in EXT_TO_FAMILY) {
        return EXT_TO_FAMILY[ext];
      }
    }
  } catch {
    // ignore invalid URL
  }

  return null;
}

// ================= 公共 VorbisComment 解析（FLAC / OGG / Opus 共用）=================

export function parseVorbisComment(
  bytes: Uint8Array,
  start: number,
  end: number,
): Pick<DirectMediaContainerTags, "title" | "artist" | "album"> {
  const result: Pick<DirectMediaContainerTags, "title" | "artist" | "album"> = {};
  const limit = Math.min(end, bytes.length);
  let pos = start;
  if (pos + 4 > limit) return result;

  const vendorLen = readUint32LE(bytes, pos);
  pos += 4;
  if (vendorLen > limit - pos) return result;
  pos += vendorLen;

  if (pos + 4 > limit) return result;
  const commentCount = Math.min(readUint32LE(bytes, pos), MAX_VORBIS_COMMENTS);
  pos += 4;

  let albumArtist: string | undefined;

  for (let i = 0; i < commentCount; i++) {
    if (pos + 4 > limit) break;
    const len = readUint32LE(bytes, pos);
    pos += 4;
    if (len === 0) continue;
    if (len > limit - pos) break;

    const entryStart = pos;
    const entryEnd = pos + len;
    pos = entryEnd;

    // 先在字段名前缀定位 '='，避免对超大 METADATA_BLOCK_PICTURE 做 UTF-8 解码
    const keyScanLimit = Math.min(entryEnd, entryStart + 64);
    let eqPos = -1;
    for (let k = entryStart; k < keyScanLimit; k++) {
      if (bytes[k] === 0x3d) {
        eqPos = k;
        break;
      }
    }
    if (eqPos <= entryStart) continue;

    const key = readRawLatin1(bytes, entryStart, eqPos - entryStart)
      .trim()
      .toUpperCase();
    if (
      key !== "TITLE" &&
      key !== "ARTIST" &&
      key !== "ALBUMARTIST" &&
      key !== "ALBUM"
    ) {
      continue;
    }

    const value = cleanTagText(decodeUtf8(bytes, eqPos + 1, entryEnd));
    if (!value) continue;

    if (key === "TITLE" && !result.title) {
      result.title = value;
    } else if (key === "ARTIST" && !result.artist) {
      result.artist = value;
    } else if (key === "ALBUMARTIST" && !albumArtist) {
      albumArtist = value;
    } else if (key === "ALBUM" && !result.album) {
      result.album = value;
    }
  }

  if (!result.artist && albumArtist) {
    result.artist = albumArtist;
  }

  return result;
}

// ================= 1. MP3 解析器（ID3v2.2/2.3/2.4 + MPEG 帧头 + ID3v1）=================

function removeUnsync(src: Uint8Array): Uint8Array {
  let hasUnsync = false;
  for (let i = 0; i + 1 < src.length; i++) {
    if (src[i] === 0xff && src[i + 1] === 0x00) {
      hasUnsync = true;
      break;
    }
  }
  if (!hasUnsync) return src;
  const out = new Uint8Array(src.length);
  let j = 0;
  for (let i = 0; i < src.length; i++) {
    out[j++] = src[i];
    if (src[i] === 0xff && i + 1 < src.length && src[i + 1] === 0x00) {
      i++;
    }
  }
  return out.subarray(0, j);
}

function isValidId3FrameId(bytes: Uint8Array, offset: number, len: number): boolean {
  if (offset + len > bytes.length) return false;
  for (let i = 0; i < len; i++) {
    const c = bytes[offset + i];
    const isUpper = c >= 0x41 && c <= 0x5a;
    const isDigit = c >= 0x30 && c <= 0x39;
    if (!isUpper && !isDigit) return false;
  }
  return true;
}

function findTerminator(
  bytes: Uint8Array,
  start: number,
  end: number,
  twoByte: boolean,
): number {
  if (!twoByte) {
    for (let i = start; i < end; i++) {
      if (bytes[i] === 0x00) return i;
    }
    return -1;
  }
  for (let i = start; i + 1 < end; i += 2) {
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x00) return i;
  }
  return -1;
}

function decodeId3TextFrame(
  payload: Uint8Array,
  majorVersion: number,
): string | undefined {
  if (payload.byteLength <= 1) return undefined;
  const encoding = payload[0];
  const start = 1;
  const end = payload.byteLength;

  if (encoding > 3) return undefined;

  const isUtf16 = encoding === 1 || encoding === 2;
  const decodeSlice = (s: number, e: number): string => {
    if (e <= s) return "";
    switch (encoding) {
      case 0:
        return readRawLatin1(payload, s, e - s);
      case 1:
        return decodeUtf16WithBom(payload, s, e);
      case 2:
        return decodeUtf16(payload, s, e, true);
      case 3:
        return decodeUtf8(payload, s, e);
      default:
        return "";
    }
  };

  // ID3v2.2 / v2.3 文本帧以首个 NUL 结束；ID3v2.4 支持 NUL 分隔多值
  if (majorVersion < 4) {
    const nul = findTerminator(payload, start, end, isUtf16);
    const sliceEnd = nul >= 0 ? nul : end;
    return cleanTagText(decodeSlice(start, sliceEnd));
  }

  const parts: string[] = [];
  let cursor = start;
  const step = isUtf16 ? 2 : 1;
  while (cursor < end) {
    const nul = findTerminator(payload, cursor, end, isUtf16);
    const segEnd = nul >= 0 ? nul : end;
    const text = cleanTagText(decodeSlice(cursor, segEnd));
    if (text) parts.push(text);
    if (nul < 0) break;
    cursor = nul + step;
  }
  return parts.length > 0 ? parts.join(" / ") : undefined;
}

function parseId3PictureFrame(
  payload: Uint8Array,
  majorVersion: number,
): { cover: DirectMediaEmbeddedCover; pictureType: number } | undefined {
  if (payload.byteLength < 6) return undefined;
  const encoding = payload[0];
  if (encoding > 3) return undefined;
  const isUtf16 = encoding === 1 || encoding === 2;

  let pos = 1;
  let rawMime: string;

  if (majorVersion === 2) {
    // ID3v2.2 PIC: 3 字节格式（如 JPG / PNG）
    if (pos + 4 > payload.byteLength) return undefined;
    rawMime = readRawLatin1(payload, pos, 3);
    pos += 3;
  } else {
    // ID3v2.3 / v2.4 APIC: NUL 结尾 MIME 字符串
    const mimeEnd = findTerminator(payload, pos, payload.byteLength, false);
    if (mimeEnd < 0) return undefined;
    rawMime = readRawLatin1(payload, pos, mimeEnd - pos);
    pos = mimeEnd + 1;
  }

  if (pos >= payload.byteLength) return undefined;
  const pictureType = payload[pos++];

  const descEnd = findTerminator(payload, pos, payload.byteLength, isUtf16);
  if (descEnd < 0) return undefined;
  pos = descEnd + (isUtf16 ? 2 : 1);

  if (pos >= payload.byteLength) return undefined;
  const mimeType = normalizeImageMime(rawMime, payload, pos, payload.byteLength);
  if (!mimeType) return undefined;

  return {
    pictureType,
    cover: {
      data: payload.slice(pos),
      mimeType,
    },
  };
}

interface Id3v2Result {
  tags: DirectMediaContainerTags;
  /** ID3v2 标签在原始流中占用的总字节数（含 10B 头与可选 10B footer） */
  tagTotalBytes: number;
}

function parseId3v2At(
  bytes: Uint8Array,
  startOffset: number,
  includeCover: boolean,
): Id3v2Result | undefined {
  if (startOffset + 10 > bytes.length) return undefined;
  if (
    bytes[startOffset] !== 0x49 ||
    bytes[startOffset + 1] !== 0x44 ||
    bytes[startOffset + 2] !== 0x33
  ) {
    return undefined;
  }

  const majorVersion = bytes[startOffset + 3];
  const revision = bytes[startOffset + 4];
  if (majorVersion < 2 || majorVersion > 4 || revision === 0xff) {
    return undefined;
  }

  const flags = bytes[startOffset + 5];
  const tagSize = readSynchsafe32(bytes, startOffset + 6);
  if (tagSize === undefined) return undefined;

  const hasFooter = majorVersion === 4 && (flags & 0x10) !== 0;
  const tagTotalBytes = 10 + tagSize + (hasFooter ? 10 : 0);

  // ID3v2.2 压缩标签（flag bit 6）跳过内容
  if (majorVersion === 2 && (flags & 0x40) !== 0) {
    return { tags: {}, tagTotalBytes };
  }

  const rawBodyEnd = Math.min(bytes.length, startOffset + 10 + tagSize);
  const rawBody = bytes.subarray(startOffset + 10, rawBodyEnd);
  const body =
    majorVersion < 4 && (flags & 0x80) !== 0 ? removeUnsync(rawBody) : rawBody;
  const bodyLen = body.byteLength;
  const tagTruncated = startOffset + 10 + tagSize > bytes.length;

  let pos = 0;

  // 跳过 Extended Header
  if (majorVersion === 3 && (flags & 0x40) !== 0) {
    if (pos + 4 > bodyLen) return { tags: {}, tagTotalBytes };
    const extSize = readUint32BE(body, pos);
    pos += 4 + extSize;
    if (pos > bodyLen) return { tags: {}, tagTotalBytes };
  } else if (majorVersion === 4 && (flags & 0x40) !== 0) {
    if (pos + 4 > bodyLen) return { tags: {}, tagTotalBytes };
    const extSize = readSynchsafe32(body, pos);
    if (extSize === undefined || extSize < 6) return { tags: {}, tagTotalBytes };
    pos += extSize;
    if (pos > bodyLen) return { tags: {}, tagTotalBytes };
  }

  const tags: DirectMediaContainerTags = {};
  let fallbackArtist: string | undefined;
  let coverPriority = -1; // 3 (Front Cover) > 其他图片

  const frameHeaderLen = majorVersion === 2 ? 6 : 10;
  const frameIdLen = majorVersion === 2 ? 3 : 4;

  for (let frameCount = 0; frameCount < MAX_ID3_FRAMES; frameCount++) {
    if (pos >= bodyLen || body[pos] === 0x00) break;
    if (pos + frameHeaderLen > bodyLen) break;
    if (!isValidId3FrameId(body, pos, frameIdLen)) break;

    const frameId = readRawLatin1(body, pos, frameIdLen);
    let frameSize: number;
    let frameFlags2 = 0;

    if (majorVersion === 2) {
      frameSize = readUint24BE(body, pos + 3);
    } else if (majorVersion === 3) {
      frameSize = readUint32BE(body, pos + 4);
      frameFlags2 = body[pos + 9];
    } else {
      const synch = readSynchsafe32(body, pos + 4);
      // 兼容部分历史编码器在 v2.4 中误写非 synchsafe 长度
      frameSize = synch !== undefined ? synch : readUint32BE(body, pos + 4);
      frameFlags2 = body[pos + 9];
    }

    if (frameSize <= 0) break;

    const frameDataStart = pos + frameHeaderLen;
    const frameDataEnd = frameDataStart + frameSize;
    const isFrameTruncated = frameDataEnd > bodyLen;
    const availEnd = Math.min(frameDataEnd, bodyLen);
    pos = frameDataEnd;

    // 跳过加密或压缩帧
    if (majorVersion === 3 && (frameFlags2 & 0xc0) !== 0) {
      if (isFrameTruncated) break;
      continue;
    }
    if (majorVersion === 4 && (frameFlags2 & 0x0c) !== 0) {
      if (isFrameTruncated) break;
      continue;
    }

    const isTitle = frameId === "TIT2" || frameId === "TT2";
    const isArtist = frameId === "TPE1" || frameId === "TP1";
    const isAlbumArtist = frameId === "TPE2" || frameId === "TP2";
    const isAlbum = frameId === "TALB" || frameId === "TAL";
    const isPic =
      includeCover && (frameId === "APIC" || frameId === "PIC");

    if (!isTitle && !isArtist && !isAlbumArtist && !isAlbum && !isPic) {
      if (isFrameTruncated) break;
      continue;
    }

    // 封面帧被截断时绝不输出半截坏图
    if (isPic && (isFrameTruncated || (tagTruncated && availEnd === bodyLen && frameDataEnd > bodyLen))) {
      break;
    }

    let payloadStart = frameDataStart;
    if (majorVersion === 3 && (frameFlags2 & 0x20) !== 0) {
      payloadStart += 1; // grouping identity
    } else if (majorVersion === 4) {
      if ((frameFlags2 & 0x40) !== 0) payloadStart += 1; // grouping
      if ((frameFlags2 & 0x01) !== 0) payloadStart += 4; // data length indicator
    }

    if (payloadStart >= availEnd) {
      if (isFrameTruncated) break;
      continue;
    }

    let payload = body.subarray(payloadStart, availEnd);
    if (majorVersion === 4 && ((frameFlags2 & 0x02) !== 0 || (flags & 0x80) !== 0)) {
      payload = removeUnsync(payload);
    }

    if (isPic) {
      const pic = parseId3PictureFrame(payload, majorVersion);
      if (pic) {
        const prio = pic.pictureType === 3 ? 2 : 1;
        if (prio > coverPriority) {
          tags.cover = pic.cover;
          coverPriority = prio;
        }
      }
    } else {
      const text = decodeId3TextFrame(payload, majorVersion);
      if (text) {
        if (isTitle && !tags.title) tags.title = text;
        else if (isArtist && !tags.artist) tags.artist = text;
        else if (isAlbumArtist && !fallbackArtist) fallbackArtist = text;
        else if (isAlbum && !tags.album) tags.album = text;
      }
    }

    if (isFrameTruncated) break;
  }

  if (!tags.artist && fallbackArtist) {
    tags.artist = fallbackArtist;
  }

  return { tags, tagTotalBytes };
}

// MPEG 音频帧表（索引 0 和 15 无效）
const MPEG1_L1_BITRATES = [
  0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0,
];
const MPEG1_L2_BITRATES = [
  0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0,
];
const MPEG1_L3_BITRATES = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
];
const MPEG2_L1_BITRATES = [
  0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0,
];
const MPEG2_L23_BITRATES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
];

const MPEG_SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000], // MPEG 2.5
};

interface MpegFrameHeader {
  versionBits: number;
  layerBits: number;
  bitRate: number;
  sampleRate: number;
  frameLength: number;
  channelMode: number;
  samplesPerFrame: number;
}

function parseMpegFrameHeaderAt(
  bytes: Uint8Array,
  offset: number,
): MpegFrameHeader | undefined {
  if (offset + 4 > bytes.length) return undefined;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];

  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return undefined;

  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  if (versionBits === 1 || layerBits === 0) return undefined;

  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  if (bitrateIdx === 0 || bitrateIdx === 15 || sampleRateIdx === 3) {
    return undefined;
  }

  const padding = (b2 >> 1) & 0x01;
  const channelMode = (b3 >> 6) & 0x03;

  let bitRate: number;
  if (versionBits === 3) {
    bitRate =
      layerBits === 3
        ? MPEG1_L1_BITRATES[bitrateIdx]
        : layerBits === 2
          ? MPEG1_L2_BITRATES[bitrateIdx]
          : MPEG1_L3_BITRATES[bitrateIdx];
  } else {
    bitRate =
      layerBits === 3
        ? MPEG2_L1_BITRATES[bitrateIdx]
        : MPEG2_L23_BITRATES[bitrateIdx];
  }

  const sampleRates = MPEG_SAMPLE_RATES[versionBits];
  if (!sampleRates || bitRate <= 0) return undefined;
  const sampleRate = sampleRates[sampleRateIdx];

  let frameLength: number;
  let samplesPerFrame: number;
  if (layerBits === 3) {
    // Layer I
    frameLength = (Math.floor((12 * bitRate * 1000) / sampleRate) + padding) * 4;
    samplesPerFrame = 384;
  } else if (layerBits === 2) {
    // Layer II
    frameLength = Math.floor((144 * bitRate * 1000) / sampleRate + padding);
    samplesPerFrame = 1152;
  } else {
    // Layer III (MP3)
    const coeff = versionBits === 3 ? 144 : 72;
    frameLength = Math.floor((coeff * bitRate * 1000) / sampleRate + padding);
    samplesPerFrame = versionBits === 3 ? 1152 : 576;
  }

  if (frameLength < 4) return undefined;
  return {
    versionBits,
    layerBits,
    bitRate,
    sampleRate,
    frameLength,
    channelMode,
    samplesPerFrame,
  };
}

function parseMpegAudioInfo(
  bytes: Uint8Array,
  audioStart: number,
  totalSize?: number,
): { bitRate?: number; sampleRate?: number; duration?: number } {
  if (audioStart >= bytes.length - 4) return {};
  const scanEnd = Math.min(bytes.length - 4, audioStart + MAX_MPEG_SCAN_BYTES);

  for (let pos = audioStart; pos <= scanEnd; pos++) {
    if (bytes[pos] !== 0xff) continue;
    const frame = parseMpegFrameHeaderAt(bytes, pos);
    if (!frame) continue;

    const nextPos = pos + frame.frameLength;
    // 若缓冲区内有后续帧，校验下一帧同步与版本/层一致，降低随机数据误判
    if (nextPos + 4 <= bytes.length) {
      const nextIsId3v1 =
        bytes[nextPos] === 0x54 &&
        bytes[nextPos + 1] === 0x41 &&
        bytes[nextPos + 2] === 0x47;
      if (!nextIsId3v1) {
        const nextFrame = parseMpegFrameHeaderAt(bytes, nextPos);
        if (
          !nextFrame ||
          nextFrame.versionBits !== frame.versionBits ||
          nextFrame.layerBits !== frame.layerBits
        ) {
          continue;
        }
      }
    }

    let bitRate = frame.bitRate;
    let duration: number | undefined;

    // 检查 Layer III 的 Xing / Info VBR 头
    if (frame.layerBits === 1) {
      const isMono = frame.channelMode === 3;
      const sideInfoSize =
        frame.versionBits === 3 ? (isMono ? 17 : 32) : isMono ? 9 : 17;
      const xingPos = pos + 4 + sideInfoSize;
      if (xingPos + 8 <= Math.min(bytes.length, nextPos)) {
        const marker = readRawLatin1(bytes, xingPos, 4);
        if (marker === "Xing" || marker === "Info") {
          const xingFlags = readUint32BE(bytes, xingPos + 4);
          let cursor = xingPos + 8;
          let totalFrames: number | undefined;
          let totalAudioBytes: number | undefined;
          if ((xingFlags & 0x01) !== 0 && cursor + 4 <= bytes.length) {
            totalFrames = readUint32BE(bytes, cursor);
            cursor += 4;
          }
          if ((xingFlags & 0x02) !== 0 && cursor + 4 <= bytes.length) {
            totalAudioBytes = readUint32BE(bytes, cursor);
            cursor += 4;
          }
          if (totalFrames && totalFrames > 0) {
            duration = (totalFrames * frame.samplesPerFrame) / frame.sampleRate;
            if (totalAudioBytes && totalAudioBytes > 0 && duration > 0) {
              const avgKbps = Math.round((totalAudioBytes * 8) / duration / 1000);
              if (avgKbps > 0) bitRate = avgKbps;
            }
          }
        }
      }
    }

    // 已知完整文件总长且无 VBR 帧计数时，用 CBR 码率估算时长兜底
    if (
      duration === undefined &&
      totalSize !== undefined &&
      totalSize > pos &&
      bitRate > 0
    ) {
      const audioBytes = totalSize - pos;
      const est = (audioBytes * 8) / (bitRate * 1000);
      if (Number.isFinite(est) && est > 0) {
        duration = est;
      }
    }

    return { bitRate, sampleRate: frame.sampleRate, duration };
  }

  return {};
}

export function parseId3v1(
  bytes: Uint8Array,
): Pick<DirectMediaContainerTags, "title" | "artist" | "album"> | undefined {
  if (bytes.byteLength < ID3V1_TAIL_BYTES) return undefined;
  const start = bytes.byteLength - ID3V1_TAIL_BYTES;
  if (
    bytes[start] !== 0x54 ||
    bytes[start + 1] !== 0x41 ||
    bytes[start + 2] !== 0x47
  ) {
    return undefined;
  }

  const readField = (offset: number, length: number): string | undefined => {
    const fieldEnd = offset + length;
    let nulIdx = fieldEnd;
    for (let i = offset; i < fieldEnd; i++) {
      if (bytes[i] === 0x00) {
        nulIdx = i;
        break;
      }
    }
    return cleanTagText(readRawLatin1(bytes, offset, nulIdx - offset));
  };

  const title = readField(start + 3, 30);
  const artist = readField(start + 33, 30);
  const album = readField(start + 63, 30);

  if (!title && !artist && !album) return undefined;
  const out: Pick<DirectMediaContainerTags, "title" | "artist" | "album"> = {};
  if (title) out.title = title;
  if (artist) out.artist = artist;
  if (album) out.album = album;
  return out;
}

export function parseMp3Metadata(
  bytes: Uint8Array,
  options: ContainerParseOptions = {},
): DirectMediaContainerTags | undefined {
  const includeCover = Boolean(options.includeCover);
  const tags: DirectMediaContainerTags = {};
  let audioStart = 0;

  // 支持连续前置 ID3v2 标签（极少数文件叠了两层）
  for (let i = 0; i < MAX_ID3_STACK; i++) {
    const id3 = parseId3v2At(bytes, audioStart, includeCover);
    if (!id3) break;
    if (!tags.title && id3.tags.title) tags.title = id3.tags.title;
    if (!tags.artist && id3.tags.artist) tags.artist = id3.tags.artist;
    if (!tags.album && id3.tags.album) tags.album = id3.tags.album;
    if (!tags.cover && id3.tags.cover) tags.cover = id3.tags.cover;
    audioStart += id3.tagTotalBytes;
    if (audioStart >= bytes.length) break;
  }

  const mpeg = parseMpegAudioInfo(bytes, audioStart, options.totalSize);
  if (mpeg.bitRate) tags.bitRate = mpeg.bitRate;
  if (mpeg.sampleRate) tags.sampleRate = mpeg.sampleRate;
  if (mpeg.duration) tags.duration = mpeg.duration;

  // 若当前缓冲已含完整文件且仍缺标题或歌手，直接从末尾 128 B 读 ID3v1
  if (
    options.isCompleteFile &&
    (!tags.title || !tags.artist) &&
    bytes.byteLength >= ID3V1_TAIL_BYTES
  ) {
    const v1 = parseId3v1(bytes);
    if (v1) {
      if (!tags.title && v1.title) tags.title = v1.title;
      if (!tags.artist && v1.artist) tags.artist = v1.artist;
      if (!tags.album && v1.album) tags.album = v1.album;
    }
  }

  return finalizeTags(tags);
}

// ================= 2. ISO BMFF 解析器（MP4 / M4A / MOV / M4V）=================

interface IsoBoxHeader {
  type: string;
  headerSize: number;
  boxSize: number;
  contentStart: number;
  boxEnd: number;
}

function readIsoBoxHeader(
  bytes: Uint8Array,
  pos: number,
  limit: number,
): IsoBoxHeader | null {
  if (pos < 0 || pos + 8 > limit) return null;
  const size32 = readUint32BE(bytes, pos);
  const type = readRawLatin1(bytes, pos + 4, 4);

  // size === 0 或 < headerSize 一律止步，防越界与死循环
  if (size32 === 0) return null;

  let headerSize = 8;
  let boxSize = size32;

  if (size32 === 1) {
    if (pos + 16 > limit) return null;
    const largeSize = readUint64BE(bytes, pos + 8);
    if (largeSize === undefined || largeSize < 16) return null;
    headerSize = 16;
    boxSize = largeSize;
  } else if (size32 < 8) {
    return null;
  }

  const boxEnd = pos + boxSize;
  if (!Number.isSafeInteger(boxEnd) || boxEnd <= pos) return null;

  return {
    type,
    headerSize,
    boxSize,
    contentStart: pos + headerSize,
    boxEnd,
  };
}

const KNOWN_META_CHILDREN = new Set([
  "hdlr",
  "ilst",
  "keys",
  "mhdr",
  "free",
  "skip",
  "pitm",
  "dinf",
  "iloc",
  "iinf",
  "iprp",
  "iref",
  "xml ",
  "bxml",
]);

const KNOWN_MOOV_CHILDREN = new Set([
  "mvhd",
  "trak",
  "udta",
  "meta",
  "iods",
  "mvex",
  "free",
  "skip",
  "pssh",
  "cmov",
]);

function hasKnownBoxAt(
  bytes: Uint8Array,
  pos: number,
  limit: number,
  knownTypes: Set<string>,
): boolean {
  const box = readIsoBoxHeader(bytes, pos, limit);
  if (!box) return false;
  return knownTypes.has(box.type);
}

function parseMvhdBox(
  bytes: Uint8Array,
  start: number,
  end: number,
): number | undefined {
  if (start + 4 > end) return undefined;
  const version = bytes[start];
  let timescale = 0;
  let duration: number | undefined;

  if (version === 0) {
    if (start + 20 > end) return undefined;
    timescale = readUint32BE(bytes, start + 12);
    const rawDur = readUint32BE(bytes, start + 16);
    if (rawDur !== 0 && rawDur !== 0xffffffff) {
      duration = rawDur;
    }
  } else if (version === 1) {
    if (start + 32 > end) return undefined;
    timescale = readUint32BE(bytes, start + 20);
    const hi = readUint32BE(bytes, start + 24);
    const lo = readUint32BE(bytes, start + 28);
    if (!(hi === 0xffffffff && lo === 0xffffffff)) {
      const rawDur = readUint64BE(bytes, start + 24);
      if (rawDur !== undefined && rawDur > 0) {
        duration = rawDur;
      }
    }
  } else {
    return undefined;
  }

  if (timescale > 0 && duration !== undefined && duration > 0) {
    const seconds = duration / timescale;
    if (Number.isFinite(seconds) && seconds > 0) {
      return seconds;
    }
  }
  return undefined;
}

function parseEsdsBitrate(
  bytes: Uint8Array,
  start: number,
  end: number,
): number | undefined {
  // esds 为 FullBox：跳过 4 字节 version + flags
  let pos = start + 4;
  if (pos >= end) return undefined;

  const readDescrLength = (): number | undefined => {
    let len = 0;
    for (let i = 0; i < 4; i++) {
      if (pos >= end) return undefined;
      const b = bytes[pos++];
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) return len;
    }
    return len;
  };

  // 查找 ES_DescrTag (0x03) -> DecoderConfigDescrTag (0x04)
  for (let steps = 0; steps < 32 && pos < end; steps++) {
    const tag = bytes[pos++];
    const len = readDescrLength();
    if (len === undefined) return undefined;
    const descrEnd = Math.min(end, pos + len);

    if (tag === 0x03) {
      // ES_ID (2B) + flags (1B)
      if (pos + 3 > descrEnd) return undefined;
      const esFlags = bytes[pos + 2];
      pos += 3;
      if ((esFlags & 0x80) !== 0) pos += 2; // streamDependenceFlag
      if ((esFlags & 0x40) !== 0) {
        if (pos >= descrEnd) return undefined;
        pos += 1 + bytes[pos]; // URL
      }
      if ((esFlags & 0x20) !== 0) pos += 2; // OCRstreamFlag
      continue;
    }

    if (tag === 0x04) {
      // objectTypeIndication(1) + streamType(1) + bufferSizeDB(3) + maxBitrate(4) + avgBitrate(4)
      if (pos + 13 > descrEnd) return undefined;
      const maxBitrate = readUint32BE(bytes, pos + 5);
      const avgBitrate = readUint32BE(bytes, pos + 9);
      const bps = avgBitrate > 0 ? avgBitrate : maxBitrate;
      if (bps > 0) {
        const kbps = Math.round(bps / 1000);
        if (kbps > 0) return kbps;
      }
      return undefined;
    }

    pos = descrEnd;
  }

  return undefined;
}

function parseStsdAudioInfo(
  bytes: Uint8Array,
  start: number,
  end: number,
  tags: DirectMediaContainerTags,
): void {
  // FullBox: version/flags (4) + entry_count (4)
  if (start + 8 > end) return;
  const entryCount = Math.min(readUint32BE(bytes, start + 4), 16);
  let pos = start + 8;

  for (let i = 0; i < entryCount && pos + 8 <= end; i++) {
    const entry = readIsoBoxHeader(bytes, pos, end);
    if (!entry) break;
    const entryEnd = Math.min(entry.boxEnd, end);

    if (entry.type === "mp4a" || entry.type === "alac" || entry.type === "fLaC") {
      // AudioSampleEntry：按 QuickTime Sound Sample Description version (0 / 1 / 2) 解析采样率与子 box 起点
      if (entry.contentStart + 28 <= entryEnd) {
        const version = readUint16BE(bytes, entry.contentStart + 8);
        let childPos = -1;

        if (version === 0) {
          const sr = readUint16BE(bytes, entry.contentStart + 24);
          if (sr > 0 && !tags.sampleRate) {
            tags.sampleRate = sr;
          }
          childPos = entry.contentStart + 28;
        } else if (version === 1) {
          if (entry.contentStart + 44 <= entryEnd) {
            const sr = readUint16BE(bytes, entry.contentStart + 24);
            if (sr > 0 && !tags.sampleRate) {
              tags.sampleRate = sr;
            }
            childPos = entry.contentStart + 44;
          }
        } else if (version === 2) {
          if (entry.contentStart + 64 <= entryEnd) {
            const sizeOfStructOnly = readUint32BE(bytes, entry.contentStart + 28);
            const rawSr = new DataView(
              bytes.buffer,
              bytes.byteOffset + entry.contentStart + 32,
              8,
            ).getFloat64(0, false);
            if (Number.isFinite(rawSr) && rawSr > 0 && !tags.sampleRate) {
              const sr = Math.round(rawSr);
              if (sr > 0) tags.sampleRate = sr;
            }
            const structPayloadSize =
              sizeOfStructOnly >= 72 ? Math.max(64, sizeOfStructOnly - 8) : 64;
            childPos = entry.contentStart + structPayloadSize;
          }
        }

        for (let c = 0; childPos >= 0 && c < 32 && childPos + 8 <= entryEnd; c++) {
          const child = readIsoBoxHeader(bytes, childPos, entryEnd);
          if (!child) break;
          const childEnd = Math.min(child.boxEnd, entryEnd);
          if (child.type === "esds" && !tags.bitRate) {
            const kbps = parseEsdsBitrate(bytes, child.contentStart, childEnd);
            if (kbps) tags.bitRate = kbps;
          } else if (child.type === "btrt" && !tags.bitRate) {
            if (child.contentStart + 12 <= childEnd) {
              const maxBps = readUint32BE(bytes, child.contentStart + 4);
              const avgBps = readUint32BE(bytes, child.contentStart + 8);
              const bps = avgBps > 0 ? avgBps : maxBps;
              if (bps > 0) {
                const kbps = Math.round(bps / 1000);
                if (kbps > 0) tags.bitRate = kbps;
              }
            }
          }
          childPos = child.boxEnd;
        }
      }
    }

    pos = entry.boxEnd;
  }
}

function parseIlstDataAtom(
  bytes: Uint8Array,
  itemStart: number,
  itemEnd: number,
): { typeIndicator: number; valueStart: number; valueEnd: number; truncated: boolean } | undefined {
  let pos = itemStart;
  for (let i = 0; i < 16 && pos + 8 <= itemEnd; i++) {
    const child = readIsoBoxHeader(bytes, pos, itemEnd);
    if (!child) break;
    if (child.type === "data") {
      const truncated = child.boxEnd > itemEnd;
      const availEnd = Math.min(child.boxEnd, itemEnd);
      if (child.contentStart + 8 > availEnd) return undefined;
      const typeIndicator = readUint32BE(bytes, child.contentStart);
      return {
        typeIndicator,
        valueStart: child.contentStart + 8,
        valueEnd: availEnd,
        truncated,
      };
    }
    pos = child.boxEnd;
  }
  return undefined;
}

function decodeIlstText(
  bytes: Uint8Array,
  typeIndicator: number,
  start: number,
  end: number,
): string | undefined {
  if (end <= start) return undefined;
  const raw =
    typeIndicator === 2
      ? decodeUtf16(bytes, start, end, true)
      : decodeUtf8(bytes, start, end);
  return cleanTagText(raw);
}

function parseKeysBox(
  bytes: Uint8Array,
  start: number,
  end: number,
): Map<number, string> {
  const keys = new Map<number, string>();
  if (start + 8 > end) return keys;
  const count = Math.min(readUint32BE(bytes, start + 4), 256);
  let pos = start + 8;
  for (let i = 1; i <= count && pos + 8 <= end; i++) {
    const keySize = readUint32BE(bytes, pos);
    if (keySize < 8 || pos + keySize > end) break;
    const keyName = decodeUtf8(bytes, pos + 8, pos + keySize).trim();
    if (keyName) keys.set(i, keyName);
    pos += keySize;
  }
  return keys;
}

function parseIlstBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  tags: DirectMediaContainerTags,
  includeCover: boolean,
  qtKeys?: Map<number, string>,
): void {
  let pos = start;
  let fallbackArtist: string | undefined;

  for (let i = 0; i < MAX_ISO_BOXES && pos + 8 <= end; i++) {
    const item = readIsoBoxHeader(bytes, pos, end);
    if (!item) break;
    const itemEnd = Math.min(item.boxEnd, end);

    let field: "title" | "artist" | "albumArtist" | "album" | "cover" | null =
      null;
    if (item.type === "\u00a9nam") field = "title";
    else if (item.type === "\u00a9ART") field = "artist";
    else if (item.type === "aART") field = "albumArtist";
    else if (item.type === "\u00a9alb") field = "album";
    else if (item.type === "covr" && includeCover) field = "cover";
    else if (qtKeys && qtKeys.size > 0) {
      const idx = readUint32BE(bytes, pos + 4);
      const qtKey = qtKeys.get(idx)?.toLowerCase();
      if (qtKey === "com.apple.quicktime.title" || qtKey === "com.apple.quicktime.displayname") {
        field = "title";
      } else if (
        qtKey === "com.apple.quicktime.artist" ||
        qtKey === "com.apple.quicktime.author"
      ) {
        field = "artist";
      } else if (qtKey === "com.apple.quicktime.album") {
        field = "album";
      }
    }

    if (field) {
      const dataAtom = parseIlstDataAtom(bytes, item.contentStart, itemEnd);
      if (dataAtom) {
        if (field === "cover") {
          if (!dataAtom.truncated && !tags.cover && dataAtom.valueEnd > dataAtom.valueStart) {
            let mimeType: string | undefined;
            if (dataAtom.typeIndicator === 13) mimeType = "image/jpeg";
            else if (dataAtom.typeIndicator === 14) mimeType = "image/png";
            else if (dataAtom.typeIndicator === 27) mimeType = "image/bmp";
            else {
              mimeType = sniffImageMime(bytes, dataAtom.valueStart, dataAtom.valueEnd);
            }
            if (mimeType) {
              tags.cover = {
                data: bytes.slice(dataAtom.valueStart, dataAtom.valueEnd),
                mimeType,
              };
            }
          }
        } else {
          const text = decodeIlstText(
            bytes,
            dataAtom.typeIndicator,
            dataAtom.valueStart,
            dataAtom.valueEnd,
          );
          if (text) {
            if (field === "title" && !tags.title) tags.title = text;
            else if (field === "artist" && !tags.artist) tags.artist = text;
            else if (field === "albumArtist" && !fallbackArtist) {
              fallbackArtist = text;
            } else if (field === "album" && !tags.album) tags.album = text;
          }
        }
      }
    }

    pos = item.boxEnd;
  }

  if (!tags.artist && fallbackArtist) {
    tags.artist = fallbackArtist;
  }
}

function parseMetaBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  tags: DirectMediaContainerTags,
  includeCover: boolean,
): void {
  if (start >= end) return;
  let childStart: number;

  if (hasKnownBoxAt(bytes, start + 4, end, KNOWN_META_CHILDREN)) {
    childStart = start + 4;
  } else if (hasKnownBoxAt(bytes, start, end, KNOWN_META_CHILDREN)) {
    childStart = start;
  } else if (
    start + 4 < end &&
    bytes[start] === 0 &&
    bytes[start + 1] === 0 &&
    bytes[start + 2] === 0 &&
    bytes[start + 3] === 0
  ) {
    childStart = start + 4;
  } else {
    return;
  }

  let qtKeys: Map<number, string> | undefined;
  let pos = childStart;
  for (let i = 0; i < MAX_ISO_BOXES && pos + 8 <= end; i++) {
    const child = readIsoBoxHeader(bytes, pos, end);
    if (!child) break;
    const childEnd = Math.min(child.boxEnd, end);
    if (child.type === "keys") {
      qtKeys = parseKeysBox(bytes, child.contentStart, childEnd);
    } else if (child.type === "ilst") {
      parseIlstBox(bytes, child.contentStart, childEnd, tags, includeCover, qtKeys);
    }
    pos = child.boxEnd;
  }
}

function parseQuickTimeUdtaText(
  bytes: Uint8Array,
  start: number,
  end: number,
): string | undefined {
  if (start + 4 > end) return undefined;
  const textLen = readUint16BE(bytes, start);
  const textStart = start + 4;
  const textEnd = Math.min(end, textStart + textLen);
  if (textEnd <= textStart) return undefined;
  return cleanTagText(decodeUtf8(bytes, textStart, textEnd));
}

function parseUdtaBox(
  bytes: Uint8Array,
  start: number,
  end: number,
  tags: DirectMediaContainerTags,
  includeCover: boolean,
): void {
  let pos = start;
  for (let i = 0; i < MAX_ISO_BOXES && pos + 8 <= end; i++) {
    const child = readIsoBoxHeader(bytes, pos, end);
    if (!child) break;
    const childEnd = Math.min(child.boxEnd, end);

    if (child.type === "meta") {
      parseMetaBox(bytes, child.contentStart, childEnd, tags, includeCover);
    } else if (child.type === "\u00a9nam" && !tags.title) {
      const text = parseQuickTimeUdtaText(bytes, child.contentStart, childEnd);
      if (text) tags.title = text;
    } else if (child.type === "\u00a9ART" && !tags.artist) {
      const text = parseQuickTimeUdtaText(bytes, child.contentStart, childEnd);
      if (text) tags.artist = text;
    } else if (child.type === "\u00a9alb" && !tags.album) {
      const text = parseQuickTimeUdtaText(bytes, child.contentStart, childEnd);
      if (text) tags.album = text;
    }

    pos = child.boxEnd;
  }
}

function walkMoovContainer(
  bytes: Uint8Array,
  start: number,
  end: number,
  tags: DirectMediaContainerTags,
  includeCover: boolean,
  depth: number,
): void {
  if (depth > MAX_ISO_DEPTH) return;
  let pos = start;
  for (let i = 0; i < MAX_ISO_BOXES && pos + 8 <= end; i++) {
    const box = readIsoBoxHeader(bytes, pos, end);
    if (!box) break;
    const boxEnd = Math.min(box.boxEnd, end);

    if (depth === 0) {
      if (box.type === "mvhd" && !tags.duration) {
        const dur = parseMvhdBox(bytes, box.contentStart, boxEnd);
        if (dur !== undefined) tags.duration = dur;
      } else if (box.type === "udta") {
        parseUdtaBox(bytes, box.contentStart, boxEnd, tags, includeCover);
      } else if (box.type === "meta") {
        parseMetaBox(bytes, box.contentStart, boxEnd, tags, includeCover);
      } else if (box.type === "trak" && (!tags.bitRate || !tags.sampleRate)) {
        walkMoovContainer(
          bytes,
          box.contentStart,
          boxEnd,
          tags,
          includeCover,
          depth + 1,
        );
      }
    } else if (
      (box.type === "mdia" || box.type === "minf" || box.type === "stbl") &&
      (!tags.bitRate || !tags.sampleRate)
    ) {
      walkMoovContainer(
        bytes,
        box.contentStart,
        boxEnd,
        tags,
        includeCover,
        depth + 1,
      );
    } else if (box.type === "stsd" && (!tags.bitRate || !tags.sampleRate)) {
      parseStsdAudioInfo(bytes, box.contentStart, boxEnd, tags);
    }

    pos = box.boxEnd;
  }
}

interface IsoHeadScanResult {
  tags: DirectMediaContainerTags;
  moovFound: boolean;
  moovStart?: number;
  moovEnd?: number;
  moovComplete: boolean;
  /** 最后一个跨出 head 边界的顶层 box 结束偏移（常即尾部 moov 起点） */
  nextTopLevelOffset?: number;
}

function scanIsoTopLevel(
  bytes: Uint8Array,
  includeCover: boolean,
  startOffset: number = 0,
): IsoHeadScanResult {
  const tags: DirectMediaContainerTags = {};
  let moovFound = false;
  let moovStart: number | undefined;
  let moovEnd: number | undefined;
  let moovComplete = false;
  let nextTopLevelOffset: number | undefined;

  let pos = startOffset;
  const limit = bytes.length;

  for (let i = 0; i < MAX_ISO_BOXES && pos + 8 <= limit; i++) {
    const box = readIsoBoxHeader(bytes, pos, limit);
    if (!box) break;

    if (box.type === "moov") {
      moovFound = true;
      moovStart = pos;
      moovEnd = box.boxEnd;
      moovComplete = box.boxEnd <= limit;
      walkMoovContainer(
        bytes,
        box.contentStart,
        Math.min(box.boxEnd, limit),
        tags,
        includeCover,
        0,
      );
      if (moovComplete) break;
    }

    if (box.boxEnd > limit) {
      nextTopLevelOffset = box.boxEnd;
      break;
    }

    pos = box.boxEnd;
  }

  return {
    tags,
    moovFound,
    moovStart,
    moovEnd,
    moovComplete,
    nextTopLevelOffset,
  };
}

function findFourCcOffsets(bytes: Uint8Array, fourCc: string): number[] {
  const c0 = fourCc.charCodeAt(0);
  const c1 = fourCc.charCodeAt(1);
  const c2 = fourCc.charCodeAt(2);
  const c3 = fourCc.charCodeAt(3);
  const hits: number[] = [];
  for (let i = 4; i + 4 <= bytes.length; i++) {
    if (
      bytes[i] === c0 &&
      bytes[i + 1] === c1 &&
      bytes[i + 2] === c2 &&
      bytes[i + 3] === c3
    ) {
      hits.push(i - 4);
      if (hits.length >= 32) break;
    }
  }
  return hits;
}

function parseIsoTailSlice(
  tailBytes: Uint8Array,
  includeCover: boolean,
  knownMoovRelativeOffset?: number,
): DirectMediaContainerTags | undefined {
  // 1. 精确命中已知偏移
  if (
    knownMoovRelativeOffset !== undefined &&
    knownMoovRelativeOffset >= 0 &&
    knownMoovRelativeOffset + 8 <= tailBytes.length
  ) {
    const exact = scanIsoTopLevel(
      tailBytes,
      includeCover,
      knownMoovRelativeOffset,
    );
    if (exact.moovFound) {
      return finalizeTags(exact.tags);
    }
  }

  // 2. 尝试从尾部起点直接按顶层 box 顺序扫描
  const fromZero = scanIsoTopLevel(tailBytes, includeCover, 0);
  if (fromZero.moovFound) {
    return finalizeTags(fromZero.tags);
  }

  // 3. 在尾部字节中搜索结构合法的 moov box
  for (const offset of findFourCcOffsets(tailBytes, "moov")) {
    const box = readIsoBoxHeader(tailBytes, offset, tailBytes.length);
    if (!box) continue;
    if (box.boxEnd > tailBytes.length + 16) continue;
    const availEnd = Math.min(box.boxEnd, tailBytes.length);
    if (!hasKnownBoxAt(tailBytes, box.contentStart, availEnd, KNOWN_MOOV_CHILDREN)) {
      continue;
    }
    const tags: DirectMediaContainerTags = {};
    walkMoovContainer(tailBytes, box.contentStart, availEnd, tags, includeCover, 0);
    const finalized = finalizeTags(tags);
    if (finalized) return finalized;
  }

  // 4. 若 moov 本身大于 64 KiB 导致 moov 头落在尾部切片之前，在尾部定向搜索 udta / meta / ilst
  for (const offset of findFourCcOffsets(tailBytes, "udta")) {
    const box = readIsoBoxHeader(tailBytes, offset, tailBytes.length);
    if (!box || box.boxEnd > tailBytes.length) continue;
    const tags: DirectMediaContainerTags = {};
    parseUdtaBox(tailBytes, box.contentStart, box.boxEnd, tags, includeCover);
    const finalized = finalizeTags(tags);
    if (finalized) return finalized;
  }

  for (const offset of findFourCcOffsets(tailBytes, "meta")) {
    const box = readIsoBoxHeader(tailBytes, offset, tailBytes.length);
    if (!box || box.boxEnd > tailBytes.length) continue;
    const tags: DirectMediaContainerTags = {};
    parseMetaBox(tailBytes, box.contentStart, box.boxEnd, tags, includeCover);
    const finalized = finalizeTags(tags);
    if (finalized) return finalized;
  }

  for (const offset of findFourCcOffsets(tailBytes, "ilst")) {
    const box = readIsoBoxHeader(tailBytes, offset, tailBytes.length);
    if (!box || box.boxEnd > tailBytes.length) continue;
    const tags: DirectMediaContainerTags = {};
    parseIlstBox(tailBytes, box.contentStart, box.boxEnd, tags, includeCover);
    const finalized = finalizeTags(tags);
    if (finalized) return finalized;
  }

  return undefined;
}

export function parseIsoBmffMetadata(
  bytes: Uint8Array,
  options: ContainerParseOptions = {},
): DirectMediaContainerTags | undefined {
  const result = scanIsoTopLevel(bytes, Boolean(options.includeCover), 0);
  return finalizeTags(result.tags);
}

// ================= 3. FLAC 解析器（含前置 ID3v2 + STREAMINFO + VORBIS_COMMENT + PICTURE）=================

function parseFlacPictureBlock(
  bytes: Uint8Array,
  start: number,
  end: number,
): { cover: DirectMediaEmbeddedCover; pictureType: number } | undefined {
  let pos = start;
  if (pos + 8 > end) return undefined;
  const pictureType = readUint32BE(bytes, pos);
  const mimeLen = readUint32BE(bytes, pos + 4);
  pos += 8;
  if (mimeLen > end - pos) return undefined;
  const rawMime = readRawLatin1(bytes, pos, mimeLen);
  pos += mimeLen;

  if (pos + 4 > end) return undefined;
  const descLen = readUint32BE(bytes, pos);
  pos += 4;
  if (descLen > end - pos) return undefined;
  pos += descLen;

  // width(4) + height(4) + depth(4) + colors(4) + dataLen(4) = 20B
  if (pos + 20 > end) return undefined;
  const dataLen = readUint32BE(bytes, pos + 16);
  pos += 20;

  if (dataLen <= 0 || dataLen > end - pos) return undefined;
  const mimeType = normalizeImageMime(rawMime, bytes, pos, pos + dataLen);
  if (!mimeType) return undefined;

  return {
    pictureType,
    cover: {
      data: bytes.slice(pos, pos + dataLen),
      mimeType,
    },
  };
}

export function parseFlacMetadata(
  bytes: Uint8Array,
  options: ContainerParseOptions = {},
): DirectMediaContainerTags | undefined {
  const includeCover = Boolean(options.includeCover);
  let pos = 0;
  const id3Fallback: DirectMediaContainerTags = {};

  // 允许前置 ID3v2 标签，先安全跳过并保留低优先级兜底标签
  for (let i = 0; i < MAX_ID3_STACK; i++) {
    const id3 = parseId3v2At(bytes, pos, includeCover);
    if (!id3) break;
    if (!id3Fallback.title && id3.tags.title) id3Fallback.title = id3.tags.title;
    if (!id3Fallback.artist && id3.tags.artist) {
      id3Fallback.artist = id3.tags.artist;
    }
    if (!id3Fallback.album && id3.tags.album) id3Fallback.album = id3.tags.album;
    if (!id3Fallback.cover && id3.tags.cover) id3Fallback.cover = id3.tags.cover;
    pos += id3.tagTotalBytes;
    if (pos >= bytes.length) break;
  }

  if (
    pos + 4 > bytes.length ||
    bytes[pos] !== 0x66 || // 'f'
    bytes[pos + 1] !== 0x4c || // 'L'
    bytes[pos + 2] !== 0x61 || // 'a'
    bytes[pos + 3] !== 0x43 // 'C'
  ) {
    return undefined;
  }
  pos += 4;

  const tags: DirectMediaContainerTags = {};
  let coverPriority = -1;
  let firstAudioFrameOffset: number | undefined;

  for (let blockIdx = 0; blockIdx < MAX_FLAC_BLOCKS; blockIdx++) {
    if (pos + 4 > bytes.length) break;
    const header = bytes[pos];
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    if (blockType === 127) break; // RFC 9639 非法块类型

    const blockLen = readUint24BE(bytes, pos + 1);
    const blockStart = pos + 4;
    const blockEnd = blockStart + blockLen;
    if (blockStart > bytes.length) break;
    const availEnd = Math.min(blockEnd, bytes.length);
    const truncated = blockEnd > bytes.length;

    if (blockType === 0 && blockLen >= 34 && availEnd - blockStart >= 34) {
      // STREAMINFO
      const b10 = bytes[blockStart + 10];
      const b11 = bytes[blockStart + 11];
      const b12 = bytes[blockStart + 12];
      const b13 = bytes[blockStart + 13];
      const sampleRate = (b10 << 12) | (b11 << 4) | (b12 >> 4);
      const totalSamplesHi = b13 & 0x0f;
      const totalSamplesLo = readUint32BE(bytes, blockStart + 14);
      const totalSamples = totalSamplesHi * 0x100000000 + totalSamplesLo;

      if (sampleRate > 0) {
        tags.sampleRate = sampleRate;
        if (totalSamples > 0) {
          tags.duration = totalSamples / sampleRate;
        }
      }
    } else if (blockType === 4) {
      // VORBIS_COMMENT（截断时仍保留已完整读出的字段）
      const vc = parseVorbisComment(bytes, blockStart, availEnd);
      if (!tags.title && vc.title) tags.title = vc.title;
      if (!tags.artist && vc.artist) tags.artist = vc.artist;
      if (!tags.album && vc.album) tags.album = vc.album;
    } else if (blockType === 6 && includeCover && !truncated) {
      // PICTURE（仅在块完整时提取封面字节）
      const pic = parseFlacPictureBlock(bytes, blockStart, blockEnd);
      if (pic) {
        const prio = pic.pictureType === 3 ? 2 : 1;
        if (prio > coverPriority) {
          tags.cover = pic.cover;
          coverPriority = prio;
        }
      }
    }

    pos = blockEnd;
    if (isLast) {
      firstAudioFrameOffset = blockEnd;
      break;
    }
    if (truncated) break;
  }

  // 仅当已知真实文件总长且音频帧区大于 0 时计算平均码率
  if (
    tags.duration &&
    tags.duration > 0 &&
    options.totalSize !== undefined &&
    firstAudioFrameOffset !== undefined &&
    options.totalSize > firstAudioFrameOffset
  ) {
    const audioBytes = options.totalSize - firstAudioFrameOffset;
    const kbps = Math.round((audioBytes * 8) / tags.duration / 1000);
    if (kbps > 0) {
      tags.bitRate = kbps;
    }
  }

  // 前置 ID3v2 仅作缺失字段兜底，不覆盖 FLAC 原生标签
  if (!tags.title && id3Fallback.title) tags.title = id3Fallback.title;
  if (!tags.artist && id3Fallback.artist) tags.artist = id3Fallback.artist;
  if (!tags.album && id3Fallback.album) tags.album = id3Fallback.album;
  if (includeCover && !tags.cover && id3Fallback.cover) {
    tags.cover = id3Fallback.cover;
  }

  return finalizeTags(tags);
}

// ================= 4. OGG / OGA / Opus 解析器（多页头注释 + 标称码率）=================

function startsWithAscii(bytes: Uint8Array, text: string): boolean {
  if (bytes.byteLength < text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function parseOggMetadata(
  bytes: Uint8Array,
): DirectMediaContainerTags | undefined {
  if (bytes.byteLength < 27 || !startsWithAscii(bytes, "OggS")) {
    return undefined;
  }

  const tags: DirectMediaContainerTags = {};
  let codec: "vorbis" | "opus" | null = null;
  let targetSerial: number | null = null;
  let commentParsed = false;

  let currentChunks: Uint8Array[] = [];
  let currentLen = 0;

  const processPacket = (pkt: Uint8Array, serial: number, isBos: boolean): void => {
    if (codec === null) {
      if (isBos && pkt.byteLength >= 30 && pkt[0] === 0x01 && startsWithAscii(pkt.subarray(1), "vorbis")) {
        const vorbisVersion = readUint32LE(pkt, 7);
        if (vorbisVersion !== 0) return;
        codec = "vorbis";
        targetSerial = serial;
        const sampleRate = readUint32LE(pkt, 12);
        const bitrateNominal = readInt32LE(pkt, 20);
        if (sampleRate > 0) tags.sampleRate = sampleRate;
        if (bitrateNominal > 0) {
          const kbps = Math.round(bitrateNominal / 1000);
          if (kbps > 0) tags.bitRate = kbps;
        }
      } else if (isBos && pkt.byteLength >= 19 && startsWithAscii(pkt, "OpusHead")) {
        codec = "opus";
        targetSerial = serial;
        const inputSampleRate = readUint32LE(pkt, 12);
        tags.sampleRate = inputSampleRate > 0 ? inputSampleRate : 48000;
      }
      return;
    }

    if (commentParsed || serial !== targetSerial) return;

    if (codec === "vorbis" && pkt.byteLength > 7 && pkt[0] === 0x03 && startsWithAscii(pkt.subarray(1), "vorbis")) {
      const vc = parseVorbisComment(pkt, 7, pkt.byteLength);
      if (vc.title) tags.title = vc.title;
      if (vc.artist) tags.artist = vc.artist;
      if (vc.album) tags.album = vc.album;
      commentParsed = true;
    } else if (codec === "opus" && pkt.byteLength > 8 && startsWithAscii(pkt, "OpusTags")) {
      const vc = parseVorbisComment(pkt, 8, pkt.byteLength);
      if (vc.title) tags.title = vc.title;
      if (vc.artist) tags.artist = vc.artist;
      if (vc.album) tags.album = vc.album;
      commentParsed = true;
    }
  };

  let pos = 0;
  let lastPageSerial: number | null = null;
  let lastPageIsBos = false;

  for (let pageIdx = 0; pageIdx < MAX_OGG_PAGES; pageIdx++) {
    if (commentParsed || pos + 27 > bytes.length) break;
    if (
      bytes[pos] !== 0x4f || // 'O'
      bytes[pos + 1] !== 0x67 || // 'g'
      bytes[pos + 2] !== 0x67 || // 'g'
      bytes[pos + 3] !== 0x53 // 'S'
    ) {
      break;
    }

    const version = bytes[pos + 4];
    if (version !== 0) break;

    const headerType = bytes[pos + 5];
    const isContinued = (headerType & 0x01) !== 0;
    const isBos = (headerType & 0x02) !== 0;
    const serial = readUint32LE(bytes, pos + 14);
    const numSegs = bytes[pos + 26];

    const segTableStart = pos + 27;
    const payloadStart = segTableStart + numSegs;
    if (payloadStart > bytes.length) break;

    let pagePayloadLen = 0;
    for (let s = 0; s < numSegs; s++) {
      pagePayloadLen += bytes[segTableStart + s];
    }
    const pageEnd = payloadStart + pagePayloadLen;

    // 已经锁定目标音轨后，跳过其他逻辑流页面
    if (targetSerial !== null && serial !== targetSerial) {
      pos = pageEnd;
      continue;
    }

    // 尚未锁定目标流时，仅检查 BOS 识别页
    if (targetSerial === null && !isBos) {
      pos = pageEnd;
      continue;
    }

    // 非续接页开始新 packet，丢弃可能残留的未闭合片断
    if (!isContinued && currentLen > 0) {
      currentChunks = [];
      currentLen = 0;
    }

    lastPageSerial = serial;
    lastPageIsBos = isBos;

    let dataPos = payloadStart;
    let truncated = false;

    for (let s = 0; s < numSegs; s++) {
      const segLen = bytes[segTableStart + s];
      const avail = Math.min(segLen, Math.max(0, bytes.length - dataPos));
      if (avail > 0) {
        currentChunks.push(bytes.subarray(dataPos, dataPos + avail));
        currentLen += avail;
      }
      dataPos += segLen;
      if (dataPos > bytes.length) {
        truncated = true;
        break;
      }
      if (segLen < 255) {
        const pkt = concatUint8Arrays(currentChunks, currentLen);
        currentChunks = [];
        currentLen = 0;
        processPacket(pkt, serial, isBos);
        if (commentParsed) break;
        // 识别页解析完后若此页并非目标音频流，跳过本页后续段
        if (targetSerial !== null && serial !== targetSerial) break;
      }
    }

    pos = pageEnd;
    if (truncated) break;
  }

  // 若注释页在 256 KiB 边界被截断，仍尝试从已收集的前缀解析出已读字段
  if (!commentParsed && currentLen > 0 && lastPageSerial !== null) {
    const partial = concatUint8Arrays(currentChunks, currentLen);
    processPacket(partial, lastPageSerial, lastPageIsBos);
  }

  return finalizeTags(tags);
}

// ================= 受控 Range 拉取层 =================

interface RangeFetchResult {
  bytes: Uint8Array;
  status: number;
  supportsRange: boolean;
  totalSize?: number;
  isCompleteFile: boolean;
  rangeStart?: number;
  transport: "direct" | "proxy";
  /** 跟随跳转后的最终地址（直连取 res.url，代理取 X-Final-Url）；拿不到时续读、尾读用原地址 */
  finalUrl?: string;
}

function parsePositiveInt(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function parseNonNegativeInt(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function parseContentRangeHeader(
  header: string | null | undefined,
): { start: number; end: number; total?: number } | undefined {
  if (!header) return undefined;
  const match = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return undefined;
  const start = parseNonNegativeInt(match[1]);
  const end = parseNonNegativeInt(match[2]);
  if (start === undefined || end === undefined || end < start) return undefined;
  const total = match[3] === "*" ? undefined : parsePositiveInt(match[3]);
  return { start, end, total };
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
}

async function readResponseCapped(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; reachedEof: boolean } | undefined> {
  if (signal.aborted) return undefined;

  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let reachedEof = false;

    const abortError = () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      return err;
    };

    const readChunkWithAbort = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      if (signal.aborted) return Promise.reject(abortError());
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          reader.cancel().catch(() => {});
          reject(abortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        reader.read().then(
          (res) => {
            signal.removeEventListener("abort", onAbort);
            resolve(res);
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      });
    };

    try {
      while (true) {
        const { done, value } = await readChunkWithAbort();
        if (done) {
          reachedEof = true;
          break;
        }
        if (!value || value.byteLength === 0) continue;

        const remaining = maxBytes - received;
        if (value.byteLength >= remaining) {
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            received += remaining;
          }
          // 读满上限后立即 cancel() 释放连接，严禁继续拉取后续响应体
          await reader.cancel().catch(() => {});
          reachedEof = false;
          break;
        }

        chunks.push(value);
        received += value.byteLength;
      }
    } catch {
      await reader.cancel().catch(() => {});
      return undefined;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    return {
      bytes: concatUint8Arrays(chunks, received),
      reachedEof,
    };
  }

  // 兜底：无 ReadableStream 的响应对象（如部分测试 mock）
  if (typeof response.arrayBuffer === "function") {
    try {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (signal.aborted) return undefined;
      if (buf.byteLength > maxBytes) {
        return { bytes: buf.subarray(0, maxBytes), reachedEof: false };
      }
      return { bytes: buf, reachedEof: true };
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function buildRangeResult(
  response: Response,
  bytes: Uint8Array,
  reachedEof: boolean,
  maxBytes: number,
  transport: "direct" | "proxy",
  isHeadRequest: boolean,
  hintContentLength?: number,
): RangeFetchResult {
  const status = response.status;
  const headers = response.headers;
  const proxyTruncated = headers?.get?.("x-proxy-truncated") === "1";
  const proxyContentLen = parsePositiveInt(
    headers?.get?.("x-proxy-content-length"),
  );
  const contentLen = parsePositiveInt(headers?.get?.("content-length"));

  if (status === 206) {
    const cr = parseContentRangeHeader(headers?.get?.("content-range"));
    const totalSize = cr?.total ?? hintContentLength;
    const inferredCompleteHead =
      isHeadRequest &&
      cr === undefined &&
      reachedEof &&
      bytes.byteLength < maxBytes &&
      (totalSize === undefined || bytes.byteLength >= totalSize);
    const rangeStart = cr?.start ?? (inferredCompleteHead ? 0 : undefined);
    const isCompleteFile =
      inferredCompleteHead ||
      (rangeStart === 0 &&
        totalSize !== undefined &&
        bytes.byteLength >= totalSize);
    return {
      bytes,
      status,
      supportsRange: true,
      totalSize,
      isCompleteFile,
      rangeStart,
      transport,
    };
  }

  // HTTP 200：上游无视 Range，后续绝不发尾部 Range
  const upstreamTotal = proxyTruncated
    ? proxyContentLen ?? hintContentLength
    : proxyContentLen ?? contentLen ?? hintContentLength;
  const isCompleteFile =
    !proxyTruncated &&
    (reachedEof
      ? upstreamTotal === undefined || bytes.byteLength >= upstreamTotal
      : upstreamTotal !== undefined &&
        bytes.byteLength === maxBytes &&
        upstreamTotal === maxBytes);
  const totalSize =
    upstreamTotal ?? (isCompleteFile ? bytes.byteLength : undefined);

  return {
    bytes,
    status,
    supportsRange: false,
    totalSize,
    isCompleteFile,
    rangeStart: 0,
    transport,
  };
}

async function fetchSingleRange(params: {
  url: string;
  rangeHeader: string;
  maxBytes: number;
  signal: AbortSignal;
  corsProxy: string;
  requirePartial: boolean;
  preferredTransport?: "direct" | "proxy";
  hintContentLength?: number;
  /** 拿到 404 / 410 时回调（直连或经代理都算，416 不算）；只有头读传 */
  onGone?: (status: 404 | 410) => void;
}): Promise<RangeFetchResult | undefined> {
  const {
    url,
    rangeHeader,
    maxBytes,
    signal,
    corsProxy,
    requirePartial,
    preferredTransport,
    hintContentLength,
    onGone,
  } = params;

  const tryOne = async (
    transport: "direct" | "proxy",
  ): Promise<{ result?: RangeFetchResult; stopFallback?: boolean }> => {
    if (signal.aborted) return { stopFallback: true };
    const targetUrl =
      transport === "proxy"
        ? buildCorsProxyUrl(url, corsProxy, maxBytes)
        : url;

    let res: Response;
    try {
      res = await fetch(targetUrl, {
        method: "GET",
        headers: { Range: rangeHeader },
        signal,
      });
    } catch (err) {
      if (signal.aborted || isAbortLikeError(err)) {
        return { stopFallback: true };
      }
      return {};
    }

    if (!res) return {};

    const status = res.status;
    if (status === 404 || status === 410 || status === 416) {
      res.body?.cancel?.().catch(() => {});
      if (status !== 416) onGone?.(status);
      return { stopFallback: true };
    }

    if (requirePartial && res.status !== 206) {
      res.body?.cancel?.().catch(() => {});
      // 尾读遇到上游回 200 说明无视 Range，直接放弃且不再回退重试
      return { stopFallback: res.status === 200 };
    }

    if (res.status !== 206 && res.status !== 200) {
      res.body?.cancel?.().catch(() => {});
      return {};
    }

    const read = await readResponseCapped(res, maxBytes, signal);
    if (!read || read.bytes.byteLength === 0) {
      return { stopFallback: signal.aborted };
    }

    // 最终地址：直连是浏览器跟随跳转后的 res.url，代理是它回的 X-Final-Url；不是 http(s) 就当没有
    const finalSource =
      transport === "proxy" ? res.headers?.get?.("x-final-url") : res.url;
    let finalUrl: string | undefined;
    try {
      const parsed = finalSource ? new URL(finalSource) : undefined;
      if (parsed?.protocol === "http:" || parsed?.protocol === "https:") {
        finalUrl = parsed.href;
      }
    } catch {
      // 不是合法地址：续读、尾读仍用原地址
    }

    return {
      result: {
        ...buildRangeResult(
          res,
          read.bytes,
          read.reachedEof,
          maxBytes,
          transport,
          !requirePartial,
          hintContentLength,
        ),
        finalUrl,
      },
    };
  };

  if (preferredTransport !== "proxy") {
    const direct = await tryOne("direct");
    if (direct.result) return direct.result;
    if (direct.stopFallback || signal.aborted) return undefined;
  }

  const proxied = await tryOne("proxy");
  return proxied.result;
}

// ================= 主探测入口 =================

export async function probeContainerMetadata(
  url: string,
  options: ContainerProbeOptions = {},
): Promise<DirectMediaContainerTags | undefined> {
  if (options.isLive) return undefined;

  const family = resolveContainerFamily(
    url,
    options.format,
    options.contentType,
  );
  if (!family) return undefined;

  const timeoutMs = options.timeoutMs ?? DEFAULT_MEDIA_PROBE_TIMEOUT_MS;
  if (options.signal?.aborted || timeoutMs <= 0) {
    return undefined;
  }

  const corsProxy = options.corsProxy ?? getEffectiveCorsProxy();
  const includeCover = Boolean(options.includeCover);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const head = await fetchSingleRange({
      url,
      rangeHeader: `bytes=0-${CONTAINER_HEAD_MAX_BYTES - 1}`,
      maxBytes: CONTAINER_HEAD_MAX_BYTES,
      signal: controller.signal,
      corsProxy,
      requirePartial: false,
      hintContentLength: options.contentLength,
      // 只有头读交出 404 / 410；下面的续读、尾读都不传
      onGone: options.onGone,
    });

    if (!head || controller.signal.aborted) {
      return undefined;
    }

    const parseOpts: ContainerParseOptions = {
      includeCover,
      totalSize: head.totalSize,
      isCompleteFile: head.isCompleteFile,
    };

    // 1. MP3
    if (family === "mp3") {
      const tags: DirectMediaContainerTags =
        parseMp3Metadata(head.bytes, parseOpts) ?? {};

      // 仅缺标题或歌手、支持 Range 且文件大于已读头部时补读尾 128 B ID3v1
      const fileExceedsHead =
        !head.isCompleteFile &&
        ((head.totalSize !== undefined &&
          head.totalSize > head.bytes.byteLength) ||
          (head.totalSize === undefined &&
            head.bytes.byteLength >= CONTAINER_HEAD_MAX_BYTES));

      if (
        (!tags.title || !tags.artist) &&
        head.supportsRange &&
        fileExceedsHead &&
        !controller.signal.aborted
      ) {
        const tailRangeHeader =
          head.totalSize !== undefined
            ? `bytes=${Math.max(0, head.totalSize - ID3V1_TAIL_BYTES)}-${head.totalSize - 1}`
            : `bytes=-${ID3V1_TAIL_BYTES}`;
        const tail = await fetchSingleRange({
          url: head.finalUrl ?? url,
          rangeHeader: tailRangeHeader,
          maxBytes: ID3V1_TAIL_BYTES,
          signal: controller.signal,
          corsProxy,
          requirePartial: true,
          preferredTransport: head.transport,
          hintContentLength: head.totalSize,
        });
        if (tail) {
          const v1 = parseId3v1(tail.bytes);
          if (v1) {
            if (!tags.title && v1.title) tags.title = v1.title;
            if (!tags.artist && v1.artist) tags.artist = v1.artist;
            if (!tags.album && v1.album) tags.album = v1.album;
          }
        }
      }

      return finalizeTags(tags);
    }

    // 2. ISO BMFF (MP4 / M4A / MOV / M4V)
    if (family === "isobmff") {
      const headScan = scanIsoTopLevel(head.bytes, includeCover, 0);
      const tags: DirectMediaContainerTags = { ...headScan.tags };

      // faststart 已在头部完整解析到 moov，不再发尾读
      if (headScan.moovComplete) {
        return finalizeTags(tags);
      }

      // 情况 A：moov 始于头部但跨越 256 KiB 边界，若剩余 ≤64 KiB 则续读补全，超过 64 KiB 则补读 moov 尾部 ≤64 KiB
      if (
        headScan.moovFound &&
        headScan.moovStart !== undefined &&
        headScan.moovEnd !== undefined &&
        headScan.moovEnd > head.bytes.byteLength &&
        head.supportsRange &&
        !head.isCompleteFile &&
        !controller.signal.aborted
      ) {
        const remain = headScan.moovEnd - head.bytes.byteLength;
        if (remain > 0 && remain <= CONTAINER_TAIL_MAX_BYTES) {
          const cont = await fetchSingleRange({
            url: head.finalUrl ?? url,
            rangeHeader: `bytes=${head.bytes.byteLength}-${headScan.moovEnd - 1}`,
            maxBytes: remain,
            signal: controller.signal,
            corsProxy,
            requirePartial: true,
            preferredTransport: head.transport,
            hintContentLength: head.totalSize,
          });
          if (cont) {
            const moovHeadPart = head.bytes.subarray(headScan.moovStart);
            const combinedMoov = concatUint8Arrays(
              [moovHeadPart, cont.bytes],
              moovHeadPart.byteLength + cont.bytes.byteLength,
            );
            const full = scanIsoTopLevel(combinedMoov, includeCover, 0);
            return finalizeTags({ ...tags, ...full.tags });
          }
        } else if (
          remain > CONTAINER_TAIL_MAX_BYTES &&
          // 仅因缺封面绝不单独补读超大 moov 尾段（Entry 7 零额外请求红线）
          (!tags.title || !tags.artist)
        ) {
          const tailEnd =
            head.totalSize !== undefined
              ? Math.min(headScan.moovEnd, head.totalSize)
              : headScan.moovEnd;
          const tailStart = Math.max(
            head.bytes.byteLength,
            tailEnd - CONTAINER_TAIL_MAX_BYTES,
          );
          const tailMaxBytes = tailEnd - tailStart;
          if (tailMaxBytes > 0) {
            const cont = await fetchSingleRange({
              url: head.finalUrl ?? url,
              rangeHeader: `bytes=${tailStart}-${tailEnd - 1}`,
              maxBytes: Math.min(tailMaxBytes, CONTAINER_TAIL_MAX_BYTES),
              signal: controller.signal,
              corsProxy,
              requirePartial: true,
              preferredTransport: head.transport,
              hintContentLength: head.totalSize,
            });
            if (cont) {
              const tailTags = parseIsoTailSlice(cont.bytes, includeCover);
              if (tailTags) {
                return finalizeTags({ ...tags, ...tailTags });
              }
            }
          }
        }
        return finalizeTags(tags);
      }

      // 情况 B：非 faststart（moov 在文件尾），支持 Range 且文件未完整读取时补读 ≤64 KiB
      if (
        !headScan.moovFound &&
        head.supportsRange &&
        !head.isCompleteFile &&
        !controller.signal.aborted
      ) {
        const totalSize = head.totalSize;
        let tailRangeHeader: string | undefined;
        let tailMaxBytes = CONTAINER_TAIL_MAX_BYTES;
        let tailStartOffset: number | undefined;

        if (totalSize !== undefined && totalSize > head.bytes.byteLength) {
          const nextOff = headScan.nextTopLevelOffset;
          if (
            nextOff !== undefined &&
            nextOff >= head.bytes.byteLength &&
            nextOff < totalSize &&
            totalSize - nextOff <= CONTAINER_TAIL_MAX_BYTES
          ) {
            tailStartOffset = nextOff;
            tailMaxBytes = totalSize - nextOff;
          } else {
            tailStartOffset = Math.max(
              head.bytes.byteLength,
              totalSize - CONTAINER_TAIL_MAX_BYTES,
            );
            tailMaxBytes = totalSize - tailStartOffset;
          }
          tailRangeHeader = `bytes=${tailStartOffset}-${totalSize - 1}`;
        } else if (
          totalSize === undefined &&
          head.bytes.byteLength >= CONTAINER_HEAD_MAX_BYTES
        ) {
          tailRangeHeader = `bytes=-${CONTAINER_TAIL_MAX_BYTES}`;
          tailMaxBytes = CONTAINER_TAIL_MAX_BYTES;
        }

        if (tailRangeHeader && tailMaxBytes > 0) {
          const tail = await fetchSingleRange({
            url: head.finalUrl ?? url,
            rangeHeader: tailRangeHeader,
            maxBytes: Math.min(tailMaxBytes, CONTAINER_TAIL_MAX_BYTES),
            signal: controller.signal,
            corsProxy,
            requirePartial: true,
            preferredTransport: head.transport,
            hintContentLength: totalSize,
          });
          if (tail) {
            const actualTailStart = tail.rangeStart ?? tailStartOffset;
            const knownRel =
              headScan.nextTopLevelOffset !== undefined &&
              actualTailStart !== undefined &&
              headScan.nextTopLevelOffset >= actualTailStart
                ? headScan.nextTopLevelOffset - actualTailStart
                : undefined;
            const tailTags = parseIsoTailSlice(tail.bytes, includeCover, knownRel);
            if (tailTags) {
              return finalizeTags({ ...tags, ...tailTags });
            }
          }
        }
      }

      return finalizeTags(tags);
    }

    // 3. FLAC
    if (family === "flac") {
      return parseFlacMetadata(head.bytes, parseOpts);
    }

    // 4. OGG / OGA / Opus
    if (family === "ogg") {
      return parseOggMetadata(head.bytes);
    }

    return undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
