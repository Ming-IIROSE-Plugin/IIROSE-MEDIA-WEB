---
title: "审查收尾两小修：cors 覆写白名单与代理 POST 断开收口"
type: bugfix
ticket: 5
created: "2026-12-07"
status: in-review
baseline_revision: "a3cce97a"
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: ['quick']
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

## Verification

**Commands:**

- `npx vitest run src/tools/parseMediaMetaData.test.ts src/Api/corsAnywhereProxy.test.ts` -- expected: 全绿（含白名单三臂与 POST 断开用例）
- `npm test` -- expected: 103 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/tools/parseMediaMetaData.ts cloud/cors-anywhere/app.js src/tools/parseMediaMetaData.test.ts src/Api/corsAnywhereProxy.test.ts` -- expected: 通过

**Manual checks (if no CLI):**

- 双节点部署（`deploy_function_package.py` 广州 / 香港）后：OPTIONS 预检 204、无 maxBytes GET 截断照常、网易云经两节点 200 JSON。
