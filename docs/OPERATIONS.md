# 部署与运维

## 生产部署

构建 `Dockerfile` 或 `make build`。镜像包含静态资源，以 UID 10001 运行，持久卷 `/data`。部署模板在 `deploy/compose.yaml`；复制 `deploy/hub.env.example` 到私有配置，填写 HUB_PASSWORD，无需配置域名。

```sh
cd deploy
docker compose --env-file /private/hub.env config
docker compose --env-file /private/hub.env up -d --build
```

Hub binary 默认监听 `0.0.0.0:8088`，接受任意指向 Hub 的域名或 IP，按每次请求识别地址。浏览器 `Origin` 必须匹配请求 `Host` 的域名和端口，可为这同一地址确定 HTTP/HTTPS scheme；因此保留 Host 的 TLS 反代即使未提供转发头，也可正常登录和连接终端。前端 API 额外发送 `X-Hub-Origin: location.origin`，使不含 Origin 的 GET（例如刷新后的 `/me`）也保持正确的 HTTPS 地址；该头不能覆盖或违背真正的 Origin，不能代替终端 WS 必需的 Origin。登录、`hub_address`、Secure Cookie、HSTS 及浏览器 WS 共用单次解析结果。

默认可信代理为 `127.0.0.0/8`、`::1/128`，信任依据是实际 socket 对端 IP（包含IPv4映射IPv6的规范化），不依据 X-Forwarded-For。容器网桥/远程代理应填写实际代理 IP 或最小 CIDR，例如 `--trusted-proxies 172.20.0.2/32`；这会替换默认信任列表，需要同时信任回环时将它一起列出。不要对公网配置 `0.0.0.0/0`。

只支持单值 X-Forwarded-Proto（http/https）和 X-Forwarded-Host。最后一跳可信代理必须覆盖客户端的同名头，不能追加逗号链；重复/逗号链返回400 `invalid_proxy_headers`。不可信对端的转发头完全忽略；不解析 RFC Forwarded。如果代理将 Host 改为内网地址，应保留外部 Host，或配置真实代理 IP/CIDR 并由代理覆盖 X-Forwarded-Host。客户端提供的来源只能为匹配的 authority 选择 scheme，不能用其他域名替换 Host；没有浏览器来源时，scheme 使用可信 X-Forwarded-Proto 或 HTTP。

`--origin`、`HUB_ORIGIN`、config 的 `origin` 已弃用，兼容接受但忽略。已有配置不需要手动清除；再次保存 config 或修改管理员密码时不再写入 origin。更换域名后无需执行任何 origin 配置命令，也不需要仅为换域名重启 Hub；域名解析、证书及反代路由需指向该服务。浏览器 Cookie 按域名隔离，在新域名登录即可。

`deploy/Caddyfile` 已显式覆盖这两个头，替换域名并配置 DNS 即可用于本机 HTTPS 反代；binary 可设置 `HUB_LISTEN=127.0.0.1:8088`。Compose 的宿主机端口仅向回环发布；容器内对端常为网桥 IP，保留外部 Host 时无需猜测网段或设置 HUB_ORIGIN，改写 Host 时应配置真实代理 IP。代理需支持 WebSocket、SSE 不缓冲，空闲超时长于心跳；不要缓存终端请求或记录请求体。认证限流继续按实际连接IP聚合。

Nginx 的 `http` 段添加 `map $http_upgrade $connection_upgrade { default upgrade; '' close; }`，在已配置 TLS 证书的 server 中使用：

```nginx
location / {
    proxy_pass http://127.0.0.1:8088;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_buffering off;
    proxy_read_timeout 24h;
}
```

| 配置 | 用途 |
|---|---|
| HUB_ORIGIN | 已弃用并忽略；地址始终随本次请求识别，无需配置 |
| HUB_TRUSTED_PROXIES | 可信代理 IP/CIDR，逗号分隔；低于 --trusted-proxies，高于 config；默认回环，none 禁用 |
| HUB_LISTEN | 默认 0.0.0.0:8088，可显式设为 127.0.0.1:8088 |
| HUB_DATABASE | SQLite URL，默认 ~/.gotty-hub/hub.db |
| HUB_ASSETS | 可选外部静态资源目录；启动时固定完整快照，修改目录后重启生效；默认使用 binary 内嵌资源 |
| HUB_PASSWORD | admin启动密码覆盖，低于CLI、高于config |
| HUB_HOME | 默认 ~/.gotty-hub，容器 /data |

## 设备接入与身份恢复

在 GoTTY 主机上运行 `gotty -w -p 2222 --hub-url https://hub.example.com bash`，即可把终端注册到 `admin` 名下并显示为 `2222`。用 `--hub-user` 指定其他已有账号，用 `--hub-name` 固定显示名。Hub 服务器使用 `HUB_*` 环境变量，GoTTY 启动参数对应的环境变量为 `GOTTY_HUB_URL`、`GOTTY_HUB_USER` 和 `GOTTY_HUB_NAME`。

| 目标 | 操作 | 结果 |
| --- | --- | --- |
| 恢复同一设备 | 在原设备上复用绑定文件和相同的 Hub 地址、用户名 | 保留实例 ID、授权和工作区 |
| 新设备使用旧名字 | 确认 Hub 显示旧设备离线，再用独立绑定文件新注册 | 新设备获得独立身份，旧设备保留原授权，显示名追加后缀 |
| 停用旧身份 | 确认不再需要旧设备后，由所有者在 Hub 解绑 | 原设备凭据失效，关联授权被移除 |

**复用名字不会撤销旧设备的访问权。** 注册接口允许知道用户名的设备注册，核对设备时请确认实例 ID。手动改名仍会拒绝重名。遇到 `409 instance_name_exists` 时，先检查是否仍在线、是否为已有设备改名，以及 Hub 是否已升级。网络中断后可能需要等待心跳超时，设备才会显示离线。

Hub 功能默认开启，可用 `--hub-disabled` 关闭。凭据按监听地址、端口和路径保存在 `~/.gotty/hub/<标识>.json`，原子写入 0600；父目录 0700。若 `~/.gotty` 是配置文件，则改用 `~/.gotty-hub-bindings/<标识>.json`。文件锁阻止本机重复使用同一身份；不要复制凭据到其他设备并同时运行。旧共享文件需核对归属后通过 `--hub-state-file` 显式选择，详见 [迁移说明](WORKSPACE_RECOVERY.md)。轮换需要在线设备完成落盘确认；离线设备应解绑后重新注册。解绑会关闭浏览器流，旧设备不能再连接。

## 监测与故障处理

- `/healthz`：进程存活。`/readyz`：数据库查询。
- `/api/v1/diagnostics`：需要 Cookie 会话的汇总信息，不包含终端负载或凭据。
- 实例离线：检查 GoTTY 到 Hub 的 DNS/TLS/防火墙及 WSS。设备每15秒心跳，45秒失联；自动退避重连。Hub 重启时先显示离线，认证重连后恢复。
- 浏览器401/403：`origin_mismatch` 表示 Origin / X-Hub-Origin 无效、相互冲突或与本次请求的 Host 域名/端口不同。检查代理是否保留外部 Host；改写 Host 时，检查真实对端信任列表和覆盖的 X-Forwarded-Host。旧的固定 origin 不再影响请求。日志只记录规范化的预期/实际 origin，不记录密码或会话。`invalid_proxy_headers` 表示可信代理发送了无效或含歧义的头；密码错误为401 `invalid_credentials`。
- 文件：服务器安装 rz/sz；单文件64MiB，观察者禁用。取消后终端应可继续输入。
- ASR：仅使用 GoTTY 配置的 ASRBackend；HTTPS 下授予麦克风权限；每流120秒/16MiB。不开放通用上游 URL。
- 磁盘满/数据库错误：停止接入写入、释放空间，检查 SQLite 完整性；错误不会授予新权限。部署监控应包含磁盘剩余、进程内存、WS 断开率。

### 页面无样式与资源加载

HTML 及无 hash 文件使用 `no-cache, must-revalidate`；`assets/*-[hash].*` 使用一年 `immutable`。ETag 为内容 SHA256，支持 HEAD 与条件请求。缺失 CSS/JS 返回空 404，不能重写为 index.html；错误响应 `no-store`。代理/CDN 应遵守这些响应头，不强制缓存 HTML、错误响应或终端/API 请求，也不要单独替换 CSS/JS 内容而保留原 hash URL。

`~/.gotty-hub/ui-assets`（或 `HUB_HOME/ui-assets`）保留当前及前两代的原始 hash 文件；每代最多 256 个文件、32 MiB，常态归档最多约 96 MiB，切换代际时还需一代暂存空间。目录 0700、文件 0600，读取时核对内容摘要。只有原文件才能回应其旧 URL，不提供旧 index.html，也不把新版文件替换到旧 URL。运行中资源快照不随外部目录变化；HUB_ASSETS 必须提供含 index.html 的完整构建，不允许符号链接。内置升级替换 binary 前必须成功保存当前归档；启动时磁盘写失败会警告但仍可提供当前内嵌页面。首次安装这项修复前已经丢失的旧资源不能凭空恢复。

页面独立加载层会验证应用 CSS 和 xterm helper 样式。CSS 等待 10 秒、应用 JS 等待 15 秒，各最多自动重试两次；失败后保持工作台隐藏，提供明确的重试/重新加载。字体最多额外等待 1.5 秒，不因字体服务失败卡住页面。已打开的终端不会因这套恢复机制自动刷新；致命 React 渲染错误提供用户主动重新加载。

CSP 的 `script-src` 允许本站脚本、bootstrap 的精确 SHA256 和 `wasm-unsafe-eval`，后者用于 xterm 图片插件的 SIXEL WebAssembly 解码器；JavaScript `unsafe-eval` 和任意内联脚本仍被禁止。代理额外添加的 CSP 会与 Hub 的策略同时生效，也应允许此 WebAssembly 权限，否则浏览器会报告 `WebAssembly.instantiate()` 被 CSP 拒绝。

`connect-src` 在 `'self'` 外显式列出经来源校验的当前地址对应的 WS/WSS，以兼容不能用 `'self'` 匹配 WebSocket 的 WebKit。HTTPS 地址仅列出同地址 WSS；HTTP 地址列出同地址 WS/WSS，兼容保留 Host 但未转发协议的 TLS 代理；仍禁止通配主机和任意 WebSocket 目的地。代理若另外下发 CSP，也必须允许实际使用的 WS/WSS 地址。页面明确收到 `SecurityError` 或匹配当前连接的 CSP 拦截事件时，会显示浏览器安全策略原因并停止自动重连；手动“刷新”可重试。WS 1006 不等同于 CSP 拦截，不据此建议降低浏览器安全设置。

响应携带 `X-Hub-Revision` 和 `X-Hub-Assets`，静态文件另有 `X-Hub-Asset-Generation`。`Static response` 日志包含路径、状态、耗时、字节数和 `body_complete`，不包含 query、密码、Cookie 或终端负载。`body_complete=true` 仅表示 HTTP server 消费了完整响应体，不能证明后续 TLS/CDN/代理已向浏览器完整交付。请求未到 Hub 的 DNS/TLS 故障需检查代理和浏览器网络日志；整页无样式不能仅凭 WS 1006 归因于终端连接。

浏览器终端 WS 每 15 秒 Ping，45 秒无入站消息断开，发送等待最多 10 秒。代理需放行 Upgrade 和 Ping/Pong，超时应覆盖心跳间隔。断线诊断区分凭据/授权失效、实例离线与网络/握手失败；1006 本身不提供确定根因。服务端记录握手状态、关闭原因和持续时间，普通退出仍用 1001，后台重启用 1012。

`Terminal WebSocket rejected` 包含请求/升级阶段、状态码和固定错误码；进入连接处理后，日志包含独立的 `connection_id`、实例标识及 `authenticating` / `streaming` 阶段。认证前关闭也会记录原因，避免只有成功连接才能追查；不记录票据、Cookie、设备凭据或终端内容。浏览器策略在请求发出前拦截时，Hub 不会收到对应升级请求，需结合页面提示与浏览器控制台判断。

## 停止与重启

Ctrl-C（SIGINT）、SIGTERM 和后台重启共用退出流程：停止接入新请求（503 `server_shutting_down`）、结束 SSE 的响应体，主动关闭设备和浏览器 WS（普通退出1001，重启1012），取消清理任务/下载任务。连接排空预算3秒；数据库、日志及 Tokio 运行时清理也受5秒总期限约束。独立看门线程覆盖异步任务和日志析构；超限退出码124，再次发送退出信号立即退出码130。正常排空退出码0。退出信号优先于待执行重启，防止 Ctrl-C 后重新拉起。

Hub退出只关闭传输，不发送解绑/替换消息，不删除实例凭据、授权或用户会话；远端 GoTTY PTY 保持运行。GoTTY及浏览器使用既有退避策略重连。升级下载取消会清理暂存文件并终止版本探测子进程；已完成原子替换时不自动回退新版程序。强制退出后，下次启动将未完成升级标记为 interrupted。

## 一致性备份和恢复

生产备份需保护账号、密码哈希、授权、凭据摘要及包含admin密码的私有config。推荐用 SQLite online backup；不要只复制正在写入的主文件而遗漏 WAL。

```sh
umask 077
sqlite3 "$HOME/.gotty-hub/hub.db" ".backup '/private/backup/hub.db'"
sqlite3 /private/backup/hub.db 'PRAGMA integrity_check;'
```

也可停止 Hub 后同时备份数据库及 WAL/SHM。GoTTY 身份文件单独加密备份，保留0600，Hub config与数据库一起私有备份。

恢复时停止 Hub，保留故障现场，恢复备份数据库，修正文件属主和权限，再启动匹配版本。旧备份可能重新引入已撤销的会话/凭据；安全恢复后删除全部 sessions/tickets 并轮换设备凭据或重新绑定。浏览器需重新登录。

## 升级、回滚与发布

1. 记录二进制/镜像 digest、共享核心 tarball integrity 和迁移版本，做一致性备份。
2. 在隔离环境用备份副本启动新版本，检查迁移、登录、设备重连和真实命令往返。
3. 更新 Hub，再更新 GoTTY；v1 仅支持 protocol=1，未知版本拒绝，不降级通用代理。单节点重启会断开连接，PTY 留在 GoTTY。
4. 回滚先停新版本，使用升级前备份与旧版本配对恢复。不要直接让旧二进制运行新 schema。
5. `docker buildx build --platform linux/amd64,linux/arm64 ...` 可构建多架构发布；外部 registry 推送独立执行。本次未推送镜像或改动生产。

Hub 0.2 当前使用 Connector v1、`@gotty/terminal-core` 0.14.0 和数据库迁移 0001 至 0004。请为同源 `/api/v1/file` 保留 Range 请求头和 206 响应，禁止缓存和记录查询参数。文件浏览复用终端连接，无需新增数据库迁移。新版 GoTTY 可写实例默认开启浏览、写入和删除，根目录为 `/`。仅允许预览和下载时，设置 GoTTY 的 `--file-browser-write=false`。升级前核对操作者授权，必要时指定 `--file-browser-root` 或 `--file-browser=false`。使用外部 `HUB_ASSETS` 时需同步更新前端。参见[文件浏览部署与验证](FILE_BROWSER.md)。

Paper 主题不新增迁移，需配套升级前端与服务端主题白名单。粘贴写入确认需新版 Hub 与 GoTTY，旧 GoTTY 自动使用未确认的发送进度；两端均须配套发布各自前后端资源，无需新增数据库迁移。未启用 Hub 的 GoTTY 继续独立工作；无 ASR 能力时降级键盘输入。默认限额和状态时序见架构决策。

账号终端设置、浏览器字体缓存和迁移/回滚说明见 [TERMINAL_SETTINGS.md](TERMINAL_SETTINGS.md)。

管理员、数据路径、单文件引导和在线更新以 [ADMINISTRATION.md](ADMINISTRATION.md) 为准；容器HUB_HOME=/data对应命名卷。
