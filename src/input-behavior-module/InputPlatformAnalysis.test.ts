import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from "vitest";
import { Input_Behavior_Module } from "./Input-Behavior-Module";
import { InputPlatformAnalysis } from "./InputPlatformAnalysis";
import { setPanelPresence } from "../listener/panelPresence";
import {
  type DirectMediaProbeResult,
  UrlExtractor,
} from "../tools/UrlExtractor";
import { SendFetch } from "../Api";
import { ShowMessage } from "../iirose_func/ShowMessage";
import { Socket } from "../iirose_func/Socket";
import { Announce } from "../iirose_func/Socket/Announce";
import { PluginSettings } from "../settings/pluginSettings/PluginSettings";
import { NetEasePlatform } from "../platforms/NetEasePlatform";
import { CONTAINER_HEAD_MAX_BYTES } from "../tools/containerMetadata";
import {
  DIRECT_MEDIA_PREVIEW_MAX_CHARS,
  DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
  resetWebpCanvasExportSupportCache,
} from "../tools/directMediaPreview";
import {
  LIVE_STREAM_DEFAULT_DURATION,
  ParseMediaMetaData,
} from "../tools/parseMediaMetaData";

// 直链三态默认封面与卡片颜色（Entry 5 定稿）。这里写字面值、不从 directMediaCovers 导入：
// 常量写错时，报文断言和模块单测会一起红。
const VIDEO_COVER = "https://r.iirose.com/i/26/12/3/3/4908-O6.jpg";
const AUDIO_COVER = "https://r.iirose.com/i/26/12/3/3/4909-NT.jpg";
const LIVE_COVER = "https://r.iirose.com/i/26/12/3/3/4911-CG.jpg";
const VIDEO_COLOR = "140A10";
const AUDIO_COLOR = "110B18";
const LIVE_COLOR = "17080C";
/** 报文里不得再出现旧灰底收音机图与旧卡片颜色 */
const LEGACY_DIRECT_DEFAULTS = /5918-8B|1e88e5/i;

const enc = new TextEncoder();
const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
};
const ascii = (s: string): Uint8Array =>
  Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const u32be = (n: number): Uint8Array =>
  new Uint8Array([
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ]);
const u32le = (n: number): Uint8Array =>
  new Uint8Array([
    n & 0xff,
    (n >>> 8) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 24) & 0xff,
  ]);
const synchsafe = (n: number): Uint8Array =>
  new Uint8Array([
    (n >> 21) & 0x7f,
    (n >> 14) & 0x7f,
    (n >> 7) & 0x7f,
    n & 0x7f,
  ]);
const isoBox = (type: string, ...children: Uint8Array[]): Uint8Array => {
  const body = concatBytes(...children);
  return concatBytes(u32be(8 + body.byteLength), ascii(type), body);
};
const makeIlstText = (atom: string, text: string): Uint8Array =>
  isoBox(atom, isoBox("data", u32be(1), u32be(0), enc.encode(text)));
const makeIlstCovr = (img: Uint8Array, typeIndicator = 13): Uint8Array =>
  isoBox("covr", isoBox("data", u32be(typeIndicator), u32be(0), img));

beforeEach(() => {
  vi.restoreAllMocks();
  // 隔离全局 fetch，确保单测绝不触发真实外网请求（需要具体响应的用例各自覆写）
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("isolated test fetch stub")),
  );
});

afterEach(() => {
  setPanelPresence({ open: false, windowed: false });
  delete (window as any).Hls;
  delete (window as any).Init;
  delete (window as any).Probe;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const search = async () => {
  const toggle = vi.fn(async () => {});
  const changeKeyword = vi.fn();
  await InputPlatformAnalysis.Analysis(
    "@周杰伦",
    () => {},
    undefined,
    changeKeyword,
    toggle,
  );
  return { toggle, changeKeyword };
};

describe("聊天框 @ 搜索", () => {
  it("面板关着：打开并搜索", async () => {
    const { toggle, changeKeyword } = await search();
    expect(toggle).toHaveBeenCalledOnce();
    expect(changeKeyword).toHaveBeenCalledWith("周杰伦");
  });

  it("窗口开着：不关窗口，只搜索", async () => {
    setPanelPresence({ open: true, windowed: true });
    const { toggle, changeKeyword } = await search();
    expect(toggle).not.toHaveBeenCalled();
    expect(changeKeyword).toHaveBeenCalledWith("周杰伦");
  });
});

describe("直链点播链路与交接边界", () => {
  it("普通 .opus 直链跳过 resolveShortUrl，并将 playbackUrl 写进 url、原 URL 留给 link", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const resolveSpy = vi.spyOn(UrlExtractor, "resolveShortUrl");
    const probeSpy = vi
      .spyOn(UrlExtractor, "probeDirectMedia")
      .mockResolvedValue({
        isMedia: true,
        type: "music",
        duration: 185,
        playbackUrl: "https://cdn.example.com/voice.opus#ext=.ogg",
        format: "opus",
      });
    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/voice.opus",
      originalMethod,
    );

    expect(resolveSpy).not.toHaveBeenCalled();
    expect(probeSpy).toHaveBeenCalledWith(
      "https://cdn.example.com/voice.opus",
      8000,
    );
    expect(originalMethod).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    const eventPayload = JSON.parse(sent[1].slice(2));
    expect(eventPayload.s).toBe("s://cdn.example.com/voice.opus#ext=.ogg");
    expect(eventPayload.o).toBe("s://cdn.example.com/voice.opus");
    expect(eventPayload.d).toBe(185);
  });

  it("直播流点播发 6 小时（21600s）卡片且无小数秒", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(UrlExtractor, "probeDirectMedia").mockResolvedValue({
      isMedia: true,
      type: "video",
      duration: LIVE_STREAM_DEFAULT_DURATION,
      isLive: true,
      playbackUrl: "https://live.example.com/stream#ext=.m3u8",
      format: "m3u8",
    });
    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    await InputPlatformAnalysis.Analysis(
      "@https://live.example.com/stream",
      vi.fn(),
    );

    expect(sent).toHaveLength(2);
    const card = JSON.parse(sent[0]);
    expect(card.m).toContain(">>6小时");
    expect(card.m).not.toMatch(/\d+\.\d+秒/);
    const eventPayload = JSON.parse(sent[1].slice(2));
    expect(eventPayload.d).toBe(21600);
    expect(eventPayload.s).toBe("s://live.example.com/stream#ext=.m3u8");
    expect(eventPayload.o).toBe("s://live.example.com/stream");
  });

  it("短链域名（b23.tv / 163cn.tv）才调用 resolveShortUrl", async () => {
    const resolveSpy = vi
      .spyOn(UrlExtractor, "resolveShortUrl")
      .mockResolvedValue("https://cdn.example.com/demo.mp4");
    vi.spyOn(UrlExtractor, "probeDirectMedia").mockResolvedValue({
      isMedia: false,
    });
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis("@https://b23.tv/abc", originalMethod);

    expect(resolveSpy).toHaveBeenCalledWith("https://b23.tv/abc");
    expect(originalMethod).toHaveBeenCalledOnce();
  });

  it("探测超时弹提示且不发点播、不透传宿站", async () => {
    vi.spyOn(UrlExtractor, "probeDirectMedia").mockResolvedValue({
      isMedia: false,
      timedOut: true,
    });
    const showSpy = vi.spyOn(ShowMessage, "show").mockImplementation(() => {});
    const sendSpy = vi
      .spyOn(Socket.prototype, "send")
      .mockImplementation(() => {});
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis(
      "@https://slow.example.com/movie.mp4",
      originalMethod,
    );

    expect(showSpy).toHaveBeenCalledWith("直链媒体探测超时，请检查链接有效性");
    expect(sendSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
  });

  it("不支持格式（.mpd/.wma）直接拦下并提示，不发破损点播、不交还宿站公屏", async () => {
    const showSpy = vi.spyOn(ShowMessage, "show").mockImplementation(() => {});
    const sendSpy = vi
      .spyOn(Socket.prototype, "send")
      .mockImplementation(() => {});
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/manifest.mpd",
      originalMethod,
    );
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/song.wma",
      originalMethod,
    );

    expect(showSpy.mock.calls).toEqual([
      ["房间暂不支持播放该格式（MPD）"],
      ["房间暂不支持播放该格式（WMA）"],
    ]);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
  });

  it("buildDirectMediaData 作为下游交接入口保底输出整数时长、分离 url/link、Entry 4 容器覆写、三态默认封面与显式封面覆写", () => {
    const data = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/audio.oga",
        titleHint: "测试曲目",
        originalInput: "@【测试曲目】https://cdn.example.com/audio.oga",
      },
      resolvedUrl: "https://cdn.example.com/audio.oga",
      probeResult: {
        isMedia: true,
        type: "music",
        duration: 99.6,
        playbackUrl: "https://cdn.example.com/audio.oga#ext=.ogg",
      },
    });

    expect(data).toMatchObject({
      type: "music",
      name: "测试曲目",
      singer: "example.com · OGA",
      cover: AUDIO_COVER,
      url: "https://cdn.example.com/audio.oga#ext=.ogg",
      link: "https://cdn.example.com/audio.oga",
      duration: 100,
      bitRate: 320,
    });

    const withHandoff = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
        originalInput: "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      },
      resolvedUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      probeResult: {
        isMedia: true,
        type: "music",
        duration: 215,
        format: "mp3",
        contentDisposition: 'attachment; filename="header.mp3"',
      },
      containerTags: {
        title: "Always With Me",
        artist: "木村弓",
        bitRate: 192,
      },
      cover: "https://cdn.example.com/custom-cover.webp",
    });

    expect(withHandoff).toMatchObject({
      type: "music",
      name: "Always With Me",
      singer: "木村弓",
      cover: "https://cdn.example.com/custom-cover.webp",
      bitRate: 192,
      duration: 215,
    });

    // containerTags.duration 只在探测时长缺失或不可信时兜底（自身也须有限、> 0 且 ≤ 86400），不覆盖可信的探测时长
    const withDurationFallback = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
        originalInput: "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
      },
      resolvedUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
      probeResult: {
        isMedia: true,
        type: "video",
        duration: 0,
        format: "mp4",
      },
      containerTags: {
        title: "容器片名",
        artist: "容器作者",
        duration: 185.4,
      },
    });
    expect(withDurationFallback).toMatchObject({
      name: "容器片名",
      singer: "容器作者",
      duration: 185,
      bitRate: 1080,
    });

    const probeDurationWins = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
        originalInput: "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
      },
      resolvedUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
      probeResult: {
        isMedia: true,
        type: "video",
        duration: 120,
        format: "mp4",
      },
      containerTags: {
        duration: 185,
      },
    });
    expect(probeDurationWins.duration).toBe(120);
  });

  it("buildDirectMediaData 时长不可信（非有限、≤ 0 或 > 86400）按未知处理：探测时长作废改用合法的容器时长，两个都不合法发 0", () => {
    const durationOf = (probeDuration: number, containerDuration?: number) =>
      InputPlatformAnalysis.buildDirectMediaData({
        extracted: {
          url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
          originalInput: "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
        },
        resolvedUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp4",
        probeResult: {
          isMedia: true,
          type: "video",
          duration: probeDuration,
          format: "mp4",
        },
        containerTags:
          containerDuration === undefined
            ? undefined
            : { duration: containerDuration },
      }).duration;

    // 只有探测时长且不可信：不截到上限，发 0
    expect(durationOf(1e300)).toBe(0);
    expect(durationOf(Infinity)).toBe(0);
    // 探测时长作废时改用合法的容器时长
    expect(durationOf(1e300, 185.4)).toBe(185);
    expect(durationOf(Infinity, 185.4)).toBe(185);
    expect(durationOf(86401, 185.4)).toBe(185);
    // 两个都不合法
    expect(durationOf(1e300, 1e300)).toBe(0);
    expect(durationOf(0, Infinity)).toBe(0);
    expect(durationOf(-5, -5)).toBe(0);
    // 24 小时含边界，两个来源同一口径
    expect(durationOf(86400)).toBe(86400);
    expect(durationOf(86401)).toBe(0);
    expect(durationOf(0, 86400)).toBe(86400);
    expect(durationOf(0, 86400.5)).toBe(0);
    // 直播 6 小时仍在上限内
    expect(durationOf(LIVE_STREAM_DEFAULT_DURATION)).toBe(21600);
  });

  it("buildDirectMediaData 三态默认封面与卡片颜色：isLive 优先于 type，空白 cover 回落默认，显式 cover 只换封面不换颜色", () => {
    const build = (probe: Partial<DirectMediaProbeResult>, cover?: string) =>
      InputPlatformAnalysis.buildDirectMediaData({
        extracted: {
          url: "https://cdn.example.com/a1b2c3d4e5f6a7b8",
          originalInput: "@https://cdn.example.com/a1b2c3d4e5f6a7b8",
        },
        resolvedUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8",
        probeResult: { isMedia: true, duration: 60, ...probe },
        cover,
      });

    expect(build({ type: "video", isLive: false })).toMatchObject({
      type: "video",
      cover: VIDEO_COVER,
      color: VIDEO_COLOR,
    });
    expect(build({ type: "music", isLive: false })).toMatchObject({
      type: "music",
      cover: AUDIO_COVER,
      color: AUDIO_COLOR,
    });
    expect(build({ type: "video", isLive: true })).toMatchObject({
      type: "video",
      cover: LIVE_COVER,
      color: LIVE_COLOR,
    });
    // 无限音频流：形态仍是 music，但直播优先
    expect(build({ type: "music", isLive: true })).toMatchObject({
      type: "music",
      cover: LIVE_COVER,
      color: LIVE_COLOR,
    });
    // type 缺省按 music、isLive 缺省按 false
    expect(build({})).toMatchObject({
      type: "music",
      cover: AUDIO_COVER,
      color: AUDIO_COLOR,
    });

    // 空白串视为未传
    expect(build({ type: "video" }, "   ")).toMatchObject({
      cover: VIDEO_COVER,
      color: VIDEO_COLOR,
    });
    expect(build({ type: "music", isLive: true }, "")).toMatchObject({
      cover: LIVE_COVER,
      color: LIVE_COLOR,
    });

    // 显式 cover 原样透传，卡片颜色仍按三态取值
    expect(
      build(
        { type: "music", isLive: true },
        "https://cdn.example.com/custom-cover.webp",
      ),
    ).toMatchObject({
      cover: "https://cdn.example.com/custom-cover.webp",
      color: LIVE_COLOR,
    });
    expect(
      build({ type: "video" }, "https://cdn.example.com/custom-cover.webp"),
    ).toMatchObject({
      cover: "https://cdn.example.com/custom-cover.webp",
      color: VIDEO_COLOR,
    });
  });
});

describe("端到端用户可见文案（不 mock probeDirectMedia / ParseMediaMetaData / resolveDirectMediaMetadata）", () => {
  it("VOD 浮点 M3U8 与直播 M3U8 走完整探测到 Media.mediaCard / mediaEvent，输出预期标题、副标题、1080 码率与整数秒/6小时文案", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const vodPlaylist = [
      "#EXTM3U",
      "#EXTINF:62.4,",
      "seg1.ts",
      "#EXTINF:63.3,",
      "seg2.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    const livePlaylist = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:6",
      "#EXTINF:6.0,",
      "seg100.ts",
      "#EXTINF:6.0,",
      "seg101.ts",
    ].join("\n");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/vod/movie.m3u8",
        headers: { get: () => null },
        text: async () => vodPlaylist,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://live.example.com/channel.m3u8",
        headers: { get: () => null },
        text: async () => livePlaylist,
      } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/vod/movie.m3u8",
      vi.fn(),
    );
    const vodCard = JSON.parse(sent[0]);
    const vodEvent = JSON.parse(sent[1].slice(2));
    expect(vodCard.m).toBe(
      `m__4=1>movie>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>2分钟 6秒`,
    );
    expect(vodCard.mc).toBe(VIDEO_COLOR);
    expect(vodCard.m).not.toMatch(/\d+\.\d+秒/);
    expect(vodEvent).toMatchObject({
      n: "movie",
      r: "example.com · HLS",
      d: 126,
      c: "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
    });
    expect(sent.join("\n")).not.toMatch(LEGACY_DIRECT_DEFAULTS);

    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://live.example.com/channel.m3u8",
      vi.fn(),
    );
    const liveCard = JSON.parse(sent[0]);
    const liveEvent = JSON.parse(sent[1].slice(2));
    expect(liveCard.m).toBe(
      `m__4=1>channel>直播 · example.com>${LIVE_COVER}>${LIVE_COLOR}>>1080>>6小时`,
    );
    expect(liveCard.mc).toBe(LIVE_COLOR);
    expect(liveCard.m).not.toMatch(/\d+\.\d+秒/);
    expect(liveEvent).toMatchObject({
      n: "channel",
      r: "直播 · example.com",
      d: LIVE_STREAM_DEFAULT_DURATION,
      c: "s://r.iirose.com/i/26/12/3/3/4911-CG.jpg",
    });
    expect(sent.join("\n")).not.toMatch(LEGACY_DIRECT_DEFAULTS);
  });

  it("自然前缀标题、index.m3u8 智能路径回溯、Master M3U8 NAME 与签名响应头直链全链路输出正确卡片与播放报文", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const vodPlaylist = "#EXTM3U\n#EXTINF:10.0,\nseg0.ts\n#EXT-X-ENDLIST";
    const masterPlaylist = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="中文字幕",DEFAULT=YES,URI="sub.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",NAME="English",URI="en.m3u8"',
      '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="v",NAME="星际穿越 正片",DEFAULT=YES,URI="v.m3u8"',
      "#EXT-X-STREAM-INF:BANDWIDTH=1280000",
      "sub/media.m3u8",
    ].join("\n");
    const leafPlaylist =
      "#EXTM3U\n#EXTINF:120.0,seg0.ts\nseg0.ts\n#EXT-X-ENDLIST";

    const fetchMock = vi
      .fn()
      // Case 1: 自然前缀标题 + index.m3u8
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/2026-03/1080p/index.m3u8",
        headers: { get: () => null },
        text: async () => vodPlaylist,
      } as unknown as Response)
      // Case 2: index.m3u8 路径回溯 spirited-away（不退化为 index）
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/spirited-away/2026-03/1080p/index.m3u8",
        headers: { get: () => null },
        text: async () => vodPlaylist,
      } as unknown as Response)
      // Case 3: Master + Media M3U8 提取 #EXT-X-MEDIA NAME（过滤字幕与 English）
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/hls/master.m3u8",
        headers: { get: () => null },
        text: async () => masterPlaylist,
      } as unknown as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/hls/sub/media.m3u8",
        headers: { get: () => null },
        text: async () => leafPlaylist,
      } as unknown as Response)
      // Case 4: 无后缀签名直链（HEAD 返回 RFC 5987 Content-Disposition，音频默认 320）
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) =>
            (
              ({
                "content-type": "audio/mpeg",
                "content-disposition":
                  "attachment; filename=\"fallback.mp3\"; filename*=UTF-8''%E6%99%B4%E5%A4%A9.mp3",
              }) as Record<string, string>
            )[k.toLowerCase()] ?? null,
        },
        body: { cancel: vi.fn(async () => {}) },
      } as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      if (tag === "audio") {
        const fakeAudio: any = {
          muted: false,
          preload: "",
          duration: 210,
          onloadedmetadata: null,
          onerror: null,
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
          set src(_v: string) {
            queueMicrotask(() => fakeAudio.onloadedmetadata?.());
          },
        };
        return fakeAudio;
      }
      return origCreateElement(tag);
    }) as typeof document.createElement);

    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    // Case 1: 自然前缀标题
    await InputPlatformAnalysis.Analysis(
      "@千与千寻 https://cdn.example.com/2026-03/1080p/index.m3u8",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=1>千与千寻>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>10秒`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "千与千寻",
      r: "example.com · HLS",
    });

    // Case 2: index.m3u8 路径回溯
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/spirited-away/2026-03/1080p/index.m3u8",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toContain(
      ">spirited-away>example.com · HLS>",
    );
    expect(JSON.parse(sent[0]).m).not.toContain(">index>");
    expect(JSON.parse(sent[0]).m).not.toContain("直链播放");

    // Case 3: Master M3U8 NAME（无额外请求）
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/hls/master.m3u8",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toContain(
      ">星际穿越 正片>example.com · HLS>",
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "星际穿越 正片",
      r: "example.com · HLS",
      d: 120,
    });

    // Case 4: 无后缀音频响应头文件名 + 320 码率 + #ext=.mp3
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/a1b2c3d4e5f6a7b8",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>晴天>example.com · MP3>${AUDIO_COVER}>${AUDIO_COLOR}>320`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "晴天",
      r: "example.com · MP3",
      s: "s://cdn.example.com/a1b2c3d4e5f6a7b8#ext=.mp3",
      o: "s://cdn.example.com/a1b2c3d4e5f6a7b8",
      d: 210,
    });
  });

  it("150 字带 RLO 的 #EXTINF 标题：从 m3u8 正文到卡片 m 与 &1 的 n，都是去掉 RLO 后截成 99 字加「…」", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const visible = Array.from(
      { length: 150 },
      (_, i) => "甲乙丙丁戊己庚辛壬癸"[i % 10],
    ).join("");
    const rloTitle = `${visible.slice(0, 10)}\u202E${visible.slice(10)}`;
    const expected = `${visible.slice(0, 99)}…`;
    const playlist = [
      "#EXTM3U",
      `#EXTINF:10.0,${rloTitle}`,
      "seg0.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.m3u8",
        headers: { get: () => null },
        text: async () => playlist,
      } as unknown as Response),
    );
    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/a1b2c3d4e5f6a7b8.m3u8",
      vi.fn(),
    );

    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=1>${expected}>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>10秒`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: expected,
      r: "example.com · HLS",
      d: 10,
    });
    expect(sent.join("\n")).not.toContain("\u202E");
  });

  it("#EXTINF:1e300 的点播 m3u8：时长不可信按未知处理，&1 发 d: 0，卡片不写时长段", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const playlist = [
      "#EXTM3U",
      "#EXTINF:1e300,",
      "seg0.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "https://cdn.example.com/vod/movie.m3u8",
        headers: { get: () => null },
        text: async () => playlist,
      } as unknown as Response),
    );
    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/vod/movie.m3u8",
      vi.fn(),
    );

    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=1>movie>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "movie",
      r: "example.com · HLS",
      d: 0,
    });
  });

  it("显式 .mp4 超 8 秒未响应走完整探测链，清理 video src、弹超时提示且不发点播不透传", async () => {
    vi.useFakeTimers();
    const removeAttrSpy = vi.fn();
    const loadSpy = vi.fn();
    const fakeVideo: any = {
      muted: false,
      preload: "",
      duration: NaN,
      onloadedmetadata: null,
      onerror: null,
      pause: vi.fn(),
      removeAttribute: removeAttrSpy,
      load: loadSpy,
      src: "",
    };
    vi.spyOn(document, "createElement").mockReturnValue(fakeVideo);
    const showSpy = vi.spyOn(ShowMessage, "show").mockImplementation(() => {});
    const sendSpy = vi
      .spyOn(Socket.prototype, "send")
      .mockImplementation(() => {});
    const originalMethod = vi.fn();

    const pending = InputPlatformAnalysis.Analysis(
      "@https://slow.example.com/hang.mp4",
      originalMethod,
    );

    await vi.advanceTimersByTimeAsync(8000);
    await pending;

    expect(removeAttrSpy).toHaveBeenCalledWith("src");
    expect(loadSpy).toHaveBeenCalled();
    expect(showSpy).toHaveBeenCalledWith("直链媒体探测超时，请检查链接有效性");
    expect(sendSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
  });

  it("随机名 MP3 / M4A / FLAC / MP4 经 Analysis 完整输出容器标题、歌手、码率与时长兜底，用户标题仍最高优先级；超长带 RLO 的歌手清洗截断，超 9999 的容器码率回退 320", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const make206 = (bytes: Uint8Array, totalSize: number) =>
      ({
        ok: true,
        status: 206,
        headers: {
          get: (k: string) =>
            k.toLowerCase() === "content-range"
              ? `bytes 0-${bytes.byteLength - 1}/${totalSize}`
              : null,
        },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      }) as unknown as Response;

    // 1. 合成带 ID3v2.3（TIT2 + TPE1 + APIC）与 192kbps MPEG 帧的 MP3
    const tit2 = concatBytes(
      ascii("TIT2"),
      u32be(1 + enc.encode("夜曲").byteLength),
      new Uint8Array([0, 0, 3]),
      enc.encode("夜曲"),
    );
    const tpe1 = concatBytes(
      ascii("TPE1"),
      u32be(1 + enc.encode("周杰伦").byteLength),
      new Uint8Array([0, 0, 3]),
      enc.encode("周杰伦"),
    );
    const apicPayload = concatBytes(
      new Uint8Array([0]),
      ascii("image/jpeg"),
      new Uint8Array([0, 3, 0, 0xff, 0xd8, 0xff, 0xe0]),
    );
    const apic = concatBytes(
      ascii("APIC"),
      u32be(apicPayload.byteLength),
      new Uint8Array([0, 0]),
      apicPayload,
    );
    const id3Body = concatBytes(tit2, tpe1, apic);
    const mpegFrame = new Uint8Array(626);
    mpegFrame[0] = 0xff;
    mpegFrame[1] = 0xfb;
    mpegFrame[2] = (11 << 4) | 0; // 192 kbps, 44100 Hz
    const mp3Bytes = concatBytes(
      ascii("ID3"),
      new Uint8Array([3, 0, 0]),
      synchsafe(id3Body.byteLength),
      id3Body,
      mpegFrame,
      mpegFrame,
    );

    // 2. 合成带 mvhd (185s) + udta→meta→ilst 的 MP4（测试 probeResult.duration===0 时容器时长兜底）
    const mvhdBody = concatBytes(
      new Uint8Array(12),
      u32be(1000),
      u32be(185_000),
      new Uint8Array(76),
    );
    const ilstMp4 = isoBox(
      "ilst",
      makeIlstText("\u00a9nam", "千与千寻"),
      makeIlstText("\u00a9ART", "宫崎骏"),
    );
    const mp4Bytes = concatBytes(
      isoBox("ftyp", ascii("isom"), u32be(0)),
      isoBox(
        "moov",
        isoBox("mvhd", mvhdBody),
        isoBox("udta", isoBox("meta", u32be(0), ilstMp4)),
      ),
    );

    // 3. 合成带 STREAMINFO (44100Hz, 200s) + VORBIS_COMMENT 的 FLAC
    const si = new Uint8Array(34);
    const totalSamples = 44100 * 200;
    si[10] = (44100 >> 12) & 0xff;
    si[11] = (44100 >> 4) & 0xff;
    si[12] = ((44100 & 0x0f) << 4) | 0x02;
    si[13] = 0xf0 | (Math.floor(totalSamples / 0x100000000) & 0x0f);
    si.set(u32be(totalSamples >>> 0), 14);
    const vendor = enc.encode("libFLAC");
    const c1 = enc.encode("TITLE=晴天");
    const c2 = enc.encode("ARTIST=周杰伦");
    const vcPayload = concatBytes(
      u32le(vendor.byteLength),
      vendor,
      u32le(2),
      u32le(c1.byteLength),
      c1,
      u32le(c2.byteLength),
      c2,
    );
    const flacBytes = concatBytes(
      ascii("fLaC"),
      new Uint8Array([0, 0, 0, 34]),
      si,
      new Uint8Array([
        0x84,
        (vcPayload.byteLength >> 16) & 0xff,
        (vcPayload.byteLength >> 8) & 0xff,
        vcPayload.byteLength & 0xff,
      ]),
      vcPayload,
    );

    // 4. 合成 M4A
    const ilstM4a = isoBox(
      "ilst",
      makeIlstText("\u00a9nam", "稻香"),
      makeIlstText("\u00a9ART", "周杰伦"),
    );
    const m4aBytes = concatBytes(
      isoBox("ftyp", ascii("M4A "), u32be(0)),
      isoBox(
        "moov",
        isoBox(
          "mvhd",
          concatBytes(
            new Uint8Array(12),
            u32be(1000),
            u32be(223_000),
            new Uint8Array(76),
          ),
        ),
        isoBox("udta", isoBox("meta", u32be(0), ilstM4a)),
      ),
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(make206(mp3Bytes, 4_000_000)) // MP3
      .mockResolvedValueOnce(make206(mp4Bytes, 12_000_000)) // MP4
      .mockResolvedValueOnce(
        make206(flacBytes, 24_000_000 + flacBytes.byteLength),
      ) // FLAC (960 kbps)
      .mockResolvedValueOnce(make206(m4aBytes, 5_000_000)) // M4A
      .mockResolvedValueOnce(make206(mp3Bytes, 4_000_000)); // MP3 + 用户自定义标题
    vi.stubGlobal("fetch", fetchMock);

    // audio 成功返回 215s；video/flac 模拟 onerror (duration=0) 以验证容器时长兜底
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      if (tag === "audio" || tag === "video") {
        const fakeEl: any = {
          muted: false,
          preload: "",
          duration: 0,
          onloadedmetadata: null,
          onerror: null,
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
          set src(v: string) {
            if (v.endsWith(".mp3")) {
              fakeEl.duration = 215;
              queueMicrotask(() => fakeEl.onloadedmetadata?.());
            } else {
              queueMicrotask(() => fakeEl.onerror?.());
            }
          },
        };
        return fakeEl;
      }
      return origCreateElement(tag);
    }) as typeof document.createElement);

    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    // 1) 随机名 MP3：展示容器标题、歌手、192 码率，封面传输用音频默认封面（不传内嵌封面）
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>夜曲>周杰伦>${AUDIO_COVER}>${AUDIO_COLOR}>192`,
    );
    expect(JSON.parse(sent[0]).mc).toBe(AUDIO_COLOR);
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "夜曲",
      r: "周杰伦",
      d: 215,
      c: "s://r.iirose.com/i/26/12/3/3/4909-NT.jpg",
    });
    expect(sent.join("\n")).not.toMatch(LEGACY_DIRECT_DEFAULTS);

    // 2) 随机名 MP4：video onerror -> duration=0，走 mvhd 时长兜底 185s (3分钟 5秒)
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/9f8e7d6c5b4a3210.mp4",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=1>千与千寻>宫崎骏>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>3分钟 5秒`,
    );
    expect(JSON.parse(sent[0]).mc).toBe(VIDEO_COLOR);
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "千与千寻",
      r: "宫崎骏",
      d: 185,
      c: "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
    });
    expect(sent.join("\n")).not.toMatch(LEGACY_DIRECT_DEFAULTS);

    // 3) 随机名 FLAC：STREAMINFO 兜底 200s 与 960 kbps + VORBIS_COMMENT 标题歌手
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/deadbeef12345678.flac",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>晴天>周杰伦>${AUDIO_COVER}>${AUDIO_COLOR}>960`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "晴天",
      r: "周杰伦",
      d: 200,
    });

    // 4) 随机名 M4A：mvhd 兜底 223s + ilst 标题歌手
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/cafebabe87654321.m4a",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>稻香>周杰伦>${AUDIO_COVER}>${AUDIO_COLOR}>320`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "稻香",
      r: "周杰伦",
      d: 223,
    });

    // 5) 用户显式标题仍压过容器标题，同时保留容器歌手与码率
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@用户自定歌名 https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>用户自定歌名>周杰伦>${AUDIO_COVER}>${AUDIO_COLOR}>192`,
    );

    // 6) ID3 TPE1 歌手带 RLO、共 150 个字：卡片 m 的歌手段与 &1 的 r 都去掉 RLO，截成 99 个字加「…」
    const rlo = String.fromCharCode(0x202e);
    const longArtist = `${rlo}${"周杰伦".repeat(50)}`;
    const cutArtist = `${"周杰伦".repeat(33)}…`;
    const tpe1Long = concatBytes(
      ascii("TPE1"),
      u32be(1 + enc.encode(longArtist).byteLength),
      new Uint8Array([0, 0, 3]),
      enc.encode(longArtist),
    );
    const id3LongBody = concatBytes(tit2, tpe1Long);
    const mp3LongArtist = concatBytes(
      ascii("ID3"),
      new Uint8Array([3, 0, 0]),
      synchsafe(id3LongBody.byteLength),
      id3LongBody,
      mpegFrame,
      mpegFrame,
    );
    fetchMock.mockResolvedValueOnce(make206(mp3LongArtist, 4_000_000));
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/0f1e2d3c4b5a6978.mp3",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>夜曲>${cutArtist}>${AUDIO_COVER}>${AUDIO_COLOR}>192`,
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "夜曲",
      r: cutArtist,
      d: 215,
    });
    expect(sent.join("\n")).not.toContain(rlo);

    // 7) M4A 的 esds 平均码率 0xFFFFFFFF bps（约 4294967 kbps）超过 9999：卡片码率段回退 320
    const esdsHuge = isoBox(
      "esds",
      // FullBox 头；ES_DescrTag + ES_ID + flags；DecoderConfigDescrTag + objectType + streamType + bufferSizeDB
      new Uint8Array([
        0, 0, 0, 0, 0x03, 21, 0, 1, 0, 0x04, 13, 0x40, 0x15, 0, 0, 0,
      ]),
      u32be(0xffffffff), // maxBitrate
      u32be(0xffffffff), // avgBitrate
    );
    const stsdHuge = isoBox(
      "stsd",
      u32be(0),
      u32be(1),
      isoBox("mp4a", new Uint8Array(28), esdsHuge),
    );
    const m4aHugeBitrate = concatBytes(
      isoBox("ftyp", ascii("M4A "), u32be(0)),
      isoBox(
        "moov",
        isoBox(
          "mvhd",
          concatBytes(
            new Uint8Array(12),
            u32be(1000),
            u32be(223_000),
            new Uint8Array(76),
          ),
        ),
        isoBox(
          "trak",
          isoBox("mdia", isoBox("minf", isoBox("stbl", stsdHuge))),
        ),
        isoBox("udta", isoBox("meta", u32be(0), ilstM4a)),
      ),
    );
    fetchMock.mockResolvedValueOnce(make206(m4aHugeBitrate, 5_000_000));
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/1a2b3c4d5e6f7a8b.m4a",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>稻香>周杰伦>${AUDIO_COVER}>${AUDIO_COLOR}>320`,
    );
  });

  it("容器探测超剩余预算、返回损坏二进制或遇直播流/非容器格式：静默降级、不弹超时错且正常起播", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const showSpy = vi.spyOn(ShowMessage, "show").mockImplementation(() => {});
    const sent: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Announce, "sendMediaCard").mockImplementation((sock, card) => {
      sock.send(card);
    });

    // 1) 共享 8s 预算：probeDirectMedia 耗时 7500ms，容器 fetch 挂起 -> 剩余 500ms 静默放弃，不弹错正常发送
    vi.spyOn(UrlExtractor, "probeDirectMedia").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                isMedia: true,
                type: "music",
                duration: 180,
                format: "mp3",
                playbackUrl: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
              }),
            7500,
          );
        }),
    );
    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );
    vi.stubGlobal("fetch", hangingFetch);

    const pendingTimeout = InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      vi.fn(),
    );
    await vi.advanceTimersByTimeAsync(8000);
    await pendingTimeout;

    expect(hangingFetch).toHaveBeenCalledTimes(1);
    expect(showSpy).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]).m).toBe(
      `m__4=0>example.com · 音频直链>example.com · MP3>${AUDIO_COVER}>${AUDIO_COLOR}>320`,
    );

    // 2) 直播流（isLive: true）与非容器格式（wav）零容器 Range 请求
    sent.length = 0;
    const zeroFetch = vi.fn();
    vi.stubGlobal("fetch", zeroFetch);
    vi.spyOn(UrlExtractor, "probeDirectMedia")
      .mockResolvedValueOnce({
        isMedia: true,
        type: "music",
        duration: LIVE_STREAM_DEFAULT_DURATION,
        isLive: true,
        format: "mp3",
        playbackUrl: "https://radio.example.com/live.mp3",
      })
      .mockResolvedValueOnce({
        isMedia: true,
        type: "music",
        duration: 90,
        format: "wav",
        playbackUrl: "https://cdn.example.com/sample.wav",
      });

    await InputPlatformAnalysis.Analysis(
      "@https://radio.example.com/live.mp3",
      vi.fn(),
    );
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/sample.wav",
      vi.fn(),
    );
    expect(zeroFetch).not.toHaveBeenCalled();
    expect(showSpy).not.toHaveBeenCalled();
    expect(sent).toHaveLength(4);
    // 无限音频流形态仍是 music，但直播优先：直播封面与颜色；wav 是普通音频
    expect(JSON.parse(sent[0]).m).toContain(`>${LIVE_COVER}>${LIVE_COLOR}>`);
    expect(JSON.parse(sent[0]).mc).toBe(LIVE_COLOR);
    expect(JSON.parse(sent[1].slice(2)).c).toBe(
      "s://r.iirose.com/i/26/12/3/3/4911-CG.jpg",
    );
    expect(JSON.parse(sent[2]).m).toContain(`>${AUDIO_COVER}>${AUDIO_COLOR}>`);
    expect(JSON.parse(sent[2]).mc).toBe(AUDIO_COLOR);
    expect(JSON.parse(sent[3].slice(2)).c).toBe(
      "s://r.iirose.com/i/26/12/3/3/4909-NT.jpg",
    );
    expect(sent.join("\n")).not.toMatch(LEGACY_DIRECT_DEFAULTS);

    // 3) 损坏二进制（随机垃圾字节）静默降级不弹错
    sent.length = 0;
    vi.spyOn(UrlExtractor, "probeDirectMedia").mockResolvedValueOnce({
      isMedia: true,
      type: "video",
      duration: 60,
      format: "mp4",
      playbackUrl: "https://cdn.example.com/broken.mp4",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => "16" },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(
              new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]),
            );
            controller.close();
          },
        }),
      } as unknown as Response),
    );
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/broken.mp4",
      vi.fn(),
    );
    expect(showSpy).not.toHaveBeenCalled();
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]).m).toContain(">broken>example.com · MP4>");
  });
});

describe("@ 输入私聊防泄露同步契约", () => {
  it("开启代理时同步清空 moveinput 并返回 false（非 Promise）；关闭时还原原始方法", () => {
    const valSpy = vi.fn();
    (window as any).moveinput = { val: valSpy };
    const originalMethod = vi.fn(() => "native");
    const analysisSpy = vi
      .spyOn(InputPlatformAnalysis, "Analysis")
      .mockResolvedValue(undefined);

    vi.spyOn(PluginSettings, "getPluginSetting").mockReturnValue({
      chatBox: { isProxyAtInput: true },
    } as any);

    const ret = Input_Behavior_Module.changedOriginalMoveInputDo(
      originalMethod,
      vi.fn(),
      vi.fn(async () => {}),
      "@https://cdn.example.com/demo.mp4",
      1,
    );

    expect(ret).toBe(false);
    expect(valSpy).toHaveBeenCalledWith("");
    expect(originalMethod).not.toHaveBeenCalled();
    expect(analysisSpy).toHaveBeenCalledOnce();

    vi.spyOn(PluginSettings, "getPluginSetting").mockReturnValue({
      chatBox: { isProxyAtInput: false },
    } as any);

    const passthrough = Input_Behavior_Module.changedOriginalMoveInputDo(
      originalMethod,
      vi.fn(),
      vi.fn(async () => {}),
      "@https://cdn.example.com/demo.mp4",
      1,
    );
    expect(passthrough).toBe("native");
    expect(originalMethod).toHaveBeenCalledOnce();
  });
});

describe("Entry 9 端到端：房间里播不了的直链在发送前拦下（假网络 + 假媒体元素，不 mock 探测层）", () => {
  // 提示原文写字面值：文案写错时这里和实现一起红，不拿实现里的函数算期望值
  const CORS_NOTICE = "源站未开放跨域，房间里播不了";
  const GONE_404 = "直链已失效（404）";
  const GONE_410 = "直链已失效（410）";
  const INVALID_NOTICE = "直链内容异常，房间里播不了";
  const UNREADABLE_NOTICE = "直链读取失败，房间里播不了";
  const TIMEOUT_NOTICE = "直链媒体探测超时，请检查链接有效性";
  const HEAD_RANGE = `bytes=0-${256 * 1024 - 1}`;
  /** 62.4 + 63.3 = 125.7 秒，取整 126 */
  const VOD =
    "#EXTM3U\n#EXTINF:62.4,\nseg1.ts\n#EXTINF:63.3,\nseg2.ts\n#EXT-X-ENDLIST";
  const masterTo = (uri: string) =>
    `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n${uri}`;

  // ================= 假网络：按直连 / 代理路由登记响应 =================

  type Route = "direct" | "proxy";
  interface FakeRequest {
    route: Route;
    /** 被请求的原地址（代理请求解出 url 参数） */
    target: string;
    method: string;
    range?: string;
    maxBytes?: string;
  }
  type Reply =
    /** 浏览器拦下：没开跨域、跳转链上有一跳没开、https 页面里的 http:// */
    | "blocked"
    /** 一直不回，直到被中止 */
    | "hang"
    | {
        status: number;
        body?: string | Uint8Array;
        headers?: Record<string, string>;
        /** 跟随跳转后的最终地址：直连写进 Response.url，代理写进 X-Final-Url */
        finalUrl?: string;
      };
  type Responder = Reply | ((req: FakeRequest) => Reply);

  function createFakeNetwork() {
    const routes = new Map<string, Responder>();
    const requests: FakeRequest[] = [];
    /** 没登记的请求：记下来并让它失败，用例结尾断言为空 */
    const unexpected: string[] = [];
    const routeKey = (route: Route, target: string) => `${route} ${target}`;

    const abortError = () => {
      const err = new Error("The operation was aborted.");
      err.name = "AbortError";
      return err;
    };

    const toResponse = (
      req: FakeRequest,
      raw: string,
      reply: Exclude<Reply, string>,
    ) => {
      const bytes =
        typeof reply.body === "string"
          ? new TextEncoder().encode(reply.body)
          : (reply.body ?? new Uint8Array(0));
      const headers = new Map(
        Object.entries(reply.headers ?? {}).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      );
      if (req.route === "proxy" && reply.finalUrl) {
        headers.set("x-final-url", reply.finalUrl);
      }
      return {
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        url: req.route === "direct" ? (reply.finalUrl ?? req.target) : raw,
        headers: {
          get: (name: string) => headers.get(name.toLowerCase()) ?? null,
        },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            if (bytes.byteLength > 0) controller.enqueue(bytes);
            controller.close();
          },
        }),
        text: async () => new TextDecoder().decode(bytes),
      } as unknown as Response;
    };

    const fetchImpl = vi.fn((input: unknown, init?: RequestInit) => {
      const raw = String(input);
      const isProxy = raw.startsWith(SendFetch.cors);
      const params = isProxy ? new URL(raw).searchParams : undefined;
      const req: FakeRequest = {
        route: isProxy ? "proxy" : "direct",
        target: isProxy ? (params?.get("url") ?? "") : raw,
        method: init?.method ?? "GET",
        range: (init?.headers as Record<string, string> | undefined)?.Range,
        maxBytes: params?.get("maxBytes") ?? undefined,
      };
      requests.push(req);
      if (init?.signal?.aborted) return Promise.reject(abortError());

      const responder = routes.get(routeKey(req.route, req.target));
      if (responder === undefined) {
        unexpected.push(`${req.route} ${req.method} ${req.target}`);
        return Promise.reject(new Error(`unregistered request: ${raw}`));
      }
      const reply =
        typeof responder === "function" ? responder(req) : responder;
      if (reply === "blocked") {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (reply === "hang") {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(abortError()));
        });
      }
      return Promise.resolve(toResponse(req, raw, reply));
    });

    return {
      fetch: fetchImpl,
      requests,
      unexpected,
      direct(target: string, responder: Responder) {
        routes.set(routeKey("direct", target), responder);
      },
      proxy(target: string, responder: Responder) {
        routes.set(routeKey("proxy", target), responder);
      },
    };
  }

  // ================= 假媒体元素：<audio> / <video> 按地址给时长或报错 =================

  function fakeMediaElements() {
    const created: Array<{ tag: string; src: string }> = [];
    /** 没登记的地址按浏览器加载失败处理（onerror） */
    const durations = new Map<string, number>();
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((
      tag: string,
      options?: ElementCreationOptions,
    ) => {
      if (tag !== "audio" && tag !== "video") {
        return origCreateElement(tag, options);
      }
      const record = { tag, src: "" };
      created.push(record);
      const el: any = {
        muted: false,
        preload: "",
        duration: NaN,
        onloadedmetadata: null,
        onerror: null,
        pause: vi.fn(),
        removeAttribute: vi.fn(),
        load: vi.fn(),
        set src(value: string) {
          record.src = value;
          const duration = durations.get(value);
          queueMicrotask(() => {
            if (duration === undefined) {
              el.onerror?.();
            } else {
              el.duration = duration;
              el.onloadedmetadata?.();
            }
          });
        },
        get src() {
          return record.src;
        },
      };
      return el;
    }) as typeof document.createElement);
    return { created, durations };
  }

  // ================= 用例骨架 =================

  let net: ReturnType<typeof createFakeNetwork>;
  let media: ReturnType<typeof fakeMediaElements>;
  let sent: string[];
  let sendSpy: Mock;
  let sendMessageSpy: Mock;
  let showSpy: Mock;
  let alertMock: Mock<(message: string) => void>;
  let videoProbeSpy: Mock;

  function setMode(announceMode: "card" | "silent" | "summary") {
    localStorage.setItem(
      "imwPluginSetting",
      JSON.stringify({ announceMode, chatBox: { isProxyAtInput: true } }),
    );
  }

  /** 每个场景从干净的网络、媒体元素和发送记录开始（同一用例里循环多个场景时也重新来过） */
  function fresh() {
    vi.restoreAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    net = createFakeNetwork();
    vi.stubGlobal("fetch", net.fetch);
    media = fakeMediaElements();
    sent = [];
    sendSpy = vi
      .spyOn(Socket.prototype, "send")
      .mockImplementation((msg: string) => {
        sent.push(msg);
      }) as unknown as Mock;
    sendMessageSpy = vi
      .spyOn(Socket.prototype, "sendMessage")
      .mockImplementation(() => {}) as unknown as Mock;
    // 不 mock：真的走 ShowMessage.show → window._alert
    showSpy = vi.spyOn(ShowMessage, "show") as unknown as Mock;
    alertMock = vi.fn<(message: string) => void>();
    window._alert = alertMock;
    videoProbeSpy = vi.spyOn(
      ParseMediaMetaData,
      "probeVideoDuration",
    ) as unknown as Mock;
  }

  async function at(link: string, t?: unknown): Promise<Mock> {
    const originalMethod = vi.fn();
    await InputPlatformAnalysis.Analysis(`@${link}`, originalMethod, t);
    return originalMethod;
  }

  /** 拦下：只给点播者提示（ShowMessage.show 与宿站 _alert 都是这句原文），不发卡片、&1、群消息，也不交还宿站 */
  function expectBlocked(originalMethod: Mock, notice: string, times = 1) {
    const calls = Array.from({ length: times }, () => [notice]);
    expect(showSpy.mock.calls).toEqual(calls);
    expect(alertMock.mock.calls).toEqual(calls);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(sendMessageSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
    expect(net.unexpected).toEqual([]);
  }

  /** 照常发出（「发卡片」档）：卡片在前、&1 在后，不提示、不交还 */
  function expectSent(originalMethod: Mock) {
    expect(showSpy).not.toHaveBeenCalled();
    expect(alertMock).not.toHaveBeenCalled();
    expect(sendMessageSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
    expect(net.unexpected).toEqual([]);
    expect(sent).toHaveLength(2);
    expect(sent[1].startsWith("&1")).toBe(true);
    return { card: JSON.parse(sent[0]), event: JSON.parse(sent[1].slice(2)) };
  }

  /** 交还宿站：原文照旧交给宿站原生处理，不提示、不发 */
  function expectHandedBack(originalMethod: Mock, link: string) {
    expect(originalMethod).toHaveBeenCalledExactlyOnceWith(
      `@${link}`,
      undefined,
    );
    expect(showSpy).not.toHaveBeenCalled();
    expect(alertMock).not.toHaveBeenCalled();
    expect(sendSpy).not.toHaveBeenCalled();
    expect(sendMessageSpy).not.toHaveBeenCalled();
    expect(net.unexpected).toEqual([]);
  }

  /** 无 ID3 的 256 KiB MP3 头：两帧 192 kbps MPEG，缺标题歌手，会补读 128 B 尾 */
  function mp3HeadWithoutTags(): Uint8Array {
    const head = new Uint8Array(256 * 1024);
    const frame = new Uint8Array(626);
    frame[0] = 0xff;
    frame[1] = 0xfb;
    frame[2] = 11 << 4; // 192 kbps, 44100 Hz
    head.set(frame, 0);
    head.set(frame, 626);
    return head;
  }

  /** moov 在文件尾的 MP4 头：ftyp + 64 位 largesize 的 mdat 头，会补读尾部 */
  function mp4HeadWithMoovAtTail(mdatPayload: number): Uint8Array {
    const u32 = (n: number) => [
      (n >>> 24) & 0xff,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    ];
    const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
    const ftyp = [...u32(16), ...ascii("ftyp"), ...ascii("isom"), ...u32(0)];
    const mdatTotal = 16 + mdatPayload;
    const mdat = [
      ...u32(1),
      ...ascii("mdat"),
      ...u32(Math.floor(mdatTotal / 0x100000000)),
      ...u32(mdatTotal >>> 0),
    ];
    const head = new Uint8Array(256 * 1024);
    head.set([...ftyp, ...mdat], 0);
    return head;
  }

  beforeEach(() => {
    localStorage.clear();
    fresh();
  });

  afterEach(() => {
    delete window._alert;
    localStorage.clear();
  });

  describe("HLS 没开跨域（任一层列表直连被拦、代理 2xx）→「源站未开放跨域，房间里播不了」", () => {
    it("显式 .m3u8：直连被拦、代理读到；只读列表，不读分片、不读容器", async () => {
      const url = "https://no-cors.example.com/vod/movie.m3u8";
      net.direct(url, "blocked");
      net.proxy(url, { status: 200, body: VOD });

      expectBlocked(await at(url), CORS_NOTICE);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
        {
          route: "proxy",
          target: url,
          method: "GET",
          maxBytes: String(1024 * 1024),
        },
      ]);
    });

    it("显式 .m3u8：代理读到 1 MB 被截断也算读得到", async () => {
      const url = "https://no-cors.example.com/vod/huge.m3u8";
      net.direct(url, "blocked");
      net.proxy(url, {
        status: 200,
        body: VOD.slice(0, 40),
        headers: { "X-Proxy-Truncated": "1" },
      });

      expectBlocked(await at(url), CORS_NOTICE);
    });

    it("主列表开了跨域、子列表直连被拦而代理读到：也拦", async () => {
      const master = "https://cdn.example.com/hls/master.m3u8";
      const sub = "https://cdn.example.com/hls/720p/index.m3u8";
      net.direct(master, { status: 200, body: masterTo("720p/index.m3u8") });
      net.direct(sub, "blocked");
      net.proxy(sub, { status: 200, body: VOD });

      expectBlocked(await at(master), CORS_NOTICE);
    });

    it("无扩展名、代理 HEAD 判为 HLS：列表直连被拦、代理读到", async () => {
      const url = "https://stream.example.com/live/hls-endpoint";
      net.proxy(url, (req) =>
        req.method === "HEAD"
          ? {
              status: 200,
              headers: { "content-type": "application/vnd.apple.mpegurl" },
            }
          : { status: 200, body: VOD },
      );
      net.direct(url, "blocked");

      expectBlocked(await at(url), CORS_NOTICE);
      expect(net.requests.map((r) => `${r.route} ${r.method}`)).toEqual([
        "proxy HEAD",
        "direct GET",
        "proxy GET",
      ]);
    });
  });

  it("http:// 开头的列表：https 页面里直连被拦、代理读到 → 同一句提示", async () => {
    const url = "http://test-streams.example.com/x36xhzz/x36xhzz.m3u8";
    net.direct(url, "blocked");
    net.proxy(url, { status: 200, body: VOD });

    expectBlocked(await at(url), CORS_NOTICE);
  });

  describe("FLV 没开跨域（直连被拦、代理 2xx）→ 同一句提示，不跑 <video> 探测", () => {
    it("显式 .flv：两次请求，直连不带 Range，代理带 maxBytes=1 与 Range: bytes=0-0", async () => {
      const url = "https://media.example.org/live/concert.flv";
      net.direct(url, "blocked");
      net.proxy(url, {
        status: 206,
        body: new Uint8Array([0x46]),
        headers: { "Content-Range": "bytes 0-0/9000000" },
      });

      expectBlocked(await at(url), CORS_NOTICE);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
        {
          route: "proxy",
          target: url,
          method: "GET",
          range: "bytes=0-0",
          maxBytes: "1",
        },
      ]);
      expect(videoProbeSpy).not.toHaveBeenCalled();
      expect(media.created).toEqual([]);
    });

    it("无扩展名、代理 HEAD 判为 FLV：FLV 检查本身不超过两次请求", async () => {
      const url = "https://media.example.org/live/flv-endpoint";
      net.proxy(url, (req) =>
        req.method === "HEAD"
          ? { status: 200, headers: { "content-type": "video/x-flv" } }
          : { status: 200, body: new Uint8Array([0x46]) },
      );
      net.direct(url, "blocked");

      expectBlocked(await at(url), CORS_NOTICE);
      const flvCheck = net.requests.slice(1);
      expect(flvCheck).toEqual([
        { route: "direct", target: url, method: "GET" },
        {
          route: "proxy",
          target: url,
          method: "GET",
          range: "bytes=0-0",
          maxBytes: "1",
        },
      ]);
      expect(videoProbeSpy).not.toHaveBeenCalled();
      expect(media.created).toEqual([]);
    });
  });

  describe("显式 HLS / FLV 失效 →「直链已失效（状态码）」，仅直连确认；经代理的 geo-404 按读不到拦下", () => {
    it("显式 .m3u8 直连 404 / 410：不再经代理", async () => {
      for (const [status, notice] of [
        [404, GONE_404],
        [410, GONE_410],
      ] as const) {
        fresh();
        const url = "https://cdn.example.com/vod/missing.m3u8";
        net.direct(url, { status, body: "gone" });

        expectBlocked(await at(url), notice);
        expect(net.requests).toHaveLength(1);
      }
    });

    it("显式 .m3u8「直连被拦、代理 404」：geo-404 不再误判失效，按读不到拦下", async () => {
      const url = "https://no-cors.example.com/vod/missing.m3u8";
      net.direct(url, "blocked");
      net.proxy(url, { status: 404, body: "not found" });

      expectBlocked(await at(url), UNREADABLE_NOTICE);
    });

    it("主列表没开跨域（代理读到）、子列表直连 410：直连确认仍只提示失效", async () => {
      const master = "https://no-cors.example.com/hls/master.m3u8";
      net.direct(master, "blocked");
      net.proxy(master, { status: 200, body: masterTo("720p/index.m3u8") });
      net.direct("https://no-cors.example.com/hls/720p/index.m3u8", {
        status: 410,
      });

      expectBlocked(await at(master), GONE_410);
    });

    it("显式 .flv：直连 404 判失效；直连被拦后代理 410 是 geo-404，按读不到拦下；都不跑 <video>", async () => {
      const url = "https://media.example.org/live/ended.flv";

      net.direct(url, { status: 404 });
      expectBlocked(await at(url), GONE_404);
      expect(net.requests).toHaveLength(1);

      fresh();
      net.direct(url, "blocked");
      net.proxy(url, { status: 410 });
      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests).toHaveLength(2);
      expect(videoProbeSpy).not.toHaveBeenCalled();
      expect(media.created).toEqual([]);
    });
  });

  describe("带扩展名容器的头读拿到直连确认的 404 / 410 → 提示失效，括号里写实际状态码", () => {
    it(".mp3 头读直连 404", async () => {
      const url = "https://cdn.example.com/music/song.mp3";
      net.direct(url, { status: 404 });

      expectBlocked(await at(url), GONE_404);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET", range: HEAD_RANGE },
      ]);
    });

    it(".mp4 头读直连被拦、经代理 410（geo-404）：不误报失效，照常发出且时长取探测值", async () => {
      const url = "https://cdn.example.com/video/clip.mp4";
      media.durations.set(url, 240);
      net.direct(url, "blocked");
      net.proxy(url, { status: 410 });

      const { event } = expectSent(await at(url));
      expect(event).toMatchObject({ n: "clip", d: 240 });
      expect(net.requests[1]).toMatchObject({
        route: "proxy",
        range: HEAD_RANGE,
        maxBytes: String(256 * 1024),
      });
    });

    it(".m4a 的 <audio> 读到了时长，头读 410 仍判失效", async () => {
      const url = "https://cdn.example.com/music/old.m4a";
      media.durations.set(url, 200);
      net.direct(url, { status: 410 });

      expectBlocked(await at(url), GONE_410);
    });
  });

  describe("续读、尾读（打到跳转后的最终地址）拿到 404 / 410 → 照常发出、不提示", () => {
    it(".mp3 直连跟随了跳转：尾读请求 Response.url，拿到 410", async () => {
      const url = "https://short.example.com/dl/track.mp3";
      const finalUrl = "https://cdn2.example.com/signed/once.mp3?sig=1";
      const total = 4_000_000;
      media.durations.set(url, 215);
      net.direct(url, {
        status: 206,
        body: mp3HeadWithoutTags(),
        headers: { "Content-Range": `bytes 0-${256 * 1024 - 1}/${total}` },
        finalUrl,
      });
      net.direct(finalUrl, { status: 410 });

      const { card, event } = expectSent(await at(url));
      expect(net.requests[1]).toEqual({
        route: "direct",
        target: finalUrl,
        method: "GET",
        range: `bytes=${total - 128}-${total - 1}`,
      });
      expect(card.m).toBe(
        `m__4=0>track>example.com · MP3>${AUDIO_COVER}>${AUDIO_COLOR}>192`,
      );
      expect(event).toMatchObject({
        n: "track",
        r: "example.com · MP3",
        d: 215,
        s: "s://short.example.com/dl/track.mp3",
        o: "s://short.example.com/dl/track.mp3",
      });
    });

    it(".mp4 经代理跟随了跳转：尾读经代理请求 X-Final-Url，拿到 404", async () => {
      const url = "https://nocors.example.com/v/film.mp4";
      const finalUrl = "https://cdn2.example.com/signed/film.mp4?sig=2";
      const mdatPayload = 5_000_000;
      const total = 16 + 16 + mdatPayload + 4096;
      net.direct(url, "blocked");
      net.proxy(url, {
        status: 206,
        body: mp4HeadWithMoovAtTail(mdatPayload),
        headers: { "Content-Range": `bytes 0-${256 * 1024 - 1}/${total}` },
        finalUrl,
      });
      net.proxy(finalUrl, { status: 404 });

      const { card, event } = expectSent(await at(url));
      expect(net.requests[2]).toMatchObject({
        route: "proxy",
        target: finalUrl,
      });
      expect(card.m).toBe(
        `m__4=1>film>example.com · MP4>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>`,
      );
      expect(event).toMatchObject({ n: "film", d: 0 });
    });
  });

  describe("读不到 → 拦下「直链读取失败」；401 / 403 等非 2xx 状态照发的 13.9 例外", () => {
    it("显式 .m3u8 直连拿到 401 / 403 / 500（跨域是开的），代理也 403：双读不到，拦下", async () => {
      for (const status of [401, 403, 500]) {
        fresh();
        const url = "https://cdn.example.com/vod/movie.m3u8";
        net.direct(url, { status });
        net.proxy(url, { status: 403 });

        expectBlocked(await at(url), UNREADABLE_NOTICE, 1);
        expect(net.requests, String(status)).toHaveLength(2);
      }
    });

    it("显式 .m3u8 直连 200 但正文不是 m3u8（无媒体标签）：拦下「直链读取失败」", async () => {
      const url = "https://cdn.example.com/vod/not-a-playlist.m3u8";
      net.direct(url, { status: 200, body: "<html>index page</html>" });

      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests).toHaveLength(1);
    });

    it("显式 .m3u8 直连 503、代理读到：跨域是开的，照常发出且时长照算", async () => {
      const url = "https://cdn.example.com/vod/movie.m3u8";
      net.direct(url, { status: 503 });
      net.proxy(url, { status: 200, body: VOD });

      const { event } = expectSent(await at(url));
      expect(event).toMatchObject({ d: 126 });
    });

    it("显式 .m3u8 直连被拦、代理 403（含代理拒绝内网地址）或代理也 reject：读不到，拦下", async () => {
      for (const proxyReply of [{ status: 403 }, "blocked"] as const) {
        fresh();
        const url = "https://10.0.0.8/live/movie.m3u8";
        net.direct(url, "blocked");
        net.proxy(url, proxyReply);

        expectBlocked(await at(url), UNREADABLE_NOTICE);
        expect(net.requests, JSON.stringify(proxyReply)).toHaveLength(2);
      }
    });

    it("显式 .flv 直连拿到 401 / 403 / 503：一次请求后照发 d: 0，不跑 <video>", async () => {
      for (const status of [401, 403, 503]) {
        fresh();
        const url = "https://media.example.org/live/concert.flv";
        net.direct(url, { status });

        const { event } = expectSent(await at(url));
        expect(event, String(status)).toMatchObject({
          d: 0,
          s: "s://media.example.org/live/concert.flv",
        });
        expect(net.requests, String(status)).toHaveLength(1);
        expect(videoProbeSpy, String(status)).not.toHaveBeenCalled();
      }
    });

    it("显式 .flv 直连被拦、代理 403 照发 d: 0；代理也 reject（双拒）按读不到拦下", async () => {
      const url = "https://media.example.org/live/concert.flv";
      net.direct(url, "blocked");
      net.proxy(url, { status: 403 });
      const { event } = expectSent(await at(url));
      expect(event).toMatchObject({ d: 0 });
      expect(net.requests).toHaveLength(2);

      fresh();
      net.direct(url, "blocked");
      net.proxy(url, "blocked");
      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests).toHaveLength(2);
    });

    it(".mp4 头读直连 403、代理 403：照发", async () => {
      const url = "https://cdn.example.com/video/clip.mp4";
      net.direct(url, { status: 403 });
      net.proxy(url, { status: 403 });

      const { event } = expectSent(await at(url));
      expect(event).toMatchObject({ n: "clip", d: 0 });
    });

    it("无扩展名、代理 HEAD 判为 HLS：列表直连被拦、代理也读不到 → 拦下「直链读取失败」", async () => {
      const url = "https://stream.example.com/live/hls-dead";
      net.proxy(url, (req) =>
        req.method === "HEAD"
          ? {
              status: 200,
              headers: { "content-type": "application/vnd.apple.mpegurl" },
            }
          : { status: 403 },
      );
      net.direct(url, "blocked");

      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests.map((r) => `${r.route} ${r.method}`)).toEqual([
        "proxy HEAD",
        "direct GET",
        "proxy GET",
      ]);
    });
  });

  describe("无扩展名失效 → 照旧交还宿站、不提示", () => {
    it("无扩展名 HLS 列表直连 404", async () => {
      const url = "https://stream.example.com/live/hls-gone";
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "application/x-mpegURL" },
      });
      net.direct(url, { status: 404 });

      expectHandedBack(await at(url), url);
    });

    it("无扩展名 FLV：直连 410 照旧交还宿站；直连被拦后代理 404 是 geo-404，按读不到拦下", async () => {
      const url = "https://media.example.org/live/flv-gone";
      const flvHead = {
        status: 200,
        headers: { "content-type": "video/x-flv" },
      };

      net.proxy(url, flvHead);
      net.direct(url, { status: 410 });
      expectHandedBack(await at(url), url);

      fresh();
      net.proxy(url, (req) =>
        req.method === "HEAD" ? flvHead : { status: 404 },
      );
      net.direct(url, "blocked");
      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(videoProbeSpy).not.toHaveBeenCalled();
    });

    it("无扩展名音频的容器头读 404：不判失效，照常发出", async () => {
      const url = "https://cdn.example.com/media/a1b2c3d4e5f6a7b8";
      media.durations.set(url, 210);
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
      net.direct(url, { status: 404 });

      const { event } = expectSent(await at(url));
      expect(event).toMatchObject({
        d: 210,
        s: "s://cdn.example.com/media/a1b2c3d4e5f6a7b8#ext=.mp3",
      });
    });
  });

  describe("超时", () => {
    it("读播放列表或 FLV 检查超时：照旧提示超时、不发、不交还", async () => {
      vi.useFakeTimers();
      const cases: Array<[string, () => void]> = [
        [
          "https://slow.example.com/vod/movie.m3u8",
          () => net.direct("https://slow.example.com/vod/movie.m3u8", "hang"),
        ],
        [
          "https://slow.example.com/live/a.flv",
          () => net.direct("https://slow.example.com/live/a.flv", "hang"),
        ],
        [
          "https://slow.example.com/live/b.flv",
          () => {
            net.direct("https://slow.example.com/live/b.flv", "blocked");
            net.proxy("https://slow.example.com/live/b.flv", "hang");
          },
        ],
      ];
      for (const [url, arrange] of cases) {
        fresh();
        arrange();
        const originalMethod = vi.fn();
        const pending = InputPlatformAnalysis.Analysis(
          `@${url}`,
          originalMethod,
        );
        await vi.advanceTimersByTimeAsync(8000);
        await pending;

        expectBlocked(originalMethod, TIMEOUT_NOTICE);
      }
    });

    it("读容器标签超时：照常发出、不提示（没拿到状态码就不判失效）", async () => {
      vi.useFakeTimers();
      const url = "https://slow.example.com/music/song.mp3";
      media.durations.set(url, 180);
      net.direct(url, "hang");

      const originalMethod = vi.fn();
      const pending = InputPlatformAnalysis.Analysis(`@${url}`, originalMethod);
      await vi.advanceTimersByTimeAsync(8000);
      await pending;

      const { event } = expectSent(originalMethod);
      expect(event).toMatchObject({ d: 180 });
    });

    it("不读容器的格式（WAV / AAC / WEBA / WebM / MKV）不为查失效多发请求", async () => {
      for (const [ext, tag] of [
        ["wav", "audio"],
        ["aac", "audio"],
        ["weba", "audio"],
        ["webm", "video"],
        ["mkv", "video"],
      ] as const) {
        fresh();
        const url = `https://cdn.example.com/media/sample.${ext}`;
        media.durations.set(url, 90);

        const { event } = expectSent(await at(url));
        expect(event, ext).toMatchObject({ d: 90 });
        expect(net.requests, ext).toEqual([]);
        expect(
          media.created.map((m) => m.tag),
          ext,
        ).toEqual([tag]);
      }
    });
  });

  describe("各档位、私聊、连点：都不发任何消息、不交还，每次都提示", () => {
    const corsUrl = "https://no-cors.example.com/vod/movie.m3u8";
    const goneUrl = "https://cdn.example.com/music/song.mp3";
    const arrangeCors = () => {
      net.direct(corsUrl, "blocked");
      net.proxy(corsUrl, { status: 200, body: VOD });
    };
    const arrangeGone = () => {
      net.direct(goneUrl, { status: 404 });
    };

    it("「发卡片」「静默」「批量总结」三个播报档位", async () => {
      for (const mode of ["card", "silent", "summary"] as const) {
        for (const [url, arrange, notice] of [
          [corsUrl, arrangeCors, CORS_NOTICE],
          [goneUrl, arrangeGone, GONE_404],
        ] as const) {
          fresh();
          setMode(mode);
          arrange();
          expectBlocked(await at(url), notice);
        }
      }
    });

    it("私聊输入框（t=1）：同步返回 false、清空输入框，之后也不交还宿站", async () => {
      for (const [url, arrange, notice] of [
        [corsUrl, arrangeCors, CORS_NOTICE],
        [goneUrl, arrangeGone, GONE_404],
      ] as const) {
        fresh();
        setMode("card");
        arrange();
        const valSpy = vi.fn();
        (window as any).moveinput = { val: valSpy };
        const analysisSpy = vi.spyOn(InputPlatformAnalysis, "Analysis");
        const originalMethod = vi.fn();

        const ret = Input_Behavior_Module.changedOriginalMoveInputDo(
          originalMethod,
          vi.fn(),
          vi.fn(async () => {}),
          `@${url}`,
          1,
        );
        expect(ret).toBe(false);
        expect(valSpy).toHaveBeenCalledWith("");
        expect(analysisSpy).toHaveBeenCalledOnce();
        await analysisSpy.mock.results[0].value;

        expectBlocked(originalMethod, notice);
        delete (window as any).moveinput;
      }
    });

    it("同一个链接连 @ 两次：弹两次、都不发", async () => {
      for (const [url, arrange, notice] of [
        [corsUrl, arrangeCors, CORS_NOTICE],
        [goneUrl, arrangeGone, GONE_404],
      ] as const) {
        fresh();
        arrange();
        const originalMethod = vi.fn();
        await InputPlatformAnalysis.Analysis(`@${url}`, originalMethod);
        await InputPlatformAnalysis.Analysis(`@${url}`, originalMethod);

        expectBlocked(originalMethod, notice, 2);
      }
    });
  });

  describe("开了跨域的照常发出，报文不变", () => {
    it("开了跨域的点播 m3u8：直连读到，照常发出", async () => {
      const url = "https://cdn.example.com/vod/movie.m3u8";
      net.direct(url, { status: 200, body: VOD });

      const { card, event } = expectSent(await at(url));
      expect(card.m).toBe(
        `m__4=1>movie>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>2分钟 6秒`,
      );
      expect(event).toMatchObject({ d: 126 });
      expect(net.requests).toHaveLength(1);
    });

    function buildFlvBytes(durationSec?: number): Uint8Array {
      const amfStr = (s: string) => {
        const b = Array.from(new TextEncoder().encode(s));
        return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
      };
      const payload: number[] = [
        0x02,
        ...amfStr("onMetaData"),
        0x08,
        0,
        0,
        0,
        durationSec === undefined ? 0 : 1,
      ];
      if (durationSec !== undefined) {
        const buf = new ArrayBuffer(8);
        new DataView(buf).setFloat64(0, durationSec, false);
        payload.push(...amfStr("duration"), 0x00, ...new Uint8Array(buf));
      }
      payload.push(0x00, 0x00, 0x09);
      const len = payload.length;
      return new Uint8Array([
        0x46,
        0x4c,
        0x56,
        0x01,
        0x05,
        0,
        0,
        0,
        9,
        0,
        0,
        0,
        0,
        18,
        (len >> 16) & 0xff,
        (len >> 8) & 0xff,
        len & 0xff,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...payload,
      ]);
    }

    it("开了跨域的点播 FLV：从直连响应头解出真实时长（整数秒），不再发 d: 0", async () => {
      const url = "https://media.example.org/vod/bbb.flv";
      net.direct(url, { status: 200, body: buildFlvBytes(33.033) });

      const { card, event } = expectSent(await at(url));
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
      ]);
      expect(videoProbeSpy).not.toHaveBeenCalled();
      expect(card.m).toBe(
        `m__4=1>bbb>example.org · FLV>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>33秒`,
      );
      expect(event).toMatchObject({ n: "bbb", r: "example.org · FLV", d: 33 });
    });

    it("开了跨域的直播 FLV（onMetaData duration=0 或无 duration）：按 21600s 直播流发出", async () => {
      const url = "https://media.example.org/live/stream";
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "video/x-flv" },
      });
      net.direct(url, { status: 200, body: buildFlvBytes(0) });

      const { card, event } = expectSent(await at(url));
      expect(card.m).toBe(
        `m__4=1>example.org · 直播流>直播 · example.org>${LIVE_COVER}>${LIVE_COLOR}>>1080>>6小时`,
      );
      expect(event).toMatchObject({
        d: LIVE_STREAM_DEFAULT_DURATION,
        r: "直播 · example.org",
        s: "s://media.example.org/live/stream#ext=.flv",
      });
    });
  });

  describe("14.3 误伤修复：# 片段剥离与无后缀 opus 尾缀", () => {
    it("无后缀 m3u8 带 #t=30 片段：playbackUrl 剥片段补 #ext=.m3u8，&1 的 s/o 各司其职（o 保留原始 URL）", async () => {
      const url = "https://cdn.example.com/live/concert#t=30";
      // HEAD 判型（无后缀走代理 HEAD）与列表直读都按带片段的原始地址请求
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
      net.direct(url, { status: 200, body: VOD });

      const { card, event } = expectSent(await at(url));
      expect(net.requests).toEqual([
        { route: "proxy", target: url, method: "HEAD" },
        { route: "direct", target: url, method: "GET" },
      ]);
      expect(card.m).toBe(
        `m__4=1>concert>example.com · HLS>${VIDEO_COVER}>${VIDEO_COLOR}>>1080>>2分钟 6秒`,
      );
      expect(event).toMatchObject({
        n: "concert",
        r: "example.com · HLS",
        d: 126,
        s: "s://cdn.example.com/live/concert#ext=.m3u8",
        o: "s://cdn.example.com/live/concert#t=30",
      });
    });

    it("无后缀 opus MIME（audio/ogg; codecs=opus）：补 #ext=.ogg 而不是误贴 .mp3", async () => {
      const url = "https://cdn.example.com/audio/voice";
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "audio/ogg; codecs=opus" },
      });
      media.durations.set(url, 185);
      // 容器头读（ogg family）直连 404：无扩展名不判失效，照常发出
      net.direct(url, { status: 404 });

      const { card, event } = expectSent(await at(url));
      expect(net.requests).toEqual([
        { route: "proxy", target: url, method: "HEAD" },
        {
          route: "direct",
          target: url,
          method: "GET",
          range: HEAD_RANGE,
        },
      ]);
      expect(card.m).toBe(
        `m__4=0>voice>example.com · OPUS>${AUDIO_COVER}>${AUDIO_COLOR}>320`,
      );
      expect(event).toMatchObject({
        n: "voice",
        r: "example.com · OPUS",
        d: 185,
        s: "s://cdn.example.com/audio/voice#ext=.ogg",
        o: "s://cdn.example.com/audio/voice",
      });
    });
  });

  describe("14.3 短链解析挂起：Analysis 装配层不丢 await（AC4）", () => {
    afterEach(() => {
      delete (window as any).moveinput;
    });

    it("GM 短链请求连接僵死：拦截即同步清空输入，~16 秒整体兜底后才进入探测管线，期间零发送零泄露", async () => {
      vi.useFakeTimers();
      const shortUrl = "https://163cn.tv/stuck789";
      // GM 任何回调都不触发（缺失 timeout 字段时的原缺陷形态）；代理解析若被触达也挂起
      vi.stubGlobal(
        "GM_xmlhttpRequest",
        vi.fn(() => {}),
      );
      net.proxy(shortUrl, (req) =>
        req.method === "HEAD"
          ? // 兜底返回原 URL 后的探测 HEAD：非媒体页面，照旧交还宿站
            {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }
          : "hang",
      );

      // 走真实拦截入口（moveinputDo 代理）：同步清空输入框、同步返回 false，Analysis 真链路挂起
      const valSpy = vi.fn();
      (window as any).moveinput = { val: valSpy };
      const originalMethod = vi.fn();
      const ret = Input_Behavior_Module.changedOriginalMoveInputDo(
        originalMethod,
        vi.fn(),
        vi.fn(async () => {}),
        `@${shortUrl}`,
        1,
      );

      expect(ret).toBe(false);
      expect(valSpy).toHaveBeenCalledExactlyOnceWith("");
      expect(originalMethod).not.toHaveBeenCalled();
      expect(sendSpy).not.toHaveBeenCalled();
      expect(net.requests).toEqual([]);

      // 整体兜底到点前：Analysis 一直挂起，不发点播、不交还宿站（无泄露）
      await vi.advanceTimersByTimeAsync(15999);
      expect(originalMethod).not.toHaveBeenCalled();
      expect(sendSpy).not.toHaveBeenCalled();
      expect(sendMessageSpy).not.toHaveBeenCalled();
      expect(net.requests).toEqual([]);

      // ~16 秒整体兜底返回原 URL，探测管线照常发出 HEAD
      await vi.advanceTimersByTimeAsync(1);
      expect(net.requests).toEqual([
        { route: "proxy", target: shortUrl, method: "HEAD" },
      ]);
      expect(net.unexpected).toEqual([]);

      // 探测判为非媒体：原文交还宿站（正常透传，不是泄露），全程零点播、零提示
      expect(originalMethod).toHaveBeenCalledExactlyOnceWith(`@${shortUrl}`, 1);
      expect(sendSpy).not.toHaveBeenCalled();
      expect(sendMessageSpy).not.toHaveBeenCalled();
      expect(showSpy).not.toHaveBeenCalled();
      expect(alertMock).not.toHaveBeenCalled();
    });
  });

  describe("明确不支持的媒体格式 → 直接拦下提示、不发消息也不交还宿站", () => {
    it("显式不支持扩展名（.mpd / .wma / .wmv / .avi / .rmvb / .midi）：零网络请求直接提示", async () => {
      for (const [ext, label] of [
        ["mpd", "MPD"],
        ["wma", "WMA"],
        ["wmv", "WMV"],
        ["avi", "AVI"],
        ["rmvb", "RMVB"],
        ["midi", "MIDI"],
      ] as const) {
        fresh();
        const url = `https://cdn.example.com/media/file.${ext}`;
        expectBlocked(await at(url), `房间暂不支持播放该格式（${label}）`);
        expect(net.requests, ext).toEqual([]);
      }
    });

    it("无扩展名但返回不支持媒体 MIME（DASH / WMA）：拦下提示", async () => {
      const url = "https://cdn.example.com/stream/dash-manifest";
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "application/dash+xml" },
      });
      expectBlocked(await at(url), "房间暂不支持播放该格式（DASH）");

      fresh();
      const wmaUrl = "https://cdn.example.com/stream/legacy-audio";
      net.proxy(wmaUrl, {
        status: 200,
        headers: { "content-type": "audio/x-ms-wma" },
      });
      expectBlocked(await at(wmaUrl), "房间暂不支持播放该格式（WMA）");
    });

    it("普通网页链接与 .ts 代码文件链接不误拦，照旧交还宿站", async () => {
      const pageUrl = "https://example.com/article";
      net.proxy(pageUrl, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
      expectHandedBack(await at(pageUrl), pageUrl);

      fresh();
      const tsUrl = "https://github.com/org/repo/blob/main/index.ts";
      net.proxy(tsUrl, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
      expectHandedBack(await at(tsUrl), tsUrl);
    });
  });

  describe("FLV 直连 2xx 但开头解不出 FLV → 拦下「直链内容异常，房间里播不了」", () => {
    it("显式 .flv：直连 200、开头不是 FLV，零点播报文、不跑 <video>、不发卡片", async () => {
      const url = "https://media.example.org/live/concert.flv";
      net.direct(url, {
        status: 200,
        body: new Uint8Array([0x46, 0x4c, 0x56]),
      });

      expectBlocked(await at(url), INVALID_NOTICE);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
      ]);
      expect(videoProbeSpy).not.toHaveBeenCalled();
      expect(media.created).toEqual([]);
    });

    it("无扩展名 FLV：HEAD 判型后直连 200、内容非 FLV，同样拦下（不再发 d: 0 补 #ext=.flv）", async () => {
      const url = "https://media.example.org/live/flv-endpoint";
      net.proxy(url, {
        status: 200,
        headers: { "content-type": "video/x-flv" },
      });
      net.direct(url, { status: 200, body: new Uint8Array([0x30]) });

      expectBlocked(await at(url), INVALID_NOTICE);
      expect(net.requests.map((r) => `${r.route} ${r.method}`)).toEqual([
        "proxy HEAD",
        "direct GET",
      ]);
      expect(videoProbeSpy).not.toHaveBeenCalled();
    });
  });

  describe("无扩展名直链 HEAD 被拒（429 / 500 / 502 / 503）→ 降级 Range: bytes=0-0 GET", () => {
    it("HEAD 429 / 502：第二次请求是带 Range 的 GET，判型后照常发出", async () => {
      for (const status of [429, 502]) {
        fresh();
        const url = "https://cdn.example.com/media/rate-limited";
        media.durations.set(url, 210);
        net.proxy(url, (req): Reply => {
          if (req.method === "HEAD") {
            return { status, headers: { "retry-after": "60" } };
          }
          return {
            status: 206,
            headers: {
              "content-type": "audio/aac",
              "content-range": "bytes 0-0/2048",
            },
          };
        });

        const { event } = expectSent(await at(url));
        expect(net.requests, String(status)).toEqual([
          { route: "proxy", target: url, method: "HEAD" },
          {
            route: "proxy",
            target: url,
            method: "GET",
            range: "bytes=0-0",
            maxBytes: "1",
          },
        ]);
        expect(event, String(status)).toMatchObject({ d: 210 });
      }
    });
  });

  describe("直连 m3u8 超 1 MiB → 按读不到拦下「直链读取失败」", () => {
    it("显式 .m3u8 直连 2xx、content-length 超 1 MiB：读前拒读、零代理请求", async () => {
      const url = "https://cdn.example.com/vod/huge.m3u8";
      net.direct(url, {
        status: 200,
        body: VOD,
        headers: { "content-length": String(1024 * 1024 + 1) },
      });

      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
      ]);
    });

    it("显式 .m3u8 直连 2xx、无长度声明但实读超 1 MiB：读满即 cancel、不经代理", async () => {
      const url = "https://cdn.example.com/vod/unbounded.m3u8";
      net.direct(url, {
        status: 200,
        body: new Uint8Array(1024 * 1024 + 4096).fill(0x61),
      });

      expectBlocked(await at(url), UNREADABLE_NOTICE);
      expect(net.requests).toEqual([
        { route: "direct", target: url, method: "GET" },
      ]);
    });
  });
});

describe("Entry 7 端到端：聊天卡片 ≤ 10 KiB WebP 预览图与双封面隔离（覆盖矩阵全部 8 行）", () => {
  const OrigURL = globalThis.URL;
  beforeEach(() => {
    resetWebpCanvasExportSupportCache();
  });
  afterEach(() => {
    resetWebpCanvasExportSupportCache();
  });
  const WEBP_PREFIX = "data:image/webp;base64,";
  const makeWebp = (len = 2048) =>
    WEBP_PREFIX + "W".repeat(Math.max(0, len - WEBP_PREFIX.length));
  const FAKE_JPEG = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9,
  ]);
  const makeMp3WithCover = (title: string, artist: string, img: Uint8Array) => {
    const makeFrame = (id: string, payload: Uint8Array) =>
      concatBytes(
        ascii(id),
        u32be(payload.byteLength),
        new Uint8Array([0, 0]),
        payload,
      );
    const apicPayload = concatBytes(
      new Uint8Array([0]), // latin1
      ascii("image/jpeg"),
      new Uint8Array([0]),
      new Uint8Array([3]), // Front Cover
      new Uint8Array([0]), // empty desc
      img,
    );
    const body = concatBytes(
      makeFrame("TIT2", concatBytes(new Uint8Array([3]), enc.encode(title))),
      makeFrame("TPE1", concatBytes(new Uint8Array([3]), enc.encode(artist))),
      makeFrame("APIC", apicPayload),
    );
    const header = concatBytes(
      ascii("ID3"),
      new Uint8Array([3, 0, 0]),
      synchsafe(body.byteLength),
    );
    return concatBytes(header, body);
  };
  const makeM4aWithCover = (title: string, artist: string, img: Uint8Array) => {
    const ftyp = isoBox("ftyp", ascii("M4A "), u32be(0), ascii("M4A isom"));
    const ilst = isoBox(
      "ilst",
      makeIlstText("©nam", title),
      makeIlstText("©ART", artist),
      makeIlstCovr(img, 13),
    );
    const moov = isoBox("moov", isoBox("udta", isoBox("meta", u32be(0), ilst)));
    return concatBytes(ftyp, moov);
  };
  const makeFlacWithCover = (
    title: string,
    artist: string,
    img: Uint8Array,
  ) => {
    const streaminfo = new Uint8Array(34);
    streaminfo[10] = (44100 >> 12) & 0xff;
    streaminfo[11] = (44100 >> 4) & 0xff;
    streaminfo[12] = ((44100 & 0xf) << 4) | 0x02;
    streaminfo[13] = 0x70;
    const totalSamples = 44100 * 180;
    streaminfo[14] = (totalSamples >>> 24) & 0xff;
    streaminfo[15] = (totalSamples >>> 16) & 0xff;
    streaminfo[16] = (totalSamples >>> 8) & 0xff;
    streaminfo[17] = totalSamples & 0xff;

    const c1 = enc.encode(`TITLE=${title}`);
    const c2 = enc.encode(`ARTIST=${artist}`);
    const vendor = ascii("test");
    const vorbis = concatBytes(
      u32le(vendor.byteLength),
      vendor,
      u32le(2),
      u32le(c1.byteLength),
      c1,
      u32le(c2.byteLength),
      c2,
    );
    const mime = ascii("image/jpeg");
    const picture = concatBytes(
      u32be(3), // Front Cover
      u32be(mime.byteLength),
      mime,
      u32be(0),
      u32be(500),
      u32be(500),
      u32be(24),
      u32be(0),
      u32be(img.byteLength),
      img,
    );
    const block = (type: number, last: boolean, data: Uint8Array) =>
      concatBytes(
        new Uint8Array([
          (last ? 0x80 : 0) | type,
          (data.byteLength >>> 16) & 0xff,
          (data.byteLength >>> 8) & 0xff,
          data.byteLength & 0xff,
        ]),
        data,
      );
    return concatBytes(
      ascii("fLaC"),
      block(0, false, streaminfo),
      block(4, false, vorbis),
      block(6, true, picture),
    );
  };
  const makeRangeResponse = (
    bytes: Uint8Array,
    totalSize = bytes.byteLength,
  ): Response => {
    let sent = false;
    const body = {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: bytes };
        },
        cancel: async () => {},
        releaseLock: () => {},
      }),
      cancel: async () => {},
    };
    const headersMap: Record<string, string> = {
      "content-range": `bytes 0-${bytes.byteLength - 1}/${totalSize}`,
      "content-length": String(bytes.byteLength),
    };
    return {
      ok: true,
      status: 206,
      headers: { get: (k: string) => headersMap[k.toLowerCase()] ?? null },
      body,
    } as unknown as Response;
  };

  interface PreviewTestEnv {
    sent: string[];
    sentMessages: string[];
    showSpy: Mock;
    setMode: (mode: "card" | "silent" | "summary") => void;
    createdVideos: Array<{
      crossOrigin: string | null;
      src: string;
      currentTimeHistory: number[];
      cleaned: boolean;
    }>;
    hlsLoadedSources: string[];
    revokeUrlSpy: Mock;
    createUrlSpy: Mock;
  }

  function setupPreviewEnv(
    opts: {
      webpOutput?: (
        canvas: { width: number; height: number },
        quality?: number,
      ) => string;
      imageBehavior?: "ok" | "error";
      imageSize?: [number, number];
      probeDuration?: number;
      videoPreviewBehavior?:
        "ok" | "error" | "taint" | "zero" | "hang" | "delayed";
      videoDelayMs?: number;
      videoSize?: [number, number];
      hlsBehavior?: "ok" | "fatal" | "zero" | "hang";
    } = {},
  ): PreviewTestEnv {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    let currentMode: "card" | "silent" | "summary" = "card";
    vi.spyOn(PluginSettings, "getPluginSetting").mockImplementation(
      () => ({ announceMode: currentMode }) as any,
    );

    const sent: string[] = [];
    const sentMessages: string[] = [];
    vi.spyOn(Socket.prototype, "send").mockImplementation((msg: string) => {
      sent.push(msg);
    });
    vi.spyOn(Socket.prototype, "sendMessage").mockImplementation(
      (msg: string) => {
        sentMessages.push(msg);
      },
    );
    const showSpy = vi.spyOn(ShowMessage, "show").mockImplementation(() => {});

    let blobSeq = 0;
    const createUrlSpy = vi.fn(() => `blob:https://iirose.com/e7-${++blobSeq}`);
    const revokeUrlSpy = vi.fn();
    class StubURL extends OrigURL {
      static createObjectURL = createUrlSpy;
      static revokeObjectURL = revokeUrlSpy;
    }
    vi.stubGlobal("URL", StubURL);

    const [imgW, imgH] = opts.imageSize ?? [500, 500];
    class FakeImage {
      naturalWidth = imgW;
      naturalHeight = imgH;
      width = imgW;
      height = imgH;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(v: string) {
        if (!v) return;
        queueMicrotask(() => {
          if (opts.imageBehavior === "error") this.onerror?.();
          else this.onload?.();
        });
      }
    }
    vi.stubGlobal("Image", FakeImage);

    const createdVideos: PreviewTestEnv["createdVideos"] = [];
    const origCreateElement = document.createElement.bind(document);
    const webpOutput = opts.webpOutput ?? (() => makeWebp(2048));

    vi.spyOn(document, "createElement").mockImplementation(((
      tag: string,
      elOpts?: ElementCreationOptions,
    ) => {
      if (tag === "canvas") {
        const fakeCanvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
            drawImage: vi.fn(),
          }),
          toDataURL: (_mime?: string, quality?: number) => {
            if (fakeCanvas.width === 1 && fakeCanvas.height === 1) {
              return webpOutput(fakeCanvas, quality);
            }
            if (opts.videoPreviewBehavior === "taint") {
              const err = new Error("Tainted canvases may not be exported");
              err.name = "SecurityError";
              throw err;
            }
            return webpOutput(fakeCanvas, quality);
          },
        };
        return fakeCanvas as unknown as HTMLCanvasElement;
      }

      if (tag === "audio") {
        const fakeAudio: any = {
          muted: false,
          preload: "",
          duration: opts.probeDuration ?? 180,
          onloadedmetadata: null,
          onerror: null,
          pause: vi.fn(),
          removeAttribute: vi.fn(),
          load: vi.fn(),
          set src(v: string) {
            if (v) queueMicrotask(() => fakeAudio.onloadedmetadata?.());
          },
        };
        return fakeAudio;
      }

      if (tag === "video") {
        const listeners = new Map<string, Set<EventListener>>();
        const record = {
          crossOrigin: null as string | null,
          src: "",
          currentTimeHistory: [] as number[],
          cleaned: false,
        };
        const [vidW, vidH] =
          opts.videoPreviewBehavior === "zero" || opts.hlsBehavior === "zero"
            ? [0, 0]
            : (opts.videoSize ?? [640, 360]);
        let currentTime = 0;
        const emit = (type: string) => {
          for (const cb of Array.from(listeners.get(type) ?? [])) {
            cb(new Event(type));
          }
        };
        const fakeVideo: any = {
          muted: false,
          playsInline: false,
          preload: "",
          duration: opts.probeDuration ?? 120,
          videoWidth: vidW,
          videoHeight: vidH,
          readyState: 0,
          onloadedmetadata: null,
          onerror: null,
          get crossOrigin() {
            return record.crossOrigin;
          },
          set crossOrigin(v: string | null) {
            record.crossOrigin = v;
          },
          get currentTime() {
            return currentTime;
          },
          set currentTime(v: number) {
            currentTime = v;
            record.currentTimeHistory.push(v);
            const fireSeek = () => {
              fakeVideo.readyState = 2;
              emit("seeked");
            };
            if (opts.videoPreviewBehavior === "delayed") {
              setTimeout(fireSeek, opts.videoDelayMs ?? 500);
            } else {
              queueMicrotask(fireSeek);
            }
          },
          addEventListener: (type: string, cb: EventListener) => {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(cb);
          },
          removeEventListener: (type: string, cb: EventListener) => {
            listeners.get(type)?.delete(cb);
          },
          pause: vi.fn(),
          removeAttribute: vi.fn((attr: string) => {
            if (attr === "src") record.cleaned = true;
          }),
          load: vi.fn(),
          _emit: emit,
          get src() {
            return record.src;
          },
          set src(v: string) {
            record.src = v;
            if (!v) return;
            // 时长探测走 onloadedmetadata（不设 crossOrigin）；抽帧设 crossOrigin="anonymous"
            if (record.crossOrigin !== "anonymous") {
              queueMicrotask(() => fakeVideo.onloadedmetadata?.());
              return;
            }
            const behavior = opts.videoPreviewBehavior ?? "ok";
            if (behavior === "hang") return;
            if (behavior === "error") {
              queueMicrotask(() => emit("error"));
              return;
            }
            queueMicrotask(() => {
              fakeVideo.readyState = 1;
              emit("loadedmetadata");
              if (record.currentTimeHistory.length === 0) {
                fakeVideo.readyState = 2;
                emit("loadeddata");
              }
            });
          },
        };
        createdVideos.push(record);
        return fakeVideo;
      }

      return origCreateElement(tag, elOpts);
    }) as typeof document.createElement);

    const hlsLoadedSources: string[] = [];
    if (opts.hlsBehavior) {
      const hlsBehavior = opts.hlsBehavior;
      class FakeHls {
        static Events = { ERROR: "hlsError" };
        static isSupported = () => true;
        private video: any;
        private onErr?: (ev: string, data?: { fatal?: boolean }) => void;
        on = vi.fn((ev: string, cb: any) => {
          if (ev === "hlsError") this.onErr = cb;
        });
        off = vi.fn();
        attachMedia = vi.fn((v: any) => {
          this.video = v;
        });
        loadSource = vi.fn((src: string) => {
          hlsLoadedSources.push(src);
          if (hlsBehavior === "hang") return;
          if (hlsBehavior === "fatal") {
            queueMicrotask(() => this.onErr?.("hlsError", { fatal: true }));
            return;
          }
          queueMicrotask(() => {
            this.video.readyState = 1;
            this.video._emit("loadedmetadata");
            if (this.video.currentTime === 0) {
              this.video.readyState = 2;
              this.video._emit("loadeddata");
            }
          });
        });
        stopLoad = vi.fn();
        detachMedia = vi.fn();
        destroy = vi.fn();
      }
      (window as any).Hls = FakeHls;
    }

    return {
      sent,
      sentMessages,
      showSpy,
      setMode: (m) => {
        currentMode = m;
      },
      createdVideos,
      hlsLoadedSources,
      revokeUrlSpy,
      createUrlSpy,
    };
  }

  it("buildDirectMediaData：透传 cardCover 且不污染 cover（空白 cardCover 省略）", () => {
    const webp = makeWebp(1024);
    const data = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/song.mp3",
        originalInput: "@https://cdn.example.com/song.mp3",
      },
      resolvedUrl: "https://cdn.example.com/song.mp3",
      probeResult: {
        isMedia: true,
        type: "music",
        duration: 180,
        format: "mp3",
      },
      cardCover: webp,
    });
    expect(data.cardCover).toBe(webp);
    expect(data.cover).toBe(AUDIO_COVER);

    const blank = InputPlatformAnalysis.buildDirectMediaData({
      extracted: {
        url: "https://cdn.example.com/song.mp3",
        originalInput: "@https://cdn.example.com/song.mp3",
      },
      resolvedUrl: "https://cdn.example.com/song.mp3",
      probeResult: {
        isMedia: true,
        type: "music",
        duration: 180,
        format: "mp3",
      },
      cardCover: "   ",
    });
    expect("cardCover" in blank).toBe(false);
    expect(blank.cover).toBe(AUDIO_COVER);
  });

  it("矩阵行 1（音频内嵌封面）：MP3 / M4A / FLAC 在 card 与 summary 档输出 WebP 卡片封面、&1 仍用默认 HTTPS 封面，不多发请求；封面损坏或超限静默回退", async () => {
    const samples: Array<[string, Uint8Array, "card" | "summary"]> = [
      [
        "https://cdn.example.com/track.mp3",
        makeMp3WithCover("夜曲", "周杰伦", FAKE_JPEG),
        "card",
      ],
      [
        "https://cdn.example.com/track.m4a",
        makeM4aWithCover("晴天", "周杰伦", FAKE_JPEG),
        "summary",
      ],
      [
        "https://cdn.example.com/track.flac",
        makeFlacWithCover("稻香", "周杰伦", FAKE_JPEG),
        "card",
      ],
    ];

    for (const [url, bytes, mode] of samples) {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv();
      env.setMode(mode);
      const fetchMock = vi.fn().mockResolvedValueOnce(makeRangeResponse(bytes));
      vi.stubGlobal("fetch", fetchMock);

      await InputPlatformAnalysis.Analysis(`@${url}`, vi.fn());

      expect(fetchMock, url).toHaveBeenCalledTimes(1);
      expect(env.sent, url).toHaveLength(2);
      const card = JSON.parse(env.sent[0]);
      const event = JSON.parse(env.sent[1].slice(2));
      expect(card.m, url).toContain(`>${makeWebp(2048)}>`);
      expect(event.c, url).toBe("s://r.iirose.com/i/26/12/3/3/4909-NT.jpg");
      expect(event.c, url).not.toContain("data:");
      expect(env.revokeUrlSpy, url).toHaveBeenCalledTimes(1);
      expect(env.showSpy, url).not.toHaveBeenCalled();
    }

    // 封面损坏与末档超限：静默回退默认 HTTPS 封面
    for (const badMode of ["corrupt", "oversize"] as const) {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv(
        badMode === "corrupt"
          ? { imageBehavior: "error" }
          : {
              webpOutput: (c) =>
                c.width === 1
                  ? makeWebp(64)
                  : makeWebp(DIRECT_MEDIA_PREVIEW_MAX_CHARS + 1),
            },
      );
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(
            makeRangeResponse(makeMp3WithCover("坏封面", "测试", FAKE_JPEG)),
          ),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/bad.mp3",
        vi.fn(),
      );

      expect(env.sent, badMode).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m, badMode).toContain(`>${AUDIO_COVER}>`);
      expect(JSON.parse(env.sent[1].slice(2)).c, badMode).toBe(
        "s://r.iirose.com/i/26/12/3/3/4909-NT.jpg",
      );
      expect(env.showSpy, badMode).not.toHaveBeenCalled();
    }
  });

  it("矩阵行 2（M4A 超长 moov 缺封面）：头部已有标题与歌手时不因 includeCover 多发尾读，静默回退默认封面", async () => {
    const env = setupPreviewEnv();
    const ftyp = isoBox("ftyp", ascii("M4A "), u32be(0), ascii("M4A isom"));
    const headUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox(
          "ilst",
          makeIlstText("©nam", "超长头部曲"),
          makeIlstText("©ART", "头部歌手"),
        ),
      ),
    );
    const largeMoovTotal = 360 * 1024;
    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(u32be(largeMoovTotal), ftyp.byteLength);
    headBuf.set(ascii("moov"), ftyp.byteLength + 4);
    headBuf.set(headUdta, ftyp.byteLength + 8);
    const totalSize = ftyp.byteLength + largeMoovTotal + 1_000_000;

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeRangeResponse(headBuf, totalSize));
    vi.stubGlobal("fetch", fetchMock);

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/huge.m4a",
      vi.fn(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(env.sent).toHaveLength(2);
    expect(JSON.parse(env.sent[0]).m).toContain(
      `>超长头部曲>头部歌手>${AUDIO_COVER}>`,
    );
    expect(env.createUrlSpy).not.toHaveBeenCalled();
    expect(env.showSpy).not.toHaveBeenCalled();
  });

  it("矩阵行 3 & 4（跨域视频/HLS 抽帧与回退、FLV 与无 CORS 不走代理）：点播 seek、直播首帧、异常清理回退", async () => {
    // 1. 跨域 MP4 点播：seek 至非 0 秒，卡片 WebP，&1 用视频默认封面
    {
      const env = setupPreviewEnv({ probeDuration: 120 });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no range")));

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/movie.mp4",
        vi.fn(),
      );

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${makeWebp(2048)}>`);
      expect(JSON.parse(env.sent[1].slice(2)).c).toBe(
        "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
      );
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.currentTimeHistory).toEqual([2]);
      expect(previewVideo?.cleaned).toBe(true);
    }

    // 2. 跨域 HLS 直播：不 seek，首帧出 WebP，&1 用直播默认封面
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv({ hlsBehavior: "ok" });
      const liveM3u8 =
        "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n";
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          url: "https://live.example.com/ch.m3u8",
          headers: { get: () => null },
          text: async () => liveM3u8,
        } as unknown as Response),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://live.example.com/ch.m3u8",
        vi.fn(),
      );

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${makeWebp(2048)}>`);
      expect(JSON.parse(env.sent[1].slice(2)).c).toBe(
        "s://r.iirose.com/i/26/12/3/3/4911-CG.jpg",
      );
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.currentTimeHistory).toEqual([]);
      expect(previewVideo?.cleaned).toBe(true);
    }

    // 3. 无 CORS MP4（MediaError）、画布污染（SecurityError）、纯音轨 HLS（0×0）、分片无 CORS HLS（fatal）均清理回退且不走代理抽帧
    for (const [label, url, cfg, expectedCover] of [
      [
        "无 CORS MP4",
        "https://nocors.example.com/v.mp4",
        { videoPreviewBehavior: "error" as const },
        VIDEO_COVER,
      ],
      [
        "画布污染 MP4",
        "https://taint.example.com/v.webm",
        { videoPreviewBehavior: "taint" as const },
        VIDEO_COVER,
      ],
      [
        "纯音轨 HLS",
        "https://radio.example.com/audio.m3u8",
        { hlsBehavior: "zero" as const },
        VIDEO_COVER,
      ],
      [
        "分片无 CORS HLS",
        "https://seg-nocors.example.com/vod.m3u8",
        { hlsBehavior: "fatal" as const },
        VIDEO_COVER,
      ],
    ] as const) {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv(cfg);
      const fetchMock = vi.fn().mockImplementation((reqUrl: string) => {
        if (reqUrl.endsWith(".m3u8")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            url: reqUrl,
            headers: { get: () => null },
            text: async () => "#EXTM3U\n#EXTINF:10.0,\nseg0.ts\n#EXT-X-ENDLIST",
          } as unknown as Response);
        }
        return Promise.reject(new Error("no cors"));
      });
      vi.stubGlobal("fetch", fetchMock);

      await InputPlatformAnalysis.Analysis(`@${url}`, vi.fn());

      expect(env.sent, label).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m, label).toContain(`>${expectedCover}>`);
      expect(env.showSpy, label).not.toHaveBeenCalled();
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.cleaned, label).toBe(true);
    }

    // 4. FLV 绝不抽帧（不创建 crossOrigin="anonymous" 的 <video>）：直连响应给合法 FLV 头
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv();
      const amfStr = (s: string) => {
        const b = Array.from(new TextEncoder().encode(s));
        return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
      };
      const payload: number[] = [
        0x02,
        ...amfStr("onMetaData"),
        0x08,
        0,
        0,
        0,
        1,
      ];
      const buf = new ArrayBuffer(8);
      new DataView(buf).setFloat64(0, 33.033, false);
      payload.push(...amfStr("duration"), 0x00, ...new Uint8Array(buf));
      payload.push(0x00, 0x00, 0x09);
      const len = payload.length;
      const flv = new Uint8Array([
        0x46,
        0x4c,
        0x56,
        0x01,
        0x05,
        0,
        0,
        0,
        9,
        0,
        0,
        0,
        0,
        18,
        (len >> 16) & 0xff,
        (len >> 8) & 0xff,
        len & 0xff,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...payload,
      ]);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(flv);
              controller.close();
            },
          }),
        } as unknown as Response),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/show.flv",
        vi.fn(),
      );

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${VIDEO_COVER}>`);
      expect(env.createdVideos).toHaveLength(0);
      expect(env.showSpy).not.toHaveBeenCalled();
    }
  });

  it("矩阵行 5 & 6（阶梯降档 + 3 秒与 8 秒预算）：独立 3s 上限与剩余 < 3s / 已耗尽均立即中止清理并回退默认封面", async () => {
    // 1. 阶梯降档：首两档 > 10240，200px 档 <= 10240 命中进卡片
    {
      const env = setupPreviewEnv({
        webpOutput: (c) => {
          if (c.width === 1) return makeWebp(64);
          if (c.width <= 200) return makeWebp(9000);
          return makeWebp(DIRECT_MEDIA_PREVIEW_MAX_CHARS + 50);
        },
      });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no range")));

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/step.webm",
        vi.fn(),
      );

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${makeWebp(9000)}>`);
    }

    // 2. 抽帧耗时 > 3s：到 3000ms 立即清理并回退默认封面，不弹超时提示
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      vi.useFakeTimers();
      const env = setupPreviewEnv({ videoPreviewBehavior: "hang" });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no range")));

      const pending = InputPlatformAnalysis.Analysis(
        "@https://slow.example.com/hang.webm",
        vi.fn(),
      );
      await vi.advanceTimersByTimeAsync(DIRECT_MEDIA_PREVIEW_TIMEOUT_MS - 50);
      expect(env.sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(50);
      await pending;

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${VIDEO_COVER}>`);
      expect(env.showSpy).not.toHaveBeenCalled();
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.cleaned).toBe(true);
    }

    // 3. 8 秒总预算剩余 < 3s（探测花掉 6800ms，只剩 1200ms）：到 1200ms 立刻中止
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      vi.useFakeTimers();
      const env = setupPreviewEnv({ videoPreviewBehavior: "hang" });
      vi.spyOn(UrlExtractor, "probeDirectMedia").mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  isMedia: true,
                  type: "video",
                  duration: 60,
                  format: "webm",
                }),
              6800,
            );
          }),
      );

      const pending = InputPlatformAnalysis.Analysis(
        "@https://slow.example.com/tight.webm",
        vi.fn(),
      );
      await vi.advanceTimersByTimeAsync(6800 + 1150);
      expect(env.sent).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(50);
      await pending;

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${VIDEO_COVER}>`);
      expect(env.showSpy).not.toHaveBeenCalled();
    }

    // 4. 8 秒总预算已耗尽（探测恰好耗满 8000ms）：跳过抽帧不建预览 video，立即回退发出
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      vi.useFakeTimers();
      const env = setupPreviewEnv({ videoPreviewBehavior: "hang" });
      vi.spyOn(UrlExtractor, "probeDirectMedia").mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () =>
                resolve({
                  isMedia: true,
                  type: "video",
                  duration: 60,
                  format: "webm",
                }),
              8000,
            );
          }),
      );

      const pending = InputPlatformAnalysis.Analysis(
        "@https://slow.example.com/zero-left.webm",
        vi.fn(),
      );
      await vi.advanceTimersByTimeAsync(8000);
      await pending;

      expect(env.sent).toHaveLength(2);
      expect(env.createdVideos).toHaveLength(0);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${VIDEO_COVER}>`);
    }
  });

  it("矩阵行 7（静默档与 Safari 不支持 WebP）：不解码封面也不抽帧，&1 零等待照常发出", async () => {
    // 1. 静默档：MP3 不解码封面、MP4 不创建抽帧 video，只发 &1
    {
      const env = setupPreviewEnv();
      env.setMode("silent");
      const mp3Bytes = makeMp3WithCover("静默曲", "歌手", FAKE_JPEG);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(makeRangeResponse(mp3Bytes)),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/silent.mp3",
        vi.fn(),
      );

      expect(env.createUrlSpy).not.toHaveBeenCalled();
      expect(env.sent).toHaveLength(1);
      expect(env.sent[0].startsWith("&1")).toBe(true);

      env.sent.length = 0;
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no range")));
      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/silent.webm",
        vi.fn(),
      );

      expect(
        env.createdVideos.filter((v) => v.crossOrigin === "anonymous"),
      ).toHaveLength(0);
      expect(env.sent).toHaveLength(1);
      expect(env.sent[0].startsWith("&1")).toBe(true);
    }

    // 2. Safari（1×1 画布返回 data:image/png;）：不解码封面也不抽帧，卡片用默认封面
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv({
        webpOutput: () => "data:image/png;base64,iVBORw0KGgo=",
      });
      const mp3Bytes = makeMp3WithCover("Safari曲", "歌手", FAKE_JPEG);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(makeRangeResponse(mp3Bytes)),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/safari.mp3",
        vi.fn(),
      );

      expect(env.createUrlSpy).not.toHaveBeenCalled();
      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${AUDIO_COVER}>`);

      env.sent.length = 0;
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no range")));
      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/safari.webm",
        vi.fn(),
      );

      expect(
        env.createdVideos.filter((v) => v.crossOrigin === "anonymous"),
      ).toHaveLength(0);
      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${VIDEO_COVER}>`);
    }
  });

  it("矩阵行 8（并行批量总结）与边界无回归：等待预览图期间批量点播仍抑制逐卡，完成后仅本条单曲卡片与 &1 成对发出；13.9 与网易云无回归", async () => {
    vi.useFakeTimers();
    const env = setupPreviewEnv({
      videoPreviewBehavior: "delayed",
      videoDelayMs: 500,
      probeDuration: 60,
    });
    env.setMode("summary");

    const socket = new Socket();
    let resolveBatchHold!: () => void;
    const batchHold = new Promise<void>((r) => {
      resolveBatchHold = r;
    });

    // 启动一个进行中的批量总结窗口
    const batchTask = Announce.runBatchAnnounce("歌单A", 3, async () => {
      // 在直链等待抽帧期间尝试发送批量条目卡片：必须被抑制
      setTimeout(() => {
        Announce.sendMediaCard(socket, JSON.stringify({ m: "BATCH_CARD_1" }));
        socket.send("&1BATCH_EVENT_1");
      }, 200);
      // 在直链发送完之后再发一条批量条目卡片：仍必须被抑制
      setTimeout(() => {
        Announce.sendMediaCard(socket, JSON.stringify({ m: "BATCH_CARD_2" }));
        socket.send("&1BATCH_EVENT_2");
      }, 700);
      await batchHold;
    });

    // 同时 @ 一条需抽帧 500ms 的直链
    const directTask = InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/single.webm",
      vi.fn(),
    );

    // 200ms 时：批量第 1 首发出 &1 但不发卡片；直链仍在等预览图尚未发包
    await vi.advanceTimersByTimeAsync(250);
    expect(env.sent).toEqual(["&1BATCH_EVENT_1"]);

    // 500ms 时：直链预览图完成，单曲卡片（带 WebP）与 &1 成对发出（卡片在前）
    await vi.advanceTimersByTimeAsync(300);
    await directTask;
    expect(env.sent).toHaveLength(3);
    expect(JSON.parse(env.sent[1]).m).toContain(`>${makeWebp(2048)}>`);
    expect(env.sent[2].startsWith("&1")).toBe(true);
    expect(JSON.parse(env.sent[2].slice(2)).c).toBe(
      "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
    );

    // 700ms 时：批量第 2 首仍只发 &1、不发卡片
    await vi.advanceTimersByTimeAsync(200);
    resolveBatchHold();
    await batchTask;
    expect(env.sent).toHaveLength(4);
    expect(env.sent[3]).toBe("&1BATCH_EVENT_2");
    expect(env.sent.join("\n")).not.toContain("BATCH_CARD");

    // 13.9 无回归：即便浏览器支持 WebP，404 带扩展名直链仍直接拦下不抽帧
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetWebpCanvasExportSupportCache();
    const envBlock = setupPreviewEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: { get: () => null },
        body: { cancel: vi.fn(async () => {}) },
      } as unknown as Response),
    );
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/dead.mp4",
      vi.fn(),
    );
    expect(envBlock.sent).toHaveLength(0);
    expect(envBlock.showSpy).toHaveBeenCalledWith("直链已失效（404）");
    expect(
      envBlock.createdVideos.filter((v) => v.crossOrigin === "anonymous"),
    ).toHaveLength(0);

    // 网易云旧平台无回归：不经直链预览提取，照旧走 NetEasePlatform.MOD
    const modSpy = vi
      .spyOn(NetEasePlatform, "MOD")
      .mockResolvedValue(undefined as any);
    vi.spyOn(NetEasePlatform, "getNeteasePlatformData").mockResolvedValue([
      {
        title: "晴天",
        coverImg: "https://p1.music.126.net/cover.jpg",
        author: "周杰伦",
        websiteUrl: "https://music.163.com/#/song?id=22770026",
        duration: 269,
      },
    ]);
    await InputPlatformAnalysis.Analysis(
      "@https://music.163.com/#/song?id=22770026",
      vi.fn(),
    );
    expect(modSpy).toHaveBeenCalledOnce();
    expect(modSpy.mock.calls[0][0].coverImg).toBe(
      "https://p1.music.126.net/cover.jpg",
    );
  });

  it("probeDuration=0 时复用容器 mvhd 时长计算视频抽帧 seek，无扩展名音频/视频/HLS 直链均可出卡片预览图", async () => {
    // 1. probeDuration=0（<video> 探测未得有效时长），容器 mvhd 给出 15s -> 抽帧 seek 到 1.5s 且卡片带 WebP
    {
      const env = setupPreviewEnv({ probeDuration: 0 });
      const mvhd15 = concatBytes(
        new Uint8Array(12),
        u32be(1000),
        u32be(15_000),
        new Uint8Array(76),
      );
      const mp4WithMvhd = concatBytes(
        isoBox("ftyp", ascii("isom"), u32be(0)),
        isoBox(
          "moov",
          isoBox("mvhd", mvhd15),
          isoBox(
            "udta",
            isoBox(
              "meta",
              u32be(0),
              isoBox("ilst", makeIlstText("©nam", "短片")),
            ),
          ),
        ),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce(makeRangeResponse(mp4WithMvhd)),
      );

      await InputPlatformAnalysis.Analysis(
        "@https://cdn.example.com/short.mp4",
        vi.fn(),
      );

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(
        `>短片>example.com · MP4>${makeWebp(2048)}>`,
      );
      expect(JSON.parse(env.sent[1].slice(2))).toMatchObject({
        d: 15,
        c: "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
      });
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.currentTimeHistory).toEqual([1.5]);
      expect(previewVideo?.cleaned).toBe(true);
    }

    // 2. 无扩展名音频直链（HEAD audio/mpeg）：读内嵌 APIC 封面出 WebP，&1 保留 #ext=.mp3 与默认音频封面
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv({ probeDuration: 200 });
      const mp3Bytes = makeMp3WithCover("签名音频", "歌手甲", FAKE_JPEG);
      const url = "https://cdn.example.com/signed/audio-blob";
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: unknown, init?: RequestInit) => {
          if (init?.method === "HEAD") {
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: {
                get: (k: string) =>
                  k.toLowerCase() === "content-type" ? "audio/mpeg" : null,
              },
              body: { cancel: vi.fn(async () => {}) },
            } as unknown as Response);
          }
          return Promise.resolve(makeRangeResponse(mp3Bytes));
        }),
      );

      await InputPlatformAnalysis.Analysis(`@${url}`, vi.fn());

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(
        `>签名音频>歌手甲>${makeWebp(2048)}>`,
      );
      expect(JSON.parse(env.sent[1].slice(2))).toMatchObject({
        s: "s://cdn.example.com/signed/audio-blob#ext=.mp3",
        o: "s://cdn.example.com/signed/audio-blob",
        c: "s://r.iirose.com/i/26/12/3/3/4909-NT.jpg",
      });
    }

    // 3. 无扩展名视频直链（HEAD video/mp4）：原生 <video> 抽帧出 WebP，&1 用默认视频封面
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv({ probeDuration: 90 });
      const url = "https://cdn.example.com/signed/video-blob";
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: unknown, init?: RequestInit) => {
          if (init?.method === "HEAD") {
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: {
                get: (k: string) =>
                  k.toLowerCase() === "content-type" ? "video/mp4" : null,
              },
              body: { cancel: vi.fn(async () => {}) },
            } as unknown as Response);
          }
          return Promise.reject(new Error("no range"));
        }),
      );

      await InputPlatformAnalysis.Analysis(`@${url}`, vi.fn());

      expect(env.sent).toHaveLength(2);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${makeWebp(2048)}>`);
      expect(JSON.parse(env.sent[1].slice(2)).c).toBe(
        "s://r.iirose.com/i/26/12/3/3/4908-O6.jpg",
      );
      const previewVideo = env.createdVideos.find(
        (v) => v.crossOrigin === "anonymous",
      );
      expect(previewVideo?.src).toBe(url);
      expect(previewVideo?.currentTimeHistory).toEqual([2]);
      expect(previewVideo?.cleaned).toBe(true);
    }

    // 4. 无扩展名 HLS 直链（HEAD mpegurl）：Hls.loadSource 用干净原 URL（不含 #ext=），&1 保留 #ext=.m3u8
    {
      vi.restoreAllMocks();
      resetWebpCanvasExportSupportCache();
      const env = setupPreviewEnv({ hlsBehavior: "ok" });
      const url = "https://stream.example.com/signed/hls-blob";
      const liveM3u8 =
        "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg1.ts\n";
      vi.stubGlobal(
        "fetch",
        vi.fn((_input: unknown, init?: RequestInit) => {
          if (init?.method === "HEAD") {
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: {
                get: (k: string) =>
                  k.toLowerCase() === "content-type"
                    ? "application/vnd.apple.mpegurl"
                    : null,
              },
              body: { cancel: vi.fn(async () => {}) },
            } as unknown as Response);
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            url,
            headers: { get: () => null },
            text: async () => liveM3u8,
          } as unknown as Response);
        }),
      );

      await InputPlatformAnalysis.Analysis(`@${url}`, vi.fn());

      expect(env.sent).toHaveLength(2);
      expect(env.hlsLoadedSources).toEqual([url]);
      expect(JSON.parse(env.sent[0]).m).toContain(`>${makeWebp(2048)}>`);
      expect(JSON.parse(env.sent[1].slice(2))).toMatchObject({
        s: "s://stream.example.com/signed/hls-blob#ext=.m3u8",
        o: "s://stream.example.com/signed/hls-blob",
        c: "s://r.iirose.com/i/26/12/3/3/4911-CG.jpg",
      });
    }
  });
});
