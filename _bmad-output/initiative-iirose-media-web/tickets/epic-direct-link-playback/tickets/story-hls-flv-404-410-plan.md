---
title: "房间里播不了的直链不再发出：无跨域 HLS / FLV 与已失效（404 / 410）直链"
type: feature
ticket: 9
created: "2026-12-03"
status: built
baseline_revision: "c7c70713a4e31540fec57d107b0f73f386a9aa34"
route: full
route_source: auto
risk: medium
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 1
context:
  [
    "{project-root}/_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md",
  ]
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 宿站的 `hls.js` / `flv.js` 要求源站开跨域，`http://` 的地址在 https 页面里也读不到；已失效（404 / 410）的带扩展名直链谁都播不了。插件现在照样发卡片和 `&1`，房间里多一张放不出来的卡片；显式 `.m3u8` 拿到 404 / 410 时还会把原文交回宿站发进聊天。

**Approach:** 只看插件本来就做的读取，加一次 FLV 轻读。判定规则：直连被浏览器拦下而代理读得到，就是没开跨域；带扩展名的直链读到 404 / 410，就是已失效。两种情况都在发送前停下：不发卡片和 `&1`，也不交还原文，只用 `ShowMessage.show` 给点播者一句提示。

## Boundaries & Constraints

**Always:**

- 提示原文：「源站未开放跨域，房间里播不了」和「直链已失效（404）」/「直链已失效（410）」。括号是全角，里面写实际拿到的状态码。每次被拦都直接 `ShowMessage.show`，不去重。
- 「直连读不到」指对原地址的 `fetch` 直接 reject，而且不是中止或超时。没开跨域、跳转链上有一跳没开跨域、`http://` 混合内容都算这一类。直连只要拿到 HTTP 状态，就说明跨域是开的。
- 「代理读得到」指代理回 2xx，m3u8 被 1 MB 截断也算。代理回 403（包括 13.8 拒绝内网地址）、其他错误状态或 reject，都算读不到。
- 同一个链接既失效又没开跨域时，只提示失效。
- 404 / 410 只对带扩展名的直链判失效。无扩展名直链读到 404 / 410，照旧交还宿站、不提示。没开跨域的规则对显式扩展名和探测出来的 HLS / FLV 都生效。
- 读容器标签时，只有头读拿到 404 / 410 才算失效（维护者 2026-12-04 定）。头读直连或经代理都算。续读、尾读拿到 404 / 410 不算：它们在头读拿到 2xx 之后才发，可能打到跳转后的一次性地址。
- 所有读取都在现有 8 秒预算里：
  - 读播放列表和 FLV 检查超时，照旧提示超时、不发。
  - 读容器标签超时，照常发出。
- 直连检查用用户给的原地址。
- FLV 只做两次请求：
  - 直连一次，不带 `Range`，拿到响应头就取消响应体。
  - 只在直连 reject 时再经代理查一次，带 `maxBytes=1` 和 `Range: bytes=0-0`。

**Never:**

- 不读 HLS 分片。
- WAV / AAC / WEBA / WebM / MKV 不为查失效多发请求。
- 不改 `getM3U8Duration` 的结果：影视平台逐集取时长照旧经代理拿。
- 不改输入框同步清空和私聊防泄露。
- 能发出的那些情况，发出的内容和报文都不变。
- 不碰 13.7 的预览图和 `cardCover`。
- 不改代理。

## I/O & Edge-Case Matrix

| Scenario            | Input / State                                                                           | Expected Output / Behavior                         | Error Handling |
| ------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------- |
| HLS 没开跨域        | 显式 `.m3u8`，或无扩展名、代理 HEAD 判为 HLS；任一层列表直连 reject、代理 2xx（含截断） | 不发、不交还；提示「源站未开放跨域，房间里播不了」 | —              |
| `http://` 列表      | `http://…m3u8` 在 https 页面直连 reject，代理读得到                                     | 同上                                               | —              |
| FLV 没开跨域        | 显式 `.flv` 或无扩展名 FLV：直连 reject、代理 2xx                                       | 同上；不再跑 `<video>` 探测                        | —              |
| 显式 HLS / FLV 失效 | 直连 404 / 410，或直连 reject 后代理 404 / 410                                          | 不发、不交还；「直链已失效（404）」                | 只提示失效     |
| 带扩展名容器失效    | `.mp3` / `.mp4` 等的容器头读（直连或代理）拿到 404 / 410                                | 同上，括号里写实际状态码                           | —              |
| 续读、尾读失效      | 头读拿到 2xx 后，续读或尾读（可能打到跳转后的最终地址）拿到 404 / 410                   | 照常发出，不提示                                   | 不判失效       |
| 其他读不到          | 直连拿到 401 / 403 / 5xx；或直连 reject、代理 403 / reject                              | 照现在的规则发出（读不到的时长按 0），不提示       | —              |
| 无扩展名失效        | 无扩展名 HLS / FLV 读到 404 / 410                                                       | 照旧交还宿站                                       | 不提示         |
| 超时                | 读列表或 FLV 检查超时 / 读容器超时、不读容器的格式                                      | 前者照旧提示超时、不发；后者照常发出               | —              |
| 各档位、私聊、连点  | 三个播报档位；私聊输入框；同一链接连 `@` 两次                                           | 都不发任何消息、不交还；每次都提示                 | —              |

</frozen-after-approval>

## Code Map

- `src/input-behavior-module/InputPlatformAnalysis.ts`：`Analysis` 在 L109-239。
  - 超时分支在 L192-195：`ShowMessage.show` 后裸 `return`，既不发也不交还。新分支照这个写，放在它后面。
  - 容器读取在 L197-212，发送在 L222-228。
  - 交还宿站在 L233，`catch` 也会交还（L237）。新分支不能抛错。
  - 「最近点播」只从已经发出的 `&1` 记（`Socket.observe` → `RequestHistory.recordPayload`），所以不调用 `Socket.send` 就不会多一条。
- `src/tools/UrlExtractor.ts`：
  - `DirectMediaProbeResult` 在 L35-54。
  - `probeDirectMedia` 在 L448：
    - 显式 m3u8 在 L501-522，L510 的 404 / 410 现在返回 `isMedia:false`，会被交还宿站。
    - 显式其他视频（含 `.flv`）在 L524 走 `probeVideoDuration`。浏览器的 `<video>` 不支持 FLV，`parseMediaMetaData.ts` 的 `probeMediaElement`（L298，不设 `crossOrigin`）对 FLV 只会 `onerror`，得到 `duration: 0`、`isLive: false`。
    - 无扩展名部分：HLS 在 L580-606（L595 是 404 / 410），FLV 在 L612-636。
  - `isAudioExtension` 在 L368，`isVideoExtension` 在 L375（现在没人用）。`getCorsUrl` 是现成的。
- `src/tools/parseMediaMetaData.ts`：
  - `MediaDurationProbeResult` 在 L13，`M3U8FetchOutcome` 在 L83。
  - `fetchM3U8Text` 在 L124：直连 404 / 410 直接返回（L142）；其他状态和 reject 都落到代理（L145-150），不记原因；代理截断时返回 `{ok:false}`（L159）。
  - `walkM3U8` 在 L189：主列表层原样返回子层结果（L236-243）。
  - `probeM3U8` 在 L95，`getM3U8Duration` 在 L286。
  - 可复用 `buildCorsProxyUrl`（L38）和 `isAbortLikeError`（L48）。
- `src/tools/containerMetadata.ts`：
  - `ContainerProbeOptions` 在 L18。
  - `fetchSingleRange` 在 L2291：L2337 遇 404 / 410 / 416 停止、不回退，状态在这里丢了。
  - `fetchSingleRange` 的五个调用点：L2426（头）、L2469（MP3 尾）、L2514、L2547、L2607（MP4 续读和尾读）。
  - 后四个请求的都是 `head.finalUrl ?? url`。这是 13.8 加的：直连时取 `res.url`，经代理时取 `X-Final-Url`，也就是跳转后的最终地址。
- `src/iirose_func/ShowMessage.ts`：`show` 没有去重。
- 测试辅助：
  - `parseMediaMetaData.test.ts`：`textResponse` 在 L8；直连 reject 用 `new TypeError("Failed to fetch")`；代理地址以 `SendFetch.cncors` 开头。
  - `containerMetadata.test.ts`：`makeStreamResponse` 在 L314。
  - `UrlExtractor.test.ts`：`mockResponse` 在 L18。
  - `InputPlatformAnalysis.test.ts`：超时用例在 L157；端到端组在 L404，假媒体元素见 L870 一带。代理是 `SendFetch.cors`。
- 现有用例会变：
  - `parseMediaMetaData.test.ts` L208 的截断用例用 `toEqual`，要加 `corsBlocked: true`。
  - 显式 m3u8 404 现在交还宿站，凡是钉住这一点的用例改成提示失效。
  - `UrlExtractor.test.ts` L533 的无扩展名 FLV 用例：多给一个 FLV 直连检查的响应，去掉 `probeVideoDuration` 的 mock，并断言它没被调用。期望结果不变。
- 宿站事实：宿站 m3u8 一律走 `hls.js`（`Utils.setPlayerSrc` → `createJsPlayer`），只有网易云、QQ 音乐几个域名的普通音频会被改成 https。2026-12-03 真站实测：把能播的 https m3u8 的 `&1` 改成 `http://` 直接发，`hls.js` 的 XHR 被混合内容拦下，视频停在 0 秒。第 7 条的前提成立。

## Tasks & Acceptance

**Execution:**

- [x] `src/tools/parseMediaMetaData.ts`：
  - `fetchM3U8Text` 记下直连是否 reject。代理 2xx（含截断）时带回 `corsBlocked`。
  - `walkM3U8` 把任一层的标记记在一个随调用传下去的对象上。`probeM3U8` 结束时把它并进结果（`corsBlocked?: true`），不提前返回。
  - 新增 `probeFlvReachability(url, options)`，返回 `{ timedOut?, httpStatus?, corsBlocked? }`。
  - 理由：判定只在读取层做。
- [x] `src/tools/containerMetadata.ts`：
  - `ContainerProbeOptions` 加 `onGone?(status: 404 | 410)`。
  - `fetchSingleRange` 遇到 404 / 410 时调用它（直连或代理都算，416 不调）。
  - 只有头读那个调用点传 `onGone`，续读、尾读的四个调用点不传。
  - 理由：把头读丢掉的状态码交给调用方。
- [x] `src/tools/UrlExtractor.ts`：
  - 结果加 `blocked?: { reason: "cors" } | { reason: "gone"; status: 404 | 410 }`。
  - 显式 m3u8：404 / 410 判 gone，`corsBlocked` 判 cors。
  - 无扩展名 HLS：只按 `corsBlocked` 判 cors。
  - 显式和无扩展名 FLV：先 `probeFlvReachability`。
    - 超时：返回 `timedOut`。
    - 404 / 410：显式的判 gone；无扩展名的照旧返回 `{isMedia:false, httpStatus}`。
    - `corsBlocked`：判 cors。
    - 其余情况：直接返回可发出的结果（`duration: 0`、`isLive: false`），和以前 `<video>` 探测失败时一样。FLV 不再跑 `probeVideoDuration`；其他视频格式照旧跑。
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts`：
  - 超时分支后加 `blocked` 分支：提示后 `return`。
  - 容器读取传 `onGone`，记下第一个状态。读完后，如果是带扩展名的直链（`isAudioExtension` 或 `isVideoExtension`）且记到了状态，同样提示失效、`return`。
  - 两句文案由一个函数产出。
- [x] 上面四个文件的测试：
  - 矩阵每一行都有用例。
  - `InputPlatformAnalysis.test.ts` 走端到端：mock `fetch` 和媒体元素，一路断言到 `ShowMessage.show` 的完整文案，并断言 `Socket.prototype.send` 和 `originalMethod` 都没被调用。中间不手工喂值。
  - 要覆盖：三个播报档位、`t=1` 私聊、连点两次弹两次、「直连 reject、代理 404」只提示失效、代理 403 照发。
  - FLV 用例断言：
    - 请求数不超过 2；开了跨域的 FLV 只发一次请求。
    - 直连不带 `Range`，代理带 `maxBytes=1` 和 `Range: bytes=0-0`。
    - 不调用 `probeVideoDuration`。
  - 续读、尾读拿到 404 / 410 时照常发出、不提示。端到端的假网络要能给响应设最终地址（直连的 `Response.url`、代理的 `X-Final-Url`），这样能覆盖续读、尾读打到跳转后地址的情况。
  - 另加一例 `getM3U8Duration` 经代理仍拿到时长。

**Acceptance Criteria:**

- Given 测试账号用 Chrome 进了能播视频的媒体分享房，when 依次 `@` 下面九个链接：
  1. 没开跨域的 m3u8
  2. 没开跨域、路径以 `.flv` 结尾的 FLV
  3. 没开跨域的无扩展名 FLV
  4. `http://` 开头的 m3u8
  5. 返回 404 的 mp3
  6. 返回 410 的 mp4
  7. 返回 403 的 mp4
  8. 开了跨域的 m3u8
  9. 开了跨域的 FLV

  then 前六个都没有卡片、没有原文，socket 也没发 `&1`。提示依次是：前四个「源站未开放跨域，房间里播不了」，第五个「直链已失效（404）」，第六个「直链已失效（410）」。后三个照常发出，开了跨域的两个能起播。

- Given 同一个房间，when `@` 下面这些链接：
  - 开了跨域的点播 m3u8 和直播 m3u8
  - 大 MP4
  - 无扩展名且拒 `HEAD` 的直链
  - 先 302 再给文件的无扩展名直链
  - 网易云、B 站链接各一个

  then 表现和改动前一样：都能起播，时长取整，直播标「直播」，大文件不全量拉取。

## Implementation Notes

- 2026-12-06 第 1 次真站实测（提交 `b92d60e0`，CI `47675005058` 全绿上线，Forestia 房）：AC1 ①–⑧ 与 AC2 全部回归通过（大 MP4 `10.48 MB` 探测仅拉 256 KiB；直播 m3u8 标「直播」且 `d: 21600`；拒 HEAD 与 302 无扩展名补 `#ext=.mp3` 并起播；网易云与 B 站正常起播）。唯一未起播的是 AC1 ⑨ 开了跨域的 `bbb.flv`：对照实测发现宿站收到 `d: 0` 会将 `shareMediaDuration` 置为 `"0"` 并立即结束播放，把同一条 `bbb.flv` 改为 `d: 30` 直发后 `flv.js` 立刻正常出画（`852×480`、`0.78s → 6.80s`、`174` 帧）。
- 2026-12-06 维护者决定（方案 A + 不支持格式直接拦截提示）：
  1. FLV 在现有直连 2xx GET 响应里顺手流式读取开头 ≤16 KiB 解析 AMF0 `onMetaData` 的 `duration`（不增网络请求、读到即取消流）：点播取整（保底 1s），无有效时长的合法 FLV（如 HTTP-FLV 直播流）按直播 `21600s`（`isLive: true`）；非 2xx（如 401/403/5xx）与代理 403/reject 照旧按 `d: 0` 发出。
  2. 宿站明确播不了的媒体格式（`.mpd` / `.wma` / `.ape` / `.amr` / `.dsf` / `.dff` / `.wmv` / `.avi` / `.rmvb` / `.rm` / `.mid` / `.midi` 及对应不支持 MIME）改为 `blocked: { reason: "unsupported", format }`，不再交还宿站公屏，直接给点播者提示「房间暂不支持播放该格式（XXX）」（不列 `.ts`，普通网页链接照旧交还宿站）。
- 2026-12-06 第 2 次真站复测（提交 `bb4113a7`，CI `47677790644` 全绿上线，全量单测 `102` 文件 / `1,929` 用例、构建全绿，Forestia 房）：**6/6 全过**。
  - `bbb.flv`（AC1 ⑨ 开了跨域的 FLV）：仅发 1 次直连 GET 解出 `d: 33`（卡片「33秒」），通过 `flv.js` 真实起播（`852×480`、`0.04s → 0.66s`、`20` 帧）。
  - 两条无跨域 FLV（显式 `.flv` 与无扩展名）：照旧拦下，提示「源站未开放跨域，房间里播不了」，0 卡片、0 `&1`、0 公屏原文。
  - `.mpd` / `.wma` / `.avi`：零网络请求直接拦下，提示「房间暂不支持播放该格式（MPD / WMA / AVI）」，0 卡片、0 `&1`、0 公屏原文。
  - 队列已 `cut all` 清空并退回大厅。

## Plan Change Log

### 2026-12-04 第 1 轮审查后重做（R1-1 bad_plan、R1-2 intent_gap）

- **触发**：
  - R1-1：FLV 检查通过后又跑 `<video>` 探测。两次请求共用 8 秒预算，开了跨域但首字节慢的 FLV 会超时发不出。
  - R1-2：续读、尾读打到跳转后的最终地址，拿到 404 / 410 也判失效。
  - 维护者 2026-12-04 选了「只认头读」和「按流程回滚重做」。第 1 轮的 8 个源文件改动已回滚，备份在会话临时目录里，不作为重做的依据。
- **改了哪些**：
  - 冻结块：Always 加了「只认头读」；矩阵第 5 行改成「容器头读」，并新增「续读、尾读失效」一行。
  - Code Map：补了 `<video>` 对 FLV 只会失败，以及续读、尾读请求的是 `head.finalUrl ?? url`；「现有用例会变」加了 `UrlExtractor.test.ts` L533。
  - Tasks：
    - `onGone` 只传给头读。
    - FLV 检查通过后直接按 `duration: 0` 发出，不跑 `probeVideoDuration`。
    - 测试补两类：续读、尾读打到最终地址；FLV 不调 `probeVideoDuration`。
  - AC1：「没开跨域的 FLV」拆成显式 `.flv` 和无扩展名两个（R1-3：原测试链接走不到显式分支）。
  - Design Notes、Verification 跟着改。
- **要避免的已知问题**：
  - FLV 多一次 `<video>` 请求、多等一轮首字节，慢网下超时。
  - 能播的链接因为续读、尾读读到跳转后一次性地址的 404 / 410，被误判失效。
- **KEEP**（第 1 轮实现中经过验证的做法，重做时保留；重做已完成，本清单是当时的交接记录）：
  - `fetchM3U8Text`：
    - 只有直连 reject、而且不是中止或超时，才记「直连被拦」。
    - 直连拿到了响应，但读正文失败、再经代理读到的，不算没开跨域。
    - 代理截断（`{ok:false}`）时也带回 `corsBlocked`。
  - `walkM3U8` 用一个随调用传下去的标记对象记录任一层被拦。`probeM3U8` 走完整个列表再把标记并进结果，`getM3U8Duration` 不受影响。
  - `probeFlvReachability`：
    - 直连 GET 不带 `Range`，拿到响应头就取消响应体，直连拿到任何 HTTP 状态都原样带回。
    - 只在直连 reject 时经代理查一次（`maxBytes=1` + `Range: bytes=0-0`）：代理 2xx 记 `corsBlocked`，其他状态带回状态码，reject 返回空结果。
    - 中止或超时一律返回 `timedOut`。
  - `UrlExtractor`：
    - 判定顺序固定为超时 → 失效 → 没开跨域。
    - 404 / 410 用一个 `isGoneStatus` 小函数判断。
  - `Analysis`：
    - 新分支放在超时分支后，提示后裸 `return`。
    - 两句文案由一个导出函数产出。
    - 容器失效用 `onGone` 记第一个状态，只对 `isAudioExtension || isVideoExtension` 的原链接判。
  - `InputPlatformAnalysis.test.ts` 的端到端测试台：
    - 假网络按直连和代理路由登记响应，没登记的请求要记下来并失败。
    - 假媒体元素。
    - `expectBlocked` / `expectSent` 辅助：一次断言提示原文、`window._alert`、`Socket.prototype.send`、`sendMessage` 和 `originalMethod`。
    - 矩阵每一行一组用例。

## Review Triage Log

### 第 1 轮（quick，2026-12-04）

判定：high 0 · medium 1 · low 2 · false 0 · maybe-false 0。去向：intent_gap 1、bad_plan 1、驳回 1。

| #    | 意见                                                                                                                                                       | 判定   | 去向       | 依据                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1-1 | FLV 轻读和 `<video>` 探测串行、共用 8 秒预算：开了跨域但首字节慢（单次约 4 秒以上）的 FLV，从「照常发出」变成「探测超时」                                  | medium | bad_plan   | 属实。`UrlExtractor.ts` L546–571、L667–688 先 `probeFlvReachability`，再用剩下的预算跑 `probeVideoDuration`，要等两次首字节。`probeMediaElement` 不设 `crossOrigin`，而浏览器的 `<video>` 不支持 FLV，只会 `onerror` → `duration: 0`。所以这次探测不改变结果，只多一次请求、多等一轮，正常网络下每个 FLV 也要多等一倍。这违反了冻结规则「能发出的那些情况……不变」。根因在 Tasks 写的「其余情况照旧走 `probeVideoDuration`」。 |
| R1-2 | 续读、尾读请求的是跳转后的最终地址（`head.finalUrl ?? url`）。一次性签名地址第二次读到 404 / 410 时，能播的链接会被判「已失效」                            | low    | intent_gap | 属实，但要求源站有少见的行为。`containerMetadata.ts` L2482、L2528、L2562、L2623 都用 `head.finalUrl ?? url`，并传了 `onGone`。续读和尾读只在头读拿到 2xx 之后才发，这时原链接已经证明能读。不过冻结矩阵第 5 行写明头读、续读、尾读都算，改这一条要维护者拍板。                                                                                                                                                                |
| R1-3 | plan 给的「没开跨域」测试链接是 `postman-echo.com/redirect-to?url=…`。`stripQueryAndHash` 去掉查询串后路径没有扩展名，所以真站测不到显式 `.flv` 的跨域分支 | low    | 驳回       | 属实，但只涉及 plan 的测试链接，不是代码缺陷：显式分支已有单测和端到端测试覆盖。真站 AC 补测 `https://github.com/mister-ben/videojs-flvjs/raw/gh-pages/bbb.flv`：它 302 到 raw.githubusercontent.com，那一跳的 `access-control-allow-origin` 是空值。                                                                                                                                                                         |

### 第 2 轮（quick，2026-12-06）

判定：high 0 · medium 0 · low 0 · false 0 · maybe-false 0。无发现。

（只读快速审查子代理核查全部 8 个改动文件、plan 规则与矩阵、配套矩阵文档及 `AGENTS.md`，未发现缺陷或未满足条件。）

## Design Notes

**为什么不带 `Range`**：FLV 直连检查和 `hls.js`、`flv.js` 的首个请求一样，都是不带自定义头的 GET。带上 `Range`，部分浏览器会先发预检；只对 GET 开了跨域的源会因此被误判成没开跨域。

**为什么 HLS 不提前返回**：`walkM3U8` 是共用的，`getM3U8Duration` 要靠代理拿到没开跨域的列表时长，所以拿到 `corsBlocked` 之后照旧把列表走完。这样还有一个好处：后面某一层读到 404 / 410 时，失效会自然优先于没开跨域。超时照旧优先：

```ts
if (meta.timedOut || aborted) return { isMedia: false, timedOut: true };
if (meta.httpStatus === 404 || meta.httpStatus === 410)
  // 显式：gone；无扩展名：照旧交还
  if (meta.corsBlocked) return { isMedia: false, blocked: { reason: "cors" } };
```

**为什么容器失效在 `Analysis` 判**：容器读取本来就在 `Analysis` 里，有没有扩展名也只有它知道。用 `onGone` 回调，不改 `probeContainerMetadata` 的返回类型；13.7 也会读它的返回值。

**为什么 FLV 检查通过后不跑 `<video>`**：浏览器的 `<video>` 不支持 FLV，探测只会失败，结果是 `duration: 0`。检查通过后再跑它，结果不变，却要多一次请求、多等一轮首字节。网慢时两轮加起来会超过 8 秒，开了跨域的 FLV 就会超时发不出（R1-1）。所以检查通过就直接按以前探测失败时的结果发出。只有一种文件会受影响：把 MP4 改名成 `.flv` 的文件会少一个时长，而宿站的 `flv.js` 本来就放不了这种文件。

**为什么失效只认头读**：续读、尾读只在头读拿到 2xx 之后才发，这时原链接已经证明能读。它们请求的是 `head.finalUrl ?? url`，可能是跳转后的一次性签名地址。这种地址第二次读到 404 / 410，并不说明用户给的链接失效了（R1-2）。

## Verification

**Commands:**

- `npx vitest run src/tools/parseMediaMetaData.test.ts src/tools/containerMetadata.test.ts src/tools/UrlExtractor.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts`：预期全绿。
- `npm test`：预期全绿。
- `npm run build`：预期成功。

**Manual checks (if no CLI):**

- 实现阶段只改工作区，不提交、不推送。审查之后由主会话推送（CI 部署插件），再在真站做上面两条 AC。代理不用重新部署。
- 测试链接（2026-12-03 已确认，显式 `.flv` 那条 2026-12-04 补充）：
  - 没开跨域的 m3u8 和无扩展名 FLV：`https://postman-echo.com/redirect-to?url=` 包住下面「开了跨域」的那两个链接。postman-echo 的 302 不带跨域头，所以算没开跨域。这个地址的路径没有扩展名，走的是无扩展名分支。
  - 没开跨域、路径以 `.flv` 结尾：`https://github.com/mister-ben/videojs-flvjs/raw/gh-pages/bbb.flv`。github.com 先 302 到 raw.githubusercontent.com，这一跳的 `access-control-allow-origin` 是空值。
  - `http://`：`http://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`。
  - 404：`https://postman-echo.com/status/404/x.mp3`。
  - 410 / 403：香港节点函数地址加任意 `.mp4` 路径，再加 `?url=https%3A%2F%2Fhttpbingo.org%2Fstatus%2F410`（或 `403`）。函数不看路径，原样回上游状态，并带跨域头。
  - 开了跨域：`https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8` 和 `https://mister-ben.github.io/videojs-flvjs/bbb.flv`。
- 起播以 `<video>` / `<audio>` 的 `currentTime` 在走、视频宽度大于 0 为准。宿站的 `shareMediaCurrentTime` 放不出来时也会走。每个链接前先发 `cut all`。
