import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import net, { type AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const require = createRequire(import.meta.url);

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;
interface LookupEntry {
  address: string;
  family: number;
}
type LookupFn = (
  host: string,
  options: { all?: boolean },
  cb: (err: Error | null, list?: LookupEntry[]) => void,
) => void;

const proxyModule = require("../../cloud/cors-anywhere/app.js") as {
  requestHandler: Handler;
  createRequestHandler: (options?: {
    lookup?: LookupFn;
    allowAddress?: (ip: string) => boolean;
    headersTimeoutMs?: number;
  }) => Handler;
  isBlockedAddress: (ip: unknown) => boolean;
  parseBody: (req: {
    on: (ev: string, fn: (arg?: unknown) => void) => void;
  }) => Promise<string>;
  DEFAULT_RANGE_FALLBACK_MAX_BYTES: number;
  MAX_ALLOWED_MAX_BYTES: number;
  DEFAULT_BODY_MAX_BYTES: number;
};

// 13.2 部署时的 Expose-Headers；13.8 只允许在它后面多一个 X-Final-Url
const EXPOSE_HEADERS_BEFORE_13_8 =
  "X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function sendRequest(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(path, baseUrl);
    const req = http.request(
      target,
      {
        method: options.method || "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function listenServer(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
    server.on("error", reject);
  });
}

function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

function proxyPath(target: string, extra = ""): string {
  return `/proxy?url=${encodeURIComponent(target)}${extra}`;
}

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const isLocalUpstream = (ip: string) => ip === "127.0.0.1";

// 测试用 DNS：主机名 → 地址表（或解析错误）。异步回调，和真的 dns.lookup 一样。
const dnsTable = new Map<string, LookupEntry[] | Error>();
const fakeLookup: LookupFn = (host, _options, cb) => {
  setImmediate(() => {
    const entry = dnsTable.get(host);
    if (entry instanceof Error) cb(entry);
    else if (entry) cb(null, entry);
    else
      cb(
        Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
          code: "ENOTFOUND",
        }),
      );
  });
};
const v4 = (address: string): LookupEntry => ({ address, family: 4 });

interface SeenRequest {
  server: "A" | "B";
  path: string;
  method?: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

describe("cloud/cors-anywhere/app.js", () => {
  let upstreamA: http.Server;
  let upstreamB: http.Server;
  let baseA: string;
  let baseB: string;
  let portA: string;
  const proxies: http.Server[] = [];
  // 放行 127.0.0.1 的测试 handler（只有测试能这样注入）
  let localProxy: string;
  // 部署用的 handler：没有任何放行
  let prodProxy: string;
  // 部署的地址策略 + 测试 DNS
  let prodDnsProxy: string;
  // 放行 127.0.0.1 + 测试 DNS + 300ms 到头总时限
  let slowProxy: string;

  const seen: SeenRequest[] = [];
  // 上游响应还没写完连接就断了（代理主动断开）的请求路径
  const abortedPaths: string[] = [];
  const lastUpstreamSeen: {
    url?: string;
    method?: string;
    headers?: http.IncomingHttpHeaders;
  } = {};
  let infiniteStreamChunksSent = 0;

  const seenPaths = () => seen.map((r) => `${r.server}${r.path}`);

  beforeAll(async () => {
    const sample256k = Buffer.alloc(256 * 1024, 0x61);

    upstreamA = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({
          server: "A",
          path: req.url || "",
          method: req.method,
          headers: req.headers,
          body,
        });
      });
      res.on("close", () => {
        if (!res.writableFinished) abortedPaths.push(req.url || "");
      });
      lastUpstreamSeen.url = req.url;
      lastUpstreamSeen.method = req.method;
      lastUpstreamSeen.headers = req.headers;

      const u = new URL(req.url || "/", "http://127.0.0.1");

      if (u.pathname === "/media.mp4") {
        const total = 991017;
        if (req.method === "HEAD") {
          res.writeHead(200, {
            "Content-Type": "video/mp4",
            "Content-Length": String(total),
            "Content-Disposition": 'attachment; filename="demo.mp4"',
            "Accept-Ranges": "bytes",
          });
          res.end();
          return;
        }
        if (req.headers.range === "bytes=0-0") {
          res.writeHead(206, {
            "Content-Type": "video/mp4",
            "Content-Length": "1",
            "Content-Range": `bytes 0-0/${total}`,
            "Content-Disposition": 'attachment; filename="demo.mp4"',
            "Accept-Ranges": "bytes",
          });
          res.end(Buffer.from([0x00]));
          return;
        }
      }

      if (u.pathname === "/ignore-range-200") {
        // 故意无视 Range 头，返回完整 256 KiB 200 OK
        res.writeHead(200, {
          "Content-Type": "audio/mpeg",
          "Content-Length": String(sample256k.length),
          "Content-Disposition": 'inline; filename="radio.mp3"',
        });
        res.end(sample256k);
        return;
      }

      if (u.pathname === "/infinite-stream") {
        infiniteStreamChunksSent = 0;
        res.writeHead(200, {
          "Content-Type": "audio/mpeg",
        });
        const chunk = Buffer.alloc(16 * 1024, 0x42);
        const timer = setInterval(() => {
          if (res.destroyed || res.writableEnded) {
            clearInterval(timer);
            return;
          }
          infiniteStreamChunksSent += 1;
          res.write(chunk);
          if (infiniteStreamChunksSent >= 50) {
            clearInterval(timer);
            res.end();
          }
        }, 5);
        res.on("close", () => clearInterval(timer));
        return;
      }

      if (u.pathname === "/small") {
        const body = Buffer.from("hello-world");
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": String(body.length),
          "Set-Cookie": ["a=1; Path=/", "b=2; HttpOnly"],
          "Access-Control-Allow-Origin": "https://other.example",
        });
        res.end(body);
        return;
      }

      if (u.pathname === "/hit" || u.pathname === "/echo") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(u.pathname.slice(1));
        return;
      }

      // 通用跳转：/redirect?status=307&to=<Location>
      if (u.pathname === "/redirect") {
        res.writeHead(Number(u.searchParams.get("status") || 302), {
          Location: u.searchParams.get("to") || "/hit",
        });
        res.end("moved");
        return;
      }

      // /chain/<n>：再跳 n 次才给内容，五种跳转状态码轮着用
      const chain = u.pathname.match(/^\/chain\/(\d+)$/);
      if (chain) {
        const n = Number(chain[1]);
        if (n === 0) {
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end("chain-end");
          return;
        }
        res.writeHead([301, 302, 303, 307, 308][n % 5], {
          Location: `/chain/${n - 1}`,
        });
        res.end();
        return;
      }

      if (u.pathname === "/loop") {
        res.writeHead(302, { Location: "/loop" });
        res.end();
        return;
      }

      if (u.pathname === "/set-cookie-redirect") {
        res.writeHead(302, { Location: "/small", "Set-Cookie": "mid=1" });
        res.end();
        return;
      }

      if (u.pathname === "/spoof") {
        res.writeHead(200, { "X-Final-Url": "https://evil.example/" });
        res.end("spoof");
        return;
      }

      // 3xx 的响应体一直不结束：代理要断开它。默认跳到不能跟的协议，?to= 换成能跟的地址
      if (u.pathname === "/redirect-stream") {
        res.writeHead(302, {
          Location: u.searchParams.get("to") || "ftp://files.example/a.mp3",
        });
        const timer = setInterval(() => res.write("x".repeat(1024)), 5);
        res.on("close", () => clearInterval(timer));
        return;
      }

      // 跨源：A → B → A
      if (u.pathname === "/xo/start") {
        res.writeHead(302, { Location: `${baseB}/xo/mid` });
        res.end();
        return;
      }
      if (u.pathname === "/xo/end" || u.pathname === "/so/3") {
        res.writeHead(200);
        res.end("ok");
        return;
      }
      // 只换主机名（alias.test 也解析到这台）
      if (u.pathname === "/xo-host/start") {
        res.writeHead(302, { Location: `http://alias.test:${portA}/xo/end` });
        res.end();
        return;
      }
      // 同源：相对地址 + 绝对地址
      if (u.pathname === "/so/1") {
        res.writeHead(302, { Location: "/so/2" });
        res.end();
        return;
      }
      if (u.pathname === "/so/2") {
        res.writeHead(307, { Location: `${baseA}/so/3` });
        res.end();
        return;
      }

      // 慢链：第二跳迟迟不给响应头
      if (u.pathname === "/slow/start") {
        res.writeHead(302, { Location: "/slow/hang" });
        res.end();
        return;
      }
      if (u.pathname === "/slow/hang") {
        const timer = setTimeout(() => {
          res.writeHead(200);
          res.end("too late");
        }, 2000);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      // 响应头马上给、响应体 600ms 后才结束：总时限（slowProxy 300ms）到点即 504
      if (u.pathname === "/slow/body") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("part1-");
        const timer = setTimeout(() => res.end("part2"), 600);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      // 慢滴响应体：头立刻给、body 每 100ms 滴 1 字节且一直不结束——旧实现里这种流
      // 每跳无数据超时被 1 字节无限续命，总时限（贯穿到响应完成）到点必须 504
      if (u.pathname === "/slow/drip") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        const dripTimer = setInterval(() => {
          if (res.destroyed || res.writableEnded) {
            clearInterval(dripTimer);
            return;
          }
          res.write("x");
        }, 100);
        res.on("close", () => clearInterval(dripTimer));
        return;
      }

      // B 站：经一跳到 final，浏览器 UA 吃 412，curl UA 才给内容
      const bili = u.pathname.match(/^\/(bili|bili-slow)\/(start|final)$/);
      if (bili) {
        const delay = bili[1] === "bili-slow" ? 180 : 0;
        if (bili[2] === "start") {
          res.writeHead(302, { Location: `/${bili[1]}/final` });
          res.end();
          return;
        }
        const timer = setTimeout(() => {
          if (req.headers["user-agent"] === "curl/8.14.1") {
            res.writeHead(200, { "Content-Type": "text/plain" });
            res.end("bili-ok");
          } else {
            res.writeHead(412);
            res.end("precondition failed");
          }
        }, delay);
        res.on("close", () => clearTimeout(timer));
        return;
      }

      if (u.pathname === "/post-redirect") {
        res.writeHead(302, { Location: "/hit" });
        res.end();
        return;
      }

      if (u.pathname === "/empty") {
        res.writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": "0",
        });
        res.end();
        return;
      }

      if (u.pathname === "/over-4mb") {
        const over = Buffer.alloc(4 * 1024 * 1024 + 65536, 0x63);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(over.length),
        });
        // 不主动 end（Content-Length 已声明 4 MiB + 64 KiB）：保证代理截断销毁上游时
        // 响应必然未写完，「上游连接立即断」在 abortedPaths 里是确定性可观测的。
        res.write(over);
        return;
      }

      if (u.pathname === "/redirect-utf8") {
        // 模拟部分上游直接在 Location 响应头里发送未转义 UTF-8 字节
        const rawUtf8Location = Buffer.from(
          "/utf8-hit/晴天.mp3",
          "utf8",
        ).toString("latin1");
        res.writeHead(302, { Location: rawUtf8Location });
        res.end();
        return;
      }

      if (u.pathname === "/utf8-hit/%E6%99%B4%E5%A4%A9.mp3") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("utf8-ok");
        return;
      }

      if (u.pathname === "/redirect-no-location") {
        res.writeHead(302, { "Content-Type": "text/plain" });
        res.end("no-location-body");
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    upstreamB = http.createServer((req, res) => {
      seen.push({
        server: "B",
        path: req.url || "",
        method: req.method,
        headers: req.headers,
        body: "",
      });
      if (req.url === "/xo/mid") {
        res.writeHead(302, { Location: `${baseA}/xo/end` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    baseA = await listenServer(upstreamA);
    baseB = await listenServer(upstreamB);
    portA = new URL(baseA).port;

    const startProxy = async (handler: Handler) => {
      const server = http.createServer((req, res) => {
        void handler(req, res);
      });
      proxies.push(server);
      return listenServer(server);
    };
    localProxy = await startProxy(
      proxyModule.createRequestHandler({
        allowAddress: isLocalUpstream,
        lookup: fakeLookup,
      }),
    );
    prodProxy = await startProxy(proxyModule.requestHandler);
    prodDnsProxy = await startProxy(
      proxyModule.createRequestHandler({ lookup: fakeLookup }),
    );
    slowProxy = await startProxy(
      proxyModule.createRequestHandler({
        allowAddress: isLocalUpstream,
        lookup: fakeLookup,
        headersTimeoutMs: 300,
      }),
    );

    dnsTable.set("api.bilibili.com", [v4("127.0.0.1")]);
    dnsTable.set("alias.test", [v4("127.0.0.1")]);
    dnsTable.set("noauto.test", [v4("127.0.0.1")]);
    // 下面这些只给部署策略的 handler 用（不和放行 127.0.0.1 的 handler 共用连接池里的连接）
    dnsTable.set("internal.test", [v4("127.0.0.1")]);
    dnsTable.set("noauto-internal.test", [v4("127.0.0.1")]);
    dnsTable.set("mixed.test", [v4("93.184.216.34"), v4("127.0.0.1")]);
    dnsTable.set("empty.test", []);
    dnsTable.set("evil-hop.test", [v4("10.0.0.1")]);
  });

  afterAll(async () => {
    for (const server of proxies) await closeServer(server);
    await closeServer(upstreamA);
    await closeServer(upstreamB);
  });

  beforeEach(() => {
    seen.length = 0;
    abortedPaths.length = 0;
  });

  it("OPTIONS 预检直接短路返回 204 并暴露所需 CORS 头（不依赖 url 参数）", async () => {
    const res = await sendRequest(localProxy, "/proxy", {
      method: "OPTIONS",
      headers: {
        Origin: "https://iirose.com",
        "Access-Control-Request-Method": "HEAD",
        "Access-Control-Request-Headers": "range",
      },
    });

    expect(res.status).toBe(204);
    expect(res.body.length).toBe(0);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.headers["access-control-allow-methods"]).toContain("HEAD");
    expect(res.headers["access-control-allow-methods"]).toContain("OPTIONS");
    expect(res.headers["access-control-allow-headers"]).toBe("*");
    const exposed = String(res.headers["access-control-expose-headers"] || "");
    expect(exposed).toContain("Content-Disposition");
    expect(exposed).toContain("Content-Range");
    expect(exposed).toContain("X-Proxy-Content-Length");
    expect(exposed).toContain("X-Proxy-Truncated");
  });

  it("HEAD 返回上游类型与 X-Proxy-Content-Length 且暴露关键响应头", async () => {
    const target = `${baseA}/media.mp4`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}`,
      { method: "HEAD" },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
    expect(res.headers["content-type"]).toBe("video/mp4");
    expect(res.headers["x-proxy-content-length"]).toBe("991017");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="demo.mp4"',
    );
    const exposed = String(res.headers["access-control-expose-headers"] || "");
    expect(exposed).toContain("Content-Disposition");
    expect(exposed).toContain("Content-Range");
    expect(exposed).toContain("X-Proxy-Content-Length");
    expect(exposed).toContain("Accept-Ranges");
    expect(res.headers["x-proxy-truncated"]).toBeUndefined();
  });

  it("Range 命中上游 206 时透传 1 字节与 Content-Range，不标记截断", async () => {
    const target = `${baseA}/media.mp4`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}`,
      {
        method: "GET",
        headers: { Range: "bytes=0-0" },
      },
    );

    expect(res.status).toBe(206);
    expect(res.body.length).toBe(1);
    expect(res.headers["content-range"]).toBe("bytes 0-0/991017");
    expect(res.headers["x-proxy-content-length"]).toBe("1");
    expect(res.headers["x-proxy-truncated"]).toBeUndefined();
    expect(lastUpstreamSeen.headers?.["accept-encoding"]).toBe("identity");
  });

  it("带 Range 但上游无视回 200 OK 时，按默认上限截断并带 X-Proxy-Truncated: 1", async () => {
    const target = `${baseA}/ignore-range-200`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}`,
      {
        method: "GET",
        headers: { Range: "bytes=0-0" },
      },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(proxyModule.DEFAULT_RANGE_FALLBACK_MAX_BYTES);
    expect(res.headers["content-length"]).toBe(
      String(proxyModule.DEFAULT_RANGE_FALLBACK_MAX_BYTES),
    );
    expect(res.headers["x-proxy-content-length"]).toBe(String(256 * 1024));
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(res.headers["content-disposition"]).toBe(
      'inline; filename="radio.mp3"',
    );
  });

  it("无 maxBytes/Range 的 GET 大响应也按默认 4 MiB 上限截断并立即断开上游", async () => {
    const res = await sendRequest(localProxy, proxyPath(`${baseA}/over-4mb`));

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(proxyModule.DEFAULT_BODY_MAX_BYTES);
    expect(res.headers["content-length"]).toBe(
      String(proxyModule.DEFAULT_BODY_MAX_BYTES),
    );
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(res.headers["x-proxy-content-length"]).toBe(
      String(4 * 1024 * 1024 + 65536),
    );
    await waitFor(() => abortedPaths.includes("/over-4mb"));
  });

  it("显式 maxBytes 按上限截断且绝不透传 maxBytes 至上游 query", async () => {
    const target = `${baseA}/ignore-range-200?foo=bar`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}&maxBytes=1024`,
      { method: "GET" },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1024);
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(res.headers["x-proxy-content-length"]).toBe(String(256 * 1024));
    expect(lastUpstreamSeen.url).toBe("/ignore-range-200?foo=bar");
    expect(lastUpstreamSeen.url).not.toContain("maxBytes");
  });

  it("显式 maxBytes 优先于默认 4 MiB 臂：超限大响应按显式值截断（不被新默认臂改变）", async () => {
    const res = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/over-4mb`, "&maxBytes=1024"),
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(1024);
    expect(res.headers["x-proxy-truncated"]).toBe("1");
  });

  it("HEAD 属 noBody 响应：不设字节上限、不触发截断（即使 maxBytes=0）", async () => {
    const res = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/media.mp4`, "&maxBytes=0"),
      { method: "HEAD" },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
    expect(res.headers["x-proxy-truncated"]).toBeUndefined();
    expect(res.headers["x-proxy-content-length"]).toBe("991017");
  });

  it("带 Range 但上游回 200：仍按 64 KiB（比默认 4 MiB 更紧）截断（不被新默认臂改变）", async () => {
    const res = await sendRequest(localProxy, proxyPath(`${baseA}/over-4mb`), {
      headers: { Range: "bytes=0-0" },
    });

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(proxyModule.DEFAULT_RANGE_FALLBACK_MAX_BYTES);
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(res.headers["x-proxy-content-length"]).toBe(
      String(4 * 1024 * 1024 + 65536),
    );
  });

  it("无 Content-Length 的持续流在达到 maxBytes 后立即断开上游并标记截断", async () => {
    const target = `${baseA}/infinite-stream`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}&maxBytes=20000`,
      { method: "GET" },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(20000);
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(infiniteStreamChunksSent).toBeLessThan(10);
  });

  it("响应体未超过 maxBytes 时不设置 X-Proxy-Truncated，并隔离 set-cookie 与覆盖重复 CORS 头", async () => {
    const target = `${baseA}/small`;
    const res = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(target)}&maxBytes=1024`,
      { method: "GET" },
    );

    expect(res.status).toBe(200);
    expect(res.body.toString("utf8")).toBe("hello-world");
    expect(res.headers["x-proxy-truncated"]).toBeUndefined();
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["x-proxy-set-cookie"]).toBe(
      JSON.stringify(["a=1; Path=/", "b=2; HttpOnly"]),
    );
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });

  it("maxBytes=0 对非空响应立即截断为 0 字节并标记 X-Proxy-Truncated，空体不标记；超 4 MiB 钳制为 4 MiB", async () => {
    // 1. maxBytes=0 遇已知 Content-Length > 0
    const knownNonEmpty = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/small`, "&maxBytes=0"),
    );
    expect(knownNonEmpty.status).toBe(200);
    expect(knownNonEmpty.body.length).toBe(0);
    expect(knownNonEmpty.headers["x-proxy-truncated"]).toBe("1");
    expect(knownNonEmpty.headers["x-proxy-content-length"]).toBe("11");
    expect(knownNonEmpty.headers["content-length"]).toBe("0");

    // 2. maxBytes=0 遇无 Content-Length 持续流
    const streamZero = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/infinite-stream`, "&maxBytes=0"),
    );
    expect(streamZero.status).toBe(200);
    expect(streamZero.body.length).toBe(0);
    expect(streamZero.headers["x-proxy-truncated"]).toBe("1");

    // 3. maxBytes=0 遇真实 0 字节响应：不标记截断
    const trueEmpty = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/empty`, "&maxBytes=0"),
    );
    expect(trueEmpty.status).toBe(200);
    expect(trueEmpty.body.length).toBe(0);
    expect(trueEmpty.headers["x-proxy-truncated"]).toBeUndefined();

    // 4. maxBytes 超 4 MiB（MAX_ALLOWED_MAX_BYTES）：钳制为 4 MiB 并截断
    const overCap = await sendRequest(
      localProxy,
      proxyPath(`${baseA}/over-4mb`, "&maxBytes=10000000"),
    );
    expect(overCap.status).toBe(200);
    expect(overCap.body.length).toBe(proxyModule.MAX_ALLOWED_MAX_BYTES);
    expect(overCap.headers["x-proxy-truncated"]).toBe("1");
    expect(overCap.headers["x-proxy-content-length"]).toBe(
      String(4 * 1024 * 1024 + 65536),
    );
  });

  it("缺少或非法 url 参数回 400；上游连接异常回 504", async () => {
    const missing = await sendRequest(localProxy, "/proxy");
    expect(missing.status).toBe(400);
    expect(missing.headers["access-control-allow-origin"]).toBe("*");

    const badProto = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent("file:///etc/passwd")}`,
    );
    expect(badProto.status).toBe(400);

    // 打开再立即关闭的端口保证 ECONNREFUSED
    const deadServer = http.createServer();
    const deadBase = await listenServer(deadServer);
    await closeServer(deadServer);

    const errRes = await sendRequest(
      localProxy,
      `/proxy?url=${encodeURIComponent(`${deadBase}/x`)}`,
    );
    expect(errRes.status).toBe(504);
    expect(errRes.headers["access-control-allow-origin"]).toBe("*");
  });

  describe("跟随跳转与 X-Final-Url", () => {
    it("OPTIONS 204 的 Expose-Headers 只比 13.2 多 X-Final-Url", async () => {
      const res = await sendRequest(localProxy, "/proxy", {
        method: "OPTIONS",
      });
      expect(res.status).toBe(204);
      expect(res.headers["access-control-expose-headers"]).toBe(
        `${EXPOSE_HEADERS_BEFORE_13_8}, X-Final-Url`,
      );
    });

    it("GET 经 301/302/303/307/308 共 5 跳拿到最终内容，X-Final-Url 是最终地址，每跳重算 Host", async () => {
      const res = await sendRequest(localProxy, proxyPath(`${baseA}/chain/5`));

      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe("chain-end");
      expect(res.headers["x-final-url"]).toBe(`${baseA}/chain/0`);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers["access-control-expose-headers"]).toBe(
        `${EXPOSE_HEADERS_BEFORE_13_8}, X-Final-Url`,
      );
      expect(seenPaths()).toEqual([
        "A/chain/5",
        "A/chain/4",
        "A/chain/3",
        "A/chain/2",
        "A/chain/1",
        "A/chain/0",
      ]);
      // 303 也不改方法
      expect(seen.every((r) => r.method === "GET")).toBe(true);
      expect(seen.every((r) => r.headers.host === `127.0.0.1:${portA}`)).toBe(
        true,
      );
    });

    it("Range 经跳转原样带到最终那一跳，206 与 Content-Range 按最终那一跳", async () => {
      const target = `${baseA}/redirect?status=307&to=${encodeURIComponent("/media.mp4")}`;
      const res = await sendRequest(localProxy, proxyPath(target), {
        headers: { Range: "bytes=0-0" },
      });

      expect(res.status).toBe(206);
      expect(res.body.length).toBe(1);
      expect(res.headers["content-range"]).toBe("bytes 0-0/991017");
      expect(res.headers["x-final-url"]).toBe(`${baseA}/media.mp4`);
      expect(seen.map((r) => r.headers.range)).toEqual([
        "bytes=0-0",
        "bytes=0-0",
      ]);
      expect(seen.map((r) => r.headers["accept-encoding"])).toEqual([
        "identity",
        "identity",
      ]);
    });

    it("HEAD 经跳转：X-Proxy-Content-Length 与 Content-Disposition 按最终那一跳", async () => {
      const target = `${baseA}/redirect?status=301&to=${encodeURIComponent(`${baseA}/media.mp4`)}`;
      const res = await sendRequest(localProxy, proxyPath(target), {
        method: "HEAD",
      });

      expect(res.status).toBe(200);
      expect(res.headers["x-proxy-content-length"]).toBe("991017");
      expect(res.headers["content-disposition"]).toBe(
        'attachment; filename="demo.mp4"',
      );
      expect(res.headers["x-final-url"]).toBe(`${baseA}/media.mp4`);
      expect(seen.map((r) => r.method)).toEqual(["HEAD", "HEAD"]);
    });

    it("maxBytes 经跳转按最终那一跳截断；X-Proxy-Set-Cookie 只有最终那一跳的", async () => {
      const truncated = await sendRequest(
        localProxy,
        proxyPath(
          `${baseA}/redirect?status=308&to=${encodeURIComponent("/ignore-range-200")}`,
          "&maxBytes=1024",
        ),
      );
      expect(truncated.status).toBe(200);
      expect(truncated.body.length).toBe(1024);
      expect(truncated.headers["x-proxy-truncated"]).toBe("1");
      expect(truncated.headers["x-proxy-content-length"]).toBe(
        String(256 * 1024),
      );
      expect(truncated.headers["x-final-url"]).toBe(
        `${baseA}/ignore-range-200`,
      );

      const cookies = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/set-cookie-redirect`),
      );
      expect(cookies.status).toBe(200);
      expect(cookies.body.toString()).toBe("hello-world");
      expect(cookies.headers["x-proxy-set-cookie"]).toBe(
        JSON.stringify(["a=1; Path=/", "b=2; HttpOnly"]),
      );
      expect(cookies.headers["set-cookie"]).toBeUndefined();
    });

    it("没有跳转时 X-Final-Url 是实际请求的地址（含并入的 query），POST 也一样", async () => {
      const get = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/small?foo=bar`, "&extra=1"),
      );
      expect(get.status).toBe(200);
      expect(get.headers["x-final-url"]).toBe(`${baseA}/small?foo=bar&extra=1`);

      const post = await sendRequest(localProxy, proxyPath(`${baseA}/echo`), {
        method: "POST",
        body: "a=1",
      });
      expect(post.status).toBe(200);
      expect(post.headers["x-final-url"]).toBe(`${baseA}/echo`);
    });

    it("上游自带的 X-Final-Url 不能透出，只留代理写的那一个", async () => {
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/redirect?to=${encodeURIComponent("/spoof")}`),
      );
      expect(res.status).toBe(200);
      expect(res.headers["x-final-url"]).toBe(`${baseA}/spoof`);
    });

    it("POST 拿到 302 原样交回（含 Location），不跟随", async () => {
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/post-redirect`),
        { method: "POST", body: "payload=1" },
      );

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe("/hit");
      expect(res.headers["x-final-url"]).toBe(`${baseA}/post-redirect`);
      await waitFor(() => seen.length === 1);
      expect(seenPaths()).toEqual(["A/post-redirect"]);
      expect(seen[0].body).toBe("payload=1");
    });

    it("能跟的 302 响应体一直不结束：拿到响应头就跟并断开这一跳，很快拿到最终内容", async () => {
      const path = `/redirect-stream?to=${encodeURIComponent("/hit")}`;
      const startedAt = Date.now();
      const res = await sendRequest(localProxy, proxyPath(`${baseA}${path}`));

      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe("hit");
      expect(res.headers["x-final-url"]).toBe(`${baseA}/hit`);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      await waitFor(() => abortedPaths.includes(path));
    });

    it("未转义 UTF-8 Location 还原后正确跟随；无 Location 的 302 不跟随也不回 502", async () => {
      const utf8Res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/redirect-utf8`),
      );
      expect(utf8Res.status).toBe(200);
      expect(utf8Res.body.toString("utf8")).toBe("utf8-ok");
      expect(utf8Res.headers["x-final-url"]).toBe(
        `${baseA}/utf8-hit/%E6%99%B4%E5%A4%A9.mp3`,
      );

      seen.length = 0;
      const noLoc = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/redirect-no-location`),
      );
      expect(noLoc.status).toBe(302);
      expect(noLoc.body.toString("utf8")).toBe("no-location-body");
      expect(noLoc.headers.location).toBeUndefined();
      expect(noLoc.headers["x-final-url"]).toBe(
        `${baseA}/redirect-no-location`,
      );
      expect(seenPaths()).toEqual(["A/redirect-no-location"]);
    });
  });

  describe("跳不下去回 502，不交出 Location", () => {
    it("第 6 次跳转回 502，只发了 6 次请求", async () => {
      const res = await sendRequest(localProxy, proxyPath(`${baseA}/chain/6`));

      expect(res.status).toBe(502);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers["access-control-allow-origin"]).toBe("*");
      expect(seenPaths()).toEqual([
        "A/chain/6",
        "A/chain/5",
        "A/chain/4",
        "A/chain/3",
        "A/chain/2",
        "A/chain/1",
      ]);
    });

    it("成环由 5 跳上限兜住：回 502", async () => {
      const res = await sendRequest(localProxy, proxyPath(`${baseA}/loop`));
      expect(res.status).toBe(502);
      expect(res.headers.location).toBeUndefined();
      expect(seen.length).toBe(6);
    });

    it("Location 不是 http(s) 或解析不了时回 502", async () => {
      for (const location of [
        "ftp://files.example/a.mp3",
        "javascript:alert(1)",
        "data:text/plain,hi",
        "http://[bad",
      ]) {
        const res = await sendRequest(
          localProxy,
          proxyPath(`${baseA}/redirect?to=${encodeURIComponent(location)}`),
        );
        expect(res.status, location).toBe(502);
        expect(res.headers.location, location).toBeUndefined();
      }
    });

    it("回 502 时断开当前上游，不等它没完没了的响应体", async () => {
      const startedAt = Date.now();
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/redirect-stream`),
      );
      expect(res.status).toBe(502);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      await waitFor(() => abortedPaths.includes("/redirect-stream"));
    });
  });

  describe("只连公网", () => {
    it("内网 IP 字面量（各种写法）回 403，上游没收到请求", async () => {
      for (const target of [
        `http://127.0.0.1:${portA}/hit`,
        `http://2130706433:${portA}/hit`,
        `http://0x7f.1:${portA}/hit`,
        `http://[::1]:${portA}/hit`,
        `http://[::ffff:127.0.0.1]:${portA}/hit`,
        `http://[::7f00:1]:${portA}/hit`,
        "http://169.254.0.23/latest/meta-data/",
        "http://[64:ff9b::a00:1]/",
        "https://10.0.0.1/",
      ]) {
        const res = await sendRequest(prodProxy, proxyPath(target));
        expect(res.status, target).toBe(403);
        expect(res.headers["access-control-allow-origin"], target).toBe("*");
      }
      expect(seen).toEqual([]);
    });

    it("任何方法都查地址：HEAD / POST 到内网也回 403", async () => {
      const head = await sendRequest(
        prodProxy,
        proxyPath(`http://127.0.0.1:${portA}/hit`),
        { method: "HEAD" },
      );
      expect(head.status).toBe(403);

      const post = await sendRequest(
        prodProxy,
        proxyPath(`http://127.0.0.1:${portA}/post-redirect`),
        { method: "POST", body: "x=1" },
      );
      expect(post.status).toBe(403);
      expect(seen).toEqual([]);
    });

    it("域名解析到内网（含多地址混一个）回 403，哪个地址都不连；解析失败照旧 504", async () => {
      for (const host of ["internal.test", "mixed.test", "empty.test"]) {
        const res = await sendRequest(
          prodDnsProxy,
          proxyPath(`http://${host}:${portA}/hit`),
        );
        expect(res.status, host).toBe(403);
      }
      expect(seen).toEqual([]);

      const missing = await sendRequest(
        prodDnsProxy,
        proxyPath(`http://nxdomain.test:${portA}/hit`),
      );
      expect(missing.status).toBe(504);
    });

    it("https 域名同样经守卫 lookup：解析到内网时在 lookup 就拦下回 403，不做 TLS", async () => {
      const res = await sendRequest(
        prodDnsProxy,
        proxyPath("https://internal.test/"),
      );
      expect(res.status).toBe(403);
      expect(res.body.toString()).toBe(
        "Forbidden: target is not a public address",
      );
    });

    it("lookup 两种回调形态都守住：关掉 autoSelectFamily 时照样放行 / 拦截", async () => {
      const before = net.getDefaultAutoSelectFamily();
      net.setDefaultAutoSelectFamily(false);
      try {
        const allowed = await sendRequest(
          localProxy,
          proxyPath(`http://noauto.test:${portA}/hit`),
        );
        expect(allowed.status).toBe(200);
        expect(allowed.body.toString()).toBe("hit");

        const blocked = await sendRequest(
          prodDnsProxy,
          proxyPath(`http://noauto-internal.test:${portA}/hit`),
        );
        expect(blocked.status).toBe(403);
      } finally {
        net.setDefaultAutoSelectFamily(before);
      }
      expect(seenPaths()).toEqual(["A/hit"]);
    });

    it("某一跳跳到内网（字面量或解析到内网的域名）回 403", async () => {
      for (const location of [
        "http://10.0.0.1/",
        `http://127.0.0.2:${portA}/hit`,
        `http://evil-hop.test:${portA}/hit`,
      ]) {
        const res = await sendRequest(
          localProxy,
          proxyPath(`${baseA}/redirect?to=${encodeURIComponent(location)}`),
        );
        expect(res.status, location).toBe(403);
        expect(res.headers.location, location).toBeUndefined();
      }
      expect(seen.every((r) => r.path.startsWith("/redirect?"))).toBe(true);
    });

    it("某一跳跳到解析到内网的 https 域名也回 403", async () => {
      const path = `/redirect?to=${encodeURIComponent("https://evil-hop.test/")}`;
      const res = await sendRequest(localProxy, proxyPath(`${baseA}${path}`));

      expect(res.status).toBe(403);
      expect(res.headers.location).toBeUndefined();
      expect(res.body.toString()).toBe(
        "Forbidden: target is not a public address",
      );
      await waitFor(() => seen.length === 1);
      expect(seenPaths()).toEqual([`A${path}`]);
    });
  });

  describe("跨源跳转不带凭据", () => {
    const credentials = {
      extra: `&cookie=${encodeURIComponent("SESSDATA=abc; buvid3=xyz")}`,
      headers: { Authorization: "Bearer t0k3n" },
    };

    it("换端口跳到另一个源起不带 Cookie / Authorization，跳回原来的源也不带", async () => {
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/xo/start`, credentials.extra),
        { headers: credentials.headers },
      );

      expect(res.status).toBe(200);
      expect(res.headers["x-final-url"]).toBe(`${baseA}/xo/end`);
      expect(seenPaths()).toEqual(["A/xo/start", "B/xo/mid", "A/xo/end"]);
      expect(seen[0].headers.cookie).toBe("SESSDATA=abc; buvid3=xyz");
      expect(seen[0].headers.authorization).toBe("Bearer t0k3n");
      for (const r of seen.slice(1)) {
        expect(r.headers.cookie, r.path).toBeUndefined();
        expect(r.headers.authorization, r.path).toBeUndefined();
      }
    });

    it("只换主机名也算跨源", async () => {
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/xo-host/start`, credentials.extra),
        { headers: credentials.headers },
      );

      expect(res.status).toBe(200);
      expect(res.headers["x-final-url"]).toBe(
        `http://alias.test:${portA}/xo/end`,
      );
      expect(seen.map((r) => r.headers.host)).toEqual([
        `127.0.0.1:${portA}`,
        `alias.test:${portA}`,
      ]);
      expect(seen[1].headers.cookie).toBeUndefined();
      expect(seen[1].headers.authorization).toBeUndefined();
    });

    it("全程同源（相对与绝对 Location）照带", async () => {
      const res = await sendRequest(
        localProxy,
        proxyPath(`${baseA}/so/1`, credentials.extra),
        { headers: credentials.headers },
      );

      expect(res.status).toBe(200);
      expect(seenPaths()).toEqual(["A/so/1", "A/so/2", "A/so/3"]);
      for (const r of seen) {
        expect(r.headers.cookie, r.path).toBe("SESSDATA=abc; buvid3=xyz");
        expect(r.headers.authorization, r.path).toBe("Bearer t0k3n");
      }
    });
  });

  describe("B 站 412 重放与到头总时限", () => {
    it("B 站经跳转吃 412 后换 curl UA 从原地址重走整条链", async () => {
      const biliBase = `http://api.bilibili.com:${portA}`;
      const res = await sendRequest(
        localProxy,
        proxyPath(`${biliBase}/bili/start`),
        { headers: { "User-Agent": BROWSER_UA } },
      );

      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe("bili-ok");
      expect(res.headers["x-final-url"]).toBe(`${biliBase}/bili/final`);
      expect(seenPaths()).toEqual([
        "A/bili/start",
        "A/bili/final",
        "A/bili/start",
        "A/bili/final",
      ]);
      expect(seen.map((r) => r.headers["user-agent"])).toEqual([
        BROWSER_UA,
        BROWSER_UA,
        "curl/8.14.1",
        "curl/8.14.1",
      ]);
      for (const r of seen) {
        expect(r.headers.host).toBe(`api.bilibili.com:${portA}`);
        expect(r.headers.origin).toBe("https://www.bilibili.com");
        expect(r.headers.referer).toBe("https://www.bilibili.com/");
      }
    });

    it("第一跳到最终响应头超时回 504，并断开还挂着的那一跳", async () => {
      const startedAt = Date.now();
      const res = await sendRequest(
        slowProxy,
        proxyPath(`${baseA}/slow/start`),
      );

      expect(res.status).toBe(504);
      expect(res.headers["access-control-allow-origin"]).toBe("*");
      expect(Date.now() - startedAt).toBeLessThan(1500);
      expect(seenPaths()).toEqual(["A/slow/start", "A/slow/hang"]);
      await waitFor(() => abortedPaths.includes("/slow/hang"));
    });

    it("412 重放也算在 20 秒到头总时限里", async () => {
      // 每一遍单独都不超时（约 180ms < 300ms），两遍加起来超时
      const res = await sendRequest(
        slowProxy,
        proxyPath(`http://api.bilibili.com:${portA}/bili-slow/start`),
        { headers: { "User-Agent": BROWSER_UA } },
      );
      expect(res.status).toBe(504);
    });

    it("响应头准时到了，响应体拖过总时限同样回 504（总时限贯穿到响应完成）", async () => {
      const res = await sendRequest(slowProxy, proxyPath(`${baseA}/slow/body`));
      expect(res.status).toBe(504);
      // 600ms 后才到的 part2 不再被等到：到点即销毁上游，别让慢响应体续命
      await waitFor(() => abortedPaths.includes("/slow/body"));
    });

    it("慢滴响应体（每 100ms 1 字节）不能无限续命：总时限到点 504 并销毁上游", async () => {
      const startedAt = Date.now();
      const res = await sendRequest(slowProxy, proxyPath(`${baseA}/slow/drip`));
      expect(res.status).toBe(504);
      expect(Date.now() - startedAt).toBeLessThan(1500);
      await waitFor(() => abortedPaths.includes("/slow/drip"));
    });
  });

  describe("客户端断开（res 守卫）", () => {
    it("parseBody 的 close-reject 守卫：只发 close 不发 error 的请求也即刻 settle（删守卫即红）", async () => {
      // 直接驱动内部 parseBody（导出仅供单测）：真实 Node 上 error("aborted") 通常先到，
      // 这里构造 close-only 形态钉死守卫本身——删掉 req.on("close", reject) 该用例必红
      const fakeReq: {
        on: (ev: string, fn: (arg?: unknown) => void) => void;
      } & {
        emit: (ev: string) => boolean;
      } = new (await import("node:events")).EventEmitter();
      const pending = proxyModule.parseBody(fakeReq);
      const settled = pending.then(
        () => "resolved",
        (err: Error) => `rejected:${err.message}`,
      );
      fakeReq.emit("close");
      expect(await settled).toBe("rejected:client disconnected mid-body");
    });

    it("客户端在响应发出前断开：上游立即销毁、不再继续拉，且无未处理 error", async () => {
      const req = http.request(
        new URL(proxyPath(`${baseA}/infinite-stream`), localProxy),
        { method: "GET" },
        () => {},
      );
      req.on("error", () => {});
      req.end();
      // 上游已收到请求、开始滴数据（代理在全量缓冲，客户端还什么都收不到）
      await waitFor(() => seen.length === 1);
      req.destroy();

      await waitFor(() => abortedPaths.includes("/infinite-stream"));
      const frozen = infiniteStreamChunksSent;
      await new Promise((r) => setTimeout(r, 100));
      expect(infiniteStreamChunksSent).toBe(frozen);
      // 本用例直接证明的是：上游已作废（abortedPaths 记录）且分片计数冻结。「不向死连接
      // 写」由结构保证兜住——discardUpstream 先 settle，finish 及其写路径不再可达；res 上
      // 的 error 空监听防进程级崩溃（它会吞掉这类错误，故用例通过不构成「零写入」的证明）。
    });

    it("客户端在 POST body 上传中途断开：parseBody 即刻 settle、外层 catch 收口，不再挂起到网关超时", async () => {
      const logs: string[] = [];
      const logSpy = vi
        .spyOn(console, "log")
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map(String).join(" "));
        });
      // 独立 handler + 独立端口：不与共享代理实例互扰
      const handler = proxyModule.createRequestHandler({
        allowAddress: () => true,
      });
      const srv = http.createServer(handler);
      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const { port } = srv.address() as AddressInfo;

      try {
        const sock = net.connect(port, "127.0.0.1");
        const target = encodeURIComponent(`${baseA}/echo`);
        // 声明 100 字节 body 只发 7 字节，然后断开：客户端中断在 body 上表现为
        // close 而非 error——parseBody 必须靠 close-reject 收口
        sock.write(
          `POST /proxy?url=${target} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            `Content-Type: text/plain\r\n` +
            `Content-Length: 100\r\n\r\n` +
            "partial",
        );
        await new Promise((r) => setTimeout(r, 150));
        sock.destroy();

        // 修复语义：mid-body 断开后 parseBody 必须在窗口内 settle（挂起场景则
        // 永无日志）。实测 Node v24 走 error("aborted") 路径为主，close-reject
        // 是跨版本兜底（error 先到时为 no-op）；断言收口证据=外层 catch 的日志。
        await waitFor(() => logs.some((l) => l.includes("FATAL ERROR")), 3000);
        expect(
          logs.some(
            (l) =>
              l.includes("aborted") ||
              l.includes("client disconnected mid-body"),
          ),
        ).toBe(true);
        // 收口后无未处理 error 杀进程（本用例能走完即证明）；写死连接由 res error
        // 空监听吞掉
      } finally {
        srv.close();
        logSpy.mockRestore();
      }
    });
  });

  describe("isBlockedAddress", () => {
    it.each([
      // IPv4 范围
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.0.23",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.8",
      "192.0.0.11",
      "192.0.0.170",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "239.255.255.250",
      "240.0.0.1",
      "255.255.255.255",
      // IPv6 范围
      "::",
      "::1",
      "64:ff9b:1::1",
      "100::1",
      "100:0:0:1::1",
      "2001::1",
      "2001:2::1",
      "2001:10::1",
      "2001:1::4",
      "2001:4:113::1",
      "2001:1ff::1",
      "2001:db8::1",
      "2002::1",
      "3fff::1",
      "5f00::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      // IPv4 兼容与映射：直接拦，不看内嵌地址（内嵌公网地址也拦）
      "::7f00:1",
      "::8.8.8.8",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:8.8.8.8",
      // NAT64 按内嵌 IPv4 判
      "64:ff9b::a00:1",
      "64:ff9b::10.0.0.1",
      "64:ff9b::a9fe:17",
    ])("拦 %s", (ip) => {
      expect(proxyModule.isBlockedAddress(ip)).toBe(true);
    });

    it.each([
      // 登记为 True 的例外子块
      "192.0.0.9",
      "192.0.0.10",
      "2001:1::1",
      "2001:1::2",
      "2001:1::3",
      "2001:3::1",
      "2001:4:112::1",
      "2001:20::1",
      "2001:2f::1",
      "2001:30::1",
      "2001:3f::1",
      // NAT64 内嵌公网地址
      "64:ff9b::808:808",
      "64:ff9b::8.8.8.8",
      // 普通公网
      "8.8.8.8",
      "223.5.5.5",
      "172.32.0.1",
      "100.128.0.1",
      "2400:3200::1",
      "2606:4700:4700::1111",
      "2001:200::1",
    ])("放行 %s", (ip) => {
      expect(proxyModule.isBlockedAddress(ip)).toBe(false);
    });

    it.each([
      "",
      "localhost",
      "example.com",
      "1.2.3",
      "1.2.3.4.5",
      "::g",
      "fe80::1%eth0",
      "[::1]",
      undefined,
      null,
      42,
    ])("不是合法 IP 的输入一律拦：%s", (input) => {
      expect(proxyModule.isBlockedAddress(input)).toBe(true);
    });
  });
});
