# Epic 13 二轮全量审查发现（2026-12-07）

- **审查对象**：`epic-direct-link-playback` 全部 9 张票的行为规范、实现（`src/tools/*`、`src/input-behavior-module/`、`src/iirose_func/`、`cloud/cors-anywhere/app.js`）、约 1.2 万行新测试与配套文档；diff 基线 `3cc8777d^..ed2e77e6`（纯文本 23,247 行 / 156 个文件）。
- **方法**：五镜头并行（adversarial / edge-case-hunter / verification-gap / structure / prose-after-structure），全部结论逐条到 HEAD 复核；与矩阵已记录的维护者决策相触的条目标注「已记录决策」而非删除。
- **基线**：`npm test` 103 文件 / 1,966 用例全绿；`npm run build` 通过（`dist/bundle.js` 537.30 kB）；工作区干净。
- **总量**：57 条（对抗 12、边界 6、验证缺口 1、结构 12+5、行文 15+6）。

## 推荐处置（维护者 2026-12-07「按推荐的来」采纳的分组与顺序）

1. **先修**（线上风险真实存在）：代理三件套（默认字节上限 + 响应体总时限 + res error 监听）与 `buildCorsProxyUrl` 两臂单测 → 本 epic Entry 1。
2. **再拍板**（是决策不是 bug，决策时的理由有未覆盖场景）：FLV 非法内容发 `d:0`、双读不到照发、经代理 404 计失效、HEAD 降级状态码名单、直连无上限 → 本 epic Entry 2（HITL，推荐倾向见 epic Notes 的 Open question）。
3. **顺手修**（前端小补丁）：`#` 片段误伤、opus 尾缀不一致、油猴 timeout（含 `<a href>` 回退校验）→ 本 epic Entry 3。
4. **文档归位**：按 structure / prose 清单做纯编辑提交，与代码分开 → 本 epic Entry 4。

## 一、对抗镜头（12 条，全部 HEAD 复核属实）

1. **代理默认路径无字节上限** — `cloud/cors-anywhere/app.js:396-402`：GET 无 Range 且无 `maxBytes` 时 `byteLimit` 为 null，`chunks` 无限累积；网易云/B 站全部平台流量走此路径，函数 URL 公网无鉴权。大响应 OOM 共享 SCF 实例，全体用户平台请求失败。
2. **响应体阶段无总时限** — `app.js:573-577`：`settle()` 在响应头一到就清掉 20 秒总时限，之后只剩每跳 20 秒空闲超时；上游每 15 秒滴 1 字节即无限续命（上限只剩 SCF 函数自身超时）。慢滴流挂住实例，配合第 1 条构成低成本资源 DoS。
3. **`res`/`req` 无 error 监听** — `app.js:450-457`：客户端 8 秒 abort 后 `finish()` 仍写已断开连接；Node 未处理 error 事件可杀进程（SCF 适配层行为未实测，建议补验证）。
4. **M3U8 直连正文无上限读入页面内存** — `src/tools/parseMediaMetaData.ts:549-556`：直连 2xx 后 `await text()` 无封顶（仅代理路径有 1 MiB 截断）。**已记录决策**（矩阵 §4.4「直连不设字节上限」），但安全后果未被评估：8 秒内恶意 m3u8 可向宿站标签页灌数百 MB。
5. **GM 短链请求无 `timeout` 字段** — `src/tools/UrlExtractor.ts:833-856`：只注册 `ontimeout` 回调未设 `timeout`，连接僵死时 Promise 永不 settle，`Analysis` 永久挂起（输入已清空、无任何反馈）。Epic 13 之前引入，位于 epic 加固链路上。
6. **FLV 2xx-非 FLV 内容按 `d:0` 发出** — `UrlExtractor.ts:508-511`：`readFlvHeaderDuration` 对 not_flv 返回空 → `checkFlvPlayable` 落 `duration: 0` 照发；宿站对 FLV `d:0` 立即停播。`InputPlatformAnalysis.test.ts:2086` 把「按 d: 0 发出」钉成期望值，修复需连测试一起改。
7. **`meta.failed` 从未被消费** — `UrlExtractor.ts:593-601`：`probeM3U8` 的 `failed`（双读不到 / 内容非 m3u8）在两个 m3u8 分支都不检查，照发卡片+`&1`（`d:0` 必播不了）。**已记录决策**（矩阵 §4.2「双读不到照发」），原始理由（宿站可直连起播）对 hls.js 不成立。
8. **无后缀 MIME 推断 Opus 拿 `#ext=.mp3`** — `UrlExtractor.ts:431-441`：`opus/oga → #ext=.ogg` 只写在 `hasExplicitExt` 分支内；无后缀经 MIME 推断出 opus 时落到 `.mp3`，与既定规则自相矛盾。
9. **旧代理 `<a href>` 兼容回退无校验** — `UrlExtractor.ts:901-909`：未回 `X-Final-Url` 时把最终页面第一个 `<a href>` 原样返回（同函数 `X-Final-Url` 分支反而校验了）。当前部署低可达性、真实不一致。
10. **`window.iirosemedia.cors` 运行期可写** — `parseMediaMetaData.ts:375-380`：每次实时读取，页面任意脚本改一个字符串即可把全部出网流量（含 cookie 参数）改道攻击者代理。
11. **短链解析在 8 秒预算之外** — `src/input-behavior-module/InputPlatformAnalysis.ts:183-185,232`：`resolveShortUrl`（GM 无限 + 4s + 5s 串行）在 `probeDeadline` 之前，无总时限无中间反馈；`@` 短链最坏静默 17 秒以上。
12. **经代理 404 计入失效可误杀可播直链** — `InputPlatformAnalysis.ts:281-290`：`onGone` 不区分 transport；对机房 IP 404（geo-风控 CDN）的可播直链被误报「已失效」。**已记录决策**（矩阵 §4.2「直连或经代理都算」）。

## 二、边界镜头（6 条）

1. `UrlExtractor.ts:429` — URL 已含普通 `#` 片段时 `#ext=.xxx` 永不追加（`url.includes("#")` 直接返回）；宿站剥片段后 opus/oga/无后缀 HLS/FLV 全部误路由，视频黑框。
2. `UrlExtractor.ts:509` — FLV 探测两者皆无（2xx 非 FLV 体 / 代理失败）时 `?? 0` 发 `d:0`，宿站立即停播（与对抗 6 同源）。
3. `UrlExtractor.ts:81` — `HEAD_FALLBACK_STATUSES` 只含 403/404/405/501；429/401/402/406/409/5xx 拒 HEAD 时不降级。**已记录边界**（矩阵 §4.3 只列 4 状态码），HEAD 有毛病 GET 正常的服务器模式真实存在。
4. `parseMediaMetaData.ts:389` — 代理基址不含 `?` 时 `maxBytes` 静默丢弃；全部字节上限失效（与验证缺口 1 三重重合）。
5. **claim·high** — 「FLV 无有效时长落 6 小时直播，绝无 d:0」的叙事被 2xx-非 FLV 体证伪。
6. **claim·medium** — R4「拒绝 HEAD 的无后缀直链能降级探测」被 4 状态码集合收窄证伪。

## 三、验证缺口镜头（1 条）

1. **`buildCorsProxyUrl` 无 `?` 臂零测试覆盖** — `parseMediaMetaData.ts:382-390`：全仓 `*.test.ts` 对该函数零直接引用；间接断言（`parseMediaMetaData.test.ts:264,385-387`、`UrlExtractor.test.ts:279,551`、`containerMetadata.test.ts:1031,1562`）全用带 `?` 的 `SendFetch.cncors` 形态，为假的臂从未执行。消费点 5 处（m3u8 1 MB / FLV 1 B / 短链 64 KB / 容器 256 KiB / 无后缀 1 B）。双向回归无保护：换无 `?` 基址 → 上限静默失效；把分支「修」成无条件 `&maxBytes=` → 拼出无 query 却以 `&` 起头的畸形 URL。

## 四、结构镜头（12 主条 + 5 次条）

诊断：**规范、证据、状态、决策四类内容互串住处**；全部采纳净减约 700 字（~3%）。

| 标签     | 位置                                                  | 处置                                                                                              |
| -------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| MOVE     | matrix §5.3 第 5 节 Entry 7（L257-263）               | 升独立顶级章节，原处留指针：R7 规范性规格埋在 Spike 证据章节，story-10 把它当规范引用             |
| QUESTION | tickets/ 8 个工单文件名                               | 挂票号命名（如 `story-13.2-probe-plan.md`）+ Entry→文件导航图；「untitled」命名需逐个打开才能映射 |
| CONDENSE | epic Notes 决策日志                                   | 被取代决策折叠为墓碑行，保留最终生效版（L86/L87「取代上一条」要求读者脑内打补丁）                 |
| CUT      | matrix §5.2 摸底清单                                  | 压成一行指针（已全部回填 §5.3，两份并存制造对拍负担，−250 字）                                    |
| QUESTION | matrix §1「现状代码核查基线」                         | 改题「开工前缺陷基线（已全部修复）」：描述的是已删除代码，「现状」二字误导未来 agent              |
| CUT      | matrix §2.1/2.2「预期定位」列                         | 删列（摸底前脚手架与「状态」列首词大量重合，−60 字）                                              |
| CONDENSE | matrix §4.2 无跨域 HLS/FLV 条目                       | 拆「判定 / FLV 探测 / 提示与去重」三个子条（600 字单条混装五件事）                                |
| CONDENSE | epic Boundaries 首条                                  | 拆三组 bullet（450 字单段嵌套三层括号决策）                                                       |
| CONDENSE | epic R3/R4                                            | 需求本体与成功标准各拆列表（R4 单条打包 8 个场景，无法与 Done when 逐项对上）                     |
| MOVE     | 部署文档「只连公网」条目引用 matrix §4.3              | IP 范围清单（或摘要+权威来源标记）内联进部署文档；工单归档后不悬空                                |
| CONDENSE | story-10 Notes 五条 Decision                          | 留日期+一行结论，细节指回 epic Notes（同批决策三处全量展开，−80 字）                              |
| PRESERVE | AC 实测记录 / 环境引注 / AGENTS.md 大 bullet / 排期行 | 保留：不可再生验收证据、可复现锚点、模块地图、唯一构建顺序记录                                    |

次条（5）：§5.3.3 改造清单与部署文档双写；epic Description 路线 A 结论与 Notes 重复；story plan KEEP 清单历史定位；§5.3.5「已完成」与 frontmatter 重复；spec/plan 冻结块双写属模板固有（不建议处理）。

## 五、行文镜头（15 主条 + 6 次条 + 1 Consider）

- epic Description 200 字单句顿号链连举 8 缺陷 → 拆「现状+分号清单」；R4 首句 150 字压三件事 → 拆三短句；Boundaries 中段中心语与限定语隔 40 字括号 → 分号并列+决策独立句。
- matrix §4.2 判定细则 150 字三层嵌套 → 照 story-9 plan 冻结区清晰版对齐；「维护者 2026-12-03 决定」一段重复 4 次 → 留首处。
- 术语：story-9 标题「死链」全集唯一违例 → 统一「已失效」；代理组件 6 种叫法 → 首次全称+此后一律「代理」；跨域条件 4 种叫法 → 统一「源站未开放跨域」。
- 单位：matrix §3/§5.3.2「256 KB」两处 → 「KiB」（`bytes=0-262143` 证明二进制单位）。
- story-9 需求 3「这一句」指代不清 → 对齐 plan 冻结区；matrix 导语点名 6 项实载 8 项 → 对齐；story-10 同一预算 ms/s/秒三种写法 → 统一「3 秒」；弯引号 → 直角引号；R7 枚举无空格斜杠 → 带空格。
- §5.3.5 视频抽帧段一对括号装四条规则 → 拆句（结构 MOVE 时随迁必修）。
- 次条（6）：`≤10 KiB` 间距不一；R7 四括号连排；§5.3.5 阶梯句 200 字；「传输长度 ≤ 10 KiB」补「（10240 字符）」口径注；§4.1 顿号 vs §4.3 斜杠；story-cors「这三处」点名。Consider：Notes「上一条/上面那条」锚点随插入漂移 → 日期锚点。

## 完整发现 JSON（57 条）

```json
[
  {
    "lens": "adversarial",
    "location": "cloud/cors-anywhere/app.js:396-402",
    "trigger_condition": "GET 无 Range 且无 maxBytes 时 byteLimit 为 null，chunks 无上限累积，平台 API 流量全走此路径",
    "guard_snippet": "无上限请求给 DEFAULT_MAX_BYTES（如 4 MiB）或改流式 pipe 不全量缓冲",
    "potential_consequence": "大响应 OOM 共享 SCF 实例，全体插件用户平台请求失败"
  },
  {
    "lens": "adversarial",
    "location": "cloud/cors-anywhere/app.js:573-577",
    "trigger_condition": "settle() 在响应头一到就清掉 20 秒总时限，响应体阶段只剩每跳空闲超时",
    "guard_snippet": "settle() 不清 headersTimer，或为响应体另设总 deadline 到点 finish(true)",
    "potential_consequence": "慢滴流（1 字节/15s）把函数挂到 SCF 上限，低成本资源 DoS"
  },
  {
    "lens": "adversarial",
    "location": "cloud/cors-anywhere/app.js:450-457",
    "trigger_condition": "handleRequest 全程未给 res 挂 error 监听，客户端 abort 后 finish() 仍写已断开连接",
    "guard_snippet": "handler 开头补 res.on(\"error\",()=>{})，res close 时 retire(currentReq)",
    "potential_consequence": "写断开连接触发未处理 error 杀掉共享 SCF 实例（Node 经典模式；SCF 适配层行为未实测）"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/parseMediaMetaData.ts:549-556",
    "trigger_condition": "fetchM3U8Text 直连 2xx 后 await text() 无字节上限（矩阵已记录该决策，后果未评估）",
    "guard_snippet": "直连同样按 M3U8_PROXY_MAX_BYTES 封顶读或读前校验 content-length",
    "potential_consequence": "8 秒内恶意 m3u8 向宿站标签页灌数百 MB 字符串，页面拖向 OOM"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/UrlExtractor.ts:833-856",
    "trigger_condition": "GM_xmlhttpRequest 只注册 ontimeout 却未设 timeout 字段，僵死时 Promise 永不 settle（Epic 13 前引入，位于 epic 加固链路上）",
    "guard_snippet": "gmXhr({...,timeout:5000}) 并给 resolveShortUrl 整体 AbortSignal 兜底",
    "potential_consequence": "Analysis 永久挂起：输入已清空、不探测不放行不提示"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/UrlExtractor.ts:508-511",
    "trigger_condition": "FLV 直连 2xx 但解不出时长时落 duration:0 照发，宿站对 FLV d:0 立即停播（测试 InputPlatformAnalysis.test.ts:2086 钉成期望值）",
    "guard_snippet": "2xx 但无结论时按 LIVE_STREAM_DEFAULT_DURATION+isLive 兜底或新 blocked 原因拦下",
    "potential_consequence": "卡片+秒停；与『无有效时长落 6 小时直播』的自述不变量漂移"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/UrlExtractor.ts:593-601",
    "trigger_condition": "probeM3U8 的 failed 标志（双读不到/内容非 m3u8）从未被消费，照发卡片+&1（矩阵已记录该决策）",
    "guard_snippet": "m3u8 分支补 failed 检查（拦下或至少不发）",
    "potential_consequence": "必播不了的链接仍进房间歌单，发送前拦截矩阵漏掉『完全读不到』档"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/UrlExtractor.ts:431-441",
    "trigger_condition": "无后缀 MIME 推断 format=opus 时 opus→#ext=.ogg 映射只覆盖 hasExplicitExt 分支，落到 #ext=.mp3",
    "guard_snippet": "把 opus/oga→#ext=.ogg 提到 hasExplicitExt 判定之前",
    "potential_consequence": "与『.opus/.oga 必须补 #ext=.ogg』既定规则自相矛盾"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/UrlExtractor.ts:901-909",
    "trigger_condition": "旧代理 <a href> 兼容回退原样返回首链接，无 parseHttpUrl/协议校验（X-Final-Url 分支反而校验）",
    "guard_snippet": "const clean = parseHttpUrl(hrefMatch[1].replace(/&amp;/g,\"&\")); if(clean) return clean",
    "potential_consequence": "被劫持页面首链接进入探测并写进 &1 的 s/o 字段"
  },
  {
    "lens": "adversarial",
    "location": "src/tools/parseMediaMetaData.ts:375-380",
    "trigger_condition": "getEffectiveCorsProxy 每次实时读 window.iirosemedia.cors，页面任意脚本可写",
    "guard_snippet": "启动后固化进模块闭包或白名单校验两个 SCF 域",
    "potential_consequence": "改写一个字符串即把全部出网流量（含 cookie 参数）改道攻击者代理"
  },
  {
    "lens": "adversarial",
    "location": "src/input-behavior-module/InputPlatformAnalysis.ts:183-185,232",
    "trigger_condition": "resolveShortUrl（GM 无限+4s+5s 串行）在 probeDeadline 之前，8 秒预算不含短链解析，无总时限无反馈",
    "guard_snippet": "进 Analysis 即起总 deadline，resolveShortUrl 超时提示返回，探测拿剩余预算",
    "potential_consequence": "@ 短链最坏静默 17 秒以上；重复回车并发叠加探测"
  },
  {
    "lens": "adversarial",
    "location": "src/input-behavior-module/InputPlatformAnalysis.ts:281-290",
    "trigger_condition": "容器头读 onGone 不区分 transport：直连被 CORS 拦、代理按腾讯出口 IP 404 时也判失效（矩阵已记录『直连或经代理都算』）",
    "guard_snippet": "onGone 带 transport，仅 direct 确认的 404/410 允许 blocked，或探测时长可信时跳过拦截",
    "potential_consequence": "对机房 IP 404 的可播直链（IP 风控 CDN 常见）被误报已失效拒绝发送"
  },
  {
    "lens": "edge-case-hunter",
    "location": "src/tools/UrlExtractor.ts:429",
    "trigger_condition": "URL already contains plain # fragment; #ext=.xxx never appended",
    "guard_snippet": "if (/#ext=\\.[a-z0-9]+$/i.test(url)) return url; url = url.split(\"#\")[0];",
    "potential_consequence": "Host strips fragment; opus/oga/no-ext HLS/FLV misroute, video black frame"
  },
  {
    "lens": "edge-case-hunter",
    "location": "src/tools/UrlExtractor.ts:509",
    "trigger_condition": "FLV probe yields neither duration nor isLive (2xx non-FLV body, proxy failure)",
    "guard_snippet": "return { duration: reach.duration ?? LIVE_STREAM_DEFAULT_DURATION, isLive: reach.isLive ?? true };",
    "potential_consequence": "&1 sent with d:0; host stops FLV playback immediately"
  },
  {
    "lens": "edge-case-hunter",
    "location": "src/tools/UrlExtractor.ts:81",
    "trigger_condition": "HEAD rejected with 429/401/402/406/409/5xx; Range GET fallback not attempted（矩阵 §4.3 已记录 4 状态码边界）",
    "guard_snippet": "const HEAD_FALLBACK_STATUSES = new Set([401,402,403,404,405,406,409,429,500,501,502,503]);",
    "potential_consequence": "Playable extensionless media misjudged non-media; raw link spams chat"
  },
  {
    "lens": "edge-case-hunter",
    "location": "src/tools/parseMediaMetaData.ts:389",
    "trigger_condition": "Proxy base URL contains no '?'; maxBytes parameter silently dropped",
    "guard_snippet": "const sep = corsProxy.includes(\"?\") ? \"&\" : \"?\"; return `${base}${sep}maxBytes=${maxBytes}`;",
    "potential_consequence": "Proxy buffers entire response; 1 MB / 64 KB / 1-byte caps silently off"
  },
  {
    "lens": "edge-case-hunter",
    "kind": "claim",
    "confidence": "high",
    "location": "src/tools/UrlExtractor.ts:509",
    "trigger_condition": "Claim: FLV without valid duration falls back to 6-hour live, never d:0",
    "guard_snippet": "checkFlvPlayable: duration: reach.duration ?? 0 — 2xx non-FLV body yields &1 d:0",
    "potential_consequence": "Believing narrative, users expect live fallback; broadcast stops immediately instead"
  },
  {
    "lens": "edge-case-hunter",
    "kind": "claim",
    "confidence": "medium",
    "location": "src/tools/UrlExtractor.ts:646",
    "trigger_condition": "Claim R4: extensionless links rejecting HEAD degrade to Range GET probe",
    "guard_snippet": "degradation only for HEAD_FALLBACK_STATUSES {403,404,405,501}; 429/5xx skip it",
    "potential_consequence": "429/5xx-rejected HEAD links never probed; raw @ text posted to chat"
  },
  {
    "lens": "verification-gap",
    "gap_shape": "regression-gap",
    "location": "src/tools/parseMediaMetaData.ts:382-390",
    "trigger_condition": "buildCorsProxyUrl 无 '?' 臂（返回 base 丢 maxBytes）零测试覆盖，双向回归均无保护",
    "guard_snippet": "补直接单测：带 ?url= 基址追加 &maxBytes=；不含 ? 的基址行为（丢弃或改 ?maxBytes=）按维护者定稿钉住其一",
    "potential_consequence": "换无 ? 代理基址→全部字节上限静默失效；把分支修成无条件 &maxBytes=→拼出畸形 URL。消费点：parseMediaMetaData.ts:573/770、containerMetadata.ts:2316、UrlExtractor.ts:650/892",
    "consumer": "src/tools/parseMediaMetaData.ts:573; src/tools/parseMediaMetaData.ts:770; src/tools/containerMetadata.ts:2316; src/tools/UrlExtractor.ts:650; src/tools/UrlExtractor.ts:892",
    "evidence": "grep -rn buildCorsProxyUrl src --include='*.test.ts' → 0 命中；间接断言全部使用 SendFetch.cncors（以 ?url= 结尾）形态"
  },
  {
    "lens": "structure",
    "tag": "MOVE",
    "location": "direct-link-metadata-matrix.md §5.3 第 5 节（L257-263）",
    "trigger_condition": "Entry 7 规范性规格埋在 Spike 证据章节里，story-10 把它当配套规范引用",
    "guard_snippet": "升为独立顶级章节（§6 聊天卡片真预览图规格），§5.3.5 留一行指针",
    "potential_consequence": "追踪「需求→实现」时规则与证据混住，净字数 0 的最致命错位"
  },
  {
    "lens": "structure",
    "tag": "QUESTION",
    "location": "tickets/ 8 个工单文件名与形态",
    "trigger_condition": "story-untitled-plan.md 等无票号命名；2–5 只有 plan、7–9 双件不一致",
    "guard_snippet": "统一挂票号命名（story-13.2-probe-plan.md）+ 补 Entry→文件导航图",
    "potential_consequence": "读者必须逐个打开才能映射 Entry；无导航图"
  },
  {
    "lens": "structure",
    "tag": "CONDENSE",
    "location": "epic-direct-link-playback.md Notes（L72-88）",
    "trigger_condition": "被取代决策要求读者脑内打补丁（L86/L87「取代上一条」）",
    "guard_snippet": "折叠为墓碑行（「已由下条取代」），保留最终生效版",
    "potential_consequence": "现行规则需要拼装才可知（−150~250 字）"
  },
  {
    "lens": "structure",
    "tag": "CUT",
    "location": "matrix §5.2 摸底清单（L138-153）",
    "trigger_condition": "摸底已完成且结论全落 §5.3，两份并存制造对拍负担",
    "guard_snippet": "压成一行指针「清单已回填 §5.3」",
    "potential_consequence": "读者对拍计划 vs 结果（−250 字）"
  },
  {
    "lens": "structure",
    "tag": "QUESTION",
    "location": "matrix §1 现状代码核查基线（L7-19）",
    "trigger_condition": "描述的是已删除代码（阿里云 FC、旧拼接），「现状」二字误导",
    "guard_snippet": "改题「开工前缺陷基线（2026-11-25，已全部修复）」",
    "potential_consequence": "未来 agent 误当现行行为"
  },
  {
    "lens": "structure",
    "tag": "CUT",
    "location": "matrix §2.1/2.2「预期定位」列",
    "trigger_condition": "摸底前脚手架与「状态」列首词大量重合",
    "guard_snippet": "删列，演化信息并入状态列备注",
    "potential_consequence": "同义双列（−60 字）"
  },
  {
    "lens": "structure",
    "tag": "CONDENSE",
    "location": "matrix §4.2 无跨域 HLS/FLV 条目（L104，约 600 字）",
    "trigger_condition": "单条混装规则/判定/FLV 读法/优先级/去重五件事",
    "guard_snippet": "拆「判定 / FLV 探测 / 提示与去重」三个带标签子条目",
    "potential_consequence": "中文密度过高，与 story 同规则条目化写法可读性差距明显"
  },
  {
    "lens": "structure",
    "tag": "CONDENSE",
    "location": "epic Boundaries 首条（L58，约 450 字）",
    "trigger_condition": "非目标清单单段嵌套三层括号决策",
    "guard_snippet": "拆「产品边界 / 数据边界 / 维护者明确不动」三组 bullet",
    "potential_consequence": "高频查阅项可读性差"
  },
  {
    "lens": "structure",
    "tag": "CONDENSE",
    "location": "epic R3/R4（L32-33）",
    "trigger_condition": "R4 单条打包约 8 个场景，成功标准内联",
    "guard_snippet": "需求本体与成功标准各拆独立列表",
    "potential_consequence": "无法与 Done when 逐项对上"
  },
  {
    "lens": "structure",
    "tag": "MOVE",
    "location": "docs/deployment/tencent-cloud-functions.md 只连公网条目",
    "trigger_condition": "运维文档把权威 IP 范围指向 BMad 工单产物，工单归档后悬空",
    "guard_snippet": "范围清单（或摘要+权威来源标记）内联进部署文档",
    "potential_consequence": "部署文档规范来源失效"
  },
  {
    "lens": "structure",
    "tag": "CONDENSE",
    "location": "story-10-kib-webp-dataurl.md Notes（L85-89）",
    "trigger_condition": "同批 2026-12-03 决策在 epic/story/matrix 三处全量展开",
    "guard_snippet": "story 留日期+一行结论，细节指回 epic Notes",
    "potential_consequence": "三份全量拷贝无单一事实源（−80 字）"
  },
  {
    "lens": "structure",
    "tag": "PRESERVE",
    "location": "AC1/AC2 实测记录；§5.3 环境引注；AGENTS.md 大 bullet；epic Notes 排期行",
    "trigger_condition": "看似可砍实则各有唯一价值",
    "guard_snippet": "保留",
    "potential_consequence": "砍掉会损失不可再生验收证据/可复现锚点/模块地图/构建顺序记录"
  },
  {
    "lens": "structure",
    "tag": "CUT",
    "location": "次要 5 条：§5.3.3 与部署文档双写 / epic Description 路线 A 与 Notes 重复 / story plan KEEP 清单历史定位 / §5.3.5 已完成与 frontmatter 重复 / spec-plan 冻结块双写",
    "trigger_condition": "各类轻度冗余",
    "guard_snippet": "按同标签处置（末条为模板固有，不建议处理）",
    "potential_consequence": "轻度重复阅读负担"
  },
  {
    "lens": "prose",
    "location": "epic Description 首句",
    "trigger_condition": "约 200 字单句顿号链连举 8 项缺陷",
    "guard_snippet": "拆「现状+缺陷清单」两句，清单改分号并列",
    "potential_consequence": "读者数不清缺陷边界"
  },
  {
    "lens": "prose",
    "location": "epic R4 首句",
    "trigger_condition": "150+ 字单句压三件事",
    "guard_snippet": "拆三短句，冒号仍领起判定规则",
    "potential_consequence": "可读性差"
  },
  {
    "lens": "prose",
    "location": "epic Boundaries 首条中段",
    "trigger_condition": "中心语与限定语隔 40 字括号、相邻双括号叠放",
    "guard_snippet": "顿号链改分号并列，决策拆独立句",
    "potential_consequence": "解析负担重"
  },
  {
    "lens": "prose",
    "location": "matrix §4.2 判定细则句",
    "trigger_condition": "150 字三层嵌套；story-9 plan 冻结区已有清晰版",
    "guard_snippet": "照 story plan 冻结区写法对齐拆分",
    "potential_consequence": "判定规则难读"
  },
  {
    "lens": "prose",
    "location": "matrix §4.2 两条 bullet 内",
    "trigger_condition": "「维护者 2026-12-03 决定」一段重复 4 次",
    "guard_snippet": "只保留 bullet 首处，其余删",
    "potential_consequence": "重复限定语"
  },
  {
    "lens": "prose",
    "location": "story-hls-flv-404-410.md 标题",
    "trigger_condition": "「死链」全套仅标题使用；正文/矩阵/提示文案均「失效」",
    "guard_snippet": "统一「已失效（404 / 410）」与用户可见文案同词",
    "potential_consequence": "术语漂移"
  },
  {
    "lens": "prose",
    "location": "epic+matrix+story 代理组件称呼",
    "trigger_condition": "同一组件 6 种叫法散在 4 份文档",
    "guard_snippet": "首次全称「Cors-Anywhere 转发函数（腾讯 SCF 双节点，下称代理）」，此后一律「代理」",
    "potential_consequence": "跨文档指代混乱"
  },
  {
    "lens": "prose",
    "location": "matrix 跨域条件称呼",
    "trigger_condition": "一份文档内 4 种叫法指同一判定条件",
    "guard_snippet": "规范性陈述统一「源站未开放跨域」",
    "potential_consequence": "规范文档内部不一致"
  },
  {
    "lens": "prose",
    "location": "matrix §3 / §5.3.2",
    "trigger_condition": "「256 KB」两处，全集其余处均 KiB（bytes=0-262143 证明二进制单位）",
    "guard_snippet": "改「KiB」",
    "potential_consequence": "读者怀疑是 256,000 字节"
  },
  {
    "lens": "prose",
    "location": "story-hls-flv-404-410.md 需求 3",
    "trigger_condition": "「这一句」紧跟两条提示后指代不清",
    "guard_snippet": "对齐 plan 冻结区「只提示失效这一句，不提示跨域」",
    "potential_consequence": "验收语义歧义"
  },
  {
    "lens": "prose",
    "location": "matrix §5.3.5 视频抽帧段",
    "trigger_condition": "一对括号装四条规则、「前五种」需现场数数",
    "guard_snippet": "拆句；MOVE 时随迁必修",
    "potential_consequence": "规格难读"
  },
  {
    "lens": "prose",
    "location": "matrix 导语",
    "trigger_condition": "点名 6 项，正文实载 §4.3/§5.3.5 两大块",
    "guard_snippet": "导语与正文对齐",
    "potential_consequence": "标题与正文承诺不符"
  },
  {
    "lens": "prose",
    "location": "story-10-kib-webp-dataurl-plan.md 时间单位",
    "trigger_condition": "同一预算 ms/s/秒三种写法",
    "guard_snippet": "统一「3 秒」，数字仅留 min(3000,…) 内",
    "potential_consequence": "口径漂移"
  },
  {
    "lens": "prose",
    "location": "story-10-kib-webp-dataurl-plan.md Review Triage Log",
    "trigger_condition": "弯引号 “”（全集唯一违例）",
    "guard_snippet": "改直角引号「」",
    "potential_consequence": "中英标点混排"
  },
  {
    "lens": "prose",
    "location": "epic R7 与 Done when 枚举",
    "trigger_condition": "无空格斜杠，同文档其余处带空格",
    "guard_snippet": "统一带空格斜杠",
    "potential_consequence": "枚举格式不一致"
  },
  {
    "lens": "prose",
    "location": "次要 6 条 + 1 Consider",
    "trigger_condition": "≤10 KiB 间距 / R7 四括号连排 / §5.3.5 阶梯 200 字句 / 字符口径注 / 顿号 vs 斜杠 / 「这三处」点名 / Notes 序数锚点漂移",
    "guard_snippet": "按各自最小修改处理；Consider：Notes 改日期锚点",
    "potential_consequence": "轻度不一致；「上一条」锚点随插入漂移"
  }
]
```
