---
epic: epic-direct-link-review-hardening
date: 2026-12-08
verdict: accepted
criteria: declared
headless: false
---

# 复盘：直链审查二轮加固（epic-direct-link-review-hardening）

## Epic summary

- **票**（`tickets.py status`：六张全 `built`/`review`，`pending_tickets` 为空）：
  1. 14.1 代理韧性三件套 + 双臂单测（`602c8eda` style + `f8fb0025` + `692007af`）
  2. 14.2 五项判定落地（`901d43ec` style + `23cfb882` + `2f277dfc` 修复 + `6f17ba2b`）
  3. 14.3 片段/opus/短链三类小修（`aecc925c` + `967857d5`）
  4. 14.4 文档归位与行文统一（`a3cce97a`）
  5. 14.5 白名单 + POST 断开收口（`0c088ec0` + `11ce9111`）
  6. 14.6 移除 static 块（`11daba0b`）
- **范围**：六计划基线全在 HEAD 历史上，按基线序 `6165c9b4..11daba0b` 整段（13 提交）；`git_evidence.py` 跑一次（226 文件中代码 15 个，最大 `InputPlatformAnalysis.test.ts` +682）。**收窄记录**：per-ticket 范围即其 plan 基线，未逐票重跑。
- **证据**：epic 文件（R1–R4 + Done when 5 项 + 8 条 Decision 含五项判定拍板）；审查档案 `review-findings-2026-12-07.md`（57 条 + 推荐分组 = 本 epic 的创建依据与验收清单）；六份计划（每张带 Triage Log + 真站/双节点实测回执）；本会话即全部六票的完整会话日志（过程教训直接可引）；epic 13 复盘（本次同日完成，见其文档）。
- **实测**：双节点部署×2 轮（14.1/14.5）各带 OPTIONS/截断/慢滴/网易云回执；真站 Forestia 回归×3 轮（14.2/14.3 + 14.2 的五判定实测）；突变验证×3（14.3 的 10/11 红、14.5 close-only、14.6 动态 import）。

## Findings

### 跨票交界审查（diff-scope，唯一镜头）

1. **F1（中，需维护者拍板）**：FLV 与 m3u8 判定矩阵在「直连被拦 + 代理非 2xx（非 404/410，如 403/500/502/503/504）」处分叉——显式 `.m3u8` 按读不到拦下，显式 `.flv` **照发 `d: 0`**（宿站对 FLV d:0 立即停播 → 死点播）。`probeFlvReachability` 的代理臂只在 reject 时置 `unreadable`、非 2xx 只带 `{httpStatus, statusVia:"proxy"}`；`checkFlvPlayable` 的 `unreadable || isGoneStatus` 只兜住双拒与代理 404/410。两半在各自票内都过了 quick 审查并有测试钉死——没有任何会话同时看过两边，典型交界缝。**处置：提案（见 Open questions 1）**——收紧 FLV 第 4 步（`statusVia==="proxy"` 且非 2xx 也置 `unreadable`）或由维护者确认为有意（防盗链余地）并补测试注释。这是 m3u8 半边 14.2 决策「读不到即拦」的对称补全，改动极小但改的是拦下/放行边界，不自动修。
2. **F2（低，注释修缮）**：`invalidBody` 接口注释「含流结束时的不完整头」与 `readFlvHeaderDuration`「空结果……不与非法体混谈」两段拼起来易误读（实际二分：连签名都过不了才算非法体）。**处置：提案（随下次改动顺手修）。**
3. **交界复核结论（其余干净）**：14.1 的 4 MiB 默认臂对判定路径零参与（直链所有带 body 的代理请求都带显式 maxBytes）；14.2 statusVia × 14.3 片段/短链无缝（扩展名路由经 `stripQueryAndHash` 不受片段影响；短链 16s 兜底返回原 URL 后链路闭合）；14.5/14.6 白名单调用点无遗漏（唯一实时读取点即 `getEffectiveCorsProxy`，其余全收敛；`fetchTransport` 只当存在性开关用）；三票共改两文件的判定顺序注释与代码逐条相符。

### 聚合视图

- **A1 体量**：六票全部在直链管线既有模块内改动，无新文件；`InputPlatformAnalysis.test.ts` 累计 3,700+ 行（epic 13 主体 + 本 epic +682）。**处置：接受，随 A1(epic 13) 一并观察。**
- **A2 架构**：判定矩阵成为管线唯一真源（`statusVia` 贯穿 + `onGone` 直连确认 + 白名单），矩阵文档与 AGENTS.md 与代码三方一致（14.4 归位 + F2 是仅存的两处注释级漂移）。**处置：干净。**
- **A3 规格对账**：R1（有界资源，14.1+14.5+14.6）、R2（五判定，14.2）、R3（三误伤，14.3）、R4（文档归位，14.4）逐条有证据；Done when 五项全满足（五项拍板记录、双节点部署+四项实测、三类误伤单测+真站、清单逐项处置、全绿上线）。**处置：满足。**

### 过程教训

- **P1（记录）**：14.2 的计划文件被实现工具整文件重写式编辑写重复到 8,642 行（`23cfb882` 带病提交、`2f277dfc` 修复）——主会话 diff 审计拦下。已在 14.3+ 的派发指令里加「精确局部替换、不要整文件重写」约束，此后五票零复发。**上游教训已固化。**
- **P2（记录）**：格式化纪律的拆分模式（style: 前置提交）在 14.1/14.2 落地两次，此后触及文件都在 HEAD 上 prettier-clean，无需再拆——模式可 retiring。
- **P3（记录）**：14.1 实测发现 GZ 网关 10s 调用上限（慢链路大文件 433）、不可达上游 ~5s 即 504 的既有 Node 行为——记入计划 Implementation Notes，供后续排障参考，无行动。

## Behavior verification

见 Epic summary 的实测行——每票计划的 Implementation Notes 有完整记录，此处不重复。2026-12-08 复核 HEAD：`npm test` 103 文件 / 2,003 用例、`npm run build`、prettier 全绿（收尾时验过）。**处置：已核验。**

## Previous-retro follow-through

上一张 epic（13）复盘即本次同日完成（见其文档）：其行动项 1（story-9 AC 对账）**未落地**——正是本次交界审查 F1 之外另一开放项，已在两份复盘各自在案；行动项 2（注释修缮）与 F2 同一条，待顺手修。其余无未落地项。

## Action items

1. **F1 判定分叉拍板（已执行）**：维护者 2026-12-08 选「收紧」——`checkFlvPlayable` 第 4 步改为 `reach.unreadable || reach.statusVia === "proxy"`（直连被拦后经代理任意非 2xx → 读不到拦下，与 m3u8 对称），两处测试改钉（e2e + probe 级各补 403/500 臂）、AGENTS.md/矩阵 §4.2 同步；`2,003` 用例全绿。
2. **F2 注释修缮（已执行）**：`invalidBody` 接口注释改为「连 9 字节签名都过不了才算非法体」（`parseMediaMetaData.ts` FlvReachabilityResult 注释，随 F1 同轮提交）。与 epic 13 行动项 2 同一条。

## Decision records

已写入一条（维护者 2026-12-08 批准）：

- **「出网代理基址的信任边界：白名单 + 不可变回退 + 无加载期拷贝」**（14.5/14.6，`0c088ec0`+`11daba0b`）：宿主页脚本可先于插件写 `window.iirosemedia.cors`——决策是消费端白名单（只认两个 SCF 节点）+ 回退不可变常量 + 删除 static 块拷贝；平台流量走静态常量本就免疫。硬回退（部署新节点须改常量并重发版）、令人意外的安全边界、真实权衡（灵活性 vs 抗投毒）；AGENTS.md 直链段有记载但无 ADR，且这是**系统级**约束（适用一切出网流量）。建议写入 `docs/decisions/`。

已写入 `docs/decisions/adr-proxy-trust-boundary.md`（「出网代理基址的信任边界」）。其余候选（双封面、#ext、判定矩阵）已在 AGENTS.md/矩阵充分记录，不另立。

## Acceptance verdict

**accepted**（criteria: declared；2026-12-08 行动项 1/2 执行后更新，初判 accepted-with-open-items）

- R1–R4 与 Done when 五项逐条有证据；六票全 `built`、`pending_tickets` 为空。
- 2026-12-07 审查 57 条全部闭环（含四条「按推荐来」拍板 + 两条 deferred 同轮销账 + 14.6 追加拍板）。
- 开放项已全部处置（2026-12-08）：F1 收紧已执行、F2 注释已修、epic 13 转来的 story-9 AC 已按最终行为对账（见 epic 13 复盘行动项 1）。
- 六张 `built` 待 Sofia 关单为 `done`。

## Open questions

（两项均已由维护者 2026-12-08 拍板处置：F1 选收紧、ADR 已写入——见 Action items 与 Decision records。）

## Assumptions

（交互模式，无）
