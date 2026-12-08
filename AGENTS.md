<!-- bmad:context -->
<!-- Verified 2026-11-04 against HEAD (new single points: localStore / pagedLoader / reportFailure / platformSearchSources / episodePickerPort / cloud function entries). Managed by bmad-project-context; edits inside this block are replaced on refresh. Keep anything you want preserved outside the markers. -->

## IIROSE-MEDIA-WEB

注入 https://iirose.com/（蔷薇花园）聊天站的媒体点播插件。Preact + TypeScript + Vite 库模式，产出单文件 UMD `dist/bundle.js`（CSS 由 JS 注入）。无 lint；自动验证 = `npm test`（vitest + jsdom，`src/**/*.test.ts`，测试文件里不写 JSX）加 `npm run build`（`tsc -b && vite build`，**不跑测试**），两者都要过。

## Policy

- 包管理只用 npm（`package-lock.json` 为准）。
- 提交直接进 main，不开分支。
- 完成并验证（测试、构建通过）的改动提交后**自动推送**到 `origin main`，不必再问维护者；推送会触发 CI 部署到线上。
- 运行时验证需要 iirose.com 测试账号：凭据存放于本机 `.secrets/`（已 git-ignore，绝不入库）；该目录不存在时向维护者索取。凭据绝不写进代码、文档或提交。

## Where things are

- 入口：`src/main.ts`，**运行在 `messages.html` iframe 上下文**（`#mainContainer` 在 iframe 内，顶层文档只有 `#mainFrame`）；油猴调试 `@match https://iirose.com/messages.html` + `@require file://` 指向本地 `dist/bundle.js`。
- 运行时验证流程已固化为 skill：`.opencode/skills/iirose-plugin-verify/`（SKILL.md 入库，其余 agent 工具链不入库；登录、进房、注入、验证的完整步骤）。Claude Code 经本机软链 `.claude/skills/iirose-plugin-verify` 共用同一份；注入方法按工具链区分，见其 `scripts/inject.md`。
- UI：`src/page/`（Preact 组件树）。
- 新增音乐平台需同步三处：`src/platforms/`（平台类）、`src/Api/`（API 客户端）、`src/settings/`（平台设置），类型放 `src/types/`。
- 宿站交互（WebSocket 媒体、消息）：`src/iirose_func/`。
- 出网请求走 `src/environment/Environment.ts` 选定的腾讯云 SCF CORS 代理（`ap-guangzhou` / `ap-hongkong`，ipinfo.io 判 CN/Global，24 小时本机缓存）；改 API 层时注意 fetch 是否需要过代理。
- 本机键值只经 `src/storage/localStore.ts`（`readString` / `writeString` / `readJson` / `writeJson` / `removeKey` / `tryReadString`）；生产代码里不应再出现 `localStorage.` 直连，键名与落盘格式由调用方决定。
- 失败提示统一走 `src/tools/reportFailure.ts`（`reportFailure(error, fallback?)`）；网易云节点切换与同因去重仍在 `SendFetch.neteaseRequest`，不要在平台层另写一套 catch + `ShowMessage`。
- 分页结果编排在 `src/page/MainAppContainerServices/pagedLoader.ts`（`showPage` 命中缓存 / `showLocalList` 整表切片 / `loadPage` 翻页 + 票号）；`splitByPage` 全仓只有 `src/platforms/shared/splitByPage.ts` 一处。
- 点歌台的「平台 → 范围 → 取数动作」集中在 `src/page/platformSearchSources.ts`（放在 page/ 而不是 platforms/：它依赖各平台的 Service，platforms 不该反向依赖 page）；`mainAppCategories.ts` 只做映射。
- 平台层要弹选集面板时用 `src/platforms/episodePickerPort.ts` 的 `openEpisodePicker`，不要 import `page/components/episode-picker`；视图层在模块加载时用 `setEpisodePickerOpener` 注册实现。
- 云函数侧：`cloud/cors-anywhere/app.js`（CORS 转发：本地 `OPTIONS` 204、`X-Proxy-Content-Length`、`maxBytes`/200 截断保护、GET/HEAD 跟随 ≤5 跳与 `X-Final-Url`、公网 SSRF 拦截、B 站 412 重试）与 `cloud/bundle/app.js`（gzip 响应）都随仓库维护，分别用 `scripts/deploy_function_package.py` / `scripts/deploy_scf.py` 部署；文档见 `docs/deployment/tencent-cloud-functions.md`。
- **直链 `@` 点播链路**：`src/input-behavior-module/InputPlatformAnalysis.ts`（`buildDirectMediaData` 统一组装、`directMediaBlockedMessage` 三类拦下提示，共享 8 秒预算 `DEFAULT_MEDIA_PROBE_TIMEOUT_MS`）→ `src/tools/UrlExtractor.ts`（短链仅白名单 `b23.tv` / `163cn.tv`、不支持格式/MIME 拦截、无扩展名 `HEAD` → `Range: bytes=0-0` 降级、补齐宿站 `#ext=.xxx`）→ `src/tools/parseMediaMetaData.ts`（音视频/M3U8/FLV 探测与共享工具 `parseHttpUrl` / `parsePositiveInt` / `isAbortLikeError` / `createTimeoutSignal`；`getM3U8Duration` 无 `ENDLIST` 仍累加，6 小时直播 `21600s` 只留给直链）→ `src/tools/containerMetadata.ts`（零依赖 `Range` 读头 ≤256 KiB / 尾 ≤64 KiB 解析 MP3/MP4/M4A/FLAC/OGG 标签与封面，仅头读回调 `onGone`）→ `src/tools/directMediaMetadata.ts`（标题/作者/码率瀑布流与显示文本清洗截断）→ `src/tools/directMediaCovers.ts`（三态默认 HTTPS 封面与配套深色卡片颜色）→ `src/tools/directMediaPreview.ts`（零内部运行时依赖：音频内嵌封面解码与跨域视频/HLS 本地抽帧，居中裁正方形按 240→96px 阶梯压至 ≤ 10 KiB `data:image/webp;`，单次封顶 3 秒）。
- 浮窗（播放进度、收藏随机）共用 `src/page/components/floating-panel/` 的样式常量与无状态组件（外框、头部、按钮、拖动手柄、事件隔离）；改两窗外观时改这里，不要在单个浮窗里另写一套。
- 外观令牌唯一来源是 `src/page/components/floating-panel/tokens.ts`（DESIGN.md frontmatter 的落地）：颜色导出**浅深成对的完整 Tailwind 类串**（如 `deskSheet = "bg-[#FBFAF7] imw-dark:bg-[#1C1A18]"`），另有字号/圆角/间距、`deskFocusRing`（2px ink 外圈 + 2px 间隔）与内联 SVG 图标 `DeskIcon`。组件只拼令牌，**不得裸写颜色 / `rgba(` / `themed*` / `accentVar`**；需要新颜色先加令牌。
- 结果区组件键（`src/page/components/media-card-container/`）：曲目表 `TracklistRow` / `TracklistHeader`（桌面七列、手机五列：封面 / 标题 / 时长 / 收藏星 / 点播，收藏星和点播钮各 40px；手机没有操作条，网格卡首点只显示「点播」胶囊、再点才点播；歌单/专辑内页前加勾选列，桌面 8 / 手机 6，列模板 `selectableTrackColumns`）· 多选 `SelectBox` / `SelectionBar` · 音乐网格 `MusicTile` · 视频卡 `VideoTile`（时长胶囊 / 直播徽章）· 专辑歌单行 `CollectionRow` · 内页头 `CollectionHeader` + 顺序菜单 `OrderMenu` · 收藏星 `FavoriteStar` · 状态 `StateMessage` / `Skeletons` · 容器 `ResultsArea`（Promise 状态机 + 形态派生），共用 `Cover`（https 升级 + onerror 回退）与纯函数 `mediaFormat.ts`。新增结果形态改这些文件。
- **加载骨架和结果平齐**（`media-card-container/Skeletons.tsx`）：骨架行共用真行的外框 `rowBox` 和列模板（内页可勾选时同样多出勾选列，电台只有台标、台名、点播列），骨架卡照搬 `MusicTile` / `VideoTile` 的文字区结构（视频标题按两行留位）；每行文字里写一个透明汉字撑行盒，色条压在中间，不要换成定高色条（中文落在后备字体上，行盒高度不同，网格第二排会错几像素）。卡片副行 `typeVideoMeta` 的行高写死成像素（桌面 17 / 手机 15）：不写的话 UP 主名全是英文时那一排矮 3px，写成倍数的话音乐卡副行里 12px 的时长会把行撑高。表头和「最近点播」在结果区进场动画块外面，加载中也在；骨架换成结果只淡入（`imwFadeIn`），不再上移 8px。改行、卡或骨架后跑 `node scripts/verify/skeleton.mjs`（桌面与手机，音乐 / 视频的列表与网格，逐格量位置）。
- 专辑/歌单的「全部播放」走 `NetEasePlatform.playCollectionAll`（内页头 → 插件自有 `OrderMenu`），**不经宿站 `buildSelect2`**，因而不需要跨弹窗 `setTimeout(300)`。
- 展示与判定纯逻辑：`nowPlaying.ts`（房间正在放的 1s 只读轮询与退订）、`roomSupport.ts`（房间是否支持点播的唯一出口，灰化与提示都问它）、`mediaFormat.ts`（列表 / 卡片形态派生，不碰 DOM）。
- **内页头通用于三类内页**：专辑 / 歌单（`innerCollection`，带曲目数与「全部播放」）与多 P / 多集（只有 `innerPageSource`，只有返回 + 名称 + 分页，`CollectionHeader` 的 `onPlayAll` 不传）。手机没有键盘，返回钮是多 P 内页唯一的出口；`‹ 返回` / `Esc` / 宿站返回键都走 `switchToOutFromMultiPage`。
- **点播历史**：`src/history/RequestHistory.ts`（`imwRequestHistory`，按房间记录、节流写盘、默认页只迁移一次）；音乐模式未搜索的首屏列「最近点播」（`RecentService`）。
- **收藏模式的过滤面**：来源 3 档（全部 / 网易云 / B 站）× 范围 4 档（全部 / 单曲 / 歌单与专辑 / 视频，`FavoriteRange`，歌单与专辑合并查两类记录）；输入即过滤走 `filterLive`（不发网络请求，内页开着时先回外层）。`FavoritesService.restored` 缓存记录到 `PlatformData` 的还原结果（键 `账号|主键@更新时间`，超 500 条清空），过滤只读本地、不重复探测分 P。
- **主面板窗口模式**（`panelDisplay: "full" | "window"`，默认全屏）：`src/page/components/panel-window/`（`geometry` 纯函数、`PanelWindowPlacement` 管存档 `imwPanelWindowRect` / 视口监听 / 手势并命令式写容器 `style`、`PanelWindowChrome` 标题栏与八个抓取区）；开合与窗口态在 `src/listener/panelPresence.ts`（输入模块和层级栈共用，含 `isHostTextTarget`）。实际是否按窗口显示 = 设置开启 且 视口 >768px 且放得下「800×520 + 两侧 12px」，否则自动全屏，选择和存档都不改。手势结束才写盘，视口变化只改显示；拖动不重渲染 `MainApp`。body 拦截只在全屏态（`applyHostCover`），窗口态由容器上的 `IMCActiveEventHandler` 隔离。全屏和窗口共用一套开合：从胶囊展开、缩回胶囊，全屏原地盖住页面，不滑动，也不推走宿站聊天区。页头的最小化钮在窗口态用容器状态类隐藏（窗口态只留标题栏那个）。
- **常驻胶囊**（全屏、窗口、手机都有）：`panel-window/PanelDock.tsx`（body 独立根 `#imw-panel-dock-root`、z 90009，事件 `stopHostGestures`，500ms 轮询加视口事件跟随 `#moveinputDisplay`；定位纯函数在 `dockPlacement.ts`，量取与存档在 `dockMeasure.ts`）。只要面板没开着就显示（`!mainAppDisplay`，刷新后也在；设置「点歌台入口」选了「只用双指下滑」时不显示，见下面「点歌台入口」）；点它走 `ShowHideMainApp`，所以首次点击才初始化 `MainApp`。面板上没有 X，只有最小化钮（窗口在标题栏、全屏在页头）；任何方式收起都回到胶囊。胶囊默认在输入框左上方，缺输入框时底部居中；可拖动（存档 `imwPanelDockPosition`，松手才写盘），底缘不能越过输入框顶边，输入框移动或视口变化只改显示。松手时离可停靠范围的边缘不到 24px 就吸附并存 `edge`（角落按左右算；下边是输入框上方那条线）。
  - **胶囊和粘连是同一条 SVG 轮廓**（`[data-imw-dock-shape]`）：`dockLiquid.ts` 的纯函数 `dockShape` 按「边、位置、展开程度」算出轮廓和内容摆放，`dockPainter.ts` 用一个 rAF 循环驱动展开、落定、尖头三个动画，把两者同帧写进 DOM；DOM 上的胶囊是透明的，只放文字和图标。不要给它加底色、边框色或 `box-shadow`，也不要再用 CSS 管形状和收起（`app.css` 里已经没有胶囊规则）：之前胶囊和粘连是两个形状，靠 CSS 和 TS 各写一遍对齐，反复露出方角和凹陷。断开后的两个尖头单独一条路径（`[data-imw-dock-tips]`）：它们和胶囊重叠，放进同一条路径的话，绕向相反的地方会被抠出一个洞。投影统一放在外层 `filter: drop-shadow`。
  - 数据只单向流动：几何算出尺寸写给 DOM，不从 DOM 量回胶囊的宽度。尺寸、内边距、字号、图标大小和圆角都由 `dockMeasure.ts` 的 `dockMetrics` 和 `dockShape` 给，写成内联样式，胶囊和按钮上不要加 `h-9`、`px-3`、`gap-2`、`text-[13px]`、`size-5`、`rounded-*` 这类工具类（Tailwind 带 `!important`，会压过内联样式；`h-full`、`w-full` 没问题）。靠边那一侧的圆角是直的，否则靠墙的角点不到。范围一律用 `dockSize`（按展开宽度）算：胶囊被拉长或收起时 `offsetWidth` 会变，按它算范围会跟着抖。`left/top` 始终是展开时的左上角，存档也是它，收起和落定只是 `translate`。
  - 收起：左右只露 `peek`，上边缩成圆钮再藏 8px，上下都以中心为基准展开，图标在看得见的那一段正中；悬停（只在 `hover: hover` 设备）、按住或键盘聚焦（`:focus-visible`）展开；触屏也收起；减少动态效果时直接到位、没有拉丝。**下边不粘**，只是图标圆钮：`#moveinputDisplay` 占满整条底栏，灰框 `#moveinputBubble` 只是其中会随打字变长的一段，贴上栏顶会悬空，贴屏幕底又进了输入区（维护者决定不做）。
  - **蜂蜜拉丝**：往外拉时胶囊中心始终 1:1 跟手（不要加阻尼或追赶，维护者试过，会跟不上手指），粘只表现在形状上，丝先粗后急细，离开 56px 断开，两端尖头各自缩回；松手前没断就弹回。验证跟手要量 `getBoundingClientRect`，读 `style.left` 看不出滞后。改胶囊后跑 `node scripts/verify/dock.mjs` 做真站回归（贴边收起、轮廓的凹陷和方角、拉断时有没有洞、靠墙的角点不点得到、跟手、侧栏、浅深主题、桌面与手机尺寸），需要先 `npm run build` 和已登录的 profile。
  - **点歌台入口**（设置「聊天框」组，`panelEntry`，四选一，默认 `pillSwipe`）：胶囊 + 双指下滑 / 胶囊 + 双指下滑只收起 / 只用胶囊 / 只用双指下滑；没有「两样都没有」（手机上会没有入口）。没有触屏的设备（`settings/pluginSettings/touchScreen.ts`：`maxTouchPoints > 0` 或 `any-pointer: coarse` 才算有）只给两档、换说法：显示胶囊 / 隐藏胶囊（Alt+S / @词 打开），存档仍是四个值，只影响文案和选择框，不参与下面的判定。判定只有 `settings/pluginSettings/normalize.ts` 的 `panelEntryShowsPill`、`panelEntryAllowsSwipe` 两处：双指下滑在 `Gesture.handleTouchStart` 按档位和 `isPanelOpen()` 放行，不放行就不挂 touchmove；胶囊在 `MainAppControlLayer` 的 `syncDock` / `startGrow` 按档位挂卸，`PluginSettings.onPanelEntryChange` 让改动立即生效。没有胶囊时开合从胶囊本该在的位置（`restingDockSilhouette`）的中心点长出、缩回那个点，没有交接。真站回归：四档切换跑 `node scripts/verify/entry.mjs`（手机尺寸、CDP 双指，再加桌面无触屏两档）；`dock.mjs`、`grow.mjs` 每次启动把档位写死成默认，不吃 profile 里残留的档位。
  - 胶囊一按下就捕获指针，捕获后点击可能落在外层，所以打开写在外层 `onClick`，别挪回按钮上。
  - **面板从胶囊长出来**（`panel-window/panelGrow.ts`，维护者在试玩页选定的方案 A）：只裁不缩，打开时容器露出的范围（`clip-path`）从胶囊露出的那块（`dockSilhouette`，悬停时是展开的胶囊，Alt+S 时是收起的 peek）长到面板矩形，收起反过来缩回收起的胶囊；胶囊在窗口范围外时露出的那块靠 `translate` 挪过去，长到最后归零。另有两个跟着形状走的 fixed 元素：上层 `deskSheet` 底盖住还没浮现的内容，下层是投影。停稳后容器上的内联样式和这两个元素全部清掉，`app.css` 的容器规则里没有过渡、位移和缩放。和胶囊交接：打开时胶囊留到动画结束才卸载，期间 `inert`（双击不会落到刚露出的「点播」钮上）；收起时胶囊以 `entrance: "handover"` 藏着挂上，最后淡入。终点那一帧要先画出来、下一帧再清：收起的曲线越走越快，同一帧清掉会让最后两成一下子没了。改开合后跑 `node scripts/verify/grow.mjs`（起点、终点、停稳状态、减少动态效果、全屏 / 窗口 / 手机、「只用双指下滑」从中心点开合、交接与双击，并打印帧间隔）。**改开合时长后必须重跑它**：脚本里跟时长有关的检查一律冻帧（`freezeWhen`）或按时长推算，不要写死毫秒数——12.8 把 450ms 改成 100ms 后，「交接冻帧」和「双击隔 90ms」两项都悄悄变成测不到东西（第二轮复盘）。
- **面板内浮层层级单点调度**：`src/page/components/desk/overlayLayers.ts` 登记层（`deck` / `order` / `source` 互斥，`inner` 下一档，`episode` 独立根），`Esc` 与宿站 `Utils.backward` 只问「最上层是谁」，每按一次只关一层；焦点规则走 `desk/focusTrap.ts`。**新增面板内浮层必须登记一层**，不要再用 DOM 探针或自管 `document` 捕获监听。
- **网易云歌单/专辑内页分段加载**：`src/platforms/CollectionSegments.ts` 按 `trackIds` 每 100 首一段取详情，翻到已加载的最后一页即预取下一段、并发去重、失败段单独重试、离开内页即 abort；加载器存进模式快照并配每模式 ticket（迟到结果作废）。内页的 `allMediaData` 切片现在只剩 B 站多 P。
- **内页多选**：选中按绝对位置记，跨页、跨模式保留；离开内页 / 新搜索 / 换来源 / 换范围时清空，点播只在真正 `"sent"` 后才清。`playSelection` → `guardedRequest(..., ':selected')` → `NetEasePlatform.playSongIds`（与选集面板共用）；`SelectionBar` 原位替换 `RoomDeck`，不新增浮层层级。
- **点播反馈统一走 `src/playback/RequestGuard.ts` 的 `guardedRequest`**：所有手动点播入口（行、卡、收藏、电台、整张播放选定顺序后）都包它——同一条目进行中再点无效，按钮「点播中」转圈到第一条 `&1` 点播报文发出（`Socket.observe` 里的 `noteMediaSent`）即恢复，**没有冷却、没有「已点播」态**；平台函数要把发送过程的 Promise 返回出来（返回 `void` 的入口按「弹菜单 / 选集」放行，不显示点播中）。成功确认是面板内 `DeskToast`，失败仍走宿站 `ShowMessage`。新增点播入口记得接守卫，别直接调平台函数。
- **批量点播进度**：整张正序/乱序与选集多选用 `src/playback/BatchProgress.ts` 的 `startBatch` 拿句柄，`finalODSONG(ids, batch)` 逐首 `step()`、每首发送前查 `batch.cancelled`；句柄带 `signal`，`stopBatch` 永久 abort（卡片收起后仍有效）。`neteaseRequest` 第 5 参 `signal`：外部中止静默返回 null，不切节点、不提示。`sendSongs` 每 100 首取一段详情边取边发，逐段 / 逐首查停止；段失败即停并校正总数；返回实际发出数，summary 档已发总结且实际数 < N 时 `runBatchAnnounce` 补发一条校正（「已取消，未提交曲目」/「已停止，实际提交 X / N 项」）。浮窗 `BatchProgressStack` 挂 body 独立根 `#imw-batch-progress-root`（z 90008），关面板仍在。
- **底部条**：`src/page/components/room-deck/`（`RoomDeck` 桌面三栏 / 手机迷你条 / 展开层、`DeckProgress`、`ModeToggle`、`useDeck`），DOM 钩子 `data-imw-deck="room|mini|sheet"` 与 `data-imw-deck-requester`。桌面左右栏 280 / 260px，底部条自身宽度 <816px（容器查询，全屏时等于视口 <900px，窗口变窄时也生效）收窄到 190 / 210px，给中栏进度轨留宽度。宿站没有歌手字段，点播者行只写「某某 点播」/「由你点播」，不要写成「歌手 · 某某」。
- 主面板配色跟随宿站主题：`.IIROSE_MEDIA_CONTAINER` 打开时写 `data-imw-theme="light|dark"`，深色样式用 Tailwind 自定义变体 `imw-dark:`（注册在 `src/app.css`）；点歌台是「纸/墨/蔷薇红」——`paper` 主区、`rail` 竖栏、`sheet` 抬起面，蔷薇红表示「点播」「房间正在放」「勾选与主按钮 / 分段选中」三类强调（其余只用墨色层级），平台品牌色只做 7px 来源圆点，从不整片铺底。宿站侧栏的进度入口与播放开关行（`src/app.css` 的 `--imw-entry-*`）同用一套蔷薇红。
- `src/app.css` 只放 Tailwind 无法表达的东西：@keyframes、mdi 图标 `::before` content（反斜杠不能进 class 名）、JS 切换的状态类（`ShowIIROSE_MEDIA_CONTAINER`）、宿站元素选择器、动效基线（base 层默认过渡与 `--imw-fast/base/slow` 档位；按下反馈用 `floating-panel` 的 `deskPress`）；其余样式一律写进组件的 Tailwind 类，**不要新增 SCSS**。

## Running and verifying

- `npm run dev` 是 `vite build --watch`，不是开发服务器——本插件没有可独立运行的应用。
- 运行时验证流程：构建 → 浏览器打开 iirose.com 加载 bundle → 每次改完刷新页面检查；点胶囊、桌面 Alt+S 或手机双指下滑呼出 UI。常用回归已写成脚本：`scripts/verify/` 下的 `dock.mjs`、`grow.mjs`、`entry.mjs`、`skeleton.mjs`、`results-area-acceptance.mjs`（先 `npm run build`，用已登录的持久化 profile，同时只能跑一个）。
- 调试在热推列表随机选房间；部分房间不支持艾特音乐，这是房间差异不是插件 bug。

## Conventions that differ from defaults

- `react`/`react-dom` 由 tsconfig paths 映射到 `preact/compat`——直接 import 'react' 即可，不要安装真正的 react 包。
- 样式统一 Tailwind v4 任意值类（如 `max-[768px]:hidden`、`[grid-auto-rows:max-content]`）；移动端响应式断点统一使用 `max-[768px]`；点歌卡片网格行必须保持 `max-content` 自适应，否则按钮会被 `overflow:hidden` 裁掉（曾出过此 bug）。
- 图标一律自包含方案：点歌台外壳与结果区用 `tokens.ts` 的 `DeskIcon`（`currentColor`，DESIGN.md 的 symbol 路径），浮窗（播放进度、收藏随机）用 `floating-panel` 的内联 SVG 组件；仍有 mdi 字形的位置（宿站选择框里的设置图标）加 id/类 + `src/app.css` 写 `::before { content:"\F0xxx"; font-family:"md" }`；**不要借用宿站 `mdi-*` 类**（宿站样式表里未必有该类规则，且没有 `font-family:"md"` 兜底会渲染成无字形——关于图标曾因此消失），也不用 emoji。
- 点歌台外壳布局与触控目标约定（取代旧「Row 1–4 顶栏」）：
  - 桌面 >768px：左侧 84px 竖栏（品牌标 + 音乐/视频/电台/收藏 + 弹性空白 + 设置/关于，选中项抬到 sheet 底 + 1px 细线环 + 左缘 3px 蔷薇红竖条）+ 主列（页头 → 搜索栏 → 范围行 → 结果区 → 底部条）。页头、搜索栏、范围行用 36px 左右边距。
  - 手机 ≤768px（`max-[768px]`）：单列——页头 → 搜索栏 → 范围行 → 列表 → 迷你条 → 五项底部标签栏（音乐/视频/电台/收藏/设置，关于并入设置）；搜索栏与列表左右 16px，页头与范围行 20px。
  - 搜索栏是面板内联输入（来源切换器 → 竖分隔线 → 放大镜 + 输入区 → 键位提示 → 墨底「搜索」），提交仍走 `SearchBar.onSubmit → changeSearchKeyword → searchAction`；来源切换器点开是插件自有下拉菜单 `SourceMenu`（不是原生 `select`），键位提示：未聚焦且空 `/`、聚焦且空不显示、有内容 `Enter`，手机只留来源简称 + 输入区（16px 防 iOS 放大）；桌面打开面板自动聚焦、手机不聚焦。输入光标用 `deskSourceCarets` 跟随当前来源的品牌色（与 7px 圆点同色），只有没有来源色时（收藏「全部」）才退回 `deskCaret` 的蔷薇红——不要在输入框上写死 `deskCaret`。
  - 范围行：左为范围标签（`role="tablist"`、方向键移动、选中项 2px 墨色下划线压在行底线上），右为视图切换（`ViewToggle`，**常驻**，只有一种视图的范围灰色锁定并提示，不要再让它消失）与等宽分页 `01 / 28`；手机标签区可横滚、右侧固定。
  - 手机端所有可点目标 ≥44px（视觉可更小，用 `max-[768px]:h-11 max-[768px]:w-11` 外扩），断点一律 `max-[768px]`（宿站 iframe 有 1.13–1.19 倍缩放）。
  - 六种模式各自保留关键词、范围与页码：切模式先快照现场再恢复，**不要用「切模式即重置搜索词」**的老写法。

## Known pitfalls

- 腾讯云 SCF 的函数 URL 网关会把请求头 `Accept-Encoding` 改写成 `identity`：按它协商压缩永远不命中，前端入口只能默认发 gzip（明文诊断用 `/bundle.js?plain=1`）。
- B 站按 UA 分流且两个接口偏好相反：`x/web-interface/view` 用浏览器 UA 会 412、用 `curl/*` 正常；`wbi/search/type` 反过来。不要统一改 UA，代理只在真的吃到 412 时用 `curl/8.14.1` 重放一次（`cloud/cors-anywhere/app.js`）。
- 云函数代码包只放实际用到的文件：`Cors-Anywhere` 历史上带着 8.2 MB 无用 `node_modules`（express/jade 等），清掉后包从 1.9 MB 降到 3.3 KB、冷启动明显变快。
- 网易云新增/修改端点必须走 `SendFetch.neteaseRequest`（节点切换、5s 超时、失败提示的唯一入口）；照 B 站写法自己拼 `${this.cors}` 会叠成双层代理前缀，并把失败退化成静默空列表。风控码（`-462/-460/460`）、HTTP 433 与超时各自归类，重试过程静默、全节点失败才提示一次；批量端点（逐曲歌词）失败按同因 10 秒窗口去重，否则一次点播会刷出上百条提示。
- 首次注入会弹插件自己的用户协议（宿站 `#syncAlertHolder`），挡住一切交互——先点它的「确定」。
- 宿站输入框（`#syncPromptHolder` 等）是 jQuery 体系：合成 DOM 事件无效，自动化必须用真实键盘事件（Playwright `type()`/`press()`）。
- 宿站弹窗关闭后残留全屏遮罩（`#syncHolderOutside` 不自清理、`#syncHolder` 常显），会拦截真实鼠标点击——自动化点击页内元素前先移除/隐藏它们。
- 宿站 `messages.html` iframe 存在 1.13~1.19 倍视口缩放：物理宽度 390px 对应 iframe 465px，412px+ 对应 470px~512px；移动端响应式断点必须使用 `max-[768px]`，禁止单一依赖 `max-[490px]`（否则大屏手机会回退桌面布局并导致文字折行）。
- 宿站 `buildSelect2` 弹窗流转与 fadeOut 冲突：确定点击后宿站**先同步执行业务回调，紧随其后立即触发 `fadeOut(speed250, () => selectHolderBox.empty())`**，若在回调里同步唤起下一个弹窗会被后续 `fadeOut` 清空——跨弹窗流转必须包 `setTimeout(..., 300)`。`IIROSEUtils.buildSelect2` 是纯透传，只服务取值类单选：设置 / 关于的选项，以及网易云 `buildSelect` 的一级菜单（正序 / 乱序 / 选集点播）。宿站原生多选会丢失点选顺序，**不要往里加多选补丁**。
- **选集是插件自有面板**（`src/page/components/episode-picker/`：有序多选、序号徽章、正序/乱序、`点播所选`），入口 `openEpisodePicker`（body 独立根 `#imw-episode-picker-root`、`z-[90010]`、层栈 `episode` 层）。调用点：`BilibiliPlatform.selectEpisodes`、`AllVideosPlatform.selectEpisodes`、`NetEasePlatform.selectEpisodes`（`MLOD`/`AOD` 的 `select===2` 委托它）。不经 `buildSelect2`，也不需要跨弹窗 `setTimeout(300)`。
- 输入框 `@` 链接拦截防泄露：拦截必须在 `moveinputDo` 最前端**同步清空输入框并中断原生发送**，再进入异步 URL 重定向与直链嗅探；不可在异步期间保留输入内容，否则用户连按回车或异常放行会导致链接以私聊或公聊文字误发。
- 混合内容安全与封面 HTTPS 升级：宿站运行在 HTTPS 上下文，第三方 API（如网易云）返回的封面常为 `http://` 形式，会触发浏览器 Mixed Content 拦截导致图片破损；渲染封面必须先做 `src.replace(/^http:\/\//, 'https://')` 安全升级，并挂载 `onerror` 平滑回退到自包含矢量图标。
- 插件**不带 Tailwind preflight**：`border-solid` 加单边 `border-b` 会让其余三边落到浏览器默认 3px（曾画出灰框）。边框基线由 `app.css` base 层补（`border: 0 solid currentcolor`），新增独立根节点（浮窗、面板）要把它的 id 一并加进那条选择器与 `box-sizing` 规则。
- **动效基线**：`app.css` 的 base 层只给默认过渡（颜色/透明度/阴影/缩放，120ms，`--imw-fast/base/slow`），**不要再写通配 `transition: all`**；Tailwind v4 的 `scale-*`/`translate-*` 是独立属性，过渡要写 `scale`/`translate` 而不是 `transform`；按下反馈用 `deskPress`，减少动态效果时要关缩放与位移。
- 网易云歌单详情的 `tracks` 在部分网络 / 未登录时只给前 10 首，**完整列表以 `trackIds` 为准**（选集面板用 `NetEasePlatform.playlistSkeleton` 先按 id 立刻列出，再经面板的 `enrich` 钩子由 `fetchSongDetailsPooled` 每批 100 首、4 路并发在后台补歌名，关面板即中止）；新写歌单相关逻辑别只读 `tracks`，也别在打开面板前同步等全部详情（万首歌单会卡很久）；列表超过 200 行时面板分批渲染（`RENDER_BATCH`）。
- 宿站控制台日志陷阱：宿站会把 `&1` 媒体播放事件以 `m__4@0>...` 卡片形态打到控制台（来自宿站自身脚本，非插件日志）——**不能**凭该日志判断「点歌卡片已发送」；`Socket.sendMessage`（公聊文本/总结消息）则完全没有控制台日志。判定消息是否真的发出/渲染，必须查聊天区消息流 DOM（`div.msgholderBox`，取 children 最多的容器看末尾子块）——spec-announce-batch-scope 真机验证曾两次把「正常抑制」误判成「summary 失效」皆因读日志不读 DOM。
- Playwright 自动化注入纪律：验证前必须 reload 后**只注入一次** bundle——重复注入产生双实例（`.IIROSE_MEDIA_CONTAINER` ×2），两份模块级窗口状态（Announce 的 forceDepth/快照栈等）互相独立，行为不可复现地错乱；注入前先断言 `document.querySelectorAll('.IIROSE_MEDIA_CONTAINER').length === 0`，需要换 bundle 版本时先 reload 再注入。
- **直链双封面隔离与宿站 `http` 前缀拼接**：`Socket/Media` 的 `&1` 播放报文对 `cover` 做 `substring(4)`、宿站再无条件补回 `"http"`（驱动播放头像与房间歌单），**严禁把 `data:` / `blob:` 放进 `MediaData.cover`**；≤ 10 KiB WebP 预览图只进 `MediaData.cardCover`（仅聊天卡片 `m__4` 使用），`cover` 恒为 `directMediaCovers.ts` 的稳定 HTTPS 封面。
- **宿站直链分发尾缀必须是 `#ext=.xxx`**：`Utils.getUrlFileType` 会剥离普通 `#` 片段，只有 `#ext=.m3u8` / `#ext=.flv` / `#ext=.mp3` / `#ext=.ogg` 生效（`#.m3u8` 无效；`.opus`/`.oga` 在视频房未补 `#ext=.ogg` 会误入 `<video>` 弹黑框）。预存普通 `#` 片段由 `buildPlaybackUrl` 剥离后再补 `#ext`（用户自带 `#ext=` 尊重原样不覆盖，无后缀 MIME 推断出 opus 同样补 `.ogg`；`link` / `&1` 的 `o` 仍保留用户原始 URL 含片段）。
- **腾讯 SCF 代理网关陷阱**：函数 URL 网关会把 `HEAD` 的 `Content-Length` 改写为 `0`（前端必须优先读 `X-Proxy-Content-Length`），且上游无 `Content-Disposition` 时广州节点会注入裸 `attachment`（解析文件名须忽略不含 `filename`/`filename*` 的值）。
- **直链 HLS / FLV 跨域、读不到、容器 404/410 与预览时序边界（14.2 五项决策）**：「代理」= Cors-Anywhere 转发函数（腾讯 SCF 广州 / 香港两节点，见 `docs/deployment/tencent-cloud-functions.md`）。宿站 `hls.js` / `flv.js` 要求源站开放 CORS（直连被拦而代理读得到即判播不了，发前拦截不交还宿站）；失效（404/410）**仅直连确认**——m3u8 与 FLV 探测结果带 `statusVia: "direct" | "proxy"`，经代理（机房出口 geo-404）拿到的不判失效、按读不到拦下；容器头读路径没有 statusVia，同一规则靠 `onGone` 仅在直连（`transport === "direct"`）拿到 404/410 时回调实现（经代理不回调、照常发出）；直连与代理都读不到（双拒/直连被拦后经代理任意非 2xx（含 404/410 与 403/5xx）/列表无媒体标签/m3u8 直连超 1 MiB/FLV 直连 2xx 但响应体读不出结论——m3u8 与 FLV 两半对称）拦下提示「直链读取失败，房间里播不了」，FLV 直连 2xx 字节解析判非 FLV 拦下提示「直链内容异常，房间里播不了」（不再按 `d: 0` 发出，宿站对 FLV `d: 0` 立即停播）；无扩展名 HEAD 降级名单为 403/404/405/429/500/502/503/501；带扩展名容器 404/410 只认头读（续读/尾读可能命中跳转后的一次性签名地址，不判失效）；FLV 直连不带 `Range` 读开头 ≤16 KiB 解 `onMetaData` 时长，无有效时长落 6 小时直播，且 FLV 与无 CORS 视频一律不抽帧；m3u8 直连读取 1 MiB 封顶（读前查 `content-length`，无长度读满即 cancel）；预览图提取必须放在 `Announce.runSingleAnnounce` 之外（避免等待期间放行并行「批量总结」批次逐卡），静默档或浏览器导不出 WebP（Safari / iOS Safari 回退 PNG）时零等待跳过，且不为缺封面单独补读超大 `moov` 尾段。

<!-- /bmad:context -->

- **宿站侧栏打开时给 `body` 加 `translateX(275px)`（`Probe.functionHolderAnimate`）**：`body` 里的 `fixed` 全部跟着平移，屏幕边缘不再裁得到贴边收起的胶囊，所以胶囊的层自带 `overflow-hidden`；从 `getBoundingClientRect` 读宿站元素来算胶囊位置时要减去 `body` 的偏移。
- **面板停稳时不能带 `transform`**（`scale`、`translate` 也必须是 `none`，写 `scale: 1` 同样会改变 `fixed` 的基准；开合动画期间的 `clip-path` / `translate` 停稳后清掉，见 `panel-window/adr-panel-rests-without-transform.md`；`transform: none` 和 `scale: none` 不能写在同一条规则，lightningcss 会合并成 `transform: scale(1)`）：`OrderMenu` 的坐标和菜单的 `fixed inset-0` 遮罩都靠「`fixed` 以视口为基准」，带上就会菜单错位、点窗口外收不起来。容器也不设 `overflow: hidden`（抓取区伸在窗口外），圆角裁切放在标题栏和 `#IIROSE_MEDIA` 上；抓取区 `z-20` 必须低于菜单遮罩 `z-30`。判断面板开合看 `ShowIIROSE_MEDIA_CONTAINER` 类。
- **`viewportMetrics` 量的是宿站缩放，元素自身的 `scale` 要除掉**：开合只裁不缩，容器平时不带 `scale`，但这层保护留着，带缩放时不除会把视口算大、放不下也判成窗口。另外 `offsetWidth` 是取整的，别拿小元素量（胶囊约 113px，1.15 倍下差 4px），要量就用宽的参照物。
- **窗口模式下焦点可能在宿站输入框**：新增面板级键盘处理要先问 `isHostTextTarget(event.target)`，别抢聊天框的按键；聊天框 `@词` 在面板已开时只搜索不切换开合（`isPanelOpen`）。
- **宿站 `window.onkeydown` 在非输入框聚焦时会对 `Enter`（`keyCode === 13`）调 `preventDefault()`**：点歌台内依赖键盘 `Enter` 激活的按钮若要在真站可用，须阻断无修饰非组字 `Enter` 冒泡并拦截长按 `repeat`（底部条共用 `room-deck/deckParts.tsx` 的 `guardDeckButtonEnter`）。

## 自动播放与真机联调（2026-10-25 实测补充）

- **聊天指令的渲染顺序**：宿站把 `cut` 渲染成 `cut铭铭280  人工智能`——**内容在前、昵称在中、标签在后**。判定「本人发了 cut」要取**昵称之前的正文**去比较，按「文本以 cut 结尾」匹配永远不命中。
- **cut 结束后的状态**：`isShareMediaPlaying()` 变 false、`shareMediaCurrentTime` 变 `-1`、点播者字段仍可能是本人。自动重播必须**在可用性刷新之前**处理，否则「暂无播放内容」会先把已点亮的模式熄灭，重播分支永远走不到。
- **播放需要真实用户手势**：合成 `click()` 不满足自动播放策略，宿站不会起播。自动化必须用 Playwright 的真实点击（坐标点击也可），或在同一 document 内先做一次真实点击再发报文。
- **聊天输入框在大厅和房间公告页是隐藏的**：`#mainHolder` 与 `#msgholderDisplay` 为 `display:none`，`#moveinput` 尺寸为 0。这不是自动化的限制：进房后点左上角返回键关掉「房间公告」（坐标约 20,20），聊天区就会显示，输入框可以直接真实点击和键入，不必再强制改 `display`（强制显示时布局和真实房间不同）。
- **本地 HTTP 注入会被 CSP 拦**：`fetch("http://127.0.0.1:.../bundle.js")` 在 messages.html 里报 `Failed to fetch`。可行方式仍是把 bundle 源码内嵌进 Playwright 代码文件，在 `messages.html` frame 里 `new Function(src)()` 执行。
- **房间的媒体能力不同**：`window.mediaShareRoom` 为 false 的房间（如「空间站」）发点播报文不起播；「练歌房」这类视频分享房可播，且对普通账号（`identity=0`/`rank=4`）开放。
- **重播用缓存报文本身是有效的**：同曲重发 `m__4` 卡片 + `&1` 报文能让宿站重新起播（用户实测 + 本地复现）。报文缓存按房间落在 `sessionStorage` 的 `imwMediaPayload`，刷新后恢复；命中校验房间与 6 小时有效期。
- **循环重播与收藏随机永不发卡片**（`_bmad-output/backlog/story-auto-playback-no-card.md`）：卡片会抬高平台活跃度，无人值守的自动点播连发卡片会被当作刷活跃度。实现方式是显式 `cardless` 选项——`NetEasePlatform.MOD(data, { cardless: true })` / `BilibiliPlatform.VOD(data, 1, { cardless: true })` 逐层传到 `sendSongs` / `prepareAndSendMedia`，只发 `&1` 报文；`LoopIo` 已无 `sendCard`，不要再接回。不要用全局作用域或改 `announceMode` 实现：前者会被 `await` 打穿，后者会写盘污染用户选择。

## 提交纪律

- **格式化不得与功能改动混提**：整文件重排会淹没审查面。需要重排/格式化时单独提交，前缀 `style:`。
- prettier 用默认配置（无 `.prettierrc`）；提交前可疑文件先 `prettier --check`，别顺手 `--write` 未触达的文件。
- **用户可见文案必须端到端断言**：群消息、宿站提示这类文案，只在链路两端各测一半（上游断言返回值、下游手工喂值）会让文案错误被测试钉成期望值——`spec-collection-inner-batch` 复盘的校正文案误报即由此漏网（`Announce.test.ts` 喂 `sent` 数字、`sendSongs` 只断言返回值）。凡新增/修改文案，测试里要走完从数据到文案的那一段。

## BMAD 流程约定

- **defer 一项能力必须同轮改契约**：把某条能力推迟、降级或标为非目标时，必须在同一轮内同步改写 `_bmad-output/initiative-iirose-media-web/` 下 epic（`tickets/epic-*/`）、`backlog/` 里的 story 及其 companion（例如 `sync-protocol.md`），写清「未实现 / 非目标 / 计划轮次」。只在代码或 deferred-work 里记一句，会让下一轮复盘把「文档已承诺、代码未实现」重新判成缺陷（见 `epic-favorites-cloud-sync` 第 2 轮复盘 R2-2/R2-8）。
- **审查结论汇总前先对 HEAD 复核**：审查层读的是历史 diff，而工作区可能已在其后走了几十个提交。`spec-media-desk-redesign` 复盘里有 5 条审查意见在 HEAD 上已不成立（模块被删、函数不再存在、实现已换源）。逐条到 HEAD 核验「这段代码是否还在、这条路径是否仍可达」，再决定修或不修；未复核的条目不得进修复清单。
- **新特性先建票再做**：先用 `bmad-agent-po` 建票、用 `bmad-build` 做，`baseline_revision` 才有意义；对话里直接做完再事后补票，范围只能按提交主题推定（`epic-panel-dock` 的教训）。
- **设计 / 重构型 epic 收尾后观察两日再判「稳定」**：`spec-media-desk-redesign` 的 8 个 story 全绿之后，同一批文件又被 31 个提交继续修补两天才真正收敛。这类 epic 的最后一篇 story 不能只看测试全绿，复盘时把 epic 结束后的提交单列成一个视图（post-epic 收尾），据此判断是否还有同类缺陷在冒。
- **二次审查加固引入的新防线须配反向单测**：针对审查意见补上的安全网（如宿站钩子异常隔离、焦点回收、去重清零等）同样要写「删改该行即红灯」的测试，避免二轮加固把未覆盖分支带进主线（`story-panel-close-media` 复盘 F1–F4、F10 教训）。
