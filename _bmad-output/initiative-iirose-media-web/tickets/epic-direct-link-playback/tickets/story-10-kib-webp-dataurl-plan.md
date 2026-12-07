---
title: "聊天卡片真预览图与音频内嵌封面提取（≤ 10 KiB WebP DataURL）"
type: "feature"
ticket: 7
created: "2026-12-06"
status: "built"
baseline_revision: "5dff5029cbbfaaf2407021a2eaf287b663ab8ab9"
route: "full"
route_source: "auto"
risk: "medium"
review: "quick"
review_source: "pinned"
lenses_ran:
  - "quick"
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `@` 点播直链时，即使音频文件自带内嵌封面或视频源站开放跨域，聊天卡片仍只显示三态默认封面；宿站播放头像与歌单会强行给封面拼 `"http"` 前缀，直接替换 `cover` 会导致 `data:` 破图。

**Approach:** 分离聊天卡片专用封面 `cardCover` 与播放封面 `cover`（恒为三态默认 HTTPS 封面）。非静默档且浏览器支持导出 WebP 时，复用 13.4 已读范围内的音频内嵌封面（MP3 / M4A / FLAC）或对允许跨域的视频（MP4 / WebM / M4V / MOV / MKV / HLS）本地抽帧，居中裁切为正方形并逐级压成 `≤ 10240` 字符的 WebP DataURL；提取最多等 3 秒（且不超过 8 秒总预算），取不到时静默回退默认封面，再与 `&1` 一同发出。

## Boundaries & Constraints

**Always:**

- `cardCover` 仅用于聊天卡片 `m`；`&1` 的 `c`、房间歌单与「最近点播」永远只用 `cover`（三态默认 HTTPS 封面），绝不出现 `data:` 或 `blob:`。
- 裁切与压缩：居中裁成正方形，起点 `min(240, 短边)`（不放大），沿 `[240,0.72] → [240,0.55] → [200,0.50] → [160,0.50] → [128,0.45] → [96,0.45]` 降档取首张 `data:image/webp` 且 `length <= 10240` 的结果；最后一档仍超或导出非 `data:image/webp` 时回退默认封面。
- 零额外请求读封面：MP3 / M4A / FLAC 仅复用 13.4 本来就会读的范围（头 256 KiB 及 M4A 为读标签本来会补读的 `moov` 段）；`containerMetadata.ts` 移除「仅因缺封面单独补读超大 `moov` 尾段」条件。
- 视频抽帧仅支持 `mp4` / `webm` / `m4v` / `mov` / `mkv` / `m3u8`；用 `crossOrigin="anonymous"` 直连原 URL（HLS 复用宿站 `Hls`），点播 seek 至 `min(2, duration * 0.1)` 秒避开第 0 秒黑帧，直播取首帧可解码画面；画面宽高为 0 时回退。
- 预算与清理：提取独立封顶 `min(3000ms, 剩余 8 秒总预算)`，超时、错误或完成后立即销毁临时 `Hls` 实例、清空 `<video>` `src` 并 `load()`、释放 ObjectURL，确保发出后不再有抽帧请求与残留节点。
- 发送时序：等预览图完成或到预算上限后再把卡片与 `&1` 一起发（卡片在前）；提取在 `Announce.runSingleAnnounce` 之外执行，不破坏并行「批量总结」批次的逐卡抑制。
- 静默档（`announceMode === "silent"`）或浏览器导不出 WebP（开始前用 `1×1` 画布检测一次）时跳过提取与封面解码，`&1` 零等待照常发出。

**Never:**

- 不调用宿站图床（`Utils.uploadImg` 等）上传预览图；不经 CORS 代理加载视频抽帧；不对 FLV 抽帧；不改压 JPEG。
- 不改变 13.9 的拦截规则（无跨域 HLS/FLV、404/410、不支持格式仍直接拦下）。
- 不改变网易云、B 站、电台的点播报文、8 秒探测超时提示与 `@` 同步防泄露契约。

## I/O & Edge-Case Matrix

| Scenario                    | Input / State                                                                | Expected Output / Behavior                                                                                    | Error Handling                                                                      |
| --------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 音频内嵌封面                | `card`/`summary` 档，MP3 / M4A / FLAC 已读范围内含封面，浏览器支持 WebP      | `cardCover` 为 `data:image/webp;...`（`<= 10240`）；卡片用它，`&1` 的 `c` 仍为音频默认 HTTPS 封面；不多发请求 | 封面损坏或超大压不下时静默回退默认封面                                              |
| M4A 超长 `moov` 缺封面      | M4A 头部已读到标题与歌手，但缺封面且 `moov` 剩余 > 64 KiB                    | `probeContainerMetadata({ includeCover: true })` 不为封面多发一次尾读                                         | 静默回退默认封面                                                                    |
| 跨域视频抽帧（点播 / 直播） | `mp4`/`webm`/`m4v`/`mov`/`mkv`/`m3u8`，源站开 CORS                           | 点播 seek 至非 0 秒、直播取首帧；导出正方形 `<= 10240` WebP 进卡片，`&1` 用视频/直播默认封面                  | `MediaError`、`SecurityError`、`Hls` 致命错、宽高为 0（纯音轨 HLS）均立即清理并回退 |
| 不支持抽帧格式与无跨域视频  | FLV、无 CORS MP4、列表可读但分片无 CORS 的 HLS                               | 不走代理抽帧，卡片与 `&1` 均用默认封面，无提示                                                                | 静默回退                                                                            |
| 阶梯降档与超限              | 原图短边 `< 240`；首档超 10240；末档 96px 仍超 10240                         | 短边不足不放大；取首张 `<= 10240` 档；末档仍超返回 `undefined` 回退默认封面                                   | 导出结果非 `data:image/webp` 视同失败                                               |
| 3 秒与 8 秒预算及清理       | 抽帧耗时 > 3 秒，或 8 秒总预算剩余 < 3 秒 / 已耗尽                           | 到点立刻中止提取、销毁 `<video>`/`Hls`，用默认封面发出卡片与 `&1`                                             | 绝不阻塞点播，不抛错                                                                |
| 静默档与不支持 WebP         | `announceMode === "silent"`，或 `1×1` 画布导出非 `data:image/webp`（Safari） | `includeCover: false`，不解码封面也不抽帧，`&1` 零等待；非静默下卡片用默认封面                                | 零多余开销                                                                          |
| 并行批量总结                | `summary` 档有批量点播正在运行，同时 `@` 一条需提取预览图的直链              | 提取期间批量点播仍不逐条发卡片；提取完仅本次单曲卡片与 `&1` 成对发出                                          | `runSingleAnnounce` 只包发包两行                                                    |

</frozen-after-approval>

## Code Map

- `src/types/IIROSE_Func/MediaCardInterface.d.ts` -- 为 `MediaData` 增加可选只进卡片字段 `cardCover?: string`。
- `src/iirose_func/Socket/Media/index.ts` -- `mediaCard`（L164–180）改取 `media.cardCover?.trim() || media.cover`；`mediaEvent`（L223）仍固定用 `media.cover.substring(4)`，严禁读 `cardCover`。
- `src/iirose_func/Global.ts` -- 补充只读可选声明 `window.Hls`、`window.Init?.hls`、`window.Probe.init` / `hlsSupport`，复用宿站内置 `hls.js`。
- `src/tools/containerMetadata.ts` -- L2547 去掉 `|| (includeCover && !tags.cover)`，确保 `includeCover: true` 永不因缺封面单独多发一次 `moov` 尾段请求。
- `src/tools/directMediaPreview.ts`（新增）-- 承载 WebP 能力检测（缓存 + 测试重置）、正方形居中裁切与阶梯压缩（`encodeSquareWebpPreview`）、音频内嵌封面解码（`extractAudioCoverPreview`）、跨域视频/HLS 抽帧与资源清理（`extractVideoFramePreview`）、以及统一入口（`extractDirectMediaCardPreview`）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` -- `DirectMediaAssemblyInput` 增 `cardCover?: string` 透传给 `MediaData`（不影响 `cover`）；`Analysis` 在 L216–264 判断 `wantCardPreview = announceMode !== "silent" && supportsWebpCanvasExport()`：对 `mp3`/`m4a`/`flac` 传 `includeCover: wantCardPreview`，在 `runSingleAnnounce` 之外以 `min(3000, probeDeadline - Date.now())` 预算提取 `cardCover`，再进 `runSingleAnnounce` 发送卡片与 `&1`。
- `src/history/RequestHistory.ts` -- 只读确认：L147 从 `&1` 的 `c` 还原封面，自动为默认 HTTPS 封面，不改。
- `src/iirose_func/Socket/Announce/index.ts` -- 只读确认：`shouldSendCard` 与 `runSingleAnnounce` 逻辑不动。

## Tasks & Acceptance

**Execution:**

- [x] `src/types/IIROSE_Func/MediaCardInterface.d.ts` & `src/iirose_func/Socket/Media/index.ts` & `src/iirose_func/Socket/Media/Media.test.ts` -- 新增 `MediaData.cardCover`，`mediaCard` 优先取 `cardCover`、`mediaEvent` 恒取 `cover`，补单测验证双封面隔离 -- 保证 `data:` 永不进入 `&1` 与歌单。
- [x] `src/tools/containerMetadata.ts` & `src/tools/containerMetadata.test.ts` -- 移除 L2547 的 `|| (includeCover && !tags.cover)`，补单测验证头部已有标题与歌手时 `includeCover: true` 不多发尾读，同时确认原有读范围内仍带出 `cover` -- 守住零额外请求红线。
- [x] `src/iirose_func/Global.ts` & `src/tools/directMediaPreview.ts` & `src/tools/directMediaPreview.test.ts` -- 实现 WebP 检测、居中正方形裁切与 240→96px 阶梯压缩、音频内嵌封面解码、原生 `<video>` 与宿站 `Hls` 跨域抽帧（VOD seek / 直播首帧 / 宽高 0 回退 / 超时与资源彻底清理），补全单元与边界测试 -- 隔离全部浏览器画布/媒体提取逻辑。
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` & `src/input-behavior-module/InputPlatformAnalysis.test.ts` -- 接线 `wantCardPreview`、`includeCover`、3 秒 / 8 秒共享预算、`cardCover` 透传与 `runSingleAnnounce` 外提取；补端到端测试覆盖矩阵全部 8 行（含三档位、不支持 WebP、并行 `summary` 批量不漏卡、13.9 拦截与旧平台无回归） -- 打通 `@` 直链全链路并防回归。

**Acceptance Criteria:**

- Given Chrome 测试账号在能播视频的媒体分享房（`Forestia`）且播报为「发卡片」，when 依次 `@` 点播带内嵌封面的 MP3、M4A、FLAC，跨域 MP4，跨域 HLS 点播流，无跨域 MP4，无封面 MP3，then 前 5 条聊天卡片在当次与整页重载后均显示真实 WebP 预览图（`data:image/webp`、`<= 10240` 字符），后 2 条显示三态默认封面；所有条目播放头像（`#shareMediaAvatar`）、底部条与歌单均为默认 HTTPS 封面无破图；每条耗时最多比改动前慢 3 秒。

## Implementation Notes

- 2026-12-06：完成 `MediaData.cardCover` 双封面隔离、`containerMetadata` 零额外尾读、`directMediaPreview.ts` 音频内嵌封面 / 跨域视频与 HLS 抽帧及 240→96px WebP `<= 10240` 字符阶梯压缩，并在 `InputPlatformAnalysis.ts` 接入 3 秒 / 8 秒共享预算与 `runSingleAnnounce` 外提取。
- 2026-12-06：Quick 审查检出 `resolveHostHls` 先置位 `Probe.init.hls = 1` 的失败污染风险，已改为先调 `window.Init.hls()` 成功挂载 `window.Hls` 后再置位并补测。复验定向单测 4 文件 114/114、全量 `npm test` 103 文件 1,954/1,954 全绿、`npm run build` 退出码 0（`dist/bundle.js` 538.49 kB / gzip 163.47 kB）。
- 2026-12-06：推送 `2ce971d9` 后 CI（`47683220473`：`build` / `deploy-bundle` / `deploy-sync`）全绿上线；在 `Forestia`（`5b7ab839ad055`、Chrome、`announceMode: "card"`）逐一实测 AC 全部 7 类直链并执行整页重载 `page.reload()`：
  - MP3（ID3v2.3 `APIC`，`108 ms`）、M4A（`covr`，`105 ms`）、FLAC（`PICTURE`，`105 ms`）卡片均为 `240×240` `data:image/webp`（`10,039` 字符 `≤ 10,240`）；跨域 MP4（`306 ms`、`2,539` 字符）与跨域 HLS VOD（`208 ms`、`5,891` 字符，且从未加载状态自动调用宿站 `Init.hls()` 并置位 `Probe.init.hls = 1`）卡片均为 `240×240` `data:image/webp`；无跨域 MP4（`113 ms`）与无封面 MP3（`106 ms`）均静默回退默认 HTTPS 封面（`1024×1024`）。
  - 所有 7 条均先发卡片再发 `&1`，`&1.c`、`#shareMediaAvatar img`、`RoomDeck`（`[data-imw-deck="room"] img`）与房间歌单（`socket.send("%")` 返回 `~`）全为对应默认 HTTPS 封面、零 `data:` 零破图；`page.reload()` 后全部 7 张卡片 `img.bgImg` 均 `complete && naturalWidth > 0`；全程零插件错误提示；结束经 `cut all` 清空队列（`isShareMediaPlaying() === false`）并退回大厅 `5ce6a4b520a90`。

## Plan Change Log

## Review Triage Log

- 结论统计：`high: 0` / `medium: 1` / `low: 0` / `false: 0` / `maybe-false: 0`（路由：`patch: 1`）。
- [`src/tools/directMediaPreview.ts:417-431`（`resolveHostHls`）] verdict=`medium` route=`patch` — 核对真站 `Utils.createJsPlayer`（`Probe.init.hls || (Probe.init.hls = 1, Init.hls())`）：宿站自身先置位再调 `Init.hls()`，因此「内部判重短路」在当前宿站不成立；但 `directMediaPreview.ts:422` 在调用 `window.Init.hls()` 前即写入宿站全局 `window.Probe.init.hls = 1` 且异常或未挂载 `window.Hls` 时未回滚，一旦 `Init.hls()` 抛错或挂载失败，会永久污染 `Probe.init.hls` 导致本插件与宿站自身均不再尝试加载 `hls.js`。改为先调 `window.Init.hls()`，成功返回且 `typeof window.Hls === "function"` 后再置 `probeInit.hls = 1`，并补测抛错与未挂载分支。

## Design Notes

**抽帧位置与清理**：抽帧请求一律用干净的 `resolvedUrl`（不带 `#ext=`）。点播视频（`!isLive`）取有效有限时长 `d = probeDuration || video.duration`：`d > 0` 时 seek 到 `Math.min(2, d * 0.1)`（若 `d <= 0.2` 取 `d / 2`），等 `seeked` 且 `readyState >= 2` 再绘帧；直播或拿不到有效时长时在 `loadeddata` 取首帧。HLS 实例销毁顺序：`hls.stopLoad() → hls.detachMedia() → hls.destroy()`，随后 `<video>` 统一 `pause() → removeAttribute("src") → load()`，杜绝后续分片请求泄漏。

**WebP 检测与阶梯去重**：`supportsWebpCanvasExport()` 在 `try/catch` 内用 `1×1` 画布调 `toDataURL("image/webp")` 并判前缀 `data:image/webp;`（兼容 jsdom 与 Safari，结果缓存并提供测试重置入口）。对短边 `< 240` 的源图，每个档位目标边长取 `Math.min(stepSize, shortSide)` 并按 `(size, quality)` 去重，避免重复编码同一尺寸且绝不放大。

## Verification

**Commands:**

- `npx vitest run src/iirose_func/Socket/Media/Media.test.ts src/tools/containerMetadata.test.ts src/tools/directMediaPreview.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts` -- expected: 全绿
- `npm test` -- expected: 全绿
- `npm run build` -- expected: 退出码 0

**Manual checks (if no CLI):**

- 审查后推送上线（CI 部署），在 `Forestia` 房（Chrome，「发卡片」档）跑完 AC 的 7 类直链并执行整页重载 `page.reload()`，核对 `div.msgholderBox` 卡片 `<img>`、`#shareMediaAvatar`、底部条与房间歌单封面均无破图，结束 `cut all` 并退回大厅。
