import { NetEaseSettings } from "../../settings/neteaseSettings/NetEaseSettings";

export interface TimedLyricEntry {
  timeMs: number;
  text: string;
}

export type LyricOption = NeteaseSetting["lyricOption"];

export interface MergeLyricsOptions {
  /** 歌曲总时长（秒），用于纯文本无时间轴歌词估算时间轴 */
  durationSec?: number;
  /** 显式覆盖歌词选项（默认读取 NetEaseSettings） */
  lyricOption?: LyricOption;
}

/**
 * 匹配所有常见 LRC 时间标签：
 * - [m:ss] / [mm:ss] / [mmm:ss]（无小数，宿站 Api.Lyric 遇此格式会因 n[3].length 抛出 TypeError）
 * - [mm:ss.d] / [mm:ss.dd] / [mm:ss.ddd] / [mm:ss.dddd+]
 * - [mm:ss:dd] / [mm:ss:ddd]（冒号作毫秒分隔的老歌词）
 */
const TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d+))?\]/g;
const OFFSET_TAG_RE = /\[offset\s*:\s*([+-]?\d+)\s*\]/i;
const HEADER_TAG_RE = /^\[(ti|ar|al|by|offset|re|ve|length)\s*:[^\]]*\]$/i;

/** 纯音乐占位文案（确实无词，不查外部库也不伪造时间轴） */
const INSTRUMENTAL_PLACEHOLDER_RE =
  /^(纯音乐\s*[,，]?\s*请欣赏|此歌曲为没有填词的纯音乐\s*[,，]?\s*请您欣赏|纯音乐|instrumental|pure\s+music)\s*[.。!！]*$/i;

/** 缺词占位文案（网易云未收录歌词，可尝试外部同步歌词库兜底） */
const MISSING_LYRIC_PLACEHOLDER_RE =
  /^(暂无歌词|没有歌词|无歌词)\s*[.。!！]*$/i;

/** 网易云 / 各平台常见的无歌词占位文案 */
const PLACEHOLDER_LINE_RE = new RegExp(
  `${INSTRUMENTAL_PLACEHOLDER_RE.source}|${MISSING_LYRIC_PLACEHOLDER_RE.source}`,
  "i",
);

/** 开头制作信息行（作词、作曲、编曲、制作人等） */
const CREDIT_LINE_RE =
  /^(作词|作曲|编曲|制作人?|词|曲|演唱|歌手|和声编写?|吉他|贝斯|鼓|键盘|弦乐|录音|录音室|混音|母带|监制|统筹|出品|策划|宣发|视觉|封面|词曲|OP|SP|Lyricist|Composer|Arranger|Producer|Written\s+by|Composed\s+by)\s*[:：]/i;

/** 译文与原文时间戳容差（毫秒）：兼容 .000 与 .00 舍入及轻微偏移 */
const TRANSLATION_TOLERANCE_MS = 50;

/**
 * 格式化为宿站 Api.Lyric 绝对安全识别的时间戳 `[MM:SS.mmm]`：
 * 宿站正则 `/\[(\d{2,}):(\d{2})(?:\.(\d{2,3}))?]/g` 要求分钟 ≥2 位、秒 2 位，
 * 且 `(n[3]||0)*(3==n[3].length?1:10)` 在缺失小数时会抛 TypeError。
 * 统一输出 3 位毫秒可同时避免崩溃与精度截断。
 */
export const formatLrcTimestamp = (timeMs: number): string => {
  const clamped = Math.max(0, Math.round(Number.isFinite(timeMs) ? timeMs : 0));
  const minutes = Math.floor(clamped / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const millis = clamped % 1000;
  return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}]`;
};

const parseFractionToMs = (frac: string | undefined): number => {
  if (!frac) return 0;
  if (frac.length === 1) return parseInt(frac, 10) * 100;
  if (frac.length === 2) return parseInt(frac, 10) * 10;
  return parseInt(frac.slice(0, 3), 10);
};

interface ParsedJsonMeta {
  timeMs?: number;
  text: string;
}

/**
 * 解析网易云新格式 JSON 元数据行，例如：
 * `{"t":0,"c":[{"tx":"作词: "},{"tx":"周杰伦"}]}` 或无 `t` 的 `{"c":[...]}`。
 * 不是此类 JSON 行时返回 `null`。
 */
const parseNeteaseJsonLine = (rawLine: string): ParsedJsonMeta | null => {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      t?: unknown;
      c?: unknown;
    };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.c)) {
      return null;
    }
    const text = parsed.c
      .map((part) =>
        part && typeof part === "object" && typeof (part as { tx?: unknown }).tx === "string"
          ? (part as { tx: string }).tx
          : "",
      )
      .join("")
      .trim();
    const timeMs =
      typeof parsed.t === "number" && Number.isFinite(parsed.t)
        ? Math.max(0, Math.round(parsed.t))
        : undefined;
    return { timeMs, text };
  } catch {
    return null;
  }
};

/** 清理单行正文里的多余空白与控制字符 */
const cleanLyricText = (text: string): string =>
  text.replace(/\r/g, "").replace(/\s+/g, " ").trim();

/** 判断一段文本是否为无意义的纯音乐/暂无歌词占位 */
export const isPlaceholderLyricText = (raw: string): boolean => {
  const lines = extractPlainLyricLines(raw);
  if (lines.length === 0) return false;
  return lines.every((line) => PLACEHOLDER_LINE_RE.test(line));
};

/** 是否为明确的纯音乐占位文案 */
export const isInstrumentalPlaceholder = (raw: string | undefined | null): boolean => {
  const lines = extractPlainLyricLines(raw);
  if (lines.length === 0) return false;
  return lines.every((line) => INSTRUMENTAL_PLACEHOLDER_RE.test(line));
};

/** 是否为「暂无歌词 / 没有歌词」这类缺词占位文案 */
export const isMissingLyricPlaceholder = (raw: string | undefined | null): boolean => {
  const lines = extractPlainLyricLines(raw);
  if (lines.length === 0) return false;
  return lines.every((line) => MISSING_LYRIC_PLACEHOLDER_RE.test(line));
};

/**
 * 解析带时间戳的 LRC 文本：
 * - 兼容 `[mm:ss]`、`[m:ss.d]`、`[mm:ss.dd]`、`[mm:ss.ddd]`、`[mm:ss:dd]`
 * - 展开压缩多时间戳 `[00:10.00][01:20.00]副歌`
 * - 保留同一时间戳的多行（不互相覆盖）
 * - 解析网易云 JSON 元数据行 `{"t":0,"c":[...]}`
 * - 将 `[offset:N]` 折算进时间戳（与宿站 `time + offset` 语义一致）
 */
export const parseTimedLyrics = (raw: string): TimedLyricEntry[] => {
  if (!raw) return [];
  const normalized = raw.replace(/\r\n?/g, "\n");
  const offsetMatch = normalized.match(OFFSET_TAG_RE);
  const offsetMs = offsetMatch ? parseInt(offsetMatch[1], 10) || 0 : 0;

  const entries: { timeMs: number; text: string; order: number }[] = [];
  let order = 0;

  for (const line of normalized.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const jsonMeta = parseNeteaseJsonLine(trimmed);
    if (jsonMeta) {
      if (jsonMeta.timeMs !== undefined && jsonMeta.text) {
        entries.push({
          timeMs: Math.max(0, jsonMeta.timeMs + offsetMs),
          text: cleanLyricText(jsonMeta.text),
          order: order++,
        });
      }
      continue;
    }

    TIME_TAG_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIME_TAG_RE.exec(trimmed)) !== null) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const millis = parseFractionToMs(match[3]);
      times.push(Math.max(0, minutes * 60000 + seconds * 1000 + millis + offsetMs));
    }

    if (times.length === 0) continue;

    TIME_TAG_RE.lastIndex = 0;
    const text = cleanLyricText(trimmed.replace(TIME_TAG_RE, ""));
    if (!text) continue;

    for (const timeMs of times) {
      entries.push({ timeMs, text, order: order++ });
    }
  }

  entries.sort((a, b) => a.timeMs - b.timeMs || a.order - b.order);
  return entries.map(({ timeMs, text }) => ({ timeMs, text }));
};

/** 歌词文本里是否存在至少一条有效的时间戳行 */
export const hasTimedLyrics = (raw: string | undefined | null): boolean =>
  Boolean(raw && parseTimedLyrics(raw).length > 0);

/** 提取纯文本有效行（忽略 LRC 标签行与空行，支持网易云无 t 的 JSON 元信息行） */
export const extractPlainLyricLines = (raw: string | undefined | null): string[] => {
  if (!raw) return [];
  const lines: string[] = [];
  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (HEADER_TAG_RE.test(trimmed)) continue;
    const jsonMeta = parseNeteaseJsonLine(trimmed);
    if (jsonMeta) {
      if (jsonMeta.text) lines.push(cleanLyricText(jsonMeta.text));
      continue;
    }
    TIME_TAG_RE.lastIndex = 0;
    const stripped = cleanLyricText(trimmed.replace(TIME_TAG_RE, ""));
    if (stripped) lines.push(stripped);
  }
  return lines;
};

/** 判断歌词里是否存在有意义的纯文本歌词（排除空白、纯标签与「纯音乐/暂无歌词」占位） */
export const hasMeaningfulPlainLyrics = (raw: string | undefined | null): boolean => {
  if (!raw) return false;
  const lines = extractPlainLyricLines(raw);
  if (lines.length === 0) return false;
  return !lines.every((line) => PLACEHOLDER_LINE_RE.test(line));
};

/** 序列化为宿站安全的 LRC 字符串 */
export const serializeTimedLyrics = (entries: TimedLyricEntry[]): string =>
  entries
    .filter((entry) => entry.text.trim().length > 0)
    .map((entry) => `${formatLrcTimestamp(entry.timeMs)} ${entry.text.trim()}`)
    .join("\n");

/** 按毫秒对齐原文与译文，避免字符串精度差异导致翻译全部失配 */
const mergeTimedEntries = (
  originals: TimedLyricEntry[],
  translations: TimedLyricEntry[],
): TimedLyricEntry[] => {
  if (translations.length === 0) return originals;

  const used = new Array<boolean>(translations.length).fill(false);
  const matched = new Array<string>(originals.length).fill("");

  // 第一轮：精确匹配毫秒相等的译文（同时间戳按出现顺序一一对应）
  for (let i = 0; i < originals.length; i++) {
    const t = originals[i].timeMs;
    for (let j = 0; j < translations.length; j++) {
      if (used[j]) continue;
      if (translations[j].timeMs === t) {
        used[j] = true;
        matched[i] = translations[j].text;
        break;
      }
      if (translations[j].timeMs > t) break;
    }
  }

  // 第二轮：未匹配的原文在容差内匹配最近译文，且不越过相邻原文的时间点
  for (let i = 0; i < originals.length; i++) {
    if (matched[i]) continue;
    const t = originals[i].timeMs;
    const prevTime = i > 0 ? originals[i - 1].timeMs : -Infinity;
    const nextTime = i + 1 < originals.length ? originals[i + 1].timeMs : Infinity;
    const lowerBound = Math.max(t - TRANSLATION_TOLERANCE_MS, (prevTime + t) / 2);
    const upperBound = Math.min(t + TRANSLATION_TOLERANCE_MS, (t + nextTime) / 2);

    let bestIndex = -1;
    let bestDiff = Infinity;
    for (let j = 0; j < translations.length; j++) {
      if (used[j]) continue;
      const candTime = translations[j].timeMs;
      if (candTime < lowerBound) continue;
      if (candTime > upperBound) break;
      const diff = Math.abs(candTime - t);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIndex = j;
      }
    }
    if (bestIndex !== -1) {
      used[bestIndex] = true;
      matched[i] = translations[bestIndex].text;
    }
  }

  return originals.map((entry, idx) => {
    const trans = matched[idx];
    if (!trans || trans === entry.text) return entry;
    return {
      timeMs: entry.timeMs,
      text: `${entry.text} | ${trans}`,
    };
  });
};

interface PlainToken {
  kind: "line" | "gap";
  text: string;
}

const tokenizePlainLyrics = (raw: string): PlainToken[] => {
  const tokens: PlainToken[] = [];
  let prevWasGap = true;

  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (!prevWasGap && tokens.length > 0) {
        tokens.push({ kind: "gap", text: "" });
        prevWasGap = true;
      }
      continue;
    }
    if (HEADER_TAG_RE.test(trimmed)) continue;

    let text = "";
    const jsonMeta = parseNeteaseJsonLine(trimmed);
    if (jsonMeta) {
      text = jsonMeta.text ? cleanLyricText(jsonMeta.text) : "";
    } else {
      TIME_TAG_RE.lastIndex = 0;
      text = cleanLyricText(trimmed.replace(TIME_TAG_RE, ""));
    }
    if (!text) continue;
    tokens.push({ kind: "line", text });
    prevWasGap = false;
  }

  while (tokens.length > 0 && tokens[tokens.length - 1].kind === "gap") {
    tokens.pop();
  }
  return tokens;
};

/**
 * 为无时间轴的纯文本歌词按歌曲时长合成宿站可展示的估算时间轴：
 * - 开头连续的制作信息行（作词/作曲等）安排在片头短间隔展示，不挤占正文时长
 * - 正文歌词在 `[startMs, endMs]` 内按行长与段落空行微调分布
 * - 缺时长（`<= 0`）时按固定步长递推
 */
export const synthesizeTimedLyrics = (
  plainLyrics: string,
  durationSec: number = 0,
  translatedPlainLyrics?: string,
  lyricOption: LyricOption = "both",
): string => {
  if (lyricOption === "off") return "";

  const origTokens = tokenizePlainLyrics(plainLyrics);
  const origLinesOnly = origTokens.filter((t) => t.kind === "line").map((t) => t.text);
  const transLinesOnly = translatedPlainLyrics
    ? extractPlainLyricLines(translatedPlainLyrics)
    : [];

  // 决定纯文本源
  let activeTokens = origTokens;
  let pairedTranslations: string[] | null = null;

  if (lyricOption === "translated") {
    if (transLinesOnly.length > 0 && !transLinesOnly.every((l) => PLACEHOLDER_LINE_RE.test(l))) {
      activeTokens = tokenizePlainLyrics(translatedPlainLyrics!);
    }
    // 无有效译文时回退原文
  } else if (
    lyricOption === "both" &&
    transLinesOnly.length > 0 &&
    transLinesOnly.length === origLinesOnly.length
  ) {
    pairedTranslations = transLinesOnly;
  }

  // 把有效行合并上按行对齐的译文（若有）
  let lineCursor = 0;
  const tokens: PlainToken[] = activeTokens.map((tok) => {
    if (tok.kind === "gap") return tok;
    const trans = pairedTranslations?.[lineCursor];
    lineCursor++;
    if (trans && trans !== tok.text) {
      return { kind: "line", text: `${tok.text} | ${trans}` };
    }
    return tok;
  });

  const allTextLines = tokens.filter((t) => t.kind === "line").map((t) => t.text);
  if (allTextLines.length === 0 || allTextLines.every((l) => PLACEHOLDER_LINE_RE.test(l))) {
    return "";
  }

  // 分离开头的连续制作信息行（只有后面仍有正文行时才当制作信息，防止全篇被当成片头）
  const creditLines: string[] = [];
  let bodyStartIdx = 0;
  while (bodyStartIdx < tokens.length) {
    const tok = tokens[bodyStartIdx];
    if (tok.kind === "gap") {
      if (creditLines.length > 0) {
        bodyStartIdx++;
        break;
      }
      bodyStartIdx++;
      continue;
    }
    if (CREDIT_LINE_RE.test(tok.text)) {
      creditLines.push(tok.text);
      bodyStartIdx++;
    } else {
      break;
    }
  }

  const bodyTokens = tokens.slice(bodyStartIdx);
  const bodyLineCount = bodyTokens.filter((t) => t.kind === "line").length;

  // 若全部行都被判成 credit（没有剩余正文），改回全部当正文处理
  const finalCredits = bodyLineCount > 0 ? creditLines : [];
  const finalBodyTokens = bodyLineCount > 0 ? bodyTokens : tokens;

  const hasDuration = Number.isFinite(durationSec) && durationSec > 0;
  const durationMs = hasDuration ? Math.round(durationSec * 1000) : 0;

  const entries: TimedLyricEntry[] = [];

  // 1. 安排开头制作信息行
  let nextMinMs = 0;
  if (finalCredits.length > 0) {
    const maxIntroBudget = hasDuration
      ? Math.min(12000, Math.max(finalCredits.length * 1000, Math.round(durationMs * 0.08)))
      : finalCredits.length * 2000;
    const creditStep = Math.max(
      500,
      Math.min(2500, Math.floor(maxIntroBudget / finalCredits.length)),
    );
    for (let i = 0; i < finalCredits.length; i++) {
      entries.push({ timeMs: i * creditStep, text: finalCredits[i] });
    }
    nextMinMs = finalCredits.length * creditStep;
  }

  // 2. 安排正文歌词行
  const bodyLines = finalBodyTokens.filter((t) => t.kind === "line");
  if (bodyLines.length === 0) {
    return serializeTimedLyrics(entries);
  }

  if (!hasDuration) {
    let cursor = Math.max(nextMinMs, finalCredits.length > 0 ? nextMinMs + 1000 : 1000);
    for (const tok of finalBodyTokens) {
      if (tok.kind === "gap") {
        cursor += 2000;
        continue;
      }
      entries.push({ timeMs: cursor, text: tok.text });
      cursor += 4000;
    }
    return serializeTimedLyrics(entries);
  }

  const bodyStartMs =
    finalCredits.length > 0
      ? Math.max(nextMinMs + 500, Math.min(8000, Math.round(durationMs * 0.05)))
      : Math.min(3000, Math.round(durationMs * 0.03));

  const bodyEndMs = Math.max(
    bodyStartMs + 500,
    Math.min(durationMs - 1000, Math.round(durationMs * 0.92)),
  );

  if (bodyLines.length === 1) {
    entries.push({ timeMs: Math.min(bodyStartMs, Math.max(0, durationMs - 500)), text: bodyLines[0].text });
    return serializeTimedLyrics(entries);
  }

  // 按字符长度与段落空行计算相对停留权重（最后一行在 bodyEndMs 之前出现，为尾句保留展示窗口）
  const avgLen =
    bodyLines.reduce((sum, l) => sum + Math.max(1, l.text.length), 0) / bodyLines.length;

  const weights: number[] = finalBodyTokens.map((tok) => {
    if (tok.kind === "gap") return 0.5;
    const ratio = Math.max(0.6, Math.min(1.6, tok.text.length / avgLen));
    return 0.7 + 0.3 * ratio;
  });

  // 最后一句之前的所有权重总和决定了最后一句出现的时间点
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const spanMs = Math.max(1000, bodyEndMs - bodyStartMs);

  let accWeight = 0;
  let lastTimeMs = entries.length > 0 ? entries[entries.length - 1].timeMs : -1;

  for (let i = 0; i < finalBodyTokens.length; i++) {
    const tok = finalBodyTokens[i];
    if (tok.kind === "line") {
      let timeMs = Math.round(bodyStartMs + (accWeight / totalWeight) * spanMs);
      if (timeMs <= lastTimeMs) {
        timeMs = lastTimeMs + 100;
      }
      entries.push({ timeMs, text: tok.text });
      lastTimeMs = timeMs;
    }
    accWeight += weights[i];
  }

  return serializeTimedLyrics(entries);
};

/**
 * 合并并规范化歌词为宿站 Api.Lyric 绝对安全识别的格式：
 * - 遵守 `off` / `original` / `translated`（无翻译时回退原文）/ `both`
 * - 若存在时间戳，统一规范化为 `[MM:SS.mmm]`、展开多时间戳、保留同时间多行、按毫秒对齐译文
 * - 若均无时间戳但存在有效纯文本歌词，按歌曲时长估算时间轴
 */
export const mergeLyrics = (
  originalLyrics: string,
  translatedLyrics: string,
  options?: MergeLyricsOptions,
): string => {
  const lyricOption =
    options?.lyricOption ?? NetEaseSettings.getNeteaseMusicSetting().lyricOption;

  if (lyricOption === "off") return "";

  const origEntries = parseTimedLyrics(originalLyrics || "");
  const transEntries = parseTimedLyrics(translatedLyrics || "");

  // 有任意一方带时间戳时，走精准时间轴规范化路径
  if (origEntries.length > 0 || transEntries.length > 0) {
    if (lyricOption === "original") {
      return serializeTimedLyrics(origEntries.length > 0 ? origEntries : transEntries);
    }

    if (lyricOption === "translated") {
      // 无翻译歌词时自动回退原文，避免中文歌/无翻译歌完全空白
      return serializeTimedLyrics(transEntries.length > 0 ? transEntries : origEntries);
    }

    // both
    if (origEntries.length === 0) {
      return serializeTimedLyrics(transEntries);
    }
    return serializeTimedLyrics(mergeTimedEntries(origEntries, transEntries));
  }

  // 两边都没有时间戳：按纯文本歌词估算时间轴
  return synthesizeTimedLyrics(
    originalLyrics || "",
    options?.durationSec ?? 0,
    translatedLyrics || "",
    lyricOption,
  );
};
