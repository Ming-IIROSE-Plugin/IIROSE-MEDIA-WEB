/**
 * 红果 App 接口：搜索、剧集详情、播放取链。
 *
 * 请求参数与签名完全走 `src/hongguo/sign` 的签名器（查询串原样发送，`ts` /
 * `_rticket` 由签名器追加），出网统一经项目的 CORS 代理。
 *
 * 契约要点（移植自 openhongguo 的 `protocol/request.go`、`parse.go`、`sdk/*.go`）：
 * - 查询参数顺序是签名输入的一部分，`devicePairs()` 的顺序不能随意调整；
 * - 设备被拒的两个 BaseResp 码（263175 / 263176）要换一台设备重试，本模块只换一次；
 * - 播放取链用 V5（`multi_video_model/player/v1`）；body 用**未压缩的 JSON 文本**
 *   （实测服务端同时接受 gzip 与明文，明文还让请求体保持文本，代理不必解二进制）；
 *   V5 空响应时换设备重试一次。
 */
import { SendFetch } from "../Api";
import { signHeaders, signHeadersPlaybackV5 } from "./sign";
import type { Pair } from "./sign/prim";
import { randomBytes, readLe32, utf8 } from "./sign/prim";

import {
  HONGGUO_AID,
  HONGGUO_APP_NAME,
  HONGGUO_API_HOST,
  HONGGUO_VERSION_CODE,
  HONGGUO_VERSION_NAME,
  ensureHongguoDevice,
  guestCookie,
  hongguoPlaybackUserAgent,
  hongguoUserAgent,
  registerHongguoDevice,
  saveHongguoDevice,
  type DeviceDeps,
  type HongguoDevice,
} from "./device";

export const HONGGUO_SEARCH_PATH = "/reading/bookapi/search/tab/v";
export const HONGGUO_SERIES_PATH = "/novel/player/video_detail/v1/";
export const HONGGUO_PLAYBACK_PATH =
  "/novel/player/multi_video_model/player/v1";

/** 搜索与详情共用一条匿名设备查询串；顺序就是签名输入，别动。 */
export function devicePairs(device: HongguoDevice): Pair[] {
  const model = device.device;
  return [
    ["iid", device.installId],
    ["device_id", device.deviceId],
    ["ac", "wifi"],
    ["channel", model.channel],
    ["aid", HONGGUO_AID],
    ["app_name", HONGGUO_APP_NAME],
    ["cdid", device.cdid],
    ["version_code", HONGGUO_VERSION_CODE],
    ["version_name", HONGGUO_VERSION_NAME],
    ["device_platform", "android"],
    ["os", "android"],
    ["ssmix", "a"],
    ["device_type", model.model],
    ["device_brand", model.brand],
    ["language", "zh"],
    ["os_api", String(model.osApi)],
    ["os_version", model.osVersion],
    ["manifest_version_code", HONGGUO_VERSION_CODE],
    ["resolution", model.resolution],
    ["dpi", String(model.dpi)],
    ["update_version_code", HONGGUO_VERSION_CODE],
    ["host_abi", "arm64-v8a"],
    ["dragon_device_type", "phone"],
    ["pv_player", HONGGUO_VERSION_CODE],
    ["compliance_status", "0"],
    ["need_personal_recommend", "1"],
    ["player_so_load", "1"],
    ["is_android_pad_screen", "0"],
    ["openudid", device.openudid],
  ];
}

/** 搜索的业务参数（`SignedSearchPairsFor`，tab 固定 11 = 短剧）。 */
export function searchPairs(
  device: HongguoDevice,
  keyword: string,
  count: number,
  offset: number,
): Pair[] {
  return [
    ...devicePairs(device),
    ["query", keyword],
    ["tab_type", "11"],
    ["count", String(count)],
    ["offset", String(offset)],
    ["use_correct", "true"],
    ["bookshelf_search_plan", "4"],
    ["search_source", "1"],
    ["tab_name", "feed"],
    ["bookstore_tab", "16"],
    ["user_is_login", "0"],
  ];
}

/** V5 播放取链的查询串（顺序照 7.3.9.32 客户端）。`_rticket` 由签名器原位填值。 */
export function playbackPairs(device: HongguoDevice): Pair[] {
  const model = device.device;
  const version = HONGGUO_VERSION_CODE;
  return [
    ["device_platform", "android"],
    ["os", "android"],
    ["ssmix", "a"],
    ["_rticket", ""],
    ["cdid", device.cdid],
    ["channel", model.channel],
    ["aid", HONGGUO_AID],
    ["app_name", HONGGUO_APP_NAME],
    ["version_code", version],
    ["version_name", HONGGUO_VERSION_NAME],
    ["manifest_version_code", version],
    ["update_version_code", version],
    ["resolution", model.resolution],
    ["dpi", String(model.dpi)],
    ["device_type", model.model],
    ["device_brand", model.brand],
    ["language", "zh"],
    ["os_api", String(model.osApi)],
    ["os_version", model.osVersion],
    ["ac", "wifi"],
    ["host_abi", "arm64-v8a"],
    ["dragon_device_type", "phone"],
    ["pv_player", version],
    ["compliance_status", "0"],
    ["need_personal_recommend", "1"],
    ["player_so_load", "1"],
    ["is_android_pad_screen", "0"],
    ["iid", device.installId],
    ["device_id", device.deviceId],
  ];
}

/**
 * V5 播放请求体：JSON 里字段顺序固定（与参考实现一致）。
 * 同一份字节既签名也发送（服务端接受明文 body，不必 gzip）。
 */
export function playbackBodyJson(episodeId: string): string {
  return (
    `{"biz_param":{"detail_page_version":0,"device_level":1,` +
    `"disable_digg_stat":false,"disable_video_relate_book":false,` +
    `"need_all_video_definition":true,"need_mp4_align":false,` +
    `"use_os_player":false,"use_server_dns":false,"video_platform":1024},` +
    `"mixed_video_id_map":{"1004":["${episodeId}"]},"dr_scene":"player"}`
  );
}

// ------------------------------------------------------------------ 传输

function proxyUrl(target: string, extraQuery = ""): string {
  return `${SendFetch.cors}${encodeURIComponent(target)}${extraQuery}`;
}

/** `x-reading-request` 的口径：毫秒 tick + "-" + 绝对值随机数。 */
function readingRequestId(ticket: string): string {
  const rand = Math.abs(readLe32(randomBytes(4), 0));
  return `${ticket}-${rand}`;
}

/** 两个 BaseResp 码都表示匿名设备要重新注册。 */
const DEVICE_REJECTED_STATUSES = new Set([263175, 263176]);

/** 一个响应体 + BaseResp。业务码非 0 抛错，便于上层统一走 reportFailure。 */
function readEnvelope(text: string): Record<string, unknown> {
  if (!text.trim()) throw new EmptyResponseError();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("红果接口返回的不是 JSON");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("红果接口返回的不是对象");
  }
  const env = parsed as Record<string, unknown>;
  const status = baseStatus(env);
  if (status !== null && DEVICE_REJECTED_STATUSES.has(status)) {
    throw new DeviceRejectedError();
  }
  // 参考实现只在「有 code 且不是 0」时报错：缺省的 code 视为成功
  const code = numeric(env.code);
  if (code !== null && code !== 0) {
    const message = typeof env.message === "string" ? env.message : "";
    throw new Error(
      `红果接口错误${code !== null ? `（${code}）` : ""}${message ? `：${message}` : ""}`,
    );
  }
  return env;
}

/** 设备被拒：上层换一台设备重试一次。 */
export class DeviceRejectedError extends Error {
  constructor() {
    super("红果设备被拒（263175/263176）");
    this.name = "DeviceRejectedError";
  }
}

/** 空响应：签名被拒或设备被用完，播放取链可换设备再试一次。 */
export class EmptyResponseError extends Error {
  constructor() {
    super("红果接口返回空响应（签名或设备异常）");
    this.name = "EmptyResponseError";
  }
}

function baseStatus(env: Record<string, unknown>): number | null {
  const base = env.BaseResp;
  if (!base || typeof base !== "object") return null;
  const status = (base as Record<string, unknown>).StatusCode;
  const value = numeric(status);
  return value;
}

function numeric(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function int(value: unknown): number {
  const parsed = numeric(value);
  return parsed === null ? 0 : Math.trunc(parsed);
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return [value];
  return [];
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// ------------------------------------------------------------------ 搜索

export interface HongguoSearchItem {
  seriesId: string;
  title: string;
  cover: string;
  /** 总集数；接口没给时为 0。 */
  episodeCount: number;
  /** 单集时长（秒）：接口给的是整部剧总时长，按集数折算。 */
  duration: number;
}

export interface HongguoSearchPage {
  items: HongguoSearchItem[];
  hasMore: boolean;
  nextOffset: number;
}

/** 解析 `search_tabs` 里 tab_type=11 的那一页；系列卡优先取 `video_detail`。 */
export function parseSearchPage(text: string): HongguoSearchPage {
  const env = readEnvelope(text);
  const tabs = asArray(env.search_tabs);
  const page: HongguoSearchPage = { items: [], hasMore: false, nextOffset: 0 };
  for (const tabRaw of tabs) {
    const tab = asObject(tabRaw);
    if (!tab || int(tab.tab_type) !== 11) continue;
    page.hasMore = tab.has_more === true;
    page.nextOffset = int(tab.next_offset);
    for (const rowRaw of asArray(tab.data)) {
      const row = asObject(rowRaw);
      if (!row) continue;
      for (const videoRaw of asArray(row.video_data)) {
        const video = asObject(videoRaw);
        if (!video) continue;
        const detail = asObject(video.video_detail);
        const seriesId =
          asText(detail?.series_id_str) ||
          asText(detail?.series_id) ||
          asText(video.series_id);
        const title = asText(detail?.series_title) || asText(video.title);
        if (!seriesId || !title) continue;
        const episodeCount =
          int(detail?.episode_cnt) || int(video.episode_cnt) || 0;
        // 接口的 duration 是整部剧的总时长（秒）：37173 对应 785 集
        const totalSeconds = int(detail?.duration) || int(video.duration);
        const duration =
          episodeCount > 0 && totalSeconds > 0
            ? Math.round(totalSeconds / episodeCount)
            : 0;
        page.items.push({
          seriesId,
          title,
          cover: asText(detail?.series_cover) || asText(video.cover),
          episodeCount,
          duration,
        });
      }
    }
  }
  return page;
}

// ------------------------------------------------------------------ 剧集

export interface HongguoEpisode {
  id: string;
  number: number;
  title: string;
  /** 秒。 */
  duration: number;
  playable: boolean;
}

export interface HongguoSeries {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  /** `pay_info.pay_type`：0 通常表示免费剧。 */
  payType: number;
  episodes: HongguoEpisode[];
}

/** 解析 `video_detail`：剧名 / 封面 / 集数与整部 `video_list`。 */
export function parseSeries(text: string): HongguoSeries {
  const env = readEnvelope(text);
  const data = asObject(env.data);
  const video = asObject(data?.video_data);
  if (!video) throw new Error("红果剧集详情缺少 video_data");
  const seriesId = asText(video.series_id_str) || asText(video.series_id);
  const title = asText(video.series_title);
  if (!seriesId || !title) throw new Error("红果剧集详情缺少剧名或用 id");
  const intro = asText(video.series_intro);
  const list = asArray(video.video_list).map(asObject).filter(Boolean);

  // 详情把整部剧的简介抄进每一集的 title；App 用集号标注这类行
  const rawTitles = list.map((episode) => asText(episode?.title));
  const shared =
    rawTitles.length > 1 && rawTitles.every((t) => t === rawTitles[0]);
  const minIndex = list.reduce(
    (min, episode) => {
      const index = int(episode?.vid_index);
      return min === null || index < min ? index : min;
    },
    null as number | null,
  );
  const shift = minIndex === 0 ? 1 : 0;

  const episodes: HongguoEpisode[] = [];
  for (const raw of list) {
    const episode = raw as Record<string, unknown>;
    const id = asText(episode.vid);
    if (!id) continue;
    const number = int(episode.vid_index) + shift;
    const rawTitle = asText(episode.title);
    const label =
      !rawTitle || rawTitle === intro || (shared && rawTitle === rawTitles[0])
        ? `第${Math.max(number, 1)}集`
        : rawTitle;
    episodes.push({
      id,
      number: Math.max(number, 1),
      title: label,
      duration: int(episode.duration),
      playable: episode.disable_play !== true,
    });
  }

  return {
    seriesId,
    title,
    cover: asText(video.series_cover),
    episodeCount: int(video.episode_cnt) || episodes.length,
    payType: int(asObject(video.pay_info)?.pay_type),
    episodes,
  };
}

// ------------------------------------------------------------------ 取链

export interface HongguoStream {
  url: string;
  backupUrl: string;
  codec: string;
  definition: string;
  height: number;
  /** CENC 等受保护表示：官方播放器自带密钥，宿站播不了。 */
  protected: boolean;
}

export interface HongguoPlayback {
  episodeId: string;
  /** 秒（接口给的小数取整）。 */
  duration: number;
  expiresAt: number;
  mediaType: string;
  streams: HongguoStream[];
}

/** 解析 V5 响应的模型：`data["1004"][vid].video_model`，也兼容旧的 `data.video_model`。 */
export function parsePlayback(
  text: string,
  episodeId: string,
): HongguoPlayback {
  const env = readEnvelope(text);
  const data = asObject(env.data);
  if (!data) throw new Error("红果取链响应缺少 data");

  let entry = data;
  const group = asObject(data["1004"]);
  if (group) entry = group;
  if (!("video_model" in entry)) {
    const row = asObject(entry[episodeId]);
    if (!row) throw new Error("红果取链响应缺少该集的视频模型");
    entry = row;
  }

  let expiry = 0;
  for (const fields of [entry, data]) {
    for (const name of ["url_expire", "expire_time"]) {
      const value = int(fields[name]);
      if (!expiry && value > 0) expiry = value;
    }
  }

  const modelRaw = entry.video_model;
  const model =
    typeof modelRaw === "string"
      ? (JSON.parse(modelRaw) as Record<string, unknown>)
      : asObject(modelRaw);
  if (!model) throw new Error("红果取链响应的视频模型不是 JSON");

  const list = asArray(model.video_list).map(asObject).filter(Boolean);
  const streams: HongguoStream[] = [];
  for (const raw of list) {
    const item = raw as Record<string, unknown>;
    const meta = asObject(item.video_meta) ?? {};
    const codec = asText(meta.codec_type) || asText(item.codec_type);
    const definition = asText(meta.definition) || asText(item.definition);
    const height = int(meta.vheight) || int(item.vheight);
    const protectedStream =
      asObject(item.encrypt_info) !== null ||
      asText(item.gear_des_key) !== "" ||
      asText(item.spade_a) !== "" ||
      asText(item.kid) !== "" ||
      asText(item.encryption_method) !== "";
    const url = asText(item.main_url);
    if (!url) continue;
    streams.push({
      url,
      backupUrl: asText(item.backup_url),
      codec,
      definition,
      height,
      protected: protectedStream,
    });
  }
  if (!streams.length) throw new Error("红果取链响应没有可用的播放地址");

  return {
    episodeId,
    duration: Math.round(Number(model.video_duration ?? 0)) || 0,
    expiresAt: expiry || int(model.url_expire) || int(model.expire_time) || 0,
    mediaType: asText(model.media_type),
    streams,
  };
}

/** 宿站播放器能播的编码：H.264 / 未知（按 mp4 处理）；HEVC 与 DRM 一律不播。 */
const PLAYABLE_CODECS = new Set(["", "h264", "avc", "avc1", "mp4"]);

/** 从模型里挑一条能播的直链；挑不到就抛带原因的错（不发送任何报文）。 */
export function pickPlayableStream(playback: HongguoPlayback): HongguoStream {
  const candidates = playback.streams.filter((stream) => !stream.protected);
  if (!candidates.length) {
    throw new Error(
      "该剧集是加密格式（DRM / CENC），宿站播放器无法播放，已取消点播",
    );
  }
  const playable = candidates.filter((stream) =>
    PLAYABLE_CODECS.has(stream.codec.toLowerCase()),
  );
  if (!playable.length) {
    const codec = candidates[0]?.codec || "未知";
    throw new Error(
      `该剧集的编码是 ${codec}（不是宿站可播的 H.264/MP4），已取消点播`,
    );
  }
  const usable = playable.filter((stream) => /^https?:\/\//i.test(stream.url));
  if (!usable.length) {
    throw new Error("红果直链是编码过的地址，宿站无法直接播放，已取消点播");
  }
  usable.sort((left, right) => right.height - left.height);
  return usable[0];
}

// ------------------------------------------------------------------ 请求

interface RequestContext {
  device: HongguoDevice;
}

async function withDevice<T>(
  run: (ctx: RequestContext) => Promise<T>,
  deps: DeviceDeps = {},
  options: { retryOnEmpty?: boolean } = {},
): Promise<T> {
  const device = await ensureHongguoDevice(deps);
  try {
    return await run({ device });
  } catch (error) {
    const retryable =
      error instanceof DeviceRejectedError ||
      (options.retryOnEmpty === true && error instanceof EmptyResponseError);
    if (!retryable) throw error;
    // 设备被拒 / 空响应：先注册一台新的，成功后才替换存档——
    // 注册失败（例如代理版本旧）时原设备保留，不把一个还能用的设备弄丢
    const fresh = await registerHongguoDevice(null, deps);
    if (!fresh) throw error;
    saveHongguoDevice(fresh);
    return run({ device: fresh });
  }
}

/** 匿名请求的公共头：签名头 + App UA + `x-ss-dp`/`lc`，有游客 ticket 时带 Cookie。 */
function signedHeaders(
  device: HongguoDevice,
  extra: Record<string, string>,
): Headers {
  const headers = new Headers({
    Accept: "application/json; charset=utf-8",
    "User-Agent": hongguoUserAgent(device.device),
    "x-ss-dp": HONGGUO_AID,
    lc: "101",
    ...extra,
  });
  if (device.ttreq) headers.set("Cookie", guestCookie(device));
  return headers;
}

/** 搜索一部短剧关键词的一页。 */
export async function searchSeries(
  keyword: string,
  options: { count?: number; offset?: number; deps?: DeviceDeps } = {},
): Promise<HongguoSearchPage> {
  const count = options.count && options.count > 0 ? options.count : 20;
  const offset = options.offset && options.offset > 0 ? options.offset : 0;
  return withDevice(async ({ device }) => {
    const nowMillis = Date.now();
    const pairs = searchPairs(device, keyword, count, offset);
    const signed = signHeaders({
      method: "GET",
      path: HONGGUO_SEARCH_PATH,
      pairs,
      nowMillis,
      deviceId: device.deviceId,
      versionName: HONGGUO_VERSION_NAME,
    });
    const target = `https://${HONGGUO_API_HOST}${HONGGUO_SEARCH_PATH}?${signed.query}`;
    const headers = signedHeaders(device, {
      ...signed.headers,
      "x-reading-request": readingRequestId(
        signed.headers["x-ss-req-ticket"] ?? "",
      ),
    });
    const response = await SendFetch.sendGet(
      proxyUrl(target),
      new URLSearchParams(),
      headers,
      false,
    );
    if (!response || !response.ok) {
      throw new Error(
        `红果搜索请求失败${response ? `（HTTP ${response.status}）` : ""}`,
      );
    }
    return parseSearchPage(await response.text());
  }, options.deps);
}

/** 取一部剧的详情与整部集列表。 */
export async function fetchSeries(
  seriesId: string,
  options: { deps?: DeviceDeps } = {},
): Promise<HongguoSeries> {
  const body =
    `{"series_id":"${seriesId}","biz_param":{"caller_scene":"single_col",` +
    `"detail_page_version":0,"from_video_id":"","need_all_video_definition":false,` +
    `"need_mp4_align":false,"source":4,"video_id_type":1}}`;
  return withDevice(async ({ device }) => {
    const nowMillis = Date.now();
    const pairs = devicePairs(device);
    const signed = signHeaders({
      method: "POST",
      path: HONGGUO_SERIES_PATH,
      pairs,
      nowMillis,
      deviceId: device.deviceId,
      versionName: HONGGUO_VERSION_NAME,
      body,
    });
    const target = `https://${HONGGUO_API_HOST}${HONGGUO_SERIES_PATH}?${signed.query}`;
    const headers = signedHeaders(device, {
      ...signed.headers,
      "Content-Type": "application/json; charset=UTF-8",
      "x-reading-request": readingRequestId(
        signed.headers["x-ss-req-ticket"] ?? "",
      ),
    });
    const response = await SendFetch.sendPost(
      proxyUrl(target),
      body,
      headers,
      false,
    );
    if (!response || !response.ok) {
      throw new Error(
        `红果剧集详情请求失败${response ? `（HTTP ${response.status}）` : ""}`,
      );
    }
    return parseSeries(await response.text());
  }, options.deps);
}

/** 取一集的播放模型（V5；含 DRM 判定所需字段）。 */
export async function fetchPlayback(
  episodeId: string,
  options: { deps?: DeviceDeps } = {},
): Promise<HongguoPlayback> {
  const bodyJson = playbackBodyJson(episodeId);
  return withDevice(
    async ({ device }) => {
      const nowMillis = Date.now();
      const pairs = playbackPairs(device);
      const body = utf8(bodyJson);
      const signed = signHeadersPlaybackV5({
        pairs,
        nowMillis,
        body,
      });
      const target = `https://${HONGGUO_API_HOST}${HONGGUO_PLAYBACK_PATH}?${signed.query}`;
      const headers = signedHeaders(device, {
        ...signed.headers,
        "User-Agent": hongguoPlaybackUserAgent(device.device),
        Accept: "application/json; charset=utf-8,application/x-protobuf",
        "x-xs-from-web": "0",
      });
      const response = await SendFetch.sendPost(
        proxyUrl(target),
        bodyJson,
        headers,
        false,
      );
      if (!response || !response.ok) {
        throw new Error(
          `红果取链请求失败${response ? `（HTTP ${response.status}）` : ""}`,
        );
      }
      return parsePlayback(await response.text(), episodeId);
    },
    options.deps,
    { retryOnEmpty: true },
  );
}
