"use strict";
// 插件的通用 CORS 转发（广州 / 香港各部署一份，代码相同）。
//
// 改动记录（2026-11-03）：
// - 不再关闭 TLS 校验：原先 rejectUnauthorized: false 让中间人可以冒充上游。
// - 上游 set-cookie 不再原样透传：只放在 X-Proxy-Set-Cookie 里，避免往代理域名种 cookie。
// - 加上游超时：B 站慢响应会把函数挂到网关超时。
//
// 改动记录（2026-11-25 · Epic 13.2）：
// - 本地短路 OPTIONS 预检返回 204，消除广州/香港双节点网关配置漂移。
// - 补齐 HEAD 允许方法与 Access-Control-Expose-Headers（Content-Disposition / Content-Range /
//   Content-Length / Accept-Ranges / X-Proxy-Content-Length / X-Proxy-Truncated）。
// - 透出 X-Proxy-Content-Length 保留上游真实长度（SCF 函数 URL 网关会把 HEAD 的 Content-Length 改写为 0）。
// - 支持 maxBytes（不透传至上游）及 Range 遇上游无视返回 200 OK 时的默认上限截断，并标记 X-Proxy-Truncated: 1。
// - 导出 requestHandler 便于本地单测，仅主入口启动监听。
//
// 注意：B 站搜索对云函数出口 IP 有风控（v_voucher），这与本文件无关——登录态下才稳定。

var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const https_1 = __importDefault(require("https"));
const url_1 = require("url");

const UPSTREAM_TIMEOUT_MS = 20000;
const DEFAULT_RANGE_FALLBACK_MAX_BYTES = 64 * 1024;
const MAX_ALLOWED_MAX_BYTES = 4 * 1024 * 1024;
const ALLOW_METHODS = "GET, HEAD, POST, OPTIONS";
const EXPOSE_HEADERS =
  "X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated";

// ================= CORS =================
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", ALLOW_METHODS);
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Expose-Headers", EXPOSE_HEADERS);
}

// ================= body parser =================
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

// ================= helpers =================
function buildCookie(cookieRaw) {
  if (!cookieRaw) return undefined;
  try {
    return decodeURIComponent(cookieRaw);
  } catch {
    return cookieRaw;
  }
}

function parseMaxBytes(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return Math.min(value, MAX_ALLOWED_MAX_BYTES);
}

function parseContentLength(value) {
  if (value === undefined || value === null) return null;
  const raw = Array.isArray(value) ? value[0] : String(value);
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

// ================= main =================
async function requestHandler(req, res) {
  try {
    const method = (req.method || "GET").toUpperCase();
    const headers = req.headers || {};

    // 本地短路 OPTIONS 预检，避免双节点控制台网关配置漂移导致香港节点透传 405
    if (method === "OPTIONS") {
      setCors(res);
      res.setHeader("Access-Control-Max-Age", "86400");
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new url_1.URL(
      req.url || "",
      `http://${headers.host || "localhost"}`,
    );
    const targetUrlRaw = urlObj.searchParams.get("url");
    const cookieRaw = urlObj.searchParams.get("cookie");
    const maxBytesRaw = urlObj.searchParams.get("maxBytes");
    if (!targetUrlRaw) {
      setCors(res);
      res.writeHead(400);
      res.end("Missing url param");
      return;
    }

    let parsedUrl;
    try {
      parsedUrl = new url_1.URL(targetUrlRaw);
    } catch {
      setCors(res);
      res.writeHead(400);
      res.end("Invalid url param");
      return;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      setCors(res);
      res.writeHead(400);
      res.end("Unsupported protocol");
      return;
    }

    const requestedMaxBytes = parseMaxBytes(maxBytesRaw);
    // ================= cookie =================
    const decodedCookie = buildCookie(cookieRaw);
    // ================= body =================
    let rawBody = "";
    if (method === "POST") {
      rawBody = await parseBody(req);
    }
    // ================= query merge（关键修复）=================
    for (const [key, value] of urlObj.searchParams.entries()) {
      if (key === "url" || key === "cookie" || key === "maxBytes") continue;
      parsedUrl.searchParams.set(key, value);
    }
    // ================= headers =================
    const hasRange = Boolean(headers["range"]);
    const forceIdentityEncoding = hasRange || requestedMaxBytes !== null;
    const forwardHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      if (!v) continue;
      const key = k.toLowerCase();
      if (key === "host") continue;
      if (key === "content-length") continue;
      // 必须过滤这些：由下面按目标域名重新设置
      if (key === "origin") continue;
      if (key === "referer") continue;
      if (forceIdentityEncoding && key === "accept-encoding") continue;
      forwardHeaders[k] = v;
    }
    if (forceIdentityEncoding) {
      forwardHeaders["Accept-Encoding"] = "identity";
    }
    // ================= cookie inject =================
    if (decodedCookie) {
      forwardHeaders["Cookie"] = decodedCookie;
    }
    // ================= ⭐ Origin / Referer（核心修复）=================
    const host = parsedUrl.hostname;
    const isBili = host.includes("bilibili.com");
    if (isBili) {
      forwardHeaders["Origin"] = "https://www.bilibili.com";
      forwardHeaders["Referer"] = "https://www.bilibili.com/";
    }
    forwardHeaders["Host"] = parsedUrl.host;
    if (rawBody) {
      console.log("\n--- RAW BODY ---");
      console.log(rawBody);
    }

    const sendProxyError = (message) => {
      if (res.headersSent) return;
      setCors(res);
      res.writeHead(504);
      res.end("Proxy error: " + message);
    };

    // ================= request =================
    const handleResponse = (proxyRes, upstreamReq) => {
      const statusCode = proxyRes.statusCode || 500;
      const noBody = method === "HEAD" || statusCode === 204 || statusCode === 304;
      const upstreamContentLengthRaw = proxyRes.headers["content-length"];
      const upstreamContentLength = parseContentLength(upstreamContentLengthRaw);
      const byteLimit = noBody
        ? null
        : requestedMaxBytes !== null
          ? requestedMaxBytes
          : hasRange && statusCode === 200
            ? DEFAULT_RANGE_FALLBACK_MAX_BYTES
            : null;

      const chunks = [];
      let received = 0;
      let finished = false;

      const finish = (truncated) => {
        if (finished) return;
        finished = true;
        const buffer =
          chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
        const setCookies = proxyRes.headers["set-cookie"];
        // 上游 set-cookie 不能透传：它会被种到代理自己的域名下。
        const responseHeaders = { ...proxyRes.headers };
        delete responseHeaders["set-cookie"];
        delete responseHeaders["transfer-encoding"];
        delete responseHeaders["access-control-allow-origin"];
        delete responseHeaders["access-control-allow-methods"];
        delete responseHeaders["access-control-allow-headers"];
        delete responseHeaders["access-control-expose-headers"];
        delete responseHeaders["access-control-allow-credentials"];

        responseHeaders["Access-Control-Allow-Origin"] = "*";
        responseHeaders["Access-Control-Allow-Methods"] = ALLOW_METHODS;
        responseHeaders["Access-Control-Allow-Headers"] = "*";
        responseHeaders["Access-Control-Expose-Headers"] = EXPOSE_HEADERS;

        if (setCookies?.length) {
          responseHeaders["X-Proxy-Set-Cookie"] = JSON.stringify(setCookies);
        }
        if (upstreamContentLengthRaw !== undefined) {
          responseHeaders["X-Proxy-Content-Length"] = Array.isArray(
            upstreamContentLengthRaw,
          )
            ? upstreamContentLengthRaw[0]
            : String(upstreamContentLengthRaw);
        }
        if (truncated) {
          responseHeaders["X-Proxy-Truncated"] = "1";
          delete responseHeaders["content-encoding"];
          responseHeaders["content-length"] = String(buffer.length);
        } else if (!noBody) {
          responseHeaders["content-length"] = String(buffer.length);
        }

        if (!res.headersSent) {
          res.writeHead(statusCode, responseHeaders);
        }
        if (noBody) {
          res.end();
        } else {
          res.end(buffer);
        }
      };

      const abortAndTruncate = () => {
        upstreamReq._imwAbortedByLimit = true;
        finish(true);
        proxyRes.destroy();
        upstreamReq.destroy();
      };

      if (
        byteLimit === 0 &&
        upstreamContentLength !== null &&
        upstreamContentLength > 0
      ) {
        abortAndTruncate();
        return;
      }

      proxyRes.on("data", (chunk) => {
        if (finished) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (byteLimit !== null) {
          if (received + buf.length > byteLimit) {
            const remain = byteLimit - received;
            if (remain > 0) {
              chunks.push(buf.subarray(0, remain));
              received += remain;
            }
            abortAndTruncate();
            return;
          }
          chunks.push(buf);
          received += buf.length;
          if (
            received === byteLimit &&
            upstreamContentLength !== null &&
            upstreamContentLength > byteLimit
          ) {
            abortAndTruncate();
            return;
          }
          return;
        }
        chunks.push(buf);
        received += buf.length;
      });

      proxyRes.on("end", () => finish(false));
      proxyRes.on("error", (err) => {
        if (finished || upstreamReq._imwAbortedByLimit) return;
        finished = true;
        console.log("PROXY RES ERROR:", err.message);
        sendProxyError(err.message);
      });
      proxyRes.on("aborted", () => {
        if (finished || upstreamReq._imwAbortedByLimit) return;
        finished = true;
        sendProxyError("upstream aborted");
      });
    };

    // 发一次上游请求；超时与错误都直接回给调用方。
    const fire = (reqHeaders, onResponse) => {
      const upstreamReq = (
        parsedUrl.protocol === "https:" ? https_1.default : http_1.default
      ).request(parsedUrl, { method, headers: reqHeaders }, (proxyRes) =>
        onResponse(proxyRes, upstreamReq),
      );
      // 上游不响应时不要挂着：网关有超时，挂住只会让调用方等满。
      upstreamReq.setTimeout(UPSTREAM_TIMEOUT_MS, () => {
        upstreamReq.destroy(
          new Error(`upstream timeout after ${UPSTREAM_TIMEOUT_MS}ms`),
        );
      });
      upstreamReq.on("error", (err) => {
        if (upstreamReq._imwAbortedByLimit) return;
        console.log("PROXY ERROR:", err.message);
        sendProxyError(err.message);
      });
      if (method === "POST") upstreamReq.write(rawBody);
      upstreamReq.end();
      return upstreamReq;
    };

    fire(forwardHeaders, (proxyRes, upstreamReq) => {
      // B 站按 UA 分流：浏览器 UA 的请求必须带有效 buvid / cookie，否则判爬虫直接 412
      // （实测 x/web-interface/view：curl UA 200、Chrome UA 412，补齐 Sec-Fetch-* 也没用）。
      // 但搜索接口反过来——curl UA 会拿到 v_voucher。所以不统一改 UA，只在真的吃到
      // 412 时用 API 客户端 UA 重放一次：未受影响（含带 cookie）的请求保持浏览器 UA，
      // 也不会出现「登录前后 UA 跳变」的问题。
      if (proxyRes.statusCode === 412 && isBili && method === "GET") {
        proxyRes.resume();
        proxyRes.on("end", () => {
          console.log("BILIBILI 412 -> retry with curl UA");
          const retryHeaders = { ...forwardHeaders };
          delete retryHeaders["user-agent"];
          retryHeaders["User-Agent"] = "curl/8.14.1";
          fire(retryHeaders, handleResponse);
        });
        return;
      }
      handleResponse(proxyRes, upstreamReq);
    });
  } catch (err) {
    console.log("FATAL ERROR:", err);
    if (res.headersSent) return;
    setCors(res);
    res.writeHead(500);
    res.end("Internal error");
  }
}

exports.requestHandler = requestHandler;
exports.DEFAULT_RANGE_FALLBACK_MAX_BYTES = DEFAULT_RANGE_FALLBACK_MAX_BYTES;
exports.MAX_ALLOWED_MAX_BYTES = MAX_ALLOWED_MAX_BYTES;
exports.ALLOW_METHODS = ALLOW_METHODS;
exports.EXPOSE_HEADERS = EXPOSE_HEADERS;

// ================= server =================
if (require.main === module) {
  const server = http_1.default.createServer(requestHandler);
  const PORT = Number(process.env.PORT) || 9000;
  server.listen(PORT, () => {
    console.log(`CORS proxy running on http://localhost:${PORT}`);
  });
}
