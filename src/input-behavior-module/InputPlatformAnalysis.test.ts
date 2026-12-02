import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input_Behavior_Module } from "./Input-Behavior-Module";
import { InputPlatformAnalysis } from "./InputPlatformAnalysis";
import { setPanelPresence } from "../listener/panelPresence";
import {
  type DirectMediaProbeResult,
  UrlExtractor,
} from "../tools/UrlExtractor";
import { ShowMessage } from "../iirose_func/ShowMessage";
import { Socket } from "../iirose_func/Socket";
import { Announce } from "../iirose_func/Socket/Announce";
import { PluginSettings } from "../settings/pluginSettings/PluginSettings";
import { LIVE_STREAM_DEFAULT_DURATION } from "../tools/parseMediaMetaData";

// 直链三态默认封面与卡片颜色（Entry 5 定稿）。这里写字面值、不从 directMediaCovers 导入：
// 常量写错时，报文断言和模块单测会一起红。
const VIDEO_COVER = "https://r.iirose.com/i/26/12/2/14/0421-7C.jpg";
const AUDIO_COVER = "https://r.iirose.com/i/26/12/2/14/0423-E0.jpg";
const LIVE_COVER = "https://r.iirose.com/i/26/12/2/14/0424-GS.jpg";
const VIDEO_COLOR = "140A10";
const AUDIO_COLOR = "110B18";
const LIVE_COLOR = "17080C";
/** 报文里不得再出现旧灰底收音机图与旧卡片颜色 */
const LEGACY_DIRECT_DEFAULTS = /5918-8B|1e88e5/i;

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
  it("普通 .mp4 直链跳过 resolveShortUrl，并将 playbackUrl 写进 url、原 URL 留给 link", async () => {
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
    const sendSpy = vi.spyOn(Socket.prototype, "send").mockImplementation(() => {});
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis(
      "@https://slow.example.com/movie.mp4",
      originalMethod,
    );

    expect(showSpy).toHaveBeenCalledWith("直链媒体探测超时，请检查链接有效性");
    expect(sendSpy).not.toHaveBeenCalled();
    expect(originalMethod).not.toHaveBeenCalled();
  });

  it("不支持格式（.mpd/.wma）不发破损点播，透传宿站原生处理", async () => {
    const sendSpy = vi.spyOn(Socket.prototype, "send").mockImplementation(() => {});
    const originalMethod = vi.fn();

    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/manifest.mpd",
      originalMethod,
    );
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/song.wma",
      originalMethod,
    );

    expect(sendSpy).not.toHaveBeenCalled();
    expect(originalMethod).toHaveBeenCalledTimes(2);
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
      c: "s://r.iirose.com/i/26/12/2/14/0421-7C.jpg",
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
      c: "s://r.iirose.com/i/26/12/2/14/0424-GS.jpg",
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
    const leafPlaylist = "#EXTM3U\n#EXTINF:120.0,seg0.ts\nseg0.ts\n#EXT-X-ENDLIST";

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
    expect(JSON.parse(sent[0]).m).toContain(">spirited-away>example.com · HLS>");
    expect(JSON.parse(sent[0]).m).not.toContain(">index>");
    expect(JSON.parse(sent[0]).m).not.toContain("直链播放");

    // Case 3: Master M3U8 NAME（无额外请求）
    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://cdn.example.com/hls/master.m3u8",
      vi.fn(),
    );
    expect(JSON.parse(sent[0]).m).toContain(">星际穿越 正片>example.com · HLS>");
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
    const sendSpy = vi.spyOn(Socket.prototype, "send").mockImplementation(() => {});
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
    const enc = new TextEncoder();
    const concat = (...parts: Uint8Array[]) => {
      const len = parts.reduce((s, p) => s + p.byteLength, 0);
      const out = new Uint8Array(len);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.byteLength;
      }
      return out;
    };
    const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
    const u32be = (n: number) =>
      new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
    const u32le = (n: number) =>
      new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
    const synchsafe = (n: number) =>
      new Uint8Array([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
    const isoBox = (type: string, ...children: Uint8Array[]) => {
      const body = concat(...children);
      return concat(u32be(8 + body.byteLength), ascii(type), body);
    };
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
    const tit2 = concat(ascii("TIT2"), u32be(1 + enc.encode("夜曲").byteLength), new Uint8Array([0, 0, 3]), enc.encode("夜曲"));
    const tpe1 = concat(ascii("TPE1"), u32be(1 + enc.encode("周杰伦").byteLength), new Uint8Array([0, 0, 3]), enc.encode("周杰伦"));
    const apicPayload = concat(new Uint8Array([0]), ascii("image/jpeg"), new Uint8Array([0, 3, 0, 0xff, 0xd8, 0xff, 0xe0]));
    const apic = concat(ascii("APIC"), u32be(apicPayload.byteLength), new Uint8Array([0, 0]), apicPayload);
    const id3Body = concat(tit2, tpe1, apic);
    const mpegFrame = new Uint8Array(626);
    mpegFrame[0] = 0xff;
    mpegFrame[1] = 0xfb;
    mpegFrame[2] = (11 << 4) | 0; // 192 kbps, 44100 Hz
    const mp3Bytes = concat(ascii("ID3"), new Uint8Array([3, 0, 0]), synchsafe(id3Body.byteLength), id3Body, mpegFrame, mpegFrame);

    // 2. 合成带 mvhd (185s) + udta→meta→ilst 的 MP4（测试 probeResult.duration===0 时容器时长兜底）
    const mvhdBody = concat(new Uint8Array(12), u32be(1000), u32be(185_000), new Uint8Array(76));
    const ilstMp4 = isoBox(
      "ilst",
      isoBox("\u00a9nam", isoBox("data", u32be(1), u32be(0), enc.encode("千与千寻"))),
      isoBox("\u00a9ART", isoBox("data", u32be(1), u32be(0), enc.encode("宫崎骏"))),
    );
    const mp4Bytes = concat(
      isoBox("ftyp", ascii("isom"), u32be(0)),
      isoBox("moov", isoBox("mvhd", mvhdBody), isoBox("udta", isoBox("meta", u32be(0), ilstMp4))),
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
    const vcPayload = concat(u32le(vendor.byteLength), vendor, u32le(2), u32le(c1.byteLength), c1, u32le(c2.byteLength), c2);
    const flacBytes = concat(
      ascii("fLaC"),
      new Uint8Array([0, 0, 0, 34]),
      si,
      new Uint8Array([0x84, (vcPayload.byteLength >> 16) & 0xff, (vcPayload.byteLength >> 8) & 0xff, vcPayload.byteLength & 0xff]),
      vcPayload,
    );

    // 4. 合成 M4A
    const ilstM4a = isoBox(
      "ilst",
      isoBox("\u00a9nam", isoBox("data", u32be(1), u32be(0), enc.encode("稻香"))),
      isoBox("\u00a9ART", isoBox("data", u32be(1), u32be(0), enc.encode("周杰伦"))),
    );
    const m4aBytes = concat(
      isoBox("ftyp", ascii("M4A "), u32be(0)),
      isoBox("moov", isoBox("mvhd", concat(new Uint8Array(12), u32be(1000), u32be(223_000), new Uint8Array(76))), isoBox("udta", isoBox("meta", u32be(0), ilstM4a))),
    );

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(make206(mp3Bytes, 4_000_000)) // MP3
      .mockResolvedValueOnce(make206(mp4Bytes, 12_000_000)) // MP4
      .mockResolvedValueOnce(make206(flacBytes, 24_000_000 + flacBytes.byteLength)) // FLAC (960 kbps)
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
      c: "s://r.iirose.com/i/26/12/2/14/0423-E0.jpg",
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
      c: "s://r.iirose.com/i/26/12/2/14/0421-7C.jpg",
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
    const tpe1Long = concat(
      ascii("TPE1"),
      u32be(1 + enc.encode(longArtist).byteLength),
      new Uint8Array([0, 0, 3]),
      enc.encode(longArtist),
    );
    const id3LongBody = concat(tit2, tpe1Long);
    const mp3LongArtist = concat(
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
    const m4aHugeBitrate = concat(
      isoBox("ftyp", ascii("M4A "), u32be(0)),
      isoBox(
        "moov",
        isoBox(
          "mvhd",
          concat(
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

    await InputPlatformAnalysis.Analysis("@https://radio.example.com/live.mp3", vi.fn());
    await InputPlatformAnalysis.Analysis("@https://cdn.example.com/sample.wav", vi.fn());
    expect(zeroFetch).not.toHaveBeenCalled();
    expect(showSpy).not.toHaveBeenCalled();
    expect(sent).toHaveLength(4);
    // 无限音频流形态仍是 music，但直播优先：直播封面与颜色；wav 是普通音频
    expect(JSON.parse(sent[0]).m).toContain(`>${LIVE_COVER}>${LIVE_COLOR}>`);
    expect(JSON.parse(sent[0]).mc).toBe(LIVE_COLOR);
    expect(JSON.parse(sent[1].slice(2)).c).toBe(
      "s://r.iirose.com/i/26/12/2/14/0424-GS.jpg",
    );
    expect(JSON.parse(sent[2]).m).toContain(`>${AUDIO_COVER}>${AUDIO_COLOR}>`);
    expect(JSON.parse(sent[2]).mc).toBe(AUDIO_COLOR);
    expect(JSON.parse(sent[3].slice(2)).c).toBe(
      "s://r.iirose.com/i/26/12/2/14/0423-E0.jpg",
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
            controller.enqueue(new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]));
            controller.close();
          },
        }),
      } as unknown as Response),
    );
    await InputPlatformAnalysis.Analysis("@https://cdn.example.com/broken.mp4", vi.fn());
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
