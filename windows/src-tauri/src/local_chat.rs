// Chat with a model server the user runs: Ollama, LM Studio, or any other
// server that speaks the OpenAI API (vLLM, llama.cpp, Unsloth…) — the same
// integration as LocalChat.swift, plus that last one.
//
// The answer is streamed token by token. Each step goes to the island as a
// `chat-delta` event carrying the text visible so far, and the island shows it
// growing; the reply of the command is the finished text. `<think>` blocks of
// reasoning models stay hidden while open and are dropped from the answer.
//
// Nothing leaves the machine unless the user pointed the server address
// somewhere else: that address is the only place this module talks to.

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::time::{Duration, Instant};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::chat::{self, Chat, ChatContext, ChatReply, ModelInfo};
use crate::companion_ai::{self, CancellationToken};
use crate::island::WINDOW_LABEL;
use crate::settings::Settings;
use crate::i18n::{t, tf};
use crate::{net, secrets};

/// Credential store entry of the key of the user's own OpenAI-compatible server.
pub const CUSTOM_KEY: &str = "openai-compatible-key";

const MAX_TOKENS: u32 = 4096;
/// A text file is sent inline up to this many characters; the rest is cut.
const MAX_INLINE_CHARS: usize = 24_000;
/// The island is told about new text at most this often.
const DELTA_INTERVAL: Duration = Duration::from_millis(1000 / 15);
/// Ceilings for a streamed answer: one event line, and the whole answer.
const MAX_LINE: usize = 1024 * 1024;
const MAX_ANSWER: usize = 4 * 1024 * 1024;
/// Ollama and LM Studio ignore the key, but some clients insist on sending one.
const NO_KEY: &str = "ollama";
/// Models that embed or rank rather than chat are left out of the list.
const NOT_CHAT: &[&str] = &["embed", "bge-", "all-minilm", "clip", "rerank"];

// ── The custom server's key ───────────────────────────────────────────────────
//
// The key is stored together with the one address it was entered for, and is
// only ever sent there. The address in the settings, or the one given to
// "Connect", can be changed from the page; the key cannot follow it. And a key
// never goes over plain http to another machine.

#[derive(Serialize, serde::Deserialize)]
struct BoundKey {
    url: String,
    key: String,
}

fn may_carry_key(url: &Url) -> bool {
    url.scheme() == "https" || net::is_loopback_url(url)
}

/// Settings → Local models: stores the key for the address typed next to it.
pub fn set_custom_key(typed_url: &str, key: &str) -> Result<(), String> {
    let url = net::normalise_server_url(typed_url)?;
    if !may_carry_key(&url) {
        return Err(t("A key is only sent over https, or to a server on this computer."));
    }
    let bound = BoundKey { url: url.as_str().trim_end_matches('/').to_string(), key: key.trim().to_string() };
    let value = serde_json::to_string(&bound).map_err(|e| e.to_string())?;
    secrets::set(CUSTOM_KEY, &value)
}

/// The key, if it was entered for exactly this address.
fn custom_key_for(url: &Url) -> Option<String> {
    let stored = secrets::get(CUSTOM_KEY)?;
    key_for(&stored, url)
}

fn key_for(stored: &str, url: &Url) -> Option<String> {
    let bound: BoundKey = serde_json::from_str(stored).ok()?;
    (may_carry_key(url) && bound.url == url.as_str().trim_end_matches('/') && !bound.key.is_empty())
        .then_some(bound.key)
}

/// A model server as the settings describe it.
pub struct Server {
    pub id: &'static str,
    pub name: &'static str,
    /// As stored: empty until the user connects it.
    pub url: String,
    pub key: Option<String>,
}

/// Ollama, LM Studio or "custom", from the settings; None for any other id.
pub fn server(settings: &Settings, id: &str) -> Option<Server> {
    let (id, name, url, key) = match id {
        "ollama" => ("ollama", "Ollama", &settings.ollama_url, None),
        "lmstudio" => ("lmstudio", "LM Studio", &settings.lmstudio_url, None),
        "custom" => {
            let key = net::normalise_server_url(&settings.custom_url).ok().and_then(|u| custom_key_for(&u));
            ("custom", crate::i18n::n_("OpenAI-compatible server"), &settings.custom_url, key)
        }
        _ => return None,
    };
    Some(Server { id, name, url: url.clone(), key })
}

/// The usual address of a server on this machine; none for "custom". Ollama's
/// own OLLAMA_HOST wins when it is set, as the Ollama CLI does.
fn usual_address(id: &str) -> Option<String> {
    match id {
        "ollama" => Some(
            std::env::var("OLLAMA_HOST")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .unwrap_or_else(|| "http://127.0.0.1:11434".into()),
        ),
        "lmstudio" => Some("http://127.0.0.1:1234".into()),
        _ => None,
    }
}

/// All configured local/OpenAI-compatible runtimes in deterministic order.
pub fn configured_servers(settings: &Settings) -> Vec<Server> {
    ["ollama", "lmstudio", "custom"]
        .into_iter()
        .filter_map(|id| server(settings, id))
        .filter(|s| !s.url.trim().is_empty())
        .collect()
}

/// Picks the local runtime for OK Coucou: explicit `preferred` if configured,
/// else active `chat_provider` if local, else the first configured server.
pub fn resolve_server(settings: &Settings, preferred: &str) -> Option<Server> {
    let pref = preferred.trim();
    if matches!(pref, "ollama" | "lmstudio" | "custom") {
        return server(settings, pref).filter(|s| !s.url.trim().is_empty());
    }
    if matches!(settings.chat_provider.as_str(), "ollama" | "lmstudio" | "custom") {
        if let Some(s) = server(settings, &settings.chat_provider).filter(|s| !s.url.trim().is_empty()) {
            return Some(s);
        }
    }
    configured_servers(settings).into_iter().next()
}

/// Resolves the model ID for `server`, preferring `override_model` and falling
/// back to the model chosen in `settings.chat_models`.
pub fn effective_model_for(settings: &Settings, server: &Server, override_model: &str) -> String {
    let explicit = override_model.trim();
    if !explicit.is_empty() {
        return explicit.to_string();
    }
    settings
        .chat_models
        .get(server.id)
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .unwrap_or_default()
}

fn bearer(key: Option<&str>) -> String {
    format!("Bearer {}", key.filter(|k| !k.is_empty()).unwrap_or(NO_KEY))
}

fn unreachable(url: &Url) -> String {
    tf("Cannot reach {url}. Is the server running?", &[("url", url.as_str().trim_end_matches('/'))])
}

fn base_url(server: &Server) -> Result<Url, String> {
    if server.url.trim().is_empty() {
        return Err(tf("Connect {name} in Settings → Local models first.", &[("name", &t(server.name))]));
    }
    net::normalise_server_url(&server.url)
}

/// What the "Connect" button reports: the address as it will be stored, the
/// chat models the server has, and whether the address is this machine.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub url: String,
    pub models: Vec<String>,
    pub loopback: bool,
}

/// Settings → Local models → Connect: does the server answer, and which models
/// does it have? An empty address means the usual one on this machine.
pub async fn connect(id: &str, typed: &str) -> Result<Connected, String> {
    let raw = if typed.trim().is_empty() { usual_address(id).unwrap_or_default() } else { typed.to_string() };
    let url = net::normalise_server_url(&raw)?;
    let key = if id == "custom" { custom_key_for(&url) } else { None };
    let models = list(&url, key.as_deref()).await?;
    Ok(Connected {
        url: url.as_str().trim_end_matches('/').to_string(),
        models,
        loopback: net::is_loopback_url(&url),
    })
}

/// The models of a connected server, for the picker in the chat view.
pub async fn models(server: &Server) -> Result<Vec<ModelInfo>, String> {
    let url = base_url(server)?;
    let models = list(&url, server.key.as_deref()).await?;
    if models.is_empty() {
        return Err(tf("No models yet. Download one in {name} first.", &[("name", &t(server.name))]));
    }
    Ok(models.into_iter().map(|id| ModelInfo { label: id.clone(), id }).collect())
}

/// `GET /v1/models`, chat models only, or why the server can't be reached.
async fn list(base: &Url, key: Option<&str>) -> Result<Vec<String>, String> {
    let response = net::client(base, Duration::from_secs(5))?
        .get(net::join(base, "v1/models"))
        .header("Authorization", bearer(key))
        .send()
        .await
        .map_err(|_| unreachable(base))?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Err(t("The server refused the key. Check it, then connect again."));
    }
    if !response.status().is_success() {
        return Err(unreachable(base));
    }
    let bytes = net::read_capped(response, net::MAX_BODY).await?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| unreachable(base))?;
    parse_models(&body).ok_or_else(|| unreachable(base))
}

fn parse_models(body: &Value) -> Option<Vec<String>> {
    let items = body.get("data")?.as_array()?;
    Some(
        items
            .iter()
            .filter_map(|m| m.get("id").and_then(Value::as_str))
            .filter(|id| !NOT_CHAT.iter().any(|n| id.to_lowercase().contains(n)))
            .map(str::to_string)
            .collect(),
    )
}

// ── Messages ──────────────────────────────────────────────────────────────────

/// What a dropped file adds to the first message: text inline (cut), anything
/// else by name only.
fn file_note(name: &str, path: &str) -> String {
    let ext = std::path::Path::new(path).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let binary = matches!(ext.as_str(), "pdf" | "jpg" | "jpeg" | "png" | "gif" | "webp");
    // Read no more than the inline limit can use (4 bytes per character at most).
    let text = if binary { None } else { read_prefix(path, MAX_INLINE_CHARS * 4) };
    match text {
        Some(text) if !text.is_empty() => {
            let mut body: String = text.chars().take(MAX_INLINE_CHARS).collect();
            if body.len() < text.len() {
                body.push_str("\n[truncated]");
            }
            format!("File: {name}\nFile contents:\n{body}")
        }
        _ => format!("File: {name}"),
    }
}

/// The first `limit` bytes of a file as UTF-8 text (a character cut in half at
/// the end is dropped), or None for a file that is not text.
fn read_prefix(path: &str, limit: usize) -> Option<String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(limit as u64).read_to_end(&mut bytes).ok()?;
    match String::from_utf8(bytes) {
        Ok(text) => Some(text),
        Err(e) if e.utf8_error().error_len().is_none() => {
            let valid = e.utf8_error().valid_up_to();
            let mut bytes = e.into_bytes();
            bytes.truncate(valid);
            String::from_utf8(bytes).ok()
        }
        Err(_) => None,
    }
}

fn user_text(first: bool, context: Option<&ChatContext>, query: &str) -> String {
    match context.filter(|_| first) {
        Some(ChatContext::File { name, path }) => format!("{}\n\n{query}", file_note(name, path)),
        Some(ChatContext::Window { app_name, title, url }) => {
            format!("{}\n\n{query}", chat::window_line(app_name, title, url.as_deref()))
        }
        None => query.to_string(),
    }
}

fn request_body(model: &str, system: &str, history: &[Value], user: &Value) -> Value {
    let mut messages = vec![json!({ "role": "system", "content": system })];
    messages.extend(history.iter().cloned());
    messages.push(user.clone());
    json!({ "model": model, "messages": messages, "stream": true, "max_tokens": MAX_TOKENS })
}

/// One chat turn with a model server; the island gets the streamed text as `chat-delta` events.
pub async fn send(
    app: &AppHandle,
    chat: &Chat,
    server: &Server,
    model: &str,
    query: String,
    context: Option<ChatContext>,
) -> Result<ChatReply, String> {
    send_with(chat, server, model, query, context, |visible| {
        let _ = app.emit_to(WINDOW_LABEL, "chat-delta", visible);
    })
    .await
}

/// The same turn, with the streamed text handed to `on_delta` instead (the phone link uses this).
pub async fn send_with(
    chat: &Chat,
    server: &Server,
    model: &str,
    query: String,
    context: Option<ChatContext>,
    on_delta: impl FnMut(String),
) -> Result<ChatReply, String> {
    let base = base_url(server)?;
    if model.is_empty() {
        return Err(t("Pick a model above the chat box first."));
    }
    let turn = chat.begin(server.id);
    let user = json!({ "role": "user", "content": user_text(turn.first, context.as_ref(), &query) });
    let body = request_body(model, &chat::system_prompt(false), &turn.history, &user);

    let answer = stream(&base, server.key.as_deref(), model, &body, on_delta).await?;
    if answer.is_empty() {
        return Err(t("No response text."));
    }
    let plain = chat::plain_question(turn.first, context.as_ref(), &query);
    chat.commit(&turn, user, json!({ "role": "assistant", "content": answer }), &plain, &answer);
    Ok(ChatReply { text: answer })
}

// ── Streaming ─────────────────────────────────────────────────────────────────

/// One server-sent event line: `Some(Ok(text))` for a content delta,
/// `Some(Err(message))` for an error event, None for anything else (other
/// lines, `[DONE]`, a delta without content, such as reasoning-only ones).
fn parse_sse_line(line: &str) -> Option<Result<String, String>> {
    let payload = line.strip_prefix("data:")?.trim_start();
    if payload == "[DONE]" {
        return None;
    }
    let json: Value = serde_json::from_str(payload).ok()?;
    if let Some(msg) = json.pointer("/error/message").and_then(Value::as_str) {
        return Some(Err(msg.to_string()));
    }
    json.pointer("/choices/0/delta/content")?.as_str().map(|s| Ok(s.to_string()))
}

/// Removes finished `<think>…</think>` blocks (reasoning models such as DeepSeek-R1).
fn filter_thinking_blocks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<think>") {
        let Some(len) = rest[start..].find("</think>") else { break };
        out.push_str(&rest[..start]);
        rest = &rest[start + len + "</think>".len()..];
    }
    out.push_str(rest);
    out.trim().to_string()
}

/// For the text shown while streaming: finished blocks go, and so does
/// everything after a block that has not been closed yet.
fn progressive_filter(text: &str) -> String {
    let cleaned = filter_thinking_blocks(text);
    match cleaned.find("<think>") {
        Some(at) => cleaned[..at].trim().to_string(),
        None => cleaned,
    }
}

/// Posts the request and reads the event stream. `on_delta` gets the visible
/// text at most 15 times a second, and once more at the end; the result is the
/// whole answer without its thinking.
async fn stream(
    base: &Url,
    key: Option<&str>,
    model: &str,
    body: &Value,
    mut on_delta: impl FnMut(String),
) -> Result<String, String> {
    let mut reply = net::client(base, Duration::from_secs(300))?
        .post(net::join(base, "v1/chat/completions"))
        .header("Authorization", bearer(key))
        .json(body)
        .send()
        .await
        .map_err(|_| unreachable(base))?;

    let status = reply.status();
    if status.as_u16() == 404 {
        return Err(tf("{model} isn't installed. Pick another model above the chat box.", &[("model", model)]));
    }
    if !status.is_success() {
        let body = net::read_capped(reply, net::MAX_ERROR_BODY).await.unwrap_or_default();
        let detail = net::error_detail(&body);
        return Err(if detail.is_empty() { format!("HTTP {}", status.as_u16()) } else { detail });
    }

    let mut accumulated = String::new();
    let mut pending = Vec::<u8>::new();
    let mut last = Instant::now().checked_sub(DELTA_INTERVAL).unwrap_or_else(Instant::now);
    while let Some(chunk) = reply.chunk().await.map_err(|_| unreachable(base))? {
        pending.extend_from_slice(&chunk);
        // Whole lines only: a chunk may end in the middle of one, or of a character.
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            match parse_sse_line(line.trim_end()) {
                Some(Ok(delta)) => accumulated.push_str(&delta),
                Some(Err(message)) => return Err(message),
                None => {}
            }
        }
        if pending.len() > MAX_LINE || accumulated.len() > MAX_ANSWER {
            return Err(t("The server's answer is too large."));
        }
        if last.elapsed() >= DELTA_INTERVAL {
            last = Instant::now();
            on_delta(progressive_filter(&accumulated));
        }
    }
    // A last line without its newline.
    if let Some(Ok(delta)) = parse_sse_line(String::from_utf8_lossy(&pending).trim_end()) {
        accumulated.push_str(&delta);
    }
    // The last state always goes out, whatever the throttle skipped.
    on_delta(progressive_filter(&accumulated));
    Ok(filter_thinking_blocks(&accumulated))
}

// ── Runtime probing, capability inspection & tool-capable agent turns ─────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolSupport {
    Supported,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredModel {
    pub id: String,
    pub label: String,
    pub is_cloud_backed: bool,
    pub tool_support: ToolSupport,
    pub thinking_capable: Option<bool>,
    pub vision_capable: Option<bool>,
    pub loaded: Option<bool>,
    pub context_window: Option<u32>,
    pub parameter_size: Option<String>,
    pub size_bytes: Option<u64>,
}

pub fn model_supports_vision(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    lower.contains("vision")
        || lower.contains("-vl")
        || lower.contains("vl:")
        || lower.contains("llava")
        || lower.contains("minicpm-v")
        || lower.contains("moondream")
        || lower.contains("pixtral")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeProbe {
    pub runtime: String,
    pub url: String,
    pub loopback: bool,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    pub models: Vec<DiscoveredModel>,
    pub error: Option<String>,
}

fn is_chat_model_id(id: &str) -> bool {
    let lower = id.to_lowercase();
    !id.trim().is_empty() && !NOT_CHAT.iter().any(|n| lower.contains(n))
}

fn ollama_is_cloud_model(entry: &Value, id: &str) -> bool {
    id.to_lowercase().ends_with(":cloud")
        || entry.get("remote_model").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
        || entry.get("remote_host").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
}

fn parse_ollama_tags(body: &Value, loopback: bool) -> Option<Vec<DiscoveredModel>> {
    let items = body.get("models")?.as_array()?;
    let mut out = Vec::new();
    for m in items {
        let id = m
            .get("name")
            .and_then(Value::as_str)
            .or_else(|| m.get("model").and_then(Value::as_str))
            .unwrap_or("")
            .trim()
            .to_string();
        if !is_chat_model_id(&id) {
            continue;
        }
        let parameter_size = m.pointer("/details/parameter_size").and_then(Value::as_str).map(str::to_string);
        let size_bytes = m.get("size").and_then(Value::as_u64);
        let is_cloud_backed = !loopback || ollama_is_cloud_model(m, &id);
        out.push(DiscoveredModel {
            label: id.clone(),
            vision_capable: model_supports_vision(&id).then_some(true),
            id,
            is_cloud_backed,
            tool_support: ToolSupport::Unknown,
            thinking_capable: None,
            loaded: None,
            context_window: None,
            parameter_size,
            size_bytes,
        });
    }
    Some(out)
}

#[derive(Debug, Default)]
struct OllamaShowDetails {
    tool_support: Option<ToolSupport>,
    thinking_capable: Option<bool>,
    vision_capable: Option<bool>,
    context_window: Option<u32>,
    is_cloud_backed: bool,
}

fn parse_ollama_show(json: &Value) -> OllamaShowDetails {
    let mut out = OllamaShowDetails {
        is_cloud_backed: json.get("remote_model").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
            || json.get("remote_host").and_then(Value::as_str).is_some_and(|s| !s.is_empty()),
        ..Default::default()
    };

    if let Some(caps) = json.get("capabilities").and_then(Value::as_array) {
        let has_tools = caps.iter().any(|c| c.as_str() == Some("tools"));
        let has_thinking = caps.iter().any(|c| c.as_str() == Some("thinking"));
        let has_vision = caps.iter().any(|c| c.as_str() == Some("vision"));
        out.tool_support = Some(if has_tools { ToolSupport::Supported } else { ToolSupport::Unsupported });
        out.thinking_capable = Some(has_thinking);
        out.vision_capable = Some(has_vision);
    } else if let Some(template) = json.get("template").and_then(Value::as_str) {
        if template.contains(".Tools") || template.contains("tool_calls") {
            out.tool_support = Some(ToolSupport::Supported);
        }
    }

    if let Some(info) = json.get("model_info").and_then(Value::as_object) {
        for (k, v) in info {
            if k.ends_with(".context_length") {
                if let Some(ctx) = v.as_u64().and_then(|n| u32::try_from(n).ok()) {
                    out.context_window = Some(ctx);
                    break;
                }
            }
        }
    }
    out
}

async fn ollama_loaded_set(base: &Url) -> HashSet<String> {
    let Ok(client) = net::client(base, Duration::from_secs(2)) else {
        return HashSet::new();
    };
    let Ok(res) = client.get(net::join(base, "api/ps")).send().await else {
        return HashSet::new();
    };
    if !res.status().is_success() {
        return HashSet::new();
    }
    let Ok(bytes) = net::read_capped(res, net::MAX_BODY).await else {
        return HashSet::new();
    };
    let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
        return HashSet::new();
    };
    body.get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| {
            m.get("name")
                .and_then(Value::as_str)
                .or_else(|| m.get("model").and_then(Value::as_str))
                .map(str::to_string)
        })
        .collect()
}

async fn ollama_show(base: &Url, model: &str) -> Option<OllamaShowDetails> {
    let client = net::client(base, Duration::from_secs(3)).ok()?;
    let res = client
        .post(net::join(base, "api/show"))
        .json(&json!({ "model": model }))
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let bytes = net::read_capped(res, net::MAX_BODY).await.ok()?;
    let body: Value = serde_json::from_slice(&bytes).ok()?;
    Some(parse_ollama_show(&body))
}

async fn enrich_lmstudio_models(base: &Url, models: &mut [DiscoveredModel]) {
    let Ok(client) = net::client(base, Duration::from_secs(2)) else {
        return;
    };
    let Ok(res) = client.get(net::join(base, "api/v0/models")).send().await else {
        return;
    };
    if !res.status().is_success() {
        return;
    }
    let Ok(bytes) = net::read_capped(res, net::MAX_BODY).await else {
        return;
    };
    let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
        return;
    };
    let Some(items) = body.get("data").and_then(Value::as_array) else {
        return;
    };
    for item in items {
        let Some(id) = item.get("id").and_then(Value::as_str) else { continue };
        if let Some(m) = models.iter_mut().find(|m| m.id == id) {
            if let Some(state) = item.get("state").and_then(Value::as_str) {
                m.loaded = Some(state == "loaded");
            }
            if let Some(ctx) = item.get("max_context_length").and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok()) {
                m.context_window = Some(ctx);
            }
            if let Some(caps) = item.get("capabilities").and_then(Value::as_array) {
                let has_tools = caps.iter().any(|c| matches!(c.as_str(), Some("tool_use" | "tools")));
                m.tool_support = if has_tools { ToolSupport::Supported } else { ToolSupport::Unsupported };
            }
        }
    }
}

/// Probes a configured local/OpenAI-compatible runtime, discovering installed models
/// and inspecting capabilities for `inspect_model` when available.
pub async fn probe_runtime(server: &Server, inspect_model: Option<&str>) -> RuntimeProbe {
    let base = match base_url(server) {
        Ok(u) => u,
        Err(err) => {
            return RuntimeProbe {
                runtime: server.id.to_string(),
                url: server.url.clone(),
                loopback: false,
                reachable: false,
                latency_ms: None,
                models: Vec::new(),
                error: Some(err),
            };
        }
    };
    let loopback = net::is_loopback_url(&base);
    let url_str = base.as_str().trim_end_matches('/').to_string();
    let started = Instant::now();

    if server.id == "ollama" {
        let tags_res = net::client(&base, Duration::from_secs(4))
            .ok()
            .map(|c| c.get(net::join(&base, "api/tags")).send());
        if let Some(fut) = tags_res {
            if let Ok(resp) = fut.await {
                let status = resp.status();
                if status.is_success() {
                    if let Ok(bytes) = net::read_capped(resp, net::MAX_BODY).await {
                        if let Ok(body) = serde_json::from_slice::<Value>(&bytes) {
                            if let Some(mut models) = parse_ollama_tags(&body, loopback) {
                                let latency_ms = Some(started.elapsed().as_millis() as u64);
                                let loaded = ollama_loaded_set(&base).await;
                                for m in &mut models {
                                    if !loaded.is_empty() {
                                        m.loaded = Some(loaded.contains(&m.id));
                                    } else {
                                        m.loaded = Some(false);
                                    }
                                    if m.thinking_capable.is_none() && companion_ai::model_supports_thinking(&m.id) {
                                        m.thinking_capable = Some(true);
                                    }
                                }
                                if let Some(target) = inspect_model.map(str::trim).filter(|s| !s.is_empty()) {
                                    if let Some(m) = models.iter_mut().find(|m| m.id == target) {
                                        if let Some(details) = ollama_show(&base, target).await {
                                            if let Some(ts) = details.tool_support {
                                                m.tool_support = ts;
                                            }
                                            if let Some(tc) = details.thinking_capable {
                                                m.thinking_capable = Some(tc);
                                            }
                                            if let Some(vc) = details.vision_capable {
                                                m.vision_capable = Some(vc);
                                            }
                                            m.context_window = details.context_window;
                                            if details.is_cloud_backed {
                                                m.is_cloud_backed = true;
                                            }
                                        }
                                    }
                                }
                                return RuntimeProbe {
                                    runtime: server.id.to_string(),
                                    url: url_str,
                                    loopback,
                                    reachable: true,
                                    latency_ms,
                                    models,
                                    error: None,
                                };
                            }
                        }
                    }
                }
            }
        }
    }

    match list(&base, server.key.as_deref()).await {
        Ok(ids) => {
            let latency_ms = Some(started.elapsed().as_millis() as u64);
            let mut models: Vec<DiscoveredModel> = ids
                .into_iter()
                .map(|id| DiscoveredModel {
                    thinking_capable: companion_ai::model_supports_thinking(&id).then_some(true),
                    vision_capable: model_supports_vision(&id).then_some(true),
                    label: id.clone(),
                    is_cloud_backed: !loopback || id.to_lowercase().ends_with(":cloud"),
                    tool_support: ToolSupport::Unknown,
                    loaded: None,
                    context_window: None,
                    parameter_size: None,
                    size_bytes: None,
                    id,
                })
                .collect();
            if server.id == "lmstudio" {
                enrich_lmstudio_models(&base, &mut models).await;
            }
            RuntimeProbe {
                runtime: server.id.to_string(),
                url: url_str,
                loopback,
                reachable: true,
                latency_ms,
                models,
                error: None,
            }
        }
        Err(err) => RuntimeProbe {
            runtime: server.id.to_string(),
            url: url_str,
            loopback,
            reachable: false,
            latency_ms: None,
            models: Vec::new(),
            error: Some(err),
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentToolCall {
    pub id: String,
    pub name: String,
    pub arguments_raw: String,
}

#[derive(Debug, Clone)]
pub enum AgentTurnMessage {
    User(String),
    Assistant {
        content: String,
        tool_calls: Vec<AgentToolCall>,
    },
    ToolResult {
        call_id: String,
        name: String,
        content: String,
    },
}

#[derive(Debug, Clone)]
pub struct AgentTurnOutput {
    pub text: String,
    pub tool_calls: Vec<AgentToolCall>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentChatError {
    Unreachable(String),
    AuthRefused(String),
    ModelNotFound(String),
    ModelLoading(String),
    ToolsUnsupported(String),
    ContextLengthExceeded(String),
    InsufficientMemory(String),
    Cancelled,
    Timeout(String),
    MalformedResponse(String),
    Http(u16, String),
}

impl fmt::Display for AgentChatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AgentChatError::Unreachable(m)
            | AgentChatError::AuthRefused(m)
            | AgentChatError::ModelNotFound(m)
            | AgentChatError::ModelLoading(m)
            | AgentChatError::ToolsUnsupported(m)
            | AgentChatError::ContextLengthExceeded(m)
            | AgentChatError::InsufficientMemory(m)
            | AgentChatError::Timeout(m)
            | AgentChatError::MalformedResponse(m) => write!(f, "{m}"),
            AgentChatError::Cancelled => write!(f, "Cancelled"),
            AgentChatError::Http(code, m) => write!(f, "HTTP {code}: {m}"),
        }
    }
}

fn classify_error_message(status: Option<u16>, detail: &str, model: &str) -> AgentChatError {
    let lower = detail.to_lowercase();
    if lower.contains("does not support tools")
        || lower.contains("tool calling is not supported")
        || lower.contains("tools are not supported")
        || lower.contains("unknown field \"tools\"")
        || lower.contains("tool_choice")
    {
        return AgentChatError::ToolsUnsupported(detail.to_string());
    }
    if lower.contains("requires more system memory")
        || lower.contains("out of memory")
        || lower.contains("not enough memory")
        || lower.contains("unable to allocate")
        || lower.contains("cuda out of memory")
        || lower.contains("vram")
    {
        return AgentChatError::InsufficientMemory(detail.to_string());
    }
    if lower.contains("context length")
        || lower.contains("maximum context")
        || lower.contains("too many tokens")
        || lower.contains("prompt is too long")
        || status == Some(413)
    {
        return AgentChatError::ContextLengthExceeded(detail.to_string());
    }
    if lower.contains("model is loading") || lower.contains("loading model") {
        return AgentChatError::ModelLoading(detail.to_string());
    }
    match status {
        Some(401 | 403) => AgentChatError::AuthRefused(detail.to_string()),
        Some(404) => AgentChatError::ModelNotFound(if detail.is_empty() {
            format!("Model {model} not found")
        } else {
            detail.to_string()
        }),
        Some(503) => AgentChatError::ModelLoading(detail.to_string()),
        Some(code) => AgentChatError::Http(code, detail.to_string()),
        None => AgentChatError::Unreachable(detail.to_string()),
    }
}

fn build_ollama_messages(system: &str, history: &[AgentTurnMessage]) -> Vec<Value> {
    let mut out = vec![json!({ "role": "system", "content": system })];
    for msg in history {
        match msg {
            AgentTurnMessage::User(text) => {
                out.push(json!({ "role": "user", "content": text }));
            }
            AgentTurnMessage::Assistant { content, tool_calls } => {
                if tool_calls.is_empty() {
                    out.push(json!({ "role": "assistant", "content": content }));
                } else {
                    let calls: Vec<Value> = tool_calls
                        .iter()
                        .map(|tc| {
                            let args: Value = serde_json::from_str(&tc.arguments_raw).unwrap_or_else(|_| json!({}));
                            let args = if args.is_object() { args } else { json!({}) };
                            json!({
                                "type": "function",
                                "function": {
                                    "name": tc.name,
                                    "arguments": args,
                                }
                            })
                        })
                        .collect();
                    out.push(json!({
                        "role": "assistant",
                        "content": content,
                        "tool_calls": calls,
                    }));
                }
            }
            AgentTurnMessage::ToolResult { name, content, .. } => {
                out.push(json!({
                    "role": "tool",
                    "tool_name": name,
                    "content": content,
                }));
            }
        }
    }
    out
}

fn build_openai_messages(system: &str, history: &[AgentTurnMessage]) -> Vec<Value> {
    let mut out = vec![json!({ "role": "system", "content": system })];
    for msg in history {
        match msg {
            AgentTurnMessage::User(text) => {
                out.push(json!({ "role": "user", "content": text }));
            }
            AgentTurnMessage::Assistant { content, tool_calls } => {
                if tool_calls.is_empty() {
                    out.push(json!({ "role": "assistant", "content": content }));
                } else {
                    let calls: Vec<Value> = tool_calls
                        .iter()
                        .map(|tc| {
                            json!({
                                "id": tc.id,
                                "type": "function",
                                "function": {
                                    "name": tc.name,
                                    "arguments": tc.arguments_raw,
                                }
                            })
                        })
                        .collect();
                    out.push(json!({
                        "role": "assistant",
                        "content": if content.is_empty() { Value::Null } else { json!(content) },
                        "tool_calls": calls,
                    }));
                }
            }
            AgentTurnMessage::ToolResult { call_id, content, .. } => {
                out.push(json!({
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": content,
                }));
            }
        }
    }
    out
}

#[derive(Default)]
struct PartialToolCall {
    id: String,
    name: String,
    arguments_raw: String,
}

fn finalize_partial_calls(partials: BTreeMap<usize, PartialToolCall>) -> Vec<AgentToolCall> {
    partials
        .into_iter()
        .filter_map(|(idx, p)| {
            if p.name.trim().is_empty() {
                return None;
            }
            Some(AgentToolCall {
                id: if p.id.is_empty() { format!("call_{idx}") } else { p.id },
                name: p.name.trim().to_string(),
                arguments_raw: if p.arguments_raw.trim().is_empty() {
                    "{}".to_string()
                } else {
                    p.arguments_raw
                },
            })
        })
        .collect()
}

fn parse_ollama_tool_calls(raw: &Value, next_idx: &mut usize) -> Vec<AgentToolCall> {
    let Some(arr) = raw.as_array() else { return Vec::new() };
    let mut out = Vec::new();
    for item in arr {
        let Some(name) = item.pointer("/function/name").and_then(Value::as_str) else { continue };
        if name.trim().is_empty() {
            continue;
        }
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                let id = format!("call_{}", *next_idx);
                *next_idx += 1;
                id
            });
        let args_val = item.pointer("/function/arguments").unwrap_or(&Value::Null);
        let arguments_raw = match args_val {
            Value::String(s) => s.clone(),
            Value::Object(_) => serde_json::to_string(args_val).unwrap_or_else(|_| "{}".into()),
            _ => "{}".into(),
        };
        out.push(AgentToolCall { id, name: name.trim().to_string(), arguments_raw });
    }
    out
}

fn clean_agent_text(raw: &str) -> Result<String, AgentChatError> {
    let cleaned = filter_thinking_blocks(raw);
    if cleaned.contains("<think>") || cleaned.contains("</think>") {
        // Unclosed `<think>` means only internal deliberation came through (e.g., cut off).
        let before = cleaned.split("<think>").next().unwrap_or("").trim().to_string();
        if before.is_empty() {
            return Err(AgentChatError::MalformedResponse("Model returned only incomplete reasoning trace".into()));
        }
        return Ok(before);
    }
    Ok(cleaned)
}

/// Runs a single local/OpenAI-compatible agent turn with cancellation, timeouts,
/// streamed text deltas, and structured tool call accumulation.
#[allow(clippy::too_many_arguments)]
pub async fn agent_turn(
    server: &Server,
    model: &str,
    system: &str,
    history: &[AgentTurnMessage],
    tools: &[Value],
    num_ctx: Option<u32>,
    thinking_capable: Option<bool>,
    cancel: CancellationToken,
    on_delta: impl FnMut(String),
) -> Result<AgentTurnOutput, AgentChatError> {
    agent_turn_with_format(server, model, system, history, tools, num_ctx, thinking_capable, None, cancel, on_delta).await
}

/// Runs a local/OpenAI-compatible agent turn with optional JSON-schema constrained format output.
#[allow(clippy::too_many_arguments)]
pub async fn agent_turn_with_format(
    server: &Server,
    model: &str,
    system: &str,
    history: &[AgentTurnMessage],
    tools: &[Value],
    num_ctx: Option<u32>,
    thinking_capable: Option<bool>,
    json_format: Option<&Value>,
    cancel: CancellationToken,
    mut on_delta: impl FnMut(String),
) -> Result<AgentTurnOutput, AgentChatError> {
    let base = base_url(server).map_err(AgentChatError::Unreachable)?;
    if model.trim().is_empty() {
        return Err(AgentChatError::ModelNotFound("No local model selected".into()));
    }
    if cancel.is_cancelled() {
        return Err(AgentChatError::Cancelled);
    }

    if server.id == "ollama" {
        ollama_agent_turn(&base, model, system, history, tools, num_ctx, thinking_capable, json_format, cancel, &mut on_delta).await
    } else {
        openai_agent_turn(&base, server.key.as_deref(), model, system, history, tools, cancel, &mut on_delta).await
    }
}

#[allow(clippy::too_many_arguments)]
async fn ollama_agent_turn(
    base: &Url,
    model: &str,
    system: &str,
    history: &[AgentTurnMessage],
    tools: &[Value],
    num_ctx: Option<u32>,
    thinking_capable: Option<bool>,
    json_format: Option<&Value>,
    cancel: CancellationToken,
    on_delta: &mut impl FnMut(String),
) -> Result<AgentTurnOutput, AgentChatError> {
    let disable_thinking = thinking_capable.unwrap_or_else(|| companion_ai::model_supports_thinking(model));
    let messages = build_ollama_messages(system, history);
    let ctx = num_ctx.unwrap_or(16384).clamp(4096, 32768);
    let mut options = json!({
        "num_ctx": ctx,
        "num_predict": 2048,
    });
    if !tools.is_empty() || json_format.is_some() {
        options["temperature"] = json!(0.15);
        options["top_p"] = json!(0.9);
    }
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "keep_alive": "10m",
        "options": options,
    });
    if let Some(fmt) = json_format {
        body["format"] = fmt.clone();
    } else if !tools.is_empty() {
        body["tools"] = Value::Array(tools.to_vec());
    }
    if disable_thinking {
        body["think"] = Value::Bool(false);
    }

    let client = net::client(base, Duration::from_secs(90)).map_err(AgentChatError::Unreachable)?;
    let send_fut = client.post(net::join(base, "api/chat")).json(&body).send();
    let mut reply = tokio::select! {
        _ = cancel.cancelled() => return Err(AgentChatError::Cancelled),
        res = send_fut => res.map_err(|e| {
            if e.is_timeout() {
                AgentChatError::Timeout("Local runtime timed out before responding".into())
            } else {
                AgentChatError::Unreachable(unreachable(base))
            }
        })?,
    };

    let status = reply.status();
    if !status.is_success() {
        let err_bytes = net::read_capped(reply, net::MAX_ERROR_BODY).await.unwrap_or_default();
        let detail = net::error_detail(&err_bytes);
        return Err(classify_error_message(Some(status.as_u16()), &detail, model));
    }

    let mut accumulated = String::new();
    let mut pending = Vec::<u8>::new();
    let mut tool_calls = Vec::<AgentToolCall>::new();
    let mut next_call_idx = 0usize;
    let mut last_emit = Instant::now().checked_sub(DELTA_INTERVAL).unwrap_or_else(Instant::now);

    loop {
        let next_chunk = tokio::select! {
            _ = cancel.cancelled() => return Err(AgentChatError::Cancelled),
            chunk = tokio::time::timeout(Duration::from_secs(45), reply.chunk()) => {
                match chunk {
                    Ok(Ok(c)) => c,
                    Ok(Err(_)) => return Err(AgentChatError::Unreachable(unreachable(base))),
                    Err(_) => return Err(AgentChatError::Timeout("Local model stream stalled".into())),
                }
            }
        };
        let Some(chunk) = next_chunk else { break };
        pending.extend_from_slice(&chunk);
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=end).collect();
            let trimmed = String::from_utf8_lossy(&line).trim().to_string();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(obj) = serde_json::from_str::<Value>(&trimmed) else {
                return Err(AgentChatError::MalformedResponse("Malformed JSON from Ollama stream".into()));
            };
            if let Some(err_msg) = obj.get("error").and_then(Value::as_str) {
                return Err(classify_error_message(None, err_msg, model));
            }
            if let Some(delta) = obj.pointer("/message/content").and_then(Value::as_str) {
                accumulated.push_str(delta);
            }
            if let Some(calls) = obj.pointer("/message/tool_calls") {
                tool_calls.extend(parse_ollama_tool_calls(calls, &mut next_call_idx));
            }
        }
        if pending.len() > MAX_LINE || accumulated.len() > MAX_ANSWER {
            return Err(AgentChatError::MalformedResponse("Local model response exceeded size limit".into()));
        }
        if tool_calls.is_empty() && last_emit.elapsed() >= DELTA_INTERVAL {
            last_emit = Instant::now();
            on_delta(progressive_filter(&accumulated));
        }
    }

    let tail = String::from_utf8_lossy(&pending).trim().to_string();
    if !tail.is_empty() {
        let Ok(obj) = serde_json::from_str::<Value>(&tail) else {
            return Err(AgentChatError::MalformedResponse("Malformed trailing JSON from Ollama".into()));
        };
        if let Some(err_msg) = obj.get("error").and_then(Value::as_str) {
            return Err(classify_error_message(None, err_msg, model));
        }
        if let Some(delta) = obj.pointer("/message/content").and_then(Value::as_str) {
            accumulated.push_str(delta);
        }
        if let Some(calls) = obj.pointer("/message/tool_calls") {
            tool_calls.extend(parse_ollama_tool_calls(calls, &mut next_call_idx));
        }
    }

    let text = if tool_calls.is_empty() {
        let cleaned = clean_agent_text(&accumulated)?;
        if cleaned.is_empty() {
            return Err(AgentChatError::MalformedResponse("Ollama returned no visible answer or tool call".into()));
        }
        on_delta(cleaned.clone());
        cleaned
    } else {
        progressive_filter(&accumulated)
    };

    Ok(AgentTurnOutput {
        text,
        tool_calls,
    })
}

#[allow(clippy::too_many_arguments)]
async fn openai_agent_turn(
    base: &Url,
    key: Option<&str>,
    model: &str,
    system: &str,
    history: &[AgentTurnMessage],
    tools: &[Value],
    cancel: CancellationToken,
    on_delta: &mut impl FnMut(String),
) -> Result<AgentTurnOutput, AgentChatError> {
    let messages = build_openai_messages(system, history);
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "max_tokens": 2048,
    });
    if !tools.is_empty() {
        body["tools"] = Value::Array(tools.to_vec());
        body["tool_choice"] = json!("auto");
        body["temperature"] = json!(0.15);
    }

    let client = net::client(base, Duration::from_secs(90)).map_err(AgentChatError::Unreachable)?;
    let send_fut = client
        .post(net::join(base, "v1/chat/completions"))
        .header("Authorization", bearer(key))
        .json(&body)
        .send();
    let mut reply = tokio::select! {
        _ = cancel.cancelled() => return Err(AgentChatError::Cancelled),
        res = send_fut => res.map_err(|e| {
            if e.is_timeout() {
                AgentChatError::Timeout("Local runtime timed out before responding".into())
            } else {
                AgentChatError::Unreachable(unreachable(base))
            }
        })?,
    };

    let status = reply.status();
    if !status.is_success() {
        let err_bytes = net::read_capped(reply, net::MAX_ERROR_BODY).await.unwrap_or_default();
        let detail = net::error_detail(&err_bytes);
        return Err(classify_error_message(Some(status.as_u16()), &detail, model));
    }

    let is_json_non_stream = reply
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.contains("application/json"));
    if is_json_non_stream {
        let bytes = tokio::select! {
            _ = cancel.cancelled() => return Err(AgentChatError::Cancelled),
            b = net::read_capped(reply, net::MAX_BODY) => b.map_err(AgentChatError::MalformedResponse)?,
        };
        let obj: Value = serde_json::from_slice(&bytes)
            .map_err(|_| AgentChatError::MalformedResponse("Malformed JSON from server".into()))?;
        if let Some(msg) = obj.pointer("/error/message").and_then(Value::as_str) {
            return Err(classify_error_message(None, msg, model));
        }
        let raw_content = obj
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or("");
        let mut partials = BTreeMap::new();
        if let Some(arr) = obj.pointer("/choices/0/message/tool_calls").and_then(Value::as_array) {
            for (i, item) in arr.iter().enumerate() {
                let id = item.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                let name = item.pointer("/function/name").and_then(Value::as_str).unwrap_or("").to_string();
                let args = match item.pointer("/function/arguments") {
                    Some(Value::String(s)) => s.clone(),
                    Some(v @ Value::Object(_)) => serde_json::to_string(v).unwrap_or_else(|_| "{}".into()),
                    _ => "{}".into(),
                };
                partials.insert(i, PartialToolCall { id, name, arguments_raw: args });
            }
        }
        let tool_calls = finalize_partial_calls(partials);
        let text = if tool_calls.is_empty() {
            let cleaned = clean_agent_text(raw_content)?;
            on_delta(cleaned.clone());
            cleaned
        } else {
            filter_thinking_blocks(raw_content)
        };
        return Ok(AgentTurnOutput { text, tool_calls });
    }

    let mut accumulated = String::new();
    let mut pending = Vec::<u8>::new();
    let mut partials = BTreeMap::<usize, PartialToolCall>::new();
    let mut last_emit = Instant::now().checked_sub(DELTA_INTERVAL).unwrap_or_else(Instant::now);

    let process_sse_line = |line: &str, accumulated: &mut String, partials: &mut BTreeMap<usize, PartialToolCall>| -> Result<(), AgentChatError> {
        let Some(payload) = line.strip_prefix("data:").map(str::trim_start) else { return Ok(()) };
        if payload == "[DONE]" || payload.is_empty() {
            return Ok(());
        }
        let Ok(json) = serde_json::from_str::<Value>(payload) else {
            return Ok(());
        };
        if let Some(msg) = json.pointer("/error/message").and_then(Value::as_str) {
            return Err(classify_error_message(None, msg, model));
        }
        if let Some(delta) = json.pointer("/choices/0/delta/content").and_then(Value::as_str) {
            accumulated.push_str(delta);
        }
        if let Some(tcs) = json.pointer("/choices/0/delta/tool_calls").and_then(Value::as_array) {
            for item in tcs {
                let idx = item.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                let entry = partials.entry(idx).or_default();
                if let Some(id) = item.get("id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        entry.id.push_str(id);
                    }
                }
                if let Some(name) = item.pointer("/function/name").and_then(Value::as_str) {
                    entry.name.push_str(name);
                }
                if let Some(args) = item.pointer("/function/arguments").and_then(Value::as_str) {
                    entry.arguments_raw.push_str(args);
                }
            }
        }
        Ok(())
    };

    loop {
        let next_chunk = tokio::select! {
            _ = cancel.cancelled() => return Err(AgentChatError::Cancelled),
            chunk = tokio::time::timeout(Duration::from_secs(45), reply.chunk()) => {
                match chunk {
                    Ok(Ok(c)) => c,
                    Ok(Err(_)) => return Err(AgentChatError::Unreachable(unreachable(base))),
                    Err(_) => return Err(AgentChatError::Timeout("Local model stream stalled".into())),
                }
            }
        };
        let Some(chunk) = next_chunk else { break };
        pending.extend_from_slice(&chunk);
        while let Some(end) = pending.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            process_sse_line(line.trim_end(), &mut accumulated, &mut partials)?;
        }
        if pending.len() > MAX_LINE || accumulated.len() > MAX_ANSWER {
            return Err(AgentChatError::MalformedResponse("Local model response exceeded size limit".into()));
        }
        if partials.is_empty() && last_emit.elapsed() >= DELTA_INTERVAL {
            last_emit = Instant::now();
            on_delta(progressive_filter(&accumulated));
        }
    }

    if !pending.is_empty() {
        let tail = String::from_utf8_lossy(&pending);
        process_sse_line(tail.trim_end(), &mut accumulated, &mut partials)?;
    }

    let tool_calls = finalize_partial_calls(partials);
    let text = if tool_calls.is_empty() {
        let cleaned = clean_agent_text(&accumulated)?;
        on_delta(cleaned.clone());
        cleaned
    } else {
        filter_thinking_blocks(&accumulated)
    };

    Ok(AgentTurnOutput { text, tool_calls })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::tests::serve_once;

    fn block_on<T>(f: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
    }

    fn url(s: &str) -> Url {
        net::normalise_server_url(s).unwrap()
    }

    #[test]
    fn only_content_deltas_are_taken_from_the_event_stream() {
        let line = r#"data: {"choices":[{"delta":{"content":"Hel"}}]}"#;
        assert_eq!(parse_sse_line(line), Some(Ok("Hel".into())));
        let line = r#"data:{"choices":[{"delta":{"content":"lo"}}]}"#;
        assert_eq!(parse_sse_line(line), Some(Ok("lo".into())));
        assert_eq!(parse_sse_line("data: [DONE]"), None);
        assert_eq!(parse_sse_line(""), None);
        assert_eq!(parse_sse_line(": keep-alive"), None);
        assert_eq!(parse_sse_line(r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#), None);
        assert_eq!(parse_sse_line(r#"data: {"choices":[{"delta":{"content":null,"reasoning_content":"x"}}]}"#), None);
        assert_eq!(parse_sse_line("data: not json"), None);
        assert_eq!(parse_sse_line(r#"data: {"error":{"message":"out of memory"}}"#), Some(Err("out of memory".into())));
    }

    #[test]
    fn finished_thinking_blocks_go_and_an_open_one_hides_what_follows() {
        assert_eq!(filter_thinking_blocks("<think>hmm</think>\n\nThe answer."), "The answer.");
        assert_eq!(filter_thinking_blocks("a<think>x</think>b<think>y</think>c"), "abc");
        assert_eq!(filter_thinking_blocks("plain"), "plain");
        // Streaming: nothing of an unfinished block shows.
        assert_eq!(progressive_filter("Sure. <think>let me think"), "Sure.");
        assert_eq!(progressive_filter("<think>still thinking"), "");
        assert_eq!(progressive_filter("<think>done</think>Visible <think>again"), "Visible");
        // A tag that is only half written is not a block yet.
        assert_eq!(progressive_filter("text <thi"), "text <thi");
    }

    #[test]
    fn the_request_streams_with_system_history_and_the_new_turn() {
        let history = vec![json!({"role":"user","content":"a"}), json!({"role":"assistant","content":"b"})];
        let body = request_body("llama3.2", "sys", &history, &json!({"role":"user","content":"c"}));
        assert_eq!(body["stream"], true);
        assert_eq!(body["model"], "llama3.2");
        assert_eq!(body["messages"].as_array().unwrap().len(), 4);
        assert_eq!(body["messages"][0]["role"], "system");
    }

    #[test]
    fn ollama_reasoning_cannot_become_an_action() {
        let hidden = json!({"message":{"thinking":"<tool_call>{\"name\":\"fs_write\",\"arguments\":{}}</tool_call>"}});
        for suffix in ["", "\n"] {
            let body = format!("{hidden}{suffix}");
            let u = serve_once("200 OK", &format!("Content-Length: {}\r\n", body.len()), body.into_bytes());
            let result = block_on(ollama_agent_turn(&url(&u), "qwen3:8b", "", &[], &[], Some(4096),
                Some(true), None, CancellationToken::new(), &mut |s| assert!(s.is_empty())));
            assert!(matches!(result, Err(AgentChatError::MalformedResponse(_))));
        }
        let valid = json!({"message":{"thinking":"hidden", "tool_calls":[{"function":{"name":"fs_read","arguments":{"path":"brief.txt"}}}]}});
        let body = valid.to_string();
        let u = serve_once("200 OK", &format!("Content-Length: {}\r\n", body.len()), body.into_bytes());
        let turn = block_on(ollama_agent_turn(&url(&u), "qwen3:8b", "", &[], &[], Some(4096),
            Some(true), None, CancellationToken::new(), &mut |_| {})).unwrap();
        assert!(turn.text.is_empty());
        assert_eq!(turn.tool_calls.len(), 1);
        assert_eq!(turn.tool_calls[0].name, "fs_read");
    }

    #[test]
    fn a_key_is_sent_as_the_bearer_and_without_one_the_placeholder_is() {
        assert_eq!(bearer(Some("sk-abc")), "Bearer sk-abc");
        assert_eq!(bearer(Some("")), "Bearer ollama");
        assert_eq!(bearer(None), "Bearer ollama");
    }

    #[test]
    fn a_server_that_is_not_connected_says_so() {
        let s = Settings::default();
        let ollama = server(&s, "ollama").unwrap();
        assert_eq!(base_url(&ollama).unwrap_err(), "Connect Ollama in Settings → Local models first.");
        assert!(server(&s, "openai").is_none());
        assert_eq!(usual_address("lmstudio").as_deref(), Some("http://127.0.0.1:1234"));
        assert_eq!(usual_address("custom"), None);
    }

    #[test]
    fn the_model_list_leaves_out_embedding_models_and_says_when_nothing_answers() {
        let body = br#"{"data":[{"id":"llama3.2"},{"id":"nomic-embed-text"},{"id":"BGE-large"},{"id":"qwen2.5-coder"}]}"#;
        let u = serve_once("200 OK", &format!("Content-Length: {}\r\n", body.len()), body.to_vec());
        assert_eq!(block_on(list(&url(&u), None)).unwrap(), vec!["llama3.2", "qwen2.5-coder"]);

        let u = serve_once("500 Internal Server Error", "Content-Length: 2\r\n", b"{}".to_vec());
        assert!(block_on(list(&url(&u), None)).unwrap_err().starts_with("Cannot reach"));
        let u = serve_once("200 OK", "Content-Length: 8\r\n", b"not json".to_vec());
        assert!(block_on(list(&url(&u), None)).unwrap_err().starts_with("Cannot reach"));
        assert!(block_on(list(&url("http://127.0.0.1:1"), None)).unwrap_err().starts_with("Cannot reach"));
        let u = serve_once("401 Unauthorized", "Content-Length: 2\r\n", b"{}".to_vec());
        assert!(block_on(list(&url(&u), Some("bad"))).unwrap_err().contains("refused the key"));
    }

    #[test]
    fn connect_cleans_a_pasted_address_and_reports_whether_it_is_this_machine() {
        let body = br#"{"data":[{"id":"m"}]}"#;
        let u = serve_once("200 OK", &format!("Content-Length: {}\r\n", body.len()), body.to_vec());
        let c = block_on(connect("lmstudio", &format!("{u}/v1/"))).unwrap();
        assert_eq!(c.url, u);
        assert_eq!(c.models, vec!["m"]);
        assert!(c.loopback);
        assert_eq!(block_on(connect("custom", " ")).unwrap_err(), "Enter the server address first.");
        assert!(block_on(connect("custom", "file:///etc")).is_err());
    }

    #[test]
    fn the_stream_is_read_line_by_line_and_thinking_stays_hidden() {
        let events = [
            r#"{"choices":[{"delta":{"content":"<think>\nstep "}}]}"#,
            r#"{"choices":[{"delta":{"content":"one\n</think>"}}]}"#,
            r#"{"choices":[{"delta":{"content":null,"reasoning_content":"internal"}}]}"#,
            r###"{"choices":[{"delta":{"content":"## Answer\n\n"}}]}"###,
            r#"{"choices":[{"delta":{"content":"- **item 1**\n"}}]}"#,
            r#"{"choices":[{"delta":{"content":"```python\nprint('hello')\n```"}}]}"#,
        ];
        let mut body = String::new();
        for e in events {
            body.push_str(&format!("data: {e}\n\n"));
        }
        body.push_str("data: [DONE]\n\n");
        let u = serve_once("200 OK", "Content-Type: text/event-stream\r\n", body.into_bytes());
        let mut seen = Vec::new();
        let answer = block_on(stream(&url(&u), None, "m", &json!({}), |v| seen.push(v))).unwrap();
        assert_eq!(answer, "## Answer\n\n- **item 1**\n```python\nprint('hello')\n```");
        assert_eq!(seen.last().unwrap(), &answer);
        assert!(seen.iter().all(|v| !v.contains("step") && !v.contains("internal")));
    }

    #[test]
    fn stream_errors_say_what_happened() {
        let u = serve_once("404 Not Found", "Content-Length: 2\r\n", b"{}".to_vec());
        let err = block_on(stream(&url(&u), None, "unknown-model", &json!({}), |_| {})).unwrap_err();
        assert_eq!(err, "unknown-model isn't installed. Pick another model above the chat box.");
        let body = br#"{"error":{"message":"context too long"}}"#;
        let u = serve_once("400 Bad Request", &format!("Content-Length: {}\r\n", body.len()), body.to_vec());
        assert_eq!(block_on(stream(&url(&u), None, "m", &json!({}), |_| {})).unwrap_err(), "context too long");
        let u = serve_once("200 OK", "", b"data: {\"error\":{\"message\":\"crashed\"}}\n".to_vec());
        assert_eq!(block_on(stream(&url(&u), None, "m", &json!({}), |_| {})).unwrap_err(), "crashed");
    }

    #[test]
    fn an_endless_line_is_cut_off() {
        let u = serve_once("200 OK", "", vec![b'x'; MAX_LINE + 10]);
        let err = block_on(stream(&url(&u), None, "m", &json!({}), |_| {})).unwrap_err();
        assert_eq!(err, "The server's answer is too large.");
    }

    #[test]
    fn text_files_go_inline_cut_and_everything_else_by_name() {
        let dir = std::env::temp_dir().join(format!("coucou-local-chat-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let txt = dir.join("notes.txt");
        std::fs::write(&txt, "é".repeat(MAX_INLINE_CHARS + 500)).unwrap();
        let note = file_note("notes.txt", txt.to_str().unwrap());
        let body = note.strip_prefix("File: notes.txt\nFile contents:\n").expect("inline text");
        let body = body.strip_suffix("\n[truncated]").expect("marked as cut");
        assert_eq!(body.chars().count(), MAX_INLINE_CHARS);

        let small = dir.join("small.md");
        std::fs::write(&small, "# hi").unwrap();
        assert_eq!(file_note("small.md", small.to_str().unwrap()), "File: small.md\nFile contents:\n# hi");

        let png = dir.join("pic.png");
        std::fs::write(&png, "not really a picture").unwrap();
        assert_eq!(file_note("pic.png", png.to_str().unwrap()), "File: pic.png");
        assert_eq!(file_note("gone.txt", "/no/such/file"), "File: gone.txt");
        let bin = dir.join("blob.bin");
        std::fs::write(&bin, [0xff, 0xfe, 0x00, 0x80]).unwrap();
        assert_eq!(file_note("blob.bin", bin.to_str().unwrap()), "File: blob.bin");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_custom_key_only_goes_to_the_address_it_was_entered_for() {
        let url = |u: &str| net::normalise_server_url(u).unwrap();
        let stored = serde_json::to_string(&BoundKey { url: "https://llm.example.com".into(), key: "sk-1".into() }).unwrap();
        assert_eq!(key_for(&stored, &url("https://llm.example.com")).as_deref(), Some("sk-1"));
        assert_eq!(key_for(&stored, &url("https://attacker.example")), None);
        assert_eq!(key_for(&stored, &url("http://llm.example.com")), None);
        // A plain string (the page can write one through secret_set) binds nothing.
        assert_eq!(key_for("sk-raw", &url("https://llm.example.com")), None);
        let local = serde_json::to_string(&BoundKey { url: "http://127.0.0.1:8080".into(), key: "k".into() }).unwrap();
        assert_eq!(key_for(&local, &url("http://127.0.0.1:8080")).as_deref(), Some("k"));
        assert!(!may_carry_key(&url("http://192.168.1.20:8080")));
    }
}
