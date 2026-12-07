---
title: "移除 SendFetch 加载期覆写拷贝：平台流量代理前缀不可投毒"
type: bugfix
ticket: 6
created: "2026-12-07"
status: built
baseline_revision: "11ce9111"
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

**Problem:** 14.5 审查第 1 条 deferred 项（维护者已拍板处理）：`Api/index.ts` 的 static 块在模块求值时把 `window.iirosemedia.cors` 原样拷进 `SendFetch.cors`（历史 loader 兼容，loader 已不存在、`Environment.setEnv` 也会先清空 `window.iirosemedia`）——宿主页脚本先于插件 bundle 执行，写一次该全局即可永久投毒这个「常量」，影视采集流量（`platformSearchSources.ts`）与 `getBilibiliCors()` 兜底臂都读它。

**Approach:** 删除 static 块——`SendFetch.cors` 恒为广州常量（与 `cncors` 同值，模块加载即终值），平台流量与 B 站兜底臂的读取点不需要改动、正常路径零行为变化；直链路径已由 14.5 的白名单 + 不可变回退闭环。加判别性单测：先设 `window.iirosemedia.cors` 为毒值、`vi.resetModules()` 后动态 import，断言 `SendFetch.cors` 仍为广州常量（static 块存在时该用例必红）。纯前端改动，CI 上线即生效。

</frozen-after-approval>

## Implementation Notes

<!-- oneshot：删除 9 行 + 1 个判别性测试，主会话直接实现。 -->

## Implementation Notes

<!-- oneshot：删除 9 行 + 1 个判别性测试，主会话直接实现。 -->

- 实现：删除 `Api/index.ts` 的 static 块并留移除注释与白名单指针；判别性单测（毒值预置 + `vi.resetModules()` + 动态 import，static 块回潮即红——已用突变验证证实）。
- 主会话（2026-12-07）：quick 审查 4 条处置——①14.5 遗留的「static 块投毒」注释前提失效（low→patch：两处注释改真——`getEffectiveCorsProxy` 回退注释与投毒回归臂注释，明确后者是防御性回归、页面脚本实际够不到 SendFetch）；②审查 diff 漏了 tickets.toml 的 story 6 注册行（low→提交时纳入）；③`.agent/` 未被 gitignore（low→提交时精确 add 本票文件，不夹带）；④验证上下文确认：静态导入图先于 `APP.init()` 求值、无生产代码动态 import `Api` 或写 `SendFetch.cors`、正常路径零行为变化。
- 变更文件：`src/Api/index.ts`、`src/Api/SendFetch.test.ts`、`src/tools/parseMediaMetaData.ts`（注释）、`src/tools/parseMediaMetaData.test.ts`（注释）、`tickets.toml`（story 6 注册）、本计划文件。

## Review Triage Log

- 2026-12-07 quick 第 1 轮（4 条：4 low）：
  - low → patch（已修） — `getEffectiveCorsProxy` 回退注释仍以「static 块投毒」为由，而该块正是本票删除的对象；连同投毒回归臂注释一并改真（后者注明是防御性回归：UMD 不暴露 SendFetch，页面脚本实际够不到）。
  - low → patch（提交时纳入） — 审查 diff 只含两个 src 文件与计划，漏了 `tickets.toml` 的 story 6 注册（title/description/verify）；提交清单包含之。
  - low → patch（提交纪律） — `.agent/` 未被 gitignore 且工作区有未跟踪内容；提交用精确路径 add，不夹带无关改动。
  - low → 已核实无需改 — 审查验证上下文：静态导入图先于 `Environment.setEnv` 求值、无生产代码写 `SendFetch.cors`、判别性测试真实有效。

## Verification

**Commands:**

- `npx vitest run src/Api/SendFetch.test.ts src/tools/parseMediaMetaData.test.ts` -- expected: 全绿（含加载期投毒用例）
- `npm test` -- expected: 103 文件全绿
- `npm run build` -- expected: tsc + vite 通过
- `npx prettier --check src/Api/index.ts src/Api/SendFetch.test.ts` -- expected: 通过
