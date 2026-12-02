---
title: '史诗 13 审查缺陷修复：正则回溯、影视 m3u8 时长回归、直链时长与文本上限'
type: 'bugfix'
ticket: ''
created: '2026-12-02'
status: 'built'
baseline_revision: 'd507408408d10156f7827dc33f8e322a4576e42f'
route: 'full'
route_source: 'auto'
risk: 'medium'
review: 'quick'
review_source: 'pinned'
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 史诗 13 审查里有三处缺陷，已在 HEAD 上复现。
1. `directMediaMetadata.ts` 有 4 个正则会指数级回溯：M3U8 属性的引号串、Content-Disposition 的引号串、占位名正则、音轨后缀剥离正则。实测每多一对反斜杠（或多一段 `_b1`、` 5.1`），耗时约翻一倍；一条特制的 m3u8 或响应头就能卡死 `messages.html`。
2. 13.2 把 `getM3U8Duration` 改成复用 `probeM3U8`。缺 `#EXT-X-ENDLIST` 的列表原来累加 `#EXTINF`，现在返回 21600。影视平台逐集取时长用的就是它，漏写 ENDLIST 的剧集会按 6 小时点播。
3. 直链出口的时长、码率、标题、歌手都没有上限，标题和歌手也不过滤控制符。损坏或恶意的文件能把 `&1` 的 `d` 写成天文数字、让卡片刷屏，或用 RLO 反转文字。

**Approach:**
- 删掉正则里互相重叠的分支，并且不拿超长的 M3U8 标题候选去跑正则。
- `getM3U8Duration` 恢复「累加 `#EXTINF`」的旧语义；直播判定只留给直链 `@` 点播。
- 直链出口：时长和码率超出合理范围时作废；标题和歌手去掉控制符，再按字符数截断。

**成功信号:** 新增的反向单测在旧代码上红（回溯用例在旧代码上要跑 1–4 秒），修复后绿；`npm test` 与 `npm run build` 通过。

## Boundaries & Constraints

**Always:**
- 正常输入的解析结果不变：现有测试的期望值一条不改。
- 不可信的时长按「未知」处理，发 `d: 0`，与显式扩展名探测失败时一致；不截到上限。
- 直链 `@` 点播的直播判定不变（缺 ENDLIST → `isLive`，时长 21600）。
- 用户可见文案端到端断言：截断后的标题要从 m3u8 正文一路测到卡片 `m` 和 `&1` 的 `n`。

**Never:**
- 不改以下几项，它们要等维护者决定，或者归 13.6：m3u8 直连读取的字节上限、代理跟随跳转、CORS 判定、404/410 处理、GBK 标签。
- 不碰 13.7 的预览图与封面逻辑，不做 13.6 的清理重构。
- 不改网易云、B 站、电台的标题与时长处理。影视平台只恢复 `getM3U8Duration` 的语义。

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| 引号串回溯 | `#EXT-X-MEDIA` 的 `NAME="` 后面跟 24 对 `\a`，不闭合；Content-Disposition 的 `filename="` 照样构造 | 100 ms 内返回，按未闭合处理（与现在一样，退回不带引号的分支） | — |
| 占位名、音轨后缀回溯 | `#EXTINF` 标题为 `seg` + 24 个 `_b1` + `!`；`TYPE=AUDIO` 的 `NAME` 为 `x` + 22 个 ` 5.1` + ` z` | 100 ms 内判定完 | — |
| 超长标题候选 | `NAME` 或 `#EXTINF` 标题规整后超过 200 字符 | 不当标题，跳过 | — |
| 影视缺 ENDLIST | `getM3U8Duration` 读到无 ENDLIST、`#EXTINF` 合计 12.4 秒的列表 | 返回 12；同一列表经 `probeM3U8` 仍是 `isLive`、21600 | 读取失败仍返回 0 |
| 时长离谱 | 探测时长或容器时长不是有限数、≤ 0 或 > 86400 | 这一来源作废：探测时长作废时改用合法的容器时长，两个都不合法就发 `d: 0`，卡片不写时长 | — |
| 码率离谱 | 容器码率 > 9999 kbps | 回落默认值 320 | — |
| 控制符 | 标题或歌手含 C0/C1 控制符、零宽空格（U+200B）、U+2060–2064、双向控制符（U+061C、U+200E/F、U+202A–202E、U+2066–2069）、BOM | 去掉这些字符；去掉后为空的用户标题、容器标题、容器歌手视为缺失，改用下一个来源 | 保留 ZWJ 与 ZWNJ |
| 超长文本 | 标题或歌手超过 100 个字符（按码点计） | 保留前 99 个字符，再加「…」 | — |

</frozen-after-approval>

## Code Map

- `src/tools/directMediaMetadata.ts`
  - `:120` `PLACEHOLDER_PREFIX_REGEX`：两处分组都删掉 `b\d+|w\d+`（已被 `[a-z]\d+` 覆盖）。
  - `:647` `isGenericTrackOrLanguageName` 的后缀正则：删掉 `5\.1|2\.0`（已被 `\d+(?:\.\d+)?` 覆盖）。同一函数里的括号剥离和 `\d+$` 是平方级，靠「超长候选跳过」兜住，函数本身不改。
  - `:690` `parseM3U8Attributes`、`:828` Content-Disposition 参数正则：`[^"]` 改成 `[^"\\]`。
  - `:741` `extractTitleFromM3U8`：`NAME` 和 `#EXTINF` 两个候选规整后超过 200 字符就 `continue`。这是 `isGenericTrackOrLanguageName` 的唯一调用点。
  - `:983` `resolveBitRate`：码率 > 9999 时回落默认值。
  - `:1001` `resolveDirectMediaMetadata`：`userTitle`、`containerTitle`、`containerArtist` 改用新的清洗函数（先去控制符，再 `normalizeWhitespace`）；返回前对 `title`、`singer` 再清洗一次并截断。
- `src/tools/parseMediaMetaData.ts:262-276` `getM3U8Duration`：`isLive` 时改用 `sumExtInfDuration(result.m3u8Text)`（`:63`，复用）取整，合计为 0 时返回 0；改注释。
- `src/input-behavior-module/InputPlatformAnalysis.ts:68-81` `buildDirectMediaData`：用同一个谓词（有限、> 0、≤ 86400）依次检查探测时长和容器时长。
- `src/platforms/AllVideosPlatform.ts:160`：不改，仍调用 `getM3U8Duration`。
- 测试可复用的部分：`InputPlatformAnalysis.test.ts:364` 起的端到端区块（fetch 桩、`Socket.prototype.send` 监听、`Announce.sendMediaCard` 转发）；`parseMediaMetaData.test.ts:64` 的 fetch 桩写法。

## Tasks & Acceptance

**Execution:**
- [x] `src/tools/directMediaMetadata.ts` -- 改 4 个正则；跳过超长候选；码率上限；新增清洗、截断函数并用在标题和歌手上 -- 消除回溯，挡住第三方文本
- [x] `src/tools/parseMediaMetaData.ts` -- `getM3U8Duration` 恢复累加，`MAX_DIRECT_MEDIA_DURATION = 86400` 与 `LIVE_STREAM_DEFAULT_DURATION` 放在一起导出 -- 修影视回归
- [x] `src/input-behavior-module/InputPlatformAnalysis.ts` -- 时长谓词 -- 作废不可信时长
- [x] `src/tools/directMediaMetadata.test.ts` -- 4 个回溯用例（计时，阈值 100 ms）；超长候选（100 行 4000 字符的 `NAME="x((((…"`，断言结果为 `undefined` 且 100 ms 内返回）；码率；清洗与截断（只含零宽字符的容器标题落到下一来源；RLO 被去掉；ZWJ 表情原样保留；150 字截成 99 字加「…」；歌手同样处理） -- 每条防线都有删改即红的测试
- [x] `src/tools/parseMediaMetaData.test.ts` -- 无 ENDLIST 列表：`getM3U8Duration` 得 12，`probeM3U8` 仍得 21600 -- 钉住两种语义
- [x] `src/input-behavior-module/InputPlatformAnalysis.test.ts` -- `buildDirectMediaData` 的 1e300、Infinity、回落到容器时长三种情况；端到端两例：150 字带 RLO 的 `#EXTINF` 标题，卡片 `m` 和 `&1` 的 `n` 是去掉 RLO 后截断的结果；`#EXTINF:1e300` 的 VOD，`d: 0`，卡片没有时长段 -- 文案端到端断言

**Acceptance Criteria:**
- Given 修复后的代码，when 把四个正则逐个改回原样，then 对应的回溯用例变红。
- Given 影视剧集的播放列表缺 ENDLIST，when 点播这一集，then `&1` 的 `d` 是 `#EXTINF` 的合计，不是 21600。
- Given 正常的直链与影视点播，when 跑全部测试，then 现有用例的期望值不变且全部通过。

## Implementation Notes

- **`src/tools/directMediaMetadata.ts`**：占位名正则两处分组删掉 `b\d+|w\d+`；音轨后缀正则删掉 `5\.1|2\.0`；`parseM3U8Attributes` 与 Content-Disposition 参数正则的引号串 `[^"]` 改成 `[^"\\]`。`extractTitleFromM3U8` 的 `NAME`、`#EXTINF` 候选规整后超过 200 字符就 `continue`（放在其余判定之前，`isSegmentPathLike` 也不再见到超长串）。`resolveBitRate` 取整后超过 9999 回落 320。新增 `sanitizeDisplayText`（先删 C0、DEL、C1、U+200B、U+2060–2064、U+061C、U+200E/F、U+202A–202E、U+2066–2069、U+FEFF，再 `normalizeWhitespace`），用户标题、容器标题、容器歌手改用它，清洗后为空即落到下一来源；出口 `toDisplayText` 对 `title`、`singer` 再清洗一次，按码点截成前 99 个字符加「…」。源码里这些字符一律写成 `\u` 转义，不放字面的不可见字符。
- **`src/tools/parseMediaMetaData.ts`**：导出 `MAX_DIRECT_MEDIA_DURATION = 86400`；`getM3U8Duration` 遇 `isLive` 改为 `sumExtInfDuration(m3u8Text)` 取整（与 VOD 分支同一公式），合计为 0 返回 0；`probeM3U8` 与直链 `@` 的直播判定不变。
- **`src/input-behavior-module/InputPlatformAnalysis.ts`**：`isTrustedDirectMediaDuration`（有限、> 0、≤ 86400）依次检查探测时长与容器时长，都不可信发 `d: 0`。
- **测试**：`directMediaMetadata.test.ts` 新增 13 例（码率、4 个回溯、超长候选两例、清洗截断 6 例），`parseMediaMetaData.test.ts` 2 例，`InputPlatformAnalysis.test.ts` 3 例（时长谓词、RLO 长标题端到端、`#EXTINF:1e300` 端到端），`AllVideosPlatform.test.ts` 1 例（见 Plan Change Log）。
- **验证结果**：
  - 四个测试文件 75 例全过；`npm test` 102 个文件 / 1744 例全过；`npm run build` 通过（`dist/bundle.js` 524.86 kB）。
  - 旧代码上红：把 HEAD 的源码配上新测试单独跑，新增 19 例里 17 例失败；另 2 例（制表换行折成空格、保留 ZWJ/ZWNJ）钉的是改动前就有的行为，旧代码上本来就过。旧代码上 4 个回溯用例耗时 180–336 ms，100 行 4000 字符用例 1.4 s；新代码分别是 0 ms 和 5 ms。
  - 四个正则逐个改回原样各跑一次 `directMediaMetadata.test.ts`：每次恰好对应的那 1 个回溯用例失败，恢复后全过。另把其余 19 处新防线（两处超长跳过、码点计数、码点截断、码率上限、三个来源层清洗、两个出口清洗、去字符集合的几段、空白控制符、ZWJ、`getM3U8Duration` 两处、时长上限、容器回落）逐个删改，各自都有用例变红。上述改动都在临时副本里做，没动工作区。
  - 新增与改动的行已按 prettier 默认配置排版；`parseMediaMetaData.ts`、`parseMediaMetaData.test.ts`、`InputPlatformAnalysis.test.ts` 在 HEAD 上本来就有 prettier 差异，没有顺手重排。
- **剩余风险**：
  - 本机旧代码的回溯耗时比 Intent 里写的 1–4 秒短（约 0.2–0.3 秒），仍是阈值 100 ms 的 2–3 倍；机器再快几倍，「旧代码上红」的余量会变小，新代码上的通过不受影响。
  - 引号串改成 `[^"\\]` 后，以反斜杠结尾的引号值（如 `NAME="abc\"`）不再被当成闭合的引号串，退回不带引号的分支，标题会带上引号。旧代码靠回溯把它读成 `abc\`。按 RFC 6266 这是未闭合的 quoted-string；HLS 的引号串不转义，严格说 `abc\` 才对，但现实里极少见。
  - `parseM3U8Attributes` 的键名部分 `([A-Z0-9-]+)\s*=` 是平方级：`#EXT-X-MEDIA:` 后跟一长串不含 `=` 的大写字母，1 万字符约 80 ms、4 万字符约 1.3 s、16 万字符约 20 s。不在本计划的四个正则和超长候选之内，已记入 `deferred-work.md`。
  - 没有做真站验证（本计划的验证只要求测试与构建）。
- **审查修复（第 1 轮 quick，见 Review Triage Log 的 R1、R2、R4–R7）**：
  - `parseM3U8Attributes` 的键名限 64 个字符（`{1,64}`），上面「剩余风险」第 3 条已解决，`deferred-work.md` 里对应条目标了 `resolved:`。新增计时用例用 3 万个 `A`：修复前的正则约 0.7 s，修复后约 10 ms。实现者原先写的是 6 万，修复后要 22 ms，离 100 ms 的阈值只有 4 倍余量，所以改小。
  - 四个回溯用例各加一档大规模（24/27、24/27、24/27、22/25），旧代码上大档约 1.4–2.5 s。「剩余风险」第 1 条已解决。
  - `isMeaningfulAutoTitle` 改用 `sanitizeDisplayText`；容器端到端用例补上第 6 步（歌手带 RLO、共 150 字）和第 7 步（`esds` 码率 0xFFFFFFFF 显示 320）；配套矩阵第 88、110 行改成与代码一致，另记 200 字符跳过与清洗截断；改了三处过时注释。
  - 「剩余风险」第 2 条（引号值以反斜杠结尾）维持原样，判定见 R9。
  - 复验：四个测试文件 77 例全过；`npm test` 102 个文件 / 1746 例全过；`npm run build` 通过。在临时副本里逐个撤掉六处防线（四个正则、键名上限、自动来源清洗），每次恰好对应的 1 个用例失败，恢复后 39 例全过。

## Plan Change Log

- 2026-12-02：为验收第 2 条（影视剧集缺 ENDLIST 时 `&1` 的 `d` 是 `#EXTINF` 合计）在 `src/platforms/AllVideosPlatform.test.ts` 加 1 例端到端：真实 `getM3U8Duration` → 真实 `sendVideoMedia` / `Media`，断言 `&1` 的 `d` 为 12、卡片以 `>>1080>>12秒` 结尾。为此把该文件的 `Socket` 模拟从箭头函数改成普通函数：vitest 5 下箭头函数不能 `new`，原有用例都把 `sendVideoMedia` 换掉了，从没构造过它。现有期望值未改。
- 2026-12-02（口径）：I/O 矩阵的「C0 控制符」里，制表、换行这类空白控制符（U+0009–000D）仍由 `normalizeWhitespace` 折成一个空格，与改动前一致（有单测钉住）；其余 C0、DEL（U+007F）、C1 删除。
- 2026-12-02（口径）：「规整后超过 200 字符」与截断一样按码点计。码率上限按取整后的值比较，9999.5 取整成 10000 也回落 320，避免撞上 `Media.parseBitrate` 的特殊值。

## Review Triage Log

第 1 轮（quick），共 8 条，另有 1 条是实现者自报的。判定：high 1、medium 3、low 3、false 1、maybe-false 0。

| # | 发现 | 判定 | 去向 | 依据 |
|---|------|------|------|------|
| R1 | `parseM3U8Attributes` 键名 `([A-Z0-9-]+)\s*=` 平方级，在 200 字符跳过之前就对整行运行，特制 m3u8 仍能卡死页面 | high | patch | 本机实测当前正则：6 万个 `A` 2.8 s、2 万个 324 ms；改成 `{1,64}` 后 21 ms，正常属性行解析结果逐条相同。Intent 1 的目标就是「特制 m3u8 不卡死页面」，修法只改一个量词，不加公共接口 |
| R2 | 四个回溯用例在旧代码上只慢 2–3 倍（180–336 ms，阈值 100 ms），机器快一些就测不出回退 | medium | patch | 实现者自己量的数字；Intent 的成功信号要求旧代码跑 1–4 秒。保留矩阵里的规模，再各加一个大 3 档的规模（旧代码约慢 8 倍） |
| R3 | `getM3U8Duration` 直播分支累加 `m3u8Text`，里面含 Master 层文本 | low | reject | 属实，但只有 Master 带 `#EXTINF` 这种不合规列表才会碰到；要修得给探测结果加字段 |
| R4 | 自动来源（M3U8、响应头、query、路径）的标题过滤看的是未清洗文本，`%E2%80%8Bindex` 能绕过占位名过滤，出口清洗后显示成 `index` | low | patch | 按 `isMeaningfulAutoTitle` 的流程逐步走过一遍，属实。改动前显示效果相同，所以不是新回归；修法只把一行的 `normalizeWhitespace` 换成本次新增的 `sanitizeDisplayText`，让自动来源和用户、容器两个来源一致 |
| R5 | 歌手的清洗截断、码率上限改了卡片 `m` 与 `&1` 的内容，却没有端到端测试 | medium | patch | 属实，违反 AGENTS.md「用户可见文案必须端到端断言」。只补测试 |
| R6 | 配套矩阵 `direct-link-metadata-matrix.md` 第 88 行（码率）和第 110 行（时长）与代码不一致；新加的上限都没记 | medium | patch | 两行确实与代码不符。不及时改，以后的复盘会把代码判成偏离规格（AGENTS.md 的 defer 条款就是为这种情况写的） |
| R7 | `DirectMediaContainerTags` 的 `bitRate`、`duration` 注释（`directMediaMetadata.ts:36`、`:38`）和 `InputPlatformAnalysis.test.ts:250` 的注释与新规则不符 | low | patch | 属实，改注释即可 |
| R8 | `parseMediaMetaData.test.ts` 新增的三处 `vi.stubGlobal` 没按 prettier 排版 | false | reject | 用项目里的 prettier 跑了一遍，这三处的输出与文件相同 |
| R9（实现者自报） | 引号串以反斜杠结尾（`NAME="abc\"`）时改走不带引号的分支，标题会带上引号 | low | reject | 属实，但只有病态输入才会碰到：HLS 的 NAME 以反斜杠结尾，或 Content-Disposition 引号不闭合。修法要多加一个正则分支 |

## Design Notes

- 时长上限取 24 小时：真实点播极少超过；直播自有 6 小时策略，不受影响。
- 码率上限取 9999 kbps：网上能见到的 PCM 最高约 9216 kbps（24 位、192 kHz、立体声）。10000、20000、30000 是 `Media.parseBitrate` 特殊映射的值，不能让容器码率撞上。
- 截断按码点计（`Array.from`），不用 `Intl.Segmenter`：旧版 Firefox 没有它；最后一个字形被截开只影响装饰性显示。
- 清洗写在 `resolveDirectMediaMetadata` 里，不写在 `buildDirectMediaData`：只有在来源层清洗，才能让「去掉控制符后为空」的标题落到下一个来源。它只有 `buildDirectMediaData` 一个调用方，所以仍是单一出口。

## Verification

**Commands:**
- `npx vitest run src/tools/directMediaMetadata.test.ts src/tools/parseMediaMetaData.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts src/platforms/AllVideosPlatform.test.ts` -- expected: 全部通过
- `npm test` -- expected: 全部通过
- `npm run build` -- expected: 成功
- 把四个正则逐个临时改回原样，各跑一次 `npx vitest run src/tools/directMediaMetadata.test.ts` -- expected: 每次都有对应的回溯用例失败；跑完恢复
