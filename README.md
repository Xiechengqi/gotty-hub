<h4 align="right"><a href="README_EN.md">English</a> | <strong>简体中文</strong></h4>

<p align="center">
  <img src="resources/icon.svg" alt="GoTTY icon" width="72" height="72">
</p>

<h1 align="center">GoTTY Hub</h1>

<p align="center"><strong>把分散的 GoTTY 实例接入同一个终端工作台。</strong></p>

<p align="center">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust">
  <img alt="React" src="https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react">
  <img alt="Terminal" src="https://img.shields.io/badge/xterm.js-6.x-111827?style=flat-square">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-amd64%20%2F%20arm64-2563eb?style=flat-square&logo=linux">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

GoTTY Hub 是 [GoTTY](https://github.com/Xiechengqi/gotty) 的自托管终端工作台。各台设备上的 GoTTY 主动连接 Hub，用户通过一个网页登录、切换终端和管理实例授权，无需浏览器直接访问每台设备的 GoTTY 端口。

Hub 以单个二进制程序发布，内嵌 React / xterm.js 前端，使用 Rust / Axum 和 SQLite 提供账号、设备连接及终端中继。终端复用 GoTTY 的 WebTTY 与显示偏好核心，PTY 和命令进程始终运行在 GoTTY 所在设备。

典型链路：

```text
browser
  -> HTTP / WebSocket
  -> gotty-hub
  -> authenticated terminal relay
  -> gotty (over its outbound WS / WSS connection)
  -> PTY
  -> local command / shell
```

每个实例对应 GoTTY 当前共享的 PTY。多个浏览器可以访问同一会话，切换实例不会重启远端命令。

## 特性

- 用户名 / 密码注册和登录，固定 `admin` 管理员账号，首次启动交互设置管理员密码。
- 终端铺满浏览器可视高度。灰色 tab 行默认 80% 不透明，独立实例和分屏组的标签等宽，右端保留“＋”和设置。实例注册后自动出现 tab，首次查看时建立连接，旧版本关闭过的实例可从“＋”重新打开。
- 工作区宽度至少 728 CSS 像素、布局视口高度至少 500 CSS 像素时，右键标签可多选终端新建分屏或加入已有组。组内使用等大网格，可选择按页查看。分组随账号恢复。小屏只显示普通实例标签和当前终端，顺序保存在当前浏览器。
- 点击分屏窗格右上角的终端名可临时居中放大，背景显示毛玻璃遮罩。点击边框外右上角的浅色圆形按钮、再次点击终端名或点击遮罩均可还原；Esc 保留给终端。放大保留连接和内容，不保存到账号布局。
- 左键点击标签直接切换，按住左键拖动排序，分屏组整体移动。右键打开实例或分屏组的操作菜单，菜单与顶栏共用颜色和透明度。删除解除 Hub 绑定，仅所有者可确认执行。触屏再次轻点当前标签打开菜单，长按排序。键盘可用 Shift+F10 打开菜单。
- 支持触控板双指横滑切换相邻终端，macOS 默认开启，可在“终端设置”中关闭或在其他平台开启，仅保存在当前浏览器。分屏按整组切换，窄屏按单个标签切换；有横向溢出的终端保留内容滚动，此时可在 tab 行滑动。详见 [手势实现与 review](docs/TAB_SWIPE_REVIEW.md)。
- 状态点与远端 GoTTY 同步：红色为正在查看、黄色为未查看时有新输出、绿色为输出已停止但尚未查看、灰色为无未读输出；离线使用独立图标。
- xterm.js 终端，默认 Nord 主题、内置 DejaVu Sans Mono 字体和 14px 字号；主题、字号和字体在“设置 → 终端设置”统一调整，保存到当前账号并应用于全部终端；可选 Paper 柔和米色主题（背景 `#f5f5d5`），并可调整 tab 背景透明度（0–100%）。
- 其他开源字体按需从本站加载并缓存到浏览器，刷新后复用字体数据；光标和回滚设置继续由 GoTTY 配置提供。
- 大文本粘贴在网页中央显示进度、实例名、字节数及“停止”；支持远端写入确认，断线不自动重发。旧 GoTTY 显示未确认的发送进度。详见 [粘贴实现与 review](docs/TERMINAL_PASTE_REVIEW.md)。
- 多端通过 Hub 打开同一终端时，默认的 `adaptive` 策略按可见、可写窗口中能容纳的最多列数排版。行数由 GoTTY 选出的控制端决定，优先使用桌面端。字号、字距和行高保持原设置。连接数提示显示共享网格和本地容量。详见 [自适应尺寸说明](docs/ADAPTIVE_GEOMETRY_REVIEW.md)。
- 例如电脑六分屏的窗格能显示 76 列，横屏手机能显示 99 列，程序就按 99 列排版。电脑上可拖动底部滚动条，或按住 Shift 用鼠标左键左右拖动。电脑放大窗格后，若一行超出手机屏幕，手机可左右滑动查看。
- 单终端刷新保留渲染器和历史。整页刷新恢复 GoTTY 内存中的历史、Vim 屏幕及光标，默认保留 5000 行。详见 [数据流实现与 review](docs/TERMINAL_DATAFLOW_REVIEW.md)。
- 终端工具栏提供连接数、清屏、文件浏览、文件上传和分享管理；标签菜单中的重启使用电源图标并需确认。实例详情侧栏、授权编辑、设备凭证轮换、关闭标签及左右移动按钮已移除。
- 移动端软键盘打开时显示与 GoTTY 一致的两行 16 键，支持一次性 Ctrl / Alt / Shift 和导航键长按。
- 所有者、操作者、观察者三种角色；终端输入、文件和语音同时受 Hub 授权与 GoTTY 配置约束。
- 原生文件上传、拖放上传、ZMODEM 传输和可选 ASR 语音输入；ZMODEM 需要远端安装 `rz` / `sz`。
- 原生上传显示进度、已传字节和文件名；支持错误重试。支持写入确认的 GoTTY 会在文件保存后显示“上传成功”，取消或断线清理未完成的临时文件；旧版显示“已发送，未获写入确认”。详见 [上传修复与验证](docs/TERMINAL_UPLOAD_REVIEW.md)。
- 自动重连和输出回放，支持从 GoTTY 断开连接或从 Hub 删除实例绑定。
- 右上角“设置”菜单提供终端设置、控制台（统计、在线升级、重启和日志，仅 `admin`）、修改密码，以及退出当前账号或所有设备；菜单顶部显示账号名及中英切换。
- Linux amd64 / arm64 单文件发布，默认数据目录为 `~/.gotty-hub`。

## 快速开始

Linux amd64 安装：

```bash
wget https://github.com/Xiechengqi/gotty-hub/releases/download/latest/gotty-hub-linux-amd64 -O /usr/local/bin/gotty-hub && chmod +x /usr/local/bin/gotty-hub
```

Linux arm64 安装：

```bash
wget https://github.com/Xiechengqi/gotty-hub/releases/download/latest/gotty-hub-linux-arm64 -O /usr/local/bin/gotty-hub && chmod +x /usr/local/bin/gotty-hub
```

首次启动：

```bash
gotty-hub
```

按提示输入一个非空管理员密码。用户名固定为 `admin`，密码保存到权限为 `0600` 的 `~/.gotty-hub/config`；后续启动读取已保存的配置。

默认监听 `0.0.0.0:8088`。本机浏览器打开：

```text
http://localhost:8088
```

远程访问时将 `localhost` 替换为服务器 IP 或指向 Hub 的域名。使用 `admin` 登录可进入控制台，也可以在登录页注册普通账号。

## 接入 GoTTY

启动时指定 `--hub-url` 即可自动接入。用户名默认为 `admin`，显示名默认为 GoTTY 的实际监听端口。下面的第一条命令会在 `admin` 名下注册 `2222`，第二条命令指定账号和显示名。

```bash
gotty -w -p 2222 --hub-url https://hub.example.com bash
gotty -w -p 2222 --hub-url https://hub.example.com --hub-user alice --hub-name dev bash
```

也可启动 `gotty -w bash` 后点击右上角“接入 Hub”。只需填写 Hub 根地址，可修改预填的用户名和显示名。用户名必须已存在，设备注册无需提供 Hub 密码。请确认目标账号可信，尤其是在允许写入的终端上。

同一账号下，名字去除首尾空白后按 ASCII 大小写不敏感匹配。在线同名会拒绝注册。新版 Hub 允许新设备复用离线实例的名字，例如新设备使用 `2222`，旧设备改为 `2222 [随机后缀]`。两台设备的身份、凭据和授权相互独立。旧设备重新连接后使用带后缀的名字。该规则仅适用于新注册，手动改名仍要求名字唯一。

**部署与升级**

在运行 GoTTY 的设备上配置 `GOTTY_HUB_URL`、`GOTTY_HUB_USER` 和 `GOTTY_HUB_NAME`，或使用 GoTTY 配置文件中的 `hub_url`、`hub_user` 和 `hub_name`。仅地址必填。配置地址后，重启 GoTTY 会再次接入，即使之前手动断开。GoTTY 升级后可使用启动参数，Hub 升级后才支持离线同名复用。恢复原设备及授权时请使用原绑定文件，详见[设备接入与身份恢复](docs/OPERATIONS.md#设备接入与身份恢复)。

成功后显示绿色提示，配置变为只读；可以通过“编辑”修改配置、“重新接入”复用身份，或“断开”停止连接并保留配置。GoTTY 的 Hub 功能默认开启，HTTP 和 HTTPS 均可使用；`--hub-disabled` 关闭 Hub 功能，`--hub-allow-http=false` 仅允许 HTTPS。

绑定凭据按稳定的监听地址、端口和路径隔离，保存在 GoTTY 设备的 `~/.gotty/hub/<标识>.json`；若 `~/.gotty` 是配置文件，则使用 `~/.gotty-hub-bindings/<标识>.json`。同一身份文件禁止多个进程同时使用。旧共享文件不会被自动复用，迁移方法见 [实例身份迁移](docs/WORKSPACE_RECOVERY.md)。已有 GoTTY 密码时复用登录态，无密码时主站访问者可以管理绑定；分享页面不能管理 Hub 配置。

## 在终端中浏览文件

在 **GoTTY 所在主机**运行以下命令。新版 GoTTY 可写会话默认开启浏览、写入和删除，根目录为 `/`。升级已有实例时保留原监听地址、端口、基路径和身份文件。

```sh
gotty --address 127.0.0.1 -w bash
```

1. 在 Hub 打开该终端，点击右上角上传按钮旁的**浏览文件**。每个标签页和分屏使用各自实例的目录。无需安装 shell 命令。
2. 列表视图下单击目录展开，点击行末箭头进入目录。执行 `cd` 后点击侧栏「终端目录」重新定位。目录属于 GoTTY 主机，嵌套 SSH 不会切换文件来源。
3. 单击文件预览，用上下键切换，空格进入 Quick Look，Esc 返回。手机上点左上角返回列表。关闭面板后焦点回到原终端。

支持图片缩放、音视频播放、文本和 Markdown 阅读、PDF 预览、ZIP/TAR 目录及下载。音视频和 PDF 取决于浏览器支持。配套升级 Hub 和 GoTTY 后，支持的音视频可按需读取和跳播。旧设备和其他 Blob 下载仍有 512 MiB 限制。

工具栏可切换图标、列表、分栏和画廊。分栏中单击目录进入，列表中单击目录展开文件树。黄色按钮最小化后，再点终端右上角的文件夹即可恢复。右键或打开「操作」菜单可收藏目录、复制路径，或在终端填入带引号的 `cd` 命令，按回车后才执行。收藏和最近目录保存在当前浏览器标签页中。

支持 ⌘1–4 切换视图、⌘↑ 返回上级、⌘↓ 打开、⌘⇧G 前往目录、⌘⇧. 切换隐藏文件、⌘F 筛选、⌘I 查看简介。其他平台可以用 Ctrl 代替 ⌘。部分组合键可能被浏览器保留。

**可写会话默认允许文件写入和删除。** 可新建目录、上传文件，在 Linux 和 macOS 上还可改名、移动。删除需确认，仅限文件和空目录，永久生效。上传单文件最多 512 MiB，不覆盖已有文件。默认根目录为 `/`，Hub 所有者和操作者可在 GoTTY 服务账号权限范围内修改或删除系统文件。建议用 `--file-browser-root` 限定目录。可用 `--file-browser-delete=false` 单独关闭删除，或用 `--file-browser-write=false` 关闭文件浏览器的所有写操作。

**按钮未显示时**，确认 GoTTY 启用了 `--permit-write` 且未关闭浏览，当前账号为所有者或操作者，并且 Hub 前端已升级。默认范围包括服务账号可读取的系统文件和隐藏文件。可用 `--file-browser-root "$PWD"` 限定范围，或用 `--file-browser=false` 关闭文件浏览。详见[部署、排查与联合验证](docs/FILE_BROWSER.md)。

## 账号与权限

普通用户名为 3–64 位 ASCII 字母、数字、点、连字符或下划线，以字母或数字开头，登录时不区分大小写。普通用户密码为 12–256 字节，数据库保存 Argon2id 哈希。

实例按以下角色校验权限，既有授权继续有效。网页中的授权编辑和设备凭据轮换入口已移除：

| 角色 | 能力 |
| --- | --- |
| 所有者 | 使用终端、删除实例绑定；设备支持时可重启 GoTTY 和管理分享 |
| 操作者 | 使用终端输入和文件传输，按实例配置浏览文件或使用语音输入 |
| 观察者 | 查看终端和调整自己账号的终端显示设置 |

写入能力仍由 GoTTY 的 `--permit-write` 控制；观察者始终只读。知道用户名可以将自己控制的 GoTTY 注册给该用户，但不能因此登录该账号或访问其已有实例。

忘记普通用户密码时，在 Hub 服务器上执行：

```bash
gotty-hub users reset-password --username alice
```

重置后撤销该用户已有会话。管理员可通过修改本地配置或启动时传入 `--password` 恢复访问。

## 配置文件

默认配置路径为 `~/.gotty-hub/config`，内容为 JSON：

```json
{
  "password": "YOUR_ADMIN_PASSWORD"
}
```

该文件保存原始管理员密码，权限为 `0600`，父目录为 `0700`。管理员密码非空、不能全为空白，最多 256 字节。

启动时临时覆盖管理员密码：

```bash
gotty-hub serve --password 'YOUR_ADMIN_PASSWORD'
```

显式保存配置，或检查已保存的配置：

```bash
gotty-hub config --password 'YOUR_ADMIN_PASSWORD'
gotty-hub check
```

密码优先级为 `--password` / `--password-stdin` > `HUB_PASSWORD` > config。已有配置时，启动参数和环境变量覆盖只对本次进程生效；`config` 子命令负责持久化，也支持 `configure` 别名。密码从标准输入传入时使用 `--password-stdin`。

常用环境变量：

| 变量 | 用途 |
| --- | --- |
| `HUB_LISTEN` | 监听地址，默认 `0.0.0.0:8088` |
| `HUB_HOME` | 数据根目录，默认 `~/.gotty-hub`；覆盖值必须是绝对路径 |
| `HUB_PASSWORD` | 覆盖管理员密码，优先级低于 CLI、高于 config |
| `HUB_TRUSTED_PROXIES` | 可信代理 IP / CIDR，逗号分隔；默认只信任回环，`none` 禁用转发头 |
| `HUB_DATABASE` | 自定义 SQLite 连接 URL，默认使用数据目录中的 `hub.db` |
| `HUB_ASSETS` | 可选的完整前端构建目录；默认使用内嵌资源，外部资源在启动时固定为快照 |

可信代理配置优先级为 `--trusted-proxies` > `HUB_TRUSTED_PROXIES` > config 的 `trusted_proxies` 数组 > 回环默认值。完整说明见 [管理员与配置](docs/ADMINISTRATION.md)。

## 控制台

以 `admin` 登录后，点击导航栏右上角“设置”，选择“控制台”：

- **统计**：用户数、注册 / 在线 / 离线实例、有效会话、运行时间、版本和提交信息。
- **升级 / 重启**：检查本仓库的 `latest` Release，校验 SHA256，备份旧程序和数据库后替换并重启。替换程序前可在升级进度旁点击“取消”，取消后 Hub 继续运行。在“高级设置 → GitHub Proxy”选择下载来源。默认“不使用（直连）”，只访问 GitHub。可选 `https://sina.dev` 或自定义 HTTPS 代理前缀。选择后自动保存，自定义地址在按回车或离开输入框时保存。设置保存在服务端 `HUB_HOME/upgrade-settings.json`，同一 Hub 的管理员共用，重启后仍然生效。自定义代理只下载程序包，版本和校验值仍从 GitHub 或内置镜像获取。升级或重启完成后，已登录的工作区会自动刷新。短暂网络中断只会触发重连。
- **日志**：查看当前日志末尾，自动刷新；日志不记录密码、Cookie、设备秘密或终端负载。

前台 Ctrl-C / SIGTERM 与后台重启共用退出流程，主动关闭 SSE / WebSocket，保留用户会话、设备绑定和远端 PTY。连接排空最多 3 秒，总退出上限 5 秒；再次发送退出信号会立即强制结束。

## 反向代理

Hub 接受任意指向它的域名或 IP，更换域名无需修改配置或重启 Hub。`--origin`、`HUB_ORIGIN` 和旧 config 中的 `origin` 已弃用，兼容接受但忽略。

HTTPS 通过反向代理提供。保留外部 `Host` 时，浏览器来源可用于识别当前 HTTPS 地址；若代理改写了 `Host`，由可信代理覆盖 `X-Forwarded-Host`。浏览器来源的域名和端口仍需匹配本次请求地址。

Nginx 的 `http` 段添加：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}
```

在已配置域名和 TLS 证书的 `server` 中使用：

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

代理需支持 WebSocket，并关闭 SSE 缓冲。容器或跨机器代理改写 `Host` 时，应配置实际代理的 IP / CIDR。Caddy、Docker Compose、备份恢复和页面资源缓存说明见 [部署与运维](docs/OPERATIONS.md)。

## 文件和运行态

| 路径 | 用途 |
| --- | --- |
| `~/.gotty-hub/config` | 管理员密码及可选可信代理配置 |
| `~/.gotty-hub/hub.db` | SQLite 账号、授权、会话、实例和用户偏好 |
| `~/.gotty-hub/logs/hub.log.*` | 轮转日志 |
| `~/.gotty-hub/ui-assets/` | 当前及前两代前端 hash 资源归档 |
| `~/.gotty-hub/upgrade.json` | 升级状态 |
| `~/.gotty-hub/updates/` | 升级暂存、旧程序和数据库备份 |

`HUB_HOME` 覆盖整个数据根目录。GoTTY 的 PTY、命令和设备身份保留在各自设备上。

## 构建

需要 Rust stable、Node.js 24、npm 和 GNU Make：

```bash
git clone https://github.com/Xiechengqi/gotty-hub.git
cd gotty-hub
make build
```

产物为 `target/release/gotty-hub`，包含前端静态资源。共享终端核心通过 `frontend/vendor/` 中带 npm integrity 的版本包锁定，Hub 可独立构建。

开发时，完成前端构建后启动后端：

```bash
cargo run --locked
```

另一个终端启动 Vite：

```bash
cd frontend
npm run dev -- --port 5178
```

打开 `http://localhost:5178`；Vite 将 API / Connector 转发到 `8088`。`?preview=1` 仅展示演示数据。

## 验证与发布

单元测试和静态检查：

```bash
make check
cargo test --locked
(cd frontend && npm test)
python3 scripts/check-core.py
git diff --check
```

[发布工作流](.github/workflows/build-release.yml) 在推送 `main`、推送 `v*` 标签或手动触发时运行前端类型检查与构建、Rust 检查，以及隔离进程中的配置引导、HTTPS 反代、WSS / SSE、退出重启和静态资源 HTTP 检查。GitHub Actions 不运行 UI 测试，包括前端组件测试及浏览器测试，也不得新增这类步骤。UI 回归仅在 Actions 之外经授权的隔离测试环境中运行，不得针对正在运行的 GoTTY 或 Hub 服务执行。

验证通过后构建 Linux amd64 / arm64 静态 musl 二进制及 SHA256 文件，统一更新名为 `latest`、标签为 `latest` 的 Release。下载地址保持不变，发布说明记录实际提交。真实 GoTTY 集成和负载脚本分别见 [run-integration.py](tests/run-integration.py) 与 [run-load.py](tests/run-load.py)。

## 项目文档

- [文件浏览部署、权限和联合验证](docs/FILE_BROWSER.md)
- [管理员、配置与在线更新](docs/ADMINISTRATION.md)
- [部署、反向代理、备份与恢复](docs/OPERATIONS.md)
- [架构决策、协议及兼容边界](docs/ARCHITECTURE_DECISIONS.md)
- [API 与设备协议](docs/API.md)
- [终端与设备接入 Review](docs/TERMINAL_AND_BINDING_REVIEW.md)
- [页面加载、移动终端与同步排序 Review](docs/UI_LOADING_AND_TERMINAL_REVIEW.md)
- [账号终端设置与字体缓存](docs/TERMINAL_SETTINGS.md)
- [终端设置与字体整体 Review](docs/TERMINAL_SETTINGS_REVIEW.md)
- [实施规划](docs/IMPLEMENTATION_PLAN.md) 与 [历史 Review](docs/IMPLEMENTATION_REVIEW.md)

## License

[MIT](LICENSE)

真实浏览器回归（12 个 GoTTY、Vim、回放、布局恢复与移动端）见 [workspace-regressions.cjs](tests/workspace-regressions.cjs)，运行方式见 [工作区修复与迁移](docs/WORKSPACE_RECOVERY.md)。
