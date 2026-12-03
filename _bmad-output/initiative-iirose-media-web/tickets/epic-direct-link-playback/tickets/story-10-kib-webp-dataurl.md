---
id: 7
type: story
title: "聊天卡片真预览图与音频内嵌封面提取（≤ 10 KiB WebP DataURL）"
parent: epic-direct-link-playback
covers: [R7]
after: [5, 9]
hitl: false
risk: medium
refined: true
---

# 聊天卡片真预览图与音频内嵌封面提取（≤ 10 KiB WebP DataURL）

## Description

用 `@` 点播带内嵌封面的音频直链，或源站允许跨域的视频直链时，聊天卡片显示从媒体里取出的真实预览图；播放头像和歌单仍用三态默认封面。这一条交付 epic 的 R7：13.4 已经能读出内嵌封面，13.5 给了回退用的默认封面，13.9 会把直连读不到、代理读得到的 HLS 拦下不发，这里把它们接到点播上。取不到预览图时，卡片悄悄换成默认封面，点播照常。

## Requirements

1. **音频内嵌封面进卡片** (R7)
   **Given** 一条 MP3 / M4A / FLAC 直链，内嵌封面整张落在 13.4 本来就会读的范围内（文件头 256 KiB，加上 M4A 标签区跨过 256 KiB 或在文件尾时本来就会补读的一段），点播者用能导出 WebP 的浏览器（如 Chrome、Firefox）
   **When** 在「发卡片」档用 `@` 点播它
   **Then** 聊天卡片的封面是用这张内嵌封面做的正方形 WebP 预览图（`data:image/webp`），长度不超过 10240 字符
   **And** 和现在相比不多发请求：封面随标签一起读到，源站不开跨域时也和标签一样走代理

2. **跨域视频抽帧进卡片** (R7)
   **Given** 一条源站允许跨域的 MP4 / WebM / M4V / MOV / MKV 直链，或一条会发出去的 HLS 直链（点播或直播），浏览器同上
   **When** 在「发卡片」档用 `@` 点播它
   **Then** 聊天卡片的封面是从视频画面抽出的正方形 WebP 预览图，长度不超过 10240 字符
   **And** 点播视频抽的不是第 0 秒的画面，直播抽第一帧能解码的画面（抽帧位置见配套矩阵）

3. **播放报文和歌单只用默认封面** (R7, R5)
   **Given** 任意一次做出了预览图的点播
   **When** 卡片和 `&1` 发出
   **Then** `&1` 的封面和房间歌单里的封面仍是这一类的三态默认 HTTPS 封面，侧栏播放头像和底部条不破图
   **And** 只有卡片里有 `data:`，其他报文都没有；「最近点播」里这一条的封面也是默认封面

4. **取不到就用默认封面** (R7, R5)
   **Given** 下面任一情况：没有内嵌封面；内嵌封面不在 13.4 本来就会读的范围内；视频源站不允许跨域（加载被拦，或画面导不出来）；HLS 列表或分片不允许跨域；视频里没有画面（如只有音轨的 HLS 电台流，画面宽高为 0）；浏览器解不了这个 MKV；FLV 或其他不在范围内的格式；压到最后一档（96px）仍超过 10240 字符
   **When** 在「发卡片」档用 `@` 点播
   **Then** 卡片用这一类的三态默认封面，卡片和 `&1` 照常发出，不出任何提示
   **And** 不为了封面多发请求，也不经 CORS 代理加载视频

5. **等预览图做好再一起发，最多等 3 秒** (R7)
   **Given** 「发卡片」或「批量总结」档（包括另一批「批量总结」点播正在发送时），用 `@` 点播一条在范围内的直链
   **When** 开始做预览图
   **Then** 卡片和 `&1` 等预览图做好才一起发出，卡片在前
   **And** 开始做预览图后 3 秒还没好，或点播的 8 秒总预算先用完，就马上用默认封面发出；抽帧用的临时视频和 HLS 实例在发出前清理掉：页面里不留下这个视频，发出后也不再有抽帧发起的播放列表或分片请求

6. **裁切和压缩** (R7)
   **Given** 拿到的一张封面图或一帧视频画面
   **When** 做预览图
   **Then** 先居中裁成正方形，从边长 240px 开始压成 WebP（画面短边不足 240px 时不放大，从短边开始）
   **And** 超过 10240 字符就逐级降画质、降尺寸（阶梯见配套矩阵，最后一档 96px），用第一张不超过的；最后一档仍超就用默认封面

7. **不提取的情况：静默档和导不出 WebP 的浏览器** (R7)
   **Given** 点播播报设为「静默（不发卡片）」，或点播者的浏览器导不出 WebP（Safari 内核，含 iPhone / iPad）
   **When** 用 `@` 点播一条在范围内的直链
   **Then** 不解码封面也不抽帧，`&1` 不等待，照常发出
   **And** 发卡片的话，卡片用三态默认封面

8. **真站回归** (R7)
   **Given** 测试账号在 Chrome 里进了能播视频的媒体分享房，点播播报是「发卡片」
   **When** 依次 `@` 点播：带内嵌封面的 MP3、M4A、FLAC，跨域 MP4，跨域 HLS 点播流，不跨域 MP4，没有封面的 MP3
   **Then** 前五条的卡片在当次和整页重载后都显示真实预览图，后两条显示三态默认封面
   **And** 每条从回车到卡片出现在聊天区，最多比改动前慢 3 秒；正在放的看侧栏播放头像和底部条，排队的看房间歌单，都是默认封面、没有破图

## Boundaries

- Must not change: 网易云、B 站、电台的点播卡片和 `&1`（封面仍是平台给的地址）。
- Must not change: 13.9 拦下的直链（直连读不到、代理读得到的 HLS / FLV，404 / 410）照样不发，做预览图不改变这个判断。
- Must not change: 探测超时提示和 8 秒总预算；`@` 拦截同步清空输入框，不把原文漏发出去。
- Must not change: 「批量总结」档下的批量点播不逐条发卡片，等预览图的那几秒里也一样。

## References

- parent — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements (R5, R7), Boundaries, Notes (2026-12-03 13.7 decisions)
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §5.3 第 5 节「Entry 7」（读取范围、跨域判定、抽帧位置、裁切与压缩阶梯、WebP 检测、发送时序）
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §5.3 第 1–2 节（卡片 `data:` 载体与提取耗时实测）
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md#inspiration--anti-patterns（「拒绝——封面留黑边：裁切填满」，对应居中裁成正方形）

## Notes

- Decision: 2026-12-03 卡片和 `&1` 等预览图做好（最多 3 秒，也不超过 8 秒总预算）再一起发，不先起播后补卡片。
- Decision: 2026-12-03 内嵌封面凡在 13.4 本来就会读的范围内都用（文件头 256 KiB，加上 M4A 标签区本来就会补读的一段），不为封面多发请求（票据检查后修正上午「只认文件头 256 KiB」的说法）。
- Decision: 2026-12-03 预览图居中裁成正方形，从 240px 起降档（宿站卡片封面位是 121×121，居中裁切）。
- Decision: 2026-12-03 抽帧范围加 M4V / MOV / MKV，FLV 不抽帧。
- Decision: 2026-12-03 只用 WebP，不改压 JPEG；开始提取前先检测浏览器能否导出 WebP，不能（Safari 内核）就像静默档一样不提取、`&1` 不等。
- Waits on 5 because: 回退用的三态默认封面和卡片颜色（已完成）。
- Waits on 9 because: 它把直连读不到、代理读得到的 HLS / FLV 拦下不发；这里只处理会发出去的直链，两边都读不到而照发的 HLS 抽帧失败即回退。
