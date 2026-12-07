import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SendFetch } from "../Api";
import {
  LIVE_STREAM_DEFAULT_DURATION,
  ParseMediaMetaData,
} from "./parseMediaMetaData";
import { UrlExtractor } from "./UrlExtractor";

function makeHeaders(map: Record<string, string>) {
  const lower = new Map(
    Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    get: (name: string) => lower.get(name.toLowerCase()) ?? null,
  };
}

function mockResponse(
  status: number,
  headers: Record<string, string> = {},
  bodyText = "",
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: makeHeaders(headers),
    text: async () => bodyText,
    body: { cancel: vi.fn(async () => {}) },
  } as unknown as Response;
}

describe("UrlExtractor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.iirosemedia = { cors: SendFetch.cncors };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("extract 自然标题与结构化标题提取", () => {
    it("提取前缀与后缀自然标题，并剥离边缘分隔符与未配对括号", () => {
      expect(
        UrlExtractor.extract(
          "@千与千寻 https://cdn.example.com/2026-03/1080p/index.m3u8",
        ),
      ).toEqual({
        url: "https://cdn.example.com/2026-03/1080p/index.m3u8",
        titleHint: "千与千寻",
        originalInput:
          "@千与千寻 https://cdn.example.com/2026-03/1080p/index.m3u8",
      });

      expect(
        UrlExtractor.extract("@https://cdn.example.com/a.mp3 晴天"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "晴天",
      });

      expect(
        UrlExtractor.extract(
          "@千与千寻 (Live) - https://cdn.example.com/a.mp3",
        ),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "千与千寻 (Live)",
      });

      expect(
        UrlExtractor.extract("@千与千寻：https://cdn.example.com/a.mp3"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "千与千寻",
      });

      expect(
        UrlExtractor.extract("@千与千寻 (https://cdn.example.com/a.mp3)"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "千与千寻",
      });

      expect(
        UrlExtractor.extract("@(https://cdn.example.com/a.mp3) 晴天"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "晴天",
      });

      expect(
        UrlExtractor.extract("@(Live) 晴天 (https://cdn.example.com/a.mp3)"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "(Live) 晴天",
      });

      expect(
        UrlExtractor.extract("@[MV] 千与千寻 [https://cdn.example.com/a.mp3]"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "[MV] 千与千寻",
      });

      expect(
        UrlExtractor.extract(
          "@（现场）千与千寻（https://cdn.example.com/a.mp3）",
        ),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "（现场）千与千寻",
      });
    });

    it("纯 URL 或被括号/标点包裹的 URL 无余文时 titleHint 为 undefined，多余 URL 不入标题", () => {
      expect(
        UrlExtractor.extract("@https://cdn.example.com/a.mp3")?.titleHint,
      ).toBeUndefined();
      expect(
        UrlExtractor.extract("@(https://cdn.example.com/a.mp3)"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: undefined,
      });
      expect(
        UrlExtractor.extract("@（https://cdn.example.com/a.mp3）")?.titleHint,
      ).toBeUndefined();
      expect(
        UrlExtractor.extract(
          "@https://cdn.example.com/a.mp3 https://backup.example.com/b.mp3",
        ),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: undefined,
      });
      expect(
        UrlExtractor.extract(
          "@千与千寻 https://cdn.example.com/a.mp3 https://backup.example.com/b.mp3",
        ),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "千与千寻",
      });
      expect(
        UrlExtractor.extract("@https://cdn.example.com/a.mp3 b23.tv/abc123")
          ?.titleHint,
      ).toBeUndefined();
    });

    it("保留 【】 / 《》 / 分享歌单: 既有优先级，且不干扰纯文本 @词 与无协议知名域名", () => {
      expect(
        UrlExtractor.extract(
          "@推荐【测试曲目#BV123】https://www.bilibili.com/video/BV123",
        ),
      ).toMatchObject({
        url: "https://www.bilibili.com/video/BV123",
        titleHint: "测试曲目",
      });

      expect(
        UrlExtractor.extract(
          "@分享周杰伦的单曲《晴天》: https://music.163.com/song?id=186016",
        ),
      ).toMatchObject({
        url: "https://music.163.com/song?id=186016",
        titleHint: "晴天",
      });

      expect(
        UrlExtractor.extract(
          "@分享歌单: Top Hits https://music.163.com/playlist?id=123",
        ),
      ).toMatchObject({
        url: "https://music.163.com/playlist?id=123",
        titleHint: "Top Hits",
      });

      // 结构化标记内为 URL 或空歌单名时不泄露 URL 或裸标签进 titleHint
      expect(
        UrlExtractor.extract("@分享歌单: https://cdn.example.com/a.mp3"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: undefined,
      });

      expect(
        UrlExtractor.extract(
          "@分享歌单: https://music.163.com/playlist?id=123",
        ),
      ).toMatchObject({
        url: "https://music.163.com/playlist?id=123",
        titleHint: undefined,
      });

      expect(
        UrlExtractor.extract("@【https://cdn.example.com/a.mp3】"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: undefined,
      });

      expect(
        UrlExtractor.extract("@《https://cdn.example.com/a.mp3》"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: undefined,
      });

      expect(
        UrlExtractor.extract("@千与千寻【https://cdn.example.com/a.mp3】"),
      ).toMatchObject({
        url: "https://cdn.example.com/a.mp3",
        titleHint: "千与千寻",
      });

      expect(UrlExtractor.extract("@b23.tv/abc123")).toMatchObject({
        url: "https://b23.tv/abc123",
        titleHint: undefined,
      });

      expect(UrlExtractor.extract("@周杰伦")).toBeNull();
      expect(UrlExtractor.getFilenameFromUrl("https://a.com/demo.mp3")).toBe(
        "demo",
      );
    });
  });

  describe("短链域名隔离", () => {
    it("仅 b23.tv / 163cn.tv 识别为短链，普通大文件直链跳过 resolveShortUrl 零网络请求", async () => {
      expect(UrlExtractor.isShortLinkUrl("https://b23.tv/abc123")).toBe(true);
      expect(UrlExtractor.isShortLinkUrl("https://163cn.tv/xyz")).toBe(true);
      expect(
        UrlExtractor.isShortLinkUrl("https://cdn.example.com/big.mp4"),
      ).toBe(false);
      expect(
        UrlExtractor.isShortLinkUrl("https://cdn.example.com/b23.tv/big.mp4"),
      ).toBe(false);
      expect(UrlExtractor.isShortLinkUrl("https://evil-b23.tv/x")).toBe(false);

      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const bigUrl = "https://cdn.example.com/huge-movie.mp4";
      const resolved = await UrlExtractor.resolveShortUrl(bigUrl);
      expect(resolved).toBe(bigUrl);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("短链追踪失败时退回原 URL", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockRejectedValue(new Error("network fail")),
      );
      const shortUrl = "https://163cn.tv/fail123";
      await expect(UrlExtractor.resolveShortUrl(shortUrl)).resolves.toBe(
        shortUrl,
      );
    });

    it("经代理解析短链：有 X-Final-Url 就取它，200 体里误导的 <a href> 不看", async () => {
      const shortUrl = "https://163cn.tv/abc123";
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockResponse(
          200,
          {
            "X-Final-Url": "https://y.music.163.com/m/song?id=186016&uct2=x",
          },
          '<html><a href="https://music.163.com/download">下载客户端</a></html>',
        ),
      );
      vi.stubGlobal("fetch", fetchMock);

      await expect(UrlExtractor.resolveShortUrl(shortUrl)).resolves.toBe(
        "https://y.music.163.com/m/song?id=186016&uct2=x",
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe(
        `${SendFetch.cncors}${encodeURIComponent(shortUrl)}&maxBytes=65536`,
      );
    });

    it("最终那一跳回 404 也取 X-Final-Url", async () => {
      const shortUrl = "https://b23.tv/xyz789";
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(mockResponse(502)) // b23.wtf 不可用
        .mockResolvedValueOnce(
          mockResponse(
            404,
            { "X-Final-Url": "https://www.bilibili.com/video/BV1GJ411x7h7" },
            '<a href="https://www.bilibili.com/">首页</a>',
          ),
        );
      vi.stubGlobal("fetch", fetchMock);

      await expect(UrlExtractor.resolveShortUrl(shortUrl)).resolves.toBe(
        "https://www.bilibili.com/video/BV1GJ411x7h7",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("代理没回 X-Final-Url（或不是 http(s) 地址）时照旧从 <a href> 取", async () => {
      const headerCases: Record<string, string>[] = [
        {},
        { "X-Final-Url": "javascript:alert(1)" },
      ];
      for (const headers of headerCases) {
        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockResolvedValueOnce(
              mockResponse(
                200,
                headers,
                '<a href="https://music.163.com/song?id=1&amp;userid=2">Found</a>',
              ),
            ),
        );

        await expect(
          UrlExtractor.resolveShortUrl("https://163cn.tv/old123"),
          JSON.stringify(headers),
        ).resolves.toBe("https://music.163.com/song?id=1&userid=2");
      }
    });
  });

  describe("格式矩阵与 #ext=.xxx 尾缀", () => {
    it("支持 .m4v / .opus / .oga 及大写 .M3U8，且明确不支持格式零请求标出 blocked（不误拦 .ts）", async () => {
      expect(UrlExtractor.isVideoExtension("https://a.com/v.m4v?t=1")).toBe(
        true,
      );
      expect(UrlExtractor.isVideoExtension("https://a.com/live.M3U8")).toBe(
        true,
      );
      expect(UrlExtractor.isM3U8Extension("https://a.com/live.M3U8?k=1")).toBe(
        true,
      );
      expect(UrlExtractor.isAudioExtension("https://a.com/a.opus")).toBe(true);
      expect(UrlExtractor.isAudioExtension("https://a.com/a.OGA")).toBe(true);
      expect(
        UrlExtractor.isUnsupportedExtension(
          "https://github.com/u/r/blob/main/index.ts",
        ),
      ).toBe(false);

      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      for (const ext of [
        "mpd",
        "wma",
        "ape",
        "amr",
        "dsf",
        "dff",
        "wmv",
        "avi",
        "rmvb",
        "rm",
        "mid",
        "midi",
      ]) {
        const url = `https://cdn.example.com/sample.${ext}`;
        expect(UrlExtractor.isAudioExtension(url)).toBe(false);
        expect(UrlExtractor.isVideoExtension(url)).toBe(false);
        expect(UrlExtractor.isUnsupportedExtension(url)).toBe(true);
        const probe = await UrlExtractor.probeDirectMedia(url);
        expect(probe).toEqual({
          isMedia: false,
          blocked: { reason: "unsupported", format: ext.toUpperCase() },
        });
      }
      // 明确不支持的格式绝不落入 HEAD/GET 探测
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it(".opus 与 .oga 自动补 #ext=.ogg（原 URL 含 # 时不重复叠加）", async () => {
      vi.spyOn(ParseMediaMetaData, "probeAudioDuration").mockResolvedValue({
        duration: 42,
        isLive: false,
        timedOut: false,
      });

      const opus = await UrlExtractor.probeDirectMedia(
        "https://cdn.example.com/voice.opus",
      );
      expect(opus.isMedia).toBe(true);
      expect(opus.type).toBe("music");
      expect(opus.playbackUrl).toBe(
        "https://cdn.example.com/voice.opus#ext=.ogg",
      );

      const oga = await UrlExtractor.probeDirectMedia(
        "https://cdn.example.com/song.oga?token=1",
      );
      expect(oga.playbackUrl).toBe(
        "https://cdn.example.com/song.oga?token=1#ext=.ogg",
      );

      const withHash = await UrlExtractor.probeDirectMedia(
        "https://cdn.example.com/voice.opus#ext=.ogg",
      );
      expect(withHash.playbackUrl).toBe(
        "https://cdn.example.com/voice.opus#ext=.ogg",
      );
    });

    it("大写 .M3U8 走 probeM3U8，且 404/410 不发破损点播", async () => {
      const m3u8Spy = vi
        .spyOn(ParseMediaMetaData, "probeM3U8")
        .mockResolvedValueOnce({
          duration: LIVE_STREAM_DEFAULT_DURATION,
          isLive: true,
          timedOut: false,
          m3u8Text: "#EXTM3U\n#EXTINF:6,\na.ts",
        });
      const videoSpy = vi.spyOn(ParseMediaMetaData, "probeVideoDuration");

      const live = await UrlExtractor.probeDirectMedia(
        "https://cdn.example.com/LIVE.M3U8",
      );
      expect(m3u8Spy).toHaveBeenCalledOnce();
      expect(videoSpy).not.toHaveBeenCalled();
      expect(live).toMatchObject({
        isMedia: true,
        type: "video",
        isLive: true,
        duration: 21600,
        format: "m3u8",
      });

      m3u8Spy.mockResolvedValueOnce({
        duration: 0,
        isLive: false,
        timedOut: false,
        httpStatus: 404,
        failed: true,
      });
      const missing = await UrlExtractor.probeDirectMedia(
        "https://cdn.example.com/missing.m3u8",
      );
      expect(missing.isMedia).toBe(false);
      expect(missing.httpStatus).toBe(404);
      // 显式 .m3u8 的 404 判失效：不再交还宿站（Entry 9）
      expect(missing.blocked).toEqual({ reason: "gone", status: 404 });
    });
  });

  describe("8 秒统一超时与非超时降级", () => {
    it("显式后缀超时返回 timedOut: true；非超时元数据失败按 duration: 0 放行起播", async () => {
      const videoSpy = vi.spyOn(ParseMediaMetaData, "probeVideoDuration");

      videoSpy.mockResolvedValueOnce({
        duration: 0,
        isLive: false,
        timedOut: true,
      });
      const timedOut = await UrlExtractor.probeDirectMedia(
        "https://slow.example.com/movie.mp4",
        8000,
      );
      expect(timedOut).toEqual({ isMedia: false, timedOut: true });

      videoSpy.mockResolvedValueOnce({
        duration: 0,
        isLive: false,
        timedOut: false,
        failed: true,
      });
      const degraded = await UrlExtractor.probeDirectMedia(
        "https://no-meta.example.com/movie.m4v",
        8000,
      );
      expect(degraded).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 0,
        playbackUrl: "https://no-meta.example.com/movie.m4v",
        format: "m4v",
      });
    });
  });

  describe("无扩展名直链：HEAD → Range: bytes=0-0 GET 降级与 #ext 补齐", () => {
    it("HEAD 优先读取 X-Proxy-Content-Length，无后缀音频补 #ext=.mp3", async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockResponse(200, {
          "content-type": "audio/mpeg",
          "content-length": "0",
          "x-proxy-content-length": "3456789",
          "content-disposition": 'attachment; filename="song.mp3"',
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(ParseMediaMetaData, "probeAudioDuration").mockResolvedValueOnce({
        duration: 210,
        isLive: false,
        timedOut: false,
      });

      const url = "https://cdn.example.com/media/1a643e9e";
      const res = await UrlExtractor.probeDirectMedia(url);

      expect(res).toMatchObject({
        isMedia: true,
        type: "music",
        duration: 210,
        playbackUrl: `${url}#ext=.mp3`,
        contentType: "audio/mpeg",
        contentDisposition: 'attachment; filename="song.mp3"',
        contentLength: 3456789,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].method).toBe("HEAD");
    });

    it("拒 HEAD（405）的无后缀 HLS 降级 Range: bytes=0-0 GET（带 maxBytes=1）并补 #ext=.m3u8", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(mockResponse(405))
        .mockResolvedValueOnce(
          mockResponse(206, {
            "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
            "content-range": "bytes 0-0/4096",
          }),
        );
      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(ParseMediaMetaData, "probeM3U8").mockResolvedValueOnce({
        duration: 180,
        isLive: false,
        timedOut: false,
        m3u8Text: "#EXTM3U\n#EXTINF:180,\na.ts\n#EXT-X-ENDLIST",
      });

      const url = "https://stream.example.com/hls-endpoint";
      const res = await UrlExtractor.probeDirectMedia(url);

      expect(res).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 180,
        playbackUrl: `${url}#ext=.m3u8`,
        format: "m3u8",
        contentLength: 4096,
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1].method).toBe("GET");
      expect(fetchMock.mock.calls[1][1].headers).toEqual({
        Range: "bytes=0-0",
      });
      expect(String(fetchMock.mock.calls[1][0])).toContain("&maxBytes=1");
    });

    it("拒 HEAD（403）的无后缀 FLV 降级 Range GET 并补 #ext=.flv", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(mockResponse(403))
        .mockResolvedValueOnce(
          mockResponse(200, {
            "content-type": "video/x-flv",
            "x-proxy-truncated": "1",
          }),
        )
        // FLV 直连检查：开了跨域，拿到响应头即可
        .mockResolvedValueOnce(
          mockResponse(200, { "content-type": "video/x-flv" }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const videoSpy = vi.spyOn(ParseMediaMetaData, "probeVideoDuration");

      const url = "https://live.example.com/flv-stream";
      const res = await UrlExtractor.probeDirectMedia(url);
      expect(res).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 0,
        playbackUrl: `${url}#ext=.flv`,
        format: "flv",
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2][0]).toBe(url);
      expect(videoSpy).not.toHaveBeenCalled();
    });

    it("Range 降级遇 206 未知总量（bytes 0-0/*）或 chunked 截断 200 时 contentLength 必须为 undefined；有真实总量时保留", async () => {
      const audioSpy = vi
        .spyOn(ParseMediaMetaData, "probeAudioDuration")
        .mockResolvedValue({
          duration: 120,
          isLive: false,
          timedOut: false,
        });

      const fetchMock = vi
        .fn()
        // Case A: HEAD 405 → Range GET 206 with unknown total (bytes 0-0/*) + X-Proxy-Content-Length: 1
        .mockResolvedValueOnce(mockResponse(405))
        .mockResolvedValueOnce(
          mockResponse(206, {
            "content-type": "audio/mpeg",
            "content-range": "bytes 0-0/*",
            "content-length": "1",
            "x-proxy-content-length": "1",
          }),
        )
        // Case B: HEAD 405 → Range GET ignored, chunked 200 with X-Proxy-Truncated: 1 + Content-Length: 1 (no X-Proxy-Content-Length)
        .mockResolvedValueOnce(mockResponse(405))
        .mockResolvedValueOnce(
          mockResponse(200, {
            "content-type": "audio/mpeg",
            "content-length": "1",
            "x-proxy-truncated": "1",
          }),
        )
        // Case C: HEAD 405 → Range GET ignored, 200 with X-Proxy-Truncated: 1 + real X-Proxy-Content-Length
        .mockResolvedValueOnce(mockResponse(405))
        .mockResolvedValueOnce(
          mockResponse(200, {
            "content-type": "audio/mpeg",
            "content-length": "1",
            "x-proxy-truncated": "1",
            "x-proxy-content-length": "9876543",
          }),
        );
      vi.stubGlobal("fetch", fetchMock);

      const unknown206 = await UrlExtractor.probeDirectMedia(
        "https://stream.example.com/unknown-206",
      );
      expect(unknown206.isMedia).toBe(true);
      expect(unknown206.contentLength).toBeUndefined();

      const chunkedTrunc200 = await UrlExtractor.probeDirectMedia(
        "https://stream.example.com/chunked-200",
      );
      expect(chunkedTrunc200.isMedia).toBe(true);
      expect(chunkedTrunc200.contentLength).toBeUndefined();

      const realTotalTrunc200 = await UrlExtractor.probeDirectMedia(
        "https://stream.example.com/known-total-200",
      );
      expect(realTotalTrunc200.isMedia).toBe(true);
      expect(realTotalTrunc200.contentLength).toBe(9876543);
      expect(audioSpy).toHaveBeenCalledTimes(3);
    });

    it("无后缀非媒体（text/html）与 404 不拦（交还宿站）；不支持的媒体 MIME（DASH/WMA/AVI）标出 blocked", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          mockResponse(200, { "content-type": "text/html; charset=utf-8" }),
        )
        .mockResolvedValueOnce(
          mockResponse(200, { "content-type": "application/dash+xml" }),
        )
        .mockResolvedValueOnce(
          mockResponse(200, { "content-type": "audio/x-ms-wma" }),
        )
        .mockResolvedValueOnce(
          mockResponse(200, { "content-type": "video/x-msvideo" }),
        )
        .mockResolvedValueOnce(mockResponse(404))
        .mockResolvedValueOnce(mockResponse(404));
      vi.stubGlobal("fetch", fetchMock);

      const html = await UrlExtractor.probeDirectMedia(
        "https://example.com/page",
      );
      expect(html.isMedia).toBe(false);
      expect(html.blocked).toBeUndefined();

      expect(
        await UrlExtractor.probeDirectMedia("https://example.com/dash"),
      ).toEqual({
        isMedia: false,
        contentType: "application/dash+xml",
        blocked: { reason: "unsupported", format: "DASH" },
      });
      expect(
        await UrlExtractor.probeDirectMedia("https://example.com/wma"),
      ).toEqual({
        isMedia: false,
        contentType: "audio/x-ms-wma",
        blocked: { reason: "unsupported", format: "WMA" },
      });
      expect(
        await UrlExtractor.probeDirectMedia("https://example.com/avi"),
      ).toEqual({
        isMedia: false,
        contentType: "video/x-msvideo",
        blocked: { reason: "unsupported", format: "AVI" },
      });

      const missing = await UrlExtractor.probeDirectMedia(
        "https://example.com/missing",
      );
      expect(missing.isMedia).toBe(false);
      expect(missing.blocked).toBeUndefined();
    });

    it("拒 HEAD（405）降级 Range GET 命中不支持 MIME（WMV/RMVB/AMR/APE/DSF/MIDI）直接标出 blocked", async () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ["video/x-ms-wmv", "WMV"],
        ["application/vnd.rn-realmedia", "RMVB"],
        ["audio/amr", "AMR"],
        ["audio/x-ape", "APE"],
        ["audio/x-dsf", "DSF"],
        ["audio/midi", "MIDI"],
      ];

      for (const [mime, expectedFormat] of cases) {
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(mockResponse(405))
          .mockResolvedValueOnce(
            mockResponse(206, {
              "content-type": `${mime}; charset=binary`,
              "content-range": "bytes 0-0/1024",
            }),
          );
        vi.stubGlobal("fetch", fetchMock);

        const res = await UrlExtractor.probeDirectMedia(
          `https://cdn.example.com/noext/${expectedFormat.toLowerCase()}`,
        );
        expect(res, mime).toEqual({
          isMedia: false,
          contentType: mime,
          blocked: { reason: "unsupported", format: expectedFormat },
        });
        expect(fetchMock, mime).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][1].method, mime).toBe("HEAD");
        expect(fetchMock.mock.calls[1][1].method, mime).toBe("GET");
        expect(fetchMock.mock.calls[1][1].headers, mime).toEqual({
          Range: "bytes=0-0",
        });
      }
    });
  });
});

describe("Entry 9：房间里播不了的直链在探测结果里标出 blocked", () => {
  const PROXY = SendFetch.cncors;
  const proxyOf = (target: string, maxBytes: number) =>
    `${PROXY}${encodeURIComponent(target)}&maxBytes=${maxBytes}`;
  const blockedByBrowser = () => new TypeError("Failed to fetch");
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

  describe("HLS", () => {
    const m3u8Result = (
      extra: Partial<Awaited<ReturnType<typeof ParseMediaMetaData.probeM3U8>>>,
    ) => ({
      duration: 0,
      isLive: false,
      timedOut: false,
      ...extra,
    });

    it("显式 .m3u8：判定顺序固定为超时 → 失效 → 没开跨域", async () => {
      const m3u8Spy = vi.spyOn(ParseMediaMetaData, "probeM3U8");
      const url = "https://cdn.example.com/vod/index.m3u8";

      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ duration: 20, corsBlocked: true }),
      );
      expect(await UrlExtractor.probeDirectMedia(url)).toEqual({
        isMedia: false,
        blocked: { reason: "cors" },
      });

      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ httpStatus: 410, failed: true }),
      );
      expect(await UrlExtractor.probeDirectMedia(url)).toEqual({
        isMedia: false,
        httpStatus: 410,
        blocked: { reason: "gone", status: 410 },
      });

      // 既失效又没开跨域：只判失效
      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ httpStatus: 404, failed: true, corsBlocked: true }),
      );
      expect(await UrlExtractor.probeDirectMedia(url)).toMatchObject({
        isMedia: false,
        blocked: { reason: "gone", status: 404 },
      });

      // 超时优先
      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ timedOut: true, corsBlocked: true }),
      );
      expect(await UrlExtractor.probeDirectMedia(url)).toEqual({
        isMedia: false,
        timedOut: true,
      });

      // 其他读不到（直连 403、代理 403）照旧发出、时长按 0
      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ httpStatus: 403, failed: true }),
      );
      const forbidden = await UrlExtractor.probeDirectMedia(url);
      expect(forbidden).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 0,
        format: "m3u8",
      });
      expect(forbidden.blocked).toBeUndefined();
    });

    it("无扩展名 HLS：只按没开跨域拦；读到 404 / 410 照旧交还宿站", async () => {
      const url = "https://stream.example.com/hls-endpoint";
      const hlsHead = () =>
        mockResponse(200, { "content-type": "application/vnd.apple.mpegurl" });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => hlsHead()),
      );
      const m3u8Spy = vi.spyOn(ParseMediaMetaData, "probeM3U8");

      m3u8Spy.mockResolvedValueOnce(
        m3u8Result({ duration: 20, corsBlocked: true }),
      );
      expect(await UrlExtractor.probeDirectMedia(url)).toEqual({
        isMedia: false,
        blocked: { reason: "cors" },
      });

      for (const status of [404, 410]) {
        m3u8Spy.mockResolvedValueOnce(
          m3u8Result({ httpStatus: status, failed: true, corsBlocked: true }),
        );
        expect(
          await UrlExtractor.probeDirectMedia(url),
          String(status),
        ).toEqual({ isMedia: false, httpStatus: status });
      }
    });
  });

  describe("FLV：一次轻读代替 <video> 探测", () => {
    const explicitUrl = "https://live.example.com/room/123.flv";

    it("显式 .flv 开了跨域：只发一次直连（不带 Range），按 duration 0 发出，不跑 probeVideoDuration", async () => {
      for (const status of [200, 206, 401, 403, 500]) {
        const fetchMock = vi.fn().mockResolvedValueOnce(mockResponse(status));
        vi.stubGlobal("fetch", fetchMock);
        const videoSpy = vi.spyOn(ParseMediaMetaData, "probeVideoDuration");

        const res = await UrlExtractor.probeDirectMedia(explicitUrl);

        expect(res, String(status)).toEqual({
          isMedia: true,
          type: "video",
          duration: 0,
          isLive: false,
          playbackUrl: explicitUrl,
          format: "flv",
        });
        expect(fetchMock, String(status)).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0], String(status)).toBe(explicitUrl);
        expect(
          (fetchMock.mock.calls[0][1] as RequestInit).headers,
          String(status),
        ).toBeUndefined();
        expect(videoSpy, String(status)).not.toHaveBeenCalled();
      }
    });

    it("显式 .flv 没开跨域：直连被拦、代理 2xx（maxBytes=1 + Range: bytes=0-0），两次请求后拦下", async () => {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(blockedByBrowser())
        .mockResolvedValueOnce(
          mockResponse(206, { "content-range": "bytes 0-0/1000000" }),
        );
      vi.stubGlobal("fetch", fetchMock);
      const videoSpy = vi.spyOn(ParseMediaMetaData, "probeVideoDuration");

      expect(await UrlExtractor.probeDirectMedia(explicitUrl)).toEqual({
        isMedia: false,
        blocked: { reason: "cors" },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][0]).toBe(proxyOf(explicitUrl, 1));
      expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual({
        Range: "bytes=0-0",
      });
      expect(videoSpy).not.toHaveBeenCalled();
    });

    it("显式 .flv 失效：直连 404 / 410，或直连被拦后代理 404 / 410", async () => {
      for (const status of [404, 410] as const) {
        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValueOnce(mockResponse(status)),
        );
        expect(
          await UrlExtractor.probeDirectMedia(explicitUrl),
          `direct ${status}`,
        ).toEqual({
          isMedia: false,
          httpStatus: status,
          blocked: { reason: "gone", status },
        });

        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockRejectedValueOnce(blockedByBrowser())
            .mockResolvedValueOnce(mockResponse(status)),
        );
        expect(
          await UrlExtractor.probeDirectMedia(explicitUrl),
          `proxy ${status}`,
        ).toEqual({
          isMedia: false,
          httpStatus: status,
          blocked: { reason: "gone", status },
        });
      }
    });

    it("显式 .flv 直连被拦、代理 403（含拒绝内网地址）或 reject：照旧发出", async () => {
      for (const proxy of [
        () => Promise.resolve(mockResponse(403)),
        () => Promise.reject(blockedByBrowser()),
      ]) {
        const fetchMock = vi
          .fn()
          .mockRejectedValueOnce(blockedByBrowser())
          .mockImplementationOnce(proxy);
        vi.stubGlobal("fetch", fetchMock);

        const res = await UrlExtractor.probeDirectMedia(explicitUrl);
        expect(res).toMatchObject({
          isMedia: true,
          duration: 0,
          isLive: false,
          format: "flv",
        });
        expect(res.blocked).toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(2);
      }
    });

    it("显式 .flv 检查超时：返回 timedOut，不发", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("fetch", vi.fn(hangUntilAbort));

      const pending = UrlExtractor.probeDirectMedia(explicitUrl, 8000);
      await vi.advanceTimersByTimeAsync(8000);

      await expect(pending).resolves.toEqual({
        isMedia: false,
        timedOut: true,
      });
    });

    it("无扩展名 FLV：没开跨域拦下；读到 404 / 410 照旧交还宿站、不判失效", async () => {
      const url = "https://live.example.com/flv-endpoint";
      const flvHead = () =>
        mockResponse(200, { "content-type": "video/x-flv" });

      const corsFetch = vi
        .fn()
        .mockResolvedValueOnce(flvHead())
        .mockRejectedValueOnce(blockedByBrowser())
        .mockResolvedValueOnce(mockResponse(200));
      vi.stubGlobal("fetch", corsFetch);
      expect(await UrlExtractor.probeDirectMedia(url)).toEqual({
        isMedia: false,
        blocked: { reason: "cors" },
      });
      expect(corsFetch.mock.calls[1][0]).toBe(url);
      expect(corsFetch.mock.calls[2][0]).toBe(proxyOf(url, 1));

      for (const status of [404, 410]) {
        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockResolvedValueOnce(flvHead())
            .mockResolvedValueOnce(mockResponse(status)),
        );
        expect(
          await UrlExtractor.probeDirectMedia(url),
          `direct ${status}`,
        ).toEqual({ isMedia: false, httpStatus: status });

        vi.stubGlobal(
          "fetch",
          vi
            .fn()
            .mockResolvedValueOnce(flvHead())
            .mockRejectedValueOnce(blockedByBrowser())
            .mockResolvedValueOnce(mockResponse(status)),
        );
        expect(
          await UrlExtractor.probeDirectMedia(url),
          `proxy ${status}`,
        ).toEqual({ isMedia: false, httpStatus: status });
      }
    });

    it("FLV 透传直连响应头解出的点播时长与直播态（显式 .flv 与无扩展名均生效）", async () => {
      const reachSpy = vi.spyOn(ParseMediaMetaData, "probeFlvReachability");
      reachSpy.mockResolvedValueOnce({
        httpStatus: 200,
        duration: 33,
        isLive: false,
      });
      expect(await UrlExtractor.probeDirectMedia(explicitUrl)).toEqual({
        isMedia: true,
        type: "video",
        duration: 33,
        isLive: false,
        playbackUrl: explicitUrl,
        format: "flv",
      });

      const noExt = "https://live.example.com/live-flv";
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(
            mockResponse(200, { "content-type": "video/x-flv" }),
          ),
      );
      reachSpy.mockResolvedValueOnce({
        httpStatus: 200,
        duration: 21600,
        isLive: true,
      });
      expect(await UrlExtractor.probeDirectMedia(noExt)).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 21600,
        isLive: true,
        playbackUrl: `${noExt}#ext=.flv`,
        format: "flv",
      });
    });

    it("其他显式视频格式照旧跑 probeVideoDuration", async () => {
      const videoSpy = vi
        .spyOn(ParseMediaMetaData, "probeVideoDuration")
        .mockResolvedValue({ duration: 61, isLive: false, timedOut: false });
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      for (const ext of ["mp4", "webm", "mov", "m4v", "mkv"]) {
        const res = await UrlExtractor.probeDirectMedia(
          `https://cdn.example.com/clip.${ext}`,
        );
        expect(res, ext).toMatchObject({ isMedia: true, duration: 61 });
      }
      expect(videoSpy).toHaveBeenCalledTimes(5);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
