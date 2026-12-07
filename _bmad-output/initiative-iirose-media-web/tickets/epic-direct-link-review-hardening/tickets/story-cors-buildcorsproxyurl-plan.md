---
title: "CORS 代理韧性三件套与 buildCorsProxyUrl 两臂单测"
type: feature
ticket: 1
created: "2026-12-07"
status: built
baseline_revision: "6165c9b4ec4d5c9deb07787682c889f8d9c682f5"
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md"
  - "{project-root}/docs/deployment/tencent-cloud-functions.md"
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 审查发现 Cors-Anywhere 转发函数三个线上风险：无 `maxBytes`/`Range` 的默认 GET 响应体无字节上限（网易云/B 站全部平台流量走此路径，公网无鉴权，大响应 OOM 共享实例）；20 秒总时限只管到响应头（`settle()` 即清闹钟），慢滴响应体可无限续命；`res` 无 error 监听、客户端断开后仍继续拉上游并向死连接写（Node 未处理 error 可杀进程）。另 `buildCorsProxyUrl` 对无 `?` 基址静默丢 `maxBytes`，零测试覆盖。

**Approach:** 在 `cloud/cors-anywhere/app.js` 加三道闸门——默认字节上限（截断复用 `X-Proxy-Truncated`）、总时限贯穿到响应完成（`settle()` 不再清闹钟、`finish()` 清）、`res` error/close 监听（客户端断开即 `retire` 上游）；`buildCorsProxyUrl` 无 `?` 行为按现状钉直接单测（含畸形 URL 断言）。改完先推插件、再广州/香港双节点部署并实测，既有能力零回归。

## Boundaries & Constraints

**Always:**

- 零新依赖：代理只用 Node 内置模块，`cloud/cors-anywhere/` 仍只有 `app.js` + `scf_bootstrap` + `package.json`。
- 既有能力零回归：OPTIONS 204、`X-Proxy-Content-Length`、显式 `maxBytes` 截断、Range+200 的 64 KiB 默认截断、跳转与 `X-Final-Url`、SSRF fail-closed、B 站 412 换 UA 重放、上游证书校验，全部照旧。
- 部署纪律：先推插件（普通 `git push` 触发 CI），再 `python3 scripts/deploy_function_package.py --name Cors-Anywhere --region ap-guangzhou --dir cloud/cors-anywhere`（ap-hongkong 再一次），凭据经 `TENCENT_SECRET_ID/KEY` 环境变量（`.secrets/tencent-cloud.json`），不进代码/日志/提交。
- `app.js` 顶部改动记录注释块新增 `2026-12-07 · Epic 14.1` 一段，`docs/deployment/tencent-cloud-functions.md` 的截断与时限 bullet、matrix §4.3 时限句同步更新。

**Never:**

- 不做 14.2 的五项判定决策、14.3 的管线小修、14.4 的文档归位（本票只做事实同步的最小文档改动）。
- 不改 `buildCorsProxyUrl` 的生产行为（无 `?` 丢弃 `maxBytes` 是正确行为：path 式代理会把 query 并进目标 URL，追加会污染目标；本票只钉测试）。
- 不做流式 pipe 改造（响应仍全缓冲一次回发）；不动前端探测管线与 `SendFetch`/`neteaseRequest`；不重构 412/跳转逻辑（只加守卫）。

## I/O & Edge-Case Matrix

| Scenario               | Input / State                                | Expected Output / Behavior                                                     | Error Handling                        |
| ---------------------- | -------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| 无上限 GET 大响应      | GET 无 maxBytes 无 Range，上游回 > 4 MiB 200 | 200 + `X-Proxy-Truncated: 1`，body ≤ 4 MiB，上游连接立即断                     | 截断走现有 `abortAndTruncate`         |
| 慢滴响应体             | 上游响应头快到、body 每 ~100ms 滴 1 字节     | 总时限（`headersTimeoutMs`，默认 20s）到点 504，上游连接销毁                   | `fail(504)`（响应未发出前才写）       |
| 客户端提前断开         | 客户端 abort，上游仍在慢滴 body              | 上游连接立即销毁（`abortedPaths` 可观测），无未处理 error、不写死连接          | `res.on("close")` 且 `!writableEnded` |
| 显式 maxBytes          | 请求带 `maxBytes=N`                          | 照旧按 N 截断（新默认上限不覆盖显式值）                                        | 不变                                  |
| HEAD / 204 / 304       | noBody 响应                                  | 不设字节上限、不触发截断                                                       | 不变                                  |
| Range + 上游无视回 200 | 带 Range 的 200                              | 照旧按 64 KiB（比默认 4 MiB 更紧）截断                                         | 不变                                  |
| 412 重放与跳转链       | B 站 412 → 换 UA 重走；多跳 3xx              | 全程仍在一个总时限窗口内（含重放与 body）                                      | 到点 504 照旧                         |
| buildCorsProxyUrl 两臂 | 基址含 `?url=` / 不含 `?`                    | 前者追加 `&maxBytes=`；后者返回裸基址且**绝不**出现 `maxBytes`（防畸形 query） | 纯函数无异常路径                      |

</frozen-after-approval>

## Code Map

- `cloud/cors-anywhere/app.js` -- 全部三道闸门的落点：`DEFAULT_RANGE_FALLBACK_MAX_BYTES`/`MAX_ALLOWED_MAX_BYTES`（L49-50）；`byteLimit` 三元（L396-402，补默认臂）；`finish`（L408-458，清闹钟）；`abortAndTruncate`（L460-465）；`settle`（L524-529，去掉 `clearTimeout`）；`fail`/`retire`/`forbid`（L530-538）；`headersTimer`（L674-682，回调不变）；`handleRequest` 开头（L288 附近，挂 `res.on("error")` 与 `res.on("close")`）；`proxyRes.on("error"/"aborted")` 守卫（L506-516，补 `_imwRetired` 检查）。响应是全缓冲一次回发，客户端在 finish 前收到不到任何字节——这是 504 仍可发送的前提。
- `src/Api/corsAnywhereProxy.test.ts` -- 代理门禁测试：顶层 `describe("cloud/cors-anywhere/app.js")`；helper `sendRequest`/`proxyPath`/`startProxy`/`waitFor`/`listenServer`；上游 `upstreamA/B` 带观测桩 `seen`/`abortedPaths`/`infiniteStreamChunksSent` 与现成端点 `/over-4mb`、`/infinite-stream`；代理实例 `localProxy`（allowAddress+lookup）与 `slowProxy`（`headersTimeoutMs: 300`）。maxBytes/Range 用例区在 L572-683；时限用例在「B 站 412 重放与到头总时限」describe（L1115，L1170 现有「响应体慢不算超时」用例钉的是旧行为，**必须改钉**）；res error/客户端断开**需新开 describe**。
- `src/tools/parseMediaMetaData.test.ts` -- `describe("直链探测共享底层工具")`（L1164）已含 parseHttpUrl/parsePositiveInt/isAbortLikeError/createTimeoutSignal 直接单测；`buildCorsProxyUrl` 加进具名 import（L3-12）后在此新增用例，纯函数零 mock；`SendFetch.cncors` 以 `?url=` 结尾可当带-? 基址样例。
- `docs/deployment/tencent-cloud-functions.md` -- 「代理的约束」列表的截断与时限 bullet（L35 附近）与门禁说明（L73/L78）随行为更新。
- `scripts/deploy_function_package.py` -- argparse 只有 `--name`/`--region`/`--dir`，无 dry-run；鉴权 `TENCENT_SECRET_ID/KEY` 环境变量（缺失退出码 2），上传前后 zip 校验。

## Tasks & Acceptance

**Execution:**

- [x] `cloud/cors-anywhere/app.js` -- ① `byteLimit` 补默认臂：`noBody ? null : requestedMaxBytes ?? (hasRange && statusCode === 200 ? 64 KiB : 4 MiB 新常量 DEFAULT_BODY_MAX_BYTES)`；② `settle()` 去掉 `clearTimeout(headersTimer)`、`finish()` 里清（成功/截断都终止计时）；③ `handleRequest` 开头挂 `res.on("error", () => {})` 与 `res.on("close", () => { if (!res.writableEnded && 未完成) { settle(); retire(currentReq); } })`；④ `proxyRes` error/aborted 守卫补 `_imwRetired`；顶部注释块加 `2026-12-07 · Epic 14.1` 改动记录 -- 三道闸门与断连清理
- [x] `src/Api/corsAnywhereProxy.test.ts` -- 顶层 describe 新增：无上限 GET 大响应按 4 MiB 截断带 `X-Proxy-Truncated: 1` 且上游连接即断（用 `/over-4mb`）；慢滴 body 在 `slowProxy` 总时限到点回 504；**改钉** L1170「响应体慢不算超时」为新行为；新开 describe 覆盖客户端断开（client abort 后 `waitFor` 上游 `abortedPaths` 记录且 `infiniteStreamChunksSent` 停增、进程无未处理 error）；显式 maxBytes / HEAD / Range+200 三条回归用例各一（钉「不被新默认臂改变」） -- 闸门与守卫的证据
- [x] `src/tools/parseMediaMetaData.test.ts` -- 「直链探测共享底层工具」新增 `buildCorsProxyUrl` 直接单测：带 `?url=` 基址追加 `&maxBytes=`；无 `?` 基址返回裸基址且 `not.toContain("maxBytes")`；不传 maxBytes 原样拼接 -- 钉住两臂行为
- [x] `docs/deployment/tencent-cloud-functions.md` -- 截断 bullet 补默认 4 MiB 上限、时限 bullet 改「到响应体完成」；`direct-link-metadata-matrix.md` §4.3 时限句同步一行 -- 事实同步（归位留给 14.4）
- [x] 部署与实测 -- 门禁 `npx vitest run src/Api/corsAnywhereProxy.test.ts` 全绿后：推插件 → 双节点 `deploy_function_package.py` → 两节点各实测：无 maxBytes GET 大响应截断（`X-Proxy-Truncated: 1`）、慢滴端点（如 `httpbingo.org/drip?duration=25`）回 504、网易云与 B 站搜索直连代理仍 200 JSON -- 上线与回归

**Acceptance Criteria:**

- Given 无 maxBytes/Range 的 GET、上游回 >4 MiB 响应，when 经任一节点代理，then 客户端收到 `X-Proxy-Truncated: 1` 且 body ≤ 4 MiB，上游连接在截断时立即断开。
- Given 上游响应头已到但 body 每 ~100ms 滴 1 字节，when 总时限到点，then 客户端收到 504、上游销毁；显式 maxBytes、HEAD、Range+200 行为与改动前逐字节一致。
- Given 客户端在响应发出前断开，when 上游仍在滴 body，then 上游连接立即关闭、代理进程无未处理 error 且不向死连接写。
- Given `buildCorsProxyUrl(target, "https://p.example/", 1024)`，when 调用，then 返回 `https://p.example/<enc>` 且串里不含 `maxBytes`；带 `?url=` 基址照旧追加 `&maxBytes=1024`。
- Given 双节点部署完成，when 直连实测，then 截断 / 504 / 网易云 / B 站四项通过，`npm test` 与 `npm run build` 全绿。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation: decisions made, files touched, surprises
     encountered. Never delete this section. -->

- 实现者报告：最终跳的 `settle()` 调用被移除（计划只写了「settle() 不清闹钟」）——否则闹钟回调的 `if (settled) return` 会让 504 在 body 阶段失效；body 阶段保持 `settled=false` 是闸门②生效的必要条件。测试端点 `/over-4mb` 改为 `res.write` 不 `end`（Content-Length 照声明）：保证截断销毁上游时「连接立即断」在 `abortedPaths` 里确定性可观测，测试内已注明原因。
- 主会话（2026-12-07）：五个被改文件在 HEAD 存量 prettier-dirty，已按提交纪律先提 `style:` 纯重排提交（`602c8eda`）再叠功能改动，功能 diff 977→413 行。
- 主会话（2026-12-07）：quick 审查 5 条（1 medium/3 low/1 false）已全部处置——patch 四项（settle 恢复清闹钟 + proxyRes 错误路径先 settle、客户端断开用例与 POST 注释改真、buildCorsProxyUrl 补畸形输入臂）由实现子代理完成并复验 1974/1974 全绿；POST body 阶段客户端断开的 parseBody 挂起（既有行为）记 deferred-work。
- 主会话（2026-12-07）：双节点部署（GZ/HK 各 10,889 字节包、回读校验通过）后实测——① 截断：两节点均 200 + `X-Proxy-Truncated: 1`、body 恰 4,194,304、`X-Proxy-Content-Length` 透出真实大小（HK 对 30 MB 文件、GZ/HK 对 5.8 MB npmmirror 跳转后文件，顺带验证跳转跟随）；② 慢滴：公网慢滴端点（httpbingo duration/delay 上限 10s）与本机公网入站（腾讯侧被防火墙 DROP）均不可用，按计划 fallback 以「本地真实慢滴服务器 + 部署代码本地运行」端到端验证——20.0s 整点 504 `upstream headers timeout` 且上游连接销毁，另有 slowProxy 单测 6 连绿；③ 网易云：两节点 200 JSON 真实搜索结果；④ B 站 view：两节点 code 0（-404 样例为视频仅 CN 可见，直连同样 -404）。
- 部署观察（记录，非缺陷）：GZ 函数 URL 网关有 10s 调用上限（慢速大文件回 433 `Invoking task timed out after 10 seconds`，改前全量缓冲必撞、改后 4 MiB 截断已收窄）；不可达上游约 5s 即回 504 `upstream timeout after 20000ms`（`setTimeout(20000)` 在连接挂起时的既有 Node 行为，destroy 路径本轮未动）。，已按提交纪律先提 `style:` 纯重排提交（`602c8eda`）再叠功能改动，功能 diff 977→413 行。

## Plan Change Log

<!-- Append-only. Populated by step-04 during review loops. Do not modify or delete existing entries.
     Each entry records: what finding triggered the change, what was amended, what known-bad state
     the amendment avoids, and any KEEP instructions (what worked well and must survive re-derivation).
     Empty until the first bad_plan loopback. -->

## Review Triage Log

- 2026-12-07 quick 第 1 轮（5 条：1 medium / 3 low / 1 false）：
  - medium → patch — `cloud/cors-anywhere/app.js`：`settle()` 去掉 `clearTimeout` 后，403 / 502 / 上游错误 504 / 客户端断开等非 finish 终态把 20 秒闹钟留挂到自然到点，proxyRes error 路径的迟到 `fail(504)` 还做冗余 retire——旧实现 settle 即清，本轮引入的回归；修法：`settle()` 恢复清闹钟（412 重放不经过 settle，不受影响），proxyRes error/aborted 守卫先 settle 再 sendProxyError。
  - low → patch — `src/Api/corsAnywhereProxy.test.ts` 客户端断开用例注释声称「能通过即证明无未处理 error」，但同一 diff 的 `res.on("error")` 空监听恰好吞掉这类错误，断言无判别力；注释改为只陈述实际证明的（上游作废 + 分片冻结），「不写死连接」注明由 discardUpstream 先 settle 结构性保证。
  - low → patch（注释）+ defer（行为） — `app.js` 新注释称 POST body 阶段断开「走外层 catch 即可」，实际客户端中断表现为 `aborted`/`close`，`parseBody` 只在 end/error settle、await 永不返回——挂起为既有行为（非本轮引入，记 deferred-work），本轮把注释改真。
  - false — 「部署与实测未完成」是工作流时序使然：step-03 规则禁止实现子代理远程操作，Task 5（推送/双节点部署/四项实测）按计划在审查通过后由主会话执行；不构成代码缺陷。
  - low → patch — frozen Approach 的「畸形 URL 断言」按 Design Notes 定义（`not.toContain("maxBytes")` 防好心修成畸形 query）已交付，但按「畸形输入」读法缺输入臂；补空基址/裸 `?` 基址/带 `#` 目标等 2–3 条纯函数断言使两种读法都成立。

## Design Notes

- **默认上限取 4 MiB（= `MAX_ALLOWED_MAX_BYTES`）**：平台流量全是小 JSON，真实 >4 MiB 响应在 SCF 网关本就失败（矩阵 §5.3.3 实测 8.9 MB 全量缓冲直接挂）；独立常量 `DEFAULT_BODY_MAX_BYTES` 便于测试注入区分语义。
- **总时限设计**：`settle()` 只置位不清闹钟，`finish()` 清——把「到头」语义从「拿到响应头」延到「响应完成」，文档与代码注释同步改；`fail(504)` 在 `finish()` 前调用时 `res.headersSent` 为假，504 仍可发（全缓冲架构的前提，Design 依赖它）。
- **客户端断开判定**：用 `res.on("close")` + `!res.writableEnded`（Node http 语义：close 时已写完为正常结束）；进入 `retire(currentReq)` 前先 `settle()` 防后续回写。`proxyRes` 的 error/aborted 守卫必须补 `_imwRetired`，否则 retire 触发的 aborted 会打无谓的 console 噪声。
- **buildCorsProxyUrl 钉而不修**：path 式 cors-anywhere 把 `/` 后整段（含 query）当目标 URL，追加 `?maxBytes=` 会污染目标；丢弃是对的，测试断言 `not.toContain("maxBytes")` 就是防「好心修成畸形 URL」的回归。

## Verification

**Commands:**

- `npx vitest run src/Api/corsAnywhereProxy.test.ts` -- expected: 全绿（含新用例与改钉用例）
- `npx vitest run src/tools/parseMediaMetaData.test.ts` -- expected: 全绿（含 buildCorsProxyUrl 两臂）
- `npm test` -- expected: 103+ 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check cloud/cors-anywhere/app.js src/Api/corsAnywhereProxy.test.ts src/tools/parseMediaMetaData.test.ts docs/deployment/tencent-cloud-functions.md` -- expected: 通过

**Manual checks (if no CLI):**

- 双节点部署后 curl 实测四项（截断 / 慢滴 504 / 网易云 / B 站），记录响应头证据；慢滴公共端点不可达时以本地 slow-drip server + 单测证据替代并注明。
