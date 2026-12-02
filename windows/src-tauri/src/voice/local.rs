// Local model adapter for « OK Coucou »: reuses local_chat runtimes, discovery,
// capability inspection, and tool-capable streaming turns.

use serde_json::{json, Value};

use crate::i18n::{t, tf};
use crate::local_chat::{self, AgentChatError, AgentTurnMessage, ToolSupport};
use crate::net;
use crate::settings::Settings;

use super::provider::{
    AgentError, AgentProvider, AgentTurnOutput, AgentTurnRequest, BoxFuture, LocalRuntimeId,
    ProviderCapabilities, ReadinessState, ToolCallRequest, ToolDefinition, VoiceMessage,
    VoiceModelInfo, VoiceProviderId, VoiceReadiness,
};

pub struct LocalAgentAdapter;

impl Default for LocalAgentAdapter {
    fn default() -> Self {
        Self
    }
}

fn model_matches_id(installed: &str, selected: &str) -> bool {
    if installed == selected {
        return true;
    }
    if !selected.contains(':') && installed == format!("{selected}:latest") {
        return true;
    }
    false
}

fn to_local_tools(tools: &[ToolDefinition]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                }
            })
        })
        .collect()
}

fn to_local_history(messages: &[VoiceMessage]) -> Vec<AgentTurnMessage> {
    let mut out = Vec::with_capacity(messages.len());
    for msg in messages {
        match msg {
            VoiceMessage::User(text) => out.push(AgentTurnMessage::User(text.clone())),
            VoiceMessage::AssistantText(text) => {
                out.push(AgentTurnMessage::Assistant { content: text.clone(), tool_calls: Vec::new() });
            }
            VoiceMessage::AssistantToolCalls { text, tool_calls } => {
                let calls = tool_calls
                    .iter()
                    .map(|tc| local_chat::AgentToolCall {
                        id: tc.id.clone(),
                        name: tc.name.clone(),
                        arguments_raw: tc.arguments.to_string(),
                    })
                    .collect();
                out.push(AgentTurnMessage::Assistant { content: text.clone(), tool_calls: calls });
            }
            VoiceMessage::ToolResult { call_id, tool_name, content } => {
                out.push(AgentTurnMessage::ToolResult {
                    call_id: call_id.clone(),
                    name: tool_name.clone(),
                    content: content.clone(),
                });
            }
            VoiceMessage::RawClaudeAssistant(blocks) => {
                // Switching providers must never forward Anthropic server tool blocks.
                let plain: String = blocks
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .filter_map(|b| b["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                if !plain.trim().is_empty() {
                    out.push(AgentTurnMessage::Assistant { content: plain, tool_calls: Vec::new() });
                }
            }
        }
    }
    out
}

fn map_error(err: AgentChatError) -> AgentError {
    match err {
        AgentChatError::Unreachable(m) => AgentError::Unreachable(m),
        AgentChatError::AuthRefused(m) => AgentError::AuthRejected(m),
        AgentChatError::ModelNotFound(m) => AgentError::ModelUnavailable(m),
        AgentChatError::ModelLoading(m) => AgentError::ModelLoading(m),
        AgentChatError::ToolsUnsupported(m) => AgentError::ToolsUnsupported(m),
        AgentChatError::ContextLengthExceeded(m) => AgentError::ContextLimit(m),
        AgentChatError::InsufficientMemory(m) => AgentError::InsufficientMemory(m),
        AgentChatError::Cancelled => AgentError::Cancelled,
        AgentChatError::Timeout(m) => AgentError::Timeout(m),
        AgentChatError::MalformedResponse(m) | AgentChatError::Http(_, m) => AgentError::Protocol(m),
    }
}

pub fn extract_fallback_tool_calls(text: &str, allowed_tools: &[ToolDefinition]) -> Vec<ToolCallRequest> {
    if allowed_tools.is_empty() || text.trim().is_empty() {
        return Vec::new();
    }
    let allowed_names: std::collections::HashSet<&str> =
        allowed_tools.iter().map(|t| t.name.as_ref()).collect();

    let mut out = Vec::new();
    let mut seq = 0usize;

    let try_push_value = |v: &Value, seq: &mut usize, out: &mut Vec<ToolCallRequest>| {
        let items: Vec<&Value> = if let Some(arr) = v.as_array() {
            arr.iter().collect()
        } else if let Some(arr) = v.get("tool_calls").and_then(Value::as_array) {
            arr.iter().collect()
        } else {
            vec![v]
        };
        for item in items {
            let raw_name = item
                .get("name")
                .or_else(|| item.get("tool"))
                .or_else(|| item.get("tool_name"))
                .or_else(|| item.pointer("/function/name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if raw_name.is_empty() {
                continue;
            }
            let Some(def) = super::tool_repair::resolve_safe_tool_alias(raw_name, allowed_tools) else {
                continue;
            };
            let args_raw = item
                .get("arguments")
                .or_else(|| item.get("parameters"))
                .or_else(|| item.get("args"))
                .or_else(|| item.get("input"))
                .or_else(|| item.get("params"))
                .or_else(|| item.pointer("/function/arguments"))
                .or_else(|| item.pointer("/function/parameters"));
            let parsed_args = match args_raw {
                Some(Value::Object(_)) => args_raw.unwrap().clone(),
                Some(Value::String(s)) => super::tool_repair::try_repair_json_object(s).unwrap_or_else(|| json!({})),
                _ => json!({}),
            };
            let (arguments, _) = super::tool_repair::align_syntactic_arguments(def, &parsed_args);
            *seq += 1;
            out.push(ToolCallRequest {
                id: format!("fallback_call_{}", *seq),
                name: def.name.to_string(),
                arguments,
            });
        }
    };

    // 1. Check `<tool_call>...</tool_call>` blocks common in Qwen / Hermes chat templates
    let mut rest = text;
    while let Some(start) = rest.find("<tool_call>") {
        let after = &rest[start + "<tool_call>".len()..];
        let Some(end) = after.find("</tool_call>") else {
            break;
        };
        let block = after[..end].trim();
        if let Ok(v) = serde_json::from_str::<Value>(block) {
            try_push_value(&v, &mut seq, &mut out);
        }
        rest = &after[end + "</tool_call>".len()..];
    }
    if !out.is_empty() {
        return out;
    }

    // 2. Check ```json ... ``` blocks or raw JSON objects starting with '{'
    for segment in text.split("```") {
        let candidate = segment
            .trim()
            .strip_prefix("json")
            .unwrap_or(segment.trim())
            .trim();
        if candidate.starts_with('{') || candidate.starts_with('[') {
            let parsed = serde_json::from_str::<Value>(candidate)
                .or_else(|_| serde_json::from_str::<Value>(&repair_json_syntax(candidate)));
            if let Ok(v) = parsed {
                try_push_value(&v, &mut seq, &mut out);
            }
        }
    }
    if !out.is_empty() {
        return out;
    }

    // 3. Check `<function=tool_name>{...}</function>` style tags cleanly without eval
    let mut fn_rest = text;
    while let Some(fstart) = fn_rest.find("<function=") {
        let after_eq = &fn_rest[fstart + "<function=".len()..];
        let Some(gt) = after_eq.find('>') else { break };
        let fn_name = after_eq[..gt].trim();
        let after_gt = &after_eq[gt + 1..];
        let end_tag = after_gt.find("</function>").unwrap_or(after_gt.len());
        let raw_args = after_gt[..end_tag].trim();
        let parsed_args = serde_json::from_str::<Value>(raw_args)
            .or_else(|_| serde_json::from_str::<Value>(&repair_json_syntax(raw_args)))
            .unwrap_or_else(|_| json!({}));
        if allowed_names.contains(fn_name) && parsed_args.is_object() {
            seq += 1;
            out.push(ToolCallRequest {
                id: format!("fallback_call_{seq}"),
                name: fn_name.to_string(),
                arguments: parsed_args,
            });
        }
        fn_rest = &after_gt[end_tag..];
    }
    if !out.is_empty() {
        return out;
    }

    // 4. Scan top-level balanced JSON object substrings cleanly
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            let slice = &text[i..];
            let mut de = serde_json::Deserializer::from_str(slice).into_iter::<Value>();
            if let Some(Ok(val)) = de.next() {
                try_push_value(&val, &mut seq, &mut out);
                let consumed = de.byte_offset().max(1);
                i += consumed;
                continue;
            }
        }
        i += 1;
    }

    out
}

/// Deterministic bounded JSON cleanup (removes trailing commas before `}` or `]`, no eval).
fn repair_json_syntax(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut in_str = false;
    let mut esc = false;
    for i in 0..chars.len() {
        let ch = chars[i];
        if in_str {
            out.push(ch);
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        if ch == '"' {
            in_str = true;
            out.push(ch);
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && matches!(chars[j], '}' | ']') {
                continue;
            }
        }
        out.push(ch);
    }
    out
}

fn parse_tool_calls(raw: Vec<local_chat::AgentToolCall>) -> Vec<ToolCallRequest> {
    raw.into_iter()
        .map(|tc| {
            let arguments = serde_json::from_str::<Value>(&tc.arguments_raw)
                .ok()
                .filter(|v| v.is_object())
                .or_else(|| super::tool_repair::try_repair_json_object(&tc.arguments_raw))
                .unwrap_or_else(|| {
                    if tc.arguments_raw.trim().is_empty() || tc.arguments_raw.trim() == "{}" {
                        json!({})
                    } else {
                        json!({ "__malformed_arguments_raw": tc.arguments_raw })
                    }
                });
            ToolCallRequest {
                id: tc.id,
                name: tc.name,
                arguments,
            }
        })
        .collect()
}

fn configured_readiness(settings: &Settings) -> VoiceReadiness {
    let preferred_rt = settings.resolved_voice_local_runtime();
    let Some(server) = local_chat::resolve_server(settings, &preferred_rt) else {
        let rt_id = LocalRuntimeId::from_setting(&preferred_rt);
        let summary = match rt_id {
            Some(rt) => tf("Connect {name} first.", &[("name", rt.display_name())]),
            None => t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server."),
        };
        return VoiceReadiness {
            provider: VoiceProviderId::Local,
            state: ReadinessState::Unavailable,
            can_activate: false,
            summary,
            detail: None,
            runtime: rt_id.map(|r| r.as_str().to_string()),
            runtime_name: rt_id.map(|r| r.display_name().to_string()),
            runtime_url: None,
            model: String::new(),
            loopback: None,
            is_cloud_backed: false,
            latency_ms: None,
            capabilities: ProviderCapabilities::default(),
            models: Vec::new(),
        };
    };

    let selected_model = local_chat::effective_model_for(settings, &server, &settings.voice_local_model);
    let parsed_url = net::normalise_server_url(&server.url).ok();
    let loopback = parsed_url.as_ref().map(net::is_loopback_url);
    let url_invalid = parsed_url.is_none();
    let cloud_backed = loopback == Some(false) || selected_model.to_lowercase().ends_with(":cloud");

    let (state, can_activate, summary, detail) = if url_invalid {
        (
            ReadinessState::Unavailable,
            false,
            t("Local runtime unavailable."),
            Some(format!("Invalid server URL: {}", server.url)),
        )
    } else if selected_model.is_empty() {
        (
            ReadinessState::ModelMissing,
            false,
            t("Select a local model."),
            None,
        )
    } else {
        (
            ReadinessState::Ready,
            true,
            t("Local model ready."),
            None,
        )
    };

    VoiceReadiness {
        provider: VoiceProviderId::Local,
        state,
        can_activate,
        summary,
        detail,
        runtime: Some(server.id.to_string()),
        runtime_name: Some(server.name.to_string()),
        runtime_url: Some(server.url),
        model: selected_model.clone(),
        loopback,
        is_cloud_backed: cloud_backed,
        latency_ms: None,
        capabilities: ProviderCapabilities {
            streaming: true,
            tool_calling: ToolSupport::Unknown,
            built_in_web_search: false,
            vision: false,
            thinking_control: server.id == "ollama",
        },
        models: Vec::new(),
    }
}

impl AgentProvider for LocalAgentAdapter {
    fn id(&self) -> VoiceProviderId {
        VoiceProviderId::Local
    }

    fn check_readiness<'a>(&'a self, settings: &'a Settings, live_probe: bool) -> BoxFuture<'a, VoiceReadiness> {
        let mut base = configured_readiness(settings);
        Box::pin(async move {
            if !live_probe {
                return base;
            }
            let preferred_rt = settings.resolved_voice_local_runtime();
            let Some(server) = local_chat::resolve_server(settings, &preferred_rt) else {
                return base;
            };
            let inspect = (!base.model.is_empty()).then_some(base.model.as_str());
            let probe = local_chat::probe_runtime(&server, inspect).await;
            base.runtime_url = Some(probe.url.clone());
            base.loopback = Some(probe.loopback);
            base.latency_ms = probe.latency_ms;
            base.models = probe
                .models
                .into_iter()
                .map(|m| VoiceModelInfo::from_discovered(&probe.runtime, m))
                .collect();

            if !probe.reachable {
                base.state = ReadinessState::Unavailable;
                base.can_activate = false;
                base.summary = t("Local runtime unavailable.");
                base.detail = probe.error;
                return base;
            }

            if base.models.is_empty() {
                base.state = ReadinessState::ModelMissing;
                base.can_activate = false;
                base.summary = t("No models found in this local runtime.");
                base.detail = None;
                return base;
            }

            if base.model.is_empty() {
                base.state = ReadinessState::ModelMissing;
                base.can_activate = false;
                base.summary = t("Select a local model.");
                base.detail = None;
                return base;
            }

            let matched = base.models.iter().find(|m| model_matches_id(&m.id, &base.model)).cloned();
            match matched {
                Some(info) => {
                    base.model = info.id.clone();
                    base.is_cloud_backed = info.is_cloud_backed || !probe.loopback;
                    base.capabilities.tool_calling = info.tool_support;
                    base.capabilities.vision = info.vision_capable.unwrap_or(false);
                    base.capabilities.thinking_control = info.thinking_capable.unwrap_or(server.id == "ollama");
                    base.state = ReadinessState::Ready;
                    base.can_activate = true;
                    base.summary = t("Local model ready.");
                    base.detail = None;
                }
                None => {
                    base.state = ReadinessState::ModelMissing;
                    base.can_activate = false;
                    base.summary = t("Selected local model is not available in this runtime.");
                    base.detail = Some(format!("Model '{}' not returned by {}", base.model, server.name));
                }
            }
            base
        })
    }

    fn list_models<'a>(&'a self, settings: &'a Settings) -> BoxFuture<'a, Result<Vec<VoiceModelInfo>, AgentError>> {
        let preferred_rt = settings.resolved_voice_local_runtime();
        let server_opt = local_chat::resolve_server(settings, &preferred_rt);
        let override_model = settings.voice_local_model.clone();
        Box::pin(async move {
            let server = server_opt.ok_or_else(|| {
                AgentError::Unreachable(t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server."))
            })?;
            let inspect = (!override_model.trim().is_empty()).then_some(override_model.trim());
            let probe = local_chat::probe_runtime(&server, inspect).await;
            if !probe.reachable {
                return Err(AgentError::Unreachable(probe.error.unwrap_or_else(|| t("Local runtime unavailable."))));
            }
            Ok(probe
                .models
                .into_iter()
                .map(|m| VoiceModelInfo::from_discovered(&probe.runtime, m))
                .collect())
        })
    }

    fn generate_turn<'a>(&'a self, request: AgentTurnRequest<'a>) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
        let preferred_rt = request.settings.resolved_voice_local_runtime();
        let server_opt = local_chat::resolve_server(request.settings, &preferred_rt);
        let model = server_opt
            .as_ref()
            .map(|s| local_chat::effective_model_for(request.settings, s, &request.settings.voice_local_model))
            .unwrap_or_default();
        let system = request.system_prompt.to_string();
        let history = to_local_history(request.messages);
        let tools_clone = request.tools.to_vec();
        let tools = to_local_tools(request.tools);
        let num_ctx = request.context_window_hint;
        let thinking_capable = request.thinking_capable_hint;
        let cancel = request.cancel.clone();

        Box::pin(async move {
            let server = server_opt.ok_or_else(|| {
                AgentError::Unreachable(t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server."))
            })?;
            if model.trim().is_empty() {
                return Err(AgentError::ModelUnavailable(t("Select a local model.")));
            }

            let out = local_chat::agent_turn(
                &server,
                &model,
                &system,
                &history,
                &tools,
                num_ctx,
                thinking_capable,
                cancel,
                |_| {},
            )
            .await
            .map_err(map_error)?;

            let mut tool_calls = parse_tool_calls(out.tool_calls);
            let mut text = out.text;
            if tool_calls.is_empty() && !tools_clone.is_empty() {
                let recovered = extract_fallback_tool_calls(&text, &tools_clone);
                if !recovered.is_empty() {
                    tool_calls = recovered;
                    text.clear();
                }
            }

            Ok(AgentTurnOutput {
                text,
                tool_calls,
                pause_turn: false,
                raw_claude_content: None,
                backend_acted: false,
            })
        })
    }

    fn generate_structured_turn<'a>(
        &'a self,
        request: AgentTurnRequest<'a>,
        schema: Value,
    ) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
        let preferred_rt = request.settings.resolved_voice_local_runtime();
        let server_opt = local_chat::resolve_server(request.settings, &preferred_rt);
        let model = server_opt
            .as_ref()
            .map(|s| local_chat::effective_model_for(request.settings, s, &request.settings.voice_local_model))
            .unwrap_or_default();
        let system = request.system_prompt.to_string();
        let history = to_local_history(request.messages);
        let tools_clone = request.tools.to_vec();
        let num_ctx = request.context_window_hint;
        let thinking_capable = request.thinking_capable_hint;
        let cancel = request.cancel.clone();

        Box::pin(async move {
            let server = server_opt.ok_or_else(|| {
                AgentError::Unreachable(t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server."))
            })?;
            if model.trim().is_empty() {
                return Err(AgentError::ModelUnavailable(t("Select a local model.")));
            }

            let out = local_chat::agent_turn_with_format(
                &server,
                &model,
                &system,
                &history,
                &[],
                num_ctx,
                thinking_capable,
                Some(&schema),
                cancel,
                |_| {},
            )
            .await
            .map_err(map_error)?;

            let text = out.text;
            let mut tool_calls = parse_tool_calls(out.tool_calls);
            if tool_calls.is_empty() && !tools_clone.is_empty() {
                match super::tool_repair::parse_structured_action_envelope(
                    &text,
                    &tools_clone,
                    super::tools::validate_call,
                ) {
                    super::tool_repair::StructuredEnvelopeResult::ToolCall(tc) => {
                        return Ok(AgentTurnOutput {
                            text: String::new(),
                            tool_calls: vec![tc],
                            pause_turn: false,
                            raw_claude_content: None,
                            backend_acted: false,
                        });
                    }
                    super::tool_repair::StructuredEnvelopeResult::Clarify(q)
                    | super::tool_repair::StructuredEnvelopeResult::Answer(q) => {
                        return Ok(AgentTurnOutput {
                            text: q,
                            tool_calls: Vec::new(),
                            pause_turn: false,
                            raw_claude_content: None,
                            backend_acted: false,
                        });
                    }
                    super::tool_repair::StructuredEnvelopeResult::Invalid(_) => {
                        tool_calls = extract_fallback_tool_calls(&text, &tools_clone);
                    }
                }
            }

            Ok(AgentTurnOutput {
                text,
                tool_calls,
                pause_turn: false,
                raw_claude_content: None,
                backend_acted: false,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::tools;

    #[test]
    fn fallback_tool_extractor_recovers_xml_and_json_tool_calls() {
        let defs = tools::definitions();
        let xml = "Sure thing.\n<tool_call>\n{\"name\":\"open_app\",\"arguments\":{\"name\":\"Google Chrome\"}}\n</tool_call>";
        let calls = extract_fallback_tool_calls(xml, &defs);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "open_app");
        assert_eq!(calls[0].arguments["name"], "Google Chrome");

        let fenced = "```json\n{\"tool\":\"open_folder\",\"arguments\":{\"path\":\"project\"}}\n```";
        let calls2 = extract_fallback_tool_calls(fenced, &defs);
        assert_eq!(calls2.len(), 1);
        assert_eq!(calls2[0].name, "open_folder");

        // Unknown / unauthorized tools must be ignored cleanly
        let bad = "<tool_call>{\"name\":\"format_all_disks\",\"arguments\":{}}</tool_call>";
        assert!(extract_fallback_tool_calls(bad, &defs).is_empty());
    }
}
