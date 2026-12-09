// CouDrop zero-QR device-aware file transfer module (windows/src-tauri/src/coudrop/mod.rs)
// Directly uses the existing Coucou Desktop <-> Android authenticated connection.
// Upgraded to CouDrop Protocol V2: Direct high-performance binary streaming over pinned HTTPS/TLS.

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

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchFileEntry {
    pub transfer_id: String,
    pub batch_id: String,
    pub index: usize,
    pub total: usize,
    pub name: String,
    pub path: String,
    pub size: u64,
    pub mime_type: String,
    pub status: String,
    pub bytes_transferred: u64,
    pub error: Option<String>,
    pub sha256: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchSummaryPayload {
    pub batch_id: String,
    pub direction: String,
    pub total_files: usize,
    pub queued_files: usize,
    pub transferring_files: usize,
    pub completed_files: usize,
    pub failed_files: usize,
    pub cancelled_files: usize,
    pub total_bytes: u64,
    pub transferred_bytes: u64,
    pub status: String,
    pub files: Vec<BatchFileEntry>,
}

#[derive(Clone, Debug)]
pub struct PendingSendItem {
    pub batch_id: String,
    pub transfer_id: String,
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub mime_type: String,
}

#[derive(Clone)]
pub struct TransferControl {
    pub is_paused: Arc<AtomicBool>,
    pub is_cancelled: Arc<AtomicBool>,
    pub pause_notify: Arc<Notify>,
}

impl Default for TransferControl {
    fn default() -> Self {
        Self {
            is_paused: Arc::new(AtomicBool::new(false)),
            is_cancelled: Arc::new(AtomicBool::new(false)),
            pause_notify: Arc::new(Notify::new()),
        }
    }
}

pub trait DropTransport: Send + Sync {
    fn is_connected(&self) -> bool;
    fn send_drop_async<'a>(
        &'a self,
        line: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>>;
}

pub trait DropEventSink: Send + Sync {
    fn emit_json(&self, event: &str, payload: serde_json::Value);
}

impl DropTransport for PhoneLink {
    fn is_connected(&self) -> bool {
        self.hub.connected_device().is_some()
    }

    fn send_drop_async<'a>(
        &'a self,
        line: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
        Box::pin(async move { self.hub.send_drop_async(line).await })
    }
}

impl DropEventSink for AppHandle {
    fn emit_json(&self, event: &str, payload: serde_json::Value) {
        let _ = self.emit(event, payload);
    }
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
    pub next_chunk_index: u64,
    pub out_of_order: bool,
    pub is_paused: bool,
    pub start_time: std::time::Instant,
    pub window_start: std::time::Instant,
    pub window_bytes: u64,
    pub current_speed: u64,
}

pub struct CoudropManager {
    pub send_lock: Arc<Mutex<()>>,
    pub is_sending: Arc<AtomicBool>,
    pub batch_cancelled: Arc<AtomicBool>,
    pub is_paused: Arc<AtomicBool>,
    pub is_cancelled: Arc<AtomicBool>,
    pub pause_notify: Arc<Notify>,
    pub current_transfer_id: Mutex<Option<String>>,
    pub current_transfer_name: Mutex<Option<String>>,
    pub current_transfer_size: Mutex<u64>,
    pub current_transfer_direction: Mutex<Option<String>>,
    pub sessions: Mutex<HashMap<String, TransferSession>>,
    pub session_order: Mutex<VecDeque<String>>,
    pub transfer_controls: Mutex<HashMap<String, TransferControl>>,
    pub pending_sends: Mutex<VecDeque<PendingSendItem>>,
    pub active_batch: Mutex<Option<BatchSummaryPayload>>,
    pub recent_batches: Mutex<HashMap<String, BatchSummaryPayload>>,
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
            batch_cancelled: Arc::new(AtomicBool::new(false)),
            is_paused: Arc::new(AtomicBool::new(false)),
            is_cancelled: Arc::new(AtomicBool::new(false)),
            pause_notify: Arc::new(Notify::new()),
            current_transfer_id: Mutex::new(None),
            current_transfer_name: Mutex::new(None),
            current_transfer_size: Mutex::new(0),
            current_transfer_direction: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            session_order: Mutex::new(VecDeque::new()),
            transfer_controls: Mutex::new(HashMap::new()),
            pending_sends: Mutex::new(VecDeque::new()),
            active_batch: Mutex::new(None),
            recent_batches: Mutex::new(HashMap::new()),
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

    pub async fn get_or_create_control(&self, id: &str) -> TransferControl {
        let mut controls = self.transfer_controls.lock().await;
        if controls.len() > 256 {
            let sessions = self.sessions.lock().await;
            controls.retain(|k, _| {
                sessions.get(k).map(|s| !s.phase.is_terminal()).unwrap_or(false)
            });
        }
        controls.entry(id.to_string()).or_default().clone()
    }

    pub async fn is_transfer_cancelled(&self, id: &str) -> bool {
        if self.batch_cancelled.load(Ordering::SeqCst) {
            if let Some(s) = self.get_session(id).await {
                if s.direction == "send" {
                    return true;
                }
            }
        }
        self.transfer_controls
            .lock()
            .await
            .get(id)
            .map(|c| c.is_cancelled.load(Ordering::SeqCst))
            .unwrap_or(false)
    }

    pub async fn cancel_transfer_control(&self, id: &str) {
        let ctrl = self.get_or_create_control(id).await;
        ctrl.is_cancelled.store(true, Ordering::SeqCst);
        ctrl.is_paused.store(false, Ordering::SeqCst);
        ctrl.pause_notify.notify_waiters();
    }

    pub async fn set_transfer_paused(&self, id: &str, paused: bool) {
        let ctrl = self.get_or_create_control(id).await;
        ctrl.is_paused.store(paused, Ordering::SeqCst);
        if !paused {
            ctrl.pause_notify.notify_waiters();
        }
    }
}

fn recompute_batch_counts(batch: &mut BatchSummaryPayload) {
    let mut queued = 0usize;
    let mut transferring = 0usize;
    let mut completed = 0usize;
    let mut failed = 0usize;
    let mut cancelled = 0usize;
    let mut total_bytes = 0u64;
    let mut transferred_bytes = 0u64;

    for (idx, f) in batch.files.iter_mut().enumerate() {
        f.index = idx + 1;
        f.total = 0; // filled cleanly below
        total_bytes = total_bytes.saturating_add(f.size);
        match f.status.as_str() {
            "queued" => queued += 1,
            "transferring" | "initializing" | "connecting" | "paused" | "resuming" | "verifying" => {
                transferring += 1;
                transferred_bytes = transferred_bytes.saturating_add(f.bytes_transferred.min(f.size));
            }
            "completed" => {
                completed += 1;
                f.bytes_transferred = f.size;
                transferred_bytes = transferred_bytes.saturating_add(f.size);
            }
            "failed" => {
                failed += 1;
                transferred_bytes = transferred_bytes.saturating_add(f.bytes_transferred.min(f.size));
            }
            "cancelled" => {
                cancelled += 1;
                transferred_bytes = transferred_bytes.saturating_add(f.bytes_transferred.min(f.size));
            }
            _ => queued += 1,
        }
    }
    let total_files = batch.files.len();
    for f in &mut batch.files {
        f.total = total_files;
    }

    batch.total_files = total_files;
    batch.queued_files = queued;
    batch.transferring_files = transferring;
    batch.completed_files = completed;
    batch.failed_files = failed;
    batch.cancelled_files = cancelled;
    batch.total_bytes = total_bytes;
    batch.transferred_bytes = transferred_bytes;
    batch.status = if queued > 0 || transferring > 0 {
        "active".to_string()
    } else if failed > 0 && completed > 0 {
        "partial_failure".to_string()
    } else if failed > 0 {
        "failed".to_string()
    } else if cancelled > 0 && completed == 0 && failed == 0 {
        "cancelled".to_string()
    } else if cancelled > 0 {
        "partial_failure".to_string()
    } else {
        "completed".to_string()
    };
}

async fn clear_current_if_matches(manager: &CoudropManager, transfer_id: &str) {
    let mut cur = manager.current_transfer_id.lock().await;
    if cur.as_deref() == Some(transfer_id) {
        *cur = None;
        *manager.current_transfer_name.lock().await = None;
        *manager.current_transfer_size.lock().await = 0;
        *manager.current_transfer_direction.lock().await = None;
        manager.is_paused.store(false, Ordering::SeqCst);
    }
}

static FINALIZE_LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();

fn finalize_lock() -> &'static Mutex<()> {
    FINALIZE_LOCK.get_or_init(|| Mutex::new(()))
}

async fn finalize_temp_to_dir(
    temp_path: &Path,
    name: &str,
    dest_dir: &Path,
) -> Result<PathBuf, &'static str> {
    if tokio::fs::create_dir_all(dest_dir).await.is_err() {
        return Err("io_error_dir");
    }
    let _guard = finalize_lock().lock().await;
    let target_path = unique_path(dest_dir, name);

    for attempt in 0..10 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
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

/// Redacts IPv4 endpoints and local paths while normalizing CouDrop failure reasons for UI/wire safety.
pub fn sanitize_error_reason(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.is_empty() {
        return "connection_interrupted".to_string();
    }
    if lower.contains("unconfirmed")
        || lower.contains("waiting for acknowledgement")
        || lower.contains("waiting for phone acknowledgement")
        || lower.contains("waiting for phone completion")
        || lower.contains("completion confirmation")
    {
        return "unconfirmed_delivery".to_string();
    }
    if lower.contains("peer_offline")
        || lower.contains("no paired phone")
        || lower.contains("phone disconnected before transfer")
        || lower.contains("offline")
    {
        return "peer_offline".to_string();
    }
    if lower.contains("checksum_mismatch") {
        return "checksum_mismatch".to_string();
    }
    if lower.contains("insufficient_storage") || lower.contains("no space") || lower.contains("enospc") {
        return "insufficient_storage".to_string();
    }
    if lower.contains("permission") || lower.contains("access is denied") || lower.contains("eacces") {
        return "permission_denied".to_string();
    }
    if lower.contains("certificate") || lower.contains("tls") || lower.contains("pin") || lower.contains("ssl") {
        return "certificate_validation_failed".to_string();
    }
    if lower.contains("file not found") || lower.contains("no valid files") || lower.contains("invalid_file") {
        return "invalid_file".to_string();
    }
    if lower.contains("timeout") || lower.contains("timed out") {
        return "connection_timeout".to_string();
    }
    if lower.contains("network_error")
        || lower.contains("connection_interrupted")
        || lower.contains("failed to connect")
        || lower.contains("connection refused")
        || lower.contains("connection reset")
        || lower.contains("incomplete_stream")
        || lower.contains("disconnected")
        || lower.contains("socket")
        || lower.contains("state: 2")
        || lower.contains("chunk send failed")
        || lower.contains("deliver transfer offer")
    {
        return "connection_interrupted".to_string();
    }
    if lower.contains("io_error") || lower.contains("save_error") || lower.contains("write_error") || lower.contains("read error") {
        return "io_error".to_string();
    }
    if lower.contains("rejected") || lower.contains("declined") {
        return "rejected_by_peer".to_string();
    }
    "transfer_failed".to_string()
}

/// Validates transfer identifiers before constructing local temp paths or HTTP routes.
pub fn is_valid_transfer_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !id.contains("..")
}

/// Revokes all active CouDrop transfers, pending queues, temp files, and DataServer tokens (on unpair/stop).
pub async fn revoke_all_on_unpair(app: &AppHandle) {
    let Some(manager) = app.try_state::<CoudropManager>() else { return };
    manager.is_cancelled.store(true, Ordering::SeqCst);
    manager.batch_cancelled.store(true, Ordering::SeqCst);
    manager.pending_sends.lock().await.clear();
    let srv = manager.data_server.lock().await.clone();
    if let Some(s) = srv {
        s.revoke_all().await;
    }
    let incoming_keys: Vec<String> = manager.incoming.lock().await.keys().cloned().collect();
    for k in incoming_keys {
        if let Some(t) = manager.incoming.lock().await.remove(&k) {
            let _ = tokio::fs::remove_file(&t.temp_path).await;
        }
    }
}

/// Called when the final paired phone connection closes so active/stalled incoming transfers terminate boundedly.
pub fn on_phone_disconnected(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(manager) = app_handle.try_state::<CoudropManager>() else {
            return;
        };
        let Some(link) = app_handle.try_state::<PhoneLink>() else {
            return;
        };
        // Immediately wake any waiting outgoing send/accept futures so W->A reacts promptly.
        manager.accept_notify.notify_waiters();
        manager.done_notify.notify_waiters();
        let data_server = manager.data_server.lock().await.clone();
        handle_phone_disconnected_with(
            &manager,
            link.inner(),
            &app_handle,
            data_server,
            Duration::from_secs(3),
        )
        .await;
    });
}

/// Bounded disconnect watchdog for incoming (Android -> Windows) V1 and V2 transfers.
pub async fn handle_phone_disconnected_with(
    manager: &CoudropManager,
    transport: &dyn DropTransport,
    sink: &dyn DropEventSink,
    data_server: Option<Arc<server::DataServer>>,
    grace: Duration,
) {
    manager.accept_notify.notify_waiters();
    manager.done_notify.notify_waiters();
    if transport.is_connected() {
        return;
    }

    let initial_v2 = match data_server {
        Some(ref srv) => srv.list_active_uploads().await,
        None => Vec::new(),
    };
    let initial_v1_count = manager.incoming.lock().await.len();
    if initial_v2.is_empty() && initial_v1_count == 0 {
        return;
    }

    let initial_activity: HashMap<String, (u64, u64)> = initial_v2
        .into_iter()
        .map(|(id, committed, activity, _paused, _has_hash)| (id, (committed, activity)))
        .collect();

    if !grace.is_zero() {
        tokio::time::sleep(grace).await;
    }

    if transport.is_connected() {
        return;
    }

    // Abort non-terminal, non-paused V1 incoming transfers and delete partial temp files
    let v1_keys: Vec<String> = manager.incoming.lock().await.keys().cloned().collect();
    for tid in v1_keys {
        if let Some(session) = manager.get_session(&tid).await {
            if session.phase.is_terminal() || session.phase == TransferPhase::Paused {
                continue;
            }
        }
        let is_v1_paused = manager.incoming.lock().await.get(&tid).map(|t| t.is_paused).unwrap_or(false);
        if is_v1_paused {
            continue;
        }
        if let Some(t) = manager.incoming.lock().await.remove(&tid) {
            drop(t.file);
            let _ = tokio::fs::remove_file(&t.temp_path).await;
            let reason = if t.size > 0 && t.bytes_received >= t.size {
                "unconfirmed_delivery"
            } else {
                "connection_interrupted"
            };
            let transitioned = manager
                .transition_phase(&tid, TransferPhase::Failed, Some(reason.to_string()), None)
                .await;
            clear_current_if_matches(manager, &tid).await;
            if transitioned {
                sink.emit_json(
                    "coudrop-reject",
                    serde_json::json!({
                        "transferId": tid,
                        "reason": reason
                    }),
                );
            }
        }
    }

    // Abort stalled V2 incoming uploads and clean temp files
    if let Some(ref srv) = data_server {
        let current_v2 = srv.list_active_uploads().await;
        for (tid, committed, activity, paused, has_hash) in current_v2 {
            if paused {
                continue;
            }
            if let Some(session) = manager.get_session(&tid).await {
                if session.phase.is_terminal() || session.phase == TransferPhase::Paused {
                    continue;
                }
            }
            let progressed = initial_activity
                .get(&tid)
                .map(|&(prev_c, prev_a)| committed > prev_c || activity > prev_a)
                .unwrap_or(false);
            if progressed {
                continue;
            }
            let reason = if has_hash {
                "unconfirmed_delivery"
            } else {
                "connection_interrupted"
            };
            srv.abort_failed_upload(&tid, reason).await;
            let transitioned = manager
                .transition_phase(&tid, TransferPhase::Failed, Some(reason.to_string()), None)
                .await;
            clear_current_if_matches(manager, &tid).await;
            if transitioned {
                sink.emit_json(
                    "coudrop-reject",
                    serde_json::json!({
                        "transferId": tid,
                        "reason": reason
                    }),
                );
            }
        }
    }
}

/// Evaluates whether an incoming V2 upload should be aborted for prolonged unpaused stall or dropped socket.
/// Returns `true` when supervision should continue, `false` when the upload settled or was cleaned up.
pub async fn check_stalled_upload_once_with(
    manager: &CoudropManager,
    transport: &dyn DropTransport,
    sink: &dyn DropEventSink,
    data_server: &server::DataServer,
    transfer_id: &str,
    last_seen_activity: &mut Option<(u64, u64)>,
    stall_since: &mut Option<std::time::Instant>,
    offline_grace: Duration,
    stall_timeout: Duration,
) -> bool {
    if let Some(session) = manager.get_session(transfer_id).await {
        if session.phase.is_terminal() {
            return false;
        }
    }
    let Some(upload) = data_server.get_upload(transfer_id).await else {
        return false;
    };
    if upload.is_cancelled.load(Ordering::SeqCst) || upload.completed_sha256.lock().await.is_some() {
        return false;
    }
    if upload.is_paused.load(Ordering::SeqCst) {
        *stall_since = None;
        return true;
    }

    let committed = upload.bytes_committed.load(Ordering::SeqCst);
    let activity = upload.last_activity_ms.load(Ordering::SeqCst);
    let progressed = last_seen_activity
        .map(|(prev_c, prev_a)| committed > prev_c || activity > prev_a)
        .unwrap_or(false);
    *last_seen_activity = Some((committed, activity));

    let in_flight = upload.upload_in_flight.try_lock().is_err();
    if progressed || (transport.is_connected() && in_flight) {
        *stall_since = None;
        return true;
    }

    let since = stall_since.get_or_insert_with(std::time::Instant::now);
    let limit = if !transport.is_connected() {
        offline_grace
    } else {
        stall_timeout
    };
    if since.elapsed() < limit {
        return true;
    }

    data_server.abort_failed_upload(transfer_id, "connection_interrupted").await;
    let transitioned = manager
        .transition_phase(transfer_id, TransferPhase::Failed, Some("connection_interrupted".to_string()), None)
        .await;
    clear_current_if_matches(manager, transfer_id).await;
    if transitioned {
        sink.emit_json(
            "coudrop-reject",
            serde_json::json!({
                "transferId": transfer_id,
                "reason": "connection_interrupted"
            }),
        );
    }
    false
}

fn spawn_upload_stall_watchdog(app: &AppHandle, data_server: Arc<server::DataServer>, transfer_id: String) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_seen = None;
        let mut stall_since = None;
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let Some(manager) = app_handle.try_state::<CoudropManager>() else {
                return;
            };
            let Some(link) = app_handle.try_state::<PhoneLink>() else {
                return;
            };
            let keep_watching = check_stalled_upload_once_with(
                &manager,
                link.inner(),
                &app_handle,
                &data_server,
                &transfer_id,
                &mut last_seen,
                &mut stall_since,
                Duration::from_secs(3),
                Duration::from_secs(12),
            )
            .await;
            if !keep_watching {
                return;
            }
        }
    });
}

/// Retrieves the existing dedicated DataServer or initializes a new instance on DEFAULT_DATA_PORT.
pub async fn get_or_init_data_server(app: &AppHandle, manager: &CoudropManager) -> Result<Arc<server::DataServer>, String> {
    let mut lock = manager.data_server.lock().await;
    if let Some(ref srv) = *lock {
        return Ok(srv.clone());
    }
    let tls_acceptor = app
        .try_state::<PhoneLink>()
        .and_then(|l| l.tls_acceptor())
        .ok_or_else(|| "TLS identity unavailable for Coudrop data server".to_string())?;
    let srv = server::DataServer::start(Some(app.clone()), server::DEFAULT_DATA_PORT, Some(tls_acceptor)).await?;
    *lock = Some(srv.clone());
    Ok(srv)
}

async fn update_batch_entry<F>(
    manager: &CoudropManager,
    sink: &dyn DropEventSink,
    transfer_id: &str,
    mut update_fn: F,
) where
    F: FnMut(&mut BatchFileEntry),
{
    let snapshot = {
        let mut active = manager.active_batch.lock().await;
        if let Some(ref mut batch) = *active {
            let mut found = false;
            for entry in &mut batch.files {
                if entry.transfer_id == transfer_id {
                    update_fn(entry);
                    found = true;
                    break;
                }
            }
            if found {
                recompute_batch_counts(batch);
                Some(batch.clone())
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(summary) = snapshot {
        if let Ok(val) = serde_json::to_value(&summary) {
            sink.emit_json("coudrop-batch-updated", val);
        }
    }
}

/// Dispatches an incoming drop protocol message received over the TLS link.
pub async fn handle_drop_message(app: &AppHandle, msg: &serde_json::Value) {
    let manager = app.state::<CoudropManager>();
    let link = match app.try_state::<PhoneLink>() {
        Some(l) => l,
        None => return,
    };
    let msg_type = msg["type"].as_str().unwrap_or("");
    let data_server_res = if matches!(
        msg_type,
        "dropOffer" | "dropPause" | "dropResume" | "dropDone" | "dropReject" | "dropCancel"
    ) {
        Some(get_or_init_data_server(app, &manager).await)
    } else {
        None
    };
    let spawn_watchdog = msg_type == "dropOffer" && msg["protocolVersion"].as_u64().unwrap_or(1) >= 2;
    let watchdog_tid = if spawn_watchdog {
        msg["transferId"].as_str().filter(|s| is_valid_transfer_id(s)).map(str::to_string)
    } else {
        None
    };
    let watchdog_srv = data_server_res.as_ref().and_then(|r| r.as_ref().ok()).cloned();

    process_drop_message_with(
        &manager,
        link.inner(),
        app,
        data_server_res,
        &coudrop_dir(),
        msg,
    )
    .await;

    if let (Some(tid), Some(srv)) = (watchdog_tid, watchdog_srv) {
        if srv.get_upload(&tid).await.is_some() {
            spawn_upload_stall_watchdog(app, srv, tid);
        }
    }
}

pub async fn process_drop_message_with(
    manager: &CoudropManager,
    transport: &dyn DropTransport,
    sink: &dyn DropEventSink,
    data_server_res: Option<Result<Arc<server::DataServer>, String>>,
    dest_dir: &Path,
    msg: &serde_json::Value,
) {
    let msg_type = msg["type"].as_str().unwrap_or("");

    match msg_type {
        "dropOffer" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            if transfer_id.is_empty() {
                return;
            }
            if !is_valid_transfer_id(&transfer_id) {
                let reject_msg = serde_json::json!({
                    "type": "dropReject",
                    "transferId": transfer_id,
                    "reason": "invalid_transfer_id"
                })
                .to_string();
                let _ = transport.send_drop_async(&reject_msg).await;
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
                        let _ = transport.send_drop_async(&done_ack).await;
                    }
                    TransferPhase::Cancelled => {
                        let cancel_ack = serde_json::json!({
                            "type": "dropCancel",
                            "transferId": transfer_id,
                            "reason": existing.error_reason.unwrap_or_else(|| "cancelled_by_user".to_string()),
                            "origin": "windows"
                        }).to_string();
                        let _ = transport.send_drop_async(&cancel_ack).await;
                    }
                    TransferPhase::Failed => {
                        let reject_ack = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": existing.error_reason.unwrap_or_else(|| "failed".to_string())
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_ack).await;
                    }
                    _ => {
                        if protocol_version >= 2 {
                            if let Some(Ok(ref data_server)) = data_server_res {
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
                                    let _ = transport.send_drop_async(&accept_msg).await;
                                }
                            }
                        } else {
                            let accept_msg = serde_json::json!({
                                "type": "dropAccept",
                                "transferId": transfer_id,
                            }).to_string();
                            let _ = transport.send_drop_async(&accept_msg).await;
                        }
                    }
                }
                return;
            }

            let _ = tokio::fs::create_dir_all(dest_dir).await;
            let temp_path = dest_dir.join(format!(".coudrop_{}.tmp", &transfer_id));
            let _ctrl = manager.get_or_create_control(&transfer_id).await;

            // Only track legacy singleton pointer when idle so concurrent/batched transfers never stomp each other
            {
                let mut cur = manager.current_transfer_id.lock().await;
                if cur.is_none() {
                    *cur = Some(transfer_id.clone());
                    *manager.current_transfer_name.lock().await = Some(sanitized_name.clone());
                    *manager.current_transfer_size.lock().await = size;
                    *manager.current_transfer_direction.lock().await = Some("receive".to_string());
                    manager.is_paused.store(false, Ordering::SeqCst);
                }
            }

            if protocol_version >= 2 {
                let data_server = match data_server_res {
                    Some(Ok(s)) => s,
                    Some(Err(e)) => {
                        let reason = format!("server_init_error: {}", e);
                        let _ = manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                        clear_current_if_matches(manager, &transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": reason
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        return;
                    }
                    None => {
                        let reason = "server_init_error: missing data server".to_string();
                        let _ = manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                        clear_current_if_matches(manager, &transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": reason
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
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

                let accept_msg = serde_json::json!({
                    "type": "dropAccept",
                    "transferId": transfer_id.clone(),
                    "protocolVersion": 2,
                    "dataPort": data_server.port(),
                    "token": token,
                    "offset": 0
                }).to_string();
                let _ = transport.send_drop_async(&accept_msg).await;

                sink.emit_json("coudrop-transfer-started", serde_json::json!({
                    "transferId": transfer_id.clone(),
                    "name": sanitized_name.clone(),
                    "totalBytes": size,
                    "direction": "receive",
                    "batchId": msg.get("batchId").and_then(|v| v.as_str()),
                    "batchIndex": msg.get("batchIndex").and_then(|v| v.as_u64()),
                    "batchTotal": msg.get("batchTotal").and_then(|v| v.as_u64()),
                }));

                if let Ok(v) = serde_json::to_value(TransferProgress {
                    transfer_id: Some(transfer_id.clone()),
                    name: sanitized_name,
                    bytes_read: 0,
                    total_bytes: size,
                    progress: 0.0,
                    speed_bytes_per_sec: Some(0),
                    time_remaining_seconds: None,
                    direction: Some("receive".to_string()),
                    is_paused: Some(false),
                }) {
                    sink.emit_json("coudrop-progress", v);
                }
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
                        next_chunk_index: 0,
                        out_of_order: false,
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
                    let _ = transport.send_drop_async(&accept_msg).await;

                    sink.emit_json("coudrop-transfer-started", serde_json::json!({
                        "transferId": transfer_id.clone(),
                        "name": sanitized_name.clone(),
                        "totalBytes": size,
                        "direction": "receive",
                        "batchId": msg.get("batchId").and_then(|v| v.as_str()),
                        "batchIndex": msg.get("batchIndex").and_then(|v| v.as_u64()),
                        "batchTotal": msg.get("batchTotal").and_then(|v| v.as_u64()),
                    }));

                    if let Ok(v) = serde_json::to_value(TransferProgress {
                        transfer_id: Some(transfer_id.clone()),
                        name: sanitized_name,
                        bytes_read: 0,
                        total_bytes: size,
                        progress: 0.0,
                        speed_bytes_per_sec: Some(0),
                        time_remaining_seconds: None,
                        direction: Some("receive".to_string()),
                        is_paused: Some(false),
                    }) {
                        sink.emit_json("coudrop-progress", v);
                    }
                }
                Err(e) => {
                    let reason = format!("io_error: {}", e);
                    let _ = manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                    clear_current_if_matches(manager, &transfer_id).await;
                    let reject_msg = serde_json::json!({
                        "type": "dropReject",
                        "transferId": transfer_id,
                        "reason": reason
                    }).to_string();
                    let _ = transport.send_drop_async(&reject_msg).await;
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
            if manager.is_transfer_cancelled(transfer_id).await {
                return;
            }

            let data_b64 = msg["data"].as_str().unwrap_or("");
            let chunk_index_opt = msg.get("index").and_then(|v| v.as_u64());

            let mut incoming = manager.incoming.lock().await;
            if let Some(transfer) = incoming.get_mut(transfer_id) {
                if let Some(idx) = chunk_index_opt {
                    if idx < transfer.next_chunk_index {
                        return; // duplicate chunk
                    }
                    if idx > transfer.next_chunk_index {
                        transfer.out_of_order = true;
                        return;
                    }
                }
                if let Ok(bytes) = base64_decode(data_b64) {
                    use tokio::io::AsyncWriteExt;
                    if transfer.file.write_all(&bytes).await.is_ok() {
                        transfer.digest_ctx.update(&bytes);
                        let is_first = transfer.next_chunk_index == 0;
                        transfer.bytes_received += bytes.len() as u64;
                        transfer.next_chunk_index += 1;

                        let progress = if transfer.size > 0 {
                            (transfer.bytes_received as f64 / transfer.size as f64).min(0.99)
                        } else {
                            0.99
                        };

                        let now = std::time::Instant::now();
                        let elapsed = (now - transfer.window_start).as_secs_f64();
                        if is_first || elapsed >= 0.25 {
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

                            if let Ok(v) = serde_json::to_value(TransferProgress {
                                transfer_id: Some(transfer.transfer_id.clone()),
                                name: transfer.name.clone(),
                                bytes_read: transfer.bytes_received,
                                total_bytes: transfer.size,
                                progress,
                                speed_bytes_per_sec: Some(transfer.current_speed),
                                time_remaining_seconds: eta,
                                direction: Some("receive".to_string()),
                                is_paused: Some(transfer.is_paused),
                            }) {
                                sink.emit_json("coudrop-progress", v);
                            }
                        }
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
            manager.set_transfer_paused(&transfer_id, true).await;
            if manager.current_transfer_id.lock().await.as_deref() == Some(&transfer_id) {
                manager.is_paused.store(true, Ordering::SeqCst);
            }
            if let Some(Ok(ref data_server)) = data_server_res {
                data_server.pause_transfer(&transfer_id).await;
            }
            sink.emit_json("coudrop-transfer-paused", serde_json::json!({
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
            manager.set_transfer_paused(&transfer_id, false).await;
            if manager.current_transfer_id.lock().await.as_deref() == Some(&transfer_id) {
                manager.is_paused.store(false, Ordering::SeqCst);
                manager.pause_notify.notify_waiters();
            }
            if let Some(Ok(ref data_server)) = data_server_res {
                data_server.resume_transfer(&transfer_id).await;
            }
            sink.emit_json("coudrop-transfer-resumed", serde_json::json!({
                "transferId": transfer_id,
                "origin": origin
            }));
        }
        "dropDone" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            let reported_sha256 = msg["sha256"].as_str().unwrap_or("");

            if let Some(session) = manager.get_session(transfer_id).await {
                if session.direction == "send" {
                    if !session.phase.is_terminal() {
                        manager.done_outcomes.lock().await.insert(transfer_id.to_string(), reported_sha256.to_string());
                        manager.done_notify.notify_waiters();
                    }
                    return;
                }
                if session.phase == TransferPhase::Completed {
                    let done_ack = serde_json::json!({
                        "type": "dropDone",
                        "transferId": transfer_id,
                        "sha256": session.sha256.unwrap_or_default()
                    }).to_string();
                    let _ = transport.send_drop_async(&done_ack).await;
                    return;
                }
                if session.phase.is_terminal() || session.phase == TransferPhase::Verifying {
                    return;
                }
            }

            let _ = manager.transition_phase(transfer_id, TransferPhase::Verifying, None, None).await;

            // 2. Finalize incoming V2 transfer if present
            let mut finalized_v2 = false;
            if let Some(Ok(ref data_server)) = data_server_res {
                if let Some(upload) = data_server.get_upload(transfer_id).await {
                    finalized_v2 = true;
                    data_server.wait_for_upload_writer(&upload, Duration::from_secs(10)).await;
                    let _ = data_server.remove_upload(transfer_id).await;

                    let writer_err = upload.writer_error.lock().await.clone();
                    if let Some(err_msg) = writer_err {
                        let _ = tokio::fs::remove_file(&upload.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(err_msg.clone()), None).await;
                        clear_current_if_matches(manager, transfer_id).await;
                        data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, 0, None, Some(err_msg.clone())).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": err_msg
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        sink.emit_json("coudrop-reject", serde_json::json!({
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
                    let incomplete = upload.size > 0 && disk_len != upload.size;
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
                        let _ = tokio::fs::remove_file(&upload.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(fail_reason.to_string()), None).await;
                        clear_current_if_matches(manager, transfer_id).await;
                        data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, disk_len, None, Some(fail_reason.to_string())).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": fail_reason
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        sink.emit_json("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": fail_reason
                        }));
                        return;
                    }

                    match finalize_temp_to_dir(&upload.temp_path, &upload.name, dest_dir).await {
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
                            clear_current_if_matches(manager, transfer_id).await;

                            let done_ack = serde_json::json!({
                                "type": "dropDone",
                                "transferId": transfer_id,
                                "sha256": computed_hash
                            }).to_string();
                            let _ = transport.send_drop_async(&done_ack).await;

                            if transitioned {
                                let final_name = target_path
                                    .file_name()
                                    .map(|f| f.to_string_lossy().to_string())
                                    .unwrap_or(upload.name);

                                if let Ok(v) = serde_json::to_value(ReceivedFileInfo {
                                    transfer_id: Some(transfer_id.to_string()),
                                    name: final_name,
                                    path: target_path.to_string_lossy().to_string(),
                                    size: file_size,
                                }) {
                                    sink.emit_json("coudrop-file-received", v);
                                }
                            }
                        }
                        Err(reason) => {
                            let _ = tokio::fs::remove_file(&upload.temp_path).await;
                            let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(reason.to_string()), None).await;
                            clear_current_if_matches(manager, transfer_id).await;
                            data_server.record_final_status(transfer_id, upload.token, "failed", upload.size, disk_len, None, Some(reason.to_string())).await;
                            let reject_msg = serde_json::json!({
                                "type": "dropReject",
                                "transferId": transfer_id,
                                "reason": reason
                            }).to_string();
                            let _ = transport.send_drop_async(&reject_msg).await;
                            sink.emit_json("coudrop-reject", serde_json::json!({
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

                    if transfer.out_of_order {
                        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some("out_of_order_chunks".to_string()), None).await;
                        clear_current_if_matches(manager, transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": "out_of_order_chunks"
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        sink.emit_json("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": "out_of_order_chunks"
                        }));
                        return;
                    }

                    if transfer.size > 0 && transfer.bytes_received != transfer.size {
                        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some("incomplete_stream".to_string()), None).await;
                        clear_current_if_matches(manager, transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": "incomplete_stream"
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        sink.emit_json("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": "incomplete_stream"
                        }));
                        return;
                    }

                    if !expected.is_empty() && !computed_hash.eq_ignore_ascii_case(expected) {
                        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                        let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some("checksum_mismatch".to_string()), None).await;
                        clear_current_if_matches(manager, transfer_id).await;
                        let reject_msg = serde_json::json!({
                            "type": "dropReject",
                            "transferId": transfer_id,
                            "reason": "checksum_mismatch"
                        }).to_string();
                        let _ = transport.send_drop_async(&reject_msg).await;
                        sink.emit_json("coudrop-reject", serde_json::json!({
                            "transferId": transfer_id,
                            "reason": "checksum_mismatch"
                        }));
                        return;
                    }

                    match finalize_temp_to_dir(&transfer.temp_path, &transfer.name, dest_dir).await {
                        Ok(target_path) => {
                            let transitioned = manager.transition_phase(
                                transfer_id,
                                TransferPhase::Completed,
                                None,
                                Some(computed_hash.clone()),
                            ).await;
                            clear_current_if_matches(manager, transfer_id).await;
                            let done_ack = serde_json::json!({
                                "type": "dropDone",
                                "transferId": transfer_id,
                                "sha256": computed_hash
                            }).to_string();
                            let _ = transport.send_drop_async(&done_ack).await;

                            if transitioned {
                                let final_name = target_path
                                    .file_name()
                                    .map(|f| f.to_string_lossy().to_string())
                                    .unwrap_or(transfer.name);

                                if let Ok(v) = serde_json::to_value(ReceivedFileInfo {
                                    transfer_id: Some(transfer_id.to_string()),
                                    name: final_name,
                                    path: target_path.to_string_lossy().to_string(),
                                    size: transfer.bytes_received,
                                }) {
                                    sink.emit_json("coudrop-file-received", v);
                                }
                            }
                        }
                        Err(reason) => {
                            let _ = tokio::fs::remove_file(&transfer.temp_path).await;
                            let _ = manager.transition_phase(transfer_id, TransferPhase::Failed, Some(reason.to_string()), None).await;
                            clear_current_if_matches(manager, transfer_id).await;
                            let reject_msg = serde_json::json!({
                                "type": "dropReject",
                                "transferId": transfer_id,
                                "reason": reason
                            }).to_string();
                            let _ = transport.send_drop_async(&reject_msg).await;
                            sink.emit_json("coudrop-reject", serde_json::json!({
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
            sink.emit_json("coudrop-accept", msg.clone());
        }
        "dropReject" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let reason = msg["reason"].as_str().unwrap_or("rejected").to_string();
            if !manager.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await {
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
            if let Some(Ok(ref data_server)) = data_server_res {
                data_server.cancel_transfer(&transfer_id).await;
            }
            clear_current_if_matches(manager, &transfer_id).await;
            update_batch_entry(manager, sink, &transfer_id, |entry| {
                entry.status = "failed".to_string();
                entry.error = Some(reason.clone());
            }).await;
            sink.emit_json("coudrop-reject", serde_json::json!({
                "transferId": transfer_id,
                "reason": reason
            }));
        }
        "dropProgress" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("");
            if manager.get_session(transfer_id).await.map(|s| s.phase.is_terminal()).unwrap_or(false) {
                return;
            }
            sink.emit_json("coudrop-peer-progress", msg.clone());
        }
        "dropCancel" => {
            let transfer_id = msg["transferId"].as_str().unwrap_or("").to_string();
            let reason = msg["reason"].as_str().unwrap_or("cancelled_by_user").to_string();
            let origin = msg["origin"].as_str().unwrap_or("phone").to_string();
            if manager.get_session(&transfer_id).await.map(|s| s.phase.is_terminal()).unwrap_or(false) {
                return;
            }
            let _ = manager.transition_phase(&transfer_id, TransferPhase::Cancelled, Some(reason.clone()), None).await;
            manager.cancel_transfer_control(&transfer_id).await;
            manager.reject_outcomes.lock().await.insert(transfer_id.clone(), (true, reason.clone()));
            manager.accept_notify.notify_waiters();
            manager.done_notify.notify_waiters();
            if let Some(transfer) = manager.incoming.lock().await.remove(&transfer_id) {
                drop(transfer.file);
                let _ = tokio::fs::remove_file(&transfer.temp_path).await;
            }
            if let Some(Ok(ref data_server)) = data_server_res {
                data_server.cancel_transfer(&transfer_id).await;
            }
            clear_current_if_matches(manager, &transfer_id).await;
            update_batch_entry(manager, sink, &transfer_id, |entry| {
                entry.status = "cancelled".to_string();
                entry.error = Some(reason.clone());
            }).await;
            sink.emit_json("coudrop-cancel", serde_json::json!({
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

#[derive(Clone, Debug)]
pub struct BatchRunOptions {
    pub accept_timeout: Duration,
    pub v2_done_timeout: Duration,
    pub v1_done_timeout: Duration,
    pub post_transfer_ack_timeout: Duration,
    pub disconnect_grace: Duration,
    pub stall_timeout: Duration,
    pub disconnect_poll_interval: Duration,
}

impl Default for BatchRunOptions {
    fn default() -> Self {
        Self {
            accept_timeout: Duration::from_secs(12),
            v2_done_timeout: Duration::from_secs(3600),
            v1_done_timeout: Duration::from_secs(20),
            post_transfer_ack_timeout: Duration::from_secs(20),
            disconnect_grace: Duration::from_secs(3),
            stall_timeout: Duration::from_secs(12),
            disconnect_poll_interval: Duration::from_secs(1),
        }
    }
}

fn resolve_send_paths(paths: Vec<String>) -> (Vec<PathBuf>, Vec<String>) {
    let mut resolved_paths: Vec<PathBuf> = Vec::new();
    let mut missing_paths: Vec<String> = Vec::new();
    for p_str in paths {
        let cleaned = p_str.trim().trim_matches('"');
        if cleaned.is_empty() {
            continue;
        }
        let path = if cleaned.starts_with("file:///") {
            PathBuf::from(&cleaned[8..])
        } else if cleaned.starts_with("file://") {
            PathBuf::from(&cleaned[7..])
        } else {
            PathBuf::from(cleaned)
        };

        if !path.exists() {
            crate::log::line(format!("coudrop_send_files: path does not exist: {:?}", path));
            missing_paths.push(cleaned.to_string());
            continue;
        }

        if path.is_file() {
            resolved_paths.push(path);
        } else if path.is_dir() {
            collect_dir_files(&path, &mut resolved_paths);
        }
    }
    (resolved_paths, missing_paths)
}

async fn mark_remaining_pending_terminal(
    state: &CoudropManager,
    sink: &dyn DropEventSink,
    cancelled: bool,
    reason: &str,
) {
    let drained: Vec<PendingSendItem> = {
        let mut q = state.pending_sends.lock().await;
        q.drain(..).collect()
    };
    if drained.is_empty() {
        return;
    }

    let phase = if cancelled { TransferPhase::Cancelled } else { TransferPhase::Failed };
    let status_str = if cancelled { "cancelled" } else { "failed" };

    for item in &drained {
        let _ = state.transition_phase(&item.transfer_id, phase, Some(reason.to_string()), None).await;
        if cancelled {
            sink.emit_json("coudrop-cancel", serde_json::json!({
                "transferId": item.transfer_id,
                "origin": "desktop",
                "reason": reason
            }));
        } else {
            sink.emit_json("coudrop-reject", serde_json::json!({
                "transferId": item.transfer_id,
                "reason": reason
            }));
        }
    }

    let snapshot = {
        let mut active = state.active_batch.lock().await;
        if let Some(ref mut batch) = *active {
            for item in &drained {
                if let Some(entry) = batch.files.iter_mut().find(|f| f.transfer_id == item.transfer_id) {
                    if entry.status == "queued" {
                        entry.status = status_str.to_string();
                        entry.error = Some(reason.to_string());
                    }
                }
            }
            recompute_batch_counts(batch);
            Some(batch.clone())
        } else {
            None
        }
    };
    if let Some(summary) = snapshot {
        if let Ok(v) = serde_json::to_value(&summary) {
            sink.emit_json("coudrop-batch-updated", v);
        }
    }
}

async fn pop_next_pending_send(state: &CoudropManager) -> Option<(PendingSendItem, usize, usize)> {
    let mut q = state.pending_sends.lock().await;
    let item = q.pop_front()?;
    drop(q);
    let active = state.active_batch.lock().await;
    let (idx, total) = if let Some(ref batch) = *active {
        let i = batch
            .files
            .iter()
            .position(|f| f.transfer_id == item.transfer_id)
            .map(|p| p + 1)
            .unwrap_or(1);
        (i, batch.files.len().max(1))
    } else {
        (1, 1)
    };
    Some((item, idx, total))
}

async fn update_batch_progress(manager: &CoudropManager, transfer_id: &str, bytes_transferred: u64) {
    let mut active = manager.active_batch.lock().await;
    if let Some(ref mut batch) = *active {
        if let Some(entry) = batch.files.iter_mut().find(|f| f.transfer_id == transfer_id) {
            entry.bytes_transferred = bytes_transferred.min(entry.size);
        }
        recompute_batch_counts(batch);
    }
}

/// Core multi-file send orchestrator used by both Tauri commands and loopback integration tests.
pub async fn execute_send_batch_with(
    state: &CoudropManager,
    transport: &dyn DropTransport,
    sink: &dyn DropEventSink,
    data_server: Arc<server::DataServer>,
    paths: Vec<String>,
    opts: BatchRunOptions,
) -> Result<BatchSummaryPayload, String> {
    if !transport.is_connected() {
        return Err("peer_offline".to_string());
    }

    let (resolved_paths, missing_paths) = resolve_send_paths(paths);
    if resolved_paths.is_empty() {
        return Err("invalid_file".to_string());
    }

    // Attempt to start a fresh batch runner; if one is already running and not cancelling, append cleanly to its queue.
    let send_guard = match state.send_lock.try_lock() {
        Ok(g) => g,
        Err(_) => {
            if !state.batch_cancelled.load(Ordering::SeqCst) {
                let mut batch_guard = state.active_batch.lock().await;
                if let Some(ref mut batch) = *batch_guard {
                    let batch_id = batch.batch_id.clone();
                    let mut new_items = Vec::new();
                    for path in resolved_paths {
                        let file_name = path
                            .file_name()
                            .map(|f| f.to_string_lossy().to_string())
                            .unwrap_or_else(|| "file.bin".to_string());
                        let total_bytes = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
                        let mime_type = detect_mime_type(&path).to_string();
                        let transfer_id = generate_token();
                        let _ = state
                            .register_session(TransferSession {
                                id: transfer_id.clone(),
                                direction: "send".to_string(),
                                name: file_name.clone(),
                                size: total_bytes,
                                phase: TransferPhase::Queued,
                                sha256: None,
                                error_reason: None,
                            })
                            .await;
                        let _ = state.get_or_create_control(&transfer_id).await;
                        batch.files.push(BatchFileEntry {
                            transfer_id: transfer_id.clone(),
                            batch_id: batch_id.clone(),
                            index: batch.files.len() + 1,
                            total: 0,
                            name: file_name.clone(),
                            path: path.to_string_lossy().to_string(),
                            size: total_bytes,
                            mime_type: mime_type.clone(),
                            status: "queued".to_string(),
                            bytes_transferred: 0,
                            error: None,
                            sha256: None,
                        });
                        new_items.push(PendingSendItem {
                            batch_id: batch_id.clone(),
                            transfer_id,
                            name: file_name,
                            path,
                            size: total_bytes,
                            mime_type,
                        });
                    }
                    for missing in missing_paths {
                        let bad_id = generate_token();
                        let bad_name = Path::new(&missing)
                            .file_name()
                            .map(|f| f.to_string_lossy().to_string())
                            .unwrap_or_else(|| missing.clone());
                        let _ = state
                            .register_session(TransferSession {
                                id: bad_id.clone(),
                                direction: "send".to_string(),
                                name: bad_name.clone(),
                                size: 0,
                                phase: TransferPhase::Failed,
                                sha256: None,
                                error_reason: Some("File not found".to_string()),
                            })
                            .await;
                        batch.files.push(BatchFileEntry {
                            transfer_id: bad_id,
                            batch_id: batch_id.clone(),
                            index: batch.files.len() + 1,
                            total: 0,
                            name: bad_name,
                            path: missing,
                            size: 0,
                            mime_type: "application/octet-stream".to_string(),
                            status: "failed".to_string(),
                            bytes_transferred: 0,
                            error: Some("File not found".to_string()),
                            sha256: None,
                        });
                    }
                    {
                        let mut q = state.pending_sends.lock().await;
                        for it in new_items {
                            q.push_back(it);
                        }
                    }
                    recompute_batch_counts(batch);
                    let snap = batch.clone();
                    drop(batch_guard);
                    if let Ok(v) = serde_json::to_value(&snap) {
                        sink.emit_json("coudrop-batch-updated", v);
                    }
                    return Ok(snap);
                }
            }
            state.send_lock.lock().await
        }
    };

    state.is_sending.store(true, Ordering::SeqCst);
    state.batch_cancelled.store(false, Ordering::SeqCst);
    state.is_cancelled.store(false, Ordering::SeqCst);
    state.is_paused.store(false, Ordering::SeqCst);
    state.pending_sends.lock().await.clear();

    let batch_id = generate_token();
    let mut initial_entries: Vec<BatchFileEntry> = Vec::with_capacity(resolved_paths.len() + missing_paths.len());
    {
        let mut q = state.pending_sends.lock().await;
        for path in resolved_paths {
            let file_name = path
                .file_name()
                .map(|f| f.to_string_lossy().to_string())
                .unwrap_or_else(|| "file.bin".to_string());
            let total_bytes = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
            let mime_type = detect_mime_type(&path).to_string();
            let transfer_id = generate_token();

            let _ = state
                .register_session(TransferSession {
                    id: transfer_id.clone(),
                    direction: "send".to_string(),
                    name: file_name.clone(),
                    size: total_bytes,
                    phase: TransferPhase::Queued,
                    sha256: None,
                    error_reason: None,
                })
                .await;
            let _ = state.get_or_create_control(&transfer_id).await;

            initial_entries.push(BatchFileEntry {
                transfer_id: transfer_id.clone(),
                batch_id: batch_id.clone(),
                index: initial_entries.len() + 1,
                total: 0,
                name: file_name.clone(),
                path: path.to_string_lossy().to_string(),
                size: total_bytes,
                mime_type: mime_type.clone(),
                status: "queued".to_string(),
                bytes_transferred: 0,
                error: None,
                sha256: None,
            });
            q.push_back(PendingSendItem {
                batch_id: batch_id.clone(),
                transfer_id,
                name: file_name,
                path,
                size: total_bytes,
                mime_type,
            });
        }
    }

    let mut last_failure_reason: Option<String> = None;
    for missing in missing_paths {
        let bad_id = generate_token();
        let bad_name = Path::new(&missing)
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_else(|| missing.clone());
        let msg = "File not found".to_string();
        last_failure_reason = Some(msg.clone());
        let _ = state
            .register_session(TransferSession {
                id: bad_id.clone(),
                direction: "send".to_string(),
                name: bad_name.clone(),
                size: 0,
                phase: TransferPhase::Failed,
                sha256: None,
                error_reason: Some(msg.clone()),
            })
            .await;
        initial_entries.push(BatchFileEntry {
            transfer_id: bad_id.clone(),
            batch_id: batch_id.clone(),
            index: initial_entries.len() + 1,
            total: 0,
            name: bad_name,
            path: missing,
            size: 0,
            mime_type: "application/octet-stream".to_string(),
            status: "failed".to_string(),
            bytes_transferred: 0,
            error: Some(msg.clone()),
            sha256: None,
        });
        sink.emit_json("coudrop-reject", serde_json::json!({
            "transferId": bad_id,
            "reason": msg
        }));
    }

    let mut batch_summary = BatchSummaryPayload {
        batch_id: batch_id.clone(),
        direction: "send".to_string(),
        total_files: 0,
        queued_files: 0,
        transferring_files: 0,
        completed_files: 0,
        failed_files: 0,
        cancelled_files: 0,
        total_bytes: 0,
        transferred_bytes: 0,
        status: "active".to_string(),
        files: initial_entries,
    };
    recompute_batch_counts(&mut batch_summary);
    *state.active_batch.lock().await = Some(batch_summary.clone());
    if let Ok(v) = serde_json::to_value(&batch_summary) {
        sink.emit_json("coudrop-batch-started", v);
    }

    loop {
        if state.batch_cancelled.load(Ordering::SeqCst) {
            mark_remaining_pending_terminal(state, sink, true, "cancelled_by_desktop").await;
            break;
        }

        let Some((item, batch_index, batch_total)) = pop_next_pending_send(state).await else {
            // Double-check queue & active_batch atomically so concurrent appends cannot slip in between
            let _active = state.active_batch.lock().await;
            if state.pending_sends.lock().await.is_empty() {
                break;
            }
            drop(_active);
            continue;
        };

        let transfer_id = item.transfer_id.clone();
        let file_name = item.name.clone();
        let path = item.path.clone();
        let total_bytes = item.size;
        let mime_type = item.mime_type.clone();
        let ctrl = state.get_or_create_control(&transfer_id).await;

        // Check per-file cancellation before initiating
        if ctrl.is_cancelled.load(Ordering::SeqCst) {
            let _ = state
                .transition_phase(&transfer_id, TransferPhase::Cancelled, Some("cancelled_by_user".to_string()), None)
                .await;
            update_batch_entry(state, sink, &transfer_id, |e| {
                e.status = "cancelled".to_string();
                e.error = Some("cancelled_by_user".to_string());
            })
            .await;
            continue;
        }

        if !transport.is_connected() {
            let reason = "Phone disconnected before transfer".to_string();
            last_failure_reason = Some(reason.clone());
            let _ = state
                .transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None)
                .await;
            update_batch_entry(state, sink, &transfer_id, |e| {
                e.status = "failed".to_string();
                e.error = Some(reason.clone());
            })
            .await;
            sink.emit_json("coudrop-reject", serde_json::json!({
                "transferId": transfer_id,
                "reason": reason
            }));
            mark_remaining_pending_terminal(state, sink, false, &reason).await;
            break;
        }

        let token = generate_token();
        let _ = state.transition_phase(&transfer_id, TransferPhase::Initializing, None, None).await;
        *state.current_transfer_id.lock().await = Some(transfer_id.clone());
        *state.current_transfer_name.lock().await = Some(file_name.clone());
        *state.current_transfer_size.lock().await = total_bytes;
        *state.current_transfer_direction.lock().await = Some("send".to_string());
        state.is_paused.store(false, Ordering::SeqCst);

        update_batch_entry(state, sink, &transfer_id, |e| {
            e.status = "transferring".to_string();
        })
        .await;

        let completed_hash_handle = data_server
            .register_download(
                transfer_id.clone(),
                file_name.clone(),
                path.clone(),
                token.clone(),
                total_bytes,
            )
            .await;

        let offer_msg = serde_json::json!({
            "type": "dropOffer",
            "transferId": transfer_id.clone(),
            "batchId": item.batch_id.clone(),
            "batchIndex": batch_index,
            "batchTotal": batch_total,
            "name": file_name.clone(),
            "size": total_bytes,
            "sha256": "",
            "mimeType": mime_type,
            "protocolVersion": 2,
            "dataPort": data_server.port(),
            "token": token
        })
        .to_string();

        if let Err(e) = transport.send_drop_async(&offer_msg).await {
            let reason = format!("Failed to deliver transfer offer to phone: {}", e);
            last_failure_reason = Some(reason.clone());
            let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
            data_server.remove_download(&transfer_id).await;
            clear_current_if_matches(state, &transfer_id).await;
            update_batch_entry(state, sink, &transfer_id, |e| {
                e.status = "failed".to_string();
                e.error = Some(reason.clone());
            })
            .await;
            sink.emit_json("coudrop-reject", serde_json::json!({
                "transferId": transfer_id,
                "reason": reason
            }));
            if !transport.is_connected() {
                mark_remaining_pending_terminal(state, sink, false, "Phone disconnected").await;
                break;
            }
            continue;
        }

        let _ = state.transition_phase(&transfer_id, TransferPhase::Connecting, None, None).await;
        sink.emit_json("coudrop-transfer-started", serde_json::json!({
            "transferId": transfer_id.clone(),
            "batchId": item.batch_id.clone(),
            "batchIndex": batch_index,
            "batchTotal": batch_total,
            "name": file_name.clone(),
            "totalBytes": total_bytes,
            "direction": "send"
        }));

        // Wait for dropAccept or rejection/cancel keyed strictly to this transfer_id
        enum AcceptWait {
            Accepted(u64),
            Rejected(String),
            Cancelled,
            Disconnected(String),
        }
        let accept_fut = async {
            let mut disconnected_since: Option<tokio::time::Instant> = None;
            loop {
                if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
                    return AcceptWait::Cancelled;
                }
                if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                    return if is_cancel { AcceptWait::Cancelled } else { AcceptWait::Rejected(reason) };
                }
                if let Some((accepted, proto_ver)) = state.accept_outcomes.lock().await.remove(&transfer_id) {
                    return if accepted {
                        AcceptWait::Accepted(proto_ver)
                    } else {
                        AcceptWait::Rejected("rejected".to_string())
                    };
                }
                if !transport.is_connected() {
                    let started_v2 = data_server.has_download_started(&transfer_id).await;
                    if !started_v2 {
                        let setup_grace = opts.disconnect_grace.min(Duration::from_secs(4));
                        let since = *disconnected_since.get_or_insert_with(tokio::time::Instant::now);
                        if since.elapsed() >= setup_grace {
                            return AcceptWait::Disconnected("connection_interrupted".to_string());
                        }
                    }
                } else {
                    disconnected_since = None;
                }
                let _ = tokio::time::timeout(opts.disconnect_poll_interval, state.accept_notify.notified()).await;
            }
        };

        let (accepted, peer_proto_ver) = match tokio::time::timeout(opts.accept_timeout, accept_fut).await {
            Ok(AcceptWait::Accepted(ver)) => (true, ver),
            Ok(AcceptWait::Cancelled) => {
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Cancelled, Some("cancelled_by_user".to_string()), None)
                    .await;
                data_server.remove_download(&transfer_id).await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "cancelled".to_string();
                    e.error = Some("cancelled_by_desktop".to_string());
                })
                .await;
                if transitioned {
                    let cancel_msg = serde_json::json!({
                        "type": "dropCancel",
                        "transferId": transfer_id.clone(),
                        "reason": "cancelled_by_desktop",
                        "origin": "windows"
                    })
                    .to_string();
                    let _ = transport.send_drop_async(&cancel_msg).await;
                    sink.emit_json("coudrop-cancel", serde_json::json!({
                        "transferId": transfer_id,
                        "origin": "desktop",
                        "reason": "cancelled_by_desktop"
                    }));
                }
                if state.batch_cancelled.load(Ordering::SeqCst) {
                    mark_remaining_pending_terminal(state, sink, true, "cancelled_by_desktop").await;
                    break;
                }
                continue;
            }
            Ok(AcceptWait::Rejected(reason)) => {
                crate::log::line(format!("coudrop: peer rejected {} during setup: {}", file_name, reason));
                let clean = sanitize_error_reason(&reason);
                last_failure_reason = Some(clean.clone());
                let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(clean.clone()), None).await;
                data_server.remove_download(&transfer_id).await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "failed".to_string();
                    e.error = Some(clean.clone());
                })
                .await;
                sink.emit_json("coudrop-reject", serde_json::json!({
                    "transferId": transfer_id,
                    "reason": clean
                }));
                continue;
            }
            Ok(AcceptWait::Disconnected(reason)) => {
                let clean = sanitize_error_reason(&reason);
                last_failure_reason = Some(clean.clone());
                let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(clean.clone()), None).await;
                data_server.remove_download(&transfer_id).await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "failed".to_string();
                    e.error = Some(clean.clone());
                })
                .await;
                sink.emit_json("coudrop-reject", serde_json::json!({
                    "transferId": transfer_id,
                    "reason": clean
                }));
                mark_remaining_pending_terminal(state, sink, false, &clean).await;
                break;
            }
            Err(_) => {
                if data_server.has_download_started(&transfer_id).await {
                    (true, 2)
                } else if !transport.is_connected() {
                    let clean = "connection_interrupted".to_string();
                    last_failure_reason = Some(clean.clone());
                    let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(clean.clone()), None).await;
                    data_server.remove_download(&transfer_id).await;
                    clear_current_if_matches(state, &transfer_id).await;
                    update_batch_entry(state, sink, &transfer_id, |e| {
                        e.status = "failed".to_string();
                        e.error = Some(clean.clone());
                    })
                    .await;
                    sink.emit_json("coudrop-reject", serde_json::json!({
                        "transferId": transfer_id,
                        "reason": clean
                    }));
                    mark_remaining_pending_terminal(state, sink, false, &clean).await;
                    break;
                } else {
                    (true, 1)
                }
            }
        };

        let _ = state.transition_phase(&transfer_id, TransferPhase::Transferring, None, None).await;

        enum SendOutcome {
            Completed(String),
            CancelledLocal,
            CancelledRemote(String),
            RejectedByPeer(String),
            FailedLocal(String),
        }

        let outcome: SendOutcome = if accepted && peer_proto_ver >= 2 {
            let done_fut = async {
                let mut disconnected_since: Option<tokio::time::Instant> = None;
                let mut stall_since: Option<tokio::time::Instant> = None;
                let mut aborted_since: Option<tokio::time::Instant> = None;
                let mut last_activity_seen: Option<u64> = None;
                let mut ack_wait_started: Option<tokio::time::Instant> = None;
                loop {
                    if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
                        return SendOutcome::CancelledLocal;
                    }
                    if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                        return if is_cancel {
                            SendOutcome::CancelledRemote(reason)
                        } else {
                            SendOutcome::RejectedByPeer(reason)
                        };
                    }
                    if let Some(hash) = state.done_outcomes.lock().await.remove(&transfer_id) {
                        return SendOutcome::Completed(hash);
                    }

                    if let Some((bytes_sent, _tot, _spd, _paused)) = data_server.get_download_progress(&transfer_id).await {
                        update_batch_progress(state, &transfer_id, bytes_sent).await;
                    }

                    let body_done = data_server.is_download_body_complete(&transfer_id).await;
                    let paused_now = ctrl.is_paused.load(Ordering::SeqCst)
                        || state.is_paused.load(Ordering::SeqCst)
                        || data_server.is_download_paused(&transfer_id).await;
                    let dl_aborted = data_server.download_aborted_reason(&transfer_id).await;
                    let cur_activity = data_server.download_last_activity_ms(&transfer_id).await.unwrap_or(0);
                    let activity_progressed = last_activity_seen.map(|prev| cur_activity > prev).unwrap_or(false);
                    last_activity_seen = Some(cur_activity);

                    if body_done {
                        stall_since = None;
                        aborted_since = None;
                        let ack_since = *ack_wait_started.get_or_insert_with(|| {
                            let _ = state.transition_phase(&transfer_id, TransferPhase::Verifying, None, None);
                            sink.emit_json(
                                "coudrop-transfer-verifying",
                                serde_json::json!({
                                    "transferId": transfer_id,
                                    "direction": "send"
                                }),
                            );
                            tokio::time::Instant::now()
                        });
                        if ack_since.elapsed() >= opts.post_transfer_ack_timeout {
                            crate::log::line(format!("coudrop: timed out awaiting phone dropDone ack for {}", transfer_id));
                            return SendOutcome::FailedLocal("unconfirmed_delivery".to_string());
                        }
                    } else if paused_now {
                        stall_since = None;
                        aborted_since = None;
                    } else {
                        if activity_progressed {
                            stall_since = None;
                            if dl_aborted.is_none() {
                                aborted_since = None;
                            }
                        } else {
                            let s_since = *stall_since.get_or_insert_with(tokio::time::Instant::now);
                            if s_since.elapsed() >= opts.stall_timeout {
                                crate::log::line(format!("coudrop: unpaused transfer stalled for {}ms on {}", opts.stall_timeout.as_millis(), transfer_id));
                                return SendOutcome::FailedLocal(dl_aborted.unwrap_or_else(|| "connection_timeout".to_string()));
                            }
                        }

                        if let Some(ref reason) = dl_aborted {
                            let a_since = *aborted_since.get_or_insert_with(tokio::time::Instant::now);
                            let abort_grace = if !transport.is_connected() {
                                opts.disconnect_grace.min(Duration::from_secs(2))
                            } else {
                                opts.disconnect_grace.min(opts.stall_timeout)
                            };
                            if a_since.elapsed() >= abort_grace {
                                crate::log::line(format!("coudrop: data stream aborted on {}: {}", transfer_id, reason));
                                return SendOutcome::FailedLocal(reason.clone());
                            }
                        } else {
                            aborted_since = None;
                        }
                    }

                    if !transport.is_connected() {
                        if paused_now && !body_done {
                            disconnected_since = None;
                        } else if activity_progressed && !body_done {
                            disconnected_since = None;
                        } else {
                            let since = *disconnected_since.get_or_insert_with(tokio::time::Instant::now);
                            let effective_grace = if body_done {
                                opts.disconnect_grace.min(Duration::from_secs(4))
                            } else if dl_aborted.is_some() || !data_server.has_download_started(&transfer_id).await {
                                opts.disconnect_grace.min(Duration::from_secs(2))
                            } else {
                                opts.disconnect_grace
                            };
                            if since.elapsed() >= effective_grace {
                                let code = if body_done { "unconfirmed_delivery" } else { "connection_interrupted" };
                                crate::log::line(format!("coudrop: phone disconnected during V2 transfer {} (body_done={})", transfer_id, body_done));
                                return SendOutcome::FailedLocal(code.to_string());
                            }
                        }
                    } else {
                        disconnected_since = None;
                    }

                    let _ = tokio::time::timeout(opts.disconnect_poll_interval, state.done_notify.notified()).await;
                }
            };

            let res = match tokio::time::timeout(opts.v2_done_timeout, done_fut).await {
                Ok(out) => out,
                Err(_) => SendOutcome::FailedLocal("unconfirmed_delivery".to_string()),
            };
            match &res {
                SendOutcome::CancelledLocal | SendOutcome::CancelledRemote(_) => {
                    data_server.cancel_transfer(&transfer_id).await;
                }
                SendOutcome::FailedLocal(r) => {
                    data_server.abort_failed_download(&transfer_id, r).await;
                }
                SendOutcome::RejectedByPeer(r) => {
                    data_server.abort_failed_download(&transfer_id, r).await;
                }
                SendOutcome::Completed(_) => {
                    data_server.remove_download(&transfer_id).await;
                }
            }
            res
        } else {
            data_server.remove_download(&transfer_id).await;

            const CHUNK_SIZE: usize = 32 * 1024;
            let total_chunks = if total_bytes == 0 {
                1
            } else {
                ((total_bytes + CHUNK_SIZE as u64 - 1) / CHUNK_SIZE as u64) as usize
            };

            let mut file_opt = match tokio::fs::File::open(&path).await {
                Ok(f) => Some(f),
                Err(e) => {
                    let reason = format!("Failed to read file {}: {}", file_name, e);
                    last_failure_reason = Some(reason.clone());
                    let _ = state.transition_phase(&transfer_id, TransferPhase::Failed, Some(reason.clone()), None).await;
                    clear_current_if_matches(state, &transfer_id).await;
                    update_batch_entry(state, sink, &transfer_id, |ent| {
                        ent.status = "failed".to_string();
                        ent.error = Some(reason.clone());
                    })
                    .await;
                    sink.emit_json("coudrop-reject", serde_json::json!({
                        "transferId": transfer_id,
                        "reason": reason
                    }));
                    None
                }
            };

            if let Some(ref mut file) = file_opt {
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
                    if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
                        v1_abort = Some(SendOutcome::CancelledLocal);
                        break;
                    }

                    while ctrl.is_paused.load(Ordering::SeqCst) || state.is_paused.load(Ordering::SeqCst) {
                        if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
                            break;
                        }
                        tokio::select! {
                            _ = ctrl.pause_notify.notified() => {},
                            _ = state.pause_notify.notified() => {},
                        }
                    }

                    if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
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
                    })
                    .to_string();

                    if let Err(e) = transport.send_drop_async(&chunk_msg).await {
                        v1_abort = Some(SendOutcome::FailedLocal(format!("Chunk send failed: {}", e)));
                        break;
                    }

                    bytes_sent += n as u64;
                    update_batch_progress(state, &transfer_id, bytes_sent).await;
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
                    let is_paused = ctrl.is_paused.load(Ordering::SeqCst) || state.is_paused.load(Ordering::SeqCst);

                    if let Ok(v) = serde_json::to_value(TransferProgress {
                        transfer_id: Some(transfer_id.clone()),
                        name: file_name.clone(),
                        bytes_read: bytes_sent,
                        total_bytes,
                        progress,
                        speed_bytes_per_sec: Some(current_speed),
                        time_remaining_seconds: eta,
                        direction: Some("send".to_string()),
                        is_paused: Some(is_paused),
                    }) {
                        sink.emit_json("coudrop-progress", v);
                    }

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
                    })
                    .to_string();
                    let _ = transport.send_drop_async(&done_msg).await;

                    let done_fut = async {
                        loop {
                            if ctrl.is_cancelled.load(Ordering::SeqCst) || state.batch_cancelled.load(Ordering::SeqCst) {
                                return SendOutcome::CancelledLocal;
                            }
                            if let Some((is_cancel, reason)) = state.reject_outcomes.lock().await.remove(&transfer_id) {
                                return if is_cancel {
                                    SendOutcome::CancelledRemote(reason)
                                } else {
                                    SendOutcome::RejectedByPeer(reason)
                                };
                            }
                            if let Some(hash) = state.done_outcomes.lock().await.remove(&transfer_id) {
                                let verified_hash = if hash.is_empty() { computed_hash.clone() } else { hash };
                                return SendOutcome::Completed(verified_hash);
                            }
                            let _ = tokio::time::timeout(opts.disconnect_poll_interval, state.done_notify.notified()).await;
                            if !transport.is_connected() {
                                crate::log::line(format!("coudrop: phone disconnected waiting for V1 ack on {}", transfer_id));
                                return SendOutcome::FailedLocal("unconfirmed_delivery".to_string());
                            }
                        }
                    };
                    match tokio::time::timeout(opts.v1_done_timeout, done_fut).await {
                        Ok(out) => out,
                        Err(_) => {
                            crate::log::line(format!("coudrop: timed out waiting for V1 ack on {}", transfer_id));
                            SendOutcome::FailedLocal("unconfirmed_delivery".to_string())
                        }
                    }
                }
            } else {
                continue;
            }
        };

        match outcome {
            SendOutcome::Completed(peer_sha) => {
                let server_sha = completed_hash_handle.lock().await.clone();
                let final_sha = if !peer_sha.is_empty() {
                    Some(peer_sha)
                } else {
                    server_sha
                };
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Completed, None, final_sha.clone())
                    .await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "completed".to_string();
                    e.bytes_transferred = total_bytes;
                    e.sha256 = final_sha.clone();
                })
                .await;
                if transitioned {
                    let path_str = path.to_string_lossy().to_string();
                    sink.emit_json("coudrop-file-sent", serde_json::json!({
                        "transferId": transfer_id.clone(),
                        "batchId": item.batch_id.clone(),
                        "name": file_name,
                        "path": path_str,
                        "size": total_bytes,
                        "sha256": final_sha,
                    }));
                }
            }
            SendOutcome::CancelledLocal => {
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Cancelled, Some("cancelled_by_desktop".to_string()), None)
                    .await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "cancelled".to_string();
                    e.error = Some("cancelled_by_desktop".to_string());
                })
                .await;
                if transitioned {
                    let cancel_msg = serde_json::json!({
                        "type": "dropCancel",
                        "transferId": transfer_id.clone(),
                        "reason": "cancelled_by_desktop",
                        "origin": "windows"
                    })
                    .to_string();
                    let _ = transport.send_drop_async(&cancel_msg).await;
                    sink.emit_json("coudrop-cancel", serde_json::json!({
                        "transferId": transfer_id,
                        "origin": "desktop",
                        "reason": "cancelled_by_desktop"
                    }));
                }
                if state.batch_cancelled.load(Ordering::SeqCst) {
                    mark_remaining_pending_terminal(state, sink, true, "cancelled_by_desktop").await;
                    break;
                }
            }
            SendOutcome::CancelledRemote(reason) => {
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "cancelled".to_string();
                    e.error = Some(reason.clone());
                })
                .await;
            }
            SendOutcome::RejectedByPeer(reason) => {
                crate::log::line(format!("coudrop: phone rejected {}: {}", file_name, reason));
                let clean = sanitize_error_reason(&reason);
                last_failure_reason = Some(clean.clone());
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "failed".to_string();
                    e.error = Some(clean.clone());
                })
                .await;
            }
            SendOutcome::FailedLocal(reason) => {
                crate::log::line(format!("coudrop: local failure on {}: {}", file_name, reason));
                let clean = sanitize_error_reason(&reason);
                last_failure_reason = Some(clean.clone());
                let transitioned = state
                    .transition_phase(&transfer_id, TransferPhase::Failed, Some(clean.clone()), None)
                    .await;
                clear_current_if_matches(state, &transfer_id).await;
                update_batch_entry(state, sink, &transfer_id, |e| {
                    e.status = "failed".to_string();
                    e.error = Some(clean.clone());
                })
                .await;
                if transitioned {
                    let reject_msg = serde_json::json!({
                        "type": "dropReject",
                        "transferId": transfer_id.clone(),
                        "reason": clean
                    })
                    .to_string();
                    let _ = transport.send_drop_async(&reject_msg).await;
                    sink.emit_json("coudrop-reject", serde_json::json!({
                        "transferId": transfer_id,
                        "reason": clean
                    }));
                }
                if !transport.is_connected() {
                    mark_remaining_pending_terminal(state, sink, false, "peer_offline").await;
                    break;
                }
            }
        }
    }

    state.is_sending.store(false, Ordering::SeqCst);
    *state.current_transfer_id.lock().await = None;
    *state.current_transfer_name.lock().await = None;
    *state.current_transfer_size.lock().await = 0;
    *state.current_transfer_direction.lock().await = None;

    let final_summary = {
        let mut active = state.active_batch.lock().await;
        let mut s = active.take().unwrap_or_else(|| batch_summary.clone());
        recompute_batch_counts(&mut s);
        s
    };
    state
        .recent_batches
        .lock()
        .await
        .insert(final_summary.batch_id.clone(), final_summary.clone());
    if let Ok(v) = serde_json::to_value(&final_summary) {
        sink.emit_json("coudrop-batch-completed", v);
    }

    drop(send_guard);

    if final_summary.completed_files == 0 && final_summary.failed_files > 0 {
        return Err(last_failure_reason.unwrap_or_else(|| "File transfer failed.".to_string()));
    }
    Ok(final_summary)
}

/// Send one or more files from Desktop to the connected Android device reliably in sequential queue order.
#[tauri::command]
pub async fn coudrop_send_files(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    paths: Vec<String>,
) -> Result<(), String> {
    let data_server = get_or_init_data_server(&app, &state).await?;
    execute_send_batch_with(
        &state,
        link.inner(),
        &app,
        data_server,
        paths,
        BatchRunOptions::default(),
    )
    .await
    .map(|_| ())
}

/// Returns the active multi-file send batch summary if one is running.
#[tauri::command]
pub async fn coudrop_get_active_batch(
    state: State<'_, CoudropManager>,
) -> Result<Option<BatchSummaryPayload>, String> {
    Ok(state.active_batch.lock().await.clone())
}

/// Cancels the entire active send batch (active item + all remaining queued items).
#[tauri::command]
pub async fn coudrop_cancel_batch(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    _batch_id: Option<String>,
) -> Result<(), String> {
    state.batch_cancelled.store(true, Ordering::SeqCst);
    state.is_cancelled.store(true, Ordering::SeqCst);
    let cur_id = state.current_transfer_id.lock().await.clone();
    if let Some(id) = cur_id {
        let _ = coudrop_cancel_transfer(app.clone(), link.clone(), state.clone(), Some(id)).await;
    }
    mark_remaining_pending_terminal(&state, &app, true, "cancelled_by_desktop").await;
    state.pause_notify.notify_waiters();
    state.accept_notify.notify_waiters();
    state.done_notify.notify_waiters();
    Ok(())
}

/// Cancels an ongoing send operation (cancels the full batch if a multi-file send batch is active).
#[tauri::command]
pub async fn coudrop_cancel_send(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
) -> Result<(), String> {
    let has_batch = state.active_batch.lock().await.is_some();
    if has_batch {
        coudrop_cancel_batch(app, link, state, None).await
    } else {
        coudrop_cancel_transfer(app, link, state, None).await
    }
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
    state.set_transfer_paused(&id, true).await;
    if state.current_transfer_id.lock().await.as_deref() == Some(&id) {
        state.is_paused.store(true, Ordering::SeqCst);
    }
    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.pause_transfer(&id).await;
    }
    let pause_msg = serde_json::json!({
        "type": "dropPause",
        "transferId": id.clone(),
        "origin": "windows"
    })
    .to_string();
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
    state.set_transfer_paused(&id, false).await;
    if state.current_transfer_id.lock().await.as_deref() == Some(&id) {
        state.is_paused.store(false, Ordering::SeqCst);
        state.pause_notify.notify_waiters();
    }
    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.resume_transfer(&id).await;
    }
    let resume_msg = serde_json::json!({
        "type": "dropResume",
        "transferId": id.clone(),
        "origin": "windows"
    })
    .to_string();
    let _ = link.hub.send_drop_async(&resume_msg).await;
    let _ = app.emit("coudrop-transfer-resumed", serde_json::json!({ "transferId": id, "origin": "windows" }));
    Ok(())
}

/// Cancels an individual ongoing or queued transfer (either send or receive). Idempotent for terminal transfers.
#[tauri::command]
pub async fn coudrop_cancel_transfer(
    app: AppHandle,
    link: State<'_, PhoneLink>,
    state: State<'_, CoudropManager>,
    transfer_id: Option<String>,
) -> Result<(), String> {
    let explicit_id = transfer_id.is_some();
    let resolved_id = match transfer_id {
        Some(i) if !i.is_empty() => i,
        _ => state.current_transfer_id.lock().await.clone().unwrap_or_default(),
    };

    if resolved_id.is_empty() {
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

    if let Some(session) = state.get_session(&resolved_id).await {
        if session.phase.is_terminal() {
            return Ok(());
        }
    }
    let _ = state
        .transition_phase(&resolved_id, TransferPhase::Cancelled, Some("cancelled_by_user".to_string()), None)
        .await;

    state.cancel_transfer_control(&resolved_id).await;
    // Remove immediately if still queued in pending_sends so subsequent batch items run uninterrupted
    {
        let mut q = state.pending_sends.lock().await;
        q.retain(|item| item.transfer_id != resolved_id);
    }

    // Only set global cancel flags if caller explicitly cancelled without targeting a single file
    if !explicit_id && state.active_batch.lock().await.is_none() {
        state.is_sending.store(false, Ordering::SeqCst);
        state.is_cancelled.store(true, Ordering::SeqCst);
        state.is_paused.store(false, Ordering::SeqCst);
    }
    state.pause_notify.notify_waiters();
    state.done_notify.notify_waiters();
    state.accept_notify.notify_waiters();

    if let Some(transfer) = state.incoming.lock().await.remove(&resolved_id) {
        drop(transfer.file);
        let _ = tokio::fs::remove_file(&transfer.temp_path).await;
    }

    if let Ok(data_server) = get_or_init_data_server(&app, &state).await {
        data_server.cancel_transfer(&resolved_id).await;
    }

    clear_current_if_matches(&state, &resolved_id).await;
    update_batch_entry(&state, &app, &resolved_id, |e| {
        e.status = "cancelled".to_string();
        e.error = Some("cancelled_by_user".to_string());
    })
    .await;

    let cancel_msg = serde_json::json!({
        "type": "dropCancel",
        "transferId": resolved_id.clone(),
        "reason": "cancelled_by_user",
        "origin": "windows"
    })
    .to_string();
    let _ = link.hub.send_drop_async(&cancel_msg).await;

    let _ = app.emit("coudrop-cancel", serde_json::json!({
        "transferId": resolved_id,
        "origin": "windows",
        "reason": "cancelled_by_user"
    }));
    Ok(())
}

/// Returns the currently active transfer if there is one ongoing (supporting both V1 and V2).
#[tauri::command]
pub async fn coudrop_get_active_transfer(
    state: State<'_, CoudropManager>,
) -> Result<Option<ActiveTransferInfo>, String> {
    let id_opt = state.current_transfer_id.lock().await.clone();
    if let Some(id) = id_opt {
        let ctrl_paused = state
            .transfer_controls
            .lock()
            .await
            .get(&id)
            .map(|c| c.is_paused.load(Ordering::SeqCst))
            .unwrap_or(false);
        let is_paused = ctrl_paused || state.is_paused.load(Ordering::SeqCst);
        let direction = state
            .current_transfer_direction
            .lock()
            .await
            .clone()
            .unwrap_or_else(|| "send".to_string());

        if direction == "receive" {
            if let Some(t) = state.incoming.lock().await.get(&id) {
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
            if let Some(srv) = state.data_server.lock().await.clone() {
                if let Some((bytes_rx, total, speed, srv_paused)) = srv.get_upload_progress(&id).await {
                    let name = state.current_transfer_name.lock().await.clone().unwrap_or_else(|| "file.bin".to_string());
                    let paused = is_paused || srv_paused;
                    let progress = if total > 0 {
                        (bytes_rx as f64 / total as f64).min(0.99)
                    } else {
                        0.0
                    };
                    let rem = total.saturating_sub(bytes_rx);
                    let eta = if !paused && speed > 0 && rem > 0 { Some(rem / speed) } else { None };
                    return Ok(Some(ActiveTransferInfo {
                        id,
                        direction: "receive".to_string(),
                        name,
                        total_bytes: total,
                        bytes_transferred: bytes_rx,
                        progress,
                        speed_bytes_per_sec: speed,
                        time_remaining_seconds: eta,
                        is_paused: paused,
                        status: if paused { "paused".to_string() } else { "transferring".to_string() },
                    }));
                }
            }
        } else {
            let name = state.current_transfer_name.lock().await.clone().unwrap_or_else(|| "file.bin".to_string());
            let total = *state.current_transfer_size.lock().await;
            let (bytes_tx, srv_total, speed, srv_paused) = if let Some(srv) = state.data_server.lock().await.clone() {
                srv.get_download_progress(&id).await.unwrap_or((0, total, 0, is_paused))
            } else {
                (0, total, 0, is_paused)
            };
            let paused = is_paused || srv_paused;
            let eff_total = if srv_total > 0 { srv_total } else { total };
            let progress = if eff_total > 0 {
                (bytes_tx as f64 / eff_total as f64).min(0.99)
            } else {
                0.0
            };
            let rem = eff_total.saturating_sub(bytes_tx);
            let eta = if !paused && speed > 0 && rem > 0 { Some(rem / speed) } else { None };
            return Ok(Some(ActiveTransferInfo {
                id,
                direction: "send".to_string(),
                name,
                total_bytes: eff_total,
                bytes_transferred: bytes_tx,
                progress,
                speed_bytes_per_sec: speed,
                time_remaining_seconds: eta,
                is_paused: paused,
                status: if paused { "paused".to_string() } else { "transferring".to_string() },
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
    let dir = coudrop_dir()
        .canonicalize()
        .map_err(|e| format!("Failed to resolve downloads directory: {e}"))?;
    let p = PathBuf::from(&path)
        .canonicalize()
        .map_err(|_| format!("File does not exist: {path}"))?;
    if !p.starts_with(&dir) || !p.is_file() {
        return Err("Refusing to open path outside CouDrop downloads directory".to_string());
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

    #[tokio::test]
    async fn repro_multifile_clear_current_kills_is_sending_after_file_1() {
        let mgr = CoudropManager::default();
        mgr.is_sending.store(true, Ordering::SeqCst);
        *mgr.current_transfer_id.lock().await = Some("tx_1".to_string());

        // Simulates finishing file 1 inside coudrop_send_files loop
        clear_current_if_matches(&mgr, "tx_1").await;

        // BUG: clear_current_if_matches clears global is_sending = false, causing the loop
        // guard on iteration 2 (`if !state.is_sending.load(SeqCst) { break; }`) to abort files 2..N!
        assert!(
            mgr.is_sending.load(Ordering::SeqCst),
            "REPRODUCED BUG: clearing file 1 killed batch-level is_sending=false before remaining files ran"
        );
    }

    struct LoopbackEventSink {
        events: Arc<Mutex<Vec<(String, serde_json::Value)>>>,
        notify: Arc<Notify>,
    }

    impl LoopbackEventSink {
        fn new() -> Self {
            Self {
                events: Arc::new(Mutex::new(Vec::new())),
                notify: Arc::new(Notify::new()),
            }
        }

        async fn list(&self) -> Vec<(String, serde_json::Value)> {
            self.events.lock().await.clone()
        }
    }

    impl DropEventSink for LoopbackEventSink {
        fn emit_json(&self, event: &str, payload: serde_json::Value) {
            let events = self.events.clone();
            let notify = self.notify.clone();
            let ev = event.to_string();
            tokio::spawn(async move {
                events.lock().await.push((ev, payload));
                notify.notify_waiters();
            });
        }
    }

    #[derive(Clone)]
    struct LoopbackTransport {
        connected: Arc<AtomicBool>,
        outbound_tx: tokio::sync::mpsc::UnboundedSender<serde_json::Value>,
    }

    impl DropTransport for LoopbackTransport {
        fn is_connected(&self) -> bool {
            self.connected.load(Ordering::SeqCst)
        }

        fn send_drop_async<'a>(
            &'a self,
            line: &'a str,
        ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
            Box::pin(async move {
                if !self.is_connected() {
                    return Err("Phone disconnected".to_string());
                }
                let val: serde_json::Value = serde_json::from_str(line).map_err(|e| e.to_string())?;
                self.outbound_tx.send(val).map_err(|e| e.to_string())
            })
        }
    }

    fn sha256_hex(data: &[u8]) -> String {
        let mut ctx = ring::digest::Context::new(&SHA256);
        ctx.update(data);
        hex_encode(ctx.finish().as_ref())
    }

    async fn http_download_v2(port: u16, transfer_id: &str, token: &str) -> Vec<u8> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect DataServer V2");
        let req = format!(
            "GET /coudrop/v2/download/{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nConnection: close\r\n\r\n",
            transfer_id, port, token
        );
        stream.write_all(req.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.unwrap();
        let marker = b"\r\n\r\n";
        let hdr_end = raw.windows(marker.len()).position(|w| w == marker).expect("HTTP headers");
        let hdr = String::from_utf8_lossy(&raw[..hdr_end]);
        assert!(hdr.contains("200 OK"), "Expected 200 OK, got: {hdr}");
        raw[hdr_end + marker.len()..].to_vec()
    }

    fn fast_test_opts() -> BatchRunOptions {
        BatchRunOptions {
            accept_timeout: Duration::from_secs(4),
            v2_done_timeout: Duration::from_secs(10),
            v1_done_timeout: Duration::from_secs(4),
            post_transfer_ack_timeout: Duration::from_secs(2),
            disconnect_grace: Duration::from_millis(80),
            stall_timeout: Duration::from_secs(4),
            disconnect_poll_interval: Duration::from_millis(15),
        }
    }

    #[tokio::test]
    async fn multifile_send_v2_loopback_1_2_5_10_25_files_verify_content_and_sha256() {
        for count in [1usize, 2, 5, 10, 25] {
            let mgr = Arc::new(CoudropManager::default());
            let server = server::DataServer::start(None, 0, None).await.expect("start DataServer");
            let sink = Arc::new(LoopbackEventSink::new());
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let transport = LoopbackTransport {
                connected: Arc::new(AtomicBool::new(true)),
                outbound_tx: tx,
            };

            let test_dir = std::env::temp_dir().join(format!("coudrop_mf_send_{}_{}", count, generate_token()));
            let sub_a = test_dir.join("dir_a");
            let sub_b = test_dir.join("dir_b");
            let dest_dir = test_dir.join("received_on_phone");
            std::fs::create_dir_all(&sub_a).unwrap();
            std::fs::create_dir_all(&sub_b).unwrap();
            std::fs::create_dir_all(&dest_dir).unwrap();

            let sample_names = ["document.pdf", "image.png", "video.mp4", "archive.zip", "notes.txt"];
            let mut input_paths = Vec::new();
            let mut expected_by_index = Vec::new();
            for i in 0..count {
                // Include duplicate basename across subdirs + zero-byte file when count >= 5
                let is_dup_doc = i == count - 1 && count >= 10;
                let dir = if is_dup_doc {
                    &sub_b
                } else if i % 2 == 0 {
                    &sub_a
                } else {
                    &sub_b
                };
                let fname = if i < sample_names.len() {
                    sample_names[i].to_string()
                } else if is_dup_doc {
                    "document.pdf".to_string()
                } else {
                    format!("file_{i:02}.dat")
                };
                let content: Vec<u8> = if count >= 5 && i == 1 {
                    Vec::new() // zero-byte empty file!
                } else {
                    (0..(700 + i * 1337)).map(|k| ((k * 31 + i * 17) & 0xff) as u8).collect()
                };
                let p = dir.join(&fname);
                std::fs::write(&p, &content).unwrap();
                input_paths.push(p.to_string_lossy().to_string());
                expected_by_index.push((fname, content));
            }

            let peer_mgr = mgr.clone();
            let peer_srv = server.clone();
            let peer_dest = dest_dir.clone();
            let (peer_reply_tx, _peer_reply_rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let peer_transport = LoopbackTransport {
                connected: transport.connected.clone(),
                outbound_tx: peer_reply_tx,
            };
            let peer_sink = sink.clone();
            let peer_received = Arc::new(Mutex::new(Vec::<(String, Vec<u8>)>::new()));
            let peer_received_ref = peer_received.clone();

            let peer_task = tokio::spawn(async move {
                while let Some(msg) = rx.recv().await {
                    if msg["type"] == "dropOffer" {
                        let tid = msg["transferId"].as_str().unwrap().to_string();
                        let name = msg["name"].as_str().unwrap().to_string();
                        let port = msg["dataPort"].as_u64().unwrap() as u16;
                        let tok = msg["token"].as_str().unwrap().to_string();

                        process_drop_message_with(
                            &peer_mgr,
                            &peer_transport,
                            peer_sink.as_ref(),
                            Some(Ok(peer_srv.clone())),
                            &peer_dest,
                            &serde_json::json!({
                                "type": "dropAccept",
                                "transferId": tid,
                                "protocolVersion": 2
                            }),
                        )
                        .await;

                        let bytes = http_download_v2(port, &tid, &tok).await;
                        let sha = sha256_hex(&bytes);
                        peer_received_ref.lock().await.push((name, bytes));

                        process_drop_message_with(
                            &peer_mgr,
                            &peer_transport,
                            peer_sink.as_ref(),
                            Some(Ok(peer_srv.clone())),
                            &peer_dest,
                            &serde_json::json!({
                                "type": "dropDone",
                                "transferId": tid,
                                "sha256": sha
                            }),
                        )
                        .await;
                    }
                }
            });

            let summary = execute_send_batch_with(
                &mgr,
                &transport,
                sink.as_ref(),
                server.clone(),
                input_paths,
                fast_test_opts(),
            )
            .await
            .expect("multi-file send batch must succeed");

            drop(transport);
            let _ = peer_task.await;

            assert_eq!(summary.total_files, count, "count={count}");
            assert_eq!(summary.completed_files, count, "all files must complete for count={count}");
            assert_eq!(summary.failed_files, 0);
            assert_eq!(summary.cancelled_files, 0);
            assert_eq!(summary.status, "completed");
            assert_eq!(summary.total_bytes, summary.transferred_bytes);
            assert!(!mgr.is_sending.load(Ordering::SeqCst));

            let recv_list = peer_received.lock().await;
            assert_eq!(recv_list.len(), count);
            for (idx, (exp_name, exp_bytes)) in expected_by_index.iter().enumerate() {
                assert_eq!(&recv_list[idx].0, exp_name, "filename order preserved at idx={idx}");
                assert_eq!(&recv_list[idx].1, exp_bytes, "exact byte content preserved at idx={idx}");
                assert_eq!(
                    summary.files[idx].sha256.as_deref(),
                    Some(sha256_hex(exp_bytes).as_str()),
                    "SHA-256 recorded cleanly for idx={idx}"
                );
            }

            let events = sink.list().await;
            let sent_events: Vec<_> = events.iter().filter(|(n, _)| n == "coudrop-file-sent").collect();
            assert_eq!(sent_events.len(), count);
            assert!(events.iter().any(|(n, _)| n == "coudrop-batch-started"));
            assert!(events.iter().any(|(n, p)| n == "coudrop-batch-completed" && p["completedFiles"] == count));

            let _ = std::fs::remove_dir_all(&test_dir);
        }
    }

    #[tokio::test]
    async fn multifile_send_isolates_reject_and_individual_cancel_and_disconnect() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_mf_iso_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let mut paths = Vec::new();
        let mut expected = Vec::new();
        for i in 0..5 {
            let p = test_dir.join(format!("item_{i}.bin"));
            let data = vec![(i + 10) as u8; 2048];
            std::fs::write(&p, &data).unwrap();
            paths.push(p.to_string_lossy().to_string());
            expected.push(data);
        }

        // Case 1: Peer rejects 3rd file -> files 1,2,4,5 complete cleanly (`partial_failure`)
        {
            let mgr = Arc::new(CoudropManager::default());
            let server = server::DataServer::start(None, 0, None).await.unwrap();
            let sink = Arc::new(LoopbackEventSink::new());
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let transport = LoopbackTransport {
                connected: Arc::new(AtomicBool::new(true)),
                outbound_tx: tx,
            };
            let peer_mgr = mgr.clone();
            let peer_srv = server.clone();
            let peer_dir = test_dir.clone();
            let (peer_reply_tx, _peer_reply_rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let peer_tr = LoopbackTransport {
                connected: transport.connected.clone(),
                outbound_tx: peer_reply_tx,
            };
            let peer_sink = sink.clone();

            let peer = tokio::spawn(async move {
                let mut seen = 0usize;
                while let Some(msg) = rx.recv().await {
                    if msg["type"] == "dropOffer" {
                        seen += 1;
                        let tid = msg["transferId"].as_str().unwrap().to_string();
                        if seen == 3 {
                            process_drop_message_with(
                                &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                                &serde_json::json!({ "type": "dropReject", "transferId": tid, "reason": "insufficient_storage" }),
                            ).await;
                        } else {
                            let port = msg["dataPort"].as_u64().unwrap() as u16;
                            let tok = msg["token"].as_str().unwrap().to_string();
                            process_drop_message_with(
                                &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                                &serde_json::json!({ "type": "dropAccept", "transferId": tid, "protocolVersion": 2 }),
                            ).await;
                            let bytes = http_download_v2(port, &tid, &tok).await;
                            process_drop_message_with(
                                &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                                &serde_json::json!({ "type": "dropDone", "transferId": tid, "sha256": sha256_hex(&bytes) }),
                            ).await;
                        }
                    }
                }
            });

            let summary = execute_send_batch_with(&mgr, &transport, sink.as_ref(), server, paths.clone(), fast_test_opts())
                .await
                .expect("partial batch should complete remaining files cleanly");
            drop(transport);
            let _ = peer.await;
            assert_eq!(summary.completed_files, 4);
            assert_eq!(summary.failed_files, 1);
            assert_eq!(summary.status, "partial_failure");
            assert_eq!(summary.files[2].status, "failed");
        }

        // Case 2: Cancel queued item 2 while batch runs -> items 1,3,4,5 complete cleanly
        {
            let mgr = Arc::new(CoudropManager::default());
            let server = server::DataServer::start(None, 0, None).await.unwrap();
            let sink = Arc::new(LoopbackEventSink::new());
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let transport = LoopbackTransport {
                connected: Arc::new(AtomicBool::new(true)),
                outbound_tx: tx,
            };
            let peer_mgr = mgr.clone();
            let peer_srv = server.clone();
            let peer_dir = test_dir.clone();
            let (peer_reply_tx, _peer_reply_rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let peer_tr = LoopbackTransport {
                connected: transport.connected.clone(),
                outbound_tx: peer_reply_tx,
            };
            let peer_sink = sink.clone();

            let peer = tokio::spawn(async move {
                let mut seen = 0usize;
                while let Some(msg) = rx.recv().await {
                    if msg["type"] == "dropOffer" {
                        seen += 1;
                        if seen == 1 {
                            // Cancel item #2 while it is still queued!
                            if let Some(batch) = peer_mgr.active_batch.lock().await.clone() {
                                let id2 = batch.files[1].transfer_id.clone();
                                peer_mgr.cancel_transfer_control(&id2).await;
                                let _ = peer_mgr.transition_phase(&id2, TransferPhase::Cancelled, Some("user".into()), None).await;
                            }
                        }
                        let tid = msg["transferId"].as_str().unwrap().to_string();
                        let port = msg["dataPort"].as_u64().unwrap() as u16;
                        let tok = msg["token"].as_str().unwrap().to_string();
                        process_drop_message_with(
                            &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                            &serde_json::json!({ "type": "dropAccept", "transferId": tid, "protocolVersion": 2 }),
                        ).await;
                        let bytes = http_download_v2(port, &tid, &tok).await;
                        process_drop_message_with(
                            &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                            &serde_json::json!({ "type": "dropDone", "transferId": tid, "sha256": sha256_hex(&bytes) }),
                        ).await;
                    }
                }
            });

            let summary = execute_send_batch_with(&mgr, &transport, sink.as_ref(), server, paths.clone(), fast_test_opts())
                .await
                .unwrap();
            drop(transport);
            let _ = peer.await;
            assert_eq!(summary.completed_files, 4);
            assert_eq!(summary.cancelled_files, 1);
            assert_eq!(summary.files[1].status, "cancelled");
        }

        // Case 3: Consecutive second batch + disconnect mid-transfer exits cleanly without hanging 3600s
        {
            let mgr = Arc::new(CoudropManager::default());
            let server = server::DataServer::start(None, 0, None).await.unwrap();
            let sink = Arc::new(LoopbackEventSink::new());
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let connected = Arc::new(AtomicBool::new(true));
            let transport = LoopbackTransport {
                connected: connected.clone(),
                outbound_tx: tx,
            };
            let peer_mgr = mgr.clone();
            let peer_srv = server.clone();
            let peer_dir = test_dir.clone();
            let (peer_reply_tx, _peer_reply_rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
            let peer_tr = LoopbackTransport {
                connected: connected.clone(),
                outbound_tx: peer_reply_tx,
            };
            let peer_sink = sink.clone();
            let peer_conn = connected.clone();

            let peer = tokio::spawn(async move {
                let mut seen = 0usize;
                while let Some(msg) = rx.recv().await {
                    if msg["type"] == "dropOffer" {
                        seen += 1;
                        let tid = msg["transferId"].as_str().unwrap().to_string();
                        process_drop_message_with(
                            &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                            &serde_json::json!({ "type": "dropAccept", "transferId": tid, "protocolVersion": 2 }),
                        ).await;
                        if seen == 1 {
                            let port = msg["dataPort"].as_u64().unwrap() as u16;
                            let tok = msg["token"].as_str().unwrap().to_string();
                            let bytes = http_download_v2(port, &tid, &tok).await;
                            process_drop_message_with(
                                &peer_mgr, &peer_tr, peer_sink.as_ref(), Some(Ok(peer_srv.clone())), &peer_dir,
                                &serde_json::json!({ "type": "dropDone", "transferId": tid, "sha256": sha256_hex(&bytes) }),
                            ).await;
                        } else {
                            peer_conn.store(false, Ordering::SeqCst);
                        }
                    }
                }
            });

            let summary = execute_send_batch_with(&mgr, &transport, sink.as_ref(), server, paths, fast_test_opts())
                .await
                .expect("first completed item prevents total failure");
            drop(transport);
            let _ = peer.await;
            assert_eq!(summary.completed_files, 1);
            assert!(summary.failed_files >= 1);
            assert_eq!(summary.status, "partial_failure");
            assert!(!mgr.is_sending.load(Ordering::SeqCst));
        }

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn multifile_receive_duplicate_names_zero_byte_and_chunk_guards() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_mf_recv_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let mgr = Arc::new(CoudropManager::default());
        let sink = Arc::new(LoopbackEventSink::new());
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let transport = LoopbackTransport {
            connected: Arc::new(AtomicBool::new(true)),
            outbound_tx: tx,
        };

        // 1. Concurrent/sequential V1 receive of 3 files with identical filename "photo.jpg" + 0-byte "empty.txt"
        let payloads = [
            ("photo.jpg", b"first_photo_payload_1111".to_vec()),
            ("photo.jpg", b"second_photo_payload_22222".to_vec()),
            ("photo.jpg", b"third_photo_payload_333333".to_vec()),
            ("empty.txt", Vec::new()),
        ];

        for (i, (name, data)) in payloads.iter().enumerate() {
            let tid = format!("rx_{i}");
            let sha = sha256_hex(data);
            process_drop_message_with(
                &mgr, &transport, sink.as_ref(), None, &test_dir,
                &serde_json::json!({
                    "type": "dropOffer",
                    "transferId": tid,
                    "name": name,
                    "size": data.len(),
                    "sha256": sha,
                    "protocolVersion": 1
                }),
            ).await;
            process_drop_message_with(
                &mgr, &transport, sink.as_ref(), None, &test_dir,
                &serde_json::json!({
                    "type": "dropChunk",
                    "transferId": tid,
                    "index": 0,
                    "total": 1,
                    "data": base64_encode(data)
                }),
            ).await;
            // Duplicate chunk index 0 must be ignored idempotently without doubling size
            process_drop_message_with(
                &mgr, &transport, sink.as_ref(), None, &test_dir,
                &serde_json::json!({
                    "type": "dropChunk",
                    "transferId": tid,
                    "index": 0,
                    "total": 1,
                    "data": base64_encode(data)
                }),
            ).await;
            process_drop_message_with(
                &mgr, &transport, sink.as_ref(), None, &test_dir,
                &serde_json::json!({
                    "type": "dropDone",
                    "transferId": tid,
                    "sha256": sha
                }),
            ).await;
        }

        assert_eq!(std::fs::read(test_dir.join("photo.jpg")).unwrap(), payloads[0].1);
        assert_eq!(std::fs::read(test_dir.join("photo (1).jpg")).unwrap(), payloads[1].1);
        assert_eq!(std::fs::read(test_dir.join("photo (2).jpg")).unwrap(), payloads[2].1);
        assert_eq!(std::fs::read(test_dir.join("empty.txt")).unwrap(), Vec::<u8>::new());

        // 2. Out-of-order chunk guard rejects cleanly without saving corrupt file
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropOffer",
                "transferId": "rx_ooo",
                "name": "bad_order.bin",
                "size": 10,
                "protocolVersion": 1
            }),
        ).await;
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropChunk",
                "transferId": "rx_ooo",
                "index": 1,
                "total": 2,
                "data": base64_encode(b"12345")
            }),
        ).await;
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropDone",
                "transferId": "rx_ooo",
                "sha256": ""
            }),
        ).await;
        assert!(!test_dir.join("bad_order.bin").exists());
        assert_eq!(mgr.get_session("rx_ooo").await.unwrap().phase, TransferPhase::Failed);

        // 3. Incomplete stream length rejected even when sha256 is blank
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropOffer",
                "transferId": "rx_short",
                "name": "short.bin",
                "size": 100,
                "protocolVersion": 1
            }),
        ).await;
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropChunk",
                "transferId": "rx_short",
                "index": 0,
                "total": 1,
                "data": base64_encode(b"only10byte")
            }),
        ).await;
        process_drop_message_with(
            &mgr, &transport, sink.as_ref(), None, &test_dir,
            &serde_json::json!({
                "type": "dropDone",
                "transferId": "rx_short",
                "sha256": ""
            }),
        ).await;
        assert!(!test_dir.join("short.bin").exists());
        assert_eq!(mgr.get_session("rx_short").await.unwrap().phase, TransferPhase::Failed);

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn drop_offer_rejects_traversal_transfer_id() {
        let mgr = Arc::new(CoudropManager::default());
        let sink = Arc::new(LoopbackEventSink::new());
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let transport = LoopbackTransport {
            connected: Arc::new(AtomicBool::new(true)),
            outbound_tx: tx,
        };
        let test_dir = std::env::temp_dir().join(format!("coudrop_tid_sec_{}", generate_token()));
        let _ = std::fs::create_dir_all(&test_dir);

        for bad_id in ["../evil", "..\\evil", "a/b", "a?x=1"] {
            process_drop_message_with(
                &mgr,
                &transport,
                sink.as_ref(),
                None,
                &test_dir,
                &serde_json::json!({
                    "type": "dropOffer",
                    "transferId": bad_id,
                    "name": "payload.bin",
                    "size": 10,
                    "protocolVersion": 2
                }),
            )
            .await;
            let reply = rx.recv().await.expect("reject reply");
            assert_eq!(reply["type"], "dropReject");
            assert_eq!(reply["reason"], "invalid_transfer_id");
            assert!(mgr.get_session(bad_id).await.is_none());
        }
        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn offline_send_and_ack_timeout_and_error_sanitization_behave_boundedly() {
        // 1. Offline send initiation fails cleanly with `peer_offline`
        let test_dir = std::env::temp_dir().join(format!("coudrop_resil_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let file_path = test_dir.join("note.txt");
        let payload = b"CouDrop resilience check payload";
        std::fs::write(&file_path, payload).unwrap();

        let mgr = Arc::new(CoudropManager::default());
        let server = server::DataServer::start(None, 0, None).await.unwrap();
        let sink = Arc::new(LoopbackEventSink::new());
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let offline_tr = LoopbackTransport {
            connected: Arc::new(AtomicBool::new(false)),
            outbound_tx: tx,
        };
        let err = execute_send_batch_with(
            &mgr,
            &offline_tr,
            sink.as_ref(),
            server.clone(),
            vec![file_path.to_string_lossy().to_string()],
            fast_test_opts(),
        )
        .await
        .expect_err("offline send must fail promptly");
        assert_eq!(err, "peer_offline");
        assert!(!mgr.is_sending.load(Ordering::SeqCst));

        // 2. Sanitization never exposes raw internal LAN IP/ports or OS paths
        let raw_ip = "network_error: Failed to connect to /192.0.2.10:47822";
        assert_eq!(sanitize_error_reason(raw_ip), "connection_interrupted");
        assert_eq!(sanitize_error_reason("Phone disconnected waiting for acknowledgement"), "unconfirmed_delivery");
        assert_eq!(sanitize_error_reason("insufficient_storage"), "insufficient_storage");
        assert_eq!(sanitize_error_reason("SSLPeerUnverifiedException: pin mismatch"), "certificate_validation_failed");
        assert_eq!(sanitize_error_reason("Permission denied (EACCES)"), "permission_denied");

        // 3. Disconnect after 100% body transfer waiting on ack -> `unconfirmed_delivery`, never hung at 99% or false 100%
        let (tx2, mut rx2) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let connected = Arc::new(AtomicBool::new(true));
        let tr2 = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tx2,
        };
        let sink2 = Arc::new(LoopbackEventSink::new());
        let peer_mgr = mgr.clone();
        let peer_srv = server.clone();
        let peer_dir = test_dir.clone();
        let (pr_tx, _pr_rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let peer_tr = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: pr_tx,
        };
        let peer_sink = sink2.clone();
        let peer_conn = connected.clone();

        let peer = tokio::spawn(async move {
            while let Some(msg) = rx2.recv().await {
                if msg["type"] == "dropOffer" {
                    let tid = msg["transferId"].as_str().unwrap().to_string();
                    let port = msg["dataPort"].as_u64().unwrap() as u16;
                    let tok = msg["token"].as_str().unwrap().to_string();
                    process_drop_message_with(
                        &peer_mgr,
                        &peer_tr,
                        peer_sink.as_ref(),
                        Some(Ok(peer_srv.clone())),
                        &peer_dir,
                        &serde_json::json!({ "type": "dropAccept", "transferId": tid, "protocolVersion": 2 }),
                    )
                    .await;
                    let _ = http_download_v2(port, &tid, &tok).await;
                    // Simulate Wi-Fi drop right as final dropDone ack would be sent
                    peer_conn.store(false, Ordering::SeqCst);
                }
            }
        });

        let mut opts = fast_test_opts();
        opts.post_transfer_ack_timeout = Duration::from_millis(120);
        let ack_err = execute_send_batch_with(
            &mgr,
            &tr2,
            sink2.as_ref(),
            server.clone(),
            vec![file_path.to_string_lossy().to_string()],
            opts,
        )
        .await
        .expect_err("lost final ack must settle cleanly");
        drop(tr2);
        let _ = peer.await;
        assert_eq!(ack_err, "unconfirmed_delivery");
        let events = sink2.list().await;
        assert!(!events.iter().any(|(e, _)| e == "coudrop-file-sent"));
        assert!(events.iter().any(|(e, p)| e == "coudrop-reject" && p["reason"] == "unconfirmed_delivery"));

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn disconnect_watchdog_cleans_abandoned_incoming_upload_and_preserves_committed_files() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_watchdog_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let committed_file = test_dir.join("already_saved.txt");
        std::fs::write(&committed_file, b"keep me untouched").unwrap();

        let mgr = Arc::new(CoudropManager::default());
        let server = server::DataServer::start(None, 0, None).await.unwrap();
        let sink = Arc::new(LoopbackEventSink::new());
        let connected = Arc::new(AtomicBool::new(true));
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let tr = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tx,
        };

        let tid = "rx_abandoned_v2";
        let temp_file = test_dir.join(".coudrop_rx_abandoned_v2.tmp");
        std::fs::write(&temp_file, b"partial-bytes-not-committed").unwrap();

        let _ = mgr
            .register_session(TransferSession {
                id: tid.to_string(),
                direction: "receive".to_string(),
                name: "partial.bin".to_string(),
                size: 4096,
                phase: TransferPhase::Transferring,
                sha256: None,
                error_reason: None,
            })
            .await;
        *mgr.current_transfer_id.lock().await = Some(tid.to_string());
        server
            .register_upload(
                tid.to_string(),
                "partial.bin".to_string(),
                temp_file.clone(),
                "tok_abc".to_string(),
                4096,
                String::new(),
            )
            .await;

        connected.store(false, Ordering::SeqCst);
        handle_phone_disconnected_with(&mgr, &tr, sink.as_ref(), Some(server.clone()), Duration::from_millis(10)).await;
        tokio::task::yield_now().await;
        let _ = tokio::time::timeout(Duration::from_millis(50), sink.notify.notified()).await;

        assert!(!temp_file.exists(), "abandoned temp file must be deleted on disconnect termination");
        assert!(committed_file.exists(), "already committed file must remain intact");
        assert!(mgr.current_transfer_id.lock().await.is_none());
        assert_eq!(mgr.get_session(tid).await.unwrap().phase, TransferPhase::Failed);
        let events = sink.list().await;
        assert!(events.iter().any(|(e, p)| e == "coudrop-reject" && p["transferId"] == tid && p["reason"] == "connection_interrupted"));

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn w2a_unpaused_stall_and_data_server_abort_fail_boundedly_as_interrupted() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_w2a_stall_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let file_path = test_dir.join("stall.bin");
        std::fs::write(&file_path, vec![0x5Au8; 64 * 1024]).unwrap();

        let mgr = Arc::new(CoudropManager::default());
        let server = server::DataServer::start(None, 0, None).await.unwrap();
        let sink = Arc::new(LoopbackEventSink::new());
        let connected = Arc::new(AtomicBool::new(true));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let tr = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tx,
        };

        let mgr_run = mgr.clone();
        let tr_run = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tr.outbound_tx.clone(),
        };
        let sink_run = sink.clone();
        let srv_run = server.clone();
        let opts = BatchRunOptions {
            stall_timeout: Duration::from_millis(90),
            disconnect_grace: Duration::from_millis(30),
            disconnect_poll_interval: Duration::from_millis(10),
            ..fast_test_opts()
        };
        let send_task = tokio::spawn(async move {
            execute_send_batch_with(
                &mgr_run,
                &tr_run,
                sink_run.as_ref(),
                srv_run,
                vec![file_path.to_string_lossy().to_string()],
                opts,
            )
            .await
        });

        let offer = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .expect("offer timeout")
            .expect("offer message");
        let tid = offer["transferId"].as_str().unwrap().to_string();

        // Phone accepts v2 transfer, then goes silent without pulling data or disconnecting 47821 first.
        process_drop_message_with(
            &mgr,
            &tr,
            sink.as_ref(),
            Some(Ok(server.clone())),
            &test_dir,
            &serde_json::json!({
                "type": "dropAccept",
                "transferId": tid,
                "protocolVersion": 2
            }),
        )
        .await;

        let err = tokio::time::timeout(Duration::from_secs(2), send_task)
            .await
            .expect("send task must terminate boundedly on stall")
            .unwrap()
            .expect_err("zero-completed stalled batch must fail with error reason");
        assert_eq!(err, "connection_timeout");
        assert!(!mgr.is_sending.load(Ordering::SeqCst));
        assert!(mgr.current_transfer_id.lock().await.is_none());
        tokio::task::yield_now().await;
        let _ = tokio::time::timeout(Duration::from_millis(50), sink.notify.notified()).await;
        let events = sink.list().await;
        assert!(
            events.iter().any(|(e, p)| e == "coudrop-reject" && p["transferId"] == tid && p["reason"] == "connection_timeout"),
            "expected coudrop-reject connection_timeout, got: {events:?}"
        );
        assert!(
            events.iter().any(|(e, p)| e == "coudrop-batch-completed" && p["status"] == "failed"),
            "expected failed batch completion event, got: {events:?}"
        );

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn paused_w2a_transfer_is_never_interrupted_by_stall_timeout() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_w2a_pause_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let file_path = test_dir.join("pause.bin");
        let payload = b"CouDrop legitimate pause survives stall timeout";
        std::fs::write(&file_path, payload).unwrap();

        let mgr = Arc::new(CoudropManager::default());
        let server = server::DataServer::start(None, 0, None).await.unwrap();
        let sink = Arc::new(LoopbackEventSink::new());
        let connected = Arc::new(AtomicBool::new(true));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let tr = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tx,
        };

        let mgr_run = mgr.clone();
        let tr_run = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tr.outbound_tx.clone(),
        };
        let sink_run = sink.clone();
        let srv_run = server.clone();
        let opts = BatchRunOptions {
            stall_timeout: Duration::from_millis(60),
            disconnect_poll_interval: Duration::from_millis(10),
            ..fast_test_opts()
        };
        let send_task = tokio::spawn(async move {
            execute_send_batch_with(
                &mgr_run,
                &tr_run,
                sink_run.as_ref(),
                srv_run,
                vec![file_path.to_string_lossy().to_string()],
                opts,
            )
            .await
        });

        let offer = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let tid = offer["transferId"].as_str().unwrap().to_string();
        let tok = offer["token"].as_str().unwrap().to_string();
        let data_port = offer["dataPort"].as_u64().unwrap() as u16;

        process_drop_message_with(
            &mgr,
            &tr,
            sink.as_ref(),
            Some(Ok(server.clone())),
            &test_dir,
            &serde_json::json!({
                "type": "dropAccept",
                "transferId": tid,
                "protocolVersion": 2
            }),
        )
        .await;

        // Pause transfer before pulling data, then sleep well past the 60ms stall timeout.
        process_drop_message_with(
            &mgr,
            &tr,
            sink.as_ref(),
            Some(Ok(server.clone())),
            &test_dir,
            &serde_json::json!({
                "type": "dropPause",
                "transferId": tid,
                "origin": "android"
            }),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(160)).await;
        assert!(!send_task.is_finished(), "paused transfer must NOT be aborted by stall timeout");

        // Resume, pull file, and deliver dropDone.
        process_drop_message_with(
            &mgr,
            &tr,
            sink.as_ref(),
            Some(Ok(server.clone())),
            &test_dir,
            &serde_json::json!({
                "type": "dropResume",
                "transferId": tid,
                "origin": "android"
            }),
        )
        .await;
        let dl_bytes = http_download_v2(data_port, &tid, &tok).await;
        assert_eq!(dl_bytes, payload);
        process_drop_message_with(
            &mgr,
            &tr,
            sink.as_ref(),
            Some(Ok(server.clone())),
            &test_dir,
            &serde_json::json!({
                "type": "dropDone",
                "transferId": tid,
                "sha256": ""
            }),
        )
        .await;

        let summary = send_task.await.unwrap().unwrap();
        assert_eq!(summary.status, "completed");
        assert_eq!(summary.completed_files, 1);

        let _ = std::fs::remove_dir_all(&test_dir);
    }

    #[tokio::test]
    async fn a2w_upload_watchdog_cleans_abandoned_temp_on_stall_while_preserving_paused() {
        let test_dir = std::env::temp_dir().join(format!("coudrop_ul_watchdog_{}", generate_token()));
        std::fs::create_dir_all(&test_dir).unwrap();
        let mgr = Arc::new(CoudropManager::default());
        let server = server::DataServer::start(None, 0, None).await.unwrap();
        let sink = Arc::new(LoopbackEventSink::new());
        let connected = Arc::new(AtomicBool::new(true));
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<serde_json::Value>();
        let tr = LoopbackTransport {
            connected: connected.clone(),
            outbound_tx: tx,
        };

        let tid = "rx_watchdog_1";
        let temp_file = test_dir.join(".coudrop_rx_watchdog_1.tmp");
        std::fs::write(&temp_file, b"partial-data").unwrap();
        let _ = mgr
            .register_session(TransferSession {
                id: tid.to_string(),
                direction: "receive".to_string(),
                name: "partial.bin".to_string(),
                size: 4096,
                phase: TransferPhase::Transferring,
                sha256: None,
                error_reason: None,
            })
            .await;
        *mgr.current_transfer_id.lock().await = Some(tid.to_string());
        server
            .register_upload(tid.to_string(), "partial.bin".to_string(), temp_file.clone(), "tok_wd".to_string(), 4096, String::new())
            .await;

        let mut last_seen = None;
        let mut stall_since = None;

        // 1. Paused upload keeps watching and preserves .tmp past stall timeout.
        server.pause_transfer(tid).await;
        assert!(check_stalled_upload_once_with(&mgr, &tr, sink.as_ref(), &server, tid, &mut last_seen, &mut stall_since, Duration::from_millis(20), Duration::from_millis(40)).await);
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(check_stalled_upload_once_with(&mgr, &tr, sink.as_ref(), &server, tid, &mut last_seen, &mut stall_since, Duration::from_millis(20), Duration::from_millis(40)).await);
        assert!(temp_file.exists(), "paused upload temp file must stay intact");

        // 2. Unpaused upload with no in-flight HTTP writer aborts cleanly after stall_timeout and deletes .tmp.
        server.resume_transfer(tid).await;
        assert!(check_stalled_upload_once_with(&mgr, &tr, sink.as_ref(), &server, tid, &mut last_seen, &mut stall_since, Duration::from_millis(20), Duration::from_millis(40)).await);
        tokio::time::sleep(Duration::from_millis(60)).await;
        let keep = check_stalled_upload_once_with(&mgr, &tr, sink.as_ref(), &server, tid, &mut last_seen, &mut stall_since, Duration::from_millis(20), Duration::from_millis(40)).await;
        assert!(!keep, "stalled unpaused upload must terminate");
        tokio::task::yield_now().await;
        let _ = tokio::time::timeout(Duration::from_millis(50), sink.notify.notified()).await;
        assert!(!temp_file.exists(), "stalled unpaused upload must delete abandoned .tmp file");
        assert!(mgr.current_transfer_id.lock().await.is_none());
        assert_eq!(mgr.get_session(tid).await.unwrap().phase, TransferPhase::Failed);
        let events = sink.list().await;
        assert!(events.iter().any(|(e, p)| e == "coudrop-reject" && p["transferId"] == tid && p["reason"] == "connection_interrupted"));

        let _ = std::fs::remove_dir_all(&test_dir);
    }
}
