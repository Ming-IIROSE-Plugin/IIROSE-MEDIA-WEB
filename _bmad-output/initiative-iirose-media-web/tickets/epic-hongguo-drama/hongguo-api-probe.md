# 红果短剧接口与播放直链摸底（APP 端）

- 日期：2026-12-01
- 版本：`com.phoenix.read` 7.4.7.32（versionCode 74732），minSdk 21 / targetSdk 35，仅 arm64-v8a
- 环境：本机 Debian 13 + Android 12（API 31）`google_apis` x86_64 模拟器（自带 `libndk_translation`，可跑 arm64 应用）+ mitmproxy 12 + frida 17.30
- 原始抓包：`/root/flows/*.json`（未入库）；素材目录 `materials/hongguo-drama/`（已 gitignore）

## 1. 结论摘要

| 问题       | 结论                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 能否搜索   | 能。`GET /reading/bookapi/search/tab/v`，`query` + `offset/count` + `tab_type=11`，返回剧名、封面、时长、`series_id`、`episode_cnt`                          |
| 能否拿剧集 | 能。`POST /novel/player/video_detail/v1/` 返回整部剧的 `video_list[]`（每集 `vid`/`title`/`duration`/`cover`）与 `series_title`/`series_cover`/`episode_cnt` |
| 能否拿直链 | 能。`POST /novel/player/multi_video_model/player/v1`（批量）与 `/novel/player/video_model/v1/`（单集）返回签名 MP4 地址                                      |
| 直链形态   | `video/mp4`（TOS 签名 URL），`url_expire` ≈ 请求后 **6 小时**                                                                                                |
| 直链绑定   | 不带 Cookie / Referer / UA 也能 `206` + Range（同一出口 IP 实测）                                                                                            |
| 是否需登录 | 搜索与免费集**不需要**；付费/会员判定字段来自 `pay_detail` 与 `vip/info`                                                                                     |
| 宿站可播   | 形态与宿站已支持的 MP4 直链一致，**真站 `@` 点播待补测**（见 §7）                                                                                            |
| 最大风险   | 请求签名（X-Bogus/ttnet）在 native 层生成，未逆向；插件端无法独立发请求                                                                                      |

## 2. 复现方法（本机可重跑）

1. 安装 Android 12 `google_apis` x86_64 模拟器（`sdkmanager "system-images;android-31;google_apis;x86_64"`），以 `-writable-system` 启动；该镜像自带 `libndk_translation`，`ro.dalvik.vm.native.bridge=libndk_translation.so`，arm64 APK 可直接安装运行。
2. mitmproxy 12 监听 `8080`，把 CA 写入 `/system/etc/security/cacerts/<hash>.0`（`adb root; adb remount` 后 push，重启生效），模拟器代理指向 `10.0.2.2:8080`。
3. **证书固定**：红果用 ttnet（`libsscronet.so` + 自带 BoringSSL）做固定，仅装系统证书会 `tls alert certificate unknown`。必须用 frida **spawn 时**注入 HTTP Toolkit 的 `android-certificate-unpinning.js`（attach 太晚无效）：
   `frida -U -f com.phoenix.read -t 60000 -l config.js -l android-certificate-unpinning.js`
4. 中文输入：安装 ADBKeyboard（`ime enable com.android.adbkeyboard/.AdbIME`），`am broadcast -a ADB_INPUT_B64 --es msg <base64>`。
5. 抓包落盘：mitmproxy addon 把命中 `fqnovel|snssdk|zijieapi` 的请求/响应写成 JSON。

## 3. 接口表

| 用途         | 方法 | 路径                                        | 关键参数                                                                       | 关键返回                                                                                                                                                     |
| ------------ | ---- | ------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 搜索         | GET  | `/reading/bookapi/search/tab/v`             | `query`、`offset`、`count`、`tab_type=11`、`search_id`，另约 80 个设备公共参数 | `search_tabs[].data[].video_data[]`：`vid`、`series_id`、`title`、`cover`、`duration`、`episode`                                                             |
| 剧集详情     | POST | `/novel/player/video_detail/v1/`            | `biz_param`（`detail_page_version` 等）+ `mixed_video_id_map`/单 id            | `video_data`：`series_title`、`series_cover`、`episode_cnt`、`duration`、`pay_info.pay_type`、`video_list[]`（`vid`/`title`/`duration`/`cover`/`series_id`） |
| 单集播放地址 | POST | `/novel/player/video_model/v1/`             | `biz_param` + `video_id`                                                       | `data.video_model`（JSON 字符串）：`video_list[].main_url`、`backup_url`、`video_duration`、`url_expire`                                                     |
| 批量播放地址 | POST | `/novel/player/multi_video_model/player/v1` | `mixed_video_id_map: {"1004":[vid,...]}`                                       | 以 `vid` 为键，每个含 `expire_time` 与 `video_model`                                                                                                         |
| 付费状态     | POST | `/reading/bookapi/user/pay_detail/v`        | `{"book_id_list":[series_id]}`                                                 | `pay_detail[]`：`paid`、`need_pay`、`price_info`                                                                                                             |
| 账号信息     | GET  | `/api/novel/account/v1/info/`               | —                                                                              | 未抓（需登录）                                                                                                                                               |
| 会员信息     | GET  | `/api/novel/account/v1/vip/info/`           | —                                                                              | 未抓（需登录）                                                                                                                                               |

公共参数（搜索示例，共 87 个）：`aid=8662`、`device_id`、`iid`、`cdid`、`version_code=74732`、`channel`、`device_platform=android`、`os_version`、`host_abi`、`dragon_device_type`、`_rticket`、`passback`、`search_id` 等。

## 4. 直链边界（实测）

请求（`curl`，无 Cookie、无 Referer、仅 `Range`）：

```
GET <main_url>   Range: bytes=0-511
HTTP/2 206
content-type: video/mp4
accept-ranges: bytes
x-oss-cdn-auth: success
```

- 域名：`v3-reading-video.qznovelvod.com`（TOS/CDN 签名）
- 有效期：`url_expire`/`expire_time` ≈ 请求时间 + 21600s（6 小时）
- 单集时长：`video_duration`（秒，浮点），示例 35.2s / 94s / 102.9s
- 无 `EXT-X-KEY`，不是 HLS 加密流
- **未验证**：换公网 IP 是否仍可播（本次 curl 与模拟器共用出口 IP）

## 5. 登录与会员

- 未登录：搜索、免费集详情、免费集直链全部可用（本次全程未登录）。
- `pay_detail` 返回 `paid` / `need_pay` / `price_info`；示例未付费剧集 `paid=false, need_pay=0`。
- 会员字段与付费集判定需登录后抓 `vip/info` 与付费集 `video_model` 对比（见 §7）。

## 6. 签名与风控

- ttnet（`libsscronet.so`）自带 BoringSSL，对 `fqnovel.com` 等域名做证书固定；去掉该库应用直接崩溃（`CronetLibraryLoader` UnsatisfiedLinkError），不能简单禁用。
- 请求签名（`X-Bogus`/`_signature`）在 native 生成，静态未解出。
- 设备指纹：`libTuringYuvUtils.so`、`libmetasec_ml.so`、`liblynxsecurity.so`。

## 7. 未决与下一步

1. **真站 `@` 点播实测（未完成）**：脚本已能登录并注入 bundle，但自动化进房失败（点房间卡片后 `roomName` 仍为 null，输入框不可见），卡在宿站进房交互而非红果。下次用已进房的持久化 profile 或人工进房后重跑。
2. **签名复现**：需要决定路线——a) 逆向 native 签名；b) 由插件侧服务（或本地 App WebView）代为取链；c) 先用抓到的 6 小时直链做手动验证。
3. **登录/会员**：用维护者账号登录后抓 `vip/info` 与付费集取链，确认 `pay_type` 与可点性判定。
4. **IP 绑定**：换一台不同出口 IP 的机器请求同一 `main_url`，确认是否 403。
5. **搜索分页**：确认 `offset/count` 语义与 `episode_cnt` 字段位置（本次 `video_data` 未直接给集数，详情接口给 `episode_cnt`）。

## 8. Web/H5 探测（2026-12-01 追加，按「先探 Web」路线）

站点：`https://hongguoduanju.com`（React/Modern.js SSR + 同源 JSON API，内容与 App 同一套 `series_id`/`vid`）

| 能力 | 接口 | 风控 | 实测 |
|---|---|---|---|
| 播放直链 | `POST /api/video/protected/fallback-play-info?aid=8662`，body `{"item_id":"<vid>","force_refresh":false}` → `{main_url,url_expire,server_time}` | **无签名、无 Cookie、无 Referer** | curl 直接 200，拿到 `v11-hgweb.qznovelvod.com` 的 MP4 |
| 搜索 | `GET /api/search/result?aid=8662&query=…&msToken=…` | 需要 `msToken`（字节 web 反爬 token）；缺失返回 403 `search_rejected` | 浏览器内可用，curl 不带 token 被拒 |
| 剧集详情 | SSR HTML `_SSR_DATA.seriesDetail` | 无 | `series_name`/`series_cover`/`episode_cnt`/`pay_type`，但匿名 `accessible_episode_cnt = 3` |
| 剧集列表 | 页面内渲染，无独立接口 | 无 | 匿名只暴露 3 集可播 `vid` |
| CORS | 响应无 `Access-Control-Allow-Origin` | — | 插件端必须走现有 CORS 代理 |

### 路线判断

- **播放取链可以完全走 Web**：无签名、无登录，插件侧只需 `vid`。
- **搜索被 `msToken` 挡住**：该 token 由页面 JS SDK 生成，curl 复现不了；要么在插件里跑 SDK，要么放弃 Web 搜索。
- **匿名只能看 3 集**：完整剧集是否随登录放开，需要登录 web 账号验证（未做）。

### 下一步（二选一）

1. 用维护者账号登录 web 端，确认登录后 `accessible_episode_cnt` 是否变为全量、搜索是否不再需要 msToken；
2. 若登录不放量，则 Web 只够做「预览集 + 无签名取链」，完整剧集仍要回到 App 签名问题。

### 8.1 登录态实测（维护者 cookie，2026-12-01）

- 用维护者的 web cookie 注入浏览器：页面不再显示「登录」，登录态生效；`cpa/identity` 返回 `fingerprint_conflict`（设备指纹不同，但不影响业务接口）。
- **搜索**：页面内 `fetch('/api/search/result?...')` 返回 200，但请求被 SDK 自动追加 `msToken` 与 `a_bogus` 两个 JS 签名参数；curl 带完整 cookie + Referer 仍 403。→ 搜索依赖网页 JS SDK 的签名，无法在插件端复现（除非内嵌其 SDK）。
- **剧集**：登录后详情页仍只暴露 3–4 个 `vid`（预览集），选集列表只渲染集号不加载全量；播放页也只是当前 vid。→ **登录不放开全剧集，完整剧集仅在 App 内**。
- **App 签名**：dex 里没有 `X-Bogus` 字符串，签名在 native（`libmetasec_ml.so` / `libsscronet.so`），逆向属周级工作量且随版本失效。

### 8.2 路线结论

| 路线 | 能支撑「搜索」 | 能支撑「全剧集」 | 能支撑「播放直链」 | 成本 |
|---|---|---|---|---|
| App API（需 native 签名） | 是 | 是 | 是 | 高，易失效 |
| Web API | 否（msToken + a_bogus） | 否（仅 3–4 集预览） | **是（无签名）** | 低 |
| 分享链接 + Web 取链 | 否 | 否（只有分享的那一集） | 是 | 低 |

→ 本 epic 原定范围（搜索 + 分集 + 全剧点播）在「不逆向 App 签名」的前提下**无法达成**，需要维护者重新拍板范围或暂停。

### 9. 签名依赖实测（2026-12-01，回放实验）

拿 1.5 小时前抓到的 `/reading/bookapi/search/tab/v` 原始请求（含全部请求头）在 `curl`/urllib 回放：

| 实验 | 结果 |
|---|---|
| 全头回放（1.5 小时后） | 200，`code:0`，返回 `search_tabs` → **签名不随时间过期（≥1.5h 仍有效）** |
| 删 `x-argus` / `x-gorgon` / `x-ladon` / `x-khronos` / `x-ss-stub` | 仍然 200 有数据 → **这五个头本接口不校验** |
| 删 `x-helios` | 200 但空体 → **必需** |
| 删 `x-medusa` | 200 但空体 → **必需** |
| 改 `query` / `offset` / `device_id` 任一参数 | 200 但空体 → **签名绑定完整 URL** |

结论：
- 真正要复现的只有 **`x-helios` + `x-medusa`** 两个头，比原先六个头窄很多，RE 目标显著缩小；
- 签名与完整 URL（含全部 query）绑定，不能跨请求复用；
- 签名不随 Unix 时间戳校验（可排除 `x-khronos` 类时间签名作为必需项）。

### 10. 签名生成的动态定位尝试（2026-12-01）

- 在 x86_64 模拟器上 spawn App，hook `java.util.HashMap.put` 过滤所有 `x-*` 头：捕获到 `x-tt-*`、`x-ss-*` 等 326 次插入，**没有 `x-helios` / `x-medusa`**。
- dex 里的 `Helios` 是字节隐私合规 SDK（`com.bytedance.helios.*`），与签名头无关；`x-medusa` 在 dex 与所有 `.so` 的明文中都不存在，说明头名与算法都在 native 且做了字符串混淆。
- `libmetasec_ml.so` 已 strip、无导出签名符号；x86_64 模拟器下 arm64 代码为翻译执行，frida 无法 hook 其 native 函数。
- 结论：**本机现有基础设施无法动态定位签名生成点**。可行动路径只剩：arm64 原生执行（QEMU TCG / 云手机）、纯静态逆向 VM、或用「模拟器驱动的签名预言机」（UI 自动化让 App 自己签名，再抓头转发）。

### 11. arm64 全模拟尝试（2026-12-01）

目标：用 `qemu-system-aarch64` 跑 Android 12 arm64 系统镜像，让 arm64 native 原生执行，从而能 hook `libmetasec_ml.so`。

结果：
- `kernel-ranchu`（arm64，5.10）能正常启动，virtio-blk 正确枚举出 `vda`(system/super) / `vdb`(vendor) / `vdc`(userdata)，`-M virt` + `cortex-a57` + TCG 可用；
- 补一个 GPT label 为 `metadata` 的虚拟盘后，init 通过 first-stage，apexd 挂载 APEX，甚至出现过 `console:/ $` shell；
- 但随后 `init` 以 `apexd-failed` 重启进入循环：模拟器镜像的 `/data` 依赖它自己的 `metadata` + 加密密钥布局，通用 QEMU 启动拼不出来；
- 官方 emulator 的 `qemu-system-aarch64-headless` 是 fork，不接受标准 `-M`，必须由 launcher 下发完整设备图；而 launcher 在 x86_64 上硬性拒绝 arm64 镜像。

结论：**用现成模拟器镜像在通用 QEMU 上稳定启动 arm64 Android，属于镜像工程工作（GSI + vendor + 格式化 data + 加密配置），不是本次会话能完成的**。到此为止，动态 native hook 需要外购条件（root 云手机/arm64 实体机）。

#### 11.1 后续尝试（同日）

- 补 GPT label=`metadata` 的虚拟盘后，init 不再卡 first-stage，能进 `console:/ $`；
- 改 `/vendor/etc/fstab.ranchu`（去掉 `/data` 的 `fileencryption/quota/fsverity`，改成 `formattable`）并重建 vendor 镜像，`/data` 仍走 `vold cryptfs mountFstab` 且失败——说明实际 `/vendor` 来自 `super` 内的逻辑分区，改 `vendor.img` 不生效；
- 把模拟器自带的 `encryptionkey.img` 作为 metadata 设备、`userdata-qemu.img` 作为 `/data`，并按 virtio-mmio 槽位调整设备顺序，最后在 3 秒内 `bootloader` 重启（设备图不完整，init 早退）。
- 结论：**必须重新打包 `super` 里的 vendor 分区（lpunpack/lpmake）或自己构建 GSI 镜像**，否则无法同时满足 `super` 逻辑分区、加密 `/data` 与 metadata 三者的布局要求。
