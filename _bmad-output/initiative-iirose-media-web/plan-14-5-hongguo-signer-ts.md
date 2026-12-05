---
title: "红果签名器 TS 移植（源自 openhongguo 的 Go 实现）"
type: feature
ticket: "5"
created: "2026-12-05"
status: ready-for-dev
baseline_revision: "25df6920fad0cc1453d3c30cd3855f01270a3bc7"
route: full
route_source: auto
risk: high
review: ""
review_source: ""
lenses_ran: []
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

- [ ] `/tmp/ohg-spike/repo/cmd/signvec/main.go` -- 用固定 entropy/时间生成 GET、POST、播放 v5 的参考向量（query + 全部头） -- 作为 TS 的字节级基准。
- [ ] `src/hongguo/sign/prim.ts` `sm3.ts` `aes.ts` -- 移植位运算、SM3、AES-CTR 基元 -- 后续算法共用。
- [ ] `src/hongguo/sign/f13.ts` `medusa.ts` `medusa_v5.ts` -- 移植 medusa v5 的输入构造、16 变体择优与设备布局 -- 六个头中最复杂的一支。
- [ ] `src/hongguo/sign/gorgon.ts` `helios.ts` `ladon.ts` -- 移植其余三支 -- 组合成完整头集。
- [ ] `src/hongguo/sign/request.ts` `playback.ts` `index.ts` -- SignGET/SignPOST/PlaybackV5 + 对外 API `signHeaders()` -- 浏览器调用入口。
- [ ] `src/hongguo/sign/vectors.test.ts` + `testdata/vectors.json` -- 逐字节向量回归与择优/缺省随机用例 -- 验收证明。

**Acceptance Criteria:**

- Given 固定向量输入, when 在 TS 调 `signHeaders`, then query 与六个头逐字节等于参考向量（GET、POST、播放各至少 1 组）。
- Given 参考请求需要 `_rticket` 偏移, when 签名, then 偏移量 ≤256 且结果与参考一致；找不到变体时抛错。
- Given 真机档案, when 用 TS 签名经现有 CORS 代理请求 `/reading/bookapi/search/tab/v`, then 200 且 `code:0`、非空结果。
- Given 仓库, when `npm test` 与 `npm run build`, then 全绿且产物仍为单文件 UMD。

## Implementation Notes

（实现时记录：向量生成命令、移植踩坑、与 Go 的差异。）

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
