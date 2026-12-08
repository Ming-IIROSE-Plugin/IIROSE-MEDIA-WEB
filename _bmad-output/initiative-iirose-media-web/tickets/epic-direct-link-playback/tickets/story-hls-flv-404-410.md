---
id: 9
type: story
title: "房间里播不了的直链不再发出：无跨域 HLS / FLV 与已失效（404 / 410）直链"
parent: epic-direct-link-playback
covers: [R3, R4]
after: [5, 8]
hitl: false
risk: medium
refined: true
---

# 房间里播不了的直链不再发出：无跨域 HLS / FLV 与已失效（404 / 410）直链

## Description

宿站的 `hls.js` / `flv.js` 要求源站开跨域，已经失效（404 / 410）的链接谁也播不了。点播者 `@` 这两类链接时，插件不再发卡片和 `&1`，聊天里也什么都不出，只提示点播者原因；401 / 403 和其他读不到的情况照旧发出。这一条交付 epic R4 里「排除房间里播不了的链接」那部分和 R3 成功标准里「源站未开放跨域的 m3u8 不发出」，并把 13.4 读容器标签时丢掉的 404 / 410 接回来。13.8 让代理跟随跳转之后，先跳转再给 HLS / FLV 的链接也按同样的规则判断。

## Requirements

1. **没开跨域的 HLS 不发出** (R3, R4)
   **Given** 一个 HLS 直链（带 `.m3u8` 扩展名，或无扩展名、探测出是 HLS）：插件直连原地址读播放列表时被浏览器拦下、拿不到任何响应（主列表或它指向的子列表，任何一层都算；有跳转时每一跳都要开跨域；`http://` 开头的在 https 页面里同样读不到），而经代理读得到（读到 1 MB 被截断也算）
   **When** 点播者在聊天框 `@` 它
   **Then** 不发卡片、不发 `&1`，原文也不出现在聊天里，「最近点播」不多一条
   **And** 点播者看到宿站提示「源站未开放跨域，房间里播不了」

2. **没开跨域的 FLV 不发出** (R4)
   **Given** 一个 FLV 直链（带 `.flv` 扩展名，或无扩展名、探测出是 FLV）
   **When** 点播者 `@` 它
   **Then** 插件直连原地址查一次，只取开头几个字节（直播 FLV 也不一直读下去）；被浏览器拦下、而经代理读得到时，和第 1 条一样不发出，提示同一句
   **And** 直连读得到时照常发出卡片和 `&1`

3. **已失效的带扩展名直链不发出** (R4)
   **Given** 一个带扩展名的直链，插件本来就要做的读取（播放列表、容器标签的开头 / 续读 / 尾读、第 2 条的 FLV 检查）直连或经代理拿到了 404 或 410
   **When** 点播者 `@` 它
   **Then** 和第 1 条一样什么都不发
   **And** 点播者看到「直链已失效（404）」或「直链已失效（410）」，括号里是实际拿到的状态码；同时又没开跨域时只提示失效这一句，不提示跨域
   **And** 第 1、3 条的两句提示都有单测，从探测结果（直连被拦且代理读到、拿到 404 / 410）一路断言到弹出的完整文案，中间不手工喂值

4. **其他读不到的情况** (R4)（2026-12-08 对账注：本条描述的是 13.9 初版的宽放行；两轮重做 + 14.2 五项拍板后，「HLS / FLV 直连和代理都读不到」已改为拦下「直链读取失败」（hls.js / flv.js 同样读不到，照发必是死点播）；「401 / 403 照常发出」仅指盲播格式（FLV / 容器族）的直连确认状态——m3u8 直连非 2xx 按读不到拦下。现行规则以矩阵 §4.2 与 AGENTS.md 直链行为准）
   **Given** 下面任一情况：读取拿到 401 / 403（直连或经代理，盲播格式）；直连拿到别的 HTTP 错误状态（直连拿得到状态码，说明跨域是开的，不算没开跨域）
   **When** 点播者 `@` 它
   **Then** 盲播格式照现在的规则发出卡片和 `&1`（读不到的时长按 0，标题按路径或用户输入兜底），不弹新提示；CORS 依赖格式（m3u8 / FLV 直连被拦后经代理也非 2xx）按「读不到」拦下（见对账注）

5. **不为这些判断多发请求** (R4；epic Constraints「只读轻量元数据」)
   **Given** 点播 HLS、FLV 或带扩展名的音视频直链
   **When** 插件做第 1–3 条的判断
   **Then** HLS 只读它本来就读的播放列表，不读分片；FLV 最多多发两次只取开头几个字节的请求（直连一次，直连被拦时代理一次）；其他格式只用读容器标签时已经拿到的状态码，不读容器标签的格式（WAV、AAC、WEBA、WebM、MKV）不为查失效多发请求
   **And** 这些读取都算在现有的 8 秒预算里：读播放列表和 FLV 检查时超时，照旧提示「直链媒体探测超时，请检查链接有效性」、不发出；读容器标签时预算用完，照旧不提示、照常发出（没拿到状态码就不判失效）

6. **各档位一样，只提示点播者本人** (R4)
   **Given** 点播播报设成「发卡片」「静默（不发卡片）」或「批量总结」，或者是在私聊输入框里 `@`
   **When** 点播者 `@` 一个按第 1–3 条会被拦下的链接
   **Then** 都只给点播者本人提示，房间和私聊里都不发任何消息
   **And** 每次 `@` 被拦都提示一次，不按 10 秒同因去重（和现有的探测超时提示一样）

7. **真站实测** (R3, R4)（2026-12-08 按 13.9 两轮重做后的最终行为对账：与 plan 冻结 AC 一致——九链接版，「没开跨域的 FLV」拆成显式与无扩展名两个，`http://` m3u8 并入跨域拦下，403 mp4 照发）
   **Given** 测试账号用 Chrome 进了能播视频的媒体分享房
   **When** 依次 `@`：没开跨域的 m3u8、没开跨域且以 `.flv` 结尾的 FLV、没开跨域的无扩展名 FLV、`http://` 开头的 m3u8、返回 404 的 mp3、返回 410 的 mp4、返回 403 的 mp4、开了跨域的 m3u8、开了跨域的 FLV
   **Then** 前六个都没有卡片、没有原文，socket 也没发 `&1`；提示依次是「源站未开放跨域，房间里播不了」（前四个）、「直链已失效（404）」、「直链已失效（410）」；后三个照常发出卡片和 `&1`，开了跨域的两个能起播
   **And** 构建时先确认一次前提：取一个 https 地址开了跨域、能起播的 m3u8，把地址开头改成 `http://`，把它的 `&1` 直接发到房间，宿站确实播不了（不会自己换成 https 再加载）

8. **既有直链无回归** (R3, R4)
   **Given** 同一个房间
   **When** `@` 一个开了跨域的点播 m3u8、一个开了跨域的直播 m3u8、一个大 MP4、一个无扩展名且拒绝 `HEAD` 的直链、一个先 302 再给文件的无扩展名直链（这两个若是 HLS / FLV，选开了跨域的），再各 `@` 一个网易云和 B 站链接
   **Then** 表现和改动前一样：都能起播，时长取整，直播标「直播」，大文件不全量拉取

## Boundaries

- Must not change: 开了跨域的 HLS / FLV 和其他直链照现在发出，时长、直播判定、标题、作者、默认封面和 `#ext=` 都不变。
- Must not change: 无扩展名直链读不到或不是媒体（含 404）时，照旧把原文交还宿站、不提示；只有探测出是 HLS / FLV 的才按第 1、2 条判断。
- Must not change: 播放列表开了跨域、分片没开的 HLS 照旧发出（只查播放列表，不查分片）。
- Must not change: 输入框 `@` 同步清空与私聊防泄露；「代理蔷薇@输入」关闭后完全交给宿站。

## References

- parent — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/epic-direct-link-playback.md, section Requirements (R3, R4), Boundaries, Notes (2026-12-03 decisions)
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §4.2「统一超时预算与失败分流」（明确失效、源站未开放跨域的 HLS / FLV）与 §4.4「M3U8 探测加固」
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §2.1（HLS / FLV 要求源站 CORS）与 §5.3 第 4 节（宿站 `hls.js` / `flv.js` 实测）
- companion — _bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md, §4.3「跟随跳转与内网拦截（Entry 8）」（直连检查用原地址）
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md#voice-and-tone（「不露原始码」；失效提示带状态码是维护者定的例外）
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/EXPERIENCE.md#component-patterns（`notice`：失败提示走宿站提示层）
- design — _bmad-output/initiative-iirose-media-web/ux-media-desk/DESIGN.md, components: notice

## Notes

- Decision: 2026-12-03 HLS 只查插件本来就读的播放列表，不查分片：不为这条多发请求，播放列表开了跨域、分片没开的仍会发出（维护者选）。
- Decision: 2026-12-03 `http://` 开头的 HLS / FLV 沿用「源站未开放跨域，房间里播不了」，不加新文案（维护者选）；前提是宿站不会自己把 http 换成 https，构建时按第 7 条在真站确认，不成立就停下来交维护者定。
- Decision: 2026-12-03 两句提示每次 `@` 被拦都弹，不按 `notice` 的「同一原因 10 秒内只提示一次」去重，和现有的探测超时提示一样（维护者选）；`EXPERIENCE.md` 的 `notice` 行已注明这个例外。
- Waits on 5 because: 8、9、7 都改直链探测管线，单车道排在已构建的 13.5 之后，避免改同一批文件。
- Waits on 8 because: 代理先要能跟随跳转，先跳转再给 HLS / FLV 的链接经代理才读得到，「代理读得到」才判得准；子列表的相对路径也按 13.8 的 `X-Final-Url` 解析。
