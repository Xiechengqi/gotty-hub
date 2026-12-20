<h4 align="right"><strong>English</strong> | <a href="README.md">简体中文</a></h4>

<p align="center">
  <img src="resources/icon.svg" alt="GoTTY icon" width="72" height="72">
</p>

<h1 align="center">GoTTY Hub</h1>

<p align="center"><strong>Bring your GoTTY instances together in one terminal workspace.</strong></p>

<p align="center">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust">
  <img alt="React" src="https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react">
  <img alt="Terminal" src="https://img.shields.io/badge/xterm.js-6.x-111827?style=flat-square">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-amd64%20%2F%20arm64-2563eb?style=flat-square&logo=linux">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

GoTTY Hub is a self-hosted terminal workspace for [GoTTY](https://github.com/Xiechengqi/gotty). GoTTY instances connect outbound to Hub, giving users one web interface to sign in, switch terminals, and manage instance access. Browsers only need access to Hub, without reaching each device's GoTTY port directly.

Hub ships as a single binary with an embedded React / xterm.js frontend, backed by Rust / Axum and SQLite for accounts, device connections, and terminal relay. It shares GoTTY's WebTTY and display-preference core. PTYs and command processes run on the GoTTY devices.

Typical request path:

```text
browser
  -> HTTP / WebSocket
  -> gotty-hub
  -> authenticated terminal relay
  -> gotty (over its outbound WS / WSS connection)
  -> PTY
  -> local command / shell
```

Each instance represents GoTTY's current shared PTY. Multiple browsers can use the same session; switching instances does not restart remote commands.

## Features

- Username / password registration and login, with a fixed `admin` account and an interactive administrator-password setup on first launch.
- The terminal fills the browser viewport. Equal-width instance and group tabs sit on a gray overlay with 80% opacity, with + and Settings at the right. Registered instances get tabs automatically and connect on first visit. Tabs closed in older versions can be reopened from +.
- With at least 728 CSS pixels of workspace width and 500 CSS pixels of layout viewport height, right-click a tab to start a split with multiple selected terminals or join an existing group. Groups use equal-size panes and support paged viewing. Groups are saved to the account. Small screens show individual tabs and one terminal at a time, with tab order saved in the browser.
- Click a split pane's terminal name to temporarily enlarge it over a frosted backdrop. Restore it using the light circular button outside the upper-right corner, the name again, or the backdrop. Escape remains available to the terminal. Connections and content are retained; enlargement is not saved to the account layout.
- Left-click a tab to switch terminals, or drag with the left button to reorder. Split groups move together. Right-click opens the actions for the instance or group. Delete removes the Hub binding and requires owner confirmation. On touch, tap the selected tab again for actions and hold to drag. Shift+F10 opens actions from the keyboard.
- Swipe horizontally with two fingers on a trackpad to switch terminals. The browser preference defaults to enabled on desktop Macs and is available in Terminal settings on other platforms. Swiping moves by group on wide screens and by instance on small screens. Horizontally overflowing terminals retain content scrolling, with switching available over the tab bar. See the [gesture review](docs/TAB_SWIPE_REVIEW.md).
- Status colors synchronized with GoTTY: red for active viewing, yellow for new output while not being viewed, green for output that has stopped but remains unread, and gray for no unread output. Offline instances use a separate icon.
- xterm.js terminals with Nord, bundled DejaVu Sans Mono, and 14px text by default. Settings → Terminal settings saves the theme, text size, and font for every terminal in your account, including the soft beige Paper theme (`#f5f5d5`) and tab background transparency (0–100%).
- Additional open-source fonts load from Hub on demand and persist in the browser across reloads. Cursor and scrollback options still come from GoTTY.
- Large clipboard pastes show centered progress, the instance name, byte counts, and Stop. Supported GoTTY versions confirm PTY writes; older versions show unconfirmed send progress. Interrupted input is never automatically resent. See the [paste review](docs/TERMINAL_PASTE_REVIEW.md).
- With the default `adaptive` policy, the shared terminal uses the largest column count that any visible, writable Hub pane can fit. GoTTY's controller supplies the row count, with desktops preferred. Font size, letter spacing and line height stay unchanged. The connection-count tooltip shows the shared grid and local capacity. See the [adaptive geometry review](docs/ADAPTIVE_GEOMETRY_REVIEW.md).
- If a desktop pane fits 76 columns and a landscape phone fits 99, the application uses 99 columns. Drag the bottom scrollbar or hold Shift and drag horizontally with the left mouse button on the desktop. If the enlarged desktop pane is wider than the phone, swipe horizontally on the phone to see the remaining columns.
- Refreshing a terminal retains the renderer and history. Reloading the page restores GoTTY's in-memory history, Vim screen and cursor, with 5000 history lines by default. See the [dataflow review](docs/TERMINAL_DATAFLOW_REVIEW.md).
- The terminal toolbar provides connection counts, history clearing, file browsing, uploads, and share management. Restart in the tab menu uses a power icon and requires confirmation. The instance details drawer, grant editor, credential rotation, tab close action, and move buttons have been removed.
- The same two-row, 16-key mobile keyboard as GoTTY when the software keyboard opens, with one-shot Ctrl / Alt / Shift and repeating navigation keys.
- Owner, operator, and observer roles; terminal input, files, and voice follow both Hub permissions and GoTTY configuration.
- Native uploads, drag-and-drop uploads, ZMODEM transfers, and optional ASR voice input. ZMODEM requires `rz` / `sz` on the remote device.
- Native uploads show progress, transferred bytes, filenames, and retryable errors. GoTTY versions supporting upload acknowledgments confirm success after saving and clean up incomplete temporary files on cancellation or disconnection. Older versions report an unverified send. See the [upload review](docs/TERMINAL_UPLOAD_REVIEW.md).
- Automatic reconnect and output replay, with disconnection from GoTTY or instance-binding deletion from Hub.
- A Settings menu at the top right: Terminal settings, Console (statistics, online upgrades, restarts, and logs; `admin` only), Change password, and sign-out from this browser or every device. The account name and language switch share the first menu row.
- Single-file Linux amd64 / arm64 releases, with data stored under `~/.gotty-hub` by default.

## Quick Start

Linux amd64 installation:

```bash
wget https://github.com/Xiechengqi/gotty-hub/releases/download/latest/gotty-hub-linux-amd64 -O /usr/local/bin/gotty-hub && chmod +x /usr/local/bin/gotty-hub
```

Linux arm64 installation:

```bash
wget https://github.com/Xiechengqi/gotty-hub/releases/download/latest/gotty-hub-linux-arm64 -O /usr/local/bin/gotty-hub && chmod +x /usr/local/bin/gotty-hub
```

Start Hub for the first time:

```bash
gotty-hub
```

Enter a nonempty administrator password when prompted. The username is fixed as `admin`. The password is saved to `~/.gotty-hub/config` with mode `0600`; subsequent launches load the saved configuration.

Hub listens on `0.0.0.0:8088` by default. Open this address in a browser on the same machine:

```text
http://localhost:8088
```

For remote access, replace `localhost` with the server's IP address or a domain pointing to Hub. Sign in as `admin` to access administration, or register a regular account on the sign-in page.

## Connect GoTTY

Pass `--hub-url` to register on startup. The username defaults to `admin` and the display name defaults to the actual GoTTY listening port. The first example registers `2222` under `admin`. The second sets both fields explicitly.

```bash
gotty -w -p 2222 --hub-url https://hub.example.com bash
gotty -w -p 2222 --hub-url https://hub.example.com --hub-user alice --hub-name dev bash
```

Alternatively, start `gotty -w bash` and open the Hub panel at the top right. Only the Hub root URL is required. You can edit the prefilled username and display name. The account must exist. Registration requires no Hub password, so verify the target account before sharing a writable terminal.

Within one account, Hub trims surrounding whitespace and ignores ASCII case. An online instance blocks duplicate registrations. An updated Hub lets a newly registered device reuse an offline name such as `2222`. The previous device keeps its own ID, credentials and grants and reconnects under a name such as `2222 [random suffix]`. Manual renames still require a unique name.

**Deployment and upgrades**

On the GoTTY device, set `GOTTY_HUB_URL`, `GOTTY_HUB_USER` and `GOTTY_HUB_NAME`, or use `hub_url`, `hub_user` and `hub_name` in the GoTTY config file. Only the URL is required. With a URL configured, GoTTY reconnects on startup even after a manual disconnect. Upgrade GoTTY for the startup flags and Hub for offline name reuse. To recover a device with its existing grants, reuse its original binding file.

A green message confirms success and the fields become read-only. Use Edit to change the configuration, Reconnect to reuse the instance identity, or Disconnect to stop the connection while keeping the settings. Hub support is enabled in GoTTY by default, with both HTTP and HTTPS accepted. Use `--hub-disabled` to disable it, or `--hub-allow-http=false` to require HTTPS.

Binding credentials are isolated by stable listening address, port and base path in `~/.gotty/hub/<identity>.json`, or `~/.gotty-hub-bindings/<identity>.json` when `~/.gotty` is a configuration file. Concurrent use of one identity file is rejected before starting the command. Legacy shared files are preserved and require explicit selection after ownership is verified; see [migration and workspace validation](docs/WORKSPACE_RECOVERY.md). GoTTY reuses its existing authentication when a password is configured; otherwise, visitors to the main GoTTY page can manage the binding. Share pages cannot manage Hub configuration.

## Browse terminal files

Run this command in a project directory on the **GoTTY host**. Current GoTTY versions enable browsing by default for writable sessions with root `/`. Keep its address, port, base path and identity file.

```sh
gotty --address 127.0.0.1 -w bash
```

1. In Hub, click **Browse files** next to Upload in the upper-right terminal toolbar. Each tab or split pane uses its own instance. No shell setup is required.
2. In list view, click a folder to expand it or its chevron to enter it. After `cd`, click **Terminal directory** in the sidebar to follow the terminal directory. Nested SSH does not change the file host.
3. Select a file, use Up/Down to move between files, Space for Quick Look and Escape to go back. On mobile, tap the back button to return to the list. Closing the panel restores focus to the original terminal.

Zoom images, play audio and video, read text and Markdown, preview PDFs, inspect ZIP/TAR listings or download files. Media codecs and PDF support depend on the browser. Upgrade Hub and GoTTY together to stream supported media using HTTP ranges. Older devices and buffered downloads retain a 512 MiB Blob limit.

Use the toolbar to switch between icons, list, columns and gallery. Click a folder in columns to enter it or in list view to expand its tree. After minimizing, click the terminal folder button to restore the window. Right-click or open Actions to favorite a folder, copy paths or insert a quoted `cd` command for review before pressing Enter. Favorites and recent folders stay in the current browser tab.

Use Command with 1–4 to switch views, ↑ to go up, ↓ to open, Shift-G to go to a folder, Shift-period to show hidden items, F to filter and I for info. Ctrl also works where the browser permits it.

**Writable sessions allow file changes and deletion by default.** Users can create folders and upload files, plus rename and move items on Linux and macOS. Deletion requires confirmation and permanently removes files or empty directories. Uploads are limited to 512 MiB each and cannot overwrite existing files. With the default root `/`, Hub owners and operators can modify or delete system files where the GoTTY service account has permission. Restrict access with `--file-browser-root`. Set `--file-browser-delete=false` to disable deletion alone or `--file-browser-write=false` to disable all file browser writes.

**Missing button?** Check that GoTTY allows writing and browsing, confirm you are an owner or operator and check that the Hub frontend is up to date. Operators can read system and hidden files accessible to the service account. Use `--file-browser-root "$PWD"` to restrict the directory or `--file-browser=false` to disable browsing. See [deployment and verification](docs/FILE_BROWSER.md) (Chinese).

## Accounts and Permissions

Regular usernames contain 3–64 ASCII letters, digits, dots, hyphens, or underscores, starting with a letter or digit. Login is case-insensitive. Regular-user passwords must be 12–256 bytes; the database stores Argon2id hashes.

Access follows the roles below, and existing grants remain effective. The web controls for editing grants and rotating device credentials have been removed:

| Role | Capabilities |
| --- | --- |
| Owner | Use the terminal and delete its Hub binding; restart GoTTY and manage shares when supported by the device |
| Operator | Use terminal input and file transfers, plus file browsing and voice where enabled |
| Observer | View terminal output and adjust terminal display settings for their own account |

Writing still requires GoTTY's `--permit-write`; observers are always read-only. Knowing a username allows someone to register their own GoTTY instance to that user, but does not grant account login or access to existing instances.

To reset a regular user's forgotten password, run this on the Hub server:

```bash
gotty-hub users reset-password --username alice
```

A reset revokes the user's existing sessions. To recover administrator access, update the local configuration or start Hub with `--password`.

## Configuration

The default configuration file is `~/.gotty-hub/config`, using JSON:

```json
{
  "password": "YOUR_ADMIN_PASSWORD"
}
```

This file stores the original administrator password with mode `0600`, inside a `0700` directory. Administrator passwords must be nonempty, contain a non-whitespace character, and be at most 256 bytes.

Override the administrator password for a process:

```bash
gotty-hub serve --password 'YOUR_ADMIN_PASSWORD'
```

Explicitly save configuration, or check the saved configuration:

```bash
gotty-hub config --password 'YOUR_ADMIN_PASSWORD'
gotty-hub check
```

Password precedence is `--password` / `--password-stdin` > `HUB_PASSWORD` > config. With an existing configuration, startup arguments and environment overrides apply only to that process. The `config` subcommand persists settings and also accepts the alias `configure`. Use `--password-stdin` to read the password from standard input.

Common environment variables:

| Variable | Purpose |
| --- | --- |
| `HUB_LISTEN` | Listen address; defaults to `0.0.0.0:8088` |
| `HUB_HOME` | Data root; defaults to `~/.gotty-hub`; overrides must be absolute paths |
| `HUB_PASSWORD` | Administrator-password override, below CLI and above config |
| `HUB_TRUSTED_PROXIES` | Comma-separated trusted proxy IPs / CIDRs; defaults to loopback only; `none` disables forwarding headers |
| `HUB_DATABASE` | Custom SQLite connection URL; defaults to `hub.db` in the data directory |
| `HUB_ASSETS` | Optional complete frontend build directory; embedded assets are the default, and external assets are snapshotted at startup |

Trusted-proxy precedence is `--trusted-proxies` > `HUB_TRUSTED_PROXIES` > the config's `trusted_proxies` array > loopback defaults. See [administration and configuration](docs/ADMINISTRATION.md) (Chinese) for details.

## Console

Sign in as `admin`, open Settings at the right of the navigation bar, and choose Console:

- **Statistics**: users, registered / online / offline instances, active sessions, uptime, version, and commit.
- **Upgrade / restart**: check this repository's `latest` Release, verify SHA256, back up the binary and database, then replace and restart. Choose **Cancel** beside the upgrade progress before the binary is replaced to keep Hub running on the current version. Under **Advanced settings → GitHub Proxy**, the default **None (direct)** connects only to GitHub. You can select `https://sina.dev` or a custom HTTPS prefix. Changes save automatically. Press Enter or leave the field to save a custom address. The Hub stores the selection in `HUB_HOME/upgrade-settings.json` for all administrators and retains it across restarts. Custom proxies download only the binary. Version and checksum data still come from GitHub or the built-in mirrors. Signed-in workspaces refresh automatically after an upgrade or restart. Brief network interruptions only trigger reconnection.
- **Logs**: view the tail of the current log with automatic refresh. Logs exclude passwords, cookies, device secrets, and terminal payloads.

Foreground Ctrl-C / SIGTERM and administrator restarts use the same shutdown flow, closing SSE / WebSocket connections while preserving user sessions, device bindings, and remote PTYs. Connections have a 3-second drain budget and total shutdown is bounded to 5 seconds. A second exit signal forces immediate termination.

## Reverse Proxies

Hub accepts any domain or IP pointing to it. Changing domains requires no configuration update or Hub restart. The legacy `--origin`, `HUB_ORIGIN`, and config `origin` options are accepted but ignored.

Use a reverse proxy for HTTPS. With the external `Host` preserved, the browser's origin can identify the current HTTPS address. If the proxy rewrites `Host`, a trusted proxy must overwrite `X-Forwarded-Host`. The browser origin's domain and port must still match the current request address.

Add this to the Nginx `http` context:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    '' close;
}
```

Use this inside a `server` with its domain and TLS certificates configured:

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

The proxy must support WebSocket and disable SSE buffering. Container or remote proxies that rewrite `Host` need their actual proxy IPs / CIDRs configured as trusted. See [deployment and operations](docs/OPERATIONS.md) (Chinese) for Caddy, Docker Compose, backups, recovery, and page-resource caching.

## Files and Runtime State

| Path | Purpose |
| --- | --- |
| `~/.gotty-hub/config` | Administrator password and optional trusted-proxy settings |
| `~/.gotty-hub/hub.db` | SQLite accounts, access grants, sessions, instances, and preferences |
| `~/.gotty-hub/logs/hub.log.*` | Rotating logs |
| `~/.gotty-hub/ui-assets/` | Hashed frontend assets for the current and previous two builds |
| `~/.gotty-hub/upgrade.json` | Upgrade state |
| `~/.gotty-hub/updates/` | Upgrade staging, previous binary, and database backups |

`HUB_HOME` overrides the entire data root. GoTTY PTYs, commands, and device identities remain on their respective devices.

## Build

Requires Rust stable, Node.js 24, npm, and GNU Make:

```bash
git clone https://github.com/Xiechengqi/gotty-hub.git
cd gotty-hub
make build
```

The resulting `target/release/gotty-hub` includes frontend assets. The shared terminal core is pinned through a versioned package with npm integrity under `frontend/vendor/`, so Hub builds independently.

For development, build the frontend first, then start the backend:

```bash
cargo run --locked
```

Start Vite in another terminal:

```bash
cd frontend
npm run dev -- --port 5178
```

Open `http://localhost:5178`; Vite forwards API / Connector requests to `8088`. `?preview=1` displays demo data only.

## Validation and Releases

Unit tests and static checks:

```bash
make check
cargo test --locked
(cd frontend && npm test)
python3 scripts/check-core.py
git diff --check
```

The [release workflow](.github/workflows/build-release.yml) runs on pushes to `main`, `v*` tags, or manual dispatch. It runs frontend type checks/builds, Rust checks, and isolated-process checks for configuration setup, HTTPS proxies, WSS / SSE, shutdown/restart, and static assets over HTTP. GitHub Actions must not run UI tests, including frontend component and browser tests; do not add such steps. Run UI regressions only in an authorized isolated test environment outside Actions, never against live GoTTY or Hub services.

After validation, it builds static musl binaries and SHA256 files for Linux amd64 / arm64, then updates the Release named and tagged `latest`. Download URLs stay the same, while release notes record the actual commit. Real-GoTTY integration and load scripts are available in [run-integration.py](tests/run-integration.py) and [run-load.py](tests/run-load.py).

## Project Documentation

- [File browser deployment, permissions and integration tests (Chinese)](docs/FILE_BROWSER.md)
The following detailed documents are currently in Chinese:

- [Administration, configuration, and online updates](docs/ADMINISTRATION.md)
- [Deployment, reverse proxies, backup, and recovery](docs/OPERATIONS.md)
- [Architecture decisions, protocol, and compatibility](docs/ARCHITECTURE_DECISIONS.md)
- [API and device protocol](docs/API.md)
- [Terminal and device-binding review](docs/TERMINAL_AND_BINDING_REVIEW.md)
- [Page loading, mobile terminals, and synchronized sorting review](docs/UI_LOADING_AND_TERMINAL_REVIEW.md)
- [Account terminal settings and font caching](docs/TERMINAL_SETTINGS.md)
- [Terminal settings and fonts review](docs/TERMINAL_SETTINGS_REVIEW.md)
- [Implementation plan](docs/IMPLEMENTATION_PLAN.md) and [historical review](docs/IMPLEMENTATION_REVIEW.md)

## License

[MIT](LICENSE)
