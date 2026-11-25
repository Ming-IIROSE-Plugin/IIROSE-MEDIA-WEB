---
title: '直链探测加固、代理适配、时长与直播流修复及格式矩阵更新'
type: 'feature'
ticket: 2
created: '2026-11-25'
status: 'built'
baseline_revision: '3027c3d8942b81cf14b76cc24d37b45c1ffb5b74'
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

**Problem:** 现有 `@` 直链点播存在六大缺陷：阿里云 FC 失效、腾讯 SCF 双节点网关漂移且缺响应头暴露/字节截断；普通直链误跑短链全量 GET；显式后缀绕过 8s 超时且 `.M3U8` 判错；跨域 m3u8 时长归零、直播流产生假时长或 `Infinity`/`null`、卡片出浮点秒；无后缀拒 `HEAD` 即败且缺 `#ext=.xxx`；`.opus`/`.oga` 弹黑框。

**Approach:** 作为 Epic 13 曳光弹打通全链路：切离阿里云 FC 并改写、双节点部署腾讯 SCF 转发；隔离短链域并统一 8s 超时；落地无后缀 `HEAD`→`Range` 降级、格式矩阵与 `#ext=.xxx`、跨域 m3u8 / 6h 直播 / 整数秒修复，向下游 13.3–13.7 暴露统一探测结果与组装入口。

## Boundaries & Constraints

**Always:**
- 保持 `@` 同步清空输入并返回 `false` 的私聊防泄露契约与开关还原。
- 零新依赖；`cloud/cors-anywhere/` 只放运行时文件，经 `scripts/deploy_function_package.py` 部署广州与香港后双节点核验。
- 仅 `b23.tv`/`163cn.tv` 走短链追踪；严禁全量拉大文件；直播默认上限 `21600s`（6h）；保持既有平台与 `getM3U8Duration` 签名兼容。

**Never:**
- 不做 13.3–13.7 的标题/作者瀑布流、二进制 Range 标签、三态默认封面或卡片真预览图；不将 `.secrets/` 写入代码/日志/提交。
- 不把 `.mpd`/`.wma`/`.ape`/`.amr`/`.dsf`/`.dff` 判为可播，不用失效的 `#.m3u8`/`#.mp3`。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| SCF 双节点 | `OPTIONS`、`HEAD`、`Range`、上游无视 `Range` 回 `200` | `OPTIONS 204`；必出 `X-Proxy-Content-Length`；暴露 `Content-Disposition`/`Content-Range`；`200` 按 `maxBytes`/默认上限截断带 `X-Proxy-Truncated: 1` | 不透传 `maxBytes`；异常回 `504` |
| 短链隔离 | 普通 `.mp4` vs `b23.tv`/`163cn.tv` | 普通直链跳过 `resolveShortUrl`；仅短链域追踪 | 失败退原 URL |
| M3U8 与直播 | 跨域/大写 `.M3U8`、Master ≤3 层、无 `ENDLIST` 直播、音频 `Infinity` | 失败回退 SCF 代理；VOD 取整秒；直播 `isLive=true, duration=21600`；卡片整数秒 | 超深/失败回 `0` |
| 格式与 `#ext` | `.m4v`/`.opus`/`.oga`、拒 `HEAD` 无后缀流、`.mpd`/`.wma` | 拒 `HEAD` 降级 `Range: bytes=0-0` GET；`.opus`/`.oga` 补 `#ext=.ogg`，无后缀补 `#ext=.m3u8`/`.mp3`/`.flv`；不支持回 `isMedia=false` | 无后缀非媒体/404 透传宿站 |
| 8s 超时/降级 | 显式后缀超 8s vs 非超时不可读元数据（非 404/410） | 超 8s 清理媒体 `src` 并弹超时提示不发点播；非超时元信息失败按 `duration: 0` 起播 | 释放定时器与 `AbortController` |

</frozen-after-approval>

## Code Map

- `cloud/cors-anywhere/app.js` -- 改写转发（`OPTIONS 204`、`X-Proxy-Content-Length`、`Expose-Headers`、`maxBytes`/截断、导出 `requestHandler`）；单测放 `src/Api/corsAnywhereProxy.test.ts`
- `src/environment/Environment.ts` & `.test.ts` -- 切换至 `SendFetch.cncors`（广州）/ `SendFetch.malaysiacors`（香港）
- `src/tools/parseMediaMetaData.ts` -- 富探测（代理回退、Master≤3、直播 `21600`、`Infinity`、清 `src`），保旧签名
- `src/tools/UrlExtractor.ts` -- 短链域白名单、统一 8s、格式正则（保排 `.mpd`，增 `.m4v`/`.opus`/`.oga`）、`HEAD`→`Range`、`#ext=.xxx`、扩展 `DirectMediaProbeResult`
- `src/input-behavior-module/InputPlatformAnalysis.ts` -- `playbackUrl` 进 `url`、`link` 留原 URL，抽离直链组装入口
- `src/iirose_func/Socket/Media/index.ts` -- L31 `durationToText` 取整秒
- `scripts/deploy_function_package.py` -- 整包部署广州与香港 `Cors-Anywhere`（`.secrets/tencent-cloud.json`）

## Tasks & Acceptance

**Execution:**
- [x] `cloud/cors-anywhere/app.js` & `src/Api/corsAnywhereProxy.test.ts` -- 改写 SCF 代理并补齐矩阵单测 -- 修复双节点漂移与大文件缓冲
- [x] `scripts/deploy_function_package.py` -- 部署广州与香港 `Cors-Anywhere` 并双节点实测 4 项能力 -- 落地线上有效代理
- [x] `src/environment/Environment.ts` & `.test.ts` -- 切离阿里云 FC 至双节点 SCF `/proxy?url=` -- 修复全局代理源
- [x] `src/tools/parseMediaMetaData.ts`, `src/iirose_func/Socket/Media/index.ts` & 单测 -- 修复 M3U8/直播/`Infinity`/清理与卡片整数秒 -- 落地准确时长
- [x] `src/tools/UrlExtractor.ts`, `src/input-behavior-module/InputPlatformAnalysis.ts` & 单测 -- 落地短链隔离、8s 超时、降级探测、格式与 `#ext=.xxx` 及下游交接入口 -- 打通曳光弹链路

**Acceptance Criteria:**
- Given 广州与香港转发函数部署完成，when 向两节点发 `OPTIONS`/`HEAD`/`Range`/强制 `200` 请求，then 均通过 `204`、`X-Proxy-Content-Length`、暴露 `Content-Disposition`/`Content-Range` 与 `X-Proxy-Truncated: 1`。
- Given 真站媒体分享房 `@` 点播无 CORS m3u8、直播 m3u8、大 MP4、`.opus`/`.oga` 与拒 `HEAD` 无后缀直链，when 执行点播，then 8s 内起播、音频不弹黑框、卡片无小数秒、直播按 6h 上限运行。
- Given 输入 `.mpd`/`.wma`、非媒体链接或超 8s 无响应直链，when 解析执行，then 不发破损点播，超时弹提示；网易云/B 站、`@词` 搜索与私聊防泄露无回归。

## Implementation Notes

- **SCF 转发与双节点部署**：改写 `cloud/cors-anywhere/app.js`（本地 `OPTIONS 204`、`HEAD` 透传与 `X-Proxy-Content-Length`、扩展 `Access-Control-Expose-Headers`、上游 CORS 头去重、过滤 `maxBytes` 不透传且对 `200`-on-`Range` / 显式 `maxBytes` 执行流式截断并加 `X-Proxy-Truncated: 1`、异常回 `504`、导出 `requestHandler`），经 `scripts/deploy_function_package.py` 整包部署广州与香港两节点并完成线上四项能力及 B 站 412 重试核验。
- **环境源与时长/直播修复**：`src/environment/Environment.ts` 切离失效阿里云 FC 至 `SendFetch.cncors` / `SendFetch.malaysiacors`；`src/tools/parseMediaMetaData.ts` 新增 `probeM3U8`（直连→SCF 代理回退、Master ≤3 层与环路保护、无 `ENDLIST` 直播 `21600s`、保留 `m3u8Text`）及 `probeAudioDuration` / `probeVideoDuration`（`Infinity -> 21600s`、超时清理 `src` 与 `load()`），兼容既有方法签名；`src/iirose_func/Socket/Media/index.ts` `durationToText` 取整秒并规整非法值。
- **探测加固、格式矩阵与交接入口**：`src/tools/UrlExtractor.ts` 增加 `b23.tv` / `163cn.tv` 短链白名单、统一 8s 预算与清理、扩展 `.m4v`/`.opus`/`.oga` 与大小写不敏感 `.M3U8`、显式拒判 `.mpd`/`.wma`/`.ape`/`.amr`/`.dsf`/`.dff` 与不支持 MIME、无后缀 `HEAD` 遇 `403`/`404`/`405`/`501` 降级 `Range: bytes=0-0` GET（`maxBytes=1`）、`buildPlaybackUrl` 按宿站规则补 `#ext=.ogg`/`.m3u8`/`.mp3`/`.flv` 并扩展 `DirectMediaProbeResult`；`src/input-behavior-module/InputPlatformAnalysis.ts` 隔离短链追踪并抽离 `buildDirectMediaData`（`url = playbackUrl`、`link = resolvedUrl`）。
- **验证结果**：`python3 -B -m unittest discover -s scripts -p 'test_*.py' -v`（66/66 通过）、`npm test`（98 文件 / 1659 用例通过，覆盖 I/O 矩阵全部 5 行与端到端用户可见文案）、`npm run build`（通过，`dist/bundle.js` 484.25 kB）；真站媒体分享房 `Forestia`（`5b7ab839ad055`）13/13 项实测通过（含 Ogg/Opus `#ext=.ogg` 走 `<audio>` 不弹黑框、无 CORS/直播 `.m3u8`、拒 `HEAD` 无后缀 MP3、`.mpd`/`.wma` 拦截、超时提示及网易云/B 站/`@词`/私聊回归），事后已 `cut all` 清空并切回大厅。

## Plan Change Log

## Review Triage Log

| # | Location | Verdict | Route | Verified Evidence |
|---|----------|---------|-------|-------------------|
| 1 | `src/tools/UrlExtractor.ts:95-109, 408-426` | `medium` | `patch` | Confirmed against `cloud/cors-anywhere/app.js:224-237`: after `HEAD` falls back to `Range: bytes=0-0` (`maxBytes=1`), `extractContentLength` falls back to `X-Proxy-Content-Length: 1` on `206` without numeric `Content-Range` total (e.g. `bytes 0-0/*`), and falls back to truncated `content-length: 1` when `X-Proxy-Truncated: 1` has no `X-Proxy-Content-Length`, polluting `DirectMediaProbeResult.contentLength` as `1` for Entry 4 tail-Range reads. |
| 2 | `src/tools/parseMediaMetaData.ts:6, 150-160, 219-247` | `medium` | `patch` | Confirmed against `cloud/cors-anywhere/app.js:231-234`: `fetchM3U8Text` passes `maxBytes=1048576` but ignores `X-Proxy-Truncated: 1`, so a >1 MiB VOD M3U8 loses trailing `#EXT-X-ENDLIST` and is misclassified as a 6h livestream (`isLive: true, duration: 21600`, blocking room queue) or yields a truncated VOD duration instead of degrading to `duration: 0, failed: true`. |
| 3 | `src/tools/parseMediaMetaData.ts:16-17, 201-247` & `src/tools/UrlExtractor.ts:52-53` | `medium` | `patch` | Confirmed against `direct-link-metadata-matrix.md:66`: `walkM3U8` discards Master Playlist text when recursing to the leaf Media Playlist, dropping `#EXT-X-MEDIA` (`NAME` lives only in Master Playlists) and breaking Entry 3's zero-duplicate-fetch contract on `m3u8Text`. |
| 4 | `src/input-behavior-module/InputPlatformAnalysis.test.ts:88-153` & `src/tools/UrlExtractor.test.ts:173-189` | `medium` | `patch` | Confirmed against `AGENTS.md:118`: user-visible video card duration text (`durationToText` integer rounding & 6h live) and the 8s explicit-extension timeout alert are tested across mocked boundaries (`probeDirectMedia` / `probeVideoDuration` mocked) instead of end-to-end from raw M3U8 / real timer expiry through `InputPlatformAnalysis.Analysis` to `mediaCard` and `ShowMessage.show`. |

## Verification

**Commands:**
- `npm test && npm run build` -- expected: 退出码 0
- `python3 -B -m unittest discover -s scripts -p 'test_*.py' -v` -- expected: 部署脚本单测全绿

**Manual checks (if no CLI):**
- 双节点线上核验广州与香港 `Cors-Anywhere` 四项能力；真站媒体分享房实测上述直链与网易云/B 站/私聊回归。
