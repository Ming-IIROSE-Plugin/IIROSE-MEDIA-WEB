---
title: "红果签名器 TS 移植（源自 openhongguo 的 Go 实现）"
type: feature
ticket: "5"
created: "2026-12-05"
status: built
baseline_revision: "25df6920fad0cc1453d3c30cd3855f01270a3bc7"
route: full
route_source: auto
risk: high
review: ""
review_source: ""
lenses_ran: [quick]
review_loop_iteration: 0
context:
  - AGENTS.md
---

<frozen-after-approval>

## Intent

**Problem:** 红果 App 的搜索/播放接口要求 `x-gorgon / x-argus / x-helios / x-medusa / x-khronos / x-ladon` 六个签名头；插件运行在浏览器里，不能跑 `.so`、也不自建签名服务。现有解释器路线已停止保留。

**Approach:** 把 openhongguo（Apache-2.0）的 Go 签名器 `internal/protocol/sign` 移植成纯 TS：实现 GET/POST 与播放 v5 的签名，用参考实现生成的固定向量做逐字节回归，再用真服务端（现有 CORS 代理）做 200/`code:0` 验收。

## Boundaries & Constraints

**Always:** 浏览器可运行（无 Node API）；随机数走 `crypto.getRandomValues`，测试可注入 entropy；与参考向量逐字节一致；`_rticket` 择优循环与 Go 实现同规则；新增代码只放 `src/hongguo/sign/`。

**Never:** 不保留或引用旧解释器；不调用签名服务；不引入新依赖；不做登录/会员逻辑（R4/R5 另议）；不改动现有平台行为。

## I/O & Edge-Case Matrix

| Scenario  | Input / State                | Expected Output / Behavior       | Error Handling       |
| --------- | ---------------------------- | -------------------------------- | -------------------- |
| GET 搜索  | 固定 pairs/时间/entropy      | query 与六个头 = 参考向量        | 无                   |
| POST 播放 | 固定 body/时间/entropy       | 头与 `x-ss-stub` = 参考向量      | 无                   |
| 算法择优  | 参考请求的 `_rticket` 需偏移 | 返回偏移后的 query，头部同参考   | 循环上限 256 后抛错  |
| 缺省随机  | 不注入 entropy               | 用 `crypto.getRandomValues` 生成 | 环境无 crypto 时抛错 |

</frozen-after-approval>

## Code Map

- `/tmp/ohg-spike/repo/internal/protocol/sign/` — 移植来源：`request.go`(153)、`medusa_v5.go`(226)、`aes.go`(213)、`f13_v5.go`(170)、`medusa_device.go`(140)、`sm3.go`(91)、`prim.go`(88)、`gorgon.go`、`helios.go`、`medusa.go`、`const.go`、`playback*.go`。
- `/tmp/ohg-spike/repo/internal/protocol/app.go` — `VersionName = "7.3.9.32"` 等常量。
- `src/hongguo/sign/` — 新目录：`prim.ts`、`sm3.ts`、`aes.ts`、`f13.ts`、`medusa.ts`、`gorgon.ts`、`helios.ts`、`ladon.ts`、`const.ts`、`request.ts`、`playback.ts`、`index.ts`、`vectors.test.ts`、`testdata/vectors.json`。
- `src/**/*.test.ts` — vitest + jsdom，测试里不写 JSX。
- `package.json` — `npm test` = `vitest run`；`npm run build` = `tsc -b && vite build`。

## Tasks & Acceptance

**Execution:**

- [x] `/tmp/ohg-spike/repo/cmd/signvec/main.go` -- 用固定 entropy/时间生成 GET、POST、播放 v5 的参考向量（query + 全部头） -- 作为 TS 的字节级基准。
- [x] `src/hongguo/sign/prim.ts` `sm3.ts` `aes.ts` -- 移植位运算、SM3、AES-CTR 基元 -- 后续算法共用。
- [x] `src/hongguo/sign/f13.ts` `medusa.ts` `medusa_v5.ts` -- 移植 medusa v5 的输入构造、16 变体择优与设备布局 -- 六个头中最复杂的一支。
- [x] `src/hongguo/sign/gorgon.ts` `helios.ts` `ladon.ts` -- 移植其余三支 -- 组合成完整头集。
- [x] `src/hongguo/sign/request.ts` `playback.ts` `index.ts` -- SignGET/SignPOST/PlaybackV5 + 对外 API `signHeaders()` -- 浏览器调用入口。
- [x] `src/hongguo/sign/vectors.test.ts` + `testdata/vectors.json` -- 逐字节向量回归与择优/缺省随机用例 -- 验收证明。

**Acceptance Criteria:**

- Given 固定向量输入, when 在 TS 调 `signHeaders`, then query 与六个头逐字节等于参考向量（GET、POST、播放各至少 1 组）。
- Given 参考请求需要 `_rticket` 偏移, when 签名, then 偏移量 ≤256（GET/POST）/ ≤1024（播放 v5），且结果与参考一致；找不到变体时抛错。
- Given 真机档案, when 用 TS 签名经现有 CORS 代理请求 `/reading/bookapi/search/tab/v`, then 200 且 `code:0`、非空结果。
- Given 仓库, when `npm test` 与 `npm run build`, then 全绿且产物仍为单文件 UMD。

## Implementation Notes

### 向量生成

参考实现在 `/tmp/ohg-spike/repo`（openhongguo，Apache-2.0），生成器是 `cmd/signvec/main.go`：

```
cd /tmp/ohg-spike/repo && PATH=/usr/local/go/bin:$PATH go run ./cmd/signvec > /tmp/ohg-spike/vectors.json
cp /tmp/ohg-spike/vectors.json src/hongguo/sign/testdata/vectors.json
```

Go 侧的进程环境、字段 15 计数器与 `rand()` 都来自 `time.Now()` / `crypto/rand`，原样跑两次不会得到同一份 x-medusa。因此同一目录下加了一个只给生成器用的 `vecpin.go`（`PinVectorEnv` / `PinVectorCount` / `PinVectorNonces`），在 `processMedusaEnv`、`nextMedusaCount`、`randUint32` 三个入口前读固定值；算法本身没有改动，被钉住的都是 SDK 本来会观测到的输入。设备字段不钉在环境里——它由请求查询的 `device_type` 与 `device_id` 派生的 SHA-256 决定，这样向量也能覆盖两条设备布局路径。

向量共 5 组：模拟器布局 GET（`_rticket` 偏 14）、真机布局 GET（偏 5）、带 body 的 POST（偏 3）、播放 v5（偏 9）、带真 x-argus/x-ladon 的 playback POST（偏 29）。设备 id 用合成的 16 位数字，不写抓包得到的真实设备标识。每次调用 `go run` 前先扫描一个偏移非零的毫秒时间点，确保择优循环真的被走了一遍。

### 代码布局

按 Go 文件一一对应，两处合并：`proto.go` 的 protobuf 编码并进了 `prim.ts`（与 `prim.go` 同一批位运算基元）；`medusa_v5.go` 与 `medusa_device.go` 并进 `medusa.ts`（消息、设备布局与线格式加密都是同一支）。argus 信封在 `playback.ts`（`playback.go` 的 `argusHeader` 与 Simon 轮函数），x-ladon 单独在 `ladon.ts`。

对外 API：

- `signHeaders({ method, path, pairs, nowMillis?, deviceId, versionName, body?, options? })` → `{ query, headers }`，GET/POST 走同一入口；
- `signHeadersPlaybackV5(...)` 与 `signHeadersPlaybackPost(...)`：播放取链的两条路径。V5 不收 deviceId / versionName / path——设备 id 只有 `pairs` 里那一个来源；
- `body` 不传 = 没有 body（摘要全零、不发 body 相关头）；空字节串在播放路径上按没有 body 处理，通用 POST 仍按「有 body」签（与 Go 的 `body != nil` 一致）；
- `options` 里的 `entropy` / `env` / `medusaCount` / `nonces` / `ticketAttempts` 只给测试与回放用，生产调用不传。

### 移植踩坑

- **JS 位运算的 32 位回绕**：`ts << 1` 对 1.7e9 会变成负数。argus bean 的字段 12 必须是 `(ts << 1) >>> 0`，varint 要用取模算术而不是 `&`（值会超过 2^31）。
- **sha256 的固定长度偏移差一位**：写到 `padded.length - 5` 而不是 `- 4`，空串恰好仍然正确，`"abc"` 与设备哈希全错。
- **float32 的 1 ULP**：Go 的 `0.35 + float32(x)/1000` 先把 `0.35` 舍入成 float32 再加；TS 若在 double 里相加再 `Math.fround`，设备块字段 19 会差最后一位，x-medusa 随之不同。所有设备字段都改成先 `f32` 常量、再 `f32` 相加。
- **AES S 盒**：用 GF(2^8) 幂表求逆再仿射变换生成（曾用另一套 `p = p*3` 递推写法，进入死循环、模块加载即挂住）。标准 AES 与 FIPS-197 向量对照，Simon/Ladon/AES 另用两条独立开源实现的公开向量对照。
- **xmxor / gorgon 的字节运算**：Go 的 `byte` 运算处处回绕，TS 里每个中间结果都要 `& 0xff`；x-gorgon 的 KSA 是单向覆盖（不是标准 swap），PRGA 的 `i` 先自增、下标用 `2*y`，照抄即可。

### 与 Go 的差异

- Go 在 256 次 `_rticket` 试探都落空时**静默**用一个无效摘要继续签名；这里按 plan 抛错。
- `aes.go` 的普通路径（`newAESV3` + `encrypt`）在参考实现里没有任何调用点（只有播放 v5 的改造轮函数在用），因此未移植；只保留 v5 的 S 盒、行序与位映射。
- Go 用 `fmt.Sprintf` + `strconv.Quote` 拼字段 24 的 JSON；这里用 `JSON.stringify`，值全是 ASCII 数字与 `|`，输出逐字节相同。
- `processMedusaEnv` 的 PID/PPID 在 Go 里来自 `time.Now().UnixNano()`；浏览器拿不到进程信息，用 `crypto.getRandomValues` 取等范围的值，真机验收只看可接受性。

### 实现结果（2026-12-05）

- `npx vitest run src/hongguo/sign/vectors.test.ts`：15 项全过。5 组向量 query + 全部头逐字节相同；`_rticket` 偏移与生成器一致（14 / 5 / 3 / 9 / 29），偏移 >0 的用例在 `ticketAttempts: 1` 时按预期抛错；缺省熵两次签名不同；`crypto` 被抽掉时抛错；真机布局计数器逐次推进、钉死后可复现；另附 SM3 / MD5 / Ladon / Argus 的独立金向量。
- `npm test`：103 个文件 / 1936 项全过。
- `npm run build`：通过，`dist/bundle.js` 仍是单文件 UMD（527 KB / gzip 160 KB）。当前没有任何入口 import 签名器，rollup 把它整棵摇掉了，体积未变。
- 真机验收（本机 `profile.json` 不入库，经现有阿里云 CORS 代理）：
  - `GET /reading/bookapi/search/tab/v`（`query=全球死考`）→ 200、`code:0`、7 个 `search_tabs`、108 KB。
  - `POST /novel/player/video_detail/v1/`（`{"series_id":"7697459724635098174"}`，带 `x-ss-stub`）→ 200、`code:0`、474 KB `video_data`。
  - 复跑脚本在 `/tmp/ohg-spike/`（`live.ts` / `live_post.ts`），不入库。

## Design Notes

按 Go 文件一一对应拆分，便于对照审查；entropy 作为可选参数注入（测试与回放用），缺省走 `crypto.getRandomValues`；`_rticket` 择优保留 Go 的 256 次上限与同序试探。

## Verification

**Commands:**

- `cd /tmp/ohg-spike/repo && PATH=/usr/local/go/bin:$PATH go run ./cmd/signvec > /tmp/ohg-spike/vectors.json` -- 期望：生成 GET/POST/播放向量。
- `npx vitest run src/hongguo/sign/vectors.test.ts` -- 期望：全部向量逐字节通过。
- `npm test` -- 期望：全绿。
- `npm run build` -- 期望：通过，产物为单文件 UMD。

**Manual checks (if no CLI):**

- 用本地 `profile.json`（不入库）经 CORS 代理请求搜索接口，确认 200/`code:0`。

## Review Triage Log

- `high` / patch — 播放空 body 用 `md5("")` 而非全零摘要（`playback.ts`）。核实：`body` 是恒真的 `Uint8Array`，空 body 走 `md5(body)`。已修：`present = body.length > 0 ? body : undefined`，摘要与 `x-ss-stub`、字段 13 用同一 `present`；向量复跑通过。
- `high` / patch — 「没有 body」无法表达、空字节串被当成有 body（`index.ts`/`request.ts`）。核实：`if (body)` 对空 `Uint8Array` 为真，会多发 `Content-Type`/`x-ss-stub` 并喂入 `md5("")`。已修：`body?: Bytes` 透传，判定改 `body !== undefined`，GET 传 `undefined`。
- `medium` / intent_gap — 播放 v5 的 `_rticket` 上限 1024 与冻结矩阵的 256 冲突。核实属实，根因在冻结矩阵。人工决定：**播放保留 1024（与 Go 参考一致），矩阵与 AC 改为「GET/POST ≤256、播放 v5 ≤1024」**；已改写的冻结行见本文件。
- `medium` / patch — V5 对外 API 声明了不参与签名的 `path/deviceId/versionName`，设备 id 有两个来源。已修：新增 `SignPlaybackV5Input` 只留 `pairs/nowMillis/body/options`，注释写明设备 id 唯一来源是查询串的 `device_id`。
- `low` / patch — 缺省熵用例比较 `x-gorgon` 有 1/65536 偶发相等。已修：只断言 `x-medusa` 不同。
- `medium` / patch — AC1 没有按原文经 `signHeaders` 做字节回归。已补：用 `signHeaders({method:"GET"})` 对 `get-device` 向量比对 query 与六个头。
- `medium` / patch — 字段 13 的 16 变体支持判定与两个已实现变体无定向覆盖。已补：从参考仓库复制 `f13_v5.txt`（320 条）进 `testdata/`，断言 0–15 的支持集只有 5/12、变体 5（60 条）与 12（20 条）head 逐字节一致、公共尾全部校验。
- `low` / reject — 计划文档称「设备字段参与 SHA-256 派生」。核实：这是计划文档的措辞问题，代码与 `medusa_device.go:63` 一致（只有 `device_id` 进摘要）；按规则「只涉及计划文档、不指向代码缺陷」驳回。
- `low` / reject — 计划文档把 MD5 的 `-5` 偏移说成 SHA-256 问题。核实：同样是文档措辞，代码里 MD5 长度字在 `-8…-5`、SHA-256 在 `-4…-1`；不指向代码缺陷，驳回。
- `low` / reject — AC3（真机 200/`code:0`）在仓库没有可复核证据。核实：计划把真机档案与 `live` 脚本明确排除在仓库外（凭据不入库），AC3 是 manual check，已由实现会话实际执行并记录；按计划范围驳回。
