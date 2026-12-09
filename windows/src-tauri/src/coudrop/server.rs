// CouDrop — high-performance binary streaming data server and utilities
// windows/src-tauri/src/coudrop/server.rs

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ring::digest::SHA256;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio_rustls::TlsAcceptor;

// ── Shared transfer data types ────────────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReceivedFileInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer_id: Option<String>,
    pub name: String,
    pub path: String,
    pub size: u64,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer_id: Option<String>,
    pub name: String,
    pub bytes_read: u64,
    pub total_bytes: u64,
    pub progress: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_bytes_per_sec: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_remaining_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_paused: Option<bool>,
}

// ── Destination directory ─────────────────────────────────────────────────────

/// Returns the user-configured Coudrop download folder, or the default
/// `%USERPROFILE%\Downloads\Coudrop` when none is configured.
/// Creates the directory if it does not yet exist.
pub fn coudrop_dir() -> PathBuf {
    let configured = crate::settings::load().coudrop_download_dir;
    if !configured.is_empty() {
        let dir = PathBuf::from(&configured);
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    let base = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(|h| h.join("Downloads"))
        .unwrap_or_else(|| crate::platform::local_dir());
    let dir = base.join("Coudrop");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

// ── Cryptographic helpers ─────────────────────────────────────────────────────

/// Generates a cryptographically secure 128-bit (32 hex character) transfer token.
pub fn generate_token() -> String {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 16];
    let _ = rng.fill(&mut bytes);
    hex_encode(&bytes)
}

pub fn hex_encode(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

/// Standard Base64 encoder used for fallback V1 chunk framing over TLS link.
pub fn base64_encode(data: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i < data.len() {
        let b0 = data[i];
        let b1 = if i + 1 < data.len() { data[i + 1] } else { 0 };
        let b2 = if i + 2 < data.len() { data[i + 2] } else { 0 };

        out.push(ALPHABET[(b0 >> 2) as usize] as char);
        out.push(ALPHABET[(((b0 & 3) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < data.len() {
            out.push(ALPHABET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < data.len() {
            out.push(ALPHABET[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

/// Standard Base64 decoder used for incoming fallback V1 chunk framing over TLS link.
pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;

    for byte in input.bytes() {
        let val = match byte {
            b'A'..=b'Z' => (byte - b'A') as u32,
            b'a'..=b'z' => (byte - b'a' + 26) as u32,
            b'0'..=b'9' => (byte - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' | b' ' | b'\t' => continue,
            other => return Err(format!("Invalid base64 character: {}", other as char)),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/// Generates a collision-free unique path in `dir` based on `name`.
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let sanitized = Path::new(name)
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| "file.bin".to_string());

    let target = dir.join(&sanitized);
    if !target.exists() {
        return target;
    }
    let p = Path::new(&sanitized);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let ext = p.extension().and_then(|e| e.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    let mut i = 1;
    loop {
        let candidate = dir.join(format!("{stem} ({i}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
        i += 1;
    }
}

/// Opens a file in the default registered application without invoking cmd.exe.
pub fn open_file(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows::core::{w, HSTRING};
        use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
        use windows::Win32::System::Com::{
            CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
        };
        use windows::Win32::UI::Shell::{
            ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
        };
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let file_h = HSTRING::from(path.as_os_str());
        unsafe {
            let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            if initialized.is_err() && initialized != RPC_E_CHANGED_MODE {
                return Err("Failed to initialize Windows Shell COM".to_string());
            }
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
                lpVerb: w!("open"),
                lpFile: windows::core::PCWSTR(file_h.as_ptr()),
                nShow: SW_SHOWNORMAL.0,
                ..Default::default()
            };
            let res = ShellExecuteExW(&mut info);
            if initialized.is_ok() {
                CoUninitialize();
            }
            res.map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
    Ok(())
}

// ── CouDrop Protocol V2: High-Performance Dedicated DataServer ────────────────

#[allow(dead_code)]
pub const STREAMING_BUFFER_SIZE: usize = 512 * 1024; // 512 KiB default buffer
pub const DEFAULT_DATA_PORT: u16 = 47822;

/// Tunes low-level TCP socket buffers on Windows to 2 MiB and enables aggressive OS TCP Keep-Alive probes.
#[cfg(windows)]
fn tune_tcp_socket(stream: &tokio::net::TcpStream) {
    use std::os::windows::io::AsRawSocket;
    let raw = stream.as_raw_socket();
    #[link(name = "ws2_32")]
    extern "system" {
        fn setsockopt(
            s: usize,
            level: i32,
            optname: i32,
            optval: *const i8,
            optlen: i32,
        ) -> i32;
    }
    const SOL_SOCKET: i32 = 0xffff;
    const SO_SNDBUF: i32 = 0x1001;
    const SO_RCVBUF: i32 = 0x1002;
    let buf_size: i32 = 2 * 1024 * 1024; // 2 MiB socket buffer
    unsafe {
        let _ = setsockopt(raw as usize, SOL_SOCKET, SO_RCVBUF, &buf_size as *const i32 as *const i8, std::mem::size_of::<i32>() as i32);
        let _ = setsockopt(raw as usize, SOL_SOCKET, SO_SNDBUF, &buf_size as *const i32 as *const i8, std::mem::size_of::<i32>() as i32);
    }
    let _ = crate::phone_link::server::configure_tcp_keepalive(stream);
}

#[cfg(not(windows))]
fn tune_tcp_socket(_stream: &tokio::net::TcpStream) {}

/// A 1.5-second sliding window throughput estimator that eliminates instantaneous Wi-Fi ACK jitter
/// while retaining fast adaptation to actual bandwidth changes.
#[derive(Debug, Clone)]
pub struct RollingSpeedEstimator {
    samples: std::collections::VecDeque<(std::time::Instant, u64)>,
    window_duration: std::time::Duration,
}

impl RollingSpeedEstimator {
    pub fn new(window_secs: f64) -> Self {
        Self {
            samples: std::collections::VecDeque::with_capacity(16),
            window_duration: std::time::Duration::from_secs_f64(window_secs),
        }
    }

    pub fn update(&mut self, total_bytes: u64, now: std::time::Instant) -> u64 {
        self.samples.push_back((now, total_bytes));
        while let Some(&(time, _)) = self.samples.front() {
            if now.duration_since(time) > self.window_duration && self.samples.len() > 2 {
                self.samples.pop_front();
            } else {
                break;
            }
        }
        if self.samples.len() < 2 {
            return 0;
        }
        let (oldest_time, oldest_bytes) = self.samples.front().unwrap();
        let elapsed = now.duration_since(*oldest_time).as_secs_f64();
        if elapsed <= 0.05 {
            return 0;
        }
        let bytes_delta = total_bytes.saturating_sub(*oldest_bytes);
        (bytes_delta as f64 / elapsed) as u64
    }
}

/// Computes an optimal streaming chunk size based on total transfer payload size.
pub fn adaptive_chunk_size(total_bytes: u64) -> usize {
    if total_bytes > 128 * 1024 * 1024 {
        1024 * 1024 // 1 MiB for large files (> 128 MB)
    } else if total_bytes > 16 * 1024 * 1024 {
        512 * 1024 // 512 KiB for medium files (16 MB - 128 MB)
    } else {
        256 * 1024 // 256 KiB for small files (< 16 MB)
    }
}

/// Purges abandoned `.coudrop_*.tmp` files from interrupted or crashed transfers older than `max_age`.
pub fn purge_stale_temp_files(dir: &Path, max_age: std::time::Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(file_name) = path.file_name().and_then(|f| f.to_str()) {
                if file_name.starts_with(".coudrop_") && file_name.ends_with(".tmp") {
                    if let Ok(meta) = entry.metadata() {
                        if let Ok(modified) = meta.modified() {
                            if let Ok(age) = now.duration_since(modified) {
                                if age > max_age {
                                    let _ = std::fs::remove_file(&path);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone)]
pub struct ActiveDownload {
    pub transfer_id: String,
    pub name: String,
    pub path: PathBuf,
    pub token: String,
    pub size: u64,
    pub completed_sha256: Arc<Mutex<Option<String>>>,
    pub aborted_reason: Arc<Mutex<Option<String>>>,
    pub bytes_sent: Arc<std::sync::atomic::AtomicU64>,
    pub current_speed: Arc<std::sync::atomic::AtomicU64>,
    pub last_activity_ms: Arc<std::sync::atomic::AtomicU64>,
    pub is_paused: Arc<std::sync::atomic::AtomicBool>,
    pub is_cancelled: Arc<std::sync::atomic::AtomicBool>,
    pub started: Arc<std::sync::atomic::AtomicBool>,
    pub body_completed: Arc<std::sync::atomic::AtomicBool>,
    pub pause_notify: Arc<tokio::sync::Notify>,
    pub cancel_notify: Arc<tokio::sync::Notify>,
    pub abort_handle: Arc<Mutex<Option<tokio::task::AbortHandle>>>,
}

#[derive(Clone)]
pub struct ActiveUpload {
    pub transfer_id: String,
    pub name: String,
    pub temp_path: PathBuf,
    pub token: String,
    pub size: u64,
    pub expected_sha256: String,
    pub completed_sha256: Arc<Mutex<Option<String>>>,
    pub bytes_committed: Arc<std::sync::atomic::AtomicU64>,
    pub current_speed: Arc<std::sync::atomic::AtomicU64>,
    pub last_activity_ms: Arc<std::sync::atomic::AtomicU64>,
    pub writer_finished: Arc<std::sync::atomic::AtomicBool>,
    pub writer_error: Arc<Mutex<Option<String>>>,
    pub writer_done: Arc<tokio::sync::Notify>,
    pub upload_in_flight: Arc<Mutex<()>>,
    pub is_paused: Arc<std::sync::atomic::AtomicBool>,
    pub is_cancelled: Arc<std::sync::atomic::AtomicBool>,
    pub pause_notify: Arc<tokio::sync::Notify>,
    pub cancel_notify: Arc<tokio::sync::Notify>,
    pub abort_handle: Arc<Mutex<Option<tokio::task::AbortHandle>>>,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FinalizedStatus {
    #[serde(skip)]
    pub token: String,
    pub status: String,
    pub offset: u64,
    pub total_bytes: u64,
    pub completed: bool,
    pub sha256: Option<String>,
    pub error: Option<String>,
}

pub struct DataServer {
    port: u16,
    app: Option<AppHandle>,
    tls_acceptor: Option<TlsAcceptor>,
    active_downloads: Arc<Mutex<HashMap<String, ActiveDownload>>>,
    active_uploads: Arc<Mutex<HashMap<String, ActiveUpload>>>,
    recent_statuses: Arc<Mutex<HashMap<String, FinalizedStatus>>>,
    recent_order: Arc<Mutex<std::collections::VecDeque<String>>>,
    #[allow(dead_code)]
    shutdown_tx: tokio::sync::broadcast::Sender<()>,
}

impl DataServer {
    /// Starts the DataServer on `preferred_port` (default 47822) with optional TLS support.
    /// If preferred port is in use, seamlessly binds to an OS-assigned free port (port 0).
    pub async fn start(
        app: Option<AppHandle>,
        preferred_port: u16,
        tls_acceptor: Option<TlsAcceptor>,
    ) -> Result<Arc<Self>, String> {
        // Clean up any stale incomplete temp files from interrupted prior sessions
        purge_stale_temp_files(&coudrop_dir(), std::time::Duration::from_secs(6 * 3600));

        let bind_host = if tls_acceptor.is_some() { "0.0.0.0" } else { "127.0.0.1" };
        let listener = match TcpListener::bind((bind_host, preferred_port)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind((bind_host, 0))
                .await
                .map_err(|e| format!("Failed to bind DataServer to any port: {e}"))?,
        };

        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let (shutdown_tx, _) = tokio::sync::broadcast::channel(1);

        let active_downloads = Arc::new(Mutex::new(HashMap::new()));
        let active_uploads = Arc::new(Mutex::new(HashMap::new()));
        let recent_statuses = Arc::new(Mutex::new(HashMap::new()));
        let recent_order = Arc::new(Mutex::new(std::collections::VecDeque::new()));

        let server = Arc::new(Self {
            port,
            app,
            tls_acceptor,
            active_downloads: active_downloads.clone(),
            active_uploads: active_uploads.clone(),
            recent_statuses,
            recent_order,
            shutdown_tx: shutdown_tx.clone(),
        });

        let srv = server.clone();
        tokio::spawn(async move {
            let mut shutdown_rx = shutdown_tx.subscribe();
            loop {
                tokio::select! {
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((stream, peer_addr)) => {
                                if !crate::phone_link::server::is_local(peer_addr.ip()) {
                                    continue;
                                }
                                let srv_clone = srv.clone();
                                tokio::spawn(async move {
                                    srv_clone.handle_incoming_stream(stream).await;
                                });
                            }
                            Err(e) => {
                                eprintln!("[coudrop-server] accept error: {e}");
                            }
                        }
                    }
                    _ = shutdown_rx.recv() => {
                        break;
                    }
                }
            }
        });

        Ok(server)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub async fn register_download(&self, transfer_id: String, name: String, path: PathBuf, token: String, size: u64) -> Arc<Mutex<Option<String>>> {
        let completed_sha256 = Arc::new(Mutex::new(None));
        let aborted_reason = Arc::new(Mutex::new(None));
        let bytes_sent = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let current_speed = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let last_activity_ms = Arc::new(std::sync::atomic::AtomicU64::new(now_epoch_ms()));
        let is_paused = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let is_cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let body_completed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let pause_notify = Arc::new(tokio::sync::Notify::new());
        let cancel_notify = Arc::new(tokio::sync::Notify::new());
        let abort_handle = Arc::new(Mutex::new(None));
        self.active_downloads.lock().await.insert(
            transfer_id.clone(),
            ActiveDownload {
                transfer_id,
                name,
                path,
                token,
                size,
                completed_sha256: completed_sha256.clone(),
                aborted_reason,
                bytes_sent,
                current_speed,
                last_activity_ms,
                is_paused,
                is_cancelled,
                started,
                body_completed,
                pause_notify,
                cancel_notify,
                abort_handle,
            },
        );
        completed_sha256
    }

    pub async fn has_download_started(&self, transfer_id: &str) -> bool {
        self.active_downloads
            .lock()
            .await
            .get(transfer_id)
            .map(|d| d.started.load(std::sync::atomic::Ordering::SeqCst))
            .unwrap_or(false)
    }

    pub async fn is_download_body_complete(&self, transfer_id: &str) -> bool {
        self.active_downloads
            .lock()
            .await
            .get(transfer_id)
            .map(|d| d.body_completed.load(std::sync::atomic::Ordering::SeqCst))
            .unwrap_or(false)
    }

    pub async fn get_download_progress(&self, transfer_id: &str) -> Option<(u64, u64, u64, bool)> {
        self.active_downloads.lock().await.get(transfer_id).map(|d| {
            (
                d.bytes_sent.load(std::sync::atomic::Ordering::SeqCst),
                d.size,
                d.current_speed.load(std::sync::atomic::Ordering::SeqCst),
                d.is_paused.load(std::sync::atomic::Ordering::SeqCst),
            )
        })
    }

    pub async fn download_last_activity_ms(&self, transfer_id: &str) -> Option<u64> {
        self.active_downloads
            .lock()
            .await
            .get(transfer_id)
            .map(|d| d.last_activity_ms.load(std::sync::atomic::Ordering::SeqCst))
    }

    pub async fn download_aborted_reason(&self, transfer_id: &str) -> Option<String> {
        let dl = self.active_downloads.lock().await.get(transfer_id).cloned()?;
        let guard = dl.aborted_reason.lock().await;
        guard.clone()
    }

    pub async fn is_download_paused(&self, transfer_id: &str) -> bool {
        self.active_downloads
            .lock()
            .await
            .get(transfer_id)
            .map(|d| d.is_paused.load(std::sync::atomic::Ordering::SeqCst))
            .unwrap_or(false)
    }

    pub async fn register_upload(
        &self,
        transfer_id: String,
        name: String,
        temp_path: PathBuf,
        token: String,
        size: u64,
        expected_sha256: String,
    ) -> Arc<Mutex<Option<String>>> {
        let mut uploads = self.active_uploads.lock().await;
        if let Some(existing) = uploads.get(&transfer_id) {
            return existing.completed_sha256.clone();
        }
        let completed_sha256 = Arc::new(Mutex::new(None));
        let bytes_committed = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let current_speed = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let last_activity_ms = Arc::new(std::sync::atomic::AtomicU64::new(now_epoch_ms()));
        let writer_finished = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let writer_error = Arc::new(Mutex::new(None));
        let writer_done = Arc::new(tokio::sync::Notify::new());
        let upload_in_flight = Arc::new(Mutex::new(()));
        let is_paused = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let is_cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let pause_notify = Arc::new(tokio::sync::Notify::new());
        let cancel_notify = Arc::new(tokio::sync::Notify::new());
        let abort_handle = Arc::new(Mutex::new(None));
        uploads.insert(
            transfer_id.clone(),
            ActiveUpload {
                transfer_id,
                name,
                temp_path,
                token,
                size,
                expected_sha256,
                completed_sha256: completed_sha256.clone(),
                bytes_committed,
                current_speed,
                last_activity_ms,
                writer_finished,
                writer_error,
                writer_done,
                upload_in_flight,
                is_paused,
                is_cancelled,
                pause_notify,
                cancel_notify,
                abort_handle,
            },
        );
        completed_sha256
    }

    pub async fn get_upload(&self, transfer_id: &str) -> Option<ActiveUpload> {
        self.active_uploads.lock().await.get(transfer_id).cloned()
    }

    pub async fn get_upload_progress(&self, transfer_id: &str) -> Option<(u64, u64, u64, bool)> {
        self.active_uploads.lock().await.get(transfer_id).map(|u| {
            (
                u.bytes_committed.load(std::sync::atomic::Ordering::SeqCst),
                u.size,
                u.current_speed.load(std::sync::atomic::Ordering::SeqCst),
                u.is_paused.load(std::sync::atomic::Ordering::SeqCst),
            )
        })
    }

    pub async fn wait_for_upload_writer(&self, upload: &ActiveUpload, timeout: std::time::Duration) {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let not_in_flight = upload.upload_in_flight.try_lock().is_ok();
            let finished = upload.writer_finished.load(std::sync::atomic::Ordering::SeqCst);
            let has_hash = upload.completed_sha256.lock().await.is_some();
            if not_in_flight && (finished || has_hash) {
                return;
            }
            let now = tokio::time::Instant::now();
            if now >= deadline {
                return;
            }
            let wait_for = std::cmp::min(
                deadline.saturating_duration_since(now),
                std::time::Duration::from_millis(50),
            );
            let _ = tokio::time::timeout(wait_for, upload.writer_done.notified()).await;
        }
    }

    pub async fn record_final_status(
        &self,
        transfer_id: &str,
        token: String,
        status: &str,
        total_bytes: u64,
        offset: u64,
        sha256: Option<String>,
        error: Option<String>,
    ) {
        let mut map = self.recent_statuses.lock().await;
        let mut order = self.recent_order.lock().await;
        let id = transfer_id.to_string();
        if !map.contains_key(&id) {
            order.push_back(id.clone());
            while order.len() > 128 {
                if let Some(old_id) = order.pop_front() {
                    map.remove(&old_id);
                }
            }
        }
        map.insert(
            id,
            FinalizedStatus {
                token,
                status: status.to_string(),
                offset,
                total_bytes,
                completed: status == "completed",
                sha256,
                error,
            },
        );
    }

    pub async fn pause_transfer(&self, transfer_id: &str) {
        if let Some(d) = self.active_downloads.lock().await.get(transfer_id) {
            d.is_paused.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        if let Some(u) = self.active_uploads.lock().await.get(transfer_id) {
            u.is_paused.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }

    pub async fn resume_transfer(&self, transfer_id: &str) {
        if let Some(d) = self.active_downloads.lock().await.get(transfer_id) {
            d.is_paused.store(false, std::sync::atomic::Ordering::SeqCst);
            d.pause_notify.notify_waiters();
        }
        if let Some(u) = self.active_uploads.lock().await.get(transfer_id) {
            u.is_paused.store(false, std::sync::atomic::Ordering::SeqCst);
            u.pause_notify.notify_waiters();
        }
    }

    pub async fn cancel_transfer(&self, transfer_id: &str) {
        if let Some(d) = self.active_downloads.lock().await.remove(transfer_id) {
            d.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
            d.pause_notify.notify_waiters();
            d.cancel_notify.notify_waiters();
            if let Some(handle) = d.abort_handle.lock().await.take() {
                handle.abort();
            }
            self.record_final_status(
                transfer_id,
                d.token,
                "cancelled",
                d.size,
                0,
                None,
                Some("cancelled".to_string()),
            )
            .await;
        }
        if let Some(u) = self.active_uploads.lock().await.remove(transfer_id) {
            u.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
            u.pause_notify.notify_waiters();
            u.cancel_notify.notify_waiters();
            if let Some(handle) = u.abort_handle.lock().await.take() {
                handle.abort();
            }
            u.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
            u.writer_done.notify_waiters();
            let committed = u.bytes_committed.load(std::sync::atomic::Ordering::SeqCst);
            let _ = tokio::fs::remove_file(&u.temp_path).await;
            self.record_final_status(
                transfer_id,
                u.token,
                "cancelled",
                u.size,
                committed,
                None,
                Some("cancelled".to_string()),
            )
            .await;
        }
    }

    /// Cancels all active transfers and purges all transfer tokens (called on unpair / Pair again).
    pub async fn revoke_all(&self) {
        let downloads: Vec<_> = self.active_downloads.lock().await.drain().map(|(_, d)| d).collect();
        for d in downloads {
            d.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
            d.pause_notify.notify_waiters();
            d.cancel_notify.notify_waiters();
            if let Some(handle) = d.abort_handle.lock().await.take() {
                handle.abort();
            }
        }
        let uploads: Vec<_> = self.active_uploads.lock().await.drain().map(|(_, u)| u).collect();
        for u in uploads {
            u.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
            u.pause_notify.notify_waiters();
            u.cancel_notify.notify_waiters();
            if let Some(handle) = u.abort_handle.lock().await.take() {
                handle.abort();
            }
            u.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
            u.writer_done.notify_waiters();
            let _ = tokio::fs::remove_file(&u.temp_path).await;
        }
        self.recent_statuses.lock().await.clear();
        self.recent_order.lock().await.clear();
    }

    pub async fn abort_failed_download(&self, transfer_id: &str, reason: &str) -> bool {
        let Some(d) = self.active_downloads.lock().await.remove(transfer_id) else {
            return false;
        };
        *d.aborted_reason.lock().await = Some(reason.to_string());
        d.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
        d.pause_notify.notify_waiters();
        d.cancel_notify.notify_waiters();
        if let Some(handle) = d.abort_handle.lock().await.take() {
            handle.abort();
        }
        let sent = d.bytes_sent.load(std::sync::atomic::Ordering::SeqCst);
        self.record_final_status(
            transfer_id,
            d.token,
            "failed",
            d.size,
            sent,
            None,
            Some(reason.to_string()),
        )
        .await;
        true
    }

    pub async fn remove_download(&self, transfer_id: &str) -> Option<ActiveDownload> {
        self.active_downloads.lock().await.remove(transfer_id)
    }

    pub async fn remove_upload(&self, transfer_id: &str) -> Option<ActiveUpload> {
        self.active_uploads.lock().await.remove(transfer_id)
    }

    pub async fn list_active_uploads(&self) -> Vec<(String, u64, u64, bool, bool)> {
        let uploads = self.active_uploads.lock().await;
        let mut out = Vec::with_capacity(uploads.len());
        for (id, u) in uploads.iter() {
            let committed = u.bytes_committed.load(std::sync::atomic::Ordering::SeqCst);
            let activity = u.last_activity_ms.load(std::sync::atomic::Ordering::SeqCst);
            let paused = u.is_paused.load(std::sync::atomic::Ordering::SeqCst);
            let has_hash = u.completed_sha256.try_lock().map(|g| g.is_some()).unwrap_or(false);
            out.push((id.clone(), committed, activity, paused, has_hash));
        }
        out
    }

    pub async fn abort_failed_upload(&self, transfer_id: &str, reason: &str) -> bool {
        let Some(u) = self.active_uploads.lock().await.remove(transfer_id) else {
            return false;
        };
        u.is_cancelled.store(true, std::sync::atomic::Ordering::SeqCst);
        u.pause_notify.notify_waiters();
        u.cancel_notify.notify_waiters();
        if let Some(handle) = u.abort_handle.lock().await.take() {
            handle.abort();
        }
        u.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
        u.writer_done.notify_waiters();
        let committed = u.bytes_committed.load(std::sync::atomic::Ordering::SeqCst);
        let _ = tokio::fs::remove_file(&u.temp_path).await;
        self.record_final_status(
            transfer_id,
            u.token,
            "failed",
            u.size,
            committed,
            None,
            Some(reason.to_string()),
        )
        .await;
        true
    }

    #[allow(dead_code)]
    pub async fn get_upload_completed_hash(&self, transfer_id: &str) -> Option<String> {
        let uploads = self.active_uploads.lock().await;
        if let Some(upload) = uploads.get(transfer_id) {
            upload.completed_sha256.lock().await.clone()
        } else {
            None
        }
    }

    async fn handle_incoming_stream(&self, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        tune_tcp_socket(&stream);

        // Connection sniffing: peek at first 3 bytes to detect TLS ClientHello (0x16, 0x03)
        let mut peek_buf = [0u8; 3];
        let is_tls = matches!(
            tokio::time::timeout(std::time::Duration::from_secs(10), stream.peek(&mut peek_buf)).await,
            Ok(Ok(n)) if n >= 2 && peek_buf[0] == 0x16 && peek_buf[1] == 0x03
        );

        if let Some(ref acceptor) = self.tls_acceptor {
            if !is_tls {
                eprintln!("[coudrop-server] Rejected plaintext TCP connection because TLS is configured");
                return;
            }
            match tokio::time::timeout(std::time::Duration::from_secs(10), acceptor.accept(stream)).await {
                Ok(Ok(tls_stream)) => {
                    self.handle_connection(tls_stream).await;
                }
                Ok(Err(e)) => {
                    eprintln!("[coudrop-server] TLS handshake error: {e}");
                }
                Err(_) => {
                    eprintln!("[coudrop-server] TLS handshake timed out");
                }
            }
        } else if is_tls {
            eprintln!("[coudrop-server] Rejected TLS ClientHello because no TLS acceptor is configured");
        } else {
            // Plaintext loopback transport is reserved exclusively for local unit tests passing `None`.
            self.handle_connection(stream).await;
        }
    }

    async fn handle_connection<S>(&self, mut stream: S)
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
    {
        // Read HTTP request header
        let mut header_buf = Vec::with_capacity(4096);
        let mut temp_buf = [0u8; 1024];
        let mut header_end_idx = None;

        while header_buf.len() < 16384 {
            match tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut temp_buf)).await {
                Ok(Ok(0)) | Err(_) => return,
                Ok(Ok(n)) => {
                    header_buf.extend_from_slice(&temp_buf[..n]);
                    if let Some(pos) = find_subsequence(&header_buf, b"\r\n\r\n") {
                        header_end_idx = Some(pos);
                        break;
                    }
                }
                Ok(Err(_)) => return,
            }
        }

        let header_end = match header_end_idx {
            Some(idx) => idx,
            None => {
                let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n").await;
                return;
            }
        };

        let header_str = match std::str::from_utf8(&header_buf[..header_end]) {
            Ok(s) => s,
            Err(_) => {
                let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n").await;
                return;
            }
        };

        let mut lines = header_str.lines();
        let request_line = match lines.next() {
            Some(line) => line,
            None => return,
        };

        let parts: Vec<&str> = request_line.split_whitespace().collect();
        if parts.len() < 2 {
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n").await;
            return;
        }

        let method = parts[0];
        let path = parts[1];

        // Parse headers
        let mut token = String::new();
        let mut offset = 0u64;
        let mut content_length: Option<u64> = None;

        for line in lines {
            let (key, val) = match line.split_once(':') {
                Some((k, v)) => (k.trim().to_lowercase(), v.trim()),
                None => continue,
            };
            if key == "x-coudrop-token" {
                token = val.to_string();
            } else if key == "x-coudrop-offset" {
                offset = val.parse::<u64>().unwrap_or(0);
            } else if key == "range" {
                // e.g. bytes=1000-
                if let Some(pos) = val.strip_prefix("bytes=") {
                    if let Some(idx) = pos.find('-') {
                        offset = pos[..idx].trim().parse::<u64>().unwrap_or(offset);
                    }
                }
            } else if key == "content-length" {
                content_length = val.parse::<u64>().ok();
            }
        }

        // Routing:
        // POST /coudrop/v2/upload/{id}
        // GET  /coudrop/v2/download/{id}
        // GET  /coudrop/v2/status/{id}
        if method == "POST" && path.starts_with("/coudrop/v2/upload/") {
            let transfer_id = &path["/coudrop/v2/upload/".len()..];
            self.handle_upload(stream, transfer_id, &token, offset, content_length, &header_buf[header_end + 4..]).await;
        } else if method == "GET" && path.starts_with("/coudrop/v2/download/") {
            let transfer_id = &path["/coudrop/v2/download/".len()..];
            self.handle_download(stream, transfer_id, &token, offset).await;
        } else if method == "GET" && path.starts_with("/coudrop/v2/status/") {
            let transfer_id = &path["/coudrop/v2/status/".len()..];
            self.handle_status(stream, transfer_id, &token).await;
        } else {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
        }
    }

    async fn handle_status<S>(&self, mut stream: S, transfer_id: &str, token: &str)
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
    {
        if let Some(upload) = self.active_uploads.lock().await.get(transfer_id).cloned() {
            if !crate::phone_link::hub::constant_eq(upload.token.as_bytes(), token.as_bytes()) {
                let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await;
                return;
            }
            let sha = upload.completed_sha256.lock().await.clone();
            let err = upload.writer_error.lock().await.clone();
            let committed = upload.bytes_committed.load(std::sync::atomic::Ordering::SeqCst);
            let disk_len = tokio::fs::metadata(&upload.temp_path).await.map(|m| m.len()).unwrap_or(0);
            let offset = if committed > 0 {
                std::cmp::min(committed, disk_len)
            } else {
                disk_len
            };
            let bounded_offset = if upload.size > 0 {
                std::cmp::min(offset, upload.size)
            } else {
                offset
            };
            let status = if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                "cancelled"
            } else if err.is_some() {
                "failed"
            } else {
                "in_progress"
            };
            let body = serde_json::json!({
                "status": status,
                "offset": bounded_offset,
                "totalBytes": upload.size,
                "completed": sha.is_some(),
                "sha256": sha,
                "error": err,
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
            return;
        }

        if let Some(final_st) = self.recent_statuses.lock().await.get(transfer_id).cloned() {
            if !crate::phone_link::hub::constant_eq(final_st.token.as_bytes(), token.as_bytes()) {
                let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await;
                return;
            }
            let body = serde_json::to_string(&final_st).unwrap_or_else(|_| "{}".to_string());
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
            return;
        }

        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
    }

    async fn handle_upload<S>(
        &self,
        mut stream: S,
        transfer_id: &str,
        token: &str,
        offset: u64,
        content_length: Option<u64>,
        leftover: &[u8],
    ) where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
    {
        let upload = {
            let uploads = self.active_uploads.lock().await;
            match uploads.get(transfer_id).cloned() {
                Some(u) => u,
                None => {
                    drop(uploads);
                    if let Some(final_st) = self.recent_statuses.lock().await.get(transfer_id).cloned() {
                        if !crate::phone_link::hub::constant_eq(final_st.token.as_bytes(), token.as_bytes()) {
                            let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await;
                            return;
                        }
                        if final_st.completed {
                            let hash_header = final_st.sha256.unwrap_or_default();
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nX-Coudrop-Sha256: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                hash_header
                            );
                            let _ = stream.write_all(resp.as_bytes()).await;
                            let _ = stream.flush().await;
                            return;
                        }
                    }
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
                    return;
                }
            }
        };

        if !crate::phone_link::hub::constant_eq(upload.token.as_bytes(), token.as_bytes()) {
            eprintln!("[coudrop-server] 403 Forbidden on upload: token mismatch for {}", transfer_id);
            let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await;
            return;
        }

        if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = stream.write_all(b"HTTP/1.1 409 Conflict\r\nX-Coudrop-Error: transfer_cancelled\r\nConnection: close\r\n\r\n").await;
            return;
        }

        // Prevent two concurrent HTTP POST streams from mutating the same temp file simultaneously.
        let _in_flight_guard = match tokio::time::timeout(
            std::time::Duration::from_millis(1500),
            upload.upload_in_flight.lock(),
        )
        .await
        {
            Ok(g) => g,
            Err(_) => {
                eprintln!("[coudrop-server] 409 Conflict: concurrent upload already active for {}", transfer_id);
                let _ = stream.write_all(b"HTTP/1.1 409 Conflict\r\nX-Coudrop-Error: upload_already_in_progress\r\nConnection: close\r\n\r\n").await;
                return;
            }
        };

        if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = stream.write_all(b"HTTP/1.1 409 Conflict\r\nX-Coudrop-Error: transfer_cancelled\r\nConnection: close\r\n\r\n").await;
            return;
        }

        // Idempotent retry: if upload already completed previously, immediately re-ack with stored SHA-256.
        if let Some(existing_hash) = upload.completed_sha256.lock().await.clone() {
            if offset >= upload.size {
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nX-Coudrop-Sha256: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    existing_hash
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                return;
            }
        }

        let existing_len = tokio::fs::metadata(&upload.temp_path).await.map(|m| m.len()).unwrap_or(0);
        if offset > existing_len || (upload.size > 0 && offset > upload.size) {
            let resp = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nX-Coudrop-Committed-Offset: {}\r\nConnection: close\r\n\r\n",
                existing_len
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
            return;
        }

        upload.writer_finished.store(false, std::sync::atomic::Ordering::SeqCst);
        *upload.writer_error.lock().await = None;

        // Compute file-level expectation vs this HTTP request's Content-Length (which is `fileSize - offset` on resume).
        let total_file_bytes = if upload.size > 0 {
            upload.size
        } else {
            offset.saturating_add(content_length.unwrap_or(0))
        };
        let request_body_bytes = content_length.unwrap_or_else(|| total_file_bytes.saturating_sub(offset));
        let target_end_offset = if total_file_bytes > 0 {
            std::cmp::min(total_file_bytes, offset.saturating_add(request_body_bytes))
        } else {
            offset.saturating_add(request_body_bytes)
        };
        let chunk_size = adaptive_chunk_size(total_file_bytes);

        let mut file = match tokio::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .open(&upload.temp_path)
            .await
        {
            Ok(f) => f,
            Err(e) => {
                eprintln!("[coudrop-server] Error opening temp file {:?}: {}", upload.temp_path, e);
                *upload.writer_error.lock().await = Some(format!("open_error: {e}"));
                upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
                upload.writer_done.notify_waiters();
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
                return;
            }
        };

        if let Err(e) = file.set_len(offset).await {
            eprintln!("[coudrop-server] Error truncating temp file {:?} to offset {}: {}", upload.temp_path, offset, e);
            *upload.writer_error.lock().await = Some(format!("seek_error: {e}"));
            upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
            upload.writer_done.notify_waiters();
            let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
            return;
        }
        if offset > 0 {
            if let Err(e) = file.seek(std::io::SeekFrom::Start(offset)).await {
                eprintln!("[coudrop-server] Error seeking temp file {:?} to offset {}: {}", upload.temp_path, offset, e);
                *upload.writer_error.lock().await = Some(format!("seek_error: {e}"));
                upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
                upload.writer_done.notify_waiters();
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
                return;
            }
        }

        let mut digest_ctx = ring::digest::Context::new(&SHA256);
        if offset > 0 && upload.temp_path.exists() {
            if let Ok(mut pre_f) = tokio::fs::File::open(&upload.temp_path).await {
                let mut pre_buf = vec![0u8; 512 * 1024];
                let mut pre_read = 0u64;
                while pre_read < offset {
                    let to_read = std::cmp::min(pre_buf.len() as u64, offset - pre_read) as usize;
                    match pre_f.read(&mut pre_buf[..to_read]).await {
                        Ok(0) => break,
                        Ok(n) => {
                            digest_ctx.update(&pre_buf[..n]);
                            pre_read += n as u64;
                        }
                        Err(_) => break,
                    }
                }
            }
        }
        upload.bytes_committed.store(offset, std::sync::atomic::Ordering::SeqCst);

        let mut buffered_file = tokio::io::BufWriter::with_capacity(chunk_size, file);
        let mut body_bytes_read = offset;

        // Process leftover bytes already read alongside HTTP headers, bounded strictly to remaining expected bytes
        if !leftover.is_empty() && (total_file_bytes == 0 || body_bytes_read < target_end_offset) {
            let max_take = if total_file_bytes > 0 {
                std::cmp::min(leftover.len() as u64, target_end_offset - body_bytes_read) as usize
            } else {
                leftover.len()
            };
            if max_take > 0 {
                if let Err(e) = buffered_file.write_all(&leftover[..max_take]).await {
                    *upload.writer_error.lock().await = Some(format!("write_error: {e}"));
                    upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
                    upload.writer_done.notify_waiters();
                    let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
                    return;
                }
                digest_ctx.update(&leftover[..max_take]);
                body_bytes_read += max_take as u64;
                upload.bytes_committed.store(body_bytes_read, std::sync::atomic::Ordering::SeqCst);
            }
        }

        // Bounded producer-consumer channel: decouples high-speed socket reads from disk writes + hashing.
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);
        let bytes_committed_writer = upload.bytes_committed.clone();
        let initial_committed = body_bytes_read;

        let writer_handle = tokio::spawn(async move {
            let mut file = buffered_file;
            let mut digest = digest_ctx;
            let mut written_total = initial_committed;
            while let Some(chunk) = rx.recv().await {
                if let Err(e) = file.write_all(&chunk).await {
                    return Err(format!("Disk write error: {e}"));
                }
                digest.update(&chunk);
                written_total += chunk.len() as u64;
                bytes_committed_writer.store(written_total, std::sync::atomic::Ordering::SeqCst);
            }
            if let Err(e) = file.flush().await {
                return Err(format!("Disk flush error: {e}"));
            }
            let inner = file.into_inner();
            if let Err(e) = inner.sync_all().await {
                return Err(format!("Disk sync error: {e}"));
            }
            drop(inner);
            Ok(hex_encode(digest.finish().as_ref()))
        });
        *upload.abort_handle.lock().await = Some(writer_handle.abort_handle());

        let mut speed_estimator = RollingSpeedEstimator::new(1.5);
        let mut last_progress_emit = std::time::Instant::now();
        let mut last_emitted_total = offset;

        while (total_file_bytes == 0 && content_length.is_none()) || body_bytes_read < target_end_offset {
            if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            while upload.is_paused.load(std::sync::atomic::Ordering::SeqCst) {
                if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                upload.pause_notify.notified().await;
            }
            if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }

            let to_read = if total_file_bytes > 0 || content_length.is_some() {
                std::cmp::min(chunk_size as u64, target_end_offset - body_bytes_read) as usize
            } else {
                chunk_size
            };
            if to_read == 0 {
                break;
            }
            let mut buf = vec![0u8; to_read];
            let n = tokio::select! {
                read_res = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buf)) => {
                    match read_res {
                        Ok(Ok(0)) => break,
                        Ok(Ok(n)) => n,
                        Ok(Err(_)) | Err(_) => break,
                    }
                }
                _ = upload.cancel_notify.notified() => {
                    break;
                }
            };
            buf.truncate(n);
            body_bytes_read += n as u64;
            upload.last_activity_ms.store(now_epoch_ms(), std::sync::atomic::Ordering::SeqCst);

            if tx.send(buf).await.is_err() {
                break;
            }

            let now = std::time::Instant::now();
            if body_bytes_read == offset + (n as u64) || now.duration_since(last_progress_emit).as_secs_f64() >= 0.25 {
                let is_p = upload.is_paused.load(std::sync::atomic::Ordering::SeqCst);
                let speed = if is_p { 0 } else { speed_estimator.update(body_bytes_read, now) };
                upload.current_speed.store(speed, std::sync::atomic::Ordering::SeqCst);
                let progress = if total_file_bytes > 0 {
                    (body_bytes_read as f64 / total_file_bytes as f64).min(0.99)
                } else {
                    0.99
                };
                let eta = if !is_p && speed > 0 && total_file_bytes > body_bytes_read {
                    Some((total_file_bytes - body_bytes_read) / speed)
                } else {
                    None
                };

                if let Some(ref a) = self.app {
                    let _ = a.emit("coudrop-progress", TransferProgress {
                        transfer_id: Some(upload.transfer_id.clone()),
                        name: upload.name.clone(),
                        bytes_read: body_bytes_read,
                        total_bytes: total_file_bytes,
                        progress,
                        speed_bytes_per_sec: Some(speed),
                        time_remaining_seconds: eta,
                        direction: Some("receive".to_string()),
                        is_paused: Some(is_p),
                    });
                }
                last_progress_emit = now;
                last_emitted_total = body_bytes_read;
            }
        }

        drop(tx); // EOF to writer

        let writer_res = writer_handle.await;
        *upload.abort_handle.lock().await = None;

        if !upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst)
            && (total_file_bytes == 0 || body_bytes_read >= total_file_bytes)
            && (body_bytes_read > last_emitted_total || total_file_bytes == 0)
        {
            let speed = speed_estimator.update(body_bytes_read, std::time::Instant::now());
            upload.current_speed.store(speed, std::sync::atomic::Ordering::SeqCst);
            if let Some(ref a) = self.app {
                let _ = a.emit("coudrop-progress", TransferProgress {
                    transfer_id: Some(upload.transfer_id.clone()),
                    name: upload.name.clone(),
                    bytes_read: body_bytes_read,
                    total_bytes: total_file_bytes,
                    progress: 0.99,
                    speed_bytes_per_sec: Some(speed),
                    time_remaining_seconds: Some(0),
                    direction: Some("receive".to_string()),
                    is_paused: Some(false),
                });
            }
        }

        if upload.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = tokio::fs::remove_file(&upload.temp_path).await;
            upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
            upload.writer_done.notify_waiters();
            return;
        }

        match writer_res {
            Ok(Ok(hash_str)) => {
                if total_file_bytes > 0 && body_bytes_read < total_file_bytes {
                    eprintln!(
                        "[coudrop-server] Upload stream interrupted: received {}/{} bytes (preserving partial temp file for resume)",
                        body_bytes_read, total_file_bytes
                    );
                    let resp = format!(
                        "HTTP/1.1 400 Bad Request\r\nX-Coudrop-Error: incomplete_stream\r\nX-Coudrop-Committed-Offset: {}\r\nConnection: close\r\n\r\n",
                        upload.bytes_committed.load(std::sync::atomic::Ordering::SeqCst)
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.flush().await;
                } else {
                    *upload.completed_sha256.lock().await = Some(hash_str.clone());
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nX-Coudrop-Sha256: {}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        hash_str
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.flush().await;
                }
            }
            Ok(Err(err)) => {
                eprintln!("[coudrop-server] Writer error for upload {}: {}", transfer_id, err);
                *upload.writer_error.lock().await = Some(err);
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
            }
            Err(e) => {
                eprintln!("[coudrop-server] Writer task failed for upload {}: {}", transfer_id, e);
                *upload.writer_error.lock().await = Some(format!("writer_panicked: {e}"));
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
            }
        }
        upload.writer_finished.store(true, std::sync::atomic::Ordering::SeqCst);
        upload.writer_done.notify_waiters();
    }

    async fn handle_download<S>(
        &self,
        mut stream: S,
        transfer_id: &str,
        token: &str,
        offset: u64,
    ) where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send,
    {
        let download = {
            let downloads = self.active_downloads.lock().await;
            match downloads.get(transfer_id).cloned() {
                Some(d) => d,
                None => {
                    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n").await;
                    return;
                }
            }
        };

        if !crate::phone_link::hub::constant_eq(download.token.as_bytes(), token.as_bytes()) {
            eprintln!("[coudrop-server] 403 Forbidden on download: token mismatch for {}", transfer_id);
            let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n").await;
            return;
        }

        download.started.store(true, std::sync::atomic::Ordering::SeqCst);
        *download.aborted_reason.lock().await = None;
        download.bytes_sent.store(offset, std::sync::atomic::Ordering::SeqCst);
        download.last_activity_ms.store(now_epoch_ms(), std::sync::atomic::Ordering::SeqCst);

        if download.size > 0 && offset > download.size {
            let _ = stream.write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\n\r\n").await;
            return;
        }

        let mut file = match tokio::fs::File::open(&download.path).await {
            Ok(f) => f,
            Err(e) => {
                eprintln!("[coudrop-server] Error opening file {:?}: {}", download.path, e);
                let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n").await;
                return;
            }
        };

        if download.size > 0 && offset == download.size {
            download.body_completed.store(true, std::sync::atomic::Ordering::SeqCst);
            let resp_header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 0\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(resp_header.as_bytes()).await;
            let _ = stream.flush().await;
            return;
        }

        if offset > 0 {
            if file.seek(std::io::SeekFrom::Start(offset)).await.is_err() {
                let _ = stream.write_all(b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\n\r\n").await;
                return;
            }
        }

        let remaining = download.size.saturating_sub(offset);
        let chunk_size = adaptive_chunk_size(remaining);

        let resp_header = if offset > 0 {
            let last_byte = download.size.saturating_sub(1);
            format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                remaining, offset, last_byte, download.size
            )
        } else {
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n",
                remaining
            )
        };

        if stream.write_all(resp_header.as_bytes()).await.is_err() {
            return;
        }

        let mut buffered_file = tokio::io::BufReader::with_capacity(chunk_size, file);
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(4);

        let dl_for_reader = download.clone();
        let dl_path = download.path.clone();
        let reader_handle = tokio::spawn(async move {
            let mut digest_ctx = ring::digest::Context::new(&SHA256);
            if offset > 0 && dl_path.exists() {
                if let Ok(mut pre_f) = tokio::fs::File::open(&dl_path).await {
                    let mut pre_buf = vec![0u8; 512 * 1024];
                    let mut pre_read = 0u64;
                    while pre_read < offset {
                        let to_read = std::cmp::min(pre_buf.len() as u64, offset - pre_read) as usize;
                        match pre_f.read(&mut pre_buf[..to_read]).await {
                            Ok(0) => break,
                            Ok(n) => {
                                digest_ctx.update(&pre_buf[..n]);
                                pre_read += n as u64;
                            }
                            Err(_) => break,
                        }
                    }
                }
            }

            let mut read_total = 0u64;
            while read_total < remaining {
                if dl_for_reader.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                while dl_for_reader.is_paused.load(std::sync::atomic::Ordering::SeqCst) {
                    if dl_for_reader.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                        break;
                    }
                    dl_for_reader.pause_notify.notified().await;
                }
                if dl_for_reader.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }

                let to_read = std::cmp::min(chunk_size as u64, remaining - read_total) as usize;
                let mut buf = vec![0u8; to_read];
                let n = match buffered_file.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(_) => break,
                };
                buf.truncate(n);
                digest_ctx.update(&buf);
                read_total += n as u64;
                if tx.send(buf).await.is_err() {
                    break;
                }
            }
            hex_encode(digest_ctx.finish().as_ref())
        });
        *download.abort_handle.lock().await = Some(reader_handle.abort_handle());

        let mut bytes_sent = 0u64;
        let mut speed_estimator = RollingSpeedEstimator::new(1.5);
        let mut last_progress_emit = std::time::Instant::now();
        let mut last_emitted_total = offset;

        while let Some(chunk) = rx.recv().await {
            if download.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }
            while download.is_paused.load(std::sync::atomic::Ordering::SeqCst) {
                if download.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                    break;
                }
                download.pause_notify.notified().await;
            }
            if download.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
                break;
            }

            let n = chunk.len() as u64;
            let write_ok = tokio::select! {
                res = tokio::time::timeout(std::time::Duration::from_secs(8), stream.write_all(&chunk)) => {
                    match res {
                        Ok(Ok(())) => true,
                        Ok(Err(_)) => {
                            *download.aborted_reason.lock().await = Some("connection_interrupted".to_string());
                            false
                        }
                        Err(_) => {
                            *download.aborted_reason.lock().await = Some("connection_timeout".to_string());
                            false
                        }
                    }
                }
                _ = download.cancel_notify.notified() => false,
            };
            if !write_ok {
                break;
            }
            bytes_sent += n;
            let total_sent = offset + bytes_sent;
            download.bytes_sent.store(total_sent, std::sync::atomic::Ordering::SeqCst);
            download.last_activity_ms.store(now_epoch_ms(), std::sync::atomic::Ordering::SeqCst);

            let now = std::time::Instant::now();
            if bytes_sent == n || now.duration_since(last_progress_emit).as_secs_f64() >= 0.25 {
                let is_p = download.is_paused.load(std::sync::atomic::Ordering::SeqCst);
                let speed = if is_p { 0 } else { speed_estimator.update(bytes_sent, now) };
                download.current_speed.store(speed, std::sync::atomic::Ordering::SeqCst);
                let progress = if download.size > 0 {
                    (total_sent as f64 / download.size as f64).min(0.99)
                } else {
                    0.99
                };
                let eta = if !is_p && speed > 0 && remaining > bytes_sent {
                    Some((remaining - bytes_sent) / speed)
                } else {
                    None
                };

                if let Some(ref a) = self.app {
                    let _ = a.emit("coudrop-progress", TransferProgress {
                        transfer_id: Some(download.transfer_id.clone()),
                        name: download.name.clone(),
                        bytes_read: total_sent,
                        total_bytes: download.size,
                        progress,
                        speed_bytes_per_sec: Some(speed),
                        time_remaining_seconds: eta,
                        direction: Some("send".to_string()),
                        is_paused: Some(is_p),
                    });
                }
                last_progress_emit = now;
                last_emitted_total = total_sent;
            }
        }

        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), stream.flush()).await;
        let _ = tokio::time::timeout(std::time::Duration::from_secs(2), stream.shutdown()).await;

        *download.abort_handle.lock().await = None;

        if download.is_cancelled.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = reader_handle.await;
            return;
        }

        let total_sent = offset + bytes_sent;
        if bytes_sent < remaining {
            let mut aborted = download.aborted_reason.lock().await;
            if aborted.is_none() {
                *aborted = Some("connection_interrupted".to_string());
            }
        }
        if (bytes_sent >= remaining) && (total_sent > last_emitted_total || download.size == 0) {
            let speed = speed_estimator.update(bytes_sent, std::time::Instant::now());
            download.current_speed.store(speed, std::sync::atomic::Ordering::SeqCst);
            if let Some(ref a) = self.app {
                let _ = a.emit("coudrop-progress", TransferProgress {
                    transfer_id: Some(download.transfer_id.clone()),
                    name: download.name.clone(),
                    bytes_read: total_sent,
                    total_bytes: download.size,
                    progress: 0.99,
                    speed_bytes_per_sec: Some(speed),
                    time_remaining_seconds: Some(0),
                    direction: Some("send".to_string()),
                    is_paused: Some(false),
                });
            }
        }

        let hash_str = reader_handle.await.unwrap_or_default();
        if bytes_sent >= remaining {
            download.body_completed.store(true, std::sync::atomic::Ordering::SeqCst);
            if !hash_str.is_empty() {
                *download.completed_sha256.lock().await = Some(hash_str);
            }
        }
    }
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

// ── Unit Tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_token_is_32_hex_chars() {
        let tok = generate_token();
        assert_eq!(tok.len(), 32, "token must be exactly 32 hex characters");
        assert!(tok.chars().all(|c| c.is_ascii_hexdigit()), "token must be hex");
    }

    #[test]
    fn base64_encode_known_vector() {
        assert_eq!(base64_encode(b"Man"), "TWFu");
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(&[0x00]), "AA==");
    }

    #[test]
    fn base64_decode_round_trip() {
        let original = b"Hello, Coucou file transfer over TLS! \x00\x01\x02\xff\xfe";
        let encoded = base64_encode(original);
        let decoded = base64_decode(&encoded).expect("valid base64");
        assert_eq!(decoded, original);
    }

    #[test]
    fn test_adaptive_chunk_size_scaling() {
        assert_eq!(adaptive_chunk_size(10 * 1024 * 1024), 256 * 1024); // < 16 MB -> 256 KiB
        assert_eq!(adaptive_chunk_size(64 * 1024 * 1024), 512 * 1024); // 16 MB - 128 MB -> 512 KiB
        assert_eq!(adaptive_chunk_size(500 * 1024 * 1024), 1024 * 1024); // > 128 MB -> 1 MiB
        assert_eq!(adaptive_chunk_size(5 * 1024 * 1024 * 1024), 1024 * 1024); // 5 GB -> 1 MiB
    }

    #[test]
    fn test_rolling_speed_estimator_smoothing() {
        let mut est = RollingSpeedEstimator::new(1.5);
        let start = std::time::Instant::now();

        // Single sample: speed is 0
        assert_eq!(est.update(1000, start), 0);

        // Advance 0.5s with 50 MB
        let t1 = start + std::time::Duration::from_millis(500);
        let speed1 = est.update(50 * 1024 * 1024, t1);
        assert!(speed1 > 90_000_000, "speed should be around 100 MB/s");

        // Advance another 0.5s with another 50 MB (total 100 MB in 1.0s)
        let t2 = start + std::time::Duration::from_millis(1000);
        let speed2 = est.update(100 * 1024 * 1024, t2);
        assert!(speed2 > 90_000_000 && speed2 < 110_000_000);
    }

    #[tokio::test]
    async fn test_dataserver_upload_download() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        assert!(port > 0);

        let temp_dir = std::env::temp_dir().join(format!("coudrop_test_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);

        let upload_temp = temp_dir.join("test_upload.tmp");
        let token = "test_token_1234567890abcdef".to_string();
        let payload = b"CouDrop high-performance binary streaming payload! Testing Wi-Fi 6 optimization.";

        // Register upload
        let hash_future = server
            .register_upload(
                "transfer_test_1".to_string(),
                "file.bin".to_string(),
                upload_temp.clone(),
                token.clone(),
                payload.len() as u64,
                "".to_string(),
            )
            .await;

        // Connect and send HTTP POST with raw binary stream
        let mut client = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
        let req = format!(
            "POST /coudrop/v2/upload/transfer_test_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            port, token, payload.len()
        );
        client.write_all(req.as_bytes()).await.unwrap();
        client.write_all(payload).await.unwrap();
        client.flush().await.unwrap();

        let mut resp = Vec::new();
        client.read_to_end(&mut resp).await.unwrap();
        let resp_str = String::from_utf8_lossy(&resp);
        assert!(resp_str.contains("200 OK"));

        // Verify written file matches payload
        let written = std::fs::read(&upload_temp).unwrap();
        assert_eq!(written, payload);

        // Verify incremental sha256
        let computed = hash_future.lock().await.clone().unwrap();
        assert!(!computed.is_empty());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_dataserver_concurrent_upload_rejected_with_409() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        let temp_dir = std::env::temp_dir().join(format!("coudrop_concurrent_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);

        let upload_temp = temp_dir.join("concurrent.tmp");
        let token = "tok_concurrent_1234567890abcdef".to_string();
        server
            .register_upload(
                "tx_conc_1".to_string(),
                "video.mp4".to_string(),
                upload_temp.clone(),
                token.clone(),
                1024,
                String::new(),
            )
            .await;

        // Client 1 opens streaming POST and holds upload lock without finishing body
        let mut client1 = TcpStream::connect(("127.0.0.1", port)).await.expect("c1 connect");
        let req1 = format!(
            "POST /coudrop/v2/upload/tx_conc_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n",
            port, token
        );
        client1.write_all(req1.as_bytes()).await.unwrap();
        client1.write_all(&vec![b'A'; 64]).await.unwrap();
        client1.flush().await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;

        // Client 2 attempts concurrent POST on same transferId -> must receive 409 Conflict
        let mut client2 = TcpStream::connect(("127.0.0.1", port)).await.expect("c2 connect");
        let req2 = format!(
            "POST /coudrop/v2/upload/tx_conc_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nContent-Length: 1024\r\nConnection: close\r\n\r\n",
            port, token
        );
        client2.write_all(req2.as_bytes()).await.unwrap();
        client2.flush().await.unwrap();

        let mut resp2 = Vec::new();
        client2.read_to_end(&mut resp2).await.unwrap();
        let resp2_str = String::from_utf8_lossy(&resp2);
        assert!(resp2_str.contains("409 Conflict"), "expected 409 Conflict, got: {resp2_str}");

        drop(client1);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_dataserver_resumable_upload_offset_and_status_endpoint() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        let temp_dir = std::env::temp_dir().join(format!("coudrop_resume_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);

        let upload_temp = temp_dir.join("resumed.tmp");
        let token = "tok_resume_1234567890abcdef1234".to_string();
        let mut payload = vec![0u8; 4096];
        for (i, b) in payload.iter_mut().enumerate() {
            *b = (i % 251) as u8;
        }
        let mut expected_ctx = ring::digest::Context::new(&SHA256);
        expected_ctx.update(&payload);
        let expected_sha = hex_encode(expected_ctx.finish().as_ref());

        let hash_future = server
            .register_upload(
                "tx_resume_1".to_string(),
                "movie.mp4".to_string(),
                upload_temp.clone(),
                token.clone(),
                payload.len() as u64,
                expected_sha.clone(),
            )
            .await;

        // 1. Interrupted upload: claims Content-Length 4096 but disconnects after 1500 bytes
        {
            let mut client1 = TcpStream::connect(("127.0.0.1", port)).await.expect("c1");
            let req1 = format!(
                "POST /coudrop/v2/upload/tx_resume_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                port, token, payload.len()
            );
            client1.write_all(req1.as_bytes()).await.unwrap();
            client1.write_all(&payload[..1500]).await.unwrap();
            client1.flush().await.unwrap();
            client1.shutdown().await.unwrap();

            let mut resp1 = Vec::new();
            client1.read_to_end(&mut resp1).await.unwrap();
            let s1 = String::from_utf8_lossy(&resp1);
            assert!(s1.contains("400 Bad Request") && s1.contains("incomplete_stream"), "got: {s1}");
        }

        // 2. Query /coudrop/v2/status/{id}
        let mut st_client = TcpStream::connect(("127.0.0.1", port)).await.expect("status");
        let st_req = format!(
            "GET /coudrop/v2/status/tx_resume_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nConnection: close\r\n\r\n",
            port, token
        );
        st_client.write_all(st_req.as_bytes()).await.unwrap();
        st_client.flush().await.unwrap();
        let mut st_resp = Vec::new();
        st_client.read_to_end(&mut st_resp).await.unwrap();
        let st_str = String::from_utf8_lossy(&st_resp);
        assert!(st_str.contains("\"offset\":1500"), "status must report committed offset 1500, got: {st_str}");
        assert!(st_str.contains("\"completed\":false"));

        // 3. Resume remaining bytes from offset=1500 with Content-Length = 4096 - 1500
        let remaining = &payload[1500..];
        let mut client2 = TcpStream::connect(("127.0.0.1", port)).await.expect("c2");
        let req2 = format!(
            "POST /coudrop/v2/upload/tx_resume_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nX-Coudrop-Offset: 1500\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            port, token, remaining.len()
        );
        client2.write_all(req2.as_bytes()).await.unwrap();
        client2.write_all(remaining).await.unwrap();
        client2.flush().await.unwrap();

        let mut resp2 = Vec::new();
        client2.read_to_end(&mut resp2).await.unwrap();
        let s2 = String::from_utf8_lossy(&resp2);
        assert!(s2.contains("200 OK"), "resumed upload should return 200 OK, got: {s2}");

        assert_eq!(std::fs::read(&upload_temp).unwrap(), payload);
        let computed = hash_future.lock().await.clone().unwrap();
        assert_eq!(computed, expected_sha, "resumed full-file SHA-256 must match");

        // 4. Record final completed status and verify /status reflects terminal completed state
        server
            .record_final_status(
                "tx_resume_1",
                token.clone(),
                "completed",
                payload.len() as u64,
                payload.len() as u64,
                Some(expected_sha.clone()),
                None,
            )
            .await;
        let _ = server.remove_upload("tx_resume_1").await;

        let mut st2 = TcpStream::connect(("127.0.0.1", port)).await.expect("status2");
        st2.write_all(st_req.as_bytes()).await.unwrap();
        st2.flush().await.unwrap();
        let mut st2_resp = Vec::new();
        st2.read_to_end(&mut st2_resp).await.unwrap();
        let st2_str = String::from_utf8_lossy(&st2_resp);
        assert!(st2_str.contains("\"completed\":true"), "got: {st2_str}");
        assert!(st2_str.contains(&expected_sha));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_dataserver_download_range_boundary() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        let temp_dir = std::env::temp_dir().join(format!("coudrop_dl_range_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);
        let file_path = temp_dir.join("sample.bin");
        let payload = b"0123456789";
        std::fs::write(&file_path, payload).unwrap();

        let token = "tok_dl_range_1234567890abcdef".to_string();
        server
            .register_download("tx_dl_1".to_string(), "sample.bin".to_string(), file_path.clone(), token.clone(), payload.len() as u64)
            .await;

        // Exact end offset returns 200 OK empty instead of invalid Content-Range 10-9/10
        let mut c_eof = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req_eof = format!(
            "GET /coudrop/v2/download/tx_dl_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nRange: bytes=10-\r\nConnection: close\r\n\r\n",
            port, token
        );
        c_eof.write_all(req_eof.as_bytes()).await.unwrap();
        c_eof.flush().await.unwrap();
        let mut r_eof = Vec::new();
        c_eof.read_to_end(&mut r_eof).await.unwrap();
        let s_eof = String::from_utf8_lossy(&r_eof);
        assert!(s_eof.contains("200 OK") && s_eof.contains("Content-Length: 0"), "got: {s_eof}");

        // Out-of-bounds offset returns 416
        let mut c_oob = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let req_oob = format!(
            "GET /coudrop/v2/download/tx_dl_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-Coudrop-Token: {}\r\nRange: bytes=99-\r\nConnection: close\r\n\r\n",
            port, token
        );
        c_oob.write_all(req_oob.as_bytes()).await.unwrap();
        c_oob.flush().await.unwrap();
        let mut r_oob = Vec::new();
        c_oob.read_to_end(&mut r_oob).await.unwrap();
        assert!(String::from_utf8_lossy(&r_oob).contains("416 Range Not Satisfiable"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    struct MemSecrets(std::sync::Mutex<std::collections::HashMap<String, String>>);
    impl crate::phone_link::pairing::SecretStore for MemSecrets {
        fn get(&self, key: &str) -> Option<String> {
            self.0.lock().unwrap().get(key).cloned()
        }
        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            self.0.lock().unwrap().insert(key.to_string(), value.to_string());
            Ok(())
        }
    }

    #[tokio::test]
    async fn test_dataserver_rejects_plaintext_when_tls_configured() {
        let store = MemSecrets(std::sync::Mutex::new(std::collections::HashMap::new()));
        let identity = crate::phone_link::pairing::load_or_create_identity(&store).expect("identity");
        let acceptor = crate::phone_link::server::tls_acceptor(&identity).expect("acceptor");
        let server = DataServer::start(None, 0, Some(acceptor)).await.expect("start tls server");
        let port = server.port();

        let mut plain = TcpStream::connect(("127.0.0.1", port)).await.expect("tcp connect");
        plain
            .write_all(b"GET /coudrop/v2/status/tx_1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        plain.flush().await.unwrap();
        let mut resp = Vec::new();
        match plain.read_to_end(&mut resp).await {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset || e.kind() == std::io::ErrorKind::ConnectionAborted => {}
            Err(e) => panic!("unexpected socket error on rejected plaintext stream: {e}"),
        }
        assert!(resp.is_empty(), "plaintext request must be rejected cleanly with zero HTTP response bytes, got: {:?}", String::from_utf8_lossy(&resp));
    }

    #[tokio::test]
    async fn test_dataserver_revoke_all_invalidates_active_and_recent_tokens() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        let temp_dir = std::env::temp_dir().join(format!("coudrop_revoke_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);
        let dl_file = temp_dir.join("dl.bin");
        std::fs::write(&dl_file, b"secret-data").unwrap();
        let ul_tmp = temp_dir.join(".coudrop_ul.tmp");

        server
            .register_download("tx_dl_rev".to_string(), "dl.bin".to_string(), dl_file, "tok_dl".to_string(), 11)
            .await;
        server
            .register_upload("tx_ul_rev".to_string(), "ul.bin".to_string(), ul_tmp, "tok_ul".to_string(), 11, String::new())
            .await;
        server
            .record_final_status("tx_done_rev", "tok_done".to_string(), "completed", 11, 11, Some("abc".to_string()), None)
            .await;

        server.revoke_all().await;

        for (req, label) in [
            (format!("GET /coudrop/v2/download/tx_dl_rev HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Coudrop-Token: tok_dl\r\nConnection: close\r\n\r\n"), "download"),
            (format!("GET /coudrop/v2/status/tx_ul_rev HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Coudrop-Token: tok_ul\r\nConnection: close\r\n\r\n"), "upload status"),
            (format!("GET /coudrop/v2/status/tx_done_rev HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Coudrop-Token: tok_done\r\nConnection: close\r\n\r\n"), "recent status"),
        ] {
            let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            c.write_all(req.as_bytes()).await.unwrap();
            c.flush().await.unwrap();
            let mut resp = Vec::new();
            c.read_to_end(&mut resp).await.unwrap();
            let s = String::from_utf8_lossy(&resp);
            assert!(s.contains("404 Not Found"), "{label} must be 404 after revoke_all, got: {s}");
        }
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn test_dataserver_abort_failed_download_marks_failed_and_clears_active() {
        let server = DataServer::start(None, 0, None).await.expect("start server");
        let port = server.port();
        let temp_dir = std::env::temp_dir().join(format!("coudrop_abort_dl_{}", port));
        let _ = std::fs::create_dir_all(&temp_dir);
        let dl_file = temp_dir.join("abort.bin");
        std::fs::write(&dl_file, b"payload").unwrap();

        let tok = "tok_dl_abort_123456".to_string();
        server
            .register_download("tx_dl_abort".to_string(), "abort.bin".to_string(), dl_file, tok.clone(), 7)
            .await;

        assert!(server.abort_failed_download("tx_dl_abort", "connection_interrupted").await);
        assert!(!server.abort_failed_download("tx_dl_abort", "connection_interrupted").await);

        let mut c = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let st_req = format!(
            "GET /coudrop/v2/status/tx_dl_abort HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-Coudrop-Token: {tok}\r\nConnection: close\r\n\r\n"
        );
        c.write_all(st_req.as_bytes()).await.unwrap();
        c.flush().await.unwrap();
        let mut resp = Vec::new();
        c.read_to_end(&mut resp).await.unwrap();
        let s = String::from_utf8_lossy(&resp);
        assert!(s.contains("\"status\":\"failed\""), "status must be failed, got: {s}");
        assert!(s.contains("\"error\":\"connection_interrupted\""), "got: {s}");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
