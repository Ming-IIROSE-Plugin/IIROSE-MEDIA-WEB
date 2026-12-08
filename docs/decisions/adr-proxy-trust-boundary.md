# ADR：出网代理基址的信任边界——白名单、不可变回退与无加载期拷贝

日期：2026-12-08 · 状态：已接受（维护者批准） · 来源：epic 14 票 5（`0c088ec0`）与票 6（`11daba0b`），2026-12-07 审查对抗 #10

## 背景

插件所有出网流量（直链探测、网易云/B 站/影视平台 API）都经 Cors-Anywhere 转发函数（腾讯 SCF 广州/香港两节点）中转，部分请求还携带 cookie。宿主页面上先于插件 bundle 执行的任意脚本可以写 `window.iirosemedia.cors`；历史上 `SendFetch` 的 static 块在模块求值时把该值原样拷进 `SendFetch.cors`，运行期 `getEffectiveCorsProxy` 也每次实时读它——两条路径都把页面脚本的任意字符串当代理地址信任，构成低成本的流量劫持向量（含带 cookie 请求的改道）。

## 决策

三条防线，全前端、零配置项：

1. **消费端白名单**：`getEffectiveCorsProxy` 只接受 `SendFetch.cncors` / `malaysiacors` 两个已知 SCF 地址（`Environment` 异步写入的恰是这两值），其余任何覆写一律忽略。
2. **不可变回退**：白名单未命中时回退 `SendFetch.cncors` 常量而非 `SendFetch.cors`（后者曾是可变默认）。
3. **无加载期拷贝**：删除 `Api/index.ts` 的 static 块——平台流量的代理前缀恒为编译期常量，不存在「先于插件执行的写入」窗口。

## 为什么

`Environment.setEnv` 会在启动时清空 `window.iirosemedia` 再异步写入白名单值，loader 覆写的灵活性已无真实消费者，拷贝只剩攻击面；平台 API 流量走静态常量本就免疫，需要堵的只有直链探测这一实时读取点。权衡代价：将来更换/新增代理节点必须改 `SendFetch` 常量并重新发版（不能运行期注入）——对单仓库单发版的插件而言可接受。判定性单测在 `src/tools/parseMediaMetaData.test.ts`（投毒回归臂）与 `src/Api/SendFetch.test.ts`（加载期投毒 + 动态 import）。
