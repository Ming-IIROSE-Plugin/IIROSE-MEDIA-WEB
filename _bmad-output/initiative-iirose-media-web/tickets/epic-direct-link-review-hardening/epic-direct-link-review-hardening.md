---
id: epic-direct-link-review-hardening
type: epic
title: 直链审查二轮加固：代理韧性、判定收口、管线小修与文档归位
parent: initiative-iirose-media-web
covers: []
sources:
  - _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md
companions:
  - _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md
  - _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md
  - _bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md
after: []
status: done
refined: true
risk: medium
---

# 直链审查二轮加固：代理韧性、判定收口、管线小修与文档归位

## Description

承接 2026-12-07 对 `epic-direct-link-playback` 的二轮全量审查（五镜头、57 条发现，全量存于 [review-findings-2026-12-07.md](review-findings-2026-12-07.md)）：按维护者采纳的推荐顺序，先关掉 Cors-Anywhere 转发函数的三个线上风险并补 `buildCorsProxyUrl` 两臂单测，再按维护者 2026-12-07 拍板的五项判定决策落地，然后清掉直链管线三类已知误伤，最后把 Epic 13 文档的四类内容归位并统一行文（纯编辑）。Epic 13 九票保持 built 待结项，本 epic 不重开其已验收行为。

## Outcome

插件用户与全体房间不再受共享代理的 OOM/慢滴流/断连崩溃影响，直链点播的发送前拦截判定与真实可播性一致（不误发死点播、不误杀可播直链），短链与带片段直链不再无声挂起或误路由；后续会话的维护者与 agent 能在归位后的文档里按「需求 → 决策 → 实现 → 验收」追踪 Epic 13 行为。

## Requirements

1. R1（审查对抗 1–3 + 验证缺口 1）：Cors-Anywhere 转发函数在有界资源内运行——无 maxBytes/Range 的默认 GET 响应体有默认字节上限并按截断返回、从首跳到响应体完成受总时限约束（慢滴流到点掐断）、客户端断开不再引发未处理 error，且 `buildCorsProxyUrl` 对无 `?` 代理基址的 maxBytes 行为有直接单测钉住（含畸形 URL 断言）。 — 成功标准：`corsAnywhereProxy.test.ts` 覆盖三道闸门与两臂拼接；双节点部署后无 maxBytes 的普通 GET 大响应被截断、慢滴流被总时限掐断；网易云/B 站搜索与 412 重放零回归。
2. R2（审查决策重审 5 项）：直链发送前拦截与放行判定经五项决策重审后与实际可播性一致（FLV 200-非 FLV 内容、双读不到的 HLS、经代理 404、HEAD 降级状态码名单、m3u8 直连读取上限）。 — 成功标准：每项决策有维护者拍板记录并按拍板落地，判定与提示从探测结果到文案端到端断言，真站对应类直链实测与拍板规则一致。
3. R3（边界 1/8 + 对抗 5/9）：直链管线已知误伤清零——预存普通 `#` 片段的直链剥离片段后仍补正确 `#ext=.xxx`（无后缀 MIME 推断的 opus/oga 贴 `.ogg` 而非 `.mp3`）、短链解析不再无限挂起（GM 请求带 timeout 且整体有兜底）、旧代理 `<a href>` 兼容回退过 `parseHttpUrl` 校验。 — 成功标准：单测覆盖三类场景，真站 @ 带片段直链与短链正常点播。
4. R4（structure 17 条 + prose 21 条）：Epic 13 文档四类内容归位（Entry 7 规格出证据区、缺陷基线标已修复、被取代决策墓碑化、摸底清单指针化、部署文档内联 IP 范围）与行文统一（代理/失效/未开放跨域/KiB 术语、长句拆分、引号与单位）。 — 成功标准：审查清单逐项处置（采纳或 Notes 记录拒绝原因），纯编辑提交零功能 diff，`prettier --check` 通过。

## Constraints

- 零新 npm 依赖，单文件 UMD 构建纪律，`npm test` 与 `npm run build` 全绿（继承 initiative 既有约束）。
- 云函数改动沿用 13.8 流程：先推插件、再广州/香港双节点部署；测试经 `createRequestHandler` 注入，部署函数不加内网放行开关。
- 判定决策项未经维护者拍板不落地（HITL）；用户可见文案改动必须端到端断言（仓库提交纪律）。
- 文档整理为纯编辑提交（`style:` 前缀），不得与功能改动混提（仓库提交纪律）。
- 决策重审只改判定与提示，不重开 Epic 13 已验收行为；网易云/B 站解析、纯文本 `@词` 搜索与私聊防泄露零回归。

## Done when

- 五项判定决策各有维护者拍板记录（epic Notes），按拍板落地且有从探测结果到卡片/提示的端到端测试；真站对应类直链实测一致。
- 代理三件套与 `buildCorsProxyUrl` 两臂单测全绿；双节点部署后无 maxBytes GET 大响应截断、慢滴流被总时限掐断、客户端断开无未处理 error（本地 handler 单测证）。
- 管线三类误伤单测与真站回归通过；`@` 短链全程有界（不再无限挂起）。
- structure / prose 清单逐项处置完成，纯编辑提交（`style:`）落地。
- `npm test` 与 `npm run build` 全绿，CI 部署上线。

## Boundaries

- 不动：Epic 13 已定稿的三态默认封面与卡片颜色、双封面协议（cardCover/cover 分流）、6 小时直播上限、SSRF 拦截范围表。
- 本 epic 范围 = [review-findings-2026-12-07.md](review-findings-2026-12-07.md) 的 57 条中维护者采纳的处置；后续审查轮次的新发现另开票。
- 工单文件名挂票号（structure QUESTION 项）仅在维护者确认后执行，默认不动。
- Touch point: 输入框 `@` 同步拦截入口 — 只消费其派发给链接解析管线的调用，不改同步拦截与私聊防泄露契约；owner: `epic-at-link-playback`。
- Must not change: 网易云/B 站 `@` 链接解析与选集交互、纯文本 `@词` 搜索、既有平台卡片与播放报文格式、「代理蔷薇@输入」关闭后的宿站原生透传。

## References

- parent — _bmad-output/initiative-iirose-media-web/initiative-iirose-media-web.md
- sibling — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements / Notes（五项被重审决策的原始拍板记录）
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-review-hardening/review-findings-2026-12-07.md（57 条发现完整 JSON 与推荐分组）
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md（§4.2/§4.3/§4.4 判定细则，Entry 2 重审对象；Entry 4 归位对象）
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md, sections Voice and Tone / Component Patterns（`notice`：Entry 2 若新增拦下文案沿用其规则）

## Notes

- Decision: 2026-12-07 维护者按审查推荐执行（先修代理韧性 → 再拍板判定 → 顺手修管线 → 文档归位）；五项判定决策已全部按推荐拍板（见下列各条）。
- Decision: 2026-12-07 新开本 epic 承接二轮审查发现，不续写 Epic 13（其 1→…→6 的「Refactor sweep 始终收尾」不变量不破坏，九票保持 built 待结项）。
- Decision: 2026-12-07 FLV 200-非 FLV 内容拦下提示、不再按 `d:0` 发出（新文案在 14.2 细化时定稿，沿用 `EXPERIENCE.md` notice 风格；13.9 钉的 `d:0` 期望测试同步改）。
- Decision: 2026-12-07 直连与代理都读不到的 HLS 拦下并提示，不再照发（hls.js 同样读不到，照发必是死点播；覆盖 12-03「双读不到照发」对 HLS 的部分）。
- Decision: 2026-12-07 经代理（机房出口 IP）拿到的 404/410 不再计入失效，仅 direct 确认的 404/410 允许 blocked（防 geo-404 误杀可播直链）。
- Decision: 2026-12-07 HEAD 降级状态码名单在 403/404/405/501 基础上扩 429 与 500/502/503。
- Decision: 2026-12-07 m3u8 直连读取加内存上限（读前校验 content-length 或 reader 封顶 1 MiB 与代理路径对齐，具体机制 14.2 实现定）；推翻 2026-12-03「直连不设上限」决策，矩阵 §4.4 随 14.2/14.4 更新。
- Decision: 2026-12-07（14.2 审查 intent_gap）「401 / 403 照常发出」仅指盲播格式（FLV / 容器族——浏览器可能播得了探测播不了的）；m3u8 直连拿到非 2xx 是浏览器确认播不了，按「读不到」拦下。13.9 的 401/403 规则按格式限定，矩阵 §4.2 与 14.2 冻结条款同步。
