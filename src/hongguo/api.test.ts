import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HONGGUO_SEARCH_PATH,
  HONGGUO_SERIES_PATH,
  DeviceRejectedError,
  devicePairs,
  fetchPlayback,
  fetchSeries,
  parsePlayback,
  parseSearchPage,
  parseSeries,
  pickPlayableStream,
  playbackBodyJson,
  playbackPairs,
  searchPairs,
  searchSeries,
  type HongguoPlayback,
} from "./api";
import {
  HONGGUO_DEFAULT_DEVICE,
  HONGGUO_DEVICE_KEY,
  HONGGUO_VERSION_NAME,
  saveHongguoDevice,
  type HongguoDevice,
} from "./device";
import { signHeaders, signHeadersPlaybackV5 } from "./sign";

import searchRaw from "./testdata/search.json?raw";
import seriesRaw from "./testdata/series.json?raw";
import playbackRaw from "./testdata/playback.json?raw";

const device = (overrides: Partial<HongguoDevice> = {}): HongguoDevice => ({
  cdid: "11111111-2222-4333-8444-555555555555",
  openudid: "0123456789abcdef",
  clientudid: "66666666-7777-4888-8999-aaaaaaaaaaaa",
  oaid: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
  reqId: "12345678-1234-4234-8234-123456789abc",
  createdAt: 1796400000000,
  device: HONGGUO_DEFAULT_DEVICE,
  deviceId: "507292573794544",
  installId: "507292573798640",
  ttreq: "1$515d",
  storeRegion: "sg",
  storeRegionSrc: "did",
  ...overrides,
});

const SEARCH_FIXTURE = JSON.parse(searchRaw) as {
  search_tabs: unknown[];
};
const SERIES_FIXTURE = seriesRaw;
const PLAYBACK_FIXTURE = playbackRaw;

describe("查询串顺序（签名输入）", () => {
  it("搜索：设备参数在前，业务参数按参考实现的顺序", () => {
    const pairs = searchPairs(device(), "全球死考", 20, 0);
    expect(pairs[0]).toEqual(["iid", "507292573798640"]);
    expect(pairs[1]).toEqual(["device_id", "507292573794544"]);
    expect(pairs.map(([key]) => key)).toEqual([
      "iid",
      "device_id",
      "ac",
      "channel",
      "aid",
      "app_name",
      "cdid",
      "version_code",
      "version_name",
      "device_platform",
      "os",
      "ssmix",
      "device_type",
      "device_brand",
      "language",
      "os_api",
      "os_version",
      "manifest_version_code",
      "resolution",
      "dpi",
      "update_version_code",
      "host_abi",
      "dragon_device_type",
      "pv_player",
      "compliance_status",
      "need_personal_recommend",
      "player_so_load",
      "is_android_pad_screen",
      "openudid",
      "query",
      "tab_type",
      "count",
      "offset",
      "use_correct",
      "bookshelf_search_plan",
      "search_source",
      "tab_name",
      "bookstore_tab",
      "user_is_login",
    ]);
    expect(pairs.slice(-10)).toEqual([
      ["query", "全球死考"],
      ["tab_type", "11"],
      ["count", "20"],
      ["offset", "0"],
      ["use_correct", "true"],
      ["bookshelf_search_plan", "4"],
      ["search_source", "1"],
      ["tab_name", "feed"],
      ["bookstore_tab", "16"],
      ["user_is_login", "0"],
    ]);
  });

  it("播放：_rticket 留在原位（由签名器填值），设备 id 在末尾", () => {
    const pairs = playbackPairs(device());
    expect(pairs[3]).toEqual(["_rticket", ""]);
    expect(pairs.slice(-2)).toEqual([
      ["iid", "507292573798640"],
      ["device_id", "507292573794544"],
    ]);
    expect(devicePairs(device())).toHaveLength(29);
  });

  it("播放体：字段与参考实现一致，episodeId 落在 mixed_video_id_map 的 1004 组", () => {
    const json = playbackBodyJson("7697465535398677529");
    expect(JSON.parse(json)).toEqual({
      biz_param: {
        detail_page_version: 0,
        device_level: 1,
        disable_digg_stat: false,
        disable_video_relate_book: false,
        need_all_video_definition: true,
        need_mp4_align: false,
        use_os_player: false,
        use_server_dns: false,
        video_platform: 1024,
      },
      mixed_video_id_map: { "1004": ["7697465535398677529"] },
      dr_scene: "player",
    });
  });
});

describe("搜索响应", () => {
  it("只取 tab_type=11 的剧集卡：剧名/封面/总集数/折算单集时长", () => {
    const page = parseSearchPage(searchRaw);
    expect(page.hasMore).toBe(true);
    expect(page.nextOffset).toBe(6);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      seriesId: "7697459724635098174",
      title: "全球死考：刚下刑场你让我去考试一季",
      episodeCount: 785,
      duration: 47,
    });
    expect(page.items[0].cover).toContain("https://");
    void SEARCH_FIXTURE;
  });

  it("没有 11 号 tab 时给空页；业务码非 0 报错；设备被拒抛可重试错误", () => {
    expect(parseSearchPage(JSON.stringify({ search_tabs: [] }))).toEqual({
      items: [],
      hasMore: false,
      nextOffset: 0,
    });
    expect(() =>
      parseSearchPage(JSON.stringify({ code: 101001, message: "合集已下架" })),
    ).toThrow(/101001/);
    expect(() =>
      parseSearchPage(
        JSON.stringify({ BaseResp: { StatusCode: 263175 }, code: 0 }),
      ),
    ).toThrow(DeviceRejectedError);
    expect(() => parseSearchPage("")).toThrow(/空响应/);
  });
});

describe("剧集详情", () => {
  it("详情把简介抄进每集标题时用「第N集」，并按 vid_index 修正集号", () => {
    const series = parseSeries(SERIES_FIXTURE);
    expect(series).toMatchObject({
      seriesId: "7697459724635098174",
      title: "全球死考：刚下刑场你让我去考试一季",
      episodeCount: 785,
      payType: 0,
    });
    expect(series.episodes.map((episode) => episode.title)).toEqual([
      "第1集",
      "第2集",
      "第3集",
    ]);
    expect(series.episodes.map((episode) => episode.number)).toEqual([1, 2, 3]);
    expect(series.episodes[0]).toMatchObject({
      id: "7697465535398677529",
      duration: 88,
      playable: true,
    });
  });
});

describe("取链响应", () => {
  const playback = () => parsePlayback(PLAYBACK_FIXTURE, "7697465535398677529");

  it("读 V5 模型：时长、失效时间、每条表示的编码与 DRM 标记", () => {
    const result = playback();
    expect(result.duration).toBe(88);
    expect(result.expiresAt).toBeGreaterThan(0);
    expect(result.mediaType).toBe("video");
    expect(result.streams).toHaveLength(2);
    expect(result.streams[0]).toMatchObject({
      codec: "bytevc1",
      definition: "360p",
      height: 360,
      protected: true,
    });
    expect(result.streams[0].url).toMatch(/^https:\/\//);
  });

  it("DRM / HEVC 一律判为不可播，报文不发", () => {
    expect(() => pickPlayableStream(playback())).toThrow(/加密/);
  });

  it("H.264 明文直链选最高分辨率", () => {
    const model: HongguoPlayback = {
      episodeId: "1",
      duration: 30,
      expiresAt: 0,
      mediaType: "video",
      streams: [
        {
          url: "https://cdn/a.mp4",
          backupUrl: "",
          codec: "h264",
          definition: "360p",
          height: 360,
          protected: false,
        },
        {
          url: "https://cdn/b.mp4",
          backupUrl: "",
          codec: "",
          definition: "1080p",
          height: 1080,
          protected: false,
        },
        {
          url: "https://cdn/c.mp4",
          backupUrl: "",
          codec: "h264",
          definition: "720p",
          height: 720,
          protected: true,
        },
      ],
    };
    expect(pickPlayableStream(model).url).toBe("https://cdn/b.mp4");
  });

  it("非 http(s) 的编码直链判为不可播", () => {
    const model: HongguoPlayback = {
      episodeId: "1",
      duration: 30,
      expiresAt: 0,
      mediaType: "video",
      streams: [
        {
          url: "wABCDEF",
          backupUrl: "",
          codec: "h264",
          definition: "720p",
          height: 720,
          protected: false,
        },
      ],
    };
    expect(() => pickPlayableStream(model)).toThrow(/编码过的地址/);
  });

  it("缺模型 / 缺 data 报错", () => {
    expect(() =>
      parsePlayback(JSON.stringify({ code: 0, data: {} }), "1"),
    ).toThrow(/缺少该集的视频模型/);
    expect(() => parsePlayback(JSON.stringify({ code: 0 }), "1")).toThrow(
      /缺少 data/,
    );
  });
});

describe("出网：经代理的请求形状", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    localStorage.clear();
    saveHongguoDevice(device());
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.removeItem(HONGGUO_DEVICE_KEY);
  });

  const responseOf = (text: string) =>
    new Response(text, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  it("搜索：查询串原样带进 url 参数，签名头齐全", async () => {
    fetchMock.mockResolvedValue(responseOf(searchRaw));
    const page = await searchSeries("全球死考", { count: 20 });
    expect(page.items).toHaveLength(1);

    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const target = new URL(
      decodeURIComponent(calledUrl.split("?url=")[1].split("&")[0]),
    );
    expect(target.pathname).toBe(HONGGUO_SEARCH_PATH);
    expect(target.searchParams.get("query")).toBe("全球死考");
    expect(target.searchParams.get("tab_type")).toBe("11");
    expect(target.searchParams.get("_rticket") ?? "").not.toBe("");
    expect(target.searchParams.get("device_id")).toBe("507292573794544");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-gorgon"]).toMatch(/^8404/);
    expect(headers["x-helios"]).toBeTruthy();
    expect(headers["x-medusa"]).toBeTruthy();
    expect(headers["user-agent"]).toContain("com.phoenix.read/73932");
    expect(headers["cookie"]).toContain("ttreq=1$515d");
    expect(headers["x-reading-request"]).toMatch(/^[0-9]+-[0-9]+$/);

    // 签名器对同一组参数给出的查询串应和实际发出的一致（_rticket 除外）
    const pairs = searchPairs(device(), "全球死考", 20, 0);
    const signed = signHeaders({
      method: "GET",
      path: HONGGUO_SEARCH_PATH,
      pairs,
      nowMillis: Date.now(),
      deviceId: device().deviceId,
      versionName: HONGGUO_VERSION_NAME,
    });
    expect(target.search).toBe(`?${signed.query}`);
  });

  it("剧集详情：JSON 体原样发送，x-ss-stub 是它的 MD5", async () => {
    fetchMock.mockResolvedValue(responseOf(SERIES_FIXTURE));
    await fetchSeries("7697459724635098174");
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const target = decodeURIComponent(
      calledUrl.split("?url=")[1].split("&")[0],
    );
    expect(target).toContain(`${HONGGUO_SERIES_PATH}?`);
    expect(String(init.body)).toContain('"series_id":"7697459724635098174"');
    const headers = init.headers as Record<string, string>;
    expect(headers["x-ss-stub"]).toMatch(/^[0-9A-F]{32}$/);
  });

  it("取链：明文 JSON 体（不经 gzip / base64），签名覆盖同一段字节", async () => {
    fetchMock.mockResolvedValue(responseOf(PLAYBACK_FIXTURE));
    await fetchPlayback("7697465535398677529");

    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).not.toContain("bodyEncoding");
    // 请求体就是签名用的那份 JSON（文本，代理可直接转发）
    const body = new Uint8Array(Buffer.from(String(init.body), "utf-8"));
    expect(JSON.parse(String(init.body))).toEqual(
      JSON.parse(playbackBodyJson("7697465535398677529")),
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["content-encoding"]).toBeUndefined();
    expect(headers["x-ss-stub"]).toBeTruthy();
    expect(headers["x-khronos"]).toBeTruthy();
    expect(headers["x-ss-dp"]).toBe("8662");

    // 同一份查询串：播放签名器给的与发出去的一致
    const signed = signHeadersPlaybackV5({
      pairs: playbackPairs(device()),
      nowMillis: Date.now(),
      body,
    });
    const target = decodeURIComponent(
      calledUrl.split("?url=")[1].split("&")[0],
    );
    expect(target).toContain(`?${signed.query}`);
    expect(String(init.body)).toBe(playbackBodyJson("7697465535398677529"));
  });

  it("空响应触发换设备时，注册失败不丢原设备", async () => {
    // 播放接口空响应（参考实现会换设备重试）；这次注册仍被拒
    fetchMock
      .mockResolvedValueOnce(responseOf(""))
      .mockResolvedValue(
        responseOf(JSON.stringify({ device_id: 0, install_id: 0 })),
      );
    await expect(fetchPlayback("7697465535398677529")).rejects.toThrow(
      /空响应/,
    );
    const saved = JSON.parse(localStorage.getItem(HONGGUO_DEVICE_KEY) ?? "{}");
    expect(saved.deviceId).toBe("507292573794544");
  });

  it("设备被拒：换一台设备重试一次，存档一起更新", async () => {
    const rejected = JSON.stringify({
      BaseResp: { StatusCode: 263176 },
      code: 0,
    });
    const registered = JSON.stringify({
      device_id: 900001,
      install_id: 900002,
    });
    fetchMock
      .mockResolvedValueOnce(responseOf(rejected))
      .mockResolvedValueOnce(responseOf(registered))
      .mockResolvedValue(responseOf(searchRaw));
    const page = await searchSeries("全球死考");
    expect(page.items).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const saved = JSON.parse(localStorage.getItem(HONGGUO_DEVICE_KEY) ?? "{}");
    expect(saved.deviceId).toBe("900001");
    // 第二次搜索用的是新设备
    const [, lastInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    const searchUrl = fetchMock.mock.calls[2][0] as string;
    expect(decodeURIComponent(searchUrl)).toContain("device_id=900001");
    expect(String(lastInit.method)).toBe("GET");
  });
});
