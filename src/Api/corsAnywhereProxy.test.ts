import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const proxyModule = require("../../cloud/cors-anywhere/app.js") as {
  requestHandler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  DEFAULT_RANGE_FALLBACK_MAX_BYTES: number;
};

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function sendRequest(
  baseUrl: string,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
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
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("cloud/cors-anywhere/app.js", () => {
  let upstreamServer: http.Server;
  let proxyServer: http.Server;
  let upstreamBase: string;
  let proxyBase: string;
  const lastUpstreamSeen: {
    url?: string;
    method?: string;
    headers?: http.IncomingHttpHeaders;
  } = {};
  let infiniteStreamChunksSent = 0;

  beforeAll(async () => {
    const sample256k = Buffer.alloc(256 * 1024, 0x61);

    upstreamServer = http.createServer((req, res) => {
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
        req.on("close", () => clearInterval(timer));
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

      res.writeHead(404);
      res.end("not found");
    });

    proxyServer = http.createServer((req, res) => {
      void proxyModule.requestHandler(req, res);
    });

    upstreamBase = await listenServer(upstreamServer);
    proxyBase = await listenServer(proxyServer);
  });

  afterAll(async () => {
    await closeServer(proxyServer);
    await closeServer(upstreamServer);
  });

  it("OPTIONS 预检直接短路返回 204 并暴露所需 CORS 头（不依赖 url 参数）", async () => {
    const res = await sendRequest(proxyBase, "/proxy", {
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
    const target = `${upstreamBase}/media.mp4`;
    const res = await sendRequest(
      proxyBase,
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
    const target = `${upstreamBase}/media.mp4`;
    const res = await sendRequest(
      proxyBase,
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
    const target = `${upstreamBase}/ignore-range-200`;
    const res = await sendRequest(
      proxyBase,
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

  it("显式 maxBytes 按上限截断且绝不透传 maxBytes 至上游 query", async () => {
    const target = `${upstreamBase}/ignore-range-200?foo=bar`;
    const res = await sendRequest(
      proxyBase,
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

  it("无 Content-Length 的持续流在达到 maxBytes 后立即断开上游并标记截断", async () => {
    const target = `${upstreamBase}/infinite-stream`;
    const res = await sendRequest(
      proxyBase,
      `/proxy?url=${encodeURIComponent(target)}&maxBytes=20000`,
      { method: "GET" },
    );

    expect(res.status).toBe(200);
    expect(res.body.length).toBe(20000);
    expect(res.headers["x-proxy-truncated"]).toBe("1");
    expect(infiniteStreamChunksSent).toBeLessThan(10);
  });

  it("响应体未超过 maxBytes 时不设置 X-Proxy-Truncated，并隔离 set-cookie 与覆盖重复 CORS 头", async () => {
    const target = `${upstreamBase}/small`;
    const res = await sendRequest(
      proxyBase,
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

  it("缺少或非法 url 参数回 400；上游连接异常回 504", async () => {
    const missing = await sendRequest(proxyBase, "/proxy");
    expect(missing.status).toBe(400);
    expect(missing.headers["access-control-allow-origin"]).toBe("*");

    const badProto = await sendRequest(
      proxyBase,
      `/proxy?url=${encodeURIComponent("file:///etc/passwd")}`,
    );
    expect(badProto.status).toBe(400);

    // 打开再立即关闭的端口保证 ECONNREFUSED
    const deadServer = http.createServer();
    const deadBase = await listenServer(deadServer);
    await closeServer(deadServer);

    const errRes = await sendRequest(
      proxyBase,
      `/proxy?url=${encodeURIComponent(`${deadBase}/x`)}`,
    );
    expect(errRes.status).toBe(504);
    expect(errRes.headers["access-control-allow-origin"]).toBe("*");
  });
});
