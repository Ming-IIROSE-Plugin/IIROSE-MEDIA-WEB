---
id: epic-direct-link-playback
type: epic
title: 直链媒体元数据、格式兼容与预览封面增强
parent: initiative-iirose-media-web
covers: []
sources: []
companions:
  - _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md
  - _bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md
after: []
refined: true
risk: medium
---

# 直链媒体元数据、格式兼容与预览封面增强

## Description

现有输入框 `@` 直链点播（完成于 `epic-at-link-playback`）仅按 URL 末段切文件名、硬编码旧灰底收音机图与「直链播放」，且存在短链解析误对大文件直链发全量拉取、跨域代理缺少预检与响应头暴露、无 CORS 头 m3u8 时长归零、直播流产生假时长或非法数值、卡片文案出现浮点小数秒、显式扩展名绕过 8 秒超时等缺陷。本 epic 系统性补齐直链媒体的元数据提取（标题、作者、准确时长与直播识别）、核实并扩充网页/宿站可播音视频格式兼容、设计并接入三态统一默认封面；同时以真站 Spike 先行摸底封面载体（含用户提出的卡片 `blob` / `data` / 图床方案）、代理能力与宿站格式边界，由维护者据此拍板后续是否追加真预览图提取故事。

## Outcome

用户在宿站聊天框用 `@` 点播常见视频、音频或直播直链时，房间卡片与侧栏稳定展示可读的真实标题与作者（告别 `index` 与「自定义 直链播放」）、取整的准确时长或安全直播标识、以及与点歌台视觉统一的三态默认封面（告别灰底收音机图），且大文件直链与拒绝 `HEAD` 的无扩展名链接均可快速稳定起播。

## Requirements

1. R1 (conversation 2026-11-25): 用户通过 `@` 点播直链媒体时，标题优先采用用户附带说明、媒体内嵌标题、响应头/参数文件名或有意义路径段，不再退化成 `index`、`playlist`、`master` 等无意义占位文件名；均缺失时给出可辨识的来源/形态兜底名称。 — 成功标准：点播附带自定义标题的 `@标题 链接`、带内嵌标题的音视频直链、带响应头文件名的签名直链、以及末段为 `index.m3u8` 的直链，卡片与侧栏均显示预期标题而非 `index`。
2. R2 (conversation 2026-11-25): 直链点播的作者/副标题在媒体带歌手或作者信息时展示真实作者，缺失时展示可辨识的来源域名或媒体形态，直播流附带清晰「直播」标识，不再统一硬编码为「直链播放」。 — 成功标准：带作者标签的音频直链显示真实歌手；直播流在副标题清晰标示直播；无作者点播直链显示来源域名或媒体形态标识。
3. R3 (conversation 2026-11-25): 直链点播对跨域 HLS 与常见音视频点播均能准确获取取整时长，直播流（无结束标记的 HLS 或无限音频流）识别为直播并采用不阻塞房间队列的安全默认时长，不产生 `0`、`Infinity`/`null` 或小数秒文本；所有直链路径受统一 8 秒超时保护，且不对普通直链误发短链全量下载请求。 — 成功标准：无 CORS 头的点播 m3u8 正确解析时长且卡片无小数秒；直播 m3u8 与无限音频流标为直播且房间进度条与后续点播排队正常；大文件直链不触发全量拉取；探测超时稳定弹出超时提示。
4. R4 (conversation 2026-11-25): 直链识别覆盖网页与宿站实际可播的主流音视频格式，对拒绝轻量 `HEAD` 探测的无扩展名直链能降级探测并正确区分音视频，同时排除浏览器无法播放的格式以避免发出破损点播。 — 成功标准：配套格式矩阵内确认支持的音视频格式及拒 `HEAD` 的无扩展名直链均可识别起播；不支持的格式或非媒体链接不发出点播报文。
5. R5 (conversation 2026-11-25): 无法获取媒体自有封面时，按「直链视频 / 直链音频 / 直播流」分别展示一套自行设计、与点歌台视觉同源（沉稳深暖底 + 蔷薇红/暖白线条）的高清默认封面，替换现有的灰底收音机占位图，并在维护者选定预览方案后定稿托管使用。 — 成功标准：三类直链在宿站深浅主题卡片、侧栏播放头像与底部条均清晰显示定稿默认封面无破图，不再出现旧收音机图。
6. R6 (conversation 2026-11-25): 在正式开发前，通过真站技术摸底明确宿站卡片与播放报文对 `blob:`、`data:` 及图床上传的实际表现（含重载与链接前缀截断校验）、音频内嵌封面与视频抽帧的可行性与耗时、现有 CORS 代理对预检/Range/响应头暴露的支持情况、以及宿站播放器对边界格式、无扩展名直链与 6 小时直播默认时长的实际表现，并由维护者据此确认后续范围决策。 — 成功标准：摸底结果与真站证据回填至配套文档，并在本 epic Notes 记录维护者确认的决策（格式与代理边界、以及增补真预览图提取故事或明确延后）。

## Constraints

- **私聊防泄露同步契约不变**：延续 `epic-at-link-playback` 约束，输入框 `@` 拦截必须同步清空输入框并阻断原文发送，代理开关关闭时完整还原宿站原生行为。
- **零新依赖与构建纯度**：不引入额外 npm 依赖，保持单文件 UMD 构建与产物体积纪律，`npm test` 与 `npm run build` 均须通过。
- **房间广播与协议兼容**：点播卡片与播放报文面向全房间成员广播；任何封面方案都须经真站验证在聊天卡片、侧栏播放头像及重载场景下正常展示，并妥善处理宿站播放报文对链接前缀截断的既有协议。
- **只读轻量元数据，不拉完整媒体**：直链探测与内嵌标签读取仅通过必要字节段或播放列表文本完成，客户端与代理均严禁下载或缓冲完整大文件，也不自建独立视频转码或爬虫服务。
- **直播时长上限**：直播流默认时长上限为 6 小时（21600 秒），不得无上限复用 12 小时（43200 秒）电台/直播默认值。

## Done when

- Entry 1（Spike）真站摸底结论已回填配套文档，并由维护者确认格式支持边界、代理调整方案与「真预览图提取是否纳入后续故事」的决策。
- 真站（iirose.com 媒体分享房，浅色与深色主题）实测点播以下直链全部正确展示标题、作者、取整时长/直播标识（6 小时上限、副标题标示直播）与三态默认封面：带自定义标题的 m3u8、末段为 `index.m3u8` 的无 CORS 头点播流、直播 m3u8、带内嵌标签的音频直链（MP3/M4A/FLAC）、无扩展名且拒 `HEAD` 的直链。
- 网易云/B 站长短链、APP 分享文案、纯文本 `@关键词` 搜索与私聊防泄露既有行为全部无回归。
- `npm test` 与 `npm run build` 全绿通过；若本 epic 修改了 CORS 代理，已完成广州与香港两节点云函数部署并验证通过。
- 已提交并推送到 `origin main` 完成线上部署（CI 成功）。

## Boundaries

- 不在本 epic 首批范围：真实视频抽帧与音频内嵌封面的上传/传输实现（待 Entry 1 Spike 验证 `blob:`/`data:`/图床可行性后，由维护者决策是否在同 epic 增补故事或延后）。
- 不支持：自建服务端媒体转码/截图集群；浏览器原生无法播放的冷门格式（`.wma`、`.ape`、`.amr`、`.dsf`、`.dff`）；宿站直播流刷新/重进房间后的静默恢复问题（2026-10-19 报告 §6.A）；电台平台缺省图替换（保持不动）。
- Touch point: 输入框 `@` 同步拦截入口 — 只消费其派发给链接解析管线的调用，不改变同步拦截与私聊防泄露契约；owner: `epic-at-link-playback`。
- Must not change: 网易云、B 站 `@` 链接解析与选集交互、纯文本 `@词` 搜索、既有平台卡片与播放报文格式、电台平台缺省图、以及「代理蔷薇@输入」关闭后的宿站原生透传行为。

## References

- parent — _bmad-output/initiative-iirose-media-web/initiative-iirose-media-web.md
- sibling — _bmad-output/initiative-iirose-media-web/tickets/epic-at-link-playback/epic-at-link-playback.md, section Requirements
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md
- report — docs/reports/2026-10-19-radio-restore-silence.md, 5. 次要发现（同一次真机测试中暴露） / 6. 建议（按性价比排序）
- deployment — docs/deployment/tencent-cloud-functions.md, Cors-Anywhere 转发函数

## Notes

- Decision: 2026-11-25 维护者选定封面方案 A（先稳后进）：先落地自设计的三态统一默认封面（沉稳深暖底 + 蔷薇红/暖白线条，直接依据 `DESIGN.md` 出 2–3 套预览图定稿，不另开 `bmad-ux`，定稿后由维护者上传至 `r.iirose.com` 或指定固定 HTTPS 地址）与标题/作者/时长/格式修复，同步以 Entry 1 Spike 摸底真预览图与封面载体可行性，摸底后再拍板是否追加真预览图提取故事。
- Decision: 2026-11-25 维护者确定直播流（无结束标记的 HLS 或无限音频流）不按分片累加也不发 `0`/`Infinity`，默认时长上限为 6 小时（21600 秒），「直播」标识放副标题栏（如 `直播 · {主域名}`）以保持标题栏纯净。
- Decision: 2026-11-25 维护者授权：若 Entry 1 证实腾讯 SCF Cors-Anywhere 转发函数需补齐 `HEAD`/`OPTIONS`/`Range`/`Content-Disposition` 暴露及字节上限，由 Entry 2 一并修改并执行广州与香港两节点手动部署。
- Decision: 2026-11-25 本 epic 只替换直链默认封面，电台平台缺省图保持不动。
- Decision: 2026-11-25 Entry 1 不需要双账号或维护者进房配合验证房间他人视角（维护者已验证卡片对房间其他人可见），单测试账号即可完成摸底（含重载与播放报文截断校验）。
- Decision: 2026-11-25 维护者批准排期、曳光弹与风险评级：Entry 1（Spike，`medium`）先行扫清未知项；Entry 2（曳光弹，`medium`）打通探测、代理适配、时长/直播与格式矩阵；元数据拆为 Entry 3（文本/响应头/路径/M3U8，`low`）与 Entry 4（零依赖二进制容器 Range 标签，`medium`）；Entry 5（三态默认封面，HITL，`low`）；1 → 2 → 3 → 4 → 5 单车道串行防文件冲突，并以 Entry 6（Refactor sweep，`low`）收尾；Epic 风险 `medium`。
- Open question: 维护者指出点播卡片图片可能支持发送 `blob`；需在 Entry 1 Spike 于真站单账号下实测 `blob:`、`data:` base64 及宿站图床在聊天卡片与播放报文（注意播放报文当前截断封面 URL 前 4 字符）及刷新重载下的真实表现，结论出来前不猜测。
