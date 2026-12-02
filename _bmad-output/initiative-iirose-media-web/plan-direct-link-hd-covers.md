---
title: '直链三态默认封面提到 1024×1024'
type: feature
ticket: ''
created: '2026-12-02'
status: built
baseline_revision: '59e5a4c7e64efdaf84e3cb42ee4f79d306362cfa'
route: oneshot
route_source: auto
risk: low
review: quick
review_source: pinned
lenses_ran: ['quick']
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** 直链点播的三张默认封面（13.5 定稿「流光」）线上是 512×512 JPEG q90，维护者 2026-12-02 看点播时觉得分辨率不高；生成器原生画布是 1024×1024，导出时缩到了 512（`deferred-work.md` 最后一条未解决项）。

**Approach:** 用同一套生成器按原生 1024×1024 导出、不再缩小，JPEG 参数和定稿时一样，覆盖 `covers-v3/final/` 的三张定稿；测试账号经宿站传图接口重新上传（只上传，不发消息），把 `src/tools/directMediaCovers.ts` 的三个地址常量与注释、以及钉死地址的单测换成新地址。卡片颜色不变（同一幅画）。

**Success signal:** 三个新地址从 r.iirose.com 取回都是 200 `image/jpeg`、1024×1024，与 `covers-v3/final/silk-*.jpg` 逐字节一致，在 iirose.com 页面里能加载（`naturalWidth = 1024`）；点播报文里的封面是新地址；`npm test` 与 `npm run build` 通过。

</frozen-after-approval>

## Implementation Notes

走 oneshot：代码改动只有三个常量、一段注释和测试里的字面地址（远少于 100 行），主要工作是导出和上传素材。

调查结论（2026-12-02）：

- 原生 1024 重新渲染（`covers-v3/tools/render3.mjs`，只渲染 `silk`），用 Lanczos 缩到 512 后与仓库里的定稿 `covers-v3/png/silk-*.png` 逐像素一致（`compare -metric AE` 三张都是 0），确认是同一幅画。
- 复原出定稿 JPEG 的导出命令：`magick in.png -strip -interlace Plane -quality 90 -sampling-factor 4:2:0 out.jpg`，对 512 PNG 跑出来与 `final/` 逐字节一致。1024 沿用这条命令。
- 1024 的体积：视频约 114 KB、音频约 133 KB、直播约 93 KB（512 时是 24 / 25 / 18 KB），和网易云、B 站原图封面同一量级。
- 宿站 `Utils.uploadImg` 前端不压缩、不缩放，只检查 20 MB 上限，以 FormData 直接 POST；13.5 时取回的文件与上传的逐字节一致。
- 不做 2048：画法里有几项写的是绝对像素（丝线 `lineWidth 1.6`、`blur(16px)` / `blur(4px)`、颗粒 2px 一格），都是按 1024 调的，放大画布会让线变细、光晕变窄、颗粒变密，画面就和定稿不一样了，要重新调参再请维护者看图；封面在宿站的显示尺寸用 1024 已经够。
- 13.5 的计划 `tickets/epic-direct-link-playback/tickets/story-untitled-5-plan.md` 是当时的记录，里面的旧地址和 512 不改。

实现（2026-12-02）：

- 三张 1024 定稿覆盖 `covers-v3/final/silk-*.jpg`（113 587 / 132 754 / 92 838 字节），测试账号经 `Utils.uploadImg` 上传（只上传，没发消息）：视频 `https://r.iirose.com/i/26/12/3/3/4908-O6.jpg`、音频 `…/4909-NT.jpg`、直播 `…/4911-CG.jpg`。`curl` 取回都是 200 `image/jpeg`、1024×1024，与 `final/` 逐字节一致；同一会话在 `messages.html` 里 `new Image()` 加载三张，`naturalWidth` / `naturalHeight` 都是 1024。
- 改动：`src/tools/directMediaCovers.ts`（三个常量与注释里的尺寸）、`directMediaCovers.test.ts` 与 `InputPlatformAnalysis.test.ts`（字面地址和 `c: "s://…"`）、`covers-v3/tools/render3.mjs`（注释写明导出命令，以及 `png/` 只是 512 预览）、epic 的 `.memlog.md`（补一条事件）。`deferred-work.md` 的来源条目标了 resolved（该文件不入库）。
- 验证：两个相关测试文件 26 例通过；`npm test` 102 个文件 1746 例通过；`npm run build` 成功，bundle 里三个新地址各出现一次，旧地址没有了。
- 没有进房间实际点播：代码路径没变，只换了常量的值，报文字段由端到端单测覆盖。

## Plan Change Log

## Review Triage Log

第 1 轮（quick，2026-12-02）：high 0 / medium 0 / low 3 / false 1 / maybe-false 0。

- R1 low → defer：`direct-link-metadata-matrix.md:125`（§5.1）仍写「512×512 PNG/WebP」。属实；尺寸不符是本计划带来的，格式不符自 13.5 起就有。改规格要维护者同意，已记入 `deferred-work.md`。
- R2 low → patch：epic `.memlog.md` 第 56 行记的定稿文件已被 1024 版覆盖，又没有换地址的记录。属实（13.5 在这里记过定稿与 built 事件）；已追加一条 `(event)`。
- R3 low → patch：`render3.mjs` 注释删掉了「`png/` 为什么是 512」的说明，有人可能拿 512 预览当 `in.png` 再导出一遍 512。属实但少见，改注释就能修；已写明 `png/` 只是 512 预览、`in.png` 要重新渲染。
- R4 false：没建票（AGENTS.md「新特性先建票再做」）。那条针对的是在对话里直接做完新特性、事后补票、范围只能按提交主题推定；这里没有新能力，只把 13.5 已交付的三张图换成原生分辨率。来源是维护者认可的 `deferred-work.md` 条目，计划和 `baseline_revision` 在动手前写好。现在补票反而正是那条规则说的事后补票。

## Verification

**Commands:**
- `npx vitest run src/tools/directMediaCovers.test.ts src/input-behavior-module/InputPlatformAnalysis.test.ts` -- expected: 全部通过
- `npm test` -- expected: 全部通过
- `npm run build` -- expected: 成功
- `curl` 取回三个新地址 -- expected: 200、`image/jpeg`，与 `covers-v3/final/silk-*.jpg` `cmp` 一致，`identify` 为 1024×1024

**Manual checks (if no CLI):**
- 上传那次浏览器会话里，在 `messages.html` 里用 `new Image()` 加载三个 https 地址：都能加载，`naturalWidth` / `naturalHeight` 为 1024。
