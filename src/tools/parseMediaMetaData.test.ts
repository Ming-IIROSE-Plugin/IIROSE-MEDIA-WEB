import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendFetch } from "../Api";
import {
  buildCorsProxyUrl,
  createTimeoutSignal,
  getEffectiveCorsProxy,
  isAbortLikeError,
  LIVE_STREAM_DEFAULT_DURATION,
  MAX_DIRECT_MEDIA_DURATION,
  parseFlvHeaderDuration,
  parseHttpUrl,
  ParseMediaMetaData,
  parsePositiveInt,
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
    const playlist =
      "#EXTM3U\n#EXTINF:12.2,\na.ts\n#EXTINF:13.2,\nb.ts\n#EXT-X-ENDLIST";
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
      if (input.endsWith("/m1.m3u8"))
        return textResponse(master("sub/m2?token=1"));
      if (input.endsWith("/sub/m2?token=1")) return textResponse(master("m3"));
      if (input.endsWith("/sub/m3"))
        return textResponse(master("/final/media"));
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
    expect(ok3.m3u8Text).toContain(
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="eng"',
    );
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

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(textResponse(livePlaylist)),
    );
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
        textResponse(truncatedVod, 200, undefined, {
          "x-proxy-truncated": "1",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const res = await ParseMediaMetaData.probeM3U8(
      "https://no-cors.example.com/huge-vod.m3u8",
    );
    // 直连被拦、代理读到（截断也算读得到）：带回 corsBlocked
    expect(res).toEqual({
      duration: 0,
      isLive: false,
      timedOut: false,
      httpStatus: undefined,
      failed: true,
      corsBlocked: true,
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

  it("M3U8 明确返回 404/410 时透出 httpStatus（statusVia: direct，直连确认才可判失效）且不走无效代理重试", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(textResponse("gone", 404));
    vi.stubGlobal("fetch", fetchMock);

    const res = await ParseMediaMetaData.probeM3U8(
      "https://cdn.example.com/missing.m3u8",
    );
    expect(res.duration).toBe(0);
    expect(res.httpStatus).toBe(404);
    expect(res.statusVia).toBe("direct");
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

describe("Entry 9：播放列表与 FLV 的跨域、失效判定只在读取层做", () => {
  const PROXY = SendFetch.cncors;
  const proxyOf = (target: string, maxBytes: number) =>
    `${PROXY}${encodeURIComponent(target)}&maxBytes=${maxBytes}`;
  const M3U8_PROXY_MAX = 1024 * 1024;
  const blockedByBrowser = () => new TypeError("Failed to fetch");
  const vod =
    "#EXTM3U\n#EXTINF:10.4,\na.ts\n#EXTINF:9.3,\nb.ts\n#EXT-X-ENDLIST";
  const masterTo = (uri: string) =>
    `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n${uri}`;

  /** FLV 轻读的假响应：带可观察的 body.cancel */
  function headOnlyResponse(status: number) {
    const cancel = vi.fn(async () => {});
    const response = {
      ok: status >= 200 && status < 300,
      status,
      url: "",
      headers: { get: () => null },
      body: { cancel },
    } as unknown as Response;
    return { response, cancel };
  }

  /** 一直不回，直到被中止（按浏览器的 AbortError reject） */
  const hangUntilAbort = (_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        reject(err);
      });
    });

  beforeEach(() => {
    vi.restoreAllMocks();
    window.iirosemedia = { cors: PROXY };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe("probeM3U8 的 corsBlocked", () => {
    it("列表直连被拦、代理读得到：带回 corsBlocked，时长照旧算出", async () => {
      const target = "https://no-cors.example.com/vod/index.m3u8";
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(blockedByBrowser())
        .mockResolvedValueOnce(textResponse(vod));
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res).toMatchObject({
        duration: 20,
        isLive: false,
        timedOut: false,
        corsBlocked: true,
      });
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
        target,
        proxyOf(target, M3U8_PROXY_MAX),
      ]);
    });

    it("主列表开了跨域、子列表直连被拦而代理读得到，也算（任一层）", async () => {
      const target = "https://cdn.example.com/hls/master.m3u8";
      const sub = "https://cdn.example.com/hls/low/index.m3u8";
      const fetchMock = vi.fn(async (input: string) => {
        if (input === target) return textResponse(masterTo("low/index.m3u8"));
        if (input === sub) throw blockedByBrowser();
        if (input === proxyOf(sub, M3U8_PROXY_MAX)) return textResponse(vod);
        return textResponse("not found", 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res).toMatchObject({ duration: 20, corsBlocked: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("直连拿到了 HTTP 状态（401 / 403 / 500）再经代理读到的，跨域是开的，不带 corsBlocked", async () => {
      for (const status of [401, 403, 500]) {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(textResponse("denied", status))
          .mockResolvedValueOnce(textResponse(vod));
        vi.stubGlobal("fetch", fetchMock);

        const res = await ParseMediaMetaData.probeM3U8(
          "https://cdn.example.com/signed.m3u8",
        );

        expect(res.duration, String(status)).toBe(20);
        expect(res.corsBlocked, String(status)).toBeUndefined();
        expect(fetchMock, String(status)).toHaveBeenCalledTimes(2);
      }
    });

    it("直连拿到 200 但读正文失败、再经代理读到的，不算没开跨域", async () => {
      const brokenBody = {
        ...textResponse(""),
        text: async () => {
          throw new TypeError("network error");
        },
      } as unknown as Response;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(brokenBody)
        .mockResolvedValueOnce(textResponse(vod));
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(
        "https://cdn.example.com/flaky.m3u8",
      );

      expect(res.duration).toBe(20);
      expect(res.corsBlocked).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("直连被拦、代理回 403（含代理拒绝内网地址）或 reject：读不到，不带 corsBlocked，状态码标经代理", async () => {
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockRejectedValueOnce(blockedByBrowser())
          .mockResolvedValueOnce(textResponse("forbidden", 403)),
      );
      const proxy403 = await ParseMediaMetaData.probeM3U8(
        "https://10.0.0.8/live/index.m3u8",
      );
      expect(proxy403).toEqual({
        duration: 0,
        isLive: false,
        timedOut: false,
        httpStatus: 403,
        statusVia: "proxy",
        failed: true,
      });

      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockRejectedValueOnce(blockedByBrowser())
          .mockRejectedValueOnce(blockedByBrowser()),
      );
      const bothRejected = await ParseMediaMetaData.probeM3U8(
        "https://down.example.com/index.m3u8",
      );
      expect(bothRejected).toEqual({
        duration: 0,
        isLive: false,
        timedOut: false,
        httpStatus: undefined,
        failed: true,
      });
    });

    it("直连被拦、代理回 404 / 410：带回状态码与 statusVia: proxy（仅 direct 确认才可判失效），不带 corsBlocked", async () => {
      for (const status of [404, 410]) {
        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockRejectedValueOnce(blockedByBrowser())
            .mockResolvedValueOnce(textResponse("gone", status)),
        );
        const res = await ParseMediaMetaData.probeM3U8(
          "https://no-cors.example.com/gone.m3u8",
        );
        expect(res.httpStatus, String(status)).toBe(status);
        expect(res.statusVia, String(status)).toBe("proxy");
        expect(res.corsBlocked, String(status)).toBeUndefined();
      }
    });

    it("主列表被拦（代理读到）、子列表 404：状态码和 corsBlocked 都带回，失效优先由调用方判", async () => {
      const target = "https://no-cors.example.com/hls/master.m3u8";
      const fetchMock = vi.fn(async (input: string) => {
        if (input === target) throw blockedByBrowser();
        if (input === proxyOf(target, M3U8_PROXY_MAX)) {
          return textResponse(masterTo("low/index.m3u8"));
        }
        return textResponse("not found", 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res).toMatchObject({
        httpStatus: 404,
        failed: true,
        corsBlocked: true,
      });
    });

    it("中止或超时不算被拦：外部中止、TimeoutError 都只回 timedOut，不经代理", async () => {
      const controller = new AbortController();
      const fetchMock = vi.fn(hangUntilAbort);
      vi.stubGlobal("fetch", fetchMock);
      const pending = ParseMediaMetaData.probeM3U8(
        "https://slow.example.com/index.m3u8",
        { signal: controller.signal },
      );
      controller.abort();
      const aborted = await pending;
      expect(aborted.timedOut).toBe(true);
      expect(aborted.corsBlocked).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const timeoutError = new Error("signal timed out");
      timeoutError.name = "TimeoutError";
      const fetchTimeout = vi.fn().mockRejectedValueOnce(timeoutError);
      vi.stubGlobal("fetch", fetchTimeout);
      const timedOut = await ParseMediaMetaData.probeM3U8(
        "https://slow.example.com/index.m3u8",
      );
      expect(timedOut.timedOut).toBe(true);
      expect(timedOut.corsBlocked).toBeUndefined();
      expect(fetchTimeout).toHaveBeenCalledTimes(1);
    });

    it("getM3U8Duration 不受影响：主列表、子列表都被拦时仍经代理拿到时长", async () => {
      const target = "https://no-cors.example.com/drama/ep01/master.m3u8";
      const sub = "https://no-cors.example.com/drama/ep01/720p/index.m3u8";
      const fetchMock = vi.fn(async (input: string) => {
        if (input === target || input === sub) throw blockedByBrowser();
        if (input === proxyOf(target, M3U8_PROXY_MAX)) {
          return textResponse(masterTo("720p/index.m3u8"));
        }
        if (input === proxyOf(sub, M3U8_PROXY_MAX)) return textResponse(vod);
        return textResponse("not found", 404);
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(ParseMediaMetaData.getM3U8Duration(target)).resolves.toBe(
        20,
      );
      // 同一份列表，直链 @ 点播这边带回了 corsBlocked
      await expect(ParseMediaMetaData.probeM3U8(target)).resolves.toMatchObject(
        {
          duration: 20,
          corsBlocked: true,
        },
      );
    });
  });

  describe("直连 1 MiB 封顶（与代理路径同值，维护者 2026-12-07 决定）", () => {
    /** 直连 2xx 响应：带 headers 与可观察取消的流 */
    function streamResponse(
      body: Uint8Array | string,
      headers: Record<string, string> = {},
    ) {
      const bytes =
        typeof body === "string" ? new TextEncoder().encode(body) : body;
      let cancelled = false;
      const lower = new Map(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const response = {
        ok: true,
        status: 200,
        url: "",
        headers: {
          get: (name: string) => lower.get(name.toLowerCase()) ?? null,
        },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            if (bytes.byteLength > 0) controller.enqueue(bytes);
            controller.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
      } as unknown as Response;
      return { response, getCancelled: () => cancelled };
    }

    it("content-length 超 1 MiB：读前拒读、取消响应体、不经代理、按读不到（failed）返回", async () => {
      const target = "https://cdn.example.com/vod/huge.m3u8";
      const direct = streamResponse("#EXTM3U\n", {
        "content-length": String(M3U8_PROXY_MAX + 1),
      });
      const fetchMock = vi.fn().mockResolvedValueOnce(direct.response);
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res).toMatchObject({ duration: 0, timedOut: false, failed: true });
      expect(res.httpStatus).toBeUndefined();
      expect(res.corsBlocked).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(direct.getCancelled()).toBe(true);
    });

    it("无长度声明、实读超 1 MiB：读满即 cancel（不再继续拉）、不经代理、按读不到返回", async () => {
      const target = "https://cdn.example.com/vod/unbounded.m3u8";
      // 持续产出 512 KiB 分片、不主动 close 的流：读满 1 MiB 后必须 cancel 才停得下来
      let cancelled = false;
      const chunk = new Uint8Array(512 * 1024).fill(0x61);
      const oversizedStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            controller.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      const fetchMock = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        url: "",
        headers: { get: () => null },
        body: oversizedStream,
      } as unknown as Response);
      vi.stubGlobal("fetch", fetchMock);

      const res = await ParseMediaMetaData.probeM3U8(target);

      expect(res).toMatchObject({ duration: 0, timedOut: false, failed: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(cancelled).toBe(true);
    });

    it("content-length 未超限（等于或小于 1 MiB）：照常读出并解析", async () => {
      const target = "https://cdn.example.com/vod/edge.m3u8";
      for (const declared of [String(M3U8_PROXY_MAX), "1024"]) {
        const direct = streamResponse(vod, { "content-length": declared });
        const fetchMock = vi.fn().mockResolvedValueOnce(direct.response);
        vi.stubGlobal("fetch", fetchMock);

        const res = await ParseMediaMetaData.probeM3U8(target);
        expect(res.duration, declared).toBe(20);
        expect(res.failed, declared).toBeUndefined();
        expect(fetchMock, declared).toHaveBeenCalledTimes(1);
      }
    });

    it("getM3U8Duration：直连超 1 MiB 时返回 0（正常剧集列表远小于此）", async () => {
      const target = "https://cdn.example.com/vod/huge.m3u8";
      const fetchMock = vi.fn(async () => {
        const lower = new Map([["content-length", String(M3U8_PROXY_MAX + 1)]]);
        return {
          ok: true,
          status: 200,
          url: "",
          headers: { get: (n: string) => lower.get(n.toLowerCase()) ?? null },
          body: { cancel: vi.fn(async () => {}) },
        } as unknown as Response;
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(ParseMediaMetaData.getM3U8Duration(target)).resolves.toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("probeFlvReachability", () => {
    const target = "https://live.example.com/room/123.flv";

    it("开了跨域：直连一次、不带 Range 等自定义头；非 2xx（401/403/500）取消响应体后状态原样带回（statusVia: direct）", async () => {
      for (const status of [401, 403, 500]) {
        const direct = headOnlyResponse(status);
        const fetchMock = vi.fn().mockResolvedValueOnce(direct.response);
        vi.stubGlobal("fetch", fetchMock);

        const res = await ParseMediaMetaData.probeFlvReachability(target);

        expect(res, String(status)).toEqual({
          httpStatus: status,
          statusVia: "direct",
        });
        expect(fetchMock, String(status)).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0], String(status)).toBe(target);
        const init = fetchMock.mock.calls[0][1] as RequestInit;
        expect(init.headers, String(status)).toBeUndefined();
        expect(init.method ?? "GET", String(status)).toBe("GET");
        expect(direct.cancel, String(status)).toHaveBeenCalledOnce();
      }
    });

    it("直连 2xx（200/206）但响应体不可流式读（无 getReader）：取消响应体并标 unreadable（读不到，不误标非法体）", async () => {
      for (const status of [200, 206]) {
        const direct = headOnlyResponse(status);
        const fetchMock = vi.fn().mockResolvedValueOnce(direct.response);
        vi.stubGlobal("fetch", fetchMock);

        const res = await ParseMediaMetaData.probeFlvReachability(target);

        expect(res, String(status)).toEqual({
          httpStatus: status,
          statusVia: "direct",
          unreadable: true,
        });
        expect(fetchMock, String(status)).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0], String(status)).toBe(target);
        const init = fetchMock.mock.calls[0][1] as RequestInit;
        expect(init.headers, String(status)).toBeUndefined();
        expect(init.method ?? "GET", String(status)).toBe("GET");
        expect(direct.cancel, String(status)).toHaveBeenCalledOnce();
      }
    });

    it("直连 2xx 但读流中途网络错误（非中止）：标 unreadable（读不到），不误标非法体", async () => {
      // 流先给一段 FLV 前缀再 error：已入队分片可读、后续 read() 拒绝，走读头 catch 的「读不出结论」
      const brokenStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([0x46, 0x4c, 0x56, 0x01, 0x05]));
          controller.error(new TypeError("network error"));
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: brokenStream,
        } as unknown as Response),
      );

      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({
        httpStatus: 200,
        statusVia: "direct",
        unreadable: true,
      });
    });

    it("直连拿到 404 / 410：原样带回（statusVia: direct，可判失效），不再经代理", async () => {
      for (const status of [404, 410]) {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(headOnlyResponse(status).response);
        vi.stubGlobal("fetch", fetchMock);

        await expect(
          ParseMediaMetaData.probeFlvReachability(target),
        ).resolves.toEqual({ httpStatus: status, statusVia: "direct" });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    });

    it("直连被拦、代理回 2xx：corsBlocked；代理带 maxBytes=1 与 Range: bytes=0-0，一共两次请求", async () => {
      for (const status of [200, 206]) {
        const proxy = headOnlyResponse(status);
        const fetchMock = vi
          .fn()
          .mockRejectedValueOnce(blockedByBrowser())
          .mockResolvedValueOnce(proxy.response);
        vi.stubGlobal("fetch", fetchMock);

        const res = await ParseMediaMetaData.probeFlvReachability(target);

        expect(res, String(status)).toEqual({ corsBlocked: true });
        expect(fetchMock, String(status)).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0], String(status)).toBe(target);
        expect(fetchMock.mock.calls[1][0], String(status)).toBe(
          proxyOf(target, 1),
        );
        expect(
          (fetchMock.mock.calls[1][1] as RequestInit).headers,
          String(status),
        ).toEqual({ Range: "bytes=0-0" });
        expect(proxy.cancel, String(status)).toHaveBeenCalledOnce();
      }
    });

    it("直连被拦、代理回非 2xx：带回代理的状态码（statusVia: proxy）；代理也 reject：双拒标 unreadable", async () => {
      for (const status of [403, 404, 410, 502]) {
        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockRejectedValueOnce(blockedByBrowser())
            .mockResolvedValueOnce(headOnlyResponse(status).response),
        );
        await expect(
          ParseMediaMetaData.probeFlvReachability(target),
          String(status),
        ).resolves.toEqual({ httpStatus: status, statusVia: "proxy" });
      }

      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(blockedByBrowser())
        .mockRejectedValueOnce(blockedByBrowser());
      vi.stubGlobal("fetch", fetchMock);
      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({ unreadable: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("超时或中止一律 timedOut：直连挂起、代理挂起、外部中止，预算为 0 或已中止时零请求", async () => {
      vi.useFakeTimers();

      const directHang = vi.fn(hangUntilAbort);
      vi.stubGlobal("fetch", directHang);
      const pendingDirect = ParseMediaMetaData.probeFlvReachability(target, {
        timeoutMs: 8000,
      });
      await vi.advanceTimersByTimeAsync(8000);
      await expect(pendingDirect).resolves.toEqual({ timedOut: true });
      expect(directHang).toHaveBeenCalledTimes(1);

      const proxyHang = vi
        .fn()
        .mockRejectedValueOnce(blockedByBrowser())
        .mockImplementationOnce(hangUntilAbort);
      vi.stubGlobal("fetch", proxyHang);
      const pendingProxy = ParseMediaMetaData.probeFlvReachability(target, {
        timeoutMs: 5000,
      });
      await vi.advanceTimersByTimeAsync(5000);
      await expect(pendingProxy).resolves.toEqual({ timedOut: true });
      expect(proxyHang).toHaveBeenCalledTimes(2);

      const external = new AbortController();
      const externalHang = vi.fn(hangUntilAbort);
      vi.stubGlobal("fetch", externalHang);
      const pendingExternal = ParseMediaMetaData.probeFlvReachability(target, {
        signal: external.signal,
      });
      external.abort();
      await expect(pendingExternal).resolves.toEqual({ timedOut: true });

      const none = vi.fn();
      vi.stubGlobal("fetch", none);
      await expect(
        ParseMediaMetaData.probeFlvReachability(target, { timeoutMs: 0 }),
      ).resolves.toEqual({ timedOut: true });
      await expect(
        ParseMediaMetaData.probeFlvReachability(target, {
          signal: AbortSignal.abort(),
        }),
      ).resolves.toEqual({ timedOut: true });
      expect(none).not.toHaveBeenCalled();
    });

    function amf0String(str: string): number[] {
      const bytes = Array.from(new TextEncoder().encode(str));
      return [(bytes.length >> 8) & 0xff, bytes.length & 0xff, ...bytes];
    }

    function amf0Double(num: number): number[] {
      const buf = new ArrayBuffer(8);
      new DataView(buf).setFloat64(0, num, false);
      return Array.from(new Uint8Array(buf));
    }

    function makeFlvWithMeta(options: {
      containerType?: 0x08 | 0x03;
      props?: Array<[string, number[]]>;
      declaredTagSize?: number;
      tagType?: number;
    }): Uint8Array {
      const header = [0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09];
      const prevTag0 = [0x00, 0x00, 0x00, 0x00];
      const tagType = options.tagType ?? 18;
      let payload: number[] = [];
      if (tagType === 18) {
        const containerType = options.containerType ?? 0x08;
        payload = [0x02, ...amf0String("onMetaData"), containerType];
        if (containerType === 0x08) {
          const count = options.props?.length ?? 0;
          payload.push(
            (count >>> 24) & 0xff,
            (count >>> 16) & 0xff,
            (count >>> 8) & 0xff,
            count & 0xff,
          );
        }
        for (const [k, v] of options.props ?? []) {
          payload.push(...amf0String(k), ...v);
        }
        payload.push(0x00, 0x00, 0x09);
      } else {
        payload = [0x17, 0x00, 0x00, 0x00, 0x00];
      }
      const dataSize = options.declaredTagSize ?? payload.length;
      const tagHeader = [
        tagType,
        (dataSize >> 16) & 0xff,
        (dataSize >> 8) & 0xff,
        dataSize & 0xff,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
      ];
      return new Uint8Array([...header, ...prevTag0, ...tagHeader, ...payload]);
    }

    it("FLV 头部解析：点播 onMetaData 取整时长、超长 tag 提前截停、直播 duration=0 / 缺字段 / 直接音视频 tag 均判直播", () => {
      const vod = makeFlvWithMeta({
        props: [
          ["width", [0x00, ...amf0Double(852)]],
          ["encoder", [0x02, ...amf0String("Lavf57")]],
          ["stereo", [0x01, 1]],
          ["duration", [0x00, ...amf0Double(33.033)]],
        ],
      });
      expect(parseFlvHeaderDuration(vod, true)).toEqual({
        kind: "vod",
        duration: 33,
      });

      // Object 类型（0x03）+ 短于 1 秒的点播时长保底 1 秒
      const shortVod = makeFlvWithMeta({
        containerType: 0x03,
        props: [["duration", [0x00, ...amf0Double(0.4)]]],
      });
      expect(parseFlvHeaderDuration(shortVod, true)).toEqual({
        kind: "vod",
        duration: 1,
      });

      // 24 小时上限边界合法
      expect(
        parseFlvHeaderDuration(
          makeFlvWithMeta({
            props: [
              ["duration", [0x00, ...amf0Double(MAX_DIRECT_MEDIA_DURATION)]],
            ],
          }),
          true,
        ),
      ).toEqual({ kind: "vod", duration: MAX_DIRECT_MEDIA_DURATION });

      // 超限、NaN、Infinity、负时长均落直播
      for (const bad of [
        MAX_DIRECT_MEDIA_DURATION + 1,
        1e9,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        -12.5,
      ]) {
        expect(
          parseFlvHeaderDuration(
            makeFlvWithMeta({
              props: [["duration", [0x00, ...amf0Double(bad)]]],
            }),
            true,
          ),
          String(bad),
        ).toEqual({ kind: "live" });
      }

      // 嵌套 AMF0（Object + ECMA Array + Strict Array + Null/Undefined/Date/LongString）跳过后正确读出 duration
      const nestedObject: number[] = [
        0x03,
        ...amf0String("nested"),
        0x08,
        0,
        0,
        0,
        1,
        ...amf0String("arr"),
        0x0a,
        0,
        0,
        0,
        3,
        0x05, // Null
        0x06, // Undefined
        0x0b,
        ...amf0Double(1700000000000),
        0x00,
        0x00, // Date
        0x00,
        0x00,
        0x09, // end ECMA Array
        ...amf0String("long"),
        0x0c,
        0,
        0,
        0,
        4,
        0x74,
        0x65,
        0x73,
        0x74, // Long String "test"
        0x00,
        0x00,
        0x09, // end Object
      ];
      expect(
        parseFlvHeaderDuration(
          makeFlvWithMeta({
            props: [
              ["keyframes", nestedObject],
              ["duration", [0x00, ...amf0Double(95.4)]],
            ],
          }),
          true,
        ),
      ).toEqual({ kind: "vod", duration: 95 });

      // 超过 AMF0 最大嵌套深度安全降级为 live，不栈溢出
      let deepObj: number[] = [0x00, ...amf0Double(1)];
      for (let d = 0; d < 10; d++) {
        deepObj = [0x03, ...amf0String("x"), ...deepObj, 0x00, 0x00, 0x09];
      }
      expect(
        parseFlvHeaderDuration(
          makeFlvWithMeta({
            props: [
              ["deep", deepObj],
              ["duration", [0x00, ...amf0Double(50)]],
            ],
          }),
          true,
        ),
      ).toEqual({ kind: "live" });

      // 双 ScriptData：首 tag 为 onCuePoint，第二 tag 为 onMetaData
      {
        const makeScriptTag = (
          eventName: string,
          props: Array<[string, number[]]>,
        ) => {
          const body: number[] = [
            0x02,
            ...amf0String(eventName),
            0x08,
            0,
            0,
            0,
            props.length,
          ];
          for (const [k, v] of props) body.push(...amf0String(k), ...v);
          body.push(0x00, 0x00, 0x09);
          const sz = body.length;
          const prevSize = 11 + sz;
          return [
            18,
            (sz >> 16) & 0xff,
            (sz >> 8) & 0xff,
            sz & 0xff,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            ...body,
            (prevSize >>> 24) & 0xff,
            (prevSize >>> 16) & 0xff,
            (prevSize >>> 8) & 0xff,
            prevSize & 0xff,
          ];
        };
        const twoScriptFlv = new Uint8Array([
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
          ...makeScriptTag("onCuePoint", [
            ["name", [0x02, ...amf0String("intro")]],
          ]),
          ...makeScriptTag("onMetaData", [
            ["duration", [0x00, ...amf0Double(77.2)]],
          ]),
        ]);
        expect(parseFlvHeaderDuration(twoScriptFlv, true)).toEqual({
          kind: "vod",
          duration: 77,
        });
      }

      // 声明超大 ScriptData（如含 100 KB keyframes）但 duration 在前部：不等完整 tag 立即出结果
      const hugeKeyframes = makeFlvWithMeta({
        declaredTagSize: 120 * 1024,
        props: [["duration", [0x00, ...amf0Double(125.6)]]],
      });
      expect(parseFlvHeaderDuration(hugeKeyframes, false)).toEqual({
        kind: "vod",
        duration: 126,
      });

      // duration === 0 或缺少 duration 或首 tag 直接是音频（tagType=8）/ 视频（tagType=9）：均为直播流
      expect(
        parseFlvHeaderDuration(
          makeFlvWithMeta({ props: [["duration", [0x00, ...amf0Double(0)]]] }),
          false,
        ),
      ).toEqual({ kind: "live" });
      expect(
        parseFlvHeaderDuration(
          makeFlvWithMeta({ props: [["width", [0x00, ...amf0Double(1280)]]] }),
          false,
        ),
      ).toEqual({ kind: "live" });
      expect(
        parseFlvHeaderDuration(makeFlvWithMeta({ tagType: 8 }), false),
      ).toEqual({ kind: "live" });
      expect(
        parseFlvHeaderDuration(makeFlvWithMeta({ tagType: 9 }), false),
      ).toEqual({ kind: "live" });

      // 非 FLV 字节返回 not_flv
      expect(
        parseFlvHeaderDuration(
          new TextEncoder().encode("<html>hi</html>"),
          true,
        ),
      ).toEqual({ kind: "not_flv" });
      expect(
        parseFlvHeaderDuration(new Uint8Array([0x46, 0x4c, 0x56]), true),
      ).toEqual({ kind: "not_flv" });
    });

    it("直连 2xx FLV 流式读头：16 KiB 截停落直播并取消流；2xx HTML 不误判直播", async () => {
      // 1. 16 KiB 截停：合法 FLV 头 + 超大 onMetaData，前 16 KiB 全是填充字符串（无 duration）
      const filler = new Uint8Array(20 * 1024).fill(0x61);
      const longStrPayload = new Uint8Array([
        0x02,
        ...amf0String("onMetaData"),
        0x08,
        0,
        0,
        0,
        2,
        ...amf0String("pad"),
        0x0c,
        (filler.length >>> 24) & 0xff,
        (filler.length >>> 16) & 0xff,
        (filler.length >>> 8) & 0xff,
        filler.length & 0xff,
        ...filler,
      ]);
      const dataSize = longStrPayload.length;
      const hugeFlv = new Uint8Array([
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
        (dataSize >> 16) & 0xff,
        (dataSize >> 8) & 0xff,
        dataSize & 0xff,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...longStrPayload,
      ]);
      let chunkIndex = 0;
      let capCancelled = false;
      const cappedStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const start = chunkIndex * 4096;
            chunkIndex++;
            if (start >= hugeFlv.length) {
              controller.close();
              return;
            }
            controller.enqueue(hugeFlv.subarray(start, start + 4096));
          },
          cancel() {
            capCancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: cappedStream,
        } as unknown as Response),
      );
      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({
        httpStatus: 200,
        statusVia: "direct",
        duration: LIVE_STREAM_DEFAULT_DURATION,
        isLive: true,
      });
      expect(chunkIndex).toBe(4); // 4 * 4096 = 16 KiB 即截停
      expect(capCancelled).toBe(true);

      // 2. 2xx HTML 响应：不是 FLV，不误判直播也不返回时长，立即取消流并标 invalidBody
      let htmlCancelled = false;
      const htmlStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<html>blocked</html>"));
        },
        cancel() {
          htmlCancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: htmlStream,
        } as unknown as Response),
      );
      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({
        httpStatus: 200,
        statusVia: "direct",
        invalidBody: true,
      });
      expect(htmlCancelled).toBe(true);
    });

    it("直连 2xx FLV 流式读头：分片送达可解出点播时长并在拿完即取消流；直播流返回 21600s；挂起仍受 8s 超时约束", async () => {
      const vod = makeFlvWithMeta({
        props: [["duration", [0x00, ...amf0Double(33.033)]]],
      });
      let pullCount = 0;
      let cancelled = false;
      const vodStream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pullCount++;
            if (pullCount === 1) controller.enqueue(vod.subarray(0, 20));
            else if (pullCount === 2) controller.enqueue(vod.subarray(20));
            else controller.enqueue(new Uint8Array(4096));
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: vodStream,
        } as unknown as Response),
      );
      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({
        httpStatus: 200,
        statusVia: "direct",
        duration: 33,
        isLive: false,
      });
      expect(pullCount).toBe(2);
      expect(cancelled).toBe(true);

      // 持续 HTTP-FLV 直播流：首包 onMetaData duration=0，立刻判直播并取消流
      const live = makeFlvWithMeta({
        props: [["duration", [0x00, ...amf0Double(0)]]],
      });
      let liveCancelled = false;
      const liveStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(live);
        },
        cancel() {
          liveCancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: liveStream,
        } as unknown as Response),
      );
      await expect(
        ParseMediaMetaData.probeFlvReachability(target),
      ).resolves.toEqual({
        httpStatus: 200,
        statusVia: "direct",
        duration: LIVE_STREAM_DEFAULT_DURATION,
        isLive: true,
      });
      expect(liveCancelled).toBe(true);

      // 拿到 200 响应头后流挂起不给字节：到期 timedOut 并取消流
      vi.useFakeTimers();
      let stallCancelled = false;
      const stallStream = new ReadableStream<Uint8Array>({
        pull() {
          return new Promise(() => {});
        },
        cancel() {
          stallCancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: stallStream,
        } as unknown as Response),
      );
      const pending = ParseMediaMetaData.probeFlvReachability(target, {
        timeoutMs: 3000,
      });
      await vi.advanceTimersByTimeAsync(3000);
      await expect(pending).resolves.toEqual({ timedOut: true });
      expect(stallCancelled).toBe(true);
    });
  });
});

describe("直链探测共享底层工具", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("parseHttpUrl：仅放行 http/https 并规范化 href，其余或非法串返回 undefined", () => {
    expect(parseHttpUrl("https://cdn.example.com/a.mp3?x=1")).toBe(
      "https://cdn.example.com/a.mp3?x=1",
    );
    expect(parseHttpUrl("http://example.com")).toBe("http://example.com/");
    for (const bad of [
      undefined,
      null,
      "",
      "   ",
      "not a url",
      "ftp://files.example.com/a.mp3",
      "javascript:alert(1)",
      "data:text/plain,hi",
    ]) {
      expect(parseHttpUrl(bad), String(bad)).toBeUndefined();
    }
  });

  it("parsePositiveInt 与 isAbortLikeError：边界值精确判定", () => {
    expect(parsePositiveInt("123")).toBe(123);
    expect(parsePositiveInt(" 4096 ")).toBe(4096);
    for (const bad of [
      undefined,
      null,
      "",
      "0",
      "-1",
      "12.3",
      "12px",
      "9007199254740992", // MAX_SAFE_INTEGER + 1
    ]) {
      expect(parsePositiveInt(bad), String(bad)).toBeUndefined();
    }

    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    const timeoutErr = new Error("timed out");
    timeoutErr.name = "TimeoutError";
    expect(isAbortLikeError(abortErr)).toBe(true);
    expect(isAbortLikeError(timeoutErr)).toBe(true);
    expect(isAbortLikeError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isAbortLikeError(null)).toBe(false);
    expect(isAbortLikeError("AbortError")).toBe(false);
  });

  it("buildCorsProxyUrl：带 ?url= 的基址追加 &maxBytes=，无 ? 的基址返回裸基址且绝不出现 maxBytes", () => {
    const target = "https://cdn.example.com/a.mp3?x=1";
    const encoded = encodeURIComponent(target);

    // 带 ? 的基址（SendFetch.cncors 就是 ?url= 结尾的形态）：照旧追加 &maxBytes=
    expect(buildCorsProxyUrl(target, SendFetch.cncors, 1024)).toBe(
      `${SendFetch.cncors}${encoded}&maxBytes=1024`,
    );

    // 无 ? 的 path 式基址：maxBytes 被丢弃——path 式代理把 / 后整段当目标 URL，
    // 追加会污染目标；钉死「绝不出现 maxBytes」，防好心把丢参演进成畸形 query
    const pathStyle = buildCorsProxyUrl(target, "https://p.example/", 1024);
    expect(pathStyle).toBe(`https://p.example/${encoded}`);
    expect(pathStyle).not.toContain("maxBytes");

    // 不传 maxBytes：两臂都只做原样拼接
    expect(buildCorsProxyUrl(target, SendFetch.cncors)).toBe(
      `${SendFetch.cncors}${encoded}`,
    );
    expect(buildCorsProxyUrl(target, "https://p.example/")).toBe(
      `https://p.example/${encoded}`,
    );
  });

  it("buildCorsProxyUrl：畸形输入按现实现钉住（裸 ? 结尾基址 / 带 # 片段目标 / 空串）", () => {
    const enc = encodeURIComponent("https://a.example/x.mp3");

    // 基址以裸 ? 结尾：includes 命中，照样追加 &maxBytes=（拼出无名首参数的畸形 query）
    expect(
      buildCorsProxyUrl("https://a.example/x.mp3", "https://p.example/?", 1024),
    ).toBe(`https://p.example/?${enc}&maxBytes=1024`);

    // 目标带 # 片段：整段 encodeURIComponent，# 编码成 %23 原样拼进基址
    const frag = "https://cdn.example.com/a.mp3#t=5";
    expect(buildCorsProxyUrl(frag, "https://p.example/")).toBe(
      `https://p.example/${encodeURIComponent(frag)}`,
    );

    // 空串基址：只剩编码后的目标，maxBytes 照无 ? 臂丢弃；空目标：只剩基址本身
    expect(buildCorsProxyUrl("https://a.example/x.mp3", "", 1024)).toBe(enc);
    expect(buildCorsProxyUrl("", "https://p.example/")).toBe(
      "https://p.example/",
    );
  });

  it("getEffectiveCorsProxy：只认 Environment 写入的两个已知 SCF 节点，页面脚本改写任意地址一律回不可变默认（审查 #10）", () => {
    // 已知节点荣誉：香港（与默认值不同串，具判别力）
    window.iirosemedia = { cors: SendFetch.malaysiacors };
    expect(getEffectiveCorsProxy()).toBe(SendFetch.malaysiacors);

    // 页面脚本运行期改写为任意（攻击者）地址：忽略，回退不可变默认
    window.iirosemedia = { cors: "https://evil.example/proxy?url=" };
    expect(getEffectiveCorsProxy()).toBe(SendFetch.cncors);

    // 投毒回归臂：fallback 若改读 SendFetch.cors 且运行期被改写（防御性回归——
    // UMD 不暴露 SendFetch，页面脚本实际够不到它；static 块已于 14.6 移除），
    // 回退绝不能落到被改写的值上
    const savedCors = SendFetch.cors;
    SendFetch.cors = "https://poisoned.example/proxy?url=";
    try {
      window.iirosemedia = { cors: "https://evil.example/proxy?url=" };
      expect(getEffectiveCorsProxy()).toBe(SendFetch.cncors);
    } finally {
      SendFetch.cors = savedCors;
    }

    // 未设置 / cors 缺失 / window.iirosemedia 整个不存在：默认
    window.iirosemedia = {};
    expect(getEffectiveCorsProxy()).toBe(SendFetch.cncors);
    delete (window as { iirosemedia?: unknown }).iirosemedia;
    try {
      expect(getEffectiveCorsProxy()).toBe(SendFetch.cncors);
    } finally {
      window.iirosemedia = { cors: SendFetch.cncors };
    }
  });

  it("createTimeoutSignal：超时中止、外部信号联动，cleanup 清除定时器与外部监听", () => {
    vi.useFakeTimers();

    // 1. 到点自动中止并清外部监听与定时器
    const ext1 = new AbortController();
    const removeSpy1 = vi.spyOn(ext1.signal, "removeEventListener");
    const t1 = createTimeoutSignal(1000, ext1.signal);
    expect(t1.signal.aborted).toBe(false);
    vi.advanceTimersByTime(999);
    expect(t1.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(t1.signal.aborted).toBe(true);
    expect(removeSpy1).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    t1.cleanup();

    // 2. 正常 cleanup 清定时器与外部监听，后续到点或外部 abort 都不触发
    const ext2 = new AbortController();
    const removeSpy = vi.spyOn(ext2.signal, "removeEventListener");
    const t2 = createTimeoutSignal(1000, ext2.signal);
    t2.cleanup();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2000);
    ext2.abort();
    expect(t2.signal.aborted).toBe(false);

    // 3. 外部信号中止立即联动并清定时器（未调 cleanup 之前即清零）
    const ext3 = new AbortController();
    const t3 = createTimeoutSignal(5000, ext3.signal);
    ext3.abort();
    expect(t3.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    t3.cleanup();

    // 4. 传入已中止的外部信号：立即可见 aborted 且不挂定时器
    const ext4 = AbortSignal.abort();
    const t4 = createTimeoutSignal(5000, ext4);
    expect(t4.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    t4.cleanup();
  });
});
