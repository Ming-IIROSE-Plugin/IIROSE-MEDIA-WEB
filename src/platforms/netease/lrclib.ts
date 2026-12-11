/**
 * LRCLIB 外部同步歌词兜底：
 * 仅在网易云未提供带时间戳歌词（纯文本或未收录，且非纯音乐）时调用。
 * - `lrclib.net` 原生返回 `Access-Control-Allow-Origin: *`，直接请求即可；
 * - 短超时 + 响应 AbortSignal + 静默降级，绝不弹窗或阻断点播；
 * - 对候选做歌名 + 歌手 + 时长（±5 秒）严格校验，防止同名不同曲错配。
 */

export interface LrcLibQuery {
  trackName: string;
  artists: string[];
  albumName?: string;
  durationSec: number;
}

interface LrcLibRecord {
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  syncedLyrics?: string | null;
}

const LRCLIB_SEARCH_URL = "https://lrclib.net/api/search";
const LRCLIB_TIMEOUT_MS = 2500;
const DURATION_TOLERANCE_SEC = 5;
const CACHE_LIMIT = 100;

const cache = new Map<string, string | null>();

/** 清洗比较用字符串：小写、去常见括号副标、去标点空白 */
const stripBrackets = (s: string): string =>
  s
    .replace(/\([^)]*\)/g, " ")
    .replace(/（[^）]*）/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/【[^】]*】/g, " ");

const normalizeForMatch = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/['’`".,!?;:·•\-_/\\|&+~()（）[\]【】\s]+/g, "");

const trackNameMatches = (queryTrack: string, candTrack: string): boolean => {
  const qFull = normalizeForMatch(queryTrack);
  const cFull = normalizeForMatch(candTrack);
  if (!qFull || !cFull) return false;
  if (qFull === cFull) return true;

  const qCore = normalizeForMatch(stripBrackets(queryTrack));
  const cCore = normalizeForMatch(stripBrackets(candTrack));
  if (!qCore || !cCore) return false;
  return qCore === cCore;
};

const artistNameMatches = (queryArtists: string[], candArtist: string): boolean => {
  const cleanedQuery = queryArtists.map(normalizeForMatch).filter(Boolean);
  if (cleanedQuery.length === 0) return false;
  const candNorm = normalizeForMatch(candArtist);
  if (!candNorm) return false;

  const candTokens = candArtist
    .split(/[,/&、;，]+|\bfeat\.?\b|\bft\.?\b/i)
    .map(normalizeForMatch)
    .filter(Boolean);

  return cleanedQuery.some((qa) => {
    if (qa === candNorm) return true;
    if (candTokens.some((ct) => ct === qa)) return true;
    if (qa.length >= 3 && (candNorm.includes(qa) || qa.includes(candNorm))) {
      return true;
    }
    return false;
  });
};

/** 从 LRCLIB 搜索结果中挑出最可靠的一条同步歌词，不满足严格条件返回 null */
export const pickBestSyncedLyric = (
  records: LrcLibRecord[],
  query: LrcLibQuery,
): string | null => {
  const hasDuration = Number.isFinite(query.durationSec) && query.durationSec > 0;
  const normAlbum = query.albumName ? normalizeForMatch(query.albumName) : "";

  let best: { lyric: string; score: number } | null = null;

  for (const rec of records) {
    if (!rec || rec.instrumental) continue;
    const synced = typeof rec.syncedLyrics === "string" ? rec.syncedLyrics.trim() : "";
    if (!synced) continue;
    if (!rec.trackName || !trackNameMatches(query.trackName, rec.trackName)) continue;
    if (!rec.artistName || !artistNameMatches(query.artists, rec.artistName)) continue;

    let durationDiff = 0;
    if (hasDuration) {
      if (typeof rec.duration !== "number" || !Number.isFinite(rec.duration)) {
        continue;
      }
      durationDiff = Math.abs(rec.duration - query.durationSec);
      if (durationDiff > DURATION_TOLERANCE_SEC) continue;
    }

    // 分数越小越好：优先时长差最小，同差时专辑名匹配加分
    const albumBonus =
      normAlbum && rec.albumName && normalizeForMatch(rec.albumName) === normAlbum
        ? -1
        : 0;
    const score = durationDiff + albumBonus;
    if (!best || score < best.score) {
      best = { lyric: synced, score };
    }
  }

  return best ? best.lyric : null;
};

const cacheKeyOf = (q: LrcLibQuery): string =>
  `${normalizeForMatch(q.trackName)}|${q.artists.map(normalizeForMatch).join(",")}|${Math.round(q.durationSec || 0)}`;

const setCache = (key: string, value: string | null) => {
  if (cache.size >= CACHE_LIMIT) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, value);
};

/** 清空内存缓存（测试用） */
export const clearLrcLibCache = () => {
  cache.clear();
};

/**
 * 向 LRCLIB 查询同步歌词；超时、中止、失败或无严格匹配一律静默返回 `null`。
 */
export const fetchSyncedLyricFromLrcLib = async (
  query: LrcLibQuery,
  signal?: AbortSignal,
): Promise<string | null> => {
  const trackName = query.trackName.trim();
  const primaryArtist = query.artists.find((a) => a.trim().length > 0)?.trim() ?? "";
  if (!trackName || !primaryArtist) return null;
  if (signal?.aborted) return null;

  const key = cacheKeyOf(query);
  if (cache.has(key)) {
    return cache.get(key) ?? null;
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), LRCLIB_TIMEOUT_MS);

  try {
    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: primaryArtist,
    });
    const response = await fetch(`${LRCLIB_SEARCH_URL}?${params.toString()}`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!response.ok) return null;

    const data: unknown = await response.json();
    if (!Array.isArray(data)) return null;

    const picked = pickBestSyncedLyric(data as LrcLibRecord[], query);
    setCache(key, picked);
    return picked;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
};
