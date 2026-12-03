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
        UrlExtractor.extract("@千与千寻 (Live) - https://cdn.example.com/a.mp3"),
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
        UrlExtractor.extract(
          "@https://cdn.example.com/a.mp3 b23.tv/abc123",
        )?.titleHint,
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

      expect(
        UrlExtractor.extract("@b23.tv/abc123"),
      ).toMatchObject({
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
      expect(UrlExtractor.isShortLinkUrl("https://cdn.example.com/big.mp4")).toBe(
        false,
      );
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
    it("支持 .m4v / .opus / .oga 及大写 .M3U8，且明确拒判 .mpd/.wma/.ape/.amr/.dsf/.dff", async () => {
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

      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      for (const ext of ["mpd", "wma", "ape", "amr", "dsf", "dff"]) {
        const url = `https://cdn.example.com/sample.${ext}`;
        expect(UrlExtractor.isAudioExtension(url)).toBe(false);
        expect(UrlExtractor.isVideoExtension(url)).toBe(false);
        expect(UrlExtractor.isUnsupportedExtension(url)).toBe(true);
        const probe = await UrlExtractor.probeDirectMedia(url);
        expect(probe.isMedia).toBe(false);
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
        );
      vi.stubGlobal("fetch", fetchMock);
      vi.spyOn(ParseMediaMetaData, "probeVideoDuration").mockResolvedValueOnce({
        duration: 0,
        isLive: false,
        timedOut: false,
        failed: true,
      });

      const url = "https://live.example.com/flv-stream";
      const res = await UrlExtractor.probeDirectMedia(url);
      expect(res).toMatchObject({
        isMedia: true,
        type: "video",
        duration: 0,
        playbackUrl: `${url}#ext=.flv`,
        format: "flv",
      });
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

    it("无后缀非媒体（text/html）、404 或不支持的 MIME（DASH/WMA）返回 isMedia=false", async () => {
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
        .mockResolvedValueOnce(mockResponse(404))
        .mockResolvedValueOnce(mockResponse(404));
      vi.stubGlobal("fetch", fetchMock);

      expect(
        (await UrlExtractor.probeDirectMedia("https://example.com/page"))
          .isMedia,
      ).toBe(false);
      expect(
        (await UrlExtractor.probeDirectMedia("https://example.com/dash"))
          .isMedia,
      ).toBe(false);
      expect(
        (await UrlExtractor.probeDirectMedia("https://example.com/wma"))
          .isMedia,
      ).toBe(false);
      expect(
        (await UrlExtractor.probeDirectMedia("https://example.com/missing"))
          .isMedia,
      ).toBe(false);
    });
  });
});
