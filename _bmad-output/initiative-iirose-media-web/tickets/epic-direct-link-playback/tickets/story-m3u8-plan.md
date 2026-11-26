---
title: '直链文本元数据提取与作者/码率/直播展示（用户输入、响应头、智能路径与 M3U8）'
type: 'feature'
ticket: 3
created: '2026-11-26'
status: 'built'
baseline_revision: 'ee52400a725cb577894d818cdd9ea66aba6fffa6'
route: 'full'
route_source: 'auto'
risk: 'low'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 直链点播仅切 URL 末段且只认 `【】`/`《》`/`分享歌单:`，使 `index.m3u8` 退化为 `index`、忽略自然标题与响应头文件名，且作者硬编码「直链播放」、缺直播副标题、码率恒为 `128`。

**Approach:** 零额外请求消费 Entry 2 探测结果，实现 5 级文本标题瀑布流、作者/直播副标题与音视频默认码率，并在统一组装入口为 Entry 4 预留高于响应头的容器标签覆写位、向 Entry 5/7 交接组装点。

## Boundaries & Constraints

**Always:**
- 保持 `@` 同步防泄露、网易云/B 站、`@词` 搜索与 `url`（`playbackUrl`）/`link` 分离不变。
- 零新依赖、零额外网络请求；`Content-Disposition` 忽略 SCF 网关注入的裸 `attachment`/`inline`。
- 标题顺序：用户输入 > 容器标签位（Entry 4） > M3U8 > `Content-Disposition` > query 文件名 > 智能路径 > 来源兜底；音频默认 `320`（优先容器码率）、视频 `1080`；直播副标题恒为 `直播 · {主域名}`（无域名 `直播流`）。

**Never:**
- 不做 Entry 4 二进制 Range 读取、Entry 5 默认封面替换或 Entry 7 真预览图提取。
- 不将字幕/语言轨名（`TYPE=SUBTITLES`、`eng`/`English`）、随机哈希、日期或技术段（`hls`/`vod`/`1080p`）当标题。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| 自然标题 | `@千与千寻 https://.../index.m3u8`、`@https://.../a.mp3 晴天`、`@(https://...)` | 保留 `【】`/`《》`/`分享歌单:`，其余去 URL 及边缘标点取自然标题；无余文 `titleHint=undefined` | 多余 URL 不入标题 |
| M3U8/容器位 | 含 `#EXT-X-MEDIA NAME`/`#EXTINF` 的 `m3u8Text`、传 `containerTags` | `user > containerTags > M3U8 > 响应头/路径`；过滤字幕/通用语言名、纯数字/分片路径 | 无效项跳过 |
| 响应头/query | `filename*=UTF-8''...`、`filename="a.mp3"`、裸 `attachment`、`response-content-disposition`/`attname`/`filename` | `filename*` 优先、去目录与扩展名；忽略裸 `attachment` 与随机串/占位词 | 坏 `%` 不抛错 |
| 路径/兜底 | `.../spirited-away/2026-03/1080p/index.m3u8`、`.../a1b2c3d4e5f6a7b8.mp3` | 跳占位词/分辨率/日期/技术段回溯 `spirited-away`；无可读段兜底 `{主域名} · 视频直链`/`音频直链`/`直播流` | 非法 URL 去域名兜底 |
| 副标题/码率 | 点播音频（含/无 `containerTags`）、点播视频、直播流 | 直播 `直播 · {主域名}`；点播优先 `artist`，否则 `{主域名} · {形态}`；音频 `320`/容器 kbps，视频 `1080` | 非法码率退默认 |

</frozen-after-approval>

## Code Map

- `src/tools/directMediaMetadata.ts`（新增）-- 纯解析器：导出 `DirectMediaContainerTags`、`ResolvedDirectMediaMetadata`、`resolveDirectMediaMetadata` 及各层提取函数
- `src/tools/directMediaMetadata.test.ts`（新增）-- 矩阵单测（全 5 级瀑布流、容器覆写、裸 `attachment`、RFC 5987、路径回溯、副标题与码率）
- `src/tools/UrlExtractor.ts` & `.test.ts` -- 扩展 `extract()`（L149–207）提取自然前后缀标题；保留 `getFilenameFromUrl` 兼容，不改探测逻辑
- `src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts` -- `DirectMediaAssemblyInput` 增选填 `containerTags`/`cover`，`buildDirectMediaData`（L25–53）接入 `resolveDirectMediaMetadata`；补齐 `Analysis → mediaCard / mediaEvent` 端到端文案断言（`AGENTS.md:118`）
- `src/iirose_func/Socket/Media/index.ts` -- 只读复用（`parseBitrate(1080)` 原样输出 `1080`）

## Tasks & Acceptance

**Execution:**
- [x] `src/tools/directMediaMetadata.ts` & `.test.ts` -- 实现 5 级标题瀑布流、容器标签位、主域名/副标题/直播与码率解析及单测 -- 封装无副作用元数据核心
- [x] `src/tools/UrlExtractor.ts` & `.test.ts` -- 扩展 `extract()` 识别自然前后缀标题并补单测 -- 落地用户输入优先层
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts` -- `buildDirectMediaData` 接入元数据与 Entry 4/5/7 交接位，补端到端文案断言 -- 贯通 `@` 直链展示

**Acceptance Criteria:**
- Given 真站媒体分享房 `@` 点播自然前缀标题链接、`index.m3u8`、带下载文件名的签名直链与直播流，when 核对聊天卡片 DOM 与侧栏，then 展示预期标题、来源/直播副标题及 `320`/`1080` 码率，不再出现 `index` 或「自定义 直链播放」；网易云/B 站、`@词` 搜索与私聊防泄露无回归。

## Implementation Notes

- **纯元数据解析器（`src/tools/directMediaMetadata.ts` & `.test.ts`）**：零新依赖、零额外请求，实现严格 5 级标题瀑布流（`用户输入 > 容器标签位 > M3U8 > Content-Disposition > query 文件名 > 智能路径 > 来源兜底`）；支持 `#EXT-X-MEDIA NAME`（优先 `DEFAULT=YES`，过滤 `TYPE=SUBTITLES`/`CLOSED-CAPTIONS` 与通用语言/音轨名）与 `#EXTINF`（过滤纯序号/分片路径/哈希/日期）、RFC 5987 `filename*` 优先及忽略 SCF 网关注入的裸 `attachment`/`inline`、坏 `%` 不抛错、URL query 5 项文件名参数与大小写不敏感匹配、路径回溯跳过占位词/分辨率/日期/技术段/版本目录（如 `v5`），并实现 `extractMainDomain`、直播副标题 `直播 · {主域名}`（无域名 `直播流`）、点播 `artist` 或 `{主域名} · {简洁形态}`、音频默认 `320`（优先合法容器 kbps）与视频 `1080`。
- **自然标题提取（`src/tools/UrlExtractor.ts` & `.test.ts`）**：扩展 `UrlExtractor.extract()` 在保留 `【】`/`《》`/`分享歌单:` 优先级基础上，移除文本中全部 URL（含多 URL 与无协议已知域名）并剥离边缘分隔符与未配对括号，同时保留标题内平衡括号（如 `(Live)`）；无余文返回 `titleHint: undefined`；保留 `getFilenameFromUrl` 兼容且不改动探测逻辑。
- **组装入口与交接位（`src/input-behavior-module/InputPlatformAnalysis.ts` & `.test.ts`）**：`DirectMediaAssemblyInput` 新增选填 `containerTags`（Entry 4）与 `cover`（Entry 5/7，缺省保持现有默认封面），`buildDirectMediaData` 接入 `resolveDirectMediaMetadata` 替换硬编码「直链播放」与 `128` 码率；补齐不 mock `probeDirectMedia` / `ParseMediaMetaData` / `resolveDirectMediaMetadata` 的 `Analysis → mediaCard / mediaEvent` 端到端文案断言。
- **验证结果**：
  - `npx --no-install prettier --check src/tools/directMediaMetadata.ts src/tools/directMediaMetadata.test.ts src/input-behavior-module/InputPlatformAnalysis.ts` 通过；
  - `npm test` 99 文件 / 1687 用例全绿，`npm run build` 通过（`dist/bundle.js` 496.91 kB）；
  - 真站媒体分享房 `Forestia`（`5b7ab839ad055`）实测通过：自然前缀标题 `@千与千寻 https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`（卡片 `千与千寻` / `mux.dev · HLS` / `1080`、侧栏 `#shareMediaSongName="千与千寻"` `#shareMediaSongNameA="自定义mux.dev · HLS"`）、`prog_index.m3u8` 路径回溯（`img_bipbop_adv_example_fmp4` / `apple.com · HLS` / `1080`）、签名 `response-content-disposition` 音频（`晴天` / `soundhelix.com · MP3` / `320`）、Mux HLS 直播流（无标题兜底 `mux.com · 直播流` / `直播 · mux.com` / `6小时` / `1080`；带前缀 `@晚间频道` 侧栏 `#shareMediaSongName="晚间频道"` `#shareMediaSongNameA="自定义直播 · mux.com"` `#shareMediaTime="0:01/6:00:00"`）；网易云单曲点播、`@周杰伦` 搜索、B 站链接路由与 `@` 同步防泄露均无回归；事后经宿站 `cut all` 清空队列（`isPlaying: false`）并切回大厅 `5ce6a4b520a90`。

## Plan Change Log

## Review Triage Log

Pass 1 (`quick`): 0 high, 5 medium, 0 low, 0 false, 0 maybe-false — all 5 routed to `patch`.

| # | Location | Verdict | Route | Verified Evidence |
|---|----------|---------|-------|-------------------|
| 1 | `src/tools/UrlExtractor.ts:313-333` | `medium` | `patch` | Confirmed: `playlistMatch` uses `(.+?)` before URL lookahead, so `@分享歌单: https://cdn.example.com/a.mp3` captures the URL as `titleHint` and `@分享歌单: https://music.163.com/playlist?id=123` captures `"https://"`; `btitleMatch`/`neteaseSongMatch` run before URL stripping so `@【https://...】` and `@千与千寻【https://...】` leak URLs into `titleHint`. |
| 2 | `src/tools/UrlExtractor.ts:190-225` | `medium` | `patch` | Confirmed: `cleanNaturalTitleSegment` runs the count-imbalance check on `first` (L198–206) before the unconditionally-unmatched opening-bracket check on `last` (L209–215), so `@(Live) 晴天 (https://...)` strips the leading `(` from `(Live)` first and returns `"Live) 晴天"`. |
| 3 | `src/tools/directMediaMetadata.ts:875-886` | `medium` | `patch` | Confirmed: `extractTitleFromPath` drops trailing empty segment via `.filter(Boolean)` and sets `isLast = (i === segments.length - 1)` even when `parsed.pathname.endsWith("/")`, setting `isDirectory: false` on trailing-slash directories like `/spirited-away/videos/` or `/v2/` and returning technical directory names as titles. |
| 4 | `src/tools/directMediaMetadata.ts:109-110` | `medium` | `patch` | Confirmed: `PLACEHOLDER_PREFIX_REGEX` requires a separator and allows only a single suffix group, so real-world HLS names like `index1.m3u8`, `stream1.m3u8`, `chunklist_w123456_b1280000.m3u8`, and `index_1080p_v1.m3u8` pass as titles instead of backtracking to a parent directory. |
| 5 | `src/tools/directMediaMetadata.ts:580-585, 743` | `medium` | `patch` | Confirmed: `isLanguageTag` accepts any `[a-z0-9]{2,8}` subtag after primary codes like `he`/`ben`/`no`/`el`/`cat`, and `extractTitleFromM3U8` runs `isGenericTrackOrLanguageName` on `#EXTINF` program titles, dropping valid titles such as `He-Man`, `Ben-Hur`, `No-Limit`, `El-Dorado`, `Ben 10`, and `Cat Video`. |

## Verification

**Commands:**
- `npm test && npm run build` -- expected: 退出码 0

**Manual checks (if no CLI):**
- 真站媒体分享房实测上述四类直链，核对 `div.msgholderBox` 卡片与侧栏标题/副标题/直播标识，事后 `cut all` 清空队列。
