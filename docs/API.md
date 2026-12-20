# API 与传输契约 v1

API 基路径 `/api/v1`，JSON 请求和响应；错误统一 `{ "error": "invalid_request|forbidden|origin_mismatch|invalid_proxy_headers|server_shutting_down|authentication_required|rate_limit|password_length|invalid_username|username_taken|user_not_found|instance_name_exists|registration_expired|rotation_pending|config_write_failed|database_error" }`，结合 HTTP 状态处理。未知字段不授予权限。OpenAPI 路径目录见 [openapi.json](openapi.json)，设备帧结构见 [connector-v1.schema.json](connector-v1.schema.json)。动态业务校验以服务端及端到端测试为准。

外部地址随每次请求识别，支持任意指向 Hub 的域名或 IP；旧 --origin / HUB_ORIGIN / config.origin 接受但忽略。authority 使用 Host，仅实际 socket 对端可信时允许单值 X-Forwarded-Host 覆盖。浏览器 Origin 可确定 HTTP/HTTPS，但规范化后的域名和端口必须匹配该 authority；前端所有 API 发送 X-Hub-Origin（当前 location.origin），用于没有 Origin 的同源 GET，该值也须匹配 authority 且不能与 Origin 冲突。终端 WS 必须提供真正的 Origin。无浏览器来源时 scheme 使用可信 X-Forwarded-Proto 或 HTTP。默认仅信任回环代理，地址/主机名识别不采信 X-Forwarded-For、不解析 Forwarded，拒绝可信代理的重复或逗号链头（400 `invalid_proxy_headers`）；X-Forwarded-For 仅用于 IP 白名单与匿名限速的客户端地址解析，且同样拒绝歧义链。来源错误返回403 `origin_mismatch`，密码错误返回401 `invalid_credentials`；Cookie Secure、HSTS及登录和 `/me` 的 `hub_address` 共用该外部地址。详情见 [OPERATIONS.md](OPERATIONS.md)。

## 认证

`POST /auth/register`：`{username,password}` → `{id,username,csrf,hub_address,is_admin:false}` 及会话 Cookie。用户名去除首尾空白并规范为小写，3–64 位 ASCII 字母/数字/点/下划线/短横线，首位必须为字母或数字。重复或保留的 `admin` 返回409 `username_taken`；注册不能提升管理员权限。普通用户密码12–256字节，使用Argon2id保存哈希。

`POST /auth/password/login`：`{username,password}`；错误凭据返回401 `invalid_credentials`。管理员固定用户名 `admin`，首次监听前创建，密码取本次有效CLI/环境/config，非空且不超过256字节。`GET /me` 返回 `id,username,csrf,hub_address,is_admin`。

后续写操作带 `X-CSRF-Token` 和 `Content-Type: application/json`；浏览器 Origin 按上述同源规则校验。会话使用HttpOnly SameSite Cookie，HTTPS时设置Secure。`PUT /me/password`：`{password}` 撤销旧会话并返回新会话，admin同时更新私有config；启动参数仍具有最高优先级。`POST /auth/logout`退出当前；`DELETE /me/sessions`退出全部；`GET /me/sessions`列出到期时间。权限和会话每500ms复查。忘记密码使用服务器本机 `users reset-password --username USER` 命令。

`POST /auth/auto-login`：`{manual:boolean}`，IP 白名单免密入口，匿名限速与注册/登录一致。客户端地址命中规则时签发绑定该地址的会话并返回与登录相同的账号结构；未命中或地址不可解析返回403 `auto_login_unavailable`。携带 `signed-out` 标记且 `manual:false` 时返回409 `auto_login_suppressed`；`manual:true` 忽略抑制。退出登录的响应会写入 `signed-out` Cookie 标记。规则管理仅管理员：`GET /admin/ip-rules` 返回 `{rules:[{id,cidr,username,created}],client_ip,match}`；`POST /admin/ip-rules` `{cidr,username}` 校验网络格式（400 `invalid_ip_rule`）与账号存在性（400 `unknown_username`）；`DELETE /admin/ip-rules/:id` 删除并立即撤销其签发的免密会话。客户端地址仅在 socket 对端属于 trusted_proxies 时经 X-Forwarded-For 从右向左解析，失败一律关闭而非回退。

## 工作台与授权

`GET /instances` 返回当前用户有权访问的实例、角色、状态和能力。`GET /events` 使用会话 Cookie 鉴权。事件 `instances` 每秒提供完整授权快照，`workspace` 在首次推送及修订号变化时提供账号工作区的修订号。`GET/PUT /me/preferences` 保存语言等通用偏好，也供首次升级时读取旧布局。

`GET /me/workspace` 返回 `{revision, writeId, units}`。尚未迁移的账号收到 `revision: 0` 和 `units: null`。列表按大屏标签顺序排列，独立实例为 `{id, hidden?}`，分屏组为 `{id, members}`，其中 `members` 是有序的实例 ID 列表。

`PUT /me/workspace` 接收 `{revision, writeId, units}` 并在同一事务内更新布局与修订号。`writeId` 是 32 位十六进制标识，同一个标识重试返回原操作的修订号和 `replayed: true`。客户端据此重新读取最新布局。修订号落后或成员授权变化返回 HTTP 409，错误为 `workspace_conflict` 或 `workspace_members_changed`。焦点、分页模式与小屏排序由浏览器保存。

所有者通过 `GET /instances/{id}/grants` 读取授权，`PUT` 同路径 `{username,role:"operator"|"observer"}` 更新，`DELETE /instances/{id}/grants/{username}` 撤销。所有者不能移除自己；授权变更增加版本，使旧票据/流失效。`DELETE /instances/{id}/binding` 解绑；`POST /instances/{id}/credentials/rotate` 在线两阶段轮换。

### 设备注册与本机接入

GoTTY 本机管理接口与 Hub 注册接口的必填字段不同。首次接入时，可向 GoTTY 的 `POST /-/hub`（默认基路径）发送以下 JSON，请求需要主站管理权限及 `Content-Type: application/json`。

```json
{"URL":"https://hub.example.com"}
```

GoTTY 会填入 `admin` 和实际监听端口，再生成并保存注册所需的请求 ID 与 claim。直接调用 Hub 注册接口时仍须提供全部四个字段。

`POST /instances/register` 接收 `{username,name,request_id,claim}` → `{instance_id,credential,protocol:1}`。公开且限流的设备注册接口，必须提供已存在用户名，否则404 `user_not_found`，不隐式创建用户。GoTTY 在发送请求前补全用户名（默认 `admin`）和实例名（默认实际监听端口）。同一 owner 下名称去除首尾空白、ASCII 大小写不敏感，最多 80 个 Unicode 字符且不能含控制字符。在线同名返回 409 `instance_name_exists`。离线同名时，在同一事务内为旧名称添加随机后缀，必要时截短原名，新实例获得独立 ID 和凭据。旧设备的授权与工作区仍关联原 ID。request_id/claim由本机生成并在请求前私有落盘，均为256位随机hex，用户无需输入或验证。

事务原子创建实例、owner授权和幂等记录。相同请求ID、用户和claim恢复相同结果；不同持有秘密或用户拒绝。解绑或轮换后不可通过旧注册请求恢复凭据，返回409 `registration_expired`。Hub只保存claim与设备凭据摘要；GoTTY后端私有保存设备秘密，不返回页面。知道用户名可将新设备注册给该用户，不能登录用户或访问其已有实例。

GoTTY本机 `GET -/hub` 返回地址、用户名、显示名、实例ID、连接状态和paused状态；`POST -/hub` 接收 `{URL,Username?,Name?,Action?:"connect"|"reconnect"|"disconnect"}`，缺省为connect。disconnect仅需Action，保存暂停状态并关闭隧道；reconnect复用已有设备身份；相同Hub和用户名下编辑显示名更新原实例。改变目标失败保留原绑定，暂存的注册claim在私有.pending文件中支持幂等重试。主站使用既有GoTTY权限；无密码且启用Hub时允许主站管理，分享页面一律拒绝。错误 `{error,message}`，未知用户保留404与错误码，前端提供Hub注册链接。

## 浏览器 WS

先 `POST /instances/{id}/terminal-tickets` 获得30秒一次性 ticket。WS `/terminal-connections/{id}/ws` 的升级检查 Cookie 和 Origin；5秒内首条 JSON `{ticket,epoch?,offset?,channel?:"terminal"|"asr"}`，成功才创建远端流。票据绑定实例/会话/授权版本，不放 URL。

Hub 页面先等待旧连接的终端解析队列排空，再请求 ticket，收到后才创建 WS；WS 打开立即发送初始化帧，获取票据和渲染历史不会占用服务端5秒认证窗口。客户端为获取票据、建立连接、等待首条终端协议响应分别设置10秒期限。票据过期或认证超时仅自动重新取票一次；确定的浏览器策略拦截、权限或协议拒绝停止自动重试，用户可通过终端菜单“刷新”重试。普通网络错误继续退避重连，至少稳定收到终端协议消息5秒才重置退避；限流至少等待60秒，页面恢复不会绕过等待。

终端后续采用原有 WebTTY 字符串：`1`+base64 输入，`3`+尺寸 JSON；服务端 `1`+base64 输出，回放 epoch/offset 保持原核心实现。`{viewing:boolean}` 上报可见且聚焦视图，3秒续约、10秒过期。观察者只接收输出，不得输入/resize/文件/ASR。ASR 后续音频二进制及 `Done` 文本沿专用通道传到已配置后端。

### 文件浏览与媒体消息

浏览器和设备通过已授权的终端流交换文件消息。初始化帧 `4` 的顶层偏好 `"file-browser":"socket"` 表示该连接可用文件浏览。仅有设备的 `files` 能力不足以显示浏览按钮。观察者不能发送帧 `6`，GoTTY 还会独立验证浏览开关、客户端和路径。

| 方向 | 帧 | 内容 |
| --- | --- | --- |
| 浏览器 → GoTTY | `6` + JSON | `v`、`id`、`op`，按操作提供 `path`、`offset` 或 `token`。 |
| GoTTY → 浏览器 | `f` + JSON | 文件浏览返回 `op:"file"`、请求 ID 和结果或 `error`。只发给原连接。 |

`cwd` 查询设备目录，`list` 分页列出目录，`stat` 查询元数据，`read` 按字节偏移读取 Base64 编码的分块，`thumbnail` 和 `archive` 请求预览，`release` 释放选择且无响应。根目录用 `.` 表示。`list` 的分页偏移使用服务端返回值。

当设备返回支持 `range` 的音视频 `stat` 时，Hub 附上随机 `relay`。浏览器用 `GET /api/v1/file?key=<relay>` 读取当前文件，支持单个字节范围、后缀范围和 HEAD，返回 200、206 或 416。需同一登录会话，代理应保留 Range 且禁用缓存和查询参数日志。Hub 通过原终端发送 `range`，每块重新检查授权，切换选择和断线会撤销地址。此接口不接受文件路径。

`cwd` 会附加按账号和实例区分的收藏存储标识。新版设备在可写会话中默认开放 `mkdir`、`move`、`remove` 与 `begin/append/finish/abort`，权限由 GoTTY 校验。

可选命令 `gotty-play` 共用帧前缀，使用 `open`、`accept`、`ack`、`cancel` 控制传输。浏览器收到 `offer` 后要求用户确认，随后接收 `chunk`、`end` 或 `error`。详见[文件浏览及联合验证](FILE_BROWSER.md)。

## 设备 WS

`/connector/v1/connect` 用 Authorization Bearer 设备凭据和 `X-Instance-ID` 实例身份请求头鉴权。首帧 hello 协商 protocol=1，Hub 在 hello_ack 中返回 generation 和当前显示名 name，便于旧设备重连时同步名字。帧 `{kind,stream?,data}`；种类、限额、时序、替换与轮换参见 [架构决策](ARCHITECTURE_DECISIONS.md)。data 帧的 JSON data 是 WebTTY 原始字符串，避免重新解释终端内容；ASR 二进制按 base64 包装。

双方必须释放 close 对应流，未知流不能创建目标。64流/设备，128帧队列，1MiB/帧，10秒发送超时。浏览器与设备身份分离；不提供任意地址代理或本机管理 API 透传。

设备改名：`POST /connector/v1/name`（不带 `/api/v1` 前缀），`X-Instance-ID` + `Authorization: Bearer 设备凭据`，JSON `{name}`；同名409，错误设备身份403，不接受Cookie替代设备凭据。

终端初始化的WebTTY `4`消息包括字号、字体、光标、回滚行数和 `hub-config`（内置themes、mobile_keys、ASR热键/延迟、restart_mode、share_enabled），先于回放输出发送。设备声明 `controls:true` 后，已鉴权终端WS接受 `{control:{id,action,payload:{...}}}`，action仅允许 `restart/shares/share_create/share_stop/share_restart/share_delete`，限实例owner。Hub转发control帧，GoTTY按open帧角色再次校验，control_result帧在浏览器映射为 `{control_result:{id,value?,error?}}`，不进入WebTTY解析器。每请求最大16KiB、每设备同时一个操作、浏览器60秒超时，断线清理请求。此功能不透传任意HTTP端点。

## 管理接口

`/me` 和登录响应包含 `is_admin`。所有 `/admin/*` 服务端复核数据库管理员标记；写操作继续要求CSRF与精确Origin。GET `/admin/dashboard` 统计平台元数据；GET `/admin/logs` 限定当前日志尾部128KiB；GET `/admin/version` 检查固定GitHub仓库最新Release；GET/POST `/admin/upgrade` 读取进度/提交升级；POST `/admin/restart` 确认重启。升级与重启互斥，冲突409 `operation_active`，发布不可达502 `release_unavailable`。

服务退出期间拒绝新请求并返回503 `server_shutting_down`；已有SSE以EOF结束，WS普通退出关闭码1001、后台重启1012。连接排空最多3秒、进程退出总预算5秒。停止不会撤销会话/票据/绑定或终止GoTTY PTY。
