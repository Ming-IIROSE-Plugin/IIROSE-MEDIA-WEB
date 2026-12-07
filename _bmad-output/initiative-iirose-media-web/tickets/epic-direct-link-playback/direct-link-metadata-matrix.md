# 直链媒体元数据、格式矩阵与摸底规范

本文档是 `epic-direct-link-playback` 的规格配套文档，承载现状缺陷基线、格式兼容矩阵、标题/作者提取瀑布流、时长与超时规则、默认封面规格，以及 Entry 1（Spike）真站摸底清单与结论回填区。

---

## 1. 现状代码核查基线（2026-11-25）

| 模块                                                                               | 现有缺陷                                                                                                                                                                                                                                                                                                              | 影响                                                                                                                                   |
| :--------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `InputPlatformAnalysis.ts` + `UrlExtractor.ts` (`resolveShortUrl`)                 | 未限定短链域名，对任意直链都先执行 `GM_xmlhttpRequest` GET 或经代理 `fetch` + `res.text()`                                                                                                                                                                                                                            | 点播大体积 `.mp4`/`.flac` 直链时误发全量拉取，白等 5 秒超时或拖垮代理                                                                  |
| `UrlExtractor.ts` (`getCorsUrl`) + `Environment.ts` + `cloud/cors-anywhere/app.js` | `getCorsUrl()` 优先取 `window.iirosemedia.cors`（阿里云 FC 根路径，不带 `?url=`）却拼接 `encodeURIComponent(url)`；且 `cloud/cors-anywhere/app.js` 仅暴露 `X-Proxy-Set-Cookie`（未暴露 `Content-Disposition` / `Content-Range`）、未在允许方法中含 `HEAD`、无 `OPTIONS` 预检处理、且用 `Buffer.concat` 全量缓冲响应体 | 无扩展名 `HEAD`、`Range` 预检、读取 `Content-Disposition` 均受阻；若上游忽略 `Range` 返回 `200 OK` 会导致云函数全量拉取大文件          |
| `UrlExtractor.ts` (`getFilenameFromUrl`)                                           | 仅截取 URL 最后一段路径名，且 `titleHint` 只认 `【】`/`《》`/`分享歌单:`                                                                                                                                                                                                                                              | `.../index.m3u8` / `playlist.m3u8` / `master.m3u8` 标题退化为 `index`；用户手打 `@片名 https://...` 被忽略；未读 `Content-Disposition` |
| `UrlExtractor.ts` (`probeDirectMedia`)                                             | 显式扩展名分支直接调用时长探测，绕过 8 秒 `timeoutMs`；`url.includes(".m3u8")` 区分大小写（`.M3U8` 走错分支）；无扩展名分支只发 `HEAD`                                                                                                                                                                                | 显式扩展名超时不弹提示且静默发 `duration: 0`；大写 `.M3U8` 走视频标签失败；拒绝 `HEAD`（403/404/405）的 CDN / 直播流被误判非媒体       |
| `parseMediaMetaData.ts` (`getM3U8Duration`)                                        | `fetch(url)` 直连未走 CORS 代理；Master Playlist 粗略匹配 `.m3u8` 子串且无递归深度限制；未区分直播流（缺 `#EXT-X-ENDLIST`）                                                                                                                                                                                           | 无 CORS 头的 m3u8 时长变 `0`；直播 m3u8 累加滑动窗口产生约 30 秒假时长                                                                 |
| `parseMediaMetaData.ts` (`getAudioDuration` / `getVideoDuration`)                  | 仅判 `isNaN(duration)` 未判 `Number.isFinite`；超时 10 秒后未清空 `src` 释放连接                                                                                                                                                                                                                                      | 音频电台流产生 `Infinity`，进点播报文 JSON 变成 `null` 破坏房间进度条；挂起连接泄漏                                                    |
| `Socket/Media/index.ts` (`durationToText`)                                         | `seconds = duration % 60` 未取整                                                                                                                                                                                                                                                                                      | m3u8 累加出的浮点秒在视频卡片文案里拼出小数尾巴                                                                                        |
| `BiliBiliSettings.ts` / `RadioSettings.ts`                                         | 两者默认直播/电台时长均为 `43200s`（12 小时）                                                                                                                                                                                                                                                                         | 2026-10-19 真机报告已证实 12 小时时长会阻塞房间后续点播，不可无上限照搬                                                                |
| `InputPlatformAnalysis.ts`（封面 / 作者 / 码率）                                   | 硬编码封面 `https://r.iirose.com/i/26/3/6/4/5918-8B.png`、`singer: "直链播放"`、`bitRate: 128`                                                                                                                                                                                                                        | 所有直链显示旧灰底收音机图与「自定义 直链播放」；视频码率也写 128                                                                      |

---

## 2. 网页与宿站直链格式兼容矩阵

### 2.1 视频直链

| 格式 / 后缀                 | 常见场景                         | 预期定位                                       | 状态                                                                                                                                                                                                                                                                                                                                        |
| :-------------------------- | :------------------------------- | :--------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.mp4`                      | 点播视频（H.264/AAC）            | 核心支持                                       | 确认支持（原生 `<video>`）                                                                                                                                                                                                                                                                                                                  |
| `.m3u8`                     | HLS 点播与直播流（大小写不敏感） | 核心支持（需区分点播 / 直播）                  | 确认支持（宿站内置 `hls.js`，**要求源站 CORS**；源站无 CORS 时不发出点播并提示，见 §4.2）                                                                                                                                                                                                                                                   |
| `.webm`                     | VP8/VP9/AV1 网页视频             | 核心支持                                       | 确认支持（原生 `<video>`）                                                                                                                                                                                                                                                                                                                  |
| `.flv`                      | HTTP-FLV 直播 / 点播流           | 有条件支持（常见直播）                         | **有条件支持**（宿站内置 `flv.js`，实测 CORS 源且 `d > 0` 时正常出画、无 CORS 源 `readyState=0` 失败；宿站对 `d: 0` 会立即停播，因此直连 2xx 响应顺手读开头 ≤16 KiB 解析 AMF0 `onMetaData` 点播时长，无有效时长按直播 6 小时 `21600s`；无 CORS 源不发出点播并提示，见 §4.2）                                                                |
| `.mov`                      | QuickTime（H.264）               | 有条件支持（HEVC 依赖端侧解码）                | **确认支持（H.264）**（原生 `<video>` 正常出画；HEVC/ProRes 依赖端侧解码）                                                                                                                                                                                                                                                                  |
| `.m4v`                      | MP4 衍生视频封装                 | 新增支持（补齐现正则遗漏）                     | **确认支持**（原生 `<video>` 正常出画）                                                                                                                                                                                                                                                                                                     |
| `.mpd`                      | MPEG-DASH 流                     | 不支持（宿站无 `dash.js`）                     | **已排除（不支持）**（实测走原生 `<video>` 立即 `MediaError code=4`）                                                                                                                                                                                                                                                                       |
| `.mkv`                      | Matroska 容器                    | 谨慎保留 / 有条件支持                          | **有条件支持**（Chromium 原生 `<video>` 对 H.264/VP8 正常出画，但 AC3/DTS/HEVC 易无声无画且 Safari 不支持）                                                                                                                                                                                                                                 |
| 无扩展名视频 / HLS / FLV 流 | 签名直链、网盘/Alist、CDN 端点   | 经 `HEAD` → `Range: bytes=0-0` `GET` 探测 MIME | **无扩展名 MP4 / HLS 实测确认；无扩展名 FLV 仅代码推论未实测**（MP4 原 URL 即可原生起播；HLS 须用宿站原生 `#ext=.m3u8` 触发 `hls.js` 且**要求源站 CORS**，原 URL 与 `#.m3u8` 均被 `getUrlFileType` 跳过；FLV 走 `#ext=.flv` 仅按宿站 `getUrlFileType` 推论、未真站实测，且同样**要求源站 CORS**；无 CORS 的 HLS / FLV 不发出点播，见 §4.2） |

### 2.2 音频直链

| 格式 / 后缀               | 常见场景                              | 预期定位                                                  | 状态                                                                                                                                                                |
| :------------------------ | :------------------------------------ | :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.mp3`                    | 通用有损音频                          | 核心支持                                                  | 确认支持（原生 `<audio>`）                                                                                                                                          |
| `.m4a`                    | AAC in MP4（播客、网盘、流媒体）      | 核心支持                                                  | 确认支持（原生 `<audio>`）                                                                                                                                          |
| `.flac`                   | 无损音频                              | 核心支持                                                  | 确认支持（原生 `<audio>`）                                                                                                                                          |
| `.wav`                    | 无压缩音频                            | 核心支持                                                  | 确认支持（原生 `<audio>`）                                                                                                                                          |
| `.ogg` / `.oga` / `.opus` | Vorbis / Opus（补齐 `.opus`、`.oga`） | 核心支持                                                  | **确认支持（`.opus`/`.oga` 在视频房须补 `#ext=.ogg`）**（实测两者不在宿站 `mediaTypeAudio` 名单内，直发会误入 `<video>` 弹黑框，加 `#ext=.ogg` 后稳定走 `<audio>`） |
| `.aac`                    | ADTS 音频流                           | 支持                                                      | **确认支持**（原生 `<audio>` 正常推进）                                                                                                                             |
| `.weba`                   | WebM 音频                             | 支持                                                      | **确认支持**（命中宿站 `mediaTypeAudio`，原生 `<audio>` 对有效 WebM/Opus 音频正常推进）                                                                             |
| 无扩展名音频 / 持续电台流 | 签名直链、Icecast/Shoutcast           | 经 `HEAD` → `Range` `GET` 探测 MIME；持续流按直播规则处理 | **确认支持（须用宿站原生 `#ext=.mp3` 等音频尾缀）**（实测原 URL 在视频房会误入 `<video>` 弹黑框；追加 `#ext=.mp3` 命中 `mediaTypeExtAudio` 稳定走 `<audio>`）       |

### 2.3 明确不支持（排除并直接提示）

- `.mpd`（MPEG-DASH，Entry 1 实测宿站未内置 `dash.js`，原生 `<video>` 立即报 `MediaError code=4`）、`.wma`、`.ape`、`.amr`、`.dsf`、`.dff`、`.wmv`、`.avi`、`.rmvb`、`.rm`、`.mid` / `.midi` 及对应 MIME（`application/dash+xml`、`audio/x-ms-wma`、`video/x-ms-wmv`、`video/x-msvideo`、`application/vnd.rn-realmedia` 等）明确无法在宿站播放：不发点播也不交还宿站公屏，直接给点播者提示「房间暂不支持播放该格式（XXX）」（不列 `.ts` 以免误拦 TypeScript 代码链接；普通网页链接照旧交还宿站）。

---

## 3. 标题、作者与码率解析瀑布流

命中即止，严格按顺序降级：

1. **用户输入显式附带标题（Entry 3）**
   - 保留现有 `【标题】`、`《标题》`、`分享歌单:` 识别；
   - 新增自然前后缀文本识别：用户在 `@` 与 URL 之间或 URL 之后附带的说明文字（如 `@千与千寻 https://.../index.m3u8`、`@https://.../index.m3u8 千与千寻`），剥离多余分隔符后作为最高优先级标题。
2. **媒体内嵌元数据**
   - **M3U8 文本元数据（Entry 3）**：从已拉取的播放列表文本中解析 `#EXT-X-MEDIA` 的 `NAME` 属性，或非空且非纯序号/非纯路径的 `#EXTINF:<dur>,<title>`。
     - 规整空白后超过 200 个字符（按码点计）的 `NAME` / `#EXTINF` 候选直接跳过，不当标题（防特制 m3u8 拖慢页面）。
   - **二进制容器内嵌标签（Entry 4，纯前端轻量 `Range` 读取，零新依赖）**：
     - 仅拉取必要头部字节（≤ 256 KB，必要时补读尾部 ≤ 64 KB，绝不下载整文件）；受剩余超时预算约束，失败或代理不支持时静默降级至下一层。
     - **MP3**：ID3v2（`TIT2` 标题、`TPE1` 歌手、`TALB` 专辑），缺省时查文件尾 128 字节 ID3v1。
     - **MP4 / M4A / MOV / M4V**：解析 ISO BMFF `moov → udta → meta → ilst`（`©nam` 标题、`©ART` 歌手），并读取 `mvhd` 作为时长兜底；若 `moov` 在文件尾，尝试尾部 `Range` 读取。
     - **FLAC**：解析 `METADATA_BLOCK_VORBIS_COMMENT`（`TITLE`、`ARTIST`、`ALBUM`）与 `STREAMINFO`（精确时长与采样率兜底）。
     - **OGG / OGA / OPUS**：解析首页/第二页 Vorbis/Opus Comment（`TITLE`、`ARTIST`、`ALBUM`）。
     - 内嵌封面字节提取钩子（`APIC` / `covr` / `PICTURE`，对应 MP3 / M4A / FLAC）已落地，由 Entry 7（`directMediaPreview.ts`）消费生成聊天卡片预览图（`&1` 播放报文仍恒用默认 HTTPS 封面）。
3. **HTTP 响应头与 URL 参数（Entry 3）**
   - 读取探测阶段透传出的 `Content-Disposition`：`filename*`（RFC 5987 UTF-8 解码）优先，其次 `filename`。
   - URL query 常见文件名参数：`response-content-disposition`、`filename`、`attname`、`name`、`title`（过滤无意义随机串）。
4. **智能路径提取（Entry 3，告别 `index`）**
   - 末段去扩展名后，若命中通用占位词表（大小写不敏感：`index`、`playlist`、`master`、`manifest`、`stream`、`live`、`video`、`audio`、`media`、`play`、`hls`、`vod`、`chunklist`、`prog_index`、`default`、纯清晰度如 `1080p`/`720p`/`480p`、纯数字或长十六进制随机串），向上回溯有意义的父级目录名（跳过纯日期目录与 `hls`/`vod`/`videos`/`media`/`files` 等技术段）。
5. **最终可读兜底（Entry 3）**
   - 若所有层级均无可读名称，使用友好兜底：`{主域名} · 视频直链` / `{主域名} · 音频直链` / `{主域名} · 直播流`（拿不到域名时为 `视频直链` / `音频直链` / `直播流`）。

标题与作者写进卡片 `m` 和 `&1` 前统一清洗：去掉控制符、零宽字符、双向控制符与 BOM（保留 ZWJ / ZWNJ，清洗后为空视为缺失、改用下一来源），超过 100 个字符（按码点计）时保留前 99 个再加「…」。

### 作者 / 副标题（`singer` 字段）与码率约定

- **作者/副标题**：
  - 点播且读到真实歌手/作者 → 直接使用真实作者；
  - 直播流 → 统一在副标题位标注「直播」（格式：`直播 · {主域名}`，无域名时为 `直播流`），保持标题栏干净只放流名称（维护者已确认）；
  - 点播且无作者 → 展示 `{主域名} · {简洁形态}`（如 `example.com · HLS` / `example.com · MP3`），不再统一硬编码为「直链播放」。
- **码率约定（对齐宿站现有卡片规范）**：
  - 音频：读到容器码率优先（kbps，取整后须为正且 ≤ 9999，否则视为不可信），否则默认 `320`（对齐网易云/电台）；
  - 视频：不再写 `128`，默认 `1080`（对齐现有影视/MV 卡片，不触发 `Socket/Media` `parseBitrate` 万位档位映射）。

---

## 4. 时长、代理、直播流与失败降级规则

1. **短链重定向隔离**：`resolveShortUrl` 仅对显式登记的短链域名（`b23.tv`、`163cn.tv`）执行；其余普通直链直接跳过，严禁对媒体 URL 发起全量 GET。
2. **统一超时预算与失败分流（8 秒）**：
   - 显式扩展名与无扩展名直链共享 8 秒总超时预算（`AbortController` + `<audio>`/`<video>` 超时必须清空 `src` 并调用 `load()` 释放连接）。
   - **判定顺序固定（14.2，维护者 2026-12-07 五项决策落地）**：超时 → 失效（**仅 `statusVia === "direct"` 确认的 404 / 410**）→ 没开跨域（直连被拦 + 代理 2xx）→ 读不到（`failed` / 双拒 / 经代理 404 / 超上限）→ 非法体（FLV 直连 2xx 字节解析判非 FLV）。m3u8 与 FLV 探测结果标注 `statusVia: "direct" | "proxy"`，判定层只认 direct 确认的 404 / 410 为失效；容器头读路径没有 statusVia 字段，同一规则靠 `onGone` 仅在直连确认（`transport === "direct"`）的 404 / 410 时回调实现：经代理（机房出口 IP）拿到的 404 / 410 可能是 geo-404，不判失效、不误杀可播直链（m3u8 / FLV 按读不到拦下；容器头读不回调 `onGone`、照常发出）。
   - **明确超时（>8 秒）**：弹出「直链媒体探测超时，请检查链接有效性」并中止，不发坏点播。
   - **显式扩展名非超时探测失败**（如目标站无 CORS 头导致元数据/头探测被拒，但链接本身可由宿站播放器直接起播；HLS / FLV 除外，见下文）：保留点播能力，时长按 `0`、标题按路径/用户输入兜底继续发送（除非明确拿到 HTTP 404/410 无效资源）。
   - **明确失效（404 / 410，Entry 9，维护者 2026-12-03 决定）**：带扩展名直链在探测中已拿到 404 或 410 时不发卡片和 `&1`，原文也不交还宿站（聊天里什么都不发），只提示「直链已失效（404）」/「直链已失效（410）」（带状态码是维护者定的例外，见 epic Notes）。其中二进制容器（MP3 / MP4 / M4A / MOV / M4V / FLAC / OGG / OGA / OPUS）**仅头读（首段 256 KiB Range 请求）直连拿到 404 / 410 计入失效**，续读与尾读拿到 404 / 410 不判失效、照常发出（续读/尾读可能请求跳转后的一次性签名地址）；经代理头读拿到 404 / 410 是 geo-404，不判失效、照常发出（维护者 2026-12-07 决定）；不读容器的格式（WAV / AAC / WEBA / WebM / MKV）不为查失效额外发请求。401 / 403 可能只是防盗链或签名过期，照常发出。
   - **读不到（`unreadable`，维护者 2026-12-07 决定，推翻 12-03「双读不到照发」对 HLS 的部分）**：直连与代理都读不到（双拒、直连与代理都回非 2xx 状态、列表无媒体标签、直连读取超 1 MiB 上限、FLV 直连 2xx 但响应体读不出结论——不可流式读或读流中断）或经代理拿到 404 / 410 时，不发卡片和 `&1`、原文也不交还宿站，只提示「直链读取失败，房间里播不了」（hls.js / flv.js 同样读不到，照发必是死点播）；FLV 双拒与 HLS 双读不到同一哲学。无扩展名直连的 direct 404 / 410 仍按 13.9 交还宿站不提示；无扩展名 HEAD 判型为 m3u8 / FLV 后探测 `failed` 的同样拦下。
   - **FLV 非法体（`invalid`，维护者 2026-12-07 决定）**：FLV 直连 2xx 且开头 ≤ 16 KiB 字节解析判非 FLV（`not_flv`，含流结束时不完整头的 isFinal 判定；读流失败等「读不出结论」按上文「读不到」归类，不误标非法体）时不发卡片和 `&1`、原文也不交还宿站，只提示「直链内容异常，房间里播不了」，不再按 `d: 0` 发出（宿站对 `d: 0` 会立即停播）。
   - **源站未开放跨域的 HLS / FLV（Entry 9，维护者 2026-12-03 决定）**：直连读不到、代理读得到时，判定宿站 `hls.js` / `flv.js` 播不了（§5.3.4 实测），不发卡片和 `&1`，原文也不交还宿站，只提示「源站未开放跨域，房间里播不了」；直连与代理都读不到时按上文「读不到」拦下（14.2 起）。判定细则（13.9 细化）：「直连读不到」指浏览器拦下、拿不到任何响应（没开跨域；有跳转时每一跳都要开跨域；`http://` 开头的在 https 页面里同样读不到，沿用同一句提示，维护者 2026-12-03 决定）；直连拿到了 HTTP 状态（如 401 / 403）说明跨域是开的，不算。HLS 只查插件本来就读的播放列表（主列表或它指向的子列表，任何一层直连读不到、代理读得到都算），不查分片：列表开了跨域、分片没开的仍会发出（维护者 2026-12-03 决定）。FLV 直连原地址发一次不带 `Range` 的 GET，拿到 2xx 时顺手流式读开头 ≤ 16 KiB 解析 AMF0 `onMetaData` 点播时长（无有效时长的合法 FLV 落直播 6 小时 `21600s`）并在拿完或达上限立即取消流（解不出合法 FLV 头按上文「非法体」拦下）；直连被拦时才经代理查一次（`maxBytes=1` + `Range: bytes=0-0`）。同时拿到（direct 确认的）404 / 410 时只提示失效。浏览器分不出「没开跨域」和「连不上」：点播者自己连不上、代理连得上的源，也会按这条拦下并提示同一句。被拦时每次 `@` 都提示，不做 10 秒同因去重（维护者 2026-12-03 决定，同现有探测超时提示）。
   - **无扩展名直链非超时失败或非媒体（如 HTML / 404）**：保持既有契约，原样透传放行至宿站原生输入处理，不弹窗也不抛错（命中 §2.3 明确不支持的媒体 MIME 除外，直接拦下提示）；HEAD 判型为 m3u8 / FLV 后探测读不到的按上文「读不到」拦下（14.2 起）。
3. **CORS 代理能力与无扩展名探测降级（已由 Entry 1 锁定，Entry 2 / Entry 8 已落地）**：
   - Entry 1 已实测证实阿里云 FC 双节点完全失效，且腾讯 SCF 双节点存在网关漂移与 `HEAD`/`200` 缓冲缺陷（详见 §5.3.3）；
   - 已切离阿里云 FC、按 §5.3.3 改造清单更新 `cloud/cors-anywhere/app.js` 并部署至广州与香港两节点（详见 `docs/deployment/tencent-cloud-functions.md`）；
   - 无扩展名直链优先 `HEAD`（优先读 `X-Proxy-Content-Length`），上游返回 403/404/405/429/500/502/503/501 时降级为 `Range: bytes=0-0` 的 `GET`，不拉取大响应体（429 与 500/502/503 为维护者 2026-12-07 扩充）。
   - **跟随跳转与内网拦截（Entry 8，维护者 2026-12-03 决定；已落地）**：代理对 GET / HEAD 跟随 301 / 302 / 303 / 307 / 308，最多 5 跳（未转义 UTF-8 `Location` 先由 latin1 还原；无 `Location` 的 3xx 原样返回不跟随）；第 6 次跳转、成环、`Location` 不是 http(s) 或解析不了时回 `502`，不把 `Location` 交给浏览器。POST 不跟随（照旧把 3xx 交回去）。最终那一跳照现有规则返回（`X-Proxy-Content-Length`、`maxBytes` 与 200 截断、`X-Proxy-Set-Cookie` 都按最终那一跳），并用 `X-Final-Url` 头写明最终地址（没有跳转时就是请求地址；`Access-Control-Expose-Headers` 完整列表为 `X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated, X-Final-Url`，沿用开源 cors-anywhere 的约定，插件旧代码 `getSongResourceFromIARC` 读的也是它）。跳到另一个源（协议、主机名或端口任一不同）时去掉 `cookie` 参数给的 Cookie 和 Authorization，之后各跳都不再带（跳回原来的源也不带）。从发出第一跳到响应体完成合计不超过 20 秒（B 站 412 换 UA 重放与响应体都在内），到点回 504；响应体另按每跳 20 秒无数据超时。
     - **只访问公网（堵 SSRF）**：任何方法的请求，起点和每一跳都先查地址：IP 字面量（含十进制、十六进制、IPv4 映射与 IPv4 兼容的 IPv6 等写法）直接查，域名查连接用的那次解析结果（防 DNS 重绑定；解析出多个地址时任一命中范围即整条拒掉，解析为空或检查异常亦按 fail-closed 拦截）；命中就回 403、不连接。范围是 IANA 特殊用途地址登记表（https://www.iana.org/assignments/iana-ipv4-special-registry/ 与 …/iana-ipv6-special-registry/，2026-12-03 读取）里「Globally Reachable」不是 True 的条目，另加组播、已废弃的 IPv4 兼容地址与按内嵌 IPv4 判断的 NAT64：
       - IPv4：`0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`、`127.0.0.0/8`、`169.254.0.0/16`（含腾讯云元数据 `169.254.0.23` / `metadata.tencentyun.com`）、`172.16.0.0/12`、`192.0.0.0/24`（登记为 True 的 `192.0.0.9`、`192.0.0.10` 除外）、`192.0.2.0/24`、`192.88.99.0/24`、`192.168.0.0/16`、`198.18.0.0/15`、`198.51.100.0/24`、`203.0.113.0/24`、`240.0.0.0/4`、`255.255.255.255`，以及组播 `224.0.0.0/4`。
       - IPv6：`::/128`、`::1/128`、`::/96`（已废弃的 IPv4 兼容地址，RFC 4291 §2.5.5.1，登记表里没有，另加）、`::ffff:0:0/96`、`64:ff9b:1::/48`、`100::/64`、`100:0:0:1::/64`、`2001::/23`（其中登记为 True 的子块除外）、`2001::/32`（Teredo）、`2001:2::/48`、`2001:10::/28`、`2001:db8::/32`、`2002::/16`（6to4）、`3fff::/20`、`5f00::/16`、`fc00::/7`、`fe80::/10`、组播 `ff00::/8`；NAT64 `64:ff9b::/96` 按内嵌的 IPv4 判断。
       - 部署的函数没有能放行内网的开关（环境变量或请求参数）；单测用的本地上游只能在测试代码里注入放行。
     - **前端用最终地址**：插件自己读 m3u8 时，经代理读到的列表按 `X-Final-Url` 解析相对路径；容器续读与尾读请求最终地址；b23.tv / 163cn.tv 短链经代理解析时优先取 `X-Final-Url`（最终那一跳回什么状态码都取，直接取消响应体，不再从最终页面找 `<a href>`；仅代理响应缺失合法 http(s) `X-Final-Url` 时兼容回退旧的 `<a href>` 提取）。`&1` 和卡片链接仍发用户给的原地址（2026-12-03 维护者决定：宿站每次播放自己跟随跳转，最终地址过期也不怕），所以 Entry 9 的直连跨域检查也用原地址——浏览器跟随跳转时每一跳都要开跨域，和宿站 `hls.js` / `flv.js` 加载一致。标题仍按原地址与响应头取。
     - 已先推送插件并完成广州、香港两节点代理部署（代理不加「带参数才跟随」的开关）。
4. **M3U8 探测加固**：
   - 大小写不敏感匹配 `.m3u8`；先直连，失败（含 CORS 阻断）时回退有效 CORS 代理。直连被浏览器拦下（拿不到任何响应）而代理读得到，才说明源站没开跨域，按 §4.2 不发出点播（代理读取只用来确认原因；直连拿到 HTTP 状态的不算，见 §4.2 判定细则）；
   - **直连 1 MiB 封顶（维护者 2026-12-07 决定，推翻 2026-12-03「直连不设上限」）**：直连读取播放列表与代理路径同值封顶（`M3U8_PROXY_MAX_BYTES` 复用）——读前校验 `content-length`，超限不拉正文直接取消响应体；无长度声明时流式读取读满 1 MiB 即 cancel（不再继续拉，也不经代理把超限列表再拉一遍），按读不到处理（§4.2 拦下）。代理路径只在直连失败后才走，按 1 MB 截断；直连被拦时代理读到被截断，也算代理读得到，按 §4.2 判为源站没开跨域、不发出；`getM3U8Duration`（影视逐集时长）随之在 > 1 MiB 时返回 0，正常剧集列表远小于此；
   - Master Playlist 精确解析 `#EXT-X-STREAM-INF` 紧随的下一条非注释 URI，限制最大递归深度为 3 层防循环；
   - **直播判定**：媒体播放列表缺少 `#EXT-X-ENDLIST`（且非 `#EXT-X-PLAYLIST-TYPE:VOD`）时，判定为**直播流**，不累加滑动窗口时长。
5. **点播时长取整与 `Infinity` 防护**：
   - 点播时长须有限、`> 0` 且 `≤ 86400` 秒才采用：探测时长不合格时改用合格的容器时长，两者都不合格按未知处理（`&1` 发 `d: 0`）；`<audio>`/`<video>` 返回 `Infinity` 时判定为持续流（直播流）；
   - `Socket/Media` 的 `durationToText` 对秒数取整（`Math.floor` / `Math.round`），消除浮点小数秒文本。
6. **直播流默认时长上限（维护者已定：6 小时）**：
   - 直播流（无 `#EXT-X-ENDLIST` 的 HLS 或无限音频流）不按分片累加、不发 `0`/`Infinity`，也不照搬现有 12 小时（`43200s`）电台/直播默认值；
   - 默认时长上限统一为 **6 小时（`21600s`）**（Entry 1 实测确认宿站进度条与后续点播在 6 小时下表现并记录注意事项）。

---

## 5. 默认封面设计规格与 Entry 1（Spike）摸底清单

### 5.1 自设计统一默认封面（三态）

- **三态区分**：① 直链视频、② 直链音频、③ 直播流；
- **视觉方向与定稿结果（Entry 5 已落地）**：沉稳深暖底（适配宿站深/浅主题聊天卡片及底部条缩略图）+ 极简线条光效（「第三轮 04 流光」方案，对齐 `_bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md` 纸/墨/蔷薇红体系），正方形高清位图（1024×1024 JPEG，40px–64px 小方块下轮廓清晰不糊），并配套取自封面暗部的 6 位十六进制卡片颜色（不带 `#`）；
- **已托管常量地址（`src/tools/directMediaCovers.ts`）**：视频 `https://r.iirose.com/i/26/12/3/3/4908-O6.jpg`（`140A10`）、音频 `https://r.iirose.com/i/26/12/3/3/4909-NT.jpg`（`110B18`）、直播 `https://r.iirose.com/i/26/12/3/3/4911-CG.jpg`（`17080C`），已全面替换旧收音机占位图。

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

### 5.3 Spike 实测结论（2026-11-25 完成）

> **实测环境**：单测试账号（持久化 profile `/root/.cache/iirose-verify-profile`，Chromium 155 / Playwright），无干扰 0 人视频分享房 `Forestia`（`rid: 5b7ab839ad055`，`roomattr: "200"`，`shareVideoRoom: true`），经 `messages.html` 内 `socket.send` / `socket._onmessage` 包装与 `div.msgholderBox` / `#shareMediaAvatar` DOM 实核（测试结束已用 `cut all` 清空房间播放队列）。

#### 1. 封面载体与宿站图床（聊天卡片 vs 播放报文）

**宿站源码核查（只读 `messages.html` 运行时函数）**：

- **聊天卡片（`m__4` → `Mod.demandCard(0, 1, M, W)` → `Mod.img(l)`）**：`media.cover`（`i[3]`）原样写入 `<img class="bgImg" loading="lazy" src="${l}" onerror="this.style.display='none';">`，**不拼接协议前缀**。
- **播放事件（`&1` → `shareMedia(e)`）与房间歌单（`~` → `Objs.mediaListHolder.function.get`）**：宿站**无条件拼接 `"http"` 前缀**——`shareMedia` 执行 `e[6] = "http" + e[6]`（同时驱动 `#shareMediaAvatar`、播放弹窗、首页浮层 `mediaBoxCover`），`mediaListHolder` 执行 `n = "http" + n[5]`。因此 **非 `http://` / `https://` 协议的封面（`blob:`、`data:`）在播放头像、弹窗与歌单中必然拼坏，无论 `&1` 是否做 `.substring(4)`**。

**真站实测矩阵（含整页重载 `page.reload()`）**：

| 封面载体                                                                 | 报文体积（卡 / 播）     | WS 与服务端行为                                                                | 聊天卡片 `<img>`（当次 `div.msgholderBox`）                                                                                                                                                   | 聊天卡片 `<img>`（整页重载后）                                     | `#shareMediaAvatar <img>`（当次）                                                                             | `#shareMediaAvatar <img>`（整页重载后）                                                                            |
| :----------------------------------------------------------------------- | :---------------------- | :----------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------- |
| 常规 HTTPS（`r.iirose.com/.../5918-8B.png`，`&1` 截前 4 字符）           | 122 B / 285 B           | `readyState=1`，无截断无断线                                                   | `626×626` 正常                                                                                                                                                                                | `626×626` 正常                                                     | `626×626` 正常（`https://r.iirose.com/...`）                                                                  | 未作末条单测重载（重载末条为下述 `data:` 项；按 `shareMedia` 同当次）                                              |
| `blob:`（同源 `URL.createObjectURL`，`&1` 含/不含 `sub4`）               | 141 B / 304–309 B       | `readyState=1`，服务端原样回显 60 字符                                         | 卡片原样写入 `src="blob:..."`（因 `Mod.img` 默认 `loading="lazy"` 且 `msgholderDisplay` 隐藏未触发懒加载，实测 `0×0`）；同文档独立 `Image` 可解码 `64×64`，仅限发件人当次页、**同房他人必破** | **破图**（`0×0`，触发 `onerror` → `display:none`）                 | **破图**（含 `sub4` → `http:https://iirose.com/...`；不含 `sub4` → `httpblob:https://iirose.com/...`，`0×0`） | 未作末条单测重载（`blob:` 重载即失效且协议前缀已拼坏）                                                             |
| `data:image/webp;base64` ~5 KiB（5,215–5,251 字符，`&1` 含/不含 `sub4`） | 5,331 B / 5,494–5,499 B | `readyState=1`，无断线无风控、**无截断**                                       | **`64×64` 正常显示**（`complete=true`，`srcLen=5215`）                                                                                                                                        | **`64×64` 正常显示**（`complete=true`，`srcLen=5251` 完整保留）    | **破图**（含 `sub4` → `http:image/webp;base64,...`；不含 `sub4` → `httpdata:image/webp;base64,...`，`0×0`）   | 含 `sub4` 作为末条实测**破图**（`http:image/webp;base64,...`，`srcLen=5251`，`0×0`）；不含 `sub4` 未作末条单测重载 |
| `data:image/webp;base64` ~20 KiB（22,011–22,023 字符，`&1` 不含 `sub4`） | 22,105 B / 22,272 B     | `readyState=1`，无断线无风控、**无截断**                                       | **`144×144` 正常显示**（`complete=true`，`srcLen=22011`）                                                                                                                                     | **`144×144` 正常显示**（`complete=true`，`srcLen=22023` 完整保留） | **破图**（`httpdata:image/webp;base64,...`，`srcLen=22015`，`0×0`）                                           | 未作末条单测重载（同 50 KiB `raw` 重载实测）                                                                       |
| `data:image/webp;base64` ~50 KiB（51,327–51,363 字符，`&1` 不含 `sub4`） | 51,445 B / 51,612 B     | `readyState=1`，无断线无风控、**无截断**（宿站 `SocketInit` >256 B 自动 gzip） | **`224×224` 正常显示**（`complete=true`，`srcLen=51327`）                                                                                                                                     | **`224×224` 正常显示**（`complete=true`，`srcLen=51363` 完整保留） | **破图**（`httpdata:image/webp;base64,...`，`srcLen=51331`，`0×0`）                                           | 作为末条实测**破图**（`httpdata:image/webp;base64,...`，`srcLen=51331`，`0×0`）                                    |

**宿站既有图床只读调研（未发真实上传请求）**：

- 页面已暴露聊天传图能力：`Utils.uploadImg(blob, cb)` → `POST https://f.iirose.com/lib/php/system/file_upload.php`（`FormData`：`i = uid`、`f[] = Blob`），返回后缀拼 `Constant.URL.uploadedPrefixImg`（`http://r.iirose.com/`，亦支持 `https://`）；上限 `Constant.Assets.uploadSizeLimitImg = 20,971,008`（约 20 MB），支持 `jpg/jpeg/png/gif/bmp/webp/jfif/apng/avif`；另提供 `Utils.service.uploadUrlImg`（经 `f.iirose.com/lib/php/function/loadImgEdit.php` 转存）。
- **结论与已拍板路线（2026-11-25 维护者选定路线 A）**：
  - **`blob:` 明确不可行**（跨端必破、重载必破、播放侧必破）。
  - 两条候选路线对比后，**维护者已拍板采用路线 A 并纳入本 epic（`R7` / Entry 7）**：
    1. **路线 A（已选定 · 仅卡片 ≤ 10 KiB WebP DataURL + 播放侧三态默认 HTTPS 封面）**：零上传、无宿站存储/频控/合规风险，实测聊天卡片在当次与整页重载后均正常展示，播放头像与歌单继续使用 Entry 5 的三态默认 HTTPS 封面确保永不破图；提取失败、无 CORS 或超限时卡片平滑回退默认 HTTPS 封面。
    2. **路线 B（已放弃 · 调宿站 `Utils.uploadImg` 转存 `r.iirose.com`）**：虽可令卡片与播放头像一致，但每次点播自动写宿站文件服务器存在频控与站方合规风险，决定不采用。

#### 2. 真预览图提取可行性与耗时

- **音频内嵌封面（纯前端零依赖 `Range: bytes=0-262143`，≤ 256 KB，实测 4/4 成功，解析耗时 < 0.5 ms）**：
  - **测试环境与 CORS 说明**：下表「直连耗时（SG）」采自无 CORS 限制的 Node 脚本；在真实浏览器 `https://iirose.com` 源内发起直连 `Range` 请求受源站 `Access-Control-Allow-Origin` 约束，无 CORS 源必须回退腾讯 SCF 代理（下表 `480–4,036 ms`，且依赖 Entry 2 的响应字节上限截断保护）。

| 样本类型                   | 内嵌封面    | Node 直连耗时（SG，无 CORS 约束） | 经腾讯 SCF HK | 经腾讯 SCF GZ | 备注                                                |
| :------------------------- | :---------- | :-------------------------------- | :------------ | :------------ | :-------------------------------------------------- |
| MP3（ID3v2.3 `APIC`）      | 98 KB JPEG  | 19 ms（解析 0.35 ms）             | 642 ms        | 4,036 ms      | 头部 256 KB 一次命中                                |
| M4A（ISO BMFF `covr` #1）  | 98 KB JPEG  | 19 ms（解析 0.42 ms）             | 618 ms        | 1,467 ms      | `moov` 在头一次命中；若 `moov` 在尾需补读尾部 Range |
| M4A（`id4.m4a` `covr` #2） | 196 KB JPEG | 6 ms（解析 0.02 ms）              | 545 ms        | 1,389 ms      | 同上                                                |
| FLAC（`PICTURE` 500×500）  | 98 KB JPEG  | 4 ms（解析 0.28 ms）              | 480 ms        | 1,367 ms      | 头部 256 KB 一次命中                                |

- **视频抽帧（`https://iirose.com` 真实 Chromium 源内，缩至 ≤ 320px 宽，`image/webp` q=0.75）**：

| 场景                                                                                          | 状态 | 加载 / 总耗时       | 源尺寸 → 输出      | WebP DataURL 传输大小 / 解码体积               | 限制与备注                                                         |
| :-------------------------------------------------------------------------------------------- | :--- | :------------------ | :----------------- | :--------------------------------------------- | :----------------------------------------------------------------- |
| MP4 有 CORS（`frag_bunny.mp4`，`crossOrigin="anonymous"`）                                    | 成功 | 807 ms / 820 ms     | 640×360 → 320×180  | 15,819 字符（传输 ~15.4 KiB / 解码 ~11.6 KiB） | 需源站允许 CORS                                                    |
| MP4 无 CORS（`test-videos.co.uk`，`crossOrigin="anonymous"`）                                 | 失败 | 198 ms              | —                  | —                                              | `MediaError code=4`（CORS 阻断）                                   |
| MP4 无 CORS（不设 `crossOrigin`）                                                             | 失败 | 46 ms / 47 ms       | 640×360            | —                                              | 画布污染：`SecurityError: Tainted canvases may not be exported`    |
| MP4 无 CORS 经腾讯 SCF GZ 代理 + `crossOrigin="anonymous"`                                    | 成功 | 3,050 ms / 3,058 ms | 640×360 → 320×180  | 18,323 字符（传输 ~17.9 KiB / 解码 ~13.4 KiB） | **不推荐用于大 MP4**：慢（~3s）且易触发 SCF 响应体上限             |
| WebM 有 CORS（`big-buck-bunny_trailer-short.vp8.webm`）                                       | 成功 | 350 ms / 353 ms     | 640×360 → 320×180  | 895 字符（传输 ~0.9 KiB，首帧偏暗）            | 实际使用建议 seek 至 1–2s 避开黑场首帧                             |
| HLS VOD 有 CORS（`test-streams.mux.dev/.../x36xhzz.m3u8`，借宿站 `Init.hls()` + `new Hls()`） | 成功 | 166 ms / 174 ms     | 1280×720 → 320×180 | 895 字符（传输 ~0.9 KiB，首帧偏暗）            | 复用宿站内置 `Hls` 零依赖，要求 m3u8 及 `.ts` 分片均带 CORS        |
| HLS 直播有 CORS（Mux 直播流，借宿站 `new Hls()`）                                             | 成功 | 2,688 ms / 2,699 ms | 1280×720 → 320×180 | 13,503 字符（传输 ~13.2 KiB / 解码 ~9.9 KiB）  | 直播拉首个分片约 2.7s（另一路 Akamai 测试流因上游子列表 404 失败） |

#### 3. 双 CORS 代理能力实测与 Entry 2（13.2）改造清单

- **阿里云 FC（`Environment.ts` `window.iirosemedia.cors`：`cors-anywhere-cwimzudkuk.cn-shenzhen.fcapp.run/` 与 `cn-hongkong.fcapp.run/`）**：
  - **两节点已完全失效**：raw-path、当前 `UrlExtractor.ts` 拼接的 `encodeURIComponent` 路径、`?url=`，以及 `HEAD` / `Range` / `GET` 全部返回 **`400 Bad Request`**（`{"ErrorCode":"InvalidArgument","ErrorMessage":"Subdomain 'cors-anywhere-cwimzudkuk' is invalid"}`）。仅 `OPTIONS` 由 FC 网关回 `204`，实际请求均不可用。
- **腾讯 SCF（`cloud/cors-anywhere/app.js`：`ap-guangzhou` vs `ap-hongkong`）逐项实测（Node 原始头 + Chromium `https://iirose.com` 实测）**：

| 能力项                                      | 腾讯 SCF 广州（`ap-guangzhou`）                                                    | 腾讯 SCF 香港（`ap-hongkong`）                                            | 根因与问题                                                                                                                                                                                                              |
| :------------------------------------------ | :--------------------------------------------------------------------------------- | :------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HEAD`（MP4 / CD）                          | `200`（浏览器可读 `Content-Type`），**`content-length: 0`**（真实 991,017 B 丢失） | `200`（浏览器可读 `Content-Type`），**`content-length: 0`**               | `HEAD` 属 CORS 简单方法不发预检；但 `app.js:113-123` 虽在 `res.writeHead` 提交了上游 `content-length`，**腾讯 SCF 函数 URL 网关会按空响应体把 `HEAD` 的 `Content-Length` 改写为 `0`**；另响应 `Allow-Methods` 缺 `HEAD` |
| `OPTIONS` 预检（`HEAD` / `GET+Range`）      | **`204`**（SCF 网关拦截：`ACAO: https://iirose.com`, `ACAM: *`, `ACAH: *`）        | **`405 Not Allowed`**（透传上游 nginx 返回 405）                          | **两节点控制台网关配置漂移**；`app.js` 本身未处理 `OPTIONS`，一旦走香港节点且触发非简单预检必挂                                                                                                                         |
| `Range: bytes=0-0` / `0-65535`              | **`206`**（1 B / 65,536 B），浏览器 JS **可读** `Content-Range`                    | **`206`**（1 B / 65,536 B），但浏览器 JS **`Content-Range` 为 `null`**    | 单段 `Range` 为简单头不发预检，但香港 `Expose-Headers` 仅 `X-Proxy-Set-Cookie`（广州由网关覆写为 `*`）                                                                                                                  |
| `Content-Disposition` 暴露                  | 浏览器 JS **可读**；⚠️ 上游无该头时网关会注入裸 `content-disposition: attachment`  | 浏览器 JS **`null`（被隐藏）**（原始 HTTP 头存在但未进 `Expose-Headers`） | `app.js` L118 硬编码 `Access-Control-Expose-Headers: X-Proxy-Set-Cookie`                                                                                                                                                |
| 上游无视 `Range` 回 `200 OK`（256 KB 样本） | `200`，**完整缓冲并返回全量 262,144 B**（4,001 ms）                                | `200`，**完整缓冲并返回全量 262,144 B**（1,259 ms）                       | `app.js` `Buffer.concat` 无字节上限；另测 8.9 MB MP3 经 SCF 代理直接失败（触发函数响应体上限/超时）                                                                                                                     |

- **Entry 2（13.2）改造清单（明确必须修改并双节点部署）**：
  1. **废除死域名路由**：`Environment.ts` 将 CN / Global 代理切换为有效腾讯 SCF（`ap-guangzhou` / `ap-hongkong`，带 `/proxy?url=`）；`UrlExtractor.getCorsUrl()` 统一使用该有效代理（不再拼接坏路径）。
  2. **改造 `cloud/cors-anywhere/app.js` 并部署广州 + 香港两节点**：
     - 本地短路 `OPTIONS` 预检直接返回 `204`（`Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS`、`Access-Control-Allow-Headers: *`），消除双节点网关配置漂移；
     - `Access-Control-Expose-Headers` 显式暴露 `X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated`；
     - **必须**将上游 `HEAD` 真实长度写入自定义头 `X-Proxy-Content-Length`（并纳入 `Access-Control-Expose-Headers`），由前端优先读取该头（因 SCF 函数 URL 网关会覆写 `HEAD` 的 `Content-Length` 为 `0`，不可依赖无参 `res.end()` 保留原头）；
     - 新增响应体字节上限保护（如支持 `maxBytes` 参数，且当客户端发 `Range` 而上游回 `200 OK` 时自动按上限截断并 `proxyRes.destroy()`，返回 `X-Proxy-Truncated: 1`），防止大文件打爆云函数内存/响应上限。
  3. **Entry 3 联动注意**：SCF 函数 URL 网关会在上游无 `Content-Disposition` 时注入裸 `Content-Disposition: attachment`，Entry 3 解析器必须忽略不含 `filename`/`filename*` 的值。

#### 4. 宿站播放器分发、格式边界、无扩展名与 6 小时直播时长

**宿站播放分发实核（只读 `shareMedia` / `Utils.createJsPlayer` / `Utils.getUrlFileType` / `Utils.mediaType`）**：

- `scriptLoader` 仅内置 **`hls.js`** 与 **`flv.js`**，**无 `dash.js` / `shaka`**。
- `Utils.getUrlFileType(url)` 优先识别宿站原生 **`#ext=.xxx`**（否则对 `url.split("?")[0].split("#")[0]` 取后缀，**因此 `#.m3u8` 会被剥离失效**）；命中 `"m3u8"` 调 `hls.js`，命中 `"flv"` 调 `flv.js`，其余走原生 `<video>`/`<audio>`。
- 视频分享房中 `Utils.mediaType(url)` 按 `mediaTypeExtAudio`（`/#ext=\.(mp3|wma|wav|m4a|ogg|acc|aac|ape|flac|weba)$/i`）或 `mediaTypeAudio`（不含 `.opus` / `.oga`）分流；未命中者全部落入 `<video>` 并触发影院黑屏视窗。

**真站 `&1` 播放与无扩展名实测摘要**（详见 §2 状态列）：

- **视频**：`.mp4`（640×360，300 帧）、`.webm`（640×360，92 帧）、`.m4v`（640×360，178 帧）、`.mov`（H.264，640×360，178 帧）、`.m3u8`（`hasHls=true`，1280×720，330 帧）全部确认起播；`.flv` 走 `flv.js`（`hasFlv=true`），**有 CORS 源正常出画（1920×1080，58 帧），无 CORS 源 `readyState=0` 失败**；`.mkv` 在 Chromium 对 H.264/VP8 可出画（640×360 / 1024×576），但受编码与 Safari 限制属有条件支持；`.mpd` 立即 **`MediaError code=4`** 明确排除。
- **音频**：`.aac`（`<audio>` `t=3.24→5.44`）、`.weba`（有效 WebM/Opus 音频，`<audio>` `t=1.85→3.85`）确认支持；`.opus`（1.01s）与 `.oga`（`t=3.41→5.61`）均可解码，但因不在宿站 `mediaTypeAudio` 中，视频房直发会落入 `<video>` 弹黑框，**必须追加 `#ext=.ogg`** 才准确走 `<audio>`。
- **无扩展名直链（服务端原样保留 `#...` 片段）**：
  - **无扩展名 MP3**（实测静态无后缀 MP3 `1a643e9e0743dee8732554d0e870055a`）：原 URL 误入 `<video>` 弹黑框（`isVid=true, w=0`）；`#.mp3` 虽巧合命中 `mediaTypeAudio` 末尾正则但 `getUrlFileType` 仍失效；**`#ext=.mp3`** 同时满足 `getUrlFileType="mp3"` 与 `mediaTypeIsVideo=false`，稳定走 `<audio>`（`t=2.38→4.37`）。
  - **无扩展名 MP4**（实测 SCF `/proxy?url=...%2Emp4`）：原 URL 与 `#ext=.mp4` 均在 `<video>` 正常起播（640×360，48/80 帧）。
  - **无扩展名 M3U8**（实测同源别名 `https://test-streams.mux.dev/x36xhzz/spike-noext-hls` 返回真实 `x36xhzz.m3u8`）：原 URL 与 `#.m3u8` **均绕过 `hls.js`**（`hasHls=false`，测试用 HeadlessChrome 155 仅因内置实验性原生 HLS 才侥幸播放，常规无原生 HLS 桌面浏览器必败）；仅 **`#ext=.m3u8`** 命中 `getUrlFileType="m3u8"` 并激活宿站 `hls.js`（`hasHls=true`，1280×720，331 帧）。
  - **下游交接约定（Entry 2）**：对无扩展名直链以及 `.opus`/`.oga`，预存普通 `#` 片段先剥离、用户自带的 `#ext=` 尊重原样（14.3 起，原为「原 URL 不含 `#` 才追加」），按探测到的实际类型追加宿站原生尾缀：HLS → `#ext=.m3u8`（实测确认，**要求源站 CORS**），FLV → `#ext=.flv`（仅按 `getUrlFileType` 推论、未真站实测，且同样**要求源站 CORS**），音频（含 `.opus`/`.oga`，无后缀经 MIME 推断出 opus 的同样补 `.ogg`）→ `#ext=.mp3` / `#ext=.ogg`（不再使用原先猜测的 `#.mp3` / `#.m3u8`）。

**6 小时（`21600s`）直播流时长实测与注意事项**：

- **表现**：服务端原样接受 `d: 21600`（无截断），客户端进度栏正常显示 `0:04/6:00:00` → `7:07/6:00:00`（`Utils.timeFormater(21600) === "6:00:00"`），进度条正常递增。
- **队列阻塞实证**：直播流播放期间紧接点播 10s 普通 MP4（`SPIKE-FOLLOWUP-AFTER-6H`），**后续点播不会抢占，而是被服务端排入房间歌单队尾**（`socket.send("%")` 查得 `~10>SPIKE-FOLLOWUP-AFTER-6H...`，前台持续停留在 6 小时直播流超 7 分钟未切走）。
- **解除方式**：点播者在公屏发宿站原生 `cut` / `cut all` 后服务端立即广播 `","` 切除直播流并释放队列；非点播者需 3 人投票切歌。
- **交接与锁定决策（2026-11-25）**：6 小时（`21600s`）与 12 小时在宿站服务端排队机制上一致（占房上限减半）；维护者确认维持 **6 小时上限**，由 Entry 3 在副标题明确标注「直播 · {主域名}」提醒房友按需 `cut`。

#### 5. 下游交接边界总览（含 2026-11-25 路线 A 重切）

- **Entry 2（13.2，已完成）**：已切离阿里云 FC，修复并双节点部署 `cloud/cors-anywhere/app.js`（`OPTIONS` 短路、透出 `X-Proxy-Content-Length`、`Expose-Headers` 补齐、200 全量缓冲上限保护）；已更新 `UrlExtractor` 扩展名正则（新增 `.m4v`/`.opus`/`.oga`，后续并按 §2.3 拦截全部不支持的媒体扩展名与 MIME），实现无扩展名探测及 `#ext=.xxx` 尾缀补齐（含对 `.opus`/`.oga` 发 `&1` 时追加 `#ext=.ogg`）。
- **Entry 3（13.3，已完成）**：`Content-Disposition` 文本元数据解析已忽略 SCF 函数 URL 网关注入的裸 `attachment`（无 `filename`/`filename*`）；直播流副标题统一标注「直播 · {主域名}」。
- **Entry 4（13.4，已完成）**：二进制容器头部 `Range`（≤ 256 KB）解析已落地，并向 Entry 7 暴露 MP3（`APIC`）/ M4A（`covr`）/ FLAC（`PICTURE`）内嵌封面字节钩子。
- **Entry 5（13.5，已完成）**：自设计「流光」三态默认 1024×1024 JPEG 封面与配套深色卡片颜色已落地（用于播放头像、房间歌单、以及 Entry 7 提取失败/不支持时的聊天卡片兜底）。
- **Entry 7（13.7，已完成 · 路线 A 聊天卡片真预览图提取规格；2026-12-03 细化）**：
  - **双封面分流**：`MediaData` 或发包层支持「聊天卡片封面 `cardCover`」与「播放报文/歌单封面 `cover`（恒为 Entry 5 三态默认 HTTPS 封面）」分离，严禁把 `data:`/`blob:` 传入 `&1`。
  - **支持范围**：音频内嵌封面（MP3 `APIC` / M4A `covr` / FLAC `PICTURE`，复用 Entry 4 钩子；封面在 Entry 4 本来就会读的范围内就用——文件头 256 KiB，加上 M4A `moov` 跨界续读或尾读那最多 64 KiB；**不为封面多发请求**：`containerMetadata.ts` 仅在缺标题或歌手时才补读超大 `moov` 尾段，缺封面不会单独触发补读；范围外的封面回退默认封面）；视频抽帧（有 CORS 头的 MP4 / WebM / M4V / MOV / MKV 与 HLS VOD、直播：前五种由浏览器 `<video>` 直接解码，MKV 解不了就回退，HLS 复用宿站 `Hls`；加载后画面宽高为 0（只有音轨，如 HLS 电台流——探测把 HLS 一律记为视频）也回退；FLV 不抽帧；**无 CORS 视频一律跳过不走代理抽帧**）。
  - **跨域判定**：以带 `crossOrigin="anonymous"` 加载视频并能从画布导出画面为准；加载被拦（`MediaError`）或画布被污染（`SecurityError`）都回退默认封面。HLS 先经 Entry 9：直连读不到、代理读得到的不发出；直连与代理都读不到的照发（§4.2），抽帧加载失败即回退；列表可读而分片不开跨域时同样回退。
  - **裁切与压缩达标 ≤ 10 KiB DataURL 传输长度（`dataUrl.length <= 10240`）**：宿站聊天卡片的封面位是 121×121 的正方形（`.systemCardMediaShareImg`；`.bgImg` 为 `object-fit: cover` 居中裁切，靠文字一侧半幅淡出），所以先**居中裁成正方形**，保持比例只会把字节花在被裁掉的部分；从 **240px**（封面位的两倍，高清屏清楚）起压 WebP，按质量 / 尺寸阶梯降档（如 240px q=0.72 → q=0.55 → 200px q=0.50 → 160px q=0.50 → 128px q=0.45 → 96px q=0.45；实测 320×180 q=0.75 是 13–15 KiB，可作参考）直至 `<= 10240` 字符——起点 240px（画面短边不足 240px 时不放大，从短边开始）、最后一档 96px，中间档位由实现定；降到最后一档仍超限或编码失败则回退默认 HTTPS 封面。只用 WebP：Safari 内核浏览器（含 iPhone / iPad）的画布导不出 WebP、只给 PNG（MDN browser-compat-data：`toDataURL` / `toBlob` 的 `image/webp` 在 Safari 与 iOS Safari 均不支持）。开始提取前先检测一次（导出一张极小的画布，看结果是不是 `data:image/webp`），不能导出就不提取、`&1` 不等，卡片用默认封面，不改压 JPEG；提取中导出结果不是 `data:image/webp` 也视同编码失败。
  - **非黑帧与短超时保护**：点播视频按 `d = probeDuration || videoDuration`（探测或容器可信时长优先，缺省回退元素自身 `video.duration`）计算 seek 目标：`d <= 0.2` 取 `d / 2`，否则取 `min(2, d * 0.1)` 秒（若计算结果 `>= video.duration` 则按 `video.duration` 用同一公式重算），避开 0 秒黑场；直播或无有效有限时长取首个可用解码帧（`loadeddata`）；抽帧/压缩总预算独立封顶 **≤ 3 秒**（且不超过整体 8 秒剩余预算），超时立即清理临时 `<video>`/`Hls` 实例并静默回退默认 HTTPS 封面，绝不阻塞点播。
  - **发送时序**：卡片照旧和 `&1` 一起发（卡片在前），等预览图做好或到上述上限再发，不先发 `&1` 起播后补卡片；「静默（不发卡片）」档没有卡片，不解码封面也不抽帧，`&1` 不等待；点播者的浏览器导不出 WebP 时同样处理（卡片用默认封面）。「发卡片」「批量总结」档的单条 `@` 点播都发卡片，照常提取；提取要放在单曲放行窗口外，等预览图的那几秒里并行的「批量总结」批次仍不逐条发卡片。
