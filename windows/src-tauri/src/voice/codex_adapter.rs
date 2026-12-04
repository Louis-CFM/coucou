// Codex app-server v2 voice runtime adapter for « OK Coucou ».
// Implements `AgentProvider` via `codex app-server` stdio JSON-RPC (extending codex_plan.rs's
// process hygiene) while bridging command/file approvals to Coucou's Island click-only card
// and exposing Coucou's local tools via Codex `dynamicTools` (`item/tool/call`).

use std::future::Future;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};

use crate::companion_ai::CancellationToken;
use crate::i18n::t;
use crate::local_chat::ToolSupport;
use crate::platform;
use crate::settings::Settings;

use super::policy::{self, evaluate_command, extract_target_label, scrubbed_child_env, PolicyDecision};
use super::provider::{
    AgentError, AgentProvider, AgentTurnOutput, AgentTurnRequest, BoxFuture, ProviderCapabilities,
    ReadinessState, ToolCallRequest, ToolDefinition, VoiceMessage, VoiceModelInfo, VoiceProviderId,
    VoiceReadiness,
};

const MAX_LINE: usize = 2 * 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(12);
const TURN_TIMEOUT: Duration = Duration::from_secs(180);

pub type ApprovalFuture<'a> = Pin<Box<dyn Future<Output = bool> + Send + 'a>>;
pub type ToolExecFuture<'a> = Pin<Box<dyn Future<Output = (String, bool)> + Send + 'a>>;

pub struct CodexAgentAdapter;

impl Default for CodexAgentAdapter {
    fn default() -> Self {
        Self
    }
}

struct ManagedCodex {
    child: Child,
    pid: Option<u32>,
}

impl Drop for ManagedCodex {
    fn drop(&mut self) {
        if let Some(pid) = self.pid {
            kill_tree(pid);
        }
        let _ = self.child.start_kill();
    }
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
fn kill_tree(_pid: u32) {}

fn spawn_codex_app_server(cwd: Option<&str>) -> Result<ManagedCodex, AgentError> {
    let exe = platform::cli_candidates("codex")
        .into_iter()
        .next()
        .ok_or_else(|| AgentError::Unreachable(t("Install Codex CLI to use Codex with OK Coucou.")))?;

    let mut cmd = Command::new(&exe);
    cmd.arg("app-server")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear();

    for (k, v) in scrubbed_child_env() {
        cmd.env(k, v);
    }

    // Preserve node directory precedence like codex_plan.rs for npm .cmd shims,
    // plus any user-home env needed by Codex's own auth store (`CODEX_HOME`, etc.).
    for auth_env in ["CODEX_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"] {
        if let Ok(val) = std::env::var(auth_env) {
            cmd.env(auth_env, val);
        }
    }

    if let Some(dir) = exe.parent() {
        let mut dirs = vec![dir.to_path_buf()];
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        if let Ok(joined) = std::env::join_paths(dirs) {
            cmd.env("PATH", joined);
        }
    }

    if let Some(dir) = cwd.filter(|c| !c.trim().is_empty()) {
        if std::path::Path::new(dir).is_dir() {
            cmd.current_dir(dir);
        }
    }

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| AgentError::Unreachable(format!("Could not start `codex app-server`: {e}")))?;
    let pid = child.id();
    Ok(ManagedCodex { child, pid })
}

async fn write_line<W: AsyncWrite + Unpin>(writer: &mut W, payload: &Value) -> Result<(), AgentError> {
    let mut s = serde_json::to_string(payload).map_err(|e| AgentError::Protocol(e.to_string()))?;
    s.push('\n');
    writer
        .write_all(s.as_bytes())
        .await
        .map_err(|e| AgentError::Unreachable(format!("Failed writing to Codex app-server: {e}")))?;
    writer
        .flush()
        .await
        .map_err(|e| AgentError::Unreachable(format!("Failed flushing Codex stdin: {e}")))?;
    Ok(())
}

async fn read_line_capped<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> Result<usize, AgentError> {
    buf.clear();
    let mut total = 0usize;
    loop {
        let avail = reader
            .fill_buf()
            .await
            .map_err(|e| AgentError::Protocol(format!("Error reading from Codex app-server: {e}")))?;
        if avail.is_empty() {
            return Ok(total);
        }
        if let Some(nl) = avail.iter().position(|&b| b == b'\n') {
            let take = nl + 1;
            if total + take > MAX_LINE {
                return Err(AgentError::Protocol("Codex app-server line exceeded limit.".into()));
            }
            buf.extend_from_slice(&avail[..take]);
            reader.consume(take);
            return Ok(total + take);
        }
        let len = avail.len();
        if total + len > MAX_LINE {
            return Err(AgentError::Protocol("Codex app-server message exceeded limit.".into()));
        }
        buf.extend_from_slice(avail);
        total += len;
        reader.consume(len);
    }
}

async fn rpc_call<R, W>(
    reader: &mut R,
    writer: &mut W,
    next_id: &AtomicU64,
    method: &str,
    params: Value,
    timeout: Duration,
    cancel: &CancellationToken,
) -> Result<Value, AgentError>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let req_id = next_id.fetch_add(1, Ordering::Relaxed);
    let payload = json!({
        "id": req_id,
        "method": method,
        "params": params,
    });
    write_line(writer, &payload).await?;

    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut buf = Vec::with_capacity(4096);

    loop {
        let n = tokio::select! {
            _ = cancel.cancelled() => return Err(AgentError::Cancelled),
            _ = &mut deadline => return Err(AgentError::Timeout(format!("Codex `{method}` timed out."))),
            res = read_line_capped(reader, &mut buf) => res?,
        };
        if n == 0 {
            return Err(AgentError::Unreachable("Codex app-server closed connection.".into()));
        }
        let line = String::from_utf8_lossy(&buf);
        let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if msg.get("id").and_then(Value::as_u64) == Some(req_id) && msg.get("method").is_none() {
            if let Some(err) = msg.get("error") {
                let code = err.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let emsg = err.get("message").and_then(Value::as_str).unwrap_or("Codex RPC error");
                return Err(classify_codex_error(code, emsg));
            }
            return Ok(msg.get("result").cloned().unwrap_or_else(|| json!({})));
        }
    }
}

fn classify_codex_error(code: i64, msg: &str) -> AgentError {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("unauthorized") || lower.contains("not signed in") || lower.contains("api key") || lower.contains("login") {
        AgentError::AuthRejected(msg.to_string())
    } else if lower.contains("context") || lower.contains("window") {
        AgentError::ContextLimit(msg.to_string())
    } else if lower.contains("model") && lower.contains("not found") {
        AgentError::ModelUnavailable(msg.to_string())
    } else {
        AgentError::Protocol(format!("Codex ({code}): {msg}"))
    }
}

async fn initialize_session<R, W>(
    reader: &mut R,
    writer: &mut W,
    next_id: &AtomicU64,
    cancel: &CancellationToken,
) -> Result<(), AgentError>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    rpc_call(
        reader,
        writer,
        next_id,
        "initialize",
        json!({
            "clientInfo": {
                "name": "coucou",
                "title": "Coucou",
                "version": env!("CARGO_PKG_VERSION"),
            },
            "capabilities": {
                "experimentalApi": true
            }
        }),
        PROBE_TIMEOUT,
        cancel,
    )
    .await?;

    write_line(writer, &json!({ "method": "initialized" })).await?;
    Ok(())
}

pub async fn probe_over_streams<R, W>(
    reader: &mut R,
    writer: &mut W,
    cancel: &CancellationToken,
) -> VoiceReadiness
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let started = std::time::Instant::now();
    let next_id = AtomicU64::new(1);

    if let Err(err) = initialize_session(reader, writer, &next_id, cancel).await {
        return codex_readiness_error(ReadinessState::Unavailable, err.to_string(), None);
    }

    let account_res = rpc_call(
        reader,
        writer,
        &next_id,
        "account/read",
        json!({ "refreshToken": false }),
        PROBE_TIMEOUT,
        cancel,
    )
    .await;

    let (authenticated, account_note) = match account_res {
        Ok(val) => {
            let has_acct = !val["account"].is_null();
            let requires_auth = val["requiresOpenaiAuth"].as_bool().unwrap_or(true);
            let ok = has_acct || !requires_auth;
            let note = if let Some(email) = val.pointer("/account/email").and_then(Value::as_str) {
                Some(format!("Signed in as {email}"))
            } else if !val["account"].is_null() {
                Some("Codex authenticated".into())
            } else {
                None
            };
            (ok, note)
        }
        Err(AgentError::AuthRejected(msg)) => {
            return codex_readiness_error(ReadinessState::MissingAuth, msg, None);
        }
        Err(_) => (true, None),
    };

    if !authenticated {
        return codex_readiness_error(
            ReadinessState::MissingAuth,
            t("Sign in to Codex in your terminal (`codex login`) to use Codex."),
            None,
        );
    }

    let models_res = rpc_call(
        reader,
        writer,
        &next_id,
        "model/list",
        json!({ "includeHidden": false }),
        PROBE_TIMEOUT,
        cancel,
    )
    .await;

    let models: Vec<VoiceModelInfo> = models_res
        .ok()
        .and_then(|v| v["data"].as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| {
            let id = m["id"].as_str().or_else(|| m["model"].as_str())?.to_string();
            let label = m["displayName"].as_str().unwrap_or(&id).to_string();
            Some(VoiceModelInfo {
                id,
                label,
                runtime: "codex".into(),
                is_cloud_backed: true,
                tool_support: ToolSupport::Supported,
                loaded: Some(true),
                thinking_capable: Some(true),
                vision_capable: Some(true),
                context_window: None,
                parameter_size: None,
                size_bytes: None,
                specialized: None,
                edition: None,
                base_model: None,
            })
        })
        .collect();

    let default_model = models
        .first()
        .map(|m| m.id.clone())
        .unwrap_or_else(|| "codex".to_string());

    VoiceReadiness {
        provider: VoiceProviderId::Codex,
        state: ReadinessState::Ready,
        can_activate: true,
        summary: t("Codex ready."),
        detail: account_note,
        runtime: Some("codex".into()),
        runtime_name: Some("Codex CLI".into()),
        runtime_url: None,
        model: default_model,
        loopback: Some(false),
        is_cloud_backed: true,
        latency_ms: Some(started.elapsed().as_millis() as u64),
        capabilities: ProviderCapabilities {
            streaming: true,
            tool_calling: ToolSupport::Supported,
            built_in_web_search: true,
            vision: true,
            thinking_control: true,
        },
        models,
    }
}

fn codex_readiness_error(state: ReadinessState, summary: String, detail: Option<String>) -> VoiceReadiness {
    VoiceReadiness {
        provider: VoiceProviderId::Codex,
        state,
        can_activate: false,
        summary,
        detail,
        runtime: Some("codex".into()),
        runtime_name: Some("Codex CLI".into()),
        runtime_url: None,
        model: String::new(),
        loopback: Some(false),
        is_cloud_backed: true,
        latency_ms: None,
        capabilities: ProviderCapabilities {
            streaming: false,
            tool_calling: ToolSupport::Supported,
            built_in_web_search: true,
            vision: false,
            thinking_control: false,
        },
        models: Vec::new(),
    }
}

pub fn to_dynamic_tools(tools: &[ToolDefinition]) -> Vec<Value> {
    tools
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "name": t.name,
                "description": t.description,
                "inputSchema": t.parameters,
            })
        })
        .collect()
}

pub fn latest_user_transcript(messages: &[VoiceMessage]) -> String {
    messages
        .iter()
        .rev()
        .find_map(|m| match m {
            VoiceMessage::User(s) => Some(s.clone()),
            _ => None,
        })
        .unwrap_or_default()
}

/// Executes one voice turn against a Codex `app-server` JSON-RPC stream, bridging server-side
/// command/file approval requests and `item/tool/call` dynamic tool callbacks cleanly.
pub async fn run_turn_over_streams<R, W, A, T>(
    reader: &mut R,
    writer: &mut W,
    settings: &Settings,
    system_prompt: &str,
    user_text: &str,
    tools: &[ToolDefinition],
    cancel: &CancellationToken,
    mut on_approval: A,
    mut on_dynamic_tool: T,
) -> Result<AgentTurnOutput, AgentError>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
    A: FnMut(String, String, Value) -> ApprovalFuture<'static>,
    T: FnMut(String, Value) -> ToolExecFuture<'static>,
{
    if user_text.trim().is_empty() {
        return Err(AgentError::Protocol("Empty voice prompt.".into()));
    }
    let next_id = AtomicU64::new(1);
    initialize_session(reader, writer, &next_id, cancel).await?;

    let cwd = settings
        .voice_workspace_roots
        .first()
        .cloned()
        .filter(|s| !s.trim().is_empty());
    let sandbox = if cwd.is_some() { "workspace-write" } else { "read-only" };
    let dynamic_tools = to_dynamic_tools(tools);

    let thread_res = rpc_call(
        reader,
        writer,
        &next_id,
        "thread/start",
        json!({
            "cwd": cwd,
            "approvalPolicy": "on-request",
            "sandbox": sandbox,
            "developerInstructions": system_prompt,
            "ephemeral": true,
            "dynamicTools": dynamic_tools,
        }),
        PROBE_TIMEOUT,
        cancel,
    )
    .await?;

    let thread_id = thread_res["thread"]["id"]
        .as_str()
        .ok_or_else(|| AgentError::Protocol("Codex did not return thread.id".into()))?
        .to_string();

    let turn_res = rpc_call(
        reader,
        writer,
        &next_id,
        "turn/start",
        json!({
            "threadId": thread_id,
            "input": [{ "type": "text", "text": user_text }],
        }),
        PROBE_TIMEOUT,
        cancel,
    )
    .await?;

    let turn_id = turn_res["turn"]["id"].as_str().unwrap_or("").to_string();

    let mut delta_buf = String::new();
    let mut final_agent_msg: Option<String> = None;
    let mut acted = false;
    let mut raw_buf = Vec::with_capacity(4096);
    let deadline = tokio::time::sleep(TURN_TIMEOUT);
    tokio::pin!(deadline);

    loop {
        let n = tokio::select! {
            _ = cancel.cancelled() => {
                if !turn_id.is_empty() {
                    let _ = write_line(writer, &json!({
                        "id": next_id.fetch_add(1, Ordering::Relaxed),
                        "method": "turn/interrupt",
                        "params": { "threadId": thread_id, "turnId": turn_id }
                    })).await;
                }
                return Err(AgentError::Cancelled);
            }
            _ = &mut deadline => return Err(AgentError::Timeout(t("Codex took too long to finish the task."))),
            res = read_line_capped(reader, &mut raw_buf) => res?,
        };

        if n == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&raw_buf);
        let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };

        let Some(method) = msg.get("method").and_then(Value::as_str) else {
            continue;
        };
        let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

        // Server-initiated request (has `id` + `method`)
        if let Some(req_id) = msg.get("id").cloned().filter(|v| !v.is_null()) {
            match method {
                "item/commandExecution/requestApproval" => {
                    let cmd_str = params["command"]
                        .as_str()
                        .or_else(|| params.pointer("/parsedCmd").and_then(Value::as_str))
                        .unwrap_or("Run shell command");
                    let policy_verdict = evaluate_command(cmd_str, settings);
                    let decision = match policy_verdict {
                        PolicyDecision::Deny(_) => "decline",
                        PolicyDecision::Allow => "accept",
                        PolicyDecision::Prompt { target, .. } => {
                            if on_approval("Bash".into(), target, params).await {
                                "accept"
                            } else {
                                "decline"
                            }
                        }
                    };
                    if decision == "accept" {
                        acted = true;
                    }
                    write_line(writer, &json!({ "id": req_id, "result": { "decision": decision } })).await?;
                }
                "item/fileChange/requestApproval" => {
                    let target = params["reason"]
                        .as_str()
                        .map(|s| format!("FileEdit · {s}"))
                        .unwrap_or_else(|| "FileEdit · Workspace modification".into());
                    let approved = on_approval("FileEdit".into(), target, params).await;
                    let decision = if approved {
                        acted = true;
                        "accept"
                    } else {
                        "decline"
                    };
                    write_line(writer, &json!({ "id": req_id, "result": { "decision": decision } })).await?;
                }
                "item/tool/call" => {
                    let tool_name = params["tool"].as_str().unwrap_or("").to_string();
                    let arguments = if params["arguments"].is_object() {
                        params["arguments"].clone()
                    } else {
                        json!({})
                    };
                    let (text, did_act) = on_dynamic_tool(tool_name, arguments).await;
                    acted |= did_act;
                    write_line(
                        writer,
                        &json!({
                            "id": req_id,
                            "result": {
                                "contentItems": [{ "type": "inputText", "text": text }],
                                "success": true
                            }
                        }),
                    )
                    .await?;
                }
                _ => {
                    write_line(
                        writer,
                        &json!({
                            "id": req_id,
                            "error": { "code": -32601, "message": "Unsupported server request in voice mode." }
                        }),
                    )
                    .await?;
                }
            }
            continue;
        }

        // Server notifications
        match method {
            "item/agentMessage/delta" => {
                if let Some(d) = params["delta"].as_str() {
                    delta_buf.push_str(d);
                }
            }
            "item/completed" => {
                let item = &params["item"];
                match item["type"].as_str().unwrap_or("") {
                    "agentMessage" => {
                        if let Some(txt) = item["text"].as_str().filter(|s| !s.trim().is_empty()) {
                            final_agent_msg = Some(txt.to_string());
                        }
                    }
                    "commandExecution" => {
                        let ok_status = !matches!(
                            item["status"].as_str(),
                            Some("failed" | "declined" | "cancelled")
                        );
                        let ok_code = item["exitCode"].as_i64().is_none_or(|c| c == 0);
                        if ok_status && ok_code {
                            acted = true;
                        }
                    }
                    "fileChange" | "mcpToolCall" => {
                        let ok_status = !matches!(
                            item["status"].as_str(),
                            Some("failed" | "declined" | "cancelled")
                        );
                        if ok_status {
                            acted = true;
                        }
                    }
                    _ => {}
                }
            }
            "turn/completed" => {
                let status = params["turn"]["status"].as_str().unwrap_or("completed");
                if status == "interrupted" {
                    return Err(AgentError::Cancelled);
                }
                if status == "failed" {
                    let msg = params
                        .pointer("/turn/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("Codex turn failed.");
                    return Err(AgentError::Protocol(msg.to_string()));
                }
                break;
            }
            _ => {}
        }
    }

    let text = final_agent_msg.unwrap_or(delta_buf);
    Ok(AgentTurnOutput {
        text,
        tool_calls: Vec::<ToolCallRequest>::new(),
        pause_turn: false,
        raw_claude_content: None,
        backend_acted: acted,
    })
}

async fn execute_dynamic_tool(
    tool_name: String,
    args: Value,
    settings: Settings,
) -> (String, bool) {
    let Some(app) = super::app_handle() else {
        return ("Coucou app context unavailable for dynamic tool.".into(), false);
    };
    let defs = super::tools::definitions_for_settings(&settings);
    let Some(def) = super::tools::find_definition(&defs, &tool_name) else {
        return (format!("Tool '{tool_name}' is not enabled or not found."), false);
    };
    if let Err(err) = super::tools::validate_call(def, &args) {
        return (err, false);
    }
    match policy::check_tool_policy(&tool_name, &args, def.risk_tier, &settings) {
        PolicyDecision::Deny(reason) => return (reason, false),
        PolicyDecision::Prompt { target, .. } => {
            let cwd = settings.voice_workspace_roots.first().cloned().unwrap_or_default();
            if !policy::request_island_approval(&app, "codex", "voice", &cwd, &tool_name, &target, Some(args.clone())).await {
                return ("User declined the action on the Island.".into(), false);
            }
        }
        PolicyDecision::Allow => {}
    }

    let app_clone = app.clone();
    let tname = tool_name.clone();
    let targs = args.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        super::tools::execute_scoped(&app_clone, &settings, &tname, &targs)
    })
    .await;
    match res {
        Ok(pair) => pair,
        Err(e) => (format!("Tool execution error: {e}"), false),
    }
}

impl AgentProvider for CodexAgentAdapter {
    fn id(&self) -> VoiceProviderId {
        VoiceProviderId::Codex
    }

    fn check_readiness<'a>(&'a self, settings: &'a Settings, live_probe: bool) -> BoxFuture<'a, VoiceReadiness> {
        let cwd = settings.voice_workspace_roots.first().cloned();
        Box::pin(async move {
            let has_bin = !platform::cli_candidates("codex").is_empty();
            if !has_bin {
                return codex_readiness_error(
                    ReadinessState::Unavailable,
                    t("Install Codex CLI (`npm i -g @openai/codex`) to use Codex."),
                    Some("codex binary not found in PATH".into()),
                );
            }
            if !live_probe {
                return VoiceReadiness {
                    provider: VoiceProviderId::Codex,
                    state: ReadinessState::Ready,
                    can_activate: true,
                    summary: t("Codex CLI detected."),
                    detail: None,
                    runtime: Some("codex".into()),
                    runtime_name: Some("Codex CLI".into()),
                    runtime_url: None,
                    model: "codex".into(),
                    loopback: Some(false),
                    is_cloud_backed: true,
                    latency_ms: None,
                    capabilities: ProviderCapabilities {
                        streaming: true,
                        tool_calling: ToolSupport::Supported,
                        built_in_web_search: true,
                        vision: true,
                        thinking_control: true,
                    },
                    models: Vec::new(),
                };
            }

            let mut proc_guard = match spawn_codex_app_server(cwd.as_deref()) {
                Ok(p) => p,
                Err(e) => return codex_readiness_error(ReadinessState::Unavailable, e.to_string(), None),
            };
            let Some(mut stdin) = proc_guard.child.stdin.take() else {
                return codex_readiness_error(ReadinessState::Unavailable, "Codex stdin missing".into(), None);
            };
            let Some(stdout) = proc_guard.child.stdout.take() else {
                return codex_readiness_error(ReadinessState::Unavailable, "Codex stdout missing".into(), None);
            };
            let mut reader = BufReader::new(stdout);
            let cancel = CancellationToken::new();
            let readiness = probe_over_streams(&mut reader, &mut stdin, &cancel).await;
            drop(stdin);
            readiness
        })
    }

    fn list_models<'a>(&'a self, settings: &'a Settings) -> BoxFuture<'a, Result<Vec<VoiceModelInfo>, AgentError>> {
        let settings = settings.clone();
        Box::pin(async move {
            let r = self.check_readiness(&settings, true).await;
            if !r.can_activate {
                return Err(AgentError::Unreachable(r.summary));
            }
            Ok(r.models)
        })
    }

    fn generate_turn<'a>(&'a self, request: AgentTurnRequest<'a>) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
        let settings = request.settings.clone();
        let system = request.system_prompt.to_string();
        let prompt = latest_user_transcript(request.messages);
        let tools = request.tools.to_vec();
        let cancel = request.cancel.clone();

        Box::pin(async move {
            let cwd = settings.voice_workspace_roots.first().cloned();
            let mut proc_guard = spawn_codex_app_server(cwd.as_deref())?;
            let mut stdin = proc_guard
                .child
                .stdin
                .take()
                .ok_or_else(|| AgentError::Unreachable("Codex stdin unavailable".into()))?;
            let stdout = proc_guard
                .child
                .stdout
                .take()
                .ok_or_else(|| AgentError::Unreachable("Codex stdout unavailable".into()))?;
            let mut reader = BufReader::new(stdout);

            let tool_settings = settings.clone();
            let outcome = run_turn_over_streams(
                &mut reader,
                &mut stdin,
                &settings,
                &system,
                &prompt,
                &tools,
                &cancel,
                move |tool_name, target, params| {
                    let cwd_clone = cwd.clone().unwrap_or_default();
                    Box::pin(async move {
                        let Some(app) = super::app_handle() else {
                            return false;
                        };
                        let title = extract_target_label(&tool_name, &params);
                        let summary = if target.is_empty() { title } else { target };
                        policy::request_island_approval(&app, "codex", "voice", &cwd_clone, &tool_name, &summary, Some(params)).await
                    })
                },
                move |tool_name, args| {
                    let s = tool_settings.clone();
                    Box::pin(async move { execute_dynamic_tool(tool_name, args, s).await })
                },
            )
            .await?;

            drop(stdin);
            Ok(outcome)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn codex_probe_detects_missing_auth_and_ready_models() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (client_io, server_io) = tokio::io::duplex(16 * 1024);
            let (cr, mut cw) = tokio::io::split(client_io);
            let (sr, mut sw) = tokio::io::split(server_io);

            let srv = tokio::spawn(async move {
                let mut reader = BufReader::new(sr);
                let mut line = String::new();
                while reader.read_line(&mut line).await.unwrap() > 0 {
                    let req: Value = serde_json::from_str(line.trim()).unwrap();
                    let method = req["method"].as_str().unwrap_or("");
                    if let Some(id) = req.get("id").and_then(Value::as_u64) {
                        let resp = match method {
                            "initialize" => json!({ "id": id, "result": { "userAgent": "codex" } }),
                            "account/read" => json!({
                                "id": id,
                                "result": {
                                    "account": { "type": "chatgpt", "email": "dev@example.com", "planType": "plus" },
                                    "requiresOpenaiAuth": true
                                }
                            }),
                            "model/list" => json!({
                                "id": id,
                                "result": {
                                    "data": [{ "id": "gpt-5.3-codex", "model": "gpt-5.3-codex", "displayName": "GPT-5.3 Codex" }]
                                }
                            }),
                            _ => json!({ "id": id, "result": {} }),
                        };
                        sw.write_all(format!("{resp}\n").as_bytes()).await.unwrap();
                        sw.flush().await.unwrap();
                    }
                    if method == "model/list" {
                        break;
                    }
                    line.clear();
                }
            });

            let mut creader = BufReader::new(cr);
            let cancel = CancellationToken::new();
            let r = probe_over_streams(&mut creader, &mut cw, &cancel).await;
            assert_eq!(r.state, ReadinessState::Ready);
            assert!(r.can_activate);
            assert_eq!(r.models[0].id, "gpt-5.3-codex");
            let _ = srv.await;
        });
    }

    #[test]
    fn codex_turn_bridges_approvals_and_dynamic_tools() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (client_io, server_io) = tokio::io::duplex(32 * 1024);
            let (cr, mut cw) = tokio::io::split(client_io);
            let (sr, mut sw) = tokio::io::split(server_io);

            let srv = tokio::spawn(async move {
                let mut reader = BufReader::new(sr);
                let mut line = String::new();
                while reader.read_line(&mut line).await.unwrap() > 0 {
                    let msg: Value = serde_json::from_str(line.trim()).unwrap();
                    if let Some(method) = msg.get("method").and_then(Value::as_str) {
                        let id = msg.get("id").and_then(Value::as_u64);
                        match method {
                            "initialize" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": {}})).as_bytes()).await.unwrap();
                            }
                            "thread/start" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": { "thread": { "id": "thr_1" } }})).as_bytes()).await.unwrap();
                            }
                            "turn/start" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": { "turn": { "id": "turn_1", "status": "inProgress", "items": [] } }})).as_bytes()).await.unwrap();
                                // Server requests command execution approval
                                sw.write_all(format!("{}\n", json!({"id": 90, "method": "item/commandExecution/requestApproval", "params": { "threadId": "thr_1", "turnId": "turn_1", "itemId": "c1", "command": "cargo test" }})).as_bytes()).await.unwrap();
                            }
                            _ => {}
                        }
                    } else if msg.get("id").and_then(Value::as_u64) == Some(90) {
                        assert_eq!(msg["result"]["decision"], "accept");
                        sw.write_all(format!("{}\n", json!({"id": 91, "method": "item/tool/call", "params": { "callId": "dt1", "turnId": "turn_1", "tool": "music", "arguments": { "action": "next" } }})).as_bytes()).await.unwrap();
                    } else if msg.get("id").and_then(Value::as_u64) == Some(91) {
                        assert_eq!(msg["result"]["contentItems"][0]["text"], "skipped track");
                        sw.write_all(format!("{}\n", json!({"method": "item/agentMessage/delta", "params": { "threadId": "thr_1", "turnId": "turn_1", "itemId": "m1", "delta": "Tests passed and music skipped." }})).as_bytes()).await.unwrap();
                        sw.write_all(format!("{}\n", json!({"method": "turn/completed", "params": { "threadId": "thr_1", "turn": { "id": "turn_1", "status": "completed", "items": [] } }})).as_bytes()).await.unwrap();
                        sw.flush().await.unwrap();
                        break;
                    }
                    sw.flush().await.unwrap();
                    line.clear();
                }
            });

            let mut creader = BufReader::new(cr);
            let settings = Settings::default();
            let cancel = CancellationToken::new();
            let outcome = run_turn_over_streams(
                &mut creader,
                &mut cw,
                &settings,
                "Be brief.",
                "Run tests and next song",
                &[],
                &cancel,
                |_tool, _target, _params| Box::pin(async { true }),
                |tool, _args| {
                    Box::pin(async move {
                        assert_eq!(tool, "music");
                        ("skipped track".into(), true)
                    })
                },
            )
            .await
            .unwrap();

            assert!(outcome.backend_acted);
            assert_eq!(outcome.text, "Tests passed and music skipped.");
            let _ = srv.await;
        });
    }

    #[test]
    fn codex_failed_command_execution_does_not_claim_acted() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (client_io, server_io) = tokio::io::duplex(32 * 1024);
            let (cr, mut cw) = tokio::io::split(client_io);
            let (sr, mut sw) = tokio::io::split(server_io);

            let srv = tokio::spawn(async move {
                let mut reader = BufReader::new(sr);
                let mut line = String::new();
                while reader.read_line(&mut line).await.unwrap() > 0 {
                    let msg: Value = serde_json::from_str(line.trim()).unwrap();
                    if let Some(method) = msg.get("method").and_then(Value::as_str) {
                        let id = msg.get("id").and_then(Value::as_u64);
                        match method {
                            "initialize" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": {}})).as_bytes()).await.unwrap();
                            }
                            "thread/start" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": { "thread": { "id": "thr_2" } }})).as_bytes()).await.unwrap();
                            }
                            "turn/start" => {
                                sw.write_all(format!("{}\n", json!({"id": id, "result": { "turn": { "id": "turn_2", "status": "inProgress", "items": [] } }})).as_bytes()).await.unwrap();
                                sw.write_all(format!("{}\n", json!({"method": "item/completed", "params": { "threadId": "thr_2", "turnId": "turn_2", "item": { "id": "cmd1", "type": "commandExecution", "status": "failed", "exitCode": 1 } }})).as_bytes()).await.unwrap();
                                sw.write_all(format!("{}\n", json!({"method": "item/agentMessage/delta", "params": { "threadId": "thr_2", "turnId": "turn_2", "itemId": "m2", "delta": "Command failed with exit code 1." }})).as_bytes()).await.unwrap();
                                sw.write_all(format!("{}\n", json!({"method": "turn/completed", "params": { "threadId": "thr_2", "turn": { "id": "turn_2", "status": "completed", "items": [] } }})).as_bytes()).await.unwrap();
                                sw.flush().await.unwrap();
                                break;
                            }
                            _ => {}
                        }
                    }
                    sw.flush().await.unwrap();
                    line.clear();
                }
            });

            let mut creader = BufReader::new(cr);
            let settings = Settings::default();
            let cancel = CancellationToken::new();
            let outcome = run_turn_over_streams(
                &mut creader,
                &mut cw,
                &settings,
                "Be brief.",
                "Run failing command",
                &[],
                &cancel,
                |_tool, _target, _params| Box::pin(async { false }),
                |_tool, _args| Box::pin(async { (String::new(), false) }),
            )
            .await
            .unwrap();

            assert!(!outcome.backend_acted);
            assert!(outcome.text.contains("failed"));
            let _ = srv.await;
        });
    }
}
