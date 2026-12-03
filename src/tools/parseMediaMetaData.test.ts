import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendFetch } from "../Api";
import {
  LIVE_STREAM_DEFAULT_DURATION,
  ParseMediaMetaData,
} from "./parseMediaMetaData";

function textResponse(
  body: string,
  status = 200,
  url?: string,
  headers: Record<string, string> = {},
): Response {
  const lower = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    url: url || "",
    headers: {
      get: (name: string) => lower.get(name.toLowerCase()) ?? null,
    },
    text: async () => body,
  } as unknown as Response;
}

describe("ParseMediaMetaData", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.iirosemedia = { cors: SendFetch.cncors };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("M3U8 直连 VOD 累加取整秒并保留原始文本", async () => {
    const playlist = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXTINF:10.4,",
      "seg1.ts",
      "#EXTINF:9.3,Clip Title",
      "seg2.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    const fetchMock = vi.fn().mockResolvedValueOnce(textResponse(playlist));
    vi.stubGlobal("fetch", fetchMock);

    const result = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/vod/index.m3u8",
    );

    expect(result.duration).toBe(20);
    expect(result.isLive).toBe(false);
    expect(result.timedOut).toBe(false);
    expect(result.m3u8Text).toBe(playlist);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("M3U8 直连遭遇 CORS 失败时自动回退 SCF 代理，并兼容 getM3U8Duration 旧签名", async () => {
    const playlist = "#EXTM3U\n#EXTINF:12.2,\na.ts\n#EXTINF:13.2,\nb.ts\n#EXT-X-ENDLIST";
    const target = "https://no-cors.example.com/live/INDEX.M3U8";
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(textResponse(playlist));
    vi.stubGlobal("fetch", fetchMock);

    const duration = await ParseMediaMetaData.getM3U8Duration(target);

    expect(duration).toBe(25);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      `${SendFetch.cncors}${encodeURIComponent(target)}`,
    );
  });

  it("Master Playlist 精确取 #EXT-X-STREAM-INF 后下一条非注释 URI，≤3 层成功，超 3 层返回 0", async () => {
    const master = (nextUri: string) =>
      [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="eng",URI="ignore-audio.m3u8"',
        "#EXT-X-STREAM-INF:BANDWIDTH=1200000",
        "# comment line to skip",
        nextUri,
      ].join("\n");
    const media = "#EXTM3U\n#EXTINF:30.1,\ns1.ts\n#EXT-X-ENDLIST";

    // 3 层 Master → Media（允许）
    const fetch3 = vi.fn(async (input: string) => {
      if (input.endsWith("/m1.m3u8")) return textResponse(master("sub/m2?token=1"));
      if (input.endsWith("/sub/m2?token=1")) return textResponse(master("m3"));
      if (input.endsWith("/sub/m3")) return textResponse(master("/final/media"));
      if (input.endsWith("/final/media")) return textResponse(media);
      return textResponse("", 404);
    });
    vi.stubGlobal("fetch", fetch3);

    const ok3 = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/m1.m3u8",
    );
    expect(ok3.duration).toBe(30);
    expect(ok3.isLive).toBe(false);
    // 经 Master 跳转时 m3u8Text 保留 Master 的 #EXT-X-MEDIA NAME 与最终 Media 的 #EXTINF
    expect(ok3.m3u8Text).toContain('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="eng"');
    expect(ok3.m3u8Text).toContain("#EXTINF:30.1,");

    // 4 层 Master（超深，返回 0）
    const fetch4 = vi.fn(async (input: string) => {
      if (input.endsWith("/m1.m3u8")) return textResponse(master("m2.m3u8"));
      if (input.endsWith("/m2.m3u8")) return textResponse(master("m3.m3u8"));
      if (input.endsWith("/m3.m3u8")) return textResponse(master("m4.m3u8"));
      if (input.endsWith("/m4.m3u8")) return textResponse(master("m5.m3u8"));
      return textResponse(media);
    });
    vi.stubGlobal("fetch", fetch4);

    const over4 = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/m1.m3u8",
    );
    expect(over4.duration).toBe(0);
    expect(over4.failed).toBe(true);
    expect(over4.isLive).toBe(false);
  });

  it("无 #EXT-X-ENDLIST 的 HLS 播放列表判为直播流 21600s；非 HLS 垃圾响应不误判直播", async () => {
    const livePlaylist = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:6",
      "#EXT-X-MEDIA-SEQUENCE:100",
      "#EXTINF:6.0,",
      "seg100.ts",
      "#EXTINF:6.0,",
      "seg101.ts",
    ].join("\n");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textResponse(livePlaylist)));
    const live = await ParseMediaMetaData.probeM3U8(
      "https://live.example.com/room.m3u8",
    );
    expect(live.isLive).toBe(true);
    expect(live.duration).toBe(LIVE_STREAM_DEFAULT_DURATION);

    // 假 200 HTML 不可误判直播
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(textResponse("<html>blocked</html>")),
    );
    const broken = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/broken.m3u8",
    );
    expect(broken.isLive).toBe(false);
    expect(broken.duration).toBe(0);
    expect(broken.failed).toBe(true);
  });

  it("缺 #EXT-X-ENDLIST 的列表：getM3U8Duration 累加 #EXTINF 取整（影视逐集取时长），probeM3U8 仍判直播 21600s", async () => {
    // #EXTINF 合计 12.4 秒，漏写 ENDLIST
    const noEndList = [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:7",
      "#EXT-X-MEDIA-SEQUENCE:0",
      "#EXTINF:6.2,",
      "ep01-0.ts",
      "#EXTINF:6.2,",
      "ep01-1.ts",
    ].join("\n");
    const url = "https://cdn.example.com/drama/ep01/index.m3u8";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => textResponse(noEndList)),
    );

    await expect(ParseMediaMetaData.getM3U8Duration(url)).resolves.toBe(12);

    // 直链 @ 点播的直播判定不变
    const probed = await ParseMediaMetaData.probeM3U8(url);
    expect(probed.isLive).toBe(true);
    expect(probed.duration).toBe(LIVE_STREAM_DEFAULT_DURATION);
  });

  it("getM3U8Duration：缺 ENDLIST 且 #EXTINF 合计为 0 时返回 0（不回落 21600），读取失败仍返回 0", async () => {
    const noSegments =
      "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:0";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => textResponse(noSegments)),
    );
    await expect(
      ParseMediaMetaData.getM3U8Duration("https://cdn.example.com/empty.m3u8"),
    ).resolves.toBe(0);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => textResponse("gone", 404)),
    );
    await expect(
      ParseMediaMetaData.getM3U8Duration(
        "https://cdn.example.com/missing.m3u8",
      ),
    ).resolves.toBe(0);
  });

  it("代理回退的 M3U8 带 X-Proxy-Truncated: 1 时判失败降级为 duration: 0，不误判直播或截断时长", async () => {
    const truncatedVod = "#EXTM3U\n#EXTINF:10.0,\ns1.ts\n#EXTINF:10.0,\ns2.ts";
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        textResponse(truncatedVod, 200, undefined, { "x-proxy-truncated": "1" }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const res = await ParseMediaMetaData.probeM3U8(
      "https://no-cors.example.com/huge-vod.m3u8",
    );
    expect(res).toEqual({
      duration: 0,
      isLive: false,
      timedOut: false,
      httpStatus: undefined,
      failed: true,
    });
  });

  it("代理跟随了跳转：主列表里的相对子列表按 X-Final-Url 解析", async () => {
    const target = "https://short.example.com/go/abc123";
    const master =
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8";
    const media =
      "#EXTM3U\n#EXTINF:8.5,\na.ts\n#EXTINF:8.5,\nb.ts\n#EXT-X-ENDLIST";
    const fetchMock = vi.fn(async (input: string) => {
      if (input === target) throw new TypeError("Failed to fetch");
      if (input.startsWith(SendFetch.cncors)) {
        return textResponse(master, 200, undefined, {
          "X-Final-Url": "https://cdn.example.net/vod/master.m3u8",
        });
      }
      if (input === "https://cdn.example.net/vod/low/index.m3u8") {
        return textResponse(media);
      }
      return textResponse("not found", 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await ParseMediaMetaData.probeM3U8(target);

    expect(res.duration).toBe(17);
    expect(res.isLive).toBe(false);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      target,
      `${SendFetch.cncors}${encodeURIComponent(target)}&maxBytes=${1024 * 1024}`,
      "https://cdn.example.net/vod/low/index.m3u8",
    ]);
  });

  it("代理没回 X-Final-Url（或不是 http(s) 地址）时，相对子列表照旧按原地址解析", async () => {
    const target = "https://short.example.com/go/abc123";
    const master =
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8";
    const media = "#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-ENDLIST";

    const headerCases: Record<string, string>[] = [
      {},
      { "X-Final-Url": "ftp://cdn.example.net/vod/master.m3u8" },
      { "X-Final-Url": "not a url" },
    ];
    for (const headers of headerCases) {
      const fetchMock = vi.fn(async (input: string) => {
        if (input === target) throw new TypeError("Failed to fetch");
        if (input.startsWith(SendFetch.cncors)) {
          return textResponse(master, 200, undefined, headers);
        }
        if (input === "https://short.example.com/go/low/index.m3u8") {
          return textResponse(media);
        }
        return textResponse("not found", 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res.duration, JSON.stringify(headers)).toBe(6);
      expect(fetchMock.mock.calls[2][0], JSON.stringify(headers)).toBe(
        "https://short.example.com/go/low/index.m3u8",
      );
    }
  });

  it("M3U8 明确返回 404/410 时透出 httpStatus 且不走无效代理重试", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(textResponse("gone", 404));
    vi.stubGlobal("fetch", fetchMock);

    const res = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/missing.m3u8",
    );
    expect(res.duration).toBe(0);
    expect(res.httpStatus).toBe(404);
    expect(res.failed).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("音频持续流返回 Infinity 时判直播 21600s，并清理媒体元素 src", async () => {
    const loadSpy = vi.fn();
    const pauseSpy = vi.fn();
    const removeAttrSpy = vi.fn();
    let assignedSrc = "";
    const fakeAudio: any = {
      muted: false,
      preload: "",
      duration: Number.POSITIVE_INFINITY,
      onloadedmetadata: null,
      onerror: null,
      load: loadSpy,
      pause: pauseSpy,
      removeAttribute: removeAttrSpy,
      set src(v: string) {
        assignedSrc = v;
        queueMicrotask(() => fakeAudio.onloadedmetadata?.());
      },
      get src() {
        return assignedSrc;
      },
    };
    vi.spyOn(document, "createElement").mockReturnValue(fakeAudio);

    const res = await ParseMediaMetaData.probeAudioDuration(
      "https://radio.example.com/stream",
    );

    expect(res.isLive).toBe(true);
    expect(res.duration).toBe(LIVE_STREAM_DEFAULT_DURATION);
    expect(res.timedOut).toBe(false);
    expect(removeAttrSpy).toHaveBeenCalledWith("src");
    expect(loadSpy).toHaveBeenCalled();
  });

  it("视频元数据加载超时时清空 src、调用 load() 释放连接并返回 timedOut: true", async () => {
    vi.useFakeTimers();
    const loadSpy = vi.fn();
    const removeAttrSpy = vi.fn();
    const fakeVideo: any = {
      muted: false,
      preload: "",
      duration: NaN,
      onloadedmetadata: null,
      onerror: null,
      load: loadSpy,
      pause: vi.fn(),
      removeAttribute: removeAttrSpy,
      src: "",
    };
    vi.spyOn(document, "createElement").mockReturnValue(fakeVideo);

    const pending = ParseMediaMetaData.probeVideoDuration(
      "https://slow.example.com/video.mp4",
      { timeoutMs: 8000 },
    );

    await vi.advanceTimersByTimeAsync(8000);
    const res = await pending;

    expect(res.timedOut).toBe(true);
    expect(res.duration).toBe(0);
    expect(removeAttrSpy).toHaveBeenCalledWith("src");
    expect(loadSpy).toHaveBeenCalled();
    expect(fakeVideo.onloadedmetadata).toBeNull();
    expect(fakeVideo.onerror).toBeNull();
  });
});
