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
