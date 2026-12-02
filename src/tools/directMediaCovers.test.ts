import { describe, expect, it } from "vitest";
import {
  DIRECT_MEDIA_CARD_COLORS,
  DIRECT_MEDIA_DEFAULT_COVERS,
  type DirectMediaCoverKind,
  resolveDefaultDirectMediaCover,
  resolveDirectMediaCoverKind,
} from "./directMediaCovers";

const KINDS: DirectMediaCoverKind[] = ["video", "audio", "live"];

describe("directMediaCovers", () => {
  describe("三态分流（isLive 优先于 type）", () => {
    it("点播视频选视频，音频选音频", () => {
      expect(
        resolveDirectMediaCoverKind({ type: "video", isLive: false }),
      ).toBe("video");
      expect(
        resolveDirectMediaCoverKind({ type: "music", isLive: false }),
      ).toBe("audio");
    });

    it("isLive 为 true 时不论 type 都选直播（直播 HLS 与无限音频流）", () => {
      expect(resolveDirectMediaCoverKind({ type: "video", isLive: true })).toBe(
        "live",
      );
      expect(resolveDirectMediaCoverKind({ type: "music", isLive: true })).toBe(
        "live",
      );
      expect(resolveDirectMediaCoverKind({ isLive: true })).toBe("live");
    });

    it("isLive 缺省按 false，type 缺省按 music", () => {
      expect(resolveDirectMediaCoverKind({ type: "video" })).toBe("video");
      expect(resolveDirectMediaCoverKind({ type: "music" })).toBe("audio");
      expect(resolveDirectMediaCoverKind({})).toBe("audio");
      expect(resolveDirectMediaCoverKind({ isLive: false })).toBe("audio");
    });
  });

  describe("resolveDefaultDirectMediaCover（Entry 7 兜底出口）", () => {
    it("按同一分流给出定稿的三态地址", () => {
      expect(
        resolveDefaultDirectMediaCover({ type: "video", isLive: false }),
      ).toBe("https://r.iirose.com/i/26/12/2/14/0421-7C.jpg");
      expect(
        resolveDefaultDirectMediaCover({ type: "music", isLive: false }),
      ).toBe("https://r.iirose.com/i/26/12/2/14/0423-E0.jpg");
      expect(
        resolveDefaultDirectMediaCover({ type: "music", isLive: true }),
      ).toBe("https://r.iirose.com/i/26/12/2/14/0424-GS.jpg");
      expect(
        resolveDefaultDirectMediaCover({ type: "video", isLive: true }),
      ).toBe("https://r.iirose.com/i/26/12/2/14/0424-GS.jpg");
      expect(resolveDefaultDirectMediaCover({})).toBe(
        DIRECT_MEDIA_DEFAULT_COVERS.audio,
      );
    });
  });

  describe("封面地址", () => {
    it("定稿地址：视频 / 音频 / 直播", () => {
      expect(DIRECT_MEDIA_DEFAULT_COVERS).toEqual({
        video: "https://r.iirose.com/i/26/12/2/14/0421-7C.jpg",
        audio: "https://r.iirose.com/i/26/12/2/14/0423-E0.jpg",
        live: "https://r.iirose.com/i/26/12/2/14/0424-GS.jpg",
      });
    });

    it("全是稳定的 https:// 地址、互不相同，且不再是旧灰底收音机图", () => {
      const covers = KINDS.map((kind) => DIRECT_MEDIA_DEFAULT_COVERS[kind]);
      expect(new Set(covers).size).toBe(KINDS.length);
      for (const cover of covers) {
        expect(cover).toMatch(/^https:\/\/r\.iirose\.com\/\S+\.jpg$/);
        expect(cover).not.toContain("5918-8B");
        // `&1` 报文对封面截前 4 字符，宿站补回 http 前缀
        expect(cover.substring(4)).toMatch(/^s:\/\/r\.iirose\.com\//);
      }
    });
  });

  describe("卡片颜色", () => {
    it("定稿颜色：视频 140A10 / 音频 110B18 / 直播 17080C", () => {
      expect(DIRECT_MEDIA_CARD_COLORS).toEqual({
        video: "140A10",
        audio: "110B18",
        live: "17080C",
      });
    });

    it("都是不带 # 的 6 位十六进制（宿站自己解析，带 # 会失败）", () => {
      for (const kind of KINDS) {
        const color = DIRECT_MEDIA_CARD_COLORS[kind];
        expect(color).toMatch(/^[0-9A-F]{6}$/i);
        expect(color).not.toContain("#");
      }
    });
  });
});
