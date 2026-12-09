// Remote Voice Command bridge for Coucou Mobile (capability: "voice").
//
// Lets an authenticated phone inspect Local AI / Claude / Codex readiness,
// switch desktop's active voice provider, cancel an active remote run, and
// dispatch real desktop actions through `voice::executor::run_cowork_loop`.
//
// Security invariants:
//   * Only accessible after authenticated pairing & capability negotiation ("voice").
//   * API keys, OAuth tokens, and local OS secrets never leave Desktop.
//   * Tool execution passes through Desktop `policy::check_tool_policy` and
//     `SecretRegistry::from_os_keyring()`, plus Island/Phone biometric approval gates.
//   * Logs record only request state and counts, never raw commands or secrets.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, Mutex as AsyncMutex};
use tokio::task::AbortHandle;

use crate::companion_ai::CancellationToken;
use crate::coudrop::server::base64_decode;
use crate::local_chat::{self, ToolSupport};
use crate::settings::{self, Settings};
use crate::voice::brain;
use crate::voice::capabilities;
use crate::voice::desktop_native;
use crate::voice::executor::{
    run_cowork_loop_with_mission, spoken_error_message, spoken_text,
    ExecutionControl, ExecutionMode, ExecutionProgress, TurnContext, VoiceSession,
};
use crate::voice::path_guard::record_full_pc_audit;
use crate::voice::policy::{self, CapabilityDomain};
use crate::voice::provider::{ReadinessState, TaskState, VoiceMessage, VoiceProviderId};
use crate::voice::router::VoiceRouter;
use crate::{log, speech, Shared};

use super::hub::Out;
use super::server::MAX_LINE;

pub const MAX_TEXT_CHARS: usize = 4000;
pub const MAX_RUNS: usize = 15;
pub const RATE_WINDOW_MS: u64 = 10 * 60 * 1000;
const MAX_ID: usize = 64;
const MAX_STEPS: usize = 16;
const MAX_FILES: usize = 24;
const MAX_WAV_BYTES: usize = 6 * 1024 * 1024;
const MAX_CACHE_ENTRIES: usize = 12;

struct ActiveRun {
    token: u64,
    id: String,
    conn: u64,
    provider: VoiceProviderId,
    mode: ExecutionMode,
    cancel: CancellationToken,
    control: ExecutionControl,
    abort: AbortHandle,
}

struct PendingAudioUpload {
    id: String,
    conn: u64,
    b64_chunks: Vec<String>,
    approx_bytes: usize,
}

#[derive(Default)]
struct Gate {
    running: Option<ActiveRun>,
    runs: VecDeque<u64>,
    next_token: u64,
    last_snapshot: Option<Value>,
    completed_cache: HashMap<String, Value>,
    completed_order: VecDeque<String>,
    pending_audio: Option<PendingAudioUpload>,
}

struct Slot {
    link: Arc<VoiceLink>,
    token: u64,
    turn_owner: u64,
}

impl Drop for Slot {
    fn drop(&mut self) {
        {
            let mut g = self.link.gate.lock().unwrap();
            if g.running.as_ref().is_some_and(|r| r.token == self.token) {
                g.running = None;
            }
        }
        crate::voice::release_turn_slot(self.turn_owner);
    }
}

pub struct VoiceLink {
    app: AppHandle,
    gate: Mutex<Gate>,
    session: Arc<AsyncMutex<VoiceSession>>,
}

impl VoiceLink {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self {
            app,
            gate: Mutex::new(Gate::default()),
            session: Arc::new(AsyncMutex::new(VoiceSession::default())),
        })
    }

    pub fn enabled(&self) -> bool {
        true
    }

    pub fn shutdown(&self) {
        let prev = {
            let mut g = self.gate.lock().unwrap();
            g.running.take()
        };
        if let Some(run) = prev {
            run.cancel.cancel();
            run.abort.abort();
        }
        if let Ok(mut sess) = self.session.try_lock() {
            sess.reset();
        }
    }

    pub fn cancel_conn(&self, conn: u64) {
        let matched = {
            let mut g = self.gate.lock().unwrap();
            if g.running.as_ref().is_some_and(|r| r.conn == conn) {
                g.running.take()
            } else {
                None
            }
        };
        if let Some(run) = matched {
            run.cancel.cancel();
            run.abort.abort();
        }
    }

    pub fn handle(self: &Arc<Self>, conn: u64, tx: &mpsc::Sender<Out>, msg: &Value, now: u64) {
        match msg["type"].as_str() {
            Some("voiceProviders") => self.send_providers(tx, true),
            Some("voiceSetProvider") => self.set_provider(tx, msg),
            Some("voiceSetMode") => self.set_mode(tx, msg),
            Some("voiceSetFullPcAccess") => self.set_full_pc_access(tx, msg),
            Some("voiceCancel") => self.cancel_run(tx, msg),
            Some("voicePause") => self.set_paused(tx, msg, true),
            Some("voiceResume") => self.set_paused(tx, msg, false),
            Some("voiceEmergencyStop") => self.emergency_stop(tx, msg),
            Some("voiceSync") => self.sync_state(tx),
            Some("voiceTranscribe") => self.transcribe_oneshot(tx, msg),
            Some("voiceTranscribeStart") => self.transcribe_start(conn, tx, msg),
            Some("voiceTranscribeChunk") => self.transcribe_chunk(conn, msg),
            Some("voiceTranscribeFinish") => self.transcribe_finish(conn, tx, msg),
            Some("voiceRun") => self.start_run(conn, tx, msg, now),
            _ => {}
        }
    }

    fn record_snapshot(&self, snap: Value, is_terminal: bool) {
        let mut g = self.gate.lock().unwrap();
        g.last_snapshot = Some(snap.clone());
        if is_terminal {
            if let Some(id) = snap["id"].as_str().map(str::to_string) {
                if !g.completed_cache.contains_key(&id) {
                    g.completed_order.push_back(id.clone());
                }
                g.completed_cache.insert(id, snap);
                while g.completed_order.len() > MAX_CACHE_ENTRIES {
                    if let Some(old) = g.completed_order.pop_front() {
                        g.completed_cache.remove(&old);
                    }
                }
            }
        }
    }

    fn settings(&self) -> Settings {
        self.app.state::<Shared>().settings.lock().unwrap().clone()
    }

    fn send_providers(self: &Arc<Self>, tx: &mpsc::Sender<Out>, live_probe: bool) {
        let app = self.app.clone();
        let tx = tx.clone();
        tokio::spawn(async move {
            let settings = app.state::<Shared>().settings.lock().unwrap().clone();
            let payload = providers_payload(&settings, live_probe).await;
            let _ = tx.send(fit_line(payload)).await;
        });
    }

    fn set_provider(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        let raw = msg["provider"].as_str().unwrap_or("");
        let Some(provider_id) = parse_provider_exact(raw) else {
            self.send_providers(tx, false);
            return;
        };
        let updated = {
            let shared = self.app.state::<Shared>();
            let mut current = shared.settings.lock().unwrap();
            current.voice_provider = provider_id.as_str().to_string();
            if let Err(err) = settings::save(&current) {
                log::line(format!("phone link: could not save voice provider: {err}"));
            }
            current.clone()
        };
        let _ = self.app.emit("settings-changed", updated);
        crate::voice::emit_status(&self.app);
        log::line(format!("phone link: voice provider -> {}", provider_id.as_str()));
        self.send_providers(tx, true);
    }

    fn set_mode(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        let raw = msg["mode"].as_str().unwrap_or("");
        let mode = ExecutionMode::from_str_lossy(raw);
        let updated = {
            let shared = self.app.state::<Shared>();
            let mut current = shared.settings.lock().unwrap();
            current.voice_execution_mode = mode.as_str().to_string();
            if let Err(err) = settings::save(&current) {
                log::line(format!("phone link: could not save voice execution mode: {err}"));
            }
            current.clone()
        };
        let _ = self.app.emit("settings-changed", updated);
        log::line(format!("phone link: voice executionMode -> {}", mode.as_str()));
        self.send_providers(tx, false);
    }

    fn set_full_pc_access(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        let enable = msg["enabled"].as_bool().unwrap_or(false);
        let duration_mode = match msg["durationMode"].as_str().unwrap_or("session").trim() {
            "timed_15m" => "timed_15m",
            "timed_1h" => "timed_1h",
            _ => "session",
        };
        if !enable {
            let updated = {
                let shared = self.app.state::<Shared>();
                let mut current = shared.settings.lock().unwrap();
                current.revoke_full_pc_access();
                if let Err(err) = settings::save(&current) {
                    log::line(format!("phone link: could not save revoked fullPcAccess: {err}"));
                }
                current.clone()
            };
            record_full_pc_audit("mobile_revoke", "full_pc_access", true, "policy", "Revoked from phone");
            let _ = self.app.emit("settings-changed", updated);
            self.send_providers(tx, false);
            return;
        }

        let app = self.app.clone();
        let link = self.clone();
        let tx_c = tx.clone();
        let dur_owned = duration_mode.to_string();
        tokio::spawn(async move {
            let summary = format!("Enable Full PC Access ({dur_owned}) requested from mobile");
            let approved = policy::request_island_approval(
                &app,
                "coucou-voice",
                "full-pc-consent",
                "",
                "full_pc_access",
                &summary,
                None,
            )
            .await;
            if approved {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let expires_at_ms = match dur_owned.as_str() {
                    "timed_15m" => Some(now_ms.saturating_add(15 * 60_000)),
                    "timed_1h" => Some(now_ms.saturating_add(60 * 60_000)),
                    _ => None,
                };
                let updated = {
                    let shared = app.state::<Shared>();
                    let mut current = shared.settings.lock().unwrap();
                    current.full_pc_access.enabled = true;
                    current.full_pc_access.duration_mode = dur_owned.clone();
                    current.full_pc_access.expires_at_ms = expires_at_ms;
                    if let Err(err) = settings::save(&current) {
                        log::line(format!("phone link: could not save fullPcAccess: {err}"));
                    }
                    current.clone()
                };
                record_full_pc_audit("mobile_enable", "full_pc_access", true, "policy", &dur_owned);
                let _ = app.emit("settings-changed", updated);
            } else {
                record_full_pc_audit("mobile_enable", "full_pc_access", false, "policy", "Denied on desktop");
            }
            link.send_providers(&tx_c, false);
        });
    }

    fn cancel_run(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        let Some(id) = valid_id(msg["id"].as_str()) else { return };
        let matched = {
            let mut g = self.gate.lock().unwrap();
            if g.running.as_ref().is_some_and(|r| r.id == id) {
                g.running.take()
            } else {
                None
            }
        };
        if let Some(run) = matched {
            run.cancel.cancel();
            run.control.set_paused(false);
            run.abort.abort();
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": run.id,
                "provider": run.provider.as_str(),
                "mode": run.mode.as_str(),
                "state": "cancelled",
                "stepText": "Cancelled from phone",
                "acted": false,
                "spokenText": "Cancelled.",
                "displayText": "Cancelled."
            });
            self.record_snapshot(snap.clone(), true);
            let _ = tx.try_send(fit_line(snap));
            let _ = self.app.emit("voice-bridge-task", json!({ "active": false }));
        }
    }

    fn set_paused(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value, pause: bool) {
        let id_opt = valid_id(msg["id"].as_str());
        let info = {
            let g = self.gate.lock().unwrap();
            g.running.as_ref().and_then(|r| {
                if id_opt.is_none_or(|id| id == r.id) {
                    r.control.set_paused(pause);
                    Some((r.id.clone(), r.provider, r.mode))
                } else {
                    None
                }
            })
        };
        if let Some((id, provider, mode)) = info {
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": id,
                "provider": provider.as_str(),
                "mode": mode.as_str(),
                "state": if pause { "paused" } else { "executing" },
                "stepText": if pause { "Paused from phone" } else { "Resumed from phone" },
            });
            self.record_snapshot(snap.clone(), false);
            let _ = tx.try_send(fit_line(snap));
            let _ = self.app.emit("voice-bridge-task", json!({ "active": true, "paused": pause, "mode": mode.as_str() }));
        }
    }

    pub async fn providers_line(&self) -> String {
        let settings = self.settings();
        let payload = providers_payload(&settings, false).await;
        serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into())
    }

    pub fn cancel_all_emergency(&self) -> Option<String> {
        let matched = {
            let mut g = self.gate.lock().unwrap();
            g.pending_audio = None;
            g.running.take()
        };
        let run = matched?;
        run.cancel.cancel();
        run.control.set_paused(false);
        run.abort.abort();
        let snap = json!({
            "type": "voiceTaskUpdate",
            "id": run.id,
            "provider": run.provider.as_str(),
            "mode": run.mode.as_str(),
            "state": "cancelled",
            "stepText": "Emergency stop activated",
            "acted": false,
            "spokenText": "Emergency stop activated.",
            "displayText": "Emergency stop activated."
        });
        self.record_snapshot(snap.clone(), true);
        let _ = self.app.emit("voice-bridge-task", json!({ "active": false }));
        serde_json::to_string(&snap).ok()
    }

    fn emergency_stop(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        crate::voice::cancel_desktop_emergency(&self.app);
        let matched = {
            let mut g = self.gate.lock().unwrap();
            g.pending_audio = None;
            g.running.take()
        };
        if let Some(run) = matched {
            run.cancel.cancel();
            run.control.set_paused(false);
            run.abort.abort();
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": run.id,
                "provider": run.provider.as_str(),
                "mode": run.mode.as_str(),
                "state": "cancelled",
                "stepText": "Emergency stop activated",
                "acted": false,
                "spokenText": "Emergency stop activated.",
                "displayText": "Emergency stop activated."
            });
            self.record_snapshot(snap.clone(), true);
            let _ = tx.try_send(fit_line(snap));
        } else if let Some(id) = valid_id(msg["id"].as_str()) {
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": id,
                "state": "cancelled",
                "acted": false,
                "spokenText": "Emergency stop activated.",
                "displayText": "Emergency stop activated."
            });
            self.record_snapshot(snap.clone(), true);
            let _ = tx.try_send(fit_line(snap));
        }
        let _ = self.app.emit("voice-bridge-task", json!({ "active": false }));
    }

    fn sync_state(&self, tx: &mpsc::Sender<Out>) {
        let snap = {
            let g = self.gate.lock().unwrap();
            g.last_snapshot.clone()
        };
        if let Some(s) = snap {
            let _ = tx.try_send(fit_line(s));
        } else {
            let _ = tx.try_send(fit_line(json!({
                "type": "voiceTaskUpdate",
                "id": "sync",
                "state": "idle",
                "acted": false
            })));
        }
    }

    fn transcribe_oneshot(self: &Arc<Self>, tx: &mpsc::Sender<Out>, msg: &Value) {
        let Some(id) = valid_id(msg["id"].as_str()).map(str::to_string) else { return };
        let b64 = msg["wavBase64"].as_str().unwrap_or("").to_string();
        if b64.is_empty() {
            let _ = tx.try_send(fit_line(json!({
                "type": "voiceTranscriptResult",
                "id": id,
                "ok": false,
                "error": "No audio payload received."
            })));
            return;
        }
        let tx_c = tx.clone();
        tokio::spawn(async move {
            let res = tokio::task::spawn_blocking(move || transcribe_wav_base64(&b64)).await;
            let payload = match res {
                Ok(Ok(text)) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": true, "text": text }),
                Ok(Err(err)) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": false, "error": err }),
                Err(e) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": false, "error": format!("Transcription failed: {e}") }),
            };
            let _ = tx_c.send(fit_line(payload)).await;
        });
    }

    fn transcribe_start(&self, conn: u64, tx: &mpsc::Sender<Out>, msg: &Value) {
        let Some(id) = valid_id(msg["id"].as_str()).map(str::to_string) else { return };
        let mut g = self.gate.lock().unwrap();
        g.pending_audio = Some(PendingAudioUpload {
            id,
            conn,
            b64_chunks: Vec::new(),
            approx_bytes: 0,
        });
        let _ = tx;
    }

    fn transcribe_chunk(&self, conn: u64, msg: &Value) {
        let Some(id) = valid_id(msg["id"].as_str()) else { return };
        let data = msg["data"].as_str().unwrap_or("");
        if data.is_empty() {
            return;
        }
        let mut g = self.gate.lock().unwrap();
        if let Some(p) = g.pending_audio.as_mut().filter(|p| p.conn == conn && p.id == id) {
            if p.approx_bytes.saturating_add(data.len()) <= MAX_WAV_BYTES * 2 {
                p.approx_bytes += data.len();
                p.b64_chunks.push(data.to_string());
            }
        }
    }

    fn transcribe_finish(self: &Arc<Self>, conn: u64, tx: &mpsc::Sender<Out>, msg: &Value) {
        let Some(id) = valid_id(msg["id"].as_str()).map(str::to_string) else { return };
        let pending = {
            let mut g = self.gate.lock().unwrap();
            if g.pending_audio.as_ref().is_some_and(|p| p.conn == conn && p.id == id) {
                g.pending_audio.take()
            } else {
                None
            }
        };
        let Some(upload) = pending else {
            let _ = tx.try_send(fit_line(json!({
                "type": "voiceTranscriptResult",
                "id": id,
                "ok": false,
                "error": "No pending audio stream matched."
            })));
            return;
        };
        let combined = upload.b64_chunks.concat();
        let tx_c = tx.clone();
        tokio::spawn(async move {
            let res = tokio::task::spawn_blocking(move || transcribe_wav_base64(&combined)).await;
            let payload = match res {
                Ok(Ok(text)) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": true, "text": text }),
                Ok(Err(err)) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": false, "error": err }),
                Err(e) => json!({ "type": "voiceTranscriptResult", "id": id, "ok": false, "error": format!("Transcription failed: {e}") }),
            };
            let _ = tx_c.send(fit_line(payload)).await;
        });
    }

    fn start_run(self: &Arc<Self>, conn: u64, tx: &mpsc::Sender<Out>, msg: &Value, now: u64) {
        let Some(id) = valid_id(msg["id"].as_str()) else { return };
        let text = msg["text"].as_str().unwrap_or("").trim();
        let requested_provider = msg["provider"].as_str().and_then(parse_provider_exact);
        let base_settings = self.settings();
        let provider_id = requested_provider.unwrap_or_else(|| VoiceRouter::provider_id(&base_settings));
        let mode = msg["mode"]
            .as_str()
            .map(ExecutionMode::from_str_lossy)
            .unwrap_or_else(|| ExecutionMode::from_str_lossy(&base_settings.voice_execution_mode));

        {
            let g = self.gate.lock().unwrap();
            if let Some(cached) = g.completed_cache.get(id) {
                let _ = tx.try_send(fit_line(cached.clone()));
                return;
            }
            if g.running.as_ref().is_some_and(|r| r.id == id) {
                if let Some(snap) = &g.last_snapshot {
                    let _ = tx.try_send(fit_line(snap.clone()));
                }
                return;
            }
        }

        let send_fail = |code: &str| {
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": id,
                "provider": provider_id.as_str(),
                "mode": mode.as_str(),
                "state": "failed",
                "acted": false,
                "errorReason": code,
                "spokenText": code,
                "displayText": code
            });
            self.record_snapshot(snap.clone(), true);
            let _ = tx.try_send(fit_line(snap));
        };

        if text.is_empty() {
            return send_fail("Nothing to run.");
        }
        if text.chars().count() > MAX_TEXT_CHARS {
            return send_fail("Command is too long.");
        }

        let (token, turn_owner) = {
            let mut g = self.gate.lock().unwrap();
            if g.running.is_some() {
                drop(g);
                return send_fail("Another voice task is currently running.");
            }
            while g.runs.front().is_some_and(|&t| now.saturating_sub(t) >= RATE_WINDOW_MS) {
                g.runs.pop_front();
            }
            if g.runs.len() >= MAX_RUNS {
                drop(g);
                return send_fail("Too many voice commands right now. Try again shortly.");
            }
            let Some(turn_owner) = crate::voice::try_acquire_turn_slot() else {
                drop(g);
                return send_fail("Desktop voice assistant is currently running.");
            };
            g.runs.push_back(now);
            g.next_token += 1;
            (g.next_token, turn_owner)
        };

        let cancel = CancellationToken::new();
        let control = ExecutionControl::new();
        let link = self.clone();
        let tx_c = tx.clone();
        let id_owned = id.to_string();
        let text_owned = text.to_string();
        let cancel_task = cancel.clone();
        let control_task = control.clone();
        let slot = Slot { link: link.clone(), token, turn_owner };

        let join = tokio::spawn(async move {
            let _slot = slot;
            execute_remote_voice(
                &link,
                &tx_c,
                &id_owned,
                text_owned,
                provider_id,
                mode,
                cancel_task,
                control_task,
            )
            .await;
        });

        let mut g = self.gate.lock().unwrap();
        g.running = Some(ActiveRun {
            token,
            id: id.to_string(),
            conn,
            provider: provider_id,
            mode,
            cancel,
            control,
            abort: join.abort_handle(),
        });
    }
}

#[allow(clippy::too_many_arguments)]
async fn execute_remote_voice(
    link: &VoiceLink,
    tx: &mpsc::Sender<Out>,
    id: &str,
    text: String,
    provider_id: VoiceProviderId,
    mode: ExecutionMode,
    cancel: CancellationToken,
    control: ExecutionControl,
) {
    let mut settings = link.settings();
    settings.voice_provider = provider_id.as_str().to_string();
    settings.voice_execution_mode = mode.as_str().to_string();

    let send_update = |v: Value, is_terminal: bool| {
        link.record_snapshot(v.clone(), is_terminal);
        let _ = tx.try_send(fit_line(v));
    };

    let _ = link.app.emit(
        "voice-bridge-task",
        json!({ "active": true, "id": id, "mode": mode.as_str(), "provider": provider_id.as_str() }),
    );
    crate::voice::emit_voice_session_lifecycle(Some(&link.app), "UserPromptSubmit", &id, None, Some(&text));

    send_update(
        json!({
            "type": "voiceTaskUpdate",
            "id": id,
            "provider": provider_id.as_str(),
            "mode": mode.as_str(),
            "state": "planning",
            "stepText": format!("Preparing {} ({}) on desktop", provider_label(provider_id), mode.as_str()),
            "steps": [format!("Preparing {} ({}) on desktop", provider_label(provider_id), mode.as_str())]
        }),
        false,
    );

    let router = VoiceRouter::default();
    let adapter = router.adapter(provider_id);
    let readiness = adapter.check_readiness(&settings, true).await;
    if !matches!(readiness.state, ReadinessState::Ready | ReadinessState::Loading) {
        let msg = readiness.summary.clone();
        let detail = readiness.detail.clone().unwrap_or_else(|| msg.clone());
        send_update(
            json!({
                "type": "voiceTaskUpdate",
                "id": id,
                "provider": provider_id.as_str(),
                "mode": mode.as_str(),
                "state": "failed",
                "acted": false,
                "errorReason": detail,
                "spokenText": msg,
                "displayText": msg
            }),
            true,
        );
        crate::voice::emit_voice_session_lifecycle(Some(&link.app), "StopFailure", &id, None, Some(&msg));
        let _ = link.app.emit("voice-bridge-task", json!({ "active": false }));
        return;
    }

    let is_local = provider_id == VoiceProviderId::Local;
    let extra_domains = capabilities::enabled_optional_domains(&settings, is_local);
    let _ = desktop_native::capture_preferred_target();
    let env_note = active_window_note();

    let (cache_key, initial_ts, ctx_hint, thinking_hint, vision_hint) = if is_local {
        let preferred_rt = settings.resolved_voice_local_runtime();
        let Some(server) = local_chat::resolve_server(&settings, &preferred_rt) else {
            let msg = "No local AI server is configured on desktop.";
            send_update(
                json!({
                    "type": "voiceTaskUpdate",
                    "id": id,
                    "provider": provider_id.as_str(),
                    "mode": mode.as_str(),
                    "state": "failed",
                    "acted": false,
                    "errorReason": msg,
                    "spokenText": msg,
                    "displayText": msg
                }),
                true,
            );
            crate::voice::emit_voice_session_lifecycle(Some(&link.app), "StopFailure", &id, None, Some(msg));
            let _ = link.app.emit("voice-bridge-task", json!({ "active": false }));
            return;
        };
        let model = local_chat::effective_model_for(&settings, &server, &settings.voice_local_model);
        let key = format!("{}:{}:{}", server.id, server.url, model);
        let probe = local_chat::probe_runtime(&server, (!model.is_empty()).then_some(model.as_str())).await;
        let matched = probe.models.iter().find(|m| m.id == model);
        (
            key,
            matched.map(|m| m.tool_support).unwrap_or(ToolSupport::Unknown),
            matched.and_then(|m| m.context_window),
            matched.and_then(|m| m.thinking_capable),
            matched.and_then(|m| m.vision_capable).unwrap_or(false),
        )
    } else {
        (
            format!("voice:{}", provider_id.as_str()),
            ToolSupport::Supported,
            None,
            None,
            true,
        )
    };

    let has_web = provider_id == VoiceProviderId::Claude
        || provider_id == VoiceProviderId::Codex
        || extra_domains.contains(&CapabilityDomain::WebFetch)
        || extra_domains.contains(&CapabilityDomain::Browser);
    let intent = capabilities::classify_intent(&text, &settings, is_local);

    let system_with_tools = brain::system_prompt_full(
        "",
        true,
        has_web,
        vision_hint,
        &extra_domains,
        &env_note,
        intent.category,
        mode,
    );
    let system_chat_only = brain::system_prompt_with_env("", false, has_web, &[], &env_note);

    let mut sess = link.session.lock().await;
    let prev_len = sess.messages().len();
    let reply = run_cowork_loop_with_mission(
        &link.app,
        adapter,
        &mut sess,
        &text,
        TurnContext {
            settings: &settings,
            system_prompt_with_tools: &system_with_tools,
            system_prompt_chat_only: &system_chat_only,
            model_cache_key: &cache_key,
            initial_tool_support: initial_ts,
            context_window_hint: ctx_hint,
            thinking_capable_hint: thinking_hint,
            cancel,
        },
        mode,
        control,
        |prog: ExecutionProgress| {
            // Stream non-terminal step progress live to Phone and Desktop Hub
            if matches!(
                prog.state.as_str(),
                "completed" | "failed" | "cancelled" | "partially_completed"
            ) {
                return;
            }
            let flat_steps: Vec<String> = prog
                .steps
                .iter()
                .map(|s| format!("{} · {}", s.status.as_str(), s.title))
                .take(MAX_STEPS)
                .collect();
            let snap = json!({
                "type": "voiceTaskUpdate",
                "id": id,
                "provider": provider_id.as_str(),
                "mode": prog.mode.as_str(),
                "state": prog.state,
                "stepText": prog.active_step.clone().or(prog.observation.clone()).unwrap_or_default(),
                "steps": flat_steps,
                "planSteps": prog.steps,
                "filesModified": prog.modified_files,
            });
            link.record_snapshot(snap.clone(), false);
            let _ = tx.try_send(fit_line(snap));
        },
    )
    .await;

    let new_msgs = if prev_len <= sess.messages().len() {
        &sess.messages()[prev_len..]
    } else {
        sess.messages()
    };

    let mut steps = summarize_steps(new_msgs, provider_id);
    if let Some(ref plan) = reply.plan {
        let planned_lines: Vec<String> = plan
            .steps
            .iter()
            .map(|s| format!("{} · {}", s.status.as_str(), s.title))
            .take(MAX_STEPS)
            .collect();
        if !planned_lines.is_empty() {
            steps = planned_lines;
        }
    }
    let files_modified = if !reply.modified_files.is_empty() {
        reply.modified_files.clone()
    } else {
        extract_modified_files(new_msgs)
    };
    let generated_prompt = reply
        .generated_prompt
        .clone()
        .or_else(|| extract_generated_prompt(&text, new_msgs, &reply.text));

    let state = match reply.final_state {
        TaskState::Cancelled => "cancelled",
        TaskState::Failed => "failed",
        TaskState::Paused => "paused",
        TaskState::PartiallyCompleted => "partially_completed",
        TaskState::Completed | _ => "completed",
    };

    let display_text = if !reply.text.trim().is_empty() {
        reply.text.clone()
    } else if let Some(ref err) = reply.error {
        spoken_error_message(provider_id, err)
    } else if reply.acted {
        "Done.".to_string()
    } else {
        "Finished.".to_string()
    };

    let spoken = if reply.error.is_some() && reply.text.trim().is_empty() {
        display_text.clone()
    } else {
        let clean = spoken_text(&display_text);
        if clean.trim().is_empty() { display_text.clone() } else { clean }
    };

    log::line(format!(
        "phone link: voice completed provider={} mode={} state={state} acted={} steps={} files={}",
        provider_id.as_str(),
        mode.as_str(),
        reply.acted,
        steps.len(),
        files_modified.len()
    ));

    let mut final_msg = json!({
        "type": "voiceTaskUpdate",
        "id": id,
        "provider": provider_id.as_str(),
        "mode": mode.as_str(),
        "state": state,
        "acted": reply.acted,
        "spokenText": spoken,
        "displayText": display_text,
        "filesModified": files_modified,
        "steps": steps,
    });
    if let Some(ref plan) = reply.plan {
        final_msg["planSteps"] = serde_json::to_value(&plan.steps).unwrap_or(Value::Null);
    }
    if let Some(prompt) = generated_prompt {
        final_msg["generatedPrompt"] = Value::String(prompt);
    }
    if state == "failed" {
        final_msg["errorReason"] = Value::String(display_text.clone());
    }
    send_update(final_msg, true);
    let _ = link.app.emit("voice-bridge-task", json!({ "active": false }));
}

async fn providers_payload(settings: &Settings, live_probe: bool) -> Value {
    let router = VoiceRouter::default();
    let active = VoiceRouter::provider_id(settings);
    let mut items = Vec::with_capacity(3);
    for id in [VoiceProviderId::Local, VoiceProviderId::Claude, VoiceProviderId::Codex] {
        let r = router.adapter(id).check_readiness(settings, live_probe).await;
        let profile = r.models.iter().find(|m| m.id == r.model).map(|m| m.capability_profile());
        items.push(json!({
            "id": id.as_str(),
            "label": provider_label(id),
            "ready": matches!(r.state, ReadinessState::Ready),
            "state": r.summary,
            "model": r.model,
            "isCloud": r.is_cloud_backed,
            "capabilityProfile": profile,
        }));
    }
    json!({
        "type": "voiceProviders",
        "active": active.as_str(),
        "executionMode": ExecutionMode::from_str_lossy(&settings.voice_execution_mode).as_str(),
        "providers": items,
        "fullPcAccess": {
            "enabled": settings.is_full_pc_access_active(),
            "durationMode": settings.full_pc_access.duration_mode,
            "expiresAtMs": settings.full_pc_access.expires_at_ms,
        },
    })
}

pub fn decode_wav_to_16k_mono(wav_bytes: &[u8]) -> Result<Vec<f32>, String> {
    if wav_bytes.len() < 44 || &wav_bytes[0..4] != b"RIFF" || &wav_bytes[8..12] != b"WAVE" {
        return Err("Invalid WAV header (expected RIFF/WAVE).".into());
    }
    let mut pos = 12usize;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;
    let mut pcm_data: Option<&[u8]> = None;

    while pos + 8 <= wav_bytes.len() {
        let chunk_id = &wav_bytes[pos..pos + 4];
        let chunk_len = u32::from_le_bytes([
            wav_bytes[pos + 4],
            wav_bytes[pos + 5],
            wav_bytes[pos + 6],
            wav_bytes[pos + 7],
        ]) as usize;
        let data_start = pos + 8;
        let data_end = data_start.saturating_add(chunk_len).min(wav_bytes.len());
        if chunk_id == b"fmt " && data_start + 16 <= data_end {
            let fmt = u16::from_le_bytes([wav_bytes[data_start], wav_bytes[data_start + 1]]);
            if fmt != 1 {
                return Err(format!("Unsupported WAV audio format {fmt} (PCM required)."));
            }
            channels = u16::from_le_bytes([wav_bytes[data_start + 2], wav_bytes[data_start + 3]]);
            sample_rate = u32::from_le_bytes([
                wav_bytes[data_start + 4],
                wav_bytes[data_start + 5],
                wav_bytes[data_start + 6],
                wav_bytes[data_start + 7],
            ]);
            bits_per_sample = u16::from_le_bytes([wav_bytes[data_start + 14], wav_bytes[data_start + 15]]);
        } else if chunk_id == b"data" {
            pcm_data = Some(&wav_bytes[data_start..data_end]);
        }
        // WAV chunks pad to even byte boundaries
        pos = data_start.saturating_add(chunk_len + (chunk_len % 2));
        if pos <= data_start {
            break;
        }
    }

    let raw = pcm_data.ok_or_else(|| "WAV is missing 'data' chunk.".to_string())?;
    if bits_per_sample != 16 || !matches!(channels, 1 | 2) || sample_rate < 8000 || sample_rate > 96000 {
        return Err("Unsupported WAV parameters (expected 16-bit mono/stereo 8–96 kHz PCM).".into());
    }
    let ch = channels as usize;
    let frame_bytes = ch * 2;
    let mut mono = Vec::with_capacity(raw.len() / frame_bytes);
    for frame in raw.chunks_exact(frame_bytes) {
        if ch == 1 {
            mono.push(i16::from_le_bytes([frame[0], frame[1]]) as f32 / 32768.0);
        } else {
            let l = i16::from_le_bytes([frame[0], frame[1]]) as f32 / 32768.0;
            let r = i16::from_le_bytes([frame[2], frame[3]]) as f32 / 32768.0;
            mono.push((l + r) * 0.5);
        }
    }
    if mono.len() < (sample_rate as usize / 4) {
        return Err("Audio recording is too short to transcribe.".into());
    }
    if sample_rate == speech::SAMPLE_RATE {
        return Ok(mono);
    }
    let mut resampler = speech::audio::Resampler::new(sample_rate);
    let mut out = Vec::new();
    resampler.process(&mono, &mut out);
    Ok(out)
}

fn transcribe_wav_base64(b64: &str) -> Result<String, String> {
    let wav = base64_decode(b64)?;
    if wav.len() > MAX_WAV_BYTES {
        return Err("Audio upload exceeds 6 MB limit.".into());
    }
    let samples = decode_wav_to_16k_mono(&wav)?;
    let Some(t) = speech::transcribe(&samples) else {
        return Err("Local speech engine (Parakeet) is not downloaded yet on Desktop.".into());
    };
    Ok(t.text.trim().to_string())
}

fn active_window_note() -> String {
    let Some(win) = desktop_native::foreground_window_context() else {
        return String::new();
    };
    let app = win.process_name.trim();
    let title = win.title.trim();
    if app.is_empty() && title.is_empty() {
        return String::new();
    }
    format!("Active desktop window: app={app} title=\"{title}\"")
}

pub fn parse_provider_exact(raw: &str) -> Option<VoiceProviderId> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "local" => Some(VoiceProviderId::Local),
        "claude" | "anthropic" => Some(VoiceProviderId::Claude),
        "codex" => Some(VoiceProviderId::Codex),
        _ => None,
    }
}

fn provider_label(id: VoiceProviderId) -> &'static str {
    match id {
        VoiceProviderId::Local => "Local AI",
        VoiceProviderId::Claude => "Claude",
        VoiceProviderId::Codex => "Codex",
    }
}

fn valid_id(raw: Option<&str>) -> Option<&str> {
    raw.filter(|i| {
        !i.is_empty()
            && i.len() <= MAX_ID
            && i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

pub fn summarize_steps(messages: &[VoiceMessage], provider: VoiceProviderId) -> Vec<String> {
    let mut out = vec![format!("Provider: {}", provider_label(provider))];
    for m in messages {
        if let VoiceMessage::AssistantToolCalls { tool_calls, .. } = m {
            for tc in tool_calls {
                let target = tc
                    .arguments
                    .get("path")
                    .or_else(|| tc.arguments.get("file_path"))
                    .or_else(|| tc.arguments.get("app"))
                    .or_else(|| tc.arguments.get("name"))
                    .or_else(|| tc.arguments.get("command"))
                    .or_else(|| tc.arguments.get("url"))
                    .and_then(Value::as_str)
                    .map(|s| {
                        let base = Path::new(s)
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or(s);
                        base.chars().take(48).collect::<String>()
                    });
                let step = match target {
                    Some(t) if !t.trim().is_empty() => format!("{} · {}", tc.name, t.trim()),
                    _ => tc.name.clone(),
                };
                if out.last().map(String::as_str) != Some(step.as_str()) {
                    out.push(step);
                }
                if out.len() >= MAX_STEPS {
                    return out;
                }
            }
        }
    }
    out
}

pub fn extract_modified_files(messages: &[VoiceMessage]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    for m in messages {
        if let VoiceMessage::AssistantToolCalls { tool_calls, .. } = m {
            for tc in tool_calls {
                if !matches!(
                    tc.name.as_str(),
                    "fs_write" | "fs_edit_patch" | "fs_mkdir" | "fs_move" | "fs_copy" | "fs_delete" | "git_commit"
                ) {
                    continue;
                }
                for key in ["path", "file_path", "to_path"] {
                    if let Some(p) = tc.arguments.get(key).and_then(Value::as_str) {
                        if let Some(name) = Path::new(p).file_name().and_then(|n| n.to_str()) {
                            let clean: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
                            if !clean.is_empty() {
                                seen.insert(clean);
                            }
                        }
                    }
                }
            }
        }
    }
    seen.into_iter().take(MAX_FILES).collect()
}

pub fn extract_generated_prompt(
    user_text: &str,
    messages: &[VoiceMessage],
    reply_text: &str,
) -> Option<String> {
    for m in messages {
        if let VoiceMessage::AssistantToolCalls { tool_calls, .. } = m {
            for tc in tool_calls {
                if matches!(
                    tc.name.as_str(),
                    "desktop_type" | "desktop_type_text" | "desktop_paste" | "clipboard_write"
                ) {
                    if let Some(t) = tc.arguments.get("text").and_then(Value::as_str) {
                        let trimmed = t.trim();
                        if trimmed.chars().count() >= 32 {
                            return Some(trimmed.chars().take(MAX_TEXT_CHARS).collect());
                        }
                    }
                }
            }
        }
    }
    let lower = user_text.to_ascii_lowercase();
    let asks_prompt = lower.contains("prompt")
        || lower.contains("antigravity")
        || lower.contains("write a detailed")
        || lower.contains("draft");
    if !asks_prompt {
        return None;
    }
    if let Some(start) = reply_text.find("```") {
        let after = &reply_text[start + 3..];
        let body = after.split_once('\n').map(|(_, rest)| rest).unwrap_or(after);
        if let Some(end) = body.find("```") {
            let block = body[..end].trim();
            if block.chars().count() >= 24 {
                return Some(block.chars().take(MAX_TEXT_CHARS).collect());
            }
        }
    }
    let clean = reply_text.trim();
    if clean.chars().count() >= 48 {
        Some(clean.chars().take(MAX_TEXT_CHARS).collect())
    } else {
        None
    }
}

fn fit_line(mut v: Value) -> Out {
    loop {
        let s = v.to_string();
        if s.len() < MAX_LINE - 1024 {
            return Out::Line(s.into());
        }
        let shortened = v["displayText"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(512)
            .collect::<String>();
        v["displayText"] = Value::String(shortened);
        if let Some(sp) = v.get("spokenText").and_then(Value::as_str) {
            v["spokenText"] = Value::String(sp.chars().take(256).collect());
        }
        if v.to_string().len() >= MAX_LINE - 1024 {
            v["generatedPrompt"] = Value::Null;
            v["steps"] = json!([]);
            return Out::Line(v.to_string().into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::provider::ToolCallRequest;

    #[test]
    fn parses_known_voice_providers_strictly() {
        assert_eq!(parse_provider_exact("local"), Some(VoiceProviderId::Local));
        assert_eq!(parse_provider_exact("Claude"), Some(VoiceProviderId::Claude));
        assert_eq!(parse_provider_exact("anthropic"), Some(VoiceProviderId::Claude));
        assert_eq!(parse_provider_exact("codex"), Some(VoiceProviderId::Codex));
        assert_eq!(parse_provider_exact("unknown"), None);
    }

    #[test]
    fn summarizes_steps_and_files_safely() {
        let msgs = vec![
            VoiceMessage::AssistantToolCalls {
                text: String::new(),
                tool_calls: vec![
                    ToolCallRequest {
                        id: "1".into(),
                        name: "open_app".into(),
                        arguments: json!({ "name": "Visual Studio Code" }),
                    },
                    ToolCallRequest {
                        id: "2".into(),
                        name: "fs_write".into(),
                        arguments: json!({ "path": "C:\\repo\\src\\App.tsx" }),
                    },
                ],
            },
        ];
        let steps = summarize_steps(&msgs, VoiceProviderId::Claude);
        assert_eq!(steps[0], "Provider: Claude");
        assert!(steps.iter().any(|s| s.contains("open_app") && s.contains("Visual Studio Code")));
        assert_eq!(extract_modified_files(&msgs), vec!["App.tsx".to_string()]);
    }

    #[test]
    fn extracts_generated_prompt_from_typing_tool_or_code_block() {
        let msgs = vec![VoiceMessage::AssistantToolCalls {
            text: String::new(),
            tool_calls: vec![ToolCallRequest {
                id: "1".into(),
                name: "desktop_type".into(),
                arguments: json!({ "text": "Build an Apple-grade settings screen with grouped rows and dark tokens." }),
            }],
        }];
        let p = extract_generated_prompt("write a prompt in antigravity", &msgs, "Done.");
        assert!(p.unwrap().contains("Apple-grade settings screen"));

        let fenced = "Here is the prompt:\n```md\nRefactor auth flow with token refresh guards and unit tests.\n```";
        let p2 = extract_generated_prompt("draft a prompt", &[], fenced);
        assert_eq!(p2.as_deref(), Some("Refactor auth flow with token refresh guards and unit tests."));
    }

    #[test]
    fn decodes_16k_mono_wav_cleanly_and_rejects_bad_headers() {
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + 16000).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.extend_from_slice(&32000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.resize(44 + 16000, 0x10);

        let samples = decode_wav_to_16k_mono(&wav).expect("valid wav");
        assert_eq!(samples.len(), 8000);
        assert!(decode_wav_to_16k_mono(b"not-a-wav").is_err());
    }
}
