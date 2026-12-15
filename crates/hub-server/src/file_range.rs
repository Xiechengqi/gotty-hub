// One live capability per writable terminal. HTTP never accepts a device path.
// Each body polls for one chunk at a time, sharing the authorized WS stream.
use crate::{
    security::{session, token},
    App,
};
use axum::{
    body::Body,
    extract::{ws::Message, Query, State},
    http::{HeaderMap, Response, StatusCode},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hub_protocol::Frame;
use serde_json::{json, Value};
use std::{collections::HashMap, io, sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot, Mutex};
pub type Registry = Arc<Mutex<HashMap<String, File>>>;
#[derive(Clone)]
pub struct File {
    session: String,
    size: u64,
    mime: String,
    tx: mpsc::Sender<Read>,
}
pub struct Read {
    offset: u64,
    reply: oneshot::Sender<Vec<u8>>,
}
pub struct Relay {
    key: String,
    ticket: String,
    selection: String,
    pub reads: mpsc::Receiver<Read>,
    pending: Option<(String, oneshot::Sender<Vec<u8>>)>,
}
impl Default for Relay {
    fn default() -> Self {
        Self {
            key: String::new(),
            ticket: String::new(),
            selection: String::new(),
            reads: mpsc::channel(1).1,
            pending: None,
        }
    }
}
impl Relay {
    pub async fn clear(&mut self, app: &App) {
        if !self.key.is_empty() {
            app.files.lock().await.remove(&self.key);
        }
        *self = Self::default();
    }
    pub async fn control(&mut self, app: &App, input: &str) {
        if input.len() > 8192 {
            return;
        }
        if let Ok(v) = serde_json::from_str::<Value>(input) {
            if v["op"] == "stat" {
                self.clear(app).await;
                self.selection = v["id"].as_str().unwrap_or_default().to_owned();
            } else if v["op"] == "release" && v["token"] == self.ticket {
                self.clear(app).await
            }
        }
    }
    pub fn ready(&self) -> bool {
        !self.key.is_empty() && self.pending.is_none()
    }
    pub fn expire(&mut self) {
        if self
            .pending
            .as_ref()
            .is_some_and(|(_, reply)| reply.is_closed())
        {
            self.pending = None
        }
    }
    pub fn dispatch(&mut self, r: Read, stream: &str, tx: &mpsc::Sender<Frame>) {
        if r.reply.is_closed() {
            return;
        }
        let id = format!("hr-{}", &token()[..32]);
        let payload = json!({"v":1,"op":"range","id":id,"token":self.ticket,"offset":r.offset});
        if tx
            .try_send(Frame::new(
                "data",
                stream,
                Value::String(format!("6{payload}")),
            ))
            .is_ok()
        {
            self.pending = Some((id, r.reply));
        }
    }
    pub async fn intercept(
        &mut self,
        app: &App,
        session: &str,
        scope: &str,
        message: &mut Message,
    ) -> bool {
        let Message::Text(text) = message else {
            return false;
        };
        let Some(raw) = text.strip_prefix('f') else {
            return false;
        };
        let Ok(mut v) = serde_json::from_str::<Value>(raw) else {
            return false;
        };
        if v["root"].is_string() {
            v["scope"] = json!(scope);
            *text = format!("f{v}");
            return false;
        }
        let Some(id) = v["id"].as_str() else {
            return false;
        };
        if id.starts_with("hr-") {
            if self
                .pending
                .as_ref()
                .is_some_and(|(wanted, _)| wanted == id)
            {
                let (_, reply) = self.pending.take().unwrap();
                if let Some(data) = v["data"].as_str().and_then(|d| STANDARD.decode(d).ok()) {
                    let _ = reply.send(data);
                }
            }
            return true;
        }
        // An older stat may complete after a later selection.
        if v["range"] != true || self.selection != id {
            return false;
        }
        let (Some(ticket), Some(size), Some(mime)) =
            (v["ticket"].as_str(), v["size"].as_u64(), v["mime"].as_str())
        else {
            return false;
        };
        if !matches!(
            mime,
            "video/mp4"
                | "video/webm"
                | "video/quicktime"
                | "video/ogg"
                | "audio/mpeg"
                | "audio/mp4"
                | "audio/wav"
                | "audio/x-wav"
                | "audio/ogg"
                | "audio/webm"
                | "audio/flac"
                | "audio/aac"
                | "audio/opus"
        ) {
            return false;
        }
        self.clear(app).await;
        let (tx, rx) = mpsc::channel(4);
        self.reads = rx;
        self.ticket = ticket.into();
        self.key = token();
        app.files.lock().await.insert(
            self.key.clone(),
            File {
                session: session.into(),
                size,
                mime: mime.into(),
                tx,
            },
        );
        v["relay"] = json!(self.key);
        *text = format!("f{v}");
        false
    }
}
fn interval(raw: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = raw.strip_prefix("bytes=")?.split_once('-')?;
    let end = if b.is_empty() {
        size
    } else {
        let n = b.parse::<u64>().ok()?;
        if a.is_empty() {
            return (size > 0 && n > 0).then_some((size.saturating_sub(n), size));
        }
        size.min(n.saturating_add(1))
    };
    let start = a.parse().ok()?;
    (start < end).then_some((start, end))
}
pub async fn serve(
    State(app): State<App>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response<Body>, StatusCode> {
    let s = session(&app, &headers).await.map_err(|e| e.0)?;
    let key = q.get("key").ok_or(StatusCode::NOT_FOUND)?;
    let f = app
        .files
        .lock()
        .await
        .get(key)
        .filter(|f| f.session == s.key)
        .cloned()
        .ok_or(StatusCode::NOT_FOUND)?;
    let mut response = Response::builder()
        .header("accept-ranges", "bytes")
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("cross-origin-resource-policy", "same-origin")
        .header("content-security-policy", "default-src 'none'; sandbox");
    let size = f.size;
    let (start, end) = if let Some(range) = headers.get("range") {
        let Some((a, b)) = range.to_str().ok().and_then(|v| interval(v, size)) else {
            return Ok(response
                .status(416)
                .header("content-range", format!("bytes */{size}"))
                .body(Body::empty())
                .unwrap());
        };
        response = response
            .status(206)
            .header("content-range", format!("bytes {a}-{}/{size}", b - 1));
        (a, b)
    } else {
        (0, size)
    };
    if q.contains_key("download") {
        response = response.header("content-disposition", "attachment");
    }
    let body = futures_util::stream::try_unfold((start, f.tx), move |(offset, tx)| async move {
        if offset >= end {
            return Ok::<_, io::Error>(None);
        }
        let (reply, rx) = oneshot::channel();
        let mut data = tokio::time::timeout(Duration::from_secs(20), async {
            tx.send(Read { offset, reply }).await.ok()?;
            rx.await.ok()
        })
        .await
        .ok()
        .flatten()
        .filter(|d| !d.is_empty() && d.len() <= 256 * 1024)
        .ok_or_else(|| io::Error::other("file no longer available"))?;
        data.truncate((end - offset).min(data.len() as u64) as usize);
        let next = offset + data.len() as u64;
        Ok(Some((data, (next, tx))))
    });
    Ok(response
        .header("content-type", f.mime)
        .header("content-length", end - start)
        .body(Body::from_stream(body))
        .unwrap())
}
#[test]
fn single_ranges() {
    for (s, want) in [
        ("bytes=0-0", Some((0, 1))),
        ("bytes=-3", Some((7, 10))),
        ("bytes=5-", Some((5, 10))),
        ("bytes=5-99", Some((5, 10))),
        ("bytes=10-", None),
        ("bytes=4-2", None),
        ("bytes=0-1,3-4", None),
        ("bytes=-0", None),
    ] {
        assert_eq!(interval(s, 10), want)
    }
    assert_eq!(interval("bytes=0-", 0), None);
}
