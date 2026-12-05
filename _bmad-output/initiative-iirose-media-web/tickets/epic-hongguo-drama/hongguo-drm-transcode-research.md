# 红果 DRM 解密与转码路线研究（仅研究）

日期：2026-12-05。范围：只回答「解密/转码让房间可播」是否可行、代价与边界，不实现。

## 1. 密钥来源与验证

- 播放模型里每个表示带 `encrypt_info`：`kid=6ad2e41ef8818bb62790cbec0002ebeb`、`encryption_method=cenc-aes-ctr`、`spade_a=nLwS816KF8Jsjxf0R486wHS5DfdEjjnGaL0WxFu9JfKlu+1nZw==`（第 1 集，360p/1080p 同一密钥）。
- openhongguo 的 `internal/drm/spade.go`（`Derive`）把 `spade_a` 解包成 16 字节密钥：
  实测第 1 集 → `195c21c7dd8de75cb71be08dfa4ae6f3`（version 1）。
- **验证成立**：`ffmpeg -decryption_key 195c… -i <360p URL> -t 4 -c copy dec.mp4` 成功，抽帧正常；不加 key 时 `hevc: Invalid NAL unit size`、抽帧失败。

## 2. 内容形态

- `codec=bytevc1`（HEVC），`protected=true`；mp4 里 CENC（`sinf`/`tenc`/`senc`）。
- 解出的明文仍是 **HEVC**；宿站网页播放器能否解 HEVC 取决于客户端与系统（Safari 可以；Chrome/Edge 只在有硬件/系统支持时；Linux Chrome、Firefox 多数不行）。要覆盖所有房间成员，还需 **HEVC→H.264 转码**。

## 3. 转码代价（本机 8 核实测）

- 命令：`ffmpeg -decryption_key K -i <360p> -t 10 -c:v libx264 -preset veryfast -crf 23 -c:a aac -movflags +faststart tr.mp4`
- 10 秒片段耗时 **5.9s**（≈0.26× 实时，含下载），产物 1.37 MB。
- 一部 88 秒 360p 单集约 50s CPU、约 12 MB；785 集整剧要数小时 CPU 与数十 GB 产物（按需转码可避免全量，但每次点播仍要等转码与上传）。

## 4. 落地组件与代价

- 解密+转码必须在**服务端**：宿站播放器没有输入密钥的位置，`blob:` 地址只对点播者本机有效，房间其他成员拿不到。
- 需要的组件：任务队列 + ffmpeg 转码 + 对象存储/CDN（腾讯 COS 或同等）+ 签名/防盗链；按量计费（存储 + 下行流量），热门房间流量成本不可控。
- 与约束冲突：epic C2「不自建服务端」、Boundaries「不自建转码或爬虫服务」；同时把解密后的完整剧集公开托管，涉及版权/ToS 风险，超出「个人学习研究」的合理范围。

## 5. 结论

- **技术可行性：成立**（密钥可解、ffmpeg 可解可转、抽样剧集同密钥）。
- **产品可行性：不成立**（与 C2/边界冲突；需要长期服务端与流量成本；公开重托管版权内容风险高）。
- 若维护者仍要推进：需要单开 epic，明确服务端预算、版权边界与失败兜底；否则建议按「搜索 + 元数据」降级（点播对加密内容只提示不可播）。

## 复现命令（本机）

```
# 取密钥
cd /tmp/ohg-spike/repo && PATH=/usr/local/go/bin:$PATH go run ./cmd/drderive "nLwS816KF8Jsjxf0R486wHS5DfdEjjnGaL0WxFu9JfKlu+1nZw=="
# 解密+抽帧（示例集 360p，URL 在 /tmp/verify-hongguo/u360.txt）
ffmpeg -y -decryption_key 195c21c7dd8de75cb71be08dfa4ae6f3 -i "$(cat /tmp/verify-hongguo/u360.txt)" -t 4 -c copy /tmp/verify-hongguo/dec.mp4
ffmpeg -y -i /tmp/verify-hongguo/dec.mp4 -frames:v 1 /tmp/verify-hongguo/dec.png
# 转码测速
ffmpeg -y -decryption_key 195c21c7dd8de75cb71be08dfa4ae6f3 -i "$(cat /tmp/verify-hongguo/u360.txt)" -t 10 -c:v libx264 -preset veryfast -crf 23 -c:a aac -movflags +faststart /tmp/verify-hongguo/tr.mp4
```

## 6. 「有没有无加密的来源」抽样（2026-12-05 追加）

### 6.1 App 多剧抽样

- 用 10 个关键词（全球死考/末世/霸总/重生/悬疑/穿越/复仇/战神/恋爱/萌宝）各取前 3 部，共 **23 部**（搜索里混入的话题标签会返回 101000，已跳过）。
- 每部取第 1 集播放模型：**23/23 全部 `codec=bytevc1`、`protected=true`**（`payType` 均为 0 的免费剧也一样）。
- 同一集 5 个清晰度共用同一 `spade_a`/`kid`；响应里没有 `hls`/`dash`/`m3u8` 字段（只有 mp4）。

### 6.2 Web 侧（hongguoduanju.com）现状

| 接口 | 结果 |
| --- | --- |
| `POST /api/video/protected/fallback-play-info?aid=8662` | `{"error":"public_fallback_unavailable"}`（2026-12-01 还能用，现已关闭） |
| `POST /api/video/protected/play-info?aid=8662` | `{"error":"protected_playback_unavailable"}` |
| `/api/video/play-info`、`/api/video/fallback-play-info`、`/api/video/v2/play-info` | 404 |
| 首页 JS bundle | 只剩 `/api/search/result`、`/api/search/suggestion`，播放相关接口不在主包里 |

### 6.3 App 老接口

- `POST /novel/player/video_model/v1/`（`PlaybackBody`：`video_id` + `biz_param`）用正常签名请求 → **200 但空体**，等同不可用；只有 v5 的 `multi_video_model/player/v1` 有数据，且仍全加密。

### 6.4 结论

- **没有找到任何无加密来源**：App 现行接口对所有抽样剧集统一 CENC；Web 取链接口已被关闭；老接口空体。
- 「像 B 站那样换接口」这条路在红果上不成立；要房间可播只剩「解密 + 转码 + 托管」服务端路线（见 §3–§5 的代价与冲突）。

## 7. 第三方视频源（采集站）实测（2026-12-05 追加）

### 7.1 结论先说

- 插件现有的「多源剧集」采集站里，**U库资源网已经收录红果短剧**，而且是**无加密的 HLS（H.264/AAC）**，可以直接给房间播，不需要服务端、不需要解密。
- 实测条目：`全球死考：刚下刑场你让我去考试第五季`（vod_id 75549）、`全球死考：罪名不朽第一季`（75383）。
- `play_url` 是该季的一整条 **m3u8**（master → `/20261111/KZ0AIzAg/2000kb/hls/index.m3u8`，332 KB，数百个 `.ts` 分段），**playlist 里没有 `EXT-X-KEY`**；首个分段 ffprobe 为 `h264 1280x720 + aac`。
- 该 m3u8 的 CDN 对非中国 IP 返回 403（`The region has been denied`）；经插件自己的广州 CORS 代理取 m3u8 与分段均 200。

### 7.2 目前的限制

- 采集站把「两路来源」放在 `vod_play_url` 里（`ukyun` 分享页 + `ukm3u8` 直链），所以插件把它当成 2 集，选集面板里会出现「720P 分享页 / 720P m3u8」两项，而不是按集拆分。
- 覆盖不完整：U库有第五季与「罪名不朽」，第一季没搜到；非凡（ffzy）搜索 0 条；最大资源（zuidazy）的 `wd` 参数被忽略（返回全站列表），不适合按标题找。
- 这些采集站是第三方聚合（盗版/转载性质），不是官方来源；使用它不属于「绕过 DRM」，但存在版权/ToS 风险，且链接会随采集站变动失效。

### 7.3 对 epic 的意义

- 如果维护者接受第三方采集源：**不需要新代码**，现有「多源剧集」来源就能搜到并播放这些红果剧；红果来源可以继续只做搜索/元数据，点播时可提示「去多源剧集找同名剧」。
- 如果要「红果内一键播」：在 `HongguoPlatform` 取链失败（`protected`）时，用标题去多源采集站查同名条目并取 m3u8，作为回退；这仍是第三方内容，需要维护者明确接受。
