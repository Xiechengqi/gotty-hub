use crate::{security::*, App};
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Update {
    #[serde(default)]
    id: String,
    #[serde(skip)]
    cancel: CancellationToken,
    pub active: bool,
    pub stage: String,
    pub target: String,
    #[serde(default)]
    pub target_revision: String,
    pub downloaded: u64,
    pub total: u64,
    #[serde(default)]
    pub source: String,
    pub error: Option<String>,
}

impl Update {
    fn start() -> Self {
        Self {
            id: token(),
            active: true,
            stage: "checking".into(),
            ..Default::default()
        }
    }

    fn cancellable(&self) -> bool {
        self.active
            && !self.id.is_empty()
            && !self.cancel.is_cancelled()
            && matches!(
                self.stage.as_str(),
                "checking" | "downloading" | "verifying" | "backing_up"
            )
    }

    fn snapshot(&self) -> Value {
        let mut data = json!(self);
        data["cancellable"] = json!(self.cancellable());
        if self.active && self.cancel.is_cancelled() {
            data["stage"] = json!("cancelling");
        }
        data
    }

    fn request_cancel(&self, id: &str) -> Result<()> {
        // A delayed click from another tab must never cancel a later upgrade.
        if id != self.id || !self.cancellable() {
            return Err(Error(
                axum::http::StatusCode::CONFLICT,
                "upgrade_not_cancellable",
            ));
        }
        self.cancel.cancel();
        Ok(())
    }

    // Called under the same update lock as request_cancel. Once the files
    // have been published, no request can report a successful cancellation.
    fn replace(
        &mut self,
        current: &std::path::Path,
        staging: StagingFile,
        backup: StagingFile,
        previous: StagingFile,
    ) -> anyhow::Result<()> {
        anyhow::ensure!(!self.cancel.is_cancelled(), "upgrade cancelled");
        let timestamp = now();
        let mut database = backup.0.with_file_name(format!("hub-{timestamp}.db"));
        // Preserve the existing backup name without overwriting an earlier
        // snapshot if two upgrades happen to finish in the same second.
        if database.try_exists()? {
            database.set_file_name(format!("hub-{timestamp}-{}.db", self.id));
        }
        std::fs::rename(&backup.0, database)?;
        std::fs::rename(&previous.0, previous.0.with_file_name("previous.bin"))?;
        std::fs::rename(&staging.0, current)?;
        self.stage = "restarting".into();
        Ok(())
    }
}

pub struct Admin {
    pub runtime: crate::config::Runtime,
    pub executable: std::path::PathBuf,
    pub started: std::time::Instant,
    pub operation: AtomicBool,
    pub update: Mutex<Update>,
    pub credentials: Mutex<()>,
}
impl Admin {
    pub fn new(runtime: crate::config::Runtime) -> Self {
        let mut previous = std::fs::read(runtime.home.join("upgrade.json"))
            .ok()
            .and_then(|v| serde_json::from_slice::<Update>(&v).ok())
            .unwrap_or_default();
        if previous.active {
            previous.active = false;
            previous.stage = if previous.stage == "restarting"
                && previous.target_revision == env!("HUB_REVISION")
            {
                "complete".into()
            } else {
                "interrupted".into()
            };
        }
        Self {
            executable: std::env::current_exe().expect("current executable path"),
            runtime,
            started: std::time::Instant::now(),
            operation: AtomicBool::new(false),
            update: Mutex::new(previous),
            credentials: Mutex::new(()),
        }
    }
}
async fn require(app: &App, h: &HeaderMap) -> Result<Session> {
    let s = session(app, h).await?;
    if !s.is_admin {
        return Err(denied());
    }
    Ok(s)
}
pub async fn dashboard(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    require(&app, &h).await?;
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM users")
        .fetch_one(&app.db)
        .await?;
    let instances: i64 = sqlx::query_scalar("SELECT count(*) FROM instances")
        .fetch_one(&app.db)
        .await?;
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM sessions WHERE expires>?")
        .bind(now())
        .fetch_one(&app.db)
        .await?;
    let devices = app.devices.lock().await;
    Ok(Json(
        json!({"users":users,"instances":instances,"online":devices.len(),"sessions":sessions,"offline":instances.saturating_sub(devices.len() as i64).max(0),"uptime_seconds":app.admin.started.elapsed().as_secs(),"version":env!("CARGO_PKG_VERSION"),"revision":env!("HUB_REVISION")}),
    ))
}
pub async fn ip_rules_list(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    require(&app, &h).await?;
    let rules = crate::access::rules(&app.db).await?;
    let client = client_ip(&h).map(str::to_string);
    let matched = client
        .as_deref()
        .and_then(|ip| ip.parse::<std::net::IpAddr>().ok())
        .and_then(|ip| crate::access::match_user(&rules, ip).map(str::to_string));
    Ok(Json(json!({
        "rules": rules.iter().map(|rule| json!({
            "id": rule.id,
            "cidr": crate::access::display_network(rule.network),
            "username": rule.username,
            "created": rule.created,
        })).collect::<Vec<_>>(),
        "client_ip": client,
        "match": matched,
    })))
}

pub async fn ip_rules_add(
    State(app): State<App>,
    h: HeaderMap,
    Json(v): Json<Value>,
) -> Result<Json<Value>> {
    use axum::http::StatusCode;
    let s = require(&app, &h).await?;
    let cidr = v["cidr"].as_str().filter(|s| s.len() <= 64).ok_or(bad())?;
    let network = crate::access::parse_network(cidr)
        .ok_or(Error(StatusCode::BAD_REQUEST, "invalid_ip_rule"))?;
    let name = username(
        v["username"]
            .as_str()
            .filter(|s| s.len() <= 64)
            .ok_or(bad())?,
    )?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE username=?)")
        .bind(&name)
        .fetch_one(&app.db)
        .await?;
    if !exists {
        return Err(Error(StatusCode::BAD_REQUEST, "unknown_username"));
    }
    sqlx::query("INSERT INTO ip_rules(id,cidr,username,created) VALUES(?,?,?,?)")
        .bind(token())
        .bind(crate::access::display_network(network))
        .bind(&name)
        .bind(now())
        .execute(&app.db)
        .await?;
    crate::access::revoke_unmatched(&app.db).await?;
    crate::api::audit(&app, &s.username, "ip_rule_add", &name).await;
    Ok(Json(json!({"ok":true})))
}

pub async fn ip_rules_remove(
    State(app): State<App>,
    h: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<Value>> {
    use axum::http::StatusCode;
    let s = require(&app, &h).await?;
    if id.len() > 64 {
        return Err(bad());
    }
    let deleted = sqlx::query("DELETE FROM ip_rules WHERE id=?")
        .bind(&id)
        .execute(&app.db)
        .await?;
    if deleted.rows_affected() != 1 {
        return Err(Error(StatusCode::NOT_FOUND, "not_found"));
    }
    crate::access::revoke_unmatched(&app.db).await?;
    crate::api::audit(&app, &s.username, "ip_rule_remove", "").await;
    Ok(Json(json!({"ok":true})))
}

pub async fn logs(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    require(&app, &h).await?;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let mut entries = tokio::fs::read_dir(app.admin.runtime.home.join("logs"))
        .await
        .map_err(|_| bad())?;
    let mut files = Vec::new();
    while let Some(e) = entries.next_entry().await.map_err(|_| bad())? {
        if e.file_name().to_string_lossy().starts_with("hub.log")
            && e.file_type().await.map_err(|_| bad())?.is_file()
        {
            files.push(e.path())
        }
    }
    files.sort();
    let mut text = String::new();
    if let Some(path) = files.last() {
        let mut file = tokio::fs::File::open(path).await.map_err(|_| bad())?;
        let size = file.metadata().await.map_err(|_| bad())?.len();
        file.seek(std::io::SeekFrom::Start(size.saturating_sub(128 * 1024)))
            .await
            .map_err(|_| bad())?;
        let mut bytes = Vec::new();
        file.take(128 * 1024)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| bad())?;
        text = String::from_utf8_lossy(&bytes).into_owned();
    }
    Ok(Json(json!({"text":text,"limit_bytes":131072})))
}
pub async fn restart(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    let s = require(&app, &h).await?;
    if app.shutdown.is_stopping() {
        return Err(Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "server_shutting_down",
        ));
    }
    if app.admin.operation.swap(true, Ordering::SeqCst) {
        return Err(Error(axum::http::StatusCode::CONFLICT, "operation_active"));
    }
    crate::api::audit(&app, &s.username, "system_restart", "").await;
    schedule_restart(&app);
    Ok(Json(json!({"ok":true})))
}
fn schedule_restart(app: &App) {
    let shutdown = app.shutdown.clone();
    app.shutdown.tasks().spawn(async move {
        if shutdown
            .until_stopped(tokio::time::sleep(std::time::Duration::from_millis(700)))
            .await
            .is_some()
        {
            shutdown.restart();
        }
    });
}
const REPO: &str = "Xiechengqi/gotty-hub";
fn asset_name() -> anyhow::Result<String> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        _ => anyhow::bail!("unsupported architecture"),
    };
    anyhow::ensure!(
        std::env::consts::OS == "linux",
        "automatic upgrades require Linux"
    );
    Ok(format!("gotty-hub-linux-{arch}"))
}
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Source {
    #[default]
    Direct,
    Auto,
    Sina,
    Custom,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct UpgradeOptions {
    source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    github_proxy_base_url: Option<String>,
}

// Old clients can still override the saved settings for a single request.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpgradeRequest {
    source: Option<Source>,
    github_proxy_base_url: Option<String>,
}

impl UpgradeRequest {
    async fn resolve(self, app: &App) -> Result<UpgradeOptions> {
        match self.source {
            None if self.github_proxy_base_url.is_none() => load_upgrade_settings(app).await,
            None => Err(bad()),
            Some(source) => {
                let mut options = UpgradeOptions {
                    source,
                    github_proxy_base_url: self.github_proxy_base_url,
                };
                options.validate()?;
                Ok(options)
            }
        }
    }
}

impl UpgradeOptions {
    fn validate(&mut self) -> Result<()> {
        let invalid = || Error(axum::http::StatusCode::BAD_REQUEST, "invalid_github_proxy");
        if self.source != Source::Custom {
            return if self.github_proxy_base_url.is_none() {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        let raw = self
            .github_proxy_base_url
            .as_deref()
            .ok_or_else(invalid)?
            .trim();
        let (scheme, rest) = raw.split_once("://").ok_or_else(invalid)?;
        let authority = rest.split('/').next().unwrap_or_default();
        if !scheme.eq_ignore_ascii_case("https")
            || authority.is_empty()
            || authority.contains('@')
            || raw.len() > 2048
            || raw.contains('\\')
            || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(invalid());
        }
        let url = reqwest::Url::parse(raw).map_err(|_| invalid())?;
        if url.host_str().is_none()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.as_str().len() > 2048
        {
            return Err(invalid());
        }
        self.github_proxy_base_url = Some(url.as_str().trim_end_matches('/').to_owned());
        Ok(())
    }

    fn binaries(&self, url: &str) -> Vec<String> {
        match self.source {
            Source::Auto => candidates(url, Source::Auto),
            Source::Direct => vec![url.to_owned()],
            Source::Sina => vec![mirrored(url, PROXIES[0])],
            Source::Custom => self
                .github_proxy_base_url
                .iter()
                .map(|p| format!("{p}/{url}"))
                .collect(),
        }
    }
}

async fn release(app: &App, source: Source) -> anyhow::Result<Value> {
    let api = format!("https://api.github.com/repos/{REPO}/releases/latest");
    // API JSON first, then the public redirect, each through the mirror chain.
    let mut last = None;
    for candidate in candidates(&api, source) {
        match get(app, &candidate, PROBE).await {
            Ok(response)
                if response.status().is_success()
                    && response.content_length().unwrap_or(0) < 2 * 1024 * 1024 =>
            {
                // A mirror can return 200 with a non-JSON error page; keep trying.
                match response.json::<Value>().await {
                    Ok(value) if value["tag_name"].is_string() && value["assets"].is_array() => {
                        return Ok(value)
                    }
                    Ok(_) => last = Some(anyhow::anyhow!("invalid release metadata")),
                    Err(error) => last = Some(error.into()),
                }
            }
            Ok(response) => last = Some(anyhow::anyhow!("HTTP {}", response.status())),
            Err(error) => last = Some(error),
        }
    }
    // Public release redirects work even when an unauthenticated shared IP exhausts API quota.
    let latest = format!("https://github.com/{REPO}/releases/latest");
    for candidate in candidates(&latest, source) {
        let response = match get(app, &candidate, PROBE).await {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                last = Some(anyhow::anyhow!("HTTP {}", response.status()));
                continue;
            }
            Err(error) => {
                last = Some(error);
                continue;
            }
        };
        let final_url = response.url().clone();
        // Mirrors may keep the proxied URL in the path or redirect to github.com.
        if let Some(tag) = release_tag(final_url.path()) {
            let name = asset_name()?;
            return Ok(
                json!({"tag_name":tag,"html_url":final_url.as_str(),"assets":[{"name":name,"browser_download_url":format!("https://github.com/{REPO}/releases/download/{tag}/{name}")},{"name":format!("{name}.sha256"),"browser_download_url":format!("https://github.com/{REPO}/releases/download/{tag}/{name}.sha256")}]}),
            );
        }
        last = Some(anyhow::anyhow!("missing release tag"));
    }
    Err(last.unwrap_or_else(|| anyhow::anyhow!("release metadata unavailable")))
}
fn settings_error() -> Error {
    Error(
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        "upgrade_settings_unavailable",
    )
}

async fn load_upgrade_settings(app: &App) -> Result<UpgradeOptions> {
    let path = app.admin.runtime.home.join("upgrade-settings.json");
    let data = match tokio::fs::read(path).await {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(UpgradeOptions::default()),
        Err(_) => return Err(settings_error()),
    };
    let mut options: UpgradeOptions =
        serde_json::from_slice(&data).map_err(|_| settings_error())?;
    options.validate().map_err(|_| settings_error())?;
    Ok(options)
}

pub async fn upgrade_settings(
    State(app): State<App>,
    h: HeaderMap,
) -> Result<Json<UpgradeOptions>> {
    require(&app, &h).await?;
    Ok(Json(load_upgrade_settings(&app).await?))
}

pub async fn save_upgrade_settings(
    State(app): State<App>,
    h: HeaderMap,
    Json(mut options): Json<UpgradeOptions>,
) -> Result<Json<UpgradeOptions>> {
    let s = require(&app, &h).await?;
    if options.source == Source::Auto {
        return Err(bad());
    }
    options.validate()?;
    let path = app.admin.runtime.home.join("upgrade-settings.json");
    let data = serde_json::to_vec(&options).map_err(|_| settings_error())?;
    tokio::task::spawn_blocking(move || crate::config::save(&path, &data))
        .await
        .map_err(|_| settings_error())?
        .map_err(|_| settings_error())?;
    crate::api::audit(&app, &s.username, "upgrade_settings", "").await;
    Ok(Json(options))
}

pub async fn version(
    State(app): State<App>,
    h: HeaderMap,
    Query(options): Query<UpgradeRequest>,
) -> Result<Json<Value>> {
    require(&app, &h).await?;
    let source = match options.source {
        Some(source) => source,
        None => load_upgrade_settings(&app).await?.source,
    };
    let release = release(&app, source)
        .await
        .map_err(|_| Error(axum::http::StatusCode::BAD_GATEWAY, "release_unavailable"))?;
    Ok(Json(
        json!({"version":env!("CARGO_PKG_VERSION"),"revision":env!("HUB_REVISION"),"latest":release["tag_name"],"url":release["html_url"],"asset":asset_name().ok()}),
    ))
}
pub async fn status(State(app): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    require(&app, &h).await?;
    Ok(Json(app.admin.update.lock().await.snapshot()))
}

#[derive(Deserialize)]
pub struct CancelUpgrade {
    id: String,
}

pub async fn cancel_upgrade(
    State(app): State<App>,
    h: HeaderMap,
    Json(request): Json<CancelUpgrade>,
) -> Result<Json<Value>> {
    let s = require(&app, &h).await?;
    app.admin.update.lock().await.request_cancel(&request.id)?;
    crate::api::audit(&app, &s.username, "system_upgrade_cancel", "").await;
    Ok(Json(app.admin.update.lock().await.snapshot()))
}

fn persist_update(app: &App, state: &Update) {
    if let Ok(data) = serde_json::to_vec(state) {
        let _ = crate::config::save(&app.admin.runtime.home.join("upgrade.json"), &data);
    }
}
async fn set_update(app: &App, change: impl FnOnce(&mut Update)) {
    let mut state = app.admin.update.lock().await;
    change(&mut state);
    persist_update(app, &state);
}
pub async fn upgrade(
    State(app): State<App>,
    h: HeaderMap,
    body: Option<Json<UpgradeRequest>>,
) -> Result<Json<Value>> {
    let s = require(&app, &h).await?;
    let options = body
        .map(|Json(request)| request)
        .unwrap_or_default()
        .resolve(&app)
        .await?;
    let mut state = app.admin.update.lock().await;
    if app.shutdown.is_stopping() {
        return Err(Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "server_shutting_down",
        ));
    }
    if app.admin.operation.swap(true, Ordering::SeqCst) {
        return Err(Error(axum::http::StatusCode::CONFLICT, "operation_active"));
    }
    *state = Update::start();
    persist_update(&app, &state);
    let cancel = state.cancel.clone();
    let initial = state.snapshot();
    drop(state);
    app.shutdown.tasks().spawn({
        let app = app.clone();
        async move {
            crate::api::audit(&app, &s.username, "system_upgrade", "").await;
            let result = app
                .shutdown
                .until_stopped(install(&app, &options, &cancel))
                .await;
            let mut state = app.admin.update.lock().await;
            match result {
                _ if cancel.is_cancelled() => state.stage = "cancelled".into(),
                None => state.stage = "interrupted".into(),
                Some(Err(e)) => {
                    tracing::warn!("Upgrade failed: {e}");
                    state.stage = "failed".into();
                    state.error = Some("Upgrade failed; inspect system logs".into());
                }
                Some(Ok(())) => {
                    persist_update(&app, &state);
                    schedule_restart(&app);
                    return;
                }
            }
            // Only the worker may release the operation, after dropping all
            // staging files and any running version probe.
            state.active = false;
            persist_update(&app, &state);
            app.admin.operation.store(false, Ordering::SeqCst);
        }
    });
    Ok(Json(json!({"ok":true, "update":initial})))
}
// GitHub mirrors tried in order when the direct connection fails. Each is an
// HTTPS URL prefix; the sha256 check still pins content to the release hash.
const PROXIES: [&str; 2] = ["https://sina.dev/", "https://httptunnel.top/gh/"];
// The shared client caps every request at 15s, which a release download outgrows,
// so upgrade fetches use their own client and name the budget per request.
const PROBE: std::time::Duration = std::time::Duration::from_secs(8);
const DOWNLOAD: std::time::Duration = std::time::Duration::from_secs(300);
fn mirrored(url: &str, proxy: &str) -> String {
    format!("{proxy}{url}")
}
// Custom download endpoints never supply release metadata or checksums.
fn candidates(url: &str, source: Source) -> Vec<String> {
    match source {
        Source::Direct => vec![url.to_owned()],
        Source::Sina => vec![mirrored(url, PROXIES[0]), url.to_owned()],
        Source::Auto | Source::Custom => std::iter::once(url.to_string())
            .chain(PROXIES.iter().map(|proxy| mirrored(url, proxy)))
            .collect(),
    }
}
fn source_label(url: &str) -> String {
    if url.starts_with("https://github.com/") || url.starts_with("https://api.github.com/") {
        return "github".into();
    }
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "mirror".into())
}
fn release_tag(path: &str) -> Option<&str> {
    let prefix = format!("/{REPO}/releases/tag/");
    path.rsplit("/releases/tag/")
        .next()
        .filter(|tag| !tag.is_empty() && !tag.contains('/'))
        .or_else(|| path.strip_prefix(&prefix))
        .filter(|tag| !tag.is_empty() && !tag.contains('/'))
}
// Asset URLs must be the canonical GitHub path, either directly or behind one
// of the two mirrors. Mirrors prepend their own prefix and keep the rest.
fn download_url(raw: &str) -> anyhow::Result<String> {
    let direct = PROXIES
        .iter()
        .find_map(|p| raw.strip_prefix(p))
        .unwrap_or(raw);
    let url = reqwest::Url::parse(direct)?;
    anyhow::ensure!(
        direct.starts_with("https://github.com/")
            && url.host_str() == Some("github.com")
            && url
                .path()
                .starts_with(&format!("/{REPO}/releases/download/"))
            && url.query().is_none()
            && url.fragment().is_none(),
        "invalid release asset URL"
    );
    Ok(url.to_string())
}
fn fetch_client(total: std::time::Duration) -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .https_only(true)
        .referer(false)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let next = attempt.url();
            let same_origin = attempt
                .previous()
                .first()
                .is_some_and(|start| start.origin() == next.origin());
            let github = next.port_or_known_default() == Some(443)
                && matches!(
                    next.host_str(),
                    Some(
                        "github.com"
                            | "api.github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                            | "github-releases.githubusercontent.com"
                    )
                );
            if attempt.previous().len() <= 5
                && next.scheme() == "https"
                && next.username().is_empty()
                && next.password().is_none()
                && (same_origin || github)
            {
                attempt.follow()
            } else {
                attempt.error("release redirect refused")
            }
        }))
        .connect_timeout(PROBE)
        .timeout(total)
        .build()?)
}
fn allowed_fetch(value: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    // Compare the raw path: Url::path() decodes %2F into '/', which would let a
    // mirror prefix smuggle a different host past the check below.
    let raw = url.path();
    let (host, path) = if url.host_str() == Some("sina.dev") {
        ("", raw.strip_prefix('/').unwrap_or(""))
    } else if url.host_str() == Some("httptunnel.top") {
        ("", raw.strip_prefix("/gh/").unwrap_or(""))
    } else {
        (url.host_str().unwrap_or(""), raw)
    };
    if host.is_empty() {
        // A mirror only ever fronts one of the two GitHub hosts, verbatim.
        return path.starts_with("https://") && allowed_fetch(path);
    }
    match host {
        "api.github.com" => path == format!("/repos/{REPO}/releases/latest"),
        "github.com" => path.starts_with(&format!("/{REPO}/releases/")),
        _ => false,
    }
}
async fn get(
    app: &App,
    url: &str,
    total: std::time::Duration,
) -> anyhow::Result<reqwest::Response> {
    anyhow::ensure!(allowed_fetch(url), "invalid release asset URL");
    fetch(app, url, total).await
}
async fn fetch(
    app: &App,
    url: &str,
    total: std::time::Duration,
) -> anyhow::Result<reqwest::Response> {
    if app.shutdown.is_stopping() {
        anyhow::bail!("upgrade interrupted by shutdown");
    }
    Ok(fetch_client(total)?
        .get(url)
        .header("User-Agent", "gotty-hub")
        .send()
        .await?)
}
fn checksum(text: &str, name: &str) -> anyhow::Result<String> {
    let fields: Vec<_> = text.split_whitespace().collect();
    anyhow::ensure!(
        fields.len() == 2
            && fields[0].len() == 64
            && fields[0].bytes().all(|v| v.is_ascii_hexdigit())
            && fields[1].trim_start_matches('*') == name,
        "invalid asset checksum"
    );
    Ok(fields[0].to_lowercase())
}
async fn get_checksum(app: &App, url: &str, source: Source, name: &str) -> anyhow::Result<String> {
    let limit = 4096;
    let mut last = None;
    for candidate in candidates(url, source) {
        let response = match get(app, &candidate, PROBE).await {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                last = Some(anyhow::anyhow!("HTTP {}", response.status()));
                continue;
            }
            Err(error) => {
                last = Some(error);
                continue;
            }
        };
        if response.content_length().unwrap_or(0) > limit {
            last = Some(anyhow::anyhow!("response too large"));
            continue;
        }
        let body = match response.bytes().await {
            Ok(body) if body.len() as u64 <= limit => body,
            Ok(_) => {
                last = Some(anyhow::anyhow!("response too large"));
                continue;
            }
            Err(error) => {
                last = Some(error.into());
                continue;
            }
        };
        match std::str::from_utf8(&body)
            .map_err(anyhow::Error::from)
            .and_then(|text| checksum(text, name))
        {
            Ok(hash) => return Ok(hash),
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| anyhow::anyhow!("unreachable")))
}
// Stream a release asset to `staging`, verifying size and sha256 as it goes.
async fn get_binary(
    app: &App,
    options: &UpgradeOptions,
    url: &str,
    staging: &std::path::Path,
    expected: &str,
) -> anyhow::Result<u64> {
    use futures_util::StreamExt;
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;
    let mut last = None;
    for candidate in options.binaries(url) {
        let response = match fetch(app, &candidate, DOWNLOAD).await {
            Ok(response) if response.status().is_success() => response,
            Ok(response) => {
                last = Some(anyhow::anyhow!("HTTP {}", response.status()));
                continue;
            }
            Err(error) => {
                last = Some(error);
                continue;
            }
        };
        let total = response.content_length().unwrap_or(0);
        if total > 256 * 1024 * 1024 {
            last = Some(anyhow::anyhow!("release binary too large"));
            continue;
        }
        let source = source_label(&candidate);
        set_update(app, |s| {
            s.stage = "downloading".into();
            s.source = source;
            s.total = total;
            s.downloaded = 0;
        })
        .await;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o700);
        }
        let mut file = match options.open(staging) {
            Ok(file) => tokio::fs::File::from_std(file),
            Err(error) => {
                last = Some(error.into());
                continue;
            }
        };
        let mut stream = response.bytes_stream();
        let mut digest = Sha256::new();
        let mut count = 0u64;
        let result: anyhow::Result<()> = async {
            while let Some(chunk) = stream.next().await {
                let chunk = chunk?;
                count += chunk.len() as u64;
                anyhow::ensure!(count <= 256 * 1024 * 1024, "release binary too large");
                digest.update(&chunk);
                file.write_all(&chunk).await?;
                let mut state = app.admin.update.lock().await;
                state.downloaded = count;
            }
            file.sync_all().await?;
            Ok(())
        }
        .await;
        drop(file);
        match result {
            Ok(()) if count > 0 && format!("{:x}", digest.finalize()) == expected => {
                return Ok(total);
            }
            Ok(()) if count == 0 => last = Some(anyhow::anyhow!("empty response")),
            Ok(()) => last = Some(anyhow::anyhow!("SHA256 verification failed")),
            Err(error) => last = Some(error),
        }
    }
    Err(last.unwrap_or_else(|| anyhow::anyhow!("unreachable")))
}
async fn download_and_verify(
    app: &App,
    options: &UpgradeOptions,
    staging: &std::path::Path,
) -> anyhow::Result<()> {
    let name = asset_name()?;
    let release = release(app, options.source).await?;
    let assets = release["assets"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("missing release assets"))?;
    let find = |name: &str| -> anyhow::Result<String> {
        let raw = assets
            .iter()
            .find(|a| a["name"] == name)
            .and_then(|a| a["browser_download_url"].as_str())
            .ok_or_else(|| anyhow::anyhow!("release asset missing"))?;
        // Derive the selected route from a canonical asset, even if a
        // built-in mirror rewrote the URL in its JSON response.
        download_url(raw)
    };
    let hash_url = find(&format!("{name}.sha256"))?;
    let binary_url = find(&name)?;
    let expected = get_checksum(app, &hash_url, options.source, &name).await?;
    // The moving latest tag can briefly serve different builds through different caches.
    if let Some(digest) = assets
        .iter()
        .find(|a| a["name"] == name)
        .and_then(|a| a["digest"].as_str())
        .and_then(|d| d.strip_prefix("sha256:"))
    {
        anyhow::ensure!(
            expected.eq_ignore_ascii_case(digest),
            "release metadata and checksum disagree"
        );
    }
    set_update(app, |s| {
        s.stage = "downloading".into();
        s.target = release["tag_name"].as_str().unwrap_or("").into();
        s.target_revision = release["target_commitish"].as_str().unwrap_or("").into();
    })
    .await;
    let total = get_binary(app, options, binary_url.as_str(), staging, &expected).await?;
    set_update(app, |s| {
        s.total = total;
        s.stage = "verifying".into();
    })
    .await;
    let probe = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        tokio::process::Command::new(staging)
            .arg("--version")
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    anyhow::ensure!(
        probe.status.success() && String::from_utf8_lossy(&probe.stdout).starts_with("gotty-hub "),
        "release binary verification failed"
    );
    let probe_text = String::from_utf8_lossy(&probe.stdout);
    supported_release(&probe_text)?;
    if let Some(revision) = probe_text
        .split('(')
        .nth(1)
        .and_then(|v| v.split(')').next())
    {
        set_update(app, |s| s.target_revision = revision.into()).await;
    }
    Ok(())
}

async fn install(
    app: &App,
    options: &UpgradeOptions,
    cancel: &CancellationToken,
) -> anyhow::Result<()> {
    let current = &app.admin.executable;
    let staging = StagingFile(current.with_file_name(format!(".gotty-hub-{}", token())));
    // Dropping the network/probe future interrupts even a stalled connection.
    cancel
        .run_until_cancelled(download_and_verify(app, options, &staging.0))
        .await
        .ok_or_else(|| anyhow::anyhow!("upgrade cancelled"))??;

    set_update(app, |s| s.stage = "backing_up".into()).await;
    let directory = app.admin.runtime.home.join("updates");
    crate::config::private_dir(&directory)?;
    // SQLite and filesystem copies can outlive dropped futures. Let an
    // in-flight write finish, keeping the prior rollback pair intact.
    let backup = StagingFile(directory.join(format!(".db-{}", token())));
    let previous = StagingFile(directory.join(format!(".previous-{}", token())));
    anyhow::ensure!(!cancel.is_cancelled(), "upgrade cancelled");
    sqlx::query("VACUUM INTO ?")
        .bind(backup.0.to_string_lossy().as_ref())
        .execute(&app.db)
        .await?;
    anyhow::ensure!(!cancel.is_cancelled(), "upgrade cancelled");
    tokio::fs::copy(current, &previous.0).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(&staging.0, std::fs::Permissions::from_mode(0o755)).await?;
        tokio::fs::set_permissions(&backup.0, std::fs::Permissions::from_mode(0o600)).await?;
    }
    anyhow::ensure!(
        !cancel.is_cancelled() && !app.shutdown.is_stopping(),
        "upgrade interrupted"
    );
    app.assets.checkpoint(&app.admin.runtime.home)?;

    let mut state = app.admin.update.lock().await;
    anyhow::ensure!(
        !app.shutdown.is_stopping(),
        "upgrade interrupted by shutdown"
    );
    state.replace(current, staging, backup, previous)
}

struct StagingFile(std::path::PathBuf);
impl Drop for StagingFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
fn supported_release(output: &str) -> anyhow::Result<()> {
    fn version(value: &str) -> Option<(u64, u64, u64)> {
        let parts: Vec<_> = value.split('.').map(str::parse::<u64>).collect();
        if parts.len() != 3 {
            return None;
        }
        Some((
            *parts[0].as_ref().ok()?,
            *parts[1].as_ref().ok()?,
            *parts[2].as_ref().ok()?,
        ))
    }
    let candidate = output
        .split_whitespace()
        .nth(1)
        .and_then(version)
        .ok_or_else(|| anyhow::anyhow!("invalid release version"))?;
    let current = version(env!("CARGO_PKG_VERSION")).expect("package version");
    anyhow::ensure!(
        candidate >= current,
        "release is older than this installation; refusing incompatible downgrade"
    );
    Ok(())
}
pub fn exec_restart(path: &std::path::Path, password: &str) -> anyhow::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        let stdin_password = args.iter().any(|arg| arg == "--password-stdin");
        let mut command = std::process::Command::new(path);
        command.args(
            args.iter()
                .filter(|arg| arg.as_os_str() != "--password-stdin"),
        );
        // A pipe cannot be consumed again after exec. Keep its startup override in the environment.
        if stdin_password {
            command.env("HUB_PASSWORD", password);
        }
        let error = command.exec();
        Err(error.into())
    }
    #[cfg(not(unix))]
    {
        let _ = (path, password);
        anyhow::bail!("restart requires Unix")
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_cancellation_is_bound_to_the_running_task() {
        let previous: Update = serde_json::from_value(json!({
            "active":false,"stage":"complete","target":"latest","downloaded":10,"total":10
        }))
        .unwrap();
        assert!(!previous.cancellable());
        assert!(previous.request_cancel("").is_err());
        let old_id = Update::start().id;
        for stage in ["checking", "downloading", "verifying", "backing_up"] {
            let mut update = Update::start();
            update.stage = stage.into();
            let worker = update.cancel.clone();
            assert!(update.request_cancel(&old_id).is_err());
            assert!(!worker.is_cancelled());
            assert_eq!(update.snapshot()["cancellable"], true);
            update.request_cancel(&update.id).unwrap();
            assert!(worker.is_cancelled());
            let pending = update.snapshot();
            assert_eq!(pending["stage"], "cancelling");
            assert_eq!(pending["active"], true);
            assert_eq!(pending["cancellable"], false);
            assert!(pending.get("cancel").is_none());
            assert!(update.request_cancel(&update.id).is_err());
        }
    }

    #[test]
    fn cancellation_and_binary_replacement_are_mutually_exclusive() {
        use std::fs;
        let dir = std::env::temp_dir().join(token());
        crate::config::private_dir(&dir).unwrap();
        let current = dir.join("gotty-hub");
        let previous = dir.join("previous.bin");
        fs::write(&current, "current").unwrap();
        fs::write(&previous, "prior backup").unwrap();
        let stage = |name: &str, data: &str| {
            let file = StagingFile(dir.join(name));
            fs::write(&file.0, data).unwrap();
            file
        };
        let backing_up = || {
            let mut update = Update::start();
            update.stage = "backing_up".into();
            update
        };
        let replace = |update: &mut Update| {
            update.replace(
                &current,
                stage(".binary", "new"),
                stage(".database", "snapshot"),
                stage(".previous", "current"),
            )
        };
        let mut cancelled = backing_up();
        cancelled.request_cancel(&cancelled.id).unwrap();
        assert!(replace(&mut cancelled).is_err());
        assert_eq!(fs::read_to_string(&current).unwrap(), "current");
        assert_eq!(fs::read_to_string(&previous).unwrap(), "prior backup");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);

        let mut installed = backing_up();
        replace(&mut installed).unwrap();
        assert_eq!(installed.stage, "restarting");
        assert!(installed.request_cancel(&installed.id).is_err());
        assert!(!installed.cancel.is_cancelled());
        assert_eq!(fs::read_to_string(current).unwrap(), "new");
        assert_eq!(fs::read_to_string(previous).unwrap(), "current");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 3);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn release_must_not_downgrade_username_schema() {
        assert!(supported_release("gotty-hub 0.1.0 (legacy)").is_err());
        assert!(supported_release(concat!(
            "gotty-hub ",
            env!("CARGO_PKG_VERSION"),
            " (current)"
        ))
        .is_ok());
        assert!(supported_release("gotty-hub invalid").is_err());
    }
    #[test]
    fn explicit_upgrade_sources() {
        let asset = "https://github.com/Xiechengqi/gotty-hub/releases/download/latest/app";
        let sina = mirrored(asset, PROXIES[0]);
        let direct = download_url(&sina).unwrap();
        assert_eq!(direct, asset);
        assert!(download_url("https://untrusted.test/https://github.com/Xiechengqi/gotty-hub/releases/download/latest/app").is_err());
        let mut options: UpgradeOptions =
            serde_json::from_value(json!({"source":"direct"})).unwrap();
        assert!(options.validate().is_ok());
        assert_eq!(options.binaries(&direct), [asset]);
        assert_eq!(candidates(asset, options.source), [asset]);
        options.source = Source::Sina;
        assert_eq!(options.binaries(&direct), [sina.as_str()]);
        assert_eq!(candidates(asset, options.source), [sina.as_str(), asset]);
        options.source = Source::Custom;
        assert!(options.validate().is_err());
        for prefix in [
            "",
            "http://example.com",
            "https:///example.com",
            "https://user:pw@example.com",
            "https://@example.com",
            "https://example.com/?token",
            "https://example.com/#fragment",
            "https://example.com/a b",
            r"https://example.com\@other.test",
        ] {
            options.github_proxy_base_url = Some(prefix.into());
            assert!(options.validate().is_err(), "{prefix}");
        }
        options.github_proxy_base_url = Some(" https://Mirror.example.com/gh/// ".into());
        assert!(options.validate().is_ok());
        assert_eq!(
            options.binaries(asset),
            [format!("https://mirror.example.com/gh/{asset}")]
        );
        assert_eq!(
            candidates(asset, options.source),
            candidates(asset, Source::Auto)
        );
        options.source = Source::Direct;
        assert!(options.validate().is_err());
    }
    #[test]
    fn trusted_urls_and_checksums() {
        assert!(download_url(
            "https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64"
        )
        .is_ok());
        assert!(download_url("https://evil.test/file").is_err());
        assert!(download_url("https://github.com/other/repo/releases/download/v1/file").is_err());
        // Mirrors are allowed only as prefixes over the canonical GitHub asset path.
        assert!(download_url(
            "https://sina.dev/https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64"
        )
        .is_ok());
        assert!(download_url(
            "https://httptunnel.top/gh/https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64"
        )
        .is_ok());
        assert!(download_url("https://sina.dev/https://evil.test/file").is_err());
        assert!(download_url(
            "https://attacker.test/gh/https://github.com/Xiechengqi/gotty-hub/releases/download/v1/f"
        )
        .is_err());
        // A mirror must front GitHub itself, not an arbitrary host that happens
        // to mention the repository path.
        assert!(download_url(
            "https://sina.dev/https://evil.test/Xiechengqi/gotty-hub/releases/download/v1/f"
        )
        .is_err());
        assert!(download_url("https://sina.dev/https://github.com.evil.test/file").is_err());
        assert_eq!(
            release_tag("/Xiechengqi/gotty-hub/releases/tag/v1.2.3"),
            Some("v1.2.3")
        );
        assert_eq!(
            release_tag("/gh/https://github.com/Xiechengqi/gotty-hub/releases/tag/v1.2.3"),
            Some("v1.2.3")
        );
        // The fallback parse still rejects a tag that carries its own path.
        assert_eq!(
            release_tag("/Xiechengqi/gotty-hub/releases/tag/v1/extra"),
            None
        );
        assert_eq!(release_tag("/Xiechengqi/gotty-hub/releases/latest"), None);
        let api = "https://api.github.com/repos/Xiechengqi/gotty-hub/releases/latest";
        assert!(allowed_fetch(api));
        assert!(allowed_fetch(&mirrored(api, PROXIES[0])));
        assert!(allowed_fetch(&mirrored(api, PROXIES[1])));
        assert!(!allowed_fetch(
            "https://api.github.com/repos/Xiechengqi/gotty-hub/contents/main"
        ));
        assert!(!allowed_fetch("https://sina.dev/https://evil.test/file"));
        // Percent-encoded slashes must not turn the mirror prefix into another host.
        assert!(!allowed_fetch(
            "https://sina.dev/https:%2F%2Fevil.test/Xiechengqi/gotty-hub/releases/latest"
        ));
        assert!(!allowed_fetch(
            "https://httptunnel.top/gh/https:%2F%2Fevil.test/Xiechengqi/gotty-hub/releases/latest"
        ));
        assert!(checksum(&format!("{}  app", "a".repeat(64)), "app").is_ok());
        assert!(checksum(&format!("{}  wrong", "a".repeat(64)), "app").is_err());
        // Fallback order: direct, then the two mirrors in order.
        let direct =
            "https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64";
        assert_eq!(UpgradeOptions::default().binaries(direct), [direct]);
        let order = candidates(direct, Source::Auto);
        assert_eq!(order[0], direct);
        assert_eq!(
            order[1],
            "https://sina.dev/https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64"
        );
        assert_eq!(
            order[2],
            "https://httptunnel.top/gh/https://github.com/Xiechengqi/gotty-hub/releases/download/v1/gotty-hub-linux-amd64"
        );
        assert_eq!(source_label(&order[0]), "github");
        assert_eq!(source_label(&order[1]), "sina.dev");
        assert_eq!(source_label(&order[2]), "httptunnel.top");
    }
}
