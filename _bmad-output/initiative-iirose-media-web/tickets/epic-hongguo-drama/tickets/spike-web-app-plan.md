---
title: "红果短剧接口与播放直链摸底（APP 端）"
type: chore
ticket: "1"
created: "2026-12-01"
status: in-progress
baseline_revision: "0de91cab8ba7f39b5034961cbbe9bcf7b8c12cae"
route: oneshot
route_source: auto
risk: high
context:
  - _bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/epic-hongguo-drama.md
---

<frozen-after-approval>

## Intent

**Problem:** 红果短剧的搜索、剧集详情、分集列表、播放直链、登录态与会员判定全部未知，宿站能否直接起播也未验证；14.2–14.4 都等这份结论。

**Approach:** 只做 APP 端，全程在本机完成：先对 APK 做静态分析（端点、参数、签名相关 native 库），再在本机 Android 容器（Waydroid/redroid + ARM 翻译层）里运行 arm64 应用，用 mitmproxy 抓包、必要时 frida 解证书固定，跑通搜索 → 详情 → 分集 → 播放 → 登录；最后用真站 `@` 点播验证一条直链能否起播。结论写入 `hongguo-api-probe.md`。

## I/O & Edge-Case Matrix

| Scenario              | Input / State                  | Expected Output               | Error Handling                         |
| --------------------- | ------------------------------ | ----------------------------- | -------------------------------------- |
| 容器跑不起 arm64 应用 | 翻译层缺失或应用检测容器       | 记录崩溃日志与检测点          | 降级为静态分析 + 申请真机/Windows 环境 |
| TLS 抓不到明文        | 应用级证书固定（MetaSec/Lynx） | 记录固定实现位置              | 用 frida 解 pin 后重试                 |
| 直链绑定请求头        | 干净 `curl` 返回 403           | 逐项加 UA/Referer/Cookie 复测 | 写入直链边界表                         |
| 直链加密              | m3u8 含 `EXT-X-KEY`            | 记录 key 获取方式与是否可播   | 记为不可播，触发范围变更               |
| 签名不可复现          | 算法在 native（metasec）       | 记录卡点与替代方案            | 写入文档，不猜                         |

</frozen-after-approval>

## Implementation Notes

（spike：oneshot 直接执行，边做边记发现）

- 2026-12-01 APK：`com.phoenix.read` 7.4.7.32，minSdk 21 / targetSdk 35，**只有 arm64-v8a**，123 个 native 库，含 `libmetasec_ml.so`、`liblynxsecurity.so`、`libTuringYuvUtils.so`（设备指纹/风控）。
- 2026-12-01 平台级 network-security-config 未配 pin-set，固定应在应用层；`debug-overrides` 信任 user CA，可尝试 `ro.debuggable=1` 路线。
- 2026-12-01 宿主机：Debian 13，KVM 嵌套可用，`binder_linux` 模块可加载，磁盘余量 181G；未装 docker/waydroid。

## Verification

**Commands:**

- `adb shell pm list packages | grep phoenix` -- 期望：容器内能看到 `com.phoenix.read`
- `node _bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/probe/hongguo-h5.mjs` -- 期望：输出抓包摘要（WebView/H5 部分）
- `grep -c "^## " _bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/hongguo-api-probe.md` -- 期望：≥ 6 个章节

**Manual checks (if no CLI):**

- 真站用 `@直链` 点播一条红果播放地址，记录是否起播、时长与封面表现，写进文档「宿站可播性」。

## Implementation Notes (run log)

- 2026-12-01 本机完成 APP 端抓包：Android 12 x86_64 模拟器（自带 libndk_translation 跑 arm64）+ 系统 CA + frida spawn 注入 unpinning + mitmproxy。
- 关键结论：搜索 / 剧集详情（含整部剧 `video_list`）/ 批量取播放地址 / 付费状态全部抓到；直链为 TOS 签名 MP4，约 6 小时有效，无 Cookie/Referer/UA 也可 Range 拉流。
- 未完成：真站 `@` 点播实测（自动化进房失败，非红果问题）；登录/会员接口未抓（需维护者账号）。
- 原始抓包在 `/root/flows`（未入库），素材在 `materials/hongguo-drama/`（已 gitignore）。
- 2026-12-02 修正 §19/§20 的假象：v1 载入器只应用 `.rela.dyn`，`.rela.plt` 的 135 条 `JUMP_SLOT` 未写 GOT，`pthread_mutex_lock` 的 PLT `br x17` 跳到 0 被 `addr<0x1000` 当成正常返回（`x0` 里的锁地址被误读成「返回的空 `.bss` 对象」）。v2 载入器（`/root/hg-data/emu/emul.py` + `jni_shim.py` + `run_native.py`）两张表都应用、按符号名建桩、用 `RETURN_ADDR` 当退出点；`op=0x01000001` 端到端复现 frida 预言机（`"3b346d"`/`{42,116,84,80}` → `"http"`）。当前卡点：GET 签名要 ctx 参数表（`0x1851d4`），init 拿不到有效句柄（缺 Java 回调注册）。详见 `hongguo-api-probe.md` §21。
- 2026-12-02 本轮只改摸底文档与机外分析脚本（`/root/hg-data/emu/`），没有插件代码改动；跳过 review lens（无 diff 可审）。
- 2026-12-02 验证：`grep -c "^## "` = 18（≥6）；`emul.py` 自检与 `run_native.py decrypt` 通过。`adb`（当前无设备）与 `probe/hongguo-h5.mjs`（文件从未创建）两条命令本轮不可执行，登记为计划缺陷。状态保持 in-progress：AC3 真站起播、AC4 会员对比、AC5 维护者回填仍未完成。
- 2026-12-02（续）更正 `0x460c40` 存的是 **`JavaVM*`** 而非 `JNIEnv*`：库每次入口走 `JavaVM->GetEnv(&env, 0x10006)`（JNIInvokeInterface slot 6）。补上假 VM 后 init 的 JNI 序列恢复为 7 次、无异常；`JNI_OnLoad` 在假 VM 下会 fatal-log + abort，裸跑跳过。§21.4 关于 `0x1851d4` 的说法改正：那是 VM 寄存器文件（`x4=sp+0x40`）里的间接读，不是 ctx 参数表。GET 签名在 `ctx=0` 与空白映射页上都返回 0；init 后 `.bss` 引用的 6 个堆对象中只有 `0x50000930` 深入 19 次 JNI，随后死在 `0x18be80` 的空虚派发器。另修 `call_native_a` 的 hook 泄漏（每次调用叠一层 UC_HOOK_CODE）。详见 `hongguo-api-probe.md` §22。
- 2026-12-02（深夜）按 `i3.java` 的真实初始化序列跑通：`0x01000003`(Context) → `0x04000001`(configJson) 返回 **true** → `0x04000002` 返回 **Long ctx**（原生堆 `0x50007a50`）。修了两个 shim 缺陷：`cstr` 256 字节截断（configJson 被截断导致 init 必失败）、`NewGlobalRef` 返回 0 导致 class 缓存失败；补 `GetStaticMethodID`/`CallStaticObjectMethodV/A` 与 AAPCS64 `va_list` 解码。`0x03000001` 已能带真 ctx 跑 20 次 JNI 并产出签名物料，卡在 `0x18bf78` 的栈上闭包 `fn=0`（初始化期注册 / `JNI_OnLoad` 填表）。详见 `hongguo-api-probe.md` §23。
- 2026-12-03 第一轮定位：签名停在 `[0x3d4910+0x20]`（基类 vptr 表 slot 4，文件里本就是空槽）。`0x284888` 证实该地址是 vptr（`str x8,[x19],#0x20`）；同族 `0x284c3c` 写 `0x3d4938`，其 slot 4 有值。换设备字段重跑无变化，排除「缺设备标识」。结论：要么构造了基类而非派生类，要么 VM 把常量当指针；两者都需要真机 trace 差分。建议 B 路线停在离线 init/ctx 成果，14.2 先走 A 路线。
- 2026-12-03 独立评估（gemini-4-neon）推翻 §24 的 vtable 结论：0x284888 是 D1 析构不是构造；0x3d4910 只有 3 槽，+0x20 越界读到下一张表的 RTTI 槽。按评估实验换 ctx 后 `0x03000001` 完整返回 `String[]`（`["X-Neptune","269469664|…"]`，err=None）。⇒ 卡点不是缺注册表，是 ctx 类型错配；剩余项见 §25.4。
- 2026-12-03 离线签名跑通：修 `va_list`、改用「`[ctx+0x18]` 的 vptr == 0x3d67a0」选 ctx（本次 `0x5000aa38`），用抓包真实 URL+header 调 `0x03000001`，返回完整 `X-Argus/X-Gorgon/X-Helios/X-Khronos/X-Ladon/X-Medusa`，err=None。与抓包结构一致、值随设备参数不同。详见 §26。
- 2026-12-03 输入面差分：跨进程同输入完全可复现；同进程重复同一 URL 时 Helios/Khronos/Argus/Ladon 不变、Gorgon/Medusa 变；改 query 或 path 时 Helios 全串不变、Gorgon 变。⇒ Helios 是设备级常量，Gorgon 覆盖 URL 且逐次变化。纯浏览器只需搬「设备常量 + 按请求哈希」两类，详见 §27。
- 2026-12-03 Gorgon 构造点定位：header 在 `0x2a1294/0x2a1298` 逐字节拼接；Gorgon 值先在 `0x50017a00` 生成再 memcpy 到 header 表。尾巴不是 URL 的 SHA1/MD5（已逐一试算不匹配，堆里也无 20 字节摘要）。下一步按 §28.3 抓 append 来源。纯浏览器仍缺算法本体。
- 2026-12-03 Gorgon 构造链追到 VM 边界：`0x1a7a20 ← 0x2b1f88 ← 0x1804d8(blr x8) ← 0x2adb84(bl 0x17dafc) ← 0x2a877c`，说明它由 `0x17dafc` 描述符驱动，不是普通函数。已见物料：明文 `1700000000-646637794-8662`、摘要 `c162eb0f…`、构建器 `0x26de48`。算法本体仍未提取，路线见 §29.4。
- 2026-12-03 B 轮结论：固定 ctx/时间/URL 连续调用 4 次，Gorgon 仅 `8404` 与第 5、8–13 位稳定，其余全变（雪崩），4 个 hex 不是单调计数；跨进程同输入可复现。⇒ 不是 URL 的无状态哈希，依赖会话状态，黑盒拟合不可行，转 A（描述符反编译）。
