---
id: 8
type: story
title: "CORS 代理跟随跳转并拦截内网地址"
parent: epic-direct-link-playback
covers: [R4]
after: [2, 5]
hitl: false
risk: medium
refined: true
---

# CORS 代理跟随跳转并拦截内网地址

## Description

代理对 GET / HEAD 最多跟随 5 跳并告诉前端最终地址，先跳转再给文件的直链（网盘、下载端点、签名 CDN）经代理也能被识别和点播；同时代理只连公网，不能再被借去访问内网或云厂商元数据服务。这一条交付 epic R4 里「先 3xx 跳转再给文件的链接」那部分和「CORS 代理只访问公网」这条约束，也让 13.9 的代理侧读取能跟到最终内容。改完先推送插件，再由构建者用本机凭据部署广州、香港两个节点（部署方式同 13.2）。

## Requirements

1. **跟随跳转拿到最终内容** (R4)
   **Given** 一个链接先经 301 / 302 / 303 / 307 / 308 跳转（不超过 5 次）再给出文件
   **When** 经代理发 GET 或 HEAD（带不带 Range、`maxBytes` 都一样）
   **Then** 代理返回最终那一跳的状态码、响应头和内容，不把跳转交给浏览器
   **And** 响应带 `X-Final-Url` 头写明最终地址（没有跳转时就是请求的地址），`Access-Control-Expose-Headers` 只比现在多这一项

2. **跳不下去就报错** (R4)
   **Given** 跳转超过 5 次、跳转成环，或 `Location` 指向 http / https 以外的协议
   **When** 经代理请求
   **Then** 代理回 5xx 错误，不把 `Location` 交给浏览器

3. **只连公网：起点和每一跳都查** (R4；epic Constraints「CORS 代理只访问公网」)
   **Given** 目标落在配套矩阵 §4.3 列出的范围里（内网、回环、链路本地、保留与组播地址，含腾讯云元数据 `169.254.0.23`）：直接写成 IP（含十进制、十六进制、IPv4 映射与 IPv4 兼容的 IPv6 等写法）、域名解析到这些地址，或某一跳跳到这里
   **When** 经代理发任何方法的请求（GET / HEAD / POST）
   **Then** 代理回 403，不连接这个地址
   **And** 判断的是实际要连接的那个解析结果：域名先解析到公网、连接时却解析到内网，也被拒
   **And** 域名解析出多个地址时，每个要去连的地址都查，连第一个失败后不会改连范围内的地址
   **And** 部署的函数里没有能放行内网的开关（环境变量或请求参数）

4. **跨源跳转不带凭据** (R4)
   **Given** 请求带 `cookie` 参数或 Authorization 头，某一跳跳到另一个源（协议、主机名或端口任一不同）
   **When** 代理跟随这一跳
   **Then** 发往新源的请求不带 Cookie 和 Authorization，之后各跳也不再带（跳回原来的源也不带）；全程同源的跳转照带

5. **跳转不让请求等得更久** (R4)
   **Given** 一串跳转，其中某一跳很慢
   **When** 经代理请求
   **Then** 从发出第一跳到收到最终那一跳的响应头合计不超过 20 秒，到点回 504；响应体仍按现有的 20 秒无数据超时

6. **插件用最终地址** (R4)
   **Given** 经代理读到的内容来自跳转后的地址
   **When** 插件读 m3u8 算时长（主列表里的子列表写的是相对路径）、继续读容器标签（续读或尾读），或经代理解析 b23.tv / 163cn.tv 短链
   **Then** 相对路径按最终地址解析；续读和尾读请求最终地址；短链结果取 `X-Final-Url`（最终那一跳回什么状态码都取），不再从响应体里找 `<a href>`
   **And** `&1` 和卡片里的链接仍是用户给的原地址（带 `#ext=` 的照旧）
   **And** 代理没回 `X-Final-Url`（节点还没部署新版）时，上面三处（读 m3u8、容器续读与尾读、短链解析）的表现和现在一样

7. **部署后两个节点实测** (R4)
   **Given** 改动已部署到广州、香港两个节点
   **When** 对每个节点（原始请求加 `https://iirose.com` 页面里的 `fetch`，同 13.1）请求：指向 `127.0.0.1`、`10.0.0.1`、`169.254.0.23` 的链接，直接给出和经一个公网 302 跳转服务跳过去各一次；一个 302 跳到公网媒体文件的链接；以及 OPTIONS、HEAD 和带 Range 的请求
   **Then** 指向内网的都回 403；跳到媒体文件的拿到最终内容，页面脚本读得到 `X-Final-Url`；OPTIONS 204、`X-Proxy-Content-Length`、200 截断照旧

8. **真站回归** (R4)
   **Given** 测试账号进了能播视频的媒体分享房
   **When** `@` 点播两个先 302 跳转再给文件的无扩展名直链（一个音频、一个视频），再分别 `@` 一个 b23.tv 和一个 163cn.tv 短链，再在点歌台做一次网易云搜索和一次 B 站搜索
   **Then** 两个直链都起播，音频按音频、视频按视频播放，`&1` 里是原地址（音频那条按 13.2 的规则补 `#ext=.mp3`）；两个短链解析到正确的视频和歌曲；两次搜索的表现和部署前一样

## Boundaries

- Must not change: POST 不跟随跳转，照旧把 3xx 交回去（第 3 条的地址检查对 POST 同样生效）。
- Must not change: OPTIONS 204、`X-Proxy-Content-Length`、`maxBytes` 与 200 截断、`X-Proxy-Set-Cookie` 隔离；有跳转时都按最终那一跳。
- Must not change: B 站接口经代理照常，包括吃到 412 时换 UA 重放一次；B 站登录状态读取、网易云接口无回归。
- Must not change: 标题仍按原地址和响应头取，不改用最终地址里的文件名（最终响应的 Content-Disposition 会因跟随跳转用上）。

## References

- parent — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements (R4), Constraints (CORS 代理只访问公网), Notes (2026-12-03 decisions)
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §4.3「跟随跳转与内网拦截（Entry 8）」（跟随规则、拦截的地址范围、前端用最终地址）
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §5.3 第 3 节（两个代理节点的能力实测与 13.2 改造清单）
- deployment — docs/deployment/tencent-cloud-functions.md, Cors-Anywhere 转发函数
- standard — https://www.iana.org/assignments/iana-ipv4-special-registry/, 「Globally Reachable」列
- standard — https://www.iana.org/assignments/iana-ipv6-special-registry/, 「Globally Reachable」列

## Notes

- Decision: 2026-12-03 先跳转的链接，`&1` 和卡片链接仍发用户给的原地址（宿站每次播放自己跟随跳转，最终地址过期也不怕）；它对 13.9 的影响见 epic Notes 2026-12-03「13.8 细化」。
- Decision: 2026-12-03 上线顺序：先推送插件、再部署两个节点（新版插件配旧代理时表现和现在一样）；部署后、旧页面刷新前，旧版插件经代理解析 163cn.tv（b23.wtf 不可用时的 b23.tv）短链可能取到最终页面里别的链接，维护者接受，刷新即好，不为此给代理加「带参数才跟随」的开关。
- Waits on 2 because: 13.2 改写并部署了这个代理（OPTIONS 204、`X-Proxy-Content-Length`、截断），这里在它上面加跳转与拦截（已构建）。
- Waits on 5 because: 8、9、7 都改直链探测管线，单车道排在已构建的 13.5 之后，避免改同一批文件。
