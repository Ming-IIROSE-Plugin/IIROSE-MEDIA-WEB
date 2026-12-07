---
title: "直链管线三类误伤小修（# 片段尾缀 / opus 尾缀映射 / 短链挂起与 href 回退校验）"
type: feature
ticket: 3
created: "2026-12-07"
status: built
baseline_revision: "6f17ba2bc07ed419be67d8db5b47119a5c81fea2"
route: full
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 审查发现三类误伤：预存普通 `#` 片段的直链永远拿不到 `#ext=.xxx`（`buildPlaybackUrl` 见 `#` 即原样返回，宿站剥片段后认不出格式，视频房黑框）；无后缀 MIME 推断出的 opus 落到 `#ext=.mp3`（opus/oga→`.ogg` 映射只写在显式扩展名分支）；`GM_xmlhttpRequest` 只注册 `ontimeout` 未设 `timeout` 字段、`<a href>` 兼容回退不过校验——短链僵死时 `@` 无声挂起、被劫持页面的首链接直接进探测。

**Approach:** `buildPlaybackUrl` 重排：已有 `#ext=` 尊重原样，其余剥离普通片段后走正常补缀逻辑，opus/oga→`#ext=.ogg` 提前到 `hasExplicitExt` 判定之前（两路共用）；`gmXhr` 补 `timeout: 5000`，`resolveShortUrl` 整体加 ~16 秒兜底（超时返回原 URL，探测照常）；`<a href>` 回退先过 `parseHttpUrl` 校验再返回。

## Boundaries & Constraints

**Always:**

- `link` 字段恒为用户原始 URL（含片段），只有 `playbackUrl` 剥片段补 `#ext`；用户自带 `#ext=.xxx` 一律尊重不覆盖。
- 短链整体兜底返回**原 URL**（短链本身交给探测管线，失败自然交还宿站），不弹新文案、不加新拦下。
- 既有行为零回归：无片段的各格式补缀、b23.tv/163cn.tv 正常解析、GM 正常路径优先级不变。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站与私聊防泄露零回归。

**Never:**

- 不做 14.2 的判定改动、14.4 的文档归位；不改 8 秒探测预算结构（短链兜底只是不再无限挂起，预算重构不在本票）。
- 不给 `#ext` 补缀做配置项；不改 `resolveShortUrl` 的三级优先级（GM → b23.wtf → 代理）。

## I/O & Edge-Case Matrix

| Scenario            | Input / State                                        | Expected Output / Behavior                      | Error Handling      |
| ------------------- | ---------------------------------------------------- | ----------------------------------------------- | ------------------- |
| 无后缀 m3u8 + 片段  | `.../live#t=30`，MIME 判 m3u8                        | playbackUrl 为 `.../live#ext=.m3u8`（片段剥离） | link 保留原 URL     |
| 显式 .opus + 片段   | `song.opus#t=5`                                      | playbackUrl 为 `song.opus#ext=.ogg`             | 同上                |
| 无后缀 opus MIME    | `audio/ogg; codecs=opus`                             | `#ext=.ogg`（原 `.mp3` 误贴修正）               | 推断 format=opus    |
| 用户已带 #ext       | `.../a.m3u8#ext=.m4a`                                | 原样返回（尊重用户）                            | 不覆盖              |
| 显式非 opus + 片段  | `a.mp3#x=1`                                          | playbackUrl 为剥离片段的 `a.mp3`（无缀）        | 宿站按扩展名识别    |
| GM 僵死             | 短链连接无响应                                       | 5 秒 `ontimeout` 触发，落 b23.wtf / 代理兜底    | timeout 字段生效    |
| 整链全僵死          | GM、wtf、代理全部无响应                              | ~16 秒整体兜底返回原 URL，探测照常              | 不再无限挂起        |
| href 回退非 http(s) | 代理无 `X-Final-Url`、页面 `<a href="javascript:…">` | 拒绝该链接，落 `res.url`/原 URL                 | `parseHttpUrl` 校验 |
| 正常短链            | b23.tv 可解析                                        | 三级解析结果不变                                | 回归用例            |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `buildPlaybackUrl`（L421-442）：重排为「已有 `#ext=` → 原样；否则 `url = url.split("#")[0]` 后走原逻辑（opus/oga→`.ogg` 提到 `hasExplicitExt` 判定之前，显式/无后缀两路共用；无后缀 m3u8/flv/music/video 分支照旧）」；`resolveShortUrl`（L819-916）：`gmXhr({...})` 加 `timeout: 5000`，整个函数体 `Promise.race` 兜底 ~16s 返回 `url`；`<a href>` 回退改 `parseHttpUrl(hrefMatch[1].replace(/&amp;/g, "&"))`，命中才返回（`parseHttpUrl` 已从 `parseMediaMetaData` 导入该文件）。
- `src/tools/UrlExtractor.test.ts` — `buildPlaybackUrl` 现有直接单测在哪查（grep `buildPlaybackUrl`）；`resolveShortUrl` 的 GM/代理用例（13.8 时代「短链解析」describe）作改钉/新增模板：GM stub 捕获 `timeout` 字段、僵死→ontimeout→兜底链路、`vi.useFakeTimers` 推进整体兜底、`javascript:` href 拒绝。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 e2e harness（`createFakeNetwork`/`at`/`expectSent`）：新增「无后缀 m3u8 带 `#t=30` → `&1` 的 `s` 带 `#ext=.m3u8`」「无后缀 opus MIME → `#ext=.ogg`」两条端到端。
- `AGENTS.md` — 「宿站直链分发尾缀」行补一句：预存普通 `#` 片段会被剥离后再补 `#ext`；矩阵 §5.3.4 下游交接句同步（归位留给 14.4）。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/UrlExtractor.ts` -- `buildPlaybackUrl` 重排（#ext 尊重 / 片段剥离 / opus 映射前移）+ `resolveShortUrl` GM timeout 与整体兜底 + href 回退校验 -- 三类误伤修复
- [x] `src/tools/UrlExtractor.test.ts` -- 片段/opus/已带 #ext 矩阵单测 + GM timeout/整体兜底/href 拒绝用例 -- 误伤修复证据
- [x] `src/input-behavior-module/InputPlatformAnalysis.test.ts` -- 两条 e2e（带片段 m3u8、无后缀 opus MIME 的 `#ext` 与 `&1.s` 断言） -- 端到端
- [x] `AGENTS.md` 与矩阵 §5.3.4 -- 一行事实同步 -- 文档
- [x] 真站回归 -- `@` 带片段直链与短链正常点播（输入有界、报文 `#ext` 正确） -- 上线验证

**Acceptance Criteria:**

- Given 无后缀直链 `.../live#t=30` 且探测为 m3u8，when 点播，then `&1` 的 `s` 字段为 `.../live#ext=.m3u8`、`o` 字段保留原始 URL（含片段）。
- Given 无后缀直链 MIME 为 `audio/ogg; codecs=opus`，when 点播，then 尾缀为 `#ext=.ogg`。
- Given 用户 URL 已带 `#ext=.xxx`，when 点播，then playbackUrl 原样不覆盖。
- Given GM 短链请求连接僵死，when `@` 该短链，then 最多 ~16 秒内进入探测管线（不再无限挂起），输入框已清空且无泄露。
- Given 代理未回 `X-Final-Url` 且页面首链接为 `javascript:`，when 解析短链，then 该链接被拒绝、回退到 `res.url` 或原 URL。
- Given 无片段直链、正常短链、网易云/B 站链路，when 回归，then 行为逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 主会话（2026-12-07）：quick 审查 4 条（3 low / 1 false）全部处置——守卫锚定 `/#ext=\.[a-z0-9]+$/i`、`inferAudioFormat` 基类型先行（仅 `audio/ogg` 家族看 codecs 认 opus）、Analysis 级挂起短链 e2e（真实拦截入口 + 假时钟推进 16s，`await` 丢失立即红）；prettier 一条证伪（验证命令实际通过）。实现子代理逐一突变验证：每条新测试只红对应回归。
- 主会话（2026-12-07）：真站回归（Forestia、Chrome 155、注入一次）全过——① mux VOD m3u8 带 `#t=30` 片段：卡片+`&1` 正常发出，`s` 为 `s://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`（片段已剥离、无 `#t=30`）、`o` 保留原始 URL 含片段、宿站 hls.js 真实起播（`isShareMediaPlaying` true、currentTime 21s）、输入清空；② 真实短链 `b23.tv/wHdK6aI`（302→B 站视频）：经代理解析（`X-Final-Url`）后卡片+`&1` 正常点播、输入清空；结束 `cut all` 清场。无后缀+片段与 GM 僵死矩阵行为由单测/e2e 钉住（mux 无后缀别名已 404，无公网载体）。证据脚本 `/tmp/iirose-143-live/regress.mjs`。
- 实现者：`resolveShortUrl` 拆出 `resolveShortUrlSteps` 承载原三级链，外层 16 秒整体兜底；`inferAudioFormat` 改喂完整 content-type（旧管道在 HEAD 层已剥 codecs，冻结 AC 的 `audio/ogg; codecs=opus` 输入推不出 opus）——该补齐经 quick 审查裁定需限域（见 Triage）。反向验证：还原基线跑新测试 10/11 红，证明钉住了修复。

## Plan Change Log

## Review Triage Log

- 2026-12-07 quick 第 1 轮（4 条：3 low / 1 false）：
  - low → patch — `buildPlaybackUrl` 的 `#ext=` 尊重守卫未锚定：`#ext=30`（名为 ext 的普通片段参数、无点扩展名）也命中提前返回，`#ext` 永远补不上，视频房黑框误伤对该形态复发；守卫锚定为 `/#ext=\.[a-z0-9]+$/i`（原审查建议的写法）并补该形态测试。
  - low → patch — `inferAudioFormat` 喂完整 content-type 后，`audio/mp4; codecs=opus` / `audio/webm; codecs=opus` 等非 Ogg 容器被 `includes("opus")` 先命中重分类为 `opus` → `#ext=.ogg`（矩阵只定义了 `audio/ogg; codecs=opus`）；改为基类型先行（`audio/ogg` 家族内看 codecs 认 opus，裸 `audio/opus` 照旧，其余容器按基类型不变）并补四条 MIME 用例。
  - false — 「两处 `vi.stubGlobal` 拆行未过 prettier」不成立：`npx prettier --check src/tools/UrlExtractor.test.ts`（计划验证命令）实际通过，拆行形态是 prettier 稳定输出（审查者按列宽手算预测的坍缩与 prettier 实际行为不符）。
  - low → patch — AC4（挂起短链 → ~16 秒内进入探测、输入已清空）只有 `resolveShortUrl` 单测层的覆盖，`Analysis` 装配层无测试钉「await 挂起的解析、settle 前不发不泄露」；补一条 Analysis 级用例（优先真 race + 假时钟推进 16s，harness 冲突时退化为可控 deferred 钉装配）。

## Design Notes

- **片段剥离而非保留**：宿站 `getUrlFileType` 本就剥掉普通片段，playback URL 带着它没有意义；`link`（`&1` 的 `o`）保留原始 URL——宿站自己跟随跳转时片段仍在。用户自带 `#ext=` 视为最强意图（先于一切判定尊重）。
- **整体兜底 ~16s = 三级最坏串行（GM 5 + wtf 4 + 代理 5）+ 余量**：兜底返回原 URL 而不是报错——短链 URL 本身可探测，失败自然走「交还宿站」，无需新文案。
- **GM timeout 5000**：与 ontimeout 处理器（已有）配套；正常短链解析（毫秒级重定向）不受影响。

## Verification

**Commands:**

- `npx vitest run src/tools/UrlExtractor.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts` -- expected: 全绿
- `npm test` -- expected: 103 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/tools/UrlExtractor.ts src/tools/UrlExtractor.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts AGENTS.md` -- expected: 通过（若存量 dirty 先拆 style: 提交）

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录。
