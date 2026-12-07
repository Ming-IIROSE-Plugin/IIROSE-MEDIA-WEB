---
title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。- [x]title: "直链发送前判定五项决策落地（FLV 非法体 / 双读不到 / 经代理 404 / HEAD 名单 / 直连上限）"
type: feature
ticket: 2
created: "2026-12-07"
status: built
baseline_revision: "692007af20f013f58dbceed4083b7029f3d2239f"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/epic-direct-link-review-hardening.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 拍板的五项判定决策尚未落地：FLV 返回 200 但内容不是 FLV 时按 `d: 0` 发出（宿站立即停播）；直连与代理都读不到的 HLS 照发（必是死点播）；经代理（机房出口 IP）拿到的 404/410 也判「已失效」（geo-404 误杀可播直链）；HEAD 降级只认 403/404/405/501；m3u8 直连正文无上限读入页面内存。

**Approach:** 按判定矩阵实现并端到端断言：新增两类拦下原因（`invalid` 非法体 / `unreadable` 读不到）与两条提示文案；失效判定全部改为「仅 direct 确认」（`statusVia` 贯穿 m3u8/FLV/容器头读三条路径）；HEAD 名单扩 429 与 500/502/503；m3u8 直连读取按 1 MiB 封顶（超限按读不到处理）。矩阵 §4.2/§4.4 与 AGENTS.md 直链坑位同步。

## Boundaries & Constraints

**Always:**

- 判定顺序保持：超时 → 失效（仅 direct 确认）→ 没开跨域 → 读不到 → 非法体；401/403 照常发出仅指盲播格式（FLV / 容器族，13.9 规则），m3u8 直连拿到非 2xx（浏览器确认）按读不到拦下（2026-12-07 维护者拍板，取代「一律照常发出」）。
- 无扩展名直链的 404/410 仍交还宿站不提示（13.9 规则不变）；新拦下只加在「已确认播不了」的情形上。
- 用户可见文案必须从探测结果到 `ShowMessage.show` 端到端断言（仓库提交纪律）；`directMediaBlockedMessage` 仍是文案唯一产出点。
- 零新依赖；`npm test` 与 `npm run build` 全绿；网易云/B 站、纯文本 `@词`、私聊防泄露零回归。

**Never:**

- 不做 14.1（已上线）的代理改动、14.3 的管线小修（`#` 片段 / opus 尾缀 / GM timeout）、14.4 的文档归位——本票只做矩阵与 AGENTS.md 的判定事实同步。
- 不改 8 秒共享预算、`#ext=.xxx` 拼接、双封面协议与三态封面。
- 不给 m3u8 上限做配置项；不为「读不到」区分具体网络原因（文案一句话，不暴露细节）。

## I/O & Edge-Case Matrix

| Scenario                     | Input / State                           | Expected Output / Behavior                                                           | Error Handling     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ------------------ |
| 显式 .flv 2xx 非法体         | 直连 200/206、开头解不出 FLV            | 拦下「直链内容异常，房间里播不了」，零点播报文                                       | ①新 `invalid` 原因 |
| 显式 .flv 401/403            | 直连或经代理非 2xx（非 404/410）        | 照发 `d: 0`（不变）                                                                  | 13.9 规则          |
| 显式 .flv 双拒               | 直连与代理都 reject                     | 拦下「直链读取失败，房间里播不了」（原 d:0 照发，FLV 与 hls.js 同读不到，同 ② 哲学） | ②新 `unreadable`   |
| 显式 .m3u8 direct 404        | 直连读到 404/410                        | 拦下「直链已失效（404）」（不变，direct 确认）                                       | ③仅 direct         |
| .m3u8/.flv 代理 404          | 直连被拦、代理 404/410                  | 拦下「直链读取失败」（原「已失效」——geo-404 误杀修正）                               | ③                  |
| .m3u8 双读不到 / 内容非 m3u8 | 直连与代理都读不到，或列表无媒体标签    | 拦下「直链读取失败」（原照发 d:0）                                                   | ②                  |
| 无扩展名 m3u8/flv 读不到     | HEAD 判型后探测 failed                  | 拦下「直链读取失败」（原照发 d:0 / 交还）                                            | ②                  |
| 无扩展名 404/410             | direct 读到 404/410                     | 交还宿站不提示（不变）                                                               | 13.9 规则          |
| HEAD 被拒 429/500/502/503    | 无扩展名直链 HEAD 收这些码              | 降级 `Range: bytes=0-0` GET 探测                                                     | ④                  |
| m3u8 直连 > 1 MiB            | 直连 2xx、content-length 或实读超 1 MiB | 按读不到处理 → 拦下「直链读取失败」                                                  | ⑤                  |
| 网易云/B 站既有链路          | 平台搜索/点播                           | 行为与报文不变                                                                       | 回归用例           |

</frozen-after-approval>

## Code Map

- `src/tools/UrlExtractor.ts` — `HEAD_FALLBACK_STATUSES`（L81，扩码）；`checkFlvPlayable`（L473-512，重排判定：2xx 无结论→`invalid`，双拒→`unreadable`，gone 需 `statusVia==="direct"`）；两个 m3u8 分支（L573-601 显式、L687-719 无后缀：`meta.failed`→`unreadable`、gone 加 via 条件）；`DirectMediaBlock` 类型扩 `{reason:"invalid"} | {reason:"unreadable"}`。
- `src/tools/parseMediaMetaData.ts` — `FlvReachabilityResult` 与 `MediaDurationProbeResult` 加 `statusVia?: "direct"|"proxy"`（`fetchM3U8Text` L528-607、`probeFlvReachability` L731-788 标注状态来源；`walkM3U8` 透传）；`fetchM3U8Text` 直连路径加 1 MiB 封顶（读前校验 content-length，超限返回 `{ok:false}`；无长度则 reader 封顶，复用 `readResponseCapped` 的写法但本地实现 ≤20 行——该工具在 containerMetadata 内未导出）。
- `src/tools/containerMetadata.ts` — `fetchSingleRange`（L2336-2340）：`onGone` 仅在 `transport === "direct"` 时回调（代理 404/410 照旧 `stopFallback` 但不回调）。
- `src/input-behavior-module/InputPlatformAnalysis.ts` — `directMediaBlockedMessage`（L85-95）加 `invalid`/`unreadable` 两个文案分支。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` — Entry 9 端到端 describe（L1275-2254）：harness 为 `createFakeNetwork`/`fresh`/`at`/`expectBlocked`（showSpy+alertMock 双断言，L1276 注释「文案写错和实现一起红」）/`expectSent`/`expectHandedBack`；常量区 L1277-1280 加两条新文案字面量。改钉：L2086/L2108（FLV d:0→invalid 拦下）、L1828/L1855（读不到照发→unreadable 拦下）、L1699/L1718/L1746（代理 404 误杀→照发）；新增 429/502 HEAD 降级、直连 1 MiB 拦下、FLV 401/403 仍照发的 e2e。
- `src/tools/UrlExtractor.test.ts` — L849 状态循环拆分（2xx→invalid 拦下；401/403/500→照发 d:0）；L897 第二臂（直连被拦+代理 404→unreadable）；L930（双拒→unreadable）；HEAD 用例按 L517/L554 两连发模板补 429/500/502/503。
- `src/tools/parseMediaMetaData.test.ts` — `probeFlvReachability`/`probeM3U8` 的 statusVia 断言（L667/L313 系列）；直连 1 MiB 封顶新增（按 L1064「直连流式读+cancel」写法：content-length 超限拒读、无长度 reader 超限即 cancel）。
- `src/tools/containerMetadata.test.ts` — L1594（经代理 404/410 → 不回调 onGone）改钉；L1575（直连 → 回调）不变。
- `_bmad-output/…/direct-link-metadata-matrix.md` §4.2（判定顺序与「仅 direct 确认」）与 §4.4（直连 1 MiB 上限，取代「不设上限」）；`AGENTS.md` 直链坑位行同步。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts` -- `statusVia` 贯穿 m3u8 与 FLV 探测结果；`fetchM3U8Text` 直连 1 MiB 封顶 -- 失效判定的传输来源与内存上限
- [x] `src/tools/UrlExtractor.ts` -- `checkFlvPlayable` 重排（invalid / unreadable / direct-gone）；两个 m3u8 分支消费 `failed` 与 via；`HEAD_FALLBACK_STATUSES` 扩 429/500/502/503；`DirectMediaBlock` 扩两原因 -- 五项决策的判定层
- [x] `src/tools/containerMetadata.ts` -- `onGone` 仅 direct 回调 -- 决策③
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- `directMediaBlockedMessage` 加两条文案 -- 文案唯一产出点
- [x] 四个测试文件 -- 按 Code Map 改钉与新增（含新文案端到端字面断言） -- 决策证据
- [x] 矩阵 §4.2/§4.4 与 `AGENTS.md` 直链坑位同步 -- 事实同步（归位留给 14.4）
- [ ] 真站回归 -- 媒体分享房实测：`.flv` 假文件拦下、双读不到 m3u8 拦下、直连可读 m3u8 照常起播、网易云/B 站与私聊防泄露无回归 -- 上线验证

**Acceptance Criteria:**

- Given 显式 `.flv` 直连 200 但开头非 FLV，when `@` 点播，then 不发卡片与 `&1`、原文不进聊天，点播者看到「直链内容异常，房间里播不了」。
- Given `.m3u8` 直连与代理都读不到（或代理 404），when 点播，then 拦下并提示「直链读取失败，房间里播不了」；direct 读到 404 仍提示「直链已失效（404）」；无扩展名 direct 404 仍交还宿站。
- Given 无扩展名直链 HEAD 回 429/500/502/503，when 点播，then 降级 `Range: bytes=0-0` GET 探测（网络面板可见第二次请求）。
- Given 直连 m3u8 超 1 MiB，when 点播，then 读满 1 MiB 即 cancel（不再继续拉），按读不到拦下。
- Given `.mp4` 直连被拦、经代理 404（geo-404），when 点播，then 照常发出且时长取探测值（不再误报已失效）。
- Given 网易云/B 站搜索与点播，when 回归，then 行为与报文逐字节不变；`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者：矩阵 Row 5/7 的「读不到」按宽解释落地——m3u8/FLV 经代理拿到 404/410 或双方非 2xx 也算读不到（对 `.mp4` 容器头读路径不适用，照旧照发）；8 个触及文件中 7 个在 HEAD 存量 prettier-dirty，edit 工具自动格式化混入重排（提交时拆 style:）。

## Plan Change Log

- 2026-12-07 quick 第 1 轮 intent_gap：冻结「401/403 一律照常发出」与已实现的 m3u8 拦下冲突；维护者拍板选项 a——m3u8 直连非 2xx 按读不到拦下、FLV/盲播格式维持照发。冻结 Always 条款同轮改写，判定实现零改动（现行实现即选项 a）。KNOWN-BAD 避免项：把 401/403-照发写成不分格式的一律条款（13.9 的原始理由只成立于盲播格式）。KEEP：statusVia 贯穿、判定顺序（超时→失效→跨域→读不到→非法体）、两条新文案与全部端到端字面断言在重推导时必须保留。

<!-- Append-only. Populated by step-04 during review loops. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：1 intent_gap / 5 low / 1 false）：
  - low → patch — `parseMediaMetaData.ts` `readFlvHeaderDuration` 的空结论既含「解析判非 FLV」也含「读流中途错误 / 无 reader 回退」，`probeFlvReachability` 一律折叠成 `invalidBody`（「内容异常」文案误标瞬态错误）；拆开：读不出结论路由 `unreadable`（「读取失败」），仅字节解析判非 FLV 才 `invalidBody`。
  - intent_gap → 交维护者 — 冻结 `Always`「401 / 403 一律照常发出（13.9 规则不变）」与已实现的「显式 m3u8 直连 401/403/500 + 代理 403 → 拦下『直链读取失败』」冲突：m3u8 直连拿到非 2xx 即浏览器确认播不了（hls.js 同样收到该状态），但 13.9 记录的 401/403-照发未分格式。冻结文本归维护者，待拍板后按方向修补并同轮改写冻结条款。
  - low → patch — `AGENTS.md` 与矩阵 §4.2 写「容器头读也带 statusVia」与实现不符（容器路径以 `onGone` 仅 direct 回调实现「仅直连确认」）；机制描述改真。
  - low → patch（提交时） — 工作区混入纯 prettier 重排（containerMetadata.ts 等存量 dirty 文件）；按 14.1 模式先提 `style:` 纯重排提交再提功能 diff。
  - low → patch — `readM3U8TextCapped` 无 reader 回退按 `text.length`（字符数）封顶，多字节列表最坏约 3× 字节；改按编码后字节数比较（仅 jsdom 路径可达，真实浏览器恒有 reader）。
  - low → patch — `UrlExtractor.test.ts` 的 `.flv` 2xx-invalid 循环喂无 reader mock（拦下结论来自回退而非 FLV 字节解析）；改喂真实非 FLV 字节流（内容级覆盖 e2e 与 parseMediaMetaData 层已存在）。
  - false — 「真站回归未完成」是工作流时序使然：step-03 边界禁止实现子代理做真站操作，该任务按计划在审查通过后由主会话执行。

## Design Notes

- **新文案（批准即定稿）**：`invalid` →「直链内容异常，房间里播不了」；`unreadable` →「直链读取失败，房间里播不了」。与既有「源站未开放跨域，房间里播不了」同款式（不露原始码、一句原因）。每次 `@` 被拦都提示、不去重（同既有三类）。
- **判定矩阵（实现与测试共用）**：超时 → 失效（仅 `statusVia==="direct"`）→ 没开跨域（直连被拦+代理 2xx）→ 读不到（failed / 双拒 / 代理 404 / 超上限）→ 非法体（FLV 2xx 解不出）。FLV 双拒纳入 `unreadable` 与 ② 同哲学（flv.js 同样读不到）；无扩展名 404/410 交还宿站的 13.9 规则不动。
- **`statusVia` 而非重构**：三条路径（m3u8 / FLV / 容器头读）各自标注状态来源，判定层统一问 via——比抽出公共「探测结果」类型改动小、测试可逐条钉。
- **直连封顶不做配置**：与代理路径的 1 MiB 常量同值（`M3U8_PROXY_MAX_BYTES` 复用）；`getM3U8Duration`（影视逐集时长）随之在 >1 MiB 时返回 0，正常剧集列表远小于此。
- **改钉测试是本票的一半**：L2086/L2108/L1828/L1855/L1699/L1718/L1746/L849/L897/L930/L1594 全部按矩阵新期望重写——这些用例钉的正是被推翻的旧行为。

## Verification

**Commands:**

- `npx vitest run src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 全绿
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/input-behavior-module/InputPlatformAnalysis.ts src/tools/UrlExtractor.ts src/tools/parseMediaMetaData.ts src/tools/containerMetadata.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/tools/UrlExtractor.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 真站回归按 Tasks 最后一项执行并记录（含 `@` 假 FLV、双读不到 m3u8、可读 m3u8 起播、平台回归）。
