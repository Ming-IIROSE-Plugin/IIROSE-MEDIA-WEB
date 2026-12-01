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
refined: false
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
