---
title: "审查收尾两小修：cors 覆写白名单与代理 POST 断开收口"
type: bugfix
ticket: 5
created: "2026-12-07"
status: built
baseline_revision: "a3cce97a"
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: ["quick"]
review_loop_iteration: 0
context:
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md"
  - "{project-root}/AGENTS.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 审查对账的两处余留：其一（对抗 #10），`getEffectiveCorsProxy` 每次调用实时读 `window.iirosemedia.cors` 且不校验——页面内任意脚本改写这一个字符串，就能把插件直链探测流量改道到任意服务器；其二（14.1 审查 deferred 项），代理 `parseBody` 只在 `end`/`error` 时 settle，客户端在 POST body 上传中途断开表现为 `aborted`/`close` 而非 `error`，`await` 永不返回，请求闭包挂起到网关超时（既有行为）。

**Approach:** 消费端白名单——`getEffectiveCorsProxy` 只认 `SendFetch.cncors` / `SendFetch.malaysiacors` 两个已知 SCF 地址（`Environment.setEnv` 异步写入的恰是这两值；其余任何改写一律回退 `SendFetch.cors` 默认。平台 API 流量走静态常量本就免疫；loader 覆写路径已被 `setEnv` 开头的 `window.iirosemedia = {}` 清空，无真实灵活性损失）。`parseBody` 补 `req.on("close", reject)`（正常完成后 reject 为 no-op），外层 `catch` 收口，向已断开连接的写由 14.1 已挂的 `res` error 空监听吞掉。各配单测；`app.js` 变更后广州 / 香港双节点重新部署并做回归实测。

</frozen-after-approval>

## Implementation Notes

<!-- oneshot：改动 <100 行且两处互不耦合（前端 / 云函数各一），主会话直接实现。 -->

## Implementation Notes

<!-- oneshot：改动 <100 行且两处互不耦合（前端 / 云函数各一），主会话直接实现。 -->

- 实现：`getEffectiveCorsProxy` 白名单 + 不可变 `cncors` 回退；`parseBody` close-reject + 导出仅供单测；判别性单测（close-only 假 req，删守卫即红——已用突变验证证实）与真实 socket e2e；白名单五臂单测（含投毒变体：`SendFetch.cors` 被污染时回退绝不落到它上）。
- 主会话（2026-12-07）：quick 审查 6 条处置——①static 块投毒（medium→patch）：回退改 `cncors` + 投毒臂单测；平台流量的同一向量（`Api/index.ts` static 块拷贝）记 deferred-work 新条目（既有行为、改面在全部平台路径，需维护者决定）；②app.js 注释与代码矛盾（low→patch 已改真）；③守卫无判别性单测（low→patch：导出 parseBody + close-only 假 req 用例 + 突变验证删守卫即红）；④deferred 台账同轮销账（low→已 resolved，并记实测 Node v24 走 error("aborted") 路径本就 settle 的前提修正）；⑤部署未证实（流程时序，本轮完成）；⑥covers 范围失配（low→改为空并记因：白名单对应对抗 #10、parseBody 对应 14.1 deferred 项，均非 R1–R4 任一需求的字面范围）。
- 主会话（2026-12-07）：双节点部署（各 11,064 字节包、回读校验通过）后实测——① OPTIONS 预检两节点均 204；② 无 maxBytes GET 大响应两节点均 200 + `X-Proxy-Truncated: 1`（4 MiB 截断照常）；③ 网易云两节点均 200 JSON（晴天）。

## Review Triage Log

- 2026-12-07 quick 第 1 轮（6 条：1 medium / 4 low / 1 流程时序）：
  - medium → patch（已修） — `SendFetch.cors` 的 static 块会把加载期覆写原样拷入，白名单的「回退默认」可能落到投毒值上；回退改为不可变 `cncors` 常量并补投毒臂单测。平台流量的同一向量记 deferred（改面在 `Api/index.ts`，全部平台请求路径，需维护者拍板）。
  - low → patch（已修） — app.js L310-313 注释仍写「parseBody 只在 end/error 时 settle」与同提交新增的 close-reject 直接矛盾（14.1 审查曾专条要求改真的位置又漂移）；改真。
  - low → patch（已修） — POST 断开用例的断言两臂兼容（"aborted" || "client disconnected"），在当前 Node 上删掉守卫照样绿——违反「新防线须配反向单测」纪律；导出 parseBody + close-only 假 req 判别性用例（突变验证：删守卫即红）。
  - low → patch（已销账） — deferred 项实现后未同轮关闭台账；补 `resolved:` 行（含实测前提修正：Node v24 mid-body 断开实际走 error("aborted") 路径本就 settle，「永不 settle」不成立于该运行时，守卫为跨版本兜底）。
  - 流程时序 — 双节点部署与回归实测为审查后主会话步骤（本条即其完成记录：OPTIONS 204×2、截断×2、网易云×2）。
  - low → patch（已改） — `covers = ["R1"]` 与实际改动范围不符（白名单对应对抗 #10、parseBody 对应 14.1 deferred，均非 R1 字面范围）；改为空并在 triage 记因。

## Verification

**Commands:**

- `npx vitest run src/tools/parseMediaMetaData.test.ts src/Api/corsAnywhereProxy.test.ts` -- expected: 全绿（含白名单三臂与 POST 断开用例）
- `npm test` -- expected: 103 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/tools/parseMediaMetaData.ts cloud/cors-anywhere/app.js src/tools/parseMediaMetaData.test.ts src/Api/corsAnywhereProxy.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 双节点部署（`deploy_function_package.py` 广州 / 香港）后：OPTIONS 预检 204、无 maxBytes GET 截断照常、网易云经两节点 200 JSON。
