// Vayli Drop zero-QR device-aware file transfer module (windows/src-tauri/src/coudrop/mod.rs)
// Directly uses the existing Coucou Desktop <-> Android authenticated connection.
// Upgraded to CouDrop Protocol V2: Direct high-performance binary streaming over local HTTP/TCP.

pub mod server;

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use ring::digest::SHA256;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{Mutex, Notify};

use crate::phone_link::PhoneLink;
use server::{
    base64_decode, base64_encode, coudrop_dir, generate_token, hex_encode, unique_path,
    ReceivedFileInfo, TransferProgress,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferPhase {
    Queued,
    Initializing,
    Connecting,
    Transferring,
    Paused,
    Resuming,
    Verifying,
    Completed,
    Cancelled,
    Failed,
}

impl TransferPhase {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled | Self::Failed)
    }

    pub fn can_transition_to(self, next: Self) -> bool {
        if self.is_terminal() {
            return false;
        }
        if self == next {
            return true;
        }
        match (self, next) {
            (Self::Queued, Self::Initializing | Self::Cancelled | Self::Failed) => true,
            (
                Self::Initializing,
                Self::Connecting
                | Self::Transferring
                | Self::Paused
                | Self::Verifying
                | Self::Completed
                | Self::Cancelled
                | Self::Failed,
            ) => true,
            (
                Self::Connecting,
                Self::Transferring
                | Self::Paused
                | Self::Verifying
                | Self::Completed
                | Self::Cancelled
                | Self::Failed,
            ) => true,
            (
                Self::Transferring,
                Self::Paused | Self::Resuming | Self::Verifying | Self::Completed | Self::Cancelled | Self::Failed,
            ) => true,
            (
                Self::Paused,
                Self::Resuming
                | Self::Transferring
                | Self::Verifying
                | Self::Completed
                | Self::Cancelled
                | Self::Failed,
            ) => true,
            (
                Self::Resuming,
                Self::Transferring
                | Self::Paused
                | Self::Verifying
                | Self::Completed
                | Self::Cancelled
                | Self::Failed,
            ) => true,
            (Self::Verifying, Self::Completed | Self::Cancelled | Self::Failed) => true,
            _ => false,
        }
    }
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub struct TransferSession {
    pub id: String,
    pub direction: String,
    pub name: String,
    pub size: u64,
    pub phase: TransferPhase,
    pub sha256: Option<String>,
    pub error_reason: Option<String>,
}

pub fn register_session_in_map(
    sessions: &mut HashMap<String, TransferSession>,
    order: &mut VecDeque<String>,
    session: TransferSession,
) -> Result<(), TransferSession> {
    if let Some(existing) = sessions.get(&session.id) {
        return Err(existing.clone());
    }
    let id = session.id.clone();
    sessions.insert(id.clone(), session);
    order.push_back(id);
    if order.len() > 200 {
        let mut remaining_scan = order.len();
        while order.len() > 200 && remaining_scan > 0 {
            remaining_scan -= 1;
            if let Some(front_id) = order.pop_front() {
                let can_evict = sessions.get(&front_id).map(|s| s.phase.is_terminal()).unwrap_or(true);
                if can_evict {
                    sessions.remove(&front_id);
                } else {
                    order.push_back(front_id);
                }
            }
        }
    }
    Ok(())
}

pub fn transition_session_in_map(
    sessions: &mut HashMap<String, TransferSession>,
    id: &str,
    next: TransferPhase,
    reason: Option<String>,
    sha256: Option<String>,
) -> bool {
    let Some(session) = sessions.get_mut(id) else {
        return false;
    };
    if !session.phase.can_transition_to(next) {
        return false;
    }
    session.phase = next;
    if let Some(r) = reason {
        session.error_reason = Some(r);
    }
    if let Some(h) = sha256 {
        session.sha256 = Some(h);
    }
    true
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct VayliDropDevice {
    pub connected: bool,
    pub name: String,
    pub can_drop: bool,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTransferInfo {
    pub id: String,
    pub direction: String,
    pub name: String,
    pub total_bytes: u64,
    pub bytes_transferred: u64,
    pub progress: f64,
    pub speed_bytes_per_sec: u64,
    pub time_remaining_seconds: Option<u64>,
    pub is_paused: bool,
    pub status: String,
}

#[allow(dead_code)]
pub struct IncomingTransfer {
    pub transfer_id: String,
    pub name: String,
    pub size: u64,
    pub expected_sha256: String,
    pub temp_path: PathBuf,
    pub file: tokio::fs::File,
    pub digest_ctx: ring::digest::Context,
    pub bytes_received: u64,
    pub is_paused: bool,
    pub start_time: std::time::Instant,
    pub window_start: std::time::Instant,
    pub window_bytes: u64,
    pub current_speed: u64,
}

pub struct CoudropManager {
    pub send_lock: Arc<Mutex<()>>,
    pub is_sending: Arc<AtomicBool>,
    pub is_paused: Arc<AtomicBool>,
    pub is_cancelled: Arc<AtomicBool>,
    pub pause_notify: Arc<Notify>,
    pub current_transfer_id: Mutex<Option<String>>,
    pub current_transfer_name: Mutex<Option<String>>,
    pub current_transfer_size: Mutex<u64>,
    pub current_transfer_direction: Mutex<Option<String>>,
    pub sessions: Mutex<HashMap<String, TransferSession>>,
    pub session_order: Mutex<VecDeque<String>>,
    pub incoming: Mutex<HashMap<String, IncomingTransfer>>,
    pub accept_notify: Arc<Notify>,
    pub accept_outcomes: Mutex<HashMap<String, (bool, u64)>>, // transferId -> (accepted, protocolVersion)
    pub done_notify: Arc<Notify>,
    pub done_outcomes: Mutex<HashMap<String, String>>, // transferId -> sha256
    pub reject_outcomes: Mutex<HashMap<String, (bool, String)>>, // transferId -> (is_user_cancel, reason)
    pub data_server: Mutex<Option<Arc<server::DataServer>>>,
}

impl Default for CoudropManager {
    fn default() -> Self {
        Self {
            send_lock: Arc::new(Mutex::new(())),
            is_sending: Arc::new(AtomicBool::new(false)),
            is_paused: Arc::new(AtomicBool::new(false)),
            is_cancelled: Arc::new(AtomicBool::new(false)),
            pause_notify: Arc::new(Notify::new()),
            current_transfer_id: Mutex::new(None),
            current_transfer_name: Mutex::new(None),
            current_transfer_size: Mutex::new(0),
            current_transfer_direction: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            incoming: Mutex::new(HashMap::new()),
            accept_notify: Arc::new(Notify::new()),
            accept_outcomes: Mutex::new(HashMap::new()),
            done_notify: Arc::new(Notify::new()),
            done_outcomes: Mutex::new(HashMap::new()),
            reject_outcomes: Mutex::new(HashMap::new()),
            data_server: Mutex::new(None),
        }
    }
}

impl CoudropManager {
    pub async fn register_session(&self, session: TransferSession) -> Result<(), TransferSession> {
        let mut sessions = self.sessions.lock().await;
        let mut order = self.session_order.lock().await;
        register_session_in_map(&mut sessions, &mut order, session)
    }

    pub async fn transition_phase(
        &self,
        id: &str,
        next: TransferPhase,
        reason: Option<String>,
        sha256: Option<String>,
    ) -> bool {
        let mut sessions = self.sessions.lock().await;
        transition_session_in_map(&mut sessions, id, next, reason, sha256)
    }

    pub async fn get_session(&self, id: &str) -> Option<TransferSession> {
        self.sessions.lock().await.get(id).cloned()
    }
}

async fn clear_current_if_matches(manager: &CoudropManager, transfer_id: &str) {
    let mut cur = manager.current_transfer_id.lock().await;
    if cur.as_deref() == Some(transfer_id) {
        *cur = None;
        *manager.current_transfer_name.lock().await = None;
        *manager.current_transfer_size.lock().await = 0;
        *manager.current_transfer_direction.lock().await = None;
        manager.is_paused.store(false, Ordering::SeqCst);
        manager.is_sending.store(false, Ordering::SeqCst);
    }
}

async fn finalize_temp_to_coudrop_dir(temp_path: &Path, name: &str) -> Result<PathBuf, &'static str> {
    let dir = coudrop_dir();
    let target_path = unique_path(&dir, name);

    for attempt in 0..10 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        if tokio::fs::rename(temp_path, &target_path).await.is_ok() {
            return Ok(target_path);
        }
    }

    if tokio::fs::copy(temp_path, &target_path).await.is_ok() {
        if let Ok(f) = tokio::fs::File::open(&target_path).await {
            let _ = f.sync_all().await;
        }
        let _ = tokio::fs::remove_file(temp_path).await;
        Ok(target_path)
    } else {
        let _ = tokio::fs::remove_file(&target_path).await;
        Err("io_error_rename")
    }
}

/// Retrieves the existing dedicated DataServer or initializes a new instance on DEFAULT_DATA_PORT.
pub async fn get_or_init_data_server(app: &AppHandle, manager: &CoudropManager) -> Result<Arc<server::DataServer>, String> {
    let mut lock = manager.data_server.lock().await;
    if let Some(ref srv) = *lock {
        return Ok(srv.clone());
    }
    let tls_acceptor = app.try_state::<PhoneLink>().and_then(|l| l.tls_acceptor());
    let srv = server::DataServer::start(Some(app.clone()), server::DEFAULT_DATA_PORT, tls_acceptor).await?;
    *lock = Some(srv.clone());
    Ok(srv)
}

/// Dispatches an incoming drop protocol message received over the TLS link.
pub async fn handle_drop_message(app: &AppHandle, msg: &serde_json::Value) {
    let msg_type = msg["type"].as_str().unwrap_or("");
    let manager = app.state::<CoudropManager>();
    let link = match app.try_state::<PhoneLink>() {
        Some(l) => l,
        None => return,
    };

    match msg_type {
        "dropOffer" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            if transfer_id.is_empty() {
                return;
            }
            let protocol_version = msg["protocolVersion"].as_u64().unwrap_or(1);
            let raw_name = msg["name"].as_str().unwrap_or("file.bin");
            let sanitized_name = Path::new(raw_name)
                .file_name()
                .map(|f| f.to_string_lossy().to_string())
                .unwrap_or_else(|| "file.bin".to_string());
            let size = msg["size"].as_u64().unwrap_or(0);
            let sha256 = msg["sha256"].as_str().unwrap_or("").to_string();

            // Idempotent duplicate offer check BEFORE touching temp files or emitting UI events
            let session = TransferSession {
                id: transfer_id.clone(),
                direction: "receive".to_string(),
                name: sanitized_name.clone(),
                size,
                phase: TransferPhase::Initializing,
                sha256: if sha256.is_empty() { None } else { Some(sha256.clone()) },
                error_reason: None,
            };
            if let Err(existing) = manager.register_session(session).await {
                match existing.phase {
                    TransferPhase::Completed => {
                        let done_ack = serde_json::json!({
                            "type": "dropDone",
                            "transferId": transfer_id,
                            "sha256": existing.sha256.unwrap_or_default()
                        }).to_string();
                        let _ = link.hub.send_drop_async(&done_ack).await;
                    }
                    TransferPhase::Cancelled => {
                        let cancel_ack = serde_json::json!({
                            "type": "dropCancel",
                            "transferId": transfer_id,
                            "reason": existing.error_reason.unwrap_or_else(|| "cancelled_by_user".to_string()),
                            "origin": "windows"
                        }).to_string();
                        let _ = link.hub.send_drop_async(&cancel_ack).await;
                    }
                    TransferPhase::Failed => {
                        let reject_ack = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": existing.error_reason.unwrap_or_else(|| "failed".to_string())
                        }).to_string();
                        let _ = link.hub.send_drop_async(&reject_ack).await;
                    }
                    _ => {
                        // Already active: re-advertise existing V2 upload endpoint + committed offset so sender can resume seamlessly
                        if protocol_version >= 2 {
                            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                                if let Some(upload) = data_server.get_upload(&transfer_id).await {
                                    let disk_len = tokio::fs::metadata(&upload.temp_path).await.map(|m| m.len()).unwrap_or(0);
                                    let committed = upload.bytes_committed.load(Ordering::SeqCst);
                                    let offset = if committed > 0 { std::cmp::min(committed, disk_len) } else { disk_len };
                                    let accept_msg = serde_json::json!({
                                        "type": "dropAccept",
                                        "transferId": transfer_id,
                                        "protocolVersion": 2,
                                        "dataPort": data_server.port(),
                                        "token": upload.token,
                                        "offset": offset
                                    }).to_string();
                                    let _ = link.hub.send_drop_async(&accept_msg).await;
                                }
                            }
                        } else {
                            let accept_msg = serde_json::json!({
                                "type": "dropAccept",
                                "transferId": transfer_id,
                            }).to_string();
                            let _ = link.hub.send_drop_async(&accept_msg).await;
                        }
                    }
                }
                return;
            }

            let dir = coudrop_dir();
            let temp_path = dir.join(format!(".coudrop_{}.tmp", &transfer_id));

            *manager.current_transfer_id.lock().await = Some(transfer_id.clone());
            *manager.current_transfer_name.lock().await = Some(sanitized_name.clone());
            *manager.current_transfer_size.lock().await = size;
            *manager.current_transfer_direction.lock().await = Some("receive".to_string());
            manager.is_paused.store(false, Ordering::SeqCst);
            manager.is_cancelled.store(false, Ordering::SeqCst);

            if protocol_version >= 2 {
                // ── COUDROP PROTOCOL V2: DIRECT HIGH-SPEED BINARY UPLOAD ─────
                let data_server = match get_or_init_data_server(app, &manager).await {
                    Ok(s) => s,
                    Err(e) => {
                        let reason = format!("server_init_error: {}", e);
                        let _ = manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                        clear_current_if_matches(&manager, &transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": reason
                        }).to_string();
                        let _ = link.hub.send_drop_async(&reject_msg).await;
                        return;
                    }
                };

                let token = generate_token();
                data_server
                    .register_upload(
                        transfer_id.clone(),
                        sanitized_name.clone(),
                        temp_path.clone(),
                        token.clone(),
                        size,
                        sha256.clone(),
                    )
                    .await;
                let _ = manager.transition_phase(&transfer_id, TransferPhase::Transferring, None, None).await;

                // Send dropAccept back to phone with dataPort and token
                let accept_msg = serde_json::json!({
                    "type": "dropAccept",
                    "transferId": transfer_id.clone(),
                    "protocolVersion": 2,
                    "dataPort": data_server.port(),
                    "token": token,
                    "offset": 0
                }).to_string();
                let _ = link.hub.send_drop_async(&accept_msg).await;

                // Emit transfer started (receiving)
                let _ = app.emit("coudrop-transfer-started", serde_json::json!({
                    "transferId": transfer_id.clone(),
                    "name": sanitized_name.clone(),
                    "totalBytes": size,
                    "direction": "receive"
                }));

                let _ = app.emit("coudrop-progress", TransferProgress {
                    transfer_id: Some(transfer_id.clone()),
                    name: sanitized_name,
                    bytes_read: 0,
                    total_bytes: size,
                    progress: 0.0,
                    speed_bytes_per_sec: Some(0),
                    time_remaining_seconds: None,
                    direction: Some("receive".to_string()),
                    is_paused: Some(false),
                });
                return;
            }

            // ── FALLBACK: V1 CHUNKED BASE64 TLS FRAMING ──────────────────────
            match tokio::fs::File::create(&temp_path).await {
                Ok(file) => {
                    let now = std::time::Instant::now();
                    let transfer = IncomingTransfer {
                        transfer_id: transfer_id.clone(),
                        name: sanitized_name.clone(),
                        size,
                        expected_sha256: sha256,
                        temp_path,
                        file,
                        digest_ctx: ring::digest::Context::new(&SHA256),
                        bytes_received: 0,
                        is_paused: false,
                        start_time: now,
                        window_start: now,
                        window_bytes: 0,
                        current_speed: 0,
                    };
                    manager.incoming.lock().await.insert(transfer_id.clone(), transfer);
                    let _ = manager.transition_phase(&transfer_id, TransferPhase::Transferring, None, None).await;

                    let accept_msg = serde_json::json!({
                        "type": "dropAccept",
                        "transferId": transfer_id.clone(),
                    }).to_string();
                    let _ = link.hub.send_drop_async(&accept_msg).await;

                    let _ = app.emit("coudrop-transfer-started", serde_json::json!({
                        "transferId": transfer_id.clone(),
                        "name": sanitized_name.clone(),
                        "totalBytes": size,
                        "direction": "receive"
                    }));

                    let _ = app.emit("coudrop-progress", TransferProgress {
                        transfer_id: Some(transfer_id.clone()),
                        name: sanitized_name,
                        bytes_read: 0,
                        total_bytes: size,
                        progress: 0.0,
                        speed_bytes_per_sec: Some(0),
                        time_remaining_seconds: None,
                        direction: Some("receive".to_string()),
                        is_paused: Some(false),
                    });
                }
                Err(e) => {
                    let reason = format!("io_error: {}", e);
                    let _ = manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                    clear_current_if_matches(&manager, &transfer_id).await;
                    let reject_msg = serde_json::json!({
                        "type": "dropReject",
                        "transferId": transfer_id,
                        "reason": reason
                    }).to_string();
                    let _ = link.hub.send_drop_async(&reject_msg).await;
                }
            }
        }
        "dropChunk" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            if let Some(session) = manager.get_session(transfer_id).await {
                if session.phase.is_terminal() {
                    return;
                }
            }
            if manager.is_cancelled.load(Ordering::SeqCst) {
                return;
            }

            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            let data_b64 = msg["data"].as_str().unwrap_or("");

            let mut incoming = manager.incoming.lock().await;
            if let Some(transfer) = incoming.get_mut(transfer_id) {
                if let Ok(bytes) = base64_decode(data_b64) {
                    use tokio::io::AsyncWriteExt;
                    if transfer.file.write_all(&bytes).await.is_ok() {
                        transfer.digest_ctx.update(&bytes);
                        transfer.bytes_received += bytes.len() as u64;

                        let progress = if transfer.size > 0 {
                            (transfer.bytes_received as f64 / transfer.size as f64).min(0.99)
                        } else {
                            1.0
                        };

                        let now = std::time::Instant::now();
                        let elapsed = (now - transfer.window_start).as_secs_f64();
                        if elapsed >= 0.25 {
                            let diff = transfer.bytes_received.saturating_sub(transfer.window_bytes);
                            transfer.current_speed = (diff as f64 / elapsed) as u64;
                            transfer.window_start = now;
                            transfer.window_bytes = transfer.bytes_received;
                        }
                        let remaining_bytes = transfer.size.saturating_sub(transfer.bytes_received);
                        let eta = if transfer.current_speed > 0 && remaining_bytes > 0 {
                            Some(remaining_bytes / transfer.current_speed)
                        } else {
                            None
                        };

                        let is_paused = manager.is_paused.load(Ordering::SeqCst);

                        let _ = app.emit("coudrop-progress", TransferProgress {
                            transfer_id: Some(transfer.transfer_id.clone()),
                            name: transfer.name.clone(),
                            bytes_read: transfer.bytes_received,
                            total_bytes: transfer.size,
                            progress,
                            speed_bytes_per_sec: Some(transfer.current_speed),
                            time_remaining_seconds: eta,
                            direction: Some("receive".to_string()),
                            is_paused: Some(is_paused),
                        });
                    }
                }
            }
        }
        "dropPause" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let origin = msg["origin"].as_str().unwrap_or("phone");
            if !manager.transition_phase(&transfer_id, TransferPhase::Paused, None, None).await {
                return;
            }
            manager.is_paused.store(true, Ordering::SeqCst);
            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                data_server.pause_transfer(&transfer_id).await;
            }
            let _ = app.emit("coudrop-transfer-paused", serde_json::json!({
                "transferId": transfer_id,
                "origin": origin
            }));
        }
        "dropResume" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let origin = msg["origin"].as_str().unwrap_or("phone");
            if !manager.transition_phase(&transfer_id, TransferPhase::Transferring, None, None).await {
                return;
            }
            manager.is_paused.store(false, Ordering::SeqCst);
            manager.pause_notify.notify_waiters();
            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                data_server.resume_transfer(&transfer_id).await;
            }
            let _ = app.emit("coudrop-transfer-resumed", serde_json::json!({
                "transferId": transfer_id,
                "origin": origin
            }));
        }
        "dropDone" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            let reported_sha256 = msg["sha256"].as_str().unwrap_or("");

            // 1. Notify any active outgoing transfer awaiting acknowledgement (Desktop -> Android)
            if let Some(session) = manager.get_session(transfer_id).await {
                if session.direction == "send" {
                    if !session.phase.is_terminal() {
                        manager.done_outcomes.lock().await.insert(transfer_id.to_string(), reported_sha256.to_string());
                        manager.done_notify.notify_waiters();
                    }
                    return;
                }
                if session.phase == TransferPhase::Completed {
                    // Idempotent re-ack so sleeping peer recovers completion state
                    let done_ack = serde_json::json!({
                        "type": "dropDone",
                        "transferId": transfer_id,
                        "sha256": session.sha256.unwrap_or_default()
                    }).to_string();
                    let _ = link.hub.send_drop_async(&done_ack).await;
                    return;
                }
                if session.phase.is_terminal() || session.phase == TransferPhase::Verifying {
                    return;
                }
            }

            // Transition to Verifying atomically so duplicate dropDone messages cannot race finalization
            let _ = manager.transition_phase(transfer_id, TransferPhase::Verifying, None, None).await;

            // 2. Finalize incoming V2 transfer if present
            let mut finalized_v2 = false;
            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                if let Some(upload) = data_server.get_upload(transfer_id).await {
                    finalized_v2 = true;
                    data_server.wait_for_upload_writer(&upload, Duration::from_secs(10)).await;
                    let _ = data_server.remove_upload(transfer_id).await;

                    let writer_err = upload.writer_error.lock().await.clone();
                    if let Some(err_msg) = writer_err {
                        let _ = tokio::fs::remove_file(&upload.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(err_msg.clone()), None).await;
                        clear_current_if_matches(&manager, transfer_id).await;
                        data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, 0, None, Some(err_msg.clone())).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": err_msg
                        }).to_string();
                        let _ = link.hub.send_drop_async(&reject_msg).await;
                        let _ = app.emit("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": err_msg
                        }));
                        return;
                    }

                    let computed_hash = upload.completed_sha256.lock().await.clone().unwrap_or_default();
                    let expected = if !upload.expected_sha256.is_empty() {
                        &upload.expected_sha256
                    } else {
                        reported_sha256
                    };

                    let disk_len = tokio::fs::metadata(&upload.temp_path).await.map(|m| m.len()).unwrap_or(0);
                    let incomplete = upload.size > 0 && disk_len < upload.size;
                    let checksum_mismatch = !expected.is_empty() && !computed_hash.is_empty() && !computed_hash.eq_ignore_ascii_case(expected);
                    let missing_hash = computed_hash.is_empty();

                    if incomplete || checksum_mismatch || missing_hash {
                        let fail_reason = if checksum_mismatch {
                            "checksum_mismatch"
                        } else if incomplete {
                            "incomplete_stream"
                        } else {
                            "io_error_verification"
                        };
                        eprintln!("[coudrop] Upload verification failed for {}: {} (expected={}, got={}, bytes={}/{})", upload.name, fail_reason, expected, computed_hash, disk_len, upload.size);
                        let _ = tokio::fs::remove_file(&upload.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(fail_reason.to_string()), None).await;
                        clear_current_if_matches(&manager, transfer_id).await;
                        data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, disk_len, None, Some(fail_reason.to_string())).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": fail_reason
                        }).to_string();
                        let _ = link.hub.send_drop_async(&reject_msg).await;
                        let _ = app.emit("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": fail_reason
                        }));
                        return;
                    }

                    match finalize_temp_to_coudrop_dir(&upload.temp_path, &upload.name).await {
                        Ok(target_path) => {
                            let file_size = tokio::fs::metadata(&target_path).await.map(|m| m.len()).unwrap_or(upload.size);
                            data_server.record_final_status(
                                transfer_id,
                                upload.token,
                                "completed",
                                file_size,
                                file_size,
                                Some(computed_hash.clone()),
                                None,
                            ).await;
                            let transitioned = manager.transition_phase(
                                transfer_id,
                                TransferPhase::Completed,
                                None,
                                Some(computed_hash.clone()),
                            ).await;
                            clear_current_if_matches(&manager, transfer_id).await;

                            let done_ack = serde_json::json!({
                                "type": "dropDone",
                                "transferId": transfer_id,
                                "sha256": computed_hash
                            }).to_string();
                            let _ = link.hub.send_drop_async(&done_ack).await;

                            if transitioned {
                                let final_name = target_path
                                    .file_name()
                                    .map(|f| f.to_string_lossy().to_string())
                                    .unwrap_or(upload.name);

                                let _ = app.emit("coudrop-file-received", ReceivedFileInfo {
                                    transfer_id: Some(transfer_id.to_string()),
                                    name: final_name,
                                    path: target_path.to_string_lossy().to_string(),
                                    size: file_size,
                                });
                            }
                        }
                        Err(reason) => {
                            eprintln!("[coudrop] Failed to save received file {}", upload.name);
                            let _ = tokio::fs::remove_file(&upload.temp_path).await;
                            let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(reason.to_string()), None).await;
                            clear_current_if_matches(&manager, transfer_id).await;
                            data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, disk_len, None, Some(reason.to_string())).await;
                            let reject_msg = serde_json::json!({
                                "type": "dropReject",
                                "transferId": transfer_id,
                                "reason": reason
                            }).to_string();
                            let _ = link.hub.send_drop_async(&reject_msg).await;
                            let _ = app.emit("coudrop-reject", serde_json::json!({
                                "transferId": transfer_id,
                                "reason": reason
                            }));
                        }
                    }
                }
            }

            // 3. Finalize incoming V1 transfer if not V2
            if !finalized_v2 {
                let transfer_opt = manager.incoming.lock().await.remove(transfer_id);
                if let Some(mut transfer) = transfer_opt {
                    use tokio::io::AsyncWriteExt;
                    let _ = transfer.file.flush().await;
                    let _ = transfer.file.sync_all().await;
                    drop(transfer.file);

                    let computed_hash = hex_encode(transfer.digest_ctx.finish().as_ref());
                    let expected = if !transfer.expected_sha256.is_empty() {
                        &transfer.expected_sha256
                    } else {
                        reported_sha256
                    };

                    if !expected.is_empty() && !computed_hash.eq_ignore_ascii_case(expected) {
                        eprintln!("[coudrop] Checksum mismatch for {}: expected {}, got {}", transfer.name, expected, computed_hash);
                        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some("checksum_mismatch".to_string()), None).await;
                        clear_current_if_matches(&manager, transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": "checksum_mismatch"
                        }).to_string();
                        let _ = link.hub.send_drop_async(&reject_msg).await;
                        let _ = app.emit("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": "checksum_mismatch"
                        }));
                        return;
                    }

                    match finalize_temp_to_coudrop_dir(&transfer.temp_path, &transfer.name).await {
                        Ok(target_path) => {
                            let transitioned = manager.transition_phase(
                                transfer_id,
                                TransferPhase::Completed,
                                None,
                                Some(computed_hash.clone()),
                            ).await;
                            clear_current_if_matches(&manager, transfer_id).await;
                            let done_ack = serde_json::json!({
                                "type": "dropDone",
                                "transferId": transfer_id,
                                "sha256": computed_hash
                            }).to_string();
                            let _ = link.hub.send_drop_async(&done_ack).await;

                            if transitioned {
                                let final_name = target_path
                                    .file_name()
                                    .map(|f| f.to_string_lossy().to_string())
                                    .unwrap_or(transfer.name);

                                let _ = app.emit("coudrop-file-received", ReceivedFileInfo {
                                    transfer_id: Some(transfer_id.to_string()),
                                    name: final_name,
                                    path: target_path.to_string_lossy().to_string(),
                                    size: transfer.bytes_received,
                                });
                            }
                        }
                        Err(reason) => {
                            eprintln!("[coudrop] Failed to save received file {}", transfer.name);
                            let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                            let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(reason.to_string()), None).await;
                            clear_current_if_matches(&manager, transfer_id).await;
                            let reject_msg = serde_json::json!({
                                "type": "dropReject",
                                "transferId": transfer_id,
                                "reason": reason
                            }).to_string();
                            let _ = link.hub.send_drop_async(&reject_msg).await;
                            let _ = app.emit("coudrop-reject", serde_json::json!({
                                "transferId": transfer_id,
                                "reason": reason
                            }));
                        }
                    }
                }
            }
        }
        "dropAccept" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let proto_v = msg["protocolVersion"].as_u64().unwrap_or(1);
            if !transfer_id.is_empty() {
                manager.accept_outcomes.lock().await.insert(transfer_id.clone(), (true, proto_v));
                manager.accept_notify.notify_waiters();
            }
            let _ = app.emit("coudrop-accept", msg);
        }
        "dropReject" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let reason = msg["reason"].as_str().unwrap_or("rejected").to_string();
            if !manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await {
                // If already Completed/Cancelled/Failed, ignore stale rejection
                if manager.get_session(&transfer_id).await.map(|s| s.phase.is_terminal()).unwrap_or(false) {
                    return;
                }
            }
            manager.accept_outcomes.lock().await.insert(transfer_id.clone(), (false, 1));
            manager.reject_outcomes.lock().await.insert(transfer_id.clone(), (false, reason.clone()));
            manager.accept_notify.notify_waiters();
            manager.done_notify.notify_waiters();
            if let Some(transfer) = manager.incoming.lock().await.remove(&transfer_id) {
                drop(transfer.file);
                let _ = tokio::fs::remove_file(&transfer.temp_path).await;
            }
            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                data_server.cancel_transfer(&transfer_id).await;
            }
            clear_current_if_matches(&manager, &transfer_id).await;
            let _ = app.emit("coudrop-reject", serde_json::json!({
                "transferId": transfer_id,
                "reason": reason
            }));
        }
        "dropProgress" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            if manager.get_session(transfer_id).await.map(|s| s.phase.is_terminal()).unwrap_or(false) {
                return;
            }
            let _ = app.emit("coudrop-peer-progress", msg);
        }
        "dropCancel" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let reason = msg["reason"].as_str().unwrap_or("cancelled_by_user").to_string();
            let origin = msg["origin"].as_str().unwrap_or("phone").to_string();
            // Terminal-state immutability: completed/cancelled/failed sessions must ignore duplicate or stale cancels
            if manager.get_session(&transfer_id).await.map(|s| s.phase.is_terminal()).unwrap_or(false) {
                return;
            }
            let _ = manager.transition_phase(&transfer_id, TransferPhase::Cancelled, Some(reason.clone()), None).await;
            manager.is_cancelled.store(true, Ordering::SeqCst);
            manager.pause_notify.notify_waiters();
            manager.reject_outcomes.lock().await.insert(transfer_id.clone(), (true, reason.clone()));
            manager.accept_notify.notify_waiters();
            manager.done_notify.notify_waiters();
            if let Some(transfer) = manager.incoming.lock().await.remove(&transfer_id) {
                drop(transfer.file);
                let _ = tokio::fs::remove_file(&transfer.temp_path).await;
            }
            if let Ok(data_server) = get_or_init_data_server(app, &manager).await {
                data_server.cancel_transfer(&transfer_id).await;
            }
            clear_current_if_matches(&manager, &transfer_id).await;
            let _ = app.emit("coudrop-cancel", serde_json::json!({
                "transferId": transfer_id,
                "origin": origin,
                "reason": reason
            }));
        }
        _ => {}
    }
}

/// Returns device presence of the paired phone connected over the Coucou TLS link.
#[tauri::command]
pub async fn coudrop_get_device(link: State<'_, PhoneLink>) -> Result<VayliDropDevice, String> {
    if let Some(dev) = link.hub.connected_device() {
        Ok(VayliDropDevice {
            connected: true,
            name: dev.name,
            can_drop: dev.can_drop,
        })
    } else {
        Ok(VayliDropDevice {
            connected: false,
            name: String::new(),
            can_drop: false,
        })
    }
}

fn detect_mime_type(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "zip" => "application/zip",
        "tar" | "gz" => "application/gzip",
        "json" => "application/json",
        "txt" | "md" | "rs" | "ts" | "js" | "kt" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn collect_dir_files(dir: &Path, list: &mut Vec<PathBuf>) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                list.push(p);
            } else if p.is_dir() {
                collect_dir_files(&p, list);
            }
        }
    }
}

/// Send one or more files from Desktop to the connected Android device in streaming chunks or direct binary stream.
#[tauri::command]
pub async fn coudrop_send_files(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    paths: Vec<String>,
) -> Result<(), String> {
    let _dev = link
        .hub
        .connected_device()
        .ok_or_else(|| "No paired phone connected. Make sure your phone is connected on the same Wi-Fi network.".to_string())?;

    // Serialize send batches at the backend boundary so concurrent drop/picker calls cannot race.
    let Ok(_send_guard) = state.send_lock.try_lock() else {
        return Err("A file transfer is already in progress.".to_string());
    };

    let mut resolved_paths: Vec<PathBuf> = Vec::new();
    for p_str in paths {
        let cleaned = p_str.trim().trim_matches('"');
        let path = if cleaned.starts_with("file:///") {
            PathBuf::from(&cleaned[8..])
        } else if cleaned.starts_with("file://") {
            PathBuf::from(&cleaned[7..])
        } else {
            PathBuf::from(cleaned)
        };

        if !path.exists() {
            crate::log::line(format!("coudrop_send_files: path does not exist: {:?}", path));
            continue;
        }

        if path.is_file() {
            resolved_paths.push(path);
        } else if path.is_dir() {
            collect_dir_files(&path, &mut resolved_paths);
        }
    }

    if resolved_paths.is_empty() {
        return Err("No valid files found to send.".to_string());
    }

    state.is_sending.store(true, Ordering::SeqCst);
    state.is_cancelled.store(false, Ordering::SeqCst);
    state.is_paused.store(false, Ordering::SeqCst);

    for path in resolved_paths {
        if !state.is_sending.load(Ordering::SeqCst) || state.is_cancelled.load(Ordering::SeqCst) {
            break;
        }

        let file_name = path
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_else(|| "file.bin".to_string());

        let total_bytes = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
        let mime_type = detect_mime_type(&path);
        let transfer_id = generate_token();
        let token = generate_token();

        let _ = state.register_session(TransferSession {
            id: transfer_id.clone(),
            direction: "send".to_string(),
            name: file_name.clone(),
            size: total_bytes,
            phase: TransferPhase::Initializing,
            sha256: None,
            error_reason: None,
        }).await;

        *state.current_transfer_id.lock().await = Some(transfer_id.clone());
        *state.current_transfer_name.lock().await = Some(file_name.clone());
        *state.current_transfer_size.lock().await = total_bytes;
        *state.current_transfer_direction.lock().await = Some("send".to_string());
        state.is_paused.store(false, Ordering::SeqCst);
        state.is_cancelled.store(false, Ordering::SeqCst);

        let data_server = get_or_init_data_server(&app, &state).await?;
        let _completed_hash_handle = data_server
            .register_download(
                transfer_id.clone(),
                file_name.clone(),
                path.clone(),
                token.clone(),
                total_bytes,
            )
            .await;

        // 1. Send dropOffer to phone advertising Protocol V2
        let offer_msg = serde_json::json!({
            "type": "dropOffer",
            "transferId": transfer_id.clone(),
            "name": file_name.clone(),
            "size": total_bytes,
            "sha256": "", // Verified on the fly in single pass
            "mimeType": mime_type,
            "protocolVersion": 2,
            "dataPort": data_server.port(),
            "token": token
        }).to_string();

        if let Err(e) = link.hub.send_drop_async(&offer_msg).await {
            let reason = format!("Failed to deliver transfer offer to phone: {}", e);
            let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
            data_server.remove_download(&transfer_id).await;
            clear_current_if_matches(&state, &transfer_id).await;
            let _ = app.emit("coudrop-reject", serde_json::json!({
                "transferId": transfer_id,
                "reason": reason
            }));
            return Err(reason);
        }

        let _ = state.transition_phase(&transfer_id, TransferPhase::Connecting, None, None).await;
        let _ = app.emit("coudrop-transfer-started", serde_json::json!({
            "transferId": transfer_id.clone(),
            "name": file_name.clone(),
            "totalBytes": total_bytes,
            "direction": "send"
        }));

        // 2. Wait for dropAccept (or reject/cancel) keyed strictly to this transfer_id
        enum AcceptWait {
            Accepted(u64),
            Rejected(String),
            Cancelled,
        }
        let accept_fut = async {
            loop {
                if state.is_cancelled.load(Ordering::SeqCst) {
                    return AcceptWait::Cancelled;
                }
                if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                    return if is_cancel { AcceptWait::Cancelled } else { AcceptWait::Rejected(reason) };
                }
                if let Some((accepted, proto_ver)) = state.accept_outcomes.lock().await.remove(&transfer_id) {
                    if accepted {
                        return AcceptWait::Accepted(proto_ver);
                    } else {
                        return AcceptWait::Rejected("rejected".to_string());
                    }
                }
                state.accept_notify.notified().await;
            }
        };

        let (accepted, peer_proto_ver) = match tokio::time::timeout(Duration::from_secs(12), accept_fut).await {
            Ok(AcceptWait::Accepted(ver)) => (true, ver),
            Ok(AcceptWait::Cancelled) => {
                let transitioned = state.transition_phase(&transfer_id, TransferPhase::Cancelled, Some("cancelled_by_user".to_string()), None).await;
                data_server.remove_download(&transfer_id).await;
                clear_current_if_matches(&state, &transfer_id).await;
                if transitioned {
                    let cancel_msg = serde_json::json!({
                        "type": "dropCancel",
                        "transferId": transfer_id.clone(),
                        "reason": "cancelled_by_desktop",
                        "origin": "windows"
                    }).to_string();
                    let _ = link.hub.send_drop_async(&cancel_msg).await;
                    let _ = app.emit("coudrop-cancel", serde_json::json!({
                        "transferId": transfer_id,
                        "origin": "desktop",
                        "reason": "cancelled_by_desktop"
                    }));
                }
                return Ok(());
            }
            Ok(AcceptWait::Rejected(reason)) => {
                let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                data_server.remove_download(&transfer_id).await;
                clear_current_if_matches(&state, &transfer_id).await;
                let _ = app.emit("coudrop-reject", serde_json::json!({
                    "transferId": transfer_id,
                    "reason": reason
                }));
                return Err(format!("Phone rejected the file transfer: {reason}"));
            }
            Err(_) => {
                // Only fall back to V1 if V2 HTTP download did not already start while accept frame was delayed
                if data_server.has_download_started(&transfer_id).await {
                    (true, 2)
                } else {
                    (true, 1)
                }
            }
        };

        let _ = state.transition_phase(&transfer_id, TransferPhase::Transferring, None, None).await;

        enum SendOutcome {
            Completed,
            CancelledLocal,
            CancelledRemote(String),
            RejectedByPeer(String),
            FailedLocal(String),
        }

        let outcome: SendOutcome = if accepted && peer_proto_ver >= 2 {
            // ── COUDROP PROTOCOL V2: DIRECT HIGH-SPEED BINARY STREAM ─────────
            // Phone connects to GET /coudrop/v2/download/{transfer_id}
            let done_fut = async {
                loop {
                    if state.is_cancelled.load(Ordering::SeqCst) {
                        return SendOutcome::CancelledLocal;
                    }
                    if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                        return if is_cancel {
                            SendOutcome::CancelledRemote(reason)
                        } else {
                            SendOutcome::RejectedByPeer(reason)
                        };
                    }
                    if let Some(_hash) = state.done_outcomes.lock().await.remove(&transfer_id) {
                        return SendOutcome::Completed;
                    }
                    state.done_notify.notified().await;
                }
            };

            let res = match tokio::time::timeout(Duration::from_secs(3600), done_fut).await {
                Ok(out) => out,
                Err(_) => SendOutcome::FailedLocal("Transfer timed out waiting for phone completion".to_string()),
            };
            data_server.remove_download(&transfer_id).await;
            res
        } else {
            // ── FALLBACK: V1 CHUNKED BASE64 TLS FRAMING ───────────────────────
            data_server.remove_download(&transfer_id).await;

            const CHUNK_SIZE: usize = 32 * 1024;
            let total_chunks = if total_bytes == 0 {
                1
            } else {
                ((total_bytes + CHUNK_SIZE as u64 - 1) / CHUNK_SIZE as u64) as usize
            };

            let mut file = match tokio::fs::File::open(&path).await {
                Ok(f) => f,
                Err(e) => {
                    let reason = format!("Failed to read file {}: {}", file_name, e);
                    let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                    clear_current_if_matches(&state, &transfer_id).await;
                    let _ = app.emit("coudrop-reject", serde_json::json!({
                        "transferId": transfer_id,
                        "reason": reason
                    }));
                    return Err(reason);
                }
            };

            let mut digest_ctx = ring::digest::Context::new(&SHA256);
            let mut buffer = vec![0u8; CHUNK_SIZE];
            let mut chunk_index = 0usize;
            let mut bytes_sent = 0u64;

            let start_time = std::time::Instant::now();
            let mut window_start = start_time;
            let mut window_bytes = 0u64;
            let mut current_speed = 0u64;
            let mut v1_abort: Option<SendOutcome> = None;

            loop {
                if !state.is_sending.load(Ordering::SeqCst) || state.is_cancelled.load(Ordering::SeqCst) {
                    v1_abort = Some(SendOutcome::CancelledLocal);
                    break;
                }

                while state.is_paused.load(Ordering::SeqCst) {
                    if !state.is_sending.load(Ordering::SeqCst) || state.is_cancelled.load(Ordering::SeqCst) {
                        break;
                    }
                    state.pause_notify.notified().await;
                }

                if !state.is_sending.load(Ordering::SeqCst) || state.is_cancelled.load(Ordering::SeqCst) {
                    v1_abort = Some(SendOutcome::CancelledLocal);
                    break;
                }

                if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                    v1_abort = Some(if is_cancel {
                        SendOutcome::CancelledRemote(reason)
                    } else {
                        SendOutcome::RejectedByPeer(reason)
                    });
                    break;
                }

                let n = if total_bytes == 0 {
                    0
                } else {
                    use tokio::io::AsyncReadExt;
                    match file.read(&mut buffer).await {
                        Ok(n) => n,
                        Err(e) => {
                            v1_abort = Some(SendOutcome::FailedLocal(format!("Read error on {}: {}", file_name, e)));
                            break;
                        }
                    }
                };

                if n == 0 && total_bytes > 0 {
                    break;
                }

                digest_ctx.update(&buffer[..n]);
                let b64 = base64_encode(&buffer[..n]);
                let chunk_msg = serde_json::json!({
                    "type": "dropChunk",
                    "transferId": transfer_id.clone(),
                    "index": chunk_index,
                    "total": total_chunks,
                    "data": b64
                }).to_string();

                if let Err(e) = link.hub.send_drop_async(&chunk_msg).await {
                    v1_abort = Some(SendOutcome::FailedLocal(format!("Chunk send failed: {}", e)));
                    break;
                }

                bytes_sent += n as u64;
                let progress = if total_bytes > 0 {
                    (bytes_sent as f64 / total_bytes as f64).min(0.99)
                } else {
                    0.99
                };

                let now = std::time::Instant::now();
                let elapsed = (now - window_start).as_secs_f64();
                if elapsed >= 0.25 {
                    let diff = bytes_sent.saturating_sub(window_bytes);
                    current_speed = (diff as f64 / elapsed) as u64;
                    window_start = now;
                    window_bytes = bytes_sent;
                }
                let remaining_bytes = total_bytes.saturating_sub(bytes_sent);
                let eta = if current_speed > 0 && remaining_bytes > 0 {
                    Some(remaining_bytes / current_speed)
                } else {
                    None
                };
                let is_paused = state.is_paused.load(Ordering::SeqCst);

                let _ = app.emit("coudrop-progress", TransferProgress {
                    transfer_id: Some(transfer_id.clone()),
                    name: file_name.clone(),
                    bytes_read: bytes_sent,
                    total_bytes,
                    progress,
                    speed_bytes_per_sec: Some(current_speed),
                    time_remaining_seconds: eta,
                    direction: Some("send".to_string()),
                    is_paused: Some(is_paused),
                });

                chunk_index += 1;
                if total_bytes == 0 || bytes_sent >= total_bytes {
                    break;
                }

                tokio::task::yield_now().await;
            }

            if let Some(abort) = v1_abort {
                abort
            } else {
                let computed_hash = hex_encode(digest_ctx.finish().as_ref());
                let done_msg = serde_json::json!({
                    "type": "dropDone",
                    "transferId": transfer_id.clone(),
                    "sha256": computed_hash
                }).to_string();
                let _ = link.hub.send_drop_async(&done_msg).await;

                let done_fut = async {
                    loop {
                        if state.is_cancelled.load(Ordering::SeqCst) {
                            return SendOutcome::CancelledLocal;
                        }
                        if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                            return if is_cancel {
                                SendOutcome::CancelledRemote(reason)
                            } else {
                                SendOutcome::RejectedByPeer(reason)
                            };
                        }
                        if let Some(_hash) = state.done_outcomes.lock().await.remove(&transfer_id) {
                            return SendOutcome::Completed;
                        }
                        state.done_notify.notified().await;
                    }
                };
                match tokio::time::timeout(Duration::from_secs(30), done_fut).await {
                    Ok(out) => out,
                    Err(_) => SendOutcome::FailedLocal("Transfer timed out waiting for phone acknowledgement".to_string()),
                }
            }
        };

        match outcome {
            SendOutcome::Completed => {
                let transitioned = state.transition_phase(&transfer_id, TransferPhase::Completed, None, None).await;
                clear_current_if_matches(&state, &transfer_id).await;
                if transitioned {
                    let path_str = path.to_string_lossy().to_string();
                    let _ = app.emit("coudrop-file-sent", ReceivedFileInfo {
                        transfer_id: Some(transfer_id.clone()),
                        name: file_name,
                        path: path_str,
                        size: total_bytes,
                    });
                }
            }
            SendOutcome::CancelledLocal => {
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Cancelled, Some("cancelled_by_desktop".to_string()), None)
                    .await;
                clear_current_if_matches(&state, &transfer_id).await;
                if transitioned {
                    let cancel_msg = serde_json::json!({
                        "type": "dropCancel",
                        "transferId": transfer_id.clone(),
                        "reason": "cancelled_by_desktop",
                        "origin": "windows"
                    }).to_string();
                    let _ = link.hub.send_drop_async(&cancel_msg).await;
                    let _ = app.emit("coudrop-cancel", serde_json::json!({
                        "transferId": transfer_id,
                        "origin": "desktop",
                        "reason": "cancelled_by_desktop"
                    }));
                }
                return Ok(());
            }
            SendOutcome::CancelledRemote(_reason) => {
                clear_current_if_matches(&state, &transfer_id).await;
                return Ok(());
            }
            SendOutcome::RejectedByPeer(reason) => {
                clear_current_if_matches(&state, &transfer_id).await;
                return Err(format!("Transfer rejected by phone: {reason}"));
            }
            SendOutcome::FailedLocal(reason) => {
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None)
                    .await;
                clear_current_if_matches(&state, &transfer_id).await;
                if transitioned {
                    let reject_msg = serde_json::json!({
                        "type": "dropReject",
                        "transferId": transfer_id.clone(),
                        "reason": reason
                    }).to_string();
                    let _ = link.hub.send_drop_async(&reject_msg).await;
                    let _ = app.emit("coudrop-reject", serde_json::json!({
                        "transferId": transfer_id,
                        "reason": reason
                    }));
                }
                return Err(reason);
            }
        }
    }

    state.is_sending.store(false, Ordering::SeqCst);
    *state.current_transfer_id.lock().await = None;

    Ok(())
}

/// Cancels an ongoing send operation.
#[tauri::command]
pub async fn coudrop_cancel_send(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
) -> Result<(), String> {
    coudrop_cancel_transfer(app, link, state, None).await
}

/// Pauses an active transfer (either send or receive).
#[tauri::command]
pub async fn coudrop_pause_transfer(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let id = match transfer_id {
        Some(i) => i,
        None => state.current_transfer_id.lock().await.clone().unwrap_or_default(),
    };
    if id.is_empty() {
        return Ok(());
    }
    if !state.transition_phase(&id, TransferPhase::Paused, None, None).await {
        return Ok(());
    }
    state.is_paused.store(true, Ordering::SeqCst);
    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.pause_transfer(&id).await;
    }
    let pause_msg = serde_json::json!({
        "type": "dropPause",
        "transferId": id.clone(),
        "origin": "windows"
    }).to_string();
    let _ = link.hub.send_drop_async(&pause_msg).await;
    let _ = app.emit("coudrop-transfer-paused", serde_json::json!({ "transferId": id, "origin": "windows" }));
    Ok(())
}

/// Resumes a paused transfer (either send or receive).
#[tauri::command]
pub async fn coudrop_resume_transfer(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let id = match transfer_id {
        Some(i) => i,
        None => state.current_transfer_id.lock().await.clone().unwrap_or_default(),
    };
    if id.is_empty() {
        return Ok(());
    }
    if !state.transition_phase(&id, TransferPhase::Transferring, None, None).await {
        return Ok(());
    }
    state.is_paused.store(false, Ordering::SeqCst);
    state.pause_notify.notify_waiters();
    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.resume_transfer(&id).await;
    }
    let resume_msg = serde_json::json!({
        "type": "dropResume",
        "transferId": id.clone(),
        "origin": "windows"
    }).to_string();
    let _ = link.hub.send_drop_async(&resume_msg).await;
    let _ = app.emit("coudrop-transfer-resumed", serde_json::json!({ "transferId": id, "origin": "windows" }));
    Ok(())
}

/// Cancels an ongoing transfer (either send or receive). Idempotent for already-terminal transfers.
#[tauri::command]
pub async fn coudrop_cancel_transfer(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let resolved_id = match transfer_id {
        Some(i) if !i.is_empty() => i,
        _ => state.current_transfer_id.lock().await.clone().unwrap_or_default(),
    };

    if resolved_id.is_empty() {
        // Nothing active; do not re-emit duplicate cancel events or corrupt finished transfers
        let has_incoming = !state.incoming.lock().await.is_empty();
        if !has_incoming {
            return Ok(());
        }
        let mut incoming = state.incoming.lock().await;
        for (_, transfer) in incoming.drain() {
            drop(transfer.file);
            let _ = tokio::fs::remove_file(&transfer.temp_path).await;
        }
        return Ok(());
    }

    // Strict terminal-state immutability & duplicate-cancel idempotency
    if let Some(session) = state.get_session(&resolved_id).await {
        if session.phase.is_terminal() {
            return Ok(());
        }
    }
    let _ = state
        .transition_phase(&resolved_id, TransferPhase::Cancelled, Some("cancelled_by_user".to_string()), None)
        .await;

    state.is_sending.store(false, Ordering::SeqCst);
    state.is_cancelled.store(true, Ordering::SeqCst);
    state.is_paused.store(false, Ordering::SeqCst);
    state.pause_notify.notify_waiters();
    state.done_notify.notify_waiters();
    state.accept_notify.notify_waiters();

    // Clean up any incoming partial file in manager
    if let Some(transfer) = state.incoming.lock().await.remove(&resolved_id) {
        drop(transfer.file);
        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
    }

    // Clean up DataServer if V2 was used
    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.cancel_transfer(&resolved_id).await;
    }

    clear_current_if_matches(&state, &resolved_id).await;

    let cancel_msg = serde_json::json!({
        "type": "dropCancel",
        "transferId": resolved_id.clone(),
        "reason": "cancelled_by_user",
        "origin": "windows"
    }).to_string();
    let _ = link.hub.send_drop_async(&cancel_msg).await;

    let _ = app.emit("coudrop-cancel", serde_json::json!({
        "transferId": resolved_id,
        "origin": "windows",
        "reason": "cancelled_by_user"
    }));
    Ok(())
}

/// Returns the currently active transfer if there is one ongoing.
#[tauri::command]
pub async fn coudrop_get_active_transfer(
    state: State<'_, CoudropManager>,
) -> Result<Option<ActiveTransferInfo>, String> {
    let id_opt = state.current_transfer_id.lock().await.clone();
    if let Some(id) = id_opt {
        let is_paused = state.is_paused.load(Ordering::SeqCst);
        let direction = state.current_transfer_direction.lock().await.clone().unwrap_or_else(|| "send".to_string());

        if direction == "receive" {
            let incoming = state.incoming.lock().await;
            if let Some(t) = incoming.get(&id) {
                let progress = if t.size > 0 {
                    (t.bytes_received as f64 / t.size as f64).min(1.0)
                } else {
                    0.0
                };
                let rem = t.size.saturating_sub(t.bytes_received);
                let eta = if t.current_speed > 0 && rem > 0 {
                    Some(rem / t.current_speed)
                } else {
                    None
                };
                return Ok(Some(ActiveTransferInfo {
                    id: t.transfer_id.clone(),
                    direction: "receive".to_string(),
                    name: t.name.clone(),
                    total_bytes: t.size,
                    bytes_transferred: t.bytes_received,
                    progress,
                    speed_bytes_per_sec: t.current_speed,
                    time_remaining_seconds: eta,
                    is_paused,
                    status: if is_paused { "paused".to_string() } else { "transferring".to_string() },
                }));
            }
        } else {
            let name = state.current_transfer_name.lock().await.clone().unwrap_or_else(|| "file.bin".to_string());
            let total = *state.current_transfer_size.lock().await;
            return Ok(Some(ActiveTransferInfo {
                id,
                direction: "send".to_string(),
                name,
                total_bytes: total,
                bytes_transferred: 0,
                progress: 0.0,
                speed_bytes_per_sec: 0,
                time_remaining_seconds: None,
                is_paused,
                status: if is_paused { "paused".to_string() } else { "transferring".to_string() },
            }));
        }
    }
    Ok(None)
}

/// Returns history of transferred files in Vayli Drop downloads directory.
#[tauri::command]
pub async fn coudrop_get_history() -> Result<Vec<ReceivedFileInfo>, String> {
    let dir = coudrop_dir();
    let mut files = Vec::new();

    if let Ok(mut entries) = tokio::fs::read_dir(&dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if path.is_file() {
                let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
                if name.starts_with('.') || name.ends_with(".tmp") {
                    continue;
                }
                let size = entry.metadata().await.map(|m| m.len()).unwrap_or(0);
                files.push(ReceivedFileInfo {
                    transfer_id: None,
                    name,
                    path: path.to_string_lossy().to_string(),
                    size,
                });
            }
        }
    }

    Ok(files)
}

#[tauri::command]
pub async fn coudrop_open_folder() -> Result<(), String> {
    let dir = coudrop_dir();
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&dir).spawn();
    }
    Ok(())
}

#[tauri::command]
pub async fn coudrop_open_file(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("File does not exist: {path}"));
    }
    server::open_file(&p)
}

// Opens native system file picker dialog to pick one or more files to send
#[tauri::command]
pub async fn coudrop_pick_files(app: AppHandle) -> Result<Vec<String>, String> {
    let current = crate::settings::load().coudrop_download_dir;
    let start = if current.is_empty() { None } else { Some(current.as_str()) };
    let chosen = crate::platform::pick_files(&app, start, "Select files to send to phone");
    Ok(chosen.unwrap_or_default())
}

// Backward compatibility commands
#[tauri::command]
pub async fn coudrop_start_receive(
    link: State<'_, PhoneLink>,
) -> Result<VayliDropDevice, String> {
    coudrop_get_device(link).await
}

#[tauri::command]
pub async fn coudrop_cancel(
    app: AppHandle,
    state: State<'_, CoudropManager>,
    link: State<'_, PhoneLink>,
) -> Result<(), String> {
    coudrop_cancel_transfer(app, link, state, None).await
}

#[tauri::command]
pub async fn coudrop_status(
    link: State<'_, PhoneLink>,
) -> Result<VayliDropDevice, String> {
    coudrop_get_device(link).await
}

#[tauri::command]
pub async fn coudrop_stage_send_files(paths: Vec<String>) -> Result<Vec<String>, String> {
    Ok(paths)
}

/// Opens the system folder picker and returns the chosen path, or null if cancelled.
#[tauri::command]
pub async fn coudrop_pick_download_dir(app: AppHandle) -> Result<Option<String>, String> {
    let current = crate::settings::load().coudrop_download_dir;
    let start = if current.is_empty() { None } else { Some(current.as_str()) };
    let chosen = crate::platform::pick_folder(&app, start, "Choose Coudrop download folder");
    Ok(chosen)
}

/// Persists the user-chosen Coudrop download folder (empty string = use default).
#[tauri::command]
pub async fn coudrop_set_download_dir(path: String) -> Result<(), String> {
    let mut settings = crate::settings::load();
    settings.coudrop_download_dir = path.trim().to_string();
    crate::settings::save(&settings).map_err(|e| e.to_string())
}

/// Returns the currently configured Coudrop download folder path.
#[tauri::command]
pub async fn coudrop_get_download_dir() -> Result<String, String> {
    Ok(crate::settings::load().coudrop_download_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_session(id: &str, phase: TransferPhase) -> TransferSession {
        TransferSession {
            id: id.to_string(),
            direction: "send".to_string(),
            name: "video.mp4".to_string(),
            size: 1024,
            phase,
            sha256: None,
            error_reason: None,
        }
    }

    #[test]
    fn state_machine_enforces_terminal_immutability() {
        let mut sessions = HashMap::new();
        let mut order = VecDeque::new();
        register_session_in_map(&mut sessions, &mut order, mk_session("tx1", TransferPhase::Queued)).unwrap();

        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Initializing, None, None));
        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Connecting, None, None));
        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Transferring, None, None));
        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Paused, None, None));
        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Transferring, None, None));
        assert!(transition_session_in_map(&mut sessions, "tx1", TransferPhase::Verifying, None, None));
        assert!(transition_session_in_map(
            &mut sessions,
            "tx1",
            TransferPhase::Completed,
            None,
            Some("abc123".to_string())
        ));

        // Terminal Completed is strictly immutable
        assert!(!transition_session_in_map(&mut sessions, "tx1", TransferPhase::Cancelled, Some("late_cancel".into()), None));
        assert!(!transition_session_in_map(&mut sessions, "tx1", TransferPhase::Failed, Some("late_fail".into()), None));
        assert!(!transition_session_in_map(&mut sessions, "tx1", TransferPhase::Transferring, None, None));
        assert_eq!(sessions["tx1"].phase, TransferPhase::Completed);

        // Cancelled and Failed are likewise terminal and immutable
        register_session_in_map(&mut sessions, &mut order, mk_session("tx2", TransferPhase::Transferring)).unwrap();
        assert!(transition_session_in_map(&mut sessions, "tx2", TransferPhase::Cancelled, Some("user".into()), None));
        assert!(!transition_session_in_map(&mut sessions, "tx2", TransferPhase::Completed, None, Some("hash".into())));
        assert_eq!(sessions["tx2"].phase, TransferPhase::Cancelled);

        register_session_in_map(&mut sessions, &mut order, mk_session("tx3", TransferPhase::Transferring)).unwrap();
        assert!(transition_session_in_map(&mut sessions, "tx3", TransferPhase::Failed, Some("err".into()), None));
        assert!(!transition_session_in_map(&mut sessions, "tx3", TransferPhase::Completed, None, None));
        assert_eq!(sessions["tx3"].phase, TransferPhase::Failed);
    }

    #[test]
    fn duplicate_transfer_registration_is_rejected_idempotently() {
        let mut sessions = HashMap::new();
        let mut order = VecDeque::new();
        assert!(register_session_in_map(&mut sessions, &mut order, mk_session("dup_id", TransferPhase::Transferring)).is_ok());
        let dup_err = register_session_in_map(&mut sessions, &mut order, mk_session("dup_id", TransferPhase::Initializing)).unwrap_err();
        assert_eq!(dup_err.id, "dup_id");
        assert_eq!(dup_err.phase, TransferPhase::Transferring);
        assert_eq!(sessions.len(), 1);
    }

    #[test]
    fn session_eviction_preserves_non_terminal_entries() {
        let mut sessions = HashMap::new();
        let mut order = VecDeque::new();
        register_session_in_map(&mut sessions, &mut order, mk_session("active_old", TransferPhase::Transferring)).unwrap();
        for i in 0..270 {
            register_session_in_map(&mut sessions, &mut order, mk_session(&format!("done_{i}"), TransferPhase::Completed)).unwrap();
        }
        assert!(sessions.contains_key("active_old"), "active transfer must never be evicted");
        assert!(sessions.len() <= 210, "completed transfers must stay bounded");
    }
}
