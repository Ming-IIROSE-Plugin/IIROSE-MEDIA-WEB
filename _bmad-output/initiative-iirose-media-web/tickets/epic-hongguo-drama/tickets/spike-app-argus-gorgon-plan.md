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
review: quick
review_source: pinned
lenses_ran: [quick]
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
5. [~] **当前阻塞**：VM 把调用方栈当数据区，且写入方是「宿主调用」。
   - `0x180344` 实际是**调用指令**：`r[d] = ptr+4` 之后 `blr x8` 跳到函数指针（`0x1804d4`）；
   - 一次签名 **930 次调用、200 个 thunk**，解析 thunk 的 `br` 后得到 **51 个可解析目标、655 次已解析调用**（`hostcalls.py`，`/tmp/hostcalls.json`）；按接收对象 vtable 解引用则是 **161 个真实函数**（`probe_calls2.py`）；
   - thunk 本身落在 `0x28xxxx–0x2bxxxx`；解析后真实函数在 `0x26f2xx–0x26f5xx`（字符串/哈希）、`0x295xxx`（内存与哈希表）、少数 `0x17xxxx`/`0x3a2xxx`；`0xf0000xx` 是模拟器的 libc 桩；
   - 待办：逐个判定这 51 个函数的语义，纯函数（hash/编码/内存）直接重写；需要判断哪些是「写 VM 内存」的那一批。
6. [ ] 收敛剩余边缘指令：`0x1843bc`（跳转条件）、`0x18260c`（三路字节重排）、`0x185458`（非对齐 32 位读）、`0x186ce8`（写常量 `0x4170000000000000`，9 步）、`0x1803e8`（与第 5 条同一个 `blr x8` 调用点：`0x1803e8` 走「上下文切换」路径、`0x180344` 走「取返回地址 + 调用」路径）。
7. [ ] 独立解释器从快照跑完整流程并自行产出六个头，与原生逐字节一致。
8. [ ] 移植 JS（含 base64 等辅助）。
9. [ ] 与真机抓包对比验证。

关键代码与数据（2026-12-04 更新）：

- `/root/hg-data/emu/emul.py`、`jni_shim.py`、`run_native.py`、`sign_probe.py`、`sign_offline.py` —— Unicorn 侧；
- `record_trace.py` / `record_mem.py` —— 采状态与访存（`PROBE_TAIL`、`PROBE_URL`）；
- `learn_perms.py`、`fit_semantics.py`、`fit_jumps.py`、`fit_bodies.py`、`fit_perms.py`、`inject_models.py`、`imm_probe.py`、`probe2.py` —— 拟合与取真值；
- `vm_run.py`（`TRACE=` 选轨迹）—— 全量重放对拍；
- `snapshot.py`、`vm_impl.py`、`run_impl.py` —— 快照 + 独立解释器；
- `hostcalls.py`（thunk/真实函数计数 → `/tmp/hostcalls.json`）、`hosttable.py`（word/thunk/接收对象/真实函数 → `/tmp/hosttable.json`）、`probe3.py`（三处钩子逐字采操作数）；
- `hosteffects.py`（宿主调用的内存效应；**当前 `resolved=0` 待修，暂不作验收命令**）；
- `probe_vmentry.py`（VM 进入状态与退出探测）、`probe_rf.py`（按 `x4` 切分上下文运行）、`probe_phases.py`（宿主调用分相 + VM 进入/退出）；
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
- `/root/venv-rev/bin/python /root/hg-data/emu/hostcalls.py` -- 期望：`thunks: 200 calls: 930`；`real functions: 51`（只覆盖 thunk `br` 能解析到的部分，不是真实目标总数）。
- `/root/venv-rev/bin/python /root/hg-data/emu/probe_calls2.py` -- 期望：`calls=930 ... unpaired=0`、`distinct real functions: 161`（按接收对象 vtable 解引用）。
- `/root/venv-rev/bin/python /root/hg-data/emu/snapshot.py` -- 期望：`[entry] regions` 里 `0x10000000` 的 size 为 `1048576`，`vm entries: 21`。
- `/root/venv-rev/bin/python /root/hg-data/emu/compare_trace.py 2000` -- 期望：`first register divergence at step 272`、`first handler mismatch at step 272`（索引 0 起，272 条一致）。
- `/root/venv-rev/bin/python /root/hg-data/emu/probe_vmentry.py` -- 期望：`entries=21 exits=0`（入口 `x30` 是栈基址，不能当返回地址）。
- `/root/venv-rev/bin/python /root/hg-data/emu/probe_rf.py` -- 期望：`runs=26`。
- `/root/venv-rev/bin/python /root/hg-data/emu/probe_phases.py` -- 期望：`calls=930 with_vm=1 entries=20`，该条 `phase_counts` 为 `pre=190 / vm=1507501 / post=275960`。
- `/root/venv-rev/bin/python /root/hg-data/emu/probe_events.py` -- 期望：`calls=930 events=54383 with_vm=12`，`call#7` 为 `entries=1 exits=1`。
- `/root/venv-rev/bin/python /root/hg-data/emu/run_impl.py 200000` -- 当前：542 步 `stop=exit`（**未通过**，最外层提前退出；目标是跑完并产出六个头）。
- `/root/venv-rev/bin/python /root/hg-data/emu/run_impl.py` -- 期望（收尾后）：独立解释器从快照跑完并自行产出六个头，与 `sign_offline.py` 的输出逐字节一致。

**Manual checks (if no CLI):**

- 对拍脚本输出 `matched N/N` 且 `model mismatches` 为 0；任一分叉需定位到块与指令字。
- 独立解释器与 `sign_offline.py` 对同一 flow 的六个头逐字节比对。

## Notes

- Decision: 2026-12-04 维护者拍板走「纯解释器」路线（不采用浏览器内跑原生 .so，也不停在做服务端签名），并要求连续推进直到独立实现产出正确签名；token 不作为限制条件。据此本票的任务队列在第 5 步（调用方栈被当数据区）继续，而不是把剩余边缘指令当作可选收尾。

### 本次会话（2026-12-04）

- 模型补完 `0x1864b4`（`mem64[r[a]+imm] = r[b]`），用三处钩子逐字采 (a,b,imm)，2272 个字全覆盖；
  顺带修掉采样 bug：该 handler 入口就把 `[x28]` 前移了，之前采到的是下一条字。
- 快照改为与轨迹同一次运行（跨运行比内存会因分配地址不同而误报）。
- 独立解释器从 331 步推进到 553 步，仍停在 `load64 0x101005f0`。
- 定位并量化宿主调用：`0x1804d4` 的 `blr x8`，一次签名 930 次、200 个 thunk，
  解析后 **51 个真实函数 / 655 次已解析调用**（`hostcalls.py` → `/tmp/hostcalls.json`）；
  其中 `0x26f2xx–0x26f5xx` 是字符串/哈希工具簇，`0x295xxx` 是内存与哈希表封装，`0xf0000xx` 是 libc 桩。

### 验证结果（本次运行）

| 命令 | 结果 |
| --- | --- |
| `TRACE=/tmp/trace_new.json vm_run.py` | matched 199999 / 模型算错 0 / 未建模改状态 23 —— 与预期一致 |
| `TRACE=/tmp/trace_tail.json vm_run.py` | matched 199999 / 模型算错 1 / 未建模改状态 87 —— 与预期一致 |
| `run_impl.py` | **未通过**：553 步停在 `load64 0x101005f0 unmapped` |

结论：逐 handler 对拍仍全绿，但**独立解释器的端到端目标未达成**，因为 VM 依赖宿主调用（51 个函数）。

补充量化（同一会话）：51 个真实函数里 7 个是模拟器 libc 桩，**其余 44 个是 SDK 的 C++ 方法**，
其中 6 个是叶子（不调用别人），最大的一支 78 条指令、最小 6 条。规模比「200 个入口」小一个量级，
按「44 个小型方法」评估是可行的。

### 本次会话（2026-12-04 第二轮）：宿主调用是「数据驱动」

- 本次运行的 655 次可解析调用，触发它们的**VM 指令字都是 `0x67e0c91`**（mid6=50 的 call handler，入口 `0x180344`）。
  实际 `blr x8` 在 `0x1804d4`，且同一段尾代码也从 `0x1802d4`、`0x1803e8` 可达——所以「只有一种调用形态」不能由这一条字推出。
- 调用前序是 `ldr x8,[sp+0x28] ; ldr x8,[x8] ; ldr x0,[x9] ; blr x8`：
  **被调函数取自 VM 的槽/值，不是编码在指令里**——这是本轮唯一由数据支撑的结论。
- `0x1804d4` 处的 `x0` 是 **thunk 的接收对象**，全部指向栈（`0x100xxxxx`）；
  真实函数拿到的 `x0` 是 thunk 从对象字段里取的（`ldp x1,x8,[x0]; mov x0,x8; br x1`），所以「self 指向栈」只对 thunk 接收者成立。
  另有 57 次目标是 `0xf0000xx` 的 libc 桩（STUB_BASE=0x0F000000），没有「方法」可调。
- 抽样三个：`0x3a2108` 是 `b 0x3c0790`（GOT 指向 free），`0x295bcc` 是容器 clear，`0x26f220` 是小对象构造（vtable + `malloc(8)`）。
  其中 `0x295bcc` 要读模块全局表（`adrp x9,#0x460000; ldr x9,[x9,#0xb08]`）——按 §124 第 4 条，这类「依赖全局注册表」的方法要单独记录，不能一概当成纯内存变换。
- 因此 44 个方法只完成了 3 个抽样，**尚未分类完毕**；「解释器可以沿用快照栈内存」是待验证的假设，不是结论
  （§123 已指出这块栈是调用方帧，换输入后布局会变，`run_impl.py` 目前仍停在 `load64 0x101005f0 unmapped`）。

新增脚本 `hosttable.py`（实际输出 4 列：`word, thunk, x0, real`，`/tmp/hosttable.json`）；`hostcalls.py` 输出 thunk/真实函数的计数（`/tmp/hostcalls.json`）。

### 本次会话（2026-12-04 第三轮）：宿主调用效应测量——**数据已撤回**

本轮写的「930 次调用、54278 次写，84% 栈 / 12% 堆 / 3.4% 模块，53 个只写栈 / 25 个碰全局」**全部作废**，
评审逐条指出且经复核属实：

- `hosteffects.json` 的键是十进制字符串，`0x1562020` 实际是 `0x17d5a4`（即 §124 的异或循环），
  所以「最大模块写入者」是读错进制得出的；
- 分桶把「接收对象窗口」与「栈」重复计入（窗口是栈的子集），表里 54278 是脚本 `elif` 链恰好互斥的结果，
  但「模块数据 0x0–0x468000」这个界里包含 `.text`，叫它 `.data` 是推断不是测量；
- `word_real.setdefault(thunk, real)` 把「一个 thunk 对应一个函数」当成前提，而 thunk 是虚函数派发，
  真目标来自接收对象的 vtable；结果同一份数据里 `0x26f52c` 记 111 次、另一次记 46 次；
- `hosteffects.py` 原来的 `cur["on"]` 是布尔而不是调用栈，内层调用返回时把外层后续的写全部丢掉，
  「把每次调用产生的写全部记下」不成立；
- 统计口径跨了两个运行（`hosttable.json` 来自另一 run），与本文件第 90 行「跨运行比内存会误报」自相矛盾；
- 159 不是函数数：只有 45 个是解析到的目标，114 个是 thunk 地址兜底；4 个兜底键甚至不在 §124 写的 thunk 区间。

已重写 `hosteffects.py`（同 run 解析真目标、调用栈、显式互斥分桶、十六进制键），但**它当前 `resolved=0`**
（thunk 的 `br` 钩子没有生效，待修），所以本轮**不发布任何新数字**。

下一步（并入任务队列）：先修 `hosteffects.py` 的 `br` 钩子并核对 `resolved` 与 `hostcalls.py` 的 655 一致，
再重算效应分布；在此之前，第 5 条「逐个判定 44 个方法」仍是唯一可信的进度描述。

### 本次会话（2026-12-04 第四轮）：修正归属口径 + 解释器推进到首个宿主效应

**一、作废上一轮的“调用窗口归属”，改为“写指令 PC 归属”**

- 修 `hosteffects.py` 的 depth 后 `calls=29`（应为 930），说明按 `0x1804d4 / 0x1804d8` 配对的调用窗口也不可靠；放弃该口径。
- 改用 PC 区间归属：VM handler 代码实测区间 **`0x17DC48–0x188000`**（由 `/tmp/trace_new.json`、`/tmp/trace_tail.json`、`/tmp/trace_snap.json` 三条轨迹的 handler 入口集合求出）；该区间内没有任何已解析真函数（最近的真函数 `0x17d5a4` 在其下方、`0x18b99c` 在其上方）。写按 PC 分四类：`vm` / `fn:<addr>` / `stub:<name>`（`emul.EXT.names`）/ `other@<pc>`。
- 新增 `hostconsume.py`：按“最后一次写者”状态机统计 **VM handler 的每次读**。写者改成 VM 时把该字节标记为 `vm`，宿主写覆盖之。输出 `/tmp/hostconsume.json`（含 `readmix`、`clusters`、`samples`）。

**二、读依赖面（一次签名，整轮聚合）**

| 读的 last writer | 次数 | 占比 |
| --- | --- | --- |
| VM 自身 | 815,235 | 16.4% |
| 宿主（真函数/桩/other） | 1,253,533 | 25.2% |
| 从未被写（静态表/常量） | 2,903,214 | 58.4% |

- 宿主侧 1,253,533 次里 **1,250,587 次来自 `0x17d5a4`**（§124 的异或循环）写进栈的字节：只有 **392 个不同地址**，落在 `0x100f9660–0x100ff7b0`，被反复读。其余生产者命中 ≥ 700 的只有 `other@0x26da60`（907）、`fn:0x26f2e8`（750）、`fn:0x26f454`（249）。
- 口径说明：这是**整轮聚合、不区分调用时刻**的依赖面清单，只用来判断“谁必须建模”，不再拿它拟合语义（上一轮教训）。

**三、解释器修复（本轮实际推进）**

1. 快照 bug：`snapshot.py` 原来在 VM 入口 dump 一次，跑完整轮**又 dump 一次**覆盖同名文件，`run_impl.py` 读到的是跑完后的内存。改为在入口只 dump 一次，且 dump `uc.mem_regions()` 的全部映射区（含 JNI 结构、stub、`0x50000000` 64MB 堆），写 `regions_full`；`run_impl.py` 改读 `regions_full`。
2. `0x1843bc` 条件跳转落地。新增 `probe_jumps.py` 在 csel 处采真值（NZCV 必须取 csel 处，取 cmp 处会拿到上一条指令的旧标志），63 个字逐字验证：
   - `cond = ((w>>7)&0xF) | (((w>>31)&1)<<4)`，条件 `r[cond] > 0`（GT，signed）；
   - `imm` 位域 `0..9=w11..20`、`10=w26`、`11..14=w27..30`、`15=w21`，`sx16`；
   - `nptr = ptr + 4 + (imm*4 if taken else 0)`。
3. `0x184600` 用真值重拟合（此前 `sem_jump` 的 `op=eq` + `bit10 反转` 是错的）：
   - `a = ((w>>22)&0xF) | (((w>>31)&1)<<4)`、`b = ((w>>7)&0xF) | (((w>>21)&1)<<4)`；
   - `imm = (w16..20 | w26..30<<5 | w11..14<<10 | w15<<14 | w6<<15) sx16`；
   - 条件就是 `r[a] == r[b]`（Z 标志，无反转），172 个字逐字验证通过（`/tmp/branch_ground.json`）。
4. 新增 `compare_trace.py`：逐 handler、**逐寄存器**（native trace 的每条记录带 handler 入口的 32 个 VM 寄存器）与解释器对拍；native 同一 ptr 的 prefix dispatcher（如 `0x17dc48`）先折叠成一条。

**四、对拍结果（本轮最有价值的结论）**

- `run_impl.py` 现在 493 步停在 `load64 0x101005f0`；`compare_trace.py` 给出真正原因：
  - handler 序列在第 **245** 步首次错位（`0x184600` 分支走反）；
  - 寄存器在第 **203** 步首次发散（`r2`：ours `0x50003ee0` / native `0x50013730`）。
- 原因是 **第 202 步的宿主调用**：native 的 `/tmp/memlog_snap.json` 显示 `PC 0x17a838` 把 `0x50013730` 写进 `0x100ff5f0`，该函数是 `0x17a7fc`（拷贝构造/引用计数 +1，内部调 `0x295a54`、`0x295bcc`）；解释器把该调用当无操作，下一步 `0x18514c` 从该栈槽读到的还是入口快照值。
- 也就是说：**纯 VM 指令语义到第 202 步为止逐寄存器全对**，第一个不一致来自宿主调用，不是指令模型。

**五、宿主调用目录（本次重采，口径已修正）**

- `probe_calls2.py` 在 `0x1804d4` 按接收对象解引用求真实目标（thunk 是 `ldp x1,x8,[x0]; mov x0,x8; br x1`，真函数 = `[x0]`）：**930 次调用 / 930 次返回（全部成对）**，**161 个不同真实函数**（不是上一轮的 51 —— `br` 解析只覆盖一部分，vtable 解引用覆盖更多）。
- Top（按调用数）：`0x26f52c` 111、`0x295a54` 89、`0x295bcc` 89、`0x17d5a4` 62、`0x26f3b8` 43、`0x3a0840` 28、`0x3a2108` 27、`0x26f454` 25、`0x3a2094` 24、`0x26f220` 23、`0x26f570` 22、`0xf000070` 17、`0x26f270` 14、`0x27db30` 13。数据在 `/tmp/callcat.json`（含每次的 fn/obj/args/ret/word）。
- 161 个里前 14 个覆盖约 87% 的调用；`0x26f2xx–0x26f5xx` 与 `0x295xxx` 仍是“小对象构造/析构、容器插入/清空”簇，`0x3a2xxx` 是 free 一类，`0xf0000xx` 是 libc 桩。

**六、下一步（按收益排序）**

1. 把 `0x26f52c`（析构，111 次）、`0x295a54` / `0x295bcc`（容器插入/清空，各 89 次）、`0x17d5a4`（异或，62 次）四个先做成解释器里的语义模型（它们覆盖 351/930 次调用，且异或的 1.25M 次读是唯一的大头）。
2. 每个模型落地后用 `compare_trace.py` 的“首个寄存器发散步”指标验收：目标是从第 203 步一路推到 200k 步零发散。
3. 再处理剩下的调用簇；`0x1803e8` / `0x180344` 这些“调用入口 handler”的栈槽约定（`[sp+0x28]` 目标、`[sp+0x18]` 接收者）要写成解释器可读的形式。

新增脚本（均在本机 `/root/hg-data/emu/`，不入库）：`hostconsume.py`、`hostwrites.py`、`pcwrites.py`、`probe_jumps.py`、`probe_18514c.py`、`probe_args.py`、`probe_calls2.py`、`compare_trace.py`。

### 本次会话（2026-12-04 第五轮）：宿主调用接入解释器，撞到「VM 递归再入」

**一、调用指令 `0x180344`（path A）**

- 反汇编：`w24=ubfx(w,17,5)`、`w27=ubfx(w,22,5)`，`r[w24]=ptr+4`；
  `[sp+0x40]==r[w27]` → `0x1804c0` 宿主调用；否则还有第二个比较 `[sp+0x38]==r[w27]` → `0x187b2c`；
  两个都不命中才走普通 dispatch；三种情况 `ptr` 都前进 4。
- 解释器现在按位解码 `w24`（不再用拟合出来的常量位域）；`[sp+0x38]` 那条分支**尚未建模**
  （当前轨迹里 `slot38=0xfff0000`、`r27=0x18c0e0`，未命中；代码内已留注释）。
- 新增 `probe_callfx.py`：按**最外层调用窗口**记录写与返回值 → `/tmp/callfx.json`。
  口径限制必须写明：窗口**包含嵌套调用**，单窗口上限 200,000 次写；930 次调用里 904 次窗口为 0 写
  （写都折进了外层窗口），call #7（0-based 索引；`fn=0x2a80a4`，`wp=0x7216c`）撞上限，所以“202,130 次写”是**截断下界**，不是全量。
- 正因如此，call #8 的窗口把**子 VM（调用 9–914）的整段内存效应**折叠成一次重放：
  oracle 只能用于验证“再入之前”的纯 VM 语义，无法表达控制流再入。

**二、对拍结果（口径：`compare_trace.py` 的 0 起索引）**

| 指标 | 上一轮 | 本轮 |
| --- | --- | --- |
| 首个寄存器发散索引 | 203（`r2` 读栈槽） | 272（整组寄存器换掉） |
| 首个指针/字不一致索引 | 245 | 272 |
| 一致的记录数 | 245 条 | 272 条（索引 0–271） |

- 第 202 步的栈槽读值已与 native 一致（`0x50013730`），`0x184600` 分支也走对。
- 索引 272 处两边 handler **都是 `0x1832c0`**，差异是字指针（ours `0x72170` / native `0xf72a0`）与字。
  `0xf72a0` **不是 handler**，是子 VM 的段基址/字指针：`/tmp/vm_entries.json` 记录一次签名里
  `0x17DB70` 被进入 **21 次**，第二次 `x0=0xf72a0`，即宿主函数**递归调用了 VM 本身**（新段、新 `x4` 寄存器文件）。
- 索引 272 寄存器整组不一致，证实子 VM 有独立寄存器文件，不能就地续跑。

**三、`x28` 槽与快照**

- 解释器原先完全不读 `x28` 槽。本轮把 `x28` 接进 `run_impl.py` / `compare_trace.py`，并在每步把 `ptr` 回写该槽；
  否则一旦接入，首次调用后会把 `ptr` 复位到入口值（调试中复现过）。
- 但要说清：本轮 245→272 的提升来自 **callfx 重放**，不是这个同步——本 run 里**没有任何宿主写命中该槽**
  （`/tmp/memlog_snap.json` 中该槽的 271 次写全部来自 handler 区间 `0x17DC48–0x188000`）。
- `snapshot.py` 修掉 `mem_regions()` 闭区间的 off-by-one：原先每个区少 1 字节（1MB 栈只 dump 1,048,575），
  解释器把每区最后一字节当未映射。改为 `end-begin+1` 后重跑，栈现为 1,048,576。

**四、结论**

VM 不是单层循环：SDK 的 C++ 方法会把 VM 再调进来跑一段子计算，返回后再继续。解释器需要「VM 上下文栈」：
命中再入时压入 `(segbase, ptr, x4/rf, slots)`，跑到子 VM 返回时弹回。子 VM 的返回点还没定位。

**五、下一步**

1. 定位子 VM 出口：native 侧钩 `0x17DB70` 的进入与对应返回（观察 `x30`/栈），确认进入-返回配对；
2. `vm_impl` 改上下文栈：`entry` 压栈、`ret` 弹栈，`x4`（寄存器文件）随之切换；
3. 子 VM 跑通后继续用 `compare_trace.py` 的「首个指针/字不一致索引」验收，再逐段替换 oracle；
   oracle 只保留作指令语义回归，不再作为端到端手段。

本轮新增脚本（本机 `/root/hg-data/emu/`，不入库）：`probe_callfx.py`；第四轮已引入 `probe_calls2.py`、`probe_callwin.py`。

### 本次会话（2026-12-04 第六轮）：递归 VM 的结构与入口状态

**一、进入/退出的真实形态**

- 入口是函数 `0x17DAFC` 的内部标签 `0x17DB70`（`mov x4,x12`）：`0x17DAFC` 才是 prologue
  （`sub sp,sp,#0xf0; stp x29,x30,[sp,#0x90]; …`），`0x17DB44` 用 `ldp x13,x30,[x4]` 从 **`[x4]` 指向的结构**里取出 `x30`；
  所以 `x30` 是宿主上下文给的栈基址，不是 ARM64 调用约定里的 LR，也不是函数入口的返回地址。
  静态扫描没有找到任何 `bl/b #0x17dafc`，进入应是函数指针调用（谁的指针还没确认）。
- 退出是按 `0x187B2C` 起的一段 epilogue：`ldp x20,x19,[sp,#0xe0] … ldp x28,x27,[sp,#0xa0]`，
  **`0x187B40` `ldp x29,x30,[sp,#0x90]`、`0x187B44` `add sp,sp,#0xf0`、`0x187B48` `ret`**。
  返回地址在栈上，不在入口 `x30`，所以「钩入口的 x30 标退出」不可行（`probe_vmentry.py`：`entries=21 exits=0`）。
- `probe_rf.py` 按 `x4`（寄存器文件）变化切分，一次签名有 **26 段上下文运行**。同一个 `rf` 会多次出现
  （`0x100fe108`：343 / 4292 / 4907 / 8239 / 845586 共 5 次）；其中 343→4292 是「调用期间挂起、返回后继续」，
  但 `phases.json` 的 entry 9–14 是 **6 条完全相同的连续 entry**（`segbase=0xf0400`、`rf=0x100f9af8`、
  `fp=0x100f98c0`、`cell=0x100f9af0`、`x30=0x100f9c10`），同一个 `rf` 会被入口的 `str xzr,[x12]` 覆盖外层状态，
  只能是**串行复用/重复进入**。因此「rf 复现 ⇒ 嵌套」不成立，只能按每次 entry/exit 配对判断。

**二、递归发生在同一个宿主调用的窗口里**

- `probe_phases.py` 按「最外层调用 + VM 进入/退出」分相记录：**930 次宿主调用中只有 1 次**（`call#7`，0-based；
  `fn=0x2a80a4`）窗口内出现 VM 再入，**20 次进入**都在它里面。
  写相位不是一次 `pre→vm→post`，而是 `pre` 后接 **16 组 `vm→post`**（共 33 段）；按相位名聚合的总数是
  `pre=190 / vm=1,507,501 / post=275,960`。
- 归属只说「在 `call#7` 的窗口内」：`0x2a80a4` 自身体内没有进入 VM 的调用（其前段只有 `bl 0x17ab1c`、
  `bl 0x2a8148`），20 次进入由窗口内的更深层函数发起，具体是哪个函数尚未定位。
- `/tmp/phases.json` 记了这 **20** 次 entry 的 `segbase/rf/fp/cell` 与进入前的 32 个寄存器、10 个槽；
  但 `0x17DB70` 紧接着就是 `0x17DB80 str xzr,[x12]`，所以寄存器/槽读数是**清零前的栈残留**，
  不能当成 VM 初始化后的状态。可靠的是 `segbase`（x0）、`rf`（x12）、`cell=x30-0x120`、`fp`（x29）。
  另一次 entry（`segbase=0x6e6b0`）不在任何宿主调用窗口内，只在 `probe_vmentry.py` 的 21 条里，故 21 与 20 的差 1 由此而来。

**三、oracle 口径必须再改**

- `callfx.json`（最外层窗口）对 `call#7` 只记到 **200,000 次写上限**（该条 `nw=200000`，全文件合计 202,130），
  上一节引用的 1,507,501 来自 `phases.json`，**callfx 里没有**；所以「把 1.5M 折叠成一次重放」的说法不成立，
  只能说 callfx 被截断、完整量在 phases。
- 正确形态是**有序事件流**：`(宿主写 | VM 进入(状态) | VM 退出)` 按发生顺序记录；解释器按事件推进，
  进入时压上下文、退出时弹；子 VM 自己产生的写不再重放。

**四、下一步**

1. 把 `phases.json` 的写与 entry/exit 合并成一条有序事件流（当前写与事件分开记录，顺序信息不够）；
2. `vm_impl` 加上下文栈：`(segbase, ptr, rf, cell, slots, r[])` 压/弹；`0x187B2C` 作为退出处理；
3. 验收不能只看 26 段 `rf`：entry 9–14 六次共用同一 `rf`，压栈写错也看不出来。必须按**每次 entry 与 exit 的配对**
   以及 `cell`/`ptr` 变化为准；
4. 之后再逐段替换宿主写的重放。

本轮新增脚本：`probe_vmentry.py`、`probe_rf.py`、`probe_phases.py`（均在本机 `/root/hg-data/emu/`，不入库）。

### 本次会话（2026-12-04 第七轮）：有序事件流 + VM 上下文栈（**未通过**）

**一、事件流**

- 新增 `probe_events.py`：按发生顺序记录 `宿主写 / VM 进入(状态) / VM 退出`。
  - 只记录 **PC 在 handler 区间之外**的写（VM 自己的 store 由解释器重新生成，不重放）；
  - entry 状态在**进入后的第一个 handler**处取，因此 `regs/slots` 是 post-prologue 的值（不是 `0x17DB70` 处清零前的残留）；
  - 输出 `/tmp/events.json`：930 次调用共 54,383 个事件。**归属口径已改**：初版按最外层归（`call#7` 20 entry / 20 exit / 52,213 写），
  第八轮改为**按最内层调用**归（12 个调用各 1 次 entry；`call#7` 1 entry / 1 exit / 373 事件）。

**二、解释器改动**

- `vm_impl.py`：`0x180344` / `0x1803E8` 两个调用入口都按 `[sp+0x40]==r[w27] → 宿主调用`、
  `[sp+0x38]==r[w27] → 当前上下文退出（0x187B2C epilogue）` 处理；
  新增 `_hostcall()`：按事件流逐条执行（写→落内存；entry→压上下文并递归 `run()` 到退出；退出→回到事件流）。
- `run_impl.py` / `compare_trace.py` 接入 `events.json`（优先于旧的 `callfx.json` 最外层窗口）。

**三、结果（**未达成**）**

- `run_impl.py` 不再停在 `load64 0x101005f0`，改为 542 步 `stop=exit`——**最外层上下文提前退出了**：
  native 最外层 `rf=0x100ff6b8` 的两段运行是「起点 1、342 步、以调用结束」与「起点 846903、330 步、以 `0x187B2C` 结束」，
  我们的最外层在 542 步就走到 `0x187B2C`，说明子 VM 没有真正跑完就返回了。
- 子上下文的 19 次运行全部早停/发散，典型：
  - `0xd65f03c0` 被当成数据去读（这是 ARM64 `ret` 指令字节，说明指针算错）；
  - `load64 0xffffffffffffffff`、`load64 0x67e0ca1`（把 VM 指令字当地址）；
  - 两次 `rf=0x118570` 直接跑到 5,000,000 步上限。
- 目前只能确认「事件流结构与上下文栈的接线通了」，**不能**确认入口状态足以让子 VM 走对。

**四、下一步**

1. 给 `_hostcall` 的子 run 也传 trace，与 native 的 `rf` 段逐步对拍，定位子 VM 第一次发散；
2. 检查 entry 状态：`ptr`（cell 值）、`slots` 是否应取 post-prologue；以及进入前宿主写是否漏了
   「PC 在 handler 区间内的写」（这部分被当前探针排除）；
3. 若入口状态仍不足，按 entry 记录该上下文用到的内存页（而不是全量快照）。

本轮未开评审：结论是负向中间态，没有可作为验收的新论断；等下轮子上下文能对齐后再走评审。

### 本次会话（2026-12-04 第八轮）：事件按最内层归属；发现「进入后」的宿主写

**一、归属修正**

- `probe_events.py` 的写与 entry/exit 都改为记到 `stack[-1]`（当前最内层调用）：
  930 次调用里 **12 个调用各触发 1 次 VM 进入**；`call#7`（`0x2a80a4`）只是 1 entry / 1 exit / 373 事件。
- 解释器 `_hostcall` 相应按“每个调用自己的事件表”处理；上下文 `sp` 也随 entry 切换（entry 记 `SP`：外层 `0x100fe3c0`、内层 `0x100fc950`）。

**二、子 VM 的第一次发散（已定位到具体因果）**

- 子上下文 `segbase=0xf72a0` 与 native `rf=0x100fe108` 段（原始 342 起、去重后 2899 步）逐步对拍：
  handler + ptr **前 609 步全对**，第 610 步寄存器首次发散（`r2`：ours `0x100fde80` / native `0x100fe028`）。
- 原因不是指令语义，是**宿主写的时序**：
  - native 在原始 1005（内层调用 handler `0x180344`，`ptr=0xf7c1c`）比较 `r[25]=0x2b0528` 与 `[sp+0x40]`，此时 `[sp+0x40]` **已是 `0x2b0528`**；
  - 这条写（`0x100fc990 ← 0x2b0528`）在 `/tmp/events.json` 的 `call#7` 里排在第 **203** 个事件，**在 entry（第 190 个）之后**；
  - 按现有“先跑完子 VM 再继续事件表”的处理，它被放到子 VM 返回之后才写，子 VM 在 609 步读到的还是旧值 `0x100fcbb0`。
- 也就是说：**进入之后、退出之前**仍有一批宿主写（不是深层 trampoline 调用产生，当前事件表把它们记在外层调用里），必须在子 VM 执行到对应位置时写入，而不是等子 VM 跑完。

**三、下一步**

1. 事件表加“站点”：宿主写记录发生时的 VM 指针（`u64(x28)`）与上下文 id；解释器在每个 handler 取指前应用该站点的写（先按 ptr 唯一性验证，若同一 ptr 跨上下文重复再按 context id 区分）；
2. 用「第 610 步 `r2`」作为验收点：修好后应先到 0x100fe028，再继续向 2899 步推进；
3. 站点点位模型稳定后，再把宿主写替换成真语义。

本轮仍未开评审：结论是诊断性的，且第七轮的数字已被本轮的归属修正取代，评审放到上下文能跑通之后。

### 本次会话（2026-12-04 第九轮）：按站点调度宿主写，子上下文推进到第 790 步

**一、实现**

- `probe_events.py` 每条宿主写加上 `site=u64(x28)`（写发生时的 VM 指针）与 `ctx`（当前上下文 id，嵌套时取栈顶；不在任何上下文时为 null）。
- `vm_impl`：
  - 进入上下文时，先把该调用事件表里属于**这个 ctx** 的后续写预排到 `wsite[(ctx, site)]`；
  - 每个 handler 取指前应用 `wsite[(当前 ctx, 当前 ptr)]`；
  - 运行中处理到的写若 `ctx == 当前 ctx` 立即应用（它正发生在当前 handler 里），否则排到对应 ctx 的站点；
  - 上下文切 `sp` 也跟着 entry 走（内层 `0x100fc950`）。

**二、结果（有推进，但仍未对齐）**

| 指标 | 第八轮 | 本轮 |
| --- | --- | --- |
| `segbase=0xf72a0` 子上下文步数 | 927（`load32 0xd65f03c0`） | **3699**（`load64 0xd3d1e0`） |
| 首个寄存器发散 | 610（`r2` 栈槽） | **790**（`r1`） |
| 首个 handler/ptr 错位 | 792 | 792 |

- 610 处的 `r2` 已正确（`0x100fe028`）：站点调度把 `[sp+0x40]=0x2b0528` 这类“进入之后”的写放到了子 VM 执行到对应位置之前。
- 792 的错位根因不是跳转模型：`0x184818` 已按反汇编显式实现（`ne` 时 `ptr += 4 + sx16(imm)*4`，
  该字 `imm=102`，与 native 的 `0xf84bc-0xf8320-4=0x198` 吻合）；但**条件用的是 `r[a]!=r[b]`，本轮 `r[1]` 已经错了**。
- `r[1]` 在第 **789** 步由 handler `0x183a7c`（字 `0x411035`）写出：ours `0`、native 保持 `1`——**这是拟合模型的一个真实错误**，
  外段轨迹没覆盖到这条路径，只有子上下文暴露出来。

**三、下一步**

1. 用 `probe3.py` 式三钩子给 `0x183a7c` 采真值（字段/写入目标/写入值），修好后 `r[1]` 应保持 `1`；
2. 再看 792 的分支是否能跳到 `0xf84bc`，并把子上下文从 2899 步（native 去重长度）继续推进；
3. 每修一个 handler 都用「首个寄存器发散索引」做回归指标，避免再靠外段样本判断。

## Review Triage Log

- `medium` — 评审 diff 混入了另一张票（Entry 9）的未提交 `src/**` 改动，且 diff 自带的 NOTE 说「只覆盖本次会话」。属实：工作区本来就不干净（9 个文件是别的票的在途改动）。处理：本次只提交本票的两个文档文件，不碰 `src/**`；后续生成评审 diff 前先确认工作区干净。
- `medium` — 本票验收（独立解释器产出六个头、`run_impl.py` 与 `sign_offline.py` 逐字节一致）未达成。属实且已知：这是长期票的中间态，`status` 保持 `in-progress`，本次不标 `built`。
- `defer` — `story-hls-flv-404-410` 的故事/矩阵没跟上「只认头读」的契约变更；不在本票范围（Entry 9 的文档），已记入 deferred-work。
- `defer` — 同一故事的 AC 链接条数与计划不一致（8 vs 9）；不在本票范围，已记入 deferred-work。
- `low` — §124「下一步」写的是已完成的 thunk 解析，并把已拍板的路线重新抛回维护者。已就地更正为「已完成 / 待办是判定 44 个方法」。
- `low` — §124 写真实函数在 `0x28xxxx–0x2bxxxx`，计划写 `0x26f2xx–0x26f5xx`/`0x295xxx`。两处指的是不同对象（thunk 落点 vs 真实函数），已分别写明。
- `low` — 任务队列丢掉了 `0x186ce8`，且 `0x1803e8` 在第 5/6 条里标签不一致（宿主调用点 vs 上下文切换）。已补回 `0x186ce8`，并把 `0x1803e8` 写成「同一个 `blr x8` 调用点的另一条路径」。

- `medium`（第二轮）— 会话记录把「解释器可以沿用快照里的栈内存」当成结论，但没有新证据，且与 §123「栈是调用方帧、换输入布局会变」冲突，`run_impl.py` 仍停在 unmapped。属实：已改为「待验证的假设」，并写明仍未通过。
- `medium`（第二轮）— 「这 44 个方法都是小工具」只抽样了 3 个，其中 `0x295bcc` 还要读模块全局表（`adrp x9,#0x460000; ldr x9,[x9,#0xb08]`），而 §124 要求这类依赖单独上报。属实：已改为「只完成 3 个抽样、尚未分类完毕」，并把全局表依赖写进记录。
- `low`（第二轮）— 「655 次调用的第一个参数（self）全部指向栈」说法不准：`0x1804d4` 的 `x0` 是 thunk 的接收对象，真实函数拿到的是对象字段（`ldp x1,x8,[x0]; mov x0,x8; br x1`），且 57 次目标是 libc 桩。已改为「thunk 接收者在栈上」，并注明桩调用没有方法。
- `low`（第二轮）— 「同一条指令字 `0x67e0c91`（`0x180344`，即 call 指令）」把字、handler、`blr` 地址混为一处：handler 是 `0x180344`，`blr x8` 在 `0x1804d4`，同一段尾代码也从 `0x1802d4`/`0x1803e8` 可达。已分开表述，并声明「只有一种调用形态」不能由这一条字推出。
- `low`（第二轮）— `hosttable.py` 文档串写 6 列、实际 4 列；脚本也没进「关键代码与数据」和 `Verification`。已修文档串，补齐清单与两条复现命令。
- `low`（第二轮）— 评审 diff 的基线不是 HEAD（`lenses_ran` 那次提交被重复计入），工作区仍有 9 个别的票的 `src/**` 改动。属实：下一轮评审 diff 一律从 HEAD 取，且只在工作区干净或已排除他票路径时才生成。
- `low`（第二轮）— 第二轮会话记录被追加在 `## Review Triage Log` 之后，后续 triage 只能插到它前面。已把会话记录移到日志之前。
- `medium`（第三轮）— 「53 只写栈 / 25 碰全局」漏掉了 73 个只写堆的分组，合计只有 78/159，而「其余按对象模板实现」把 73 个会分配堆对象的方法折进了「栈对象拷贝」。属实：整段数据已撤回（见上节），不再保留这些数字。
- `medium`（第三轮）— 「159 个函数」不是函数数：只有 45 个是解析到的目标，114 个是 thunk 兜底；4 个兜底键（`0x18b99c/0x18be60/0x18bf5c/0x18bf78`）也不在 §124 的 thunk 区间。属实：已撤回「不是新函数」的说法。
- `medium`（第三轮）— `hosteffects.py` 用 `setdefault(thunk→real)` 把一个 thunk 当成一个函数，而 thunk 是 vtable 派发；同一数据里 `0x26f52c` 111 次 vs 46 次、`0x26f220` 23 次 vs 110 次。属实：脚本已改为同 run 逐次解析真目标。
- `medium`（第三轮）— 原来的 `cur["on"]` 是布尔不是调用栈，内层调用返回后外层写入被丢弃，`0x295a54` 这类多嵌套函数受影响。属实：脚本已改为调用栈。
- `low`（第三轮）— `0x1562020` 是十进制字符串误读（实为 `0x17d5a4`），且「全局表（哈希桶）」是推断不是测量。已随数据撤回。
- `low`（第三轮）— 分桶边界与说法不符：堆是 `<0x54000000` 不是 `0x50000000+`；`<0x468000` 含 `.text`，称 `.data` 属推断；接收窗口与栈重复计入。脚本已改为显式互斥分桶，文档随数据撤回。
- `low`（第三轮）— 效应数据来自 `hosttable.json`（另一 run），与本文件「跨运行会误报」自相矛盾。脚本已改为同 run。
- `low`（第三轮）— 第三轮会话记录又被追加在 `## Review Triage Log` 之后（第二轮刚修过同一处）。已移回日志之前，并在恢复时避免误替换日志正文。
- `low`（第三轮）— `hosteffects.py` 未登记进「关键代码与数据」和 `Verification`。已登记，但标注为「`resolved=0` 待修，暂不作为验收命令」。
- `low`（第三轮）— 标题「44 个方法的内存效应分布」与数据不符（分组键空间不是 44 个方法），任务队列也没写入「先做 25 个碰全局」的新下一步。已改标题为「数据已撤回」，并把新下一步并入队列。
- `high`（第五轮）— 文档称「每步把 `ptr` 写回 `x28` 槽」，但 `run_impl.py` / `compare_trace.py` 当时没传 `x28`，该分支是死代码；且「不维护槽导致 dispatch 用旧指针」不是本轮提升的原因。属实：已把 `x28` 接进两个驱动并保留每步回写；文档改为说明提升来自 callfx 重放、本 run 无宿主写命中该槽。
- `high`（第五轮）— `/tmp/callfx.json` 不是「全部写」：最外层窗口含嵌套调用，单窗口上限 200,000 写，call #8 撞上限，202,130 是截断下界；call #8 的窗口折进了子 VM（调用 9–914）的效应。属实：文档已改写口径，并明确 oracle 不能用于再入之后。
- `medium`（第五轮）— `0x180344` 同一块还有 `[sp+0x38]==r[w27] → 0x187b2c` 的第二分支，文档写成「否则照常 dispatch」。属实：文档已写明该分支未建模，代码内留注释。
- `medium`（第五轮）— `w24` 在代码里取的是拟合位域（`/tmp/perms.json` 全是 `const 31`），只是 930 次调用恰好都是同一个字 `0x67e0c91`。属实：已改成 `(w>>17)&0x1F` 的显式解码。
- `medium`（第五轮）— 「首个 handler 错位第 272 步」不准确：272 处 handler 两边都是 `0x1832c0`，差的是字指针与字。属实：文档改为「首个指针/字不一致」。
- `medium`（第五轮）— 「一致步数 271」与同表 272 的尺度不一致（0 起索引 vs 最后一致索引），与上一轮 245 也不是同一口径。属实：表格统一为 0 起索引，写成「272 条（索引 0–271）」。
- `medium`（第五轮）— `0xf72a0` 被称为「handler 落点」，实际是子 VM 的段基址/字指针。属实：已更正。
- `medium`（第五轮）— `snapshot.py` 按 `end-begin` dump，Unicorn 的 `mem_regions()` end 是闭区间，每个区少 1 字节；解释器把每区最后一字节当未映射。属实：已改为 `end-begin+1` 并重跑，栈 size 恢复 1,048,576。
- `medium`（第五轮）— `## Verification` 没有本轮的可复现命令（`compare_trace.py`、`probe_callfx.py`、`snapshot.py`），且仍把 51 当作真实函数总数。属实：已补命令与期望值，51 标注为 thunk `br` 可解析目标、161 为 vtable 解引用总数。
- `low`（第五轮）— 脚本清单把第四轮已引入的 `probe_calls2.py` / `probe_callwin.py` 记成本轮新增，且 `callwin.json` 未被正文引用。属实：已更正清单与引用。
- `defer`（第五轮）— `0x180344` 的 `[sp+0x38] → 0x187b2c` 分支仍未实现；当前轨迹未命中，留到「上下文栈」之后处理。
- `high`（第六轮）— 「SDK 的这一个方法把 VM 反复调起 20 次」不准确：`phases.json` 只按最外层调用归属，`0x2a80a4` 自身体内没有进入 VM 的调用；20 次由窗口内更深层函数发起。属实：文档改为「在 `call#7` 窗口内」，并发起函数标注为未定位。
- `high`（第六轮）— 「rf 复现 ⇒ 嵌套」不成立：`0x100fe108` 出现 5 次而非 2 次，且 entry 9–14 是 6 条完全相同的连续 entry（同一 `rf`、同一 `cell`），只能是串行复用。属实：文档区分了 343→4292 的挂起/继续与串行重复，并把验收改为 entry/exit 配对。
- `medium`（第六轮）— 「callfx 把 1.5M 嵌套 VM 写折叠成一次重放」错：callfx 该条被 200,000 上限截断，1,507,501 来自 `phases.json`。属实：文档改为 callfx 截断、完整量在 phases。
- `medium`（第六轮）— 把入口 32 个寄存器/10 个槽当「入口状态」：`0x17DB80 str xzr,[x12]` 会清零，读数是清零前的栈残留。属实：文档只把 `segbase/rf/fp/cell` 当可靠值。
- `medium`（第六轮）— `0x17DB70` 不是函数入口，prologue 在 `0x17DAFC`，`x30` 来自 `[x4]` 指向的结构。属实：文档已改写。
- `medium`（第六轮）— epilogue 引文起点错：三条指令在 `0x187B40/44/48`，不在 `0x187B2C`。属实：已标注具体地址。
- `medium`（第六轮）— 写相位被写成一次 `pre→vm→post`：实际是 `pre` 后接 16 组 `vm→post`（33 段）。属实：文档已写清。
- `medium`（第六轮）— `## Verification` 未登记 `probe_vmentry.py` / `probe_rf.py` / `probe_phases.py`；「关键代码与数据」未收录。属实：已补命令与清单。
- `low`（第六轮）— 调用编号口径不一致（第五轮 `#8`、第六轮 `#7`）。属实：统一为 0-based 并注明。
- `low`（第六轮）— 「第 271 步之前」与「索引 0–271」不一致。属实：已改为「索引 0–271」。
