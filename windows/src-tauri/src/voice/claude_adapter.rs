// Claude provider adapter for « OK Coucou », preserving existing Anthropic voice behavior
// while conforming to the shared AgentProvider contract.

use serde_json::{json, Value};

use crate::claude;
use crate::i18n::t;
use crate::local_chat::ToolSupport;
use crate::secrets;
use crate::settings::Settings;

use super::provider::{
    AgentError, AgentProvider, AgentTurnOutput, AgentTurnRequest, BoxFuture, ProviderCapabilities,
    ReadinessState, ToolCallRequest, ToolDefinition, VoiceMessage, VoiceModelInfo, VoiceProviderId,
    VoiceReadiness,
};

const FAST_MODEL: &str = "claude-haiku-4-5";

pub struct ClaudeAgentAdapter;

impl Default for ClaudeAgentAdapter {
    fn default() -> Self {
        Self
    }
}

fn to_claude_tools(tools: &[ToolDefinition], include_web_search: bool) -> Vec<Value> {
    let mut out: Vec<Value> = tools
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "description": tool.description,
                "input_schema": tool.parameters,
            })
        })
        .collect();
    if include_web_search {
        out.push(json!({ "type": "web_search_20250305", "name": "web_search", "max_uses": 3 }));
    }
    out
}

fn to_claude_messages(messages: &[VoiceMessage]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::with_capacity(messages.len());
    let mut pending_results: Vec<Value> = Vec::new();

    let flush_results = |out: &mut Vec<Value>, pending: &mut Vec<Value>| {
        if !pending.is_empty() {
            out.push(json!({ "role": "user", "content": std::mem::take(pending) }));
        }
    };

    for msg in messages {
        match msg {
            VoiceMessage::ToolResult { call_id, content, .. } => {
                pending_results.push(json!({
                    "type": "tool_result",
                    "tool_use_id": call_id,
                    "content": content,
                }));
            }
            other => {
                flush_results(&mut out, &mut pending_results);
                match other {
                    VoiceMessage::User(text) => out.push(json!({ "role": "user", "content": text })),
                    VoiceMessage::AssistantText(text) => out.push(json!({ "role": "assistant", "content": text })),
                    VoiceMessage::AssistantToolCalls { text, tool_calls } => {
                        let mut blocks = Vec::new();
                        if !text.trim().is_empty() {
                            blocks.push(json!({ "type": "text", "text": text }));
                        }
                        for tc in tool_calls {
                            blocks.push(json!({
                                "type": "tool_use",
                                "id": tc.id,
                                "name": tc.name,
                                "input": tc.arguments,
                            }));
                        }
                        out.push(json!({ "role": "assistant", "content": blocks }));
                    }
                    VoiceMessage::RawClaudeAssistant(blocks) => {
                        out.push(json!({ "role": "assistant", "content": blocks }));
                    }
                    VoiceMessage::ToolResult { .. } => {}
                }
            }
        }
    }
    flush_results(&mut out, &mut pending_results);
    out
}

fn parse_claude_output(turn: Value) -> AgentTurnOutput {
    let content = turn["content"].as_array().cloned().unwrap_or_default();
    let text: String = content
        .iter()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let stop = turn["stop_reason"].as_str().unwrap_or("end_turn");
    let pause_turn = stop == "pause_turn";
    let tool_calls = if stop == "tool_use" {
        content
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .map(|b| ToolCallRequest {
                id: b["id"].as_str().unwrap_or("").to_string(),
                name: b["name"].as_str().unwrap_or("").to_string(),
                arguments: if b["input"].is_object() { b["input"].clone() } else { json!({}) },
            })
            .collect()
    } else {
        Vec::new()
    };

    AgentTurnOutput {
        text,
        tool_calls,
        pause_turn,
        raw_claude_content: Some(content),
        backend_acted: false,
    }
}

fn classify_claude_error(err: String) -> AgentError {
    let lower = err.to_lowercase();
    if lower.contains("api key missing") || lower.contains("no api key") {
        AgentError::MissingCredentials(err)
    } else if lower.contains("401") || lower.contains("403") {
        AgentError::AuthRejected(err)
    } else if lower.contains("timeout") || lower.contains("timed out") {
        AgentError::Timeout(err)
    } else if lower.contains("network error") {
        AgentError::Unreachable(err)
    } else {
        AgentError::Protocol(err)
    }
}

impl AgentProvider for ClaudeAgentAdapter {
    fn id(&self) -> VoiceProviderId {
        VoiceProviderId::Claude
    }

    fn check_readiness<'a>(&'a self, settings: &'a Settings, live_probe: bool) -> BoxFuture<'a, VoiceReadiness> {
        let has_key = secrets::present(claude::KEY);
        let configured_model = if settings.model.trim().is_empty() {
            FAST_MODEL.to_string()
        } else {
            settings.model.clone()
        };

        Box::pin(async move {
            if !has_key {
                return VoiceReadiness {
                    provider: VoiceProviderId::Claude,
                    state: ReadinessState::MissingAuth,
                    can_activate: false,
                    summary: t("Coucou answers with Claude: add your Claude key in Notch → Chat."),
                    detail: None,
                    runtime: Some("anthropic".into()),
                    runtime_name: Some("Claude API".into()),
                    runtime_url: Some("https://api.anthropic.com".into()),
                    model: configured_model,
                    loopback: Some(false),
                    is_cloud_backed: true,
                    latency_ms: None,
                    capabilities: ProviderCapabilities {
                        streaming: false,
                        tool_calling: ToolSupport::Supported,
                        built_in_web_search: true,
                        vision: true,
                        thinking_control: false,
                    },
                    models: Vec::new(),
                };
            }

            let mut state = ReadinessState::Ready;
            let mut can_activate = true;
            let mut summary = t("Claude ready.");
            let mut detail = None;
            let mut models = Vec::new();
            let mut latency_ms = None;

            if live_probe {
                let started = std::time::Instant::now();
                match claude::available_models().await {
                    Ok(list) => {
                        latency_ms = Some(started.elapsed().as_millis() as u64);
                        models = list
                            .into_iter()
                            .map(|m| VoiceModelInfo {
                                id: m.id,
                                label: m.label,
                                runtime: "anthropic".into(),
                                is_cloud_backed: true,
                                tool_support: ToolSupport::Supported,
                                loaded: Some(true),
                                thinking_capable: Some(false),
                                vision_capable: Some(true),
                                context_window: None,
                                parameter_size: None,
                                size_bytes: None,
                                specialized: None,
                                edition: None,
                                base_model: None,
                            })
                            .collect();
                    }
                    Err(err) => {
                        if err.contains("401") || err.contains("403") {
                            state = ReadinessState::MissingAuth;
                            can_activate = false;
                            summary = t("Coucou answers with Claude: add your Claude key in Notch → Chat.");
                        } else {
                            state = ReadinessState::Unavailable;
                            can_activate = false;
                            summary = err.clone();
                        }
                        detail = Some(err);
                    }
                }
            }

            VoiceReadiness {
                provider: VoiceProviderId::Claude,
                state,
                can_activate,
                summary,
                detail,
                runtime: Some("anthropic".into()),
                runtime_name: Some("Claude API".into()),
                runtime_url: Some("https://api.anthropic.com".into()),
                model: configured_model,
                loopback: Some(false),
                is_cloud_backed: true,
                latency_ms,
                capabilities: ProviderCapabilities {
                    streaming: false,
                    tool_calling: ToolSupport::Supported,
                    built_in_web_search: true,
                    vision: true,
                    thinking_control: false,
                },
                models,
            }
        })
    }

    fn list_models<'a>(&'a self, _settings: &'a Settings) -> BoxFuture<'a, Result<Vec<VoiceModelInfo>, AgentError>> {
        Box::pin(async {
            let list = claude::available_models().await.map_err(classify_claude_error)?;
            Ok(list
                .into_iter()
                .map(|m| VoiceModelInfo {
                    id: m.id,
                    label: m.label,
                    runtime: "anthropic".into(),
                    is_cloud_backed: true,
                    tool_support: ToolSupport::Supported,
                    loaded: Some(true),
                    thinking_capable: Some(false),
                    vision_capable: Some(true),
                    context_window: None,
                    parameter_size: None,
                    size_bytes: None,
                    specialized: None,
                    edition: None,
                    base_model: None,
                })
                .collect())
        })
    }

    fn generate_turn<'a>(&'a self, request: AgentTurnRequest<'a>) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
        let system = request.system_prompt.to_string();
        let messages = to_claude_messages(request.messages);
        let tools = to_claude_tools(request.tools, request.include_builtin_web_search);
        let fallback_model = request.settings.model.trim().to_string();
        let cancel = request.cancel.clone();

        Box::pin(async move {
            if !secrets::present(claude::KEY) {
                return Err(AgentError::MissingCredentials(t("API key missing. Open settings.")));
            }
            if cancel.is_cancelled() {
                return Err(AgentError::Cancelled);
            }

            let call_fut = async {
                match claude::voice_turn(FAST_MODEL, &system, &messages, &tools).await {
                    Ok(v) => Ok(v),
                    Err(err) if !fallback_model.is_empty() && fallback_model != FAST_MODEL => {
                        crate::log::line(format!("voice: {err}; trying the chat's model instead"));
                        claude::voice_turn(&fallback_model, &system, &messages, &tools).await
                    }
                    Err(err) => Err(err),
                }
            };

            let turn = tokio::select! {
                _ = cancel.cancelled() => return Err(AgentError::Cancelled),
                res = call_fut => res.map_err(classify_claude_error)?,
            };

            Ok(parse_claude_output(turn))
        })
    }
}
