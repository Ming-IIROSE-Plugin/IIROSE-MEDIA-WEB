import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hexEncode, md5, utf8 } from "./prim";
import { sm3 } from "./sm3";
import { argusHeader, signPlaybackPost, signPlaybackV5 } from "./playback";
import { ladonHeader } from "./ladon";
import { signGet, signPost, type SignOptions } from "./request";
import type { MedusaEnv } from "./medusa";
import { signHeaders } from ".";

const nodeRequire = createRequire(import.meta.url);

interface GoEntropy {
  EnvLaunch: number;
  EnvPID: number;
  NowSecs: number;
  MessageRandom: number;
  Random: number;
  PackedRandom: number;
  GorgonRandom: number;
  HeliosRandom: number;
}

interface GoEnv {
  PID: number;
  PPID: number;
  LaunchMillis: number;
  Clock18: number;
  Clock19: number;
  Clock20: number;
  Channel: string;
  UnH: number;
  Fkd: number;
  Pd: number;
  Sts: number;
  Lp: string;
  Fl: string;
  Status: number;
}

interface VectorCase {
  name: string;
  kind: "get" | "post" | "playbackV5" | "playbackPost";
  path: string;
  pairs: [string, string][];
  nowMillis: number;
  deviceId: string;
  versionName: string;
  bodyBase64?: string;
  hasBody: boolean;
  entropy: GoEntropy;
  nonces?: number[];
  query: string;
  headers: Record<string, string>;
  ticketOffset: number;
  note?: string;
}

interface VectorFile {
  source: string;
  medusaCount: number;
  env: GoEnv;
  cases: VectorCase[];
}

const vectors: VectorFile = nodeRequire("./testdata/vectors.json");

function entropyOf(go: GoEntropy) {
  return {
    envLaunch: go.EnvLaunch,
    envPid: go.EnvPID,
    nowSecs: go.NowSecs,
    messageRandom: go.MessageRandom,
    random: go.Random,
    packedRandom: go.PackedRandom,
    gorgonRandom: go.GorgonRandom,
    heliosRandom: go.HeliosRandom,
  };
}

function envOf(go: GoEnv): MedusaEnv {
  return {
    pid: go.PID,
    ppid: go.PPID,
    launchMillis: go.LaunchMillis,
    clock18: go.Clock18,
    clock19: go.Clock19,
    clock20: go.Clock20,
    channel: go.Channel,
    unH: go.UnH,
    fkd: go.Fkd,
    pd: go.Pd,
    sts: go.Sts,
    lp: go.Lp,
    fl: go.Fl,
    status: go.Status,
    device: null,
  };
}

function bodyOf(vector: VectorCase): Uint8Array | null {
  if (!vector.hasBody) return null;
  const text = vector.bodyBase64 ?? "";
  return Uint8Array.from(Buffer.from(text, "base64"));
}

function optionsOf(vector: VectorCase): SignOptions {
  return {
    entropy: entropyOf(vector.entropy),
    env: envOf(vectors.env),
    medusaCount: vectors.medusaCount,
    nonces: vector.nonces,
  };
}

function ticketOf(query: string): number {
  const match = /(?:^|&)_rticket=(\d+)/.exec(query);
  return match ? Number(match[1]) : -1;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("std 参考向量", () => {
  it("SM3 与发布向量一致", () => {
    expect(hexEncode(sm3(utf8("abc")))).toBe(
      "66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0",
    );
    expect(hexEncode(sm3(new Uint8Array(0)))).toBe(
      "1ab21d8355cfa17f8e61194831e81a8f22bec8c728fefb747ed035eb5082aa2b",
    );
    expect(hexEncode(sm3(new Uint8Array(16)))).toBe(
      "106e34a2b8c7bb13156cfdd0d91379dcc47543dcf9787c68ae5eb582620ae6e8",
    );
  });

  it("MD5 与 RFC 1321 一致", () => {
    expect(hexEncode(md5(utf8("abc")))).toBe(
      "900150983cd24fb0d6963f7d28e17f72",
    );
    expect(hexEncode(md5(new Uint8Array(0)))).toBe(
      "d41d8cd98f00b204e9800998ecf8427e",
    );
  });
});

describe("openhongguo 冻结向量", () => {
  for (const vector of vectors.cases) {
    it(`${vector.name}：query 与全部头逐字节一致`, () => {
      const body = bodyOf(vector);
      const options = optionsOf(vector);
      let got;
      switch (vector.kind) {
        case "get":
          got = signGet(
            vector.pairs,
            vector.nowMillis,
            vector.deviceId,
            vector.versionName,
            options,
          );
          break;
        case "post":
          got = signPost(
            vector.path,
            vector.pairs,
            vector.nowMillis,
            vector.deviceId,
            vector.versionName,
            body!,
            options,
          );
          break;
        case "playbackV5":
          got = signPlaybackV5(vector.pairs, vector.nowMillis, body!, options);
          break;
        case "playbackPost":
          got = signPlaybackPost(
            vector.path,
            vector.pairs,
            vector.nowMillis,
            vector.deviceId,
            vector.versionName,
            body!,
            options,
          );
          break;
      }
      expect(got.query).toBe(vector.query);
      expect(Object.keys(got.headers).sort()).toEqual(
        Object.keys(vector.headers).sort(),
      );
      for (const name of Object.keys(vector.headers)) {
        expect(`${name}: ${got.headers[name]}`).toBe(
          `${name}: ${vector.headers[name]}`,
        );
      }
      expect(ticketOf(got.query) - vector.nowMillis).toBe(vector.ticketOffset);
    });
  }

  it("_rticket 偏移出现在算法择优的用例里", () => {
    const moved = vectors.cases.filter((c) => c.ticketOffset > 0);
    expect(moved.length).toBeGreaterThanOrEqual(3);
    expect(moved.every((c) => c.ticketOffset < 256)).toBe(true);
  });
});

describe("算法择优与随机源", () => {
  const deviceCase = vectors.cases.find((c) => c.name === "get-device")!;

  it("试探上限内找不到变体时抛错", () => {
    expect(() =>
      signGet(
        deviceCase.pairs,
        deviceCase.nowMillis,
        deviceCase.deviceId,
        deviceCase.versionName,
        { ...optionsOf(deviceCase), ticketAttempts: 1 },
      ),
    ).toThrow(/field-13/);
  });

  it("缺省熵走 crypto.getRandomValues，两次签名不同", () => {
    const base = {
      method: "GET" as const,
      path: "/reading/bookapi/search/tab/v",
      pairs: deviceCase.pairs,
      nowMillis: deviceCase.nowMillis,
      deviceId: deviceCase.deviceId,
      versionName: deviceCase.versionName,
    };
    const first = signHeaders(base);
    const second = signHeaders(base);
    expect(Object.keys(first.headers).length).toBeGreaterThan(10);
    expect(first.headers["x-medusa"].length).toBeGreaterThan(64);
    expect(first.headers["x-medusa"]).not.toBe(second.headers["x-medusa"]);
    expect(first.headers["x-gorgon"]).not.toBe(second.headers["x-gorgon"]);
  });

  it("宿主没有 crypto 时抛错而不是退回 Math.random", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() =>
      signHeaders({
        method: "GET",
        path: "/reading/bookapi/search/tab/v",
        pairs: deviceCase.pairs,
        nowMillis: deviceCase.nowMillis,
        deviceId: deviceCase.deviceId,
        versionName: deviceCase.versionName,
      }),
    ).toThrow(/getRandomValues/);
  });

  it("真机布局下字段 15 的计数器逐次推进，钉死后可复现", () => {
    const pinned = { ...optionsOf(deviceCase), medusaCount: undefined };
    const first = signGet(
      deviceCase.pairs,
      deviceCase.nowMillis,
      deviceCase.deviceId,
      deviceCase.versionName,
      pinned,
    );
    const second = signGet(
      deviceCase.pairs,
      deviceCase.nowMillis,
      deviceCase.deviceId,
      deviceCase.versionName,
      pinned,
    );
    expect(first.headers["x-medusa"]).not.toBe(second.headers["x-medusa"]);

    const fixed = optionsOf(deviceCase);
    const again = signGet(
      deviceCase.pairs,
      deviceCase.nowMillis,
      deviceCase.deviceId,
      deviceCase.versionName,
      fixed,
    );
    expect(again.headers["x-medusa"]).toBe(deviceCase.headers["x-medusa"]);
  });
});

describe("播放取链的两个信封（独立参考答案）", () => {
  // 输入/输出来自两条独立开源实现的公开向量，用来钉住本包的 AES-128-CBC、
  // Simon 64/128 与 Ladon，与生成器无关。
  function testArgus(
    query: string,
    body: Uint8Array,
    ts: number,
    nonce: number,
  ) {
    const bodyMD5 = body.length > 0 ? md5(body) : new Uint8Array(16);
    const aidParam = /(?:^|&)aid=([^&]*)/.exec(query)?.[1] ?? "";
    const aid = aidParam === "" ? "1967" : decodeURIComponent(aidParam);
    const device = /(?:^|&)device_id=([^&]*)/.exec(query)?.[1] ?? "";
    const iid = /(?:^|&)iid=([^&]*)/.exec(query)?.[1] ?? "";
    return argusHeader(query, bodyMD5, ts, nonce, aid, device, iid);
  }

  it("Ladon 金向量", () => {
    const nonce = 0x04030201;
    expect(ladonHeader(1_700_000_000, nonce, "1967")).toBe(
      "AQIDBKM7Y7bWnOIUXmTybD6/MpGbuge4sBwUJsyHVivhtMsH",
    );
    expect(ladonHeader(1_800_000_000, nonce, "8662")).toBe(
      "AQIDBPhgjvKhYEWp2lodHDSBnITF8APHUjBLe2ja98bNrRn+",
    );
  });

  it("Argus 金向量（aston314）", () => {
    const cases = [
      {
        query: "aid=1967&device_id=test-device&iid=test-install",
        body: "",
        ts: 1_700_000_000,
        nonce: 659662259,
        want: "8oGwZRLe2V38m+1gfqIeLa2MoV9ZBWosW5Y0NXKHAB2aEYRF86eNA7rLWm6xUCiwYMBDI/yq5ajsCmDF+Zws9KOfZO0mqezSYjF9/D5C1EliRxXJBBuZBaQZJgT6gakwiRnJkm+8F1ZVFIFO9GxkdwLxdxYidY2sLQjAsG8q4241ayJ/0zOxsVJNlqzPs7PfJb83zY6J1eIUaugTB6QnbXOKEQUgLhiYC0Uszr1vBP2Vj1cgtWu0IgouGM/ie3CohEAkY2oOkN/W1leWheBszijv",
      },
      {
        query:
          "aid=8662&device_id=7000000000000000001&iid=7000000000000000002&version_name=7.1.3.32&_rticket=1800000000999&ts=1800000000",
        body: '{"video_id":"123","biz_param":{"video_platform":3}}',
        ts: 1_800_000_000,
        nonce: 4294967295,
        want: "8oGzD48Lx0I+DCXDwk+l2r54SBRLSexXn2DlWQdGZE1UFZXj1GWup1ztpbF3eGeKcJAItaddhQwgYm7odM2byEYHtJ0pNvNUAoumWtQPqducerNIGe0Hs3z5V7oJDVgEySh6Kqc69jI8T+zU13SblzavSSZGSegC030jul66JPvjsBGzZoerKy88GDYDbumRNPCtqnfztLNNlGwmnA+0Tv+dnBC1xJ9rIEBThybfhq8wL5YqxxstLwuLGffOIlbxoQdheycfZBDpJG5kiK4eX7b3gr+PVkmCZBkJleZIYDl22UQS7nQGJKyu/a0U2MC7oWo=",
      },
      {
        query: "",
        body: "",
        ts: 1_700_000_000,
        nonce: 0,
        want: "8oHyrVYEy1xDCDlx64ko40qC6JC9VYY/ZkjJzEl50iSFDw8Yfph1hupLxfKrA9GswSEz0Yi4goA7OQ4u+H8ECdOaHRbHCQV+QFNgNz4TTRpioctLgrN97GbIKIQgZJjNRNiwbGqa+jIbLonncbTbsGIMv2WphwNMhXazKSewxik7/ecf0/SUOIiVd/3LhLMGeCIy+/ngOQr9VXnvmCb8HyzUbr01+pgwc1OKSfU29+FP4vYSq2WdmLCpvopUNQZhB8U=",
      },
    ];
    for (const c of cases) {
      expect(testArgus(c.query, utf8(c.body), c.ts, c.nonce)).toBe(c.want);
    }
  });

  it("Argus 金向量（zfdang：install id 与查询解耦）", () => {
    expect(
      argusHeader(
        "aid=1967&device_id=dev_aaaaaaaa&iid=111",
        new Uint8Array(16),
        1_700_000_000,
        659662259,
        "1967",
        "dev_aaaaaaaa",
        "",
      ),
    ).toBe(
      "8oHyrVYEy1xDCDlx64ko40qC6JC9VYY/ZkjJzEl50iSFDw8Yfph1hupLxfKrA9GswSEz0Yi4goA7OQ4u+H8ECdOaQDL4GduQ3LULSq9Q4iSEGbS3L6G24GXChtnmPr6n46M2PLlKpXvF7uE0lhH4yD+X69FpdM41gQwx5Y5U3NdwXFaxlqYFszyp7dlUE6BEBWqwDsiAH8Jk9TGKr/jfHt4fVmMc9zRyNRdGeV0x6aP//x7aV+8Po8a/9KK3UNG5KEpmIgzRT6NUttkBP9gRNUh3",
    );
  });
});
