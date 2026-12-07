---
title: "真站摸底：直链格式、6 小时直播表现、代理能力与封面载体（含 blob / data / 图床）"
type: "chore"
ticket: 1
created: "2026-11-25"
status: done
baseline_revision: "82c32f749a0d12dad0c475d6fcd0e383c79057a5"
route: "full"
route_source: "auto"
risk: "medium"
review: "quick"
review_source: "pinned"
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Epic 13 下游（13.2–13.5）及是否增补真预览图提取故事，受阻于四项未经真站实测的未知项：宿站卡片与播放报文对 `blob:`/`data:`/图床的表现、音视频封面提取耗时、双 CORS 代理能力、以及边界格式、无扩展名直链与 6 小时直播时长在宿站的真实行为。

**Approach:** 在 1 个会话内，以仓库外临时 Node/Playwright 脚本对单测试账号下的真实 iirose.com 媒体分享房与双套 CORS 代理实测，将带证据结论回填配套文档 §5.3（并更新 §2 状态列），供维护者拍板后续范围。

## Boundaries & Constraints

**Always:**

- 单账号完成真站摸底（含整页重载校验，按维护者决策无需双账号）；复用持久化 profile（`/root/.cache/iirose-verify-profile`），绝不泄露 `.secrets/`。
- 只读核查页面既有脚本并发送标准点播报文，不绕过访问控制或探测未公开后端。
- 零生产代码改动、零新依赖；不修改票据文件（`epic-direct-link-playback.md`、`tickets.toml`），不运行 `pull` / `mark`；结束后清理临时脚本。

**Never:**

- 不改动 `src/` 或 `cloud/`，不部署云函数。
- 不凭 `page.on("websocket").framesent` 或控制台 `m__4` 日志判发送成功（须查 `div.msgholderBox` DOM 与 `messages.html` 内 `socket.send` 包装）。
- 不凭猜测填结论；未实测通过的一律写明实测现象与限制。

## I/O & Edge-Case Matrix

| Scenario       | Input / State                                                                                    | Expected Output / Behavior                                                    | Error Handling                    |
| -------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------- |
| 封面载体       | `blob:`、`data:image/webp;base64`（5/20/50 KB，含/不含 `substring(4)`）、常规 HTTPS              | 记录卡片 `<img>`、`#shareMediaAvatar`、整页重载态与 WS 稳定性                 | 破图/截断/断线记录原 `src` 与错误 |
| 图床与提取耗时 | 只读查页面既有上传入口；Range 抽音频封面；`<video>`+`<canvas>` 抽 MP4/WebM/HLS 帧                | 记录可用性、CORS 限制、耗时（ms）与成功率                                     | 不可用或跨域污染标为不可行/需代理 |
| 双 CORS 代理   | 阿里云 FC vs 腾讯 SCF 实测 `HEAD`/`OPTIONS`/`Range`/`Content-Disposition` 暴露与 `200` 全量缓冲  | 记录逐项状态码与暴露头，产出 13.2 代理改造清单                                | 超时/4xx/5xx 保留原始响应         |
| 格式与无扩展名 | `.opus`/`.oga`/`.m4v`/`.flv`/`.webm`/`.mov`/`.mkv`/`.mpd` 及无后缀（原 URL vs `#.mp3`/`#.m3u8`） | 结合宿站分发逻辑与起播状态（`readyState`/`videoWidth`/`currentTime`）锁定边界 | 无声无画归类为不支持或有条件支持  |
| 6 小时直播时长 | 发 `duration: 21600` 直播流后紧接发一条普通点播                                                  | 记录进度条与后续点播是否接管或阻塞                                            | 若阻塞则如实记录供维护者复核      |

</frozen-after-approval>

## Code Map

- `_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md` -- 唯一入库产出：回填 §5.3 并更新 §2 状态列
- `src/iirose_func/Socket/Media/index.ts` -- 只读：`mediaCard`（L162–178）原样写 `cover`，`mediaEvent`（L218–227）对 `s`/`c`/`o` 做 `.substring(4)`
- `src/environment/Environment.ts` & `src/tools/UrlExtractor.ts` -- 只读：`window.iirosemedia.cors`（L20–21）与 `getCorsUrl()`/`probeDirectMedia()`（L127–200）
- `cloud/cors-anywhere/app.js` -- 只读：SCF 代理响应头、无 `OPTIONS`/`HEAD` 与 `Buffer.concat` 全量缓冲
- `scripts/verify/bilibili-live.mjs` -- 复用持久化 profile、进 `练歌房`、注入、`socket.send` 包装与播放检测写法

## Tasks & Acceptance

**Execution:**

- [x] `/tmp/iirose-verify/spike-proxy.mjs` -- 实测阿里云 FC 与腾讯 SCF 代理 5 项能力及音视频 Range 封面抽取耗时 -- 产出 §5.3 第 2、3 节网络证据
- [x] `/tmp/iirose-verify/spike-host.mjs` -- 进 `练歌房` 只读查宿站播放器分发，再实测封面载体（含重载）、格式/无后缀起播与 6 小时直播排队 -- 产出 §5.3 第 1、2、4 节真站证据
- [x] `_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md` -- 回填 §5.3 四项结论与下游交接边界，同步更新 §2 状态列 -- 完成 Spike 交付
- [x] `/tmp/iirose-verify/` -- 清理临时脚本与调试产物 -- 保持工作区整洁

**Acceptance Criteria:**

- Given 双代理实测完成，when 查看 §5.3，then 两套代理逐项状态与 13.2 改造结论明确。
- Given 真站完成 `blob:`、`data:`（多档体积与截断对照）及重载实测，when 查看 §5.3，then 卡片与播放头像当次和重载态均有实测证据。
- Given 格式、无后缀与 6 小时直播实测完成，when 查看 §2 与 §5.3，then 每项边界清晰锁定。
- Given 收尾完成，when 检查仓库与校验命令，then 零生产源码修改、无临时残留，`npm test` 与 `npm run build` 全绿。

## Implementation Notes

- 2026-11-25 实测完成：原计划房间 `练歌房` 当前房表不存在，改选 0 人无限制视频分享房 `Forestia`（`rid: 5b7ab839ad055`，`roomattr: "200"`，`shareVideoRoom: true`）执行全部真站测试，结束后已用宿站 `cut all` 清空房间播放队列并退回 `空间站`（`5ce6a4b520a90`）。
- 关键纠偏与意外发现均已写入 `direct-link-metadata-matrix.md` §2 与 §5.3：
  1. 阿里云 FC 双节点已废弃（400 `InvalidArgument`），腾讯 SCF 广州与香港存在网关 CORS 漂移（香港 `OPTIONS` 405 且隐藏 `Content-Disposition`/`Content-Range`），两节点均覆写 `HEAD` 的 `Content-Length` 为 `0` 且无视 `Range` 回 200 时全量缓冲——Entry 2 必改 `Environment.ts`/`UrlExtractor.ts` 与 `cloud/cors-anywhere/app.js` 并双节点部署。
  2. 宿站 `&1` 播放头像与歌单无条件拼接 `"http"`，非 HTTP(S) 封面（`blob:`、`data:`）在播放侧必破；但聊天卡片 `m__4` 原样渲染 `data:image/webp;base64`（实测 5/20/50 KB 均不断线、无截断且重载保留），`blob:` 重载/跨端必破；宿站只读核查到既有 `Utils.uploadImg` → `f.iirose.com/lib/php/system/file_upload.php` 传图入口。
  3. 宿站原生扩展名提示语法为 `#ext=.m3u8` / `#ext=.flv` / `#ext=.mp3` / `#ext=.ogg`（`#.m3u8` 会被 `getUrlFileType` 剥掉失效）；`.opus`/`.oga` 不在 `mediaTypeAudio` 名单内，视频房需追加 `#ext=.ogg`；`.mpd` 无 `dash.js` 明确排除。
  4. 6 小时（`21600s`）直播流进度条正常但会阻塞后续点播排队（不抢占），须点播者 `cut` / `cut all` 或投票切歌解除。

## Plan Change Log

## Review Triage Log

### Pass 1 (`quick`, loop 0) — verdicts: 0 high, 4 medium, 2 low, 0 false, 0 maybe-false

| #   | Location                                         | Verdict  | Route   | Evidence                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------ | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `direct-link-metadata-matrix.md:154-160`         | `medium` | `patch` | `聊天卡片 <img>（当次）` 缺少 `blob:`/`data:` 的 `div.msgholderBox` 实际 DOM 卡片图测量，且 `#shareMediaAvatar` 合并了当次与整页重载列（单次重载仅反映最后一条），未完整满足 AC #2。                                                     |
| 2   | `direct-link-metadata-matrix.md:202,213`         | `medium` | `patch` | 核查 `cloud/cors-anywhere/app.js:113-123`：`res.writeHead` 已先提交上游 `content-length`，Node 中 `res.end(Buffer.alloc(0))` 不会覆写它；归零来自腾讯 SCF 网关改写，故 L213 必须强制透出并读取 `X-Proxy-Content-Length` 而非示例性可选。 |
| 3   | `direct-link-metadata-matrix.md:231,240-241`     | `medium` | `patch` | 核查 `src/tools/UrlExtractor.ts:23-25`：现正则并无 `.mpd`；且按 `tickets.toml`，格式矩阵与 `.opus`/`.oga` `#ext=.ogg` 归属 Entry 2（R4）而非 Entry 3（R1/R2）。                                                                          |
| 4   | `direct-link-metadata-matrix.md:37,231`          | `medium` | `patch` | §5.3.4 仅实测无扩展名 MP3/MP4/M3U8，未实测无扩展名 `#ext=.flv`，且 L37 遗漏了与 L30/L32 一致的源站 CORS 前置条件，违背不凭猜测填结论约束。                                                                                               |
| 5   | `direct-link-metadata-matrix.md:173-180`         | `low`    | `patch` | 音频内嵌封面表未说明 `4–19 ms` 直连数据采自无 CORS 限制的 Node 环境，也未注明浏览器从 `https://iirose.com` 直连需源站 CORS、否则须回退 SCF 代理（480–4,036 ms）。                                                                        |
| 6   | `direct-link-metadata-matrix.md:167,186,189,192` | `low`    | `patch` | §5.3.1 以 DataURL 字符字节数计 KB（如 `5,251 B ≈ 5 KB`），而 §5.3.2 按 `×0.75` 解码字节计 KB，口径相差约 25%，易误导维护者评估 `≤ 8–10 KB` 阈值。                                                                                        |

## Design Notes

- 真站先只读核查 `messages.html` 中宿站播放器能力（如 `Hls`/`flvjs`/`dashjs` 与 `shareMedia` 路由），再发最小集合报文并间隔观察 DOM 与播放器状态，减少公屏干扰。
- 完成后由维护者审阅 §5.3，再由 PO 将决策写入 `epic-direct-link-playback.md` Notes 并决定是否 re-slice 增补真预览图故事。

## Verification

**Commands:**

- `git diff --stat` -- expected: 仅改动 `direct-link-metadata-matrix.md`（与本 plan），无 `src/` / `cloud/` / 票据文件改动
- `npm test && npm run build` -- expected: 退出码 0

**Manual checks (if no CLI):**

- 核对 `direct-link-metadata-matrix.md` §5.3 完整覆盖原摸底四项清单（原 §5.2 清单见 git 历史）并写清下游交接边界。
