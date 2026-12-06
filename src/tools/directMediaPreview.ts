import type { DirectMediaEmbeddedCover } from "./directMediaMetadata";
import type { DirectMediaFormat } from "./UrlExtractor";

/** 聊天卡片 WebP DataURL 长度上限（10 KiB = 10240 字符） */
export const DIRECT_MEDIA_PREVIEW_MAX_CHARS = 10240;

/** 预览图提取独立超时封顶（毫秒）；实际调用还受 8 秒总预算剩余时间裁剪 */
export const DIRECT_MEDIA_PREVIEW_TIMEOUT_MS = 3000;

export const PREVIEW_WEBP_MIME = "image/webp";
export const PREVIEW_WEBP_PREFIX = "data:image/webp;";

/**
 * 正方形裁切压缩阶梯：起点 240px（宿站卡片封面位 121×121 的 2x），逐级降画质、降尺寸至 96px。
 * 原图短边不足档位边长时不放大，按 `(effectiveSize, quality)` 去重。
 */
export const PREVIEW_COMPRESSION_LADDER: ReadonlyArray<
  readonly [size: number, quality: number]
> = [
  [240, 0.72],
  [240, 0.55],
  [200, 0.5],
  [160, 0.5],
  [128, 0.45],
  [96, 0.45],
];

const AUDIO_EMBEDDED_COVER_FORMATS = new Set<DirectMediaFormat>([
  "mp3",
  "m4a",
  "flac",
]);

const VIDEO_FRAME_PREVIEW_FORMATS = new Set<DirectMediaFormat>([
  "mp4",
  "webm",
  "m4v",
  "mov",
  "mkv",
  "m3u8",
]);

const URL_EXT_TO_PREVIEW_FORMAT: Record<string, DirectMediaFormat> = {
  mp3: "mp3",
  m4a: "m4a",
  flac: "flac",
  mp4: "mp4",
  webm: "webm",
  m4v: "m4v",
  mov: "mov",
  mkv: "mkv",
  m3u8: "m3u8",
  flv: "flv",
};

type HostHlsConstructor = NonNullable<Window["Hls"]>;
type HostHlsInstance = InstanceType<HostHlsConstructor>;

export interface AudioCoverPreviewOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  maxChars?: number;
}

export interface VideoFramePreviewOptions {
  format?: DirectMediaFormat;
  isLive?: boolean;
  /** 探测或容器解析出的点播时长（秒），用于计算非 0 秒 seek 目标 */
  duration?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxChars?: number;
}

export interface DirectMediaCardPreviewInput {
  /** 干净的原始/解析后直链地址（不含 `#ext=`） */
  url: string;
  type: "music" | "video";
  format?: DirectMediaFormat;
  isLive?: boolean;
  duration?: number;
  /** 13.4 本来就会读的范围内拿到的音频内嵌封面（MP3 / M4A / FLAC） */
  embeddedCover?: DirectMediaEmbeddedCover;
  /** 本次提取预算（毫秒）；内部仍会封顶于 DIRECT_MEDIA_PREVIEW_TIMEOUT_MS */
  timeoutMs?: number;
  signal?: AbortSignal;
  maxChars?: number;
}

let cachedWebpCanvasSupport: boolean | null = null;

/** 仅供单测重置浏览器 WebP 导出能力缓存 */
export function resetWebpCanvasExportSupportCache(): void {
  cachedWebpCanvasSupport = null;
}

/**
 * 检测当前浏览器画布是否支持导出 `data:image/webp;`（1×1 画布试导一次并缓存）：
 * Safari / iOS Safari 会静默回退为 `data:image/png;`，jsdom 未装 canvas 会抛错或回空串，
 * 均返回 false，跳过后续封面解码与抽帧。
 */
export function supportsWebpCanvasExport(): boolean {
  if (cachedWebpCanvasSupport !== null) {
    return cachedWebpCanvasSupport;
  }
  try {
    if (
      typeof document === "undefined" ||
      typeof document.createElement !== "function"
    ) {
      cachedWebpCanvasSupport = false;
      return false;
    }
    const canvas = document.createElement("canvas");
    if (!canvas || typeof canvas.toDataURL !== "function") {
      cachedWebpCanvasSupport = false;
      return false;
    }
    canvas.width = 1;
    canvas.height = 1;
    const dataUrl = canvas.toDataURL(PREVIEW_WEBP_MIME);
    cachedWebpCanvasSupport =
      typeof dataUrl === "string" && dataUrl.startsWith(PREVIEW_WEBP_PREFIX);
  } catch {
    cachedWebpCanvasSupport = false;
  }
  return cachedWebpCanvasSupport;
}

export function isAudioEmbeddedCoverFormat(
  format: DirectMediaFormat | undefined,
): boolean {
  return format !== undefined && AUDIO_EMBEDDED_COVER_FORMATS.has(format);
}

export function isVideoFramePreviewFormat(
  format: DirectMediaFormat | undefined,
): boolean {
  return format !== undefined && VIDEO_FRAME_PREVIEW_FORMATS.has(format);
}

export function inferPreviewFormat(
  url: string,
  format?: DirectMediaFormat,
): DirectMediaFormat | undefined {
  if (format) return format;
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-z0-9]+)$/i);
    if (match) {
      return URL_EXT_TO_PREVIEW_FORMAT[match[1].toLowerCase()];
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

/**
 * 居中裁成正方形并沿 240→96px WebP 阶梯压缩，取首张 `data:image/webp;` 且长度 `<= maxChars` 的结果。
 * 短边不足档位边长时不放大并按 `(size, quality)` 去重；编码抛错（含跨域画布污染 `SecurityError`）、
 * 导出非 `data:image/webp;` 或末档仍超限时返回 `undefined`。
 */
export function encodeSquareWebpPreview(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxChars: number = DIRECT_MEDIA_PREVIEW_MAX_CHARS,
): string | undefined {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    !Number.isFinite(maxChars) ||
    maxChars <= 0
  ) {
    return undefined;
  }

  const shortSide = Math.floor(Math.min(sourceWidth, sourceHeight));
  if (shortSide < 1) return undefined;

  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return undefined;
  }

  const canvas = document.createElement("canvas");
  if (
    !canvas ||
    typeof canvas.getContext !== "function" ||
    typeof canvas.toDataURL !== "function"
  ) {
    return undefined;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;

  const sx = Math.floor((sourceWidth - shortSide) / 2);
  const sy = Math.floor((sourceHeight - shortSide) / 2);
  const tried = new Set<string>();
  let drawnSize = 0;

  for (const [stepSize, quality] of PREVIEW_COMPRESSION_LADDER) {
    const targetSize = Math.min(stepSize, shortSide);
    const key = `${targetSize}:${quality}`;
    if (tried.has(key)) continue;
    tried.add(key);

    try {
      if (targetSize !== drawnSize) {
        canvas.width = targetSize;
        canvas.height = targetSize;
        ctx.imageSmoothingEnabled = true;
        if ("imageSmoothingQuality" in ctx) {
          ctx.imageSmoothingQuality = "high";
        }
        ctx.drawImage(
          source,
          sx,
          sy,
          shortSide,
          shortSide,
          0,
          0,
          targetSize,
          targetSize,
        );
        drawnSize = targetSize;
      }

      const dataUrl = canvas.toDataURL(PREVIEW_WEBP_MIME, quality);
      if (
        typeof dataUrl !== "string" ||
        !dataUrl.startsWith(PREVIEW_WEBP_PREFIX)
      ) {
        // 浏览器导出非 WebP（如回退为 PNG）时无需再试后续档位
        return undefined;
      }
      if (dataUrl.length <= maxChars) {
        return dataUrl;
      }
    } catch {
      // 画布污染（SecurityError）或绘制失败：立即回退默认封面
      return undefined;
    }
  }

  return undefined;
}

/**
 * 解码音频内嵌封面字节并压成正方形 WebP 预览图。
 * 无论成功、失败、超时或中止，都立即释放 ObjectURL 并清空 Image src。
 */
export function extractAudioCoverPreview(
  cover: DirectMediaEmbeddedCover | undefined,
  options: AudioCoverPreviewOptions = {},
): Promise<string | undefined> {
  if (!cover || !cover.mimeType || cover.data.byteLength === 0) {
    return Promise.resolve(undefined);
  }
  const timeoutMs = Math.min(
    DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
    options.timeoutMs ?? DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
  );
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    options.signal?.aborted
  ) {
    return Promise.resolve(undefined);
  }
  if (
    typeof Blob !== "function" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    typeof Image !== "function"
  ) {
    return Promise.resolve(undefined);
  }

  return new Promise((resolve) => {
    let objectUrl: string | undefined;
    try {
      const blob = new Blob([cover.data as BlobPart], {
        type: cover.mimeType,
      });
      objectUrl = URL.createObjectURL(blob);
    } catch {
      resolve(undefined);
      return;
    }

    const img = new Image();
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      img.onload = null;
      img.onerror = null;
      try {
        img.src = "";
      } catch {
        /* ignore */
      }
      if (objectUrl !== undefined) {
        const urlToRevoke = objectUrl;
        objectUrl = undefined;
        try {
          URL.revokeObjectURL?.(urlToRevoke);
        } catch {
          /* ignore */
        }
      }
    };

    const finish = (result: string | undefined) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => finish(undefined);

    img.onload = () => {
      if (settled) return;
      const preview = encodeSquareWebpPreview(
        img,
        img.naturalWidth || img.width,
        img.naturalHeight || img.height,
        options.maxChars,
      );
      finish(preview);
    };

    img.onerror = () => {
      finish(undefined);
    };

    timer = setTimeout(() => {
      finish(undefined);
    }, timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      img.src = objectUrl;
    } catch {
      finish(undefined);
    }
  });
}

function pickPositiveFiniteDuration(
  probeDuration?: number,
  videoDuration?: number,
): number | undefined {
  if (
    typeof probeDuration === "number" &&
    Number.isFinite(probeDuration) &&
    probeDuration > 0
  ) {
    return probeDuration;
  }
  if (
    typeof videoDuration === "number" &&
    Number.isFinite(videoDuration) &&
    videoDuration > 0
  ) {
    return videoDuration;
  }
  return undefined;
}

/**
 * 计算点播视频避开 0 秒黑帧的 seek 目标（秒）：
 * 直播或无限时长返回 `undefined`（在 `loadeddata` 取首帧）；
 * 点播按 `d = probeDuration || videoDuration` 取 `d <= 0.2 ? d / 2 : Math.min(2, d * 0.1)`。
 */
export function computeVideoSeekTime(
  isLive: boolean,
  probeDuration?: number,
  videoDuration?: number,
): number | undefined {
  if (isLive || videoDuration === Number.POSITIVE_INFINITY) {
    return undefined;
  }
  const d = pickPositiveFiniteDuration(probeDuration, videoDuration);
  if (d === undefined) return undefined;
  let target = d <= 0.2 ? d / 2 : Math.min(2, d * 0.1);
  if (
    typeof videoDuration === "number" &&
    Number.isFinite(videoDuration) &&
    videoDuration > 0 &&
    target >= videoDuration
  ) {
    target =
      videoDuration <= 0.2
        ? videoDuration / 2
        : Math.min(2, videoDuration * 0.1);
  }
  return target > 0 ? target : undefined;
}

/** 按宿站约定懒加载并获取内置 `window.Hls` 构造器；不可用时返回 `undefined` */
function resolveHostHls(): HostHlsConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  if (!window.Hls && typeof window.Init?.hls === "function") {
    const probeInit = window.Probe?.init;
    if (!probeInit?.hls) {
      try {
        window.Init.hls();
      } catch {
        return undefined;
      }
      if (probeInit && typeof window.Hls === "function") {
        probeInit.hls = 1;
      }
    }
  }
  const HlsCtor = window.Hls;
  if (typeof HlsCtor !== "function") return undefined;
  try {
    if (typeof HlsCtor.isSupported === "function" && !HlsCtor.isSupported()) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return HlsCtor;
}

/**
 * 跨域视频与 HLS 本地抽帧（`mp4` / `webm` / `m4v` / `mov` / `mkv` / `m3u8`）：
 * 直连干净原 URL（不走代理、去掉可能的 `#ext=`），`crossOrigin="anonymous"`；
 * 点播 seek 至非 0 秒并等 `seeked` 且 `readyState >= 2`，直播在 `loadeddata` 取首帧；
 * 画面宽高为 0（纯音轨）、加载错误、画布污染或超时均立即按序销毁临时 `Hls` 与 `<video>` 并返回 `undefined`。
 */
export function extractVideoFramePreview(
  url: string,
  options: VideoFramePreviewOptions = {},
): Promise<string | undefined> {
  const format = inferPreviewFormat(url, options.format);
  if (!url || !isVideoFramePreviewFormat(format)) {
    return Promise.resolve(undefined);
  }

  const timeoutMs = Math.min(
    DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
    options.timeoutMs ?? DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
  );
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    options.signal?.aborted
  ) {
    return Promise.resolve(undefined);
  }
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  ) {
    return Promise.resolve(undefined);
  }

  const isHls = format === "m3u8";
  const HlsCtor = isHls ? resolveHostHls() : undefined;
  if (isHls && !HlsCtor) {
    return Promise.resolve(undefined);
  }

  const cleanUrl = url.replace(/#ext=\.[^#]*$/i, "");

  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";

    let hls: HostHlsInstance | undefined;
    const hlsErrorEvent = HlsCtor?.Events?.ERROR ?? "hlsError";
    let onHlsError:
      | ((event: string, data?: { readonly fatal?: boolean }) => void)
      | undefined;

    let settled = false;
    let metadataHandled = false;
    let waitingForSeek = false;
    let seekCompleted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);

      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("error", onError);

      if (hls) {
        const instance = hls;
        hls = undefined;
        if (onHlsError) {
          try {
            instance.off?.(hlsErrorEvent, onHlsError);
          } catch {
            /* ignore */
          }
        }
        try {
          instance.stopLoad?.();
        } catch {
          /* ignore */
        }
        try {
          instance.detachMedia?.();
        } catch {
          /* ignore */
        }
        try {
          instance.destroy();
        } catch {
          /* ignore */
        }
      }

      try {
        video.pause?.();
      } catch {
        /* ignore */
      }
      try {
        video.removeAttribute("src");
      } catch {
        /* ignore */
      }
      try {
        video.load?.();
      } catch {
        /* ignore */
      }
    };

    const finish = (result: string | undefined) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => finish(undefined);

    const tryCapture = () => {
      if (settled) return;
      if (video.readyState < 2) return;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        finish(undefined);
        return;
      }
      const preview = encodeSquareWebpPreview(
        video,
        width,
        height,
        options.maxChars,
      );
      finish(preview);
    };

    const onLoadedMetadata = () => {
      if (settled || metadataHandled) return;
      metadataHandled = true;
      const seekTime = computeVideoSeekTime(
        Boolean(options.isLive),
        options.duration,
        video.duration,
      );
      if (seekTime !== undefined && seekTime > 0) {
        waitingForSeek = true;
        seekCompleted = false;
        try {
          video.currentTime = seekTime;
        } catch {
          waitingForSeek = false;
          tryCapture();
        }
        return;
      }
      // 直播或无有效有限时长：等待 loadeddata（若 readyState 已 >= 2 则直接绘帧）
      tryCapture();
    };

    const onSeeked = () => {
      if (settled || !waitingForSeek) return;
      seekCompleted = true;
      tryCapture();
    };

    const onLoadedData = () => {
      if (settled) return;
      if (!metadataHandled) {
        onLoadedMetadata();
        if (settled || (waitingForSeek && !seekCompleted)) return;
      }
      if (waitingForSeek && !seekCompleted) return;
      tryCapture();
    };

    const onCanPlay = () => {
      if (settled || !metadataHandled) return;
      if (waitingForSeek && !seekCompleted) return;
      tryCapture();
    };

    const onError = () => {
      finish(undefined);
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("loadeddata", onLoadedData);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("error", onError);

    timer = setTimeout(() => {
      finish(undefined);
    }, timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      if (isHls && HlsCtor) {
        const noRetry = { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 };
        const loadPolicy = {
          default: {
            maxTimeToFirstByteMs: timeoutMs,
            maxLoadTimeMs: timeoutMs,
            timeoutRetry: noRetry,
            errorRetry: noRetry,
          },
        };
        hls = new HlsCtor({
          enableWorker: false,
          autoStartLoad: true,
          maxBufferLength: 4,
          maxMaxBufferLength: 6,
          manifestLoadingMaxRetry: 0,
          levelLoadingMaxRetry: 0,
          fragLoadingMaxRetry: 0,
          manifestLoadPolicy: loadPolicy,
          playlistLoadPolicy: loadPolicy,
          fragLoadPolicy: loadPolicy,
        });
        onHlsError = (_event, data) => {
          if (data?.fatal) {
            finish(undefined);
          }
        };
        hls.on(hlsErrorEvent, onHlsError);
        hls.attachMedia(video);
        hls.loadSource(cleanUrl);
      } else {
        video.src = cleanUrl;
      }
    } catch {
      finish(undefined);
    }
  });
}

/**
 * 直链聊天卡片真预览图统一入口：
 * - 先确认浏览器支持画布导出 WebP 且剩余预算 > 0；
 * - MP3 / M4A / FLAC 消费 13.4 已读范围内的内嵌封面；
 * - MP4 / WebM / M4V / MOV / MKV / M3U8 走跨域直连视频抽帧（不含 FLV）；
 * - 任意不可用、超限或超时均静默返回 `undefined` 回退默认封面。
 */
export async function extractDirectMediaCardPreview(
  input: DirectMediaCardPreviewInput,
): Promise<string | undefined> {
  if (!supportsWebpCanvasExport()) return undefined;

  const rawBudget = input.timeoutMs ?? DIRECT_MEDIA_PREVIEW_TIMEOUT_MS;
  const budgetMs = Math.min(DIRECT_MEDIA_PREVIEW_TIMEOUT_MS, rawBudget);
  if (!Number.isFinite(budgetMs) || budgetMs <= 0 || input.signal?.aborted) {
    return undefined;
  }

  const format = inferPreviewFormat(input.url, input.format);

  if (
    input.type === "music" &&
    isAudioEmbeddedCoverFormat(format) &&
    input.embeddedCover
  ) {
    return extractAudioCoverPreview(input.embeddedCover, {
      timeoutMs: budgetMs,
      signal: input.signal,
      maxChars: input.maxChars,
    });
  }

  if (input.type === "video" && isVideoFramePreviewFormat(format)) {
    return extractVideoFramePreview(input.url, {
      format,
      isLive: input.isLive,
      duration: input.duration,
      timeoutMs: budgetMs,
      signal: input.signal,
      maxChars: input.maxChars,
    });
  }

  return undefined;
}
