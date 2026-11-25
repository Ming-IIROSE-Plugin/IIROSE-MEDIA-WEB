import { describe, expect, it, vi } from "vitest";
import { Media } from "./index";

function makeMedia(overrides: Partial<MediaData> = {}): MediaData {
  return {
    type: "video",
    name: "测试媒体",
    singer: "直链播放",
    cover: "https://r.iirose.com/i/26/3/6/4/5918-8B.png",
    link: "https://cdn.example.com/demo.mp4",
    url: "https://cdn.example.com/demo.mp4",
    duration: 120,
    bitRate: 128,
    color: "#1e88e5",
    origin: "video",
    ...overrides,
  };
}

describe("Socket/Media", () => {
  it("视频卡片 durationToText 对浮点秒取整，不出现小数尾巴或 60 秒进位错乱", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const media = new Media();

    const cardFloat = JSON.parse(
      media.mediaCard(makeMedia({ duration: 125.678 })),
    );
    expect(cardFloat.m.endsWith(">>2分钟 6秒")).toBe(true);
    expect(cardFloat.m).not.toMatch(/\d+\.\d+秒/);

    const cardCarry = JSON.parse(
      media.mediaCard(makeMedia({ duration: 59.8 })),
    );
    expect(cardCarry.m.endsWith(">>1分钟")).toBe(true);
    expect(cardCarry.m).not.toContain("60秒");

    const cardLive = JSON.parse(
      media.mediaCard(makeMedia({ duration: 21600 })),
    );
    expect(cardLive.m.endsWith(">>6小时")).toBe(true);

    const cardInvalid = JSON.parse(
      media.mediaCard(makeMedia({ duration: Number.POSITIVE_INFINITY })),
    );
    expect(cardInvalid.m.endsWith(">>")).toBe(true);
  });

  it("mediaEvent 在 s 字段保留 #ext=.xxx，同时在 o 字段保留原始链接", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const media = new Media();
    const raw = media.mediaEvent(
      makeMedia({
        type: "music",
        origin: null,
        url: "https://cdn.example.com/track.opus#ext=.ogg",
        link: "https://cdn.example.com/track.opus",
        duration: 185,
      }),
    );

    expect(raw.startsWith("&1")).toBe(true);
    const payload = JSON.parse(raw.slice(2));
    expect(payload.s).toBe("s://cdn.example.com/track.opus#ext=.ogg");
    expect(payload.o).toBe("s://cdn.example.com/track.opus");
    expect(payload.d).toBe(185);
  });
});
