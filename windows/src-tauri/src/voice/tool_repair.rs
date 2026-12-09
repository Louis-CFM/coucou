// Multi-Layer Local LLM Tool-Call Error Taxonomy, Syntactic Repair Engine,
// Schema-Constrained Action Envelope, Capability Catalog Discovery, and Safe
// Low-Risk Deterministic Fallback for « OK Coucou ».

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::settings::Settings;

use super::capabilities::IntentClassification;
use super::policy::CapabilityDomain;
use super::provider::{ToolCallRequest, ToolDefinition};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ToolProtocolErrorCode {
    ModelNoToolCall,
    ModelEmptyAfterThink,
    ModelToolUnsupported,
    ModelInvalidToolCall,
    ToolJsonParseError,
    ToolSchemaValidationFailed,
    ToolNotRegistered,
    ToolDisabled,
    PolicyBlocked,
    AmbiguousTarget,
    RuntimeTimeout,
}

impl ToolProtocolErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ModelNoToolCall => "MODEL_NO_TOOL_CALL",
            Self::ModelEmptyAfterThink => "MODEL_EMPTY_AFTER_THINK",
            Self::ModelToolUnsupported => "MODEL_TOOL_UNSUPPORTED",
            Self::ModelInvalidToolCall => "MODEL_INVALID_TOOL_CALL",
            Self::ToolJsonParseError => "TOOL_JSON_PARSE_ERROR",
            Self::ToolSchemaValidationFailed => "TOOL_SCHEMA_VALIDATION_FAILED",
            Self::ToolNotRegistered => "TOOL_NOT_REGISTERED",
            Self::ToolDisabled => "TOOL_DISABLED",
            Self::PolicyBlocked => "POLICY_BLOCKED",
            Self::AmbiguousTarget => "AMBIGUOUS_TARGET",
            Self::RuntimeTimeout => "RUNTIME_TIMEOUT",
        }
    }

    pub fn user_summary(self) -> &'static str {
        match self {
            Self::ModelNoToolCall => {
                "The selected local model answered in plain text instead of calling a desktop tool."
            }
            Self::ModelEmptyAfterThink => {
                "The selected local model stopped after internal reasoning without returning an action."
            }
            Self::ModelToolUnsupported => {
                "The selected local model or runtime does not support structured tool calling."
            }
            Self::ModelInvalidToolCall | Self::ToolJsonParseError => {
                "The selected model emitted malformed tool-call syntax that could not be repaired safely."
            }
            Self::ToolSchemaValidationFailed => {
                "The model's tool arguments did not match the tool schema even after repair."
            }
            Self::ToolNotRegistered | Self::ToolDisabled => {
                "The requested action requires a capability or tool that is disabled or unavailable."
            }
            Self::PolicyBlocked => {
                "Action blocked by security policy or missing folder/Full PC Access permission."
            }
            Self::AmbiguousTarget => {
                "Multiple matching targets were found and clarification is needed before acting."
            }
            Self::RuntimeTimeout => {
                "The local model runtime timed out before finishing its response."
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct CallRepairFailure {
    pub code: ToolProtocolErrorCode,
    pub tool_name: String,
    pub detail: String,
    pub suggestion: String,
}

#[cfg_attr(not(test), allow(dead_code))]
#[derive(Debug, Clone)]
pub struct RepairBatchOutcome {
    pub valid_calls: Vec<ToolCallRequest>,
    pub failures: Vec<CallRepairFailure>,
    pub repaired_count: usize,
}

/// Repairs common LLM JSON formatting glitches (trailing commas, Python single quotes,
/// BOM/zero-width chars, unclosed braces/brackets, double-encoded stringified JSON)
/// strictly syntactically — never fabricating domain data.
pub fn try_repair_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw
        .trim()
        .trim_start_matches('\u{FEFF}')
        .trim_matches('`')
        .trim();
    if trimmed.is_empty() {
        return Some(json!({}));
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
        if let Value::String(inner) = v {
            if let Ok(parsed_inner) = serde_json::from_str::<Value>(inner.trim()) {
                if parsed_inner.is_object() {
                    return Some(parsed_inner);
                }
            }
        }
    }

    // Isolate first `{ ... }` span if surrounded by prose
    let candidate = if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            if end >= start {
                &trimmed[start..=end]
            } else {
                &trimmed[start..]
            }
        } else {
            &trimmed[start..]
        }
    } else {
        trimmed
    };

    // Pass 1: Strip trailing commas before `}` or `]`
    let no_trailing = strip_trailing_commas(candidate);
    if let Ok(v) = serde_json::from_str::<Value>(&no_trailing) {
        if v.is_object() {
            return Some(v);
        }
    }

    // Pass 2: Close missing braces if model truncated after complete fields
    let balanced = balance_json_delimiters(&no_trailing);
    let balanced_clean = strip_trailing_commas(&balanced);
    if let Ok(v) = serde_json::from_str::<Value>(&balanced_clean) {
        if v.is_object() {
            return Some(v);
        }
    }

    // Pass 3: Convert conservative single-quoted keys/strings to double quotes when JSON uses '...'
    if candidate.contains('\'') && !candidate.contains("\\'") {
        let converted = convert_single_quotes_conservative(&balanced_clean);
        if let Ok(v) = serde_json::from_str::<Value>(&converted) {
            if v.is_object() {
                return Some(v);
            }
        }
    }

    None
}

fn strip_trailing_commas(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len());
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

fn balance_json_delimiters(raw: &str) -> String {
    let mut in_str = false;
    let mut esc = false;
    let mut stack: Vec<char> = Vec::new();
    for ch in raw.chars() {
        if in_str {
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '{' => stack.push('}'),
            '[' => stack.push(']'),
            '}' | ']' => {
                if stack.last() == Some(&ch) {
                    stack.pop();
                }
            }
            _ => {}
        }
    }
    let mut out = raw.to_string();
    if in_str {
        out.push('"');
    }
    while let Some(close) = stack.pop() {
        out.push(close);
    }
    out
}

fn convert_single_quotes_conservative(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_double = false;
    let mut in_single = false;
    let mut esc = false;
    for ch in raw.chars() {
        if esc {
            out.push(ch);
            esc = false;
            continue;
        }
        if ch == '\\' {
            out.push(ch);
            esc = true;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            out.push(ch);
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            out.push('"');
            continue;
        }
        if ch == '"' && in_single {
            out.push('\\');
            out.push('"');
            continue;
        }
        out.push(ch);
    }
    out
}

/// Resolves safe exact/alias tool names ONLY among currently enabled `tools`.
pub fn resolve_safe_tool_alias<'a>(raw_name: &str, tools: &'a [ToolDefinition]) -> Option<&'a ToolDefinition> {
    let trimmed = raw_name.trim();
    if let Some(exact) = tools.iter().find(|t| t.name == trimmed) {
        return Some(exact);
    }
    let norm = trimmed.to_ascii_lowercase().replace('-', "_");
    if let Some(case_match) = tools.iter().find(|t| t.name.to_ascii_lowercase() == norm) {
        return Some(case_match);
    }

    // Read-only / navigation syntactic synonyms when the model guesses intuitive names
    let alias_target = match norm.as_str() {
        "open_documents" | "open_pinned" | "open_quick_access" | "open_pinned_folder" => "explorer_open_pinned",
        "inspect_explorer" | "explorer_status" | "get_explorer_windows" => "explorer_inspect",
        "list_drives" | "get_drives" | "drives" => "fs_drives",
        "known_folders" | "get_known_folders" | "list_known_folders" => "fs_known_folders",
        "list_files" | "ls" | "list_dir" => "fs_list_dir",
        "search_files" | "find_file" | "find_files" => "fs_find_files",
        "read_file" | "read_document" => "fs_read_file",
        "launch_app" | "start_app" => "open_app",
        "search_tools" | "list_tools" | "tool_catalog" => "discover_tools",
        _ => return None,
    };
    tools.iter().find(|t| t.name == alias_target)
}

/// Syntactically aligns synonymous non-destructive parameter keys to match `def.parameters`
/// (never invents values or guesses missing destructive arguments).
pub fn align_syntactic_arguments(def: &ToolDefinition, args: &Value) -> (Value, bool) {
    let Some(obj) = args.as_object() else {
        return (args.clone(), false);
    };
    let Some(props) = def.parameters.get("properties").and_then(Value::as_object) else {
        return (args.clone(), false);
    };
    let mut next = obj.clone();
    let mut changed = false;

    let alias_pairs: &[(&str, &[&str])] = &[
        ("path", &["folder", "dir", "directory", "location", "file", "filePath", "filepath"]),
        ("target", &["folder", "name", "section", "pinned", "item", "path"]),
        ("name", &["app", "application", "program", "pill"]),
        ("query", &["q", "term", "search", "keyword", "pattern"]),
        ("url", &["href", "link", "address", "uri"]),
        ("content", &["text", "body", "data"]),
    ];

    for (canonical, aliases) in alias_pairs {
        if props.contains_key(*canonical) && !next.contains_key(*canonical) {
            for alias in *aliases {
                if let Some(val) = next.get(*alias).cloned() {
                    next.insert((*canonical).to_string(), val);
                    next.remove(*alias);
                    changed = true;
                    break;
                }
            }
        }
    }

    // Clean accidental surrounding quotes/whitespace on string args (without altering message bodies)
    for (k, v) in next.iter_mut() {
        if matches!(k.as_str(), "path" | "target" | "url" | "name") {
            if let Some(s) = v.as_str() {
                let cleaned = s.trim();
                if cleaned.len() != s.len() {
                    *v = Value::String(cleaned.to_string());
                    changed = true;
                }
            }
        }
    }

    (Value::Object(next), changed)
}

/// Validates and repairs raw tool calls from native runtime output.
#[cfg_attr(not(test), allow(dead_code))]
pub fn repair_and_validate_native_calls(
    raw_calls: Vec<crate::local_chat::AgentToolCall>,
    tools: &[ToolDefinition],
    validate_fn: fn(&ToolDefinition, &Value) -> Result<(), String>,
) -> RepairBatchOutcome {
    let mut valid_calls = Vec::new();
    let mut failures = Vec::new();
    let mut repaired_count = 0usize;

    for tc in raw_calls {
        let Some(def) = resolve_safe_tool_alias(&tc.name, tools) else {
            let suggestions = search_catalog_names(&tc.name, tools);
            failures.push(CallRepairFailure {
                code: ToolProtocolErrorCode::ToolNotRegistered,
                tool_name: tc.name.clone(),
                detail: format!("Tool '{}' is not currently enabled or registered.", tc.name),
                suggestion: if suggestions.is_empty() {
                    "Call `discover_tools` with a short keyword to inspect available tools.".into()
                } else {
                    format!("Use one of these registered tools instead: {}", suggestions.join(", "))
                },
            });
            continue;
        };

        let alias_used = def.name != tc.name.trim();
        let parsed_direct = serde_json::from_str::<Value>(&tc.arguments_raw)
            .ok()
            .filter(|v| v.is_object());
        let parsed = match parsed_direct {
            Some(v) => v,
            None => match try_repair_json_object(&tc.arguments_raw) {
                Some(repaired_val) => {
                    repaired_count += 1;
                    repaired_val
                }
                None => {
                    failures.push(CallRepairFailure {
                        code: ToolProtocolErrorCode::ToolJsonParseError,
                        tool_name: def.name.to_string(),
                        detail: format!(
                            "Invalid JSON arguments for '{}': {}",
                            def.name,
                            tc.arguments_raw.chars().take(160).collect::<String>()
                        ),
                        suggestion: format!("Re-emit valid JSON matching schema: {}", def.parameters),
                    });
                    continue;
                }
            },
        };

        let (aligned, did_align) = align_syntactic_arguments(def, &parsed);
        if alias_used || did_align {
            repaired_count += 1;
        }
        if let Err(err) = validate_fn(def, &aligned) {
            failures.push(CallRepairFailure {
                code: ToolProtocolErrorCode::ToolSchemaValidationFailed,
                tool_name: def.name.to_string(),
                detail: err,
                suggestion: format!("Required schema for '{}': {}", def.name, def.parameters),
            });
            continue;
        }
        valid_calls.push(ToolCallRequest {
            id: tc.id,
            name: def.name.to_string(),
            arguments: aligned,
        });
    }

    RepairBatchOutcome {
        valid_calls,
        failures,
        repaired_count,
    }
}

/// Builds a concise repair prompt naming exact registered tools and any schema/parse diagnostics.
pub fn build_targeted_repair_prompt(
    failures: &[CallRepairFailure],
    tools: &[ToolDefinition],
    transcript: &str,
) -> String {
    let available: Vec<String> = tools
        .iter()
        .take(14)
        .map(|t| {
            let req = t
                .parameters
                .get("required")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            if req.is_empty() {
                format!("{}()", t.name)
            } else {
                format!("{}({})", t.name, req)
            }
        })
        .collect();

    if failures.is_empty() {
        return format!(
            "REPAIR_TOOL_CALL: Do not respond with prose. For user goal {:?}, call ONE valid tool right now from: [{}]. \
             If you need a tool not listed above, call discover_tools(query).",
            transcript,
            available.join(", ")
        );
    }

    let reasons = failures
        .iter()
        .take(3)
        .map(|f| format!("[{}] {}: {} -> {}", f.code.as_str(), f.tool_name, f.detail, f.suggestion))
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        "REPAIR_TOOL_CALL:\n{reasons}\n\nAvailable tools right now: [{}]. Emit ONLY valid JSON tool call arguments matching the exact schema.",
        available.join(", ")
    )
}

/// Layer C: Generates an Ollama `format` JSON Schema forcing valid structured action selection.
pub fn build_structured_action_schema(tools: &[ToolDefinition]) -> Value {
    let tool_names: Vec<Value> = tools.iter().map(|t| Value::String(t.name.to_string())).collect();
    json!({
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["tool_call", "clarify", "answer"]
            },
            "tool_name": {
                "type": "string",
                "enum": tool_names
            },
            "arguments": {
                "type": "object"
            },
            "text": {
                "type": "string"
            }
        },
        "required": ["action"]
    })
}

#[derive(Debug, Clone)]
pub enum StructuredEnvelopeResult {
    ToolCall(ToolCallRequest),
    Clarify(String),
    Answer(String),
    #[allow(dead_code)]
    Invalid(CallRepairFailure),
}

pub fn parse_structured_action_envelope(
    raw: &str,
    tools: &[ToolDefinition],
    validate_fn: fn(&ToolDefinition, &Value) -> Result<(), String>,
) -> StructuredEnvelopeResult {
    let Some(obj) = try_repair_json_object(raw) else {
        return StructuredEnvelopeResult::Invalid(CallRepairFailure {
            code: ToolProtocolErrorCode::ToolJsonParseError,
            tool_name: String::new(),
            detail: "Structured action response was not valid JSON.".into(),
            suggestion: "Emit a valid JSON object matching {action, tool_name, arguments}.".into(),
        });
    };
    let action = obj.get("action").and_then(Value::as_str).unwrap_or("").trim();
    match action {
        "clarify" => {
            let txt = obj.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if txt.is_empty() {
                StructuredEnvelopeResult::Clarify("Could you clarify which target you meant?".into())
            } else {
                StructuredEnvelopeResult::Clarify(txt)
            }
        }
        "answer" => {
            let txt = obj.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
            StructuredEnvelopeResult::Answer(txt)
        }
        "tool_call" | "" => {
            let raw_name = obj
                .get("tool_name")
                .or_else(|| obj.get("name"))
                .or_else(|| obj.get("tool"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let Some(def) = resolve_safe_tool_alias(raw_name, tools) else {
                return StructuredEnvelopeResult::Invalid(CallRepairFailure {
                    code: ToolProtocolErrorCode::ToolNotRegistered,
                    tool_name: raw_name.to_string(),
                    detail: format!("Structured action named unknown tool '{raw_name}'."),
                    suggestion: "Pick a valid registered tool_name.".into(),
                });
            };
            let raw_args = obj
                .get("arguments")
                .or_else(|| obj.get("args"))
                .or_else(|| obj.get("parameters"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            let args_obj = match raw_args {
                Value::String(s) => try_repair_json_object(&s).unwrap_or_else(|| json!({})),
                Value::Object(_) => raw_args,
                _ => json!({}),
            };
            let (aligned, _) = align_syntactic_arguments(def, &args_obj);
            if let Err(err) = validate_fn(def, &aligned) {
                return StructuredEnvelopeResult::Invalid(CallRepairFailure {
                    code: ToolProtocolErrorCode::ToolSchemaValidationFailed,
                    tool_name: def.name.to_string(),
                    detail: err,
                    suggestion: format!("Check schema for '{}'", def.name),
                });
            }
            StructuredEnvelopeResult::ToolCall(ToolCallRequest {
                id: "structured_repair_1".into(),
                name: def.name.to_string(),
                arguments: aligned,
            })
        }
        other => StructuredEnvelopeResult::Invalid(CallRepairFailure {
            code: ToolProtocolErrorCode::ModelInvalidToolCall,
            tool_name: String::new(),
            detail: format!("Unexpected structured envelope action '{other}'."),
            suggestion: "Expected tool_call, clarify, or answer.".into(),
        }),
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn search_catalog_names(query: &str, tools: &[ToolDefinition]) -> Vec<String> {
    let q = query.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let mut scored: Vec<(usize, String)> = tools
        .iter()
        .filter_map(|t| {
            let hay = format!("{} {}", t.name.to_ascii_lowercase(), t.description.to_ascii_lowercase());
            let hits = tokens.iter().filter(|tok| hay.contains(**tok)).count();
            if hits > 0 || q.is_empty() {
                Some((hits, t.name.to_string()))
            } else {
                None
            }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().take(6).map(|(_, n)| n).collect()
}

/// Returns a structured catalog summary so a model can discover capabilities beyond the
/// compact attached subset.
pub fn discover_tools_catalog(query: &str, all_defs: &[ToolDefinition], settings: &Settings) -> Value {
    let q = query.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let is_local = settings.resolved_voice_provider() == "local";
    let enabled = super::capabilities::enabled_optional_domains(settings, is_local);

    let mut matches = Vec::new();
    for def in all_defs {
        let domain_enabled = enabled.contains(&def.capability) || def.capability == CapabilityDomain::Core;
        let hay = format!("{} {}", def.name.to_ascii_lowercase(), def.description.to_ascii_lowercase());
        let score = if tokens.is_empty() {
            1
        } else {
            tokens.iter().filter(|tok| hay.contains(**tok)).count()
        };
        if score == 0 {
            continue;
        }
        matches.push((
            score,
            json!({
                "name": def.name,
                "domain": def.capability.as_str(),
                "enabled": domain_enabled,
                "description": def.description,
                "parameters": def.parameters,
            }),
        ));
    }
    matches.sort_by(|a, b| b.0.cmp(&a.0));
    let items: Vec<Value> = matches.into_iter().take(12).map(|(_, v)| v).collect();

    json!({
        "query": query,
        "count": items.len(),
        "fullPcAccessActive": settings.is_full_pc_access_active(),
        "tools": items,
    })
}

/// Layer F: Safe deterministic low-risk fallback ONLY when model generation & repair failed
/// without taking any action, strictly limited to read/navigation/open-known-target intents.
/// Never executes file edits/deletes, shell commands, or auto-sends messages/emails.
#[cfg_attr(not(test), allow(dead_code))]
pub fn try_deterministic_low_risk_fallback(
    transcript: &str,
    intent: &IntentClassification,
    available_tools: &[ToolDefinition],
    already_acted: bool,
) -> Option<ToolCallRequest> {
    try_deterministic_low_risk_fallback_with_facts(transcript, intent, available_tools, already_acted, None)
}

/// Context-aware version of `try_deterministic_low_risk_fallback` that can also recover
/// follow-up chat/folder navigation commands using `ConfirmedFacts` (never auto-sends messages).
pub fn try_deterministic_low_risk_fallback_with_facts(
    transcript: &str,
    _intent: &IntentClassification,
    available_tools: &[ToolDefinition],
    already_acted: bool,
    facts: Option<&super::planner::ConfirmedFacts>,
) -> Option<ToolCallRequest> {
    if already_acted {
        return None;
    }
    let lower = transcript.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }

    // Safety barrier: NEVER fallback deterministically for mutating / destructive / message-sending prompts
    let forbidden_verbs = [
        "delete", "remove", "erase", "format", "send ", "email", "mail", "write",
        "edit", "modify", "fix", "create", "run ", "execute", "install", "uninstall", "kill", "stop ",
    ];
    if forbidden_verbs.iter().any(|v| lower.contains(v)) {
        return None;
    }

    let has_tool = |name: &str| available_tools.iter().any(|t| t.name == name);

    // 0. Confirmed messaging open-chat recovery (read/open only, never send)
    if let Some(f) = facts {
        if let Some(ref contact) = f.confirmed_contact {
            let app = f.active_app.as_deref().unwrap_or("WhatsApp");
            let is_messaging_app = matches!(
                app.to_ascii_lowercase().as_str(),
                "whatsapp" | "telegram" | "slack" | "discord" | "teams" | "messages"
            );
            let wants_chat_open = lower.contains("open the chat")
                || lower.contains("open his chat")
                || lower.contains("open her chat")
                || lower.contains("open chat")
                || lower.contains("the name of the contact")
                || lower.contains("contact name is")
                || lower.contains("yes the name is")
                || lower.contains("typed right")
                || lower.contains("search bar");
            if is_messaging_app && wants_chat_open && has_tool("messaging_open_chat") {
                return Some(ToolCallRequest {
                    id: "deterministic_fallback_chat_1".into(),
                    name: "messaging_open_chat".into(),
                    arguments: json!({
                        "app": app,
                        "recipient": contact,
                    }),
                });
            }
        }
    }

    // 1. Pinned / File Explorer / Known folder requests (including STT "pind" / "peend" glitches)
    let mentions_open = lower.contains("open") || lower.contains("show") || lower.contains("go to");
    let mentions_explorer_or_pinned = lower.contains("explorer")
        || lower.contains("pinned")
        || lower.contains("pind")
        || lower.contains("peend")
        || lower.contains("quick access");
    let known_targets = ["documents", "downloads", "desktop", "pictures", "videos", "music"];
    if mentions_open {
        if let Some(folder) = known_targets.iter().find(|k| lower.contains(**k)) {
            if has_tool("explorer_open_pinned") && (mentions_explorer_or_pinned || *folder == "documents" || *folder == "downloads") {
                return Some(ToolCallRequest {
                    id: "deterministic_fallback_1".into(),
                    name: "explorer_open_pinned".into(),
                    arguments: json!({ "target": *folder }),
                });
            }
            if has_tool("open_folder") {
                return Some(ToolCallRequest {
                    id: "deterministic_fallback_1".into(),
                    name: "open_folder".into(),
                    arguments: json!({ "path": *folder }),
                });
            }
        }
        if let Some(f) = facts {
            if let Some(ref res) = f.selected_resource {
                let res_lower = res.to_ascii_lowercase();
                if known_targets.iter().any(|k| res_lower == *k) && has_tool("explorer_open_pinned") {
                    return Some(ToolCallRequest {
                        id: "deterministic_fallback_1".into(),
                        name: "explorer_open_pinned".into(),
                        arguments: json!({ "target": res }),
                    });
                }
            }
        }
        // Check explicit drive open: "open d drive" / "open my d drive"
        for letter in 'c'..='z' {
            if lower.contains(&format!("{letter} drive")) || lower.contains(&format!("{letter}:")) {
                if has_tool("open_folder") {
                    return Some(ToolCallRequest {
                        id: "deterministic_fallback_1".into(),
                        name: "open_folder".into(),
                        arguments: json!({ "path": format!("{}:\\", letter.to_ascii_uppercase()) }),
                    });
                }
            }
        }
    }

    // 2. Drive listing / storage inspection requests
    if (lower.contains("drives") || lower.contains("disk") || lower.contains("storage"))
        && (lower.contains("list") || lower.contains("show") || lower.contains("check") || lower.contains("what") || lower.contains("inspect"))
    {
        if lower.contains("storage") || lower.contains("cleanup") || lower.contains("space") {
            if has_tool("fs_storage_summary") {
                return Some(ToolCallRequest {
                    id: "deterministic_fallback_1".into(),
                    name: "fs_storage_summary".into(),
                    arguments: json!({}),
                });
            }
        }
        if has_tool("fs_drives") {
            return Some(ToolCallRequest {
                id: "deterministic_fallback_1".into(),
                name: "fs_drives".into(),
                arguments: json!({}),
            });
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice::tools;

    #[test]
    fn repairs_malformed_json_and_key_aliases_without_inventing_destructive_args() {
        let defs = tools::definitions();
        let raw = vec![crate::local_chat::AgentToolCall {
            id: "c1".into(),
            name: "open_documents".into(),
            arguments_raw: "{'folder': 'Documents',}".into(),
        }];
        let out = repair_and_validate_native_calls(raw, &defs, tools::validate_call);
        assert!(out.failures.is_empty(), "failures: {:?}", out.failures);
        assert_eq!(out.valid_calls.len(), 1);
        assert_eq!(out.valid_calls[0].name, "explorer_open_pinned");
        assert_eq!(out.valid_calls[0].arguments["target"], "Documents");
        assert!(out.repaired_count >= 1);
    }

    #[test]
    fn structured_envelope_parses_and_validates_tool_call() {
        let defs = tools::definitions();
        let raw = r#"{"action":"tool_call","tool_name":"open_folder","arguments":{"path":"Documents"}}"#;
        match parse_structured_action_envelope(raw, &defs, tools::validate_call) {
            StructuredEnvelopeResult::ToolCall(tc) => {
                assert_eq!(tc.name, "open_folder");
                assert_eq!(tc.arguments["path"], "Documents");
            }
            other => panic!("Unexpected result: {other:?}"),
        }
    }

    #[test]
    fn deterministic_fallback_resolves_pind_documents_and_blocks_destructive_prompts() {
        let defs = tools::definitions();
        let s = Settings::default();
        let intent = super::super::capabilities::classify_intent(
            "in the file explorer there was a Pind section some called documents open that",
            &s,
            true,
        );
        let hit = try_deterministic_low_risk_fallback(
            "in the file explorer there was a Pind section some called documents open that",
            &intent,
            &defs,
            false,
        )
        .expect("expected safe fallback for pinned Documents");
        assert_eq!(hit.name, "explorer_open_pinned");
        assert_eq!(hit.arguments["target"], "Documents".to_ascii_lowercase());

        assert!(
            try_deterministic_low_risk_fallback(
                "delete everything in Documents",
                &intent,
                &defs,
                false,
            )
            .is_none()
        );
    }

    #[test]
    fn json_repair_and_discover_tools_catalog_work() {
        let repaired = try_repair_json_object(
            "```json\n{\"tool_name\":\"explorer_open_pinned\",\"arguments\":{\"target\":\"Documents\",},}\n```",
        )
        .expect("expected fenced JSON with trailing commas to repair");
        assert_eq!(repaired["tool_name"], "explorer_open_pinned");

        let defs = tools::definitions();
        let cat = discover_tools_catalog("explorer", &defs, &Settings::default());
        let tools_arr = cat["tools"].as_array().unwrap();
        assert!(tools_arr.iter().any(|t| t["name"] == "explorer_open_pinned"));
        assert!(tools_arr.iter().any(|t| t["name"] == "explorer_inspect"));
    }

    #[test]
    fn confirmed_facts_fallback_opens_whatsapp_chat_without_autosending() {
        let mut s = Settings::default();
        s.voice_capabilities.desktop_uia = true;
        let defs = tools::definitions_for_settings(&s);
        let mut facts = super::super::planner::ConfirmedFacts::default();
        facts.extract_from_transcript("Yes the name is \"Prakash\". Type the name in the search bar of the WhatsApp");
        let intent = super::super::capabilities::classify_intent_with_context(
            "Yeah typed right, now open the chat",
            &s,
            true,
            Some(&facts),
        );
        let hit = try_deterministic_low_risk_fallback_with_facts(
            "Yeah typed right, now open the chat",
            &intent,
            &defs,
            false,
            Some(&facts),
        )
        .expect("expected confirmed WhatsApp open_chat fallback");
        assert_eq!(hit.name, "messaging_open_chat");
        assert_eq!(hit.arguments["app"], "WhatsApp");
        assert_eq!(hit.arguments["recipient"], "Prakash");

        // Sending remains forbidden from deterministic fallback
        assert!(
            try_deterministic_low_risk_fallback_with_facts(
                "send Hello to Prakash",
                &intent,
                &defs,
                false,
                Some(&facts),
            )
            .is_none()
        );
    }
}
