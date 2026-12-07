import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTAINER_HEAD_MAX_BYTES,
  CONTAINER_TAIL_MAX_BYTES,
  ID3V1_TAIL_BYTES,
  parseFlacMetadata,
  parseId3v1,
  parseIsoBmffMetadata,
  parseMp3Metadata,
  parseOggMetadata,
  parseVorbisComment,
  probeContainerMetadata,
  resolveContainerFamily,
} from "./containerMetadata";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ================= 二进制构造辅助函数 =================

const enc = new TextEncoder();

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function u16be(n: number): Uint8Array {
  return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
}

function u24be(n: number): Uint8Array {
  return new Uint8Array([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

function u32be(n: number): Uint8Array {
  return new Uint8Array([
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ]);
}

function u32le(n: number): Uint8Array {
  return new Uint8Array([
    n & 0xff,
    (n >>> 8) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 24) & 0xff,
  ]);
}

function u64be(n: number): Uint8Array {
  const hi = Math.floor(n / 0x100000000);
  const lo = n >>> 0;
  return concatBytes(u32be(hi), u32be(lo));
}

function synchsafe32(n: number): Uint8Array {
  return new Uint8Array([
    (n >> 21) & 0x7f,
    (n >> 14) & 0x7f,
    (n >> 7) & 0x7f,
    n & 0x7f,
  ]);
}

function ascii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function utf16le(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function utf16be(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function makeId3v2Tag(
  version: 2 | 3 | 4,
  frames: Uint8Array[],
  options: { flags?: number; extHeader?: Uint8Array; footer?: boolean } = {},
): Uint8Array {
  let body = concatBytes(
    ...(options.extHeader ? [options.extHeader] : []),
    ...frames,
  );
  let flags = options.flags ?? 0;
  if (version < 4 && (flags & 0x80) !== 0) {
    // 施加 ID3v2.3 unsynchronisation（0xFF -> 0xFF 0x00）
    const out: number[] = [];
    for (let i = 0; i < body.length; i++) {
      out.push(body[i]);
      if (body[i] === 0xff) out.push(0x00);
    }
    body = new Uint8Array(out);
  }
  if (version === 4 && options.footer) flags |= 0x10;
  const header = concatBytes(
    ascii("ID3"),
    new Uint8Array([version, 0, flags]),
    synchsafe32(body.byteLength),
  );
  if (version === 4 && options.footer) {
    const footer = concatBytes(
      ascii("3DI"),
      new Uint8Array([version, 0, flags]),
      synchsafe32(body.byteLength),
    );
    return concatBytes(header, body, footer);
  }
  return concatBytes(header, body);
}

function makeId3v22Frame(id: string, payload: Uint8Array): Uint8Array {
  return concatBytes(ascii(id), u24be(payload.byteLength), payload);
}

function makeId3v23Frame(
  id: string,
  payload: Uint8Array,
  flags2 = 0,
): Uint8Array {
  return concatBytes(
    ascii(id),
    u32be(payload.byteLength),
    new Uint8Array([0, flags2]),
    payload,
  );
}

function makeId3v24Frame(
  id: string,
  payload: Uint8Array,
  flags2 = 0,
): Uint8Array {
  return concatBytes(
    ascii(id),
    synchsafe32(payload.byteLength),
    new Uint8Array([0, flags2]),
    payload,
  );
}

function makeMpeg1L3Frame(
  bitrateKbps: 128 | 192 | 320,
  sampleRate: 44100 | 48000 = 44100,
): Uint8Array {
  const brMap: Record<number, number> = { 128: 9, 192: 11, 320: 14 };
  const srMap: Record<number, number> = { 44100: 0, 48000: 1 };
  const brIdx = brMap[bitrateKbps];
  const srIdx = srMap[sampleRate];
  const frameLen = Math.floor((144 * bitrateKbps * 1000) / sampleRate);
  const buf = new Uint8Array(frameLen);
  buf[0] = 0xff;
  buf[1] = 0xfb; // MPEG1 Layer III, no CRC
  buf[2] = (brIdx << 4) | (srIdx << 2);
  buf[3] = 0x00; // stereo
  return buf;
}

function makeId3v1(title: string, artist: string, album = ""): Uint8Array {
  const buf = new Uint8Array(128);
  buf.set(ascii("TAG"), 0);
  buf.set(ascii(title).subarray(0, 30), 3);
  buf.set(ascii(artist).subarray(0, 30), 33);
  buf.set(ascii(album).subarray(0, 30), 63);
  return buf;
}

function isoBox(type: string, ...children: Uint8Array[]): Uint8Array {
  const body = concatBytes(...children);
  return concatBytes(u32be(8 + body.byteLength), ascii(type), body);
}

function isoLargeBox(
  type: string,
  payloadLen: number,
  headBytes = new Uint8Array(0),
): Uint8Array {
  const totalSize = 16 + payloadLen;
  return concatBytes(u32be(1), ascii(type), u64be(totalSize), headBytes);
}

function makeMvhdBox(
  durationSec: number,
  timescale = 1000,
  version: 0 | 1 = 0,
): Uint8Array {
  const durUnits = Math.round(durationSec * timescale);
  if (version === 0) {
    const payload = concatBytes(
      new Uint8Array([0, 0, 0, 0]), // version + flags
      u32be(0), // creation
      u32be(0), // modification
      u32be(timescale),
      u32be(durUnits),
      new Uint8Array(76),
    );
    return isoBox("mvhd", payload);
  }
  const payload = concatBytes(
    new Uint8Array([1, 0, 0, 0]),
    u64be(0),
    u64be(0),
    u32be(timescale),
    u64be(durUnits),
    new Uint8Array(76),
  );
  return isoBox("mvhd", payload);
}

function makeIlstTextAtom(
  fourCc: string,
  value: string,
  utf16 = false,
): Uint8Array {
  const textBytes = utf16 ? utf16be(value) : enc.encode(value);
  const dataBox = isoBox("data", u32be(utf16 ? 2 : 1), u32be(0), textBytes);
  return isoBox(fourCc, dataBox);
}

function makeIlstCoverAtom(
  imgBytes: Uint8Array,
  typeIndicator: 13 | 14 = 13,
): Uint8Array {
  const dataBox = isoBox("data", u32be(typeIndicator), u32be(0), imgBytes);
  return isoBox("covr", dataBox);
}

function makeVorbisCommentPayload(
  vendor: string,
  comments: string[],
): Uint8Array {
  const vBytes = enc.encode(vendor);
  const parts: Uint8Array[] = [
    u32le(vBytes.byteLength),
    vBytes,
    u32le(comments.length),
  ];
  for (const c of comments) {
    const cb = enc.encode(c);
    parts.push(u32le(cb.byteLength), cb);
  }
  return concatBytes(...parts);
}

function makeFlacBlock(
  type: number,
  payload: Uint8Array,
  isLast: boolean,
): Uint8Array {
  const header = (isLast ? 0x80 : 0x00) | (type & 0x7f);
  return concatBytes(
    new Uint8Array([header]),
    u24be(payload.byteLength),
    payload,
  );
}

function makeFlacStreamInfo(
  sampleRate: number,
  totalSamples: number,
): Uint8Array {
  const buf = new Uint8Array(34);
  const channelsMinus1 = 1; // stereo
  const bpsMinus1 = 15; // 16-bit
  const hiSamples = Math.floor(totalSamples / 0x100000000) & 0x0f;
  const loSamples = totalSamples >>> 0;
  buf[10] = (sampleRate >> 12) & 0xff;
  buf[11] = (sampleRate >> 4) & 0xff;
  buf[12] =
    ((sampleRate & 0x0f) << 4) |
    (channelsMinus1 << 1) |
    ((bpsMinus1 >> 4) & 0x01);
  buf[13] = ((bpsMinus1 & 0x0f) << 4) | hiSamples;
  buf.set(u32be(loSamples), 14);
  return buf;
}

function makeFlacPicturePayload(
  pictureType: number,
  mime: string,
  desc: string,
  imgBytes: Uint8Array,
): Uint8Array {
  const mimeBytes = ascii(mime);
  const descBytes = enc.encode(desc);
  return concatBytes(
    u32be(pictureType),
    u32be(mimeBytes.byteLength),
    mimeBytes,
    u32be(descBytes.byteLength),
    descBytes,
    u32be(500), // width
    u32be(500), // height
    u32be(24), // depth
    u32be(0), // colors
    u32be(imgBytes.byteLength),
    imgBytes,
  );
}

function makeOggPage(params: {
  headerType: number;
  serial: number;
  seq: number;
  segments: Uint8Array[];
  lacingOverride?: number[];
}): Uint8Array {
  const lacing =
    params.lacingOverride ?? params.segments.map((s) => s.byteLength);
  const body = concatBytes(...params.segments);
  const header = concatBytes(
    ascii("OggS"),
    new Uint8Array([0, params.headerType]),
    new Uint8Array(8), // granule
    u32le(params.serial),
    u32le(params.seq),
    u32le(0), // crc
    new Uint8Array([lacing.length]),
    new Uint8Array(lacing),
  );
  return concatBytes(header, body);
}

function makeStreamResponse(
  status: number,
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
  url?: string,
): {
  response: Response;
  cancelSpy: ReturnType<typeof vi.fn>;
  pulls: { count: number };
} {
  const cancelSpy = vi.fn(async () => {});
  const pulls = { count: 0 };
  let idx = 0;

  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls.count++;
      if (idx < chunks.length) {
        controller.enqueue(chunks[idx++]);
      } else {
        controller.close();
      }
    },
    cancel() {
      return cancelSpy();
    },
  });

  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    lowerHeaders[k.toLowerCase()] = v;
  }

  const response = {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {
      get: (k: string) => lowerHeaders[k.toLowerCase()] ?? null,
    },
    body: stream,
  } as unknown as Response;

  return { response, cancelSpy, pulls };
}

const FAKE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);
const FAKE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02,
]);

// ================= 测试套件 =================

describe("resolveContainerFamily 格式识别与跳过名单", () => {
  it("识别 MP3 / ISO BMFF / FLAC / OGG-Opus，并严格跳过非容器格式", () => {
    expect(resolveContainerFamily("https://cdn.example.com/a.mp3", "mp3")).toBe(
      "mp3",
    );
    expect(resolveContainerFamily("https://cdn.example.com/a.mp4", "mp4")).toBe(
      "isobmff",
    );
    expect(resolveContainerFamily("https://cdn.example.com/a.m4a", "m4a")).toBe(
      "isobmff",
    );
    expect(resolveContainerFamily("https://cdn.example.com/a.mov", "mov")).toBe(
      "isobmff",
    );
    expect(resolveContainerFamily("https://cdn.example.com/a.m4v", "m4v")).toBe(
      "isobmff",
    );
    expect(
      resolveContainerFamily("https://cdn.example.com/a.flac", "flac"),
    ).toBe("flac");
    expect(resolveContainerFamily("https://cdn.example.com/a.ogg", "ogg")).toBe(
      "ogg",
    );
    expect(resolveContainerFamily("https://cdn.example.com/a.oga", "oga")).toBe(
      "ogg",
    );
    expect(
      resolveContainerFamily("https://cdn.example.com/a.opus", "opus"),
    ).toBe("ogg");

    // 显式排除格式即使带 MIME 或 URL 也跳过
    for (const excluded of [
      "m3u8",
      "flv",
      "webm",
      "weba",
      "wav",
      "aac",
      "mkv",
    ] as const) {
      expect(
        resolveContainerFamily(
          `https://cdn.example.com/x.${excluded}`,
          excluded,
        ),
      ).toBeNull();
    }

    // 无后缀按 Content-Type 识别
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "audio/mpeg",
      ),
    ).toBe("mp3");
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "audio/mp4",
      ),
    ).toBe("isobmff");
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "video/quicktime",
      ),
    ).toBe("isobmff");
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "audio/x-flac",
      ),
    ).toBe("flac");
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "audio/opus",
      ),
    ).toBe("ogg");
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        undefined,
        "audio/wav",
      ),
    ).toBeNull();
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        "video",
        "video/mpeg",
      ),
    ).toBeNull();
    expect(
      resolveContainerFamily(
        "https://cdn.example.com/id123",
        "video",
        "video/x-mpeg",
      ),
    ).toBeNull();
  });

  it("video/mpeg 与 video/x-mpeg 在 probeContainerMetadata 中零请求跳过", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(
      await probeContainerMetadata("https://cdn.example.com/id123", {
        format: "video",
        contentType: "video/mpeg",
      }),
    ).toBeUndefined();
    expect(
      await probeContainerMetadata("https://cdn.example.com/id123", {
        format: "video",
        contentType: "video/x-mpeg",
      }),
    ).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("MP3 容器解析（ID3v2.2 / v2.3 / v2.4 + MPEG 帧头 + ID3v1 + APIC）", () => {
  it("解析 ID3v2.3（UTF-16LE BOM / ISO-8859-1 / unsync / extHeader）+ MPEG 192kbps + APIC 封面钩子", () => {
    const tit2 = makeId3v23Frame(
      "TIT2",
      concatBytes(
        new Uint8Array([1, 0xff, 0xfe]),
        utf16le("千与千寻"),
        new Uint8Array([0, 0]),
      ),
    );
    const tpe1 = makeId3v23Frame(
      "TPE1",
      concatBytes(new Uint8Array([1, 0xfe, 0xff]), utf16be("久石让")),
    );
    const talb = makeId3v23Frame(
      "TALB",
      concatBytes(new Uint8Array([0]), ascii("Spirited Away OST")),
    );
    // 先放一条非封面图（type=0），再放 Front Cover（type=3），验证优先 Front Cover 且正确跳过 UTF-16 描述
    const apicOther = makeId3v23Frame(
      "APIC",
      concatBytes(
        new Uint8Array([0]),
        ascii("image/png"),
        new Uint8Array([0, 0, 0]), // mime NUL, picType=0, empty desc NUL
        FAKE_PNG,
      ),
    );
    const apicFront = makeId3v23Frame(
      "APIC",
      concatBytes(
        new Uint8Array([1]), // UTF-16
        ascii("image/jpeg"),
        new Uint8Array([0, 3]), // mime NUL, picType=3 (Front Cover)
        new Uint8Array([0xff, 0xfe]),
        utf16le("Cover"),
        new Uint8Array([0, 0]), // UTF-16 NUL
        FAKE_JPEG,
      ),
    );
    const extHeader = concatBytes(u32be(6), new Uint8Array(6));
    const tag = makeId3v2Tag(3, [tit2, tpe1, talb, apicOther, apicFront], {
      flags: 0x80 | 0x40, // unsync + extHeader
      extHeader,
    });
    const mpeg = concatBytes(
      makeMpeg1L3Frame(192, 44100),
      makeMpeg1L3Frame(192, 44100),
    );
    const sample = concatBytes(tag, mpeg);

    // 默认 includeCover: false 不输出 cover
    const noCover = parseMp3Metadata(sample);
    expect(noCover).toEqual({
      title: "千与千寻",
      artist: "久石让",
      album: "Spirited Away OST",
      bitRate: 192,
      sampleRate: 44100,
    });

    // includeCover: true 输出 Front Cover 字节钩子
    const withCover = parseMp3Metadata(sample, { includeCover: true });
    expect(withCover?.cover?.mimeType).toBe("image/jpeg");
    expect(Array.from(withCover?.cover?.data ?? [])).toEqual(
      Array.from(FAKE_JPEG),
    );
  });

  it("解析 ID3v2.2（TT2 / TP1 / TAL / PIC）与 ID3v2.4（UTF-8 多值歌手 + footer + data length indicator）", () => {
    const v22 = concatBytes(
      makeId3v2Tag(2, [
        makeId3v22Frame(
          "TT2",
          concatBytes(new Uint8Array([0]), ascii("Old Track")),
        ),
        makeId3v22Frame(
          "TP1",
          concatBytes(new Uint8Array([0]), ascii("Classic Artist")),
        ),
        makeId3v22Frame(
          "TAL",
          concatBytes(new Uint8Array([0]), ascii("Retro Album")),
        ),
        makeId3v22Frame(
          "PIC",
          concatBytes(
            new Uint8Array([0]),
            ascii("PNG"),
            new Uint8Array([3, 0]),
            FAKE_PNG,
          ),
        ),
      ]),
      makeMpeg1L3Frame(320, 48000),
      makeMpeg1L3Frame(320, 48000),
    );
    const r22 = parseMp3Metadata(v22, { includeCover: true });
    expect(r22).toMatchObject({
      title: "Old Track",
      artist: "Classic Artist",
      album: "Retro Album",
      bitRate: 320,
      sampleRate: 48000,
    });
    expect(r22?.cover?.mimeType).toBe("image/png");

    // ID3v2.4：UTF-8 多值歌手（NUL 分隔）+ footer + data length indicator (flag 0x01)
    const v24ArtistBody = concatBytes(
      synchsafe32(15), // data length indicator (4B)
      new Uint8Array([3]),
      enc.encode("周杰伦"),
      new Uint8Array([0]),
      enc.encode("费玉清"),
    );
    const v24 = concatBytes(
      makeId3v2Tag(
        4,
        [
          makeId3v24Frame(
            "TIT2",
            concatBytes(new Uint8Array([3]), enc.encode("千里之外")),
          ),
          makeId3v24Frame("TPE1", v24ArtistBody, 0x01),
        ],
        { footer: true },
      ),
      makeMpeg1L3Frame(128, 44100),
      makeMpeg1L3Frame(128, 44100),
    );
    const r24 = parseMp3Metadata(v24);
    expect(r24).toEqual({
      title: "千里之外",
      artist: "周杰伦 / 费玉清",
      bitRate: 128,
      sampleRate: 44100,
    });
  });

  it("支持 Xing VBR 帧头提取平均码率与时长，以及无 ID3v2 时读 ID3v1", () => {
    const frame0 = makeMpeg1L3Frame(128, 44100);
    // MPEG1 stereo sideInfo = 32 -> Xing 位于 offset 4 + 32 = 36
    frame0.set(ascii("Xing"), 36);
    frame0.set(u32be(0x03), 40); // frames + bytes
    frame0.set(u32be(7656), 44); // ~200s (7656 * 1152 / 44100 = 200.0s)
    frame0.set(u32be(6_400_000), 48); // ~256 kbps
    const frame1 = makeMpeg1L3Frame(128, 44100);
    const id3v1 = makeId3v1("VBR Song", "VBR Singer", "VBR Album");
    const full = concatBytes(frame0, frame1, id3v1);

    const parsed = parseMp3Metadata(full, { isCompleteFile: true });
    expect(parsed?.title).toBe("VBR Song");
    expect(parsed?.artist).toBe("VBR Singer");
    expect(parsed?.album).toBe("VBR Album");
    expect(parsed?.bitRate).toBe(256);
    expect(parsed?.duration).toBeCloseTo(200, 0);
    expect(parseId3v1(id3v1)).toEqual({
      title: "VBR Song",
      artist: "VBR Singer",
      album: "VBR Album",
    });
  });

  it("畸形 ID3v2（帧长为 0 / 超大越界 / 截断 APIC）安全停止且不输出半截封面", () => {
    const badZeroFrame = makeId3v2Tag(3, [
      makeId3v23Frame(
        "TIT2",
        concatBytes(new Uint8Array([3]), enc.encode("好标题")),
      ),
      concatBytes(ascii("TPE1"), u32be(0), new Uint8Array([0, 0])), // size === 0 须止步
    ]);
    expect(parseMp3Metadata(badZeroFrame)).toEqual({ title: "好标题" });

    // 截断的 APIC 帧声明 5000 字节但实际只有 20 字节
    const truncatedApic = concatBytes(
      ascii("ID3"),
      new Uint8Array([3, 0, 0]),
      synchsafe32(5100),
      makeId3v23Frame(
        "TIT2",
        concatBytes(new Uint8Array([3]), enc.encode("保留标题")),
      ),
      ascii("APIC"),
      u32be(5000),
      new Uint8Array([0, 0, 0]),
      ascii("image/jpeg"),
      new Uint8Array([0, 3, 0]),
      FAKE_JPEG,
    );
    const res = parseMp3Metadata(truncatedApic, { includeCover: true });
    expect(res?.title).toBe("保留标题");
    expect(res?.cover).toBeUndefined();
  });

  it("MPEG-1 Layer I 128 kbps 44100 Hz 帧长按 4 字节对齐（136 B），连续两帧通过下一帧同步校验", () => {
    const makeMpeg1L1Frame128 = () => {
      // (Math.floor(12 * 128000 / 44100) + 0) * 4 = 34 * 4 = 136 B
      const buf = new Uint8Array(136);
      buf[0] = 0xff;
      buf[1] = 0xff; // MPEG1 (11) + Layer I (11) + no CRC (1)
      buf[2] = 0x40; // bitrateIdx=4 (128 kbps), sampleRateIdx=0 (44100 Hz), padding=0
      buf[3] = 0x00;
      return buf;
    };
    const sample = concatBytes(makeMpeg1L1Frame128(), makeMpeg1L1Frame128());
    expect(parseMp3Metadata(sample)).toEqual({
      bitRate: 128,
      sampleRate: 44100,
    });
  });
});

describe("ISO BMFF 解析（MP4 / M4A / MOV / M4V）", () => {
  it("解析 faststart moov（mvhd v0/v1、udta→meta→ilst、mp4a/esds 码率采样率与 covr）", () => {
    const ilst = isoBox(
      "ilst",
      makeIlstTextAtom("\u00a9nam", "晴天"),
      makeIlstTextAtom("\u00a9ART", "周杰伦", true), // UTF-16BE
      makeIlstTextAtom("\u00a9alb", "叶惠美"),
      makeIlstCoverAtom(FAKE_PNG, 14),
    );
    const meta = isoBox(
      "meta",
      new Uint8Array([0, 0, 0, 0]),
      isoBox("hdlr", new Uint8Array(12)),
      ilst,
    );
    const udta = isoBox("udta", meta);
    // 构造 mp4a + esds (avgBitrate = 256000 bps -> 256 kbps, sampleRate = 48000)
    const esdsPayload = new Uint8Array([
      0,
      0,
      0,
      0, // FullBox
      0x03,
      21, // ES_DescrTag
      0,
      1,
      0, // ES_ID + flags
      0x04,
      13, // DecoderConfigDescrTag
      0x40,
      0x15,
      0,
      0,
      0, // objectType + streamType + bufferSizeDB
      0x00,
      0x04,
      0xe2,
      0x00, // maxBitrate = 320000
      0x00,
      0x03,
      0xe8,
      0x00, // avgBitrate = 256000
    ]);
    const mp4aHeader = new Uint8Array(28);
    mp4aHeader.set(u16be(48000), 24);
    const stsd = isoBox(
      "stsd",
      u32be(0),
      u32be(1),
      isoBox("mp4a", mp4aHeader, isoBox("esds", esdsPayload)),
    );
    const trak = isoBox(
      "trak",
      isoBox("mdia", isoBox("minf", isoBox("stbl", stsd))),
    );
    const moov = isoBox("moov", makeMvhdBox(269.5, 1000, 1), trak, udta);
    const ftyp = isoBox("ftyp", ascii("M4A "), u32be(0), ascii("M4A isom"));
    const sample = concatBytes(ftyp, moov);

    const noCover = parseIsoBmffMetadata(sample);
    expect(noCover).toMatchObject({
      title: "晴天",
      artist: "周杰伦",
      album: "叶惠美",
      bitRate: 256,
      sampleRate: 48000,
    });
    expect(noCover?.duration).toBeCloseTo(269.5, 2);
    expect(noCover?.cover).toBeUndefined();

    const withCover = parseIsoBmffMetadata(sample, { includeCover: true });
    expect(withCover?.cover?.mimeType).toBe("image/png");
    expect(Array.from(withCover?.cover?.data ?? [])).toEqual(
      Array.from(FAKE_PNG),
    );
  });

  it("兼容 QuickTime MOV 无 FullBox 头的 meta 与 keys 索引表，以及 udta 直挂 ©nam", () => {
    const qtKeyEntry = (name: string) => {
      const nameBytes = ascii(name);
      return concatBytes(
        u32be(8 + nameBytes.byteLength),
        ascii("mdta"),
        nameBytes,
      );
    };
    const keysPayload = concatBytes(
      u32be(0),
      u32be(2),
      qtKeyEntry("com.apple.quicktime.title"),
      qtKeyEntry("com.apple.quicktime.artist"),
    );
    const makeQtItem = (index: number, value: string) => {
      const dataBox = isoBox("data", u32be(1), u32be(0), enc.encode(value));
      return concatBytes(u32be(8 + dataBox.byteLength), u32be(index), dataBox);
    };
    const item1 = makeQtItem(1, "航拍短片");
    const item2 = makeQtItem(2, "摄影师");
    // QuickTime 风格：meta 下无 4 字节 version/flags 直接跟 hdlr / keys / ilst
    const qtMeta = isoBox(
      "meta",
      isoBox("hdlr", new Uint8Array(12)),
      isoBox("keys", keysPayload),
      isoBox("ilst", item1, item2),
    );
    const mov = concatBytes(
      isoBox("ftyp", ascii("qt  "), u32be(0)),
      isoBox("moov", makeMvhdBox(42, 600, 0), qtMeta),
    );

    expect(parseIsoBmffMetadata(mov)).toEqual({
      title: "航拍短片",
      artist: "摄影师",
      duration: 42,
    });

    // QuickTime udta 直挂 ©nam / ©ART
    const qtUdtaText = (fourCc: string, value: string) => {
      const b = enc.encode(value);
      return isoBox(fourCc, u16be(b.byteLength), u16be(0), b);
    };
    const movUdta = concatBytes(
      isoBox("ftyp", ascii("qt  "), u32be(0)),
      isoBox(
        "moov",
        isoBox(
          "udta",
          qtUdtaText("\u00a9nam", "直挂标题"),
          qtUdtaText("\u00a9ART", "直挂作者"),
        ),
      ),
    );
    expect(parseIsoBmffMetadata(movUdta)).toEqual({
      title: "直挂标题",
      artist: "直挂作者",
    });
  });

  it("畸形 box（size===0 / size<header / 64位 largesize<16）立即止步，不死循环不崩溃", () => {
    const zeroSize = concatBytes(u32be(0), ascii("moov"), new Uint8Array(32));
    expect(parseIsoBmffMetadata(zeroSize)).toBeUndefined();

    const smallSize = concatBytes(
      u32be(4),
      ascii("ftyp"),
      u32be(3),
      ascii("moov"),
    );
    expect(parseIsoBmffMetadata(smallSize)).toBeUndefined();

    const badLargeSize = concatBytes(
      u32be(1),
      ascii("ftyp"),
      u64be(12),
      new Uint8Array(16),
    );
    expect(parseIsoBmffMetadata(badLargeSize)).toBeUndefined();

    // moov 内首子项 size===0 止步，不死循环
    const badMoovChild = isoBox(
      "moov",
      concatBytes(u32be(0), ascii("udta"), new Uint8Array(16)),
    );
    expect(parseIsoBmffMetadata(badMoovChild)).toBeUndefined();

    // covr 内嵌 data box 声明尺寸超出父级 covr（itemEnd < bytes.length）时不输出半截封面
    const overrunData = concatBytes(
      u32be(8 + 8 + 50), // 声明 66 B，但父级 covr 实际只有 24 B 负载
      ascii("data"),
      u32be(13),
      u32be(0),
      FAKE_JPEG.subarray(0, 8),
    );
    const covr = concatBytes(
      u32be(8 + overrunData.byteLength),
      ascii("covr"),
      overrunData,
    );
    const trailingAtom = makeIlstTextAtom("\u00a9nam", "完整标题");
    const sampleWithOverrun = concatBytes(
      isoBox("ftyp", ascii("M4A "), u32be(0)),
      isoBox(
        "moov",
        isoBox(
          "udta",
          isoBox("meta", u32be(0), isoBox("ilst", covr, trailingAtom)),
        ),
      ),
    );
    const parsedOverrun = parseIsoBmffMetadata(sampleWithOverrun, {
      includeCover: true,
    });
    expect(parsedOverrun?.title).toBe("完整标题");
    expect(parsedOverrun?.cover).toBeUndefined();
  });

  it("trak 内 udta/meta 不得遮蔽 moov 顶层 udta→meta→ilst（Movie Title 胜出）", () => {
    const trackUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox("ilst", makeIlstTextAtom("\u00a9nam", "Track Title")),
      ),
    );
    const movieUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox("ilst", makeIlstTextAtom("\u00a9nam", "Movie Title")),
      ),
    );
    const sample = concatBytes(
      isoBox("ftyp", ascii("isom"), u32be(0)),
      isoBox("moov", isoBox("trak", trackUdta), movieUdta),
    );
    expect(parseIsoBmffMetadata(sample)).toEqual({ title: "Movie Title" });
  });

  it("支持 QuickTime AudioSampleEntry v1 (+44) 与 v2 (float64 采样率 +64 / 自定义 sizeOfStructOnly) 并跳过未知版本", () => {
    const makeEsds = (avgBps: number) =>
      isoBox(
        "esds",
        new Uint8Array([
          0,
          0,
          0,
          0,
          0x03,
          21,
          0,
          1,
          0,
          0x04,
          13,
          0x40,
          0x15,
          0,
          0,
          0,
          (avgBps >>> 24) & 0xff,
          (avgBps >>> 16) & 0xff,
          (avgBps >>> 8) & 0xff,
          avgBps & 0xff,
          (avgBps >>> 24) & 0xff,
          (avgBps >>> 16) & 0xff,
          (avgBps >>> 8) & 0xff,
          avgBps & 0xff,
        ]),
      );
    const wrapStsd = (entry: Uint8Array) =>
      concatBytes(
        isoBox("ftyp", ascii("qt  "), u32be(0)),
        isoBox(
          "moov",
          isoBox(
            "trak",
            isoBox(
              "mdia",
              isoBox(
                "minf",
                isoBox("stbl", isoBox("stsd", u32be(0), u32be(1), entry)),
              ),
            ),
          ),
        ),
      );

    // QuickTime v1：header 44 B，+8 version=1，+24 sampleRate=44100，+44 子 box esds (192 kbps)
    const v1Header = new Uint8Array(44);
    v1Header.set(u16be(1), 8);
    v1Header.set(u16be(44100), 24);
    const v1Parsed = parseIsoBmffMetadata(
      wrapStsd(isoBox("mp4a", v1Header, makeEsds(192_000))),
    );
    expect(v1Parsed).toEqual({ sampleRate: 44100, bitRate: 192 });

    // QuickTime v2：header 64 B，+8 version=2，+24 always65536 (1.0)，+28 sizeOfStructOnly=72，+32 float64 BE 96000，+64 btrt (320 kbps)
    const v2Header = new Uint8Array(64);
    v2Header.set(u16be(2), 8);
    v2Header.set(u32be(0x00010000), 24);
    v2Header.set(u32be(72), 28);
    new DataView(v2Header.buffer).setFloat64(32, 96000, false);
    const btrt320 = isoBox("btrt", u32be(0), u32be(320_000), u32be(320_000));
    const v2Parsed = parseIsoBmffMetadata(
      wrapStsd(isoBox("mp4a", v2Header, btrt320)),
    );
    expect(v2Parsed).toEqual({ sampleRate: 96000, bitRate: 320 });

    // QuickTime v2 自定义扩展 sizeOfStructOnly=80 -> 子 box 起点为 +72
    const v2ExtHeader = new Uint8Array(72);
    v2ExtHeader.set(u16be(2), 8);
    v2ExtHeader.set(u32be(0x00010000), 24);
    v2ExtHeader.set(u32be(80), 28);
    new DataView(v2ExtHeader.buffer).setFloat64(32, 48000, false);
    const v2ExtParsed = parseIsoBmffMetadata(
      wrapStsd(isoBox("mp4a", v2ExtHeader, makeEsds(256_000))),
    );
    expect(v2ExtParsed).toEqual({ sampleRate: 48000, bitRate: 256 });

    // 未知版本（如 version=3）跳过，不产生伪采样率
    const v3Header = new Uint8Array(64);
    v3Header.set(u16be(3), 8);
    v3Header.set(u16be(1), 24);
    expect(
      parseIsoBmffMetadata(wrapStsd(isoBox("mp4a", v3Header))),
    ).toBeUndefined();
  });
});

describe("FLAC 与 OGG / Opus 解析（共用 VorbisComment、前置 ID3v2、多页与截断保留）", () => {
  it("解析 FLAC（含前置 ID3v2 + STREAMINFO 时长/采样率/码率 + VORBIS_COMMENT + PICTURE 钩子）", () => {
    const leadingId3 = makeId3v2Tag(3, [
      makeId3v23Frame(
        "TIT2",
        concatBytes(new Uint8Array([3]), enc.encode("旧ID3标题")),
      ),
    ]);
    const streamInfo = makeFlacBlock(
      0,
      makeFlacStreamInfo(44100, 44100 * 200),
      false,
    );
    const vorbis = makeFlacBlock(
      4,
      makeVorbisCommentPayload("reference libFLAC", [
        "title=稻香",
        "ARTIST=周杰伦",
        "ALBUM=魔杰座",
      ]),
      false,
    );
    const pic = makeFlacBlock(
      6,
      makeFlacPicturePayload(3, "image/jpeg", "front", FAKE_JPEG),
      true,
    );
    const flac = concatBytes(
      leadingId3,
      ascii("fLaC"),
      streamInfo,
      vorbis,
      pic,
    );

    const parsed = parseFlacMetadata(flac, {
      includeCover: true,
      totalSize: 24_000_000 + flac.byteLength, // 24MB 音频帧 / 200s = 960 kbps
    });
    expect(parsed).toMatchObject({
      title: "稻香", // FLAC 原生 VORBIS_COMMENT 优先于前置 ID3v2
      artist: "周杰伦",
      album: "魔杰座",
      sampleRate: 44100,
      duration: 200,
      bitRate: 960,
    });
    expect(parsed?.cover?.mimeType).toBe("image/jpeg");
    expect(Array.from(parsed?.cover?.data ?? [])).toEqual(
      Array.from(FAKE_JPEG),
    );

    // 默认不带 cover
    const noCover = parseFlacMetadata(flac);
    expect(noCover?.cover).toBeUndefined();
  });

  it("FLAC VORBIS_COMMENT 截断时保留已读字段并安全丢弃截断的 PICTURE", () => {
    const streamInfo = makeFlacBlock(
      0,
      makeFlacStreamInfo(96000, 96000 * 120),
      false,
    );
    const fullVc = makeVorbisCommentPayload("libFLAC", [
      "TITLE=夜的第七章",
      "ARTIST=周杰伦",
      `METADATA_BLOCK_PICTURE=${"A".repeat(400)}`,
    ]);
    // 故意截断在第三条超大注释中间
    const cutVc = fullVc.subarray(0, fullVc.byteLength - 200);
    const vcHeader = concatBytes(
      new Uint8Array([4]),
      u24be(fullVc.byteLength),
      cutVc,
    );
    const truncatedFlac = concatBytes(ascii("fLaC"), streamInfo, vcHeader);

    const parsed = parseFlacMetadata(truncatedFlac, { includeCover: true });
    expect(parsed).toEqual({
      title: "夜的第七章",
      artist: "周杰伦",
      sampleRate: 96000,
      duration: 120,
    });
  });

  it("解析 OGG Vorbis 多页注释与标称码率，以及 OGG Opus 多页注释与截断保留", () => {
    // 1. OGG Vorbis：BOS 识别页 + 跨两页的 VorbisComment（含 255 lacing 续接）
    const vorbisId = concatBytes(
      new Uint8Array([0x01]),
      ascii("vorbis"),
      u32le(0), // version
      new Uint8Array([2]), // channels
      u32le(44100), // sampleRate
      u32le(0), // max
      u32le(160000), // nominal = 160 kbps
      u32le(0), // min
      new Uint8Array([0xb8, 0x01]),
    );
    const longFiller = `COMMENT=${"x".repeat(300)}`;
    const vorbisCommentPkt = concatBytes(
      new Uint8Array([0x03]),
      ascii("vorbis"),
      makeVorbisCommentPayload("Xiph Vorbis", [
        longFiller,
        "TITLE=红豆",
        "ARTIST=王菲",
        "ALBUM=唱游",
      ]),
      new Uint8Array([0x01]),
    );
    const page0 = makeOggPage({
      headerType: 0x02,
      serial: 1001,
      seq: 0,
      segments: [vorbisId],
    });
    // 将 vorbisCommentPkt 拆成两页：第 1 页末尾段长度 255（触发续接），第 2 页 headerType=0x01 续接
    const part1 = vorbisCommentPkt.subarray(0, 255);
    const part2 = vorbisCommentPkt.subarray(255);
    const page1 = makeOggPage({
      headerType: 0x00,
      serial: 1001,
      seq: 1,
      segments: [part1],
      lacingOverride: [255],
    });
    const page2 = makeOggPage({
      headerType: 0x01,
      serial: 1001,
      seq: 2,
      segments: [part2],
    });
    const oggVorbis = concatBytes(page0, page1, page2);

    expect(parseOggMetadata(oggVorbis)).toEqual({
      title: "红豆",
      artist: "王菲",
      album: "唱游",
      sampleRate: 44100,
      bitRate: 160,
    });

    // 2. OGG Opus：OpusHead + 多页 OpusTags 在末尾被截断仍保留已读字段
    const opusHead = concatBytes(
      ascii("OpusHead"),
      new Uint8Array([1, 2]), // version, channels
      new Uint8Array([0x38, 0x01]), // pre-skip
      u32le(48000), // inputSampleRate
      new Uint8Array([0, 0, 0]),
    );
    const opusTagsPkt = concatBytes(
      ascii("OpusTags"),
      makeVorbisCommentPayload("libopus", [
        "TITLE=富士山下",
        "ARTIST=陈奕迅",
        `METADATA_BLOCK_PICTURE=${"B".repeat(500)}`,
      ]),
    );
    const op0 = makeOggPage({
      headerType: 0x02,
      serial: 2002,
      seq: 0,
      segments: [opusHead],
    });
    const op1 = makeOggPage({
      headerType: 0x00,
      serial: 2002,
      seq: 1,
      segments: [opusTagsPkt.subarray(0, 255)],
      lacingOverride: [255],
    });
    const op2Full = makeOggPage({
      headerType: 0x01,
      serial: 2002,
      seq: 2,
      segments: [opusTagsPkt.subarray(255, 510), opusTagsPkt.subarray(510)],
      lacingOverride: [255, opusTagsPkt.byteLength - 510],
    });
    // 截断第二页后半段
    const oggOpusTruncated = concatBytes(op0, op1, op2Full.subarray(0, 80));

    expect(parseOggMetadata(oggOpusTruncated)).toEqual({
      title: "富士山下",
      artist: "陈奕迅",
      sampleRate: 48000,
    });

    // 直接测试 parseVorbisComment 畸形超长计数安全止步
    const badVc = concatBytes(u32le(0), u32le(0x7fffffff));
    expect(parseVorbisComment(badVc, 0, badVc.byteLength)).toEqual({});
  });
});

describe("probeContainerMetadata 受控 Range 拉取、截断、回退与尾读矩阵", () => {
  it("直连 CORS 206 成功不走代理；ID3v2 齐全时不发尾 Range", async () => {
    const mp3Head = concatBytes(
      makeId3v2Tag(3, [
        makeId3v23Frame(
          "TIT2",
          concatBytes(new Uint8Array([3]), enc.encode("简单爱")),
        ),
        makeId3v23Frame(
          "TPE1",
          concatBytes(new Uint8Array([3]), enc.encode("周杰伦")),
        ),
      ]),
      makeMpeg1L3Frame(192, 44100),
      makeMpeg1L3Frame(192, 44100),
    );
    const { response } = makeStreamResponse(206, [mp3Head], {
      "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/5000000`,
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
      {
        format: "mp3",
        corsProxy: "https://proxy.example.com/proxy?url=",
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://cdn.example.com/a1b2c3d4e5f6a7b8.mp3",
    );
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual({
      Range: `bytes=0-${CONTAINER_HEAD_MAX_BYTES - 1}`,
    });
    expect(tags).toMatchObject({
      title: "简单爱",
      artist: "周杰伦",
      bitRate: 192,
      sampleRate: 44100,
    });
  });

  it("无 CORS 时回退 SCF 代理（传 maxBytes），且大 MP3 缺 ID3v2 时仅尾读 128 B ID3v1", async () => {
    const headBytes = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBytes.set(makeMpeg1L3Frame(128, 44100), 0);
    headBytes.set(makeMpeg1L3Frame(128, 44100), 417);
    const totalSize = 4_000_000;
    const tailId3v1 = makeId3v1("Tail Track", "Tail Artist", "Tail Album");

    const proxyHead = makeStreamResponse(206, [headBytes], {
      "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
    });
    const proxyTail = makeStreamResponse(206, [tailId3v1], {
      "Content-Range": `bytes ${totalSize - ID3V1_TAIL_BYTES}-${totalSize - 1}/${totalSize}`,
    });

    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) // 直连 CORS 失败
      .mockResolvedValueOnce(proxyHead.response) // SCF 代理头读
      .mockResolvedValueOnce(proxyTail.response); // SCF 代理尾读 128 B（不再重复试失败的直连）
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://nocors.example.com/deadbeef1234.mp3",
      {
        format: "mp3",
        corsProxy: "https://scf.example.com/proxy?url=",
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe(
      `https://scf.example.com/proxy?url=${encodeURIComponent("https://nocors.example.com/deadbeef1234.mp3")}&maxBytes=${CONTAINER_HEAD_MAX_BYTES}`,
    );
    expect(fetchMock.mock.calls[2][0]).toBe(
      `https://scf.example.com/proxy?url=${encodeURIComponent("https://nocors.example.com/deadbeef1234.mp3")}&maxBytes=${ID3V1_TAIL_BYTES}`,
    );
    expect((fetchMock.mock.calls[2][1] as RequestInit).headers).toEqual({
      Range: `bytes=${totalSize - ID3V1_TAIL_BYTES}-${totalSize - 1}`,
    });
    expect(tags).toMatchObject({
      title: "Tail Track",
      artist: "Tail Artist",
      album: "Tail Album",
      bitRate: 128,
    });
  });

  it("代理回了 X-Final-Url：尾读经代理请求最终地址；头不是 http(s) 地址时仍请求原地址", async () => {
    const original = "https://short.example.com/dl/abc123";
    const finalUrl = "https://cdn2.example.com/real/song.mp3";
    const proxy = "https://scf.example.com/proxy?url=";
    const totalSize = 4_000_000;
    const headBytes = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBytes.set(makeMpeg1L3Frame(128, 44100), 0);
    headBytes.set(makeMpeg1L3Frame(128, 44100), 417);
    const tailId3v1 = makeId3v1("Final Track", "Final Artist");

    for (const [header, expectedTailTarget] of [
      [finalUrl, finalUrl],
      ["javascript:alert(1)", original],
    ] as const) {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch")) // 直连被拦
        .mockResolvedValueOnce(
          makeStreamResponse(206, [headBytes], {
            "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
            "X-Final-Url": header,
          }).response,
        )
        .mockResolvedValueOnce(
          makeStreamResponse(206, [tailId3v1], {
            "Content-Range": `bytes ${totalSize - ID3V1_TAIL_BYTES}-${totalSize - 1}/${totalSize}`,
          }).response,
        );
      vi.stubGlobal("fetch", fetchMock);

      const tags = await probeContainerMetadata(original, {
        format: "audio",
        contentType: "audio/mpeg",
        corsProxy: proxy,
      });

      expect(fetchMock, header).toHaveBeenCalledTimes(3);
      // 头读仍按原地址（格式判断、首次请求都不动）
      expect(fetchMock.mock.calls[1][0], header).toBe(
        `${proxy}${encodeURIComponent(original)}&maxBytes=${CONTAINER_HEAD_MAX_BYTES}`,
      );
      expect(fetchMock.mock.calls[2][0], header).toBe(
        `${proxy}${encodeURIComponent(expectedTailTarget)}&maxBytes=${ID3V1_TAIL_BYTES}`,
      );
      expect(tags, header).toMatchObject({
        title: "Final Track",
        artist: "Final Artist",
      });
    }
  });

  it("直连跟随了跳转：moov 在尾的 MP4 尾读直接请求 res.url（最终地址）", async () => {
    const original = "https://short.example.com/v/xyz789";
    const finalUrl = "https://cdn2.example.com/real/movie.mp4";
    const ftyp = isoBox("ftyp", ascii("isom"), u32be(0), ascii("isommp42"));
    const mdatPayloadSize = 5_000_000;
    const moov = isoBox(
      "moov",
      makeMvhdBox(61, 1000, 0),
      isoBox(
        "udta",
        isoBox(
          "meta",
          new Uint8Array([0, 0, 0, 0]),
          isoBox("hdlr", new Uint8Array(12)),
          isoBox("ilst", makeIlstTextAtom("©nam", "跳转后的片名")),
        ),
      ),
    );
    const moovOffset = ftyp.byteLength + 16 + mdatPayloadSize;
    const totalSize = moovOffset + moov.byteLength;
    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(isoLargeBox("mdat", mdatPayloadSize), ftyp.byteLength);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(
          206,
          [headBuf],
          {
            "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
          },
          finalUrl,
        ).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(206, [moov], {
          "Content-Range": `bytes ${moovOffset}-${totalSize - 1}/${totalSize}`,
        }).response,
      );
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(original, {
      format: "video",
      contentType: "video/mp4",
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(original);
    expect(fetchMock.mock.calls[1][0]).toBe(finalUrl);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual({
      Range: `bytes=${moovOffset}-${totalSize - 1}`,
    });
    expect(tags?.title).toBe("跳转后的片名");
    expect(tags?.duration).toBeCloseTo(61, 1);
  });

  it("非 faststart MP4/M4A（moov 在尾）补读 ≤64 KiB 尾部 Range 并解析 mvhd 与 ilst", async () => {
    const ftyp = isoBox("ftyp", ascii("isom"), u32be(0), ascii("isommp42"));
    const mdatPayloadSize = 5_000_000;
    const mdatHeader = isoLargeBox("mdat", mdatPayloadSize); // 64-bit largesize box!
    const moov = isoBox(
      "moov",
      makeMvhdBox(185.4, 1000, 0),
      isoBox(
        "udta",
        isoBox(
          "meta",
          new Uint8Array([0, 0, 0, 0]),
          isoBox("hdlr", new Uint8Array(12)),
          isoBox(
            "ilst",
            makeIlstTextAtom("\u00a9nam", "非快速启动影片"),
            makeIlstTextAtom("\u00a9ART", "测试作者"),
            makeIlstCoverAtom(FAKE_JPEG, 13),
          ),
        ),
      ),
    );

    const moovOffset = ftyp.byteLength + 16 + mdatPayloadSize;
    const totalSize = moovOffset + moov.byteLength;
    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(mdatHeader, ftyp.byteLength);

    const headRes = makeStreamResponse(206, [headBuf], {
      "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
    });
    const tailRes = makeStreamResponse(206, [moov], {
      "Content-Range": `bytes ${moovOffset}-${totalSize - 1}/${totalSize}`,
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(headRes.response)
      .mockResolvedValueOnce(tailRes.response);
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://cdn.example.com/random9876.mp4",
      {
        format: "mp4",
        includeCover: true,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual({
      Range: `bytes=${moovOffset}-${totalSize - 1}`,
    });
    expect(moov.byteLength).toBeLessThanOrEqual(CONTAINER_TAIL_MAX_BYTES);
    expect(tags?.title).toBe("非快速启动影片");
    expect(tags?.artist).toBe("测试作者");
    expect(tags?.duration).toBeCloseTo(185.4, 1);
    expect(tags?.cover?.mimeType).toBe("image/jpeg");
  });

  it("非 faststart MP4 的 moov 本身大于 64 KiB 时，仍从最后 64 KiB 定位 udta→meta→ilst", async () => {
    const ftyp = isoBox("ftyp", ascii("isom"), u32be(0));
    const mdatPayloadSize = 8_000_000;
    const mdatHeader = concatBytes(u32be(8 + mdatPayloadSize), ascii("mdat"));
    const udta = isoBox(
      "udta",
      isoBox(
        "meta",
        new Uint8Array([0, 0, 0, 0]),
        isoBox(
          "ilst",
          makeIlstTextAtom("\u00a9nam", "超大moov片名"),
          makeIlstTextAtom("\u00a9ART", "片尾作者"),
        ),
      ),
    );
    const moovSize = 100 * 1024; // 100 KiB > 64 KiB
    const moovOffset = ftyp.byteLength + 8 + mdatPayloadSize;
    const totalSize = moovOffset + moovSize;

    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(mdatHeader, ftyp.byteLength);

    // 尾部 64 KiB 前面是 trak 填充，末尾是 udta
    const tailBuf = new Uint8Array(CONTAINER_TAIL_MAX_BYTES);
    tailBuf.set(udta, CONTAINER_TAIL_MAX_BYTES - udta.byteLength);

    const headRes = makeStreamResponse(206, [headBuf], {
      "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
    });
    const tailRes = makeStreamResponse(206, [tailBuf], {
      "Content-Range": `bytes ${totalSize - CONTAINER_TAIL_MAX_BYTES}-${totalSize - 1}/${totalSize}`,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(headRes.response)
      .mockResolvedValueOnce(tailRes.response);
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://cdn.example.com/bigmoov.mp4",
      {
        format: "mp4",
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual({
      Range: `bytes=${totalSize - CONTAINER_TAIL_MAX_BYTES}-${totalSize - 1}`,
    });
    expect(tags).toEqual({
      title: "超大moov片名",
      artist: "片尾作者",
    });

    // QuickTime MOV 尾部 moov > 64 KiB 且使用 moov → meta → keys + ilst（无 udta）
    const qtKeyEntry = (name: string) => {
      const b = ascii(name);
      return concatBytes(u32be(8 + b.byteLength), ascii("mdta"), b);
    };
    const qtKeys = concatBytes(
      u32be(0),
      u32be(2),
      qtKeyEntry("com.apple.quicktime.title"),
      qtKeyEntry("com.apple.quicktime.artist"),
    );
    const makeQtItem = (index: number, value: string) => {
      const dataBox = isoBox("data", u32be(1), u32be(0), enc.encode(value));
      return concatBytes(u32be(8 + dataBox.byteLength), u32be(index), dataBox);
    };
    const qtMeta = isoBox(
      "meta",
      isoBox("hdlr", new Uint8Array(12)),
      isoBox("keys", qtKeys),
      isoBox(
        "ilst",
        makeQtItem(1, "MOV尾部片名"),
        makeQtItem(2, "MOV尾部作者"),
      ),
    );
    const movTailBuf = new Uint8Array(CONTAINER_TAIL_MAX_BYTES);
    movTailBuf.set(qtMeta, CONTAINER_TAIL_MAX_BYTES - qtMeta.byteLength);

    const movFetch = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(206, [headBuf], {
          "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
        }).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(206, [movTailBuf], {
          "Content-Range": `bytes ${totalSize - CONTAINER_TAIL_MAX_BYTES}-${totalSize - 1}/${totalSize}`,
        }).response,
      );
    vi.stubGlobal("fetch", movFetch);

    const movTags = await probeContainerMetadata(
      "https://cdn.example.com/bigmov.mov",
      {
        format: "mov",
      },
    );
    expect(movFetch).toHaveBeenCalledTimes(2);
    expect(movTags).toEqual({
      title: "MOV尾部片名",
      artist: "MOV尾部作者",
    });
  });

  it("上游无视 Range 回 200 OK：直连读满 256 KiB 立即 cancel()，不继续拉后续块且绝不发尾 Range", async () => {
    // 构造 8 个 64 KiB 块（共 512 KiB），仅前 4 块 = 256 KiB 应被读取
    const chunk0 = new Uint8Array(64 * 1024);
    chunk0.set(
      makeId3v2Tag(3, [
        makeId3v23Frame(
          "TIT2",
          concatBytes(new Uint8Array([3]), enc.encode("仅头部标题")),
        ),
      ]),
      0,
    );
    const chunks = [
      chunk0,
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
      new Uint8Array(64 * 1024),
    ];

    const stream200 = makeStreamResponse(200, chunks, {
      "Content-Length": String(10 * 1024 * 1024),
    });
    const fetchMock = vi.fn().mockResolvedValueOnce(stream200.response);
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://no-range.example.com/abc123456789.mp3",
      {
        format: "mp3",
      },
    );

    // 读满 256 KiB（4 块）后立即 cancel，绝不拉完整 8 块
    expect(stream200.cancelSpy).toHaveBeenCalledTimes(1);
    expect(stream200.pulls.count).toBeLessThanOrEqual(5);
    // 即使缺少 artist，因为上游回 200 无视 Range，严禁发尾部 128 B Range 请求！
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tags).toEqual({ title: "仅头部标题" });
  });

  it("小文件 200 完整读完直接内存解析 ID3v1 不发尾 Range；moov 跨 256 KiB 边界续读 ≤64 KiB 补全", async () => {
    // 1. 小 MP3（<256 KiB）无 ID3v2，200 读完整个文件，直接从内存末尾解析 ID3v1
    const smallMp3 = concatBytes(
      makeMpeg1L3Frame(192, 44100),
      makeMpeg1L3Frame(192, 44100),
      makeId3v1("Small Song", "Small Artist"),
    );
    const smallRes = makeStreamResponse(200, [smallMp3], {
      "Content-Length": String(smallMp3.byteLength),
    });
    const fetchMock1 = vi.fn().mockResolvedValueOnce(smallRes.response);
    vi.stubGlobal("fetch", fetchMock1);

    const smallTags = await probeContainerMetadata(
      "https://cdn.example.com/small.mp3",
      {
        format: "mp3",
      },
    );
    expect(fetchMock1).toHaveBeenCalledTimes(1);
    expect(smallTags).toMatchObject({
      title: "Small Song",
      artist: "Small Artist",
      bitRate: 192,
    });

    // 2. moov 始于 256 KiB 之前但 udta 跨出 256 KiB（剩余 ≤64 KiB）
    const ftyp = isoBox("ftyp", ascii("isom"), u32be(0));
    const padSize = CONTAINER_HEAD_MAX_BYTES - ftyp.byteLength - 128; // 让 moov 从 256KiB - 128 开始
    const freeBox = isoBox("free", new Uint8Array(padSize - 8));
    const moov = isoBox(
      "moov",
      makeMvhdBox(95, 1000, 0),
      isoBox("free", new Uint8Array(200)),
      isoBox(
        "udta",
        isoBox(
          "meta",
          u32be(0),
          isoBox(
            "ilst",
            makeIlstTextAtom("\u00a9nam", "跨界片名"),
            makeIlstTextAtom("\u00a9ART", "跨界作者"),
          ),
        ),
      ),
    );
    const fullFile = concatBytes(ftyp, freeBox, moov);
    expect(fullFile.byteLength).toBeGreaterThan(CONTAINER_HEAD_MAX_BYTES);

    const headSlice = fullFile.subarray(0, CONTAINER_HEAD_MAX_BYTES);
    const contSlice = fullFile.subarray(CONTAINER_HEAD_MAX_BYTES);
    const headRes = makeStreamResponse(206, [headSlice], {
      "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${fullFile.byteLength}`,
    });
    const contRes = makeStreamResponse(206, [contSlice], {
      "Content-Range": `bytes ${CONTAINER_HEAD_MAX_BYTES}-${fullFile.byteLength - 1}/${fullFile.byteLength}`,
    });
    const fetchMock2 = vi
      .fn()
      .mockResolvedValueOnce(headRes.response)
      .mockResolvedValueOnce(contRes.response);
    vi.stubGlobal("fetch", fetchMock2);

    const crossTags = await probeContainerMetadata(
      "https://cdn.example.com/cross.mp4",
      {
        format: "mp4",
      },
    );
    expect(fetchMock2).toHaveBeenCalledTimes(2);
    expect(crossTags).toEqual({
      title: "跨界片名",
      artist: "跨界作者",
      duration: 95,
    });

    // 3. faststart MP4 的 moov 跨越 256 KiB 且剩余 > 64 KiB（>320 KiB）：补读 moov 最后 64 KiB 并合并头部 mvhd 时长
    const largeMoovTotal = 360 * 1024;
    const largeMoovStart = ftyp.byteLength;
    const largeMoovEnd = largeMoovStart + largeMoovTotal;
    const largeFileTotal = largeMoovEnd + 1_000_000;
    const largeHead = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    largeHead.set(ftyp, 0);
    largeHead.set(u32be(largeMoovTotal), largeMoovStart);
    largeHead.set(ascii("moov"), largeMoovStart + 4);
    largeHead.set(makeMvhdBox(248, 1000, 0), largeMoovStart + 8);

    const endUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox(
          "ilst",
          makeIlstTextAtom("\u00a9nam", "超长Faststart片名"),
          makeIlstTextAtom("\u00a9ART", "超长作者"),
        ),
      ),
    );
    const largeMoovTail = new Uint8Array(CONTAINER_TAIL_MAX_BYTES);
    largeMoovTail.set(endUdta, CONTAINER_TAIL_MAX_BYTES - endUdta.byteLength);

    const expectedTailStart = largeMoovEnd - CONTAINER_TAIL_MAX_BYTES;
    const fetchMock3 = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(206, [largeHead], {
          "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${largeFileTotal}`,
        }).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(206, [largeMoovTail], {
          "Content-Range": `bytes ${expectedTailStart}-${largeMoovEnd - 1}/${largeFileTotal}`,
        }).response,
      );
    vi.stubGlobal("fetch", fetchMock3);

    const largeFaststartTags = await probeContainerMetadata(
      "https://cdn.example.com/huge-faststart.mp4",
      {
        format: "mp4",
      },
    );
    expect(fetchMock3).toHaveBeenCalledTimes(2);
    expect((fetchMock3.mock.calls[1][1] as RequestInit).headers).toEqual({
      Range: `bytes=${expectedTailStart}-${largeMoovEnd - 1}`,
    });
    expect(largeFaststartTags).toEqual({
      title: "超长Faststart片名",
      artist: "超长作者",
      duration: 248,
    });
  });

  it("≤256 KiB MP3 两种 206 场景均不丢 ID3v1：无暴露 Content-Range 内存直读 + 服务端分片限流尾读 128 B", async () => {
    // (a) 直连 CORS 206 未暴露 Content-Range（cr=undefined, reachedEof=true, len < 256 KiB）
    const smallMp3 = concatBytes(
      makeMpeg1L3Frame(192, 44100),
      makeMpeg1L3Frame(192, 44100),
      makeId3v1("NoCR Title", "NoCR Artist"),
    );
    const noCrFetch = vi
      .fn()
      .mockResolvedValueOnce(makeStreamResponse(206, [smallMp3], {}).response);
    vi.stubGlobal("fetch", noCrFetch);

    const noCrTags = await probeContainerMetadata(
      "https://cdn.example.com/nocr.mp3",
      {
        format: "mp3",
      },
    );
    expect(noCrFetch).toHaveBeenCalledTimes(1);
    expect(noCrTags).toMatchObject({
      title: "NoCR Title",
      artist: "NoCR Artist",
      bitRate: 192,
    });

    // (b) 服务端单次 206 上限截断（bytes 0-65535/200000，总长 <= 256 KiB）触发 128 B 尾读
    const cappedHead = new Uint8Array(65536);
    cappedHead.set(makeMpeg1L3Frame(128, 44100), 0);
    cappedHead.set(makeMpeg1L3Frame(128, 44100), 417);
    const totalSize = 200_000;
    const tailV1 = makeId3v1("Capped Title", "Capped Artist");
    const cappedFetch = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(206, [cappedHead], {
          "Content-Range": `bytes 0-65535/${totalSize}`,
        }).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(206, [tailV1], {
          "Content-Range": `bytes ${totalSize - ID3V1_TAIL_BYTES}-${totalSize - 1}/${totalSize}`,
        }).response,
      );
    vi.stubGlobal("fetch", cappedFetch);

    const cappedTags = await probeContainerMetadata(
      "https://cdn.example.com/capped200k.mp3",
      {
        format: "mp3",
      },
    );
    expect(cappedFetch).toHaveBeenCalledTimes(2);
    expect((cappedFetch.mock.calls[1][1] as RequestInit).headers).toEqual({
      Range: `bytes=${totalSize - ID3V1_TAIL_BYTES}-${totalSize - 1}`,
    });
    expect(cappedTags).toMatchObject({
      title: "Capped Title",
      artist: "Capped Artist",
      bitRate: 128,
    });
  });

  it("404 / 超预算 / 直播 / 非容器格式一律静默返回 undefined 且不抛错", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1. 直播流与非容器格式零网络请求
    expect(
      await probeContainerMetadata("https://cdn.example.com/live.mp3", {
        format: "mp3",
        isLive: true,
      }),
    ).toBeUndefined();
    expect(
      await probeContainerMetadata("https://cdn.example.com/a.m3u8", {
        format: "m3u8",
      }),
    ).toBeUndefined();
    expect(
      await probeContainerMetadata("https://cdn.example.com/a.webm", {
        format: "webm",
      }),
    ).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. 剩余预算 <= 0 零请求
    expect(
      await probeContainerMetadata("https://cdn.example.com/a.mp3", {
        format: "mp3",
        timeoutMs: 0,
      }),
    ).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();

    // 3. 404 不重试代理直接返回 undefined
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 404,
      headers: { get: () => null },
      body: { cancel: vi.fn(async () => {}) },
    } as unknown as Response);
    expect(
      await probeContainerMetadata("https://cdn.example.com/missing.mp3", {
        format: "mp3",
      }),
    ).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 4. 挂起请求超时静默返回 undefined
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );
    const pending = probeContainerMetadata(
      "https://slow.example.com/hang.flac",
      {
        format: "flac",
        timeoutMs: 300,
      },
    );
    await vi.advanceTimersByTimeAsync(300);
    expect(await pending).toBeUndefined();
  });
});

describe("Entry 9：只有头读把 404 / 410 交给 onGone", () => {
  const PROXY = "https://scf.example.com/proxy?url=";
  const proxyOf = (target: string, maxBytes: number) =>
    `${PROXY}${encodeURIComponent(target)}&maxBytes=${maxBytes}`;
  const blockedByBrowser = () => new TypeError("Failed to fetch");

  /** 256 KiB 头：两帧 128 kbps MPEG、没有 ID3v2，缺标题歌手时会补读 128 B 尾 */
  function mp3HeadWithoutTags(): Uint8Array {
    const head = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    head.set(makeMpeg1L3Frame(128, 44100), 0);
    head.set(makeMpeg1L3Frame(128, 44100), 417);
    return head;
  }

  it("头读直连拿到 404 / 410：回调实际状态码一次、不再经代理，结果照旧是 undefined", async () => {
    for (const status of [404, 410] as const) {
      const onGone = vi.fn();
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(makeStreamResponse(status, []).response);
      vi.stubGlobal("fetch", fetchMock);

      const tags = await probeContainerMetadata(
        "https://cdn.example.com/missing.mp3",
        { format: "mp3", corsProxy: PROXY, onGone },
      );

      expect(tags, String(status)).toBeUndefined();
      expect(onGone, String(status)).toHaveBeenCalledExactlyOnceWith(status);
      expect(fetchMock, String(status)).toHaveBeenCalledTimes(1);
    }
  });

  it("头读经代理拿到 404 / 410 不算失效（机房出口 geo-404）：不回调，直连被拦或直连 403 后照旧停在这一层", async () => {
    const target = "https://nocors.example.com/movie.mp4";
    for (const [direct, status] of [
      ["reject", 404],
      ["reject", 410],
      [403, 410],
    ] as const) {
      const label = `${direct} → ${status}`;
      const onGone = vi.fn();
      const fetchMock = vi.fn();
      if (direct === "reject") {
        fetchMock.mockRejectedValueOnce(blockedByBrowser());
      } else {
        fetchMock.mockResolvedValueOnce(
          makeStreamResponse(direct, []).response,
        );
      }
      fetchMock.mockResolvedValueOnce(makeStreamResponse(status, []).response);
      vi.stubGlobal("fetch", fetchMock);

      const tags = await probeContainerMetadata(target, {
        format: "mp4",
        corsProxy: PROXY,
        onGone,
      });

      // 经代理（机房出口 IP）拿到的 404 / 410 可能是 geo-404：不判失效、不回调，探测照旧返回 undefined
      expect(tags, label).toBeUndefined();
      expect(onGone, label).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls[1][0], label).toBe(
        proxyOf(target, CONTAINER_HEAD_MAX_BYTES),
      );
    }
  });

  it("头读 416、403 / 5xx、直连与代理都 reject：都不回调", async () => {
    const cases: Array<[string, () => ReturnType<typeof vi.fn>]> = [
      [
        "416",
        () =>
          vi.fn().mockResolvedValueOnce(makeStreamResponse(416, []).response),
      ],
      [
        "403 → 403",
        () =>
          vi
            .fn()
            .mockResolvedValueOnce(makeStreamResponse(403, []).response)
            .mockResolvedValueOnce(makeStreamResponse(403, []).response),
      ],
      [
        "reject → 500",
        () =>
          vi
            .fn()
            .mockRejectedValueOnce(blockedByBrowser())
            .mockResolvedValueOnce(makeStreamResponse(500, []).response),
      ],
      [
        "reject → reject",
        () =>
          vi
            .fn()
            .mockRejectedValueOnce(blockedByBrowser())
            .mockRejectedValueOnce(blockedByBrowser()),
      ],
    ];
    for (const [label, makeFetch] of cases) {
      const onGone = vi.fn();
      vi.stubGlobal("fetch", makeFetch());
      const tags = await probeContainerMetadata(
        "https://cdn.example.com/a.flac",
        { format: "flac", corsProxy: PROXY, onGone },
      );
      expect(tags, label).toBeUndefined();
      expect(onGone, label).not.toHaveBeenCalled();
    }
  });

  it("MP3 尾读打到跳转后的最终地址（直连 res.url / 代理 X-Final-Url）拿到 404 / 410：不回调，头读解析出的照常返回", async () => {
    const original = "https://short.example.com/dl/abc123.mp3";
    const finalUrl = "https://cdn2.example.com/signed/once.mp3?sig=1";
    const totalSize = 4_000_000;
    const headRange = `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`;

    for (const status of [404, 410]) {
      // 直连跟随了跳转：尾读直接请求 res.url
      const onGoneDirect = vi.fn();
      const directFetch = vi
        .fn()
        .mockResolvedValueOnce(
          makeStreamResponse(
            206,
            [mp3HeadWithoutTags()],
            { "Content-Range": headRange },
            finalUrl,
          ).response,
        )
        .mockResolvedValueOnce(makeStreamResponse(status, []).response);
      vi.stubGlobal("fetch", directFetch);

      const directTags = await probeContainerMetadata(original, {
        format: "mp3",
        corsProxy: PROXY,
        onGone: onGoneDirect,
      });
      expect(directFetch, `direct ${status}`).toHaveBeenCalledTimes(2);
      expect(directFetch.mock.calls[1][0], `direct ${status}`).toBe(finalUrl);
      expect(onGoneDirect, `direct ${status}`).not.toHaveBeenCalled();
      expect(directTags, `direct ${status}`).toMatchObject({ bitRate: 128 });

      // 代理跟随了跳转：尾读经代理请求 X-Final-Url
      const onGoneProxy = vi.fn();
      const proxyFetch = vi
        .fn()
        .mockRejectedValueOnce(blockedByBrowser())
        .mockResolvedValueOnce(
          makeStreamResponse(206, [mp3HeadWithoutTags()], {
            "Content-Range": headRange,
            "X-Final-Url": finalUrl,
          }).response,
        )
        .mockResolvedValueOnce(makeStreamResponse(status, []).response);
      vi.stubGlobal("fetch", proxyFetch);

      const proxyTags = await probeContainerMetadata(original, {
        format: "mp3",
        corsProxy: PROXY,
        onGone: onGoneProxy,
      });
      expect(proxyFetch, `proxy ${status}`).toHaveBeenCalledTimes(3);
      expect(proxyFetch.mock.calls[2][0], `proxy ${status}`).toBe(
        proxyOf(finalUrl, ID3V1_TAIL_BYTES),
      );
      expect(onGoneProxy, `proxy ${status}`).not.toHaveBeenCalled();
      expect(proxyTags, `proxy ${status}`).toMatchObject({ bitRate: 128 });
    }
  });

  it("MP4 的三种补读（moov 跨界续读、超长 moov 尾段、moov 在文件尾）拿到 404 / 410：都不回调", async () => {
    const ftyp = isoBox("ftyp", ascii("isom"), u32be(0));
    const udta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox("ilst", makeIlstTextAtom("©nam", "片名")),
      ),
    );

    // 1. moov 始于头部、跨出 256 KiB 不到 64 KiB：续读
    const pad = isoBox(
      "free",
      new Uint8Array(CONTAINER_HEAD_MAX_BYTES - ftyp.byteLength - 128 - 8),
    );
    const crossMoov = isoBox(
      "moov",
      makeMvhdBox(95, 1000, 0),
      isoBox("free", new Uint8Array(200)),
      udta,
    );
    const crossFile = concatBytes(ftyp, pad, crossMoov);
    const crossHead = crossFile.subarray(0, CONTAINER_HEAD_MAX_BYTES);

    // 2. faststart 但 moov 超长（剩余 > 64 KiB）：补读 moov 最后 64 KiB
    const largeMoovTotal = 360 * 1024;
    const largeTotal = ftyp.byteLength + largeMoovTotal + 1_000_000;
    const largeHead = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    largeHead.set(ftyp, 0);
    largeHead.set(u32be(largeMoovTotal), ftyp.byteLength);
    largeHead.set(ascii("moov"), ftyp.byteLength + 4);
    largeHead.set(makeMvhdBox(248, 1000, 0), ftyp.byteLength + 8);

    // 3. moov 在文件尾：尾读
    const mdatPayload = 5_000_000;
    const tailTotal = ftyp.byteLength + 16 + mdatPayload + 4096;
    const tailHead = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    tailHead.set(ftyp, 0);
    tailHead.set(isoLargeBox("mdat", mdatPayload), ftyp.byteLength);

    const cases: Array<[string, Uint8Array, number]> = [
      ["续读", crossHead, crossFile.byteLength],
      ["超长 moov 尾段", largeHead, largeTotal],
      ["moov 在文件尾", tailHead, tailTotal],
    ];
    for (const [label, head, total] of cases) {
      for (const status of [404, 410]) {
        const onGone = vi.fn();
        const fetchMock = vi
          .fn()
          .mockResolvedValueOnce(
            makeStreamResponse(206, [head], {
              "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${total}`,
            }).response,
          )
          .mockResolvedValueOnce(makeStreamResponse(status, []).response);
        vi.stubGlobal("fetch", fetchMock);

        await probeContainerMetadata("https://cdn.example.com/movie.mp4", {
          format: "mp4",
          corsProxy: PROXY,
          onGone,
        });

        expect(fetchMock, `${label} ${status}`).toHaveBeenCalledTimes(2);
        expect(onGone, `${label} ${status}`).not.toHaveBeenCalled();
      }
    }
  });
});

describe("Entry 7：includeCover 严守零额外请求红线", () => {
  it("M4A 超长 moov（剩余 > 64 KiB）头部已有标题与歌手但缺封面：includeCover: true 不多发尾读", async () => {
    const ftyp = isoBox("ftyp", ascii("M4A "), u32be(0), ascii("M4A isom"));
    const headUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox(
          "ilst",
          makeIlstTextAtom("©nam", "头部曲名"),
          makeIlstTextAtom("©ART", "头部歌手"),
        ),
      ),
    );
    const largeMoovTotal = 360 * 1024;
    const largeMoovStart = ftyp.byteLength;
    const largeMoovEnd = largeMoovStart + largeMoovTotal;
    const totalSize = largeMoovEnd + 1_000_000;

    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(u32be(largeMoovTotal), largeMoovStart);
    headBuf.set(ascii("moov"), largeMoovStart + 4);
    const mvhd = makeMvhdBox(210, 1000, 0);
    headBuf.set(mvhd, largeMoovStart + 8);
    headBuf.set(headUdta, largeMoovStart + 8 + mvhd.byteLength);

    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeStreamResponse(206, [headBuf], {
        "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
      }).response,
    );
    vi.stubGlobal("fetch", fetchMock);

    const tags = await probeContainerMetadata(
      "https://cdn.example.com/big-moov.m4a",
      {
        format: "m4a",
        includeCover: true,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tags).toEqual({
      title: "头部曲名",
      artist: "头部歌手",
      duration: 210,
    });
    expect(tags?.cover).toBeUndefined();
  });

  it("M4A 本来就会补读的范围内（超长 moov 缺歌手尾读 / 跨 256 KiB ≤64 KiB 续读）includeCover: true 仍带出封面", async () => {
    const ftyp = isoBox("ftyp", ascii("M4A "), u32be(0), ascii("M4A isom"));

    // 1. 超长 moov（剩余 > 64 KiB）头部只有标题缺歌手 → 本来就会补读尾 64 KiB，同时带出 covr
    const headOnlyTitle = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox("ilst", makeIlstTextAtom("©nam", "仅标题")),
      ),
    );
    const largeMoovTotal = 360 * 1024;
    const largeMoovStart = ftyp.byteLength;
    const largeMoovEnd = largeMoovStart + largeMoovTotal;
    const totalSize = largeMoovEnd + 1_000_000;
    const headBuf = new Uint8Array(CONTAINER_HEAD_MAX_BYTES);
    headBuf.set(ftyp, 0);
    headBuf.set(u32be(largeMoovTotal), largeMoovStart);
    headBuf.set(ascii("moov"), largeMoovStart + 4);
    headBuf.set(headOnlyTitle, largeMoovStart + 8);

    const tailUdta = isoBox(
      "udta",
      isoBox(
        "meta",
        u32be(0),
        isoBox(
          "ilst",
          makeIlstTextAtom("©ART", "尾段歌手"),
          makeIlstCoverAtom(FAKE_JPEG, 13),
        ),
      ),
    );
    const tailSlice = new Uint8Array(CONTAINER_TAIL_MAX_BYTES);
    tailSlice.set(tailUdta, CONTAINER_TAIL_MAX_BYTES - tailUdta.byteLength);
    const tailStart = largeMoovEnd - CONTAINER_TAIL_MAX_BYTES;

    const tailFetch = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(206, [headBuf], {
          "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${totalSize}`,
        }).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(206, [tailSlice], {
          "Content-Range": `bytes ${tailStart}-${largeMoovEnd - 1}/${totalSize}`,
        }).response,
      );
    vi.stubGlobal("fetch", tailFetch);

    const tailTags = await probeContainerMetadata(
      "https://cdn.example.com/miss-artist.m4a",
      {
        format: "m4a",
        includeCover: true,
      },
    );
    expect(tailFetch).toHaveBeenCalledTimes(2);
    expect(tailTags?.title).toBe("仅标题");
    expect(tailTags?.artist).toBe("尾段歌手");
    expect(tailTags?.cover?.mimeType).toBe("image/jpeg");
    expect(tailTags?.cover?.data).toEqual(FAKE_JPEG);

    // 2. moov 跨 256 KiB 边界且剩余 ≤64 KiB → 本来就会续读补全，同时带出 covr
    const padSize = CONTAINER_HEAD_MAX_BYTES - ftyp.byteLength - 128;
    const freeBox = isoBox("free", new Uint8Array(padSize - 8));
    const crossMoov = isoBox(
      "moov",
      makeMvhdBox(180, 1000, 0),
      isoBox("free", new Uint8Array(200)),
      isoBox(
        "udta",
        isoBox(
          "meta",
          u32be(0),
          isoBox(
            "ilst",
            makeIlstTextAtom("©nam", "跨界音频"),
            makeIlstTextAtom("©ART", "跨界歌手"),
            makeIlstCoverAtom(FAKE_PNG, 14),
          ),
        ),
      ),
    );
    const crossFile = concatBytes(ftyp, freeBox, crossMoov);
    const contFetch = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(
          206,
          [crossFile.subarray(0, CONTAINER_HEAD_MAX_BYTES)],
          {
            "Content-Range": `bytes 0-${CONTAINER_HEAD_MAX_BYTES - 1}/${crossFile.byteLength}`,
          },
        ).response,
      )
      .mockResolvedValueOnce(
        makeStreamResponse(
          206,
          [crossFile.subarray(CONTAINER_HEAD_MAX_BYTES)],
          {
            "Content-Range": `bytes ${CONTAINER_HEAD_MAX_BYTES}-${crossFile.byteLength - 1}/${crossFile.byteLength}`,
          },
        ).response,
      );
    vi.stubGlobal("fetch", contFetch);

    const contTags = await probeContainerMetadata(
      "https://cdn.example.com/cross.m4a",
      {
        format: "m4a",
        includeCover: true,
      },
    );
    expect(contFetch).toHaveBeenCalledTimes(2);
    expect(contTags?.title).toBe("跨界音频");
    expect(contTags?.artist).toBe("跨界歌手");
    expect(contTags?.cover?.mimeType).toBe("image/png");
    expect(contTags?.cover?.data).toEqual(FAKE_PNG);
  });
});
