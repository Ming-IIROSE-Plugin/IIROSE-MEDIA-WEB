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
// 改动记录（2026-12-03 · Epic 13.8）：跟随跳转和内网拦截都在代理这一处做。
// - GET / HEAD 自己跟随 301/302/303/307/308，最多 5 跳，返回最终那一跳（X-Proxy-Content-Length、
//   maxBytes 截断、X-Proxy-Set-Cookie 都按它）；第 6 次跳转、成环（由跳数兜住）、Location 不是
//   http(s) 或解析不了时回 502，不把 Location 交给浏览器。POST 不跟随，3xx 照旧交回。
// - 新增 X-Final-Url 头（Expose-Headers 只多这一项）：最终那一跳的地址，没有跳转时就是请求地址。
// - 跳到另一个源（协议、主机、端口任一不同）起不再带 Cookie 和 Authorization，跳回原来的源也不带。
// - 只连公网：任何方法的起点和每一跳都查实际要连的地址（IP 字面量直接查，域名查连接用的那次解析），
//   命中 matrix §4.3 的范围回 403、不连接；查不了也当拦截。部署的函数没有放行内网的开关，
//   放行本机上游只能由测试代码经 createRequestHandler 注入。
// - 从发出第一跳到收到最终那一跳的响应头合计 20 秒（412 换 UA 重放也算在内），到点回 504；
//   响应体仍按每跳 20 秒无数据超时。
//
// 改动记录（2026-12-07 · Epic 14.1）：三道闸门与断连清理（2026-12-07 审查发现的三个线上风险）。
// - 默认字节上限：无 maxBytes 的常规响应也按 DEFAULT_BODY_MAX_BYTES（4 MiB）封顶——平台流量全是
//   小 JSON，公网无鉴权的函数 URL 不能让人用大响应把共享 SCF 实例 OOM；截断复用现有
//   X-Proxy-Truncated 并立即断开上游。
// - 总时限贯穿到响应完成：最终那一跳不再触发 settle（旧实现响应头一到闹钟就停，慢滴响应
//   体每 15 秒 1 字节可无限续命）；finish()（正常结束与截断）与各错误终态（settle 里）才清闹钟。
// - res 挂 error/close 监听：客户端断开即作废上游（retire），不再继续拉、不往死连接写；未处理的
//   res error 事件会杀掉进程。proxyRes 的 error/aborted 守卫补 _imwRetired 检查防噪声。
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
const dns_1 = require("dns");
const net_1 = require("net");

const UPSTREAM_TIMEOUT_MS = 20000;
// 从发出第一跳到响应体完成（finish 才清这个闹钟），合计不超过这么久
const HEADERS_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BLOCKED_ERROR_CODE = "ERR_PROXY_BLOCKED";
const DEFAULT_RANGE_FALLBACK_MAX_BYTES = 64 * 1024;
const MAX_ALLOWED_MAX_BYTES = 4 * 1024 * 1024;
// 无 maxBytes 的常规响应也封顶：独立常量与显式上限区分语义（值同为 4 MiB）
const DEFAULT_BODY_MAX_BYTES = 4 * 1024 * 1024;
const ALLOW_METHODS = "GET, HEAD, POST, OPTIONS";
const EXPOSE_HEADERS =
  "X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated, X-Final-Url";

// ================= 只连公网 =================
// 范围见 direct-link-metadata-matrix.md §4.3：IANA 特殊用途地址登记表里 Globally Reachable
// 不是 True 的条目，另加组播、已废弃的 IPv4 兼容地址与按内嵌 IPv4 判断的 NAT64。
function addRanges(list, family, ranges) {
  for (const range of ranges) {
    const [address, prefix] = range.split("/");
    list.addSubnet(address, Number(prefix), family);
  }
}

const blocked = new net_1.BlockList();
const globalExceptions = new net_1.BlockList();
addRanges(blocked, "ipv4", [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16", // 含腾讯云元数据 169.254.0.23（metadata.tencentyun.com）
  "172.16.0.0/12",
  "192.0.0.0/24", // 192.0.0.9、192.0.0.10 登记为 True，见 globalExceptions
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4", // 组播
  "240.0.0.0/4",
  "255.255.255.255/32",
]);
// ::/96（含 ::/128、::1/128）和 ::ffff:0:0/96 不放这里，由 isBlockedAddress 先判；
// NAT64 64:ff9b::/96 按内嵌 IPv4 判。::ffff:0:0/96 也不能放进 BlockList：
// Node 会把每个 IPv4 地址当成映射地址拿来比，全部命中。
addRanges(blocked, "ipv6", [
  "64:ff9b:1::/48",
  "100::/64",
  "100:0:0:1::/64",
  "2001::/23", // 其中登记为 True 的子块见 globalExceptions
  "2001::/32", // Teredo
  "2001:2::/48",
  "2001:10::/28",
  "2001:db8::/32",
  "2002::/16", // 6to4
  "3fff::/20",
  "5f00::/16",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8", // 组播
]);
addRanges(globalExceptions, "ipv4", ["192.0.0.9/32", "192.0.0.10/32"]);
addRanges(globalExceptions, "ipv6", [
  "2001:1::1/128",
  "2001:1::2/128",
  "2001:1::3/128",
  "2001:3::/32",
  "2001:4:112::/48",
  "2001:20::/28",
  "2001:30::/28",
]);

// 把 net.isIPv6 认可的写法展开成 8 个 16 位组；带 zone（如 %eth0）或展不开的返回 null。
function expandIPv6(ip) {
  if (ip.includes("%")) return null;
  let text = ip;
  const embedded = [];
  const lastColon = text.lastIndexOf(":");
  const lastPart = text.slice(lastColon + 1);
  if (lastPart.includes(".")) {
    const octets = lastPart.split(".").map(Number);
    embedded.push(octets[0] * 256 + octets[1], octets[2] * 256 + octets[3]);
    text = text.slice(0, lastColon + 1);
    if (!text.endsWith("::")) text = text.slice(0, -1);
  }
  const toGroups = (part) =>
    part ? part.split(":").map((group) => parseInt(group, 16)) : [];
  const halves = text.split("::");
  const head = toGroups(halves[0]);
  const tail = halves.length > 1 ? toGroups(halves[1]) : [];
  const gap = 8 - head.length - tail.length - embedded.length;
  if (halves.length > 2 || gap < 0 || (halves.length === 1 && gap !== 0)) {
    return null;
  }
  const groups = [...head, ...new Array(gap).fill(0), ...tail, ...embedded];
  return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

function isBlockedIPv4(ip) {
  return blocked.check(ip, "ipv4") && !globalExceptions.check(ip, "ipv4");
}

// 这个地址不能连就返回 true；不是合法 IP 或检查抛错也返回 true（fail closed）。
function isBlockedAddress(ip) {
  try {
    if (typeof ip !== "string") return true;
    const family = net_1.isIP(ip);
    if (family === 4) return isBlockedIPv4(ip);
    if (family !== 6) return true;
    const groups = expandIPv6(ip);
    if (!groups) return true;
    // ::/96（已废弃的 IPv4 兼容）和 ::ffff:0:0/96（IPv4 映射）先判、直接拦：不看内嵌地址，也不看例外
    if (
      groups.slice(0, 5).every((g) => g === 0) &&
      (groups[5] === 0 || groups[5] === 0xffff)
    ) {
      return true;
    }
    // NAT64 64:ff9b::/96：取末 32 位，按 IPv4 再判一次
    if (
      groups[0] === 0x64 &&
      groups[1] === 0xff9b &&
      groups.slice(2, 6).every((g) => g === 0)
    ) {
      return isBlockedIPv4(
        `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`,
      );
    }
    const canonical = groups.map((g) => g.toString(16)).join(":");
    return (
      blocked.check(canonical, "ipv6") &&
      !globalExceptions.check(canonical, "ipv6")
    );
  } catch {
    return true;
  }
}

// ================= CORS =================
function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", ALLOW_METHODS);
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Expose-Headers", EXPOSE_HEADERS);
}

// ================= body parser =================
/** 导出仅供单测：close-reject 守卫的判别性用例需要直接驱动（2026-12-07 审查第 3 条） */
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
    req.on("error", reject);
    // 客户端在 body 上传中途断开表现为 close（而非 error）：也走 reject 收口，
    // 正常完成后 reject 是 no-op（14.1 审查 deferred 项，2026-12-07 修复）
    req.on("close", () => reject(new Error("client disconnected mid-body")));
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

// 412 重放前先排空上游；提前断开也照走（412 已经拿到）。
function afterDrain(proxyRes, next) {
  proxyRes.once("close", next);
  proxyRes.resume();
}

// ================= main =================
// options 只给测试注入（lookup、allowAddress、headersTimeoutMs）：部署的函数用默认值，
// 没有放行内网的开关（环境变量、请求参数都没有）。
function createRequestHandler(options = {}) {
  const resolveHost =
    typeof options.lookup === "function" ? options.lookup : dns_1.lookup;
  const allowAddress =
    typeof options.allowAddress === "function"
      ? options.allowAddress
      : () => false;
  const headersTimeoutMs =
    Number.isFinite(options.headersTimeoutMs) && options.headersTimeoutMs > 0
      ? options.headersTimeoutMs
      : HEADERS_TIMEOUT_MS;

  const isForbidden = (ip) => {
    try {
      return !allowAddress(ip) && isBlockedAddress(ip);
    } catch {
      return true;
    }
  };

  // 域名交给 http(s).request 的 lookup：连接用的那次解析里任一地址在范围内就整条拒掉，哪个都不连。
  // Node 20+ 默认 autoSelectFamily 会带 all: true 调它，两种回调形态都要支持。
  const guardedLookup = (host, opts, cb) => {
    const lookupOptions = opts !== null && typeof opts === "object" ? opts : {};
    try {
      resolveHost(host, { ...lookupOptions, all: true }, (err, list) => {
        if (err) return cb(err);
        if (
          !Array.isArray(list) ||
          !list.length ||
          list.some((entry) => isForbidden(entry && entry.address))
        ) {
          return cb(
            Object.assign(new Error(`blocked ${host}`), {
              code: BLOCKED_ERROR_CODE,
            }),
          );
        }
        if (lookupOptions.all) cb(null, list);
        else cb(null, list[0].address, list[0].family);
      });
    } catch (err) {
      process.nextTick(cb, err);
    }
  };

  const policy = { isForbidden, guardedLookup, headersTimeoutMs };
  return (req, res) => handleRequest(req, res, policy);
}

async function handleRequest(req, res, policy) {
  const { isForbidden, guardedLookup, headersTimeoutMs } = policy;
  try {
    const method = (req.method || "GET").toUpperCase();
    const headers = req.headers || {};

    // 客户端连接出错（含向已断开的连接写数据）：未处理的 error 事件会杀掉进程，先挂空监听。
    res.on("error", () => {});
    // 客户端在响应写完前断开时作废上游。作废钩子在链路建好后才赋值：POST 读 body 的 await
    // 期间断开时还没有上游可作废，discardUpstream 仍为 null、此处不做任何事——该断开由
    // parseBody 的 close-reject 收口（error 路径先到时为 no-op），外层 catch 兜底。
    let discardUpstream = null;
    res.on("close", () => {
      if (res.writableEnded || !discardUpstream) return;
      discardUpstream();
    });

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
    // Host 每一跳按要连的地址重算（见 sendHop）
    if (rawBody) {
      console.log("\n--- RAW BODY ---");
      console.log(rawBody);
    }

    const sendError = (status, message) => {
      if (res.headersSent) return;
      setCors(res);
      res.writeHead(status);
      res.end(message);
    };
    const sendProxyError = (message) =>
      sendError(504, "Proxy error: " + message);

    // ================= request =================
    const handleResponse = (proxyRes, upstreamReq, finalUrl) => {
      const statusCode = proxyRes.statusCode || 500;
      const noBody =
        method === "HEAD" || statusCode === 204 || statusCode === 304;
      const upstreamContentLengthRaw = proxyRes.headers["content-length"];
      const upstreamContentLength = parseContentLength(
        upstreamContentLengthRaw,
      );
      // 无 maxBytes 的常规响应也按默认 4 MiB 封顶（比 Range+200 的 64 KiB 宽松）；
      // noBody（HEAD/204/304）不设字节上限、不触发截断。
      const byteLimit = noBody
        ? null
        : requestedMaxBytes !== null
          ? requestedMaxBytes
          : hasRange && statusCode === 200
            ? DEFAULT_RANGE_FALLBACK_MAX_BYTES
            : DEFAULT_BODY_MAX_BYTES;

      const chunks = [];
      let received = 0;
      let finished = false;

      const finish = (truncated) => {
        if (finished) return;
        finished = true;
        // 响应完成（成功或截断）：到头总时限到此为止
        clearTimeout(headersTimer);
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
        // 最终地址只由代理自己写，上游带来的同名头不能留
        delete responseHeaders["x-final-url"];

        responseHeaders["Access-Control-Allow-Origin"] = "*";
        responseHeaders["Access-Control-Allow-Methods"] = ALLOW_METHODS;
        responseHeaders["Access-Control-Allow-Headers"] = "*";
        responseHeaders["Access-Control-Expose-Headers"] = EXPOSE_HEADERS;
        responseHeaders["X-Final-Url"] = finalUrl;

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
        // 已被限额或 retire 主动断开的上游：错误是预期内的，别打噪声、也别再写响应
        if (
          finished ||
          upstreamReq._imwAbortedByLimit ||
          upstreamReq._imwRetired
        )
          return;
        finished = true;
        console.log("PROXY RES ERROR:", err.message);
        // 终态：先 settle 清掉到头闹钟，迟到的触发不再做冗余 fail/retire
        settle();
        sendProxyError(err.message);
      });
      proxyRes.on("aborted", () => {
        if (
          finished ||
          upstreamReq._imwAbortedByLimit ||
          upstreamReq._imwRetired
        )
          return;
        finished = true;
        settle();
        sendProxyError("upstream aborted");
      });
    };

    // ================= 跳转链与到头总时限 =================
    // settled：已经回了错误，或客户端断开后主动作废——都是终态，顺手清掉到头闹钟。
    // 412 重放与跳转不经过它；最终那一跳交给 handleResponse 后闹钟继续走（finish 才清），
    // 慢滴响应体因此不能再靠「响应头一到闹钟就停」无限续命。
    let settled = false;
    let currentReq = null;
    let headersTimer = null;
    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(headersTimer);
      return true;
    };
    const fail = (status, message) => {
      if (settle()) sendError(status, message);
    };
    // 不再关心的上游：之后的错误事件一律忽略
    const retire = (upstreamReq) => {
      upstreamReq._imwRetired = true;
      upstreamReq.destroy();
    };
    const forbid = () => fail(403, "Forbidden: target is not a public address");

    // 客户端在响应写完前断开：作废当前上游（不再继续拉、不往死连接写），之后的跳转/迟到的
    // 响应头都会因 settled 被丢弃。
    discardUpstream = () => {
      settle();
      const pending = currentReq;
      if (pending) retire(pending);
    };

    // 从原地址走一遍整条链；retryOn412 只给第一遍（B 站吃到 412 时换 UA 从原地址重走一次）
    const runChain = (baseHeaders, retryOn412) => {
      let hopUrl = parsedUrl;
      const hopHeaders = { ...baseHeaders };
      let crossedOrigin = false;
      let redirects = 0;

      const sendHop = () => {
        if (settled) return;
        // IP 字面量 Node 不走 lookup：发每一跳前自己先查
        const literal = hopUrl.hostname.replace(/^\[|\]$/g, "");
        if (net_1.isIP(literal) && isForbidden(literal)) {
          console.log("PROXY BLOCKED:", literal);
          forbid();
          return;
        }
        hopHeaders["Host"] = hopUrl.host;
        let upstreamReq;
        try {
          upstreamReq = (
            hopUrl.protocol === "https:" ? https_1.default : http_1.default
          ).request(
            hopUrl,
            { method, headers: hopHeaders, lookup: guardedLookup },
            (proxyRes) => onHopResponse(proxyRes, upstreamReq),
          );
        } catch (err) {
          console.log("FATAL ERROR:", err);
          fail(500, "Internal error");
          return;
        }
        currentReq = upstreamReq;
        // 上游不响应时不要挂着：网关有超时，挂住只会让调用方等满。
        upstreamReq.setTimeout(UPSTREAM_TIMEOUT_MS, () => {
          upstreamReq.destroy(
            new Error(`upstream timeout after ${UPSTREAM_TIMEOUT_MS}ms`),
          );
        });
        upstreamReq.on("error", (err) => {
          if (upstreamReq._imwAbortedByLimit || upstreamReq._imwRetired) return;
          console.log("PROXY ERROR:", err.message);
          if (err.code === BLOCKED_ERROR_CODE) {
            forbid();
            return;
          }
          // 到头之前出错，或最终那一跳读响应体时出错：照旧 504
          settle();
          sendProxyError(err.message);
        });
        if (method === "POST") upstreamReq.write(rawBody);
        upstreamReq.end();
      };

      const onHopResponse = (proxyRes, upstreamReq) => {
        if (settled) {
          proxyRes.resume();
          return;
        }
        const statusCode = proxyRes.statusCode;
        const location = proxyRes.headers.location;
        if (
          (method === "GET" || method === "HEAD") &&
          REDIRECT_STATUSES.has(statusCode) &&
          location
        ) {
          let next = null;
          try {
            // Node 按 latin1 读响应头：没转义的 UTF-8 Location 先还原（纯 ASCII 不受影响）
            next = new url_1.URL(
              Buffer.from(String(location), "latin1").toString("utf8"),
              hopUrl,
            );
          } catch {
            next = null;
          }
          if (
            redirects >= MAX_REDIRECTS ||
            !next ||
            (next.protocol !== "http:" && next.protocol !== "https:")
          ) {
            // 跳不下去：不把 Location 交给浏览器；排空并断开当前上游
            proxyRes.resume();
            retire(upstreamReq);
            fail(
              502,
              redirects >= MAX_REDIRECTS
                ? "Proxy error: too many redirects"
                : "Proxy error: unsupported redirect",
            );
            return;
          }
          redirects += 1;
          if (!crossedOrigin && next.origin !== parsedUrl.origin) {
            // 跳到另一个源起不再带凭据，跳回原来的源也不带
            crossedOrigin = true;
            for (const key of Object.keys(hopHeaders)) {
              const lower = key.toLowerCase();
              if (lower === "cookie" || lower === "authorization") {
                delete hopHeaders[key];
              }
            }
          }
          hopUrl = next;
          // 和浏览器一样拿到响应头就跟：不等 3xx 的响应体，断开这一跳
          proxyRes.resume();
          retire(upstreamReq);
          sendHop();
          return;
        }
        // B 站按 UA 分流：浏览器 UA 的请求必须带有效 buvid / cookie，否则判爬虫直接 412
        // （实测 x/web-interface/view：curl UA 200、Chrome UA 412，补齐 Sec-Fetch-* 也没用）。
        // 但搜索接口反过来——curl UA 会拿到 v_voucher。所以不统一改 UA，只在真的吃到
        // 412 时用 API 客户端 UA 从原地址重走一次：未受影响（含带 cookie）的请求保持浏览器 UA，
        // 也不会出现「登录前后 UA 跳变」的问题。
        if (retryOn412 && statusCode === 412 && isBili && method === "GET") {
          upstreamReq._imwRetired = true;
          afterDrain(proxyRes, () => {
            if (settled) return;
            console.log("BILIBILI 412 -> retry with curl UA");
            const retryHeaders = { ...forwardHeaders };
            delete retryHeaders["user-agent"];
            retryHeaders["User-Agent"] = "curl/8.14.1";
            runChain(retryHeaders, false);
          });
          return;
        }
        // 最终那一跳：交给 handleResponse 全量缓冲后回发。到头总时限贯穿到响应完成
        // （finish 里才清闹钟），慢滴的响应体到点同样回 504。
        handleResponse(proxyRes, upstreamReq, hopUrl.href);
      };

      sendHop();
    };

    // 到头总时限：从第一跳发出到响应完成全程一个窗口（重放、跳转与响应体都算在内）；
    // 回调保持不变——body 阶段 settled 仍为 false，到点照走 fail(504)+retire。
    headersTimer = setTimeout(() => {
      if (settled) return;
      const pending = currentReq;
      fail(
        504,
        `Proxy error: upstream headers timeout after ${headersTimeoutMs}ms`,
      );
      if (pending) retire(pending);
    }, headersTimeoutMs);
    runChain(forwardHeaders, true);
  } catch (err) {
    console.log("FATAL ERROR:", err);
    if (res.headersSent) return;
    setCors(res);
    res.writeHead(500);
    res.end("Internal error");
  }
}

const requestHandler = createRequestHandler();

exports.requestHandler = requestHandler;
exports.createRequestHandler = createRequestHandler;
exports.isBlockedAddress = isBlockedAddress;
exports.parseBody = parseBody;
exports.DEFAULT_RANGE_FALLBACK_MAX_BYTES = DEFAULT_RANGE_FALLBACK_MAX_BYTES;
exports.MAX_ALLOWED_MAX_BYTES = MAX_ALLOWED_MAX_BYTES;
exports.DEFAULT_BODY_MAX_BYTES = DEFAULT_BODY_MAX_BYTES;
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
