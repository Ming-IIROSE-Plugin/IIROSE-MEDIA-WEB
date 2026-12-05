/**
 * 红果短剧平台：搜索映射成视频卡、点播时取直链。
 *
 * 卡片：剧名 + 封面 + 「红果短剧 · 全 N 集」副行 + 单集时长胶囊（搜索结果里的
 * `duration` 是整部剧总时长，按集数折算成单集时长）。
 *
 * 点播：一张剧集卡先取整部 `video_list`——只有一集直接播，多集开插件自有选集面板。
 * 真正发卡片 / 报文之前先取直链并判定可播性：红果当前下发的是 CENC 加密的 HEVC
 * （`encv` + `sinf`），宿站播放器解不了，这种一律提示并**不发报文**
 * （判定在 `pickPlayableStream`）。
 *
 * 守卫：单集直点播由结果区包 `guardedRequest`；选集面板确认的每一集在这里自己包
 * （`hongguo:episode:<vid>`，与网易云 `:selected` 同一口径）。
 */
import { Announce } from "../iirose_func/Socket/Announce";
import { Media } from "../iirose_func/Socket/Media";
import { Socket } from "../iirose_func/Socket";
import { guardedRequest } from "../playback/RequestGuard";
import { ParseMediaMetaData } from "../tools/parseMediaMetaData";
import { reportFailure } from "../tools/reportFailure";
import {
  fetchPlayback,
  fetchSeries,
  pickPlayableStream,
  searchSeries,
  type HongguoEpisode,
} from "../hongguo/api";
import { openEpisodePicker } from "./episodePickerPort";
import { Platform } from "./Platform";

/** 剧集的官网地址（卡片 `link`）：网页详情页，不是 App 深链。 */
const seriesPageUrl = (seriesId: string) =>
  `https://hongguoduanju.com/detail?series_id=${seriesId}`;

/** 同一张卡重复点播（先开面板再关掉重开）复用同一次集列表请求。 */
const episodeCache = new WeakMap<PlatformData, Promise<HongguoEpisode[]>>();

export class HongguoPlatform extends Platform {
  /** 红果品牌红；媒体卡片沿用它。 */
  public static baseHex = "FF3B30";

  /**
   * 搜索一页并映射成视频卡。红果只给 `has_more`（没有总数）：
   * 有下一页就报 `page + 1`，下一页自己再更新。
   */
  public static async searchSeriesBasicsData(
    keyword: string,
    page: number,
    itemsPerPage: number = this.itemPerPage,
  ) {
    const size = itemsPerPage > 0 ? itemsPerPage : this.itemPerPage;
    const offset = Math.max(page - 1, 0) * size;
    const result = await searchSeries(keyword, { count: size, offset });
    const platformData: PlatformData[] = result.items.map((item) => ({
      title: item.title,
      coverImg: item.cover,
      author:
        item.episodeCount > 0
          ? `红果短剧 · 全 ${item.episodeCount} 集`
          : "红果短剧",
      websiteUrl: seriesPageUrl(item.seriesId),
      duration: item.duration,
      hongguo: { seriesId: item.seriesId, episodeCount: item.episodeCount },
    }));
    return {
      platformData,
      allPlatformData: platformData,
      totalPage: result.hasMore ? page + 1 : page,
    };
  }

  /**
   * 视频卡点播入口（结果区包 `guardedRequest`）：
   * 取整部集列表 → 单集直接播（Promise，守卫等到报文发出）→ 多集开选集面板。
   */
  public static async VOD(platformData: PlatformData): Promise<void> {
    const meta = platformData.hongguo;
    if (!meta) {
      reportFailure(new Error("红果条目缺少剧集信息"));
      return;
    }
    const episodes = await HongguoPlatform.episodesOf(platformData);
    if (!episodes.length) {
      reportFailure(new Error("这部剧没有可播放的分集"));
      return;
    }
    if (episodes.length === 1) {
      await HongguoPlatform.playEpisode(platformData, episodes[0]);
      return;
    }
    HongguoPlatform.selectEpisodes(platformData, episodes);
  }

  /** 取整部集列表：同一张卡只请求一次，失败后清掉缓存以便重试。 */
  private static episodesOf(
    platformData: PlatformData,
  ): Promise<HongguoEpisode[]> {
    const meta = platformData.hongguo;
    if (!meta) return Promise.resolve([]);
    const cached = episodeCache.get(platformData);
    if (cached) return cached;
    const pending = fetchSeries(meta.seriesId)
      .then((series) => series.episodes)
      .catch((error: unknown) => {
        episodeCache.delete(platformData);
        throw error;
      });
    episodeCache.set(platformData, pending);
    return pending;
  }

  /** 多集：插件自有选集面板（点选顺序 = 播放顺序）。 */
  private static selectEpisodes(
    platformData: PlatformData,
    episodes: HongguoEpisode[],
  ) {
    openEpisodePicker({
      unit: "集",
      load: async () =>
        episodes
          .filter((episode) => episode.playable)
          .map((episode) => ({
            id: episode.id,
            title: episode.title,
            duration: episode.duration,
          })),
      onConfirm: (chosen) => {
        const picked = chosen
          .map((entry) => episodes.find((episode) => episode.id === entry.id))
          .filter((episode): episode is HongguoEpisode => Boolean(episode));
        if (!picked.length) return;
        if (picked.length === 1) {
          void HongguoPlatform.guardedPlay(platformData, picked[0]).catch(
            (error) => Announce.showBatchItemError(error, picked[0].title),
          );
          return;
        }
        void Announce.runBatchAnnounce(
          platformData.title,
          picked.length,
          async () => {
            for (const episode of picked) {
              try {
                await HongguoPlatform.guardedPlay(platformData, episode);
              } catch (error) {
                Announce.showBatchItemError(error, episode.title);
              }
              // 呼吸时间，防止 Socket 拥塞
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
          },
        );
      },
    });
  }

  /** 选集面板里的单集点播：守卫到「报文发出」为止。 */
  private static guardedPlay(
    platformData: PlatformData,
    episode: HongguoEpisode,
  ) {
    return guardedRequest(
      platformData,
      () => HongguoPlatform.playEpisode(platformData, episode),
      `hongguo:episode:${episode.id}`,
    );
  }

  /**
   * 单集点播：取直链 → 可播性判定 → 发卡片 + 报文。
   * 取链失败、DRM / 非 H.264 一律抛出，报文不发（由守卫与结果区提示）。
   */
  public static async playEpisode(
    platformData: PlatformData,
    episode: HongguoEpisode,
  ): Promise<void> {
    const playback = await fetchPlayback(episode.id);
    const stream = pickPlayableStream(playback);
    // 时长优先用接口返回，缺失时再探流
    let duration = playback.duration || episode.duration;
    if (!duration) {
      try {
        duration = await ParseMediaMetaData.getM3U8Duration(stream.url);
      } catch {
        duration = 0;
      }
    }
    const named: PlatformData = {
      ...platformData,
      author: `红果短剧 · ${episode.title}`,
    };
    const send = () =>
      HongguoPlatform.sendVideoMedia(named, stream.url, duration);
    await Announce.runSingleAnnounce(send);
  }

  /** 统一发送媒体指令（与多源剧集同一条路径）。 */
  private static async sendVideoMedia(
    platformData: PlatformData,
    url: string,
    duration: number,
  ) {
    const mediaData: MediaData = {
      type: "video",
      name: platformData.title,
      singer: platformData.author,
      cover: await platformData.coverImg,
      link: platformData.websiteUrl,
      url,
      duration,
      bitRate: 1080,
      color: this.baseHex,
      origin: "video",
    };
    const media = new Media();
    const socket = new Socket();
    Announce.sendMediaCard(socket, media.mediaCard(mediaData));
    socket.send(media.mediaEvent(mediaData));
    console.log(`[Hongguo VOD] Sent: ${platformData.title}`);
  }
}
