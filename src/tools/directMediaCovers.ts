/**
 * 直链三态默认封面与配套卡片颜色（Entry 5 定稿：第三轮 04 流光）。
 *
 * - 封面托管在宿站图床 r.iirose.com（512×512 JPEG），只用稳定的 https:// 地址：
 *   `&1` 播放报文对封面做 `substring(4)`、宿站再补回 `http` 前缀，data:/blob: 会破图。
 * - 卡片颜色是 6 位十六进制、不带 `#`：宿站自己解析它来给卡片上色（房间聊天里是
 *   `rgba(R,G,B,.3)` 底色加 `.5` 边框），带 `#` 会解析失败。卡片文字被强制为白色，
 *   所以只能用取自封面暗部的深色。
 * - 封面和颜色是同一套美术的两个属性，按同一个 kind 取值；地址只写成常量，运行时不拼接、不探测。
 */
export type DirectMediaCoverKind = "video" | "audio" | "live";

export const DIRECT_MEDIA_DEFAULT_COVERS = {
  video: "https://r.iirose.com/i/26/12/2/14/0421-7C.jpg",
  audio: "https://r.iirose.com/i/26/12/2/14/0423-E0.jpg",
  live: "https://r.iirose.com/i/26/12/2/14/0424-GS.jpg",
} as const satisfies Record<DirectMediaCoverKind, string>;

export const DIRECT_MEDIA_CARD_COLORS = {
  video: "140A10",
  audio: "110B18",
  live: "17080C",
} as const satisfies Record<DirectMediaCoverKind, string>;

export interface DirectMediaCoverKindInput {
  /** 探测得到的媒体形态；缺省按 `music` */
  type?: "music" | "video";
  /** 直播 HLS 或无限音频流；缺省按 `false` */
  isLive?: boolean;
}

/** `isLive` 优先于 `type`：直播选 live；否则 video 选 video，其余（music 或缺省）选 audio */
export function resolveDirectMediaCoverKind({
  type,
  isLive,
}: DirectMediaCoverKindInput): DirectMediaCoverKind {
  if (isLive === true) return "live";
  return type === "video" ? "video" : "audio";
}

/** 三态默认封面：直链组装的缺省值，也是 Entry 7 提取失败时的兜底出口 */
export function resolveDefaultDirectMediaCover(
  input: DirectMediaCoverKindInput,
): string {
  return DIRECT_MEDIA_DEFAULT_COVERS[resolveDirectMediaCoverKind(input)];
}
