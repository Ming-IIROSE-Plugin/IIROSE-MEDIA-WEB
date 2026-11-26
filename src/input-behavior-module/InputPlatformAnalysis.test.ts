import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input_Behavior_Module } from "./Input-Behavior-Module";
import { InputPlatformAnalysis } from "./InputPlatformAnalysis";
import { setPanelPresence } from "../listener/panelPresence";
import { UrlExtractor } from "../tools/UrlExtractor";
import { ShowMessage } from "../iirose_func/ShowMessage";
import { Socket } from "../iirose_func/Socket";
import { Announce } from "../iirose_func/Socket/Announce";
import { PluginSettings } from "../settings/pluginSettings/PluginSettings";
import { LIVE_STREAM_DEFAULT_DURATION } from "../tools/parseMediaMetaData";

beforeEach(() => {
  vi.restoreAllMocks();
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

  it("buildDirectMediaData 作为下游交接入口保底输出整数时长、分离 url/link、Entry 4 容器覆写与 Entry 5/7 封面位", () => {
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
      cover: "https://r.iirose.com/i/26/3/6/4/5918-8B.png",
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
      "m__4=1>movie>example.com · HLS>https://r.iirose.com/i/26/3/6/4/5918-8B.png>#1e88e5>>1080>>2分钟 6秒",
    );
    expect(vodCard.m).not.toMatch(/\d+\.\d+秒/);
    expect(vodEvent).toMatchObject({
      n: "movie",
      r: "example.com · HLS",
      d: 126,
    });

    sent.length = 0;
    await InputPlatformAnalysis.Analysis(
      "@https://live.example.com/channel.m3u8",
      vi.fn(),
    );
    const liveCard = JSON.parse(sent[0]);
    const liveEvent = JSON.parse(sent[1].slice(2));
    expect(liveCard.m).toBe(
      "m__4=1>channel>直播 · example.com>https://r.iirose.com/i/26/3/6/4/5918-8B.png>#1e88e5>>1080>>6小时",
    );
    expect(liveCard.m).not.toMatch(/\d+\.\d+秒/);
    expect(liveEvent).toMatchObject({
      n: "channel",
      r: "直播 · example.com",
      d: LIVE_STREAM_DEFAULT_DURATION,
    });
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
      "m__4=1>千与千寻>example.com · HLS>https://r.iirose.com/i/26/3/6/4/5918-8B.png>#1e88e5>>1080>>10秒",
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
      "m__4=0>晴天>example.com · MP3>https://r.iirose.com/i/26/3/6/4/5918-8B.png>#1e88e5>320",
    );
    expect(JSON.parse(sent[1].slice(2))).toMatchObject({
      n: "晴天",
      r: "example.com · MP3",
      s: "s://cdn.example.com/a1b2c3d4e5f6a7b8#ext=.mp3",
      o: "s://cdn.example.com/a1b2c3d4e5f6a7b8",
      d: 210,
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
