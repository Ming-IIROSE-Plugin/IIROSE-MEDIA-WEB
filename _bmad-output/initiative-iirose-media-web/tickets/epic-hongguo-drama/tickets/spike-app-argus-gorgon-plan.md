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

任务队列（长期，跨会话续跑；2026-12-04 按实际进度重排）：

1. [x] 分派模型：一张全局表（low6）+ 两张扩展表（T17/T4，mid6）+ 段内相对跳转；两段轨迹 199999 步零例外（§78、§84、§108–110）。
2. [x] 指令语义：50 余个 handler 解出并逐样本验证；两段轨迹合计约 40 万步（§112–119）。
3. [x] VM 状态定清：32 个寄存器 + 10 个帧槽 + `segbase`（5 段）（§89、§96、§109）。
4. [x] 入口快照与独立解释器骨架：`snapshot.py` / `vm_impl.py` / `run_impl.py`（§122）。
5. [ ] **当前阻塞**：VM 把调用方栈当数据区（`0x1864b4` 等 handler 写 `fp+常数` 槽，其它 handler 再读回）。
   - 需要把这些「不写寄存器、只写内存」的 handler 的槽语义与 fp 偏移逐个解出来（§123）；
   - 已知涉及：`0x1864b4`（store64，2272 个字）、`0x1803e8`、`0x186ce8`、`0x18260c`。
6. [ ] 收敛剩余边缘指令：`0x1843bc`（跳转条件）、`0x18260c`（三路字节重排）、`0x185458`（非对齐 32 位读）、`0x1803e8`（上下文切换）。
7. [ ] 独立解释器从快照跑完整流程并自行产出六个头，与原生逐字节一致。
8. [ ] 移植 JS（含 base64 等辅助）。
9. [ ] 与真机抓包对比验证。

关键代码与数据（2026-12-04 更新）：

- `/root/hg-data/emu/emul.py`、`jni_shim.py`、`run_native.py`、`sign_probe.py`、`sign_offline.py` —— Unicorn 侧；
- `record_trace.py` / `record_mem.py` —— 采状态与访存（`PROBE_TAIL`、`PROBE_URL`）；
- `learn_perms.py`、`fit_semantics.py`、`fit_jumps.py`、`fit_bodies.py`、`fit_perms.py`、`inject_models.py`、`imm_probe.py`、`probe2.py` —— 拟合与取真值；
- `vm_run.py`（`TRACE=` 选轨迹）—— 全量重放对拍；
- `snapshot.py`、`vm_impl.py`、`run_impl.py` —— 快照 + 独立解释器；
- `mem_handlers.py`、`coverage.py` —— 内存 handler 与逐 handler 验证；
- `tables/`（分发表、位重排、语义模型 JSON）；
- 结论文档 `_bmad-output/initiative-iirose-media-web/tickets/epic-hongguo-drama/hongguo-api-probe.md` §78–§123。

已知结论（2026-12-04）：

- 分派：`MAIN[low6]`，low6=17 走 T17[mid6]、low6=4 走 T4[mid6]，跳转是 `segbase + imm26*4`；
- 状态：32 寄存器 + 10 帧槽 + `segbase`；帧槽是 VM 的隐藏寄存器，且部分 handler 直接读写调用方栈；
- 两段轨迹（换 URL 前后）模型误差 0 / 1，未建模且改状态 23 / 87 步（0.055%）；
- 输出确定性已验证：同输入两次签名逐字节一致；换 URL 时 Gorgon/Ladon/Medusa 变。

## Verification

**Commands:**

- `TRACE=/tmp/trace_new.json /root/venv-rev/bin/python /root/hg-data/emu/vm_run.py` -- 期望：`model mismatches 0`，未建模且改状态 23 步。
- `TRACE=/tmp/trace_tail.json /root/venv-rev/bin/python /root/hg-data/emu/vm_run.py` -- 期望：模型算错 ≤1，未建模且改状态 87 步。
- `/root/venv-rev/bin/python /root/hg-data/emu/run_impl.py` -- 期望（收尾后）：独立解释器从快照跑完并自行产出六个头，与 `sign_offline.py` 的输出逐字节一致。

**Manual checks (if no CLI):**

- 对拍脚本输出 `matched N/N` 且 `model mismatches` 为 0；任一分叉需定位到块与指令字。
- 独立解释器与 `sign_offline.py` 对同一 flow 的六个头逐字节比对。

## Notes

- Decision: 2026-12-04 维护者拍板走「纯解释器」路线（不采用浏览器内跑原生 .so，也不停在做服务端签名），并要求连续推进直到独立实现产出正确签名；token 不作为限制条件。据此本票的任务队列在第 5 步（调用方栈被当数据区）继续，而不是把剩余边缘指令当作可选收尾。
