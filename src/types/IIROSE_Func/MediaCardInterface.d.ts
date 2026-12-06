interface MediaData {
  type: "music" | "video";
  name: string;
  singer: string;
  cover: string;
  /**
   * 聊天卡片专用封面（如直链 ≤ 10 KiB WebP DataURL）：
   * 仅由 `Media.mediaCard` 优先读取，绝不传入 `Media.mediaEvent`、房间歌单或「最近点播」。
   */
  cardCover?: string;
  link: string;
  url: string;
  duration: number;
  bitRate: number | string;
  color: string;
  lyrics?: string;
  origin?:
    | "netease"
    | "bilibili"
    | "bilibililive"
    | "video"
    | "netEaseMV"
    | "null"
    | "undefined"
    | "qqmusic"
    | null;
}
