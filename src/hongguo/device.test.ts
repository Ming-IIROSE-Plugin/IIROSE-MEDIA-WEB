import { gunzipSync } from "node:zlib";
import vectorsRaw from "./testdata/register.json?raw";
import { describe, expect, it, vi } from "vitest";
import {
  HONGGUO_DEVICE_KEY,
  HONGGUO_DEFAULT_DEVICE,
  bootstrapPlaintext,
  buildRegisterBody,
  deviceReady,
  ensureHongguoDevice,
  guestCookie,
  hongguoUserAgent,
  loadHongguoDevice,
  newIdentity,
  parseGuestCookies,
  parseRegisterResult,
  registerRequest,
  resetHongguoDevice,
  saveHongguoDevice,
  type HongguoDevice,
} from "./device";
import { gzipDeflate, ttEncrypt } from "./ttData";
import { hexDecode, hexEncode, utf8 } from "./sign/prim";

const vectors = JSON.parse(vectorsRaw) as {
  identity: {
    cdid: string;
    openudid: string;
    clientudid: string;
    oaid: string;
    reqId: string;
  };
  createdAt: number;
  plaintext: string;
  gzipBase64: string;
  envelopeBase64: string;
  bodyMd5Upper: string;
};

const identity = vectors.identity;

/** 标准 base64（带 padding）解码：向量由 Go 产出，用 Node 的 Buffer 解最稳。 */
const decodeBase64 = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, "base64"));

const storedDevice = (
  overrides: Partial<HongguoDevice> = {},
): HongguoDevice => ({
  ...identity,
  createdAt: vectors.createdAt,
  device: HONGGUO_DEFAULT_DEVICE,
  deviceId: "507292573794544",
  installId: "507292573798640",
  ttreq: "1$abc",
  storeRegion: "sg",
  storeRegionSrc: "did",
  ...overrides,
});

describe("注册请求体", () => {
  it("明文与参考实现逐字节一致（键序、数值、oaid 内部字母序）", () => {
    expect(
      bootstrapPlaintext(identity, HONGGUO_DEFAULT_DEVICE, vectors.createdAt),
    ).toBe(vectors.plaintext);
  });

  it("tt-data 信封与参考实现逐字节一致（同一份 gzip 输入）", () => {
    const envelope = ttEncrypt(decodeBase64(vectors.gzipBase64));
    expect(hexEncode(envelope)).toBe(
      hexEncode(decodeBase64(vectors.envelopeBase64)),
    );
    // 信封以 74 63 05 10 00 00 开头，后面是固定前缀
    expect(hexEncode(envelope.slice(0, 6))).toBe("746305100000");
  });

  it("整条链路：gzip → 信封，得到的字节与参考实现相同", async () => {
    const deflate = vi.fn(async () => decodeBase64(vectors.gzipBase64));
    const body = await buildRegisterBody(
      identity,
      HONGGUO_DEFAULT_DEVICE,
      vectors.createdAt,
      deflate,
    );
    expect(hexEncode(body)).toBe(
      hexEncode(decodeBase64(vectors.envelopeBase64)),
    );
  });

  it("真实的 gzip 路径解压回来就是那段明文", async () => {
    const plain = utf8(
      bootstrapPlaintext(identity, HONGGUO_DEFAULT_DEVICE, vectors.createdAt),
    );
    const gz = await gzipDeflate(plain);
    expect(gunzipSync(gz).toString("utf8")).toBe(vectors.plaintext);
  });

  it("交给代理的请求：base64 体、X-SS-STUB、UA 与 tt_data 查询", () => {
    const envelope = decodeBase64(vectors.envelopeBase64);
    const request = registerRequest(identity, HONGGUO_DEFAULT_DEVICE, envelope);
    // 交给代理的是标准 base64（带 padding，不是 URL-safe）
    expect(request.body).toBe(Buffer.from(envelope).toString("base64"));
    expect(request.body).toBe(vectors.envelopeBase64);
    expect(request.md5Upper).toBe(vectors.bodyMd5Upper);
    expect(request.headers["X-SS-STUB"]).toBe(vectors.bodyMd5Upper);
    expect(request.headers["Content-Type"]).toBe(
      "application/octet-stream;tt-data=a",
    );
    expect(request.headers["log-encode-type"]).toBe("gzip");
    expect(request.headers["User-Agent"]).toBe(hongguoUserAgent());
    expect(request.url).toContain("bodyEncoding=base64");
    expect(decodeURIComponent(request.url)).toContain(
      "log5-applog-lq.fqnovel.com/service/2/device_register/?req_id=",
    );
    expect(decodeURIComponent(request.url)).toContain("&tt_data=a");
  });

  it("UA 用 73932 版本号与注册时的机型", () => {
    expect(hongguoUserAgent()).toBe(
      "com.phoenix.read/73932 (Linux; U; Android 14; zh_CN; 23127PN0CC; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)",
    );
  });
});

describe("响应解析", () => {
  it("device_id 优先取字符串形态，设备被拒返回 null", () => {
    expect(
      parseRegisterResult(
        JSON.stringify({
          server_time: 1,
          device_id: 507292573794544,
          install_id: 507292573798640,
          new_user: 1,
        }),
      ),
    ).toEqual({
      deviceId: "507292573794544",
      installId: "507292573798640",
      newUser: 1,
    });
    expect(
      parseRegisterResult(
        JSON.stringify({ device_id_str: "9", install_id_str: "8" }),
      ),
    ).toEqual({ deviceId: "9", installId: "8", newUser: 0 });
    expect(
      parseRegisterResult(JSON.stringify({ device_id: 0, install_id: 0 })),
    ).toBeNull();
    expect(parseRegisterResult("")).toBeNull();
    expect(parseRegisterResult("<html>")).toBeNull();
  });

  it("从 X-Proxy-Set-Cookie 里取 ttreq 与区域", () => {
    const header = JSON.stringify([
      "store-region=sg; Path=/; Domain=fqnovel.com; HttpOnly",
      "store-region-src=did; Path=/",
      "install_id=507292573798640; Path=/",
      "ttreq=1$515d; Path=/",
    ]);
    expect(parseGuestCookies(header)).toEqual({
      ttreq: "1$515d",
      storeRegion: "sg",
      storeRegionSrc: "did",
    });
    expect(parseGuestCookies(null)).toEqual({
      ttreq: "",
      storeRegion: "",
      storeRegionSrc: "",
    });
  });

  it("游客 cookie 的名称顺序与参考实现一致", () => {
    expect(guestCookie(storedDevice())).toBe(
      "passport_csrf_token=; passport_csrf_token_default=; store-region=sg; store-region-src=did; install_id=507292573798640; ttreq=1$abc",
    );
  });
});

describe("设备档案", () => {
  it("newIdentity 用 72 个随机字节生成五个标识", () => {
    const raw = new Uint8Array(72).map((_, index) => index);
    const ids = newIdentity(() => raw);
    expect(ids.cdid).toBe("00010203-0405-4607-8809-0a0b0c0d0e0f");
    expect(ids.openudid).toBe(hexEncode(raw.slice(16, 24)));
    expect(ids.reqId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("deviceReady 只认非空且非 0 的两个 id", () => {
    expect(deviceReady(storedDevice())).toBe(true);
    expect(deviceReady(storedDevice({ deviceId: "0" }))).toBe(false);
    expect(deviceReady(null)).toBe(false);
  });

  it("存档往返；旧档没有 device 字段时回落到默认机型", () => {
    localStorage.clear();
    saveHongguoDevice(storedDevice());
    expect(loadHongguoDevice()?.deviceId).toBe("507292573794544");
    const { device: _device, ...withoutDevice } = storedDevice();
    localStorage.setItem(HONGGUO_DEVICE_KEY, JSON.stringify(withoutDevice));
    expect(loadHongguoDevice()?.device).toEqual(HONGGUO_DEFAULT_DEVICE);
    void _device;
  });

  it("有可用存档时 ensure 不再注册", async () => {
    localStorage.clear();
    saveHongguoDevice(storedDevice());
    const post = vi.fn();
    const device = await ensureHongguoDevice({ post });
    expect(device.deviceId).toBe("507292573794544");
    expect(post).not.toHaveBeenCalled();
  });

  it("注册被拒：重置后换一份身份再试一次", async () => {
    localStorage.clear();
    saveHongguoDevice(storedDevice({ deviceId: "0", installId: "0" }));
    const seenRequests: string[] = [];
    const post = vi.fn(async (url: string) => {
      seenRequests.push(url);
      return seenRequests.length === 1
        ? {
            text: JSON.stringify({ device_id: 0, install_id: 0 }),
            setCookie: null,
          }
        : {
            text: JSON.stringify({ device_id: 424242, install_id: 424243 }),
            setCookie: JSON.stringify([
              "ttreq=1$new; Path=/",
              "store-region=sg; Path=/",
            ]),
          };
    });
    const device = await ensureHongguoDevice({
      post,
      now: () => vectors.createdAt,
      random: () => new Uint8Array(72).fill(7),
      deflate: async (input) => input,
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(device.deviceId).toBe("424242");
    expect(device.ttreq).toBe("1$new");
    expect(loadHongguoDevice()?.installId).toBe("424243");
    // 两次请求的 req_id 不同：第二次确实换了身份
    expect(seenRequests[0]).not.toBe(seenRequests[1]);
  });

  it("两次都被拒：抛出带修复线索的错误，存档保持为空", async () => {
    localStorage.clear();
    const post = vi.fn(async () => ({
      text: JSON.stringify({ device_id: 0, install_id: 0 }),
      setCookie: null,
    }));
    await expect(
      ensureHongguoDevice({
        post,
        now: () => vectors.createdAt,
        random: () => new Uint8Array(72).fill(9),
        deflate: async (input) => input,
      }),
    ).rejects.toThrow(/设备注册被拒/);
    expect(loadHongguoDevice()).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
    resetHongguoDevice();
    void hexDecode;
  });
});
