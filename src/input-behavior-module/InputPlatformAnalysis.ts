import { playBilibiliLink } from "../platforms/bilibiliLink";
import { NetEasePlatform } from "../platforms/NetEasePlatform";
import { probeContainerMetadata } from "../tools/containerMetadata";
import {
  DIRECT_MEDIA_CARD_COLORS,
  DIRECT_MEDIA_DEFAULT_COVERS,
  resolveDirectMediaCoverKind,
} from "../tools/directMediaCovers";
import {
  type DirectMediaContainerTags,
  resolveDirectMediaMetadata,
} from "../tools/directMediaMetadata";
import {
  DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
  extractDirectMediaCardPreview,
  inferPreviewFormat,
  isAudioEmbeddedCoverFormat,
  supportsWebpCanvasExport,
} from "../tools/directMediaPreview";
import {
  DEFAULT_MEDIA_PROBE_TIMEOUT_MS,
  MAX_DIRECT_MEDIA_DURATION,
} from "../tools/parseMediaMetaData";
import {
  type DirectMediaBlock,
  type DirectMediaProbeResult,
  type ExtractedUrlInfo,
  UrlExtractor,
} from "../tools/UrlExtractor";
import { ShowMessage } from "../iirose_func/ShowMessage";
import { Announce } from "../iirose_func/Socket/Announce";
import { Media } from "../iirose_func/Socket/Media";
import { Socket } from "../iirose_func/Socket";
import { isPanelOpen } from "../listener/panelPresence";
import { PluginSettings } from "../settings/pluginSettings/PluginSettings";

export interface DirectMediaAssemblyInput {
  extracted: ExtractedUrlInfo;
  resolvedUrl: string;
  probeResult: DirectMediaProbeResult;
  /** Entry 4 二进制容器标签覆写位（高于 M3U8 与响应头，低于用户输入） */
  containerTags?: DirectMediaContainerTags;
  /**
   * 显式封面覆写，必须是稳定的 https:// 地址：它同时进卡片 `m` 和 `&1` 的 `c`，
   * data:/blob: 会让侧栏头像与歌单破图。未传或空白时按视频 / 音频 / 直播取三态默认封面。
   * Entry 7 只进聊天卡片的预览图不走这个字段。
   */
  cover?: string;
  /**
   * Entry 7 聊天卡片专用预览图（≤ 10 KiB WebP DataURL）：
   * 仅透传给 `MediaData.cardCover`（只进 `Media.mediaCard`），绝不影响 `MediaData.cover`。
   */
  cardCover?: string;
}

/**
 * 直链时长可信：有限、> 0、≤ 24 小时（直播的 6 小时在内）。损坏或恶意的文件能报出天文数字，
 * 原样写进 `&1` 的 `d` 就会按这个时长点播。探测时长与容器时长用同一个口径。
 */
function isTrustedDirectMediaDuration(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_DIRECT_MEDIA_DURATION
  );
}

/** 优先取可信的探测时长，其次取可信的容器时长；两者都不可信返回 `undefined` */
function resolveTrustedDuration(
  probeDuration: unknown,
  containerDuration: unknown,
): number | undefined {
  if (isTrustedDirectMediaDuration(probeDuration)) return probeDuration;
  if (isTrustedDirectMediaDuration(containerDuration)) {
    return containerDuration;
  }
  return undefined;
}

/**
 * 直链在发送前被拦下时给点播者的提示（Entry 9，14.2 扩两类）。五类文案只在这里产出；
 * 失效提示带实际拿到的状态码、不支持格式带格式标识（括号均为全角），是维护者定的例外。
 */
export function directMediaBlockedMessage(block: DirectMediaBlock): string {
  if (block.reason === "gone") {
    return `直链已失效（${block.status}）`;
  }
  if (block.reason === "unsupported") {
    return block.format
      ? `房间暂不支持播放该格式（${block.format}）`
      : "房间暂不支持播放该媒体格式";
  }
  if (block.reason === "invalid") {
    return "直链内容异常，房间里播不了";
  }
  if (block.reason === "unreadable") {
    return "直链读取失败，房间里播不了";
  }
  return "源站未开放跨域，房间里播不了";
}

export class InputPlatformAnalysis {
  /**
   * 直链媒体数据统一组装入口：接入文本元数据、容器标签、三态默认封面与卡片颜色，
   * 另收显式 https 封面覆写（`cover`）与卡片专用预览图（`cardCover`）。
   * playbackUrl 进 url（可能带 #ext=.xxx），link 保留原始 URL。
   */
  public static buildDirectMediaData({
    extracted,
    resolvedUrl,
    probeResult,
    containerTags,
    cover,
    cardCover,
  }: DirectMediaAssemblyInput): MediaData {
    const type = probeResult.type || "music";
    const metadata = resolveDirectMediaMetadata({
      url: resolvedUrl,
      titleHint: extracted.titleHint,
      type,
      format: probeResult.format,
      isLive: probeResult.isLive,
      contentDisposition: probeResult.contentDisposition,
      m3u8Text: probeResult.m3u8Text,
      containerTags,
    });
    // 封面与卡片颜色是同一套美术，按同一个 kind 取值（isLive 优先于 type）
    const kind = resolveDirectMediaCoverKind({
      type,
      isLive: probeResult.isLive,
    });
    const resolvedCover = cover?.trim() || DIRECT_MEDIA_DEFAULT_COVERS[kind];
    // 探测时长不可信时改用容器时长；两个都不可信按「未知」发 0，不截到上限
    const rawDuration = resolveTrustedDuration(
      probeResult.duration,
      containerTags?.duration,
    );
    const duration =
      rawDuration !== undefined ? Math.max(1, Math.round(rawDuration)) : 0;

    const resolvedCardCover = cardCover?.trim() || undefined;

    return {
      type,
      name: metadata.title,
      singer: metadata.singer,
      cover: resolvedCover,
      ...(resolvedCardCover ? { cardCover: resolvedCardCover } : {}),
      link: resolvedUrl,
      url: probeResult.playbackUrl || resolvedUrl,
      duration,
      bitRate: metadata.bitRate,
      color: DIRECT_MEDIA_CARD_COLORS[kind],
      origin: type === "video" ? "video" : null,
    };
  }

  /**
   * 输入框 @ 指令解析与分发主入口
   */
  public static async Analysis(
    e: string,
    originalMethod: Function,
    t?: any,
    changeSearchKeyword?: (keyword: string | null) => void,
    ShowOrHideIMC?: () => Promise<void>,
  ): Promise<any> {
    try {
      // 1. 尝试从输入文本中提取 URL
      const extracted = UrlExtractor.extract(e);

      // 2. 若未提取到任何 URL，判定为纯文本 @ 搜索指令
      if (!extracted) {
        const keyword = e.slice(1).trim();
        if (keyword) {
          // 窗口开着时聊天框也能发 `@`：切换函数会把它关掉，只搜索不切换
          if (ShowOrHideIMC && !isPanelOpen()) {
            await ShowOrHideIMC();
          }
          if (changeSearchKeyword) {
            changeSearchKeyword(keyword);
          }
        }
        return;
      }

      // 3. 仅短链域名（163cn.tv, b23.tv）追踪重定向；普通直链直接跳过，严禁全量 GET
      const resolvedUrl = UrlExtractor.isShortLinkUrl(extracted.url)
        ? await UrlExtractor.resolveShortUrl(extracted.url)
        : extracted.url;

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(resolvedUrl);
      } catch {
        return originalMethod(e, t);
      }

      const hostname = parsedUrl.hostname.toLowerCase();

      // 4. 网易云音乐平台链接处理
      if (
        hostname === "music.163.com" ||
        hostname === "y.music.163.com" ||
        hostname.endsWith(".163.com") ||
        hostname === "163cn.tv"
      ) {
        const neteaseResult = this.parseNetEaseUrl(parsedUrl);
        if (neteaseResult) {
          const { type, id } = neteaseResult;
          const platformData = await NetEasePlatform.getNeteasePlatformData(
            [id],
            type,
          );
          if (platformData && platformData[0]) {
            const data = platformData[0];
            if (type === "song") {
              NetEasePlatform.MOD(data);
            } else if (type === "playlist") {
              NetEasePlatform.MLOD(data);
            } else if (type === "album") {
              NetEasePlatform.AOD(data);
            } else if (type === "mv") {
              NetEasePlatform.MVOD(data);
            }
          }
          return;
        }
      }

      // 5. 哔哩哔哩平台链接处理（取详情、`?p=` 分 P 直达在 platforms/bilibiliLink 共用）
      if (hostname.includes("bilibili.com") || hostname === "b23.tv") {
        if (await playBilibiliLink(resolvedUrl)) return;
      }

      // 6. 直链媒体探测与处理（支持扩展名及无扩展名探测，统一 8 秒共享预算）
      const probeDeadline = Date.now() + DEFAULT_MEDIA_PROBE_TIMEOUT_MS;
      const probeResult = await UrlExtractor.probeDirectMedia(
        resolvedUrl,
        DEFAULT_MEDIA_PROBE_TIMEOUT_MS,
      );

      if (probeResult.timedOut) {
        ShowMessage.show("直链媒体探测超时，请检查链接有效性");
        return;
      }

      // 房间里播不了（没开跨域、直连确认已失效、读不到、内容非法、明确不支持的格式）：不发卡片和 &1，
      // 也不交还宿站（原文不进聊天），只提示点播者；每次 @ 都提示，不去重
      if (probeResult.blocked) {
        ShowMessage.show(directMediaBlockedMessage(probeResult.blocked));
        return;
      }

      if (probeResult.isMedia) {
        const announceMode = PluginSettings.getPluginSetting()?.announceMode;
        const wantCardPreview =
          announceMode !== "silent" && supportsWebpCanvasExport();
        const previewFormat = inferPreviewFormat(
          resolvedUrl,
          probeResult.format,
        );
        const includeEmbeddedCover =
          wantCardPreview && isAudioEmbeddedCoverFormat(previewFormat);

        let containerTags: DirectMediaContainerTags | undefined;
        // 容器头读拿到的第一个 404 / 410；续读、尾读的不算（可能打到跳转后的一次性地址）
        const headGone: { status?: 404 | 410 } = {};
        const remainingMs = probeDeadline - Date.now();
        if (!probeResult.isLive && remainingMs > 0) {
          try {
            containerTags = await probeContainerMetadata(resolvedUrl, {
              format: probeResult.format,
              contentType: probeResult.contentType,
              contentLength: probeResult.contentLength,
              isLive: probeResult.isLive,
              timeoutMs: remainingMs,
              includeCover: includeEmbeddedCover,
              onGone: (status) => {
                if (headGone.status === undefined) headGone.status = status;
              },
            });
          } catch {
            containerTags = undefined;
          }
        }

        // 只对带扩展名的直链判失效：无扩展名直链在这一步读到 404 / 410 不拦，照旧发出
        if (
          headGone.status !== undefined &&
          (UrlExtractor.isAudioExtension(resolvedUrl) ||
            UrlExtractor.isVideoExtension(resolvedUrl))
        ) {
          ShowMessage.show(
            directMediaBlockedMessage({
              reason: "gone",
              status: headGone.status,
            }),
          );
          return;
        }

        // Entry 7：聊天卡片真预览图提取放在 runSingleAnnounce 之外，
        // 避免等待期间放行并行「批量总结」批次的逐条卡片
        let cardCover: string | undefined;
        if (wantCardPreview) {
          const previewBudgetMs = Math.min(
            DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
            probeDeadline - Date.now(),
          );
          if (previewBudgetMs > 0) {
            try {
              const previewDuration = resolveTrustedDuration(
                probeResult.duration,
                containerTags?.duration,
              );
              cardCover = await extractDirectMediaCardPreview({
                url: resolvedUrl,
                type: probeResult.type || "music",
                format: previewFormat,
                isLive: probeResult.isLive,
                duration: previewDuration,
                embeddedCover: containerTags?.cover,
                timeoutMs: previewBudgetMs,
              });
            } catch {
              cardCover = undefined;
            }
          }
        }

        const mediaData = this.buildDirectMediaData({
          extracted,
          resolvedUrl,
          probeResult,
          containerTags,
          cardCover,
        });

        const media = new Media();
        const socket = new Socket();
        // 手动单曲点播：包单曲窗口，卡片不被并行批量抑制吞掉
        await Announce.runSingleAnnounce(async () => {
          Announce.sendMediaCard(socket, media.mediaCard(mediaData));
          socket.send(media.mediaEvent(mediaData));
        });
        return;
      }

      // 7. 非媒体链接或探测失败：透传放行至宿站原生逻辑
      return originalMethod(e, t);
    } catch (error) {
      console.error("[InputPlatformAnalysis Error]:", error);
      // 异常兜底放行
      return originalMethod(e, t);
    }
  }

  /**
   * 从网易云 URL 解析资源类型 (song / playlist / album / mv) 与 ID
   */
  private static parseNetEaseUrl(
    url: URL,
  ): { type: "song" | "playlist" | "album" | "mv"; id: number } | null {
    const hash = url.hash;
    const pathname = url.pathname;
    const searchParams = url.searchParams;

    let type: "song" | "playlist" | "album" | "mv" | null = null;
    let idStr: string | null = null;

    // 1. 优先解析 Hash 路由 (如 #/song?id=22770026 或 #/my/m/music/playlist?id=...)
    if (hash) {
      const [hashPath, hashQuery] = hash.split("?");
      if (hashPath.includes("song")) type = "song";
      else if (hashPath.includes("playlist") || hashPath.includes("toplist"))
        type = "playlist";
      else if (hashPath.includes("album")) type = "album";
      else if (hashPath.includes("mv")) type = "mv";

      if (hashQuery) {
        const params = new URLSearchParams(hashQuery);
        idStr = params.get("id");
      } else {
        const pathMatch = hashPath.match(/\/(song|playlist|album|mv)\/(\d+)/i);
        if (pathMatch) {
          type = pathMatch[1].toLowerCase() as any;
          idStr = pathMatch[2];
        }
      }
    }

    // 2. 解析 Query 参数与 Path (如 /song?id=22770026 或 /m/playlist?id=8735850242)
    if (!idStr) {
      if (pathname.includes("/song")) type = "song";
      else if (pathname.includes("/playlist") || pathname.includes("/toplist"))
        type = "playlist";
      else if (pathname.includes("/album")) type = "album";
      else if (pathname.includes("/mv")) type = "mv";

      idStr = searchParams.get("id");

      // 3. 解析路径内嵌 ID (如 /album/251795697)
      if (!idStr) {
        const pathNumMatch = pathname.match(
          /\/(song|playlist|album|mv)\/(\d+)/i,
        );
        if (pathNumMatch) {
          type = pathNumMatch[1].toLowerCase() as any;
          idStr = pathNumMatch[2];
        }
      }
    }

    if (type && idStr) {
      const id = parseInt(idStr, 10);
      if (!isNaN(id) && id > 0) {
        return { type, id };
      }
    }

    return null;
  }
}
