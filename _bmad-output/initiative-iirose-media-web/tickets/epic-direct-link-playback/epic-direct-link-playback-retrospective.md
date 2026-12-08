---
epic: epic-direct-link-playback
date: 2026-12-08
verdict: accepted
criteria: declared
headless: false
---

# 复盘：直链媒体元数据、格式兼容与预览封面增强（epic-direct-link-playback）

## Epic summary

- **票**（`tickets.py status`：13.1 `done`，13.2–13.9 全部 `built`/`review`，`pending_tickets` 为空——九张全完工，八张停在 `built` 未正式结项，由本次复盘收口）：
  1. 13.1 Spike 真站摸底（`d68f2057`）
  2. 13.2 探测/代理/时长曳光弹（`3305a475`）
  3. 13.3 文本元数据瀑布（`51e1cc45`）
  4. 13.4 二进制容器 Range 标签（`51f22da6`）
  5. 13.5 三态默认封面（`f63a5692`）
  6. 13.8 代理跟随跳转+内网拦截（`f8af1163`）
  7. 13.9 播不了的直链不发出（`b92d60e0`+`bb4113a7`）
  8. 13.7 卡片真预览图（`2ce971d9`）
  9. 13.6 Refactor sweep（`8257ce3b`）
- **范围**：四张计划 `baseline_revision` 离 HEAD（git 历史)——按 plan-commit 恢复；13.5→13.8 与 13.8→13.9 窗口夹着红果短剧实验（已全量回滚，加删相抵，churn 噪声已记）；`git_evidence.py` 按 epic 总范围 `82c32f74..ed2e77e6` 跑一次（209 提交、226 文件），per-ticket 范围从计划基线表推定——**收窄记录**：未逐票跑 git_evidence。
- **证据**：epic 文件（R1–R7 + Done when 6 项 + 15 条 Decision 含 2 次 REPLAN）；9 份计划（全部有 Triage Log、Implementation Notes 实测记录）；矩阵（§6 已由 14.4 归位、§4.2/§4.4 反映 14.2 最新规则）；**2026-12-07 五镜头全量审查**（57 条发现全闭环于 epic 14——作为本 epic 的 diff-scope 审查证据）；各票真站/双节点实测记录；epic 12 复盘（行动项 1–6 已全部落地，见 follow-through）。
- **缺失**：会话日志未落盘（过程类教训只引用计划与提交）；13.1–13.4 的 triage 表只记 route=patch 未见「已修」回执（当轮流程早期记录习惯未定型，后续票均有）。

## Findings

### 聚合视图

- **A1 体量**：`containerMetadata.ts` 2,800+ 行为本 epic 最大新生产文件（零依赖二进制解析器按 MP3/ISO/FLAC/OGG 家族天然成块）；`InputPlatformAnalysis.test.ts` 3,700+ 行、`containerMetadata.test.ts` 1,900+ 行。epic-10 的「新模块 ≤400 行」是该 epic 自身的 Done-when 而非仓库纪律，未违反任何现行规则。**处置：接受，观察**——若后续要拆，按容器家族拆 `container/` 子模块即可，无紧迫性。
- **A2 架构**：直链管线形成干净的模块链（探测→判定→组装→封面→预览），已固化进 AGENTS.md「直链 @ 点播链路」单点；共享工具（`parseHttpUrl`/`createTimeoutSignal` 等）在 13.6 收口为单一来源。**处置：干净。**
- **A3 规格对账**（R1–R7 + Done when 六项）：逐项有证据——摸底回填+拍板（13.1 矩阵 §5.3）、真站全链实测（各票 Implementation Notes）、无跨域 m3u8/FLV 与 404/410 不发出（13.9，后经 2026-12-07 审查细化为仅直连确认）、网易云/B 站零回归（各票复验）、npm test/build 全绿+双节点部署（13.2/13.8）、CI 上线（各票）。**Done when 全部满足。** 唯一漂移：Done when 写「腾讯 SCF 双节点已按改造清单完成手动部署」，13.8 之后的 14.1/14.5 又两次重部署（代理持续演进）——不算缺陷，记一笔。**处置：满足。**

### 2026-12-07 全量审查（diff-scope）

五镜头 57 条发现（对抗 12 / 边界 6 / 缺口 1 / 结构 17 / 行文 21）**全部闭环**：3+2 条由维护者拍板为决策重审（FLV 非法体、双读不到 HLS、geo-404、HEAD 名单、直连上限——全落地于 epic 14 票 2）、其余由 epic 14 票 1/3/4/5/6 修复或归位。此审查即本 epic 的跨票边界证据，后续 14 交界审查另见 epic 14 复盘。

### 行为核验

九票各自带真站/双节点实测回执（Forestia 房 Chrome：探测/起播/卡片/封面/重载；双节点：OPTIONS 204/截断/SSRF/网易云），此处不重跑——证据在各自计划的 Implementation Notes 与 `docs: record live ...` 提交里。**处置：已核验。**

## Previous-retro follow-through

上一张 epic（12 epic-panel-dock）复盘的行动项 1–6（2026-11-13 第二轮）：**全部落地**——`grow.mjs` 的 `freezeWhen("open")`（行动项 1，`scripts/verify/grow.mjs:262,335`）、`entry.mjs` 四档脚本入库（行动项 2）、F-V4/F-A8 记入 deferred（其来源条目均已 resolved）。F-A4 由票 10 处理。无未落地项。

## Action items

1. **规格对账（已执行，2026-12-08）**：story-9 原文 AC7 改写为九链接版与 plan 冻结 AC 一致（「没开跨域的 FLV」拆显式/无扩展名、`http://` m3u8 并入跨域拦下）；AC4 加对账注说明「读不到照发」已被 14.2 拍板改为拦下、401/403 照发仅指盲播格式——现行规则以矩阵 §4.2 为准。deferred-work 该条已销账。
2. **注释修缮（已执行，2026-12-08 随 epic 14 F1 同轮）**：`invalidBody` 接口注释改为「连 9 字节签名都过不了才算非法体」。
3. **过程教训（记录）**：早期票（13.1–13.4）triage 表缺「已修」回执——后续票已改好，无需行动；保留为流程记忆。

## Decision records

维护者已确认不另立 ADR 的候选（已在 AGENTS.md/矩阵充分记录）：双封面协议（13.7）、`#ext=.xxx` 尾缀规则、FLV 直读 16 KiB 解时长、直播 6 小时上限。无新提议——见 Open questions 第 2 条待维护者表态。

## Acceptance verdict

**accepted**（criteria: declared；2026-12-08 行动项 1/2 执行后更新，初判 accepted-with-open-items）

- R1–R7 与 Done when 六项逐条有证据（A3）；九票全完工、`pending_tickets` 为空。
- 2026-12-07 审查的 57 条发现全部闭环（epic 14 承接并上线）。
- 开放项已全部处置（2026-12-08）：story-9 AC 已对账、体量观察保留为「接受，观察」态（非行动项）。
- 八张停在 `built` 的票待 Sofia 关单为 `done`。

## Open questions

（两项均已由维护者 2026-12-08 拍板处置：story-9 按最终行为改写原文；判定矩阵不另立 ADR——AGENTS.md 即本仓库的决策记忆。）
