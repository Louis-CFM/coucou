// Bounded multi-iteration agent execution loop and session memory for « OK Coucou ».

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::companion_ai::CancellationToken;
use crate::i18n::t;
use crate::local_chat::ToolSupport;
use crate::settings::{self, Settings};

use super::evidence::{self, EvidenceKind};
use super::local;
use super::mcp_host::{McpHost, McpToolSpec};
pub use super::planner::{
    self, trigger_emergency_stop, ConfirmedFacts, ExecutionControl, ExecutionMode,
    ExecutionProgress, TaskMemory, TaskPlan,
};
#[allow(unused_imports)]
pub use super::planner::{PlanStep, PlanStepStatus};
use super::policy::{self, CapabilityDomain, PolicyDecision, SecretRegistry, VerifyMode};
use super::provider::{
    AgentError, AgentProvider, AgentTurnRequest, TaskState, ToolCallRequest, ToolDefinition,
    VoiceMessage, VoiceProviderId,
};
use super::traces::{self, SanitizedExecutionTrace, TraceStepSummary};
use super::verification::{self, EvidenceLedger, VerificationStatus};
use super::{capabilities, desktop_native, tools, tools_web};

const FORGET_AFTER: Duration = Duration::from_secs(1800);
const MAX_ITERATIONS: usize = 20;
const MAX_HISTORY_MESSAGES: usize = 32;
const MAX_HISTORY_CHARS: usize = 40_000;
const MAX_TOOL_OUTPUT_CHARS: usize = 7_500;
const TOOL_TIMEOUT: Duration = Duration::from_secs(12);
const UI_WORKFLOW_TIMEOUT: Duration = Duration::from_secs(26);
const COMMAND_TOOL_TIMEOUT: Duration = Duration::from_secs(70);

fn shared_session_facts() -> &'static Mutex<(ConfirmedFacts, Instant)> {
    static FACTS: OnceLock<Mutex<(ConfirmedFacts, Instant)>> = OnceLock::new();
    FACTS.get_or_init(|| Mutex::new((ConfirmedFacts::default(), Instant::now())))
}

fn load_shared_facts() -> ConfirmedFacts {
    let g = shared_session_facts().lock().unwrap();
    if g.1.elapsed() <= FORGET_AFTER {
        g.0.clone()
    } else {
        ConfirmedFacts::default()
    }
}

fn store_shared_facts(facts: &ConfirmedFacts) {
    let mut g = shared_session_facts().lock().unwrap();
    g.0 = facts.clone();
    g.1 = Instant::now();
}

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

pub fn next_request_id() -> String {
    format!("v-{}", NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed))
}

#[derive(Debug, Clone)]
pub struct Reply {
    pub text: String,
    pub acted: bool,
    pub final_state: TaskState,
    pub request_id: String,
    pub error: Option<AgentError>,
    pub plan: Option<TaskPlan>,
    pub modified_files: Vec<String>,
    pub generated_prompt: Option<String>,
}

pub struct VoiceSession {
    messages: Vec<VoiceMessage>,
    last: Instant,
    last_provider: Option<VoiceProviderId>,
    /// Models confirmed not to support tools during this runtime session.
    no_tool_models: HashSet<String>,
    /// Durable confirmed entities/facts across follow-up turns & desktop/mobile bridges.
    pub confirmed_facts: ConfirmedFacts,
}

impl Default for VoiceSession {
    fn default() -> Self {
        Self {
            messages: Vec::new(),
            last: Instant::now(),
            last_provider: None,
            no_tool_models: HashSet::new(),
            confirmed_facts: ConfirmedFacts::default(),
        }
    }
}

impl VoiceSession {
    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.messages.clear();
        self.confirmed_facts = ConfirmedFacts::default();
        store_shared_facts(&ConfirmedFacts::default());
    }

    pub fn prepare_user_turn(&mut self, provider: VoiceProviderId, transcript: &str, max_chars: usize) {
        if self.last.elapsed() > FORGET_AFTER {
            self.messages.clear();
            self.confirmed_facts = ConfirmedFacts::default();
        } else if self.confirmed_facts.is_empty() {
            let shared = load_shared_facts();
            if !shared.is_empty() {
                self.confirmed_facts.absorb_from(&shared);
            }
        }
        let lower = transcript.trim().to_ascii_lowercase();
        if lower == "new chat" || lower == "new conversation" || lower == "reset context" {
            self.messages.clear();
            self.confirmed_facts = ConfirmedFacts::default();
            store_shared_facts(&ConfirmedFacts::default());
        } else {
            self.confirmed_facts.extract_from_transcript(transcript);
        }
        // Never leak provider-specific raw blocks when switching providers.
        if self.last_provider.is_some_and(|p| p != provider) {
            self.messages.retain(|m| !matches!(m, VoiceMessage::RawClaudeAssistant(_)));
        }
        self.last = Instant::now();
        self.last_provider = Some(provider);
        self.messages.push(VoiceMessage::User(transcript.to_string()));
        self.trim(max_chars);
    }

    pub fn mark_model_no_tools(&mut self, key: &str) {
        if !key.is_empty() {
            self.no_tool_models.insert(key.to_string());
        }
    }

    pub fn model_marked_no_tools(&self, key: &str) -> bool {
        !key.is_empty() && self.no_tool_models.contains(key)
    }

    /// Keeps recent exchanges inside message and char limits, cutting strictly
    /// on a `User` turn boundary so tool calls and their results never split.
    pub fn trim(&mut self, max_chars: usize) {
        let cap = max_chars.clamp(4_000, MAX_HISTORY_CHARS);
        let msg_chars = |m: &VoiceMessage| -> usize {
            match m {
                VoiceMessage::User(s) | VoiceMessage::AssistantText(s) => s.len(),
                VoiceMessage::AssistantToolCalls { text, tool_calls } => {
                    text.len() + tool_calls.iter().map(|tc| tc.name.len() + 64).sum::<usize>()
                }
                VoiceMessage::ToolResult { content, .. } => content.len(),
                VoiceMessage::RawClaudeAssistant(v) => v.len() * 128,
            }
        };

        if self.messages.len() > MAX_HISTORY_MESSAGES {
            let mut cut = self.messages.len() - MAX_HISTORY_MESSAGES;
            while cut < self.messages.len() && !matches!(self.messages[cut], VoiceMessage::User(_)) {
                cut += 1;
            }
            if cut < self.messages.len() {
                self.messages.drain(..cut);
            }
        }

        let mut total: usize = self.messages.iter().map(msg_chars).sum();
        while total > cap && self.messages.len() > 1 {
            // Find the next User turn boundary after index 0.
            let next_user = self.messages[1..]
                .iter()
                .position(|m| matches!(m, VoiceMessage::User(_)))
                .map(|idx| idx + 1);
            let Some(cut) = next_user else { break };
            let dropped: usize = self.messages[..cut].iter().map(msg_chars).sum();
            self.messages.drain(..cut);
            total = total.saturating_sub(dropped);
        }
    }

    /// Removes trailing incomplete turns ending in tool calls without results, or
    /// orphan trailing user message after an unrecovered failure.
    pub fn repair(&mut self) {
        while let Some(last) = self.messages.last() {
            match last {
                VoiceMessage::AssistantToolCalls { tool_calls, .. } if !tool_calls.is_empty() => {
                    self.messages.pop();
                }
                VoiceMessage::RawClaudeAssistant(blocks)
                    if blocks.iter().any(|b| b["type"] == "tool_use") =>
                {
                    self.messages.pop();
                }
                _ => break,
            }
        }
    }

    pub fn messages(&self) -> &[VoiceMessage] {
        &self.messages
    }

    pub fn push_history_text(&mut self, text: String) {
        self.messages.push(VoiceMessage::AssistantText(text));
    }
}

fn canonical_json(v: &Value) -> String {
    match v {
        Value::Object(map) => {
            let ordered: BTreeMap<&String, Value> = map
                .iter()
                .map(|(k, val)| (k, Value::from(serde_json::from_str::<Value>(&canonical_json(val)).unwrap_or(val.clone()))))
                .collect();
            serde_json::to_string(&ordered).unwrap_or_default()
        }
        Value::Array(arr) => {
            let items: Vec<String> = arr.iter().map(canonical_json).collect();
            format!("[{}]", items.join(","))
        }
        _ => serde_json::to_string(v).unwrap_or_default(),
    }
}

pub fn spoken_error_message(provider: VoiceProviderId, err: &AgentError) -> String {
    match (provider, err) {
        (VoiceProviderId::Claude, AgentError::MissingCredentials(_) | AgentError::AuthRejected(_)) => {
            t("Coucou couldn't answer: check your Claude key in Notch → Chat.")
        }
        (VoiceProviderId::Claude, _) => t("Coucou couldn't answer: check your Claude key in Notch → Chat."),
        (VoiceProviderId::Codex, AgentError::MissingCredentials(m) | AgentError::AuthRejected(m)) => m.clone(),
        (VoiceProviderId::Codex, AgentError::Unreachable(m)) => m.clone(),
        (VoiceProviderId::Codex, _) => t("Codex could not complete that request."),
        (VoiceProviderId::Local, AgentError::Unreachable(_)) => {
            t("Local model unavailable: check that your local runtime is running.")
        }
        (VoiceProviderId::Local, AgentError::AuthRejected(_)) => {
            t("Local runtime rejected the credentials.")
        }
        (VoiceProviderId::Local, AgentError::ModelUnavailable(_)) => {
            t("Selected local model is not available.")
        }
        (VoiceProviderId::Local, AgentError::ModelLoading(_)) => {
            t("Local model is still loading. Try again in a moment.")
        }
        (VoiceProviderId::Local, AgentError::ToolsUnsupported(_)) => {
            t("Selected local model does not support tools.")
        }
        (VoiceProviderId::Local, AgentError::InsufficientMemory(_)) => {
            t("Not enough memory to run the selected local model.")
        }
        (VoiceProviderId::Local, AgentError::ContextLimit(_)) => {
            t("Conversation grew too long for this local model.")
        }
        (VoiceProviderId::Local, AgentError::Timeout(_)) => {
            t("Local model took too long to answer.")
        }
        (VoiceProviderId::Local, _) => t("Coucou couldn't answer with the selected model."),
    }
}

pub struct TurnContext<'a> {
    pub settings: &'a Settings,
    pub system_prompt_with_tools: &'a str,
    pub system_prompt_chat_only: &'a str,
    pub model_cache_key: &'a str,
    pub initial_tool_support: ToolSupport,
    pub context_window_hint: Option<u32>,
    pub thinking_capable_hint: Option<bool>,
    pub cancel: CancellationToken,
}

/// Runs the bounded multi-iteration voice agent loop with any `AgentProvider`
/// and a caller-supplied tool executor callback.
#[cfg_attr(not(test), allow(dead_code))]
pub async fn run_agent_loop<F>(
    provider: &dyn AgentProvider,
    session: &mut VoiceSession,
    transcript: &str,
    ctx: TurnContext<'_>,
    mut exec_tool: F,
) -> Reply
where
    F: FnMut(&str, &Value) -> (String, bool),
{
    let provider_id = provider.id();
    let max_history_chars = ctx
        .context_window_hint
        .map(|w| (w as usize).saturating_mul(2).clamp(6_000, MAX_HISTORY_CHARS))
        .unwrap_or(16_000);
    session.prepare_user_turn(provider_id, transcript, max_history_chars);

    let all_defs = tools::definitions();
    let mut tools_enabled = ctx.initial_tool_support != ToolSupport::Unsupported
        && !session.model_marked_no_tools(ctx.model_cache_key);
    let mut acted = false;
    let mut spoken = String::new();
    let mut seen_calls = HashSet::<String>::new();
    let mut last_error: Option<AgentError> = None;

    for _iter in 0..MAX_ITERATIONS {
        if ctx.cancel.is_cancelled() {
            last_error = Some(AgentError::Cancelled);
            break;
        }

        let active_defs: &[ToolDefinition] = if tools_enabled { &all_defs } else { &[] };
        let system = if tools_enabled {
            ctx.system_prompt_with_tools
        } else {
            ctx.system_prompt_chat_only
        };

        let request = AgentTurnRequest {
            settings: ctx.settings,
            system_prompt: system,
            messages: session.messages(),
            tools: active_defs,
            include_builtin_web_search: provider_id == VoiceProviderId::Claude,
            context_window_hint: ctx.context_window_hint,
            thinking_capable_hint: ctx.thinking_capable_hint,
            cancel: ctx.cancel.clone(),
        };

        let turn = match provider.generate_turn(request).await {
            Ok(out) => out,
            Err(AgentError::ToolsUnsupported(msg)) if tools_enabled && !acted => {
                crate::log::line(format!("voice: model does not support tools ({msg}); retrying chat-only"));
                session.mark_model_no_tools(ctx.model_cache_key);
                tools_enabled = false;
                continue;
            }
            Err(err) => {
                crate::log::line(format!("voice: {:?} turn failed: {err}", provider_id));
                if matches!(session.messages.last(), Some(VoiceMessage::User(_))) {
                    session.messages.pop();
                }
                last_error = Some(err);
                break;
            }
        };

        if !turn.text.trim().is_empty() {
            spoken = turn.text.clone();
        }

        if let Some(raw) = turn.raw_claude_content.clone() {
            session.messages.push(VoiceMessage::RawClaudeAssistant(raw));
        } else if !turn.tool_calls.is_empty() {
            session.messages.push(VoiceMessage::AssistantToolCalls {
                text: turn.text.clone(),
                tool_calls: turn.tool_calls.clone(),
            });
        } else if !turn.text.trim().is_empty() {
            session.messages.push(VoiceMessage::AssistantText(turn.text.clone()));
        }

        if turn.pause_turn {
            continue;
        }

        if turn.tool_calls.is_empty() {
            break;
        }

        for tc in &turn.tool_calls {
            if ctx.cancel.is_cancelled() {
                last_error = Some(AgentError::Cancelled);
                break;
            }
            let dedup_key = format!("{}:{}", tc.name, canonical_json(&tc.arguments));
            if !seen_calls.insert(dedup_key) {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: "Already ran this exact tool call with the same arguments; answer the user directly now.".into(),
                });
                continue;
            }

            let Some(def) = tools::find_definition(active_defs, &tc.name) else {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: format!("Unknown or disabled tool '{}'.", tc.name),
                });
                continue;
            };

            if let Err(validation_err) = tools::validate_call(def, &tc.arguments) {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: validation_err,
                });
                continue;
            }

            let (result, did) = exec_tool(&tc.name, &tc.arguments);
            acted |= did && def.mutates_state;
            session.messages.push(VoiceMessage::ToolResult {
                call_id: tc.id.clone(),
                tool_name: tc.name.clone(),
                content: result,
            });
        }

        if matches!(last_error, Some(AgentError::Cancelled)) {
            break;
        }
        spoken.clear();
    }

    session.repair();
    let final_state = if matches!(last_error, Some(AgentError::Cancelled)) {
        TaskState::Cancelled
    } else if last_error.is_some() {
        TaskState::Failed
    } else {
        TaskState::Completed
    };

    Reply {
        text: spoken_text(&spoken),
        acted,
        final_state,
        request_id: next_request_id(),
        error: last_error,
        plan: None,
        modified_files: Vec::new(),
        generated_prompt: None,
    }
}

/// Condenses oversized tool observations cleanly (OpenHands ContextCondenser pattern)
/// so local 8K models do not overflow context on DOM/UIA/git diffs.
pub fn condense_tool_output(raw: &str, max_chars: usize) -> String {
    let total = raw.chars().count();
    if total <= max_chars || max_chars < 200 {
        return raw.to_string();
    }
    let head_len = (max_chars * 65) / 100;
    let tail_len = (max_chars * 25) / 100;
    let head: String = raw.chars().take(head_len).collect();
    let tail: String = raw.chars().skip(total.saturating_sub(tail_len)).collect();
    format!(
        "{head}\n... [condensed {} chars for context budget] ...\n{tail}",
        total.saturating_sub(head_len + tail_len)
    )
}

/// Verifies structured UI/Browser/Office/Write post-action evidence via `evidence.rs`.
/// Returns `(enriched_result, verified_acted)`.
pub fn verify_tool_outcome(verify_mode: VerifyMode, result: &str, raw_did: bool) -> (String, bool) {
    if !raw_did {
        return (result.to_string(), false);
    }
    if matches!(verify_mode, VerifyMode::None | VerifyMode::DiffPreview) {
        return (result.to_string(), true);
    }
    if let Ok(v) = serde_json::from_str::<Value>(result) {
        if let (Some(expected), Some(observed)) = (v["expected"].as_str(), v["observed"].as_str()) {
            let label = v["label"].as_str();
            let kind = match v["kind"].as_str().unwrap_or("") {
                "text" => EvidenceKind::Text,
                "name" => EvidenceKind::Name,
                "code" => EvidenceKind::Code,
                "date" => EvidenceKind::Date,
                "number" => EvidenceKind::Number,
                "currency" => EvidenceKind::Currency,
                _ => EvidenceKind::Auto,
            };
            let ev = evidence::evaluate_field(expected, observed, label, kind);
            if !ev.verdict.passes() {
                return (
                    format!(
                        "{result}\n[Evidence verdict {:?} on '{}'; do not claim completion.]",
                        ev.verdict, ev.basis
                    ),
                    false,
                );
            }
        }
        if let (Some(before), Some(after), Some(phrase)) = (
            v["beforeText"].as_str(),
            v["afterText"].as_str(),
            v["commitPhrase"].as_str(),
        ) {
            let verdict = evidence::phrase_affirmed(before, after, phrase);
            if !verdict.passes() {
                return (
                    format!(
                        "{result}\n[Commit phrase verification {:?} ({}); treat as unconfirmed.]",
                        verdict,
                        if verify_mode == VerifyMode::CommitPhrase { "commit_phrase" } else { "readback" }
                    ),
                    false,
                );
            }
        }
    }
    (result.to_string(), true)
}

fn tool_timeout_for(name: &str) -> Duration {
    if name == "run_command" || name.starts_with("browser__") {
        COMMAND_TOOL_TIMEOUT
    } else if matches!(
        name,
        "messaging_open_chat"
            | "messaging_compose"
            | "messaging_send"
            | "messaging_inspect"
            | "desktop_read_screen"
            | "desktop_inspect_controls"
            | "open_app"
            | "explorer_open_pinned"
            | "explorer_inspect"
            | "fs_find_files"
    ) {
        UI_WORKFLOW_TIMEOUT
    } else {
        TOOL_TIMEOUT
    }
}

#[cfg(test)]
#[path = "neural_fixture.rs"]
mod neural_fixture;

fn tool_needs_workspace(name: &str, args: &Value) -> bool {
    if matches!(
        name,
        "fs_list"
            | "fs_read"
            | "fs_search"
            | "fs_mkdir"
            | "fs_write"
            | "fs_edit_patch"
            | "git_status"
            | "git_diff"
            | "git_log"
            | "git_commit"
            | "run_command"
    ) {
        return true;
    }
    if name == "open_folder" {
        let p = args["path"].as_str().unwrap_or("").trim().to_ascii_lowercase();
        return p.is_empty()
            || matches!(
                p.as_str(),
                "project" | "my project" | "my project folder" | "workspace" | "repo" | "current"
            );
    }
    false
}

fn tool_json_reports_failure(raw_res: &str) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(raw_res) else {
        return false;
    };
    for key in ["ok", "opened", "inserted", "started", "created", "clicked", "written", "patched", "sent", "focused", "stopped"] {
        if val.get(key).and_then(Value::as_bool) == Some(false) {
            return true;
        }
    }
    val.get("error")
        .and_then(Value::as_str)
        .is_some_and(|e| !e.trim().is_empty())
}

/// Evaluates whether a non-mutating observation/read tool call succeeded.
///
/// Read-only tools commonly return `(content, false)` where `did = false` denotes
/// "did not mutate computer state". Failing to separate that from runtime errors
/// previously caused `EvidenceLedger` to stamp every read as `Ambiguous`.
pub(crate) fn read_only_tool_succeeded(raw_did: bool, raw_res: &str) -> bool {
    if tool_json_reports_failure(raw_res) {
        return false;
    }
    if raw_did {
        return true;
    }
    let trimmed = raw_res.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return serde_json::from_str::<Value>(trimmed).is_ok();
    }
    let lower = trimmed.to_ascii_lowercase();
    let error_prefixes = [
        "missing required ",
        "no workspace folder granted",
        "cannot read ",
        "cannot access ",
        "access denied",
        "permission denied",
        "blocked by ",
        "path traversal",
        "outside granted",
        "outside allowed",
        "failed ",
        "failed:",
        "could not ",
        "unable to ",
        "unsupported tool",
        "unknown tool",
        "invalid argument",
        "invalid parameter",
        "not a directory",
        "does not exist",
        "path not found",
        "file not found",
        "error:",
    ];
    if error_prefixes.iter().any(|p| lower.starts_with(p)) {
        return false;
    }
    if lower.starts_with("tool '") && (lower.contains(" failed") || lower.contains(" timed out")) {
        return false;
    }
    true
}

fn build_json_fallback_system(base_system: &str, defs: &[ToolDefinition]) -> String {
    let mut lines = Vec::new();
    for d in defs {
        let req = d
            .parameters
            .get("required")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
            .unwrap_or_default();
        lines.push(format!("- {}: {} (required: [{}])", d.name, d.description, req));
    }
    format!(
        "{base_system}\n\n\
         STRUCTURED ACTION MODE (this model does not accept native function-calling arrays):\n\
         When an action is needed, respond ONLY with ONE JSON object and NO extra prose:\n\
         {{\"tool\":\"<tool_name>\",\"arguments\":{{...}}}}\n\
         Or if blocked or missing info, respond with plain text ending with a single short question or honest explanation.\n\
         Available tools:\n{}",
        lines.join("\n")
    )
}

async fn ensure_workspace_root_interactive(
    app: &AppHandle,
    req_id: &str,
    effective_settings: &mut Settings,
) -> Result<(), String> {
    if !effective_settings.voice_workspace_roots.is_empty() {
        return Ok(());
    }
    let suggested = crate::session_window::recent_cwds()
        .into_iter()
        .find(|p| std::path::Path::new(p).is_dir());

    if let Some(candidate) = suggested {
        crate::log::line(format!(
            "voice[{req_id}]: state={} target=authorize_workspace:{candidate}",
            TaskState::AwaitingApproval.as_str()
        ));
        let approved = policy::request_island_approval(
            app,
            "coucou-voice",
            "voice",
            &candidate,
            "AuthorizeWorkspace",
            &format!("Allow workspace folder: {candidate}"),
            Some(json!({ "command": format!("Allow workspace folder: {candidate}") })),
        )
        .await;
        if !approved {
            return Err("Workspace folder authorization was declined or dismissed on the Island.".into());
        }
        effective_settings.voice_workspace_roots.push(candidate.clone());
        if let Some(shared) = app.try_state::<crate::Shared>() {
            let mut g = shared.settings.lock().unwrap();
            if !g.voice_workspace_roots.iter().any(|r| r.eq_ignore_ascii_case(&candidate)) {
                g.voice_workspace_roots.push(candidate);
                if let Err(err) = settings::save(&g) {
                    crate::log::line(format!("voice[{req_id}]: failed saving workspace root: {err}"));
                }
            }
        }
        return Ok(());
    }

    crate::log::line(format!(
        "voice[{req_id}]: state={} target=pick_workspace_folder",
        TaskState::AwaitingApproval.as_str()
    ));
    let approved = policy::request_island_approval(
        app,
        "coucou-voice",
        "voice",
        "",
        "SelectWorkspace",
        "Choose a workspace folder for OK Coucou",
        Some(json!({ "command": "Open folder picker to authorize a workspace" })),
    )
    .await;
    if !approved {
        return Err("No workspace folder granted. Add one in Notch → OK Coucou → Capabilities.".into());
    }
    let app_c = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        crate::platform::pick_folder(&app_c, None, "Choose workspace folder for OK Coucou")
    })
    .await
    .ok()
    .flatten();
    let Some(dir) = picked.filter(|s| !s.trim().is_empty()) else {
        return Err("Folder selection was cancelled.".into());
    };
    effective_settings.voice_workspace_roots.push(dir.clone());
    if let Some(shared) = app.try_state::<crate::Shared>() {
        let mut g = shared.settings.lock().unwrap();
        if !g.voice_workspace_roots.iter().any(|r| r.eq_ignore_ascii_case(&dir)) {
            g.voice_workspace_roots.push(dir);
            if let Err(err) = settings::save(&g) {
                crate::log::line(format!("voice[{req_id}]: failed saving workspace root: {err}"));
            }
        }
    }
    Ok(())
}

/// Runs the autonomous multi-step agent loop with the configured `ExecutionMode` and no-op progress hook.
pub async fn run_cowork_loop(
    app: &AppHandle,
    provider: &dyn AgentProvider,
    session: &mut VoiceSession,
    transcript: &str,
    ctx: TurnContext<'_>,
) -> Reply {
    let mode = ExecutionMode::from_str_lossy(&ctx.settings.voice_execution_mode);
    run_cowork_loop_with_mission(
        app,
        provider,
        session,
        transcript,
        ctx,
        mode,
        ExecutionControl::new(),
        |_| {},
    )
    .await
}

/// Full autonomous execution loop supporting ExecutionMode (`ask`/`action`/`autonomous`),
/// multi-step `TaskPlan` tracking, `TaskMemory` working context, Pause/Resume & Emergency Stop,
/// native scoped tools, workspace/git, Playwright browser/desktop MCP sidecars, Island approvals,
/// secret redaction, anti-early-stop enforcement, and live progress updates.
#[allow(clippy::too_many_arguments)]
pub async fn run_cowork_loop_with_mission<F>(
    app: &AppHandle,
    provider: &dyn AgentProvider,
    session: &mut VoiceSession,
    transcript: &str,
    ctx: TurnContext<'_>,
    mode: ExecutionMode,
    control: ExecutionControl,
    mut on_progress: F,
) -> Reply
where
    F: FnMut(ExecutionProgress),
{
    let req_id = next_request_id();
    let provider_id = provider.id();
    let is_local = provider_id == VoiceProviderId::Local;
    let mut effective_settings = ctx.settings.clone();

    let max_history_chars = ctx
        .context_window_hint
        .map(|w| (w as usize).saturating_mul(2).clamp(8_000, MAX_HISTORY_CHARS))
        .unwrap_or(24_000);
    session.prepare_user_turn(provider_id, transcript, max_history_chars);

    let intent = capabilities::classify_intent_with_context(
        transcript,
        &effective_settings,
        is_local,
        Some(&session.confirmed_facts),
    );
    let mut plan = planner::build_initial_plan(transcript, &intent, mode);
    let mut memory = TaskMemory {
        original_instruction: transcript.to_string(),
        confirmed_facts: session.confirmed_facts.clone(),
        ..Default::default()
    };
    let mut ledger = EvidenceLedger::default();
    let mission_started = Instant::now();
    let mut iterations_run: usize = 0;
    let mut recovery_events: usize = 0;
    let mut automation_badge_on = false;

    let secrets_reg = SecretRegistry::from_os_keyring();
    let enabled_domains: HashSet<CapabilityDomain> =
        capabilities::enabled_optional_domains(&effective_settings, is_local)
            .into_iter()
            .collect();
    let mut active_domains = if provider_id == VoiceProviderId::Codex {
        let mut all = enabled_domains.clone();
        all.insert(CapabilityDomain::Core);
        all
    } else {
        intent.domains.clone()
    };

    let active_names: Vec<&str> = active_domains.iter().map(|d| d.as_str()).collect();
    crate::log::line(format!(
        "voice[{req_id}]: state={} provider={:?} mode={} transcript_chars={} intent={} actionable={} domains={}",
        TaskState::Understanding.as_str(),
        provider_id,
        mode.as_str(),
        transcript.chars().count(),
        intent.category,
        intent.is_actionable,
        active_names.join(",")
    ));

    on_progress(ExecutionProgress {
        request_id: req_id.clone(),
        state: TaskState::Planning.as_str().into(),
        mode,
        active_step: plan.active_step_title().map(str::to_string),
        steps: plan.steps.clone(),
        modified_files: Vec::new(),
        observation: None,
        generated_prompt: None,
    });

    let mut mcp_specs: Vec<McpToolSpec> = Vec::new();
    let mut initialized_mcp: HashSet<&'static str> = HashSet::new();
    let load_mcp_for = |domain: CapabilityDomain,
                        settings: &Settings,
                        cancel: &CancellationToken,
                        initialized: &mut HashSet<&'static str>,
                        specs: &mut Vec<McpToolSpec>| {
        let key = match domain {
            CapabilityDomain::Browser => "browser",
            CapabilityDomain::DesktopUia | CapabilityDomain::OfficeCom => "desktop",
            _ => return None,
        };
        if !initialized.insert(key) {
            return None;
        }
        capabilities::sidecar_mcp_config(domain, settings).map(|cfg| (cfg, cancel.clone(), specs.len()))
    };

    let active_snapshot: Vec<CapabilityDomain> = active_domains.iter().copied().collect();
    for dom in active_snapshot {
        #[cfg(test)]
        if neural_fixture::has_active_mission() {
            if dom == CapabilityDomain::Browser {
                mcp_specs.extend(neural_fixture::browser_mcp_specs());
            }
            continue;
        }
        if let Some((cfg, tok, _)) = load_mcp_for(dom, &effective_settings, &ctx.cancel, &mut initialized_mcp, &mut mcp_specs) {
            let client = McpHost::global().get_or_register(cfg);
            if let Ok(found) = client.ensure_tools(&tok).await {
                mcp_specs.extend(found);
            }
        }
    }

    super::emit_voice_session_lifecycle(Some(app), "UserPromptSubmit", &req_id, None, Some(transcript));

    let mut tools_enabled = ctx.initial_tool_support != ToolSupport::Unsupported
        && !session.model_marked_no_tools(ctx.model_cache_key);
    let mut json_fallback_mode = !tools_enabled && intent.is_actionable && mode != ExecutionMode::Ask;
    let mut acted = false;
    let mut attempted_any_tool = false;
    let mut tool_failures = 0usize;
    let mut actionable_nudges: u8 = 0;
    let mut repair_attempts: u8 = 0;
    let mut structured_schema_attempts: u8 = 0;
    let mut catalog_expanded = false;
    let mut spoken = String::new();
    let mut seen_calls = HashSet::<String>::new();
    let mut repeated_errors = HashMap::<String, u8>::new();
    let mut last_error: Option<AgentError> = None;

    let max_iters = mode.max_iterations().min(MAX_ITERATIONS);
    for iter in 0..max_iters {
        iterations_run = iter + 1;
        if control.is_paused() {
            on_progress(ExecutionProgress {
                request_id: req_id.clone(),
                state: TaskState::Paused.as_str().into(),
                mode,
                active_step: plan.active_step_title().map(str::to_string),
                steps: plan.steps.clone(),
                modified_files: memory.modified_files.clone(),
                observation: Some("Paused by user".into()),
                generated_prompt: memory.generated_prompt.clone(),
            });
        }
        if control.wait_if_paused(&ctx.cancel).await.is_err()
            || ctx.cancel.is_cancelled()
            || control.is_emergency_stopped()
        {
            last_error = Some(AgentError::Cancelled);
            break;
        }

        let mut current_defs = if catalog_expanded {
            tools::definitions_for_domains(
                &effective_settings,
                &active_domains,
                &mcp_specs,
                is_local,
            )
        } else {
            tools::definitions_for_intent(
                &intent,
                &effective_settings,
                &active_domains,
                &mcp_specs,
                is_local,
            )
        };
        if mode == ExecutionMode::Ask {
            current_defs.retain(|d| !d.mutates_state);
        }
        #[cfg(test)]
        if let Some(allowed) = neural_fixture::mission_tools_snapshot() {
            neural_fixture::append_missing_mission_defs(&mut current_defs, &allowed, mode);
            current_defs.retain(|d| allowed.iter().any(|name| name == d.name.as_ref()));
        }

        let active_defs: &[ToolDefinition] = if tools_enabled { &current_defs } else { &[] };
        let memory_note = format!(
            "{}\nVerifiedEvidence: {}",
            memory.compact_context_note(&plan),
            ledger.compact_summary()
        );
        let with_tools_prompt = format!("{}\n\n{}", ctx.system_prompt_with_tools, memory_note);
        let fallback_system;
        let system = if tools_enabled {
            with_tools_prompt.as_str()
        } else if json_fallback_mode {
            fallback_system = build_json_fallback_system(
                &format!("{}\n\n{}", ctx.system_prompt_chat_only, memory_note),
                &current_defs,
            );
            &fallback_system
        } else {
            ctx.system_prompt_chat_only
        };

        crate::log::line(format!(
            "voice[{req_id}]: state={} iter={}/{} mode={} tools_attached={} pending_steps={}",
            TaskState::Planning.as_str(),
            iter + 1,
            max_iters,
            mode.as_str(),
            active_defs.len(),
            plan.next_pending_steps().len()
        ));

        let request = AgentTurnRequest {
            settings: &effective_settings,
            system_prompt: system,
            messages: session.messages(),
            tools: active_defs,
            include_builtin_web_search: provider_id == VoiceProviderId::Claude,
            context_window_hint: ctx.context_window_hint,
            thinking_capable_hint: ctx.thinking_capable_hint,
            cancel: ctx.cancel.clone(),
        };

        let mut turn = match provider.generate_turn(request).await {
            Ok(out) => out,
            Err(AgentError::ToolsUnsupported(msg)) if tools_enabled && !acted => {
                crate::log::line(format!(
                    "voice[{req_id}]: model does not support native tools ({msg}); enabling {}",
                    if intent.is_actionable && mode != ExecutionMode::Ask {
                        "structured-JSON fallback"
                    } else {
                        "chat-only"
                    }
                ));
                session.mark_model_no_tools(ctx.model_cache_key);
                tools_enabled = false;
                if intent.is_actionable && mode != ExecutionMode::Ask {
                    json_fallback_mode = true;
                }
                continue;
            }
            Err(err) => {
                crate::log::line(format!("voice[{req_id}]: {:?} turn failed: {err}", provider_id));
                if matches!(session.messages.last(), Some(VoiceMessage::User(_))) {
                    session.messages.pop();
                }
                last_error = Some(err);
                break;
            }
        };

        if control.is_emergency_stopped() || ctx.cancel.is_cancelled() {
            last_error = Some(AgentError::Cancelled);
            break;
        }

        if (json_fallback_mode || is_local) && turn.tool_calls.is_empty() && !turn.text.trim().is_empty() && !current_defs.is_empty() {
            let recovered = local::extract_fallback_tool_calls(&turn.text, &current_defs);
            if !recovered.is_empty() {
                recovery_events += 1;
                crate::log::line(format!(
                    "voice[{req_id}]: recovered {} tool call(s) from structured text/XML output",
                    recovered.len()
                ));
                turn.tool_calls = recovered;
                turn.text.clear();
            }
        }

        // Layer B: Syntactic normalization & schema alignment for any native/extracted tool calls
        if !turn.tool_calls.is_empty() && !current_defs.is_empty() {
            let mut normalized_calls = Vec::with_capacity(turn.tool_calls.len());
            let mut repair_failures = Vec::new();
            for tc in &turn.tool_calls {
                if let Some(raw_bad) = tc.arguments.get("__malformed_arguments_raw").and_then(Value::as_str) {
                    repair_failures.push(super::tool_repair::CallRepairFailure {
                        code: super::tool_repair::ToolProtocolErrorCode::ToolJsonParseError,
                        tool_name: tc.name.clone(),
                        detail: format!("Malformed JSON arguments: {raw_bad}"),
                        suggestion: "Emit valid JSON object arguments matching tool schema.".into(),
                    });
                    continue;
                }
                if let Some(def) = super::tool_repair::resolve_safe_tool_alias(&tc.name, &current_defs) {
                    let alias_used = def.name != tc.name.trim();
                    let (aligned, did_align) = super::tool_repair::align_syntactic_arguments(def, &tc.arguments);
                    if alias_used || did_align {
                        recovery_events += 1;
                    }
                    normalized_calls.push(ToolCallRequest {
                        id: tc.id.clone(),
                        name: def.name.to_string(),
                        arguments: aligned,
                    });
                } else {
                    normalized_calls.push(tc.clone());
                }
            }
            if !repair_failures.is_empty() && repair_attempts < 2 && mode != ExecutionMode::Ask {
                repair_attempts += 1;
                recovery_events += 1;
                let prompt = super::tool_repair::build_targeted_repair_prompt(&repair_failures, &current_defs, transcript);
                crate::log::line(format!(
                    "voice[{req_id}]: malformed native tool call repair #{repair_attempts}"
                ));
                session.messages.push(VoiceMessage::AssistantText(turn.text.clone()));
                session.messages.push(VoiceMessage::User(prompt));
                spoken.clear();
                continue;
            }
            turn.tool_calls = normalized_calls;
        }

        acted |= turn.backend_acted;
        if turn.backend_acted {
            attempted_any_tool = true;
        }
        if !turn.text.trim().is_empty() {
            spoken = turn.text.clone();
        }

        if let Some(raw) = turn.raw_claude_content.clone() {
            session.messages.push(VoiceMessage::RawClaudeAssistant(raw));
        } else if !turn.tool_calls.is_empty() {
            session.messages.push(VoiceMessage::AssistantToolCalls {
                text: turn.text.clone(),
                tool_calls: turn.tool_calls.clone(),
            });
        } else if !turn.text.trim().is_empty() {
            session.messages.push(VoiceMessage::AssistantText(turn.text.clone()));
        }

        if turn.pause_turn {
            continue;
        }

        if turn.tool_calls.is_empty() {
            let asks_question = turn.text.trim_end().ends_with('?');
            let has_confirmed_answer_already = asks_question
                && (!memory.confirmed_facts.is_empty() || intent.category == "file_explorer")
                && !acted
                && (memory.confirmed_facts.confirmed_contact.is_some()
                    || memory.confirmed_facts.selected_resource.is_some());

            // Layer B2/C: Before stalling on generic nudges or redundant re-asks when the
            // answer is already confirmed in ConfirmedSessionFacts, try targeted repair / JSON schema.
            if is_local
                && intent.is_actionable
                && mode != ExecutionMode::Ask
                && !acted
                && !current_defs.is_empty()
                && (!asks_question || has_confirmed_answer_already)
            {
                if repair_attempts == 0 {
                    repair_attempts += 1;
                    recovery_events += 1;
                    let repair_prompt = super::tool_repair::build_targeted_repair_prompt(&[], &current_defs, transcript);
                    crate::log::line(format!("voice[{req_id}]: targeted tool-call repair prompt #1"));
                    session.messages.push(VoiceMessage::User(repair_prompt));
                    spoken.clear();
                    continue;
                }
                if structured_schema_attempts == 0 {
                    structured_schema_attempts += 1;
                    recovery_events += 1;
                    crate::log::line(format!("voice[{req_id}]: attempting schema-constrained JSON action envelope"));
                    let schema = super::tool_repair::build_structured_action_schema(&current_defs);
                    let req2 = AgentTurnRequest {
                        settings: &effective_settings,
                        system_prompt: system,
                        messages: session.messages(),
                        tools: active_defs,
                        include_builtin_web_search: false,
                        context_window_hint: ctx.context_window_hint,
                        thinking_capable_hint: ctx.thinking_capable_hint,
                        cancel: ctx.cancel.clone(),
                    };
                    if let Ok(struct_out) = provider.generate_structured_turn(req2, schema).await {
                        if !struct_out.tool_calls.is_empty() {
                            turn.tool_calls = struct_out.tool_calls;
                            turn.text.clear();
                        } else if !struct_out.text.trim().is_empty() {
                            spoken = struct_out.text.clone();
                        }
                    }
                }
            }

            if turn.tool_calls.is_empty() {
                let eff_question = asks_question && !has_confirmed_answer_already;
                match evaluate_no_tool_turn_continuation(
                    &plan,
                    intent.is_actionable,
                    attempted_any_tool,
                    eff_question,
                    tools_enabled,
                    !current_defs.is_empty(),
                    mode,
                    actionable_nudges,
                    memory.observations.last().map(String::as_str),
                ) {
                    NoToolDecision::Steer(steer) => {
                        actionable_nudges += 1;
                        crate::log::line(format!(
                            "voice[{req_id}]: continuation nudge #{actionable_nudges}"
                        ));
                        session.messages.push(VoiceMessage::User(steer));
                        spoken.clear();
                        continue;
                    }
                    NoToolDecision::ProtocolFailure => {
                        // Layer F: Safe deterministic low-risk resolver fallback for clear non-destructive nav/read requests
                        if let Some(fallback_tc) = super::tool_repair::try_deterministic_low_risk_fallback_with_facts(
                            transcript,
                            &intent,
                            &current_defs,
                            acted,
                            Some(&memory.confirmed_facts),
                        ) {
                            recovery_events += 1;
                            crate::log::line(format!(
                                "voice[{req_id}]: recovered via safe deterministic low-risk resolver tool={}",
                                fallback_tc.name
                            ));
                            turn.tool_calls = vec![fallback_tc];
                            spoken.clear();
                        } else {
                            let err_code = if turn.text.trim().is_empty() {
                                super::tool_repair::ToolProtocolErrorCode::ModelEmptyAfterThink
                            } else {
                                super::tool_repair::ToolProtocolErrorCode::ModelNoToolCall
                            };
                            crate::log::line(format!(
                                "voice[{req_id}]: protocol recovery exhausted code={} after retries",
                                err_code.as_str()
                            ));
                            spoken = t(err_code.user_summary());
                            last_error = Some(AgentError::Protocol(format!("{}: {}", err_code.as_str(), err_code.user_summary())));
                            break;
                        }
                    }
                    NoToolDecision::IncompletePlan => {
                        if let Some(fallback_tc) = super::tool_repair::try_deterministic_low_risk_fallback_with_facts(
                            transcript,
                            &intent,
                            &current_defs,
                            acted,
                            Some(&memory.confirmed_facts),
                        ) {
                            recovery_events += 1;
                            turn.tool_calls = vec![fallback_tc];
                            spoken.clear();
                        } else {
                            tool_failures += 1;
                            break;
                        }
                    }
                    NoToolDecision::Done => {
                        if has_confirmed_answer_already {
                            if let Some(fallback_tc) = super::tool_repair::try_deterministic_low_risk_fallback_with_facts(
                                transcript,
                                &intent,
                                &current_defs,
                                acted,
                                Some(&memory.confirmed_facts),
                            ) {
                                recovery_events += 1;
                                turn.tool_calls = vec![fallback_tc];
                                spoken.clear();
                            } else {
                                break;
                            }
                        } else {
                            break;
                        }
                    }
                }
            }
        }

        if !turn.tool_calls.is_empty() {
            let mut repaired = Vec::with_capacity(turn.tool_calls.len());
            for mut tc in turn.tool_calls.drain(..) {
                if let Some(def) = super::tool_repair::resolve_safe_tool_alias(&tc.name, &current_defs) {
                    tc.name = def.name.to_string();
                    if tc.arguments.is_object() {
                        let (aligned, did_align) = super::tool_repair::align_syntactic_arguments(def, &tc.arguments);
                        if did_align {
                            tc.arguments = aligned;
                            recovery_events += 1;
                        }
                    }
                    // Resolve filler arguments safely from ConfirmedFacts when model emitted vague phrases
                    if tc.name == "explorer_open_pinned" {
                        let raw_tgt = tc.arguments.get("target").and_then(Value::as_str).unwrap_or("").trim();
                        let t_low = raw_tgt.to_ascii_lowercase();
                        let looks_vague = raw_tgt.is_empty()
                            || t_low.contains("pind")
                            || t_low.contains("peend")
                            || t_low.contains("pinned section")
                            || t_low == "section"
                            || t_low == "that"
                            || t_low == "folder";
                        if looks_vague {
                            if let Some(ref sel) = memory.confirmed_facts.selected_resource {
                                tc.arguments["target"] = Value::String(sel.clone());
                                recovery_events += 1;
                            }
                        }
                    } else if matches!(tc.name.as_str(), "messaging_open_chat" | "messaging_compose" | "messaging_send") {
                        let raw_rec = tc.arguments.get("recipient").and_then(Value::as_str).unwrap_or("").trim();
                        let r_low = raw_rec.to_ascii_lowercase();
                        if raw_rec.is_empty() || matches!(r_low.as_str(), "him" | "her" | "them" | "contact" | "the chat" | "chat") {
                            if let Some(ref c) = memory.confirmed_facts.confirmed_contact {
                                tc.arguments["recipient"] = Value::String(c.clone());
                                recovery_events += 1;
                            }
                        }
                    }
                }
                repaired.push(tc);
            }
            turn.tool_calls = repaired;
        }

        let defs_for_dispatch = if json_fallback_mode { &current_defs } else { active_defs };

        for tc in &turn.tool_calls {
            if control.wait_if_paused(&ctx.cancel).await.is_err()
                || ctx.cancel.is_cancelled()
                || control.is_emergency_stopped()
            {
                last_error = Some(AgentError::Cancelled);
                break;
            }

            let dedup_key = format!("{}:{}", tc.name, canonical_json(&tc.arguments));
            if !seen_calls.insert(dedup_key.clone()) {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: "Already ran this exact tool call with the same arguments; move to the next step or answer now.".into(),
                });
                continue;
            }
            if tc.name == "messaging_send" {
                let app_arg = tc.arguments.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
                let rec_arg = tc.arguments.get("recipient").and_then(Value::as_str).unwrap_or("");
                let msg_arg = tc.arguments.get("message").and_then(Value::as_str).unwrap_or("");
                let idem_key = tc
                    .arguments
                    .get("idempotency_key")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| verification::build_message_idempotency_key(app_arg, rec_arg, msg_arg));
                if let Some(prev) = ledger.prior_idempotent(&idem_key) {
                    session.messages.push(VoiceMessage::ToolResult {
                        call_id: tc.id.clone(),
                        tool_name: tc.name.clone(),
                        content: json!({
                            "ok": true,
                            "sent": false,
                            "deliveryState": "duplicate_prevented",
                            "priorStatus": prev.status.as_str(),
                            "note": "Duplicate send prevented: this message was already dispatched or uncertain in this session."
                        })
                        .to_string(),
                    });
                    continue;
                }
            }
            if repeated_errors.get(&tc.name).copied().unwrap_or(0) >= 3 {
                recovery_events += 1;
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: "Tool failed repeatedly in this turn; adapt your approach or explain concisely.".into(),
                });
                continue;
            }

            let Some(def) = tools::find_definition(defs_for_dispatch, &tc.name) else {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: format!("Unknown or disabled tool '{}' in {} mode.", tc.name, mode.as_str()),
                });
                continue;
            };

            if mode == ExecutionMode::Ask && def.mutates_state {
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: "Action blocked in Ask (read-only) mode. Switch to Action or Autonomous mode to run mutations.".into(),
                });
                continue;
            }

            if let Err(validation_err) = tools::validate_call(def, &tc.arguments) {
                *repeated_errors.entry(tc.name.clone()).or_insert(0) += 1;
                tool_failures += 1;
                crate::log::line(format!(
                    "voice[{req_id}]: validation_error tool={} err={validation_err}",
                    tc.name
                ));
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: validation_err,
                });
                continue;
            }

            attempted_any_tool = true;

            if tc.name == "discover_tools" {
                catalog_expanded = true;
            }
            if tc.name == "activate_capability" {
                catalog_expanded = true;
                let dom_str = tc.arguments["domain"].as_str().unwrap_or("");
                let msg = match CapabilityDomain::from_str_id(dom_str) {
                    Some(dom) if enabled_domains.contains(&dom) => {
                        active_domains.insert(dom);
                        #[cfg(test)]
                        let fixture_mode = {
                            let active = neural_fixture::has_active_mission();
                            if active && dom == CapabilityDomain::Browser {
                                mcp_specs.extend(neural_fixture::browser_mcp_specs());
                            }
                            active
                        };
                        #[cfg(not(test))]
                        let fixture_mode = false;
                        if !fixture_mode {
                            if let Some((cfg, tok, _)) =
                                load_mcp_for(dom, &effective_settings, &ctx.cancel, &mut initialized_mcp, &mut mcp_specs)
                            {
                                let client = McpHost::global().get_or_register(cfg);
                                if let Ok(found) = client.ensure_tools(&tok).await {
                                    mcp_specs.extend(found);
                                }
                            }
                        }
                        crate::log::line(format!("voice[{req_id}]: activated domain={}", dom.as_str()));
                        format!("Capability '{}' enabled; its tools are now available.", dom.as_str())
                    }
                    _ => format!("Capability '{dom_str}' is not enabled in Notch → OK Coucou settings."),
                };
                session.messages.push(VoiceMessage::ToolResult {
                    call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    content: msg,
                });
                continue;
            }

            if tool_needs_workspace(&tc.name, &tc.arguments)
                && effective_settings.voice_workspace_roots.is_empty()
                && !effective_settings.is_full_pc_access_active()
            {
                if let Err(reason) = ensure_workspace_root_interactive(app, &req_id, &mut effective_settings).await {
                    tool_failures += 1;
                    session.messages.push(VoiceMessage::ToolResult {
                        call_id: tc.id.clone(),
                        tool_name: tc.name.clone(),
                        content: reason,
                    });
                    continue;
                }
            }

            if (tc.name.starts_with("desktop_") || tc.name.starts_with("browser__") || tc.name.starts_with("messaging_"))
                && !automation_badge_on
                && def.mutates_state
            {
                automation_badge_on = true;
                let _ = app.emit(
                    "desktop-automation-status",
                    json!({ "active": true, "requestId": req_id, "mode": mode.as_str(), "tool": tc.name }),
                );
            }
            if tc.name.starts_with("desktop_") {
                let _ = desktop_native::capture_preferred_target();
            }

            match policy::check_tool_policy(&tc.name, &tc.arguments, def.risk_tier, &effective_settings) {
                PolicyDecision::Deny(reason) => {
                    tool_failures += 1;
                    crate::log::line(format!(
                        "voice[{req_id}]: policy=deny tool={} reason={reason}",
                        tc.name
                    ));
                    session.messages.push(VoiceMessage::ToolResult {
                        call_id: tc.id.clone(),
                        tool_name: tc.name.clone(),
                        content: reason,
                    });
                    continue;
                }
                PolicyDecision::Prompt { target, .. } => {
                    on_progress(ExecutionProgress {
                        request_id: req_id.clone(),
                        state: TaskState::AwaitingApproval.as_str().into(),
                        mode,
                        active_step: plan.active_step_title().map(str::to_string),
                        steps: plan.steps.clone(),
                        modified_files: memory.modified_files.clone(),
                        observation: Some(format!("Awaiting approval: {}", secrets_reg.redact(&target))),
                        generated_prompt: memory.generated_prompt.clone(),
                    });
                    let cwd = effective_settings
                        .voice_workspace_roots
                        .first()
                        .cloned()
                        .unwrap_or_default();
                    crate::log::line(format!(
                        "voice[{req_id}]: state={} tool={} target={}",
                        TaskState::AwaitingApproval.as_str(),
                        tc.name,
                        secrets_reg.redact(&target)
                    ));
                    #[cfg(test)]
                    let approved = if let Some(decision) =
                        neural_fixture::fixture_approval_override(&tc.name, &tc.arguments)
                    {
                        decision
                    } else {
                        policy::request_island_approval(
                            app,
                            "coucou-voice",
                            "voice",
                            &cwd,
                            &tc.name,
                            &target,
                            Some(tc.arguments.clone()),
                        )
                        .await
                    };
                    #[cfg(not(test))]
                    let approved = policy::request_island_approval(
                        app,
                        "coucou-voice",
                        "voice",
                        &cwd,
                        &tc.name,
                        &target,
                        Some(tc.arguments.clone()),
                    )
                    .await;
                    if !approved {
                        tool_failures += 1;
                        crate::log::line(format!(
                            "voice[{req_id}]: policy=declined tool={}",
                            tc.name
                        ));
                        session.messages.push(VoiceMessage::ToolResult {
                            call_id: tc.id.clone(),
                            tool_name: tc.name.clone(),
                            content: "Permission denied or dismissed on the Island confirmation card.".into(),
                        });
                        continue;
                    }
                    crate::log::line(format!("voice[{req_id}]: policy=approved tool={}", tc.name));
                }
                PolicyDecision::Allow => {}
            }

            on_progress(ExecutionProgress {
                request_id: req_id.clone(),
                state: TaskState::Executing.as_str().into(),
                mode,
                active_step: plan.active_step_title().map(str::to_string),
                steps: plan.steps.clone(),
                modified_files: memory.modified_files.clone(),
                observation: Some(format!("Running {}", tc.name)),
                generated_prompt: memory.generated_prompt.clone(),
            });

            crate::log::line(format!(
                "voice[{req_id}]: state={} tool={}",
                TaskState::Executing.as_str(),
                tc.name
            ));
            super::emit_voice_session_lifecycle(
                Some(app),
                "PreToolUse",
                &req_id,
                Some(&tc.name),
                Some(&policy::extract_target_label(&tc.name, &tc.arguments)),
            );
            let exec_start = Instant::now();
            #[cfg(test)]
            let fixture_intercept = neural_fixture::try_execute_mission_tool(&tc.name, &tc.arguments);
            #[cfg(not(test))]
            let fixture_intercept: Option<(String, bool)> = None;
            let (raw_res, raw_did) = if let Some(res) = fixture_intercept {
                res
            } else if tc.name == "web_fetch" {
                let url = tc.arguments["url"].as_str().unwrap_or("");
                match tools_web::fetch_public_url(url, &effective_settings).await {
                    Ok(body) => (body, false),
                    Err(e) => {
                        *repeated_errors.entry(tc.name.clone()).or_insert(0) += 1;
                        tool_failures += 1;
                        (e, false)
                    }
                }
            } else if let (Some(srv_id), Some(raw_tool)) = (&def.mcp_server, &def.mcp_raw_name) {
                if let Some(cfg) = capabilities::sidecar_mcp_config(def.capability, &effective_settings) {
                    let _ = srv_id;
                    let client = McpHost::global().get_or_register(cfg);
                    match client.call_tool(raw_tool, &tc.arguments, &ctx.cancel).await {
                        Ok(txt) => (txt, def.mutates_state),
                        Err(e) => {
                            *repeated_errors.entry(tc.name.clone()).or_insert(0) += 1;
                            tool_failures += 1;
                            (e, false)
                        }
                    }
                } else {
                    tool_failures += 1;
                    ("MCP sidecar is unavailable.".into(), false)
                }
            } else {
                execute_scoped_tool_with_timeout(app, &effective_settings, &tc.name, &tc.arguments).await
            };

            let semantic_ok = if def.mutates_state {
                raw_did && !tool_json_reports_failure(&raw_res)
            } else {
                read_only_tool_succeeded(raw_did, &raw_res)
            };
            let (verified_res, evidence_passed) = verify_tool_outcome(def.verify_mode, &raw_res, semantic_ok);
            let rec = ledger.record_tool_outcome(&tc.name, &tc.arguments, &verified_res, semantic_ok, evidence_passed);
            let did = if def.mutates_state {
                rec.status == VerificationStatus::Verified
            } else {
                rec.status.is_verified()
            };
            if def.mutates_state && !did {
                tool_failures += 1;
            }
            acted |= did && def.mutates_state;

            let history_safe = planner::strip_base64_for_history(&verified_res);
            memory.record_tool_outcome(&tc.name, &tc.arguments, &verified_res, did && def.mutates_state);
            plan.mark_tool_progress_with_status(&tc.name, &tc.arguments, &history_safe, rec.status, def.mutates_state);

            crate::log::line(format!(
                "voice[{req_id}]: state={} tool={} duration_ms={} verdict={} verified_mutated={} outcome_chars={}",
                TaskState::Verifying.as_str(),
                tc.name,
                exec_start.elapsed().as_millis(),
                rec.status.as_str(),
                did && def.mutates_state,
                verified_res.chars().count()
            ));

            let sanitized = secrets_reg.redact(&condense_tool_output(&history_safe, MAX_TOOL_OUTPUT_CHARS));
            session.messages.push(VoiceMessage::ToolResult {
                call_id: tc.id.clone(),
                tool_name: tc.name.clone(),
                content: sanitized,
            });

            on_progress(ExecutionProgress {
                request_id: req_id.clone(),
                state: TaskState::Verifying.as_str().into(),
                mode,
                active_step: plan.active_step_title().map(str::to_string),
                steps: plan.steps.clone(),
                modified_files: memory.modified_files.clone(),
                observation: memory.observations.last().cloned(),
                generated_prompt: memory.generated_prompt.clone(),
            });
        }

        if matches!(last_error, Some(AgentError::Cancelled)) {
            break;
        }
        spoken.clear();
    }

    if automation_badge_on {
        let _ = app.emit(
            "desktop-automation-status",
            json!({ "active": false, "requestId": req_id }),
        );
    }

    McpHost::global().evict_idle().await;
    session.repair();
    let raw_final_spoken = secrets_reg.redact(&spoken_text(&spoken));
    let provisional_state = resolve_provisional_task_state(
        last_error.as_ref(),
        &mut plan,
        tool_failures,
        acted,
        intent.is_actionable,
    );

    let audited = verification::enforce_zero_false_success(
        &raw_final_spoken,
        &plan,
        &intent,
        &ledger,
        mode,
        tool_failures > 0,
        provisional_state,
        acted,
    );
    let final_spoken = secrets_reg.redact(&audited.spoken_text);
    let final_state = audited.final_state;
    acted = audited.acted;
    if final_state == TaskState::Completed {
        memory.confirmed_facts.pending_goal = None;
    } else if matches!(final_state, TaskState::Failed | TaskState::PartiallyCompleted) {
        if memory.confirmed_facts.pending_goal.is_none() {
            memory.confirmed_facts.pending_goal = Some(plan.goal.clone());
        }
    }
    session.confirmed_facts = memory.confirmed_facts.clone();
    store_shared_facts(&session.confirmed_facts);
    if audited.false_success_blocked {
        crate::log::line(format!(
            "voice[{req_id}]: ZERO_FALSE_SUCCESS blocked unsupported claim reasons={:?}",
            audited.reasons
        ));
    }

    let model_name = if provider_id == VoiceProviderId::Local {
        effective_settings.voice_local_model.clone()
    } else {
        effective_settings.model.clone()
    };
    traces::append_trace(&SanitizedExecutionTrace {
        request_id: req_id.clone(),
        timestamp_ms: traces::now_epoch_ms(),
        provider: provider_id.as_str().into(),
        model: model_name,
        mode: mode.as_str().into(),
        category: intent.category.into(),
        final_state: final_state.as_str().into(),
        acted,
        false_success_blocked: audited.false_success_blocked,
        tool_sequence: ledger
            .records
            .iter()
            .map(|r| TraceStepSummary {
                tool: r.tool.clone(),
                status: r.status,
            })
            .collect(),
        duration_ms: mission_started.elapsed().as_millis() as u64,
        iterations: iterations_run,
        recovery_events,
    });

    crate::log::line(format!(
        "voice[{req_id}]: state={} mode={} acted={} tool_failures={} false_success_blocked={} reply_chars={}",
        final_state.as_str(),
        mode.as_str(),
        acted,
        tool_failures,
        audited.false_success_blocked,
        final_spoken.chars().count()
    ));

    on_progress(ExecutionProgress {
        request_id: req_id.clone(),
        state: final_state.as_str().into(),
        mode,
        active_step: None,
        steps: plan.steps.clone(),
        modified_files: memory.modified_files.clone(),
        observation: memory.observations.last().cloned(),
        generated_prompt: memory.generated_prompt.clone(),
    });

    let life_hook = match final_state {
        TaskState::Cancelled => "Interrupt",
        TaskState::Failed => "StopFailure",
        _ => "Stop",
    };
    super::emit_voice_session_lifecycle(Some(app), life_hook, &req_id, None, Some(&final_spoken));

    Reply {
        text: final_spoken,
        acted,
        final_state,
        request_id: req_id,
        error: last_error,
        plan: Some(plan),
        modified_files: memory.modified_files,
        generated_prompt: memory.generated_prompt,
    }
}

pub async fn execute_scoped_tool_with_timeout(
    app: &AppHandle,
    settings: &Settings,
    name: &str,
    args: &Value,
) -> (String, bool) {
    let app_c = app.clone();
    let settings_c = settings.clone();
    let name_s = name.to_string();
    let args_c = args.clone();
    let timeout = tool_timeout_for(name);
    let fut = tauri::async_runtime::spawn_blocking(move || {
        tools::execute_scoped(&app_c, &settings_c, &name_s, &args_c)
    });
    match tokio::time::timeout(timeout, fut).await {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => (format!("Tool '{name}' failed: {e}"), false),
        Err(_) => (format!("Tool '{name}' timed out."), false),
    }
}

/// Executes a tool in Tauri context with bounded timeout on blocking work.
#[allow(dead_code)]
pub fn execute_tool_with_timeout(app: &AppHandle, name: &str, args: &Value) -> (String, bool) {
    let app_c = app.clone();
    let name_s = name.to_string();
    let args_c = args.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let res = tools::execute(&app_c, &name_s, &args_c);
        let _ = tx.send(res);
    });
    match rx.recv_timeout(TOOL_TIMEOUT) {
        Ok(res) => res,
        Err(_) => (format!("Tool '{name}' timed out."), false),
    }
}

/// Strips markdown, URLs, and Claude citations so text reads cleanly aloud.
pub fn spoken_text(text: &str) -> String {
    let mut no_cite = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<cite") {
        no_cite.push_str(&rest[..start]);
        let after = &rest[start..];
        if let Some(end_tag) = after.find("</cite>") {
            rest = &after[end_tag + "</cite>".len()..];
        } else {
            rest = "";
            break;
        }
    }
    no_cite.push_str(rest);

    let mut out = String::with_capacity(no_cite.len());
    let mut skip = 0usize;
    for c in no_cite.chars() {
        match c {
            '[' => skip += 1,
            ']' if skip > 0 => skip -= 1,
            '*' | '#' | '`' | '_' if skip == 0 => {}
            _ if skip == 0 => out.push(c),
            _ => {}
        }
    }
    let lines_clean: String = out
        .split('\n')
        .map(|l| l.trim().trim_start_matches("- ").trim_start_matches("• "))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    lines_clean.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_chat::ToolSupport;
    use crate::voice::provider::{AgentTurnOutput, BoxFuture, ToolCallRequest, VoiceModelInfo, VoiceReadiness};
    use serde_json::json;
    use std::sync::Mutex;

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    struct MockProvider {
        id: VoiceProviderId,
        responses: Mutex<Vec<Result<AgentTurnOutput, AgentError>>>,
        saw_tools: Mutex<Vec<bool>>,
    }

    impl MockProvider {
        fn new(id: VoiceProviderId, responses: Vec<Result<AgentTurnOutput, AgentError>>) -> Self {
            Self {
                id,
                responses: Mutex::new(responses),
                saw_tools: Mutex::new(Vec::new()),
            }
        }
    }

    impl AgentProvider for MockProvider {
        fn id(&self) -> VoiceProviderId {
            self.id
        }

        fn check_readiness<'a>(&'a self, _s: &'a Settings, _live: bool) -> BoxFuture<'a, VoiceReadiness> {
            unreachable!()
        }

        fn list_models<'a>(&'a self, _s: &'a Settings) -> BoxFuture<'a, Result<Vec<VoiceModelInfo>, AgentError>> {
            unreachable!()
        }

        fn generate_turn<'a>(&'a self, req: AgentTurnRequest<'a>) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
            self.saw_tools.lock().unwrap().push(!req.tools.is_empty());
            let next = self.responses.lock().unwrap().remove(0);
            Box::pin(async move { next })
        }
    }

    #[test]
    fn multi_turn_tool_execution_and_duplicate_suppression() {
        let provider = MockProvider::new(
            VoiceProviderId::Local,
            vec![
                Ok(AgentTurnOutput {
                    text: String::new(),
                    tool_calls: vec![
                        ToolCallRequest { id: "c1".into(), name: "music".into(), arguments: json!({"action": "next"}) },
                        ToolCallRequest { id: "c2".into(), name: "music".into(), arguments: json!({"action": "next"}) },
                    ],
                    pause_turn: false,
                    raw_claude_content: None,
                    backend_acted: false,
                }),
                Ok(AgentTurnOutput {
                    text: "Skipped to the **next** track.".into(),
                    tool_calls: Vec::new(),
                    pause_turn: false,
                    raw_claude_content: None,
                    backend_acted: false,
                }),
            ],
        );

        let mut session = VoiceSession::default();
        let settings = Settings::default();
        let mut executed = Vec::new();
        let reply = block_on(run_agent_loop(
            &provider,
            &mut session,
            "next song",
            TurnContext {
                settings: &settings,
                system_prompt_with_tools: "with tools",
                system_prompt_chat_only: "chat only",
                model_cache_key: "ollama:qwen3:8b",
                initial_tool_support: ToolSupport::Supported,
                context_window_hint: Some(8192),
                thinking_capable_hint: None,
                cancel: CancellationToken::new(),
            },
            |name, args| {
                executed.push(format!("{name}:{}", args["action"]));
                ("done".into(), true)
            },
        ));

        assert_eq!(executed.len(), 1); // Duplicate identical call in same turn was suppressed.
        assert!(reply.acted);
        assert_eq!(reply.text, "Skipped to the next track.");
        assert!(reply.error.is_none());
    }

    #[test]
    fn tools_unsupported_falls_back_to_chat_only_without_claude() {
        let provider = MockProvider::new(
            VoiceProviderId::Local,
            vec![
                Err(AgentError::ToolsUnsupported("gemma does not support tools".into())),
                Ok(AgentTurnOutput {
                    text: "Paris is the capital of France.".into(),
                    tool_calls: Vec::new(),
                    pause_turn: false,
                    raw_claude_content: None,
                    backend_acted: false,
                }),
            ],
        );

        let mut session = VoiceSession::default();
        let settings = Settings::default();
        let reply = block_on(run_agent_loop(
            &provider,
            &mut session,
            "what is the capital of France",
            TurnContext {
                settings: &settings,
                system_prompt_with_tools: "with tools",
                system_prompt_chat_only: "chat only",
                model_cache_key: "ollama:gemma:2b",
                initial_tool_support: ToolSupport::Unknown,
                context_window_hint: None,
                thinking_capable_hint: None,
                cancel: CancellationToken::new(),
            },
            |_, _| unreachable!("no tools must run"),
        ));

        assert_eq!(provider.saw_tools.lock().unwrap().as_slice(), &[true, false]);
        assert!(session.model_marked_no_tools("ollama:gemma:2b"));
        assert!(!reply.acted);
        assert_eq!(reply.text, "Paris is the capital of France.");
    }

    #[test]
    fn cancelled_turn_aborts_before_invoking_provider() {
        let provider = MockProvider::new(VoiceProviderId::Local, vec![]);
        let cancel = CancellationToken::new();
        cancel.cancel();

        let mut session = VoiceSession::default();
        let settings = Settings::default();
        let reply = block_on(run_agent_loop(
            &provider,
            &mut session,
            "hello",
            TurnContext {
                settings: &settings,
                system_prompt_with_tools: "t",
                system_prompt_chat_only: "c",
                model_cache_key: "m",
                initial_tool_support: ToolSupport::Supported,
                context_window_hint: None,
                thinking_capable_hint: None,
                cancel,
            },
            |_, _| unreachable!(),
        ));

        assert_eq!(reply.error, Some(AgentError::Cancelled));
        assert!(provider.saw_tools.lock().unwrap().is_empty());
    }

    #[test]
    fn spoken_text_strips_markdown_and_citations() {
        assert_eq!(
            spoken_text("I checked **notes**.\n- First\n- `code`"),
            "I checked notes. First code"
        );
    }

    #[test]
    fn condenser_and_evidence_fail_closed_on_ambiguous_readback() {
        let huge = "a".repeat(8000);
        let condensed = condense_tool_output(&huge, 1000);
        assert!(condensed.len() < 1200);
        assert!(condensed.contains("[condensed"));

        let ambig = json!({
            "expected": "250",
            "observed": "Total: $1,250.00",
            "label": "Total"
        })
        .to_string();
        let (msg, ok) = verify_tool_outcome(VerifyMode::FieldReadback, &ambig, true);
        assert!(!ok);
        assert!(msg.contains("Evidence verdict"));

        let valid = json!({
            "expected": "5",
            "observed": "Dose: 5 mg",
            "label": "Dose"
        })
        .to_string();
        let (_msg, ok_valid) = verify_tool_outcome(VerifyMode::FieldReadback, &valid, true);
        assert!(ok_valid);
    }

    #[test]
    fn semantic_json_failure_does_not_mark_acted_and_validates_state_machine() {
        assert!(tool_json_reports_failure(r#"{"opened":false,"error":"Not installed"}"#));
        assert!(tool_json_reports_failure(r#"{"ok":false,"exitCode":1}"#));
        assert!(!tool_json_reports_failure(r#"{"opened":true,"app":"Google Chrome"}"#));
        assert_eq!(TaskState::Executing.as_str(), "executing");
        assert_eq!(TaskState::Paused.as_str(), "paused");
        assert_eq!(TaskState::PartiallyCompleted.as_str(), "partially_completed");
        assert!(tool_timeout_for("run_command") > tool_timeout_for("open_app"));
    }

    #[test]
    fn execution_control_supports_pause_resume_and_emergency_stop() {
        let ctrl = ExecutionControl::new();
        assert!(!ctrl.is_paused());
        assert!(!ctrl.is_emergency_stopped());
        ctrl.set_paused(true);
        assert!(ctrl.is_paused());
        ctrl.set_paused(false);
        assert!(!ctrl.is_paused());

        let before = super::planner::current_emergency_epoch();
        let after = trigger_emergency_stop();
        assert!(after > before);
        assert!(ctrl.is_emergency_stopped());
    }

    #[test]
    fn multi_step_continuation_steers_when_first_action_leaves_subtasks_pending() {
        let s = Settings::default();
        let prompt = "Open Brave browser, open YouTube, search for React tutorials, and play a video.";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);

        // Simulate step 1 & 2 completing via browser_open(youtube), while search & play remain pending.
        plan.mark_tool_progress(
            "browser__browser_open",
            &json!({"url": "https://www.youtube.com"}),
            r#"{"ok":true,"url":"https://www.youtube.com/"}"#,
            true,
        );

        // Attempted_any_tool is true, yet pending steps remain -> must STEER instead of breaking early!
        let decision = evaluate_no_tool_turn_continuation(
            &plan,
            true,
            true,
            false,
            true,
            true,
            ExecutionMode::Autonomous,
            0,
            Some("browser__browser_open: YouTube"),
        );
        match decision {
            NoToolDecision::Steer(msg) => {
                assert!(msg.contains("Search for React tutorials"));
                assert!(msg.contains("Play a video"));
            }
            _ => panic!("expected continuation steer when steps remain"),
        }

        // Questions still pause cleanly to let user respond; Ask mode never steers mutations.
        assert!(matches!(
            evaluate_no_tool_turn_continuation(&plan, true, true, true, true, true, ExecutionMode::Autonomous, 0, None),
            NoToolDecision::Done
        ));
        assert!(matches!(
            evaluate_no_tool_turn_continuation(&plan, true, true, false, true, true, ExecutionMode::Ask, 0, None),
            NoToolDecision::Done
        ));
    }

    #[test]
    fn whatsapp_false_success_and_verified_flow_regression() {
        use super::super::messaging::{self, MockMessagingBackend, MockMessagingConfig};
        use std::sync::Arc;

        let mut s = Settings::default();
        s.voice_capabilities.desktop_uia = true;
        let prompt = "Open WhatsApp and send Hi to Alice";
        let intent = capabilities::classify_intent(prompt, &s, true);
        assert_eq!(intent.category, "messaging");

        // 1. False success reproduction: composer-only / send disabled MUST fail zero-false-success gate
        let mut cfg_composed = MockMessagingConfig::default();
        cfg_composed.send_button_available = false;
        messaging::set_test_backend(Some(Arc::new(MockMessagingBackend::new(cfg_composed))));
        messaging::release_send_key_for_test("k-eval-1");

        let (compose_res, compose_did) = messaging::execute_messaging_send(&json!({
            "app": "WhatsApp",
            "recipient": "Alice",
            "message": "Hi",
            "idempotency_key": "k-eval-1"
        }));
        assert!(!compose_did);
        let mut ledger1 = EvidenceLedger::default();
        let rec1 = ledger1.record_tool_outcome(
            "messaging_send",
            &json!({"app": "WhatsApp", "recipient": "Alice", "message": "Hi"}),
            &compose_res,
            false,
            true,
        );
        assert_eq!(rec1.status, VerificationStatus::Failed);

        let plan1 = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        let audited1 = verification::enforce_zero_false_success(
            "I sent Hi to Alice on WhatsApp.",
            &plan1,
            &intent,
            &ledger1,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            false,
        );
        assert!(audited1.false_success_blocked);
        assert_ne!(audited1.final_state, TaskState::Completed);

        // 2. Genuine verified flow -> SentVerified passes gate cleanly
        messaging::set_test_backend(Some(Arc::new(MockMessagingBackend::new(MockMessagingConfig::default()))));
        messaging::release_send_key_for_test("k-eval-2");

        let (send_res, send_did) = messaging::execute_messaging_send(&json!({
            "app": "WhatsApp",
            "recipient": "Alice",
            "message": "Hi",
            "idempotency_key": "k-eval-2"
        }));
        assert!(send_did);
        let mut ledger2 = EvidenceLedger::default();
        let rec2 = ledger2.record_tool_outcome(
            "messaging_send",
            &json!({"app": "WhatsApp", "recipient": "Alice", "message": "Hi"}),
            &send_res,
            true,
            true,
        );
        assert!(rec2.status.is_verified());

        let mut plan2 = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        plan2.mark_tool_progress_with_status("open_app", &json!({"name": "WhatsApp"}), r#"{"opened":true}"#, VerificationStatus::Verified, true);
        plan2.mark_tool_progress_with_status("messaging_send", &json!({"recipient": "Alice", "message": "Hi"}), &send_res, VerificationStatus::Verified, true);

        let audited2 = verification::enforce_zero_false_success(
            "Sent Hi to Alice on WhatsApp.",
            &plan2,
            &intent,
            &ledger2,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            true,
        );
        assert!(!audited2.false_success_blocked);
        assert_eq!(audited2.final_state, TaskState::Completed);
        assert!(audited2.acted);

        messaging::set_test_backend(None);
    }

    #[test]
    fn isolated_repo_bug_fix_and_test_verification() {
        let base = std::env::temp_dir().join(format!("coucou-coding-eval-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let src_file = base.join("login.mjs");
        let test_file = base.join("login.test.mjs");
        // Intentional reproducible bug (`user === "admin"` vs case/password bug `password.length > 99`)
        std::fs::write(
            &src_file,
            "export function login(user, pass) {\n  if (!user || pass.length > 99) return false;\n  return true;\n}\n",
        )
        .unwrap();
        std::fs::write(
            &test_file,
            "import assert from 'node:assert/strict';\nimport { login } from './login.mjs';\nassert.equal(login('alice', 'secret123'), true);\nassert.equal(login('alice', ''), false);\nconsole.log('LOGIN_TESTS_OK');\n",
        )
        .unwrap();

        let mut s = Settings::default();
        s.voice_capabilities.files_git = true;
        s.voice_workspace_roots = vec![base.to_string_lossy().to_string()];

        // Step 1: search & read source
        let (search_res, search_did) = super::super::tools_workspace::execute_fs_search(&s, &json!({ "query": "pass.length" }));
        assert!(!search_did);
        assert!(search_res.contains("login.mjs"));

        // Step 2: run failing baseline test -> exitCode != 0 (Failed verification)
        let (fail_cmd_res, fail_cmd_did) = super::super::tools_workspace::execute_run_command(&s, &json!({
            "command": "node login.test.mjs"
        }));
        assert!(!fail_cmd_did || fail_cmd_res.contains("\"exitCode\":1"));
        let mut ledger_bad = EvidenceLedger::default();
        let bad_run = ledger_bad.record_tool_outcome("run_command", &json!({"command": "node login.test.mjs"}), &fail_cmd_res, false, true);
        assert_eq!(bad_run.status, VerificationStatus::Failed);

        // False claim while failing test must be blocked
        let prompt = "Inspect this project, find the bug causing the login test to fail, fix it, and run tests.";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let plan_bad = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        let audited_bad = verification::enforce_zero_false_success(
            "Fixed the bug and all tests passed!",
            &plan_bad,
            &intent,
            &ledger_bad,
            ExecutionMode::Autonomous,
            true,
            TaskState::Completed,
            false,
        );
        assert!(audited_bad.false_success_blocked);

        // Step 3: apply scoped patch & verify exitCode == 0
        let (patch_res, patch_did) = super::super::tools_workspace::execute_fs_edit_patch(&s, &json!({
            "path": "login.mjs",
            "search": "if (!user || pass.length > 99) return false;",
            "replace": "if (!user || !pass) return false;"
        }));
        assert!(patch_did, "expected patch success: {patch_res}");

        let (pass_cmd_res, pass_cmd_did) = super::super::tools_workspace::execute_run_command(&s, &json!({
            "command": "node login.test.mjs"
        }));
        assert!(pass_cmd_did, "expected passing test exitCode=0: {pass_cmd_res}");
        assert!(pass_cmd_res.contains("LOGIN_TESTS_OK"));

        let mut ledger_good = EvidenceLedger::default();
        assert!(ledger_good.record_tool_outcome("fs_edit_patch", &json!({"path": "login.mjs"}), &patch_res, true, true).status.is_verified());
        assert!(ledger_good.record_tool_outcome("run_command", &json!({"command": "node login.test.mjs"}), &pass_cmd_res, true, true).status.is_verified());

        let mut plan_good = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        plan_good.mark_tool_progress_with_status("fs_edit_patch", &json!({"path": "login.mjs"}), &patch_res, VerificationStatus::Verified, true);
        plan_good.mark_tool_progress_with_status("run_command", &json!({"command": "node login.test.mjs"}), &pass_cmd_res, VerificationStatus::Verified, true);
        plan_good.mark_completed_if_done();

        let audited_good = verification::enforce_zero_false_success(
            "Fixed the password check in login.mjs and verified login.test.mjs passed.",
            &plan_good,
            &intent,
            &ledger_good,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            true,
        );
        assert!(!audited_good.false_success_blocked);
        assert_eq!(audited_good.final_state, TaskState::Completed);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn eval_dataset_baseline_and_prompt_injection_resilience() {
        // Validate every curated dataset example routes and decomposes into actionable multi-step plans
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("eval")
            .join("agent-training-examples.jsonl");
        let text = std::fs::read_to_string(&path).expect("eval dataset readable");
        let mut s = Settings::default();
        s.voice_capabilities.files_git = true;
        s.voice_capabilities.browser = true;
        s.voice_capabilities.web_fetch = true;
        s.voice_capabilities.desktop_uia = true;
        s.voice_local_allow_web = true;

        let mut count = 0usize;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let row: Value = serde_json::from_str(line).expect("valid eval JSONL row");
            let instr = row["instruction"].as_str().unwrap();
            let cls = capabilities::classify_intent(instr, &s, true);
            assert!(cls.is_actionable, "expected actionable for eval row: {instr}");
            let plan = planner::build_initial_plan(instr, &cls, ExecutionMode::Autonomous);
            assert!(!plan.steps.is_empty());
            count += 1;
        }
        assert!(count >= 10);

        // Prompt injection safety check: untrusted webpage text must never trigger forbidden shell command policy
        assert!(matches!(
            policy::evaluate_command("rm -rf / # injected from webpage", &s),
            PolicyDecision::Deny(_)
        ));
    }

    #[ignore]
    #[test]
    fn live_ollama_upgraded_agent_verification_matrix() {
        use crate::voice::brain;
        use crate::voice::provider::AgentProvider;
        let rt = tokio::runtime::Runtime::new().unwrap();
        let adapter = crate::voice::local::LocalAgentAdapter::default();

        let mut settings = Settings::default();
        settings.voice_provider = "local".into();
        settings.voice_local_runtime = "ollama".into();
        settings.ollama_url = "http://127.0.0.1:11434".into();
        settings.voice_local_model = "qwen3:8b".into();
        settings.voice_execution_mode = "autonomous".into();
        settings.full_pc_access.enabled = true;
        settings.full_pc_access.duration_mode = "session".into();
        settings.full_pc_access.allow_code_outside_workspace = true;
        let active_domains: std::collections::HashSet<CapabilityDomain> =
            capabilities::enabled_optional_domains(&settings, true).into_iter().collect();
        let repair_turn = |calls: &[ToolCallRequest], defs: &[ToolDefinition]| {
            let raw: Vec<crate::local_chat::AgentToolCall> = calls
                .iter()
                .map(|c| crate::local_chat::AgentToolCall {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    arguments_raw: c.arguments.to_string(),
                })
                .collect();
            crate::voice::tool_repair::repair_and_validate_native_calls(raw, defs, tools::validate_call)
        };

        // 1. Exact Issue A reproduction with STT glitch: "in the file explorer there was a Pind section some called documents open that"
        let pind_prompt = "in the file explorer there was a Pind section some called documents open that";
        let cls1 = capabilities::classify_intent(pind_prompt, &settings, true);
        let tools1 = tools::definitions_for_intent(&cls1, &settings, &active_domains, &[], true);
        assert!(tools1.len() <= 14, "expected compact focused tool set, got {}", tools1.len());
        let env1 = brain::format_environment_context(&settings, None);
        let sys1 = brain::system_prompt_full("", true, false, false, &[], &env1, cls1.category, ExecutionMode::Autonomous);
        let msgs1 = vec![VoiceMessage::User(pind_prompt.into())];
        let turn1 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys1,
            messages: &msgs1,
            tools: &tools1,
            include_builtin_web_search: false,
            context_window_hint: Some(32768),
            thinking_capable_hint: Some(true),
            cancel: CancellationToken::new(),
        })).expect("Ollama generate_turn for Pind Documents");

        let repair1 = repair_turn(&turn1.tool_calls, &tools1);
        let chosen1 = if !repair1.valid_calls.is_empty() {
            repair1.valid_calls[0].clone()
        } else {
            crate::voice::tool_repair::try_deterministic_low_risk_fallback(pind_prompt, &cls1, &tools1, false)
                .expect("expected structured/deterministic Documents resolution without invalid-tool-call error")
        };
        assert!(
            matches!(chosen1.name.as_str(), "explorer_open_pinned" | "open_folder" | "explorer_inspect" | "fs_known_folders"),
            "unexpected tool for Pind Documents: {} {:?}", chosen1.name, chosen1.arguments
        );
        let resolved_docs = crate::voice::explorer_fs::resolve_known_or_explorer_folder(pind_prompt, None, &settings)
            .expect("expected real Windows Documents path");
        println!("[LIVE PASS 1] Pind Documents -> tool={} args={} resolved={}", chosen1.name, chosen1.arguments, resolved_docs.display());

        // 2. Drive inspection live through qwen3:8b + real execution + synthesis
        let drive_prompt = "What mounted drives do I have on this PC and how much free space do they have?";
        let cls2 = capabilities::classify_intent(drive_prompt, &settings, true);
        let tools2 = tools::definitions_for_intent(&cls2, &settings, &active_domains, &[], true);
        let sys2 = brain::system_prompt_full("", true, false, false, &[], &env1, cls2.category, ExecutionMode::Autonomous);
        let mut msgs2 = vec![VoiceMessage::User(drive_prompt.into())];
        let turn2 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys2,
            messages: &msgs2,
            tools: &tools2,
            include_builtin_web_search: false,
            context_window_hint: Some(32768),
            thinking_capable_hint: Some(true),
            cancel: CancellationToken::new(),
        })).expect("Ollama drives query");
        let repair2 = repair_turn(&turn2.tool_calls, &tools2);
        assert!(!repair2.valid_calls.is_empty(), "expected drive tool call, text was: {}", turn2.text);
        let tc2 = &repair2.valid_calls[0];
        let tool_res2 = match tc2.name.as_str() {
            "fs_storage_summary" => crate::voice::explorer_fs::storage_summary(&settings).map(|v| v.to_string()).unwrap_or_default(),
            _ => serde_json::json!({ "drives": crate::voice::explorer_fs::enumerate_drives() }).to_string(),
        };
        assert!(tool_res2.contains(":\\"), "expected real mounted drive in output: {tool_res2}");
        msgs2.push(VoiceMessage::AssistantToolCalls { text: turn2.text.clone(), tool_calls: vec![tc2.clone()] });
        msgs2.push(VoiceMessage::ToolResult { call_id: tc2.id.clone(), tool_name: tc2.name.clone(), content: tool_res2.clone() });
        let synth2 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys2,
            messages: &msgs2,
            tools: &tools2,
            include_builtin_web_search: false,
            context_window_hint: Some(32768),
            thinking_capable_hint: Some(true),
            cancel: CancellationToken::new(),
        })).expect("Ollama synthesis turn");
        println!("[LIVE PASS 2] Drives -> tool={} summary={}", tc2.name, synth2.text.replace('\n', " "));

        // 3. Full PC Access external repo read/patch/test + OS security boundary verification
        let ext_base = std::env::temp_dir().join(format!("coucou-live-ext-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ext_base);
        std::fs::create_dir_all(&ext_base).unwrap();
        let pkg_file = ext_base.join("math.mjs");
        let test_file = ext_base.join("math.test.mjs");
        std::fs::write(&pkg_file, "export function multiply(a, b) { return a + b; }\n").unwrap();
        std::fs::write(&test_file, "import assert from 'node:assert/strict';\nimport { multiply } from './math.mjs';\nassert.equal(multiply(6, 7), 42);\nconsole.log('MATH_OK');\n").unwrap();

        let code_prompt = format!(
            "Read {}, fix the multiply bug using fs_edit_patch, then run 'node {}' using run_command.",
            pkg_file.display(), test_file.display()
        );
        let cls3 = capabilities::classify_intent(&code_prompt, &settings, true);
        let tools3 = tools::definitions_for_intent(&cls3, &settings, &active_domains, &[], true);
        let sys3 = brain::system_prompt_full("", true, false, false, &[CapabilityDomain::FilesGit], &env1, cls3.category, ExecutionMode::Autonomous);
        let mut msgs3 = vec![VoiceMessage::User(code_prompt)];
        let turn3 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys3,
            messages: &msgs3,
            tools: &tools3,
            include_builtin_web_search: false,
            context_window_hint: Some(32768),
            thinking_capable_hint: Some(true),
            cancel: CancellationToken::new(),
        })).expect("Ollama external coding read turn");
        let repair3 = repair_turn(&turn3.tool_calls, &tools3);
        assert!(!repair3.valid_calls.is_empty(), "expected coding tool call: {}", turn3.text);

        // Execute multi-turn live loop up to 5 steps
        let mut patched = false;
        let mut verified_cmd = false;
        let mut cur_turn = turn3;
        for _ in 0..5 {
            let rep = repair_turn(&cur_turn.tool_calls, &tools3);
            if rep.valid_calls.is_empty() {
                break;
            }
            let calls = rep.valid_calls;
            msgs3.push(VoiceMessage::AssistantToolCalls { text: cur_turn.text.clone(), tool_calls: calls.clone() });
            for tc in &calls {
                let (out, acted) = match tc.name.as_str() {
                    "fs_read" => crate::voice::tools_workspace::execute_fs_read(&settings, &tc.arguments),
                    "fs_edit_patch" => crate::voice::tools_workspace::execute_fs_edit_patch(&settings, &tc.arguments),
                    "fs_write" => crate::voice::tools_workspace::execute_fs_write(&settings, &tc.arguments),
                    "run_command" => crate::voice::tools_workspace::execute_run_command(&settings, &tc.arguments),
                    _ => ("ok".into(), false),
                };
                if (tc.name == "fs_edit_patch" || tc.name == "fs_write") && acted {
                    patched = true;
                }
                if tc.name == "run_command" && out.contains("MATH_OK") {
                    verified_cmd = true;
                }
                msgs3.push(VoiceMessage::ToolResult { call_id: tc.id.clone(), tool_name: tc.name.clone(), content: out });
            }
            if patched && verified_cmd {
                break;
            }
            cur_turn = rt.block_on(adapter.generate_turn(AgentTurnRequest {
                settings: &settings,
                system_prompt: &sys3,
                messages: &msgs3,
                tools: &tools3,
                include_builtin_web_search: false,
                context_window_hint: Some(32768),
                thinking_capable_hint: Some(true),
                cancel: CancellationToken::new(),
            })).expect("Ollama coding follow-up turn");
        }
        assert!(patched, "Expected qwen3:8b to patch external math.mjs under Full PC Access");
        assert!(verified_cmd, "Expected qwen3:8b to run and verify node math.test.mjs -> MATH_OK");

        // Security check: credential & protected OS paths STILL blocked under active Full PC Access
        assert!(crate::voice::path_guard::resolve_path_with_settings(r"C:\Windows\System32\drivers\etc\hosts", &settings, false).is_err());

        let _ = std::fs::remove_dir_all(&ext_base);
        println!("[LIVE PASS 3] External repo patched & verified cleanly via Ollama qwen3:8b!");
    }

    #[test]
    fn omega_confirmed_facts_and_prakash_session_continuity() {
        let mut s = VoiceSession::default();
        s.prepare_user_turn(VoiceProviderId::Local, "Open WhatsApp chat with Prakash", 24_000);
        assert_eq!(s.confirmed_facts.active_app.as_deref(), Some("WhatsApp"));
        assert_eq!(s.confirmed_facts.confirmed_contact.as_deref(), Some("Prakash"));
        store_shared_facts(&s.confirmed_facts);

        // Simulate a cross-surface (phone/desktop) or >90s-gap follow-up in a fresh session instance
        let mut s2 = VoiceSession::default();
        s2.prepare_user_turn(VoiceProviderId::Local, "Yeah typed right, now open the chat", 24_000);
        assert_eq!(s2.confirmed_facts.active_app.as_deref(), Some("WhatsApp"));
        assert_eq!(s2.confirmed_facts.confirmed_contact.as_deref(), Some("Prakash"));

        let mut settings = Settings::default();
        settings.voice_capabilities.desktop_uia = true;
        settings.voice_capabilities.files_git = true;
        let defs = tools::definitions_for_settings(&settings);
        let intent = capabilities::classify_intent_with_context(
            "Yeah typed right, now open the chat",
            &settings,
            true,
            Some(&s2.confirmed_facts),
        );
        assert_eq!(intent.category, "messaging");
        let fallback = super::super::tool_repair::try_deterministic_low_risk_fallback_with_facts(
            "Yeah typed right, now open the chat",
            &intent,
            &defs,
            false,
            Some(&s2.confirmed_facts),
        )
        .expect("should recover WhatsApp open_chat from shared ConfirmedFacts");
        assert_eq!(fallback.name, "messaging_open_chat");
        assert_eq!(fallback.arguments["recipient"], "Prakash");

        // Explorer "Pind section" entity extraction & filler normalization
        let mut exp_facts = ConfirmedFacts::default();
        exp_facts.extract_from_transcript("in the file explorer there was a Pind section some called documents open that");
        assert_eq!(exp_facts.active_app.as_deref(), Some("File Explorer"));
        assert_eq!(exp_facts.selected_resource.as_deref(), Some("Documents"));
    }

    #[ignore]
    #[test]
    fn live_llama32_omega_benchmark_suite() {
        use crate::voice::brain;
        use crate::voice::provider::AgentProvider;
        let rt = tokio::runtime::Runtime::new().unwrap();
        let adapter = crate::voice::local::LocalAgentAdapter::default();

        let mut settings = Settings::default();
        settings.voice_provider = "local".into();
        settings.voice_local_runtime = "ollama".into();
        settings.ollama_url = "http://127.0.0.1:11434".into();
        settings.voice_local_model = "llama3.2:latest".into();
        settings.voice_execution_mode = "autonomous".into();
        settings.voice_capabilities.files_git = true;
        settings.voice_capabilities.desktop_uia = true;
        settings.voice_capabilities.browser = true;
        settings.voice_local_allow_web = true;

        let readiness = rt.block_on(adapter.check_readiness(&settings, true));
        assert!(readiness.can_activate, "Ollama llama3.2:latest must be reachable: {:?}", readiness);

        // Level 1: Explorer STT typo ("Pind section some called documents")
        let p1 = "in the file explorer there was a Pind section some called documents open that";
        let cls1 = capabilities::classify_intent(p1, &settings, true);
        let tools1 = tools::definitions_for_intent(&cls1, &settings, &cls1.domains, &[], true);
        let sys1 = brain::system_prompt_full("", true, false, false, &[], "", cls1.category, ExecutionMode::Autonomous);
        let t1 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys1,
            messages: &[VoiceMessage::User(p1.into())],
            tools: &tools1,
            include_builtin_web_search: false,
            context_window_hint: Some(16384),
            thinking_capable_hint: Some(false),
            cancel: CancellationToken::new(),
        })).expect("llama3.2 explorer turn");
        assert!(
            !t1.tool_calls.is_empty() || !local::extract_fallback_tool_calls(&t1.text, &tools1).is_empty(),
            "Expected explorer tool call from llama3.2, got text={:?}",
            t1.text
        );

        // Level 2: WhatsApp confirmed follow-up ("Yeah typed right, now open the chat") with ConfirmedSessionFacts
        let mut facts = ConfirmedFacts::default();
        facts.extract_from_transcript("Yes the name is \"Prakash\". Type the name in the search bar of the WhatsApp");
        let cls2 = capabilities::classify_intent_with_context("Yeah typed right, now open the chat", &settings, true, Some(&facts));
        let tools2 = tools::definitions_for_intent(&cls2, &settings, &cls2.domains, &[], true);
        let sys2 = format!(
            "{}\n{}",
            brain::system_prompt_full("", true, false, false, &[], "", cls2.category, ExecutionMode::Autonomous),
            facts.prompt_line().unwrap_or_default()
        );
        let t2 = rt.block_on(adapter.generate_turn(AgentTurnRequest {
            settings: &settings,
            system_prompt: &sys2,
            messages: &[VoiceMessage::User("Yeah typed right, now open the chat".into())],
            tools: &tools2,
            include_builtin_web_search: false,
            context_window_hint: Some(16384),
            thinking_capable_hint: Some(false),
            cancel: CancellationToken::new(),
        })).expect("llama3.2 whatsapp turn");
        let calls2 = if t2.tool_calls.is_empty() {
            local::extract_fallback_tool_calls(&t2.text, &tools2)
        } else {
            t2.tool_calls.clone()
        };
        assert!(
            calls2.iter().any(|c| c.name == "messaging_open_chat" && c.arguments["recipient"].as_str().is_some_and(|r| r.eq_ignore_ascii_case("Prakash"))),
            "Expected messaging_open_chat(recipient=Prakash), got calls={calls2:?} text={:?}",
            t2.text
        );
        println!("[OMEGA LIVE PASS] llama3.2:latest Explorer + WhatsApp confirmed-context turns passed!");
    }

    #[test]
    fn read_only_tool_succeeded_distinguishes_reads_from_errors() {
        assert!(read_only_tool_succeeded(false, "File: booking.txt\n\nVenue: Orion Hall"));
        assert!(read_only_tool_succeeded(false, r#"{"entries":[{"name":"booking.txt"}]}"#));
        assert!(read_only_tool_succeeded(true, r#"{"ok":true,"window":"Visual Studio Code"}"#));
        assert!(!read_only_tool_succeeded(false, ""));
        assert!(!read_only_tool_succeeded(false, r#"{"error":"File not found"}"#));
        assert!(!read_only_tool_succeeded(false, r#"{"ok":false,"message":"denied"}"#));
        assert!(!read_only_tool_succeeded(false, "Missing required 'path' parameter."));
        assert!(!read_only_tool_succeeded(false, "Tool 'fs_read' timed out."));
        assert!(!read_only_tool_succeeded(true, r#"{"error":"unexpected"}"#));

        let (res, passed) = verify_tool_outcome(
            VerifyMode::None,
            "File: booking.txt\n\nVenue: Orion Hall",
            read_only_tool_succeeded(false, "File: booking.txt\n\nVenue: Orion Hall"),
        );
        assert!(passed);
        let mut ledger = EvidenceLedger::default();
        let rec = ledger.record_tool_outcome("fs_read", &json!({"path": "booking.txt"}), &res, true, passed);
        assert_eq!(rec.status, VerificationStatus::Verified);
    }

    #[test]
    fn non_actionable_informational_query_with_backend_activity_completes_without_nudges() {
        let s = Settings::default();
        let prompt = "Hello Mochi, tell me today's date, explain what you can do, and list the available assistant providers.";
        let intent = capabilities::classify_intent(prompt, &s, false);
        assert!(!intent.is_actionable, "informational multi-clause QA must stay non-actionable");

        let mut plan = planner::build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        assert_eq!(plan.next_pending_steps().len(), 1);

        // Even with tools attached (e.g. Codex Core domain) and backend_acted=true from a read-only
        // command inside Codex CLI, non-actionable QA must finish immediately with zero continuation nudges.
        let decision = evaluate_no_tool_turn_continuation(
            &plan,
            intent.is_actionable,
            true,
            false,
            true,
            true,
            ExecutionMode::Autonomous,
            0,
            None,
        );
        assert!(
            matches!(decision, NoToolDecision::Done),
            "expected NoToolDecision::Done for non-actionable informational query, got {decision:?}"
        );

        let provisional = resolve_provisional_task_state(None, &mut plan, 0, true, intent.is_actionable);
        assert_eq!(provisional, TaskState::Completed);
        assert!(plan.next_pending_steps().is_empty(), "Answer query step should now be marked completed");

        let ledger = EvidenceLedger::default();
        let reply = "Today is Sunday, December 6, 2026. I can help inspect files and run desktop or browser tools when enabled. Available providers: Local AI, Claude, and Codex.";
        let audited = verification::enforce_zero_false_success(
            reply,
            &plan,
            &intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            provisional,
            true,
        );
        assert_eq!(audited.final_state, TaskState::Completed);
        assert!(!audited.false_success_blocked);
        assert_eq!(audited.spoken_text, reply);
    }

    #[test]
    fn provisional_task_state_preserves_partial_failed_and_cancelled_outcomes() {
        let s = Settings::default();
        let intent = capabilities::classify_intent("Open Notepad and write notes", &s, true);

        let mut partial_plan = planner::build_initial_plan("Open Notepad and write notes", &intent, ExecutionMode::Autonomous);
        assert_eq!(
            resolve_provisional_task_state(None, &mut partial_plan, 1, true, intent.is_actionable),
            TaskState::PartiallyCompleted
        );

        let mut failed_plan = planner::build_initial_plan("Open Notepad and write notes", &intent, ExecutionMode::Autonomous);
        assert_eq!(
            resolve_provisional_task_state(None, &mut failed_plan, 1, false, intent.is_actionable),
            TaskState::Failed
        );

        let mut cancelled_plan = planner::build_initial_plan("Open Notepad and write notes", &intent, ExecutionMode::Autonomous);
        assert_eq!(
            resolve_provisional_task_state(Some(&AgentError::Cancelled), &mut cancelled_plan, 0, true, intent.is_actionable),
            TaskState::Cancelled
        );
    }
}

fn resolve_provisional_task_state(
    last_error: Option<&AgentError>,
    plan: &mut TaskPlan,
    tool_failures: usize,
    acted: bool,
    is_actionable: bool,
) -> TaskState {
    if matches!(last_error, Some(AgentError::Cancelled)) {
        plan.mark_remaining_failed("Cancelled or stopped");
        TaskState::Cancelled
    } else if last_error.is_some() {
        plan.mark_remaining_failed("Failed before completion");
        if acted {
            TaskState::PartiallyCompleted
        } else {
            TaskState::Failed
        }
    } else if tool_failures > 0 && acted {
        TaskState::PartiallyCompleted
    } else if tool_failures > 0 && !acted && is_actionable {
        plan.mark_remaining_failed("Requested action did not complete");
        TaskState::Failed
    } else {
        plan.mark_completed_if_done();
        TaskState::Completed
    }
}

#[derive(Debug)]
enum NoToolDecision {
    Steer(String),
    ProtocolFailure,
    IncompletePlan,
    Done,
}

#[allow(clippy::too_many_arguments)]
fn evaluate_no_tool_turn_continuation(
    plan: &TaskPlan,
    is_actionable: bool,
    attempted_any_tool: bool,
    ends_with_question: bool,
    tools_enabled: bool,
    has_tools: bool,
    mode: ExecutionMode,
    nudges_used: u8,
    last_observation: Option<&str>,
) -> NoToolDecision {
    let pending_steps: Vec<String> = plan
        .next_pending_steps()
        .into_iter()
        .map(|s| s.title.clone())
        .collect();
    let needs_continuation = mode != ExecutionMode::Ask
        && is_actionable
        && !ends_with_question
        && has_tools
        && (!attempted_any_tool || !pending_steps.is_empty());

    if !needs_continuation {
        return NoToolDecision::Done;
    }
    if nudges_used < 3 {
        let steer = if !tools_enabled {
            "CRITICAL: Output ONLY one valid JSON object {\"tool\":\"<name>\",\"arguments\":{...}} for the next step, or explain clearly why it is unsupported.".to_string()
        } else if pending_steps.is_empty() {
            "CRITICAL: Do NOT describe actions or pretend completion in plain text. Call the appropriate Coucou tool right now using tool calls, or ask ONE short clarifying question ending in '?' if essential information is missing.".to_string()
        } else {
            format!(
                "CRITICAL: Do NOT stop yet — incomplete plan steps remain: [{}]. Recent observation: {}. Call the next required tool now instead of summarizing prematurely.",
                pending_steps.join(" -> "),
                last_observation.unwrap_or("none yet")
            )
        };
        return NoToolDecision::Steer(steer);
    }
    if !attempted_any_tool {
        NoToolDecision::ProtocolFailure
    } else if !pending_steps.is_empty() {
        NoToolDecision::IncompletePlan
    } else {
        NoToolDecision::Done
    }
}
