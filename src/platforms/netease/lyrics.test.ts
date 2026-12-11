import { describe, expect, it } from "vitest";
import {
  formatLrcTimestamp,
  hasMeaningfulPlainLyrics,
  hasTimedLyrics,
  isInstrumentalPlaceholder,
  isMissingLyricPlaceholder,
  mergeLyrics,
  parseTimedLyrics,
  synthesizeTimedLyrics,
} from "./lyrics";

/**
 * 复刻宿站 lib/js/app/server/lyric.js 的 Api.Lyric._initLines 解析逻辑：
 * 用来验证输出字符串绝对不会触发宿站的 `n[3].length` TypeError，也不会漏行。
 */
function parseWithHostLyricEngine(lrc: string): { time: number; txt: string }[] {
  const r = /\[(\d{2,}):(\d{2})(?:\.(\d{2,3}))?]/g;
  const lines: { time: number; txt: string }[] = [];
  const offsetMatch = lrc.match(/\[offset:([^\]]*)]/i);
  const offset = parseInt(offsetMatch?.[1] || "", 10) || 0;
  for (const raw of lrc.split("\n")) {
    let h = raw;
    const n = r.exec(h);
    if (n) {
      h = h.replace(r, "").trim();
      if (h) {
        // 宿站原代码：n[3] 若为 undefined 会直接抛 TypeError
        const frac = n[3];
        const ms = (Number(frac) || 0) * (frac.length === 3 ? 1 : 10);
        lines.push({
          time: 60 * Number(n[1]) * 1000 + 1000 * Number(n[2]) + ms + offset,
          txt: h,
        });
      }
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

const MELANCHOHOLIC_PLAIN_LYRIC = [
  "作词 : Florian Bernhard Döderlein Winter/Katrine Ødegård Stenbekk/Jogeir Daae Mæland",
  "作曲 : Florian Bernhard Döderlein Winter/Katrine Ødegård Stenbekk/Jogeir Daae Mæland/Oskar Johnsen Rydh",
  "I long to be free from my body",
  "Each night I fall asleep",
  "Whether it’s real or just a dream",
  "It’s an eerie relief",
  "",
  "Offer me gentle release",
  "Offer me weightless release",
  "",
  "Constant unconscious melancholy",
  "My conscience is constantly after me",
  "Thoughtlessly caught in the apathy",
  "I’m melanchoholic",
].join("\n");

describe("网易云歌词解析与宿站安全规范化", () => {
  it("formatLrcTimestamp 始终输出宿站安全格式 [MM:SS.mmm]", () => {
    expect(formatLrcTimestamp(0)).toBe("[00:00.000]");
    expect(formatLrcTimestamp(-500)).toBe("[00:00.000]");
    expect(formatLrcTimestamp(65240)).toBe("[01:05.240]");
    expect(formatLrcTimestamp(6123456)).toBe("[102:03.456]");
  });

  it("兼容无小数 / 1位小数 / 4位小数 / 1位分钟 / 冒号毫秒，并避免宿站 n[3].length 崩溃", () => {
    const raw = [
      "[0:05] 第一句（无小数，宿站原样会崩溃）",
      "[00:10.5] 第二句（1位小数）",
      "[00:15.25] 第三句（2位小数）",
      "[00:20.125] 第四句（3位小数）",
      "[00:25.9876] 第五句（4位小数）",
      "[00:30:45] 第六句（冒号毫秒）",
    ].join("\n");

    const output = mergeLyrics(raw, "", { lyricOption: "both" });
    const parsedByHost = parseWithHostLyricEngine(output);

    expect(parsedByHost).toEqual([
      { time: 5000, txt: "第一句（无小数，宿站原样会崩溃）" },
      { time: 10500, txt: "第二句（1位小数）" },
      { time: 15250, txt: "第三句（2位小数）" },
      { time: 20125, txt: "第四句（3位小数）" },
      { time: 25987, txt: "第五句（4位小数）" },
      { time: 30450, txt: "第六句（冒号毫秒）" },
    ]);
  });

  it("展开压缩多时间戳并按时间排序", () => {
    const raw = "[00:10.00][01:05.50] 副歌重复\n[00:30.00] 间奏后";
    const output = mergeLyrics(raw, "", { lyricOption: "original" });
    const parsedByHost = parseWithHostLyricEngine(output);

    expect(parsedByHost).toEqual([
      { time: 10000, txt: "副歌重复" },
      { time: 30000, txt: "间奏后" },
      { time: 65500, txt: "副歌重复" },
    ]);
  });

  it("保留同一时间戳的多条非空行，空行不覆盖正文", () => {
    const raw = [
      "[00:00.00] 作词 : 曾轶可",
      "[00:00.00] 作曲 : 曾轶可",
      "[00:00.00]",
      "[00:00.00] 当你突然看我的时候",
      "[00:05.240] 当话语开始多余的时候",
    ].join("\n");

    const output = mergeLyrics(raw, "", { lyricOption: "both" });
    const parsedByHost = parseWithHostLyricEngine(output);

    expect(parsedByHost).toEqual([
      { time: 0, txt: "作词 : 曾轶可" },
      { time: 0, txt: "作曲 : 曾轶可" },
      { time: 0, txt: "当你突然看我的时候" },
      { time: 5240, txt: "当话语开始多余的时候" },
    ]);
  });

  it("解析网易云 JSON 元数据行并折算 [offset]", () => {
    const raw = [
      "[offset:500]",
      '{"t":0,"c":[{"tx":"作词: "},{"tx":"唐恬"}]}',
      "[00:01.00] 第一句",
    ].join("\n");

    const entries = parseTimedLyrics(raw);
    expect(entries).toEqual([
      { timeMs: 500, text: "作词: 唐恬" },
      { timeMs: 1500, text: "第一句" },
    ]);
  });

  it("原文与译文时间戳位数不同或存在微小偏移时仍能正确合并", () => {
    const orig = [
      "[00:01.000] Hello world",
      "[00:05.245] Good night",
      "[00:10.000] Same text",
    ].join("\n");
    const trans = [
      "[00:01.00] 你好世界",
      "[00:05.22] 晚安",
      "[00:10.00] Same text",
    ].join("\n");

    const output = mergeLyrics(orig, trans, { lyricOption: "both" });
    const parsedByHost = parseWithHostLyricEngine(output);

    expect(parsedByHost).toEqual([
      { time: 1000, txt: "Hello world | 你好世界" },
      { time: 5245, txt: "Good night | 晚安" },
      { time: 10000, txt: "Same text" },
    ]);
  });

  it("四档 lyricOption：off 返回空、original 仅原文、translated 无译文时回退原文", () => {
    const orig = "[00:01.00] 原文";
    const trans = "[00:01.00] 译文";

    expect(mergeLyrics(orig, trans, { lyricOption: "off" })).toBe("");
    expect(mergeLyrics(orig, trans, { lyricOption: "original" })).toBe(
      "[00:01.000] 原文",
    );
    expect(mergeLyrics(orig, trans, { lyricOption: "translated" })).toBe(
      "[00:01.000] 译文",
    );
    // 无翻译时自动回退原文，避免中文歌/无翻译歌完全空白
    expect(mergeLyrics(orig, "", { lyricOption: "translated" })).toBe(
      "[00:01.000] 原文",
    );
    // 译文全为空行时也视为无翻译，回退原文
    expect(mergeLyrics(orig, "[00:01.00]\n[00:02.00]  ", { lyricOption: "translated" })).toBe(
      "[00:01.000] 原文",
    );
  });
});

describe("无时间戳纯文本歌词（如 Melanchoholic）时间轴估算", () => {
  it("识别纯文本与占位文案", () => {
    expect(hasTimedLyrics(MELANCHOHOLIC_PLAIN_LYRIC)).toBe(false);
    expect(hasMeaningfulPlainLyrics(MELANCHOHOLIC_PLAIN_LYRIC)).toBe(true);
    expect(isInstrumentalPlaceholder("[00:00.00]纯音乐，请欣赏")).toBe(true);
    expect(isMissingLyricPlaceholder("[00:00.00]暂无歌词")).toBe(true);
    expect(hasMeaningfulPlainLyrics("纯音乐，请欣赏")).toBe(false);
    expect(hasMeaningfulPlainLyrics("暂无歌词")).toBe(false);
  });

  it("为 Melanchoholic 纯文本歌词合成严格递增、宿站可解析的时间轴", () => {
    const output = mergeLyrics(MELANCHOHOLIC_PLAIN_LYRIC, "", {
      durationSec: 368.569,
      lyricOption: "both",
    });

    const parsedByHost = parseWithHostLyricEngine(output);
    expect(parsedByHost.length).toBe(12);
    expect(parsedByHost[0].txt).toContain("作词");
    expect(parsedByHost[0].time).toBe(0);
    expect(parsedByHost[1].txt).toContain("作曲");
    expect(parsedByHost[1].time).toBeGreaterThan(0);
    expect(parsedByHost[1].time).toBeLessThanOrEqual(3000);
    expect(parsedByHost[2].txt).toBe("I long to be free from my body");
    expect(parsedByHost[parsedByHost.length - 1].txt).toBe("I’m melanchoholic");
    expect(parsedByHost[parsedByHost.length - 1].time).toBeLessThan(368569);

    for (let i = 1; i < parsedByHost.length; i++) {
      expect(parsedByHost[i].time).toBeGreaterThan(parsedByHost[i - 1].time);
    }
  });

  it("缺时长（durationSec=0）时仍能按固定步长产出可解析时间轴", () => {
    const output = synthesizeTimedLyrics("Line 1\nLine 2\n\nLine 3", 0);
    const parsedByHost = parseWithHostLyricEngine(output);

    expect(parsedByHost.map((l) => l.txt)).toEqual(["Line 1", "Line 2", "Line 3"]);
    expect(parsedByHost[1].time).toBeGreaterThan(parsedByHost[0].time);
    expect(parsedByHost[2].time).toBeGreaterThan(parsedByHost[1].time);
  });

  it("纯音乐/暂无歌词纯文本不伪造时间轴", () => {
    expect(synthesizeTimedLyrics("纯音乐，请欣赏", 200)).toBe("");
    expect(synthesizeTimedLyrics("暂无歌词", 200)).toBe("");
  });
});
