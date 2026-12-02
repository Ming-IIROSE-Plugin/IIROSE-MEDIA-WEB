import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUDIO_BITRATE,
  DEFAULT_VIDEO_BITRATE,
  extractMainDomain,
  extractTitleFromContentDisposition,
  extractTitleFromM3U8,
  extractTitleFromPath,
  extractTitleFromQuery,
  resolveDirectMediaMetadata,
  safeDecodeURIComponent,
} from "./directMediaMetadata";

describe("directMediaMetadata", () => {
  describe("标题瀑布流优先级（用户输入 > 容器标签 > M3U8 > Content-Disposition > query > 智能路径 > 来源兜底）", () => {
    const baseInput = {
      url: "https://cdn.example.com/spirited-away/2026-03/1080p/index.m3u8?filename=QueryTitle.mp4",
      type: "video" as const,
      format: "m3u8" as const,
      contentDisposition: 'attachment; filename="HeaderTitle.mp4"',
      m3u8Text:
        '#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,NAME="M3U8Title",DEFAULT=YES\n#EXTINF:6.0,ExtInfTitle\nseg0.ts\n#EXT-X-ENDLIST',
      containerTags: { title: "ContainerTitle", artist: "久石让" },
      titleHint: "UserTitle",
    };

    it("1. 用户输入最高优先级，压过容器标签、M3U8、响应头、query 与路径", () => {
      const res = resolveDirectMediaMetadata(baseInput);
      expect(res.title).toBe("UserTitle");
      expect(res.titleSource).toBe("user");
      expect(res.singer).toBe("久石让");
      expect(res.bitRate).toBe(DEFAULT_VIDEO_BITRATE);
    });

    it("2. 无用户输入时，Entry 4 容器标签高于 M3U8 与响应头", () => {
      const res = resolveDirectMediaMetadata({
        ...baseInput,
        titleHint: undefined,
      });
      expect(res.title).toBe("ContainerTitle");
      expect(res.titleSource).toBe("container");
    });

    it("3. 无用户输入与容器标题时，消费 M3U8 文本标题", () => {
      const res = resolveDirectMediaMetadata({
        ...baseInput,
        titleHint: undefined,
        containerTags: { artist: "久石让" },
      });
      expect(res.title).toBe("M3U8Title");
      expect(res.titleSource).toBe("m3u8");
    });

    it("4. M3U8 无有效标题时，降级至 Content-Disposition", () => {
      const res = resolveDirectMediaMetadata({
        ...baseInput,
        titleHint: undefined,
        containerTags: undefined,
        m3u8Text: "#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST",
      });
      expect(res.title).toBe("HeaderTitle");
      expect(res.titleSource).toBe("content-disposition");
    });

    it("5. Content-Disposition 为裸 attachment 时忽略并降级至 query 文件名", () => {
      const res = resolveDirectMediaMetadata({
        ...baseInput,
        titleHint: undefined,
        containerTags: undefined,
        m3u8Text: undefined,
        contentDisposition: "attachment",
      });
      expect(res.title).toBe("QueryTitle");
      expect(res.titleSource).toBe("query");
    });

    it("6. query 无有效文件名时降级至智能路径回溯", () => {
      const res = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/spirited-away/2026-03/1080p/index.m3u8?filename=a1b2c3d4e5f6a7b8.m3u8",
        type: "video",
        format: "m3u8",
        contentDisposition: "inline",
      });
      expect(res.title).toBe("spirited-away");
      expect(res.titleSource).toBe("path");
    });

    it("7. 全部层级无可读段时按类型与直播态使用来源兜底", () => {
      const videoFallback = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/hls/2026-03/1080p/index.m3u8",
        type: "video",
        format: "m3u8",
      });
      expect(videoFallback.title).toBe("example.com · 视频直链");
      expect(videoFallback.titleSource).toBe("fallback");

      const audioFallback = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
        type: "music",
        format: "mp3",
      });
      expect(audioFallback.title).toBe("example.com · 音频直链");
      expect(audioFallback.titleSource).toBe("fallback");

      const liveFallback = resolveDirectMediaMetadata({
        url: "https://live.example.com/hls/index.m3u8",
        type: "video",
        format: "m3u8",
        isLive: true,
      });
      expect(liveFallback.title).toBe("example.com · 直播流");
      expect(liveFallback.titleSource).toBe("fallback");
    });
  });

  describe("M3U8 文本元数据解析（extractTitleFromM3U8）", () => {
    it("提取 #EXT-X-MEDIA NAME（优先 DEFAULT=YES）并支持引号内逗号", () => {
      const text = [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="备选音轨节目",DEFAULT=NO,URI="b.m3u8"',
        '#EXT-X-MEDIA:TYPE=VIDEO,GROUP-ID="v",NAME="千与千寻, 特别版",DEFAULT=YES,URI="v.m3u8"',
      ].join("\n");
      expect(extractTitleFromM3U8(text)).toBe("千与千寻, 特别版");
    });

    it("严格过滤 TYPE=SUBTITLES / TYPE=CLOSED-CAPTIONS 与通用语言/轨道名（eng、English、简体中文等）", () => {
      const text = [
        "#EXTM3U",
        '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="千与千寻中文字幕",DEFAULT=YES,URI="sub.m3u8"',
        '#EXT-X-MEDIA:TYPE=CLOSED-CAPTIONS,GROUP-ID="cc",NAME="CC Captions",INSTREAM-ID="CC1"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="eng",NAME="eng",DEFAULT=YES,URI="en.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",NAME="English",URI="en2.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",NAME="English (US)",URI="en3.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="zh",NAME="简体中文",URI="zh.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="日语原声",URI="ja.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English Audio",URI="en4.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Audio 1",URI="a1.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="zh-CN",URI="zh-cn.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="zh-Hans",URI="zh-hans.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en-US",URI="en-us.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="es-419",URI="es-419.m3u8"',
      ].join("\n");
      expect(extractTitleFromM3U8(text)).toBeUndefined();
    });

    it("不误杀含语言码前缀的正常作品标题（#EXTINF 与 #EXT-X-MEDIA）", () => {
      for (const title of [
        "He-Man",
        "Ben-Hur",
        "No-Limit",
        "El-Dorado",
        "Ben 10",
        "Cat Video",
      ]) {
        expect(
          extractTitleFromM3U8(`#EXTM3U\n#EXTINF:10.0,${title}\nseg.ts`),
        ).toBe(title);
      }

      expect(
        extractTitleFromM3U8(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,NAME="He-Man",DEFAULT=YES,URI="v.m3u8"',
        ),
      ).toBe("He-Man");
      expect(
        extractTitleFromM3U8(
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,NAME="El-Dorado",DEFAULT=YES,URI="v.m3u8"',
        ),
      ).toBe("El-Dorado");
    });

    it("过滤 #EXTINF 中的空标题、纯数字、分片路径、随机哈希与日期，保留真实节目标题", () => {
      const badOnly = [
        "#EXTM3U",
        "#EXTINF:6.0,",
        "seg0.ts",
        "#EXTINF:6.0,0001",
        "seg1.ts",
        "#EXTINF:6.0,seg_0002.ts",
        "seg2.ts",
        "#EXTINF:6.0,hls/chunk_03.m4s",
        "seg3.ts",
        "#EXTINF:6.0,2026-03-15",
        "seg4.ts",
        "#EXTINF:6.0,a1b2c3d4e5f6a7b8",
        "seg5.ts",
        "#EXTINF:6.0,1080p",
        "seg6.ts",
        "#EXTINF:6.0,https://cdn.example.com/seg7.ts",
        "seg7.ts",
      ].join("\n");
      expect(extractTitleFromM3U8(badOnly)).toBeUndefined();

      const withValid = `${badOnly}\n#EXTINF:-1 tvg-id="cctv1",CCTV-1 综合\nstream.ts`;
      expect(extractTitleFromM3U8(withValid)).toBe("CCTV-1 综合");
    });

    it("允许含实际作品名的音轨名称（如 千与千寻 原声）并处理 UTF-8 BOM", () => {
      const text =
        '\uFEFF#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="千与千寻 原声",DEFAULT=YES,URI="a.m3u8"';
      expect(extractTitleFromM3U8(text)).toBe("千与千寻 原声");
    });
  });

  describe("Content-Disposition 解析（extractTitleFromContentDisposition）", () => {
    it("filename*（RFC 5987 UTF-8）优先于 filename，去目录与扩展名", () => {
      expect(
        extractTitleFromContentDisposition(
          "attachment; filename=\"fallback.mp3\"; filename*=UTF-8''%E5%8D%83%E4%B8%8E%E5%8D%83%E5%AF%BB.mp3",
        ),
      ).toBe("千与千寻");

      expect(
        extractTitleFromContentDisposition(
          "attachment; filename*=utf-8'zh-CN'dir%2Fsub%2F%E6%99%B4%E5%A4%A9.flac",
        ),
      ).toBe("晴天");
    });

    it('支持普通 filename、目录剥离与单字符合法文件名（filename="a.mp3"）', () => {
      expect(
        extractTitleFromContentDisposition('attachment; filename="a.mp3"'),
      ).toBe("a");
      expect(
        extractTitleFromContentDisposition(
          'attachment; filename="../../music/My Song.m4a"',
        ),
      ).toBe("My Song");
      expect(
        extractTitleFromContentDisposition(
          'attachment; filename="C:\\\\Music\\\\song;part2.mp3"',
        ),
      ).toBe("song;part2");
    });

    it("忽略 SCF 网关裸 attachment/inline、占位词与随机哈希", () => {
      expect(extractTitleFromContentDisposition("attachment")).toBeUndefined();
      expect(extractTitleFromContentDisposition("inline")).toBeUndefined();
      expect(extractTitleFromContentDisposition("attachment;")).toBeUndefined();
      expect(
        extractTitleFromContentDisposition('attachment; filename="index.m3u8"'),
      ).toBeUndefined();
      expect(
        extractTitleFromContentDisposition(
          'attachment; filename="a1b2c3d4e5f6a7b8.mp3"',
        ),
      ).toBeUndefined();
    });

    it("遇到坏 % 编码不抛错，且不对 RFC 5987 结果二次解码", () => {
      expect(() =>
        extractTitleFromContentDisposition(
          "attachment; filename*=UTF-8''%E0%A4%A.mp3",
        ),
      ).not.toThrow();
      expect(
        extractTitleFromContentDisposition(
          "attachment; filename*=UTF-8''100%25%20Love.mp3",
        ),
      ).toBe("100% Love");
      expect(
        extractTitleFromContentDisposition(
          "attachment; filename*=UTF-8''%ZZ_%E6%99%B4%E5%A4%A9.mp3",
        ),
      ).toBe("%ZZ_晴天");
      expect(safeDecodeURIComponent("%E6%99%B4%E5%A4%A9_100%")).toBe(
        "晴天_100%",
      );
    });
  });

  describe("URL query 文件名提取（extractTitleFromQuery）", () => {
    it("按 response-content-disposition > filename > attname > name > title 顺序解析并大小写不敏感", () => {
      expect(
        extractTitleFromQuery(
          "https://oss.example.com/a1b2c3d4e5f6a7b8?response-content-disposition=attachment%3B%20filename*%3DUTF-8%27%27%25E6%2599%25B4%25E5%25A4%25A9.mp3&filename=other.mp3",
        ),
      ).toBe("晴天");

      expect(
        extractTitleFromQuery(
          "https://qiniu.example.com/a1b2c3d4e5f6a7b8?attname=%E5%8D%83%E4%B8%8E%E5%8D%83%E5%AF%BB.mp4",
        ),
      ).toBe("千与千寻");

      expect(
        extractTitleFromQuery(
          "https://cdn.example.com/stream?FileName=dir%2FMy%20Track.flac",
        ),
      ).toBe("My Track");

      expect(
        extractTitleFromQuery(
          "https://cdn.example.com/stream?response-content-disposition=attachment&title=%E6%99%9A%E9%A3%8E",
        ),
      ).toBe("晚风");
    });

    it("忽略随机串与占位词，坏 % 与非法 URL 不抛错", () => {
      expect(
        extractTitleFromQuery(
          "https://cdn.example.com/x?filename=a1b2c3d4e5f6a7b8.mp3&attname=index.m3u8",
        ),
      ).toBeUndefined();
      expect(() =>
        extractTitleFromQuery(
          "https://cdn.example.com/x?filename=%E0%A4%A.mp3",
        ),
      ).not.toThrow();
      expect(extractTitleFromQuery("not-a-valid-url")).toBeUndefined();
    });
  });

  describe("智能路径回溯（extractTitleFromPath）", () => {
    it("跳过占位词、分辨率、日期与技术目录段回溯到可读父级目录", () => {
      expect(
        extractTitleFromPath(
          "https://cdn.example.com/videos/spirited-away/2026-03/1080p/index.m3u8",
        ),
      ).toBe("spirited-away");

      expect(
        extractTitleFromPath(
          "https://cdn.example.com/files/%E5%8D%83%E4%B8%8E%E5%8D%83%E5%AF%BB/2026-03-26/720p/chunklist_b1280000.m3u8",
        ),
      ).toBe("千与千寻");

      expect(
        extractTitleFromPath(
          "https://cdn.example.com/d/my-movie/hls/vod/prog_index.m3u8",
        ),
      ).toBe("my-movie");

      expect(
        extractTitleFromPath(
          "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/v5/prog_index.m3u8",
        ),
      ).toBe("img_bipbop_adv_example_fmp4");

      // 无分隔符编号占位名与多段技术后缀回溯父级目录
      for (const leaf of [
        "index1.m3u8",
        "stream1.m3u8",
        "playlist2.m3u8",
        "seg0.ts",
        "chunklist_w123456_b1280000.m3u8",
        "index_1080p_v1.m3u8",
      ]) {
        expect(
          extractTitleFromPath(`https://cdn.example.com/spirited-away/${leaf}`),
        ).toBe("spirited-away");
      }

      // 尾部带斜杠的目录段按目录判定，跳过技术/版本目录回溯父级
      for (const dir of ["videos", "download", "files", "v2"]) {
        expect(
          extractTitleFromPath(`https://cdn.example.com/spirited-away/${dir}/`),
        ).toBe("spirited-away");
      }
    });

    it("纯哈希/UUID/全技术段路径返回 undefined 交由兜底层处理", () => {
      expect(
        extractTitleFromPath("https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3"),
      ).toBeUndefined();
      expect(
        extractTitleFromPath(
          "https://cdn.example.com/music/550e8400-e29b-41d4-a716-446655440000.mp3",
        ),
      ).toBeUndefined();
      expect(
        extractTitleFromPath(
          "https://cdn.example.com/hls/vod/2026/03/15/1080p/master.m3u8",
        ),
      ).toBeUndefined();
      expect(
        extractTitleFromPath("https://cdn.example.com/Ab3dEf9gHi2jKl5m.mp4"),
      ).toBeUndefined();
      expect(extractTitleFromPath("not-a-url")).toBeUndefined();
    });

    it("不误杀带数字或共享占位词前缀的正常标题（如 BeethovenSymphony9、my-song-2026-v2、masterpiece、streamline）", () => {
      expect(
        extractTitleFromPath("https://cdn.example.com/BeethovenSymphony9.flac"),
      ).toBe("BeethovenSymphony9");
      expect(
        extractTitleFromPath("https://cdn.example.com/my-song-2026-v2.mp3"),
      ).toBe("my-song-2026-v2");
      expect(
        extractTitleFromPath("https://cdn.example.com/masterpiece.mp3"),
      ).toBe("masterpiece");
      expect(
        extractTitleFromPath("https://cdn.example.com/streamline.mp4"),
      ).toBe("streamline");
    });
  });

  describe("主域名、副标题、直播与码率解析", () => {
    it("extractMainDomain 正确归约多级子域、二级公共后缀、IP 与非法 URL", () => {
      expect(extractMainDomain("https://a.b.cdn.example.com/x.mp3")).toBe(
        "example.com",
      );
      expect(extractMainDomain("https://media.site.com.cn/x.mp3")).toBe(
        "site.com.cn",
      );
      expect(extractMainDomain("https://cdn.bbc.co.uk/live.m3u8")).toBe(
        "bbc.co.uk",
      );
      expect(extractMainDomain("http://192.168.1.10:8080/a.mp3")).toBe(
        "192.168.1.10",
      );
      expect(extractMainDomain("http://localhost:3000/a.mp3")).toBe(
        "localhost",
      );
      expect(extractMainDomain("not-a-url")).toBeUndefined();
    });

    it("直播流副标题恒为 直播 · {主域名}（无域名为 直播流），即使传了 containerTags.artist 也不覆盖直播标识", () => {
      const liveVideo = resolveDirectMediaMetadata({
        url: "https://live.example.com/cctv1/index.m3u8",
        type: "video",
        format: "m3u8",
        isLive: true,
        containerTags: { artist: "某台" },
      });
      expect(liveVideo.title).toBe("cctv1");
      expect(liveVideo.singer).toBe("直播 · example.com");
      expect(liveVideo.bitRate).toBe(DEFAULT_VIDEO_BITRATE);

      const liveNoHost = resolveDirectMediaMetadata({
        url: "invalid-url",
        type: "music",
        isLive: true,
      });
      expect(liveNoHost.title).toBe("直播流");
      expect(liveNoHost.singer).toBe("直播流");
      expect(liveNoHost.bitRate).toBe(DEFAULT_AUDIO_BITRATE);
    });

    it("点播优先使用 containerTags.artist，否则展示 {主域名} · {简洁形态}；音频支持容器码率且非法码率回退默认", () => {
      const withArtist = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/song.flac",
        type: "music",
        format: "flac",
        containerTags: { artist: "周杰伦", bitRate: 960.4 },
      });
      expect(withArtist.singer).toBe("周杰伦");
      expect(withArtist.bitRate).toBe(960);

      const withoutArtist = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/song.mp3",
        type: "music",
        format: "mp3",
      });
      expect(withoutArtist.singer).toBe("example.com · MP3");
      expect(withoutArtist.bitRate).toBe(320);

      const invalidBitrates = [-128, 0, NaN, Infinity, 0.2];
      for (const bad of invalidBitrates) {
        const res = resolveDirectMediaMetadata({
          url: "https://cdn.example.com/song.mp3",
          type: "music",
          format: "mp3",
          containerTags: { bitRate: bad },
        });
        expect(res.bitRate).toBe(320);
      }

      const vodHls = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/spirited-away/index.m3u8",
        type: "video",
        format: "m3u8",
        containerTags: { bitRate: 192 },
      });
      expect(vodHls.singer).toBe("example.com · HLS");
      expect(vodHls.bitRate).toBe(1080);

      const invalidUrlVod = resolveDirectMediaMetadata({
        url: "not-a-url",
        type: "video",
      });
      expect(invalidUrlVod.title).toBe("视频直链");
      expect(invalidUrlVod.singer).toBe("视频直链");
      expect(invalidUrlVod.bitRate).toBe(1080);
    });

    it("容器码率超过 9999 kbps 回落默认 320，取整后撞上 Media.parseBitrate 的 10000 也算超", () => {
      const bitRateOf = (bitRate: number) =>
        resolveDirectMediaMetadata({
          url: "https://cdn.example.com/song.flac",
          type: "music",
          format: "flac",
          containerTags: { bitRate },
        }).bitRate;

      // 24 位、192 kHz、立体声 PCM 约 9216 kbps，仍是真实码率
      expect(bitRateOf(9216)).toBe(9216);
      expect(bitRateOf(9999)).toBe(9999);
      expect(bitRateOf(9999.4)).toBe(9999);
      for (const bad of [9999.5, 10000, 20000, 30000, 1e9]) {
        expect(bitRateOf(bad)).toBe(DEFAULT_AUDIO_BITRATE);
      }
    });
  });

  describe("正则回溯与超长候选（特制 m3u8 或响应头不得卡死 messages.html）", () => {
    // 旧正则每多一对反斜杠（或多一段 `_b1`、` 5.1`）耗时约翻一倍。每个用例跑两档规模：
    // 小档在旧代码上约 0.2–0.3 秒，大档多 3 段、约 1.4–2.5 秒，机器快几倍也测得出回退
    const timed = <T>(run: () => T): { result: T; ms: number } => {
      const start = performance.now();
      const result = run();
      return { result, ms: performance.now() - start };
    };

    it('#EXT-X-MEDIA 引号串：NAME=" 后跟 24 / 27 对 \\a 不闭合，100 ms 内按未闭合处理（退回不带引号的分支）', () => {
      for (const pairs of [24, 27]) {
        const unclosed = "\\a".repeat(pairs);
        const { result, ms } = timed(() =>
          extractTitleFromM3U8(
            `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,NAME="${unclosed}`,
          ),
        );
        expect(ms, `${pairs} 对`).toBeLessThan(100);
        // 不带引号的分支原样取值：开头的引号还在，反斜杠不反转义
        expect(result).toBe(`"${unclosed}`);
      }
    });

    it('Content-Disposition 引号串：filename=" 后跟 24 / 27 对 \\a 不闭合，100 ms 内按未闭合处理（退回不带引号的分支）', () => {
      for (const pairs of [24, 27]) {
        const { result, ms } = timed(() =>
          extractTitleFromContentDisposition(
            `attachment; filename="${"\\a".repeat(pairs)}`,
          ),
        );
        expect(ms, `${pairs} 对`).toBeLessThan(100);
        // 不带引号的分支原样取值，再按路径分隔符取最后一段
        expect(result).toBe("a");
      }
    });

    it("占位名正则：#EXTINF 标题为 seg + 24 / 27 个 _b1 + ! 时 100 ms 内判定完", () => {
      for (const count of [24, 27]) {
        const title = `seg${"_b1".repeat(count)}!`;
        const { result, ms } = timed(() =>
          extractTitleFromM3U8(`#EXTM3U\n#EXTINF:6.0,${title}\nseg0.ts`),
        );
        expect(ms, `${count} 个`).toBeLessThan(100);
        // 结尾的 ! 让它不是占位名，照常当标题
        expect(result).toBe(title);
      }
    });

    it("音轨后缀剥离：TYPE=AUDIO 的 NAME 为 x + 22 / 25 个 ' 5.1' + ' z' 时 100 ms 内判定完", () => {
      for (const count of [22, 25]) {
        const name = `x${" 5.1".repeat(count)} z`;
        const { result, ms } = timed(() =>
          extractTitleFromM3U8(
            `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,NAME="${name}"`,
          ),
        );
        expect(ms, `${count} 个`).toBeLessThan(100);
        expect(result).toBe(name);
      }
    });

    it("属性名正则：#EXT-X-MEDIA: 后跟 3 万个 A、没有 = 时 100 ms 内返回 undefined", () => {
      const { result, ms } = timed(() =>
        extractTitleFromM3U8(`#EXTM3U\n#EXT-X-MEDIA:${"A".repeat(30000)}`),
      );
      expect(ms).toBeLessThan(100);
      expect(result).toBeUndefined();
    });

    it('超长候选：100 行 4000 字符的 NAME="x((((…" 不当标题，100 ms 内返回 undefined', () => {
      const line = `#EXT-X-MEDIA:TYPE=AUDIO,NAME="x${"(".repeat(3999)}"`;
      const text = ["#EXTM3U", ...Array.from({ length: 100 }, () => line)].join(
        "\n",
      );
      const { result, ms } = timed(() => extractTitleFromM3U8(text));
      expect(ms).toBeLessThan(100);
      expect(result).toBeUndefined();
    });

    it("超长候选以规整后的码点数计：NAME 与 #EXTINF 都是 200 个字符可当标题、201 个跳过", () => {
      const media = (name: string) =>
        `#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,NAME="${name}",DEFAULT=YES`;
      const extinf = (title: string) =>
        `#EXTM3U\n#EXTINF:6.0,${title}\nseg0.ts`;
      const atLimit = "长".repeat(200);
      const overLimit = "长".repeat(201);
      // 表情占两个码元：100 组「曲🎵」是 200 个字符（400 个码元），不算超长
      const astral = "曲🎵".repeat(100);
      // 规整前 302 个字符，折叠空白后只剩 3 个
      const spaced = `甲${" ".repeat(300)}乙`;

      for (const wrap of [media, extinf]) {
        expect(extractTitleFromM3U8(wrap(atLimit))).toBe(atLimit);
        expect(extractTitleFromM3U8(wrap(overLimit))).toBeUndefined();
        expect(extractTitleFromM3U8(wrap(astral))).toBe(astral);
        expect(extractTitleFromM3U8(wrap(spaced))).toBe("甲 乙");
      }
    });
  });

  describe("标题与歌手清洗、截断（卡片 m 与 &1 原样展示第三方文本）", () => {
    const audio = {
      url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      type: "music" as const,
      format: "mp3" as const,
    };
    const codePoints = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const hex = (cp: number) => `U+${cp.toString(16).toUpperCase()}`;

    it("去掉 C0/C1 控制符、零宽空格、U+2060–2064、双向控制符（含 RLO）与 BOM", () => {
      const stripped = [
        ...codePoints(0x00, 0x08),
        ...codePoints(0x0e, 0x1f),
        ...codePoints(0x7f, 0x9f),
        0x200b,
        ...codePoints(0x2060, 0x2064),
        0x061c,
        0x200e,
        0x200f,
        ...codePoints(0x202a, 0x202e),
        ...codePoints(0x2066, 0x2069),
        0xfeff,
      ];
      for (const cp of stripped) {
        const ch = String.fromCodePoint(cp);
        const res = resolveDirectMediaMetadata({
          ...audio,
          titleHint: `晴${ch}天`,
          containerTags: { artist: `周${ch}杰伦` },
        });
        expect(res.title, hex(cp)).toBe("晴天");
        expect(res.singer, hex(cp)).toBe("周杰伦");
      }

      // RLO 把后面的字倒过来显示：去掉后按原顺序展示
      const rlo = resolveDirectMediaMetadata({
        ...audio,
        containerTags: { title: "\u202E3pm.夜曲", artist: "周\u202E杰伦" },
      });
      expect(rlo.title).toBe("3pm.夜曲");
      expect(rlo.singer).toBe("周杰伦");
    });

    it("制表符、换行仍折成一个空格（与改动前一致），不当控制符删掉", () => {
      const res = resolveDirectMediaMetadata({
        ...audio,
        titleHint: "晴天\t\n 周杰伦",
        containerTags: { artist: "周杰伦\r\n\u000b\u000c方文山" },
      });
      expect(res.title).toBe("晴天 周杰伦");
      expect(res.singer).toBe("周杰伦 方文山");
    });

    it("保留 ZWJ 与 ZWNJ：表情序列与连写原样展示", () => {
      const family = "👨\u200D👩\u200D👧";
      const zwnj = "می\u200Cخواهم";
      const res = resolveDirectMediaMetadata({
        ...audio,
        titleHint: `${family} 一家`,
        containerTags: { artist: zwnj },
      });
      expect(res.title).toBe(`${family} 一家`);
      expect(res.singer).toBe(zwnj);
    });

    it("去掉控制符后为空的用户标题、容器标题、容器歌手视为缺失，改用下一个来源", () => {
      const zeroWidthOnly = "\u200B\u2060\uFEFF";
      const toM3U8 = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/spirited-away/index.m3u8",
        type: "video",
        format: "m3u8",
        titleHint: "\u202E\u200E\u0000",
        m3u8Text:
          '#EXTM3U\n#EXT-X-MEDIA:TYPE=VIDEO,NAME="M3U8Title",DEFAULT=YES\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST',
        containerTags: { title: zeroWidthOnly, artist: zeroWidthOnly },
      });
      expect(toM3U8.title).toBe("M3U8Title");
      expect(toM3U8.titleSource).toBe("m3u8");
      expect(toM3U8.singer).toBe("example.com · HLS");

      const toContainer = resolveDirectMediaMetadata({
        ...audio,
        titleHint: "\u2066\u2069",
        containerTags: { title: "夜曲" },
      });
      expect(toContainer.title).toBe("夜曲");
      expect(toContainer.titleSource).toBe("container");
    });

    it("M3U8、响应头等后续来源的标题在返回前同样去掉控制符", () => {
      const fromM3U8 = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/a1b2c3d4e5f6a7b8.m3u8",
        type: "video",
        format: "m3u8",
        m3u8Text:
          "#EXTM3U\n#EXTINF:6.0,千与\u202E千寻\nseg0.ts\n#EXT-X-ENDLIST",
      });
      expect(fromM3U8.titleSource).toBe("m3u8");
      expect(fromM3U8.title).toBe("千与千寻");

      const fromHeader = resolveDirectMediaMetadata({
        ...audio,
        contentDisposition:
          "attachment; filename*=UTF-8''%E2%80%AE%E6%99%B4%E5%A4%A9.mp3",
      });
      expect(fromHeader.titleSource).toBe("content-disposition");
      expect(fromHeader.title).toBe("晴天");
    });

    it("自动来源先去掉不可见字符再判占位名：路径末段 %E2%80%8Bindex.m3u8 不当标题，落到来源兜底", () => {
      const res = resolveDirectMediaMetadata({
        url: "https://cdn.example.com/video/%E2%80%8Bindex.m3u8",
        type: "video",
        format: "m3u8",
      });
      expect(res.title).toBe("example.com · 视频直链");
      expect(res.titleSource).toBe("fallback");
    });

    it("超过 100 个字符（按码点计）保留前 99 个再加「…」：先清洗再计数，歌手同样处理", () => {
      const visible = Array.from(
        { length: 150 },
        (_, i) => "甲乙丙丁戊己庚辛壬癸"[i % 10],
      ).join("");
      const truncated = `${visible.slice(0, 99)}…`;
      const withRlo = `${visible.slice(0, 10)}\u202E${visible.slice(10)}`;

      const long = resolveDirectMediaMetadata({
        ...audio,
        titleHint: withRlo,
        containerTags: { artist: withRlo },
      });
      expect(long.title).toBe(truncated);
      expect(Array.from(long.title)).toHaveLength(100);
      expect(long.singer).toBe(truncated);

      // 正好 100 个不截；带零宽字符时按清洗后的字符数算
      const hundred = visible.slice(0, 100);
      const exact = resolveDirectMediaMetadata({
        ...audio,
        titleHint: `${hundred}\u200B\u200B`,
        containerTags: { artist: hundred },
      });
      expect(exact.title).toBe(hundred);
      expect(exact.singer).toBe(hundred);
      expect(
        resolveDirectMediaMetadata({ ...audio, titleHint: `${hundred}末` })
          .title,
      ).toBe(`${visible.slice(0, 99)}…`);

      // 按码点截：表情不被劈成半个代理对
      const emoji = resolveDirectMediaMetadata({
        ...audio,
        titleHint: "🎵".repeat(150),
      });
      expect(emoji.title).toBe(`${"🎵".repeat(99)}…`);
    });
  });
});
