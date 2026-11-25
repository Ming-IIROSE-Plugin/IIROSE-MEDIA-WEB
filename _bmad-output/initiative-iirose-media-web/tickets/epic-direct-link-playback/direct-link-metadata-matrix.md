# 直链媒体元数据、格式矩阵与摸底规范

本文档是 `epic-direct-link-playback` 的规格配套文档，承载现状缺陷基线、格式兼容矩阵、标题/作者提取瀑布流、时长与超时规则、默认封面规格，以及 Entry 1（Spike）真站摸底清单与结论回填区。

---

## 1. 现状代码核查基线（2026-11-25）

| 模块 | 现有缺陷 | 影响 |
| :--- | :--- | :--- |
| `InputPlatformAnalysis.ts` + `UrlExtractor.ts` (`resolveShortUrl`) | 未限定短链域名，对任意直链都先执行 `GM_xmlhttpRequest` GET 或经代理 `fetch` + `res.text()` | 点播大体积 `.mp4`/`.flac` 直链时误发全量拉取，白等 5 秒超时或拖垮代理 |
| `UrlExtractor.ts` (`getCorsUrl`) + `Environment.ts` + `cloud/cors-anywhere/app.js` | `getCorsUrl()` 优先取 `window.iirosemedia.cors`（阿里云 FC 根路径，不带 `?url=`）却拼接 `encodeURIComponent(url)`；且 `cloud/cors-anywhere/app.js` 仅暴露 `X-Proxy-Set-Cookie`（未暴露 `Content-Disposition` / `Content-Range`）、未在允许方法中含 `HEAD`、无 `OPTIONS` 预检处理、且用 `Buffer.concat` 全量缓冲响应体 | 无扩展名 `HEAD`、`Range` 预检、读取 `Content-Disposition` 均受阻；若上游忽略 `Range` 返回 `200 OK` 会导致云函数全量拉取大文件 |
| `UrlExtractor.ts` (`getFilenameFromUrl`) | 仅截取 URL 最后一段路径名，且 `titleHint` 只认 `【】`/`《》`/`分享歌单:` | `.../index.m3u8` / `playlist.m3u8` / `master.m3u8` 标题退化为 `index`；用户手打 `@片名 https://...` 被忽略；未读 `Content-Disposition` |
| `UrlExtractor.ts` (`probeDirectMedia`) | 显式扩展名分支直接调用时长探测，绕过 8 秒 `timeoutMs`；`url.includes(".m3u8")` 区分大小写（`.M3U8` 走错分支）；无扩展名分支只发 `HEAD` | 显式扩展名超时不弹提示且静默发 `duration: 0`；大写 `.M3U8` 走视频标签失败；拒绝 `HEAD`（403/404/405）的 CDN / 直播流被误判非媒体 |
| `parseMediaMetaData.ts` (`getM3U8Duration`) | `fetch(url)` 直连未走 CORS 代理；Master Playlist 粗略匹配 `.m3u8` 子串且无递归深度限制；未区分直播流（缺 `#EXT-X-ENDLIST`） | 无 CORS 头的 m3u8 时长变 `0`；直播 m3u8 累加滑动窗口产生约 30 秒假时长 |
| `parseMediaMetaData.ts` (`getAudioDuration` / `getVideoDuration`) | 仅判 `isNaN(duration)` 未判 `Number.isFinite`；超时 10 秒后未清空 `src` 释放连接 | 音频电台流产生 `Infinity`，进点播报文 JSON 变成 `null` 破坏房间进度条；挂起连接泄漏 |
| `Socket/Media/index.ts` (`durationToText`) | `seconds = duration % 60` 未取整 | m3u8 累加出的浮点秒在视频卡片文案里拼出小数尾巴 |
| `BiliBiliSettings.ts` / `RadioSettings.ts` | 两者默认直播/电台时长均为 `43200s`（12 小时） | 2026-10-19 真机报告已证实 12 小时时长会阻塞房间后续点播，不可无上限照搬 |
| `InputPlatformAnalysis.ts`（封面 / 作者 / 码率） | 硬编码封面 `https://r.iirose.com/i/26/3/6/4/5918-8B.png`、`singer: "直链播放"`、`bitRate: 128` | 所有直链显示旧灰底收音机图与「自定义 直链播放」；视频码率也写 128 |

---

## 2. 网页与宿站直链格式兼容矩阵

### 2.1 视频直链

| 格式 / 后缀 | 常见场景 | 预期定位 | 状态 |
| :--- | :--- | :--- | :--- |
| `.mp4` | 点播视频（H.264/AAC） | 核心支持 | 确认支持 |
| `.m3u8` | HLS 点播与直播流（大小写不敏感） | 核心支持（需区分点播 / 直播） | 确认支持 |
| `.webm` | VP8/VP9/AV1 网页视频 | 核心支持 | 确认支持 |
| `.flv` | HTTP-FLV 直播 / 国内流 | 核心支持（常见直播） | 待 Entry 1 实测确认 |
| `.mov` | QuickTime（H.264） | 支持（HEVC 依赖端侧解码） | 待 Entry 1 实测确认 |
| `.m4v` | MP4 衍生视频封装 | 新增支持（补齐现正则遗漏） | 待 Entry 1 实测确认 |
| `.mpd` | MPEG-DASH 流 | 按宿站是否内置 dash.js 决定去留 | **待 Entry 1 实测** |
| `.mkv` | Matroska 容器 | 谨慎评估：Chrome 常缺音轨、Safari 不支持，按实测决定保留或排除 | **待 Entry 1 实测** |
| 无扩展名视频 / HLS 流 | 签名直链、网盘/Alist、CDN 端点 | 经 `HEAD` → `Range: bytes=0-0` `GET` 探测 MIME；按实测决定是否需要 URL 尾缀提示（如 `#.m3u8`） | **待 Entry 1 实测** |

### 2.2 音频直链

| 格式 / 后缀 | 常见场景 | 预期定位 | 状态 |
| :--- | :--- | :--- | :--- |
| `.mp3` | 通用有损音频 | 核心支持 | 确认支持 |
| `.m4a` | AAC in MP4（播客、网盘、流媒体） | 核心支持 | 确认支持 |
| `.flac` | 无损音频 | 核心支持 | 确认支持 |
| `.wav` | 无压缩音频 | 核心支持 | 确认支持 |
| `.ogg` / `.oga` / `.opus` | Vorbis / Opus（补齐 `.opus`、`.oga`） | 核心支持 | 待 Entry 1 实测确认 |
| `.aac` | ADTS 音频流 | 支持 | 待 Entry 1 实测确认 |
| `.weba` | WebM 音频 | 支持 | 待 Entry 1 实测确认 |
| 无扩展名音频 / 持续电台流 | 签名直链、Icecast/Shoutcast | 经 `HEAD` → `Range` `GET` 探测 MIME；持续流按直播规则处理；按实测决定是否需要 `#.mp3` 尾缀提示 | **待 Entry 1 实测** |

### 2.3 明确不支持（排除）

- `.wma`、`.ape`、`.amr`、`.dsf`、`.dff` 等浏览器无法原生播放的音频格式，不识别为可播直链（避免发出不可播放的点播报文）。

---

## 3. 标题、作者与码率解析瀑布流

命中即止，严格按顺序降级：

1. **用户输入显式附带标题（Entry 3）**
   - 保留现有 `【标题】`、`《标题》`、`分享歌单:` 识别；
   - 新增自然前后缀文本识别：用户在 `@` 与 URL 之间或 URL 之后附带的说明文字（如 `@千与千寻 https://.../index.m3u8`、`@https://.../index.m3u8 千与千寻`），剥离多余分隔符后作为最高优先级标题。
2. **媒体内嵌元数据**
   - **M3U8 文本元数据（Entry 3）**：从已拉取的播放列表文本中解析 `#EXT-X-MEDIA` 的 `NAME` 属性，或非空且非纯序号/非纯路径的 `#EXTINF:<dur>,<title>`。
   - **二进制容器内嵌标签（Entry 4，纯前端轻量 `Range` 读取，零新依赖）**：
     - 仅拉取必要头部字节（≤ 256 KB，必要时补读尾部 ≤ 64 KB，绝不下载整文件）；受剩余超时预算约束，失败或代理不支持时静默降级至下一层。
     - **MP3**：ID3v2（`TIT2` 标题、`TPE1` 歌手、`TALB` 专辑），缺省时查文件尾 128 字节 ID3v1。
     - **MP4 / M4A / MOV / M4V**：解析 ISO BMFF `moov → udta → meta → ilst`（`©nam` 标题、`©ART` 歌手），并读取 `mvhd` 作为时长兜底；若 `moov` 在文件尾，尝试尾部 `Range` 读取。
     - **FLAC**：解析 `METADATA_BLOCK_VORBIS_COMMENT`（`TITLE`、`ARTIST`、`ALBUM`）与 `STREAMINFO`（精确时长与采样率兜底）。
     - **OGG / OGA / OPUS**：解析首页/第二页 Vorbis/Opus Comment（`TITLE`、`ARTIST`、`ALBUM`）。
     - 预留可选封面字节提取钩子（`APIC` / `covr` / `PICTURE`），供 Entry 1 结论确定后按需接入，不改变本 epic 首批的封面传输逻辑。
3. **HTTP 响应头与 URL 参数（Entry 3）**
   - 读取探测阶段透传出的 `Content-Disposition`：`filename*`（RFC 5987 UTF-8 解码）优先，其次 `filename`。
   - URL query 常见文件名参数：`response-content-disposition`、`filename`、`attname`、`name`、`title`（过滤无意义随机串）。
4. **智能路径提取（Entry 3，告别 `index`）**
   - 末段去扩展名后，若命中通用占位词表（大小写不敏感：`index`、`playlist`、`master`、`manifest`、`stream`、`live`、`video`、`audio`、`media`、`play`、`hls`、`vod`、`chunklist`、`prog_index`、`default`、纯清晰度如 `1080p`/`720p`/`480p`、纯数字或长十六进制随机串），向上回溯有意义的父级目录名（跳过纯日期目录与 `hls`/`vod`/`videos`/`media`/`files` 等技术段）。
5. **最终可读兜底（Entry 3）**
   - 若所有层级均无可读名称，使用友好兜底：`{主域名} · 视频直链` / `{主域名} · 音频直链` / `{主域名} · 直播流`（拿不到域名时为 `视频直链` / `音频直链` / `直播流`）。

### 作者 / 副标题（`singer` 字段）与码率约定
- **作者/副标题**：
  - 点播且读到真实歌手/作者 → 直接使用真实作者；
  - 直播流 → 统一在副标题位标注「直播」（格式：`直播 · {主域名}`，无域名时为 `直播流`），保持标题栏干净只放流名称（维护者已确认）；
  - 点播且无作者 → 展示 `{主域名} · {简洁形态}`（如 `example.com · HLS` / `example.com · MP3`），不再统一硬编码为「直链播放」。
- **码率约定（对齐宿站现有卡片规范）**：
  - 音频：读到容器码率优先（kbps），否则默认 `320`（对齐网易云/电台）；
  - 视频：不再写 `128`，默认 `1080`（对齐现有影视/MV 卡片，不触发 `Socket/Media` `parseBitrate` 万位档位映射）。

---

## 4. 时长、代理、直播流与失败降级规则

1. **短链重定向隔离**：`resolveShortUrl` 仅对显式登记的短链域名（`b23.tv`、`163cn.tv`）执行；其余普通直链直接跳过，严禁对媒体 URL 发起全量 GET。
2. **统一超时预算与失败分流（8 秒）**：
   - 显式扩展名与无扩展名直链共享 8 秒总超时预算（`AbortController` + `<audio>`/`<video>` 超时必须清空 `src` 并调用 `load()` 释放连接）。
   - **明确超时（>8 秒）**：弹出「直链媒体探测超时，请检查链接有效性」并中止，不发坏点播。
   - **显式扩展名非超时探测失败**（如目标站无 CORS 头导致元数据/头探测被拒，但链接本身可由宿站播放器直接起播）：保留点播能力，时长按 `0`、标题按路径/用户输入兜底继续发送（除非明确拿到 HTTP 404/410 无效资源）。
   - **无扩展名直链非超时失败或非媒体（如 HTML / 404）**：保持既有契约，原样透传放行至宿站原生输入处理，不弹窗也不抛错。
3. **CORS 代理能力与无扩展名探测降级**：
   - 先经 Entry 1 核实 `window.iirosemedia.cors`（阿里云 FC）与 `cloud/cors-anywhere`（腾讯 SCF 广州/香港）对 `HEAD`、`OPTIONS` 预检、`Range` 请求头、`Access-Control-Expose-Headers`（`Content-Disposition`、`Content-Range`）及上游忽略 `Range` 返回 `200 OK` 时的字节上限保护；
   - 若现有代理不满足，由 Entry 2 统一修复代理路由与 `cloud/cors-anywhere/app.js`（并按 `docs/deployment/tencent-cloud-functions.md` 手动部署至广州与香港两个节点）；
   - 无扩展名直链优先 `HEAD`，上游返回 403/404/405/501 时降级为 `Range: bytes=0-0` 的 `GET`，不拉取大响应体。
4. **M3U8 探测加固**：
   - 大小写不敏感匹配 `.m3u8`；先直连，失败（含 CORS 阻断）时回退有效 CORS 代理；
   - Master Playlist 精确解析 `#EXT-X-STREAM-INF` 紧随的下一条非注释 URI，限制最大递归深度为 3 层防循环；
   - **直播判定**：媒体播放列表缺少 `#EXT-X-ENDLIST`（且非 `#EXT-X-PLAYLIST-TYPE:VOD`）时，判定为**直播流**，不累加滑动窗口时长。
5. **点播时长取整与 `Infinity` 防护**：
   - 仅接受 `Number.isFinite(d) && d > 0` 的点播时长；`<audio>`/`<video>` 返回 `Infinity` 时判定为持续流（直播流）；
   - `Socket/Media` 的 `durationToText` 对秒数取整（`Math.floor` / `Math.round`），消除浮点小数秒文本。
6. **直播流默认时长上限（维护者已定：6 小时）**：
   - 直播流（无 `#EXT-X-ENDLIST` 的 HLS 或无限音频流）不按分片累加、不发 `0`/`Infinity`，也不照搬现有 12 小时（`43200s`）电台/直播默认值；
   - 默认时长上限统一为 **6 小时（`21600s`）**（Entry 1 实测确认宿站进度条与后续点播在 6 小时下表现并记录注意事项）。

---

## 5. 默认封面设计规格与 Entry 1（Spike）摸底清单

### 5.1 自设计统一默认封面（三态）
- **三态区分**：① 直链视频、② 直链音频、③ 直播流；
- **视觉方向**：沉稳深暖底（适配宿站深/浅主题聊天卡片及底部条缩略图）+ 蔷薇红与暖白极简线条图标（对齐 `_bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md` 的纸/墨/蔷薇红体系），正方形高清位图（512×512 PNG/WebP，40px–64px 小方块下轮廓清晰不糊）；
- **定稿流程（HITL）**：Entry 5 先产出 2–3 套预览方案供维护者挑选，定稿后托管到维护者确认的稳定 HTTPS 地址，替换旧收音机占位图。

### 5.2 Entry 1（Spike）真站验证清单（时间盒：1 个会话，结果回填 §5.3）
1. **封面载体真实表现（回应用户「卡片图片可发 blob」线索）**：
   - 在真站单测试账号下，对聊天点播卡片与播放报文（注意当前播放报文会对封面截断前 4 字符）分别测试：
     - `blob:` URL；
     - `data:image/webp;base64,...` / `data:image/jpeg;base64,...`（测试 5 KB / 20 KB / 50 KB 体积，以及播放报文跳过前 4 字符截断后的表现）；
     - 是否存在可用当前登录态直传的宿站图床接口（仅做轻量调研，不反向工程或绕过权限限制）。
   - **单账号验证覆盖**：无需双账号或维护者进房配合（维护者已确认卡片对房间他人可见）；实测聊天卡片图、侧栏播放头像、刷新重载后的保持情况以及是否触发 WebSocket 断线或风控。
2. **真预览图提取可行性与耗时**：
   - 音频内嵌封面（ID3 `APIC` / MP4 `covr` / FLAC `PICTURE`）通过 `Range` 抽取的耗时与成功率；
   - 视频抽帧：MP4/WebM 经 `<video>` + `<canvas>` 抽帧耗时，以及 m3u8 在 Chrome 借宿站播放器或代理抽首帧的可行性。
3. **CORS 代理能力核查**：
   - 对比测试阿里云 FC 代理（`window.iirosemedia.cors`）与腾讯 SCF 代理（`cloud/cors-anywhere`）对 `HEAD`、`OPTIONS` 预检、`Range`、`Content-Disposition` 暴露及上游无视 `Range` 时的行为，明确 Entry 2 是否需要改写并部署 `cloud/cors-anywhere`（维护者已授权由 Entry 2 执行广州与香港两节点部署）。
4. **宿站播放器格式、无扩展名与 6 小时直播时长实测**：
   - 实测 `.opus`、`.oga`、`.m4v`、`.flv`、`.webm`、`.mov`、`.mkv`、`.mpd` 在宿站能否真实出声出画；
   - 实测无扩展名 MP3 / MP4 / M3U8 直链直接发原 URL vs 追加 `#.mp3` / `#.m3u8` 尾缀时宿站的起播表现；
   - 实测 6 小时（`21600s`）直播流时长在宿站进度条与后续点播中的表现并记录注意事项。

### 5.3 Spike 实测结论（待 Entry 1 完成后回填）

_待回填。_
