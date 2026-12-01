---
id: 1
type: spike
title: "红果短剧接口与播放直链可行性摸底（Web + APP）"
parent: epic-hongguo-drama
covers: [R6]
after: []
refined: false
hitl: true
risk: high
---

# 红果短剧接口与播放直链可行性摸底（Web + APP）

## Description

红果短剧没有公开文档，搜索、剧集详情与播放直链的接口、签名、登录态与会员判定都未知，宿站能否直接起播也未验证。这个 spike 用 Web（H5 / 小程序）与 APP 双端抓包把这些问题一次性答完，结论写入配套文档 `hongguo-api-probe.md`，14.2、14.3、14.4 都等它。

## Approach

时间盒：1 个工作日上限，先 Web 后 APP；Web 侧答不完的问题才进 APP 侧。

1. **确认入口与账号**：记录 APP 包名与版本、可用的 Web 入口（H5 站点 / 小程序 / 分享页）、维护者提供的测试账号及其会员状态（会员 / 非会员各一）。
2. **Web 侧抓包**：本机 Linux 用 Playwright Chromium + mitmproxy 打开 H5 入口，依次操作「搜索 → 剧集详情 → 选集 → 播放 → 登录」，记录每个请求的方法、URL、必要头（UA / Referer / Cookie / 设备参数）、请求体、响应字段与分页参数。
3. **APP 侧抓包**：手机与代理同网，装 mitmproxy 证书；遇证书固定时用 frida / objection 解 pin 或 hook OkHttp，抓同一组操作。把签名参数的来源（时间戳、设备指纹、盐值、加密方式）记到能复现的程度，附一段可执行的最小复现脚本。
4. **直链边界验证**：把取到的播放地址分别用干净浏览器、`curl`（带/不带 Cookie、Referer、UA、换 IP）请求，记录格式（HLS / MP4）、有效期、绑定项、是否加密（`EXT-X-KEY`）、码率档，以及宿站现有 `@` 直链点播流程能否直接起播。
5. **会员判定**：用会员与非会员账号分别请求同一付费集的详情与播放地址，记录返回差异（能否拿到直链、错误码、权益字段）。
6. **落盘**：写 `hongguo-api-probe.md`（接口表、字段映射、签名复现、直链边界、会员判定、风险），epic Notes 记一条 Decision 说明采纳的结论与后续范围。

## Acceptance Criteria

1. **接口表完整，能照着写出客户端**
   Verify: `hongguo-api-probe.md` 中搜索、剧集详情、分集列表、播放地址、登录五个接口各有方法、URL、必要头、关键字段与分页/签名要求。
2. **签名算法可复现**
   Verify: 文档给出签名输入与算法步骤，附最小复现脚本；无法复现时写明卡点与替代方案（如复用 App 内 WebView）。
3. **直链边界明确**
   Verify: 文档记录格式、有效期、绑定项（UA / Referer / Cookie / IP）、加密情况，并有一条在真站 `@` 点播成功起播的实测记录。
4. **会员判定明确**
   Verify: 文档用会员与非会员账号对同一付费集的返回做对比表，写明判定字段。
5. **结论被维护者确认并回填**
   Verify: epic `epic-hongguo-drama.md` Notes 新增一条带日期的 Decision，写明直链可播边界、登录/会员判定方式与后续范围。

## References

- parent — _bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/epic-hongguo-drama.md
- sibling — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements（宿站直链可播边界与代理能力）
- guide — AGENTS.md, 新增音乐平台需同步三处

## Notes

- Open question: APP 抓包在哪台机器上做——本机 Linux + 真机同网、维护者 Windows 同网、还是云手机；取决于设备是否 root、能否装 frida-server。
- Open question: Web 入口是否存在（H5 / 小程序 / 分享页），决定第 2 步是否可跳过 APP。
- Assumption: 直链为 HLS 或 MP4 且非 DRM；若为加密流或 DRM，本 epic 范围需维护者重新拍板。
- hitl: 维护者提供会员与非会员两个测试账号，并在手机侧配合安装证书 / 授权 frida。
