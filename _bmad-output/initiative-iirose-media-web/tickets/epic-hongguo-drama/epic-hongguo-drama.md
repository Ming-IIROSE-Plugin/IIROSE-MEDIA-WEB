---
tracker_id: ""
id: epic-hongguo-drama
type: epic
title: "红果短剧视频平台接入"
parent: initiative-iirose-media-web
covers: []
sources: []
companions: []
after: []
refined: true
risk: high
---

# 红果短剧视频平台接入

## Description

视频模式目前只有 B 站与资源站聚合两条来源。红果短剧是字节系短剧产品，内容主要在 APP 与 H5，搜索、剧集详情与播放直链的接口形态、签名方式、登录与会员权益边界都未确认；直链能否被宿站播放器直接起播也未验证。因此本 epic 先做 Web + APP 双端摸底，再按摸底结论接入：搜索 → 剧集内页 → 选集点播，并在需要时维持登录态与会员权益判定。

## Outcome

用户在点歌台视频模式搜到红果短剧，结果区看到剧名、封面、总集数与单集时长；点开一部剧能按选中顺序点播分集，宿站房间直接起播；登录自己的账号后，会员权益内的付费集同样可以点播，非会员看到的付费集明确不可点。

## Boundaries

- 不做首页、推荐流、榜单、热搜；只做「搜索 → 剧集 → 点播」。
- 不绕过付费、会员或 DRM：付费集仅展示，能否点播完全取决于账号自身权益，不做破解、共享、代充或第三方解锁。
- 不下载落盘、不自建转码或爬虫服务；出网复用现有 CORS 代理。
- 不接管宿站播放器，只负责产出可播直链并发送点播报文。
- Touch point: `src/page/platformSearchSources.ts` 与 `src/settings/deskModeCatalog.ts` — 只新增来源行，不改既有来源语义；owner: epic-hongguo-drama。
- Must not change: 现有 B 站、资源站、网易云、电台的行为；输入框 `@` 链接解析与私聊防泄露；点播报文格式与 `guardedRequest` 语义。

## Requirements

1. R1 (conversation 2026-12-01): 视频模式可按关键词搜索红果短剧，结果项展示剧名、封面、总集数与单集时长并支持翻页。 — 成功标准：真站搜索命中后结果区出现该剧卡片，四项信息与官方 APP 一致，翻页可用。
2. R2 (conversation 2026-12-01): 点开一部剧进入分集内页，列出每集标题、时长与免费/付费标识，可勾选多集并按选中顺序或正序/乱序整剧点播，带批量进度与即停。 — 成功标准：真站打开多集剧目，分集列表与时长正确；勾选若干集按序点播、进度可见、可即停。
3. R3 (conversation 2026-12-01): 单集与整剧点播均能取得宿站播放器可直接起播的播放直链并发出点播报文；取链失败、签名过期或格式不可播时明确提示且不误发报文。 — 成功标准：真站免费集起播；人为令直链失效或返回不可播格式时出现提示且无报文发出。
4. R4 (conversation 2026-12-01): 用户可在设置面板登录自己的红果账号，登录态在页面重载与浏览器重启后保持；过期时可被检测并引导重新登录；未登录时搜索与免费集仍可用。 — 成功标准：登录后重载仍保持并可复用；清除凭据后出现重新登录引导；未登录仍能搜到并点播免费集。
5. R5 (conversation 2026-12-01): 付费集按账号自身会员权益决定可点性：有权益可点播，无权益展示但不可点并说明原因，不提供任何绕过。 — 成功标准：会员与非会员账号对同一付费集分别可点/不可点且提示正确。
6. R6 (conversation 2026-12-01): 摸底结论（接口、签名算法、登录与会员判定、宿站可播边界、直链对 UA/Referer/Cookie/IP 的依赖）写入配套文档，作为后续故事的唯一事实来源并随新发现更新。 — 成功标准：配套文档存在且被 14.2–14.4 引用，后续故事不再重复摸底。
7. R7 (conversation 2026-12-01): 每次改动后 `npm test` 与 `npm run build` 通过，并在真站完成搜索→分集→点播回归。 — 成功标准：测试与构建全绿，真站回归通过。

## Constraints

- C1 不绕过付费、会员或 DRM，只使用账号自身权益。
- C2 零新依赖、单文件 UMD 构建；出网复用现有 CORS 代理，不自建服务端。
- C3 点播入口统一走 `guardedRequest`，失败统一走 `reportFailure`；不接管宿站播放器。
- C4 凭据只经 `localStore`，不入库、不进日志、不进提交。
- C5 直链格式以摸底结论为准，只发送宿站播放器原生可播的格式。

## Done when

- 摸底文档回填带证据的结论，并经维护者确认：直链形态与签名、登录与会员判定方式、宿站可播边界。
- 真站视频模式搜索红果短剧：结果区展示剧名、封面、总集数与单集时长；点开分集列表，按选中顺序点播并在房间起播。
- 登录会员账号后，其权益内的付费集可点播；未登录或非会员时付费集展示但不可点播，并有明确提示。
- `npm test` 与 `npm run build` 通过，改动已推送 `origin main` 并完成线上部署。

## References

- parent — _bmad-output/initiative-iirose-media-web/initiative-iirose-media-web.md
- sibling — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements（直链探测与宿站可播边界）
- code — src/platforms/AllVideosPlatform.ts, src/page/platformSearchSources.ts, src/settings/deskModeCatalog.ts
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md
- guide — AGENTS.md, 新增音乐平台需同步三处

## Notes

- Decision: 2026-12-01 付费集只展示；账号本身具备会员权益时可以点播，不做任何绕过。
- Decision: 2026-12-01 维护者提供可长期用于测试的账号。
- Decision: 2026-12-01 APP 摸底需一并记录签名算法，以便后续稳定复现。
- Decision: 2026-12-01 切分为 4 个条目（摸底 spike → 搜索与单集点播曳光弹 → 剧集内页与选集 → 登录态与会员权益），单车道 1 → 2 → 3 → 4 串行以避免同文件冲突；若摸底判定搜索或播放必须登录，Entry 4 前置到 Entry 2 之前。
- Open question: 直链是否绑定 UA / Referer / Cookie / IP，现有 CORS 代理能否满足；由 Entry 1 回答。
- Open question: 分集列表是否接口分页、是否需要逐集取详情；由 Entry 1 回答。
- Assumption: 宿站播放器可播放红果直链的媒体形态（HLS / MP4）；若摸底发现为加密流或 DRM，本 epic 范围需降级并由维护者重新拍板。
- Decision: 2026-12-01 路线拍板：**投入逆向 App 签名**。Web 路线实测只够「取播放直链」（无签名），搜索被 `msToken`+`a_bogus` 的 JS 签名挡住、登录后仍只给 3–4 集预览，因此「搜索 + 全剧集」只能走 App 签名。签名头为 `x-ladon` / `x-khronos` / `x-argus` / `x-gorgon` / `x-helios` / `x-medusa`（`libmetasec_ml.so`），属字节 Argus/Gorgon 家族。
- Decision: 2026-12-04 14.5 路线拍板为**纯解释器**（把 VM 语义重写成可移植代码），不转「浏览器内跑原生 .so」，也不停在做服务端签名；token 不作为限制条件，连续推进到独立实现产出正确签名。据此 14.5 的任务队列改为继续解「调用方栈被当数据区」这一层，而不是把剩余 0.055% 边缘指令当可选收尾。
- Decision: 2026-12-05 引入外部参考 [openhongguo](https://github.com/beilunyang/openhongguo)（Apache-2.0）：它的 Go 内置签名器是 App 签名库（v04.10.03）的移植，带 `src/research` 逆向工具。评估结论：不能作为插件依赖直接使用——Node 版是面向 Node 的 Go/wasm 桥接，浏览器无官方支持；签名服务是自建服务端，违反 C2；且只覆盖匿名设备，不满足 R4/R5 的登录态与会员权益。
- Decision: 2026-12-05 14.5 追加一个**对比 spike**（不改 14.2–14.4 的范围）：用 openhongguo 的 Go 签名输出，对照 `sign_offline.py` 与已对齐的解释器，六个头逐字节比对；结果决定 14.5 下一步走「移植其 Go 签名器到 TS」还是「继续解释器」。对比完成前 14.5 现有解释器工作暂停、保留为对照资产；其 plan 不在本轮改写，由下一次 build 按新范围重新规划。
- Decision: 2026-12-05 对比 spike 结论：功能等价成立（Go 签名与 `.so` 签名都被服务端接受：搜索接口 200/`code:0`），逐字节不成立（仅 Helios 相同；`.so` 的签名把请求头当输入，Go 签名器没有请求头参数）。**14.5 路线改为移植 openhongguo 的 Go 签名器（`internal/protocol/sign`）到 TS**，验收用服务端 200/`code:0`（搜索 + 播放），逐字节对账不再作为判据。openhongguo 只覆盖匿名设备，R4/R5 仍由本 epic 自行实现。
- Decision: 2026-12-05 **现有解释器路线不再保留**（不作对照资产、不继续维护）：14.5 原解释器 plan 置为 dropped，相关脚本只留本机不再引用。
- Decision: 2026-12-05 **红果短剧接入全部停止**：App 现行接口抽样 23/23 全为 CENC 加密 HEVC，宿站播放器不可播；Web 取链接口已关闭（`public_fallback_unavailable` / `protected_playback_unavailable`），老接口空体；第三方采集站（U库）虽有同名剧的无加密 HLS，但属转载/盗版源，有版权与 ToS 风险。epic-hongguo-drama 的 14.1–14.5 全部置为 dropped，不再投入。



