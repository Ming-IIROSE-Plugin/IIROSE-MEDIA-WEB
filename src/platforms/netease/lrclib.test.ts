import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLrcLibCache,
  fetchSyncedLyricFromLrcLib,
  pickBestSyncedLyric,
} from "./lrclib";

describe("LRCLIB 外部同步歌词兜底", () => {
  beforeEach(() => {
    clearLrcLibCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("严格校验歌名、歌手与时长，淘汰同名不同曲（如 Ghostemane vs Kalandra）", () => {
    const records = [
      {
        trackName: "Melanchoholic",
        artistName: "Ghostemane",
        albumName: "ANTI-ICON",
        duration: 283,
        instrumental: false,
        syncedLyrics: "[00:01.00] Wrong song",
      },
    ];

    const picked = pickBestSyncedLyric(records, {
      trackName: "Melanchoholic",
      artists: ["Kalandra"],
      albumName: "The Other Side",
      durationSec: 369,
    });
    expect(picked).toBeNull();
  });

  it("忽略纯音乐与无 syncedLyrics 项，并优先选时长最接近且匹配专辑的条目", () => {
    const records = [
      {
        trackName: "Hello",
        artistName: "Adele",
        albumName: "25",
        duration: 295,
        instrumental: true,
        syncedLyrics: "[00:01.00] instrumental",
      },
      {
        trackName: "Hello",
        artistName: "Adele",
        albumName: "Single",
        duration: 298,
        instrumental: false,
        syncedLyrics: "[00:05.00] Farther duration",
      },
      {
        trackName: "Hello (Remastered)",
        artistName: "Adele",
        albumName: "25",
        duration: 296,
        instrumental: false,
        syncedLyrics: "[00:06.04] Hello, it's me",
      },
    ];

    const picked = pickBestSyncedLyric(records, {
      trackName: "Hello",
      artists: ["Adele"],
      albumName: "25",
      durationSec: 295.5,
    });
    expect(picked).toBe("[00:06.04] Hello, it's me");
  });

  it("fetchSyncedLyricFromLrcLib 命中后缓存结果，失败或非 200 静默返回 null", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => [
        {
          trackName: "Hello",
          artistName: "Adele",
          albumName: "25",
          duration: 296,
          instrumental: false,
          syncedLyrics: "[00:06.04] Hello, it's me",
        },
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const query = {
      trackName: "Hello",
      artists: ["Adele"],
      albumName: "25",
      durationSec: 295,
    };

    const first = await fetchSyncedLyricFromLrcLib(query);
    const second = await fetchSyncedLyricFromLrcLib(query);
    expect(first).toBe("[00:06.04] Hello, it's me");
    expect(second).toBe("[00:06.04] Hello, it's me");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 网络失败静默返回 null
    clearLrcLibCache();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    expect(await fetchSyncedLyricFromLrcLib(query)).toBeNull();
  });
});
