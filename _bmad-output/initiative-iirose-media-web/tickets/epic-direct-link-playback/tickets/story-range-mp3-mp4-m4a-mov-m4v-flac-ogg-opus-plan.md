---
title: '零依赖二进制容器 Range 元数据解析（MP3 / MP4 / M4A / MOV / M4V / FLAC / OGG / Opus）'
type: 'feature'
ticket: 4
created: '2026-11-27'
status: 'built'
baseline_revision: '06576f7978c8aa94c6a0b373cdd3873fcad7a67e'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 直链为随机路径名且无响应头文件名时，文本层无法获取真实歌名/片名、歌手与容器码率/时长兜底，也缺供 Entry 7 复用的内嵌封面字节提取钩子。

**Approach:** 零依赖实现纯前端轻量 `Range` 拉取与四类容器解析器（MP3、ISO BMFF MP4/M4A/MOV/M4V、FLAC、OGG/OGA/Opus），在共享 8s 剩余预算内注入 Entry 3 的 `containerTags` 优先级位并预留 `APIC`/`covr`/`PICTURE` 封面字节钩子，失败/超时静默降级。

## Boundaries & Constraints

**Always:**
- 零新依赖；仅读头部 ≤256 KiB、必要时尾读 ≤64 KiB，直连 `200` 流式截断、代理传 `maxBytes`，绝不下整文件。
- 共享 8s 总预算；容器探测超时/网络/格式错一律静默返回 `undefined` 降级，不弹超时错、不阻塞起播。
- 跳过 `isLive: true` 与非容器格式（`m3u8`/`flv`/`webm`/`weba`/`wav`/`aac`/`mkv`）；保持 `@` 同步防泄露、既有平台与 Entry 3 优先级不变。
- `containerTags.duration` 仅作 `probeResult.duration <= 0` 兜底；解析器须防越界读与死循环。

**Never:**
- 不改 `MediaData.cover` 传输（不做 Entry 5 默认封面替换，不发 Entry 7 WebP DataURL）。
- 不对无视 `Range` 回 `200` 的源发尾 Range；单测不触发真实外网请求。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Range/截断 | CORS 206、无 CORS 退 SCF、上游无视 `Range` 回 `200`、404/超预算 | 直连优先退 SCF（带 `maxBytes`）；直连 `200` 读满 256 KiB 立即 `cancel()`；不发无效尾 Range | 404/超时/异常回 `undefined` |
| MP3 | ID3v2.2/2.3/2.4（`TIT2`/`TPE1`/`TALB`/`APIC`）、MPEG 帧头、缺 ID3v2 时尾 128 B ID3v1 | 读标题/歌手/专辑/码率与可选 `APIC`；仅缺标题或歌手且文件 >256 KiB 时尾读 128 B | 坏帧长/截断安全停 |
| ISO BMFF | faststart `moov` 在头、非 faststart `moov` 在尾、`mvhd`、`udta→meta→ilst`（`©nam`/`©ART`/`©alb`/`covr`） | 读标题/歌手/专辑、`mvhd` 时长兜底与可选 `covr`；`moov` 在尾时补读 ≤64 KiB | `size===0` 或 `<header` 止步 |
| FLAC/OGG | FLAC `STREAMINFO`+`VORBIS_COMMENT`+`PICTURE`（含前置 ID3v2）；OGG Vorbis/Opus 多页头注释 | 共用 VorbisComment 读 `TITLE`/`ARTIST`/`ALBUM`；读 FLAC 时长/采样率/码率与 `PICTURE`、Vorbis 标称码率 | 截断保留已读字段 |
| 管线/降级 | 随机名 MP3/M4A/FLAC/MP4 经 `Analysis` vs 直播/超预算/损坏二进制 | 卡片与 `&1` 呈容器标题/歌手/码率与时长兜底（用户标题仍最高）；失败/直播零报错降级 | 不弹超时错正常起播 |

</frozen-after-approval>

## Code Map

- `src/tools/directMediaMetadata.ts` -- 扩展 `DirectMediaContainerTags` 增 `duration?: number`、`sampleRate?: number`、`cover?: DirectMediaEmbeddedCover`
- `src/tools/containerMetadata.ts`（新增）-- 受控 `Range` 拉取器（直连流式 256 KiB 截断 → SCF `maxBytes` 回退 + ≤64 KiB 尾读）与 MP3/ISO BMFF/FLAC/OGG-Opus 解析器及 `APIC`/`covr`/`PICTURE` 钩子
- `src/tools/containerMetadata.test.ts`（新增）-- 合成二进制样本覆盖 4 类容器、尾 `moov`/ID3v1、封面钩子、畸形防死循环、直连 `200` 截断与代理/超时降级
- `src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts` -- `Analysis` 共享 8s 预算调 `probeContainerMetadata`（`includeCover: false`）传给 `buildDirectMediaData`（补 `containerTags.duration` 兜底）；补端到端文案断言（`AGENTS.md:118`）并隔离既有单测 `fetch`

## Tasks & Acceptance

**Execution:**
- [x] `src/tools/directMediaMetadata.ts` -- 扩展 `DirectMediaContainerTags` 增加 `duration`/`sampleRate`/`cover` 契约 -- 对接兜底与 Entry 7 钩子
- [x] `src/tools/containerMetadata.ts` & `.test.ts` -- 实现受控 `Range` 拉取、四类二进制解析与封面钩子及矩阵单测 -- 落地零依赖容器元数据核心
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts` -- 接入共享 8s 预算探测、时长兜底与端到端文案测试 -- 贯通 `@` 直链二进制标签展示

**Acceptance Criteria:**
- Given 真站媒体分享房 `@` 点播无意义随机名且带内嵌标签的 MP3、M4A、FLAC、MP4 直链，when 检查卡片 DOM、侧栏与网络请求，then 展示真实标题与歌手/作者，且仅拉取少量头/尾 `Range` 字节段而非整文件；失败/不支持/超预算静默降级，网易云/B 站/`@词`/私聊防泄露无回归。

## Implementation Notes

- **契约扩展（`src/tools/directMediaMetadata.ts`）**：新增 `DirectMediaEmbeddedCover`（`{ data: Uint8Array; mimeType: string }`），扩展 `DirectMediaContainerTags` 增加 `duration`、`sampleRate` 与 `cover`（供时长兜底与 Entry 7 封面钩子复用）。
- **零依赖二进制容器解析与受控 `Range` 拉取（`src/tools/containerMetadata.ts` & `.test.ts`）**：
  - `resolveContainerFamily` 覆盖 MP3、ISO BMFF（MP4/M4A/MOV/M4V）、FLAC、OGG/OGA/Opus（含无扩展名按 MIME 识别），显式跳过直播流与非容器格式。
  - 头部固定 `Range: bytes=0-262143`（≤256 KiB），直连优先且遇上游无视 `Range` 回 `200` 时经 `ReadableStream` 读满 256 KiB 立即 `reader.cancel()` 并标记 `supportsRange = false` 禁发尾读；无 CORS 回退腾讯 SCF 代理并带 `maxBytes`；尾读上限 ≤64 KiB（MP3 缺标题/歌手尾读 128 B ID3v1，非 faststart MP4/M4A 补读尾部/跨界 `moov`）。404/410/416、超时、网络或格式错误一律静默返回 `undefined`。
  - 实现防越界/防死循环的四类解析器及可选 `includeCover` 封面字节钩子（MP3 `APIC`/`PIC`、ISO BMFF `covr`、FLAC `PICTURE`，截断不输出坏图），配套 18 项合成二进制单测覆盖矩阵全 5 行。
- **管线接线（`src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts`）**：`Analysis` 与 `probeDirectMedia` 共享 8 秒总预算，仅对非直播可播直链在剩余预算内调用 `probeContainerMetadata(..., { includeCover: false })`；`buildDirectMediaData` 仅在 `probeResult.duration <= 0` 时采用 `containerTags.duration` 兜底，不改变封面传输；`beforeEach` 隔离 `fetch` 并补齐端到端卡片/`&1` 文案断言。
- **验证结果**：
  - `npm test`（100 文件 / 1712 用例）与 `npm run build`（`dist/bundle.js` 524.35 kB）全绿通过；
  - 真站媒体分享房 `Forestia`（`5b7ab839ad055`）实测通过：4.37 MB 非 faststart 无 CORS MP4（`media.w3.org/.../sintel/trailer.mp4`）经香港 SCF 仅拉取 `262,144 B` 头 + `39,456 B` 尾 `moov`，卡片与侧栏展示 `Sintel Trailer` / `Durian Open Movie Team` / `1080`；8.94 MB 无 CORS MP3（`SoundHelix-Song-1.mp3`）经 SCF 仅拉取 `262,144 B` 头 + `128 B` 尾，识别 `SoundHelix` / `192` kbps；真实 MP3（`silence-44-s.mp3`）与 FLAC（`silence-44-s.flac`）卡片均展示 `Silence` / `piman`；真实 M4A（`has-tags.m4a`）识别 `Test Artist`；1.2 MB 随机名非 faststart M4A（`a1b2c3d4e5f6a7b8.m4a`）仅拉取 `262,144 B` 头 + `223 B` 尾 `moov`，卡片展示 `晴天` / `周杰伦` 并以 `mvhd` 时长 `195s` 兜底；`@` 同步防泄露（`ret: false` + 立即清空）与 `@周杰伦` 搜索无回归；事后经宿站 `cut all` 清空队列并切回大厅 `5ce6a4b520a90`。

## Plan Change Log

## Review Triage Log

Pass 1 (`quick`): 0 high, 7 medium, 1 low, 0 false, 0 maybe-false — all 8 routed to `patch`.

| # | Location | Verdict | Route | Verified Evidence |
|---|----------|---------|-------|-------------------|
| 1 | `src/tools/containerMetadata.ts:336-354` | `medium` | `patch` | Confirmed: `resolveContainerFamily` checks `mime.includes("mpeg")` without guarding `audio/`, so extensionless `video/mpeg` / `video/x-mpeg` (`format: "video"`) is misclassified as `"mp3"` and fetches/parses video bytes as MP3. |
| 2 | `src/tools/containerMetadata.ts:2186-2203, 2373-2386` | `medium` | `patch` | Confirmed: on explicit `.mp3` (`<=256 KiB`), a direct CORS `206` without exposed `Content-Range` yields `isCompleteFile=false` and `fileExceedsHead=false`, dropping ID3v1; also a server-capped `206` chunk (`0-65535/200000`) skips tail ID3v1 due to redundant `head.totalSize > CONTAINER_HEAD_MAX_BYTES`. |
| 3 | `src/tools/containerMetadata.ts:1505-1548` | `medium` | `patch` | Confirmed: `walkMoovContainer` parses `udta`/`meta`/`mvhd` at any recursion `depth` instead of `depth === 0`, allowing early `trak → udta`/`meta` to write first and shadow movie-level `moov → udta → meta → ilst`. |
| 4 | `src/tools/containerMetadata.ts:1243-1273` | `medium` | `patch` | Confirmed: `parseStsdAudioInfo` uses hardcoded v0 offsets (`+24` sampleRate, `+28` child boxes), missing `esds`/`btrt` on QuickTime Sound Sample Description v1 (`+44`) and reading bogus `sampleRate = 1` (`0x00010000`) while missing child boxes (`+64`) on v2 (float64 sampleRate at `+32`). |
| 5 | `src/tools/containerMetadata.ts:1675-1693` | `medium` | `patch` | Confirmed: `parseIsoTailSlice` step 4 scans only `"udta"` and `"ilst"`, skipping `"meta"`, so QuickTime `.mov` with trailing `moov > 64 KiB` using `moov → meta → keys + ilst` loses `qtKeys` and drops all `com.apple.quicktime.*` tags. |
| 6 | `src/tools/containerMetadata.ts:1288-1298` | `medium` | `patch` | Confirmed: `parseIlstDataAtom` checks `child.boxEnd > bytes.length` instead of `child.boxEnd > itemEnd`, so a `data` box exceeding its parent `covr` box (`itemEnd < bytes.length`) bypasses `!dataAtom.truncated` and emits partial cover bytes. |
| 7 | `src/tools/containerMetadata.ts:2425-2458` | `medium` | `patch` | Confirmed: faststart MP4 with `moov` starting inside 256 KiB and extending `> 64 KiB` past 256 KiB (`remain > CONTAINER_TAIL_MAX_BYTES`) returns early without fetching the last `<= 64 KiB` of `moov` (ending at known `moovEnd`) via `parseIsoTailSlice`, losing trailing `udta`/`ilst`. |
| 8 | `src/tools/containerMetadata.ts:845-848` | `low` | `patch` | Confirmed: MPEG Layer I length computes `Math.floor(((12 * bitRate * 1000) / sampleRate + padding) * 4)` instead of `(Math.floor((12 * bitRate * 1000) / sampleRate) + padding) * 4`, misaligning 4-byte slot frame lengths (e.g. 139 vs 136). Direct 1-line correction. |

## Verification

**Commands:**
- `npm test && npm run build` -- expected: 退出码 0

**Manual checks (if no CLI):**
- 真站媒体分享房实测带内嵌标题与歌手的随机名 MP3、M4A、FLAC、MP4 直链，核对 `div.msgholderBox` 卡片、侧栏与网络请求字节量，事后 `cut all` 清空队列。
