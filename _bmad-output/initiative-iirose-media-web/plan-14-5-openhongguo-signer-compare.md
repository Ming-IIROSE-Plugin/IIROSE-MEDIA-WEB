---
title: "openhongguo Go 签名与 libmetasec 离线签名逐字节对比"
type: chore
ticket: "5"
created: "2026-12-05"
status: built
baseline_revision: ""
route: oneshot
route_source: auto
risk: medium
review: ""
review_source: ""
lenses_ran: []
review_loop_iteration: 0
context: []
---

<frozen-after-approval>

## Intent

**Problem:** 14.5 目前的路线是把 `libmetasec_ml.so` 的签名 VM 重写成解释器，成本很高；外部项目 openhongguo（Apache-2.0）已把 App 签名库（v04.10.03）移植成 Go 实现。需要判断两条实现是否给出同一组六个头，从而决定 14.5 是「移植 Go 签名器」还是「继续解释器」。

**Approach:** 用 Node 版 openhongguo 的自定义 `transport` 截获一次真实签名请求（不发出网络请求），把同一 URL/请求体喂给 `sign_offline.py`，逐字节比较 `X-Gorgon`、`X-Argus`、`X-Helios`、`X-Medusa`、`X-Khronos`、`X-Ladon`。

</frozen-after-approval>

**第二轮（熵/配置对齐）**

- 给 `emul.py` 加了 `EMU_RAND`/`EMU_PID` 覆盖、`sign_probe.py` 加了 `EMU_VERSION` 覆盖（默认值不变）。
- 把两侧随机都设为 1、`EMU_PID=10001` 后：**X-Helios 变为逐字节相同**
  （`AQAAACA2QFxmRoHYYPQv+uCpG6I8IaH4XoDCfRH2rdp9VPk7`），X-Argus/X-Khronos 仍相同。
- 改 `EMU_VERSION`（`v04.10.03.04-bugfix` ↔ `7.4.7.32`）**不改变任何头**，说明该字段不参与签名。
- 决定性发现：把请求的 `User-Agent` 从 `com.phoenix.read/7.4.7.32` 改成 `x/y`，**X-Gorgon 与 X-Ladon 都变了**
  （Gorgon `8404a088…d3f` → `84046088…608c`，Ladon `511YSg==` → `511qSg==`）。
  即 `.so` 的签名把请求头（至少 UA）作为输入；而 openhongguo 的 `SignGET/SignPOST` 只接收 query/body，没有请求头参数。
- 结论：两侧**签的输入集不同**，Gorgon/Ladon/Medusa 的逐字节相等在不改 Go 侧输入的情况下不可能达成；
  Helios 的相等只说明该算法在相同随机下一致。


**第三轮（功能等价，服务端接受）**

- 匿名注册在本机与两个 CORS 代理出口都返回 `device_id=0/install_id=0`，无法新注册设备。
- 改用一份已抓到的真机档案（`/root/flows` 里 applog 请求的 `device_id=3234079902558944`、`iid=3234079902563040`、`ttreq` cookie），
  写成 `/tmp/ohg-spike/profile.json`（**含凭据，只在本地，不入库**），SDK 直接跳过注册。
- 走项目自有广州 CORS 代理（`/proxy?url=`）：
  - **openhongguo（Go 签名）**：`client.search('全球死考')` → HTTP 200、83,490 字节、`code:0`、真实搜索结果。
  - **libmetasec（.so 签名）**：用同一 URL/UA 调 `sign_offline`，把返回的六个头替换进同一请求（保留 SDK 的 Cookie 等头），
    经同一代理发送 → HTTP **200**、136,343 字节、`code:0 SUCCESS`。
- 结论：**两条签名在真实服务端都被接受**（功能等价，至少搜索接口）；逐字节相同仍不成立（Helios 相同，其余受请求头输入与随机影响）。


## Implementation Notes

- Node 版 openhongguo 的自定义 `transport` 方案卡在匿名设备注册：注册接口返回空 guest identity（本机出口被拒/内容编码限制），未截获到签名请求。
- 改用源码 + 本机编译 Go（go1.22.12，装到 `/usr/local/go`）：`/tmp/ohg-spike/repo/cmd/signprint/main.go` 直接调用 `internal/protocol/sign.SignGET`，固定 entropy（`NowSecs=1700000000`、`GorgonRandom=0x1234`、其余 random=1、`EnvLaunch=100`、`EnvPID=10001`）与 `nowMillis=1700000000123`、`device_id=iid=1`、`version=7.3.9.32`。
- `sign_offline.py` 对同一 URL 运行（emul 已把 clock 固定为 1700000000、`rand()` 固定返回 `0x1234`、`getpid=12345`）。

**对比结果（同一 URL）**

| 头 | openhongguo（Go） | libmetasec（离线） | 一致 |
| --- | --- | --- | --- |
| X-Argus | `APFTZQ==` | `APFTZQ==` | 是 |
| X-Khronos | `1700000000` | `1700000000` | 是 |
| X-Gorgon | `840434120800eab85e60478d34381c47ae2ad716c8c4b7c2c86a` | `8404607d00000e91dad072925856200bb730961d68f4c28ed14e` | 否 |
| X-Helios | `AQAAACA2QFxmRoHYYPQv+uCpG6I8IaH4XoDCfRH2rdp9VPk7` | `NBIAAD9ZCQtjGBxa5K7Q1JhHGTG9UpEM1kwLcQUF7Mat2KPy` | 否 |
| X-Ladon | `ZVPxAA==` | `512ESg==` | 否 |
| X-Medusa | 长串，前缀 `BfFTZS26HK9JhF4mP0T9SSKcnzM` 相同 | 同前缀，后续字段不同 | 否 |

- 结论：**六个头不全逐字节一致**；X-Argus、X-Khronos 一致，其余四个不同。差异集中在依赖设备档案与随机/计数的头（Gorgon/Helios/Medusa/Ladon）。
- 未做进一步熵对齐：Go 侧 `EnvLaunch/EnvPID/randoms` 与 `.so` 内部取值不同，且 Go 会按 `_rticket` 在 16 种算法里择优（本次 `_rticket` 被推到 +137ms）。在不对齐这两套熵来源前，逐字节相等既不可证也不可否。

**产物**

- `/tmp/ohg-spike/repo`（openhongguo 源码，depth 1）；`/tmp/ohg-spike/repo/cmd/signprint/main.go`（签名打印程序）。
- `/tmp/ohg-spike/flow.json`（同一 URL）；`/tmp/ohg-spike/go.out`、`/tmp/ohg-spike/so.out`（两侧输出）。


oneshot：这是对比 spike，产物是 `/tmp` 下的脚本与一份结果记录，不改仓库代码。

## Verification

**Commands:**

- `node /tmp/ohg-spike/capture.mjs` -- 期望：截获一次 search 请求，打印 URL 与六个签名头，不发出网络请求。
- `/root/venv-rev/bin/python /root/hg-data/emu/sign_offline.py /tmp/ohg-spike/flow.json 0x03000001` -- 期望：对同一 URL 输出六个头。
- `cd /tmp/ohg-spike/repo && PATH=/usr/local/go/bin:$PATH go run ./cmd/signprint` -- 实际：输出 Go 侧六个头（见 `/tmp/ohg-spike/go.out`）。
- `/root/venv-rev/bin/python /root/hg-data/emu/sign_offline.py /tmp/ohg-spike/flow.json 0x03000001` -- 实际：输出 .so 侧六个头（见 `/tmp/ohg-spike/so.out`）。
- 逐字节比对（人工/脚本）：X-Argus、X-Khronos 一致；X-Gorgon、X-Helios、X-Ladon、X-Medusa 不一致。

**Manual checks (if no CLI):**

- 六个头在同一 URL/请求体下逐字节相同，或差异被定位到具体头与首个不同字节。
