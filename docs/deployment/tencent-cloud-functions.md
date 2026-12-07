# 腾讯云函数部署与运维

## IIROSE-MEDIA-WEB 自动部署

仓库 `Ming-IIROSE-Plugin/IIROSE-MEDIA-WEB` 的 **Build and deploy** workflow 在任何分支 push 时都跑构建和离线测试，但只有 push 到 `main` 和手动 `workflow_dispatch` 才部署；面向 `main` 的 PR 只构建和测试。构建统一使用 Node.js 22、`npm ci`、`npm run build` 和 `npm test`，构建或测试失败不会进入部署。前端 bundle（`deploy-bundle`）和收藏云同步（`deploy-sync`）是两个独立的部署任务，同时开跑、各自失败。

目标固定为广州 `ap-guangzhou` 地域的 `IIROSE-MEDIA-WEB` 函数，默认命名空间是 `default`；如需覆盖，在仓库 Settings → Secrets and variables → Actions → Variables 配置 `SCF_NAMESPACE`。函数必须已存在，流程不会创建函数。

组织 Secrets `TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY` 已授权给此仓库，部署时才注入环境变量。该身份需对目标 namespace/函数资源拥有以下 SCF API 权限：

- `scf:GetFunctionAddress`：获取现有 `$LATEST` 代码包的签名下载地址。
- `scf:UpdateFunctionCode`：更新函数代码。
- `scf:GetFunction`：轮询异步更新状态。

脚本在内存中读取现有 zip，识别 `src/` 或包根目录下配对的 `app.js`、`bundle.js`，替换这两个文件：`bundle.js` 用本次构建产物，`app.js` 用仓库里的 `cloud/bundle/app.js`。SCF 控制台的 `src` 可能表示编辑器根目录；若两种布局同时存在或均不存在则停止。上传前以及部署后重新下载时，都会校验文件列表、其他文件内容及 zip 元数据；路径缺失或校验失败会使 job 失败。代码包、签名 URL 和凭据不会打印或上传为 artifact，跨 job 传递的 artifact 只有本次构建的 `dist/bundle.js`。CI 的 Python SDK 依赖单独固定在 `scripts/requirements-scf.txt`。

### Cors-Anywhere 转发函数

插件的外网请求经两台 `Cors-Anywhere` 转发函数（`ap-guangzhou` / `ap-hongkong`，代码相同，下称「代理」）转发。入口源码在 `cloud/cors-anywhere/app.js`，**整包重建部署**：

```bash
python3 scripts/deploy_function_package.py --name Cors-Anywhere --region ap-guangzhou --dir cloud/cors-anywhere
```

两台都要各跑一次（`--region ap-hongkong`）。`scripts/deploy_function_app.py` 是「只替换包内 `app.js`、保留其余文件」的旧入口，现在没有使用者了——留着是为了将来某个函数必须保留 `node_modules` 时还能只换入口。

#### 代码包只放实际用到的文件

`cloud/cors-anywhere/` 只有 `app.js` + `scf_bootstrap`（可执行位保留）+ 最小 `package.json`；`app.js` 只用 `node:http` / `node:https` / `node:url` / `node:dns` / `node:net`，不要再往包里放 `node_modules`（以前带着 8.2 MB 无用依赖，冷启动明显更慢）。打包时时间戳固定，同样的源码打出同样的字节（`verify_package` 会逐文件比对回读结果）。

代理的约束：

- **证书校验**：上游证书必须校验（不设 `rejectUnauthorized: false`）。
- **`set-cookie` 隔离**：上游 `set-cookie` 只放在 `X-Proxy-Set-Cookie` 里、不原样透传（否则会往代理域名种 cookie）。
- **`OPTIONS` 预检、头暴露与截断保护**：本地短路 `OPTIONS` 预检回 `204`（`Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS`、`Access-Control-Allow-Headers: *`、`Access-Control-Max-Age: 86400`），消除广州 / 香港网关配置漂移；`Access-Control-Expose-Headers` 完整暴露 `X-Proxy-Set-Cookie, Content-Disposition, Content-Range, Content-Length, Accept-Ranges, X-Proxy-Content-Length, X-Proxy-Truncated, X-Final-Url`；上游真实 `Content-Length` 透出在 `X-Proxy-Content-Length`（因 SCF 函数 URL 网关会把 `HEAD` 的 `Content-Length` 改写为 `0`）；支持 `maxBytes`（上限 4 MiB、不透传至上游）、「带 `Range` 但上游无视回 `200` 时按 64 KiB 默认上限截断」与「无 `maxBytes` 的常规响应也按 4 MiB 默认上限截断（`HEAD`/204/304 无响应体，不设上限）」保护，截断时立即断开上游并带 `X-Proxy-Truncated: 1`（请求带 `Range` 或 `maxBytes` 时向上游强制 `Accept-Encoding: identity`）。
- **跟随跳转与 `X-Final-Url`**：GET / HEAD 由代理自己跟随 301 / 302 / 303 / 307 / 308，最多 5 跳（未转义 UTF-8 `Location` 先由 latin1 还原；无 `Location` 的 3xx 原样交回），返回最终那一跳（`X-Proxy-Content-Length`、`maxBytes` 与 200 截断、`X-Proxy-Set-Cookie` 都按它），并用 `X-Final-Url` 写明最终地址（没有跳转时就是请求地址）。第 6 次跳转、成环、`Location` 不是 http(s) 或解析不了时回 502，不把 `Location` 交给浏览器；POST 不跟随，3xx 照旧交回。跳到另一个源（协议、主机、端口任一不同）起不再带 `cookie` 参数给的 Cookie 和 Authorization，跳回原来的源也不带。
- **只连公网**：任何方法的起点和每一跳都先查实际要连的地址——IP 字面量（含十进制、十六进制、IPv4 映射等写法）直接查，域名查连接用的那次解析结果（解析出多个地址时有一个在范围内就整条拒掉）——命中回 403、不连接，查不了也当拦截。拦截范围摘要（IANA 特殊用途地址登记表 2026-12-03 读取里「Globally Reachable」不为 True 的条目，另加组播、已废弃的 IPv4 兼容地址与按内嵌 IPv4 判断的 NAT64；完整清单与各条目出处注记以 `_bmad-output/initiative-iirose-media-web/tickets/epic-direct-link-playback/direct-link-metadata-matrix.md` §4.3 为权威来源，含腾讯云元数据 `169.254.0.23`）：
  - IPv4：`0.0.0.0/8`、`10.0.0.0/8`、`100.64.0.0/10`、`127.0.0.0/8`、`169.254.0.0/16`、`172.16.0.0/12`、`192.0.0.0/24`（登记为 True 的 `192.0.0.9`、`192.0.0.10` 除外）、`192.0.2.0/24`、`192.88.99.0/24`、`192.168.0.0/16`、`198.18.0.0/15`、`198.51.100.0/24`、`203.0.113.0/24`、`240.0.0.0/4`、`255.255.255.255`，以及组播 `224.0.0.0/4`。
  - IPv6：`::/128`、`::1/128`、`::/96`（已废弃的 IPv4 兼容地址，另加）、`::ffff:0:0/96`、`64:ff9b:1::/48`、`100::/64`、`100:0:0:1::/64`、`2001::/23`（其中登记为 True 的子块除外）、`2001::/32`（Teredo）、`2001:2::/48`、`2001:10::/28`、`2001:db8::/32`、`2002::/16`（6to4）、`3fff::/20`、`5f00::/16`、`fc00::/7`、`fe80::/10`、组播 `ff00::/8`；NAT64 `64:ff9b::/96` 按内嵌的 IPv4 判断。
  - 部署的函数没有放行内网的开关（环境变量、请求参数都没有）；单测要连本机上游，只能在测试代码里经 `createRequestHandler` 注入放行。
- **时限**：从发出第一跳到响应体完成合计 20 秒（B 站 412 换 UA 重放与响应体都在内），到点回 504（响应是全量缓冲后一次回发，客户端此前收不到任何字节，504 仍可发）；响应体另按每跳 20 秒无数据超时。客户端在响应发出前断开时，代理立即作废上游连接，不继续拉、不向死连接写。

#### 已知风控现象（未登录时）

B 站 `x/web-interface/view`（点播取详情）在**未登录 + 浏览器 UA** 下返回 412，与代理代码无关：

| 请求头的 UA                            | view    | search | passport/nav/spi |
| -------------------------------------- | ------- | ------ | ---------------- |
| `curl/8.x` 或空                        | 200     | 200    | 正常             |
| 浏览器 UA（含补齐 Sec-Fetch-* 指纹头） | **412** | 200    | 正常             |

也就是说 B 站按 UA 分流：浏览器 UA 的请求要求带有效 buvid/cookie，否则判爬虫。登录态下正常（维护者确认）。

但**不能统一改 UA**：搜索接口反过来——curl UA 会拿到 `v_voucher`（风控挑战，`code: 0` 但没有结果），只有浏览器 UA 正常。两个接口的偏好相反。

代理的最终做法：**只在真的吃到 412 时，用 `curl/8.14.1` 重放一次**（仅 GET、仅 bilibili 域名；有跳转时从原地址重走整条链）。未受影响的请求（含带 cookie 的登录态）保持浏览器 UA，因此不存在「登录前后 UA 跳变」的问题。

实测：浏览器 UA 下 `view` 经重试返回 200、`search` 不触发重试直接返回结果；真机 B 站点播（详情 + 取播放地址 + 发卡片）走通。

### 前端入口的 gzip

`cloud/bundle/app.js` 是云函数的 HTTP 入口，随仓库维护：启动时把 `bundle.js` 压一次（`zlib.gzipSync`，level 9），`/bundle.js` 直接返回 gzip 内容并带 `Content-Encoding: gzip`。

有一个必须知道的坑：**SCF 的函数 URL 网关会把请求头 `Accept-Encoding` 改写成 `identity`**（实测：客户端发 `gzip, br`，函数收到 `identity`）。因此不要按 `Accept-Encoding` 协商——协商永远不命中，会一直发明文。当前实现默认发 gzip（浏览器与油猴 `@require` 都必然支持），需要明文诊断时用 `/bundle.js?plain=1`。

更新只针对 **`$LATEST`**，`Publish=FALSE`，不改变 Handler、环境变量、触发器或别名。已发布版本和指向这些版本的别名不会自动切换；如果线上入口绑定的是已发布版本，需要另行发布或调整绑定才能提供新 bundle。同一目标的部署 job 共用 concurrency group，`cancel-in-progress: false`，不会由新 push 取消正在运行的部署。GitHub concurrency 只保留一个 pending job，密集 push 可能替换较早的待执行部署，且不保证执行顺序。

在仓库 Actions → **Build and deploy** 查看 `build` / `deploy` 结果；只有更新状态就绪且下载校验通过后才会输出成功。云凭据无需也不应导出到本机。更新失败时在腾讯云控制台检查函数状态；脚本不自动回滚。

部署期间请避免同时在腾讯云控制台或其他流水线更新同一函数：GitHub 的并发控制只约束此仓库的部署任务，读取并替换代码包不是跨系统的原子操作。

离线验证（无需云凭据）：

```bash
npm run build
npx vitest run src/Api/corsAnywhereProxy.test.ts
node --test "cloud/sync/*.test.js"
python3 -B -m unittest discover -s scripts -p 'test_*.py' -v
```

代理函数的门禁测试在 `src/Api/corsAnywhereProxy.test.ts`（基于本机回环上游，覆盖 `OPTIONS`/`HEAD`/`Range`/`maxBytes` 与默认 4 MiB 截断/到头总时限贯穿响应体/客户端断开守卫/跳转/SSRF/412 重放，零外网依赖）。同步函数的门禁测试基于 Node 内置 `node:test`（零依赖、零网络）。注意 `node --test cloud/sync/` 这类目录写法在当前 Node 下不会展开目录内的测试文件，因此命令显式给出 glob。

## IIROSE-MEDIA-SYNC 自动部署

同一 workflow 的 `deploy-sync` 任务（与 `deploy-bundle` 互不依赖）执行 `python scripts/deploy_sync.py`，幂等地创建或更新收藏云同步后端。插件侧的同步客户端（`src/sync/`）已经就绪：两级密钥（随机 DEK + 口令派生的 KEK）在本机完成加解密，请求直连该函数 URL，入口在设置面板的「插件设置 → 云端同步」（默认关闭，需用户主动启用并设置同步口令；启用后：插件激活时拉取一次、打开面板/切回标签页/窗口获得焦点时按 60 秒冷却即时拉取、面板打开期间每 5 分钟兜底拉取）。

### 前置条件

脚本不创建以下资源；缺失时部署会失败：

- COS 桶 `iirose-media-sync-1309510434` 已创建，私有读写、**版本控制已开启**、生命周期规则以 `sync/` 前缀限定。
- 角色 `IIROSE-MEDIA-SYNC-Role` 与只授该桶 `sync/` 前缀的策略 `IIROSE-MEDIA-SYNC-COS` 已存在（`PutObject` / `GetObject` / `HeadObject`）；不要复用 `SCF_QcsRole`。
- 目标命名空间已存在（默认 `default`，可用 `SCF_NAMESPACE` 覆盖）。
- 部署身份除函数基础 API 外，还需 `scf:CreateFunction`、`scf:ListTriggers`、`scf:CreateTrigger`、`scf:UpdateTrigger`、`scf:UpdateFunctionConfiguration`、`scf:PutReservedConcurrencyConfig` 权限。

目标固定为广州 `ap-guangzhou` 的 `IIROSE-MEDIA-SYNC`；运行时 Nodejs24.11、128MB、30s、Handler `index.main_handler`；执行角色 `IIROSE-MEDIA-SYNC-Role`；环境变量 `COS_BUCKET=iirose-media-sync-1309510434`、`COS_REGION=ap-guangzhou`。函数每次调用都从 `TENCENTCLOUD_SECRETID` / `TENCENTCLOUD_SECRETKEY` / `TENCENTCLOUD_SESSIONTOKEN` 读取角色的临时凭据，仓库与函数配置里不出现任何长期密钥。

函数不存在则一次性创建（角色、内存/超时、环境变量、代码），已存在则先收敛 Role / Environment / MemorySize / Timeout，再替换代码（`CodeSource=ZipFile`、`Publish=FALSE`，只更新 `$LATEST`），两次变更之间等函数就绪；就绪轮询期间把 `ResourceNotFound` 当作「尚未就绪」而不是失败。

随后确保**函数 URL**（`Type=http` 触发器、开放鉴权 `AuthType=NONE`、开启公网访问）：刚创建或刚改鉴权会短暂重试，地址从触发器描述的 `NetConfig.ExtranetUrl` 回读，**读不到地址即部署失败**，不会静默通过。最后下发**函数最大独占配额 1280MB**（约 10 并发）——这一步只调用 `PutReservedConcurrencyConfig`，脚本不回读，是否生效需在控制台确认。

地址形如 `https://<app-id>-<url-id>.ap-guangzhou.tencentscf.com`，浏览器直连、不经 CORS 代理。函数内部实现 `sync-protocol.md` 的 `GET` / `PUT` / `DELETE` / `OPTIONS` 与 `If-None-Match` 304 短路，四道闸（uid 白名单、信封字段白名单、512KB 体积、10 秒频率与 200 次/日配额）全部在函数内；日志只含状态码、uid 前 2 位、字节数与耗时，不含请求体、`ct` 或凭据。

需要人工确认（脚本不做）：控制台里函数 URL 鉴权为「开放」、角色绑定与最大独占配额符合预期、费用与日调用量告警已配置（运维清单见后端架构文档）。函数 URL 绑定版本 `$LATEST`；本轮不发布版本、不配置告警。
