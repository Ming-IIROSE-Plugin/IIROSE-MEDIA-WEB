import { beforeEach, describe, expect, it, vi } from "vitest";

// 平台层：搜索映射、单集点播的可播性判定、多集走选集面板。
const api = vi.hoisted(() => ({
  searchSeries: vi.fn(),
  fetchSeries: vi.fn(),
  fetchPlayback: vi.fn(),
  pickPlayableStream: vi.fn(),
}));
const announce = vi.hoisted(() => ({
  runBatchAnnounce: vi.fn(),
  runSingleAnnounce: vi.fn(),
  showBatchItemError: vi.fn(),
  sendMediaCard: vi.fn(),
}));
const picker = vi.hoisted(() => ({ openEpisodePicker: vi.fn() }));
const socketSend = vi.hoisted(() => vi.fn());

vi.mock("../hongguo/api", () => api);
vi.mock("../iirose_func/Socket/Announce", () => ({ Announce: announce }));
vi.mock("./episodePickerPort", () => ({
  openEpisodePicker: picker.openEpisodePicker,
}));
vi.mock("../iirose_func/Socket", () => ({
  Socket: class {
    send(payload: string) {
      socketSend(payload);
    }
  },
}));
vi.mock("../iirose_func/Socket/Media", () => ({
  Media: class {
    mediaCard(media: MediaData) {
      return `card:${media.name}:${media.url}`;
    }
    mediaEvent(media: MediaData) {
      return `event:&1:${media.url}`;
    }
  },
}));

import { HongguoPlatform } from "./HongguoPlatform";

/** 每张卡都是新对象：平台层按对象身份缓存集列表（生产里每张卡天然唯一）。 */
const makeCard = (): PlatformData =>
  ({
    title: "全球死考：刚下刑场你让我去考试一季",
    author: "红果短剧 · 全 785 集",
    coverImg: "https://p3-reading-sign.fqnovelpic.com/cover.jpg",
    websiteUrl:
      "https://hongguoduanju.com/detail?series_id=7697459724635098174",
    duration: 47,
    hongguo: { seriesId: "7697459724635098174", episodeCount: 785 },
  }) as unknown as PlatformData;

const card = makeCard();

const episode = (id: string, number: number, title = `第${number}集`) => ({
  id,
  number,
  title,
  duration: 88,
  playable: true,
});

const playback = (overrides: Partial<HongguoPlaybackLike> = {}) => ({
  episodeId: "1",
  duration: 88,
  expiresAt: 0,
  mediaType: "video",
  streams: [],
  ...overrides,
});
interface HongguoPlaybackLike {
  episodeId: string;
  duration: number;
  expiresAt: number;
  mediaType: string;
  streams: unknown[];
}

/** `runSingleAnnounce` 收到的发送动作（没有包窗口时也照常执行）。 */
const runAnnounced = async () => {
  const loop = announce.runSingleAnnounce.mock.lastCall?.[0] as
    (() => Promise<void> | void) | undefined;
  await loop?.();
};

beforeEach(() => {
  vi.clearAllMocks();
  announce.runSingleAnnounce.mockImplementation(
    async (loop: () => Promise<void> | void) => {
      await loop();
    },
  );
});

describe("搜索映射", () => {
  it("剧名/封面/全 N 集/折算单集时长，页码换算成 offset", async () => {
    api.searchSeries.mockResolvedValue({
      items: [
        {
          seriesId: "7697459724635098174",
          title: "全球死考：刚下刑场你让我去考试一季",
          cover: "https://p3-reading-sign.fqnovelpic.com/cover.jpg",
          episodeCount: 785,
          duration: 47,
        },
      ],
      hasMore: true,
      nextOffset: 6,
    });
    const result = await HongguoPlatform.searchSeriesBasicsData(
      "全球死考",
      2,
      20,
    );

    expect(api.searchSeries).toHaveBeenCalledWith("全球死考", {
      count: 20,
      offset: 20,
    });
    expect(result.platformData).toHaveLength(1);
    expect(result.platformData[0]).toMatchObject({
      title: "全球死考：刚下刑场你让我去考试一季",
      author: "红果短剧 · 全 785 集",
      duration: 47,
      hongguo: { seriesId: "7697459724635098174", episodeCount: 785 },
    });
    expect(result.platformData[0].coverImg).toContain("https://");
    // 有下一页就报 page+1
    expect(result.totalPage).toBe(3);
    expect(result.allPlatformData).toEqual(result.platformData);
  });

  it("没有更多时总页数停在当前页；空结果给空数组", async () => {
    api.searchSeries.mockResolvedValueOnce({
      items: [],
      hasMore: false,
      nextOffset: 0,
    });
    const empty = await HongguoPlatform.searchSeriesBasicsData("没有", 1, 10);
    expect(empty.platformData).toEqual([]);
    expect(empty.totalPage).toBe(1);
  });
});

describe("单集点播", () => {
  it("可播时发卡片与报文，时长优先用接口返回", async () => {
    api.fetchPlayback.mockResolvedValue(playback({ duration: 95 }));
    api.pickPlayableStream.mockReturnValue({ url: "https://cdn/a.mp4" });
    await HongguoPlatform.playEpisode(makeCard(), episode("v1", 1));

    expect(announce.sendMediaCard).toHaveBeenCalledOnce();
    expect(socketSend).toHaveBeenCalledWith("event:&1:https://cdn/a.mp4");
    const media = announce.sendMediaCard.mock.calls[0][1] as string;
    expect(media).toContain("全球死考");
    expect(media).toContain("https://cdn/a.mp4");
    expect(announce.runSingleAnnounce).toHaveBeenCalledOnce();
  });

  it("不可播（DRM / HEVC）时抛出且不发任何报文", async () => {
    api.fetchPlayback.mockResolvedValue(playback());
    api.pickPlayableStream.mockImplementation(() => {
      throw new Error(
        "该剧集是加密格式（DRM / CENC），宿站播放器无法播放，已取消点播",
      );
    });
    await expect(
      HongguoPlatform.playEpisode(card, episode("v1", 1)),
    ).rejects.toThrow(/加密格式/);
    expect(announce.sendMediaCard).not.toHaveBeenCalled();
    expect(socketSend).not.toHaveBeenCalled();
  });

  it("取链失败时不发报文", async () => {
    api.fetchPlayback.mockRejectedValue(
      new Error("红果取链请求失败（HTTP 504）"),
    );
    await expect(
      HongguoPlatform.playEpisode(card, episode("v1", 1)),
    ).rejects.toThrow(/504/);
    expect(announce.sendMediaCard).not.toHaveBeenCalled();
  });
});

describe("卡片点播入口", () => {
  it("多集：开选集面板，确认后按顺序逐集点播", async () => {
    api.fetchSeries.mockResolvedValue({
      seriesId: "7697459724635098174",
      title: card.title,
      cover: card.coverImg as string,
      episodeCount: 785,
      payType: 0,
      episodes: [episode("v1", 1), episode("v2", 2), episode("v3", 3)],
    });
    api.fetchPlayback.mockResolvedValue(playback());
    api.pickPlayableStream.mockReturnValue({ url: "https://cdn/a.mp4" });

    await HongguoPlatform.VOD(makeCard());

    expect(picker.openEpisodePicker).toHaveBeenCalledOnce();
    const options = picker.openEpisodePicker.mock.calls[0][0] as {
      load: () => Promise<unknown[]>;
      onConfirm: (entries: { id: string }[]) => void;
    };
    expect(await options.load()).toEqual([
      { id: "v1", title: "第1集", duration: 88 },
      { id: "v2", title: "第2集", duration: 88 },
      { id: "v3", title: "第3集", duration: 88 },
    ]);
    options.onConfirm([{ id: "v2" }, { id: "v1" }]);
    expect(announce.runBatchAnnounce).toHaveBeenCalledOnce();
    const loop = announce.runBatchAnnounce.mock
      .lastCall?.[2] as () => Promise<void>;
    await loop();
    expect(
      announce.runSingleAnnounce.mock.calls.map((call) => call[0]),
    ).toHaveLength(2);
  });

  it("单集：直接点播（结果区的守卫等它发出报文）", async () => {
    api.fetchSeries.mockResolvedValue({
      seriesId: "7697459724635098174",
      title: card.title,
      cover: card.coverImg as string,
      episodeCount: 1,
      payType: 0,
      episodes: [episode("v1", 1)],
    });
    api.fetchPlayback.mockResolvedValue(playback());
    api.pickPlayableStream.mockReturnValue({ url: "https://cdn/a.mp4" });

    await HongguoPlatform.VOD(makeCard());
    expect(picker.openEpisodePicker).not.toHaveBeenCalled();
    expect(announce.sendMediaCard).toHaveBeenCalledOnce();
    await runAnnounced();
  });

  it("没有分集时提示且不发报文", async () => {
    api.fetchSeries.mockResolvedValue({
      seriesId: "7697459724635098174",
      title: card.title,
      cover: card.coverImg as string,
      episodeCount: 0,
      payType: 0,
      episodes: [],
    });
    await HongguoPlatform.VOD(makeCard());
    expect(announce.sendMediaCard).not.toHaveBeenCalled();
  });
});
