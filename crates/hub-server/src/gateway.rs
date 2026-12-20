use crate::{api::audit, origin::PublicOrigin, security::*, App};
use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        Path, State,
    },
    http::HeaderMap,
    response::IntoResponse,
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use hub_protocol::{Frame, MAX_MESSAGE, MAX_STREAMS, QUEUE};
use serde_json::{json, Value};
use sqlx::Row;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, Mutex},
    time::Instant,
};
use tracing::Instrument;

pub struct BrowserStream {
    sender: mpsc::Sender<Message>,
    viewport: Option<Viewport>,
}

// Keep the measurement on the authenticated stream. Closing or replacing a
// connection removes its contribution along with its output queue.
#[derive(Clone, Copy)]
struct Viewport {
    columns: u16,
    measured: Instant,
}

impl Viewport {
    fn read(body: &str, measured: Instant) -> Option<Self> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Report {
            local_columns: u16,
            columns: u16,
            rows: u16,
            visible: bool,
            page_visible: bool,
            pane_visible: bool,
            presence: bool,
        }

        // Only the browser's unmodified capacity counts. "columns" can
        // already include another pane's width and would prevent shrinking.
        let report: Report = serde_json::from_str(body).ok()?;
        (report.presence
            && report.visible
            && report.page_visible
            && report.pane_visible
            && (1..=4096).contains(&report.rows)
            && (1..=4096).contains(&report.columns)
            && (1..=report.columns).contains(&report.local_columns))
        .then_some(Self {
            columns: report.local_columns,
            measured,
        })
    }

    fn fresh(&self, now: Instant) -> bool {
        // Match GoTTY's adaptive presence TTL, even for a suspended browser
        // whose WebSocket transport still responds to pings.
        now.duration_since(self.measured) < Duration::from_secs(15)
    }
}

fn peer_columns(streams: &HashMap<String, BrowserStream>, stream: &str, now: Instant) -> u16 {
    streams
        .iter()
        .filter(|(key, _)| key.as_str() != stream)
        .filter_map(|(_, s)| s.viewport)
        .filter(|v| v.fresh(now))
        .map(|v| v.columns)
        .max()
        .unwrap_or(0)
}

#[derive(Clone)]
pub struct Device {
    pub tx: mpsc::Sender<Frame>,
    pub streams: Arc<Mutex<HashMap<String, BrowserStream>>>,
    pub generation: String,
    pub color: String,
    pub revision: u64,
    pub capabilities: Value,
}
pub async fn new_ticket(app: &App, s: &Session, id: &str) -> Result<Json<Value>> {
    let version:Option<i64>=sqlx::query_scalar("SELECT i.version FROM instances i JOIN grants g ON i.id=g.instance WHERE i.id=? AND g.user_id=?").bind(id).bind(&s.user_id).fetch_optional(&app.db).await?;
    let version = version.ok_or(denied())?;
    if !app.devices.lock().await.contains_key(id) {
        return Err(Error(axum::http::StatusCode::CONFLICT, "instance_offline"));
    }
    limit(app, format!("tickets:{}", s.key), 120).await?;
    let raw = token();
    sqlx::query("INSERT INTO tickets VALUES(?,?,?,?,?)")
        .bind(hash(&raw))
        .bind(&s.key)
        .bind(id)
        .bind(version)
        .bind(now() + 30)
        .execute(&app.db)
        .await?;
    Ok(Json(
        json!({"ticket":raw,"connection_id":id,"expires_in":30}),
    ))
}
pub async fn device_upgrade(
    State(app): State<App>,
    h: HeaderMap,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse> {
    if app.shutdown.is_stopping() {
        return Err(Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "server_shutting_down",
        ));
    }
    let id = h
        .get("x-instance-id")
        .and_then(|v| v.to_str().ok())
        .ok_or(denied())?
        .to_owned();
    let raw = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .ok_or(denied())?;
    let stored = sqlx::query("SELECT device,device_next FROM instances WHERE id=?")
        .bind(&id)
        .fetch_optional(&app.db)
        .await?
        .ok_or(denied())?;
    let fingerprint = hash(raw);
    let current: String = stored.get("device");
    let next: Option<String> = stored.get("device_next");
    if current != fingerprint && next.as_deref() != Some(&fingerprint) {
        return Err(denied());
    }
    if next.as_deref() == Some(&fingerprint) {
        sqlx::query(
            "UPDATE instances SET device=device_next,device_next=NULL WHERE id=? AND device_next=?",
        )
        .bind(&id)
        .bind(&fingerprint)
        .execute(&app.db)
        .await?;
    }
    let tracked = app.shutdown.tasks().token();
    Ok(ws
        .max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| async move {
            let _tracked = tracked;
            device(app, id, socket).await;
        }))
}
async fn device(app: App, id: String, mut socket: WebSocket) {
    let hello = app
        .shutdown
        .until_stopped(tokio::time::timeout(Duration::from_secs(5), socket.recv()))
        .await;
    let Some(Ok(Some(Ok(Message::Text(text))))) = hello else {
        close_socket(&app, &mut socket).await;
        return;
    };
    let Ok(frame) = serde_json::from_str::<Frame>(&text) else {
        return;
    };
    if frame.kind != "hello" || frame.data["protocol"] != 1 {
        return;
    }
    let generation = token();
    let (tx, mut rx) = mpsc::channel::<Frame>(QUEUE);
    let streams = Arc::new(Mutex::new(HashMap::new()));
    let device = Device {
        tx: tx.clone(),
        streams: streams.clone(),
        generation: generation.clone(),
        color: "gray".into(),
        revision: 0,
        capabilities: frame.data["capabilities"].clone(),
    };
    let previous = app.devices.lock().await.insert(id.clone(), device);
    if let Some(old) = previous {
        let _ = old.tx.try_send(Frame::new("superseded", "", json!({})));
        audit(&app, "device", "device_connection_replaced", &id).await;
        tracing::warn!(instance = %id, "Device connection replaced; check shared identity files if unexpected");
    }
    // An offline device may have been renamed while its connector was away.
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM instances WHERE id=?")
        .bind(&id)
        .fetch_optional(&app.db)
        .await
        .unwrap_or_default();
    let _ = tx.try_send(Frame::new(
        "hello_ack",
        "",
        json!({"protocol":1,"generation":generation,"name":name}),
    ));
    let (mut sink, mut source) = socket.split();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
    let mut last = tokio::time::Instant::now();
    app.shutdown.until_stopped(async {
    loop {
        tokio::select! {
         message=rx.recv()=>{let Some(f)=message else{break};let stop=f.kind=="revoked"||f.kind=="superseded";if tokio::time::timeout(Duration::from_secs(10),sink.send(Message::Text(serde_json::to_string(&f).unwrap()))).await.map(|v|v.is_err()).unwrap_or(true)||stop{break}},
         _=heartbeat.tick()=>{
          if last.elapsed()>Duration::from_secs(45){break}
          if sink.send(Message::Ping(vec![])).await.is_err(){break}
         },
         incoming=source.next()=>{
          match incoming{
           Some(Ok(Message::Pong(_)))=>last=tokio::time::Instant::now(),
           Some(Ok(Message::Text(t)))=>{
            last=tokio::time::Instant::now();let Ok(f)=serde_json::from_str::<Frame>(&t)else{break};
            match f.kind.as_str(){
             "status"=>{let mut devices=app.devices.lock().await;if let Some(d)=devices.get_mut(&id){
              if d.generation!=generation{break}
              let revision=f.data["revision"].as_u64().unwrap_or(0);let color=f.data["color"].as_str().unwrap_or("");
              if revision>d.revision&&["red","gray","yellow","green"].contains(&color){d.revision=revision;d.color=color.into()}
             }},
             "asr_data"=>{let sender=streams.lock().await.get(&f.stream).map(|s|s.sender.clone());if let Some(sender)=sender{let message=if f.data["binary"]==true{STANDARD.decode(f.data["payload"].as_str().unwrap_or("")).ok().map(Message::Binary)}else{f.data["payload"].as_str().map(|s|Message::Text(s.into()))};if let Some(message)=message{if sender.try_send(message).is_err(){streams.lock().await.remove(&f.stream);let _=tx.try_send(Frame::new("close",&f.stream,json!({})));}}}},
             "control_result"=>{let sender=streams.lock().await.get(&f.stream).map(|s|s.sender.clone());if let Some(sender)=sender{if sender.try_send(Message::Text(json!({"control_result":f.data}).to_string())).is_err(){streams.lock().await.remove(&f.stream);let _=tx.try_send(Frame::new("close",&f.stream,json!({})));}}},
             "data"=>{if let Some(data)=f.data.as_str(){let sender=streams.lock().await.get(&f.stream).map(|s|s.sender.clone());if let Some(sender)=sender{
              // A full-screen TUI burst (vim, htop) can momentarily fill the
              // per-stream queue; wait briefly before dropping the stream.
              if tokio::time::timeout(Duration::from_secs(5),sender.send(Message::Text(data.into()))).await.map(|v|v.is_err()).unwrap_or(true){
               tracing::warn!(stream=f.stream.as_str(),reason="slow_consumer","Dropping congested terminal stream");
               streams.lock().await.remove(&f.stream);let _=tx.try_send(Frame::new("close",&f.stream,json!({"reason":"slow_consumer"})));
              }}}},
             "close"=>{streams.lock().await.remove(&f.stream);},
             "rotated"=>{let _=sqlx::query("UPDATE instances SET device=device_next,device_next=NULL WHERE id=? AND device_next=?").bind(&id).bind(f.data["fingerprint"].as_str().unwrap_or("")).execute(&app.db).await;},
             "open_ack"|"pong"=>{},
             _=>break,
            }
           },
          Some(Ok(Message::Ping(p)))=>{if sink.send(Message::Pong(p)).await.is_err(){break}},
           _=>break,
          }
         }
        }
    }
    }).await;
    close_socket(&app, &mut sink).await;
    let mut devices = app.devices.lock().await;
    if devices.get(&id).map(|d| d.generation.as_str()) == Some(&generation) {
        devices.remove(&id);
    }
    drop(devices);
    streams.lock().await.clear();
}
pub async fn browser_upgrade(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    origin: PublicOrigin,
    ws: WebSocketUpgrade,
) -> Result<impl IntoResponse> {
    if app.shutdown.is_stopping() {
        return Err(Error(
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "server_shutting_down",
        ));
    }
    let connection_id = token();
    let rejected = |error: Error| {
        tracing::warn!(%connection_id, instance=%id, phase="upgrade", status=error.0.as_u16(), reason=error.1, "Terminal WebSocket rejected");
        error
    };
    origin.check(&h, true).map_err(&rejected)?;
    let s = session(&app, &h).await.map_err(&rejected)?;
    limit(&app, format!("upgrade:{}", s.key), 120)
        .await
        .map_err(rejected)?;
    let span = tracing::info_span!("terminal_connection", %connection_id, instance=%id, phase=tracing::field::Empty);
    let tracked = app.shutdown.tasks().token();
    Ok(ws
        .max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| async move {
            let _tracked = tracked;
            browser(app, id, s, socket).instrument(span).await;
        }))
}
async fn browser(app: App, id: String, s: Session, mut socket: WebSocket) {
    tracing::Span::current().record("phase", "authenticating");
    let hello = app
        .shutdown
        .until_stopped(tokio::time::timeout(Duration::from_secs(5), socket.recv()))
        .await;
    let Some(Ok(Some(Ok(Message::Text(t))))) = hello else {
        close_browser(&app, &mut socket, 1008, "Authentication timed out").await;
        return;
    };
    let Ok(auth) = serde_json::from_str::<Value>(&t) else {
        close_browser(&app, &mut socket, 1008, "Authentication invalid").await;
        return;
    };
    let Some(raw) = auth["ticket"].as_str() else {
        close_browser(&app, &mut socket, 1008, "Authentication required").await;
        return;
    };
    let setup = app.shutdown.until_stopped(async {
    let row=sqlx::query("DELETE FROM tickets WHERE token=? AND session=? AND instance=? AND expires>? RETURNING version").bind(hash(raw)).bind(&s.key).bind(&id).bind(now()).fetch_optional(&app.db).await.map_err(|_|(1013,"Terminal authorization temporarily unavailable"))?;
    let row = row.ok_or((1008,"Authentication ticket expired or invalid"))?;
    let version: i64 = row.get("version");
    let (role, _) = access(&app, &s, &id, version).await.ok_or((1008,"Authentication or instance access denied"))?;
    let device = app.devices.lock().await.get(&id).cloned();
    let device = device.ok_or((1013,"Instance offline"))?;
    let channel = auth["channel"].as_str().unwrap_or("terminal");
    if !["terminal", "asr"].contains(&channel) {
        return Err((1008,"Authentication channel access denied"));
    }
    let asr = channel == "asr";
    if asr
        && (role == "observer"
            || device.capabilities["asr"] != true
            || device.capabilities["write"] != true)
    {
        return Err((1008,"Authentication channel access denied"));
    }
    Ok::<_,(u16,&'static str)>((version, role, device, asr, channel))
    }).await;
    let (version, role, device, asr, channel) = match setup {
        Some(Ok(value)) => value,
        failure => {
            let (code, reason) = failure
                .and_then(|value| value.err())
                .unwrap_or((1001, "Hub stopping"));
            close_browser(&app, &mut socket, code, reason).await;
            return;
        }
    };
    let stream = token();
    let (tx, mut rx) = mpsc::channel::<Message>(QUEUE);
    {
        let mut streams = device.streams.lock().await;
        if streams.len() >= MAX_STREAMS {
            close_browser(&app, &mut socket, 1013, "Instance connection limit reached").await;
            return;
        }
        streams.insert(
            stream.clone(),
            BrowserStream {
                sender: tx,
                viewport: None,
            },
        );
    }
    if device.tx.try_send(Frame::new("open",&stream,json!({"channel":channel,"role":role,"epoch":auth["epoch"],"offset":auth["offset"],"client_key":terminal_client_key(&s.user_id,&auth),"replay_version":auth["replay_version"],"sequence":auth["sequence"],"writable":role!="observer"&&device.capabilities["write"]==true}))).is_err(){
        device.streams.lock().await.remove(&stream);
        close_browser(&app, &mut socket, 1013, "Instance temporarily unavailable").await;
        return;
    }
    let (mut sink, mut source) = socket.split();
    let mut check = tokio::time::interval(Duration::from_millis(500));
    let started = tokio::time::Instant::now();
    let mut last = started;
    let mut heartbeat = tokio::time::interval(Duration::from_secs(15));
    tracing::Span::current().record("phase", "streaming");
    tracing::info!("Terminal WebSocket authorized");
    let mut closure = (1011, "Terminal transport interrupted");
    let mut peer_close_code = None;
    let mut audio_bytes = 0usize;
    let mut last_peer_columns = None;
    let mut files = crate::file_range::Relay::default();
    let scope = hash(&format!("{}:{}", s.user_id, id));
    let browse = !asr && role != "observer" && device.capabilities["write"] == true;
    app.shutdown.until_stopped(async {
    loop {
        tokio::select! {
             Some(read)=files.reads.recv(),if browse&&files.ready()=>{
              if access(&app,&s,&id,version).await.is_none(){closure=(1008,"Authentication or instance access denied");break}
              files.dispatch(read,&stream,&device.tx);
             },
             _=check.tick()=>{
              files.expire();
              if asr&&started.elapsed()>Duration::from_secs(120){closure=(1000,"Voice session time limit reached");break}
              if access(&app,&s,&id,version).await.is_none(){closure=(1008,"Authentication or instance access denied");break}
              if app.devices.lock().await.get(&id).map(|d|d.generation.clone())!=Some(device.generation.clone()){closure=(1013,"Instance offline");break}
              if device.tx.is_closed(){closure=(1013,"Instance offline");break}
              if let Some(previous) = last_peer_columns {
               let columns = peer_columns(&*device.streams.lock().await, &stream, Instant::now());
               if columns != previous {
                // Ask the browser to measure again. Never replay a resize on
                // its behalf, which would renew a frozen controller's lease.
                let hint = Message::Text(json!({"peer_columns":columns}).to_string());
                if !matches!(tokio::time::timeout(Duration::from_secs(10), sink.send(hint)).await, Ok(Ok(()))) {break}
                last_peer_columns = Some(columns);
               }
              }
             },
             _=heartbeat.tick()=>{
              if last.elapsed()>Duration::from_secs(45){closure=(1001,"Heartbeat timed out");break}
              if tokio::time::timeout(Duration::from_secs(10),sink.send(Message::Ping(vec![]))).await.map(|v|v.is_err()).unwrap_or(true){break}
             },
             message=rx.recv()=>{let Some(mut message)=message else{closure=(1000,"Instance stream closed");break};
              if browse && files.intercept(&app,&s.key,&scope,&mut message).await{continue}
              let control_result=matches!(&message,Message::Text(text) if text.starts_with("{\"control_result\":"));
              if control_result&&access(&app,&s,&id,version).await.is_none(){closure=(1008,"Authentication or instance access denied");break}
              if tokio::time::timeout(Duration::from_secs(10),sink.send(message)).await.map(|v|v.is_err()).unwrap_or(true){break}},
             incoming=source.next()=>match incoming{
              Some(Ok(Message::Text(t)))=>{
               last=tokio::time::Instant::now();
               if access(&app,&s,&id,version).await.is_none(){closure=(1008,"Authentication or instance access denied");break}
               if let Ok(v)=serde_json::from_str::<Value>(&t){
                if v["viewing"].is_boolean(){let _=device.tx.try_send(Frame::new("view",&stream,json!({"viewing":v["viewing"]})));continue}
                if let Some(control)=v.get("control"){
                 if asr||device.capabilities["controls"]!=true||!valid_control(&role,control){closure=(1008,"Terminal action not allowed");break}
                 if limit(&app,format!("control:{}",s.key),60).await.is_err(){closure=(1013,"Hub connection rate limit reached");break}
                 if device.tx.try_send(Frame::new("control",&stream,control.clone())).is_err(){closure=(1013,"Instance input queue unavailable");break}
                 continue
                }
               }
               if asr{if t!="Done"{closure=(1008,"Terminal action not allowed");break}
        if device.tx.try_send(Frame::new("asr_data",&stream,json!({"binary":false,"payload":t}))).is_err(){break}continue}
               let kind=t.as_bytes().first().copied().unwrap_or(0);
               let writable=role!="observer"&&device.capabilities["write"]==true;
               if !b"1234567".contains(&kind){closure=(1008,"Terminal action not allowed");break}
               if !writable && !b"24".contains(&kind){closure=(1008,"Terminal action not allowed");break}
               if kind==b'3' {
                let viewport = Viewport::read(&t[1..], Instant::now());
                // Only clients sending localColumns understand width hints.
                // Keep them subscribed when hidden so a retained controller
                // can return without first requesting a narrower grid.
                if viewport.is_some() {last_peer_columns.get_or_insert(0);}
                if let Some(client) = device.streams.lock().await.get_mut(&stream) {
                 client.viewport = viewport;
                }
               }
               if browse&&kind==b'6'{files.control(&app,&t[1..]).await;}
               if kind==b'5' && (device.capabilities["paste"]!=true || t.len()>8193){closure=(1008,"Terminal action not allowed");break}
               // A bounded paste window can wait for queue space without
               // turning transient congestion into a disconnected session.
               if tokio::time::timeout(Duration::from_secs(2),device.tx.send(Frame::new("data",&stream,Value::String(t)))).await.map(|v|v.is_err()).unwrap_or(true){closure=(1013,"Instance input queue unavailable");break}
              },
              Some(Ok(Message::Binary(data)))=>{
               last=tokio::time::Instant::now();
               if !asr||access(&app,&s,&id,version).await.is_none(){closure=(1008,"Terminal action not allowed");break}
               audio_bytes+=data.len();if audio_bytes>16*1024*1024{closure=(1008,"Voice session byte limit reached");break}
               if device.tx.try_send(Frame::new("asr_data",&stream,json!({"binary":true,"payload":STANDARD.encode(data)}))).is_err(){break}
              },
              Some(Ok(Message::Ping(p)))=>{if sink.send(Message::Pong(p)).await.is_err(){break}},
              Some(Ok(Message::Pong(_)))=>{last=tokio::time::Instant::now();},
              Some(Ok(Message::Close(frame)))=>{peer_close_code=frame.as_ref().map(|frame|frame.code);closure=(1000,"Browser closed terminal connection");break},
              Some(Err(_))=>{closure=(1011,"Browser transport error");break},
              None=>{closure=(1011,"Browser disconnected without a close frame");break},
             }
            }
    }
    }).await;
    files.clear(&app).await;
    device.streams.lock().await.remove(&stream);
    if !app.shutdown.is_stopping() {
        let _ = device.tx.try_send(Frame::new("close", &stream, json!({})));
    } else {
        closure = (app.shutdown.close_code(), "Hub stopping");
    }
    tracing::info!(
        code = closure.0,
        reason = closure.1,
        peer_close_code,
        duration_ms = started.elapsed().as_millis() as u64,
        "Terminal WebSocket closed"
    );
    close_browser(&app, &mut sink, closure.0, closure.1).await;
}
// A peer that stops reading must never hold the shutdown drain open.
async fn close_socket<S: futures_util::Sink<Message> + Unpin>(app: &App, sink: &mut S) {
    let frame = app.shutdown.is_stopping().then(|| CloseFrame {
        code: app.shutdown.close_code(),
        reason: "Hub stopping".into(),
    });
    let _ =
        tokio::time::timeout(Duration::from_millis(200), sink.send(Message::Close(frame))).await;
}
async fn close_browser<S: futures_util::Sink<Message> + Unpin>(
    app: &App,
    sink: &mut S,
    code: u16,
    reason: &'static str,
) {
    tracing::info!(code, reason, "Terminal WebSocket close requested");
    if app.shutdown.is_stopping() {
        close_socket(app, sink).await;
        return;
    }
    let _ = tokio::time::timeout(
        Duration::from_millis(200),
        sink.send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        }))),
    )
    .await;
}
fn valid_control(role: &str, control: &Value) -> bool {
    role == "owner"
        && control.to_string().len() <= 16 * 1024
        && control["id"]
            .as_str()
            .is_some_and(|id| !id.is_empty() && id.len() <= 64)
        && control["action"].as_str().is_some_and(|action| {
            [
                "restart",
                "shares",
                "share_create",
                "share_stop",
                "share_restart",
                "share_delete",
            ]
            .contains(&action)
        })
        && control["payload"].is_object()
}

async fn access(app: &App, s: &Session, id: &str, version: i64) -> Option<(String, i64)> {
    sqlx::query("SELECT g.role,i.version FROM grants g JOIN instances i ON i.id=g.instance JOIN sessions s ON s.user_id=g.user_id WHERE s.token=? AND s.expires>? AND i.id=? AND i.version=?").bind(&s.key).bind(now()).bind(id).bind(version).fetch_optional(&app.db).await.ok().flatten().map(|r|(r.get("role"),r.get("version")))
}

// Bind browser identity to the authenticated account, never to an asserted role.
fn terminal_client_key(user: &str, auth: &Value) -> String {
    match auth["client_key"].as_str() {
        Some(key)
            if key.len() >= 16
                && key.len() <= 128
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
        {
            hash(&format!("terminal:{user}:{key}"))
        }
        _ => String::new(),
    }
}

#[cfg(test)]
mod control_tests {
    use super::*;

    #[test]
    fn width_uses_live_peer_measurements_and_forgets_disconnected_streams() {
        let now = Instant::now();
        let stream = |columns, measured| BrowserStream {
            sender: mpsc::channel(1).0,
            viewport: Some(Viewport { columns, measured }),
        };
        let renewed = now + Duration::from_secs(10);
        let mut streams = HashMap::from([
            ("pane".into(), stream(76, renewed)),
            ("phone".into(), stream(99, renewed)),
            ("wide".into(), stream(160, now)),
        ]);
        assert_eq!(peer_columns(&streams, "pane", renewed), 160);
        assert_eq!(peer_columns(&streams, "wide", renewed), 99);
        let expired = now + Duration::from_secs(15);
        assert_eq!(peer_columns(&streams, "pane", expired), 99);
        assert_eq!(peer_columns(&streams, "wide", expired), 99);
        streams.remove("phone");
        assert_eq!(peer_columns(&streams, "pane", expired), 0);
    }

    #[test]
    fn shared_columns_never_become_a_local_measurement() {
        let report = json!({"localColumns":76, "columns":99, "rows":32,
            "presence":true, "visible":true, "pageVisible":true, "paneVisible":true});
        let read = |value: &Value| Viewport::read(&value.to_string(), Instant::now());
        assert_eq!(read(&report).unwrap().columns, 76);
        for key in ["visible", "pageVisible", "paneVisible", "presence"] {
            let mut hidden = report.clone();
            hidden[key] = json!(false);
            assert!(read(&hidden).is_none());
        }
        for invalid in [json!(0), json!(100), json!(4097), json!(1.5), Value::Null] {
            let mut bad = report.clone();
            bad["localColumns"] = invalid;
            assert!(read(&bad).is_none());
        }
        assert!(read(&json!({"columns":120,"rows":30})).is_none());
    }

    #[test]
    fn terminal_identity_is_scoped_to_the_authenticated_account() {
        let auth = json!({"client_key":"browser-terminal-key-1234","role":"owner"});
        let key = terminal_client_key("account-a", &auth);
        assert_eq!(key.len(), 64);
        assert_eq!(key, terminal_client_key("account-a", &auth));
        assert_ne!(key, terminal_client_key("account-b", &auth));
        for invalid in [
            json!({}),
            json!({"client_key":"short"}),
            json!({"client_key":"a".repeat(129)}),
            json!({"client_key":"invalid browser key"}),
        ] {
            assert!(terminal_client_key("account-a", &invalid).is_empty());
        }
    }

    #[test]
    fn terminal_management_is_owner_only_and_allowlisted() {
        let control = json!({"id":"request-1","action":"restart","payload":{}});
        assert!(valid_control("owner", &control));
        for role in ["operator", "observer", "admin", ""] {
            assert!(!valid_control(role, &control));
        }
        for action in ["http", "fetch", "exec", "hub", ""] {
            let mut invalid = control.clone();
            invalid["action"] = json!(action);
            assert!(!valid_control("owner", &invalid));
        }
    }

    #[test]
    fn terminal_management_rejects_unbounded_or_unidentified_requests() {
        for control in [
            json!({"action":"shares","payload":{}}),
            json!({"id":"1","action":"shares","payload":[]}),
            json!({"id":"1","action":"share_create","payload":{"target":"x".repeat(16*1024)}}),
        ] {
            assert!(!valid_control("owner", &control));
        }
    }
}
