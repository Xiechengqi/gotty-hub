# Hub 终端文件浏览与快速预览

[使用方法](../README.md#在终端中浏览文件) · [English quick start](../README_EN.md#browse-terminal-files) · [WebTTY 协议](API.md#文件浏览与媒体消息)

## 启用与升级

1. 更新 Hub 至包含 `@gotty/terminal-core` 0.14.0 或兼容版本的构建。默认使用二进制内嵌的前端。如果部署设置了 `HUB_ASSETS`，同步更新该目录，避免继续加载旧资源。
2. 在运行 GoTTY 的机器上检查 `gotty --help`，确认支持 `--file-browser` 和 `--file-browser-root`。新版 GoTTY 使用 `-w` 即可浏览。要限制目录，可按下例配置 GoTTY，替换示例路径。无需修改 Hub 数据库或 shell 启动脚本。
3. 保持实例的监听地址、端口、基路径和绑定身份文件不变，重启 GoTTY 并重新连接。确认右上角上传按钮旁有文件夹图标。

```hcl
permit_write = true
file_browser_root = "/srv/project"
```

可写实例默认开启浏览、写入和删除，`file_browser_root` 默认为 `/`，范围包括服务账号能读取的系统文件。使用 `file_browser = false` 可关闭浏览。不要把敏感目录挂载到浏览根目录中。

## 谁能看到哪些文件

| 条件 | 行为 |
| --- | --- |
| 所有者或操作者，设备可写并开启文件浏览 | 可浏览、预览和下载 GoTTY 服务进程在根目录内能读取的普通文件，包括隐藏文件。默认还可在服务账号权限范围内写入和删除。 |
| 观察者、只读实例 | 不显示按钮。Hub 拒绝观察者的文件控制帧。 |
| 旧实例或未启用文件浏览 | 可以保留原有上传功能。没有浏览按钮。 |
| 多个标签或分屏 | 每个终端独立请求其设备目录。关闭面板后，输入焦点回到原终端。连接中断会关闭面板。 |

文件源是运行 GoTTY 的主机。每次打开面板时从浏览根目录开始。点击侧栏「终端目录」会重新查询终端进程的当前目录，无法定位时回到根目录。进入嵌套 SSH 或 tmux 不会自动切换到另一台机器或窗格。根目录设置不会隔离 shell 或改变上传目标。仅应给可信用户授予操作者角色。

工具栏可切换图标、列表、分栏和画廊。分栏中单击目录进入，列表中单击目录展开文件树。黄色按钮最小化后，再点终端右上角的文件夹即可恢复。右键或打开「操作」菜单可收藏目录、复制路径，或在终端填入带引号的 `cd` 命令，按回车后才执行。收藏和最近目录保存在当前浏览器标签页中。

支持 ⌘1–4 切换视图、⌘↑ 返回上级、⌘↓ 打开、⌘⇧G 前往目录、⌘⇧. 切换隐藏文件、⌘F 筛选、⌘I 查看简介。其他平台可以用 Ctrl 代替 ⌘。部分组合键可能被浏览器保留。

**可写会话默认允许文件写入和删除。** 可新建目录、上传文件，在 Linux 和 macOS 上还可改名、移动。删除需确认，仅限文件和空目录，永久生效。上传单文件最多 512 MiB，不覆盖已有文件。默认根目录为 `/`，Hub 所有者和操作者可在 GoTTY 服务账号权限范围内修改或删除系统文件。建议用 `--file-browser-root` 限定目录。可用 `--file-browser-delete=false` 单独关闭删除，或用 `--file-browser-write=false` 关闭文件浏览器的所有写操作。

## 传输与限制

Hub 通过已授权的终端 WebSocket 转发文件请求，不需要公开设备 HTTP 端口。文件内容不进入 PTY 或终端回放。浏览器按需请求每块最多 256 KiB 的数据。切换文件会停止后续读取，断线后需重新选择文件。

- 支持的音视频通过会话绑定的同源 `/api/v1/file` 按需读取，无需等待整文件。旧设备、其他下载、图片原图和 PDF 仍按 Blob 组装，每个文件上限为 **512 MiB**。浏览器需要支持相应编码和 PDF 阅读器。手机上可用内存可能更少。
- 文本和 Markdown 分段预览，最多 2 MiB。ZIP 文件最大 32 MiB，支持未压缩的 TAR。压缩包只展示目录，最多 256 条。
- GoTTY 直连入口支持 HTTP Range，适合大视频和大文件下载。可选 `gotty-play` 命令的 `--media-max-size` 不调整 Hub 文件浏览上限。
- 代理应允许 WebSocket 升级和 Connector v1 的 1 MiB 消息。若额外设置 CSP，需允许 `img-src` 使用 `data:`、`blob:`，以及 `media-src` 和 `frame-src` 使用 `blob:`。保留 Hub 对脚本来源的限制。

## 排查

| 现象 | 优先检查 |
| --- | --- |
| 只有上传按钮 | 设备是否实际加载新参数，是否更新了 Hub 前端，连接初始化的偏好是否包含 `"file-browser":"socket"`。 |
| 看到其他目录 | 查看侧栏主机名与底部路径，检查当前分屏和设备的 `file_browser_root`。 |
| 能列出文件但无法预览 | 检查服务进程读取权限、文件大小、浏览器编码支持及 CSP 报错。先用一张小 PNG 验证连接。 |
| 预览中途断开 | 检查设备在线状态、授权变化和代理消息大小限制。重连后重新打开面板。 |

## 联合回归

在 Hub 仓库根目录手动运行。以下命令假设 GoTTY 仓库位于相邻的 `../gotty`，两边使用匹配的共享组件源码。需安装 Go、Rust、Node.js 和 Chrome。测试创建临时数据库、账号及本机实例，使用内嵌 Hub 前端。

```sh
set -eu
python3 scripts/check-core.py ../gotty
(cd frontend && npm ci && npm test && npm run build)
cargo build --release --locked
(cd ../gotty && go build -o builds/gotty-files-test .)
export HUB_BINARY="$PWD/target/release/gotty-hub"
export GOTTY_BINARY="$(realpath ../gotty/builds/gotty-files-test)"
export CHROMIUM_EXECUTABLE="$(command -v google-chrome)"
WORKSPACE_SUITE=files node tests/workspace-regressions.cjs
```

[文件浏览用例](../tests/file-browser-regressions.cjs)检查桌面和触屏工具栏、图片解码、音视频播放进度、540 MiB WAV 跳播、范围与会话校验、下载字节一致性、实例目录隔离、分屏焦点、断线重连及观察者拒绝。另可分别使用 `WORKSPACE_SUITE=media` 和 `WORKSPACE_SUITE=virtual-keyboard` 验证可选命令和虚拟键盘。
