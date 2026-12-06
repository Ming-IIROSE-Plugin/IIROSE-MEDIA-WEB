import { afterEach, describe, expect, it, vi } from "vitest";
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("视频卡片 durationToText 对浮点秒取整，不出现小数尾巴或 60 秒进位错乱", () => {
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

  it("双封面隔离：mediaCard 优先取 cardCover（空白回退 cover），mediaEvent 恒取 cover 且绝不带入 data:", () => {
    const media = new Media();
    const webpPreview = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
    const defaultHttps = "https://r.iirose.com/i/26/12/3/3/4908-O6.jpg";

    // 视频卡片用 cardCover，&1 仍用 defaultHttps
    const videoData = makeMedia({
      type: "video",
      origin: "video",
      cover: defaultHttps,
      cardCover: webpPreview,
    });
    const videoCard = JSON.parse(media.mediaCard(videoData));
    const videoEvent = JSON.parse(media.mediaEvent(videoData).slice(2));
    expect(videoCard.m).toContain(`>${webpPreview}>`);
    expect(videoCard.m).not.toContain(defaultHttps);
    expect(videoEvent.c).toBe("s://r.iirose.com/i/26/12/3/3/4908-O6.jpg");
    expect(videoEvent.c).not.toContain("data:");

    // 音频卡片用 cardCover（含前后空白 trim），&1 仍用 defaultHttps
    const audioHttps = "https://r.iirose.com/i/26/12/3/3/4909-NT.jpg";
    const audioData = makeMedia({
      type: "music",
      origin: null,
      cover: audioHttps,
      cardCover: `  ${webpPreview}  `,
    });
    const audioCard = JSON.parse(media.mediaCard(audioData));
    const audioEvent = JSON.parse(media.mediaEvent(audioData).slice(2));
    expect(audioCard.m).toContain(`>${webpPreview}>`);
    expect(audioCard.m).not.toContain(audioHttps);
    expect(audioEvent.c).toBe("s://r.iirose.com/i/26/12/3/3/4909-NT.jpg");
    expect(audioEvent.c).not.toContain("data:");

    // cardCover 为空或纯空白时回退 cover
    const blankCard = JSON.parse(
      media.mediaCard(makeMedia({ cover: defaultHttps, cardCover: "   " })),
    );
    expect(blankCard.m).toContain(`>${defaultHttps}>`);

    const missingCard = JSON.parse(
      media.mediaCard(makeMedia({ cover: defaultHttps, cardCover: undefined })),
    );
    expect(missingCard.m).toContain(`>${defaultHttps}>`);
  });

  it("发包日志与异常契约：正常不调 console.log，mediaEvent 异常走 console.error 并返回空串", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const media = new Media();

    // 正常音频（origin 字符串 "null" / "undefined" 均回退 type）与视频发包均零 console.log
    const musicCard = JSON.parse(
      media.mediaCard(makeMedia({ type: "music", origin: "null" })),
    );
    expect(musicCard.m.startsWith("m__4=0>")).toBe(true);
    const musicEvent = JSON.parse(
      media.mediaEvent(makeMedia({ type: "music", origin: "undefined" })).slice(2),
    );
    expect(musicEvent.b).toBe("=0");

    const videoCard = JSON.parse(
      media.mediaCard(makeMedia({ type: "video", origin: "bilibili" })),
    );
    expect(videoCard.m.startsWith("m__4*3>")).toBe(true);
    const videoEvent = JSON.parse(
      media.mediaEvent(makeMedia({ type: "video", origin: "bilibili" })).slice(2),
    );
    expect(videoEvent.b).toBe("!3");

    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    // 异常场景（如 url 缺失导致 substring 抛错）：打 console.error、不抛错、返回空串
    const broken = media.mediaEvent(
      makeMedia({ url: undefined as unknown as string }),
    );
    expect(broken).toBe("");
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});
