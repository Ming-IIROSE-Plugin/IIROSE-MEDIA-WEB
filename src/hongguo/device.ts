/**
 * 红果匿名设备档案：注册请求体、请求头、响应解析与本地存档。
 *
 * 移植自 openhongguo 的 `internal/protocol/register.go` 与 `sdk/client.go`
 * （`loadOrRegister`）。字段顺序、数值与 JSON 形态都按参考实现固定：注册体是
 * gzip 后的 `ss_app_log` 明文，再套 tt-data 信封；顺序变了不影响解密，但冻结向量
 * 与参考实现逐字节对齐，便于日后排查。
 *
 * 出网：浏览器只能经项目的 CORS 代理访问红果接口。代理按文本读请求体，
 * 二进制信封会被改写，因此信封按 base64 交给代理（`bodyEncoding=base64`，
 * 见 `cloud/cors-anywhere/app.js`），代理解回二进制再发上游。
 * 代理未升级时服务端只会回 `device_id=0`，本模块按「设备被拒」处理：重置一次、
 * 再注册一次，仍失败就抛出明确错误。
 */
import { SendFetch } from "../Api";
import { readJson, removeKey, writeJson } from "../storage/localStore";
import type { Bytes } from "./sign/prim";
import {
  base64Encode,
  hexEncode,
  hexUpper,
  md5,
  randomBytes,
} from "./sign/prim";
import { gzipDeflate, ttEncrypt, type Deflate } from "./ttData";

export const HONGGUO_API_HOST = "api5-normal-sinfonlinea.fqnovel.com";
export const HONGGUO_REGISTER_HOST = "log5-applog-lq.fqnovel.com";
export const HONGGUO_PACKAGE = "com.phoenix.read";
export const HONGGUO_AID = "8662";
export const HONGGUO_APP_NAME = "novelread";
export const HONGGUO_VERSION_CODE = "73932";
export const HONGGUO_VERSION_NAME = "7.3.9.32";
export const HONGGUO_REGISTER_PATH = "/service/2/device_register/";
export const HONGGUO_DEVICE_KEY = "imwHongguoDevice";

/** 匿名设备出示的手机；注册体、每次请求的查询串与 User-Agent 都用它。 */
export interface HongguoDeviceModel {
  brand: string;
  model: string;
  osVersion: string;
  osApi: number;
  build: string;
  resolution: string;
  dpi: number;
  channel: string;
}

/** 与 openhongguo 的 `model.DefaultDevice` 相同（Xiaomi 14 / Android 14 / 小米商店渠道）。 */
export const HONGGUO_DEFAULT_DEVICE: HongguoDeviceModel = {
  brand: "Xiaomi",
  model: "23127PN0CC",
  osVersion: "14",
  osApi: 34,
  build: "UKQ1.230804.001",
  resolution: "1200*2670",
  dpi: 460,
  channel: "xiaomi_8662_64",
};

/** 本地生成的安装标识 + 服务端分配的 device_id / install_id 与游客 cookie。 */
export interface HongguoDevice {
  cdid: string;
  openudid: string;
  clientudid: string;
  oaid: string;
  reqId: string;
  createdAt: number;
  device: HongguoDeviceModel;
  deviceId: string;
  installId: string;
  ttreq: string;
  storeRegion: string;
  storeRegionSrc: string;
}

/** 注册前只有本地随机标识。 */
export type HongguoIdentity = Pick<
  HongguoDevice,
  "cdid" | "openudid" | "clientudid" | "oaid" | "reqId"
>;

function uuidFrom(bytes: Bytes, at: number): string {
  const id = new Uint8Array(bytes.slice(at, at + 16));
  // 与参考实现的 `uuid()` 相同：第 7 字节高半字节固定 4，第 9 字节高两位固定 10
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  const hex = hexEncode(id);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** 用 72 个随机字节生成五个安装标识（与参考实现的取值顺序一致）。 */
export function newIdentity(
  random: (count: number) => Bytes = randomBytes,
): HongguoIdentity {
  const raw = random(72);
  return {
    cdid: uuidFrom(raw, 0),
    openudid: hexEncode(raw.slice(16, 24)),
    clientudid: uuidFrom(raw, 24),
    oaid: uuidFrom(raw, 40),
    reqId: uuidFrom(raw, 56),
  };
}

/** 参考实现的 header JSON：键序固定（`bootstrapHeaderOrder`），oaid 内部按字母序。 */
export function bootstrapPlaintext(
  identity: HongguoIdentity,
  device: HongguoDeviceModel,
  createdAt: number,
): string {
  const oaid = `{"hw_id_version_code":"0","id":"${identity.oaid}","is_track_limited":"false","query_times":"1","req_id":"${identity.oaid}","take_ms":"6","time":"${createdAt - 200}"}`;
  const header =
    `{"display_name":"红果免费短剧","update_version_code":73932,"manifest_version_code":73932,` +
    `"app_version_minor":"${HONGGUO_VERSION_NAME}","aid":8662,"channel":"${device.channel}",` +
    `"package":"${HONGGUO_PACKAGE}","app_version":"${HONGGUO_VERSION_NAME}","version_code":73932,` +
    `"os":"Android","os_version":"${device.osVersion}","os_api":${device.osApi},` +
    `"device_model":"${device.model}","device_brand":"${device.brand}","device_manufacturer":"${device.brand}",` +
    `"cpu_abi":"arm64-v8a","language":"zh","timezone":8,"access":"wifi","region":"CN",` +
    `"tz_name":"Asia/Shanghai","tz_offset":28800,"cdid":"${identity.cdid}","openudid":"${identity.openudid}",` +
    `"clientudid":"${identity.clientudid}","ipv6_list":[],"sim_serial_number":[],"oaid":${oaid},` +
    `"oaid_may_support":true,"req_id":"${identity.reqId}","device_platform":"android",` +
    `"guest_mode":0,"is_system_app":0,"sdk_flavor":"china","device_id":"0","install_id":"0"}`;
  return `{"magic_tag":"ss_app_log","header":${header},"_gen_time":${createdAt}}`;
}

/** 注册请求体：明文 → gzip → tt-data 信封。 */
export async function buildRegisterBody(
  identity: HongguoIdentity,
  device: HongguoDeviceModel,
  createdAt: number,
  deflate: Deflate = gzipDeflate,
): Promise<Bytes> {
  const plain = new TextEncoder().encode(
    bootstrapPlaintext(identity, device, createdAt),
  );
  const gz = await deflate(plain);
  return ttEncrypt(gz);
}

/** 注册请求的完整形状（不含网络调用），测试与排查用。 */
export interface RegisterRequest {
  url: string;
  headers: Record<string, string>;
  /** 交给代理的请求体：信封的 base64。 */
  body: string;
  /** 信封的 MD5，就是 X-SS-STUB 的值。 */
  md5Upper: string;
}

export function registerRequest(
  identity: HongguoIdentity,
  device: HongguoDeviceModel,
  envelope: Bytes,
): RegisterRequest {
  const target = `https://${HONGGUO_REGISTER_HOST}${HONGGUO_REGISTER_PATH}?req_id=${encodeURIComponent(identity.reqId)}&tt_data=a`;
  const proxy = `${SendFetch.cors}${encodeURIComponent(target)}&bodyEncoding=base64`;
  return {
    url: proxy,
    headers: {
      "User-Agent": hongguoUserAgent(device),
      "Content-Type": "application/octet-stream;tt-data=a",
      "log-encode-type": "gzip",
      "sdk-version": "2",
      "passport-sdk-version": "5051452",
      "x-vc-bdturing-sdk-version": "4.0.3.cn",
      "x-ss-dp": HONGGUO_AID,
      "X-SS-STUB": md5Upper(envelope),
    },
    body: base64Encode(envelope),
    md5Upper: md5Upper(envelope),
  };
}

/** 与 `protocol.UserAgent` / `PlaybackUserAgent` 相同的 Cronet UA。 */
function cronetAgent(versionCode: string, device: HongguoDeviceModel): string {
  return `${HONGGUO_PACKAGE}/${versionCode} (Linux; U; Android ${device.osVersion}; zh_CN; ${device.model}; Build/${device.build}; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)`;
}

export function hongguoUserAgent(
  device: HongguoDeviceModel = HONGGUO_DEFAULT_DEVICE,
): string {
  return cronetAgent(HONGGUO_VERSION_CODE, device);
}

/** 播放取链用 7.3.9.32 的版本号（参考实现的 `PlaybackVersionCode` 同值）。 */
export function hongguoPlaybackUserAgent(
  device: HongguoDeviceModel = HONGGUO_DEFAULT_DEVICE,
): string {
  return cronetAgent(HONGGUO_VERSION_CODE, device);
}

/** 游客 cookie；服务端用它把匿名设备与 ticket 绑在一起。 */
export function guestCookie(device: HongguoDevice): string {
  return (
    "passport_csrf_token=; passport_csrf_token_default=;" +
    ` store-region=${device.storeRegion}; store-region-src=${device.storeRegionSrc};` +
    ` install_id=${device.installId}; ttreq=${device.ttreq}`
  );
}

function md5Upper(bytes: Bytes): string {
  return hexUpper(md5(bytes));
}

/** 注册响应里用得上的部分；`device_id=0` 说明服务端拒绝了这次注册。 */
export interface RegisterResult {
  deviceId: string;
  installId: string;
  newUser: number;
}

function flexString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/** 解析注册响应；缺 id 或为 0 一律按「设备被拒」返回 null。 */
export function parseRegisterResult(text: string): RegisterResult | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const row = body as Record<string, unknown>;
  const deviceId = flexString(row.device_id_str) || flexString(row.device_id);
  const installId =
    flexString(row.install_id_str) || flexString(row.install_id);
  if (!deviceId || deviceId === "0" || !installId || installId === "0") {
    return null;
  }
  return {
    deviceId,
    installId,
    newUser: typeof row.new_user === "number" ? row.new_user : 0,
  };
}

/** 从代理暴露的 `X-Proxy-Set-Cookie`（JSON 数组）里取游客 cookie。 */
export function parseGuestCookies(headerValue: string | null): {
  ttreq: string;
  storeRegion: string;
  storeRegionSrc: string;
} {
  const out = { ttreq: "", storeRegion: "", storeRegionSrc: "" };
  if (!headerValue) return out;
  let list: unknown;
  try {
    list = JSON.parse(headerValue);
  } catch {
    return out;
  }
  if (!Array.isArray(list)) return out;
  for (const entry of list) {
    if (typeof entry !== "string") continue;
    const pair = entry.split(";")[0] ?? "";
    const at = pair.indexOf("=");
    if (at <= 0) continue;
    const name = pair.slice(0, at).trim().toLowerCase();
    const value = pair.slice(at + 1).trim();
    if (!value) continue;
    if (name === "ttreq") out.ttreq = value;
    else if (name === "store-region") out.storeRegion = value;
    else if (name === "store-region-src") out.storeRegionSrc = value;
  }
  return out;
}

/** 存档里的设备能否直接用：两个 id 都在且不为 0。 */
export function deviceReady(device: HongguoDevice | null): boolean {
  return (
    !!device &&
    device.deviceId !== "" &&
    device.deviceId !== "0" &&
    device.installId !== "" &&
    device.installId !== "0"
  );
}

export function loadHongguoDevice(): HongguoDevice | null {
  const stored = readJson<HongguoDevice | null>(HONGGUO_DEVICE_KEY, null);
  if (!stored || typeof stored !== "object") return null;
  if (!stored.device) return { ...stored, device: HONGGUO_DEFAULT_DEVICE };
  return stored;
}

export function saveHongguoDevice(device: HongguoDevice): void {
  writeJson(HONGGUO_DEVICE_KEY, device);
}

/** 丢掉当前设备（下一次 `ensureHongguoDevice` 会注册新的）。 */
export function resetHongguoDevice(): void {
  removeKey(HONGGUO_DEVICE_KEY);
}

/** 供测试与排查注入的依赖；生产调用不传。 */
export interface DeviceDeps {
  now?: () => number;
  random?: (count: number) => Bytes;
  deflate?: Deflate;
  /** 发注册请求：返回响应文本与 `X-Proxy-Set-Cookie`。 */
  post?: (
    url: string,
    body: string,
    headers: Record<string, string>,
  ) => Promise<{ text: string; setCookie: string | null }>;
}

const defaultPost: NonNullable<DeviceDeps["post"]> = async (
  url,
  body,
  headers,
) => {
  const response = await SendFetch.sendPost(
    url,
    body,
    new Headers(headers),
    false,
  );
  if (!response || !response.ok) {
    return { text: "", setCookie: null };
  }
  return {
    text: await response.text(),
    setCookie: response.headers.get("X-Proxy-Set-Cookie"),
  };
};

/**
 * 注册一台新的匿名设备。服务端拒绝（回 `device_id=0`）时返回 null，
 * 由调用方决定是否换一份身份重试。
 */
export async function registerHongguoDevice(
  existing: HongguoDevice | null,
  deps: DeviceDeps = {},
): Promise<HongguoDevice | null> {
  const now = deps.now ?? (() => Date.now());
  const random = deps.random ?? randomBytes;
  const deflate = deps.deflate ?? gzipDeflate;
  const post = deps.post ?? defaultPost;
  const createdAt = now();

  const identity: HongguoIdentity = existing
    ? {
        cdid: existing.cdid,
        openudid: existing.openudid,
        clientudid: existing.clientudid,
        oaid: existing.oaid,
        reqId: existing.reqId,
      }
    : newIdentity(random);
  const device = existing?.device ?? HONGGUO_DEFAULT_DEVICE;

  const envelope = await buildRegisterBody(
    identity,
    device,
    createdAt,
    deflate,
  );
  const request = registerRequest(identity, device, envelope);
  const response = await post(request.url, request.body, request.headers);
  const result = parseRegisterResult(response.text);
  if (!result) return null;

  const cookies = parseGuestCookies(response.setCookie);
  return {
    ...identity,
    createdAt,
    device,
    deviceId: result.deviceId,
    installId: result.installId,
    ttreq: cookies.ttreq,
    storeRegion: cookies.storeRegion || existing?.storeRegion || "",
    storeRegionSrc: cookies.storeRegionSrc || existing?.storeRegionSrc || "",
  };
}

const REGISTER_REJECTED =
  "红果设备注册被拒（未取得 device_id）：确认 CORS 代理已支持二进制请求体（bodyEncoding=base64），或稍后重试";

/**
 * 取得可用设备：有存档直接用；没有就注册。注册被拒时换一份新身份再试一次，
 * 仍失败抛出 `REGISTER_REJECTED`。
 *
 * 并发调用不合并：两条搜索并行时可能各自注册一台设备，后写入者胜出，
 * 两台都可用（匿名设备没有「只能有一台」的约束），代价只是多一次注册请求。
 */
export async function ensureHongguoDevice(
  deps: DeviceDeps = {},
): Promise<HongguoDevice> {
  const stored = loadHongguoDevice();
  if (deviceReady(stored)) return stored as HongguoDevice;

  const first = await registerHongguoDevice(stored, deps);
  if (first) {
    saveHongguoDevice(first);
    return first;
  }
  // 设备被拒：重置一次（丢掉旧标识，换一份新的）再注册
  resetHongguoDevice();
  const retry = await registerHongguoDevice(null, deps);
  if (retry) {
    saveHongguoDevice(retry);
    return retry;
  }
  throw new Error(REGISTER_REJECTED);
}
