import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NeteaseMusicAPI } from "../../Api/NeteaseAPI/NeteaseMusic";
import { Media } from "../../iirose_func/Socket/Media";
import { Socket } from "../../iirose_func/Socket";
import { clearLrcLibCache } from "./lrclib";
import { sendSongs } from "./playback";

const makeSong = (overrides: Partial<SongDetailSong> = {}): SongDetailSong =>
  ({
    id: 3416055964,
    name: "Melanchoholic",
    fee: 0,
    duration: 368569,
    artists: [{ name: "Kalandra" }],
    album: { name: "The Other Side", picUrl: "https://example.com/cover.jpg" },
    ...overrides,
  }) as unknown as SongDetailSong;

describe("sendSongs 歌词解析与兜底集成", () => {
  let getDetailSpy: ReturnType<typeof vi.spyOn>;
  let getLyricSpy: ReturnType<typeof vi.spyOn>;
  let mediaEventSpy: ReturnType<typeof vi.spyOn>;
  let mediaCardSpy: ReturnType<typeof vi.spyOn>;
  let socketSendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    clearLrcLibCache();
    getDetailSpy = vi.spyOn(NeteaseMusicAPI, "getNeteaseSongDetail");
    getLyricSpy = vi.spyOn(NeteaseMusicAPI, "getLyric");
    mediaEventSpy = vi.spyOn(Media.prototype, "mediaEvent").mockReturnValue("EVENT");
    mediaCardSpy = vi.spyOn(Media.prototype, "mediaCard").mockReturnValue("CARD");
    socketSendSpy = vi.spyOn(Socket.prototype, "send").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("网易云纯文本歌词且 LRCLIB 无匹配时，降级按歌曲时长估算时间轴发出", async () => {
    getDetailSpy.mockResolvedValue([makeSong()]);
    getLyricSpy.mockResolvedValue({
      code: 200,
      sgc: true,
      sfy: true,
      qfy: true,
      lrc: {
        version: 1,
        lyric: "作词 : Kalandra\nI long to be free from my body\nEach night I fall asleep",
      },
      tlyric: { version: 0, lyric: "" },
    } as unknown as Lyric);

    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => [] }));
    vi.stubGlobal("fetch", fetchMock);

    await sendSongs([3416055964], undefined, { cardless: true }, "ff0000");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentMedia = mediaEventSpy.mock.lastCall?.[0] as MediaData;
    expect(sentMedia.lyrics).toContain("[00:00.000] 作词 : Kalandra");
    expect(sentMedia.lyrics).toContain("I long to be free from my body");
    expect(sentMedia.lyrics).toContain("Each night I fall asleep");
    expect(sentMedia.lyrics).toMatch(/\[\d{2,}:\d{2}\.\d{3}\] I long to be free/);
  });

  it("网易云纯文本歌词且 LRCLIB 命中同步歌词时，优先使用 LRCLIB 时间轴", async () => {
    getDetailSpy.mockResolvedValue([
      makeSong({
        id: 1001,
        name: "Hello",
        duration: 295500,
        artists: [{ name: "Adele" } as MusicDetailArtists],
        album: { name: "25", picUrl: "https://example.com/a.jpg" } as MusicDetailAlbum,
      }),
    ]);
    getLyricSpy.mockResolvedValue({
      code: 200,
      sgc: true,
      sfy: true,
      qfy: true,
      lrc: { version: 1, lyric: "Hello, it's me\nI was wondering" },
      tlyric: { version: 0, lyric: "" },
    } as unknown as Lyric);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => [
          {
            trackName: "Hello",
            artistName: "Adele",
            albumName: "25",
            duration: 296,
            instrumental: false,
            syncedLyrics: "[00:06.04]Hello, it's me\n[00:11.70]I was wondering",
          },
        ],
      })),
    );

    await sendSongs([1001], undefined, { cardless: true }, "ff0000");

    const sentMedia = mediaEventSpy.mock.lastCall?.[0] as MediaData;
    expect(sentMedia.lyrics).toBe(
      "[00:06.040] Hello, it's me\n[00:11.700] I was wondering",
    );
  });

  it("网易云已有带时间戳歌词时，不请求 LRCLIB，且即使缺 tlyric 字段也会规范化无小数时间戳", async () => {
    getDetailSpy.mockResolvedValue([makeSong({ id: 2002 })]);
    getLyricSpy.mockResolvedValue({
      code: 200,
      sgc: false,
      sfy: false,
      qfy: false,
      lrc: { version: 1, lyric: "[00:05] 缺小数的一行\n[00:10.5] 1位小数" },
      tlyric: null,
    } as unknown as Lyric);

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await sendSongs([2002], undefined, { cardless: true }, "ff0000");

    expect(fetchMock).not.toHaveBeenCalled();
    const sentMedia = mediaEventSpy.mock.lastCall?.[0] as MediaData;
    expect(sentMedia.lyrics).toBe(
      "[00:05.000] 缺小数的一行\n[00:10.500] 1位小数",
    );
  });

  it("lyricOption 为 off 时不请求任何歌词接口，发送空字符串", async () => {
    localStorage.setItem(
      "neteaseSetting",
      JSON.stringify({ quality: "lossless", api: "default", lyricOption: "off" }),
    );
    getDetailSpy.mockResolvedValue([makeSong({ id: 3003 })]);

    await sendSongs([3003], undefined, { cardless: true }, "ff0000");

    expect(getLyricSpy).not.toHaveBeenCalled();
    const sentMedia = mediaEventSpy.mock.lastCall?.[0] as MediaData;
    expect(sentMedia.lyrics).toBe("");
    expect(socketSendSpy).toHaveBeenCalledTimes(1);
    expect(socketSendSpy).toHaveBeenCalledWith("EVENT");
  });

  it("网易云返回 [00:00.00]暂无歌词 占位时尝试 LRCLIB 兜底；纯音乐占位不查 LRCLIB 且不发占位词", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          trackName: "Melanchoholic",
          artistName: "Kalandra",
          albumName: "The Other Side",
          duration: 368,
          instrumental: false,
          syncedLyrics: "[00:08.00]I long to be free",
        },
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    getDetailSpy.mockResolvedValue([makeSong({ id: 4001 })]);
    getLyricSpy.mockResolvedValue({
      code: 200,
      sgc: false,
      sfy: false,
      qfy: false,
      lrc: { version: 1, lyric: "[00:00.00]暂无歌词" },
      tlyric: null,
    } as unknown as Lyric);

    await sendSongs([4001], undefined, { cardless: true }, "ff0000");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((mediaEventSpy.mock.lastCall?.[0] as MediaData).lyrics).toBe(
      "[00:08.000] I long to be free",
    );

    // 纯音乐不触发 LRCLIB，且不发「纯音乐，请欣赏」占位词
    fetchMock.mockClear();
    clearLrcLibCache();
    getDetailSpy.mockResolvedValue([makeSong({ id: 4002 })]);
    getLyricSpy.mockResolvedValue({
      code: 200,
      sgc: false,
      sfy: false,
      qfy: false,
      lrc: { version: 1, lyric: "[00:00.00]纯音乐，请欣赏" },
      tlyric: null,
    } as unknown as Lyric);

    await sendSongs([4002], undefined, { cardless: true }, "ff0000");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((mediaEventSpy.mock.lastCall?.[0] as MediaData).lyrics).toBe("");
    expect(mediaCardSpy).toHaveBeenCalled();
  });
});
