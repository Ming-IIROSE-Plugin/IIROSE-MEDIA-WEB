---
title: 'CORS 代理跟随跳转并拦截内网地址'
type: feature
ticket: 8
created: '2026-12-03'
status: built
baseline_revision: '0d11afc43473a69c125cde9b7944def066141775'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: ['quick']
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 代理把 3xx 连同 `Location` 原样交回浏览器：先跳转再给文件的直链，最终源不开跨域就识别不了；经代理解析 b23.tv / 163cn.tv 短链今天也会失败。代理只校验 http/https，谁都能借它访问内网和腾讯云元数据 `169.254.0.23`（SSRF）。

**Approach:** 代理对 GET/HEAD 自己跟随最多 5 跳，返回最终那一跳，并用 `X-Final-Url` 告诉前端最终地址。任何方法的起点和每一跳，都按 matrix §4.3 查实际要连接的地址，命中回 403、不连接。插件在 m3u8 相对路径、容器续读/尾读、短链解析三处改用最终地址，没有这个头时照旧。先推插件，再部署广州、香港两个节点并实测。

## Boundaries & Constraints

**Always:**
- 零新依赖：代理只用 Node 内置模块（新增 `dns`、`net`），`cloud/cors-anywhere/` 仍只有 `app.js`、`scf_bootstrap`、`package.json`。
- 地址查不了就当拦截（fail closed）。部署的函数里没有放行内网的开关（环境变量、请求参数都没有），放行本机上游只能由测试代码经 `createRequestHandler` 注入。
- 不变的行为：POST 不跟随（3xx 照旧交回，地址照查）；OPTIONS 204；`X-Proxy-Content-Length`、`maxBytes` 与 200 截断、`X-Proxy-Set-Cookie` 都按最终那一跳；B 站 Origin/Referer 与 412 换 UA 重放一次（从原地址重走整条链）；上游证书校验。
- `&1`、卡片链接和标题仍用用户给的原地址（带 `#ext=` 的照旧），`resolveContainerFamily` 等格式判断也仍按原地址。
- 先推送插件，再用 `.secrets/tencent-cloud.json` 部署两个节点（同 13.2）。凭据不进代码、日志和提交。

**Never:**
- 不做 13.9（无跨域 HLS/FLV、404/410 不发出、FLV 直连检查）和 13.7（卡片真预览图）的任何部分。不动 `probeDirectMedia` 的 HEAD→Range 降级和 8 秒预算。
- 不加「带参数才跟随」的开关。不另记已访问地址：成环由 5 跳上限兜住，和浏览器一样只限跳数。
- 不从最终地址取标题，不改 `sendGet`、`neteaseRequest` 和 B 站各接口。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| 跟随成功 | GET/HEAD（含 Range、`maxBytes`）经 301/302/303/307/308 ≤5 跳到文件 | 最终一跳的状态、头、体；`X-Final-Url` = 最终地址；Expose-Headers 只多 `X-Final-Url` | — |
| 无跳转 | 任何方法直接拿到响应 | `X-Final-Url` = 实际请求的地址（含并入的 query） | — |
| 跳不下去 | 第 6 次跳转、成环、`Location` 不是 http(s) 或解析不了 | 502，响应里没有 `Location` | 排空并断开当前上游 |
| 内网字面量 | `127.0.0.1`、`2130706433`、`0x7f.1`、`[::1]`、`[::ffff:127.0.0.1]`、`[::7f00:1]`、`169.254.0.23`、`[64:ff9b::a00:1]` | 403，不连接 | — |
| 域名解析到内网 | 连接用的那次解析里任一地址在范围内（含多地址混一个） | 403，哪个地址都不连 | — |
| 某一跳到内网 | 公网 302 → `http://10.0.0.1/` | 403 | — |
| 公网例外 | `192.0.0.9`、`2001:1::1`、`2001:4:112::1`、`64:ff9b::808:808` | 放行 | — |
| 跨源跳转 | 带 `cookie` 参数或 Authorization，跳到另一个源（协议、主机、端口任一不同）再跳回 | 跨源那跳起都不带，跳回也不带；全程同源照带 | — |
| 慢链 | 第一跳到最终响应头超过 20 秒（412 重放也算在内） | 504 | 断开当前上游；响应体仍按 20 秒无数据超时 |
| POST 3xx | POST 拿到 302 | 原样交回（含 `Location`），不跟随 | 地址照查 |
| 前端有头 | 代理回 `X-Final-Url` | m3u8 子列表按它解析；续读/尾读请求它（直连用 `res.url`）；短链直接取它（任何状态码） | 不是合法 http(s) 地址时当作没有 |
| 前端无头 | 旧代理 | 三处和现在一样（短链仍走 `<a href>` 正则与 `res.url`） | — |

</frozen-after-approval>

## Code Map

- `cloud/cors-anywhere/app.js` -- 唯一代理源码。`requestHandler`（L83）解析参数，L143-169 组 `forwardHeaders`（`Host` 在 L169）；`handleResponse`（L183-306，`finish` 写响应头）；`fire`（L309-329，单跳 + 20 秒无数据超时）；412 重放（L331-349，判断在 L337：`isBili && GET`）；导出在 L359-363，只有 `require.main` 时才监听。
- `src/Api/corsAnywhereProxy.test.ts` -- 代理单测：127.0.0.1 上游 + `proxyModule.requestHandler`。加拦截后，现有用例改用放行 127.0.0.1 的测试 handler。
- `src/tools/parseMediaMetaData.ts` -- `fetchM3U8Text` 代理分支 L166 写死 `baseUrl: url`；直连分支 L139 已用 `directRes.url`；子列表在 L221 `new URL(subUri, fetched.baseUrl || url)` 解析。
- `src/tools/containerMetadata.ts` -- `RangeFetchResult` 在 L2077；`fetchSingleRange`（L2289）的 `tryOne` 从 L2310 起（L2314 拼地址，L2357 `buildRangeResult`）。`probeContainerMetadata` 头读在 L2408，四处续读/尾读 L2451（MP3 尾 128 B）、L2496、L2529、L2589 都传原 `url`。L2387 `resolveContainerFamily(…)` 仍按原地址，不动。
- `src/tools/UrlExtractor.ts` -- `resolveShortUrl` 第 3 步 L783-796：代理、`<a href>` 正则、`res.url` 兜底。
- 测试辅助：`parseMediaMetaData.test.ts` 的 `textResponse`（L8-26）能带 url 和头；`containerMetadata.test.ts` 的 `makeStreamResponse`（L314-352）没有 `url`、未知头回 null，L982 的用例钉住「没有头就尾读原地址」；`UrlExtractor.test.ts` L250 只测失败路径。
- `docs/deployment/tencent-cloud-functions.md` --「Cors-Anywhere 转发函数」：L29 模块清单、L31「代理的三条约束」要更新。
- 部署用 `python3 scripts/deploy_function_package.py --name Cors-Anywhere --region ap-guangzhou|ap-hongkong --dir cloud/cors-anywhere`，脚本本身不改。

## Tasks & Acceptance

**Execution:**
- [x] `cloud/cors-anywhere/app.js` -- 加地址策略（`isBlockedAddress` + 守卫 `lookup`）、跳转循环、20 秒到头总时限和 `X-Final-Url`。导出 `createRequestHandler(options)`（`lookup`、`allowAddress`、`headersTimeoutMs` 只给测试注入），`requestHandler = createRequestHandler()`。文件头补一段改动记录 -- 跟随和拦截都在代理这一处做。
- [x] `src/Api/corsAnywhereProxy.test.ts` -- 现有用例改用测试 handler；I/O 矩阵的代理行逐行补用例，另补：403 时上游没收到请求、B 站经跳转吃 412 后从原地址重放、OPTIONS 暴露 `X-Final-Url`，以及 `isBlockedAddress` 表驱动用例（例外子块、NAT64、非 IP 输入）。
- [x] `src/tools/parseMediaMetaData.ts` + test -- 代理分支的 `baseUrl` 取 `X-Final-Url`。补「代理 + 相对子列表 + 头」和「没有头按原地址」两例。
- [x] `src/tools/containerMetadata.ts` + test -- `RangeFetchResult` 加 `finalUrl?`（直连取 `res.url`，代理取 `X-Final-Url`），四处续读/尾读改用 `head.finalUrl ?? url`。补代理有头、直连 `res.url` 两例，L982 原样通过。
- [x] `src/tools/UrlExtractor.ts` + test -- 第 3 步先取 `X-Final-Url`（任何状态码），没有再走旧正则和 `res.url`。补三例：200 体里有误导的 `<a href>` 仍取头；404 也取头；没有头走正则。
- [x] `docs/deployment/tencent-cloud-functions.md` -- 模块清单加 `node:dns`、`node:net`。约束改写为：证书校验；`set-cookie` 隔离；跟随规则与 `X-Final-Url`；只连公网（范围见 matrix §4.3，没有放行开关）；20 秒到头总时限加 20 秒无数据超时。

**Acceptance Criteria:**
- Given 插件已推送、两个节点已部署，when 对每个节点发原始请求，并在 `https://iirose.com` 页面里 `fetch`：`127.0.0.1`、`10.0.0.1`、`169.254.0.23` 各直接一次、经公网 302 跳转一次，一个 302 到公网媒体文件，再加 OPTIONS、HEAD、Range，then 内网都回 403；跳转拿到最终内容，页面读得到 `X-Final-Url`；OPTIONS 204、`X-Proxy-Content-Length`、200 截断照旧。
- Given 测试账号在能播视频的媒体分享房，when `@` 两个先 302 再给文件的无扩展名直链（音频、视频各一）、b23.tv 和 163cn.tv 短链各一，再在点歌台各搜一次网易云和 B 站，then 两个直链都起播，音频按音频、视频按视频播；`&1` 是原地址（音频补 `#ext=.mp3`）；短链解析正确；两次搜索和部署前一样。

## Implementation Notes

- 2026-12-03 实现（子代理）：改了 9 个文件（代理、代理单测、三处前端及其单测、部署文档）。目标测试 165/165、`npm test` 1856/1856、`npm run build` 通过；逐个埋 24 个错（代理 17、前端 7）都被测试抓到。
- `::ffff:0:0/96` 不能放进 `net.BlockList`：Node 拿每个 IPv4 地址当映射地址去比，会全部命中；所以 IPv4 兼容 / 映射和 NAT64 都在 `isBlockedAddress` 里先把 IPv6 展开成 8 组再判。
- 计划外的小处理，留给审查定夺：`Location` 是没转义的 UTF-8 时先还原再跟（和浏览器一致）；中间跳先排空响应体再发下一跳，排空也算在 20 秒到头总时限里；`request()` 同步抛错回 500；上游自带的 `X-Final-Url` 丢掉，只留代理写的；DNS 解析失败照旧 504，只有命中范围才 403。
- httpbin.org 的 `redirect-to` 自己拒绝内网目标（回它自己的 403），做「公网 302 跳到内网」实测要换 `postman-echo.com/redirect-to`。
- 2026-12-03 审查第 1 轮修补（同一个实现子代理）：跟随跳转改为拿到响应头就跟，不再等 3xx 响应体（412 重放仍等响应体，和改动前一样）；补 3 例（能跟的 302 响应体不结束仍很快拿到最终内容、https 域名起点解析到内网回 403、跳到 https 内网域名回 403）；去掉 13.2 旧用例外那层 `describe`、恢复原缩进，diff 里只剩 16 行改名。代理单测 114/114。
- 2026-12-03 部署：f8af116 推送后 CI（含 `deploy-bundle`）全绿；广州、香港两个节点各跑一次 `deploy_function_package.py`，都回读校验通过（9524 字节）。
- AC1 实测（两个节点结果相同；原始请求和 `https://iirose.com` 页面里 `fetch` 都测了）：`127.0.0.1`、`10.0.0.1`、`169.254.0.23` 直接给和经 postman-echo 302 都回 403「Forbidden: target is not a public address」。302 到 SoundHelix mp3：`Range: bytes=0-0` 回 206、`Content-Range: bytes 0-0/8945229`，页面读得到 `X-Final-Url`（mp3 的最终地址），`res.redirected` 是 false（跳转在代理里跟完）；HEAD 回 200、`X-Proxy-Content-Length: 8945229`；`maxBytes=1024` 回 200、带 `X-Proxy-Truncated: 1`。OPTIONS 都是 204：香港由函数回，暴露头里有 `X-Final-Url`；广州的预检是腾讯云网关按它自己的跨域配置直接回的（`Allow-Methods: *`），实际响应上带着函数写的暴露头，页面照样读得到。插件用的两个接口（网易云歌词、B 站 view）部署前后各经两个节点请求一次，结果逐项相同（香港节点的 B 站 view 部署前就回 -404，和这次改动无关）。
- AC2 实测（Forestia 房，插件选的代理是香港节点）：
  - 两个先 302 再给文件的无扩展名直链：输入框立刻清空，各发 1 张卡片和 1 条 `&1`，没有提示；控制台能看到直连 postman-echo 被跨域拦下，说明探测走了代理。音频（302 → SoundHelix mp3）的 `b` 是 `=0`，`s` 是原地址加 `#ext=.mp3`，时长 373 秒；视频（302 → Big Buck Bunny 10 秒 mp4）的 `b` 是 `=1`，`s` 是原地址、不补 `#ext`，时长 10 秒。
  - 起播：连发时后一条 `&1` 排在前一首后面，看不出它自己起没起播，所以另跑一轮「先 `cut all`，每条单独 `@`，看完再 `cut`」：音频时房间播放器的 `<audio>` 指向原地址、在走（1.1 → 4.1 秒）；视频时 `<video>` 指向原地址、在走（3.3 → 6.4 秒），画面宽 640。
  - 短链：b23.tv 发出的 `b` 是 `!3`、`o` 是 `https://www.bilibili.com/video/BV1U1ja6SE8p?p=1`；163cn.tv 发出的 `b` 是 `@0`，歌曲 1904148567「ALLES DOPE」/ Cro。
  - 搜索「晴天」：网易云 10 行、`01 / 34`，B 站 10 行、`01 / 100`，都没有提示。部署前没截这两次搜索，所以把插件发出的这两条搜索请求原样抓下来，在本机同时用 0d11afc 的 `app.js` 和现在的 `app.js` 各回放一次：状态码、字节数（72249 / 66769）、结果总数（335 / 1000）和前 5 条全部一致。

## Plan Change Log

## Review Triage Log

### 第 1 轮（review_loop_iteration 0，quick）

计数：high 0 / medium 1 / low 2 / false 1 / maybe-false 0。

| # | 发现 | 判定 | 去向 | 依据 |
|---|---|---|---|---|
| 1 | AC1、AC2 没有实测证据 | false | 驳回 | 不是代码缺陷：计划把提交推送、部署两个节点和实测排在审查之后（Verification 的 Manual checks），报告完成前会做。 |
| 2 | 跟随跳转时等 3xx 响应体读完（`close`）才发下一跳 | medium | patch | `afterDrain`（app.js L229-233，L644 调用）挂在 `close` 上；能跟随的 3xx 带大响应体或不结束时，要等读完或 20 秒到头总时限回 504，浏览器拿到响应头就跟。修法：不等响应体，像 502 分支（L620-622）那样断开当前跳再发下一跳；412 重放沿用旧行为（改动前也等 `end`）。 |
| 3 | https 域名经守卫 `lookup` 的路径没有测试 | low | patch | 唯一的 https 目标是字面量 `https://10.0.0.1/`（测试 L822），在 `https.request` 之前就被字面量预检拦了；现在两个分支共用同一个 options、`lookup` 是传了的，但以后 https 分支漏传也照样全绿。修法：补 https 域名解析到内网回 403、公网跳到 https 内网域名回 403 两例。 |
| 4 | 13.2 的 8 个旧用例被包进新 `describe` 整段重新缩进 | low | patch | AGENTS.md「格式化不得与功能改动混提」；新 `describe("13.2 既有行为…")`（测试 L462）没有自己的钩子，唯一作用是让 8 个没改断言的用例在 diff 里整段删了再加。修法：去掉这层包裹、恢复原缩进，新夹具需要的改名保留。 |

## Design Notes

**地址策略**：用两张 `net.BlockList`。`blocked` 装 matrix §4.3 列出的 IPv4、IPv6 范围；`globalExceptions` 装登记为 True 的子块：`192.0.0.9/32`、`192.0.0.10/32`、`2001:1::1/128`、`2001:1::2/128`、`2001:1::3/128`、`2001:3::/32`、`2001:4:112::/48`、`2001:20::/28`、`2001:30::/28`。`::ffff:0:0/96` 和 `::/96` 先判、直接拦，不看内嵌地址，也不看例外。`64:ff9b::/96` 取末 32 位，按 IPv4 再判一次。不是合法 IP 或检查抛错，都拦。

**守卫 lookup**：IP 字面量 Node 不走 `lookup`，所以发每一跳前先查 `hostname`（去掉 `[]`）；域名交给传进 `http(s).request` 的 `lookup`。两处用同一条判断：`!allowAddress(ip) && isBlockedAddress(ip)` 就拦，生产里 `allowAddress` 恒为 false。Node 20+ 默认 `autoSelectFamily`，会带 `all: true` 调它，两种回调形态都要支持：

```js
function guardedLookup(host, opts, cb) {
  resolve(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some((a) => !allowAddress(a.address) && isBlockedAddress(a.address)))
      return cb(Object.assign(new Error(`blocked ${host}`), { code: "ERR_PROXY_BLOCKED" }));
    opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}
```

上游 `error` 的 `code` 是 `ERR_PROXY_BLOCKED` 时回 403，其他错误照旧 504。

**跳转循环**：只有 GET/HEAD、状态是 301/302/303/307/308、而且有 `Location`，才跟。方法不变（只跟 GET/HEAD，303 对它们也不改方法）。每一跳重算 `Host`。一旦和原始地址不同源（比较 `origin`），就删掉 `cookie` 和 `authorization`（不分大小写），之后一直不带。中间跳拿到响应头就跟：断开这一跳、马上发下一跳，不等 3xx 的响应体（审查第 1 轮改定，见 Review Triage Log #2）。412 重放用原来的 `forwardHeaders`，从原地址重新走。

**时限**：请求级计时器从第一跳开始算，进 `handleResponse` 就清掉；到点断开当前上游、回 504（已经发过头就不再写）。每一跳仍保留 `setTimeout(UPSTREAM_TIMEOUT_MS)` 无数据超时。

**前端取头**：三处都按「头存在，且 `new URL()` 解析出 http(s)，就用它；否则用原地址」。各自就地写两三行，不抽公共函数：三处的来源不同（代理头 / `res.url`）。

## Verification

**Commands:**
- `npx vitest run src/Api/corsAnywhereProxy.test.ts src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts src/tools/UrlExtractor.test.ts` -- expected: 全绿
- `npm test` -- expected: 全绿
- `npm run build` -- expected: 成功

**Manual checks (if no CLI):**
- 实现阶段只改工作区：不提交、不推送、不部署。下面两条由主会话在代码审查之后做（先提交推送插件，再部署）。
- 推送后，广州、香港各跑一次 `deploy_function_package.py`，按上面两条 AC 实测。公网 302 跳转用 `https://postman-echo.com/redirect-to?url=…`（httpbin.org 自己拒绝内网目标、回它自己的 403，会误判成通过），真站房间沿用 13.2 的 `Forestia`。
- 部署后先测网易云和 B 站搜索。要是插件自己的接口被 403（腾讯云内网 DNS 可能把同地域服务解析成内网地址），立刻用上一版 `app.js` 重新部署回滚，再回来报告。
