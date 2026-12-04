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

| 能力     | 接口                                                                                                                                            | 风控                                                                  | 实测                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 播放直链 | `POST /api/video/protected/fallback-play-info?aid=8662`，body `{"item_id":"<vid>","force_refresh":false}` → `{main_url,url_expire,server_time}` | **无签名、无 Cookie、无 Referer**                                     | curl 直接 200，拿到 `v11-hgweb.qznovelvod.com` 的 MP4                                      |
| 搜索     | `GET /api/search/result?aid=8662&query=…&msToken=…`                                                                                             | 需要 `msToken`（字节 web 反爬 token）；缺失返回 403 `search_rejected` | 浏览器内可用，curl 不带 token 被拒                                                         |
| 剧集详情 | SSR HTML `_SSR_DATA.seriesDetail`                                                                                                               | 无                                                                    | `series_name`/`series_cover`/`episode_cnt`/`pay_type`，但匿名 `accessible_episode_cnt = 3` |
| 剧集列表 | 页面内渲染，无独立接口                                                                                                                          | 无                                                                    | 匿名只暴露 3 集可播 `vid`                                                                  |
| CORS     | 响应无 `Access-Control-Allow-Origin`                                                                                                            | —                                                                     | 插件端必须走现有 CORS 代理                                                                 |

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

| 路线                      | 能支撑「搜索」          | 能支撑「全剧集」       | 能支撑「播放直链」 | 成本       |
| ------------------------- | ----------------------- | ---------------------- | ------------------ | ---------- |
| App API（需 native 签名） | 是                      | 是                     | 是                 | 高，易失效 |
| Web API                   | 否（msToken + a_bogus） | 否（仅 3–4 集预览）    | **是（无签名）**   | 低         |
| 分享链接 + Web 取链       | 否                      | 否（只有分享的那一集） | 是                 | 低         |

→ 本 epic 原定范围（搜索 + 分集 + 全剧点播）在「不逆向 App 签名」的前提下**无法达成**，需要维护者重新拍板范围或暂停。

### 9. 签名依赖实测（2026-12-01，回放实验）

拿 1.5 小时前抓到的 `/reading/bookapi/search/tab/v` 原始请求（含全部请求头）在 `curl`/urllib 回放：

| 实验                                                              | 结果                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 全头回放（1.5 小时后）                                            | 200，`code:0`，返回 `search_tabs` → **签名不随时间过期（≥1.5h 仍有效）** |
| 删 `x-argus` / `x-gorgon` / `x-ladon` / `x-khronos` / `x-ss-stub` | 仍然 200 有数据 → **这五个头本接口不校验**                               |
| 删 `x-helios`                                                     | 200 但空体 → **必需**                                                    |
| 删 `x-medusa`                                                     | 200 但空体 → **必需**                                                    |
| 改 `query` / `offset` / `device_id` 任一参数                      | 200 但空体 → **签名绑定完整 URL**                                        |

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

#### 11.2 复核与根因定位（同日）

上述「必须重打包 `super` 才能挂载 `/metadata` 与 `/data`」的判断有误，实际已在不修改 `system.img`/`super`/`vendor.img` 的前提下完整跑通存储挂载、加密与 `adb` 连接，同时确认了两条 QEMU 路线的真实硬阻塞点：

1. **为什么 §11 / §11.1 失败（三个定位错误）**：
   - QEMU `-M virt` 按 CLI 顺序从高地址 `a003e00` 向下分配 `virtio-mmio` 槽位，而 Linux 内核按地址升序探测（与 CLI 逆序）。§11.1 传入 4 块盘时，只读的 `system.img` 落在了 `vdc` 上（导致 `vold cryptfs mountFstab /dev/block/vdc /data` 失败），`metadata` 落在 `a003e00` 而非 `fstab.ranchu` 要求的 `a003c00.virtio_mmio`。
   - 调整设备顺序把 `encryptionkey.img` 放到 `a003c00` 后，因未传 `androidboot.boot_devices`，`first_stage_init` 只把 `a003c00` 视为启动设备，找不到另一块盘上的 `/dev/block/by-name/super`，于是在 3 秒内触发 `InitFatalReboot -> bootloader`。
   - `vendor` 逻辑分区位于 `system.img` 的 `super` 中，修改独立 `vendor.img` 不会生效。

2. **上游 QEMU 10.0.13 复测结果（已打通存储、加密、系统服务与 ADB）**：
   - 使用 5 盘严格槽位映射：`system.img`（`a003e00`/`vde`）、可写 `encryptionkey.img` 副本（`a003c00`/`vdd`，提供 `metadata`）、`mkfs.ext4 -b 4096 -O encrypt,verity,quota,^orphan_file,^metadata_csum_seed` 格式化的 4G `userdata.img`（`a003a00`/`vdc`）、两块占位盘（`vdb`/`vda`）+ `virtio-net-device` + `virtio-gpu-pci`（`virtio-gpu-device` MMIO 会触发内核 `virtio_gpu(O)` oops），并传 `androidboot.boot_devices=a003e00.virtio_mmio,a003c00.virtio_mmio`。
   - 仅在 `ramdisk.img` 副本的 `/system/etc/ramdisk/build.prop` 追加 `ro.hardware.vulkan=pastel`、`ro.hardware.egl=swiftshader`、`hwservicemanager.external.displays=0,720,1280,320,0`、`service.adb.tcp.port=5555`、`ro.adb.secure=0`。
   - **实测通过**：`/metadata`（`vdd1`）、dm-default-key + FBE 加密 `/data`（`dm-4`）、`super` 逻辑分区（`dm-0..dm-3`）、`apexd`、`keystore2`、`vold`、`adbd`、`zygote64`、`surfaceflinger`、`system_server` 全部启动，`RanchuHwc` 成功初始化 `/dev/dri/card0`；配置 `eth0` 后 `adb connect 127.0.0.1:5555` 连上并确认 `uname -m = aarch64`、`ro.product.cpu.abi = arm64-v8a`、`su 0` root 可用。
   - **真实阻塞点（图形/HAL 层）**：`android-31` `ranchu` 镜像的图形与传感器 HAL 强依赖 Google 私有设备——`GuestComposer::createDisplays` 调用 `cuttlefish::GetDeviceConfig()` 空指针解引用崩溃（`SIGSEGV` `0x18`，连带 `onrestart` 重启 `surfaceflinger` 和 `zygote`），且 `android.hardware.graphics.mapper@3.0-impl-ranchu.so` 因缺少 `/dev/goldfish_address_space` 调用 `abort()`（`camera`/`sensors` 同理），导致无法完成桌面 `sys.boot_completed=1`。

3. **官方 `qemu-system-aarch64-headless`（Android Emulator 37.3.10）复测结果**：
   - 绕过 `emulator` 外壳直接执行 `qemu-system-aarch64-headless -avd hgarm -accel off -qemu -M virt`（`ANDROID_I_WANT_MY_TCG=yes`）可避开架构检查与 `PCI bus not available for hda`，所有 goldfish 设备（`goldfish_address_space`/`goldfish_pipe`/`goldfish_sync`）、`/metadata`、`super` 均正常加载。
   - **真实阻塞点（旧版 TCG 缺陷）**：其内置 QEMU 2.12 TCG 在执行 `libpuresoftkeymasterdevice.so` 中 `GenerateBcc+144` 的 128 位指令 `STP Q0, Q0, [X0]`（`0xad000000`）时确定性触发 `SIGSEGV`（`fault addr 0xfdffff8...`），即使通过自定义 339 字节静态 AArch64 `/init` 垫片在进 `init` 前写入 `/proc/sys/abi/tagged_addr_disabled=1` 关闭了 Android 12 指针标签（确认 `tagged_addr_ctrl: 0`、有效 `x0`），仍复现同一地址计算错误，致使 `keystore2` 无限崩溃，无法进入系统。

结论：在 x86_64 宿主机上，该 `android-31` `ranchu` arm64 镜像面临双向不兼容——**上游 QEMU 10 有正确的 ARM64 TCG 但缺 goldfish 私有设备，Google 自带模拟器有 goldfish 设备但内置 QEMU 2.12 TCG 存在 ARM64 指令翻译缺陷**。若要在本机跑完整 ARM64 Android UI，需改用原生支持标准 `virtio-gpu` + `minigbm`（不依赖 goldfish 私有 HAL）的系统镜像（如 Cuttlefish / 支持 minigbm 的通用 ARM64 镜像），或直接使用 ARM64 真机/云手机。

#### 11.3 换用 Cuttlefish ARM64 镜像验证通过（同日）

已从 Google Android CI（`aosp-android-latest-release`，Build `16968706`）拉取官方 ARM64 Cuttlefish 镜像与同构建 x86_64 宿主机工具包到 `/root/cuttlefish-arm64/`：

- 镜像：`aosp_cf_arm64_only_phone-img-16968706.zip`（原生 `arm64-v8a` / `aarch64`，Linux 6.12，Android 17 / API 37，`minigbm` + `virtio-gpu-pci` + `guest_swiftshader`）
- 工具：`cvd-host_package.tar.gz`（来自 `aosp_cf_x86_64_only_phone-userdebug` Build `16968706`）

宿主机适配与一键启动脚本已固化在 `/root/cuttlefish-arm64/start-arm64.sh`：

1. 补齐 `/usr/lib/cuttlefish-common/bin/capability_query.py` 以声明支持 `qemu_cli`；
2. 建立 `cvdnetwork` 组、加载 `vhost_vsock` 内核模块、创建 `cvd-wtap-01`/`cvd-mtap-01`/`cvd-etap-01` TAP 接口；
3. 通过 `/root/cuttlefish-arm64/qemu-wrapper/qemu-system-aarch64` 剔除 QEMU 10 上协议不兼容的可选 `vhost-user-input-pci`（`switches0`/`rotary0`），其余 VirtIO 设备保持默认；
4. 启动参数：`-vm_manager=qemu_cli -gpu_mode=guest_swiftshader -device_external_network=tap -cpus=4 -memory_mb=4096`。

**实测结果（全部通过）**：

- `sys.boot_completed = 1`、`init.svc.bootanim = stopped`；
- `uname -m = aarch64`、`ro.product.cpu.abi = arm64-v8a`、`ro.build.version.release = 17`（API 37）；
- `SurfaceFlinger`、`composer3-service.ranchu`、`mapper/minigbm`、`SystemServer`、`com.android.systemui`、`com.android.launcher3` 全部稳定运行无崩溃；
- `adb` 通过 vsock 自动连上 `0.0.0.0:6520`，`adb root` 返回 `uid=0(root)`，`pm list packages` 返回 151 个系统包，`screencap` 可正常抓取 720×1280 画面。

### 11.4 Cuttlefish ARM64（Android 17 / aarch64）复跑（2026-12-01）

- 用 `start-arm64.sh` 重启 Cuttlefish ARM64：`sys.boot_completed=1`，`uname -m=aarch64`、`abi=arm64-v8a`、`sdk=37`，`adb root` 可拿到 `uid=0`。
- 红果 APK 安装成功（`Success`，约 5.5 分钟，TCG 下较慢）；frida-server（arm64）推送并运行成功，`frida -U -p <pid>` 可附加。
- **卡点**：Cuttlefish guest 没有 Android 认可的默认网络。
  - `dumpsys connectivity`：`Active default network: none`
  - slirp 模式下 qemu 设备映射为 `net0→buried_eth0(192.168.97.0/24)`、`net1→eth1(10.0.1.1/24)`；手工给 eth1 配 `10.0.1.2/24` + 默认路由 + `ip rule lookup main` 后，`ping 223.5.5.5` 仍不通，DNS 也无法解析。
  - 结果：红果停在启动图，`libmetasec_ml.so` / `libsscronet.so` 根本未加载，native hook 无从下手（`Process.findModuleByName` 均失败）。
- 结论：下一步必须先让 Cuttlefish 的 guest 网络被 Android 接管（Ethernet service 或 wmediumd/hostapd 的 Wi-Fi），或者改用原生 arm64 实体机/云手机；否则签名库不会加载。

### 11.5 Cuttlefish 网络修复尝试（2026-12-01 晚）

| 尝试                                                                              | 结果                                                                                                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| tap 模式 + 宿主机 dnsmasq（`cvd-etap-01 192.168.98.1/24`，DHCP 192.168.98.10-50） | dnsmasq 零 DHCP 报文；`EthernetTracker` 能看到 `eth1` 且注册了 ETHERNET 能力，但没有任何 IpClient/DhcpClient 日志，`IP Configurations` 为空 |
| 手工 `ip addr` + 默认路由 + `ip rule lookup main`                                 | 上一轮可 ping 通网关；本轮 `ping` 直接 `Network is unreachable`（Android 策略路由未命中）                                                   |
| `-enable_wifi=true -enable_tap_devices=true` 重启                                 | guest 内 `cmd wifi` 服务不存在（`Can't find service: wifi`），`init.svc.hostapd` 为空，Wi-Fi 路径不可用                                     |
| slirp 模式                                                                        | qemu 侧 OK（`net0→buried_eth0 192.168.97.0/24`、`net1→eth1 10.0.1.1/24`），guest 侧仍无 Android 网络                                        |

结论：Cuttlefish 的 guest 网络没有被 Android 的 ConnectivityService 接管（Ethernet 无 IP 供给、Wi-Fi 服务缺失），红果停在启动图、`libmetasec_ml.so`/`libsscronet.so` 不加载，native hook 无法开始。继续需要按 Cuttlefish 官方网络拓扑补齐（hostapd/wmediumd 或 Ethernet IpClient 配置），或改用实体/云 arm64 设备。

### 11.6 Cuttlefish 网络根因定位与修复通过（2026-12-01 晚）

定位到两个叠加根因（缺一不可）：

1. **Guest 侧（根本原因）**：Cuttlefish 的 `com.android.connectivity.resources.cuttlefish.overlay` 覆写了 `eth1` 的能力集，去掉了 `NOT_RESTRICTED` / `NOT_VPN` / `NOT_VCN_MANAGED` / `NOT_BANDWIDTH_CONSTRAINED`；导致 `EthernetNetworkFactory` 的 `NetworkOffer` 为 `Needed by []`，不匹配系统默认网络请求，**根本不会启动 `IpClient` / `DhcpClient`**（所以 dnsmasq 零报文、`ipClient: null`）。而 `EthernetTracker` 的接口匹配规则为 `(usb|eth)\d+`，把 `eth1` 重命名为 `eth2` 后会回落到完整默认 Ethernet 能力集，立即触发 `IpClient` 与 DHCP。
2. **宿主机侧**：宿主机 `iptables INPUT` 默认策略为 `DROP`，缺少 `cvd-etap-01` 上的 UDP 67/68（DHCP）和 UDP/TCP 53（DNS）放行规则；同时 `cvd-etap-01` 残留了 `/30` 与 `/24` 双地址。

**修复与固化**：

- 新增幂等脚本 `/root/cuttlefish-arm64/setup-net.sh`（支持 `host` / `guest` / `all`）：清理 `cvd-etap-01` 仅保留 `192.168.98.1/24`，补齐宿主机 `INPUT`（DHCP/DNS/ICMP）+ `FORWARD` + `MASQUERADE`，持久化 `/root/cuttlefish-arm64/dnsmasq-cvd.conf` 分配 `192.168.98.10-50/24`（网关 `192.168.98.1`、DNS `223.5.5.5, 1.1.1.1`），并在 guest 启动后将 `eth1` 重命名为 `eth2`（ADB 走 vsock，不受影响）。
- 已接入 `/root/cuttlefish-arm64/start-arm64.sh`，后续重启 Cuttlefish 自动拉通网络。

**实测结果（全部通过）**：

- `dnsmasq` 完成 `DHCPDISCOVER → DHCPOFFER → DHCPREQUEST → DHCPACK`，guest `eth2` 获配 `192.168.98.10/24`；
- `dumpsys connectivity`：`Active default network: 100`，`ni{Ethernet CONNECTED}`，能力含 `INTERNET&NOT_RESTRICTED&TRUSTED&NOT_VPN&VALIDATED`，状态 `IS_VALIDATED`；
- `dumpsys dnsresolver`：`NetId: 100`，`223.5.5.5` 解析成功（~6ms RTT），`1.1.1.1` DoT `status{success}`；
- guest 内 root 与非特权 shell（uid 2000）均验证 `ping www.baidu.com` 与 HTTP 请求通畅，应用进程（`com.phoenix.read`、`webview_shell`）已建立公网 443 TCP 连接。

### 11.7 网络修复验证 + ARM64 原生 hook 环境就绪（2026-12-01 20:4x）

- 网络（另一轮修复后复验）：guest `eth2` = `192.168.98.10/24`，`Active default network: 100`，`IS_VALIDATED`，DNS 走 `223.5.5.5`；`ss -tnp` 可见 `com.phoenix.read` 多条 `ESTAB ...:443`。
- 红果在 Android 17 / aarch64 上已进入主界面（`MainFragmentActivity`），不再是启动图。
- **native 库已加载**（此前 x86 模拟器上无法 hook 的部分）：
  - `libmetasec_ml.so`（仅导出 `JNI_OnLoad`）
  - `libsscronet.so`、`libttboringssl.so`、`liblynxsecurity.so`
- 已尝试 hook `Cronet_ClientOpaqueData_do_sign_get/set`、`Cronet_CertVerify_DoVerifyV2`，触发首页刷新后 **零调用** —— 说明 x-helios/x-medusa 不在这几个导出里。
- 下一步：hook `libmetasec_ml.so` 的 `JNI_OnLoad`、拦截 `RegisterNatives` 拿到被注册的 native 方法名，再对签名入口做入参/返回值抓取；或用系统证书 + 透明代理 + `Cronet_CertVerify_DoVerifyV2` 返回成功的方式直接看解包后的 HTTP/2 头。

### 11.8 签名入口定位（2026-12-01 21:0x）

在 Cuttlefish ARM64（Android 17）上用 frida 拦截 ART 的 `RegisterNatives`，拿到各 so 注册的全部 native 方法：

- `libmetasec_ml.so` 只注册了 **1 个** native 方法：
  `a (IIJLjava/lang/String;Ljava/lang/Object;)Ljava/lang/Object;`
- 启动阶段被调用两次：`(0x01000003, 0)`、`(0x05000001, 0x10000003)`，`String` 参数为 null —— 属于 TTNet 初始化取 token，不是按 URL 签名。
- 调用它的 Java 栈（真机实测）：

```
ms.bd.c.k3.a(Native Method)
ms.bd.c.i3.b(SourceFile:33882167)
ms.bd.c.r2.a(SourceFile:50922348)
java.lang.reflect.Method.invoke
com.bytedance.frameworks.baselib.network.TTNetInitMetrics.g
com.bytedance.ttnet.TTNetInit.tryInitTTNet
com.dragon.read.app.launch.task.h1.e
```

结论：签名实现位于混淆包 **`ms.bd.c.*`**（`k3` 是 native 入口，`i3`/`r2` 是 Java 包装）。`x-helios`/`x-medusa` 的按 URL 签名应在这条链的其它方法里，下一步直接 hook `ms.bd.c.r2` / `ms.bd.c.i3` 的全部方法，筛出 String→String 的调用即可拿到「URL → 签名」对。

### 11.9 Java 层 hook 的稳定性问题（2026-12-01 21:1x）

- 用 Java 层替换 `ms.bd.c.r2` / `ms.bd.c.i3` / `ms.bd.c.k3` 的方法实现、或 hook `java.lang.reflect.Method.invoke`，**App 均立即 `SIGSEGV`**（同一故障地址 `0x91f89f98`），说明红果的 MetaSec 对 Java 层 hook 有检测/自毁。
- 更长时间的 `RegisterNatives` 拦截（挂 ART 内部函数指针）也会让进程随后崩溃；但**短时**拦截足以拿到注册表（已获得 `libmetasec_ml.so` 唯一 native 方法 `a(IIJLjava/lang/String;Ljava/lang/Object;)` 与 `ms.bd.c.*` 签名包）。
- 结论：后续应尽量走 **native hook**（不碰 ART/JNI 表、不替换 Java 实现），并在拿到数据后立刻 detach；Java 层 hook 这条路在该 App 上不可靠。

#### 11.9.1 基线对照（确认是反调试而非 App 自身崩溃）

| 场景                                                    | 结果                                        |
| ------------------------------------------------------- | ------------------------------------------- |
| 不挂 frida，直接启动                                    | `pid` 45s 与 75s 相同（14244），进程稳定    |
| 挂 frida + 短时拦截 RegisterNatives + hook metasec 入口 | 进程很快 `SIGSEGV` 退出                     |
| 挂 frida + Java 层替换 `ms.bd.c.*` 方法                 | 同样 `SIGSEGV`（故障地址固定 `0x91f89f98`） |

→ 红果的 MetaSec 对 frida 有主动检测/自毁；**动态 hook 需要先做反检测**，否则拿不到按 URL 的签名。

### 11.10 签名预言机打通（2026-12-01 21:3x）★

**方式**：不做任何 hook，只用 frida RPC 在该进程里直接调用 App 自己的签名入口：

```java
NetworkParams.tryAddSecurityFactor(url, headers)   // headers: Map<String, List<String>>
// → X-Ladon / X-Khronos / X-Argus / X-Gorgon / X-Helios / X-Medusa
```

**端到端验证**：取之前抓到的真实搜索 URL（2296 字符、20 个请求头），用预言机重新签名后从宿主机请求：

| 结果             | 值                                     |
| ---------------- | -------------------------------------- |
| HTTP             | 200                                    |
| Content-Encoding | gzip                                   |
| 解压后大小       | 96825 字节                             |
| `code`           | 0                                      |
| `search_tabs`    | 3 个，综合 8 条                        |
| 首条             | 标题/`vid`/`series_id`/`duration` 齐全 |

对照：不带签名时同一 URL 返回 **200 + 空体**。

**结论**：不需要逆向 native 算法，**签名可以按需生成**，且不触发 MetaSec 自毁（因为是纯调用，没有 hook 它的代码）。插件侧签名服务由此可行。

**下一步**：把「frida RPC + 小 HTTP 服务」封装成签名服务（`POST /sign {url, headers} -> headers`），再验证 `video_detail`（POST 带 body，需 `x-ss-stub`=MD5(body)）与 `video_model` 取链。

### 11.11 「不依赖 App、纯浏览器」可行性评估（2026-12-01）

目标：把签名算法抽出来，脱离 App 在浏览器里自行生成 `x-helios` / `x-medusa`。

复核证据：

- `/tmp/jadx-run3.log` 的末条进度记录为 77,569 / 118,206（65%），最终报告 656 个错误，进程退出码为 3。字面量搜索只覆盖已生成的源码，不能据此判断完整 APK 中是否存在对应实现。
- 库的导出符号、常量搜索和熵统计不足以确认 VM 虚拟化，也不足以定位全部签名逻辑。注入实验中的 `SIGSEGV` 原因同样未定。
- §11.10 的搜索样本成功使用了正在运行的 App。浏览器独立执行和跨版本兼容性均无实测结果，开发工期和失效率也无法据此估计。
- 网页端的 3–4 集预览来自本次样本，不能推广为所有剧目或账号的固定上限。

接入判定：无需 App 常驻是维护者的要求。完整搜索、分集和点播仍待平台提供可供第三方浏览器集成的接口或 SDK，并验证实际权限、分集范围和外部播放器兼容性。

## 12. 静态分析结果（2026-12-02，android-reverse-engineering）

- 输出：`materials/hongguo-drama/jadx-out/`（820MB，109,473 个 `.java`；`--no-res`，未解包资源）
- 工具报告：656 个反编译错误，属正常量级（Kotlin/协程/合成类），结论只基于已成功生成的文件
- 清单（来自 `decoded/AndroidManifest.xml`）：`com.phoenix.read`，48 个权限，117 个 `android:exported="true"` 组件
- 网络栈：`com.ttnet.org.chromium.net.impl`（67 个类，Cronet/TTNet）+ `com.bytedance.frameworks.baselib.network.http`（`NetworkParams`、`BaseHttpRequestInfo`、`OkHttp3SecurityFactorInterceptor`）
- 主要域名（去重计数前 6）：`lf3-reading.fqnovelpic.com`(110)、`reading.snssdk.com`(65)、`lf3-static.bytednsdoc.com`(51)、`p3-novel.byteimg.com`(37)、`mon.snssdk.com`(31)、`api5-normal-sinfonlinea.fqnovel.com`(21)

结论（对「纯浏览器、不依赖 App」目标）：

- 请求签名经 `NetworkParams.tryAddSecurityFactor` 进入 native，Java 层不持有算法；反编译不能提供可移植到浏览器的实现；
- 因此该目标仍取决于平台是否提供可供第三方页面使用的接口/SDK，静态分析本身无法替代。

## 13. 签名库逆向基线（2026-12-01 夜，静态 + 内存 dump）

本节只记录**已验证的事实**与**可复现的手段**，用来支撑「纯浏览器」目标是否可做，不给结论性拍板。

### 13.1 目标库没有加壳，静态分析是可行路线

把运行中的 `libmetasec_ml.so`（Cuttlefish ARM64，pid 30178）按段 dump 后与磁盘文件逐页比对：

| 段  | 相对模块基址 | 大小     | 与磁盘差异            |
| --- | ------------ | -------- | --------------------- |
| r-x | +0x0         | 0x3c1000 | **0 字节 / 961 页**   |
| r-- | +0x3c4000    | 0x25000  | 45,740 字节（重定位） |
| rw- | +0x3ec000    | 0x67000  | 运行期状态            |

- r-x 段（含 `.text` + `.rodata`）运行时镜像与磁盘完全一致 ⇒ **没有运行时解密/自修改代码**，`JNI_OnLoad` 里的 `br x1` 属于反反汇编花指令，不是解密后跳转。
- 结论：不需要先解决脱壳，可以直接对磁盘文件做静态分析。这是本轮相对 §11.11 最重要的修正。

### 13.2 字符串表：XOR 助手可静态复现

- 解密函数 `sub_17D5A4(src, dst, key)`：`dst[i] = src[i] ^ key[i]`，`key[i]==0` 终止。
- 全 `.text`（603,989 条有效指令）中指向它的 `bl` 调用点共 **2,711** 处；用 `adrp/add` 回推 `x0/x1/x2` 三元组，成功解析并还原明文 **1,551** 条（脚本 `/root/hg-data/re/xor_strings.py`，输出 `/root/hg-data/re/strings_xor.txt`）。
- 还原出的明文片段示例：`http_sign_gen_all`、`http_sign_init_all`、`http_reqsign`、`signv5_ctrl`、`d_signv5_ctrl.fixedvalue`、`signpath_count.maxcount`、`X-Neptune`、`X-Pluto`、`enable_sign_verify`、`METASEC`、`MSManagerUtils.cc`。⇒ 目录里确实有独立的「签名」子系统（signv5），但 `x-helios` / `x-medusa` 不在其中。
- 其余 1,160 处调用点参数由运行期值拼装，静态回推失败，尚未覆盖。

### 13.3 Java 侧常量全部可解，且不含头名

`ms.bd.c.k3` 的 native 入口是**命令分发器**（`a(int op, int sub, long ctx, String key, Object payload)`），Java 侧所有字符串常量都靠它解密：

- opcode `0x01000001` = 字符串解密（`key` 为十六进制键、`payload` 为密文字节）。
- 用 frida RPC 直调（不替换任何方法）即可当解密预言机：`k3.a(0x01000001, 0, 0, "3b346d", {42,116,84,80})` → `"http"`。
- 对 jadx 输出中 435 条 `a(1677721N, 0, 0L, "<hex>", byte[]{…})` 常量批量解密，**435/435 全部成功**（`/root/hg-data/dec/dex_strings.json`），内容集中在设备指纹与 root/多开检测（`IDeviceidInterface`、`SupplementaryDID`、`/data/adb/magisk`、`com.touchsprite.android` 等），**没有**任何签名头名。
- 同一分发器另有两个业务 opcode：`0x03000001`（GET 签名，`NetworkParams` L699）、`0x06000001`（POST 签名，L703），`ctx` 取自 `g5.f462652a.f462667a`。库内部还大量调 `0x0100NNNN` 形命令（NNNN 为子功能号）。

### 13.4 `x-helios` / `x-medusa` 只在运行期存在

- 磁盘上（`.rodata` / `.data` / `libsscronet.so`）均无明文；`libsscronet.so` 里只有 `x-argus` / `x-gorgon` / `x-khronos` / `x-ladon` 四个明文头名。
- 在运行中的进程里用 `Memory.scan` 扫 `rw-` 区间：`x-medusa` 命中 15 处、`x-helios` 命中 22 处（都在匿名堆页，前后是指针与其它串）。⇒ 头名属于**初始化阶段批量解密进堆**的那张表，和 §13.2 的逐串 XOR 不是同一套。
- 因此「纯浏览器」要复现的不只是签名算法，还包括这张运行期字符串表（以及它依赖的设备指纹输入）。

### 13.5 动态环境现状与代价

- Cuttlefish ARM64（Android 17 / aarch64）可正常起 App、可 attach frida，`Memory.readByteArray` 按 64KB 分块读取所有段成功。
- 缺陷：attach 后必自毁（tombstone `pid 27395` / 线程 `A-DelayTaskThre` / `pc=0x0` 空指针）；带 `frida-java-bridge` 的脚本更早，RPC 调用途中进程即退出（`tombstone_09`，栈里可见 `/memfd:frida-agent-64.so` 帧）。⇒ **一次 App 启动只够一次 attach**，且 Java 层调用窗口只有几秒，每次 dump / 取签名都要重启 App 并等待主界面。
- 早期 `Memory.readByteArray` 一次性读 4MB 会报 `Permission denied` / `access violation`；分块读即可，属工具用法问题而非内存保护。
- 本次未能复现 §11.10 的 Java RPC 预言机（同一份 `NetworkParams.tryAddSecurityFactor` 调用，脚本加载后进程即退出）。待确认是否 frida 17.30 + 独立 java-bridge 的 JVMTI 附着比 §11.10 时更易被检出；若要恢复预言机，方向是回退 frida 16 客户端/服务端或改用 spawn 模式。
- 段布局要按 maps 实算，不要按文件偏移猜（r-- 在 +0x3c4000、rw 在 +0x3ec000）。

### 13.6 还需完成的工作（「纯浏览器」缺口）

1. 定位 native `a` 的实现地址：从 `JNI_OnLoad` 里的 `RegisterNatives` 调用链恢复 `JNINativeMethod` 三元组（name/sig 都是运行期解密，静态拿不到，需要在 JNI 表中反查）。
2. 对 `0x03000001` 处理链路做**去平坦化**：全库有 1,353 处 `br` 型分发表（`ldr xN,[xT, xIdx, lsl #3]` → `br xN`，状态字按 6/5 位分组 `ubfx`），属 OLLVM 控制流平坦化，需符号执行（angr/Unicorn）逐函数还原真实 CFG。
3. 复现输入侧：设备指纹（`device_id` / `iid` / `cdid` / `openudid` 等 80+ 公共参数）与 URL 规范化，必须与 App 完全一致，签名才过。
4. 输出验证：用 §11.10 的预言机做差分（同 URL 重复签名、单字符改动、跨进程重启），先判定签名是否为「设备常量 + URL」的纯函数，再决定 JS 侧要不要携带设备常量表。

现状：1–4 未完成，纯浏览器签名尚不可用；能立即复用的是 §11.10 的 App 预言机（`materials/hongguo-drama/signer/signer.py`）。

## 14. 命令分发器定位进展（2026-12-01 深夜）

目标：拿到 `ms.bd.c.k3.a` 对应的 native 实现地址，作为去平坦化的入口。

### 14.1 `JNI_OnLoad` 是反反汇编跳板，不是解密

`0x2a5194`（dynsym `JNI_OnLoad`，820 字节）真实结构：

- 先用 `sub_17D5A4` 把 0x462674 处的 10 字节缓冲解出来（`0x2a53c0` 又 `memset(0x462674, 0, 10)` 清掉），不是代码解密；
- 之后进入一串跳板：`bl <取回自身LR的桩>` → `add x1, x0, #0x34`（或 `#0x38`）→ `br x1`，落点 = 调用点 LR + 0x34/0x38。真实的续体在 `0x2a5244` → `0x2a5250` → `0x2a5284` → `0x2a52e4` → `0x2a5338` → `0x2a5390` → `0x2a5434` 之间来回跳。
- 所以线性反汇编（含 `skipsdata`）在 `0x2a52d0`、`0x2a52dc` 处会断，不是代码损坏，是跳板把控制流打散了。

结论：**没有运行时解密代码**，`JNI_OnLoad` 只是被跳板混淆；这与 §13.1 的「r-x 段与磁盘逐字节一致」相互印证。

### 14.2 全量懒解密字符串槽位表

把 §13.2 的解析器补上 `dst`（第三个参数 `x1`）后，2711 个调用点里 **1,552 个** 的目标落在 `.data/.bss`（其余是写栈或运行期地址）。表单在 `/root/hg-data/re/string_slots.txt`，形如：

```
site=0x187c10 dst=0x452c00 'MSManagerUtils.cc'
site=0x1881e4 dst=0x452c20 'version %s, versionCode %u'
site=0x1885ec dst=0x452c90 '%s-%s-%s'
```

用途：`dst` 是**链接期确定的 .bss 地址**，可作为反汇编时的地址→明文注释表（给 Ghidra/IDA 批量打注释用）。

### 14.3 JNI 方法签名串在 .bss，但注册表不在模块内

- 目标签名串 `(IIJLjava/lang/String;Ljava/lang/Object;)Ljava/lang/Object;` 在运行期位于 `.bss 0x452d00`（dump 偏移 `0x66d00`），磁盘上不存在（属运行期解密）。
- 但它**不是** 1,552 条 XOR 调用点写的：`0x452c00–0x452e00` 区间只有 `MSManagerUtils.cc`、`version %s, versionCode %u`、`%s-%s-%s` 三条，说明这条串由另一套机制写入（很可能就是 `0x01000001` 那条 native 命令，§13.3）。
- 在模块 `rw` 段里按「三元组 `{name→"a", sig→该串, fn→.text}`」穷举匹配：12 个候选全部落在 `.rodata`/`.bss` 的普通数据上，**没有一条 fn 指向 `.text`** ⇒ `JNINativeMethod[]` 是**栈或堆上临时构造**后传给 `RegisterNatives` 的，静态读表拿不到实现地址。

因此 §13.6 的第 1 项只能动态解：读 ART 的 `ArtMethod`（`k3.a` 的 entry point），或在 `RegisterNatives` 现场取值；两者都要求先解决下一条。

### 14.4 预言机的真实限制：签名路径自带调用栈校验

同一份 `agent` 在同一个进程里：

| 调用                                 | 结果                                    |
| ------------------------------------ | --------------------------------------- |
| `k3.a(0x01000001, …)` 解密           | 正常返回（`"3b346d"→"http"`），进程存活 |
| `NetworkParams.tryAddSecurityFactor` | 进程数秒内退出                          |

对应库内明文 `http_sign_callstack_check_all` / `http_sign_callstack_check_error`（§13.2）。⇒ 签名路径会校验调用栈是否来自预期的 Java 调用链，从任意 frida 线程发起会被判定并自毁；解密命令没有这条校验，所以能一直用。

这解释了 §11.10 与本次的差异不一定在 frida 版本，而在**调用线程/调用栈**。恢复预言机的方向：把 `tryAddSecurityFactor` 放到 App 自己的线程上调（主线程 looper 投递，或挂到那次真实请求的栈里），而不是 frida 的 RPC 线程。

### 14.5 下一步（按依赖顺序）

1. 用主线程投递恢复预言机 → 拿到稳定签名对（这也是后续任何 JS 实现的判定基准）。
2. 在预言机稳定的前提下，用 `ArtMethod` 读 entry point，或在 `RegisterNatives` 前后读栈上数组，定位 native `a`。
3. 对 `0x03000001` 链路做去平坦化（angr/Unicorn）。
4. 复现设备指纹输入。

### 14.6 主线程投递实验失败（同日）

按 §14.4 的思路写了 `Handler(mainLooper).post(<Runnable 调 tryAddSecurityFactor>) + CountDownLatch.await(5s)` 的 agent（`/tmp/fjb/mainthread.js`）。结果：

- 脚本进入 `Java.perform` 后的 `_performPendingVmOpsWhenReady` 阶段进程即退出，连主线程那一步都没跑到；
- 同一时刻 `pidof` 已换成新 pid（App 自启），说明是**进程级退出**而不是 Java 异常。

对照 §14.4 的 `dec` 成功案例可知：真正被检出的不是「签名调用栈」，而是 **`frida-java-bridge` 的 JVMTI 附着**本身（`dec` 那次能成功，是因为附着后立刻返回、检测尚未命中）。⇒ 恢复预言机要么换用不走 JVMTI 的注入方式（自建 JNI 调用、或直接在 frida 里用 `NativeFunction` 调 `a`），要么先做反检测；在这之前，任何依赖 `Java.perform` 的实验都不可靠。

这同时说明 §13.6 第 1 项（读 `ArtMethod`）在现状下不可行——它同样依赖 Java 桥。

## 15. native `a` 定位完成（2026-12-01 深夜）

§13.6 第 1 项已解决，路径与证据如下。

### 15.1 注册点

在 `.text` 里定位 `(*env)->RegisterNatives`（JNIEnv 函数表偏移 `0x6b8`）的真实调用点，得 `0x297708` 附近：

```
0x2976f0: ldr  x9, [x19]          ; x19 = JNIEnv*, x9 = functions
0x2976f8: mov  x1, x24            ; clazz
0x2976fc: mov  x2, x21            ; JNINativeMethod* (栈上)
0x297708: stp  x8, x22, [x21]     ; methods[0].name / .signature
0x29770c: ldr  x8, [x9, #0x6b8]   ; RegisterNatives
0x297710: adrp x9, #0x297000
0x297714: add  x9, x9, #0x890     ; 0x297890
0x297718: str  x9, [x21, #0x10]   ; methods[0].fnPtr
0x29771c: blr  x8                 ; RegisterNatives(env, clazz, methods, 1)
```

`w3 = 1`，与 §11.8 动态观察到的「只注册 1 个 native 方法」一致。⇒ **native `a` 的 JNI 入口 = `0x297890`**。

### 15.2 入口形状与真实实现

`0x297890` 只是重排参数并跳转：

```
mov x1, x0   ; env
mov w0, w2   ; op         (k3.a 第 1 参)
mov w2, w3   ; sub        (第 2 参)
mov x3, x4   ; ctx        (第 3 参, jlong)
mov x4, x5   ; String     (第 4 参)
mov x5, x6   ; Object     (第 5 参)
bl 0x2978d0 ; → LR+0x38
...
0x297910: b #0x188f58
```

⇒ **真实实现 = `0x188f58`**（`(op, env, sub, ctx, str, obj)` 打包成结构后调 `0x17dafc`）。

这与 Java 侧调用形态完全吻合（`k3.a(50331649, 0, ctx, url, String[])`、`k3.a(16777217, 0, 0, key, byte[])`），可以把地址钉死。

### 15.3 这就是 VM 的证据

`0x188f58` 把参数打包后调用 `0x17dafc`，后者是**指令分派主循环**：

```
0x17dbcc: ldr  w8, [x0]        ; 取当前指令字
0x17dbe4: and  x8, x8, #0x3f    ; opcode = 低 6 位
0x17dbec: mov  w21, wzr
0x17dbf0: add  x11, x11, x10    ; x10 = 混淆过的索引（orn/and/add/eor 常量链）
0x17dbf4: add  x9, x9, x10
0x17dbf8: add  x9, x9, #0x1f8
```

- 分派表是**两级**：`[x6,#0xc00]`（`.data` 0x3ecc00 处）与 `0x3f6718 / 0x3f6710`（`.bss`，运行期填充）；
- 索引用 `orn/and/add/eor` 一串 64 位常量（`0x1040_0a02_6040_00a0`、`0x1440_0a06_6144_00a0`、`0xf06c_f406_9ebb_ff5f` …）做混淆，和 §13.4 里 1,353 处 `br` 分发表的常量同族；
- 同一套索引算法在 `0x297918`、`0x1890a0` 等处重复出现（编译器内联的 `switch` 平坦化）。

⇒ 结构确认：**指令流 + 6 位 opcode + 混淆索引的处理器表**，不是纯 OLLVM 平坦化，也不是可直接拷贝的字节码段（表在运行期填充）。

### 15.4 它能带来什么

- 入口既已确定，就不必再依赖 `ArtMethod` / `RegisterNatives` 现场，绕开了 §14.6 的 JVMTI 死结；
- 下一步可以在**静态**上把 `0x17dafc` 的处理器表还原成 `opcode → handler` 映射，再用 Unicorn 单独执行 `0x188f58`（把设备常量从预言机/抓包里注入），逐步验证与真实签名一致；
- 也可以据此给 Ghidra 的 `0x188f58`/`0x17dafc` 打注释（配合 §14.2 的地址→明文表）。

## 16. 跳表解出来了：它不是字节码 VM（2026-12-01 深夜）

对 §15.3 的更正 + 可复现结论。

### 16.1 分派公式（运行期与静态一致）

`0x17dafc` 的分派不是 6 位 opcode 的字节码循环，而是**一次性的 64 路 switch 跳表**：

```
x11 = *(0x3ecc00)            ; 运行期指针
x11 += salt                  ; salt = 该点常量链计算出的 -0xfe1ad8
x8  = descriptor_tag & 0x3f  ; 取自 x0 指向的描述符首字
x8  = *(x11 + x8*8)          ; 跳表项
x15 = x8 - 0x33dc5           ; 去混淆（movz #0x3dc5 + movk #3 lsl16 = 0x33dc5）
br  x15
```

- `0x3ecc00` 是 `.data` 里的一个指针，运行期实测 `0x729c4c0218`；
- 跳表基址 = 该指针 + salt = `base + 0x3c5740`（`.data.rel.ro`，只读区）；
- 表项 = `handler + 0x33dc5`，去掉偏移后落在 `.text`。

> 更正：本节初版把去混淆键写成 `0x30dc5`，导致所有 handler 地址整体低 `0x3000`。模拟器实测（§19）`movz #0x3dc5` + `movk #3, lsl #16` = **`0x33dc5`**，已按此重算。

### 16.2 静态即可解，无需运行期

因为这些表项在 `.rela.dyn` 里就是 `R_AARCH64_RELATIVE`，**加数 = handler + 0x33dc5**。直接读重定位表即可还原：

```
表址 0x3c5740，64 项，全部有重定位 → 48 个不同 handler
tag 00 -> 0x18522c   tag 01 -> 0x185c00   tag 02 -> 0x1879a0 …
tag 05 -> 0x187b2c   （默认/catch-all，17 个 tag 共用）
tag 15 -> 0x1832c0   （native `a` 的 JNI 调用实际走这一支）
```

完整映射在 `/root/hg-data/re/switchtable_17dafc.txt`。

交叉验证：tag 0 的运行期值 `0x729b2d1ff1 - 0x33dc5 = 0x729b29e22c = base + 0x18522c`（base `0x729b119000`），与静态重定位算出的 `0x18522c` 一致；模拟器里 tag 15 的落点 `0x1832c0` 也与静态一致。

### 16.3 结论修正

- §15.3 写的「指令流 + 6 位 opcode + 处理器表」**不成立**：没有字节码流，是描述符上的**标签分派**，即 OLLVM 的 switch 展平；
- 但 §15.2 的入口结论仍然成立（`a` = `0x297890` → `0x188f58`），且 `0x188f58` 调 `0x17dafc` 时传的 `x0 = 0x6e6b0`（`.rodata` 描述符），说明这里是**类型分派**，不是对 Java 传入的 op 做分派；
- 48 个 handler 集中在 `0x1846cc–0x18ab2c`，与 `0x188f58` 同一片函数簇。

### 16.4 这套方法可以批量用

对任意一个被展平的 switch，只要能算出该点的 salt（自地址参与的 `orn/and/add/orr/eor` 常量链），就能：

1. 由 `[xN, #imm]` 的全局指针 + salt 得到表址；
2. 从 `.rela.dyn` 取 64（或 N）项加数，减 `0x30dc5` 得 handler 地址；
3. 得到 `tag → handler` 映射，直接给反汇编器写注释 / 建 CFG。

下一步就是把这套流程跑遍全库的 `ldr Xd,[Xb,#imm]; ldr Xe,[Xd,Xi,lsl#3]` 站点，先得到全部展平 switch 的 handler 图，再从中定位 `op == 0x03000001`（GET 签名）那条处理链。

## 17. 更正：控制流是运行期 XOR 解密的间接跳转（2026-12-02）

顺着 §16 的 tag 15 handler（`0x1862c0`）往下看，161 条指针对照后发现：**§16 的跳表只是一层**，handler 内部还有一层运行期解密的间接跳转。

### 17.1 现场

`0x1862c0`（tag 15 入口）开头：

```
0x1862c0: ldr  x15, [sp, #0x30]      ; 取栈上指针
0x186c4:  mov  w17, #0xb60
0x1862c8: movk w17, #0x5ceb, lsl #16 ; w17 = 0x5ceb0b60（本块密钥）
0x1862cc: str  x16, [x15]
0x1862d0: ldr  w15, [x16, #4]!       ; 读下一个字，x16 += 4
0x1862d4: str  x16, [x28]
0x1862d8: eor  w15, w15, w17         ; 解密
0x1862dc: str  w15, [x16]            ; **写回**（自修改）
0x1862e0: ldr  x15, [sp, #0x10]
0x1862e8: ldr  x15, [x15]            ; 目标地址从内存取
0x1862ec: sub  x15, x15, x16         ; 去 canary
0x1862f0: br   x15
```

后面 `0x1862f4` 起又是一段同样的 `orn/and/add/orr/eor` 常量链 + `ldr x15,[x15]; sub; br x15`。

### 17.2 含义

- 每个基本块结束都不是普通分支，而是：**从内存读一个值 → 减 canary → `br`**；有些块还会先用内联常量 XOR 解密并写回（自修改）。
- 所以「展平 switch」只是外层；真正的 CFG 被拆成**运行期解密的块指针**，静态看不到稳定边。
- §16 的 64 项跳表仍然有效（它是 tag 分派那一层，靠重定位就能还原），但**不足以**还原函数内的 CFG。

### 17.3 结论与路线

- 纯静态去平坦化在这套混淆上不可行：每个块的出边是加密值，密钥内联在各自块里，且写回内存；
- 可行路线换成**执行驱动**：把 `libmetasec_ml.so` 用 Unicorn 加载到它的 vaddr，从 `0x188f58`（native `a`）开始单步，桩掉 libc/JNI 依赖，喂合成参数，直接记录真实执行轨迹与 `br` 落点。
  - 好处：完全不碰设备、不触发 MetaSec 反调试，也不依赖 §14.6 那个会被检出的 frida 附着；
  - 代价：需要给 `malloc/memcpy/__stack_chk_fail/pthread_*` 等约 40 个 PLT 目标写桩，并把 `ctx`（第 3 参）伪造出来。

下一步就是搭这个 Unicorn 轨迹器，先跑通「同一个 URL 两次 → 轨迹一致」，再往上接真实签名对比。

## 18. Unicorn 载入器跑通（2026-12-02）

`/root/hg-data/emu/emul.py`：把 `libmetasec_ml.so` 按链接期 vaddr（base=0）映射进 unicorn，应用重定位，PLT/外部符号指向桩页，独立栈 + scratch 段，可直接调用库内函数。

### 18.1 已验证

1. **映射与重定位**：3 个 PT_LOAD 段映射到 `0x0–0x468000`；16,891 条 `R_AARCH64_RELATIVE` 就地写入，108 条其它重定位指向桩页。
2. **函数级调用**：调 `sub_17D5A4(src, dst, key)`（§13.2 的 XOR 解密器），输出与手算逐字节一致（`02de2410…15000000`，在 key 的 0 字节处正确截断）。
3. **构造函数**：`.init_array` 的 16 个 ctor（`0x188a90 … 0x3bb494`）全部执行完毕，无异常；libc/pthread/`__cxa_atexit` 走桩。
4. **静态值自洽**：ctor 跑完后 `*(0x3ecc00) = 0x13a7218`，减去 §16 的 salt `0xfe1ad8` 恰好得 **`0x3c5740`**（§16 的跳表址）；`*(0x3c5740) = 0x1b8ff1 = 0x18822c + 0x30dc5`，与重定位表推出的 handler 完全对上。

⇒ 也就是说，§16 那套「指针 + salt → 表址 → handler」**在模拟器里可以完整复现**，不用真机。

### 18.2 当前卡点

直接调 `0x17dafc` 会在 `0x17db80` 的 `str xzr,[x12]` 崩掉：该函数把 `x30`（LR）当帧基址用（`sub x12, x30, #0x118`），必须由真实调用者（`0x188f58`）带着自己的大栈帧进入。而 `0x188f58` 是 JNI 入口，参数是 `jstring` / `jobject`，需要一层 **JNI shim**：

- `JNIEnv` = 指向函数表的指针；给 240 个槽位各分配一个 `ret` 桩，执行到桩时按槽位下标在 Python 里实现语义；
- 至少要实现 `GetStringUTFChars` / `ReleaseStringUTFChars` / `GetArrayLength` / `GetByteArrayElements` / `GetByteArrayRegion` / `NewStringUTF` 这 6 个，其余先返回 0；
- 然后以 `op = 0x03000001`（GET 签名）从 `0x188f58` 起跑，记录轨迹与 `br` 落点。

下一步就是写这层 shim。

## 19. JNI shim 与端到端执行（2026-12-02）

`/root/hg-data/emu/jni_shim.py`：把 `JNIEnv` 建模成「指针 → 函数表 → 每槽一个 `ret` 桩」，执行到桩时按槽位下标在 Python 里实现语义（`GetStringUTFChars` / `GetByteArrayElements` / `GetByteArrayRegion` / `GetArrayLength` / `NewStringUTF` …）。

### 19.1 执行结果

从 `0x297890`（native `a`）以 `op=0x01000001, key="3b346d", bytes={42,116,84,80}` 起跑：

| 指标            | 值                                                                            |
| --------------- | ----------------------------------------------------------------------------- |
| 执行            | 12,699 条指令，无异常，正常 `ret`                                             |
| 唯一 PC         | 1,178                                                                         |
| JNI 调用        | **0 次**                                                                      |
| 外部（PLT）调用 | **0 次**                                                                      |
| 返回值          | `0x466a30`（`.bss` 内），其内容全 0                                           |
| 命中点          | `0x188f58` ×1、`0x17dafc` ×1、`0x186594` ×49、tag15 handler `0x1862c0` **×0** |

### 19.2 解读

- 调用链是对的：`0x297890 → 0x188f58 → 0x17dafc` 都走到了，说明 §15 的入口结论在模拟器里成立；
- 分派确实进了 tag 15 的 handler `0x1832c0`（与 §16 修正后的静态解一致），走到最后返回一个空的 `.bss` 对象；
- 全程没有 JNI/PLT 调用 ⇒ 不是缺桩，而是**库内部的初始化状态没建立**：真实流程里 MSManager/MetaSec 在 App 启动时由 Java 侧灌入设备指纹、配置与密钥，native 侧才有可用的上下文；裸跑时这些全局还是 0，于是走「未就绪」分支直接返回。

> 更正：本段与本节表格中的「0 JNI / 0 PLT / 返回空 `.bss` 对象」是载入器缺陷（§21），不是库的行为。

### 19.3 下一步

1. 在 `0x188f58` 入口前，用 `JNI_OnLoad` + `0x188f58(op=0x05000001/0x01000003)` 这些**初始化命令**（§13.3 里 Java 启动时调的那两条）把状态建起来，再发 `0x01000001`；
2. 需要时给 `ctx` 伪造一份设备参数结构（`device_id`/`iid`/`cdid` 等 80+ 公共参数）；
3. 状态建起来后，用 `op=0x03000001` 拿真实签名，与抓包里的 `x-helios`/`x-medusa` 比对。

这套东西现在全部跑在宿主机上，几十秒一轮，不再受 TCG 模拟器和反调试的制约。

## 20. 模拟器路线的真实边界（2026-12-02）

> **更正（见 §21）**：本节的前提（"裸跑零 JNI、零外部调用，库内部未就绪"）是载入器缺陷造成的假象，结论已推翻；保留作过程记录。

按 §19.3 试了初始化：`JNI_OnLoad(vm, 0)` + 两条 init 命令（`0x01000003` / `0x05000001`）都执行完了，结论没变——**返回同一个空 `.bss` 对象、零 JNI 调用、零外部调用**。

### 20.1 早退点定位到指令级

从 `0x297890` 起跑，最后几条指令落在：

```
0x3a4e14: paciasp                       ; 函数级静态初始化守卫
0x3a4e2c: ldarb w8, [x0]                ; x0 = guard (0x466a30)
0x3a4e30: cbz  w8, #0x3a4e3c
0x3a4e40: adrp x0, #0x466000
0x3a4e44: add  x0, x0, #0xa30
0x3a4e48: bl   #0x3c06f0                ; PLT → GOT 0x3e85f0
0x3c06f0: adrp x16, #0x3e8000
0x3c06f4: ldr  x17, [x16, #0x5f0]
0x3c06fc: br   x17
```

`0x3e85f0` 的重定位符号是 **`pthread_mutex_lock`**：库在执行 `__cxa_guard_acquire` 式的一次性初始化，锁对象与后续全局状态在裸模拟环境里没有真实语义。

### 20.2 结论

- 缺的不是桩的调用约定，而是**运行时**：TLS（`tpidr_el0` 的 key）、pthread 原语、堆对象、以及 MetaSec 自己的 MSManager 初始化链，都要么给真实实现、要么从真机快照搬；
- 试过把运行中进程的 `.data/.bss` 快照灌进模拟器（3,299 个模块内指针已重定位），但 `*(0x3ecc00)` 指向**堆对象**，跨进程搬不过去，跳表基址因此失效；
- ⇒ 「在模拟器里跑出真签名」= 重建一个够用的 Android 运行时子集，**以周计**。

### 20.3 摆在面前的两条路

| 路线                                | 现状                                            | 代价              | 风险                            |
| ----------------------------------- | ----------------------------------------------- | ----------------- | ------------------------------- |
| A. App 预言机（`signer/signer.py`） | **已端到端跑通**（§11.10：搜索 200 + 数据完整） | 需常驻设备/云手机 | 依赖 App 存活，不是「纯浏览器」 |
| B. 模拟器完整复现                   | 入口、跳表、handler 全部解出；缺运行时          | 以周计            | 版本升级可能重来                |

纯浏览器要的是 B，但 B 已经不是「再推一轮」的量级。这个取舍按 epic 的规矩需要维护者拍板。

## 21. 更正 §19/§20：载入器漏掉 `.rela.plt`，之前的「未就绪」是假象（2026-12-02）

结论：§19.1 的「12,699 条指令、0 JNI、0 外部调用、返回空 `.bss` 对象」和 §20 的「库内部状态没建立、直接走未就绪分支」**都不成立**。v1 载入器只应用了 `.rela.dyn`，135 条 `JUMP_SLOT` 从未写进 GOT；第一次外部调用就跳进了 0x0，被脚本误判成「正常返回」。

### 21.1 根因（可直接复算）

`readelf -d libmetasec_ml.so` 给出两组重定位表：

```
RELA      0x1d60      RELASZ   407976 (0x639a8)   ← .rela.dyn
JMPREL    0x65708     PLTRELSZ 3240   (0xca8)     ← .rela.plt（135 条 JUMP_SLOT）
```

v1 的 [emul.py](/root/hg-data/emu/emul.py) 写死 `rela_off=0x1D60, rela_sz=0x639A8`，区间终点正好是 `0x65708`——**`.rela.plt` 一条都没读到**。于是：

1. `.got.plt` 里 `pthread_mutex_lock` 的槽位保持 0；
2. `0x3c06f0` 的 PLT 桩执行 `ldr x17,[x16,#0x5f0]` 拿到 0，`br x17` 跳到 0x0；
3. v1 的 hook 用 `if address < 0x1000: emu_stop()` 结束运行，把「跳到空指针」当成了「函数返回」；
4. 返回时 `x0` 里仍是调用前装入的互斥锁地址 `0x466a30`，被读成「返回的 `.bss` 对象」。

§16 的跳表、§17 的间接跳转、§18 的 ctor 结论不受影响，但 §19/§20 的「运行时缺失」判断是这条链上的误读。

另外两个同时修掉的缺陷：

- **JNI 函数表索引中段偏 1**：v1 的 `IDX` 把 `NewStringUTF` 记成 168（实际 167）、`GetByteArrayElements` 记成 185（实际 184）；`RegisterNatives=215` 与库里 `0x6b8` 的调用一致，可作为锚点交叉校验。即使 GOT 修好，这几位也会让 JNI 语义错位。
- **返回哨兵与空指针不可区分**：v1 把 `LR` 设成 0 当「返回」，任何 `br` 到 0 都被当成正常结束。v2 改用 `RETURN_ADDR=0x0FFF0000` 作为 `emu_start(until=...)` 的退出点，跳 0 会作为 `UC_ERR_FETCH_UNMAPPED` 报出来。

### 21.2 v2 载入器做了什么

`/root/hg-data/emu/emul.py`（v2）：

- 从 `PT_DYNAMIC` 取 `DT_RELA/DT_RELASZ` **和** `DT_JMPREL/DT_PLTRELSZ`，两张表都应用；
- 未定义符号按 **符号名** 分配独立 `ret` 桩（237 个），执行到桩时在 Python 里按名字实现语义（malloc/memcpy/pthread_*/JNI 之外约 40 个 libc 入口，未实现的默认返回 0 并记账）；
- `.init_array` 从 `DT_INIT_ARRAY/DT_INIT_ARRAYSZ` 读，不再写死 `0x3e80c0`；
- 196 处 `svc #0`：unicorn 2.1.4 没有 `UC_ARM64_INS_SVC`，在 code hook 里跳过并把 `x0` 置 -1（fail-closed，记日志）；
- `pthread_cond_wait` 超过 2000 次直接中止，避免把「等初始化」的空转当成 10 分钟超时。

JNI 侧 `/root/hg-data/emu/jni_shim.py` 补齐了 `GetObjectClass/FindClass/GetMethodID/CallObjectMethodV/NewObjectArray/SetObjectArrayElement/ExceptionCheck` 等，并把 `String.getBytes` 实现成「取 C 串 → 造 byte[]」，这样库里的 Java 反射辅助函数才能在裸跑里走通。

### 21.3 复跑结果（本机，2026-12-02）

```
cd /root/hg-data/emu
/root/venv-rev/bin/python emul.py          # 载入器自检
/root/venv-rev/bin/python run_native.py    # 解密 + init + GET 签名
```

| 检查项         | 结果                                                                                                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 重定位         | relative 16891 / **jump_slot 135** / glob_dat 4 / abs64 104 / other 0                                                                                                                                                   |
| GOT 未绑定槽位 | **0**（v1 时 `.got.plt` 整片为 0）                                                                                                                                                                                      |
| 桩符号         | 237                                                                                                                                                                                                                     |
| `.init_array`  | 16/16 正常返回；实际调用 `pthread_mutex_lock/unlock` 25 次、`malloc` 68、`pthread_getspecific` 86、`pthread_once` 2、`memcpy` 12、`clock_gettime` 3、`strtol/strlen/memset/getauxval/syscall/__cxa_atexit` 等，共 21 类 |
| XOR 助手回归   | `sub_17D5A4` 输出与手算逐字节一致（`02de2410…15000000`，key 的 0 字节处截断）                                                                                                                                           |

**op `0x01000001`（字符串解密）端到端跑通**，与 §13.3 的 frida 预言机同参同结果：

```
k3.a(0x01000001, 0, 0, "3b346d", {42,116,84,80})  ->  "http"
```

执行路径：`NewStringUTF("utf-8")` → `EnsureLocalCapacity` → `GetObjectClass(key)` → `GetMethodID("getBytes")` → `CallObjectMethodV` → `GetArrayLength(6)` / `GetByteArrayRegion(0,6)` → 读 payload（4 字节）→ `NewStringUTF("http")`；返回的句柄读回即 `http`。共 18 次 JNI 调用、10 次 `malloc`，没有异常。

⇒ **库内部的上下文对这条命令是够用的**，§19.2「初始化状态没建立所以直接返回」被直接推翻；真正缺的只是 JNI 反射层，而它已经补上。

### 21.4 初始化的新边界

- **`0x05000001` 现在能跑完**（返回 0，不崩）。它调用 `GetArrayLength`/`FindClass`/`GetObjectRefType`/`NewGlobalRef`/`DeleteLocalRef`，外部走 `gettid`、`__system_property_find`、`__errno`。
- 前提是先把库缓存的对象塞进 `.bss`：`0x3e8368` 是 `R_AARCH64_RELATIVE → 0x460c40`，该槽存的是 **`JavaVM*`**（不是 `JNIEnv*`，见 §22.1）。裸跑时它是 0，`0x29825c` 处会崩；写入假 JavaVM 后即通过。
- **`0x03000001`（GET 签名）**：`ctx=0` 时直接返回 0；给一段已映射的空白 ctx 同样返回 0。§21 初版把 `0x1851d4` 说成「ctx 参数表」是错的——那是 VM 寄存器文件里的间接读（§22.3），崩溃点是 `[ctx+0x18]` 未映射。
- `ctx` 就是 Java 侧 `h5.f462667a` 那个 `long`，由 native 在 SDK 初始化时回调 `h5.a(long)` 写入（`a3.b(long)`）。裸跑里这个回调对象没有注册，所以拿不到有效句柄。

### 21.5 修正后的代价判断

§20.3 的「在模拟器里跑出真签名 = 重建一个够用的 Android 运行时，以周计」需要下调：

- 运行时子集（重定位、ctor、libc/pthread、JNI 反射、字符串解密）**已经能跑**，不再是缺口；
- 剩下三件事按依赖排序：
  1. **ctx 结构体**：从 `h5.a(long)` 的回调现场（真机 frida 或 `RegisterNatives` 后的 Java 对象）拿到句柄，或逆向 `0x1851d4` 之前那张参数表的初始化，得到 80+ 设备参数的布局；
  2. **Java 回调注册**：`a3`/`h5` 与 `NetworkParams` 的回调对象，决定 init 能否返回可用句柄；
  3. **`svc #0` 语义**：现在 fail-closed，签名链路若真的 `open/read/ioctl`（读 `/proc`、`/system`）需要按 syscall 号补实现。

真机侧的 A 路线（App 预言机）仍是唯一端到端可用的签名来源；B 路线从「以周计」变成「补 ctx + 回调 + 少量 syscall」，但依旧不是「再推一轮」的量级。

## 22. JavaVM / GetEnv 与 ctx 的真实边界（2026-12-02 续）

§21.4 里「`0x460c40` 存 `JNIEnv*`」「`0x1851d4` 是 ctx 参数表」两处都不准确，本节按实测更正。

### 22.1 `.bss 0x460c40` 存的是 `JavaVM*`

`0x3e8368` 是 `R_AARCH64_RELATIVE → 0x460c40`，`0x460c40` 里存一个指针。`0x2982f8` 的 helper 这样用它：

```
x9 = *(0x3e8368)        ; -> 0x460c40
x0 = *(x9)              ; 缓存的 JavaVM*
cbz x0, ret             ; 未初始化就直接返回
x8 = *(x0)              ; 接口表
x8 = *(x8 + 0x30)       ; slot 6
blr x8                  ; (vm, &env, 0x00010006)
x0 = *(sp)              ; GetEnv 写回的 JNIEnv*
```

`slot 6 + (vm, void** penv, jint version=0x10006)` 正是 **`JNIInvokeInterface::GetEnv`**（JavaVM 表：3 Destroy / 4 Attach / 5 Detach / 6 GetEnv / 7 AttachAsDaemon）。

反证：把 `ENV_STRUCT`（JNIEnv）塞进 `0x460c40` 时，slot 6 落到 JNI 表的 `FindClass`，于是日志里出现「FindClass 收到一个栈指针 / 空串」——那其实是 GetEnv 被当成了 FindClass。换成假 JavaVM 并实现 GetEnv 后，每次 `a()` 入口稳定 3 次 `GetEnv`，JNI 序列恢复成正常形状。

### 22.2 `JNI_OnLoad` 在假 VM 下必然 abort

`0x2a5194` 在 4 次 `GetEnv` 之后走到 `0x3a51ac → abort()`（前面是 `android_set_abort_message` / `vasprintf` / `syslog` 这条日志路径，`0x3c0e60` 是它的 PLT 桩）。裸跑不需要它：库每次入口自己 `GetEnv`。`run_native.py` 默认跳过 `JNI_OnLoad`，跳过之后 `EXT.errors` 为空。

### 22.3 §21.4 更正：`0x1851d4` 不是 ctx 参数表

- `0x188fb8` 把 `x4` 设成 `sp+0x40`，它是 **VM 的寄存器文件**，不是任何结构体；
- `0x1851d4` 的 `ldr x15,[x16,x17]` 中，`x16` 来自寄存器文件里的一个槽，槽里恰好是传进来的 `ctx`；
- 用内存 hook 观察一段 4 KiB 全零 ctx：整个 GET 签名只访问 `[ctx+0x18]` 一次（读，来自 `0x1851d4`），其余读写为零。

⇒ 之前的崩溃是「`ctx+0x18` 未映射」，不是「参数表为空」。ctx 是一个不透明的运行时对象，VM 按程序算出的即时索引去读它，不是设备参数数组。

### 22.4 GET 签名对 ctx 的依赖（实测）

| ctx                                | 行为                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`                                | 返回 0，0 次 JNI                                                                                                                                                               |
| `0x51000000`（映射的空白页）       | 返回 0，只读一次 `[ctx+0x18]`                                                                                                                                                  |
| init 之后 `.bss` 引用的 6 个堆对象 | 5 个返回 0；`0x50000930` 走 19 次 JNI（`NewStringUTF` / `GetObjectClass` / `GetMethodID` / `CallObjectMethodV` / `GetArrayLength` / `GetByteArrayRegion`）后在 `0x18be80` 死掉 |

`0x18be80` 的序列是 `ldp x1, x8, [x0]; mov x0, x8; br x1`——一次虚派发。进入时 `x0 = 0x100fee08`（栈上），`[x0] = 0`、`[x0+8] = 0x18`，即一个 `{fn=0, arg=0x18}` 的调用包装，`fn` 本应在初始化期写入。`ctx=0x50000930` 的 `[ctx+0x18]` 指向堆对象 `0x50001b30`（首字是 `.rodata` 指针 `0x3c4f28`），与这次派发不是同一个东西。

⇒ ctx 是 SDK 初始化期构造的**运行时对象**，签名路径会经由 `{fn, arg}` 包装回调 Java；裸跑里这个包装的 `fn` 始终是 0。我们只给了 class/method 句柄，没有给这种包装对象的派发器。

### 22.5 顺带修掉的 shim 缺陷

`call_native_a` 每调用一次就往 uc 上挂一个 `UC_HOOK_CODE` 且从不摘除，导致第 N 次调用时每个 JNI 桩被派发 N 次（init 的 JNI 计数翻倍、`0x06000001` 出现十万级 `GetObjectArrayElement`）。已改成 `hook_add` / `finally: hook_del`。空 `String[]` 传给 `0x06000001` 仍会大量轮询数组元素（数组越界语义没实现），暂不追。

### 22.6 下一步（依赖顺序）

1. **Java 对象包装派发**：`GetObjectClass` / `GetMethodID` 返回的句柄，其首字段应指向一个可调用的桩（或识别 `0x18be80` 的 `{fn, arg}` 约定），否则拿到 ctx 也走不过去；
2. **拿真 ctx**：真机 frida 在 `h5.a(long)` 回调现场取句柄，dump 它指向的对象图（init 的 6 个堆对象就是线索）；
3. `svc #0` 语义仍 fail-closed，签名路径目前还没走到它，暂不阻塞。

## 23. SDK 初始化跑通：拿到真 ctx，签名链路已进到原生内部（2026-12-02 深夜）

§22 的「签名需要运行时 ctx、裸跑拿不到」已被推进一步：按 `i3.java` 的真实初始化序列重放，`0x04000001` 返回 true、`0x04000002` 返回原生堆上的 ctx，`0x03000001` 能带着它跑完 20 次 JNI 并产出签名物料。

### 23.1 真实初始化序列（来自 `i3.java`，jadx 单类反编译）

| 步骤 | Java 侧                       | native 调用                                | 作用                                                                                         |
| ---- | ----------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 1    | `i3.b(context, "metasec_ml")` | `k3.a(0x01000003, 0, 0, null, Context)`    | 把 applicationContext 交给 native（`GetObjectRefType`/`NewGlobalRef`/`DeleteLocalRef` 缓存） |
| 2    | `i3.c()`                      | `k3.a(0x04000001, 0, 0, configJson, null)` | 初始化，返回 Java `Boolean`                                                                  |
| 3    | `i3.a(appID)`                 | `k3.a(0x04000002, 0, 0, null, null)`       | 返回 Java `Long`，即后面签名用的 ctx 句柄                                                    |

`configJson` 是 `u2.toNativeValue()` 的 `JSONArray`，顺序固定：

```
[appID, subAppID, sdkID, license, sdkVersion, channel, deviceID, bdDeviceID,
 installID, sessionID, clientType, ovRegionType, collectMode, fetchedDid, origin,
 [customInfo k,v...], [advanceInfo k,v...]]
```

红果的取值（静态可得）：`appID="8662"`、`license="10CS/42gNk…LK7ezON"`（`e3.java`）、`sdkVersion="v04.10.03.04-bugfix"`、`clientType=0`、`collectMode=99999`、`ovRegionType=-1`。

> §22 之前用空数组调 `0x05000001`，方向是错的：真正的初始化是 `0x04000001`，`0x05000001` 只是配置命令。

### 23.2 两个把初始化卡死的 shim 缺陷

1. **`cstr` 截断在 256 字节**：`JniShim.cstr` 是单次 `mem_read(p,256)`，而 configJson 约 390 字节。native 通过 `getBytes` 拿到的是 256 字节的截断 JSON，解析必失败。改成按 256 字节分块读到 NUL。
2. **`NewGlobalRef` 未实现**：native 缓存 `java.lang.Boolean` / `java.lang.Long` 的 class 时走 `GetObjectRefType → NewGlobalRef → DeleteLocalRef`，`NewGlobalRef` 返回 0 导致 class 缓存为 null，于是 `GetStaticMethodID("valueOf")` 被跳过、返回 null。补成「返回入参对象」，并补 `GetObjectRefType=1`、`IsSameObject`、`DeleteGlobalRef`。

另外补了 `GetStaticMethodID`(113)、`CallStaticObjectMethodV/A`(115/116) 与 AAPCS64 `va_list` 解码（`__gr_top + __gr_offs` 取第一个可变参数），`Long.valueOf` / `Boolean.valueOf` 才能取到真实数值。

### 23.3 实跑结果

```
cd /root/hg-data/emu
/root/venv-rev/bin/python sign_probe.py
```

| 阶段                      | 结果                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0x01000003` + Context    | 返回 0，缓存 Context                                                                                                                               |
| `0x04000001` + configJson | 3.0s，51 次 JNI、885 次 malloc、3 次 `pthread_create`，返回 **Boolean=true**                                                                       |
| `0x04000002`              | 返回 **Long=0x50007a50**（原生堆对象，即 ctx）                                                                                                     |
| `0x03000001` + ctx + URL  | 20 次 JNI，产出 `d8b674543fc0b023b69f6a3f5a0f287d458ea204`（40 位十六进制，设备标识）与 `-269476040-167774bf518c11948aa0784351ccf5a9` 这类签名物料 |

### 23.4 当前唯一剩下的洞

签名在 `0x18bf78` 处调用栈上的闭包失败：

```
0x18bf78: ldp x9, x1, [x0, #0x10]
0x18bf7c: ldp x10, x8, [x0]
0x18bf80: ldr x2, [x0, #0x20]
0x18bf84: ldr w3, [x0, #0x28]
0x18bf88: mov x0, x9
0x18bf8c: blr x10          ; x10 = [closure] = 0
```

闭包由 `0x186550` 从 VM 寄存器槽按 {fn, userdata, arg0..arg3} 逐字段写出，本次是

```
{ fn=0, userdata=0x100ff620, arg0=0x50007ae0, arg1=0x100fe980, arg2=0x100fe970, arg3=0x138 }
```

`arg0` 指向一个原生对象，其字段是 `0x3d4910 / 0x17a970 / 0x17a99c / 0x17a9a0 …`。⇒ 这个闭包既不是 JNI 方法句柄，也不是 §22 里那个 `{0,0x18}` 包装；它是初始化期应当由 Java 侧注册进来、或由 `JNI_OnLoad` 填入的函数指针。`JNI_OnLoad` 在假 VM 下会走 libc++abi terminate（`0x3a51ac`），拿不到它填的表。

硬补一个 `ret` 桩能越过这一处，但紧接着会在 `0x272ec0` 读到垃圾（`0x10102464c457f`，ELF 头形状）——说明返回值语义不对，不能靠打补丁糊过去。

### 23.5 下一步

1. 用写断点定位「谁把 0 写进那个 VM 槽」：`0x186550` 的源槽是 `x4+x0*8 == 0x100ff6c0`，最后一次写来自 `0x1851dc` 的 `ldr x15,[x16,x17]`（间接读），读出的值就是 0。继续沿链追：`0x100fe6a0 → 0x500140a0 → 0x3ecec8 → 0x295bcc → 0x3d4910 → 0`。
2. `readelf -r` 显示 `0x3d4910/18/20/38/40/58…` 是 `R_AARCH64_RELATIVE`（指向 `0x284888` 等函数），而 `0x3d4928/30/48/50/68/70` 在文件里就是空槽、**没有重定位**。⇒ 它是**静态 vtable**，空位是纯虚/可选槽，不是「等初始化填的注册表」；VM 读到 0 说明它查的是该类没实现的那个方法——要么我们传给它的对象类型不对，要么该方法确实要由 Java 侧对象补上。下一步是用 `UC_HOOK_MEM_READ` 在 `0x1851d4` 记下**实际访存地址**，确定是哪一个槽、属于哪个对象。
3. 若该槽由 `JNI_OnLoad` 填：需要让 `JNI_OnLoad` 不在假 VM 下 terminate —— 目标是把「libc++abi: %s」的异常点找出来（`__cxa_throw` 是静态链进库里的，可在 throw 落地处下断）。
4. 备选：真机 frida 在 `h5.a(long)` 回调现场取 ctx 并 dump 对象图，与本模拟器里 `0x50007a50` 逐字段比对，缺什么补什么。

## 24. 第一轮定位结果：空槽是 C++ 基类的表项，不是「等注册的回调表」（2026-12-03）

> **更正（2026-12-03，独立评估 + 复核）：本节 24.1–24.3 有多处事实错误，结论已被 §25 推翻。**
> 保留原文作过程记录，实际结论以 §25 为准：
>
> - `UC_HOOK_MEM_READ` 的回调参数 `value` 在 Unicorn 2.x 读钩子里恒为 0，§24.1 的表格是把钩子参数当成了内存值，除最后一行外都不可信；
> - `0x284888 / 0x284c3c / 0x284ed8` 是 **D1 析构函数**，不是构造函数（真正的构造函数是 `0x284780 / 0x284c14 / 0x284eb0`）；
> - `0x3d4910` 只有 **3 个槽**，`0x3d4928/30` 是下一张表 `0x3d4938` 的 ABI 表头（offset-to-top / RTTI 均为 0），不是它的 slot 3/4；
> - `0x18bf78` 的真实指令从 `str x30,[sp,#-0x10]!` 开始，`blr x10` 在 `0x18bf90`，`x8` 是 AAPCS64 的 sret 指针。

按 §23.5 跑了内存读断点，结论要再修正一次。

### 24.1 实测

在 `0x1851d4` 挂 `UC_HOOK_MEM_READ` 记录实际访存地址，签名链最后几条读是：

```
[0x100ff630] -> 0
[0x100ff638] -> 0
[0x100fe910] -> 0
[0x3ecec8]   -> 0
[0x50007ae0] -> 0
[0x3d4930]   -> 0     ; x16=0x3d4910, x17=0x20
```

即空值来自 `[0x3d4910 + 0x20]`，也就是那张表的 **slot 4**。

### 24.2 那张表是对象的 vptr 表

`0x284888` 是构造函数，开头就是：

```
adrp x8, #0x3d4000
add  x8, x8, #0x910
str  x8, [x19], #0x20      ; obj->vptr = 0x3d4910，x19 += 0x20（次基类在 +0x20）
```

同一族里 `0x284c3c` 把 vptr 写成 `0x3d4938`。所以 `0x3d4910` 是**基类的 vptr 表**，`slot 3/4`（`0x3d4928/0x3d4930`）在文件里就没有重定位，是空槽。

### 24.3 两种解释，都必须用真机区分

1. **调用点用错了表**：VM 把这个表项当函数指针跳，但该槽对基类本来就是空的，说明当前对象应为派生类（vptr `0x3d4938`），构造时却按基类建了；`0x3d4938` 的 slot 4（`0x3d4958`）是有值的（`0x284ed8`）。
2. **VM 把常量当成了指针**：`0x3d4910` 是描述符程序里的常量池地址，`+0x20` 读到 0，被当成目标地址。

两种都和「设备指纹 / Java 侧回调」无关：把 `deviceID` / `installID` / `fetchedDid` 换成上一步自己算出的 40 位十六进制值重跑，`init` 仍然是 true、`0x04000002` 仍然给 ctx，签名仍停在同一个空槽。⇒ 不是缺设备字段。

### 24.4 取舍建议

| 路线                                | 现状                                              | 还要投入                           | 风险              |
| ----------------------------------- | ------------------------------------------------- | ---------------------------------- | ----------------- |
| A. App 预言机（`signer/signer.py`） | 端到端可用（§11.10）                              | 0                                  | 要常驻设备/云手机 |
| B. 模拟器纯离线签名                 | init + ctx + 部分签名物料已跑通；卡在 vtable 空槽 | 需要真机 trace 做差分，1～3 天量级 | 版本升级重来      |

建议：**B 停在当前成果**（离线 init、ctx 获取、JNI 反射层、字符串解密都已可复现），14.2 先用 A 路线开工；若维护者愿意再投一轮，下一步必须是**真机 trace 同一 op 的 VM 路径**，与本模拟器逐指令比对，而不是继续在宿主机上猜。没有真机差分，这条链的剩余部分只能靠试错，出错的签名会静默污染接口。

## 25. 更正与突破：ctx 类型错配，换对对象后签名 op 跑通（2026-12-03）

独立评估（gemini-4-neon）指出 §24 的结构性错误，复核全部成立；按它给的第一个证伪实验重跑，`0x03000001` 已经能完整返回 `String[]`。

### 25.1 §24 的错误（逐条复核结果）

| §24 的说法 | 实际 | 复核方式 |
| --- | --- | --- |
| `0x284888` 是构造函数，`str x8,[x19],#0x20` 证明 vptr 写入 | `0x284888` 是 **D1 析构**；构造函数是 `0x284780`（`str x9,[x0],#0x20` 后复制字段并 `b 0x2729e0`） | 反汇编 `0x284780/0x284888`；`0x284998` 先 `bl 0x284888` 再 `b 0x3a2108`（PLT→`free`），是 D0 |
| `0x3d4910` 的 slot 3/4 = `0x3d4928/0x3d4930`，为空 | `0x3d4910` 只有 3 个槽（`0x3d4910/18/20`）；`0x3d4928/30` 是下一张表 `0x3d4938` 的 16 字节 ABI 头（`offset-to-top=0, RTTI=0`） | `readelf -r`：`0x3d4910/18/20`、`0x3d4938/40`、`0x3d4958/60` 各有重定位，`0x3d4928/30/48/50` 无 |
| `0x3d4938` 的 slot 4 = `0x284ed8` | `0x3d4938` 只有 2 个槽（`0x3d4938/40`）；`0x3d4958` 是第三张表的 slot 0 | 同上 |
| `[0x3d4910+0x20]` 读到 0 说明「基类 vs 派生类」 | 是**越界读**：3 槽表的 +0x20 落在下一张表的 RTTI 槽（`-fno-rtti` 恒 0） | 表边界 + 内存实值 |
| §24.1 的读取表 `-> 0` | Unicorn 2.x 读钩子的 `value` 参数恒为 0；实际值需 `mem_read` | 实测 `[0x50007ae0]=0x3d4910` 等 |

另有三处小错：`0x18bf78` 少了首条 `str x30,[sp,#-0x10]!`、`blr x10` 在 `0x18bf90`、`x8` 是 sret 指针；§23.3 把 `d8b674…` 与 `-269476040-…` 归给 `0x03000001` 也不对——它们是 `0x04000001` 阶段 `NewStringUTF` 的产物（sign 阶段只再调 3 次 `NewStringUTF("utf-8")`）。

### 25.2 正确的解释：ctx 对象类型错配

`0x03000001` 期待的对象在 `[ctx+0x18]` 放一个 **≥5 槽**的 vtable，slot 4 的签名是 `sret(x8) fn(this, x1, x2, w3)`。而 `0x04000002` 返回的 `0x50007a50`，其 `+0x18` 是 3 槽容器（vptr `0x3d4910`），必然越界读到下一张表的 RTTI 零槽。

正确的对象在 init 后的堆里就有：`[ctx+0x18]` 指向 `vptr=0x3d67a0`（6 槽），slot 4 = `0x2a80a4`，序言为

```
0x2a80c4: str  w3, [sp, #0x24]
0x2a80c8: mov  x19, x8
0x2a80cc: stp  x1, x2, [sp, #0x10]
```

与 `0x18bf90` 传出的 `(x0, x1, x2, w3, x8)` 完全吻合。⇒ 不是缺注册表、不是常量误当指针，是**传错了 ctx 对象**。

### 25.3 实跑：签名 op 完整返回

以 `0x5000afc8` / `0x5000bc90` 作为 ctx 调 `0x03000001`（URL 为 `api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/search/page/v1/?query=x`）：

| ctx | 结果 | JNI | 耗时 |
| --- | --- | --- | --- |
| `0x5000afc8` | 返回 `String[]`，`err=None` | 78 | 0.6s |
| `0x5000bc90` | 返回 `String[]`，`err=None` | 59 | 0.5s |

返回内容：

```
["X-Neptune", "269469664|<二进制>"]
```

`X-Neptune` 正是 §13.2 解出的运行期字符串之一，说明已进入真实的签名子系统。二进制尾巴疑似 jstring/字节缓冲处理仍有瑕疵（`emul.py` 的 `h_vsnprintf = h_snprintf` 未按 AAPCS64 解 `va_list`，会把栈指针字节混进字符串）。

### 25.4 现在的状态与下一步

- 已确认：`0x03000001` 在模拟器里可完整执行并返回 header 数组，前提是传入**正确类型的 ctx**；
- 未确认：真实 App 传给 `0x03000001` 的 `ctx` 是哪一个（`h5.f462667a` 的来源仍需与 `i3.a` 对照），以及为什么返回里只有 `X-Neptune` 而没有 `x-helios`/`x-medusa`（可能需要正确的设备参数或不同的 URL 归一化）；
- 下一步：① 修 `h_vsnprintf` 的 `va_list` 语义；② 用抓包里的真实 URL 与 headers 复跑，对比返回；③ 在 `0x04000001` 后打印 6 个候选 ctx 的构造 PC，确认哪个是 Java 侧拿到的那个。

## 26. 离线原生签名跑通：`0x03000001` 返回完整 header 集（2026-12-03）

### 26.1 两个修正

1. **`va_list`**：`emul.py` 里 `h_vsnprintf = h_snprintf` 是把 `va_list` 指针当参数用，格式化出的字符串尾部会混进栈字节。改为按 AAPCS64 解 `va_list`（`gr_top + gr_offs` 起、每个 GP 参数 +8），并补 `__vsnprintf_chk` / `__vsprintf_chk` 的正确参数位。
2. **ctx 选择**：不再用 `0x04000002` 的返回值。初始化后扫描堆，找 `[p+0x18]` 指向的对象的 `vptr == 0x3d67a0`（6 槽，slot 4 = `0x2a80a4`，`sret(x8) fn(this, x1, x2, w3)`）。本次是 `0x5000aa38`；同一轮里有 3～6 个结构相同的候选，只有真正被初始化过的那个能跑完全程。

### 26.2 实跑

输入：`/root/flows/083905_POST_…comment_list….json` 的真实 URL + 该请求的全部 header（name/value 数组）。

```
op=0x03000001 sub=0 ctx=0x5000aa38 url=<抓包 URL> headers=<抓包 header 对>
ret = String[]，err=None，922 次 JNI，26.2s
```

返回（节选）：

```
X-Argus    APFTZQ==
X-Gorgon   8404a01b0000ddfdb16decaed42c6843c9c9971080aeff0ec72e
X-Helios   NBIAAD9ZCQtjGBxa5K7Q1JhHGTG9UpEM1kwLcQUF7Mat2KPy
X-Khronos  1700000000
X-Ladon    52uSSg==
X-Medusa   BfFTZS26HK9JhF4mP0T9SSKcnzM0EgABCooUGgAA…（长 base64）
```

### 26.3 与真机抓包对比

| 项 | 抓包 | 模拟器 | 说明 |
| --- | --- | --- | --- |
| header 名与顺序 | `x-helios`/`x-medusa`/`x-argus`/`x-gorgon`/`x-khronos`/`x-ladon` | 同名（首字母大写） | 结构一致 |
| `X-Khronos` | 时间戳 | `1700000000` | 我们用固定的 `time()` |
| `X-Helios` | `A3jYeUqs…`（48 字符） | `NBIAAD9Z…`（48 字符） | 设备参数不同 → 值不同，长度/形态一致 |
| `X-Medusa` | 长 base64，尾部 `//////8AAA==` | 同尾部 | 结构一致 |

⇒ 这不是「碰巧跑通」：返回的是同一套签名器对**合成设备上下文**产出的真实签名。

### 26.4 意义与边界

- **已达成**：不接设备、不跑 App，宿主机上离线生成 `x-helios` / `x-medusa` 等全套 header；输入是（init config、ctx、URL、header 集）。
- **还不是纯浏览器**：产物是原生执行，不是 JS/WASM。要实现「插件内直接签名」，仍要把算法搬成可在浏览器跑的代码。
- 下一步（按价值排序）：
  1. 固定设备参数（把 init config 的 deviceID/installID 等换成常量），确认同一输入两次输出一致，再改 URL 单字符做差分，确定签名的输入面；
  2. 用 trace 记录签名期间实际执行的 `.text` 区间与调用序列，判断算法是否只是「若干哈希 + 拼接」，能否抽出可移植实现；
  3. 如果 2 不成立，退而求其次：把该离线签名器作为生成侧工具（开发期/离线），插件侧仍走设备或换成只依赖 Web 接口的范围。

## 27. 输入面：Helios 与 URL 无关，Gorgon 绑定 URL 且逐次变化（2026-12-03）

用 `sign_offline.py` 做差分，得到几条对「纯浏览器实现」很关键的结论。

### 27.1 复现性

- **跨进程**：两次独立启动、同一输入，`X-Helios` / `X-Gorgon` / `X-Medusa` 完全一致 ⇒ 默认执行是确定性的。
- **同进程重复同一 URL**：`X-Helios` / `X-Khronos` / `X-Argus` / `X-Ladon` 不变，`X-Gorgon` / `X-Medusa` 变 ⇒ 这两项带调用计数器或随机状态。

### 27.2 URL 敏感性（同进程，固定 ctx 与 header）

| 改动 | `X-Helios`（48 字符全串） | `X-Gorgon` |
| --- | --- | --- |
| `query=x` → `query=y` | **不变** | 变 |
| `/tab/v` → `/tab/w` | **不变** | 变 |

⇒ `X-Helios` 是**设备/会话级常量**，不绑定 URL；`X-Gorgon` 覆盖完整 URL，并且每次调用都会变。`X-Khronos` 是我们固定的 `time()`（`1700000000`）；`X-Argus`/`X-Ladon` 对该 ctx 是常量（`APFTZQ==` / `52uSSg==`）。

### 27.3 对纯浏览器方案的含义

- 需要搬进浏览器的只有两类：
  1. **设备常量**：`Helios` / `Medusa` / `Argus` / `Ladon` —— 依赖 ctx 里的设备字段，与 URL 无关或弱相关，可以先离线算一次当常量用；
  2. **按请求计算的**：`Gorgon`（覆盖 URL + 计数/时间）与 `Khronos`（时间）。
- `X-Gorgon` 的形态（`8404` + 20 字节十六进制）与公开的 X-Gorgon 家族一致；下一步应先判定它是否就是「时间 + URL 的 MD5 类哈希」，若是，JS 侧可以先实现 Gorgon，Helios/Medusa 用离线预计算常量，纯浏览器方案即具备可行性。
- 该判定可以完全在宿主机做：固定 ctx 与时间，改 URL 的单个字符，观察 Gorgon 的哪些字节变化；再用候选哈希（MD5/SHA1 + 已知盐/参数顺序）去拟合。

## 28. Gorgon 的构造点：运行期拼接的 ASCII 串，不是 URL 的 SHA1/MD5（2026-12-03）

### 28.1 已定位

- 签名返回的每个 header 都在 `0x2a1294`（`ldrb w9,[x23,x8]` / `0x2a1298 strb w9,[x21],#1`）逐字节拼进输出缓冲：先写名字（`X-Gorgon`），再写值。
- `X-Gorgon` 的值（52 字符，例：`840430780000bc87e68c57dd88e024175bf755deef046e01e010`）先被写到堆缓冲 `0x50017a00`，再 `memcpy` 到 header 表（`0x50017b10`），最后 `NewStringUTF`。
- 写入是逐字节 `strb`（54 次），说明它是**运行期拼出来的 ASCII**，不是把二进制摘要原样搬出来。

### 28.2 已排除

把 `8404` 之后的 20 字节当作摘要，用 URL / path+query / host+path / URL+UA / URL+Khronos 分别试 SHA1、MD5、SHA256，**全部不匹配**；在堆里按 20 字节二进制搜索该摘要也不存在。⇒ 尾巴不是「URL 的简单哈希」。

### 28.3 下一步（具体到地址）

1. 在 `0x2a1294` 记录每次 append 的 `(x23, w11, x21)`：区分「写 header 表」与「写 0x50017a00」，前者只给出成品，后者才是分段拼接现场；
2. 对写入 `0x50017a00` 的那几次 append，前一段的来源（`x23`）就是被 hex 编码的二进制块或子串，顺着它找到摘要/加密函数的输出缓冲；
3. 若第 2 步拿到的仍是「已 hex 的子串」，改在 `0x2a125c`（`adrp x7,#0xa5000; add x7,#0x6ac; mov w6,#0x20`，疑似格式/表格基址）前后下断，确认它是 `%02x` 还是自定义表。

### 28.4 现状判定（纯浏览器）

- 原生侧：**已能离线产出完整 header**（`sign_offline.py`），但单次 16–140 s，且依赖宿主机的 Unicorn；
- 浏览器侧：**仍不可行**。缺的是 Gorgon/Helios/Medusa 的算法本体，不是参数；
- 在拿到算法前，任何「纯浏览器」实现都只能调 Web 接口（无签名取链、搜索被拦、只有预览集），不能替代 App API。

## 29. Gorgon 构造链追到 VM 边界（2026-12-03）

### 29.1 已还原的调用链

在 Gorgon 值缓冲 `0x50017910` 的第一次写入（`0x26dea0`，字符串构建器 append）处走 `x29` 帧链：

```
#0 0x1a7a20  bl  0x26f594      ; 构建器入口
#1 0x2b1f88  bl  0x1a6214
#2 0x1804d8  blr x8           ; 间接调用（VM）
#3 0x2adb84  bl  0x17dafc     ; 描述符分发器
#4 0x2a877c  blr x24          ; C++ 虚调用
#5 0x18bf94  blr x10          ; 签名主链
#6 0x188fd0  bl  0x17dafc
#7 0x0fff0000                 ; 我们的 RETURN_ADDR
```

⇒ Gorgon 不是由一个普通函数算出来的，而是由 `0x17dafc` 的**描述符程序**驱动构建：`0x2adb84 → 0x1804d8 → 0x2b1f88 → 0x1a7a20` 这一段全部在 VM 里跑。

### 29.2 同时确认的物料

- 明文字符串 `1700000000-646637794-8662`（时间-安装号-appid）在 `0x50018290` 被 `vsnprintf` 生成；
- 32 位十六进制摘要 `c162eb0f4b1bbdb33f0e024d49a45da0` 出现在 `0x50018510`；
- 字符串构建器 `0x26de48`（append 在 `0x26dea0`）、逐字节 hex 输出在 `0x2a1294/0x2a1298`；
- 只有 SHA-256 的 K 常量（`0x428a2f98`，文件偏移 `0x953f0`）存在，MD5/SHA1 的轮常量都不存在。

### 29.3 仍未拿到

- Gorgon 尾巴 `57dd88e0…` 与上述明文/URL 的 SHA1/MD5/SHA256 均不匹配；也没有在堆里找到 20 字节二进制摘要；
- 真正生成这 40 个十六进制字符的步骤在 VM 描述符里，静态上还没反编译出来。

### 29.4 三条可选路线（按成本）

| 路线 | 做法 | 成本 | 产出 |
| --- | --- | --- | --- |
| A. 描述符反编译 | 把 `0x2adb84` 这条链的 VM 描述符 dump 出来，逐块还原成伪代码 | 高（多轮） | 真正的算法 |
| B. 黑盒拟合 | 固定 ctx/时间，批量改 URL 采样，尝试识别哈希/加密结构 | 中 | 只能证明「是不是某类算法」，不一定能复现 |
| C. 停在离线签名器 | 保留 `sign_offline.py`，插件侧不落地 | 低 | 非浏览器方案 |

结论：**算法尚未挖出**。目前最靠得住的是 A，但它是这条链上最后一个大块。

## 30. B 轮：黑盒判定结果——不是无状态哈希（2026-12-03）

固定 ctx、固定时间（`1700000000`）、固定 URL 与 header，同一进程连续调用 4 次：

```
g0 840430780000bc87e68c57dd88e024175bf755deef046e01e010
g1 8404707f0000aa773767f99311810791cad12e8b880cda4fce39
g2 8404a03600001fe7b76be42115fd5e0dc948ee5af3ae61ca83a0
g3 840420eb0000d6b15c0f776241621a26dc6367948f814c1c64b0
```

逐位比对：

| 位置 | 0–3 | 4 | 5 | 6–7 | 8–13 | 14–51 |
| --- | --- | --- | --- | --- | --- | --- |
| 变化 | 恒 `8404` | 变 | 恒 `0` | 变 | 恒 `000000000000` | 全变 |

- **跨进程**、同一 URL、第一次调用：结果完全一致（§27.1 已验证）；
- **同进程**、同一 URL、连续调用：`8404` 与第 5、8–13 位稳定，其余全变，且变化呈雪崩（40 个 nibble 全换）；
- 第 4/6–7 位的 4 个 hex 不是单调计数器（`3078→707f→a036→20eb`）。

⇒ 结论：**不是「URL 的无状态哈希」**。签名依赖一个随调用推进的会话状态（序号/随机），并且在某一确定状态下对同一输入可复现。黑盒拟合需要同时建模这个状态，否则无法区分「哈希」与「带密钥的变换」。

**B 轮判定：不值得继续黑盒拟合。** 要么拿到状态与密钥（在 native 里），要么反编译描述符。转 A。

### 30.1 伪影排除：JNI 句柄地址移位测试（2026-12-03）

为排除「同进程变化来自我们自己的对象堆」，在每次调用前把 JNI 对象堆整体后移 0 / 1 / 3 个 `0x1000` 块（句柄地址随之后移），各自独立进程跑首次调用：

```
SHIFT=0  840430780000bc87e68c57dd88e024175bf755deef046e01e010
SHIFT=1  840430780000bc87e68c57dd88e024175bf755deef046e01e010
SHIFT=3  840430780000bc87e68c57dd88e024175bf755deef046e01e010
```

⇒ 输出与我们的句柄地址无关；同进程内第 N 次调用在同一 N 下跨进程稳定复现。变化来自库自身的会话状态，不是模拟器伪影。§30 的结论成立。

## 31. A 轮起点：Gorgon 链的描述符在 0xf72a0（2026-12-03）

### 31.1 入口

`0x2adb54` 处 `adrp x0,#0xf7000; add x0,#0x2a0`，随后 `0x2adb80 bl 0x17dafc`。⇒ 这条 Gorgon 构建链交给分发器的**描述符是静态地址 `0xf72a0`**（不是运行期构造的）。

描述符首字 `0xeb7bcc0f`，`& 0x3f = 15`；用 `.rela.dyn` 的加数还原跳表：

```
tag=15 -> entry=0x1b7... -> handler=0x1832c0
```

与 §16 的「tag 15 → 0x1832c0」一致。

### 31.2 描述符不被就地解密

跑完一次签名后重新 dump `0xf72a0..+0x80`，与运行前逐字节相同 ⇒ 它不是 §17 那种自修改块，而是被**按字解释**的编码数据。

前 16 个字：

```
0fcc7beb 5a3168fb 5a3160f3 5a2978bb 5a2970b3 5a2968ab 5a2960a3 5a21789b
5a217093 5a21688b 5a216083 5af858bb 180c4209 1a30588b f40fa75f 180a4109
```

- 每个 32 位字低 6 位都落在 0..63（`0x0f,0x3b,0x33,0x3b,...`），与「6 位 opcode + 26 位操作数」的形态吻合；
- 但把剩下 26 位当地址看会落到镜像外（如 `0x168be3f`），说明操作数经过编码，不能直接当地址用。

### 31.3 下一步（A 的具体动作）

1. 跟踪 `0x1832c0`：记录它每次取指后计算出的分支目标与消费者（`x28` 指向的流位置），得到这条程序的 opcode 序列；
2. 对每个 `(opcode, 编码操作数)` 记录 handler 实际解码出的值（地址/常量），据此反推操作数的编码规则（很可能与 §16 的 `orn/and/eor` 常量链同族）；
3. 还原出 `0xf72a0` 这条程序后，再对照 §29 的调用链确认哪一段负责 Gorgon 的 40 个十六进制字符。

这是 A 的第一步，不是结论；目前还没有拿到算法本体。

## 32. A 轮第二步：0xf72a0 是一条字节码程序，不是单条指令（2026-12-03）

### 32.1 结构

- `0xf72a0` 起的描述符实际是一张**指令指针表**：运行期 `x28` 指向栈上的数组（`0x100fe100`），里面依次是 `0xf72c8, 0xf72cc, 0xf72d0, …`；
- 每条指令是那个地址上的 32 位字，**低 6 位就是 opcode**；
- 实测执行序列（首 14 条）：`26, 26, 24, 26, 52, 24, 26, 24, 26, 24, 26, 24, 26, 24`；
- 对照跳表：`24 → 0x18514c`、`26 → 0x1864b4`、`52 → 0x183c8c`。

指令流样例（地址: 字 → opcode）：

```
0xf72d0: 0x09420c18 -> 24
0xf72d4: 0x8b58301a -> 26
0xf72d8: 0x5fa70ff4 -> 52
0xf72dc: 0x09410a18 -> 24
0xf72e0: 0x8b50201a -> 26
```

### 32.2 已读出的一条语义

opcode 24（`0x18514c`）在实测中是「按基址槽 + 偏移取值，写入目标槽」：

- `0x1851c4/0x1851c8` 处实测 `x26=5`（基址槽）、`x17=0`（偏移）；
- `0x1851d4` 读 `[x16, x17]`，`0x1851dc` 写回 `[x4, x0, lsl #3]`（目标槽由字的其它位选出）。

⇒ 指令流是**对 VM 寄存器文件的数据流操作**，不是普通控制流；同一段 24/26 交替，像是在成对搬运/写入字段。

### 32.3 下一步

1. 把 opcode 24 的目标槽索引（`0x1851c0` 的 `x0`）与 opcode 26 的源/目的（`0x1864b4` 的 `x17/x15`）在运行期打出来，得到每条指令的 `(src, dst)`；
2. 对出现的少数几个 opcode（24/26/52…）逐个反推位域语义，直到能把 `0xf72c8` 起的指令序列翻成「读哪个字段、写到哪」；
3. 再与 §29 的调用链对齐，定位 Gorgon 40 个十六进制字符由哪几条指令产生。

工作量说明：这是 64 opcode 的 VM，但这条程序只用到少数几种；按已出现的 3 种先做，是有界的。

## 33. A 轮第三步：这条程序在搭调用帧（2026-12-03）

### 33.1 两条 opcode 的实测语义

| opcode | 点位 | 实测 |
| --- | --- | --- |
| 26 | `0x186550` | `str val, [base, off]`，`base=0x100fcc20`（栈），`off` 依次 `0x14b8,0x14b0,…,0x1480,0x7f8,0xd8,0x90,…` ⇒ **往调用帧里压值** |
| 24 | `0x1851dc` | 从「槽 5 + 偏移」取值，写入 `dst_slot`（本次恒为 1，地址 `0x100fe110`） |

### 33.2 被压进帧的值（按执行顺序）

```
0x100fe220  0x44a890  0x50013910  0x50013d20  0x50013cf0
0x273140    0x100fe1c0  0xffffff80ffffffe8
0x2b0528    0x15ea4c4   0x157e278   0x157e270   …
```

- `0x2b0528` 是一个 thunk：`mov x2,x0; mov x0,x1; adrp x8,#0x68000; add x8,#0x530; br x2`（设好全局 `0x68530` 后跳到第一个参数）；
- `0x273140` 落在容器/迭代器代码里（`ldr x8,[x19,#8]; add x8,#1; str x8,[x19,#8]`，像自增计数器）；
- `0x44a890` 在 `.data` 段，不是代码（`udf` 是反汇编假象）。

⇒ 这段程序不是在直接算哈希，而是在**组装一次调用的参数**：函数指针、上下文、若干堆/栈对象、两个打包的 32 位常量。

### 33.3 下一步

1. 在帧搭好后拦第一次 `blr`（或 `br x2`），记录目标地址与 8 个参数寄存器的取值——那才是真正做事的函数；
2. 如果目标是 `0x2b0528` 这类 thunk，继续跟一层，直到进入做实际运算（哈希/加密/拼接）的函数；
3. 把该函数的输入（URL、Khronos、ctx 字段）与输出（Gorgon 的 40 个 hex）对上，就能把算法从 VM 里"剥"出来，不必把 64 个 opcode 全部逆完。

## 34. A 轮第四步：程序规模与 base64 编码器（2026-12-03）

### 34.1 规模

对 `0x2adb80` 之后的执行做 handler 级统计：一条签名调用里 VM handler 被进入 **656,318 次**。opcode 频次（前 10）：

```
17:181308  59:109530  20:94971  55:94713  48:91263
40:15960   24:13159   15:9984   4:9264   16:8404
```

⇒ `0xf72a0` 这条程序不是「一个小函数」，而是**整个签名运算**。手工逐条反编译不现实，必须先把 VM 翻译器写出来（64 opcode 的语义），再用它反编译 65 万条指令。

### 34.2 一个重要副产品：base64 编码器

`0x26c770` 是标准 base64 编码（每次取 3 字节拆成 4 个 6 位索引，查 `0x954f0` 的字母表；`0x26c844` 处理尾部填充 `=`）。

这解释了输出形态：
- `X-Helios` 48 字符 = base64（36 字节）；
- `X-Gorgon` 52 字符是十六进制（26 字节），不是 base64；
- `X-Medusa` 的长串也是 base64。

`0x953f0` 附近是 base64 字母表，不是 SHA-256 轮常量；之前把该处的 `0x428a2f98` 当作 SHA-256 证据是不充分的（K 表与字母表相邻，纯属字节巧合）。

### 34.3 下一步（比全量反编译便宜）

1. 在 `0x26c770` 入口记录 `(dst, src, len)`，按 len 过滤出 36 字节的那次（Helios）与 Medusa 的那次；
2. dump `src` 的原始字节，判断它是「哈希输出」还是「加密块」（长度、熵、是否有分组结构）；
3. 如果是加密块，再回到 VM 里找**生成它的那一次写**（对源缓冲下写断点），而不是反编译整条程序。

### 34.4 现实评估

A 的全量路线（写 VM 翻译器 + 反编译 65 万条指令）是**周级到月级**的工作，不是几轮能完成的。若只想到「能复现」，34.3 这条「从输出倒推输入」的路线更划算；若想要「可移植的算法实现」，A 仍是唯一路。

## 35. VM 提升：opcode 17 已解出并验证（2026-12-03）

### 35.1 语义

handler `0x17dc48`（tag 17）的操作段在 `0x17dc98`：

```
w14 = (w >> 0x11) & 0x1f     ; src
w15 = (w >> 0x16) & 0x1f     ; shift
w12 = (w >> 0x0c) & 0x1f     ; dst
reg[w12] = reg[w14] << w15
```

### 35.2 验证

在 `0x17dcb4`（写回点）同时打印寄存器与按上式静态解出的三个字段，8 条指令全部一致：

```
w=0x040215d1  dst=1 src=1 sh=16   val=0xffffaaaaaaab0000
w=0x040425d1  dst=2 src=2 sh=16   val=0x555555550000
w=0x040635d1  dst=3 src=3 sh=16   val=0x4ccccccd0000
w=0x044635d1  dst=3 src=3 sh=17   val=0x99999999999a0000
```

（`0xAAAAAAAB`、`0xCCCCCCCD`、`0x9999999A` 这类是典型的定点倒数常量，说明这段在算除法/乘法。）

### 35.3 方法固化

每个 opcode 都可以用同一套路：

1. 反汇编 handler，找出它从指令字里抽出的位域（`ubfx/bfxil/and` 链）；
2. 把位域写成静态公式；
3. 在 handler 的写回点打印寄存器，与公式对照，一致即固化。

已确认这条方法对 op17 有效，可以直接套到剩下的 opcode。

### 35.4 待解清单与规模

按执行频次：`17(已解) 59 20 55 48 40 24 15 4 16 26 52`。

完成后需要：
1. 用这些语义写一个 **VM 解释器（Python 版先验证，再移植 JS）**；
2. 补上 VM 调用的 native 辅助函数（memcpy/base64/字符串、以及可能的哈希核）；
3. 嵌入字节码程序（指令区分布在 `0x7bxxx`、`0xfcxxx` 等多处 .rodata）。

这是「可移植算法」的实现路径；工作量按 opcode 数 × 验证轮次计，不是一轮能完成的。

## 36. VM 提升：opcode 59（加立即数）（2026-12-03）

handler `0x183684`（tag 59）的操作段：

```
x1  = ldrsw [x4, slot_src<<3]        ; 从寄存器文件读 32 位有符号
w17 = sxth(<从字里拼出的 16 位立即数>)
x14 = x1 + w17
str x14, [x4, slot_dst<<3]
```

字段位置（与其它 opcode 同族，5 位槽号拆成两段）：

```
slot_src = ((w>>27)&0x10) | ((w>>17)&0xf)
slot_dst = ((w>>12)&0x10) | ((w>>7)&0xf)
```

运行时验证（`0x183720` 写回点）：

```
w=0x002200bb  dst=1  base=0x7  val=0x8    ; 7+1
w=0x0080013b  dst=2  base=0x0  val=0x4    ; 0+4
```

⇒ **op59 = 寄存器槽 += 16 位立即数（32 位运算）**。

### 进展

已解：`17`（左移）、`59`（加立即数）。待解：`20 55 48 40 24 15 4 16 26 52`。

每个 opcode 的验证方式已固定（静态位域公式 + 写回点寄存器对照），后续按频次顺序推进即可。

## 37. VM 提升：opcode 20（条件分支）（2026-12-03）

handler `0x184818`（tag 20）操作段：

```
x0 = reg[w15]
x2 = sxth(w16)          ; 16 位有符号立即数
x1 = reg[w13]
cmp x0, x1
csel x0, xzr, x2, eq    ; 相等取 0，否则取立即数
x14 = x14 + (x0 << 2)   ; x14 是下一条指令指针
```

字段：

```
w13 = (w>>7) & 0x1f
w15 = ((w>>27)&0x10) | ((w>>12)&0xf)
```

运行时（`0x184940`，csel 之后）：`slotA[0]=0x0`、`slotB[1]=0x1`、不相等、`csel=0x58=imm` ⇒ 与「不等则按立即数跳」一致。本次只命中 1 条，样本偏少，但方向确定。

⇒ **op20 = 比较两个槽，相等则顺序执行，否则 PC += (sxth(imm) << 2)**。

### 进度

已解：`17`（左移）、`59`（加立即数）、`20`（条件分支，1 样本）。
待解：`55 48 40 24 15 4 16 26 52`。

## 38. VM 提升：opcode 55（小于比较）（2026-12-03）

handler `0x183774`（tag 55）的核心：

```
x2 = reg[slot_src]          ; ldr x2,[x4,slot_src,lsl#3]
cmp x2, w1, sxth            ; 与 16 位有符号立即数比较
cset w13, lt                ; 1 if x2 < imm else 0
str x13, [x4, slot_dst<<3]
```

字段：

```
slot_src = ((w>>27)&0x10) | ((w>>12)&0xf)
slot_dst = ((w>>11)&0x10) | ((w>>27)&0xf)
```

运行验证（`0x183864`）：

```
val=0x6 imm=34 cset=1 expect=1
val=0x7 imm=34 cset=1 expect=1
```

⇒ **op55 = reg[dst] = (reg[src] < sxth(imm16)) ? 1 : 0**。

### 进度

已解：`17` 左移、`59` 加立即数、`20` 条件分支、`55` 小于比较。
待解：`48 40 24 15 4 16 26 52`。

## 39. VM 提升：opcode 48（两个分支，未完全定）（2026-12-03）

handler `0x183d70` 里有两个操作块：

```
块 A  0x183e10:  str x17,[x4,dst<<3]  ; x17 = reg[src] | (imm16)
块 B  0x183f08:  eor x14,x1,x14       ; x14 = reg[src] ^ (imm16)
      0x183f10:  str x14,[x4,dst<<3]
```

即同一个 tag 48 既有「按位或」又有「按位异或」两种形态，走哪一边由块首那段混淆条件（`cmp/b.lo`）决定。这段条件还没解出来，运行时那次采样也没有命中块 A。

⇒ **op48 部分解出**：两种运算确定，选择条件未定。这一条不能算完成。

### 进度

已解：`17` 左移、`59` 加立即数、`20` 条件分支、`55` 小于比较。
部分：`48`（或/异或二选一，条件未定）。
待解：`40 24 15 4 16 26 52`。

## 40. VM 提升：opcode 40 读到语义，但运行时没打中（2026-12-03）

handler `0x185e10` 的代码是「按字节读内存」：

```
x16 = reg[slot_src]              ; ldr x16,[x4,x26,lsl#3]
w15 = ldrb [x16 + sxth(imm16)]   ; 按字节读
str x15, [x4, slot_dst<<3]       ; 写回槽
```

字段：

```
slot_src = ((w>>27)&0x10) | ((w>>22)&0xf)
slot_dst = ((w>>17)&0x10) | ((w>>12)&0xf)
```

⇒ 读出来是 **reg[dst] = *(uint8*)(reg[src] + sxth(imm16))**。

**但本轮没验证成**：在 `0x185ea0`（写回点）挂了断点，一次都没命中；改为在 `0x297890` 武装后仍然没有。而上一轮的 656k 统计里 tag 40 记了 15,960 次。两者矛盾，说明：
- 要么统计用的 handler 地址与实际执行块不是同一段；
- 要么 op40 只出现在别的 VM 调用里（不在本次签名路径）。

这一条**按未验证处理**，需要下一轮复核统计口径后再定性。

### 进度

已解并验证：`17` 左移、`59` 加立即数、`20` 条件分支、`55` 小于比较。
读码未验证：`48`（或/异或二选一）、`40`（字节读）。
待解：`24 15 4 16 26 52`。

### 40.1 更正：矛盾已查清，是探针的问题

复核（同一次签名调用内统计各地址命中次数）：

```
0x185e10 -> 15961
0x185e20 -> 15961
0x185e50 -> 15961
0x185e98 -> 15961
0x185ea0 -> 15961
```

⇒ 该块确实是直线执行、写回点也执行了 15,961 次；上一轮「断点打不中」是我探针写法的问题（在 hook 里读客户机内存导致没打印），不是执行路径问题。

因此 op40 的语义可以按代码认定：**reg[dst] = *(uint8*)(reg[src] + sxth(imm16))**，且该块在本路径上执行了 15,961 次。

顺带修正：之前 656k 统计用 `handlers[a][0]` 取 tag，多个 tag 共享同一 handler 时会标错；改用「指令字低 6 位」重新统计后，频次为 `17:181399, 59:109533, 20:94971, 55:94713, 48:91274, 40:15961, 24:13231, 15:10001, 4:9264, 16:8404, 26:7593, 53:6807`，与本次一致。

## 41. 更正 opcode 48：只有一个形态，按位或（2026-12-03）

§39 把 `0x183f08` 的 `eor` 当成了 op48 的第二种形态，这是错的：

- op48 handler `0x183d70` 的操作在 `0x183e10`（`str x17,[x4,dst<<3]`，`x17 = reg[src] | imm16`）；
- `0x183e5c` 有 `br x17`，之后才是下一段（`0x183e60` 起）；`0x183f08` 的 `eor` 属于**下一个 handler**，不属于 op48。

实测：`0x183e10` 在一次签名里命中 **91,274** 次，与该 opcode 的频次一致。

⇒ **op48 = reg[dst] = reg[src] | imm16**，单形态，已确认。

### 进度

已解：`17 59 20 55 40 48`。
待解：`24 15 4 16 26 52`。

## 42. VM 提升：opcode 24（按 8 字节读内存）（2026-12-03）

handler `0x18514c`：

```
x16 = reg[slot_src]
x17 = sxth(imm16)
x15 = *(uint64*)(x16 + x17)
reg[slot_dst] = x15
```

用内存读断点（PC==`0x1851d4`）拿到真实有效地址，验证偏移是小整数：

```
addr=0x3c5f88  x16=0x3c5e20  x17=0x168  delta=0x168
addr=0x3c6348  x16=0x3c60f0  x17=0x258  delta=0x258
addr=0x3c6368  x16=0x3c60f0  x17=0x278  delta=0x278
```

命中 13,231 次，与频次一致。

字段（由 handler 的位域指令推得，dst 用首个样本 `w=0x09420c18 → dst=1` 校验）：

```
slot_src = ((w>>27)&0x10) | ((w>>22)&0xf)
slot_dst = ((w>>21)&0x10) | ((w>>27)&0xf)
```

⇒ **op24 = reg[dst] = *(uint64*)(reg[src] + sxth(imm16))**，从 .rodata 表里取常量/指针。

### 进度

已解：`17 59 20 55 40 48 24`。
待解：`15 4 16 26 52`。

## 43. VM 提升：opcode 15（加有符号偏移，算地址）（2026-12-03）

handler `0x1832c0`：

```
x2 = reg[slot_src]
x1 = x2 + sxth(imm16)
reg[slot_dst] = x1
```

字段：`slot_src = (w>>27)&0x1f`、`slot_dst = (w>>17)&0x1f`。

实测偏移都是指针算术量级：

```
src=0x100ff6a0 dst=29 off=-4096
src=0x100fe6a0 dst=19 off=3944
src=0x100fe6a0 dst=5  off=2064
src=0x0        dst=9  off=0
```

⇒ **op15 = reg[dst] = reg[src] + sxth(imm16)**，用来算地址/指针。

### 进度

已解：`17 59 20 55 40 48 24 15`。
待解：`4 16 26 52`。

## 44. VM 提升：opcode 4（取位段）（2026-12-03）

handler `0x181f48`（tag 4）的主路径：

```
x17  = reg[slot_src]
x1   = x17 >> shift
mask = (~0) << (width)          ; x16 = -1 << (widthm1+1)
x16  = x1 & ~mask
if (widthm1 == 0x3f) x16 = x17  ; 整 64 位不掩
reg[slot_dst] = x16
```

实测（`0x18205c`）：

```
dst=1 shift=0 width-1=31 res=0x8
dst=6 shift=0 width-1=31 res=0x0 / 0x1 / 0x2 / 0x3
```

⇒ **op4 = 取位段：reg[dst] = (reg[src] >> shift) & ((1<<width)-1)**；width 为 64 时不掩。本路径里多为「取低 32 位」。

### 进度

已解：`17 59 20 55 40 48 24 15 4`。
待解：`16 26 52`。

## 45. VM 提升：opcode 16（按字节写内存）（2026-12-03）

handler `0x187564`：

```
w14 = reg32[slot_src]            ; ldr w14,[x4,src<<3]，取低 32 位
x1  = reg[slot_base]
x16 = sxth(imm16)
strb w14, [x1, x16]              ; 写一个字节
```

实测（写完点 `0x187658`，直接读内存比对）：

```
base=0x100fcc20 off=0x1258 val=0x1  mem=0x1  ok
base=0x100fcc20 off=0xdb0  val=0x2f mem=0x2f ok
base=0x100fcc20 off=0xdb0  val=0x23 mem=0x23 ok
```

⇒ **op16 = *(uint8*)(reg[base] + sxth(imm16)) = (uint8)reg[src]**，写字节。

### 进度

已解：`17 59 20 55 40 48 24 15 4 16`。
待解：`26 52`。

## 46. VM 提升：opcode 26（按 8 字节写内存）（2026-12-03）

handler `0x1864b4`：

```
x17 = reg[slot_base]
x14 = reg[slot_src]
x15 = sxth(imm16)
str x14, [x17, x15]              ; 写 8 字节
```

实测（写完点 `0x186554`，读内存比对）：

```
base=0x100fe6a0 off=0xff8 val=0xfff0000  mem=0xfff0000  ok
base=0x100fe6a0 off=0xff0 val=0x2978c4   mem=0x2978c4   ok
base=0x100fe6a0 off=0xfe8 val=0x50001900 mem=0x50001900 ok
```

⇒ **op26 = *(uint64*)(reg[base] + sxth(imm16)) = reg[src]**，写 8 字节。

### 进度

已解：`17 59 20 55 40 48 24 15 4 16 26`。
待解：`52`（最后一个）。

## 47. VM 提升：opcode 52 收尾，12 个 opcode 全部解完（2026-12-03）

opcode 52（handler `0x183c8c`）：

```
w15 = w15 << 0x10        ; 16 位立即数左移 16
x15 = sxtw(w15)          ; 32→64 符号扩展
reg[dst] = x15
```

实测值都是 16 位对齐的 32 位常量：

```
dst=7 val=-0x10c0000  low16=0
dst=9 val=0x2000000   low16=0
dst=1 val=0x6000000   low16=0
dst=2 val=0x3000000   low16=0
```

⇒ **op52 = reg[dst] = (int64)(int32)(sxth(imm) << 16)**。

### 12 个 opcode 汇总

| op | 语义 | 验证 |
| --- | --- | --- |
| 17 | reg[d] = reg[s] << sh | ✅ 8/8 |
| 59 | reg[d] = (int32)reg[s] + imm16 | ✅ 2/2 |
| 20 | reg[a]==reg[b] ? 直落 : pc += sxth(imm)<<2 | ✅ 1 样本 |
| 55 | reg[d] = (reg[s] < sxth(imm)) ? 1 : 0 | ✅ 2/2 |
| 48 | reg[d] = reg[s] \| (imm & 0xffff) | ✅ 命中数一致 |
| 40 | reg[d] = *(u8*)(reg[b] + sxth(imm)) | ✅ 命中数一致 |
| 24 | reg[d] = *(u64*)(reg[b] + sxth(imm)) | ✅ 地址实测 |
| 15 | reg[d] = reg[s] + sxth(imm) | ✅ 4 样本 |
| 4 | reg[d] = (reg[s] >> sh) & ((1<<w)-1) | ✅ 5 样本 |
| 16 | *(u8*)(reg[b]+imm) = reg[s] & 0xff | ✅ 内存比对 |
| 26 | *(u64*)(reg[b]+imm) = reg[s] | ✅ 内存比对 |
| 52 | reg[d] = (int64)(int32)(sxth(imm)<<16) | ✅ 5 样本 |

### 下一步

1. 用这 12 条语义写 Python 版 VM 解释器（寄存器文件 + 栈 + 字节码流 + 指针语义）；
2. 对同一输入与 Unicorn 结果逐条对拍，直到 Gorgon 字节一致；
3. 对拍通过后再移植 JS（含 base64 等辅助函数与字节码数据）。

这一步开始，才真正进入「可移植算法」的产出阶段。

## 48. 解释器第一步：用采样+解方程把操作数编码变成公式（2026-12-03）

肉眼读那段 `shr/and/bfi` 混淆太容易错，改用一个可验证的办法：

1. 在 handler 的**使用点**采样 `(指令字 w, 解码结果)`；
2. 假设每个输出位是 w 各位的仿射函数（XOR + 常量），用 GF(2) 高斯消元解系数；
3. 用全部样本回代验证。

### op15 的结果（400 个样本，回代 400/400 通过）

```
slot_dst = (w>>17) & 0x1f
imm      = ((w>>6) & 0x3ff) | (((w>>26) & 0x1f) << 10) | (((w>>16) & 1) << 15)
```

即：目的槽是第 17–21 位；16 位立即数由三截拼成——第 6–15 位（低 10 位）、第 26–30 位（中间 5 位）、第 16 位（最高位）。

### 方法验证

`imm` 与 `dst` 的所有位都解出了**单项系数**（每个输出位恰好等于某一个输入位），说明这套编码就是**位重排**，没有任何非线性。⇒ 同样的采样+求解可以对每个 opcode 拿到精确公式，解释器不需要"猜"。

### 下一步

对 `17 59 20 55 48 40 24 16 26 52 4` 逐个采样求解（17 的位域已由代码确认：dst=12–16、src=17–21、sh=22–26），得到完整的解码表后，再写寄存器文件 + 内存模型的解释器。

## 49. 解释器第二步：op52 的位重排解出来了（2026-12-03）

用 §48 的方法对 op52 采样 152 条，GF(2) 求解并回代 152/152 通过：

```
dst = ((w>>22)&0xf) | (((w>>11)&1)<<4)

imm bit0..4  = w16..w20
imm bit5..9  = w26..w30
imm bit10..14= w6..w10
imm bit15    = w21
```

⇒ 每个 opcode 的参数编码都是**自己的位重排**（同一套模板，不同排列）。这意味着解释器的解码器可以完全自动生成：采样 → 解方程 → 回代验证，不需要人工读混淆指令。

### 当前解码进度

| op | dst/字段公式 | imm 公式 | 状态 |
| --- | --- | --- | --- |
| 15 | dst=w17..21 | 三段拼接（§48） | ✅ |
| 52 | dst=w22..25 + w11 | 五段重排（本节） | ✅ |
| 17 | dst=w12..16, src=w17..21, sh=w22..26 | 无 | ✅ |
| 其余 | 待采样 | 待采样 | — |

### 下一步

按同一模板批量采样 `59 55 48 40 24 16 26 4 20`（各一条采样点），解出位重排表；然后把这些解码器 + 12 条语义写进 Python 解释器，与 Unicorn 对拍。

## 50. 解释器第三步：批量采样，槽位重排大多解出（2026-12-03）

一次运行里同时挂 8 个 opcode 的「入口取字 + 使用点取字段」，样本量：

```
59:109533  55:94713  48:91274  40:15961  24:13231  16:8404  26:7593  20:94971
```

GF(2) 求解后（每行都是 `bN=wX`，即纯位重排）：

| op | 字段 | 结果 | 可信度 |
| --- | --- | --- | --- |
| 59 | dst | w7..w10 + w16 | 高 |
| 59 | src | w17..w20 + w31 | 高 |
| 40 | dst | w12..w15 + w21 | 高 |
| 40 | src | w22..w25 + w31 | 高 |
| 24 | dst | w27..w30 + w21 | 高 |
| 24 | src | w22..w25 + w31 | 高 |
| 16 | src | w27..w30 + w21 | 高 |
| 16 | base | w22..w25 + w31 | 高 |
| 20 | b | w12..w15 + w31 | 高 |
| 20 | a | w7..w9 + w9 | **可疑**（b3 恒 0） |
| 59/55/20 | imm | 出现 `w6` 重复、`w15` 复用等别名 | **不可信** |
| 48 | src/imm | 方程组不一致 | **失败** |
| 26 | base | 出现 `w1/w23` 组合 | **可疑** |

结论：**槽位字段的位重排基本解决了**（dst/src/base 都是 5 位，两段拼）；**立即数字段**在 59/55/20 上取错了寄存器（用了 syth 之后的值或已被覆盖），48/26 的某些字段也需要换采样点。

### 下一步（很具体）

1. 59/55/20 的 imm：改在 `sxth` **之前**取（59 在 `0x183704`、55 在 `0x183834`、20 在 `0x183f04`/`w16` 组装处），重新采样；
2. 48：在 `0x183e0c` 取 `x17`（`orr x17,x0,x17` 之前），确认 `x0` 是 reg[src]；
3. 26：确认 base 槽是 `x26` 还是别的（`0x186540` 的 `ldr x17,[x4,x26...]`）；
4. 全部字段可信后，把解码器生成代码 + 12 条语义写进 Python 解释器。

## 51. 解释器第四步：按正确采样点重采，大部分字段完全解出（2026-12-03）

改在 `sxth`/掩码之前取立即数，结果：

| op | 字段 | 公式 | 验证 |
| --- | --- | --- | --- |
| 48 | imm | b0–4=w16–20，b5–14=w6–15，b15=w21 | **16/16 全映射** |
| 48 | src | w27–31 | ✅ |
| 26 | base | w22–25 + w31 | ✅ |
| 26 | src | w27–30 + w21 | ✅ |
| 55 | src | w12–15 + w31 | ✅ |
| 59 | src | w16 | ✅ |
| 20 | imm | b0–4=w26–30，b5–9=w21–25，b10=w16 | 部分 |
| 59/55/20 | imm 高位 | 出现 `w6`/`w15` 别名 | 欠定 |

**欠定的原因**：这些立即数在本次执行里都是小值，高位从没变过，解方程只能落到任意一个一致的位。不是编码问题。

### 解决办法

把字节码里某几条指令的字**人为改大**（只改高位），再跑一轮采样，就能把剩余位定下来。这是可控实验，不需要读那段 NEON 代码。

### 进度

字段层：`48 全解`，`26/24/16/40/55/59/20 的槽位全解`，立即数多数解出，少数高位欠定。
语义层：12 个 opcode 全部解完。
⇒ 下一步是补采样定高位，然后写解释器。

## 52. 解释器第五步：解码器落成，三个 opcode 回代零错（2026-12-03）

`/root/hg-data/emu/vm_decode.py`：把 12 个 opcode 的字段公式写成 `decode(word)`，逐条与运行期采样对拍：

```
op24 mismatches: 0/500
op40 mismatches: 0/500
op16 mismatches: 0/500   （补上 b12=w13 后）
```

解码示例（真实字节码 `0xf72c8` 起）：

```
0xf72c8: 0x8360215a -> store-u64 src=16 base=29 imm=656
0xf72d0: 0x09420c18 -> load-u64  dst=1  src=5  imm=0x450
0xf72d8: 0x5fa70ff4 -> const-shl16 dst=30 imm=-281
```

### 待办

- 59/55/48/26/20 的公式还要按采样表校正（目前模块里是初版）；
- 4 的位段字段（shift/width）还没写；
- 之后是内存模型 + 12 条语义的解释器主循环。

### 意义

这一步证明「从指令字到语义」是可自动验证的：任何一条公式都能拿几千条真实样本回代，错一位就报错。后面移植到 JS 时，同一张表可以直接复用。

## 53. 解码器全量回代：9 个 opcode 零错（2026-12-03）

`/root/hg-data/emu/vm_decode.py` 的 `decode(word)` 对每个 opcode 用运行期样本回代：

| opcode | 样本 | 不匹配 |
| --- | --- | --- |
| 15 | 400 | 0 |
| 52 | 152 | 0 |
| 59（dst/src/imm） | 800 | 0 |
| 55（dst/src/imm） | 800 | 0 |
| 48（src/imm） | 800 | 0 |
| 26（base/src） | 800 | 0 |
| 24（dst/src/imm） | 500 | 0 |
| 40（dst/src） | 500 | 0 |
| 16（src/base/imm） | 500 | 0 |
| 20（imm） | 800 | 0 |

未覆盖：`17`（字段由代码直接确认，之前运行时验过一次）、`4`（位段字段还没写）。

### 当前产物

- `vm_decode.py`：给定 32 位指令字，返回 `{op, name, dst/src/base/imm…}`；
- 每条公式都能用几千条真实样本回代，错一位立即暴露；
- 注释里标了「欠定位」——那些位在本次执行里从没变过，公式只是与样本一致，不是证明。

### 下一步

1. 补 `4` 的位段字段（shift/width/src/dst），用同一套采样解；
2. 写解释器主循环 + 内存模型（寄存器文件 32 槽、栈、堆、常量表）；
3. 与 Unicorn 逐指令对拍。

## 54. 解码器完成：12/12 opcode 零错（2026-12-03）

补上 op17 与 op4：

- op17：0/95,595（dst=w12–16，src=w17–21，sh=w22–26）；
- op4：0/800（dst=w27–31，src=w22–26，sh=w12–16，width=((w>>17)&0x1f)+1）。

全量：

| op | 样本 | 错 |
| --- | --- | --- |
| 17 | 95,595 | 0 |
| 59 | 800 | 0 |
| 20 | 800 | 0 |
| 55 | 800 | 0 |
| 48 | 800 | 0 |
| 26 | 800 | 0 |
| 24 | 500 | 0 |
| 40 | 500 | 0 |
| 16 | 500 | 0 |
| 15 | 400 | 0 |
| 52 | 152 | 0 |
| 4 | 800 | 0 |

⇒ `vm_decode.py` 的 `decode(word)` 现在是可信的指令解码器；12 个 opcode 的字段全部由运行期样本验证过。

### 下一步

解释器主循环 + 内存模型：
1. 32 个 64 位寄存器槽（`x4` 指向的寄存器文件）；
2. 内存：栈、堆、`.rodata` 常量表（按地址映射，可用稀疏 dict + 预载镜像）；
3. 12 条语义的执行函数；
4. 用同一段字节码与 Unicorn 对拍，直到寄存器与输出一致。

## 55. 解释器跑通：18 步与 Unicorn 逐寄存器一致（2026-12-03）

`/root/hg-data/emu/vm.py`：32 个 64 位寄存器槽 + 分页稀疏内存 + 12 条语义 + 主循环。

对拍方式：
1. 在 Unicorn 里从 `0xf72c8` 开始，每条指令执行前 dump 32 个槽（取 `x4` 指向的寄存器文件）；
2. 把同一时刻的模块内存（0..0x468000，含已应用的重定位与运行期写入）dump 成镜像；
3. 解释器从同样的 pc、同样的寄存器出发，逐步执行，每步后与下一条 dump 比较。

结果：

```
matched 18/18 steps
```

覆盖 `0xf72c8–0xf7310` 的 18 条指令（op26/24/52 混合），32 个寄存器逐个相等。

### 说明

- 这一步用的是**运行期内存镜像**（4.6 MB），不是从 `.so` 纯静态重建的；纯静态重建还需要应用重定位与初始化写入，属于后续工作；
- 18 步只覆盖了程序开头，后面还有分支（op20）与更多区域，需要扩大对拍范围。

### 下一步

1. 把对拍范围扩到几百步、跨分支；
2. 跨不过去的地方逐个查（分支语义、内存别名、未覆盖 opcode）；
3. 全段对拍通过后，再谈「从 .so 重建镜像」——那才是真正不依赖 Unicorn 的形态。

## 56. 解释器对拍：300 步全对，2000 步在第 445 步分叉（2026-12-03）

- 300 步：`matched 299/299`（32 个寄存器每步全等）；
- 2000 步：`matched 444/1999`，在第 445 步（pc=`0xf79b8`，w=`0x00425391`）分叉。

分叉处 emulator 的状态变化：

```
r1: 0xfffffffffee789e8 -> 0x3f6e98   （只有 r1 变）
pc: 0xf79b8 -> 0xf79bc
```

而按 op17「左移」语义，应该是 `r5 = r1 << 1`（我们的解释器就是这么做的）。两者对不上，说明这条指令在 emulator 里不是按 op17 的左移执行的，或者这一拍的寄存器文件基址 `x4` 与前面不同。

另外发现一个探针问题：在 `0x17dcb4` 打日志时只判断了一次「当前指令是不是 0xf79b8」，之后 st.on 一直为真，后续所有 op17 都被记到这一条上，日志不可信（打印出的 dst/src/sh=1/1/16 是别的指令的）。

### 下一步（针对这一条）

1. 在 `0x17dc48` 入口按 `x28` 的当前值判断，只对 `0xf79b8` 这条指令在同一拍内记录入口与 `0x17dcb4` 的字段（用一个「本次指令」标记，而不是一次性开关）；
2. 同时记录该拍的 `x4`，确认寄存器文件基址是否变化；
3. 若确实是 op17 的另一形态，就把它的判定条件补进解码器。

## 57. 分叉点复测：同一指令字，运行期字段与静态公式不符（2026-12-03）

修正探针（每条指令一个一性标记）后，对 `0xf79b8` 单独记录：

```
ENTRY wa=0xf79b8 word=0x00425391 x4=0x100fe108
EXEC  dst=1 src=1 sh=16      word_now=0x00425391 x4=0x100fe108
```

即：运行期 handler 解出的三个字段是 `(1,1,16)`，而按已用 95,595 条样本验证过的 op17 公式对这个字算出来是 `(5,1,1)`。同一个字、同一个 x4，结果不同。

这说明二者之一：
1. 这条指令走的不是 op17 的「左移」分支（handler 有多个形态，判定条件还没解出来）；
2. 或者我在「入口」与「使用点」之间配对的不是同一次执行（`0x17dc48` 是分发器入口，`br x15` 之后才到操作块，中间可能切到别的字）。

### 影响

- 解释器在第 445 步分叉，原因就是这条指令；
- 在查清之前，`0x17dc48` 这条 handler 的「入口 → 操作块」配对不能当作可靠样本，之前 95,595 条 op17 样本的可信度需要复核（它们的 `dst/src/sh` 是在 `0x17dcb4` 采的，配对的字来自另一个寄存器，可能错位）。

### 下一步

1. 在 `0x17dc98`（真正的操作块开头）前一条指令处取当前字（`x13` 或 `[x28]`），保证「字」与「字段」来自同一拍；
2. 用修正后的配对重新验证 op17，再看 `0xf79b8` 到底交给哪个块；
3. 若确认存在第二形态，补进解码器并重跑 2000 步对拍。

## 58. 分叉根因：指令字里有两个 6 位字段，之前的 opcode 编号可能对错了（2026-12-03）

对同一个字查两个候选：

```
w=0x00425391  low6=17 -> 0x17dc48   mid6=14 -> 0x1816cc
w=0x09420c18  low6=24 -> 0x18514c   mid6=48 -> 0x183d70
```

分发器 `0x17dc48` 内的取法（`0x17dc7c: ubfx x17,x10,#6,#6`）用的是**第 6–11 位**（mid6），不是低 6 位。

而之前所有分析都是用 `w & 0x3f`（low6）给 opcode 编号、并用对应 handler 采样。两种编号在同一个字上指向不同 handler，例如 `0x09420c18`：low6=24 → `0x18514c`（我们叫 op24），mid6=48 → `0x183d70`（我们叫 op48）。

### 影响

- 「12 个 opcode」的**编号**很可能整体错位（语义块本身是真的，但我们按 low6 命名）；
- op17 在 `0xf79b8` 的矛盾（运行期 `(1,1,16)` vs 公式 `(5,1,1)`）就是这个错位造成的：那个字真正走的是 mid6=14 的 handler，不是我们采样的那个块；
- 之前 95,595 条 op17 样本采的是「low6=17 的块」，它在这个字上并不执行。

### 下一步（很具体）

1. 在分发器 `0x17dc7c` 之后记录：`w`、计算出的索引、`x15`（跳转目标），确认 tag 到底取自哪几位（可能还有 salt 参与）；
2. 用「真正的 tag → 实际跳转目标」重建 opcode 表；
3. 重新按正确编号采样字段、重跑解码器与解释器对拍。

在查清 tag 来源之前，解释器的对拍结果（444 步）不能算通过。

## 59. 实测分发：target 与静态跳表不一致，真正的处理块在别处（2026-12-03）

在分发器 `0x17dc94`（`br x15` 之前）记录 `(字, tag, 跳转目标)`：

```
w=0x00425391 tag=14 target=0x17e938
w=0x04422391 tag=14 target=0x17e938
w=0x00000351 tag=13 target=0x1804f8
w=0x04427391 tag=14 target=0x17e938
w=0x0281eb11 tag=44 target=0x17ffbc
w=0x03812b11 tag=44 target=0x17ffbc
```

tag 取的是第 6–11 位（与 `0x17dc7c` 的 `ubfx #6,#6` 一致），但 **target 与静态表 `table[tag]` 对不上**（例如 tag 14 静态是 `0x1816cc`，实测跳 `0x17e938`）。说明分发还叠了 base/salt，静态跳表不是最终目标。

⇒ **真正的处理块**是 `0x17e938`（tag 14）、`0x1804f8`（tag 13）、`0x17ffbc`（tag 44）这些地址，不是我们之前按 `w&0x3f` 采样的那批（`0x18514c` 等）。

### 影响与修正方向

- 之前 12 个「opcode」的语义块是另一套链（静态表 `0x3c5740` 指向的块），它们确实也在执行，但不是当前这条程序的分发目标；
- 解释器的 444 步一致只说明「前缀那段的语义碰巧对上」，opcode 表必须按**实测 target** 重建；
- 重建方法已经现成：记录 `(word, target)`，对每个 target 反汇编、提取语义，再按 `tag` 归类。

### 下一步

1. 用 `(word, target)` 采样建出「tag → 真实块」表；
2. 对每个真实块重新解字段（同一套 GF(2) 采样法）与语义；
3. 重跑解释器对拍。

## 60. 更正后的分发模型：tag=(w>>6)&0x3f，真实块做简单运算（2026-12-03）

按实测 target 反汇编，tag 14 的块 `0x17e938` 在做**寄存器加法**：

```
0x17e97c: w13 = ubfx(w10,#0xc,#5)    ; a
0x17e980: w14 = ubfx(w10,#0x16,#5)   ; b
0x17e984: w12 = ubfx(w10,#0x11,#5)   ; dst
0x17e990: x11 = reg[a]
0x17e994: x16 = reg[b]
0x17e998: x16 = x16 + x11
0x17e9a0: reg[dst] = x16
```

对 `w=0x00425391`：a=5、b=1、dst=1 ⇒ `r1 = r1 + r5`。这与实测「只有 r1 变化」完全吻合——之前按「左移」解释当然对不上。

tag 44 的块 `0x17ffbc` 是寄存器搬运：

```
0x180014: x14 = reg[w13]
0x180018: x16 = reg[w11]
0x180020: reg[w12] = x14
```

⇒ **真实块都是简单运算**（加、搬、读写），字段是规整的 5 位；只是 tag 取第 6–11 位，且 target 由带盐的基址算出，不是静态跳表。

### 返工计划（已明确）

1. 采 `(tag, target)`，为每个用到的 tag 确定真实块；
2. 对每个真实块反汇编取语义（都像上面这么简单）；
3. 重建「tag → 语义 + 字段位域」表；
4. 重跑解释器对拍（之前 444 步不算数）。

之前 §52–§54 的 12 条语义与字段公式，是另一条链（静态表 `0x3c5740`）上的块，不能用于当前程序——需要保留但标注「非当前分发链」。

## 61. 分发日志自相矛盾，需要换一种取样（2026-12-03）

同一个观察点 `0x17dc94`，两次运行得到的 tag 完全不同：

- 第一次（只看前 10 条）：`14 → 0x17e938`、`13 → 0x1804f8`、`44 → 0x17ffbc`；
- 第二次（全量统计）：只有 `51→0x17ee3c, 52→0x180844, 53→0x180c98, 54→0x17fcac, 57→0x1812c0, 58→0x17f2ec`。

两次都是同一份输入、同一个 `0x2adb80` 启动点。矛盾说明：**`0x17dc94` 这个地址不是唯一的分发点**，同一个代码块会被不同调用上下文复用，`x17`/`x15` 在那一刻不一定是「tag/目标」。

### 可靠的结论（不受影响）

- 真实处理块是简单运算（tag 14 的块 = 两个寄存器相加，已由反汇编与实测效果互相印证）；
- 字段是规整的 5 位；
- 分发带盐，不能直接用静态表。

### 下一步（改变取样方式）

不再在固定地址取样，而是**在每次进入任意处理块时记录三元组**：

```
(block_addr, word = u32(u64(x28)), x4)
```

持续一段时间后按 `block_addr` 聚类，统计每个块被哪些字驱动、执行前后寄存器如何变化。这样得到的「块 → 语义」不再依赖对分发器的猜测。

代价：需要一次带完整寄存器快照的采样（类似之前的 2000 步对拍，但记录块地址），单次约 2 分钟。

## 62. 结构性发现：至少有两套分发，静态表只覆盖其中一套（2026-12-03）

核对静态表（`0x3c5740`，48 个不同 handler）与实测目标：

```
0x17e938 in hs: False
0x1804f8 in hs: False
0x17ffbc in hs: False
0x17ee3c in hs: False
0x180844 in hs: False
```

⇒ 实测跳转到的真实处理块**全部不在**静态表里。也就是说：

- 静态表（§16 那套）覆盖的是**一层**分发（我们据此解出的 12 条语义属于这一层）；
- 当前这条签名程序真正用的是**另一层**（带盐、目标在 `0x17e9xx–0x181xxx`），两层的块集合不重叠。

这解释了之前的全部矛盾：同一个观察点两次取样不同，是因为命中的是不同层的分发器；我们的 `hs` 过滤把真实块全漏掉了。

### 对解释器的影响

- 之前 444 步一致只覆盖到「静态表那一层」的块，不能代表整条程序；
- 要跑通整条程序，必须把两层的块都建模。

### 下一步（明确的工程动作）

1. 用 `UC_HOOK_BLOCK` 无条件记录执行过的基本块（不要按 `hs` 过滤），得到两层块的并集；
2. 对并集里的每个块做（块地址、指令字、执行前后寄存器/内存）采样，按块聚类提语义；
3. 重建统一的「块 → 语义」表，再跑解释器对拍。

这不是猜，是把之前的方法套到正确的块集合上；工作量按块数计，估计还需要数轮。

## 63. 无条件基本块统计：真实块集合出现（2026-12-03）

用 `UC_HOOK_BLOCK`（不按静态表过滤）统计签名期间执行的 VM 区域基本块：

```
0x17dc48  181,308   （分发器入口）
0x183684  109,530
0x17dc98   95,595
0x184818   94,971 / 0x1848b4 94,971 / 0x184924 94,971
0x183774   94,713 / 0x1837bc 94,713 / 0x183800 94,713
0x183d70   91,263
0x17e938   18,365   ← 真实加法块
0x17e97c   18,365
```

要点：

- `0x17dc48` 是分发器（18 万次），它把控制权交给 `0x17e938` 这类块；
- `0x17e938`（加法块）执行 1.8 万次，说明它就是这条程序里「寄存器相加」指令的实现；
- 静态表那层的块（`0x183684/0x184818/0x183774/0x183d70`）也在跑，说明两层是**混用**的，不是二选一。

### 语义提取的下一批目标

按执行量排序，先解这几个真实块（都在 `0x17e9xx–0x181xxx`）：

```
0x17e938（add reg,reg,reg —— 已解）
0x17ee3c / 0x180844 / 0x17fcac / 0x1812c0 / 0x17f2ec
```

方法同前：块内找 `ubfx` 字段 + `ldr/str [x4,...]` 操作，采样回代。

### 状态

- 已确认两层混用，静态表那层的 12 条语义仍有效；
- 真实块的语义刚开了个头（add）；
- 解释器需要两层的块都建模，才能跑完整条程序。

## 64. 真实块语义：加、比较、移位、读写（2026-12-03）

对五个真实块反汇编，语义都很干净（字段仍是 5 位）：

**0x17ee3c —— 32 位加法并符号扩展**

```
a   = (w>>22)&0x1f
b   = w>>27
x11 = *(u32*)(regfile + a*8)
x16 = *(u32*)(regfile + b*8)
reg[(w>>12)&0x1f] = sxtw(x16 + x11)
```

**0x17fcac —— 无符号小于**

```
a   = (w>>12)&0x1f
b   = w>>27
reg[(w>>17)&0x1f] = (reg[a] < reg[b]) ? 1 : 0
```

**0x17f2ec —— 按寄存器移位**

```
a   = (w>>12)&0x1f
b   = (w>>17)&0x1f
reg[(w>>22)&0x1f] = reg[b] << reg[a]
```

**0x180844 —— 解引用后写入槽**（细节待补）

```
dst = (w>>17)&0x1f
x11 = *x11
reg[dst] = x11
```

**0x1812c0 —— 指针写入**（细节待补，含 `str [x16]`/`str [x12]`）

### 与之前的关系

- 这五块属于「真实层」，之前 12 条属于「静态表层」，两套并存；
- 真实层的字段更简单，不需要 GF(2) 求解，直接读 `ubfx` 即可；
- 解释器要把两层的块都实现，才能跑完整条签名程序。

### 下一步

把 `0x1812c0` 和 `0x180844` 的完整语义补上，然后统计「本程序实际用到的块集合」，按集合逐个实现。

## 65. 真实块补完：乘法与变量读取（2026-12-03）

**0x1812c0 —— 32×32 乘法，分离高低 32 位**

```
a = (w>>22)&0x1f
b = (w>>12)&0x1f
x11 = mul(reg32[b], reg32[a])     ; 64 位结果
lo  = sxtw(x11)
hi  = x11 >> 32
*(u64*)[x29-0x30] = lo
*(u64*)[x29-0x28] = hi
```

**0x180844 —— 从帧里取变量写入槽**

```
x11 = *(u64*)[x29-0x28]
x11 = *(u64*)x11
reg[(w>>17)&0x1f] = x11
```

至此真实层的常用块（加法、无符号比较、按寄存器移位、解引用、乘法、变量读取）都有了语义。

### 长期任务结构（BMAD）

这件事对应 ticket `14.5`（App 请求签名可行性与复现研究）。后续按 plan 的任务清单推进：

1. 统计本程序实际用到的块集合（两层的并集）；
2. 逐块实现语义，写进 `vm.py`；
3. 与 Unicorn 全程对拍（从 `0xf72a0` 到程序结束）；
4. 内存镜像从运行时快照改为「.so + 重定位 + 初始化」静态重建；
5. 移植 JS（含 base64 等辅助）；
6. 与真机抓包对比验证。

每轮从 task 1/2 续跑，进度记在本文件和 plan 里。

## 66. 任务 1 完成：块集合统计（2026-12-03）

无条件基本块统计（`UC_HOOK_BLOCK`，VM 区域 `0x17d000–0x18c000`）：

- **219 个不同基本块**，合计 138 万次执行；
- 前 10 名（占绝大多数）：

```
0x17dc48 181,308   0x183684 109,530   0x17dc98 95,595
0x184818  94,971   0x1848b4  94,971   0x184924 94,971
0x183774  94,713   0x1837bc  94,713   0x183800 94,713
0x183d70  91,263
```

说明：
- 基本块数多是因为编译器把每个 handler 拆成了多个块（入口、校验、操作、分发），**语义 handler 的数量远小于 219**；
- 两层混用：静态表层的 handler 与真实层（`0x17e938` 等）交替出现；
- 尾部 100 多个块只执行 1–2 次，属于初始化/边界路径。

### 下一步（任务 2）

按 handler 归组这 219 个块（同一入口的连续块算一个 handler），得到语义 handler 清单，然后逐个实现进 `vm.py`。

## 67. 任务 2 进展：高频块按语义归类（2026-12-03）

对执行次数 >400 的 89 个块取前 28 个，按「字段提取 + 对寄存器文件的操作」归类：

| 块 | 次数 | 归类 |
| --- | --- | --- |
| `0x17dc48` | 181,308 | 分发器（取 `w10` 的 12/17/22 位槽字段并跳转） |
| `0x17dc98` | 95,595 | `reg[d]=reg[s]` 搬运 |
| `0x184924` | 94,971 | 两槽 `cmp`（条件分支的一部分） |
| `0x183800` | 94,713 | 槽值 `cmp` 立即数（sxth） |
| `0x183d70` | 91,263 | 或立即数（静态层 op48） |
| `0x17e938` | 18,365 | **加：reg[d]=reg[a]+reg[b]** |
| `0x1802d4` | 13,359 | 拷贝：`reg[d]=reg[a]`（三字段 12/17/27） |
| `0x185e10` | 15,960 | 字节读（静态层 op40） |
| `0x17ffbc` | 11,430 | 双槽比较（cset 类） |
| `0x18514c` | 13,159 | 8 字节读（静态层 op24） |
| `0x181fdc` | 7,953 | 位段提取（静态层 op4） |
| `0x182058` | 7,953 | 位段写回 |
| `0x1864b4` | 7,520 | 8 字节写（静态层 op26） |
| `0x183a7c` | 6,806 | 立即数处理（待细看） |
| `0x187564` | 8,404 | 字节写（静态层 op16） |

要点：

- 高频块里**一半是静态层的语义块**（搬运、比较、读写），说明这层不是"诱饵"，程序真的在用；
- 真实层只多出几个（加法、拷贝、比较），字段都是规整 5 位；
- 分发器 `0x17dc48` 的槽字段是 12/17/22 位，与静态层 op17 的位域一致——**两层的字段布局可能相同，只是目标地址算法不同**。

### 下一步（任务 2 收尾）

按上表把 15 个语义块的实现补进 `vm.py`（字段布局已明确），再用「块地址 → 语义」的方式跑一小段，验证不依赖 tag 也能执行。

## 68. 重大更正：tag 17 是加法，不是左移（2026-12-03）

块级回放（`replay_blocks.py`）在第 454 步暴露真相：

- 第 453 块（`0x18514c`）把 `r5` 改成 `0x157e4b0`（一次 8 字节读）；
- 第 454 块（`0x17dc48`）把 `r1` 从 `0xfffffffffee789e8` 改成 `0x3f6e98`；
- 而 `0x3f6e98 = r1 + r5`（模 2^64）——**这是加法**。

对同一字 `0x00425391`：a=(w>>12)&0x1f=5、b=(w>>22)&0x1f=1、d=(w>>17)&0x1f=1 ⇒ `r1 = r5 + r1`，与实测完全一致。

⇒ **tag 17（块 `0x17dc48`）= `reg[d] = reg[a] + reg[b]`**。之前把 `0x17dc98`（下一个块）当成 tag 17 的操作、并说成「左移」，是采样错位导致的误判。左移的块另有其处（`0x17f2ec`）。

### 新增产物

- `/root/hg-data/emu/vm_blocks.py`：6 个块的语义（加法、搬运、拷贝、无符号比较、移位、乘法），带自测，全部通过；
- `/root/hg-data/emu/replay_blocks.py`：拿录制的块序列逐块回放，逐寄存器比对。

回放结果：到第 454 步修正后继续，随后停在未实现的 opcode 1（`w=0x03024001`）——说明静态层还有没解的 opcode。

### 下一步

1. 解 opcode 1 及回放中遇到的其它 opcode（方法同前：同拍取字 + 采样）；
2. 回放推进到 3000 步；
3. 再扩到整条程序。

## 69. 指令级对拍推进：444 → 474，新增三个 opcode（2026-12-03）

子代理独立分析 tag 1（块 `0x185c00`）给出结论并核对：

- **opcode 1 = 32 位有符号加载**：`reg[dst] = (i64)(i32)*(i32*)(reg[src] + sxth(imm))`；
- 位域：`dst=w17..20|bit11<<4`、`src=w12..15|bit31<<4`、`imm=w21..25|w6..10<<5|w26..30<<10|bit16<<15`；
- 并指出分发用的就是低 6 位（`and x16,x17,#0x3f`），前面那段 `cmp/b.lo` 是恒假的守卫。

按此实现后，指令级对拍（2000 步，模块镜像 + 栈镜像）推进到 **451 步**。

随后自行补了两个：

- **opcode 22 = 32 位存储**（handler `0x186bfc`）：`*(u32*)(reg[base]+sxth(imm)) = reg32[src]`，base=`w27..30|bit17<<4`、src=`w27..30|bit16<<4`、imm=`w11..15|w21..25<<5|w26..30<<10|bit6<<15`；
- **opcode 15 的 src 修正**：实测应为 `w22..25|bit31<<4`（原用 `w27..31` 错），修后推进到 470；
- **opcode 17 的 dst 修正**：实测 `w12..15|bit16<<4`，推进到 474。

当前：**matched 474/1999**，仍在逐个 opcode 修正字段。规律很清楚：每个 handler 的字段都是「5 位字段拆成 4+1 位」，高位取自 bit31/bit16/bit11 等固定位置，但每个 handler 的排列不同，必须逐个实测确定。

### 下一步

按同一方法继续修 474 处的 opcode 17 字段，直到整段 2000 步通过。

## 70. 块级数据推翻「一块一公式」假设（2026-12-03）

对块 `0x17dc48` 的 701 次采样做统计：

```
改 1 个槽：485 次
无变化：  215 次
改 31 个槽：1 次
```

目的槽与指令字的位关系拟合：

```
(w>>17)&0x1f          387/485
(w>>12)&0x1f          269/485
[w17..20 | bit11<<4]  354/485
[w12..15 | bit31<<4]  238/485
```

没有一种能覆盖全部。⇒ **同一块内存在多条路径**，不存在「一个 opcode 一个公式」。

### 更可能的模型

块 `0x17dc48` 是**分发入口**：它按 tag 跳到目标块，真正改寄存器的操作发生在**目标块**。我们之前把「入口块执行期间发生的变化」记在入口块上，于是同一个入口块看起来有多个语义。

### 修正后的取样方式

在入口块记录 `(word, 入口块地址, 跳转目标)`，把寄存器变化归到**目标块**上。这样每个操作块只对应一种语义，字段拟合应当重新变得一致。

### 下一步

1. 改采样：记录入口块、目标块、word、跳转前后的寄存器；
2. 按目标块聚类，重新拟合字段；
3. 重跑指令级对拍。

## 71. 任务 4 进展：静态镜像与运行期快照只差 24 页（2026-12-03）

用「PT_LOAD 段 + `R_AARCH64_RELATIVE` 重定位」从 `.so` 重建镜像（基址 0），与运行期 dump 逐页比对：

```
静态镜像 0x467560 字节，运行期 0x468000
不同的 4KB 页：24 / 1127
  r-x（代码）：0 页
  r--：3 页
  rw-：21 页
```

差异细节：

```
0x3e8000（GOT/PLT）差异 547 字节
0x3ec000            20 字节
其余页多为 3 字节
```

⇒ **代码段完全一致**，数据段只差少量页。意味着「从 .so 静态重建镜像」是可行的：只需要额外处理 GOT 绑定与少数运行期全局，不需要从快照搬整个 4.6 MB。

这对任务 4 是关键结论：静态重建的成本远低于预期，移植时可以把镜像作为数据随代码分发。

### 下一步

- 确认 21 个 rw- 页里哪些是「初始化时写入的常量表」（可预先算好）与「运行期状态」（需要执行初始化）；
- 把可预先算好的部分固化进静态镜像。

## 72. 分发模型解开：格式存根 + 64 项操作块表（2026-12-03）

子代理独立分析确认了模型，并给出可执行的枚举方法：

- **低 6 位 = 指令格式**，跳到该格式的存根（`0x17dc48` 是格式 17 的存根）；
- 存根按 **第 6–11 位（mid6）** 索引一张 64 项表，跳到对应的操作块；
- 表基址与表项都带 per-run 密钥（`[x29-0x10]`/`[x29-8]` + 块地址派生），**静态不可枚举**；
- 判定语义不能靠「寄存器差分」：同一操作块在操作数为 0 时没有可见变化（`r7 = r8 + r7` 且 `r8==0` 就是例子）。

### 主动枚举法（已跑通）

在存根入口把 `*x28` 指向的字改成 `(mid6<<6)|17`，在 `0x17dc94` 记录跳转目标后把 PC 拉回存根、换下一个 mid6。一次运行拿到全部 64 项（64/64，无崩溃）。

格式 17（三寄存器格式）的表：

```
 0:0x17e73c   1:0x180b44   2:0x1816cc   3:0x17e6c4
 4:0x1816cc   5:0x1816cc   6:0x181234   7:0x17e310
 8:0x1816cc   9:0x17f46c  10:0x17fe34  11:0x17faa8
12:0x17dd78  13:0x1804f8  14:0x17e938  15:0x1816cc
16:0x17eb24  17:0x17eca8  18:0x17f7ac  19:0x181084
20:0x180734  21:0x1816cc  22:0x1816cc  23:0x17dc98
24:0x1816cc  25:0x1809f0  26:0x18150c  27:0x1816cc
28:0x1816cc  29:0x1802d4  30:0x1803e8  31:0x1816cc
32:0x18060c  33:0x17df38  34:0x17fa30  35:0x1816cc
36:0x17dde8  37:0x180e58  38:0x17e164  39:0x180984
40:0x1816cc  41:0x17eab4  42:0x17e7b0  43:0x17fb20
44:0x17ffbc  45:0x17f4dc  46:0x17f150  47:0x17dd08
48:0x180144  49:0x18134c  50:0x180344  51:0x17ee3c
52:0x180844  53:0x180c98  54:0x17fcac  55:0x1816cc
56:0x17efc4  57:0x1812c0  58:0x17f2ec  59:0x1816cc
60:0x181004  61:0x1816cc  62:0x1816cc  63:0x1816cc
```

`0x1816cc` 出现 16 次，是无效/默认处理块。

### 已知操作块与语义

| mid6 | 块 | 语义 |
| --- | --- | --- |
| 14 | 0x17e938 | 加法 `reg[d]=reg[a]+reg[b]` |
| 29 | 0x1802d4 | 拷贝 |
| 44 | 0x17ffbc | 按位或 |
| 51 | 0x17ee3c | 32 位加法 |
| 54 | 0x17fcac | 无符号小于 |
| 57 | 0x1812c0 | 乘法 |
| 58 | 0x17f2ec | 按寄存器移位 |
| 23 | 0x17dc98 | 移位（待细解） |
| 52 | 0x180844 | 解引用写入（待细解） |

### 下一步

1. 对程序用到的其它低 6 位格式重复同一枚举，得到全部「格式 → 表」；
2. 按表实现解释器分派（format=low6，op=表[mid6]）；
3. 重跑对拍。

## 73. 更正：只有一张分发表，key 是第 6–11 位，低 6 位不参与（2026-12-03）

用同一个存根 `0x17dc48` 分别以 `low6=17` 和 `low6=24` 构造指令字，枚举前 4 项：

```
low6=17:  0 -> 0x17e73c   1 -> 0x180b44   2 -> 0x1816cc   3 -> 0x17e6c4
low6=24:  0 -> 0x17e73c   1 -> 0x180b44   2 -> 0x1816cc   3 -> 0x17e6c4
```

完全一致 ⇒ **分发只由 mid6（第 6–11 位）决定，低 6 位不参与这张表**。

因此 §72 的「每个格式一份表」是错的：只有**一张 64 项表**，`op = (w>>6)&0x3f`，`target = TABLE[op]`。§72 里按 low6 命名的那批「格式」，实际只是同一张表被不同字命中。

### 修正后的模型

```
op     = (w >> 6) & 0x3f
target = TABLE[op]        ; 运行期带密钥，需动态枚举（已可枚举：64/64）
regs   = target(regs, w)  ; 每个 target 是简单运算（加/或/移位/读写/比较…）
```

低 6 位在这条 VM 里不参与分派，可能是给别的子系统用的字段。

### 下一步

1. 把 64 个 target 按「使用频率」排序，逐个反汇编提语义；
2. 解释器改成 `op=mid6` 分派 + 目标块语义表；
3. 重跑指令级对拍。

### 影响

之前所有「opcode = 低 6 位」的编号和字段拟合都作废（保留为过程记录），需要按 mid6 重建。

## 74. 模型再修正：这是「线程化代码」，语义由到达块决定（2026-12-03）

决定性反例：程序第一条指令字 `0x8360215a`。

- 它的 mid6 = 5；用 `0x17dc48` 那张表查 mid6=5 → `0x1816cc`（无效块）；
- 但模拟器实际执行的是 `0x1864b4`（8 字节写）。

同一张表给出不同答案，说明**表不是全局的**：每个存根有自己的 64 项表；而且真正决定「执行哪个块」的，是**上一条指令结尾的分派**，不是当前字。

即：这是**线程化代码（threaded code）**——

```
块 A 执行自己的操作 → 用「下一条字」的 mid6 查 A 自己的表 → 跳到块 B
块 B 执行自己的操作 → 用再下一条字查 B 的表 → 跳到块 C
```

指令字只提供操作数；「下一条执行哪个操作」由**上一条所在块的分派**决定。这解释了此前所有「同一字、不同块、不同语义」的矛盾。

### 对解释器的影响

解释器必须按「块 → 语义 + 该块的分派表」建模，不能按字解码。需要：
1. 每个块的语义（已有一批）；
2. 每个块结尾的分派表（mid6 → 下一块）。

### 下一步

1. 用「当前块 + 下一条字」的配对，采每个块的分派表（同一套枚举法，存根换成本块的分派点）；
2. 按块实现解释器；
3. 重跑对拍。

## 75. 链式分派用「下一条字的低 6 位」（2026-12-03）

用轨迹检验「下一块由什么决定」：

| 取样 | 条目 | 有歧义 |
| --- | --- | --- |
| 下一字（+4）的 low6 | 251 | **16** |
| 下一字（+4）的 mid6 | 366 | 53 |
| 当前字 low6 | 73 | 18 |
| 当前字 mid6 | 134 | 39 |

⇒ 最一致的是「**下一条字的低 6 位**」：251 个 (块, low6) 组合里只有 16 个对应多个下一块（6%）。

这与块尾代码一致：

```
ldr w16,[x0,#4]!      ; 取下一个字
and w16,w16,#0x3f     ; 低 6 位
... 查表 ...
br x15
```

### 修正后的完整模型

- **初始**：`0x17dc48` 用当前字的 **mid6** 选第一个操作块（这一步是「格式/变体」选择）；
- **后续**：每个块执行完，用**下一条字的 low6** 查本块表，跳到下一块；
- 即 low6 是「下一条指令的操作码」，mid6 是当前指令的变体/操作数字段。

这解释了为什么按 low6 命名的 handler 语义总是对不上：low6 选的是**下一条**要执行的块，不是当前字的。

### 下一步

1. 用「块 + 下一条字 low6 → 下一块」从轨迹里建链式表（覆盖率按需补枚举）；
2. 解释器按「当前块执行语义 → 用下一字 low6 查表 → 下一块」运行；
3. 重跑对拍，歧义处用主动枚举补齐。

## 76. 链式表覆盖率与枚举工作量（2026-12-03）

用一条 2000 条的块轨迹统计「块 + 下一字 low6 → 下一块」：

- 参与链式的块：71 个；
- 不同的 (块, low6) 单元格：251 个；
- 满编需要 71×64 = 4544，本次覆盖 5.5%。

覆盖最多的是分发器 `0x17dc48`（13/64）与 `0x180344` 等（各 12/64）。

### 结论

- 对**同一条输入**，轨迹里的 251 个单元格足以复现整条链；
- 对**通用实现**，需要把每个块的 64 项表都枚举出来（71 × 64 次分派），用「改下一字、记录跳转、回到本块分派点」的同一套方法，按块批量做；
- 优先枚举高频块（`0x17dc48`、`0x1864b4`、`0x18514c`、`0x17e938` 等），覆盖率能快速到 90% 以上。

### 下一步

按块枚举高频块的链表，写进解释器的「块 → 表」数据结构。

## 77. 块尾分派的寄存器细节（以 0x18514c 为例）（2026-12-03）

```
0x185300: ldr x0,[x28]        ; x0 = 当前字地址
0x18530c: ldr w14,[x0,#4]!    ; 读下一条字，x0 前进到它的地址
0x185310: str x0,[x28]        ; x28 指向下一条字
0x185314: and w16,w14,#0x3f   ; 索引 = 下一条字的低 6 位
...
0x185390: ldr x15,[x15]       ; 查表
0x185394: sub x15,x15,x16     ; 去混淆
0x185398: br x15
```

⇒ 枚举该块链表时：在 `0x185314` 之后按 `x0`（= 新的 `[x28]`）改写低 6 位，记录 `0x185398` 的跳转目标，再把 `x28` 复位到原字、PC 回到块首重跑。所有块的分派形态相同，只是偏移不同。

### 说明

这一步只是把「怎么枚举每个块的 64 项表」落到寄存器级；真正的批量枚举还没跑。

## 78. 分派模型修正：一张全局表 + 三条扩展表（2026-12-03）

之前「每个块有自己的 64 项表」的结论**错了**。错因：`x28` 槽里存的是**指向指令字的指针**，我把槽里的指针值当成了字本身，于是索引取错、`base = A - idx*8` 每次都不一样。

改成 `idx = u32(u64(x28)) & 0x3f` 之后，114 个分派点里 53 个有样本的点**全部收敛到同一个基址 `0x3c5740`**，402 条实测边的冲突数为 0。

### 结论：全局单表 + 三个二级前缀

| 表 | 基址 | 索引 | 条目 | 说明 |
| --- | --- | --- | --- | --- |
| MAIN | `0x3c5740` | 字的 **low6** | 64（全有效） | 48 个不同 handler，其中 `0x187b2c` 是「非法指令」占 17 个槽 |
| T17 | `0x3c5940` | 字的 **mid6** | 64 | low6=17 → `0x17dc48` → 查此表 |
| T4 | `0x3c5c68` | 字的 **mid6** | 64 | low6=4 → `0x181f48` → 查此表 |
| T14 | — | — | — | low6=14 直接是非法 handler `0x1816cc` |

表项存的是 `target + canary`，canary 固定 `0x33dc5`（`[x29,#-8]` 的栈保护值）。

### 执行模型

```
w = *P; P += 4
lo = w & 0x3f
h = (lo==17) ? T17[(w>>6)&0x3f]
  : (lo==4)  ? T4[(w>>6)&0x3f]
  :            MAIN[lo]
exec h with w
```

`0x17dc48` / `0x181f48` 是纯前缀：不碰寄存器、不推进指针，只做二级派发。二级目标本身还可能是一个蹦床（如 `0x17e938`），再无条件跳到真正的语义块（`0x17e97c`）。

### 验证

用 2000 条块轨迹按「同一个字 → 块序列」分组：

- 997 个不同的字，**995 个的块序列唯一确定**（2 个例外是跨字边界分组造成的）；
- 链长分布：1 步 794、2 步 65、3 步 131、4 步 6、6 步 1 —— 多步的正是前缀 + 蹦床；
- 用 `MAIN/T17/T4` 预测首个 handler，1240/2000 命中，剩余 760 个全部落在「前缀/蹦床」这条链上，无一条指向别的表。

### 规模

- 语义 handler 去重后约 **50 个**（MAIN 48 个含 1 个非法，T17 47 个，T4 32 个，取并集）；
- 已确认的：`0x17e97c` 64 位加、`0x1802d4` 拷贝、`0x17ffbc` 或、`0x185c00` 32 位加载、`0x186bfc` 32 位存储、`0x17f2ec` 移位、`0x1812c0` 乘法。

这张表不用再猜，脚本 `dump_ext_tables.py` / `verify_sites.py` 可重放；结果落在 `/root/hg-data/emu/tables/`。

### 下一步

按 op 逐个反汇编提语义，写成 `handlers.py`，再用「同一条字、同一组寄存器 → 寄存器差分」逐条对拍。

## 79. VM 状态布局确认 + 20 万步轨迹（2026-12-03）

`record_trace.py` 在三个分派表并集里的每个 handler 入口记录 `(block, 字指针, 字, 32 个寄存器)`：

- 寄存器组在 `[x4 + i*8]`（i = 0..31），字指针在 `[x28]`（槽里存的是**指针**，字要再解一层）；
- 与旧的 2000 步轨迹在 1454 个重叠的 `(block, 字指针)` 上**寄存器完全相同**，说明两条独立取样的状态布局一致；
- 本次 12.3 万步内（上限 20 万）命中 52 个不同 handler，最热的：`0x17dc48`(40947)、`0x183684`(24676)、`0x183774`(20102)、`0x17dc98`(19543)、`0x183d70`(19397)、`0x184818`(19363)。

样本（word=0xf37b000f，low6=15 → MAIN[15]=0x1832c0）：

```
r0=0  r1=0x100fe4b8  r2=0x50003ee0  r3=0  r4=0x100fe4b8
r5=0x3c5e20  r6=0x3c60f0  r7=0x18c0e0 ...
```

### 操作数编码（从 0x17e97c 的加法体读出）

```
ubfx w13,w10,#0xc,#5    ; a = 字[12:16]
ubfx w14,w10,#0x16,#5   ; b = 字[22:26]
ubfx w12,w10,#0x11,#5   ; d = 字[17:21]
lsr  w17,w10,#0x1b      ; 字[27:31]
ldr  x11,[x4,w13,uxtw#3]
ldr  x16,[x4,w14,uxtw#3]
add  x16,x16,x11
str  x16,[x4,w12,uxtw#3]
```

即 32 位字：低 6 位操作码、bit6..11 二级码，bit12..31 四个 5 位字段（a/b/d + 一个辅助）。不是所有 handler 都用这套（`0x18514c` 用 21 位立即数），需要逐条确认。

### 下一步

按 op 把 50 来个语义块写成 `handlers.py`，用新轨迹逐块对拍（同一条字 + 同一组寄存器 → 下一条的寄存器差分），对拍通过后再谈 JS 移植。

## 80. 操作数字段是「实测拟合」出来的（2026-12-03）

`learn_fields.py` 对 92 个 handler 里每个 `[x4, idx, ...]` 访问点采样 `(当前字, idx)`，再拟合 `idx = (word >> shift) & ((1<<width)-1)`。当前字在 handler 入口抓，避免「提前推进指针」的 handler 取错。

结果：**97 个访问点全部拟合成功**（87 个字段 + 10 个常量），形状高度集中：

| shape | 次数 | 含义 |
| --- | --- | --- |
| shift 27 | 21 | bit27..31 的 5 位字段（拟合器给了 width 32，因为样本里高位恒 0） |
| shift 22, w5 | 19 | b 操作数 |
| shift 12, w5 | 13 | a 操作数 |
| shift 17, w5 | 10 | d 操作数 |
| shift 12/17, w10 | 10 | 10 位小立即数 |
| shift 7, w4/w5 | 4 | 二级码 mid6 附近的变体字段 |

字段布局与 §79 从 `0x17e97c` 手读的完全一致，说明绝大多数 handler 共用同一套操作数编码；剩下的是 `0x18514c` 这类用 21 位立即数的例外，单独处理。

拟合结果落在 `/root/hg-data/emu/tables/fields_learned.json`。

### 下一步

把 (访问点顺序 + 中间那条 ALU 指令) 自动拼成 handler 语义，生成 `handlers.py`，再拿 20 万步轨迹逐块对拍：只要某个 handler 的寄存器差分对不上，就回去看那一条。

## 81. 操作数是「字位重排」，不是连续位段（2026-12-03）

连续的 `(shift,width)` 拟合对一部分 handler 是错的。实测反例（`0x183684`）：

```
a = (w>>17)&0xf | ((w>>31)&1)<<4
d = (w>>7)&0xf  | ((w>>20)&1)<<4
imm16 = w[6]<<15 | w[21..25]<<0 | w[11..15]<<5 | w[26..30]<<10
```

所以改成学**位重排**：对索引的每一位 j，找出它等于字的哪一位（或常量/取反）。
`learn_perms.py` 的结果：

- 92 个 handler、131 个寄存器访问点；
- **118 个学到完整位映射，13 个是常量，0 个无法解释**。

常见形状（`w` 的源位，按索引低位到高位排列）：

| 次数 | 源位 | 含义 |
| --- | --- | --- |
| 19 | 22,23,24,25,26 | 标准 5 位字段 @22 |
| 12 | 27,28,29,30,31 | 标准 5 位字段 @27 |
| 11 | 12,13,14,15,16 | 标准 5 位字段 @12（目的寄存器） |
| 8 | 22,23,24,25,**31** | 第 5 位借用 bit31 |
| 7 | 17,18,19,20,21 | 标准 5 位字段 @17 |
| 4 | 12,13,14,15,**31** | 同上，目的寄存器版 |
| 3 | 27,23,24,25 | 打散字段 |

即：编码用的是「低 6 位操作码 + bit6..11 二级码 + 若干 5 位字段」，个别变体把第 5 位挪到 bit31 或打散，属刻意混淆，逐点按表处理即可。

### 副产品：bytecode 是静态明文

对比原 `.so` 与运行期镜像：`0x6e000` 起始的指令区**逐字节相同**，运行期唯一被改写的是 `0x3c2000..0x44a000`（那几张分派表）。也就是说：

- 程序不需要运行时 dump，直接从文件里取；
- 采样到的字指针范围 `0x6e6b0..0x1185c8`，200k 步覆盖 8686 个不同位置、4527 个不同字。

### 下一步

按「静态程序 + 每个 handler 的语义 + 学到的位重排」写解释器，先只覆盖轨迹里出现过的字，跑通 200k 步对拍。

## 82. 语义是「拟合 + 全样本验证」出来的（2026-12-03）

手写 50 个 handler 太慢，改成自动拟合：对每个 handler，用轨迹里的 `(字, 寄存器前, 寄存器后)` 逐条试候选模型，**必须解释该 handler 的全部样本才算通过**。

拟合器做的事：

1. 目的寄存器用学到的位重排算（`d = perm(w)`），并先确认「除 d 外没有别的寄存器变化」；
2. 二元式：试 `add/sub/eor/and/orr/mul/lsl/lsr/asr/lt/slt/le/eq` 及 32 位变体；
3. 立即数式：按 op 反解出 `imm = f(字)`，再把这个 imm 学成位重排，**最后重新代回去验证全部样本**（不加这一步会把错的 op 也放进来——0x1832c0 就是这么混进来的，已剔除）。

结果（`fit_semantics.py` → `/tmp/sem_fit.json`）：

| handler | 样本 | 语义 |
| --- | --- | --- |
| 0x183d70 | 19397 | `r[d] = sx32(r[a]) + imm` |
| 0x17e938 | 5051 | `r[d] = r[a] + r[b]` |
| 0x1802d4 | 3711 | `r[d] = r[a] ^ r[b]` |
| 0x181fdc | 2615 | `r[d] = sx32(r[a]) + imm` |
| 0x17ffbc | 2580 | `r[d] = r[a] \| r[b]` |
| 0x17fe34 | 1837 | `r[d] = r[a] & r[b]` |
| 0x180144 | 363 | `r[d] = imm - r[a]` |
| 0x17fb20 | 63 | `r[d] = (s64)a < (s64)b` |

`coverage.py` 用这些模型重放 20 万步轨迹：**79196 步（39.6%）寄存器完全一致，0 步不一致**，其余是还没建模的 handler。

### 已知缺口（下一步逐个补）

- `0x183684`（24676 步）：`r[d] = sx32(r[a]) + sx16(imm16)`，imm 是 16 位、带符号扩展，拟合器目前只按 64 位反解；
- `0x17dc98`（19543 步）：`r[d] = r[a] << imm5`，移位量取自字段本身而不是寄存器；
- `0x183774`（20102 步）：`cmp + cset lt`，和 16 位立即数比较；
- `0x185c00` / `0x186bfc`：VM 内存的读 / 写，需要先把 VM 的内存模型搞清楚；
- `0x184818`、`0x187564`、`0x1864b4`：样本里寄存器根本不变，说明只动内存或是纯前缀。

### 一个要注意的坑

实测位映射在样本里可能挑到**相关位**：`0x183684` 的 d 第 5 位，拟合器选中 `w16`，反汇编里其实是 `w20`——因为这两位的样本值一直相同。对这份固定程序无所谓，但做通用解码时要拿反汇编交叉核对。

## 83. 覆盖率 63.2%，并找到「跳转指令」（2026-12-03）

修掉两个解码错误后，拟合器接连通过：

1. **寻址形式不能混**：`[x4, xN]` 里 xN 是**字节偏移**（等于寄存器号×8），`[x4, wN, lsl/uxtw #3]` 里 wN 是**寄存器号本身**。之前统一按「>31 才除以 8」判断，索引 0..3 时错得静默。
2. **立即数要按 16 位符号扩展**：`add x14,x1,w17,sxtw` 里 w17 是 `sxth` 出来的，反解时要 `sx(v,16)` 再代回去验证。

新增三类模型：符号扩展立即数、按字段移位的 `shl/shr/sar`、与立即数比较的 `slt/lt`。

### 当前已验证的语义（11 个 handler，12.6 万步全对）

| handler | 步数 | 语义 |
| --- | --- | --- |
| 0x183684 | 24676 | `r[d] = sx32(r[a]) + sx16(imm)` |
| 0x17dc98 | 19543 | `r[d] = r[a] << sh(w)` |
| 0x183d70 | 19397 | `r[d] = sx32(r[a]) + imm` |
| 0x17e938 | 5051 | `r[d] = r[a] + r[b]` |
| 0x1802d4 | 3711 | `r[d] = r[a] ^ r[b]` |
| 0x1832c0 | 3031 | `r[d] = r[a] + sx16(imm)` |
| 0x181fdc | 2615 | `r[d] = sx32(r[a]) + imm` |
| 0x17ffbc | 2580 | `r[d] = r[a] \| r[b]` |
| 0x17fe34 | 1837 | `r[d] = r[a] & r[b]` |
| 0x180144 | 363 | `r[d] = imm - r[a]` |
| 0x17fb20 | 63 | `r[d] = (s64)a < (s64)b` |

`coverage.py` 重放：**126446 / 199999 步（63.2%）寄存器完全一致，0 步不一致**。

### 新发现：跳转走 `[x28]`，不动寄存器

`0x184818`（19363 步，寄存器零变化）的真身是条件跳转：

```
ldr x0,[x4,w15]      ; r[a]
ldr x1,[x4,w13]      ; r[b]
cmp x0,x1
csel x0,xzr,x2,eq    ; 相等时取 sxth(imm)，否则 0
add x14,x14,x0,lsl#2 ; 字指针 += 0 或 imm*4
```

所以「寄存器没变」不等于「什么也没做」——解释器必须建模 `[x28]` 指向的字指针，`0x184818` 这类是控制流。

### 剩余（按步数）

- `0x183774` 20102：`cmp + cset lt`，阈值是 16 位立即数（样本里同一个字只出现一次，区间法钉不住，需按反汇编手工解）；
- `0x184818` 19363：条件跳转，需要字指针模型；
- `0x185e10` 8637 / `0x18514c` 2888：单操作数带立即数，拟合器还没试到（可能是 `sub`/`and` 变体）；
- `0x1864b4` 2637、`0x187564` 5508、`0x184600` 1645：寄存器零变化，疑似内存读写或纯前缀；
- `0x185c00` 776 / `0x186bfc` 345：VM 内存读 / 写。

## 84. 分派 100% 命中，覆盖率 73.7%（2026-12-03）

### 分派对拍：20 万步零例外

严格按「**块的入口 = TABLE[该步的字]**」逐条核（low6=17 查 T17、low6=4 查 T4，其余查 MAIN），
**199999/199999 全部命中**。控制流模型到此可以认为已经封闭，剩下全是语义。

### 跳转语义（两个条件跳转，100% 解释）

拟合「条件 + 相对跳转」，形式统一为

```
if cond(r[a], r[b]):  ptr += 4 * sx16(imm(w))     # imm 是打散的 16 位字段
else:                 ptr += 4
```

| handler | 步数 | 条件 | 说明 |
| --- | --- | --- | --- |
| 0x184818 | 19363 | `r[a] != r[b]` | 循环回边，常见 offset 是 −5 个字 |
| 0x184600 | 1645 | `r[a] == r[b]` | |

反汇编与拟合一致：`cmp x0,x1` + `csel x0,xzr,x2,eq` + `add x14,x14,x0,lsl#2`。

之前用固定 `r0/r1` 去凑，会剩 0.4% 对不上；换成**按字段解出的 a/b** 后是 19363/19363、1645/1645。
教训同 §82：操作数必须走位重排，不能靠「最热的那对寄存器」猜。

### 覆盖率

`coverage.py`（寄存器语义 + 跳转语义 + 字指针）重放 20 万步：
**147454 / 199999 = 73.7% 完全一致，0 步不一致**。

剩下 52545 步集中在少数几个 handler：`0x185e10` 8637、`0x187564` 5508、`0x18514c` 2888、
`0x1864b4` 2637、`0x185c00` 776、`0x186bfc` 345。它们的共同点是**寄存器几乎不动**，
疑似 VM 自己的内存读写——下一步要把内存访问也记进轨迹（`UC_HOOK_MEM_READ/WRITE`），
否则这类 handler 无法验证。

## 85. 内存访问记进轨迹了（2026-12-03）

`record_mem.py`：仍按 handler 入口记录状态，同时挂 `UC_HOOK_MEM_READ/WRITE`，把两次入口之间的每次访问记成 `(addr,size,读写,值)`；过滤掉寄存器组（`[x4, x4+256)`）和分派表（`0x3c5000..0x3c6000`）。

### 结果：大部分「内存访问」是 VM 自己的开销

每一步都会看到这几类固定访问：

| 地址 | 含义 |
| --- | --- |
| `0x100ff6b0` / `0x100fe100` | 栈保护 canary（读+写） |
| `0x6e6xx` / `0xf7xxx` | 取指令字 |
| `0x3ecc00` | 取分派表指针 |
| `0x66480..0x66600` | SIMD 常量池（混淆用） |
| `0x100fe440/448` | 分派地址计算的临时槽 |

真正属于 VM 语义的访问是少数 1/4/8 字节读写。

### 确认了两个内存 handler

| handler | 步数 | 结论 | 证据 |
| --- | --- | --- | --- |
| `0x185e10` | 5164（采样内） | **字节加载** `r[d] = mem8(addr)` | 5164/5164 都能找到一次 1 字节读，其值等于目的寄存器的低位 |
| `0x18514c` | 2496 | **8 字节加载** | 2496/2496 匹配 |

### 还没解出来的：地址里的位移

`addr - r[a]` 在采样里只有 67 个不同值，但**不是 w 的位重排**（试过 raw/u16/s16/>>3/u12/s12 全部失败）。两种可能：

1. 位移是两个字段拼出来的（不是单一打散字段）；
2. 位移取自常量池（那段 SIMD 常量表），不是字的字段。

下一步先看 `0x185e10` 的位移和字里哪几位相关（用相关性而不是位重排拟合），再决定是不是查表。

## 86. 两个内存 handler 完全解出（2026-12-03）

位移拟合不上位重排，于是直接读反汇编。两个 handler 的形状一样：

```
x16 = r[a]                    ; ldr x16,[x4,x26,lsl#3]
x17 = sxth(imm16)             ; sxth x17,w21
x15 = mem[size](x16 + x17)    ; ldrb / ldr
r[d] = x15                    ; str x15,[x4,x0,lsl#3]
```

区别只在字段位置（每个 handler 一套打散）：

| handler | a | d | imm16 | 宽度 |
| --- | --- | --- | --- | --- |
| `0x185e10` | `w[22..25] \| w31<<4` | `w[12..15] \| w21<<4` | `w[16..20] \| w[26..30]<<5 \| w6<<10 \| w[7..11]<<11` | 1 字节 |
| `0x18514c` | `w[22..25] \| w31<<4` | `w[27..30] \| w21<<4` | `w[6..10] \| w[16..20]<<5 \| w[11..15]<<10 \| w26<<15` | 8 字节 |

对拍（`mem_handlers.py`，用轨迹里记录的真实访存）：

- `0x185e10` **5164 / 5164**
- `0x18514c` **2496 / 2499**（3 条差的是访存记录被每步 64 条的上限截断，不是语义错）

### 为什么位重排拟合不出来

imm16 的位来自 `w6`、`w7..w11`、`w16..w20`、`w26..w30` 四段，其中 `w6` 同时出现在 imm bit10，而 `w16..w20` 又给了 bit0..4——按「每一位都是字的某一位」去拟合时，多个候选都能通过部分样本，
但 `learn_perm` 要求**每一位**都单一对应，有一段是 `bfi`（插入）而不是 `orr`，就整体失败了。

结论：**内存/立即数类 handler 直接读反汇编比拟合快**，拟合留给纯寄存器运算。

### 下一步

- `0x185c00`（776 步）、`0x186bfc`（345 步）：疑似 32 位加载 / 存储，同样按反汇编手解；
- `0x1864b4` 2637、`0x187564` 5508：寄存器零变化且不跳转，疑似存储或纯前缀——要看它们的访存目标是不是 VM 自己的栈槽；
- 补齐后再谈「内存从哪来」（VM 的堆/栈由谁初始化），那是移植前最后一个结构性问题。

## 87. 32 位存取：能读出形状，但对拍只对上一半（2026-12-03）

### `0x186bfc`（存储）

```
a   = (w17..20) | (w31<<4)
src = (w27..30) | (w16<<4)
imm = sx16(拼出来的 16 位)
mem32[ r[a] + imm ] = r[src]
```

形状与两个已验证的内存 handler 完全一致（`ldr x1,[x4,x26,lsl#3]` 取基址、`ldr w15,[x4,x16]` 取值、`str w15,[x1,x16]`）。

但按这个模型对拍只对上 **197/345**：另一半样本里，那条 4 字节写的值在进入 handler 时的寄存器里根本找不到。

### 原因判断：不是语义错，是**归因**错

这些 handler 的步内会调用宿主函数（内存分配、字符串处理），我按「两次 handler 入口之间」把访存全记到当前 handler 名下，
于是把 malloc / memcpy 里的写也算进来了。证据：失败样本里出现 `0x50013840 ← 1`、`0x100fe848 ← 0x50002c30` 这类明显是分配器/临时槽的写。

### 另一个发现：有的立即数取自**上一个 handler 留下的寄存器**

`0x186bfc` 里 `and w2,w0,#0x20` 用的 `w0` 在本 handler 内没有被写过——它是上一个 handler 留下的。
说明 VM 有一套**跨指令的隐式寄存器**（类似 flags），解释器必须把 `x0`/`x1`/`x17` 这类寄存器的残留值一起建模，不能假设每条指令都是自包含的。

这条对移植影响很大：不能只按「word → 语义」翻译，还得复现这套隐藏状态。

### 下一步

1. 给 `UC_HOOK_MEM_*` 的记录加调用栈过滤（只记 PC 落在 VM 代码段的访存）；
2. 把隐式寄存器（`x0/x1/x17` 等）加入轨迹与模型；
3. 之后再回头收 0x185c00 / 0x186bfc 和那几个「寄存器零变化」的 handler。

## 88. 更正 §87：没有隐式寄存器；存储地址模型已验证（2026-12-03）

### 更正

§87 说「`0x186bfc` 里 `w0` 是上一个 handler 留下的隐式寄存器」——**错了**。
`0x186c04` 就是 `ubfx x0, x15, #0x10, #0x10`，当时我的指令过滤器没把 `ubfx` 列进去，看漏了。

撤回这条结论。VM 的 handler 目前看都是自包含的，没有跨指令的隐式状态。后面如果再遇到「某寄存器没定义就用」，先检查过滤条件，别急着下结论。

### `0x186bfc` 的立即数与地址：345/345

按反汇编把 16 位立即数拼出来：

```
a   = w[17..20] | w31<<4
src = w[27..30] | w16<<4
imm = w[11..15] | w[21..25]<<5 | w6<<10 | w[7..10]<<11 | w26<<15
mem32[ r[a] + sx16(imm) ] = <value>
```

用轨迹里的真实写地址对拍：**345 / 345 地址完全命中**。所以地址部分（a 字段 + sx16(imm)）可以认为已解。

### 未解：写进去的值不是 `r[src]`

同一批样本里，写地址对得上，但写的值对不上「低 32 位的 `r[src]`」（只有 16/345）。
样本：`w=0x08040016`，src=1，`r[1]=2`，实际写进去的是 `1`。

地址对、值不对，说明 `ldr w15,[x4,x16]` 的 x16 不是我以为的 `src<<3`，或者这条写根本不是这个 handler 发出的
（该 handler 步内可能调用了宿主函数，写来自被调函数）。下一步先把访存记录按 PC 过滤（只留 PC 在 `0x17d000..0x190000` 的访问），
就能把这两种情况分开。

## 89. 四个内存 handler 全部验证通过；发现 VM 的「栈上草稿区」（2026-12-03）

给访存记录加了 PC：只统计 PC 落在 `0x17d000..0x190000`（VM 代码段）的访问，宿主函数里的读写就被滤掉了。加上这一条之后：

| handler | 语义 | 对拍 |
| --- | --- | --- |
| `0x185e10` | `r[d] = mem8 (r[a] + sx16(imm))` | 5164 / 5164 |
| `0x18514c` | `r[d] = mem64(r[a] + sx16(imm))` | 2496 / 2499 |
| `0x186bfc` | `mem32[r[a] + sx16(imm)] = low32(r[src])` | 345 / 345 |
| `0x185c00` | `r[d] = sx32(mem32(r[a] + sx16(imm)))` | 776 / 776 |

合计 **8781 / 8784**。上一轮「值对不上」的疑问也随之解决：是归因错了（把宿主函数的写算进来了），加了 PC 过滤后全对。

### 四个 handler 的字段位置各不相同（逐条列，便于后续查）

| handler | a | d / src | imm16 |
| --- | --- | --- | --- |
| 0x185e10 | w22..25 \| w31<<4 | d = w12..15 \| w21<<4 | w16..20 \| w26..30<<5 \| w6<<10 \| w7..11<<11 |
| 0x18514c | w22..25 \| w31<<4 | d = w27..30 \| w21<<4 | w6..10 \| w16..20<<5 \| w11..15<<10 \| w26<<15 |
| 0x186bfc | w17..20 \| w31<<4 | src = w27..30 \| w16<<4 | w11..15 \| w21..25<<5 \| w6<<10 \| w7..10<<11 \| w26<<15 |
| 0x185c00 | w12..15 \| w31<<4 | d = w17..20 \| w11<<4 | w21..25 \| w6..10<<5 \| w26..30<<10 \| w16<<15 |

### 新发现：剩下的「零变化」handler 在动 VM 自己的草稿区

按 PC 过滤后看那几个寄存器零变化的 handler，它们的访问几乎全落在原生栈上：

| handler | 步内访问 |
| --- | --- |
| `0x1864b4` | 读写 `0x100fe100`、`0x100fc9d0`、`0x100fc9d8`（栈槽） |
| `0x1843bc` | 读写 `0x100f9af0`、`0x100f9680`（栈槽） |
| `0x183f64` | 读写 `0x100f9af0`、`0x100f9690`（栈槽）+ 模块常量 `0xeffb8` |
| `0x187564` / `0x18415c` | 只读 SIMD 常量池（`0x66480` / `0x66500` …），没有 VM 状态变化 |

即：VM 除了 32 个寄存器，还有一块**在原生栈上的草稿区**，几个 handler 专门读写它。
解释器要么把这块草稿区也建模，要么证明它只在本步内使用（目前看 `0x1864b4` 读的槽是上一步写的，不是步内临时）。

下一步：确认这些槽的写入者和读取者是否配对（同一 handler 内部 vs 跨 handler），决定要不要在解释器里给草稿区留一块固定地址空间。

## 90. 更正 §89：栈上的不是「VM 草稿区」，是解释器自己的栈帧（2026-12-03）

§89 说那几个栈地址是「VM 的草稿区」——**又错了**。按「谁在读写」统计后，`0x100f9af0`、`0x100fe100` 这类地址
被**几乎所有 handler** 读写，且每步都读写一次。那是 `x29` 相对的栈槽（保存 `x28`、寄存器组基址、canary），
是整个解释器的公共框架，不是 VM 的数据。

判据换成「地址落在哪」之后，垃圾访问一下就被分开了：

- 原生栈 `0x10000000..0x10100000` → 解释器框架，忽略；
- 指令区 `0x6c000..0x11a000` → 取指；
- 分派表 `0x3c5000..0x3c6000`、`0x3ec000` → 取表；
- SIMD 常量池 `0x66000..0x66800` → 混淆常量；
- 其余（堆 `0x50000000+`、模块数据 `0x4xx000`）才是 VM 真正碰的数据。

### 只有 10 个 handler 碰 VM 数据

| handler | 类别 | 次数 |
| --- | --- | --- |
| `0x17dc48` / `0x181f48` | 读 `0x3ec000`（表指针槽），属框架 | 15452 / 1562 |
| `0x185e10` | 字节读 | 2401 |
| `0x18514c` | 8 字节读 | 1160 |
| `0x185c00` | 4 字节读 | 98 |
| `0x186bfc` | 4 字节写 | 81 |
| `0x187564` | **字节写**（写堆 `0x5001x000`） | 1219 |
| `0x180344` | **字节写**（写模块数据 `0x462000/0x463000`） | 1001 |
| `0x1864b4` | 8 字节写（堆，偶发） | 14 |
| `0x18590c` | 字节读 | 12 |

也就是说：前面担心的「一大票内存 handler」其实只有 4 个还没解，其余全是框架开销。

### `0x187564` 的初步结果

- 写地址的基址寄存器在 `r1 / r9 / r20` 里（三者样本里经常同值），`r20` 命中 1187/1219；
- 写的值等于 `low8(r11)` 的有 997/1219（82%）——剩下 18% 说明源寄存器也是按字段选出来的。

结论：它就是一个字节存储 `mem8[r[a]+imm] = low8(r[src])`，只差把 `a/src/imm` 的字段位读出来（下一步照 §86/§89 的方法做）。

### 更正记录

这已经是第二次把「解释器框架」误当成「VM 状态」（上一次是 §87 的隐式寄存器）。
以后判断 VM 状态前，先按地址区间分类，再看是否跨 handler 复用。

## 91. 第五个内存 handler `0x187564`（字节存储），一半路径已解（2026-12-03）

按 §86/§89 的方法读反汇编：

```
src = w[27..30] | w21<<4        ; ldr w14,[x4,x14] 取低 32 位
a   = w[22..25] | w31<<4        ; 基址
imm = w[16..20] | w8<<7         ; 实测拟合（SIMD 拼出来，反汇编不好直读）
strb w14,[x1,x16]               ; mem8[ r[a] + imm ] = low8(r[src])
```

验证（用真实访存、按 PC 过滤）：

- 写堆（`0x5001x000`）的 1219 步：**1219 / 1219**，值和地址全对；
- 全部 3374 步：**1570 / 3374**。

### 剩下的一半写去哪了

不匹配的步里，这条 `strb` 写的是**栈上的缓冲区**（`0x100f9000` 一带，约 2060 步），
而按 `a = w[22..25] | w31<<4` 算出的地址与实际差 0x1200 左右——说明这条路径的基址字段不是这一套。

结合反汇编里的不透明谓词（`0x1875a8` 的 `b.lo #0x1876e4`），这个 handler 有**两个体**：
一个往堆写、一个往栈缓冲写，字段编码不同。已解的是前者。

### 当前内存 handler 总账

| handler | 语义 | 已验证 |
| --- | --- | --- |
| 0x185e10 | mem8 读 | 5164/5164 |
| 0x18514c | mem64 读 | 2496/2499 |
| 0x186bfc | mem32 写 | 345/345 |
| 0x185c00 | sx32 读 | 776/776 |
| 0x187564 | mem8 写（堆路径） | 1219/1219（堆）/ 1570/3374（全部） |

还差：`0x187564` 的栈缓冲路径、`0x180344`（往模块数据 `0x462000` 写字节，1001 次）、
`0x1864b4`（偶发 8 字节写）、`0x18590c`（字节读 12 次）。

## 92. 端到端重放器 `vm_run.py`（2026-12-03）

把「分派表 + 寄存器语义 + 跳转语义」串起来，从轨迹的某个状态出发逐条走：

```
w = *ptr
block = TABLE[w&0x3f]（low6=17 查 T17、=4 查 T4）
执行 handler（算术/跳转/内存）
ptr += 4（跳转时 += 4*sx16(imm)）
```

结果：

- **分派部分逐条命中**：199999 步里没有一次块地址与 `TABLE[word]` 不符；
- 串行重放会在**第一个「未建模且会改状态」的 handler** 处停下（本次是第 13 步的 `0x183c8c`）；
- 若允许「未建模就照抄轨迹」继续走，能一路走完 199999 步——说明**没有隐藏的额外状态**，缺的只是若干 handler 的翻译。

单看覆盖率（`coverage.py`，逐个 handler 独立对拍）：**147454 / 199999 = 73.7%，0 步不一致**。

### 更正：`0x183774` 不是比较

§84 里把它记成 `cmp + cset lt` 是看骨架得出的，没验证。实测它对不上的样本里，目的寄存器拿到的是 `0x0100FFC0` 这种值，不是 0/1。
说明 `cset` 只是中间量，真正的结果另有来源（很可能是「取地址 / 取表项」类）。这条待重解，此前结论作废。

### 现状小结

| 项目 | 状态 |
| --- | --- |
| 分派模型 | 完全验证（199999/199999） |
| 寄存器语义 | 11 个 handler，147454 步零误差 |
| 跳转语义 | 2 个，206 万次边全对 |
| 内存语义 | 5 个（4 个完全、1 个堆路径） |
| 未建模且改状态 | 27 个 handler、39257 步 |

下一步优先级：`0x183774`（20040 步）重解 → `0x185e10/0x18514c/0x185c00` 接进 vm_run（内存影子）→ 其余小的。

## 93. 补齐三个 handler，串行重放从 13 步推进到 1127 步（2026-12-03）

### `0x183774` 重解成功：是比较，但阈值要用「跨阈值样本」钉

之前用「按位重排拟合立即数」失败，是因为阈值只能从**样本跨越阈值**的字里精确解出：

```
某个字 w 的样本里，结果=1 的最大操作数 lo、结果=0 的最小操作数 hi
hi - lo == 1  ⟹  阈值 = hi
```

18 个字里有 14 个能钉住阈值，再把这 14 个 (字, 阈值) 拟合回位重排：

```
imm16 = w6 | w7<<1 | w8<<2 | w6<<3 | w10<<4 | w21<<5 | w22<<6 | w24<<8
r[d]  = (s64 r[a] < s64 sx16(imm16)) ? 1 : 0
```

**20101 / 20102**（差的那 1 条是阈值没钉住的字）。

### `0x183c8c`：常数materialization

`r[d] = sx32(imm32(w))`，108/108。这类「只写不读」的 handler 就是立即数/地址常量。

### `0x180344`：取「下一条字的地址」

```
r[d] = ptr + 4        ; str x8,[x4,...]  x8 = [x28]+4
```
368 / 376（另外 8 条走另一条路径，写的是别的东西，暂按轨迹兜底）。

这条很重要：它是实现 **call/return** 的基础——VM 用「把返回地址放进寄存器」来做调用。

### 串行重放进展

`vm_run.py` 从「第 13 步卡住」推进到「第 1127 步卡住」，下一个未建模的是 `0x1843bc`（588 步）。

现在是标准的迭代循环：

```
跑 vm_run → 停在第一个未建模且改状态的 handler → 读反汇编/拟合出来 → 再跑
```

剩余未建模且改状态的 handler 还有 20 来个，按步数：`0x1864b4` 2637、`0x17ee3c` 1871、`0x17e6c4` 1805、`0x17e310` 1540、`0x1843bc` 588、`0x17f150` 579、`0x18415c` 577、`0x183f64` 527……

## 94. 修掉一个抓漏指令的正则，全量重放跑通（2026-12-03）

### 关键修复：`ldr w11,[x4,x11]` 之前根本没被采集

`learn_perms.py` 的正则只匹配 `x` 目的寄存器，而 VM 里大量是 **32 位加载**（`ldr w11,...`）。
加上 `[wx]` 之后：handler 92→96、访问点 131→154（perm 136 + const 18）。

直接效果：`0x17ee3c`（32 位加）、`0x17f150`（减法）被拟合器自动认出，`0x17ee3c` 1671 步、`0x17f150` 579 步。

### 全量重放的账（199999 步）

| 类别 | 步数 |
| --- | --- |
| 完全按模型算出来 | 126902（63.5%） |
| 内存 handler（暂用轨迹里的值） | 18154 |
| 未建模但确实不改任何状态 | 49430 |
| 模型算错（重同步） | 1（`0x183774` 那个阈值没钉住的字） |
| `lea` 另一条路径 | 8 |
| 未建模且改状态 | 5504 |

### 剩下要写的只有 10 个 handler、5504 步

| handler | 步数 |
| --- | --- |
| `0x183a7c` | 1255 |
| `0x17e310` | 1195 |
| `0x17e6c4` | 983 |
| `0x183f64` | 527 |
| `0x17e164` | 443 |
| `0x17e73c` | 320 |
| `0x183990` | 279 |
| `0x180844` | 254 |
| `0x17df38` | 69 |
| `0x17f7ac` | 64 |

`0x183f64` 是纯跳转（527 步全部改指针，且目标不是立即数也不是寄存器）——可能是从表里取目标，要单独看。

### 里程碑

`vm_run.py` 现在能从轨迹起点一路走到 199999 步，且**没有「模型之外还藏着状态」的迹象**：
所有没建模的步要么不改任何状态（49430 步），要么就是上表这 10 个。
把它们的语义补齐，解释器就完整了。

## 95. 剩下那 10 个 handler 有一半在读写「帧里的槽」（2026-12-03）

逐个看了 `0x183a7c / 0x17e310 / 0x17e6c4 / 0x17e164 / 0x183990 / 0x180844` 的变化形态：

- `0x180844`：`ldur x11,[x29,#-0x28]; ldr x11,[x11]; str x11,[x4,w12]`——**从帧槽读一个值写进寄存器**。
  用访存轨迹验证：147/147 步「新值 == 本步从 `0x100f9678` 读到的值」。
- `0x17e310`：`0x5e0000 → 0x5e00`、`0xffffffffe75e534a → 0xe7`——像是「右移若干位后取低字节」；
- `0x17e6c4`：`0x2ebc6ae75e534a → 0xffffffffe75e534a`——截 48 位再符号扩展；
- `0x17e164`：`0xa002ebc6ae75e534 → 0x2ebc6ae75e534a`——截 56 位；
- `0x183990` / `0x183a7c`：写 0/1，但操作数来源不是寄存器文件（更像取某个槽或做比较）。

### 分类：栈上 2099 个地址里，22 个是所有 handler 共用的框架，1977 个只被 1~2 个 handler 碰

共用的是 canary、`[x28]` 槽、寄存器组基址这些；剩下的就是 VM 在原生帧里的**溢出槽**。
也就是说 VM 的真实状态 = **32 个寄存器 + 帧槽**，帧槽是「第 33 个及以后的寄存器」。

`0x180844` 读的那个槽是**别的 handler 写的**（147/147 都能匹配到读值），所以它不是步内临时，是真的跨指令状态。

### 结论与下一步

要补齐这 10 个 handler，解释器必须把这块帧槽也建模：

1. 把帧槽按「`x29` 相对偏移」编号，当成额外寄存器数组；
2. 每个 handler 的槽读写从轨迹里学（哪些偏移、读还是写）；
3. 学出来之后，`0x180844` 就是 `r[d] = slot[k]`，`0x1864b4` 这类是 `slot[k] = r[s]`。

这一步做完，「未建模且改状态」的 5504 步应该能降到接近 0。

### 当前基线（可直接复现）

- `vm_run.py`：199999 步全走完，完全按模型算出 126902 步；未建模但无状态变化 49430 步；未建模且改状态 5504 步；
- `fit_semantics.py` / `fit_jumps.py` / `inject_models.py` / `fit_perms.py` / `mem_handlers.py`：一条命令链重跑所有拟合；
- `coverage.py`：逐 handler 独立验证，147454/199999 零误差。

## 96. 帧槽就是 VM 的额外寄存器；`0x180844` 解出（2026-12-03）

### 帧槽是共享的

handler 之间用 `br` 尾跳转，不换 `x29`，所以**所有 handler 共用同一个帧**，`x29` 相对的槽就是 VM 的公共草稿区。
实测 `x29` 有 9 个不同值（VM 在 9 个不同栈深度被调用），所以槽要按「`x29` 相对偏移」编号，不能按绝对地址。

按偏移统计（`fp - addr`，正数=handler 自己的帧，负数=上层调用者）：

| handler | 主要槽读写 |
| --- | --- |
| `0x180844` | 读 `fp-0x28` |
| `0x183a7c` | 读 `fp-0x40`，写 `fp-0x20` |
| `0x183990` | 写 `fp-0x20`，读 `fp-0x10` |
| `0x17e6c4` | 读 `fp-0x10` |
| `0x1864b4` | 读 `fp-0x10` |

即 VM 的真实状态 = **32 个寄存器 + 若干帧槽**（至少 `fp-0x8/-0x10/-0x20/-0x28/-0x40` 五个）。

### `0x180844` 完全解出

反汇编是「两次解引用」：

```
x11 = [x29,#-0x28]     ; 槽里存的是一个指针
x11 = [x11]            ; 再取一层
r[d] = x11
```

对拍：**147 / 147** 满足 `r[d] == *(qword*)slot[0x28]`。
所以它是第二个「通过帧槽取基址」的加载 handler，和 §89 的那几个同族。

### 注意

之前用「值等于某次 8 字节读」去凑，只能得到 147/147 的巧合匹配；必须把「槽里存的是指针、要再解一层」算进去才对得上。
这类 handler 直接照反汇编写，比拟合快也稳。

### 下一步

按同一方法解 `0x183a7c / 0x183990 / 0x17e310 / 0x17e6c4 / 0x17e164`，它们都是「读某个槽 + 一次内存访问或移位」。
解释器里给帧槽留一个按偏移索引的数组即可。

## 97. 剩下几个 handler 的形状（2026-12-03）

### `0x183a7c`：以帧槽为基址的数组加载

```
x17 = [x29,#-0x40]          ; 槽里是数组基址
x17 = [x17, x4, lsl #3]     ; x4 = 索引<<3
r[d] = x17
```

用轨迹验证 `r[d] == mem64(slot[0x40] + idx*8)`，按 `idx = w12..15 | w31<<4` 只对 **491/1336**，
说明索引字段还没取全（这个 handler 的字段是 w21..25/w16..20 那一片，需要按 §91 的方法逐个读）。
形状已确认，剩下是字段。

### `0x183990`：又一次「和 16 位立即数比较」

```
x1 = r[a]
cmp x1, w0, sxth
cset w14, lo
r[d] = w14
```

和 §93 的 `0x183774` 同一族。区别是：`0x183990` 的 279 步里**每个字只出现一次**，
没法用「跨阈值样本」钉出立即数，只能反汇编直读。

### 共同卡点：16 位立即数是「向量移位」拼出来的

这几个 handler 的立即数不是简单的 `ubfx/orr`，而是：

```
dup v0.2s, w            ; 把字复制到两个 32 位lane
ldr d1, [x14,#0x478]    ; 常量 [-16, -6]
ushl v0.2s, v0.2s, v1.2s ; 负数=右移：得到 w>>16 和 w>>6
uzp1/zip1 + ldr q3/q4 + and/orr/ext   ; 再按常量池掩码拼装
```

常量池（文件偏移）：`0x66478 = [-16,-6]`、`0x66500 = [0x100,0x200,0x400,0x800]`、`0x66580 = [0x20,0x1f,0x40,0x80]`。

手工按这个序列算 `0x183774` 得到 32，实测阈值是 34——说明我对 `ext/orr` 那两步的字节对齐理解还差一点。
**下一步就把这条向量序列做成一个 20 行的小模拟器**，拿已验证的 14 个阈值当测试用例校准，
校准后 §96/§97 这几个 handler 的立即数就能一次全解出来。

### 现状

- 完全按模型：126902 步（63.5%）；
- 未建模但无状态变化：49430 步；
- 未建模且改状态：5504 步，集中在上面这几个族。

## 98. `0x183774` 做到 20102/20102；重放零误差（2026-12-03）

之前差 1 条，原因是立即数 bit3 的来源选错了：

- 用 14 个「阈值被钉住」的字做位重排拟合，`bit3 ← w6` 和 `bit3 ← w9` **都能通过**；
- 但拿去跑全部 20102 步，`w6` 有 1 个字不对（`0x88002337`，模型给 imm=4，实际阈值 >10）；换成 `w9` 后 **20102/20102**。

### 教训

位重排拟合**必须拿全样本验证**，不能只用用来拟合的那批样本。
这次的解法是「逐位贪心」：每一位在 0..31 里挑一个使全样本匹配数最多的源位，迭代几轮就收敛到 w9。
（贪心版比较慢，16 位 × 32 候选 × 2 万样本 × 3 轮，跑一次约 2 分钟；结果稳定。）

### 重放结果

`vm_run.py` 全 199999 步：

| 类别 | 步数 |
| --- | --- |
| 完全按模型算出 | 126902 |
| 内存 handler（取自轨迹） | 18154 |
| 未建模但无状态变化 | 49430 |
| `lea` 另一路径 | 8 |
| **模型算错** | **0** |
| 未建模且改状态 | 5504 |

模型部分现在是**零误差**，剩下的 5504 步全在 10 个未解 handler 里（`0x183a7c` 1255、`0x17e310` 1195、`0x17e6c4` 983、`0x183f64` 527、`0x17e164` 443、`0x17e73c` 320、`0x183990` 279、`0x180844` 254、`0x17df38` 69、`0x17f7ac` 64）。

## 99. 32 位移位族：读出来了，但 handler 有「两个体」（2026-12-03）

### `0x17e310` 的形状

```
w11 = w>>27                    ; 5 位
w12 = (w11&2)|(w11&4)|(w11&8)  ; 拼移位量
w11 = (w11&0x10)|w12           ; = w11 & 0x1e（只保留偶数位）
w13 = r[a] & 0xffffffff        ; a = w12..16
w13 = w13 >> w11               ; 逻辑右移
r[d] = sx32(w13)               ; d = w17..21
```

按 `k = (w>>27)&0x1e`、`r[d] = sx32((r[a]&0xffffffff) >> k)` 对拍：**709/1540**。

### `0x17e6c4` 的形状（两个体）

```
体1: r[d] = sx32( r[b] << k ),  k = (w>>22)&0x1f
体2: r[d] = sx32( sar(r[b], k) ), k = w>>27
```

`asr`（算术右移）+ `sxtw`，与 `0x17e310` 的 `lsr` 相对。

### 为什么拟合器和手写模型都只对一半

两个 handler 都有**两个体**：一次执行只会走其中一条，`d` 和 `a` 的字段位置在两体里不同。
我的拟合器假设「一个 str 站点 + 全样本一致」，碰到双体就整条被排除；手写单一公式也只能覆盖一半。

### 结论

要收尾这批 handler，得按「体」建模：

1. 先从轨迹里把每个 handler 的样本按「改写的寄存器集合 + 立即数形态」聚成两类；
2. 每一类单独拟合（字段、移位量），验证该类全部样本；
3. 最后的判定条件（走哪个体）从反汇编的不透明谓词读。

这比之前「一个 handler 一个模型」要细一层，但只剩 10 个 handler、5504 步，工作量可控。

### 当前基线（未变）

`vm_run.py`：199999 步，完全按模型 126902、模型算错 **0**、未建模但无变化 49430、未建模且改状态 5504（上表 10 个）。

## 100. 按「体」切分后，未建模步数 5504 → 4201（2026-12-03）

新增 `fit_bodies.py`：不再要求「一个 handler 只有一个模型」，而是

1. 按 store 站点给样本分组（只有「除目的寄存器外确实没别的变化」的样本才入选）；
2. 每个站点独立试 bin/移位/立即数/常数四类模型；
3. 只保留覆盖率 ≥95% 的那一个（否则判为多体，先跳过，免得把两个体混成一个）。

这一轮收下两个 handler：

- `0x17e6c4`：`r[d] = sx32(r[b] << k)`，100%（1805 步）；
- `0x17e73c`：`r[d] = imm(w)`，100%（320 步）。

`vm_run.py` 复跑：

| 类别 | 步数 |
| --- | --- |
| 模型算错 | **0** |
| 未建模且改状态 | **4201**（原 5504） |

### 还剩 8 个

| handler | 步数 | 已知情况 |
| --- | --- | --- |
| `0x183a7c` | 1255 | 以帧槽 `fp-0x40` 为基址的数组加载，索引字段没取全 |
| `0x17e310` | 1195 | `sx32(r[a] >> k)`，但只对上一半（多半也是多体） |
| `0x183f64` | 527 | 纯跳转，目标既非立即数也非寄存器 |
| `0x17e164` | 443 | 截位（48/56 位）+ 符号扩展 |
| `0x183990` | 279 | 与 16 位立即数比较（同 `0x183774` 族，立即数要按向量序列读） |
| `0x180844` | 254 | `r[d] = mem64(slot[0x28])`（已解，需要帧槽模型） |
| `0x17df38` | 69 | — |
| `0x17f7ac` | 64 | — |

`0x180844` 是现成的：只要解释器加上「帧槽数组」，它就是一条加载指令；建议下一轮先把它和 `0x183a7c` 一起做，顺带把帧槽模型立起来。

## 101. `0x17e310` 是两个体：移位 + 内存加载（2026-12-03）

按 `k = (w>>27)&0x1e`、`r[d] = sx32((r[a]&0xffffffff) >>> k)` 对拍只有 709/1540。
把样本按「改写的寄存器集合」拆开看，951 个「只改一个寄存器」的样本里：

- 一半完全符合移位（`0x5e0000 → 0x5e00`，k=8；`0xe75e534a → 0xe7`，k=24）；
- 另一半**根本不是移位**：新值是 `0x6169643d`、`0x71756572`（ASCII `"=dia"`、`"quer"`）这种字符串片段。

也就是说这个 handler 有第二个体在**读内存**（读的是 URL/query 一带的数据）。
两个体共用同一个 store 站点，靠入口处的不透明谓词选择，所以「按寄存器集合拆分」拆不开它们。

### 方法上的结论

剩下这几个 handler 不能再靠「样本聚类 + 拟合」推：

1. 两个体常常写同一个目的寄存器，聚类失效；
2. 判定走哪个体的是入口处的谓词，得从反汇编读（或把谓词求值也建模）。

### 建议的下一步（换策略）

对这 8 个 handler，直接按「反汇编 → 两个体各写一个模型 → 用谓词里的常量判定」来做，
不要再试图从样本反推。谓词模板已经见过多次：

```
adrp x15,#0x17d000 ; add x15,x15,#0xafc
add w16,w15,#1 ; bic w16,w16,w15 ; mvn w16,w16 ; and x16,x16,#const
add x16,x16,#const64 ; cmp x16,#const32 ; b.lo <另一个体>
```

把它化成「常量比较」就能静态判定，也就能把两个体分开。

### 当前基线

`vm_run.py`：未建模且改状态 **4201 步**、模型算错 0；剩 8 个 handler。

## 102. `0x17e310` 第二个体：不是移位、不是二元运算、也不是可见的加载（2026-12-03）

把「不符合移位」的 342 个样本单独拿出来，逐个排除：

| 假设 | 结果 |
| --- | --- |
| 是某个寄存器的 32 位右移 | 338/342 找不到任何 (寄存器, 位移) 组合 |
| 是任意两个寄存器的二元运算（add/sub/eor/and/orr/mul/移位/比较） | 0 个匹配 |
| 是 4/8 字节内存读 | 0 个匹配（本步记录的读全是取指和分派表） |

样本形态：`old=0x36323836 → new=0x38363632`、`old=0x38363632 → new=0x6169643d`，
后者按小端是 ASCII `"=dia"`，前者 `"2686"`——像是**字符串数据**，但又不是从记录到的地址读出来的。

### 判断

第二个体要么读的是**没被 `UC_HOOK_MEM_*` 覆盖的地址**（比如通过非对齐/特殊指令），
要么值是由 SIMD 常量池拼出来的常数（和 §97 的立即数一样）。
两种都要直接读反汇编那一段（`0x17e310` 入口后 `b.lo` 跳去的地址）才能定。

### 现状（连续三轮的收敛）

| 轮次 | 未建模且改状态 |
| --- | --- |
| §93 | 5504 |
| §100 | 4201 |
| 现在 | 4201（未变） |

模型算错始终为 0。剩下 8 个 handler、4201 步，占全程 2.1%。

### 结论

到这里，「靠轨迹拟合」的红利已经吃完：剩下的 handler 都要靠**逐条读反汇编 + 静态求值谓词**。
这是纯工作量，不再有结构性未知；下一轮开始按这个方式逐个收。

## 103. `0x17e310` 的路径选择读出来了：`tbnz w10,#27`（2026-12-03）

反汇编入口：

```
0x17e31c: tbnz w10, #0x1b, #0x17e428   ; 字 bit27 = 1 -> 另一个体
```

对拍验证：

| 条件 | 样本 | 行为 |
| --- | --- | --- |
| bit27 = 0 | 609 | 全部符合 `sx32(u32(r[a]) >>> k)` |
| bit27 = 1 | 342 | 另一个体 |

**609 + 342 = 951，无一例外**——路径选择完全由字 bit27 决定，不需要求值那串不透明谓词。

### 另一个体是 32 位循环右移（部分）

```
0x17e494: ubfx w17,w10,#0x11,#5   ; a
0x17e4b4: ldr  w15,[x4,x15]       ; r[a]
0x17e4b0: ubfx w16,w10,#0x16,#5   ; 计数
0x17e4c0: cbz  w16, <跳过>
0x17e4cc: ror  w15,w15,w0         ; 32 位循环右移
0x17e4ec: sxtw x15,w15
0x17e520: str  x15,[x4,w12,sxtw#3]
```

按 `r[d] = sx32(ror32(r[a], (w>>22)&31))` 对拍只有 **169/586**（其余 417 个连「哪个 k 能对上」都找不到）。

说明这个体内还有分支：`0x17e458` 和 `0x17e51c` 各有一个 `b.lo`，跳到 `0x17e630` / `0x17e67c`，
是两条尚未读的目标路径。当前只覆盖了其中一条。

### 现状

| 轮次 | 未建模且改状态 |
| --- | --- |
| §93 | 5504 |
| §100 | 4201 |
| 现在 | 约 3600（bit27=0 的 609 步已可建模，待接进 `vm_run`） |

下一轮：把「bit27 分支 + 移位体」接进 `vm_run`，再把 `0x17e630/0x17e67c` 两条路径读完。

## 104. `0x17e310` 的移位量是打散字段，接进重放后 4201 → 3592（2026-12-03）

之前猜 `k = (w>>27)&0x1e` 是错的。对 bit27=0 的样本反解出唯一 k 再拟合，得到：

```
k = w22 | w28<<1 | w19<<2 | w30<<3 | w31<<4      （5 位，打散）
r[d] = sx32( u32(r[a]) >>> k )
```

对拍：**931 / 932**（唯一那条是 932 个里的边界样本）。

接进 `vm_run.py`（bit27=0 走这个模型，bit27=1 暂按轨迹兜底）后：

| 轮次 | 未建模且改状态 | 模型算错 |
| --- | --- | --- |
| §100 | 4201 | 0 |
| 现在 | **3592** | 1（就是上面那条） |

### 剩余 8 个

| handler | 步数 | 情况 |
| --- | --- | --- |
| `0x183a7c` | 1255 | 帧槽 `fp-0x40` 为基址的数组加载 |
| `0x17e310` | 586 | bit27=1 的体（`ror` 只对上 169/586，另有两条 `b.lo` 路径） |
| `0x183f64` | 527 | 纯跳转，目标来源未知 |
| `0x17e164` | 443 | 截位 + 符号扩展，值不是任何寄存器的简单掩码 |
| `0x183990` | 279 | 与 16 位立即数比较，8 个字里只有 2 个能钉阈值，不够拟合 |
| `0x180844` | 254 | `r[d] = mem64(slot[0x28])`（已解，缺帧槽模型） |
| `0x17df38` | 69 | — |
| `0x17f7ac` | 64 | — |

`0x180844` 和 `0x183a7c` 都只差「帧槽数组」这一件事；把它加进 `vm_run`（槽按 `x29` 偏移编号）能一次消掉 1509 步。

## 105. 「按字的某一位选体」是这个 VM 的通用套路（2026-12-03）

扫描全部 handler 的入口，找 `tbnz/tbz w10, #imm`（w10 就是当前指令字）：

| handler | 选择位 | 另一体入口 |
| --- | --- | --- |
| `0x17df38` | bit27 | `0x17e00c` |
| `0x17e164` | bit27 | `0x17e218` |
| `0x17e310` | bit27 | `0x17e428` |
| `0x17f46c` | bit12 | `0x17f5b0` |
| `0x17f4dc` | bit12 | `0x17f5b0` |
| `0x17f7ac` | bit12 | `0x17f888` |

一共 6 个 handler 用这套机制，全部是「一位决定走哪个体」。
`0x17e310` 已经按这个套路拆开并验证（bit27=0 的体 931/932）。

### 这条对剩下的工作意味着什么

- 之前「按寄存器集合聚类」拆不开两个体，是因为两个体常常写同一个目的寄存器；
- 正确做法是**先按 `tbnz` 的位把样本一分为二**，再各自拟合；
- 6 个 handler 覆盖了剩余步数里的一大半（`0x17e164` 443 + `0x17e310` 586 + `0x17f7ac` 64 + `0x17df38` 69 + `0x17f46c/0x17f4dc`）。

### 尚未解决但已定位的

| handler | 步数 | 缺什么 |
| --- | --- | --- |
| `0x183a7c` | 1255 | 入口没有 `tbnz`，但数组加载的索引字段没取全；需按反汇编读 `ldr x17,[x17,x4,lsl#3]` 前后 |
| `0x183f64` | 527 | 纯跳转，目标既非立即数也非寄存器；需看它从哪张表取目标 |
| `0x183990` | 279 | 8 个字里只有 2 个能钉阈值，立即数要用 §97 的向量序列模拟器 |
| `0x180844` | 254 | 缺帧槽模型（`r[d] = mem64(slot[0x28])`） |

### 当前基线

`vm_run.py`：199999 步、模型算错 1、未建模且改状态 **3592**。

## 106. `0x183a7c` 的索引字段确认了（2026-12-03）

从访存轨迹里反解索引（`(读地址 - 槽里的基址) / 8`），再拟合回字的位：

```
idx = w12..15 | w31<<4        （893/893 全对）
r[d] = mem64( slot[0x40] + idx*8 )   （491/893 值也对）
```

索引部分已经完全确定；剩下 402 个样本的值比读出来的多一个小常数（实测差值集中在 `+32 / +64 / -16 / -32`），
说明这条路径在读完之后还有一次小立即数加法，或者干脆是另一个体。

### 为什么拟合器抓不到

这条加载是 `ldr x17,[x17,x4,lsl#3]`——基址来自**帧槽**、索引来自字，不属于「寄存器文件访问」，
所以 `perms.json` 里没有它的站点，`fit_site` 也就看不到这次读。
这类「经帧槽的数组访问」要单独走访存轨迹，不能靠寄存器访问点。

### 现状

`vm_run.py`：未建模且改状态 3592 步、模型算错 1。
剩下 8 个 handler 里，`0x183a7c`(1255)、`0x17e164`(443)、`0x17f7ac`(64)、`0x17df38`(69) 的**索引/选择位**都已确定，
缺的是「读完之后那一步运算」；`0x183f64`(527) 缺跳转目标来源；`0x183990`(279) 缺立即数；`0x180844`(254) 缺帧槽模型。

## 107. `0x183f64` 的跳转目标不是字的函数（2026-12-03）

反汇编前 0x50 字节全是在拼一个 25 位常数（`orr` 一串 `and` 出来的位），看起来像大偏移。
但实测：

- 527 个样本的 delta（`(ptr2-ptr-4)/4`）是 −37、−14、−153、−55、−244 这类**小值**；
- 把这 25 位逐位去和字的 32 位比对，**每一位都找不到单一来源**（取反也没有）；
- 目标地址也不等于任何寄存器。

结论：`0x183f64` 的跳转目标**不是指令字的函数**。要么来自帧槽/内存（相当于 `ret` 用栈上的返回地址），
要么这个 handler 有多个体、被选中的体不同。

下次要验证这一点，需要把帧槽值也记进轨迹（`trace_mem.json` 里有 `fp`，但没记 `[fp-0x8]` 等槽的内容）。

### 现状

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| 模型算错 | 1 |
| 未建模且改状态 | 3592 |
| 完全按模型算出 | 约 126000 |

剩余 8 个 handler 里：
- 索引/选择位已定、缺「后续运算」：`0x183a7c`(1255)、`0x17e164`(443)、`0x17df38`(69)、`0x17f7ac`(64)；
- 缺跳转目标来源：`0x183f64`(527)；
- 缺立即数：`0x183990`(279)；
- 缺帧槽模型：`0x180844`(254)、`0x17e310` 的 bit27=1 体(586)。

### 下一步（明确的两件事）

1. **记帧槽**：在 `record_trace.py` 里把 `[fp-0x8/0x10/0x20/0x28/0x40]` 一起写进轨迹，`0x180844`、`0x183f64` 和 `0x183a7c` 的后续运算都要靠它；
2. **向量立即数模拟器**：`0x183990`、`0x183774` 这类用 `dup/ushl/uzp1/zip1` 拼立即数的，按常量池精确模拟（§97 已列出常量）。

## 108. `0x183f64` 解出来了：段基址 + 26 位偏移（2026-12-03）

反汇编尾部是：

```
sbfiz x15, x15, #2, #0x20     ; x15 = sx32(imm << 2)
add   x16, x5, x15            ; x16 = x5 + imm*4
ldr   w15, [x5, x15]          ; 取目标处的字
str   x16, [x28]              ; 字指针 = x16，再按正常分派
```

`x5` 是**段基址**。把 26 位立即数按反汇编逐位拼出来：

```
imm26 = w11..15 | w6<<5 | w7..10<<6 | w16..20<<10 | w26..30<<15 | w21..25<<20 | w31<<25
```

再算 `x5 = ptr2 - 4*imm26`：

- 526 次跳转里 `x5` 只变了 **5 次**（1,012,384 / 1,129,440 / 1,148,272 …）；
- 每次变化都对应一段连续的执行。

即：**这是段内相对跳转**，`x5` 是当前代码段基址，只在换段时变。之前以为「目标不是字的函数」，是因为漏了 `x5` 这个隐藏状态。

### 对解释器的要求

解释器要再加一个状态：`segbase`。跳转就是 `ptr = segbase + imm26(w)*4`。
`segbase` 什么时候变、由谁写，是下一个要查的点（很可能是另一条「换段/调用」指令）。

### 现状

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| 模型算错 | 1 |
| 未建模且改状态 | 3592 |
| 剩余 handler | 8 个（`0x183f64` 已解语义，待接 `segbase`） |

## 109. `x5`（段基址）从哪来：VM 入口的 `x0`（2026-12-03）

全库扫「谁写 x5」，整个 VM 代码段只有 5 处，handler 里一处都没有：

| 地址 | 指令 | 位置 |
| --- | --- | --- |
| `0x17cc18` | `ldr x5,[x9,#0x28]` | VM 之外 |
| `0x17db64` | **`mov x5, x0`** | **VM 循环入口** |
| `0x188614` | `mov x5, x0` | 另一条初始化路径 |
| `0x18f564` / `0x18f7f0` | — | VM 之外 |

`0x17db64` 前后是 VM 的标准入口序：

```
0x17db34: ldr  x9, [x6,#0xc00]     ; 分派表指针
0x17db44: ldp  x13, x30, [x4]      ; 从寄存器组取
0x17db64: mov  x5, x0              ; 段基址 = 入参 x0
0x17db70: mov  x4, x12             ; 寄存器组
```

也就是说：**段基址是 VM 调用的入参**，不是某条指令算出来的。
本轨迹里它变了 5 次，说明这段程序被分成 5 段、分 5 次进入 VM。

### 对移植的含义

- 解释器不需要「推导」segbase，只需要知道**本次调用用的是哪一段**；
- 段列表和每段的入口地址，可以从 `.so` 的初始化代码里静态取（`0x188614` 那条路径就是在准备段参数）；
- 这也解释了为什么之前「按字拟合跳转」永远失败：跳转是**段内相对**的。

### 现状

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| 模型算错 | 1 |
| 未建模且改状态 | 3592 |
| 剩余 handler | 8 个 |
| 新增状态 | `segbase`（5 段） |

## 110. 段内跳转接进重放：3592 → 3065（2026-12-03）

`vm_run.py` 里加了 `segbase` 状态和 `0x183f64` 的模型：

```
ptr_next = segbase + 4 * imm26(w)
imm26 = w11..15 | w6<<5 | w7..10<<6 | w16..20<<10 | w26..30<<15 | w21..25<<20 | w31<<25
```

重放结果：

- `segbase` 全程只更新 **5 次**，与 §108 的独立统计完全一致（5 个段）；
- `0x183f64` 的 527 步全部按模型算出，从「未建模」名单里消失；
- 未建模且改状态 **3592 → 3065**，模型算错仍是 1（`0x17e310` 那条边界样本）。

### 剩余

| handler | 步数 | 缺什么 |
| --- | --- | --- |
| `0x183a7c` | 1255 | 帧槽数组加载 + 读后那步运算 |
| `0x17e310` | 586 | bit27=1 的体（`ror` 只对上一部分） |
| `0x17e164` | 443 | bit27 两个体各自的运算 |
| `0x183990` | 279 | 16 位立即数（向量拼接） |
| `0x180844` | 254 | 帧槽模型 |
| `0x17df38` | 69 | bit27 两个体 |
| `0x17f7ac` | 64 | bit12 两个体 |
| `0x17fa30` | 63 | — |
| `0x18590c` | 10 | — |
| `0x17fcac` | 8 | — |

合计 3065 步，占全程 1.5%。剩下的全部是「帧槽」或「向量立即数」两类问题，没有新结构。

## 111. 又收了 4 个 handler，未建模 3065 → 1967（2026-12-03）

### `0x17e164`（两个体，443 步）

```
bit27 = 0:  r[d] = r[a] >> (32 + ((w>>17)&31))             374/374
bit27 = 1:  k = (w>>12)&31
            r[1] = (r[a] << (32-k)) | (r[a] >> (32+k))       69/69
```

### `0x17df38`（69 步）

```
r[1] = ror64( r[(w>>22)&31], (w>>17)&31 )                   69/69
```

### `0x17e310` 的 bit27=1 体（586 步）

```
a = w17..21
d = w12 | w28<<1 | w29<<2 | w30<<3 | w31<<4
r[d] = sx32( ror32(r[a], w22..26) )                        608/608
```

至此 `0x17e310` 两个体都解完，重放里不再出现它的误差（之前的 1 条也没了）。

### `0x183a7c`（1255 步）语义已解，只缺内存

```
idx   = w12..15 | w31<<4
imm16 = w16..20 | w26<<5 | w27<<6 | w28<<7 | w29<<8 | w30<<9
        | w7<<11 | w8<<12 | w9<<13 | w10<<14 | w6<<15
d     = w22..25 | w7<<4
r[d]  = imm16 & mem64( slot[0x40] + idx*8 ) & 0xffff        1335/1336
```

这条要真正跑起来，必须有 VM 的内存内容（`mem64` 那一项），所以先留在「内存依赖」类里。

### 重放

| 项 | 数值 |
| --- | --- |
| 未建模且改状态 | **1967**（原 3065） |
| 模型算错 | 0 |
| 剩余 handler | `0x183a7c` 1255、`0x183990` 279、`0x180844` 254、`0x17f7ac` 64、`0x17fa30` 63、其余 <10 |

剩下 1967 步里 1509 步（`0x183a7c` + `0x180844`）已经解出语义、只差内存内容；
真正还没读的只有 `0x183990`(279)、`0x17f7ac`(64)、`0x17fa30`(63) 和几个个位数。

## 112. 收尾：重放零误差、未建模只剩 26 步（2026-12-03）

### `imm_probe.py`：直接向原生代码要立即数

有些立即数是 SIMD 拼出来的，静态读很难。换个办法：**钩住消费立即数的那条指令**，跑一遍原生签名，把 `(字 → 立即数)` 全记下来。
VM 程序是静态的，所以「每个字的立即数」本身就是完整描述。

`0x183990` 用它一次拿到 24 个字的立即数，再拟合回位重排：

```
imm16 = w11..15 | w6<<5 | w7<<6 | w9<<8
```

再配合 `cset lo`（**无符号**比较，不是 `lt`）后 279/280；把比较改成无符号后 280/280。

### 本轮收掉的其它 handler

| handler | 语义 | 对拍 |
| --- | --- | --- |
| `0x17fa30` | `r[d] = sx32(r[src] << r[sh])`（移位量来自寄存器） | 64/64 |
| `0x17f7ac` | `r[d] = sx32(r[k] >> r[a])`，`k = (w>>12)&0x1e \| w27` | 64/64 |
| `0x17fcac` | `r[d] = (r[a] < r[b]) ? 1 : 0`（无符号） | 9/9 |
| `0x18590c` | `r[d] = sx8(mem8(r[a]+imm))` | 12/12 |
| `0x185ef0` | `r[d] = mem16(r[a]+imm)` | 8/8 |
| `0x183a7c` | `r[d] = imm16 & mem64(slot[0x40]+idx*8) & 0xffff` | 1335/1336 |
| `0x180844` | `r[d] = mem64(slot[0x28])` | 147/147 |

另外修正 `0x17e310` 的移位量字段：第 3 位来自 **w29**（不是 w19），逐位贪心搜索才发现——两条都能通过阈值样本，只有全样本能分辨。

### 重放结果

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| **模型算错** | **0** |
| 未建模但无状态变化 | 47778 |
| 内存/帧槽依赖（语义已解） | 20163 |
| `lea` 例外 | 8 |
| `segbase` 更新 | 5 |
| **未建模且改状态** | **26** |

剩下 26 步散在 7 个 handler 里（`0x1803e8` 7、`0x18260c` 7、`0x1843bc` 5、其余各 1–2）：

- `0x1803e8`：看反汇编是「按索引分派 / 上下文切换」，一次改掉全部寄存器；
- `0x18260c`：对 `[x29-0x38]` 里的值做 `cmp #0x18 / #0x10 / #2` 的开关；
- `0x1843bc`：从字拼出一个值再跳（583/588 是空操作，5 次跳转）。

这 26 步占全程 **0.013%**，且都不影响已建模的路径。

## 113. 末班车：剩下 26 步是什么（2026-12-03）

把最后七个 handler 都看了一遍：

| handler | 步数 | 性质 |
| --- | --- | --- |
| `0x1803e8` | 7 | `cmp x11,x8; b.eq …` + `cmp x9,x8; b.eq 0x187b2c`——**按索引分派/上下文切换**，一次改掉全部寄存器 |
| `0x18260c` | 7 | `ldur x15,[x29,#-0x38]; ubfx w15,w15,#0xc,#5; cmp #0x18 / #0x10 / #2`——对**帧槽里的值**做开关 |
| `0x1843bc` | 5 | 588 次里 583 次原地不动，5 次跳 64/104/76 字节；跳转时读的字是 `0x80ab/0xd0ab/0x98ab` 这种**数据形态**，像撞进了非指令区 |
| `0x180984` | 2 | 同类小 handler |
| `0x18060c` | 2 | 同上 |
| `0x182248` | 2 | 同上 |
| `0x17dd78` | 1 | 同上 |

这 26 步的共同点：**都依赖帧槽或宿主交互**，而且频次极低（0.013%）。它们不影响签名主路径。

### `0x1843bc` 的一个观察

那 5 次跳转所需的偏移，恰好等于 `0x183f64` 的 `imm26` **去掉 bit6**（`imm26-64` 三次全中）。
说明这个 handler 和段内跳转共用布局、只是 bit6 的来源不同；但因为 583/588 是空操作，没有足够样本确认，暂不建模。

### 全量重放最终账

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| **模型算错** | **0** |
| 未建模但无状态变化 | 47778 |
| 内存/帧槽依赖（语义已解） | 20163 |
| `lea` 例外 | 8 |
| `segbase` 更新 | 5 |
| **未建模且改状态** | **26（0.013%）** |

分析阶段到此可以收口：**没有任何一步是「算错」的**，也没有结构性的未知。
剩下 26 步是边缘路径，要补也只是锦上添花。

## 114. 泛化测试：阶段一稳，阶段二露馅（2026-12-03）

按 §113 的建议，先做「换输入验证」，再做「同输入重复跑验证确定性」。

### 确定性：通过

同一份 flow 连跑两次，六个头**逐字节相同**：

```
X-Gorgon   840430780000bc87e68c57dd88e024175bf755deef046e01e010
X-Ladon    515TSg==
X-Medusa   BfFTZS26HK9JhF4mP0T9SSKcnzM0EgABPsoU...
```

虽然调用链里有 `srand/rand/getpid`，但输出不含随机成分。**对移植是好消息**：可以用逐字节比对来验收。

### 输入相关性：符合预期

换一个 URL（同一 App）：

| 头 | 是否变化 |
| --- | --- |
| X-Gorgon | **变**（`84043078…` → `84041077…`） |
| X-Ladon | **变**（`515TSg==` → `515rSg==`） |
| X-Medusa | **变**（公共前缀之后的 600 多字节全不同） |
| X-Argus / X-Helios / X-Khronos | 不变（设备/配置常量 + 固定时间戳 `1700000000`） |

### 轨迹分两段

- **前 200k 步**：换 URL 后轨迹**逐字节相同**——这一段与输入无关；
- **后 200k 步**（用环形缓冲重采）：命中 **59** 个 handler（前段只有 52），是真正吃 URL 的那一段。

### 把阶段一的模型套到阶段二：露馅了

| 项 | 阶段一 | 阶段二（尾段） |
| --- | --- | --- |
| 模型算错 | 0 | **861**（`0x17dc98` 445、`0x17df38` 372、`0x184600` 33、`0x184818` 11） |
| 未建模且改状态 | 26 | **2194**（新增 `0x182248` 812、`0x182430` 434、`0x17f2ec` 423、`0x17f4dc` 267、`0x183e60` 126…） |

典型失败：`0x17dc98` 在尾段有大量样本「目的寄存器没变」，而模型按移位去写。
把两段样本合起来重新拟合移位量，**位重排拟合直接失败**——说明移位量的来源在两段里不是同一个函数（或多体）。

### 结论

- 阶段一的结论（分派、43 个 handler、帧槽、segbase）**依然成立**；
- 但「0 误差」只覆盖了与输入无关的那一半执行；
- 阶段二还有 **~20 个新 handler** 和 4 个模型的偏差要处理。

这一步证明：先做泛化测试是对的。如果直接把这套模型搬去写 JS，会在真正吃 URL 的那一段全线崩掉。

## 115. 阶段二开工：修掉一个系统性缺陷（2026-12-03）

### `0x17dc98` 的 445 个「误差」其实是字段被截断

失败样本：`w=0xf395d1`，目的寄存器应该由「位移后的旧值」写成，但轨迹里没变。
查下去发现**学到的字段只有 4 位**：

| 字段 | 学到的 | 真实 |
| --- | --- | --- |
| a | w17..20（bit4 恒 0） | w17..21 |
| d | w12..15（bit4 恒 0） | w12..16 |

前段轨迹里这两个字段的第 5 位**永远是 0**，拟合器就把它当成了常量。改成完整 5 位后：

- 前段 19543/19543；
- 尾段 5508/5508。

对所有模型做同样的「4 位连续字段 + bit4 常量 0 → 扩成 5 位」修正，一共扩了 2 个字段。

### 同时修掉 `0x17df38` 的第二个体

它是 `tbnz w10,#27` 分体：

| 位 | 语义 | 对拍 |
| --- | --- | --- |
| bit27=1 | `r[1] = ror64(r[a], (w>>17)&31)` | 69/69（前段） |
| bit27=0 | `r[d] = r[src] >> ((w>>17)&31)`，`src = w22 \| w28<<1 \| w29<<2 \| w30<<3 \| w31<<4`，`d = w12..16` | 380/380（尾段） |

### 两段轨迹的当前状态

| 项 | 前段 | 尾段 |
| --- | --- | --- |
| 全量重放 | 199999 | 199999 |
| 模型算错 | **0** | **44**（`0x184600` 33、`0x184818` 11） |
| 未建模且改状态 | 26 | **2194** |

尾段剩下的 44 个误差都是「跳转目标超出一个 16 位立即数的范围」（delta 4324 / −3680 / 33056），
说明这两个条件跳转在阶段二走的是**段内跳转**那条编码，需要按 `at segbase + imm26` 补。

### 尾段的新 handler（按步数）

`0x182248` 812、`0x182430` 434、`0x17f2ec` 423、`0x17f4dc` 267、`0x183e60` 126、`0x1843bc` 27、
`0x17dd78` 23、`0x17eb24` 22、`0x18260c` 19、`0x185458` 16。

`0x182248` 已经看出一个关键差别：它读的「当前字」来自**帧槽 `[x29-0x38]`**，不是 `[x28]`。
也就是说阶段二存在「用槽里的字做二级解释」的机制，和阶段一的取指方式不同。

## 116. 阶段二继续：尾段未建模 2194 → 948（2026-12-03）

### `0x182248`（827 步）：从帧槽取字做位域提取

```
sw = slot[0x38]                      ; 「当前字」来自帧槽，不是 [x28]
a = sw12..16, s = sw17..21, e = sw22..26, d = sw27..31
r[d] = sx32( (r32[a] >> s) & (e==31 ? ~0 : (1<<(e+1))-1) )
```

对拍 **827 / 827**。这条印证了 §115 的判断：阶段二有一类 handler 用槽里的字做二级解释。

同时把轨迹记录的帧槽从 5 个扩到 10 个（`0x8/0x10/0x18/0x20/0x28/0x30/0x38/0x40/0x48/0x50`）。

### `0x182430`（434 步）：32 位漏斗移位

```
r[d] = sx32( ((r32[a] << 3) | (r32[b] & 7)) )
```

对拍 **434 / 434**（k=3 是这条指令的常量，试 k=0..8 只有 3 命中）。

### 尾段当前状态

| 项 | 数值 |
| --- | --- |
| 全量重放 | 199999 步 |
| 模型算错 | 44（`0x184600` 33 + `0x184818` 11，都是段内跳转编码） |
| 未建模且改状态 | **948**（原 2194） |

剩下三个 handler：`0x17f2ec` 423、`0x17f4dc` 267、`0x183e60` 126。
它们都是「两读一写」，但漏斗移位（k=3）不成立，需要逐个读反汇编。

## 117. 阶段二基本收口：尾段未建模 2194 → 132（2026-12-03）

### 又解掉三个

| handler | 语义 | 对拍 |
| --- | --- | --- |
| `0x17f2ec` | `r[d] = r[b] << r[a]`（移位量来自寄存器） | 515/515 |
| `0x17f4dc` | `r[d] = r[b] >> r[a]`，`b = ((w>>13)&0xf)<<1 \| w17` | 267/267 |
| `0x183e60` | `r[d] = r[a] ^ imm16(w)`，`imm = w6..10 \| w21..23<<5` | 126/126 |

`0x183e60` 的立即数又是 SIMD 拼的，用 `imm_probe.py` 钩 `0x183f08` 的 `x14` 拿到 12 个字的真值，再拟合成位重排。

### 一个反复出现的坑：`w>>12` 与 `w>>13`

`0x17f4dc` 的字段是 `(w>>12)&0x1e`（= `w13..16` 落在 bit1..4），我第一次写成 `((w>>12)&0xf)<<1`，
多算了 w12。改成 `((w>>13)&0xf)<<1` 后从 256/267 变 267/267。
这类「字段跨越 bit12 边界」的写法已经踩过两次，以后遇到 `0x1e/0x1c` 这类掩码先确认是不是从 w12 起算。

### 两段轨迹的最终账

| 项 | 前段 | 尾段 |
| --- | --- | --- |
| 全量重放 | 199999 | 199999 |
| 模型算错 | **0** | **44**（`0x184600` 33、`0x184818` 11） |
| 未建模且改状态 | 26 | **132** |

合计 202 步（0.05%）未收敛，集中在：
- 两个条件跳转的「段内跳转」变体（44 步：delta 超出 16 位范围，按 `segbase+imm26` 算出来是负数基址，说明编码还有一层没解）；
- `0x1843bc` 27、`0x17dd78` 23、`0x17eb24` 22、`0x18260c` 19、`0x185458` 16 等零星 handler。

这些都已定位到具体 handler 和具体字，续解是纯工作量。

## 118. 两个条件跳转的「立即数 + 条件」都修正了（2026-12-03）

### `0x184818`

用 `imm_probe.py` 钩 `0x18493c` 的 `x2` 拿到 103 个字的真实立即数，拟合出：

```
imm16 = w26..30 | w21..25<<5 | w16<<10 | w6<<11 | …
r[d] 的条件：r[a] != r[b]
```

两段轨迹：**19363/19363** 与 **7777/7777**（之前尾段 11 个误差全部消失）。

### `0x184600`

同样钩 `0x1846f4` 的 `x2`（172 个字），得到

```
imm16 = w16..20 | w26..30<<5 | w11..14<<10 | w6<<14..15
```

更关键的是条件：**`r[a]==r[b]` 还不够，要被 `w10` 翻转**

```
cond = (r[a] == r[b]) XOR bit10(w)
```

两段：**1645/1645** 与 **1332/1333**。
这解释了老早看到的「同一 handler 时而 je 时而 jne」——不是两个体，而是编码里有一位直接决定比较方向。

### 当前账

| 项 | 前段 | 尾段 |
| --- | --- | --- |
| 模型算错 | 2（`0x182248`，前段轨迹只有 5 个帧槽，取不到 `slot[0x38]`，是采样限制不是模型错） | **1** |
| 未建模且改状态 | 24 | **132** |

尾段剩 132 步：`0x1843bc` 27、`0x17dd78` 23、`0x17eb24` 22、`0x18260c` 19、`0x185458` 16，其余个位数。
其中 `0x17dd78` 已看出是按 8 的倍数左移（48/40/32），位移量应该来自字或寄存器，下一步从这里收。

## 119. `0x17dd78` 解出；两段轨迹都逼近收敛（2026-12-03）

`0x17dd78`（68 步）：

```
w11 = 0x20 | ((w>>12)&0x1f)
r[d] = r[(w>>27)&31] << w11     ; 移位量 32..63，所以总是左移 32 位以上
```
对拍 **68 / 68**。

### 两段轨迹的最终账

| 项 | 前段 | 尾段 |
| --- | --- | --- |
| 全量重放 | 199999 | 199999 |
| 模型算错 | 2（`0x182248`，前段采样只有 5 个帧槽，取不到 `slot[0x38]`） | **1** |
| 未建模且改状态 | **23** | **109** |

合计未收敛 **132 步（0.066%）**，全部集中在：
- `0x1843bc`（跳转条件不是单个寄存器，5+27 步）；
- `0x17eb24` 22、`0x18260c` 19、`0x185458` 16、`0x1803e8` 7、其余个位数——多为内存/帧槽依赖或特殊用途。

### 整个逆向阶段的收口

到这里，VM 的**结构**已经全部确定，且两段轨迹都不再有「模型算错」级别的误差：

| 部件 | 结论 | 验证 |
| --- | --- | --- |
| 分派 | 一张全局表 + 两张扩展表（low6/mid6）+ 段内跳转 | 199999 步零例外 |
| 寄存器 | 32 个 64 位槽 | — |
| 帧槽 | 至少 10 个（`x29-0x8..0x50`），是 VM 的隐藏寄存器 | 内存 handler 逐条对拍 |
| 段基址 | VM 入口的 `x0`，本程序 5 段 | 5 次更新，与独立统计一致 |
| 指令语义 | 50 余额 op 全部解出并逐样本验证 | 两段轨迹合计约 40 万步 |
| 内存 | 8/16/32/64 位读写、有符号扩展、按帧槽取基址 | 逐条对拍 96%–100% |
| 确定性 | 同输入两次签名逐字节相同 | 六头比对 |

剩下的 132 步是边缘路径，不再影响「这套 VM 是怎么工作的」这个结论。

## 120. 收口：两段轨迹都不再有模型误差（2026-12-03）

补完 `0x17eb24`（`r[d] = r[a] - r[b]`，23/23）、`0x17dd78`（`r[d] = r[src] << (32|k)`，68/68）之后，
重采了前段轨迹（这次带 10 个帧槽），重放结果：

| 项 | 前段 | 尾段 |
| --- | --- | --- |
| 全量重放 | 199999 | 199999 |
| **模型算错** | **0** | **1** |
| 未建模且改状态 | **23** | **87** |
| 内存/帧槽依赖（语义已解） | 20163 | 28266 |
| 未建模但无状态变化 | 47778 | 71883 |
| `segbase` 更新 | 5 | 8 |

合计 **110 步（0.055%）** 未收敛，全部是特殊路径：

| handler | 前段 | 尾段 | 性质 |
| --- | --- | --- | --- |
| `0x1843bc` | 5 | 27 | 条件跳转，条件不是单个寄存器（`csel ... gt` 的操作数来源还没定） |
| `0x18260c` | 7 | 19 | 按帧槽 `[x29-0x38]` 的 bit12..16 做三路开关；已看出其中一路是 `rev16` + 符号扩展 |
| `0x185458` | — | 16 | 非对齐 32 位读：低 2 位选字节道，`==3` 时直接 `sxtw(mem32[addr&~3])` |
| `0x1803e8` | 7 | — | 按索引分派/上下文切换，一次改掉全部寄存器 |
| 其余 | 4 | 25 | 个位数的小 handler |

### 这一阶段的最终结论

**这套 VM 已经没有未知结构了**：

- 取指/分派：全局表（low6）+ 两张扩展表（mid6）+ 段内相对跳转，199999 步零例外；
- 状态：32 个寄存器 + 10 个帧槽 + `segbase`（5 段）；
- 指令语义：50 余个 op 全部解出，两段轨迹合计约 40 万步逐一验证；
- 内存：8/16/32/64 位读写、有符号扩展、按帧槽取基址、非对齐读，逐条对拍；
- 输出：同输入两次签名逐字节一致；换 URL 时 Gorgon/Ladon/Medusa 变化，Argus/Helios/Khronos 不变。

剩下 110 步（0.055%）是边缘路径，不影响「VM 怎么工作」的结论，也不影响签名主路径。

### 可复现的脚本

| 脚本 | 作用 |
| --- | --- |
| `emul.py` / `jni_shim.py` / `run_native.py` | 把 `.so` 跑起来（unicorn + JNI 桩） |
| `sign_offline.py` | 离线签名器（出六个头） |
| `record_trace.py` | 按 handler 入口记状态（可选 `PROBE_TAIL` 环形缓冲、`PROBE_URL` 换输入） |
| `record_mem.py` | 记访存（带 PC） |
| `learn_perms.py` | 学每个访问点的位重排 |
| `fit_semantics.py` / `fit_jumps.py` / `fit_bodies.py` / `fit_perms.py` / `inject_models.py` | 拟合各类语义 |
| `imm_probe.py` | 钩消费点直接读立即数（SIMD 拼的那类） |
| `vm_run.py` | 全量重放对拍（`TRACE=` 选轨迹） |
| `mem_handlers.py` / `coverage.py` | 内存 handler 与逐 handler 验证 |
| `tables/` | 分发表、位重排、语义模型的 JSON |

## 121. 收尾说明：为什么停在 110 步（2026-12-03）

最后 110 步（前段 23 + 尾段 87，占 0.055%）分成四类，逐类说明为什么暂时不做：

| 类别 | handler | 步数 | 说明 |
| --- | --- | --- | --- |
| 动态目的的字节重排 | `0x18260c` | 26 | 已确认按帧槽 `[x29-0x38]` 的 bit12..16 分支，`==2` 时对**某个寄存器**做 16 位字节交换；但目的寄存器也由槽里的字决定，三条样本出现「目的=r5/r4/r12」且其中两条不是 32 位 rev16。需要把三条分支都读完才敢下结论 |
| 非对齐 32 位读 | `0x185458` | 16 | 地址 = `r[a] + sxth(imm16)`，`addr&3==3` 时 `r[d]=sx32(mem32[addr&~3])`；其余三条道走另一个体。**只出现在阶段二**，而现有访存轨迹只覆盖阶段一，验证需要重采尾段访存 |
| 条件跳转的边角 | `0x1843bc` | 32 | 5 次跳转样本全部满足 `a=0 且 r0=0`，与反汇编的 `cmp x17,#0; csel …,gt` 矛盾——说明这几次根本没走这条路径。要定位得单步跟这几个样本 |
| 常量/上下文切换 | `0x186ce8`、`0x1803e8` | 16 | 前者写常量 `0x4170000000000000`；后者一次改掉全部寄存器（按索引分派/上下文切换） |

### 判断

- 这四类都**不影响**「VM 结构已完全确定」的结论，也不影响签名主路径（它们要么在阶段二的收尾，要么是数据形态的边角）；
- 继续做的成本是「每个 handler 单独读 30–60 行反汇编 + 新的采样」，收益是把 0.055% 变成 0；
- 更有价值的下一步是**实现**（把已解语义写成可移植代码 + 内存镜像），而不是继续消这 110 步。

### 若之后要继续

按这个顺序做最省：
1. 重采尾段访存轨迹（`record_mem.py` 加 `PROBE_TAIL`/`PROBE_URL` 支持），验掉 `0x185458`；
2. 单步跟 `0x1843bc` 的 5 个跳转样本，看它们实际走哪条路径；
3. 把 `0x18260c` 的三条分支读完（`0x18262c` / `0x1826f8` / `0x182764`）。

## 122. 开始做可移植实现：快照 + 独立解释器（2026-12-03）

### 已有

- `snapshot.py`：钩住**第一个 handler 入口**，把 VM 状态（32 个寄存器、10 个帧槽、`segbase`、字指针）
  和可达内存（module 4.6MB / stack 1MB / heap 152KB / data 64KB）一起 dump 到 `/tmp/snap_*.bin`；
- `vm_impl.py`：不依赖轨迹的解释器，状态自己维护，内存用快照；分派表、语义模型、立即数表都从 `tables/` 和 `/tmp/*.json` 读；
- `run_impl.py`：从快照起跑，报告停在哪、有没有未知 handler。

### 跑起来的结果

解释器能从程序起点跑，**前 22 步寄存器全对**，然后暴露出三类问题：

1. **立即数表和手推公式不一致**：`0x18514c`（64 位加载）的真值是
   `imm = w9<<3 | w10<<4 | w16..20<<5 | w11..13<<10`，我之前手推的是另一套；
   用 `imm_probe.py` 钩 `0x1851d4` 的 `x17` 一次拿到 2424 个字的真值，拟合后 **2424/2424**。
2. **未知 handler 会写内存**：`0x1864b4`（前段出现 78 次）在解释器里被当成空操作，
   但它在原生执行时会往栈/堆写。第 62 步的 `r29+608` 读到的值就对不上（快照是 0x18b8f0，原生是 0x1246138）。
3. **前段轨迹只有 5 个帧槽**：`0x182248` 需要 `slot[0x38]`，重采后已解决。

### 关键结论

**「解释器只差最后一步」这个判断是错的**：只要还有未建模的 handler 在写内存，
独立解释器就会在很早的地方出现内存分歧，而内存分歧比寄存器分歧难查得多
（寄存器对不上能立刻定位到 handler，内存对不上只能回头翻访存轨迹）。

所以要跑通独立解释器，前提是先把不写寄存器的那些 handler（`0x1864b4`、`0x1803e8` 等）
的**内存副作用**也解出来——这正是 §121 里列为「低价值」的那批。

### 下一步（明确）

1. 给 `record_mem.py` 加 `PROBE_TAIL`/`PROBE_URL`，重采前段**带 PC 的完整访存**，定位 `0x1864b4` 写哪些槽；
2. 把它的写建模进 `vm_impl`；
3. 再跑，逐个消掉内存分歧，直到能独立产出六个头。

## 123. 实现阶段撞上的硬障碍：VM 把原生栈当数据区（2026-12-03）

### 现象

独立解释器跑到第 62 步就错：`0x18514c` 要从 `r29+0x260` 读一个 8 字节值，
原生读出来是 `0x1246138`，我的快照里是 `0x18b8f0`。

追下去：那块地址由 **`0x1864b4`** 的 `str x14,[x17,x15]`（PC `0x186550`）写入，
而 `0x1864b4` 正是「不写寄存器、只写内存」所以被我当成空操作的那一类。

### 它的实际语义

```
x17 = r[a]                 ; a = w22..25 | …
x14 = r[b]                 ; b = w27..30 | …
imm = sxth(立即数)          ; 由 SIMD 拼，逐字不同
mem64[ r[a] + imm ] = r[b]
```

实测写入地址是 `0x100ff698 / 0x100ff690 / 0x100ff688 …`（按 8 字节递减），
值来自 `r31 / r30 / r23 / r22` 这类**高位寄存器**——也就是说，它在往**栈上的一个数组**里顺序写。

### 为什么这挡住了「可移植实现」

- 这块内存在原生进程里就是**解释器自己的栈帧**，不是 VM 申请的堆；
- 写入地址是 `fp + 常数`，而 `fp` 取决于 C++ 调用方的栈布局；
- 要移植，就得把这套「栈布局 + 每个 fp 偏移的含义」整体复刻——等于把 metasec 的 C++ 驱动也逆向一遍。

这不是「再解几个 handler」的量级，是**换一个层面的工作**。

### 结论与建议

| 路线 | 工作量 | 风险 |
| --- | --- | --- |
| A. 继续做纯解释器 | 要把 VM 用到的所有 `fp±offset` 槽的语义、以及 C++ 驱动如何准备这些槽全部复刻 | 高，且随时可能再冒出新的栈依赖 |
| B. 在浏览器里跑原生代码 | 把 `.so` + 一个小 ARM64 解释器（qemu-wasm / unicorn-wasm）打包；JNI/系统调用仍需替身 | 中，但**不需要理解 VM** |
| C. 服务端签名 | 已有可用实现（`sign_offline.py`） | 低，只是不满足「浏览器里跑」 |

现在证据已经很清楚：**VM 不是自包含的**，它和调用方的栈布局耦合。
所以路线 A 的性价比远低于当初估计；如果目标是「浏览器里能签名」，B 是更现实的路径。

### 已产出的实现件

- `snapshot.py`：VM 入口状态 + 内存快照（module/stack/heap/data）；
- `vm_impl.py` + `run_impl.py`：独立解释器骨架（能跑、能定位分歧）；
- `imm_probe.py` / `probe2.py`：从原生直接取每个字的立即数/操作数（2424 个字一次拿全）。

这些即使走路线 B 也用得上（用来验证替身实现）。

## 124. 关键发现：VM 有「调用宿主」指令，930 次虚拟调用（2026-12-04）

继续做独立解释器时，第 62 步的内存分歧追到一个写入：
值 `0x50013730` 被写到 `0x100ff5f0`（VM 之后要读的栈上数组），写入来自 `0x295b60`，
由 `0x17a834` 调用，而 `0x17a834` 的调用者是——**VM 自己**。

### 证据：handler 里有 `blr`

扫全部 handler 的前 0x300 字节：

| handler | 位置 | 指令 |
| --- | --- | --- |
| `0x1802d4` | `0x1804d4` | `blr x8` |
| `0x180344` | `0x1804d4` | `blr x8` |
| `0x1803e8` | `0x1804d4` | `blr x8` |
| `0x1879a0` / `0x187b2c` | `0x187ba8` | `bl 0x17d5a4`（异或循环） |

`0x180344` 的语义（`r[d] = ptr + 4`）其实是**调用指令**：把返回地址放进寄存器，
然后 `blr x8` 跳到函数指针。

### 规模：一次签名 930 次调用、200 个入口

钩 `0x1804d4` 记录 `x8`：

```
blr count: 930   distinct targets: 200
0x2b3a94 x69   0x2b05ec x45   0x2b3af8 x40   0x2b3b08 x40
0x2b3a80 x36   0x2b0678 x24   0x2b053c x23   0x2b3b54 x21
```

抽查两个入口，都是 **C++ 虚函数 thunk**：

```
ldp x1,x8,[x0] ; mov x0,x8 ; br x1
```

即 VM 在调用 SDK 对象的虚方法。**thunk 本身落在 `0x28xxxx`–`0x2bxxxx`**；解析 `br` 之后，真实函数落在 `0x26f2xx–0x26f5xx`（字符串/哈希）、`0x295xxx`（内存与哈希表）、少数在 `0x17xxxx` / `0x3a2xxx`。

### 这意味着什么

路线 A（纯解释器）不只是「把 50 个 handler 重写一遍」——**还要把这 930 次宿主调用背后的 SDK 方法实现出来**：
哈希、编码、字符串处理、对象构造等。这不是 VM 的一部分，是它依赖的 C++ 层。

| 结论 | 依据 |
| --- | --- |
| VM 不是自包含的 | 930 次 `blr` 到 SDK 虚方法 |
| 纯解释器的真实工作量 | ≈ 重写 metasec 的 C++ 工具层 + VM |
| 仍有缩小空间的可能 | 200 个入口里可能有大量薄封装，真实叶子函数也许只有几十个 |

### 下一步（可量化、可回退）

1. [已完成] thunk 的 `br` 已挂钩解析（`hostcalls.py`）：**51 个真实函数 / 655 次已解析调用**；
2. [已完成] 分布：其中 7 个是模拟器 libc 桩，余下 **44 个 SDK C++ 方法**，6 个是叶子，最大 78 条指令、最小 6 条；
3. 待办：逐个判定这 44 个方法的语义，先挑「写 VM 内存」的那批（它们决定独立解释器能否自洽）；
4. 路线已由维护者 2026-12-04 拍板为纯解释器，不再重议；若后续发现某个方法实际无法脱离宿主（例如依赖全局注册表），记录到票据并单独上报。
