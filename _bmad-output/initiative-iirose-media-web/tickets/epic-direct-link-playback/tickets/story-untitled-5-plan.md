---
title: '直链三态统一默认封面设计与接入（视频 / 音频 / 直播）'
type: 'feature'
ticket: 5
created: '2026-11-27'
status: 'built'
baseline_revision: '30c6629ae9877f5e4ba0caf93807ac8146fefcbf'
route: 'full'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 直链点播在 `InputPlatformAnalysis.ts` 硬编码旧灰底收音机图（`https://r.iirose.com/i/26/3/6/4/5918-8B.png`），视频、音频、直播流看不出区别，也和点歌台的视觉体系割裂。卡片颜色字段传的是带 `#` 的 `"#1e88e5"`，宿站拼出 `##1e88e5` 后卡片没有底色。

**Approach:** 换成维护者定稿的流光三态默认封面，按视频 / 音频 / 直播自动选用，并把卡片颜色改成与封面配套的深色。三态选择抽成独立模块，供 `buildDirectMediaData` 使用，也作为 Entry 7 的兜底出口。

**Decisions（维护者，2026-12-02）：**
- 定稿第三轮 04 流光（「流光可以」），不再微调。母版、生成器与定稿 JPEG 在 `tickets/epic-direct-link-playback/covers-v3/`（`png/`、`tools/`、`final/`）。
- 托管在 r.iirose.com：测试账号经宿站传图接口上传（只上传，没发消息），取回的文件与本地逐字节一致（512×512，`image/jpeg`）。
  - 视频 `https://r.iirose.com/i/26/12/2/14/0421-7C.jpg`
  - 音频 `https://r.iirose.com/i/26/12/2/14/0423-E0.jpg`
  - 直播 `https://r.iirose.com/i/26/12/2/14/0424-GS.jpg`
- 卡片颜色纳入本 Story：视频 `140A10`、音频 `110B18`、直播 `17080C`。值是 6 位十六进制，不带 `#`。宿站拼成 `background:#` + 值；房间里的卡片文字被强制为白色，所以只能用深色。

## Boundaries & Constraints

**Always:**
- 封面只用稳定的 `https://` 地址（Entry 1 的播放侧协议边界：严禁向 `&1` 传 `data:`/`blob:`）。
- `isLive` 优先于 `type`：`isLive === true`（含直播 HLS 与无限音频流）选直播；否则 `type === "video"` 选视频，其余（`music` 或缺省）选音频。卡片颜色按同一分流取值。
- 保留 `DirectMediaAssemblyInput.cover` 显式覆写位供 Entry 7 复用；`@` 同步防泄露与既有平台链路不变。

**Never:**
- 不改 `src/platforms/RadioPlatform.ts` 的电台缺省图（维护者决策）。
- 不做 Entry 7（13.7）的聊天卡片 WebP 真预览图提取与双封面分流，也不为它预留颜色覆写位。
- 不改其他平台的卡片颜色（`Platform.baseHex = "000000"`）。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| 三态映射 | `{ type: "video", isLive: false }` / `{ type: "music", isLive: false }` / `{ type: "video" \| "music", isLive: true }` | 分别得到上面的视频 / 音频 / 直播地址，以及 `140A10` / `110B18` / `17080C` | `isLive` 缺省按 `false`；`type` 缺省按 `music` |
| 显式覆写 | `buildDirectMediaData({ ..., cover: "https://custom..." })`，或省略、空白串 | 有效 `cover` 原样透传；省略或空白回落三态默认封面；卡片颜色仍按三态取值 | 空白串视为未传 |
| 端到端报文 | 经 `Analysis` 点播视频、音频直链与直播流 | 卡片 `m` 的封面段和颜色段、`mc`、`&1` 的 `c`（截前 4 字符后为 `s://r.iirose.com/...`）都是对应三态的值；报文里不再出现 `5918-8B.png` 与 `#1e88e5` | `RadioPlatform` 不改 |

</frozen-after-approval>

## Code Map

- `src/tools/directMediaCovers.ts`（新增）-- 三态封面地址与卡片颜色常量（`DIRECT_MEDIA_DEFAULT_COVERS`、`DIRECT_MEDIA_CARD_COLORS`）。导出 `DirectMediaCoverKind`、`resolveDirectMediaCoverKind({ type, isLive })` 和 `resolveDefaultDirectMediaCover({ type, isLive })`；后者是 Entry 7 的兜底出口。与 `directMediaMetadata.ts` 同层。
- `src/tools/directMediaCovers.test.ts`（新增）-- 测三态映射、直播优先、缺省值；地址全是 `https://` 且没有旧图；颜色是不带 `#` 的 6 位十六进制。
- `src/input-behavior-module/InputPlatformAnalysis.ts` -- 删掉第 19–20 行的 `DEFAULT_DIRECT_MEDIA_COVER`。第 55 行改为 `cover?.trim() ||` 三态默认封面，第 81 行的 `color` 改为三态颜色。分流用第 44 行已算好的 `type` 和 `probeResult.isLive`；元数据和时长逻辑不动。
- `src/input-behavior-module/InputPlatformAnalysis.test.ts` -- 第 199、335、352、461、498、692、698、708、723、738、753、809 行是 12 处旧断言（`5918-8B.png` 与 `#1e88e5`），按各用例的形态改成三态值：HLS 点播和 MP4 是视频，直播 HLS 是直播，MP3 / FLAC / M4A / OGA 是音频。第 224、231 行的自定义封面用例保留。
- `src/iirose_func/Socket/Media/index.ts` -- 只读：`mediaCard` 把 `cover` 和 `encodeHTML(color)` 拼进 `m`，`mc` 原样带 `color`；`mediaEvent` 发 `c: cover.substring(4)`。不改。
- `src/iirose_func/Socket/Media/Media.test.ts` 第 9、14 行 -- `Media` 拼报文的通用夹具，不断言直链默认值。不改。
- `src/platforms/RadioPlatform.ts` 第 73 行 -- 电台缺省图。不改。

## Tasks & Acceptance

**Execution:**
- [x] `src/tools/directMediaCovers.ts` & `.test.ts` -- 写入三态封面地址与卡片颜色，实现三态分流，补单测 -- Entry 5 / 7 共用唯一的默认值来源
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts` -- `buildDirectMediaData` 接入三态封面与颜色；更新 12 处旧断言；补 `buildDirectMediaData` 三态各一例（含 `type: "music", isLive: true` 得直播）、空白 `cover` 回落，以及视频和直播的 `&1` `c`、卡片 `mc` 断言 -- 彻底替换旧图，修好卡片底色

**Acceptance Criteria:**
- Given 三个定稿地址已在宿站图床，when 在真站媒体分享房的浅色和深色主题下分别 `@` 点播视频直链、音频直链与直播流，then 聊天卡片、侧栏播放头像和点歌台底部条都显示对应三态封面，卡片底色是对应的深色，不再出现旧灰底收音机图；电台缺省图不变。

## Implementation Notes

- 基线 `30c6629ae9877f5e4ba0caf93807ac8146fefcbf` 是工作区快照提交（父提交为 main 的 `1e7365b8da966fdd7c17c2a2c89027bbc2bf8b8d`，不含另一个会话的 `.agent/`），由 ref `refs/bmad/story-13.5-baseline` 保住。原因：直链 13.1–13.4 的代码只在工作区里，不在 HEAD 上（2026-12-01 另一个会话把本地 main 重置到了远端那条线），拿 HEAD 当基线会把这些旧改动混进 13.5 的 diff。
- **三态模块（`src/tools/directMediaCovers.ts` & `.test.ts`）**：两张常量表写成 `as const satisfies Record<DirectMediaCoverKind, string>`（漏键编译期报错）；`resolveDirectMediaCoverKind` 先看 `isLive === true`，再看 `type === "video"`，其余归音频；`resolveDefaultDirectMediaCover` 是 Entry 7 的兜底出口。单测钉死三个地址与三个颜色，另测三态映射、直播优先、缺省值、地址全是 `https://r.iirose.com/…jpg` 且不含旧图、`substring(4)` 后为 `s://r.iirose.com/`、颜色是不带 `#` 的 6 位十六进制。
- **接线（`InputPlatformAnalysis.ts`）**：删 `DEFAULT_DIRECT_MEDIA_COVER`；`buildDirectMediaData` 按 Design Notes 只算一次 kind，`cover?.trim() ||` 三态封面，`color` 取三态颜色；`cover` 注释写明它是须为稳定 `https://` 地址的显式覆写（同进卡片与 `&1`），Entry 7 的卡片预览图不走它。元数据、时长、`origin` 未动。
- **测试（`InputPlatformAnalysis.test.ts`）**：12 处旧断言按形态改成三态值，期望值用文件顶部的字面常量（不从模块导入，常量写错时两边一起红）；新增 `buildDirectMediaData` 三态用例（含 `type: "music", isLive: true` 得直播、`type` 缺省得音频、空白与空串 `cover` 回落、显式 `cover` 透传而颜色仍按三态）；VOD / 直播 HLS、MP3、MP4、无限音频流与 WAV 的端到端用例补 `mc`、`&1` 的 `c` 以及「报文里没有 `5918-8B` / `1e88e5`」。变异检查：直播优先改成按 type、颜色退回 `#1e88e5`、空白 `cover` 不回落、颜色忽略 `isLive`，四种改法分别红 4 / 5 / 1 / 3 例。
- **验证结果**：
  - `npx vitest run` 两个目标文件 23 例、`npm test`（102 文件 / 1725 例）、`npm run build`（`dist/bundle.js` 524.46 kB）全绿；产物里三个新地址与颜色各出现一次，`5918-8B.png` 只剩 `RadioPlatform` 的电台缺省图，`1e88e5` 已无。
  - 三个托管地址取回都是 200 `image/jpeg`、512×512，与 `covers-v3/final/silk-{video,audio,live}.jpg` 逐字节一致。
  - 真站媒体分享房 `Forestia`（`5b7ab839ad055`）经聊天框真实键入 `@` 点播 `media.w3.org/2010/05/sintel/trailer.mp4`（视频）、`SoundHelix-Song-1.mp3`（音频）与 Mux 直播 HLS（`stream.mux.com/v69RS….m3u8`，`d: 21600`），浅色与深色主题各一轮：`socket.send` 报文里卡片 `m` 的封面段和颜色段、`mc`、`&1` 的 `c` 都是对应三态值，全程报文没有 `5918-8B` / `1e88e5`；聊天卡片 `<img>`、`#shareMediaAvatar img`（lazy 图，要用 `panelAnimate(0, 1)` 打开宿站侧栏才加载）与底部条 `[data-imw-deck="room"]` 封面都是对应地址，且 `complete`、`naturalWidth = 512`，底部条 `data-imw-theme` 分别为 `light` / `dark`。深色首轮的视频在检查侧栏时已不在播放，单独重跑这一例通过。每例后 `cut`，结束 `cut all`，主题切回白天，账号回到大厅 `5ce6a4b520a90`；电台缺省图未改。
  - 卡片底色实测不是纯色：宿站把颜色值转成 `background-color: rgba(R,G,B,.3)`、边框 `.5`，所以视频 / 音频 / 直播分别是 `rgba(20,10,16,.3)`、`rgba(17,11,24,.3)`、`rgba(23,8,12,.3)`，叠在房间背景上。旧卡片的 `##1e88e5` 解析失败，落到 `rgba(0,0,0,.3)`。
- 核对时把 `directMediaCovers.ts` 与其测试里「宿站拼成 `background:#` + 值」的说法改成实测的上色方式（房间聊天里是 `rgba(R,G,B,.3)` 底色加 `.5` 边框，带 `#` 会解析失败）。冻结区 Decisions 里的同一句是规划时的推断，以实测为准；取值要求（6 位十六进制、不带 `#`、深色）不变。
- `prettier --check` 对 `InputPlatformAnalysis.test.ts` 报 29 行，全是 13.2–13.4 遗留的行，13.5 新增的行没有；按 AGENTS.md 不把格式化混进这次提交。

## Plan Change Log

- 2026-11-27：维护者否掉方案 C（含 C1–C3）并要求重做 5 套；Approach 改为「从第二轮候选定稿」，Open Questions 增加定稿方案与卡片颜色字段两项。
- 2026-12-02：维护者否掉第二轮 5 套；第三轮改做满幅插画（`../covers-v3/`，4 套：天幕 / 山水 / 蔷薇 / 流光；渐变、散景、起雾车窗三个方向试做后未达标，未收入）。Approach 与 Open Questions 1、3 同步改指第三轮。
- 2026-12-02：维护者选定第三轮 04 流光；定稿导出为 512×512 JPEG q90（`../covers-v3/final/`）。Approach 与 Open Question 1 同步改为定稿结果。

## Review Triage Log

Pass 1 (`quick`): 0 high, 0 medium, 2 low, 0 false, 0 maybe-false — both routed to `patch`.

| # | Location | Verdict | Route | Verified Evidence |
|---|----------|---------|-------|-------------------|
| 1 | `src/input-behavior-module/InputPlatformAnalysis.ts:30` | `low` | `patch` | Confirmed: the diff rewrote the `cover` field doc to「Entry 7 封面覆写位」, but `direct-link-metadata-matrix.md:245` puts Entry 7's `data:` WebP preview in a separate card-only `cardCover`. `cover` feeds both the card `m` and `&1` (`Media/index.ts:223`, `c: cover.substring(4)`), where `data:` breaks the sidebar avatar and playlist. No caller passes `cover` today (`Analysis` L202–207), so this is a misleading comment that could steer Entry 7 wrong; fix is comment-only. Patched by the implementer: the comment now says `cover` must be a stable `https://` URL because it is sent in both the card and `&1`, blank falls back to the three-state default, and Entry 7's card-only preview does not use this field. |
| 2 | `src/input-behavior-module/InputPlatformAnalysis.ts:36`, `InputPlatformAnalysis.test.ts:193` | `low` | `patch` | Confirmed: the JSDoc still says「预留 Entry 4/5/7 交接位」and the test title says「Entry 5/7 封面位」, while this diff wires Entry 5 (kind, default cover, card color) into the function. Doc/title text only; behaviour unaffected. Patched: the JSDoc now lists Entry 3 / 4 / 5 as wired in plus the explicit https `cover` override; the test title now ends「三态默认封面与显式封面覆写」. Re-verified: targeted 23/23, `npm test` 1725/1725, `npm run build` OK. |

## Design Notes

封面和颜色是同一套美术的两个属性，放在同一模块，按同一个 kind 取值；`buildDirectMediaData` 只算一次 kind：

```ts
const kind = resolveDirectMediaCoverKind({ type, isLive: probeResult.isLive });
const resolvedCover = cover?.trim() || DIRECT_MEDIA_DEFAULT_COVERS[kind];
// ...
color: DIRECT_MEDIA_CARD_COLORS[kind],
```

地址只写成常量，运行时不拼接、不探测。图床经 Cloudflare，`cache-control: max-age=86400`。

## Verification

**Commands:**
- `npx vitest run src/tools/directMediaCovers.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts` -- expected: 全绿
- `npm test && npm run build` -- expected: 退出码 0

**Manual checks (if no CLI):**
- 用 `iirose-plugin-verify` 的流程（测试账号、媒体分享房，13.3 / 13.4 用的是 `Forestia`）在浅色和深色主题下分别 `@` 点播视频直链（如 `https://media.w3.org/2010/05/sintel/trailer.mp4`）、音频直链（任一 MP3）与直播流（直播 HLS 或无限音频流）。卡片 `<img>`（`div.msgholderBox`）、`#shareMediaAvatar` 与底部条封面都应是对应三态地址，且 `complete && naturalWidth > 0`；卡片底色是对应深色。抓 `socket.send` 确认报文里没有 `5918-8B.png` 与 `#1e88e5`。结束后 `cut all` 清空队列。
