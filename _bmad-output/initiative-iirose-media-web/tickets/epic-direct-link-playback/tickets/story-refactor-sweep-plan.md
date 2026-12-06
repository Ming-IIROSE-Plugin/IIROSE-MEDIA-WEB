---
title: 'Epic 13 重构清扫：共享工具收口、边界单测补漏与文档对齐'
type: 'refactor'
ticket: 6
created: '2026-12-06'
status: 'built'
baseline_revision: '07d5b8451b776ad236ab4e2f3a53ac79b42ef27f'
route: 'full'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'pinned'
lenses_ran:
  - 'quick'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 13 多轮交付后，直链模块存在重复底层工具、死判断、`Socket/Media` 每次点播刷屏打印 WebP DataURL、边界单测缺口，以及矩阵/部署文档/`AGENTS.md` 与实现不一致。

**Approach:** 零新功能、零行为变更的纯清扫：收口跨文件与单文件重复工具、移除死代码与刷屏日志、补齐边界单测，并对齐 Epic 13 文档与仓库指令。

## Boundaries & Constraints

**Always:**
- 零行为变更、零新依赖；保持 `@` 同步返回 `false`、双封面隔离（`&1.c` 恒为默认 HTTPS）、三态封面/颜色、`#ext=.xxx`、`getM3U8Duration`（无 `ENDLIST` 仍累加）及全部既有公开导出不变。
- `directMediaPreview.ts` 保持零内部运行时模块依赖；不动非修改区域排版。

**Never:**
- 不改 `cloud/cors-anywhere/app.js`、不重部署云函数、不改 `RadioPlatform.ts`。
- 不修改工单文件（`epic-direct-link-playback.md`、`tickets.toml`、`story-*.md` 规格）且不运行 `tickets.py pull`/`mark`。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| 共享工具 | `parseHttpUrl`（http(s)/非法串）；`createTimeoutSignal`（超时/外部 abort） | 与重构前等价 | 非法返 `undefined`；清定时器与监听 |
| 发包日志 | `mediaCard` / `mediaEvent` 正常与异常 | 正常不调 `console.log`；异常 `console.error` 返 `""` | 不抛错 |
| FLV / MIME | FLV 超限/NaN/负时长、嵌套 AMF0、双 ScriptData、`tagType=8`、16 KiB 截停、2xx HTML；HEAD 405 命中不支持 MIME（WMV/RMVB/AMR/APE/DSF/MIDI） | 合法无时长落直播、非 FLV 不误判、不支持 MIME 拦截 | 静默降级 |
| 预览 / 代理 | 封面 `0×0`、音频/视频/HLS 外部 abort、`currentTime` 抛错、`Hls.isSupported()===false`、`videoDuration<=0.2`、OGG/WAV 封面、`probeDuration=0` 复用容器时长、无扩展名直链预览；代理 `maxBytes=0`/超 4 MiB/UTF-8 `Location`/无 `Location` 302 | 按既有契约清理、回退或通过 | 无资源泄漏 |

</frozen-after-approval>

## Code Map

- `src/tools/parseMediaMetaData.ts` -- 导出 `parseHttpUrl`(L551–560)、`parsePositiveInt`、`isAbortLikeError`(L392–396)、`createTimeoutSignal`(L456–476,701–752)，复用 `DEFAULT_MEDIA_PROBE_TIMEOUT_MS`(L9)；清 L25/29/35/683 注释。
- `src/tools/containerMetadata.ts` -- 复用上述四工具；删 L648/L725 死判断 `tagTruncated`；抽 `parseLeadingId3v2Stack`(L1015–1024,1810–1821)；清 L26/29/2547 注释。
- `src/tools/UrlExtractor.ts` -- 复用上述工具与默认超时(L108–114,522,812–814,904–913)；更新 L36/57/63/473/915 注释。
- `src/input-behavior-module/InputPlatformAnalysis.ts` -- 复用默认超时(L219)；抽 `resolveTrustedDuration`(L114–120,290–296)；修 L84–85,231 注释。
- `src/iirose_func/Socket/Media/index.ts` -- 抽 `resolveMediaTypeKey`(L150–160,210–219)；删 L3/171/179/231 `console.log`（L234 改 `console.error`）与 L238–242 注释 `&0`。
- `src/tools/directMedia{Metadata,Covers,Preview}.ts` & `src/environment/Environment.ts` -- 修失实/笔误注释（`Metadata:42`、`Covers:41`、`Preview:82,692`、`Environment:7`「游览器」→「浏览器」）。
- 测试 -- `parseMediaMetaData`/`UrlExtractor`/`directMediaPreview`(修 L376 补 `0×0`)/`InputPlatformAnalysis`(修 L92 标题、合并 L793–814 & L2248–2276 二进制夹具)/`corsAnywhereProxy`/`Media.test.ts`。
- 文档 -- `direct-link-metadata-matrix.md`(L74/103–105/108/110–111/115–116/135–136/253–257/259/262)、`docs/deployment/tencent-cloud-functions.md`(L35 完整暴露头与 13.2 能力、L68–74 补代理单测)、`AGENTS.md`(L22 阿里云→腾讯 SCF、L28 摘要、补 Epic 13 单点与坑位)、`deferred-work.md`(L53–55 注矩阵已对齐，工单原文留待维护者)。

## Tasks & Acceptance

**Execution:**
- [x] `src/tools/{parseMediaMetaData,containerMetadata,UrlExtractor}.ts` -- 收口共享底层工具与默认超时、删 `tagTruncated` 死判断、合并 `parseLeadingId3v2Stack`、修注释 -- 消除重复与死代码。
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` & `src/iirose_func/Socket/Media/index.ts` & `src/tools/directMedia{Metadata,Covers,Preview}.ts` & `src/environment/Environment.ts` -- 抽 `resolveTrustedDuration`/`resolveMediaTypeKey`、删刷屏日志与注释死代码、修注释 -- 净化日志与注释。
- [x] 上述 6 个 `*.test.ts` -- 补齐矩阵全部边界单测、修 2 处测试名并合并重复二进制夹具 -- 关闭测试缺口。
- [x] `direct-link-metadata-matrix.md` & `docs/deployment/tencent-cloud-functions.md` & `AGENTS.md` & `deferred-work.md` -- 对齐实现并标注延后项进展 -- 关闭文档漂移。

**Acceptance Criteria:**
- Given 清扫完成，when 跑测试与构建，then `npm test` 与 `npm run build` 全绿，且 `git diff --name-only` 不含 `cloud/cors-anywhere/app.js` 与任何工单文件。
- Given Chrome 在 `Forestia`（`announceMode: "card"`），when 依次 `@` 点播带封面 MP3、跨域 MP4 与 HLS 直播流，then 三类卡片、标题/作者/时长、`&1.c` 与起播均正常，且控制台无 `m__4`/`&1` 日志。

## Implementation Notes

- 2026-12-06：完成 Epic 13 纯清扫——从 `parseMediaMetaData.ts` 导出并统一复用 `parseHttpUrl` / `parsePositiveInt` / `isAbortLikeError` / `createTimeoutSignal` / `DEFAULT_MEDIA_PROBE_TIMEOUT_MS`，删 `containerMetadata.ts` 死判断 `tagTruncated` 并合并 `parseLeadingId3v2Stack`，抽取 `resolveTrustedDuration` 与 `resolveMediaTypeKey`，移除 `Socket/Media` 刷屏 `console.log` 与旧 `&0` 注释代码，补齐 6 个测试文件的矩阵边界单测并对齐 `direct-link-metadata-matrix.md`、`docs/deployment/tencent-cloud-functions.md`、`AGENTS.md` 及 `deferred-work.md`（工单原文按流程未改）。
- 2026-12-06：Quick 审查检出 2 处 `low` 细节（`createTimeoutSignal` 用例漏断言监听器移除与 `vi.getTimerCount() === 0`；矩阵 §4.2 容器名单漏列 `OGA / OPUS`），已修补复验：定向 10 文件 346/346、全量 `npm test` 103 文件 1,966/1,966、`npm run build` 退出码 0（`dist/bundle.js` 537.30 kB / gzip 163.35 kB），且 `git diff --name-only` 不含 `cloud/cors-anywhere/app.js`、`RadioPlatform.ts` 与任何工单文件。
- 2026-12-06：推送 `8257ce3b` 后 CI（`47697385361`：`build` / `deploy-bundle` / `deploy-sync`）全绿上线；在 `Forestia`（`5b7ab839ad055`、Chrome、`announceMode: "card"`）实测音频、视频与直播三类直链回归全部通过：
  - 带封面 MP3（`108 ms`）：卡片 `240×240` `data:image/webp`（`10,039` 字符）、歌手 `Beth Hart & Joe Bonamassa`、`d: 2`、`&1.c` 与 `#shareMediaAvatar` 为音频默认 HTTPS 封面（`1024×1024`），`<audio>` 起播推进（`currentTime: 0.13`）。
  - 跨域 MP4（`308 ms`）：卡片 `240×240` `data:image/webp`（`2,539` 字符）、副标题 `githubusercontent.com · MP4`、`d: 30`、`&1.c` 与 `#shareMediaAvatar` 为视频默认 HTTPS 封面（`1024×1024`），`<video>` 起播推进（`854×480`、`currentTime: 0.28`）。
  - Mux 直播 HLS（`1,840 ms`）：卡片 `240×240` `data:image/webp`（`6,779` 字符）、副标题 `直播 · mux.com`、`d: 21600`、`&1.c` 与 `#shareMediaAvatar` 为直播默认 HTTPS 封面（`1024×1024`），`<video>` 真实出画推进（`1280×720`、`currentTime: 17.83`）。
  - 全程零插件错误提示、控制台零 `m__4`/`&1`/`data:image/webp` 发包日志；结束经 `cut all` 清空队列（`isShareMediaPlaying() === false`）并退回大厅 `5ce6a4b520a90`。

## Plan Change Log

## Review Triage Log

- 结论统计：`high: 0` / `medium: 0` / `low: 2` / `false: 0` / `maybe-false: 0`（路由：`patch: 2`）。
- [`src/tools/parseMediaMetaData.test.ts:1216-1250`] verdict=`low` route=`patch` — 核实属实：`createTimeoutSignal` 分支 1 未传 `externalSignal`，未断言超时后自动卸载外部 `abort` 监听；分支 3（外部中止）与分支 4（预中止）均未断言 `vi.getTimerCount() === 0`，删掉 `onExternalAbort` 中的 `cleanup()` 用例仍绿。直接补齐监听移除与 `vi.getTimerCount()` 断言。
- [`_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md:103`] verdict=`low` route=`patch` — 核实属实：`containerMetadata.ts:57-67`（`EXT_TO_FAMILY`）中 `ogg`/`oga`/`opus` 均属 `"ogg"` 容器族并走头读 `onGone`，同文档 §3 L73 也写作 `OGG / OGA / OPUS`，L103 新增清单漏列 `OGA / OPUS`。直接补齐为 `OGG / OGA / OPUS`。

## Verification

**Commands:**
- `npx vitest run src/tools src/input-behavior-module/InputPlatformAnalysis.test.ts src/iirose_func/Socket/Media/Media.test.ts src/Api/corsAnywhereProxy.test.ts` -- expected: 全绿
- `npm test && npm run build` -- expected: 全绿、退出码 0
- `git diff --name-only` -- expected: 无 `cloud/cors-anywhere/app.js` 与工单文件

**Manual checks (if no CLI):**
- 推送上线（CI 部署）后在 `Forestia` 跑音频、视频、直播直链回归并确认控制台无 `m__4`/`&1` 日志，结束 `cut all` 退回大厅。
