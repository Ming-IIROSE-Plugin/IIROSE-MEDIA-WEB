---
title: "Metasec VM 可移植实现（长期任务）"
type: chore
ticket: "5"
created: "2026-12-03"
status: in-progress
baseline_revision: "70b193c900036f0fe58abaf715b806a372476510"
route: oneshot
route_source: auto
risk: high
review: none
review_source: skipped
lenses_ran: []
review_loop_iteration: 0
context: []
---

<frozen-after-approval>

## Intent

**Problem:** `libmetasec_ml.so` 的签名只能在宿主机 Unicorn 里跑（离线签名器，单次约 2 分钟），插件侧要的是不依赖设备、能在浏览器里计算的实现。库内是带混淆的字节码 VM，目前只解了其中一层。

**Approach:** 按「两层字节码 VM」逆向：枚举真实执行的块 → 逐块提语义 → 实现独立解释器 → 与 Unicorn 逐指令对拍 → 内存镜像改为静态重建 → 移植 JS。

</frozen-after-approval>

## Implementation Notes

工作方式（2026-12-03 决定）：每做完一段就开一个子代理独立评估；评估要求修就修，没问题就继续下一步；循环推进，不再逐段交回等待「继续」。

任务队列（长期，跨会话续跑）：

1. [x] 统计块集合：219 个基本块 / 138 万次执行（§66）。
2. [~] 按 handler 归组 219 个块，得到语义 handler 清单；把已解的 12 条静态层 + 6 条真实层语义接进 `vm.py`。
   - 已对前 28 个高频块归类（§67）：15 个语义块（搬运、比较、读写、位段、加法、拷贝）；
   - 待办：把这 15 个实现进 `vm.py`，用「块地址 → 语义」跑通一小段。
3. [ ] 与 Unicorn 全程对拍（从 `0xf72a0` 到程序结束），记录第一处分叉并修正。
4. [ ] 内存镜像从运行时快照改为「.so + 重定位 + 初始化」静态重建。
5. [ ] 移植 JS（含 base64 等辅助）。
6. [ ] 与真机抓包对比验证。

关键代码与数据：

- `/root/hg-data/emu/emul.py`、`jni_shim.py`、`run_native.py`、`sign_probe.py`、`sign_offline.py` —— Unicorn 侧；
- `/root/hg-data/emu/vm_decode.py` —— 指令解码（静态层 12 条，已用样本回代）；
- `/root/hg-data/emu/vm.py` —— 解释器骨架（32 槽 + 分页内存 + 12 条语义）；
- `/tmp/block_set.json` —— 219 个基本块的执行次数；
- 结论文档 `_bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/hongguo-api-probe.md` §31–§66。

已知结论：

- 分发 tag 取指令字第 6–11 位，目标由带盐基址算出，静态表（`0x3c5740`）只覆盖一层；
- 真实层块字段是规整 5 位，语义简单（加、比较、移位、乘、读写）；
- 解释器在 444 步处因两层混用而分叉，需两层都建模。

## Verification

**Commands:**

- `/root/venv-rev/bin/python /root/hg-data/emu/vm_decode.py` -- 期望：输出真实字节码的翻译结果，无异常。

**Manual checks (if no CLI):**

- 解释器与 Unicorn 的对拍脚本输出 `matched N/N`，且 N 随任务推进增长；任一分叉需定位到块与指令字。
