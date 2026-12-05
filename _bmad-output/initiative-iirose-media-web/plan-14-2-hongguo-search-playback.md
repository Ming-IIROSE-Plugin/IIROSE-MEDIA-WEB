---
title: "红果短剧：搜索与单集点播闭环（曳光弹）"
type: feature
ticket: "2"
created: "2026-12-05"
status: built
baseline_revision: "d88993e"
route: full
route_source: auto
risk: high
review: ""
review_source: ""
lenses_ran: []
review_loop_iteration: 0
context:
  - AGENTS.md
  - _bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/hongguo-api-probe.md
---

<frozen-after-approval>

## Intent

**Problem:** 视频模式目前只有 B 站与资源站；红果短剧的搜索、分集与播放直链要走 App 接口并带签名。14.5 已产出浏览器可用的签名器，但还没有任何一条从「搜到」到「房间起播」的闭环。

**Approach:** 新增红果来源与平台：首次用匿名设备注册并持久化档案；搜索走签名 GET，结果按视频卡展示剧名/封面/总集数/单集时长；点击剧集时取分集列表与播放直链，经 `guardedRequest` 发点播报文；失败统一提示且不误发。

## Boundaries & Constraints

**Always:** 一律走 `src/hongguo/sign` 的签名器（query 原样发送）；设备档案只经 `localStore`；出网复用 `SendFetch.cors`；点播入口走 `guardedRequest`、失败走 `reportFailure`；新增来源只加一行描述，不改既有来源语义。

**Never:** 不做登录/会员（R4/R5 另票）；不做剧集内页多选（14.3）；不新增依赖；不写第二套签名逻辑；不发送宿站播放器不可播的格式。

## I/O & Edge-Case Matrix

| Scenario   | Input / State         | Expected Output / Behavior   | Error Handling         |
| ---------- | --------------------- | ---------------------------- | ---------------------- |
| 首次搜索   | 无设备档案            | 注册匿名设备并持久化，再搜索 | 注册失败提示且不发报文 |
| 搜索命中   | 关键词                | 卡片：剧名/封面/总集数/时长  | 空结果提示             |
| 点播免费集 | 选中一集              | 取直链→发卡片+报文，房间起播 | 取链失败提示且不发     |
| 直链不可播 | 非 HLS/MP4            | 不发送                       | 明确提示               |
| 设备被拒   | 注册/接口返回设备拒绝 | 重置设备后重试一次           | 仍失败则提示           |

</frozen-after-approval>

## Code Map

- `/tmp/ohg-spike/repo/internal/protocol/register.go`（218 行）— 匿名注册请求体/头/解析；`sdk/client.go` 的 ensureGuest 是调用顺序；`sdk/catalog.go`/`series.go`/`media.go` 是 search/episodes/playback 的请求参数构造。
- `src/hongguo/sign/` — 已移植的签名器，`signHeaders()` 与播放两个入口。
- `src/Api/index.ts` — `SendFetch.cors`（CN/Global 代理）与现有请求封装习惯。
- `src/storage/localStore.ts` — `readString/writeString/readJson/writeJson/removeKey`。
- `src/platforms/Platform.ts`、`src/platforms/AllVideosPlatform.ts` — 平台类与「取直链→`Announce.runSingleAnnounce`→`Media`/`Socket` 发卡片和报文」的现成模式。
- `src/page/platformSearchSources.ts`、`src/page/mainAppCategories.ts` — 来源/范围描述与视图映射（新增红果只加一行）。
- `src/types/platforms.d.ts` — `PlatformData`（title/coverImg/author/websiteUrl/duration/trackCount/playList）。
- `src/playback/RequestGuard.ts`、`src/tools/reportFailure.ts` — 点播守卫与失败提示。
- `src/page/MainAppContainerServices/AllVideoService.ts` — 搜索服务与 `pagedLoader` 用法。

## Tasks & Acceptance

**Execution:**

- [x] `src/hongguo/device.ts` -- 移植 `register.go`（请求体/头/解析）与保证设备的流程（注册→保存→拒绝时重置一次） -- 设备是搜索与播放的前提。
- [x] `src/hongguo/api.ts` -- 搜索、分集列表、播放直链（GET/POST，使用签名器与设备档案，经 `SendFetch.cors`） -- 协议层。
- [x] `src/platforms/HongguoPlatform.ts` -- `search`/`resolve`/`VOD`：搜索映射 `PlatformData`，取直链后按 AllVideos 模式发卡片与报文 -- 平台层。
- [x] `src/page/MainAppContainerServices/HongguoService.ts` -- 搜索分页与 `pagedLoader` 接入 -- 服务层。
- [x] `src/page/platformSearchSources.ts` -- 视频模式新增红果来源与搜索范围一行 -- 入口。
- [x] `src/hongguo/device.test.ts` `src/hongguo/api.test.ts` -- 注册体与请求参数的冻结向量/单元测试（不访问网络） -- 回归。

**Acceptance Criteria:**

- Given 视频模式且无设备档案, when 搜索「全球死考」, then 完成注册并出现红果卡片（剧名、封面、总集数、单集时长）。
- Given 命中一部剧, when 点击单集, then 经 `guardedRequest` 发出卡片与报文且房间起播；取链失败时出现提示且无报文。
- Given 未登录, when 搜索与免费集点播, then 正常可用（不出现登录要求）。
- Given 仓库, when `npm test` 与 `npm run build`, then 全绿、单文件 UMD。

## Implementation Notes

### 注册字段来源

- 请求体：`register.go` 的 `RegisterIdentity` + `registerHeader` + `bootstrapHeaderOrder`。键序固定（`display_name / update_version_code / … / install_id`），`oaid` 是 Go map（按字母序），`time` 取 `created_at - 200ms`；数值原样保留（`aid=8662`、`version_code=73932`、`app_version=7.3.9.32`、`os_api=34`）。
- 机型：`model.DefaultDevice`（Xiaomi 14 / `23127PN0CC` / Android 14 / 小米渠道 `xiaomi_8662_64`）。
- 信封：`tt_encrypt.go` 的 `TTEncrypt`（`74 63 05 10 00 00` + 32 字节前缀 + AES-128-CBC），密钥由固定前缀与常量的两级 SHA-512 派生。SHA-512 用本仓自写的同步实现（`src/hongguo/sha512.ts`），AES 复用签名器的 `aes128CbcEncrypt`，gzip 用 `CompressionStream`。
- 冻结向量：在 spike 仓库里用 `internal/protocol` 的包内测试（临时 `zz_dump_test.go`）解出 Go 的明文、gzip 与信封，固定身份 + `2026-12-04T16:00:00Z`，产出 `src/hongguo/testdata/register.json`（明文逐字节、信封逐字节、`X-SS-STUB`）。TS 的 gzip 产物与 Go 不同（ModTime/OS 字段），测试按「解压回同一段明文」校验。

### 真实接口差异（对照 probe §3）

- 搜索：`video_data[].duration` 是**整部剧的总时长**（`37173` 秒 / 785 集 ≈ 47s），不是单集时长；卡片按 `episode_cnt` 折算成单集时长。
- 剧集详情：`video_list[].title` 是整部剧简介的复制（每集相同），按参考实现的口径替换成「第N集」；`vid_index` 从 0 起时补 1。
- 取链：V5 响应是 `data[<vid>]` 而不是 `data["1004"]`（批量接口按 `mixed_video_id_map` 分组时才是后者），解析对两种形状都兼容。
- **V5 body 用明文 JSON**：服务端同时接受 gzip 与明文（实测同一签名器、同一设备，明文 200 且 `code:0`），明文让请求体保持文本、旧代理即可转发。
- 注册响应：`device_id` 可能是数字也可能是字符串；`device_id_str` / `install_id_str` 优先。

### 运输层：二进制请求体

- 代理 `cloud/cors-anywhere/app.js` 的 POST 读 body 用 `chunk.toString()`，二进制信封经它会被改写，服务端只回 `{"device_id":0,"install_id":0}`（已复现）。
- 新增**可选**参数 `bodyEncoding=base64`：请求体按 base64 文本收下、解码成二进制交给上游；该参数不并入上游 query，未带参数的请求行为不变（`src/Api/corsAnywhereProxy.test.ts` 覆盖）。
- 注册请求带 `bodyEncoding=base64`；播放取链不带（明文 body）。
- **部署前状态**：现在的线上 Cors-Anywhere 是旧版，首次注册会按「设备被拒」失败一次（客户端会重置并重试一次，仍失败则提示）；部署新版后即可。`python3 scripts/deploy_function_package.py --name Cors-Anywhere --region ap-guangzhou`（香港各一次）。

### 可播性判定（`pickPlayableStream`）

- 只要表示里出现 `encrypt_info` / `gear_des_key` / `spade_a` / `kid` / `encryption_method` 就当受保护，直接拒播；编码不在 `h264/avc/mp4/未知` 也拒。非 http(s) 的编码地址同样拒。
- 实测：抓出的 mp4 头是 `ftyp isom` + `encv` + `sinf` + `hvc1`，`video_meta.codec_type` 为 `bytevc1/bytevc2`；抽样的四个剧（含「全球死考」全 5 季）V5 的每一条表示都带 `encrypt_info`。因此**免费集也没有可直接播放的地址**——宿站起播这一步在当前内容下不可达（见下）。

### 真站验证（2026-12-05）

用仓库同源代码（`src/hongguo/*` + `src/Api`）在 Node 里跑（只把 `localStorage` 与代理地址换成垫片）：

| 步骤 | 代理 | 结果 |
| --- | --- | --- |
| 注册 | 本仓库新版代理（本机 9000） | 成功：`device_id=2477617422551324` / `install_id=…` / `ttreq` cookie |
| 注册 | 线上旧版代理 | `device_id=0`（复现上游拒绝 → 插件提示「设备注册被拒」） |
| 搜索「全球死考」 | 线上 / 本机 | `code:0`，5 条，`has_more:true`、`next_offset:6`，首条 785 集、折算 47s |
| 详情 | 线上 / 本机 | 785 集，`pay_type:0`，`ep1` 88s |
| V5 取链 | 线上 / 本机 | `duration 88`、5 条表示（360p…1080p）、全部 `protected` |
| 可播判定 | — | 抛「加密格式（DRM / CENC）」→ 不发送 |

### 未达成 / 风险

- **验收 #2（房间起播）未达成**：红果下发的直链全部是 CENC 加密的 HEVC，宿站播放器不可播；插件按「不发送不可播格式」的约束拒绝并提示。要起播必须先拿到明文 mp4（服务端接口或转码），不是插件能解决的。
- **首次注册依赖代理重部署**：旧代理会改写二进制 body，只有部署新版后才能注册；搜索与取链不受影响（若已有设备档案）。
- 未做剧集内页（14.3）：点一张卡直接弹选集面板，不是内页列表。
- 多集点播的时长用第一集/所选集接口值，不逐个探流；批次窗口与多源剧集一致。


## Design Notes

注册与播放都按 openhongguo 的参数顺序构造（字段顺序影响签名）；设备档案存 `imwHongguoDevice`；`HongguoPlatform.VOD` 复用 AllVideos 的发送路径但直链由红果接口给出；时长优先用接口返回，缺失时再探测。

## Verification

**Commands:**

- `npx vitest run src/hongguo` -- 实际：3 个文件 / 49 用例全绿（注册体冻结向量、请求顺序、解析、出网形状、设备重置）。
- `npx vitest run src/platforms/HongguoPlatform.test.ts src/page/MainAppContainerServices/HongguoService.test.ts` -- 实际：13 用例全绿（映射、选集、可播性、分页）。
- `npx vitest run src/Api/corsAnywhereProxy.test.ts` -- 实际：117 用例全绿（含新增的 `bodyEncoding=base64` 三条）。
- `npm test` -- 实际：107 文件 / 1986 用例全绿。
- `npm run build` -- 实际：`dist/bundle.js` 573.42 kB（gzip 180.36 kB），单文件 UMD。

**Manual checks (if no CLI):**

- 真站搜「全球死考」→ 点击一集：搜索与选集可用；点播会被拒（DRM，见 Implementation Notes），断网或改坏直链时提示且无报文。
- 首次注册要新版 Cors-Anywhere：`python3 scripts/deploy_function_package.py --name Cors-Anywhere --region ap-guangzhou`（香港再跑一次）。
