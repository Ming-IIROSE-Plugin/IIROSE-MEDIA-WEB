---
title: "Epic 13 文档归位与行文统一（structure 17 条 + prose 21 条）"
type: chore
ticket: 4
created: "2026-12-07"
status: built
baseline_revision: "967857d52310ecc637164361b0bc2c9576892cbb"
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
  - "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md"
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 2026-12-07 审查判定 Epic 13 文档「四类内容互串住处」：Entry 7 的规范性规格埋在 Spike 证据章节（story 还把它当规范引用）、§1「现状」描述的是已删除代码、被取代决策要求读者脑内打补丁、摸底清单与结论双份并存；行文层同一组件六种叫法、「死链/失效」「KB/KiB」漂移、弯引号、200 字长句。

**Approach:** 按 [review-findings-2026-12-07.md](../../epic-direct-link-review-hardening/review-findings-2026-12-07.md) §四（structure 12 主条 + 5 次条）与 §五（prose 15 主条 + 6 次条 + 1 Consider）逐项处置 Epic 13 的票据文档、配套矩阵、AGENTS.md 直链段与部署文档：MOVE/CONDENSE/CUT 按标签执行、PRESERVE 项原样保留、QUESTION 项默认跳过并记因；术语、单位、引号、长句按 prose 清单统一。纯编辑提交（`style:` 前缀），零功能 diff。

## Boundaries & Constraints

**Always:**

- 内容神圣：只重组与措辞，不改任何行为描述的事实语义——判定规则一律以 14.2/14.3 落地后的最新状态为准（矩阵 §4.2/§4.3 已同步，归位时照搬不重写）。
- 每条清单项必须处置：采纳执行，或在计划 Notes 记录拒绝原因（一句）——无未处置项。
- PRESERVE 四项（AC 实测记录、§5.3 环境引注、AGENTS.md 模块地图式大 bullet、epic Notes 排期行）原样保留。
- 纯编辑：只动 `_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/`、`AGENTS.md`、`docs/deployment/tencent-cloud-functions.md`；`npm test` 与 `npm run build` 照常全绿（零代码改动，跑作护栏）；触及的 md `prettier --check` 通过；提交带 `style:` 前缀且 diff 无任何 `.ts`/`.js` 文件。

**Never:**

- 不改任何代码、测试、云函数；不动 epic 14 自身的票据与审查档案；不动 `_bmad-output` 之外的文档。
- 工单文件名挂票号（structure QUESTION 项）默认不做——维护者未确认，跳过并记因；将来确认后另开小票。
- 不删除 PRESERVE 项、不压缩 §5.3 实测数据表、不重写决策内容（墓碑化只折叠「被取代」条目，最终生效版全文保留）。

## Code Map

- **清单权威**：`review-findings-2026-12-07.md` §四（structure：MOVE Entry 7 规格升独立章节、§5.2 指针化、§1 改题「开工前缺陷基线（已全部修复）」、删「预期定位」列、§4.2 无跨域条拆三子条、epic Boundaries 拆组、R3/R4 拆列表、部署文档内联 IP 范围、story-10 Notes 指针化、Notes 墓碑化 + 5 次条）与 §五（prose：epic Description/R4/Boundaries 长句拆分、§4.2 判定细则对齐 story-9 plan 冻结区写法、重复限定语删、「死链」→「已失效」、代理六名统一「代理」、跨域四名统一「源站未开放跨域」、KB→KiB、「这一句」指代、§5.3.5 视频抽帧段拆句、导语对齐正文、时间单位统一「3 秒」、弯引号→直角、R7 枚举空格 + 6 次条 + Notes 日期锚点 Consider）。
- `direct-link-metadata-matrix.md` — 主战场（263 行）：§5.3 第 5 节迁出为「§6 聊天卡片真预览图规格」并留指针；§1 改题；§2.1/2.2 删「预期定位」列；§4.2 拆条；§5.2 压指针；KB→KiB；导语补 §4.3/新 §6。
- `epic-direct-link-playback.md` — Notes 墓碑化（被取代条折叠一行）；Boundaries 首条拆三组 bullet；R3/R4 本体与成功标准拆列表；Description/R4/R7 长句拆分；R7 枚举加空格；「传输长度 ≤ 10 KiB」补「（10240 字符）」。
- `tickets/*.md`（8 个）— story-9 标题「死链」→「已失效」；story-9 需求 3 指代对齐 plan 冻结区；story-10 plan 时间单位统一「3 秒」、弯引号→直角、Notes Decision 指针化；次条（`≤10 KiB` 间距、顿号/斜杠等）顺手统一。
- `AGENTS.md` — 直链段术语统一（「代理」首次全称后一律简称）；次条：`≤10 KiB` 间距统一。
- `docs/deployment/tencent-cloud-functions.md` — 「只连公网」条内联 IP 范围摘要 + 指向矩阵作权威来源标记；代理称呼统一。

## Tasks & Acceptance

**Execution:**

- [x] `direct-link-metadata-matrix.md` -- structure 6 项（MOVE/指针/改题/删列/拆条/导语）+ prose 若干（KiB、术语、抽帧段拆句） -- 归位主战场
- [x] `epic-direct-link-playback.md` -- Notes 墓碑化 + Boundaries 拆组 + R3/R4 拆列表 + 长句与格式 prose 项 -- 决策可读
- [x] `tickets/*.md` -- story-9 标题/指代、story-10 单位/引号/指针化及次条 -- 术语统一
- [x] `AGENTS.md` 与 `docs/deployment/tencent-cloud-functions.md` -- 术语统一 + IP 范围内联 -- 约束记忆准确
- [x] 验证与记录 -- prettier --check 全触及文件、`npm test`/`npm run build` 护栏、git diff 确认零功能文件、逐项处置表写进本票 Notes（含跳过项原因） -- 验收

**Acceptance Criteria:**

- Given review-findings §四 17 项 + §五 21 项，when 处置完成，then 每项要么体现在文档里、要么在本票 Notes 有一行拒绝原因（QUESTION 文件名项默认跳过记因）。
- Given 全部编辑完成，when `git diff --name-only` 检查，then 只含 md 文件（`AGENTS.md`、`docs/`、`_bmad-output/…/epic-direct-link-playback/`），零 `.ts`/`.js`/`.toml`。
- Given 同上，when 跑 `npx prettier --check`（触及 md）、`npm test`、`npm run build`，then 全部通过。
- Given Entry 7 规格迁出为 §6，when 读矩阵，then 规范性内容在独立章节、§5.3.5 留一行指针、story-10 的引用路径仍可达（相对路径或文内指向更新）。
- Given 墓碑化完成，when 读 epic Notes，then 每个被取代决策有一行「已由 <日期/条目> 取代」且最终生效版全文在场。

## Implementation Notes

<!-- Agent-owned. Append-only during implementation. -->

- 实现者报告 + 主会话复核：逐项处置表如下（structure 17 / prose 21 / Consider 1）。
- **Structure**：MOVE Entry 7→§6+指针 采纳；QUESTION 文件名挂票号——默认跳过（维护者未确认，票面条件）；墓碑化 采纳；§5.2 指针化 采纳；§1 改题 采纳；删「预期定位」列 采纳；§4.2 拆三子条 采纳；Boundaries 拆三组 采纳；R3/R4 拆列表 采纳；部署文档内联 IP 范围 采纳；story-10 Notes 指针化 采纳；PRESERVE 四项原样保留 采纳。次条：§5.3.3 状态+指向 采纳；路线 A 重复压缩 采纳；KEEP 清单历史定位 采纳；§5.3.5 完成态并入 §6 采纳；spec/plan 冻结块双写——跳过（审查自标「模板固有，不建议处理」）。
- **Prose**：长句拆分（Description/R4/Boundaries）采纳；§4.2 判定细则对齐 plan 冻结区 采纳；决策标签去重 采纳；「死链」→「已失效」采纳（story-9 标题/正文/R4/注册表 toml 四处）；代理称呼统一 采纳（规范性文本+全称定义；记因残留：story-10-plan 冻结区不可改、story-cors 标题是注册表标识符、epic 约束标题「CORS 代理只访问公网」保留作约束标签）；跨域统一「源站未开放跨域」采纳；KB→KiB 采纳（实测表证据数字保留原文）；story-9 需求 3 指代 采纳；story-10 时间单位 采纳；弯引号→直角 采纳；R7 枚举空格 采纳；抽帧段拆句 采纳；导语对齐 采纳。次条：`≤ 10 KiB` 间距 采纳；R7 四括号——部分（枚举空格+口径注已做，拆四括号需重写全句，超出措辞统一范围）；阶梯长句 采纳；KiB 口径注 采纳；顿号/斜杠 采纳；story-cors「这三处」点名 采纳。Consider 日期锚点 采纳（随墓碑化）。
- 主会话（2026-12-07）：quick 审查 7 条（全部 low）处置完毕——toml「死链」残留同步、spike 计划三处 §5.2 悬空引用改指 §5.3、story-10 spec 旧「照发」表述按 14.2 规则括注、部署文档放行开关行改独立子条目、矩阵 §5 标题「清单」→「结论」、story-10 正文「CORS 代理」→「代理」；第 4 条（处置表入本票 Notes + 勾任务）即本轮收口。
- 遗留事实修正（同轮）：epic 文件两处「m3u8 直连不设上限」按墓碑手法标注 2026-12-07 由 14.2 推翻（Boundaries 与 Notes REPLAN 决策各一处）；矩阵 §4.4「1 MB」→「1 MiB」。

## Plan Change Log

## Review Triage Log

- 2026-12-07 quick 第 1 轮（7 条：7 low）：
  - low → patch（主会话已修） — tickets.toml story-9 标题残留「死链」与两份 story 文件不一致——纯编辑断言只禁 `.ts`/`.js`，注册表文本属编辑面，同步为「已失效（404 / 410）直链」。
  - low → patch（已修） — spike-6 计划三处指向 §5.2 编号条目的引用在 §5.2 指针化后悬空——改指 §5.3 对应节并注「原 §5.2 清单见 git 历史」。
  - low → patch（已修） — story-10 spec「两边都读不到而照发的 HLS」为 14.2 前旧表述，与同轮更新的矩阵 §4.2/§6 矛盾——括注 2026-12-07 起按 §4.2 拦下。
  - low → 收口步骤 — 处置表未入本票 Notes、任务未勾——即任务 5 后半，本轮转写闭环。
  - low → patch（已修+记因） — 代理称呼统一在 story 侧残留未记因——正文「CORS 代理」→「代理」已修；冻结区与票据标题残留以记因行处置（见处置表）。
  - low → patch（已修） — 部署文档「放行开关」行为 IPv6 子条目的软续行，渲染归属错位——改为独立子条目。
  - low → patch（已修） — 矩阵导语「摸底结论（§5）」与 §5 标题「摸底清单」错位——标题改为「摸底结论」。

## Design Notes

- **处置顺序**：先 structure（归位），后 prose（措辞）——prose 清单里引用的位置（如 §5.3.5 抽帧段）会被 MOVE 改址，先归位再统一避免两遍手。
- **墓碑化写法**：`- ~~Decision: 2026-12-03 上午版……~~（已由同日下条取代）` 或直接一行「（已被 2026-12-03 下条取代，墓碑）」+ 保留最终版全文；不删除任何决策内容。
- **术语统一基准**：首次出现给全称「Cors-Anywhere 转发函数（腾讯 SCF 广州/香港两节点，下称「代理」）」，其后一律「代理」；提示文案引用串（「源站未开放跨域，房间里播不了」等）是代码字面值，绝不动。
- **prettier 与 md**：矩阵/epic/story 均为 prettier 管辖（此前已过 --check 的文件保持通过；本票全部触及文件跑 --check）。

## Verification

**Commands:**

- `npx prettier --check <全部触及的 md 文件>` -- expected: 通过
- `npm test` -- expected: 103 文件全绿（零代码改动的护栏）
- `npm run build` -- expected: 通过
- `git diff --name-only | grep -vE '\.(md)$' | grep -v AGENTS.md` -- expected: 空输出（纯编辑）

**Manual checks (if no CLI):**

- 逐项处置表（17+21）逐条核对采纳/拒绝记录。
