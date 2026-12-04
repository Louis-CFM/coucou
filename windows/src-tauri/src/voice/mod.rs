// « OK Coucou » on Windows and Linux: say it, then ask anything. Port of the
// Mac's Voice/ (VoiceEngine.swift and its friends).
//
// While it is on, the microphone is open and a cheap energy detector cuts what
// you say into stretches; only a stretch of speech goes to Parakeet, on this
// computer, and only a stretch that starts with « OK Coucou » goes further:
// what you said after it routes to the selected AI provider (Local, Claude, or
// future Codex) — never the raw audio. The pill shows listening, thinking, and
// speaking, and reads answers out loud via the system voice or ElevenLabs.

pub mod agent_prompt;
pub mod brain;
pub mod capabilities;
pub mod claude_adapter;
pub mod codex_adapter;
pub mod desktop_native;
pub mod evidence;
pub mod executor;
pub mod explorer_fs;
pub mod local;
pub mod mcp_host;
pub mod messaging;
pub mod path_guard;
pub mod planner;
pub mod policy;
pub mod provider;
pub mod router;
pub mod tool_repair;
pub mod tools;
pub mod tools_web;
pub mod tools_workspace;
pub mod traces;
pub mod verification;
pub mod wake;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::companion_ai::CancellationToken;
use crate::flow::pill;
use crate::local_chat;
use crate::net;
use crate::settings::Settings;
use crate::speech::{self, audio};

use provider::{VoiceModelInfo, VoiceProviderId, VoiceReadiness};
use router::VoiceRouter;

/// What the pill shows of a conversation.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct VoiceView {
    /// "listening", "thinking", "speaking".
    pub phase: String,
    /// What you said (after « OK Coucou »).
    pub heard: String,
    /// Coucou's answer.
    pub answer: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub listening: bool,
    pub wanted: bool,
    pub speech_ready: bool,
    pub mic: String,
    pub has_claude_key: bool,
    pub readiness: VoiceReadiness,
}

struct Running {
    stop: Arc<AtomicBool>,
}

static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static TURN_CANCEL: Mutex<Option<CancellationToken>> = Mutex::new(None);
static IS_SPEAKING: AtomicBool = AtomicBool::new(false);
static NEXT_TURN_OWNER: AtomicU64 = AtomicU64::new(1);
static ACTIVE_TURN_OWNER: AtomicU64 = AtomicU64::new(0);
static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

/// Acquires the process-wide voice execution slot so Desktop Voice and Mobile
/// VoiceLink never drive OS input concurrently. Returns a unique ownership token.
pub fn try_acquire_turn_slot() -> Option<u64> {
    let owner = NEXT_TURN_OWNER.fetch_add(1, Ordering::SeqCst);
    let owner = if owner == 0 {
        NEXT_TURN_OWNER.fetch_add(1, Ordering::SeqCst)
    } else {
        owner
    };
    ACTIVE_TURN_OWNER
        .compare_exchange(0, owner, Ordering::SeqCst, Ordering::SeqCst)
        .ok()
        .map(|_| owner)
}

/// Releases the voice execution slot only if `owner` still holds it (ABA-safe).
pub fn release_turn_slot(owner: u64) {
    if owner != 0 {
        let _ = ACTIVE_TURN_OWNER.compare_exchange(owner, 0, Ordering::SeqCst, Ordering::SeqCst);
    }
}

pub fn app_handle() -> Option<AppHandle> {
    APP_HANDLE.get().cloned()
}

/// Rust waits on these for the island's answers and the end of speech.
fn pending() -> &'static Mutex<HashMap<u64, mpsc::Sender<String>>> {
    static P: OnceLock<Mutex<HashMap<u64, mpsc::Sender<String>>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// True when the selected AI provider has enough configuration to attempt voice turns.
pub fn has_provider_config(settings: &Settings) -> bool {
    match VoiceRouter::provider_id(settings) {
        VoiceProviderId::Local => {
            let pref = settings.resolved_voice_local_runtime();
            let Some(server) = local_chat::resolve_server(settings, &pref) else {
                return false;
            };
            if net::normalise_server_url(&server.url).is_err() {
                return false;
            }
            !local_chat::effective_model_for(settings, &server, &settings.voice_local_model).is_empty()
        }
        VoiceProviderId::Claude => crate::secrets::present(crate::claude::KEY),
        VoiceProviderId::Codex => !crate::platform::cli_candidates("codex").is_empty(),
    }
}

/// Whether « OK Coucou » can listen: Parakeet must be installed and the active
/// AI provider (Local runtime+model, or Claude key) must be configured.
pub fn requirements_met(app: &AppHandle) -> bool {
    if !speech::is_ready() {
        return false;
    }
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    has_provider_config(&settings)
}

pub async fn compute_voice_status(app: &AppHandle, live_probe: bool) -> VoiceStatus {
    let (wanted, mic) = crate::flow::get(app)
        .map(|f| {
            let p = &f.store.lock().unwrap().prefs;
            (p.voice, p.mic.clone())
        })
        .unwrap_or((false, String::new()));
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    let readiness = VoiceRouter::default().readiness(&settings, live_probe).await;
    VoiceStatus {
        listening: is_listening(),
        wanted,
        speech_ready: speech::is_ready(),
        mic,
        has_claude_key: crate::secrets::present(crate::claude::KEY),
        readiness,
    }
}

pub fn emit_status(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let status = compute_voice_status(&app, false).await;
        let _ = app.emit_to(crate::HUB_LABEL, "voice-status", status);
    });
}

/// Starts or stops listening to follow the preference and provider configuration.
pub fn sync(app: &AppHandle) {
    let _ = APP_HANDLE.set(app.clone());
    let wanted = crate::flow::get(app).is_some_and(|f| f.store.lock().unwrap().prefs.voice);
    let can_run = requirements_met(app);
    let mut running = RUNNING.lock().unwrap();
    match (wanted && can_run, running.is_some()) {
        (true, false) => {
            let stop = Arc::new(AtomicBool::new(false));
            let app2 = app.clone();
            let stop2 = stop.clone();
            std::thread::Builder::new().name("coucou-voice".into()).spawn(move || run(app2, stop2)).ok();
            *running = Some(Running { stop });
            speech::preload();
            crate::log::line("voice: « OK Coucou » listening");
        }
        (false, true) => {
            if let Some(r) = running.take() {
                r.stop.store(true, Ordering::Relaxed);
            }
            cancel_active_turn();
            let _ = app.emit_to(pill::LABEL, "voice-stop", ());
            let dictation = crate::flow::get(app).is_some_and(|f| f.store.lock().unwrap().prefs.enabled);
            if !dictation && !crate::notes::is_recording(app) {
                speech::unload();
            }
            crate::log::line("voice: « OK Coucou » off");
        }
        _ => {}
    }
    drop(running);
    emit_status(app);
    if let Some(link) = app.try_state::<crate::phone_link::PhoneLink>() {
        link.broadcast_voice_providers();
    }
}

fn cancel_active_turn() {
    if let Some(token) = TURN_CANCEL.lock().unwrap().take() {
        token.cancel();
    }
}

/// Clean shutdown when the application exits.
pub fn shutdown(app: &AppHandle) {
    if let Some(r) = RUNNING.lock().unwrap().take() {
        r.stop.store(true, Ordering::Relaxed);
    }
    cancel_active_turn();
    tools_workspace::shutdown_background_processes();
    tauri::async_runtime::spawn(async {
        mcp_host::McpHost::global().shutdown_all().await;
    });
    let _ = app.emit_to(pill::LABEL, "voice-stop", ());
    show(app, None);
}

/// « OK Coucou » is listening (the voice model stays loaded).
pub fn is_listening() -> bool {
    RUNNING.lock().unwrap().is_some()
}

/// Starts again on another microphone.
pub fn restart(app: &AppHandle) {
    if let Some(r) = RUNNING.lock().unwrap().take() {
        r.stop.store(true, Ordering::Relaxed);
    }
    cancel_active_turn();
    sync(app);
}

#[tauri::command]
pub async fn voice_status(app: AppHandle, live: Option<bool>) -> VoiceStatus {
    compute_voice_status(&app, live.unwrap_or(true)).await
}

#[tauri::command]
pub async fn voice_test_connection(app: AppHandle) -> VoiceStatus {
    sync(&app);
    let status = compute_voice_status(&app, true).await;
    let _ = app.emit_to(crate::HUB_LABEL, "voice-status", &status);
    status
}

#[tauri::command]
pub async fn voice_local_models(app: AppHandle) -> Result<Vec<VoiceModelInfo>, String> {
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    VoiceRouter::default()
        .list_models(&settings)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn voice_cancel(app: AppHandle) {
    cancel_active_turn();
    let _ = app.emit_to(pill::LABEL, "voice-stop", ());
    show(&app, None);
}

/// Cancels any active desktop voice turn and raises the global emergency-stop epoch.
/// Called directly by Mobile VoiceLink emergency stop without echoing back into remote runs.
pub fn cancel_desktop_emergency(app: &AppHandle) {
    executor::trigger_emergency_stop();
    cancel_active_turn();
    let _ = app.emit_to(pill::LABEL, "voice-stop", ());
    let _ = app.emit("voice-emergency-stop", ());
    show(app, None);
}

#[tauri::command]
pub fn voice_emergency_stop(app: AppHandle) {
    cancel_desktop_emergency(&app);
    if let Some(link) = app.try_state::<crate::phone_link::PhoneLink>() {
        link.cancel_remote_voice();
    }
}

#[tauri::command]
pub fn voice_capabilities_diagnostics(app: AppHandle) -> capabilities::CapabilityDiagnostics {
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    capabilities::diagnose_environment(&settings)
}

fn show(app: &AppHandle, view: Option<VoiceView>) {
    pill::update(app, |s| s.voice = view);
}

enum Mode {
    /// Waiting for « OK Coucou ».
    Wake,
    /// Heard « OK Coucou » alone: what comes next is the question.
    Command { text: String, until: Instant },
    /// Coucou asked something back: an answer comes without « OK Coucou ».
    FollowUp { until: Instant },
}

fn drain_audio(rx: &mpsc::Receiver<Vec<f32>>) {
    while rx.try_recv().is_ok() {}
}

struct TurnFlightGuard(u64);

impl Drop for TurnFlightGuard {
    fn drop(&mut self) {
        *TURN_CANCEL.lock().unwrap() = None;
        release_turn_slot(self.0);
    }
}

fn dispatch_voice_turn(
    app: &AppHandle,
    brain: &mut brain::Brain,
    rx: &mpsc::Receiver<Vec<f32>>,
    vad: &mut wake::Vad,
    mode: &mut Mode,
    hide_at: &mut Option<Instant>,
    ignore_audio_until: &mut Option<Instant>,
    stop: &AtomicBool,
    question: String,
) -> bool {
    let Some(turn_owner) = try_acquire_turn_slot() else {
        crate::log::line("voice: ignored turn because another desktop or mobile voice task is still in flight");
        return false;
    };
    let _guard = TurnFlightGuard(turn_owner);
    let cancel = CancellationToken::new();
    *TURN_CANCEL.lock().unwrap() = Some(cancel.clone());
    crate::log::line(format!(
        "voice: dispatching command ({} chars)",
        question.chars().count()
    ));
    show(
        app,
        Some(VoiceView {
            phase: "thinking".into(),
            heard: question.clone(),
            answer: String::new(),
        }),
    );
    let (provider_id, reply) = brain.respond(app, &question, cancel);
    drop(_guard);
    drain_audio(rx);

    if stop.load(Ordering::Relaxed) {
        return true;
    }

    if reply.text.is_empty() {
        if matches!(reply.error, Some(provider::AgentError::Cancelled)) {
            crate::log::line(format!("voice[{}]: state={} cancelled", reply.request_id, reply.final_state.as_str()));
            show(app, None);
            return false;
        }
        let shown = if reply.acted {
            crate::i18n::t("Done.")
        } else if let Some(err) = &reply.error {
            crate::log::line(format!(
                "voice[{}]: state={} error={err} provider={:?}",
                reply.request_id, reply.final_state.as_str(), provider_id
            ));
            executor::spoken_error_message(provider_id, err)
        } else {
            crate::i18n::t("Coucou couldn't answer with the selected model.")
        };
        show(
            app,
            Some(VoiceView {
                phase: "speaking".into(),
                heard: question,
                answer: shown.clone(),
            }),
        );
        IS_SPEAKING.store(true, Ordering::SeqCst);
        speak(app, &shown);
        IS_SPEAKING.store(false, Ordering::SeqCst);
        vad.reset();
        drain_audio(rx);
        *ignore_audio_until = Some(Instant::now() + Duration::from_millis(350));
        *hide_at = Some(Instant::now() + Duration::from_secs(5));
        return false;
    }

    let answer = reply.text;
    show(
        app,
        Some(VoiceView {
            phase: "speaking".into(),
            heard: question,
            answer: answer.clone(),
        }),
    );
    IS_SPEAKING.store(true, Ordering::SeqCst);
    speak(app, &answer);
    IS_SPEAKING.store(false, Ordering::SeqCst);
    vad.reset();
    drain_audio(rx);
    *ignore_audio_until = Some(Instant::now() + Duration::from_millis(350));

    if answer.trim_end().ends_with('?') {
        *mode = Mode::FollowUp {
            until: Instant::now() + Duration::from_secs(8),
        };
        vad.hangover = 40;
        show(
            app,
            Some(VoiceView {
                phase: "listening".into(),
                heard: String::new(),
                answer,
            }),
        );
    } else {
        *hide_at = Some(Instant::now() + Duration::from_secs(6));
    }
    false
}

fn run(app: AppHandle, stop: Arc<AtomicBool>) {
    let mic = crate::flow::get(&app).map(|f| f.store.lock().unwrap().prefs.mic.clone()).unwrap_or_default();
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let capture = audio::Capture::start(audio::Source::Mic(if mic.is_empty() { None } else { Some(mic) }), move |s| {
        if !IS_SPEAKING.load(Ordering::Relaxed) {
            let _ = tx.send(s.to_vec());
        }
    });
    let mut capture = match capture {
        Ok(c) => c,
        Err(err) => {
            crate::log::line(format!("voice: microphone: {err}"));
            *RUNNING.lock().unwrap() = None;
            emit_status(&app);
            return;
        }
    };
    let mut vad = wake::Vad::default();
    let mut mode = Mode::Wake;
    let mut brain = brain::Brain::default();
    let mut hide_at: Option<Instant> = None;
    let mut ignore_audio_until: Option<Instant> = None;
    // Silence for the question that follows « OK Coucou » (flow/hush.rs).
    let mut hush: Option<crate::flow::hush::Guard> = None;
    let quiet = || crate::flow::get(&app).is_some_and(|f| f.store.lock().unwrap().prefs.mute_others);

    while !stop.load(Ordering::Relaxed) {
        let asking = matches!(mode, Mode::Command { .. } | Mode::FollowUp { .. });
        if asking && hush.is_none() {
            hush = crate::flow::hush::hush(quiet());
        } else if !asking {
            hush = None;
        }
        let chunk = match rx.recv_timeout(Duration::from_millis(300)) {
            Ok(c) => Some(c),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        let now = Instant::now();
        if hide_at.is_some_and(|t| now > t) {
            hide_at = None;
            show(&app, None);
        }
        let expired_question: Option<String> = match &mode {
            Mode::Command { text, until } if now > *until && !vad.in_speech() => {
                let pending_text = text.trim().to_string();
                mode = Mode::Wake;
                vad.hangover = 25;
                if pending_text.is_empty() {
                    crate::log::line("voice: command listening window expired without follow-up speech");
                    show(&app, None);
                    None
                } else {
                    crate::log::line(format!(
                        "voice: dispatching single-word command after wake window ({} chars)",
                        pending_text.chars().count()
                    ));
                    Some(pending_text)
                }
            }
            Mode::FollowUp { until } if now > *until && !vad.in_speech() => {
                mode = Mode::Wake;
                vad.hangover = 25;
                crate::log::line("voice: follow-up window expired");
                show(&app, None);
                None
            }
            _ => None,
        };
        if let Some(q) = expired_question {
            hush = None;
            if dispatch_voice_turn(
                &app,
                &mut brain,
                &rx,
                &mut vad,
                &mut mode,
                &mut hide_at,
                &mut ignore_audio_until,
                &stop,
                q,
            ) {
                break;
            }
            continue;
        }
        // Dictation, calls, and post-TTS cooldown keep OK Coucou quiet.
        if pill::dictating(&app) || crate::notes::is_recording(&app) || ignore_audio_until.is_some_and(|t| now < t) {
            vad.reset();
            continue;
        }
        let Some(chunk) = chunk else { continue };
        for segment in vad.feed(&chunk) {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            if segment.len() < speech::SAMPLE_RATE as usize * 35 / 100 {
                continue;
            }
            let Some(heard) = speech::transcribe(&segment).map(|t| t.text.trim().to_string()) else {
                continue;
            };
            if heard.is_empty() {
                if !matches!(mode, Mode::Wake) {
                    crate::log::line("voice: heard empty transcript during command/follow-up window");
                }
                continue;
            }
            let question = match &mut mode {
                Mode::Wake => match wake::after_wake(&heard) {
                    Some(rest) => {
                        let wc = crate::flow::text::word_count(&rest);
                        let incomplete = wake::looks_incomplete_clause(&rest);
                        crate::log::line(format!("voice: « OK Coucou » heard (tail_words={wc}, incomplete={incomplete})"));
                        hide_at = None;
                        if wc >= 3 && !incomplete {
                            Some(rest)
                        } else {
                            let window_secs = if wc == 0 { 8 } else { 3 };
                            show(&app, Some(VoiceView { phase: "listening".into(), heard: rest.clone(), answer: String::new() }));
                            mode = Mode::Command { text: rest, until: now + Duration::from_secs(window_secs) };
                            vad.hangover = 52;
                            None
                        }
                    }
                    None => {
                        if wake::has_ok_prefix(&heard) {
                            let words = crate::flow::text::word_count(&heard);
                            crate::log::line(format!("voice: heard ok/hey cue ({words} words) without wake phrase match"));
                        }
                        None
                    }
                },
                Mode::Command { text, .. } => Some(format!("{text} {heard}").trim().to_string()),
                Mode::FollowUp { .. } => Some(heard),
            };
            let Some(question) = question else { continue };
            mode = Mode::Wake;
            vad.hangover = 25;
            hush = None;
            if dispatch_voice_turn(
                &app,
                &mut brain,
                &rx,
                &mut vad,
                &mut mode,
                &mut hide_at,
                &mut ignore_audio_until,
                &stop,
                question,
            ) {
                break;
            }
        }
    }
    IS_SPEAKING.store(false, Ordering::SeqCst);
    cancel_active_turn();
    capture.stop();
    show(&app, None);
}

// ── Speaking ──────────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Say {
    id: u64,
    text: String,
    lang: Option<&'static str>,
    /// ElevenLabs' MP3, base64.
    audio: Option<String>,
    gender: String,
}

/// Says `text` and returns once it is said (or after a sensible time).
fn speak(app: &AppHandle, text: &str) {
    let (output, gender) = crate::flow::get(app)
        .map(|f| {
            let p = &f.store.lock().unwrap().prefs;
            (p.voice_output.clone(), p.voice_gender.clone())
        })
        .unwrap_or_else(|| ("system".into(), "female".into()));
    if output == "off" {
        std::thread::sleep(Duration::from_millis(1200));
        return;
    }
    let audio = if output == "elevenlabs" { elevenlabs(text, &gender).map(|mp3| base64(&mp3)) } else { None };
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    let _ = app.emit_to(pill::LABEL, "voice-say", Say { id, text: text.into(), lang: wake::speech_lang(text), audio, gender });
    let words = crate::flow::text::word_count(text) as u64;
    let _ = rx.recv_timeout(Duration::from_millis(4000 + words * 600));
    pending().lock().unwrap().remove(&id);
}

/// The pill says it has finished speaking (`id`), or the island answers a question.
#[tauri::command]
pub fn voice_done(id: u64, text: Option<String>) {
    if let Some(tx) = pending().lock().unwrap().remove(&id) {
        let _ = tx.send(text.unwrap_or_default());
    }
}

/// Where the webview has no voice (WebKitGTK often): speech-dispatcher or
/// espeak-ng, when installed.
#[tauri::command]
pub async fn voice_say_native(text: String, lang: Option<String>) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "linux")]
        {
            let lang = lang.unwrap_or_default();
            let short = lang.split('-').next().unwrap_or("").to_string();
            if let Some(spd) = crate::platform::find_on_path("spd-say") {
                let mut cmd = std::process::Command::new(spd);
                cmd.arg("-w");
                if !short.is_empty() {
                    cmd.args(["-l", &short]);
                }
                return cmd.arg(&text).status().is_ok_and(|s| s.success());
            }
            if let Some(espeak) = crate::platform::find_on_path("espeak-ng") {
                let mut cmd = std::process::Command::new(espeak);
                if !short.is_empty() {
                    cmd.args(["-v", &short]);
                }
                return cmd.arg(&text).status().is_ok_and(|s| s.success());
            }
            false
        }
        #[cfg(windows)]
        {
            let _ = (text, lang);
            false
        }
    })
    .await
    .unwrap_or(false)
}

/// ElevenLabs' MP3 for `text`, with the user's key; None and the system voice speaks.
fn elevenlabs(text: &str, gender: &str) -> Option<Vec<u8>> {
    let key = crate::secrets::get("elevenlabs-api-key")?;
    tauri::async_runtime::block_on(async {
        let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().ok()?;
        let voices: Value = client.get("https://api.elevenlabs.io/v1/voices").header("xi-api-key", &key).send().await.ok()?.json().await.ok()?;
        let voice = pick_voice(voices["voices"].as_array()?, gender)?;
        let response = client
            .post(format!("https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128"))
            .header("xi-api-key", &key)
            .header("accept", "audio/mpeg")
            .json(&json!({ "text": text, "model_id": "eleven_flash_v2_5" }))
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            crate::log::line(format!("voice: ElevenLabs {}", response.status()));
            return None;
        }
        Some(response.bytes().await.ok()?.to_vec())
    })
}

/// First English voice of the gender (a young one first for a man); else any
/// voice of the gender; else the first one. Same choice as the Mac.
pub fn pick_voice(voices: &[Value], gender: &str) -> Option<String> {
    let label = |v: &Value, k: &str| v["labels"][k].as_str().unwrap_or("").to_lowercase();
    let english = |v: &Value| {
        let lang = label(v, "language");
        if !lang.is_empty() {
            return lang.starts_with("en");
        }
        let accent = label(v, "accent");
        accent.is_empty() || ["american", "british", "australian", "irish", "english", "us", "uk"].iter().any(|a| accent.contains(a))
    };
    let of_gender: Vec<&Value> = voices.iter().filter(|v| label(v, "gender") == gender).collect();
    let english_ones: Vec<&&Value> = of_gender.iter().filter(|v| english(v)).collect();
    let young = if gender == "male" { english_ones.iter().find(|v| label(v, "age").contains("young")).copied() } else { None };
    let v = young.or_else(|| english_ones.first().copied()).copied().or_else(|| of_gender.first().copied()).or_else(|| voices.first())?;
    v["voice_id"].as_str().map(String::from)
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[tauri::command]
pub fn voice_revoke_full_pc_access(app: AppHandle, shared: tauri::State<crate::Shared>) -> Value {
    let updated = {
        let mut g = shared.settings.lock().unwrap();
        g.revoke_full_pc_access();
        g.clone()
    };
    let _ = crate::settings::save(&updated);
    path_guard::record_full_pc_audit("revoke_full_pc_access", "all", true, "security", "Immediate user revocation");
    let _ = app.emit("settings-changed", &updated);
    if let Some(link) = app.try_state::<crate::phone_link::PhoneLink>() {
        link.broadcast_voice_providers();
    }
    json!({
        "revoked": true,
        "enabled": updated.full_pc_access.enabled,
    })
}

#[tauri::command]
pub fn voice_full_pc_audit() -> Value {
    let path = crate::settings::local_dir().join("full_pc_audit.jsonl");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return json!([]);
    };
    let mut rows: Vec<Value> = raw
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .collect();
    if rows.len() > 40 {
        rows = rows.split_off(rows.len() - 40);
    }
    rows.reverse();
    Value::Array(rows)
}

/// Emits normalized island hook lifecycle events for `"coucou-voice"` so the Desktop
/// Island & Mobile HeroCard/Home badge stay synchronized with real task state.
pub fn emit_voice_session_lifecycle(
    app: Option<&AppHandle>,
    hook_event_name: &str,
    request_id: &str,
    tool_name: Option<&str>,
    detail: Option<&str>,
) {
    let Some(app) = app else { return };
    let mut payload = serde_json::Map::new();
    payload.insert("hook_event_name".into(), json!(hook_event_name));
    payload.insert("coucou_agent".into(), json!("coucou-voice"));
    payload.insert("session_id".into(), json!(request_id));
    if let Some(t) = tool_name {
        payload.insert("tool_name".into(), json!(t));
    }
    if let Some(msg) = detail {
        match hook_event_name {
            "UserPromptSubmit" => {
                payload.insert("prompt".into(), json!(msg));
            }
            "Stop" => {
                payload.insert("last_assistant_message".into(), json!(msg));
            }
            "PreToolUse" => {
                payload.insert("tool_input".into(), json!({ "command": msg }));
            }
            _ => {
                payload.insert("message".into(), json!(msg));
            }
        }
    }
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "hook", Value::Object(payload));
}

/// Asks the island (it knows the pills, services data, and File Shelf) and waits for its answer.
pub fn ask_island(app: &AppHandle, kind: &str, input: Value) -> Option<String> {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    pending().lock().unwrap().insert(id, tx);
    let _ = app.emit_to(crate::island::WINDOW_LABEL, "voice-ask", json!({ "id": id, "kind": kind, "input": input }));
    let answer = rx.recv_timeout(Duration::from_secs(5)).ok();
    pending().lock().unwrap().remove(&id);
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_standard() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b""), "");
    }

    #[test]
    fn the_voice_is_picked_like_on_the_mac() {
        let voices: Vec<Value> = serde_json::from_str(r#"[
            {"voice_id":"a","labels":{"gender":"male","accent":"american","age":"middle aged"}},
            {"voice_id":"b","labels":{"gender":"male","accent":"british","age":"young"}},
            {"voice_id":"c","labels":{"gender":"female","accent":"american"}},
            {"voice_id":"d","labels":{"gender":"female","language":"fr"}}
        ]"#).unwrap();
        assert_eq!(pick_voice(&voices, "male").as_deref(), Some("b"));
        assert_eq!(pick_voice(&voices, "female").as_deref(), Some("c"));
        assert_eq!(pick_voice(&[], "female"), None);
    }

    #[test]
    fn local_provider_config_does_not_require_claude_key() {
        let mut s = Settings::default();
        assert_eq!(s.resolved_voice_provider(), "local");
        assert!(!has_provider_config(&s));

        s.ollama_url = "http://127.0.0.1:11434".into();
        // No model selected yet:
        assert!(!has_provider_config(&s));

        // Reuses existing Chat model selection without a Claude key:
        s.chat_models.insert("ollama".into(), "qwen3:8b".into());
        assert!(has_provider_config(&s));

        // Explicit voice_local_model overrides:
        s.chat_models.clear();
        s.voice_local_model = "llama3.2".into();
        assert!(has_provider_config(&s));

        // Codex availability tracks actual `codex` binary presence:
        s.voice_provider = "codex".into();
        assert_eq!(has_provider_config(&s), !crate::platform::cli_candidates("codex").is_empty());
    }

    #[test]
    fn turn_slot_enforces_mutual_exclusion_and_aba_release_safety() {
        let owner1 = try_acquire_turn_slot().expect("first turn slot acquisition must succeed");
        assert!(try_acquire_turn_slot().is_none(), "concurrent desktop/mobile turn must be rejected");

        // Stale/wrong owner token must NEVER release an active owner
        release_turn_slot(owner1.wrapping_add(100));
        assert!(try_acquire_turn_slot().is_none(), "wrong owner must not unlock active slot");

        // Correct owner releases cleanly
        release_turn_slot(owner1);
        let owner2 = try_acquire_turn_slot().expect("re-acquisition after owner release must succeed");
        assert_ne!(owner1, owner2, "monotonic tokens must advance to prevent ABA");
        release_turn_slot(owner2);
    }
}

/// With the models downloaded: `COUCOU_TEST_WAKE_WAV=… cargo test -- --ignored wake_in`.
#[cfg(test)]
mod with_models {
    #[test]
    #[ignore]
    fn hears_the_wake_phrase_in_a_recording() {
        let path = std::env::var("COUCOU_TEST_WAKE_WAV").expect("COUCOU_TEST_WAKE_WAV");
        let bytes = std::fs::read(&path).unwrap();
        let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
        let pcm: Vec<f32> = bytes[44..].chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
        let mut r = crate::speech::audio::Resampler::new(rate);
        let mut samples = Vec::new();
        r.process(&pcm, &mut samples);
        let mut vad = super::wake::Vad::default();
        let mut heard = Vec::new();
        for chunk in samples.chunks(1600) {
            for segment in vad.feed(chunk) {
                let text = crate::speech::transcribe(&segment).expect("models").text;
                println!("segment {:.2} s: {text}", segment.len() as f32 / 16_000.0);
                heard.push(super::wake::after_wake(&text));
            }
        }
        println!("{heard:?}");
        assert!(heard.iter().any(|h| h.as_deref().is_some_and(|q| !q.is_empty())));
    }
}
