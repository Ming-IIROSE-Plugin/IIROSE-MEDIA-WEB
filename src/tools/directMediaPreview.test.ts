import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVideoSeekTime,
  DIRECT_MEDIA_PREVIEW_MAX_CHARS,
  DIRECT_MEDIA_PREVIEW_TIMEOUT_MS,
  encodeSquareWebpPreview,
  extractAudioCoverPreview,
  extractDirectMediaCardPreview,
  extractVideoFramePreview,
  resetWebpCanvasExportSupportCache,
  supportsWebpCanvasExport,
} from "./directMediaPreview";

const VALID_WEBP_PREFIX = "data:image/webp;base64,";
const makeWebpOfLength = (len: number) =>
  VALID_WEBP_PREFIX + "A".repeat(Math.max(0, len - VALID_WEBP_PREFIX.length));

interface RecordedDrawCall {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

interface RecordedEncodeCall {
  width: number;
  height: number;
  mime: string;
  quality: number | undefined;
}

function setupFakeCanvas(
  toDataURLImpl: (
    canvas: { width: number; height: number },
    mime?: string,
    quality?: number,
  ) => string,
) {
  const drawCalls: RecordedDrawCall[] = [];
  const encodeCalls: RecordedEncodeCall[] = [];
  const origCreateElement = document.createElement.bind(document);
  let canvasCreatedCount = 0;

  const makeFakeCanvas = () => {
    canvasCreatedCount++;
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        drawImage: vi.fn(
          (
            _src: unknown,
            sx: number,
            sy: number,
            sw: number,
            sh: number,
            dx: number,
            dy: number,
            dw: number,
            dh: number,
          ) => {
            drawCalls.push({ sx, sy, sw, sh, dx, dy, dw, dh });
          },
        ),
      })),
      toDataURL: vi.fn((mime?: string, quality?: number) => {
        if (fakeCanvas.width !== 1 || fakeCanvas.height !== 1) {
          encodeCalls.push({
            width: fakeCanvas.width,
            height: fakeCanvas.height,
            mime: mime ?? "",
            quality,
          });
        }
        return toDataURLImpl(fakeCanvas, mime, quality);
      }),
    };
    return fakeCanvas;
  };

  const spy = vi
    .spyOn(document, "createElement")
    .mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") return makeFakeCanvas() as unknown as HTMLCanvasElement;
      return origCreateElement(tag, opts);
    }) as typeof document.createElement);

  return {
    drawCalls,
    encodeCalls,
    spy,
    getCanvasCreatedCount: () => canvasCreatedCount,
    origCreateElement,
    makeFakeCanvas,
  };
}

class FakeVideoElement {
  crossOrigin: string | null = null;
  muted = false;
  playsInline = false;
  preload = "";
  duration = NaN;
  videoWidth = 0;
  videoHeight = 0;
  readyState = 0;
  private _src = "";
  private _currentTime = 0;
  readonly currentTimeHistory: number[] = [];
  readonly srcHistory: string[] = [];
  readonly callOrder: string[] = [];
  private listeners = new Map<string, Set<EventListener>>();

  get src() {
    return this._src;
  }
  set src(val: string) {
    this._src = val;
    this.srcHistory.push(val);
    this.onSrcSet?.(val);
  }
  onSrcSet?: (val: string) => void;

  get currentTime() {
    return this._currentTime;
  }
  set currentTime(val: number) {
    this._currentTime = val;
    this.currentTimeHistory.push(val);
    this.onSeekSet?.(val);
  }
  onSeekSet?: (val: number) => void;

  addEventListener(type: string, cb: EventListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: EventListener) {
    this.listeners.get(type)?.delete(cb);
  }

  emit(type: string) {
    const cbs = Array.from(this.listeners.get(type) ?? []);
    for (const cb of cbs) cb(new Event(type));
  }

  pause = vi.fn(() => {
    this.callOrder.push("video.pause");
  });

  removeAttribute = vi.fn((name: string) => {
    this.callOrder.push(`video.removeAttribute:${name}`);
    if (name === "src") this._src = "";
  });

  load = vi.fn(() => {
    this.callOrder.push("video.load");
  });
}

const OrigURL = globalThis.URL;
function stubBlobUrls(
  createUrlSpy: (obj: Blob | MediaSource) => string,
  revokeUrlSpy: (url: string) => void,
) {
  class StubURL extends OrigURL {
    static override createObjectURL = createUrlSpy;
    static override revokeObjectURL = revokeUrlSpy;
  }
  vi.stubGlobal("URL", StubURL);
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetWebpCanvasExportSupportCache();
});

afterEach(() => {
  resetWebpCanvasExportSupportCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete (window as any).Hls;
  delete (window as any).Init;
  delete (window as any).Probe;
});

describe("supportsWebpCanvasExport", () => {
  it("1×1 画布导出 data:image/webp; 返回 true 并缓存结果", () => {
    const env = setupFakeCanvas(() => `${VALID_WEBP_PREFIX}AAAA`);

    expect(supportsWebpCanvasExport()).toBe(true);
    expect(supportsWebpCanvasExport()).toBe(true);
    expect(env.getCanvasCreatedCount()).toBe(1);

    resetWebpCanvasExportSupportCache();
    expect(supportsWebpCanvasExport()).toBe(true);
    expect(env.getCanvasCreatedCount()).toBe(2);
  });

  it("Safari 回退 data:image/png; 或 jsdom 抛错均返回 false 并缓存", () => {
    setupFakeCanvas(() => "data:image/png;base64,iVBORw0KGgo=");
    expect(supportsWebpCanvasExport()).toBe(false);

    vi.restoreAllMocks();
    resetWebpCanvasExportSupportCache();
    setupFakeCanvas(() => {
      throw new Error("Not implemented: canvas toDataURL");
    });
    expect(supportsWebpCanvasExport()).toBe(false);
  });
});

describe("encodeSquareWebpPreview", () => {
  it("横屏 640×360 与竖屏 300×500 居中裁成正方形并从 240px q=0.72 导出", () => {
    const env = setupFakeCanvas(() => makeWebpOfLength(4096));
    const fakeSource = {} as CanvasImageSource;

    const land = encodeSquareWebpPreview(fakeSource, 640, 360);
    expect(land).toBe(makeWebpOfLength(4096));
    expect(env.drawCalls[0]).toEqual({
      sx: 140,
      sy: 0,
      sw: 360,
      sh: 360,
      dx: 0,
      dy: 0,
      dw: 240,
      dh: 240,
    });
    expect(env.encodeCalls[0]).toEqual({
      width: 240,
      height: 240,
      mime: "image/webp",
      quality: 0.72,
    });

    env.drawCalls.length = 0;
    env.encodeCalls.length = 0;
    const port = encodeSquareWebpPreview(fakeSource, 300, 500);
    expect(port).toBe(makeWebpOfLength(4096));
    expect(env.drawCalls[0]).toEqual({
      sx: 0,
      sy: 100,
      sw: 300,
      sh: 300,
      dx: 0,
      dy: 0,
      dw: 240,
      dh: 240,
    });
  });

  it("沿 [240,0.72]→[240,0.55]→[200,0.50]→[160,0.50]→[128,0.45]→[96,0.45] 阶梯降档，取首张 ≤ 10240 字符结果", () => {
    const env = setupFakeCanvas((canvas, _mime, quality) => {
      if (canvas.width === 160 && quality === 0.5) {
        return makeWebpOfLength(DIRECT_MEDIA_PREVIEW_MAX_CHARS); // 恰好 10240
      }
      return makeWebpOfLength(DIRECT_MEDIA_PREVIEW_MAX_CHARS + 1); // 10241 超限
    });

    const out = encodeSquareWebpPreview({} as CanvasImageSource, 800, 800);
    expect(out?.length).toBe(DIRECT_MEDIA_PREVIEW_MAX_CHARS);
    expect(env.encodeCalls.map((c) => [c.width, c.quality])).toEqual([
      [240, 0.72],
      [240, 0.55],
      [200, 0.5],
      [160, 0.5],
    ]);
    // 240×240 两档画质只绘制一次，避免重复缩放
    expect(env.drawCalls.map((d) => d.dw)).toEqual([240, 200, 160]);
  });

  it("末档 96px 仍超 10240 字符时返回 undefined", () => {
    const env = setupFakeCanvas(() =>
      makeWebpOfLength(DIRECT_MEDIA_PREVIEW_MAX_CHARS + 1),
    );
    const out = encodeSquareWebpPreview({} as CanvasImageSource, 500, 500);
    expect(out).toBeUndefined();
    expect(env.encodeCalls.map((c) => [c.width, c.quality])).toEqual([
      [240, 0.72],
      [240, 0.55],
      [200, 0.5],
      [160, 0.5],
      [128, 0.45],
      [96, 0.45],
    ]);
  });

  it("短边不足 240 时不放大，按 (size, quality) 去重", () => {
    const env = setupFakeCanvas(() =>
      makeWebpOfLength(DIRECT_MEDIA_PREVIEW_MAX_CHARS + 1),
    );

    encodeSquareWebpPreview({} as CanvasImageSource, 180, 150);
    // 150px 短边：[200,0.5] 与 [160,0.5] 都映射为 (150,0.5)，去重后只编一次
    expect(env.encodeCalls.map((c) => [c.width, c.quality])).toEqual([
      [150, 0.72],
      [150, 0.55],
      [150, 0.5],
      [128, 0.45],
      [96, 0.45],
    ]);

    env.encodeCalls.length = 0;
    encodeSquareWebpPreview({} as CanvasImageSource, 80, 80);
    // 80px 短边（< 96）：绝不放大，去重后只有 4 档
    expect(env.encodeCalls.map((c) => [c.width, c.quality])).toEqual([
      [80, 0.72],
      [80, 0.55],
      [80, 0.5],
      [80, 0.45],
    ]);
  });

  it("导出非 data:image/webp、抛出 SecurityError 或宽高为 0 时立即返回 undefined", () => {
    const pngEnv = setupFakeCanvas(() => "data:image/png;base64,AAAA");
    expect(encodeSquareWebpPreview({} as CanvasImageSource, 400, 400)).toBeUndefined();
    expect(pngEnv.encodeCalls).toHaveLength(1);

    vi.restoreAllMocks();
    const taintEnv = setupFakeCanvas(() => {
      const err = new Error("Tainted canvases may not be exported");
      err.name = "SecurityError";
      throw err;
    });
    expect(encodeSquareWebpPreview({} as CanvasImageSource, 400, 400)).toBeUndefined();
    expect(taintEnv.encodeCalls).toHaveLength(1);

    expect(encodeSquareWebpPreview({} as CanvasImageSource, 0, 400)).toBeUndefined();
    expect(encodeSquareWebpPreview({} as CanvasImageSource, 400, 0)).toBeUndefined();
    expect(encodeSquareWebpPreview({} as CanvasImageSource, NaN, 400)).toBeUndefined();
  });
});

describe("extractAudioCoverPreview", () => {
  it("正常内嵌封面：解码压缩为 WebP 后释放 ObjectURL", async () => {
    setupFakeCanvas(() => makeWebpOfLength(2048));
    const createUrlSpy = vi.fn(() => "blob:https://iirose.com/cover-1");
    const revokeUrlSpy = vi.fn();
    stubBlobUrls(createUrlSpy, revokeUrlSpy);

    class FakeImage {
      naturalWidth = 500;
      naturalHeight = 500;
      width = 500;
      height = 500;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(v: string) {
        if (v) queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", FakeImage);

    const out = await extractAudioCoverPreview({
      data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      mimeType: "image/jpeg",
    });

    expect(out).toBe(makeWebpOfLength(2048));
    expect(createUrlSpy).toHaveBeenCalledOnce();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:https://iirose.com/cover-1");
  });

  it("封面损坏、宽高为 0 或超时均回退 undefined 且释放 ObjectURL", async () => {
    vi.useFakeTimers();
    setupFakeCanvas(() => makeWebpOfLength(1024));
    const revokeUrlSpy = vi.fn();
    let seq = 0;
    stubBlobUrls(
      vi.fn(() => `blob:https://iirose.com/cover-${++seq}`),
      revokeUrlSpy,
    );

    // 1. 损坏图片（onerror）
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(v: string) {
        if (v) queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", BrokenImage);
    const broken = await extractAudioCoverPreview({
      data: new Uint8Array([1, 2, 3]),
      mimeType: "image/jpeg",
    });
    expect(broken).toBeUndefined();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:https://iirose.com/cover-1");

    // 2. 宽高为 0（onload 但 naturalWidth/Height 均为 0）
    class ZeroImage {
      naturalWidth = 0;
      naturalHeight = 0;
      width = 0;
      height = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(v: string) {
        if (v) queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", ZeroImage);
    const zero = await extractAudioCoverPreview({
      data: new Uint8Array([1, 2, 3]),
      mimeType: "image/jpeg",
    });
    expect(zero).toBeUndefined();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:https://iirose.com/cover-2");

    // 3. 超时挂起
    class HangImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      src = "";
    }
    vi.stubGlobal("Image", HangImage);
    const pending = extractAudioCoverPreview(
      { data: new Uint8Array([1, 2, 3]), mimeType: "image/png" },
      { timeoutMs: 500 },
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toBeUndefined();
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:https://iirose.com/cover-3");
  });

  it("外部 AbortSignal 中止音频封面解码时立即返回 undefined、清空 src 并释放 ObjectURL", async () => {
    setupFakeCanvas(() => makeWebpOfLength(1024));
    const createUrlSpy = vi.fn(() => "blob:https://iirose.com/cover-abort");
    const revokeUrlSpy = vi.fn();
    stubBlobUrls(createUrlSpy, revokeUrlSpy);

    const imgSrcHistory: string[] = [];
    class HangImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src() {
        return this._src;
      }
      set src(v: string) {
        this._src = v;
        imgSrcHistory.push(v);
      }
    }
    vi.stubGlobal("Image", HangImage);

    // 预中止信号：零 ObjectURL
    expect(
      await extractAudioCoverPreview(
        { data: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
        { signal: AbortSignal.abort() },
      ),
    ).toBeUndefined();
    expect(createUrlSpy).not.toHaveBeenCalled();

    // 加载中途外部 abort：立即结束并释放资源
    const controller = new AbortController();
    const pending = extractAudioCoverPreview(
      { data: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" },
      { signal: controller.signal },
    );
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith("blob:https://iirose.com/cover-abort");
    expect(imgSrcHistory).toEqual(["blob:https://iirose.com/cover-abort", ""]);
  });
});

describe("computeVideoSeekTime", () => {
  it("点播按 min(2, d*0.1)（d<=0.2 取 d/2，且受 videoDuration 钳制）；直播、未知或无限时长返回 undefined", () => {
    expect(computeVideoSeekTime(false, 120, 120)).toBe(2);
    expect(computeVideoSeekTime(false, 10, 10)).toBe(1);
    expect(computeVideoSeekTime(false, 0, 15)).toBe(1.5);
    expect(computeVideoSeekTime(false, 0.2, 0.2)).toBeCloseTo(0.1);
    expect(computeVideoSeekTime(false, 0.1, 0.1)).toBeCloseTo(0.05);
    expect(computeVideoSeekTime(false, 120, 1)).toBeCloseTo(0.1);
    // probeDuration 算出的 target >= videoDuration 且 videoDuration <= 0.2：按 videoDuration / 2 钳制
    expect(computeVideoSeekTime(false, 10, 0.16)).toBeCloseTo(0.08);
    expect(computeVideoSeekTime(false, 10, 0.2)).toBeCloseTo(0.1);
    expect(computeVideoSeekTime(true, 21600, Infinity)).toBeUndefined();
    expect(computeVideoSeekTime(false, 0, Infinity)).toBeUndefined();
    expect(computeVideoSeekTime(false, 0, NaN)).toBeUndefined();
  });
});

describe("extractVideoFramePreview（原生 <video> 与宿站 Hls）", () => {
  it("点播 MP4：crossOrigin=anonymous、去掉 #ext=、seek 至非 0 秒、忽略 seek 前 loadeddata、等 seeked 且 readyState>=2 后绘帧并清理", async () => {
    const fakeVideo = new FakeVideoElement();
    const env = setupFakeCanvas(() => makeWebpOfLength(3000));
    env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
      if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
      return env.origCreateElement(tag, opts);
    }) as typeof document.createElement);

    fakeVideo.onSrcSet = () => {
      queueMicrotask(() => {
        fakeVideo.duration = 120;
        fakeVideo.videoWidth = 640;
        fakeVideo.videoHeight = 360;
        fakeVideo.readyState = 1;
        fakeVideo.emit("loadedmetadata");
        // seek 完成前先来了 t=0 的 loadeddata，必须忽略
        fakeVideo.readyState = 2;
        fakeVideo.emit("loadeddata");
        expect(env.drawCalls).toHaveLength(0);
        // seeked 触发但 readyState 暂时 < 2，继续等 canplay
        fakeVideo.readyState = 1;
        fakeVideo.emit("seeked");
        expect(env.drawCalls).toHaveLength(0);
        fakeVideo.readyState = 3;
        fakeVideo.emit("canplay");
      });
    };

    const result = await extractVideoFramePreview(
      "https://cdn.example.com/clip.mp4#ext=.mp4",
      { format: "mp4", isLive: false, duration: 120 },
    );

    expect(result).toBe(makeWebpOfLength(3000));
    expect(fakeVideo.crossOrigin).toBe("anonymous");
    expect(fakeVideo.muted).toBe(true);
    expect(fakeVideo.playsInline).toBe(true);
    expect(fakeVideo.srcHistory).toEqual(["https://cdn.example.com/clip.mp4"]);
    expect(fakeVideo.currentTimeHistory).toEqual([2]);
    expect(fakeVideo.callOrder).toEqual([
      "video.pause",
      "video.removeAttribute:src",
      "video.load",
    ]);
  });

  it("HLS 复用宿站 Init.hls() / window.Hls：点播 seek、直播首帧、纯音轨 0×0 回退、致命错与超时均按序销毁", async () => {
    vi.useFakeTimers();

    const makeHarness = () => {
      delete (window as any).Hls;
      const fakeVideo = new FakeVideoElement();
      const env = setupFakeCanvas(() => makeWebpOfLength(2500));
      env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
        if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
        if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
        return env.origCreateElement(tag, opts);
      }) as typeof document.createElement);

      const hlsOrder: string[] = [];
      let loadedSource = "";
      let errorHandler: ((ev: string, data?: { fatal?: boolean }) => void) | undefined;

      class FakeHls {
        static Events = { ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed" };
        static isSupported = vi.fn(() => true);
        on = vi.fn((ev: string, cb: any) => {
          if (ev === "hlsError") errorHandler = cb;
        });
        off = vi.fn();
        attachMedia = vi.fn(() => {
          hlsOrder.push("hls.attachMedia");
        });
        loadSource = vi.fn((src: string) => {
          loadedSource = src;
          hlsOrder.push("hls.loadSource");
        });
        stopLoad = vi.fn(() => {
          hlsOrder.push("hls.stopLoad");
          fakeVideo.callOrder.push("hls.stopLoad");
        });
        detachMedia = vi.fn(() => {
          hlsOrder.push("hls.detachMedia");
          fakeVideo.callOrder.push("hls.detachMedia");
        });
        destroy = vi.fn(() => {
          hlsOrder.push("hls.destroy");
          fakeVideo.callOrder.push("hls.destroy");
        });
      }

      const initHlsSpy = vi.fn(() => {
        (window as any).Hls = FakeHls;
        (window as any).Probe.hlsSupport = true;
      });
      (window as any).Probe = { init: {} };
      (window as any).Init = { hls: initHlsSpy };

      return {
        fakeVideo,
        env,
        hlsOrder,
        initHlsSpy,
        getLoadedSource: () => loadedSource,
        emitHlsError: (fatal: boolean) => errorHandler?.("hlsError", { fatal }),
      };
    };

    // 1. HLS 直播：首次调用 Init.hls() 并打标记，loadeddata 取首帧不 seek，按序销毁
    {
      const h = makeHarness();
      const pending = extractVideoFramePreview(
        "https://live.example.com/stream#ext=.m3u8",
        { format: "m3u8", isLive: true, duration: 21600 },
      );
      h.fakeVideo.videoWidth = 1280;
      h.fakeVideo.videoHeight = 720;
      h.fakeVideo.readyState = 2;
      h.fakeVideo.emit("loadeddata");

      expect(await pending).toBe(makeWebpOfLength(2500));
      expect(h.initHlsSpy).toHaveBeenCalledTimes(1);
      expect((window as any).Probe.init.hls).toBe(1);
      expect(h.getLoadedSource()).toBe("https://live.example.com/stream");
      expect(h.fakeVideo.currentTimeHistory).toEqual([]);
      expect(h.fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);

      // Probe.init.hls 已置位且 window.Hls 不可用时，不再重复调用 Init.hls()
      delete (window as any).Hls;
      expect(
        await extractVideoFramePreview("https://live.example.com/stream.m3u8", {
          format: "m3u8",
          isLive: true,
        }),
      ).toBeUndefined();
      expect(h.initHlsSpy).toHaveBeenCalledTimes(1);
    }

    // 1b. HLS 点播：loadedmetadata 后 seek 到非 0 秒，seeked 且 readyState>=2 绘帧并销毁
    {
      vi.restoreAllMocks();
      const h = makeHarness();
      const pending = extractVideoFramePreview("https://vod.example.com/play.m3u8", {
        format: "m3u8",
        isLive: false,
        duration: 15,
      });
      h.fakeVideo.videoWidth = 1280;
      h.fakeVideo.videoHeight = 720;
      h.fakeVideo.readyState = 1;
      h.fakeVideo.emit("loadedmetadata");
      h.fakeVideo.readyState = 2;
      h.fakeVideo.emit("seeked");

      expect(await pending).toBe(makeWebpOfLength(2500));
      expect(h.fakeVideo.currentTimeHistory).toEqual([1.5]);
      expect(h.fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 2. 纯音轨 HLS（宽高 0×0）：回退 undefined 并彻底清理
    {
      vi.restoreAllMocks();
      const h = makeHarness();
      const pending = extractVideoFramePreview("https://radio.example.com/audio.m3u8", {
        format: "m3u8",
        isLive: true,
      });
      h.fakeVideo.videoWidth = 0;
      h.fakeVideo.videoHeight = 0;
      h.fakeVideo.readyState = 2;
      h.fakeVideo.emit("loadeddata");

      expect(await pending).toBeUndefined();
      expect(h.fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 3. HLS 非致命错不提前中断，致命错立即回退并销毁
    {
      vi.restoreAllMocks();
      const h = makeHarness();
      const pending = extractVideoFramePreview("https://nocors-seg.example.com/v.m3u8", {
        format: "m3u8",
        isLive: false,
        duration: 60,
      });
      h.emitHlsError(false);
      expect(h.fakeVideo.callOrder).toEqual([]);
      h.emitHlsError(true);
      expect(await pending).toBeUndefined();
      expect(h.fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 4. 超时封顶 3000ms（即便传入 6000ms）立刻销毁
    {
      vi.restoreAllMocks();
      const h = makeHarness();
      const pending = extractVideoFramePreview("https://slow.example.com/v.m3u8", {
        format: "m3u8",
        isLive: true,
        timeoutMs: 6000,
      });
      await vi.advanceTimersByTimeAsync(DIRECT_MEDIA_PREVIEW_TIMEOUT_MS);
      expect(await pending).toBeUndefined();
      expect(h.fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }
  });

  it("WebM / M4V / MOV / MKV 均可抽帧，FLV 不抽帧，无 CORS（MediaError / SecurityError）静默回退并清理", async () => {
    for (const fmt of ["webm", "m4v", "mov", "mkv"] as const) {
      vi.restoreAllMocks();
      const fakeVideo = new FakeVideoElement();
      const env = setupFakeCanvas(() => makeWebpOfLength(2000));
      env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
        if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
        if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
        return env.origCreateElement(tag, opts);
      }) as typeof document.createElement);

      fakeVideo.onSrcSet = () => {
        queueMicrotask(() => {
          fakeVideo.duration = 20;
          fakeVideo.videoWidth = 640;
          fakeVideo.videoHeight = 360;
          fakeVideo.readyState = 1;
          fakeVideo.emit("loadedmetadata");
          fakeVideo.readyState = 2;
          fakeVideo.emit("seeked");
        });
      };

      expect(
        await extractVideoFramePreview(`https://cdn.example.com/v.${fmt}`, {
          format: fmt,
          isLive: false,
          duration: 20,
        }),
        fmt,
      ).toBe(makeWebpOfLength(2000));
      expect(fakeVideo.currentTimeHistory, fmt).toEqual([2]);
    }

    // FLV 不抽帧、不建 video
    vi.restoreAllMocks();
    const flvVideo = new FakeVideoElement();
    const flvEnv = setupFakeCanvas(() => makeWebpOfLength(2000));
    flvEnv.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") return flvEnv.makeFakeCanvas() as unknown as HTMLCanvasElement;
      if (tag === "video") return flvVideo as unknown as HTMLVideoElement;
      return flvEnv.origCreateElement(tag, opts);
    }) as typeof document.createElement);
    expect(
      await extractVideoFramePreview("https://cdn.example.com/live.flv", {
        format: "flv",
      }),
    ).toBeUndefined();
    expect(flvVideo.srcHistory).toEqual([]);

    // 无 CORS MP4 触发 MediaError 立即清理并回退
    flvVideo.onSrcSet = () => {
      queueMicrotask(() => flvVideo.emit("error"));
    };
    expect(
      await extractVideoFramePreview("https://nocors.example.com/video.mp4", {
        format: "mp4",
      }),
    ).toBeUndefined();
    expect(flvVideo.callOrder).toEqual([
      "video.pause",
      "video.removeAttribute:src",
      "video.load",
    ]);

    // 画布污染（SecurityError）立即清理并回退
    vi.restoreAllMocks();
    const taintVideo = new FakeVideoElement();
    const taintEnv = setupFakeCanvas(() => {
      const err = new Error("Tainted canvases may not be exported");
      err.name = "SecurityError";
      throw err;
    });
    taintEnv.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      if (tag === "canvas") return taintEnv.makeFakeCanvas() as unknown as HTMLCanvasElement;
      if (tag === "video") return taintVideo as unknown as HTMLVideoElement;
      return taintEnv.origCreateElement(tag, opts);
    }) as typeof document.createElement);
    taintVideo.onSrcSet = () => {
      queueMicrotask(() => {
        taintVideo.videoWidth = 640;
        taintVideo.videoHeight = 360;
        taintVideo.readyState = 2;
        taintVideo.emit("loadeddata");
      });
    };
    expect(
      await extractVideoFramePreview("https://taint.example.com/video.mp4", {
        format: "mp4",
        isLive: true,
      }),
    ).toBeUndefined();
    expect(taintVideo.callOrder).toEqual([
      "video.pause",
      "video.removeAttribute:src",
      "video.load",
    ]);
  });

  it("Init.hls() 抛错或返回后未挂载 window.Hls 时不置位 Probe.init.hls，后续可重试懒加载", async () => {
    // 1. Init.hls() 抛错：Probe.init.hls 保持未置位，二次调用仍会重试
    const throwInit = vi.fn(() => {
      throw new Error("script load failed");
    });
    (window as any).Probe = { init: {} };
    (window as any).Init = { hls: throwInit };

    expect(
      await extractVideoFramePreview("https://vod.example.com/a.m3u8", {
        format: "m3u8",
        isLive: true,
      }),
    ).toBeUndefined();
    expect((window as any).Probe.init.hls).toBeUndefined();
    expect(throwInit).toHaveBeenCalledTimes(1);

    expect(
      await extractVideoFramePreview("https://vod.example.com/a.m3u8", {
        format: "m3u8",
        isLive: true,
      }),
    ).toBeUndefined();
    expect((window as any).Probe.init.hls).toBeUndefined();
    expect(throwInit).toHaveBeenCalledTimes(2);

    // 2. Init.hls() 正常返回但未挂载 window.Hls：Probe.init.hls 仍保持未置位，下次可重试
    const noopInit = vi.fn(() => {});
    (window as any).Probe = { init: {} };
    (window as any).Init = { hls: noopInit };

    expect(
      await extractVideoFramePreview("https://vod.example.com/b.m3u8", {
        format: "m3u8",
        isLive: true,
      }),
    ).toBeUndefined();
    expect((window as any).Probe.init.hls).toBeUndefined();
    expect(noopInit).toHaveBeenCalledTimes(1);

    expect(
      await extractVideoFramePreview("https://vod.example.com/b.m3u8", {
        format: "m3u8",
        isLive: true,
      }),
    ).toBeUndefined();
    expect((window as any).Probe.init.hls).toBeUndefined();
    expect(noopInit).toHaveBeenCalledTimes(2);
  });

  it("外部 abort 清理原生 video 与 HLS、currentTime 抛错回退当前帧、Hls.isSupported()===false 直接跳过", async () => {
    // 1. 原生 <video> 外部 abort：立即结束并按序清理
    {
      const fakeVideo = new FakeVideoElement();
      const env = setupFakeCanvas(() => makeWebpOfLength(2000));
      env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
        if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
        if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
        return env.origCreateElement(tag, opts);
      }) as typeof document.createElement);

      const controller = new AbortController();
      const pending = extractVideoFramePreview("https://cdn.example.com/slow.mp4", {
        format: "mp4",
        duration: 60,
        signal: controller.signal,
      });
      controller.abort();
      expect(await pending).toBeUndefined();
      expect(fakeVideo.callOrder).toEqual([
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 2. HLS 外部 abort：先销毁 Hls 再清理 video
    {
      vi.restoreAllMocks();
      const fakeVideo = new FakeVideoElement();
      const env = setupFakeCanvas(() => makeWebpOfLength(2000));
      env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
        if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
        if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
        return env.origCreateElement(tag, opts);
      }) as typeof document.createElement);

      class AbortHls {
        static Events = { ERROR: "hlsError" };
        static isSupported = vi.fn(() => true);
        on = vi.fn();
        off = vi.fn();
        attachMedia = vi.fn();
        loadSource = vi.fn();
        stopLoad = vi.fn(() => fakeVideo.callOrder.push("hls.stopLoad"));
        detachMedia = vi.fn(() => fakeVideo.callOrder.push("hls.detachMedia"));
        destroy = vi.fn(() => fakeVideo.callOrder.push("hls.destroy"));
      }
      (window as any).Hls = AbortHls;

      const controller = new AbortController();
      const pending = extractVideoFramePreview("https://cdn.example.com/live.m3u8", {
        format: "m3u8",
        isLive: true,
        signal: controller.signal,
      });
      controller.abort();
      expect(await pending).toBeUndefined();
      expect(fakeVideo.callOrder).toEqual([
        "hls.stopLoad",
        "hls.detachMedia",
        "hls.destroy",
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 3. video.currentTime 赋值抛错：回退直接抓帧（loadeddata 时 readyState>=2 正常导出）
    {
      vi.restoreAllMocks();
      const fakeVideo = new FakeVideoElement();
      const env = setupFakeCanvas(() => makeWebpOfLength(2200));
      env.spy.mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
        if (tag === "canvas") return env.makeFakeCanvas() as unknown as HTMLCanvasElement;
        if (tag === "video") return fakeVideo as unknown as HTMLVideoElement;
        return env.origCreateElement(tag, opts);
      }) as typeof document.createElement);

      fakeVideo.onSeekSet = () => {
        throw new Error("InvalidStateError: cannot seek");
      };
      fakeVideo.onSrcSet = () => {
        queueMicrotask(() => {
          fakeVideo.duration = 60;
          fakeVideo.videoWidth = 640;
          fakeVideo.videoHeight = 360;
          fakeVideo.readyState = 1;
          fakeVideo.emit("loadedmetadata");
          // seek 失败后，后续 loadeddata 不再被 waitingForSeek 阻塞
          fakeVideo.readyState = 2;
          fakeVideo.emit("loadeddata");
        });
      };

      const preview = await extractVideoFramePreview(
        "https://cdn.example.com/unseekable.mp4",
        { format: "mp4", duration: 60 },
      );
      expect(preview).toBe(makeWebpOfLength(2200));
      expect(fakeVideo.callOrder).toEqual([
        "video.pause",
        "video.removeAttribute:src",
        "video.load",
      ]);
    }

    // 4. Hls.isSupported() === false：返回 undefined，不实例化 Hls 也不建 video
    {
      vi.restoreAllMocks();
      const ctorSpy = vi.fn();
      class UnsupportedHls {
        static isSupported = vi.fn(() => false);
        constructor() {
          ctorSpy();
        }
      }
      (window as any).Hls = UnsupportedHls;
      const createSpy = vi.spyOn(document, "createElement");

      expect(
        await extractVideoFramePreview("https://cdn.example.com/stream.m3u8", {
          format: "m3u8",
          isLive: true,
        }),
      ).toBeUndefined();
      expect(UnsupportedHls.isSupported).toHaveBeenCalledOnce();
      expect(ctorSpy).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalledWith("video");
    }
  });
});

describe("extractDirectMediaCardPreview 统一入口", () => {
  it("浏览器不支持 WebP 或预算 <= 0 时零解码零抽帧直接返回 undefined", async () => {
    setupFakeCanvas(() => "data:image/png;base64,AAAA");
    const createUrlSpy = vi.fn(() => "blob:unused");
    stubBlobUrls(createUrlSpy, vi.fn(() => {}));

    expect(
      await extractDirectMediaCardPreview({
        url: "https://cdn.example.com/song.mp3",
        type: "music",
        format: "mp3",
        embeddedCover: {
          data: new Uint8Array([0xff, 0xd8]),
          mimeType: "image/jpeg",
        },
      }),
    ).toBeUndefined();
    expect(createUrlSpy).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    resetWebpCanvasExportSupportCache();
    setupFakeCanvas(() => makeWebpOfLength(1000));
    expect(
      await extractDirectMediaCardPreview({
        url: "https://cdn.example.com/movie.mp4",
        type: "video",
        format: "mp4",
        timeoutMs: 0,
      }),
    ).toBeUndefined();
  });

  it("OGG / WAV 不走音频内嵌封面解码（即使传入 embeddedCover 也跳过）", async () => {
    setupFakeCanvas(() => makeWebpOfLength(1024));
    const createUrlSpy = vi.fn(() => "blob:unused");
    stubBlobUrls(createUrlSpy, vi.fn(() => {}));

    for (const fmt of ["ogg", "wav"] as const) {
      expect(
        await extractDirectMediaCardPreview({
          url: `https://cdn.example.com/track.${fmt}`,
          type: "music",
          format: fmt,
          embeddedCover: {
            data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
            mimeType: "image/jpeg",
          },
        }),
        fmt,
      ).toBeUndefined();
    }
    expect(createUrlSpy).not.toHaveBeenCalled();
  });
});
