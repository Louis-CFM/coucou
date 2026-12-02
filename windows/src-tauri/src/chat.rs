// The chat, whoever answers it: the conversation, the system prompt, and which
// provider a turn goes to. Each provider's own wire format lives in its module:
// claude.rs (Anthropic), openai_compat.rs (OpenAI, Google AI, OpenRouter) and
// local_chat.rs (Ollama, LM Studio, any OpenAI-compatible server).
//
// API keys never leave the credential store and file bytes never cross the IPC
// boundary: the island sends the question and gets the answer's text back.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::companion_ai::CancellationToken;
use crate::local_chat::ToolSupport;
use crate::settings::Settings;
use crate::voice::{
    brain, capabilities, desktop_native,
    executor::{self, TurnContext, VoiceSession},
    policy::CapabilityDomain,
    provider::VoiceProviderId,
    router::VoiceRouter,
};
use crate::{claude, cli_relay, local_chat, openai_compat, secrets};

pub const ANTHROPIC: &str = "anthropic";

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChatContext {
    File { name: String, path: String },
    Window { app_name: String, title: String, url: Option<String> },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    pub text: String,
}

/// A model a provider offers, for the picker in the chat view.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
}

// ── Conversation ──────────────────────────────────────────────────────────────

/// The conversation is kept twice: in the wire format of the provider that
/// answered last (Claude's carries web search blocks no other provider would
/// understand), and as plain text turns. Switching provider mid-conversation
/// rebuilds the history from the plain turns, so nothing in one provider's
/// format is ever sent to another.
#[derive(Default)]
pub struct Chat {
    inner: Mutex<Conversation>,
}

#[derive(Default)]
struct Conversation {
    /// Bumped by every reset, so an answer that lands after "New chat" is dropped.
    epoch: u64,
    /// The provider `native` belongs to.
    owner: Option<String>,
    native: Vec<Value>,
    /// `{"role", "content": text}` turns, the same whoever answered.
    plain: Vec<Value>,
}

/// What a provider needs to build one turn.
pub struct Turn {
    epoch: u64,
    provider: String,
    /// No earlier turn: the file or window context rides along with this one.
    pub first: bool,
    /// The earlier turns, in this provider's format.
    pub history: Vec<Value>,
}

impl Chat {
    pub fn reset(&self) {
        let mut c = self.inner.lock().unwrap();
        let epoch = c.epoch + 1;
        *c = Conversation { epoch, ..Default::default() };
    }

    /// Starts a turn with `provider`, converting the history if another
    /// provider answered the previous turns.
    pub fn begin(&self, provider: &str) -> Turn {
        let mut c = self.inner.lock().unwrap();
        if c.owner.as_deref() != Some(provider) {
            c.native = c.plain.clone();
            c.owner = Some(provider.to_string());
        }
        Turn {
            epoch: c.epoch,
            provider: provider.to_string(),
            first: c.plain.is_empty(),
            history: c.native.clone(),
        }
    }

    /// Records a finished turn: the user message and the answer in the
    /// provider's format, and their plain text. Only a successful turn is
    /// recorded, so the history always matches what the model saw.
    pub fn commit(&self, turn: &Turn, user: Value, assistant: Value, user_text: &str, answer: &str) {
        let mut c = self.inner.lock().unwrap();
        if c.epoch != turn.epoch || c.owner.as_deref() != Some(turn.provider.as_str()) {
            return;
        }
        c.native.push(user);
        c.native.push(assistant);
        c.plain.push(json!({ "role": "user", "content": user_text }));
        c.plain.push(json!({ "role": "assistant", "content": answer }));
    }
}

// ── System prompt ─────────────────────────────────────────────────────────────

/// Mochi's instructions. Greets the user by their first name when the account
/// has one worth using (identity.rs), and only claims web search where the
/// provider runs it (Claude).
pub fn system_prompt(web_search: bool) -> String {
    let name = crate::identity::first_name();
    let base = system_prompt_for(name.as_deref(), web_search);
    // The chat's Mail switch is on for this turn: how to write a mail plan.
    if crate::mail::MAIL_TURN.load(std::sync::atomic::Ordering::Relaxed) {
        return base + crate::mail::plan::INSTRUCTIONS;
    }
    base
}

fn system_prompt_for(first_name: Option<&str>, web_search: bool) -> String {
    let companion = crate::settings::active_companion_name();
    system_prompt_for_companion(first_name, &companion, web_search)
}

pub fn system_prompt_for_companion(first_name: Option<&str>, companion_name: &str, web_search: bool) -> String {
    let clean = crate::settings::sanitize_companion_name(companion_name);
    let companion = if clean.is_empty() { crate::settings::DEFAULT_COMPANION_NAME } else { &clean };
    let opening = match first_name {
        Some(name) => format!("You are {companion}, {name}'s personal AI assistant living at the top of their screen."),
        None => format!("You are {companion}, a personal AI assistant living at the top of the user's screen."),
    };
    let abilities = if web_search {
        "You have web search access and can help with absolutely anything — research, coding, finding places, recommendations, tasks, questions."
    } else {
        "You can help with absolutely anything — research, coding, recommendations, tasks, questions. You have no web access: say so when something needs current information."
    };
    format!(
        "{opening} {abilities} \
Respond in the user's language. Be thorough and complete — use as much detail as the task requires. \
Use light Markdown when it helps: short paragraphs, bullet lists, **bold**, `inline code` and fenced code blocks. Avoid tables and big headings: the chat window is small."
    )
}

/// The window context line, as ClaudeService.chat() writes it.
pub fn window_line(app_name: &str, title: &str, url: Option<&str>) -> String {
    let mut text = format!("Context — App: {app_name}, Window: {title}");
    if let Some(url) = url {
        text.push_str(&format!(", URL: {url}"));
    }
    text
}

/// The plain-text record of what the user asked, context included.
pub fn plain_question(first: bool, context: Option<&ChatContext>, query: &str) -> String {
    match context.filter(|_| first) {
        Some(ChatContext::File { name, .. }) => format!("File: {name}\n\n{query}"),
        Some(ChatContext::Window { app_name, title, url }) => {
            format!("{}\n\n{query}", window_line(app_name, title, url.as_deref()))
        }
        None => query.to_string(),
    }
}

// ── Which provider ────────────────────────────────────────────────────────────

/// The model chosen for `provider`, or its default.
pub fn model_for(settings: &Settings, provider: &str) -> String {
    if provider == ANTHROPIC {
        let m = settings.model.trim();
        return if m.is_empty() { claude::DEFAULT_MODEL.to_string() } else { m.to_string() };
    }
    settings
        .chat_models
        .get(provider)
        .map(|m| m.trim().to_string())
        .filter(|m| !m.is_empty())
        .or_else(|| openai_compat::provider(provider).map(|p| p.default_model.to_string()))
        .unwrap_or_default()
}

/// A file rides along only if it is one of Coucou's own copies of a dropped
/// file (files.rs puts them in the inbox). The page names the path, so without
/// this any file the user can read could be sent to a chat provider.
fn checked_context(context: ChatContext) -> Result<ChatContext, String> {
    match context {
        ChatContext::File { name, path } => {
            let inbox = crate::files::inbox_dir();
            if !is_inside(&inbox, std::path::Path::new(&path)) {
                return Err(crate::i18n::t("Only a file dropped on the island can be sent with a question."));
            }
            Ok(ChatContext::File { name, path })
        }
        other => Ok(other),
    }
}

/// True when `path` is a regular file directly inside `dir`, both resolved
/// (no `..`, no symlink pointing out of it).
fn is_inside(dir: &std::path::Path, path: &std::path::Path) -> bool {
    let (Ok(dir), Ok(file)) = (dir.canonicalize(), path.canonicalize()) else { return false };
    file.parent() == Some(dir.as_path())
        && std::fs::symlink_metadata(&file).map(|m| m.is_file()).unwrap_or(false)
}

async fn try_unified_action_chat(
    app: &AppHandle,
    chat: &Chat,
    settings: &Settings,
    provider: &str,
    model: &str,
    query: &str,
    context: Option<&ChatContext>,
) -> Option<Result<ChatReply, String>> {
    if crate::mail::MAIL_TURN.load(std::sync::atomic::Ordering::Relaxed) {
        return None;
    }
    if matches!(context, Some(ChatContext::File { .. })) {
        return None;
    }

    let is_local = local_chat::server(settings, provider).is_some();
    let is_claude_api = (provider == ANTHROPIC || provider.is_empty())
        && !cli_relay::uses_subscription(settings, ANTHROPIC)
        && secrets::present(claude::KEY);
    let is_codex = provider == "codex";

    if !(is_local || is_claude_api || is_codex) {
        return None;
    }
    if is_local && model.trim().is_empty() {
        return None;
    }

    let intent = capabilities::classify_intent(query, settings, is_local);
    if !intent.is_actionable {
        return None;
    }

    let mut action_settings = settings.clone();
    if is_local {
        action_settings.voice_provider = "local".into();
        action_settings.voice_local_runtime = provider.to_string();
        action_settings.voice_local_model = model.to_string();
    } else if is_codex {
        action_settings.voice_provider = "codex".into();
    } else {
        action_settings.voice_provider = "claude".into();
        if !model.trim().is_empty() {
            action_settings.model = model.to_string();
        }
    }

    let provider_id = if is_local {
        VoiceProviderId::Local
    } else if is_codex {
        VoiceProviderId::Codex
    } else {
        VoiceProviderId::Claude
    };

    let router = VoiceRouter::default();
    let adapter = router.adapter(provider_id);

    let (cache_key, initial_tool_support, context_window_hint, thinking_capable_hint) = if is_local {
        let Some(server) = local_chat::server(&action_settings, provider) else {
            return Some(Err("Local runtime not configured.".into()));
        };
        let key = format!("chat:{}:{}:{}", server.id, server.url, model);
        let probe = local_chat::probe_runtime(&server, Some(model)).await;
        let matched = probe.models.iter().find(|m| m.id == model);
        let ts = matched
            .map(|m| m.tool_support)
            .unwrap_or(ToolSupport::Unknown);
        (
            key,
            ts,
            matched.and_then(|m| m.context_window),
            matched.and_then(|m| m.thinking_capable),
        )
    } else {
        (format!("chat:{provider}"), ToolSupport::Supported, None, None)
    };

    let turn = chat.begin(if provider.is_empty() { ANTHROPIC } else { provider });
    let mut sess = VoiceSession::default();
    for msg in &turn.history {
        let role = msg["role"].as_str().unwrap_or("");
        let content_str = msg["content"]
            .as_str()
            .map(str::to_string)
            .or_else(|| {
                msg["content"]
                    .as_array()
                    .and_then(|a| claude::response_text(a))
            })
            .unwrap_or_default();
        if content_str.trim().is_empty() {
            continue;
        }
        if role == "user" {
            sess.prepare_user_turn(provider_id, &content_str, 16_000);
        } else if role == "assistant" {
            sess.push_history_text(content_str);
        }
    }

    let _active_win = desktop_native::capture_preferred_target();
    let base_prompt = system_prompt(is_claude_api);
    let enabled_extra = capabilities::enabled_optional_domains(&action_settings, is_local);
    let has_web = is_claude_api
        || is_codex
        || enabled_extra.contains(&CapabilityDomain::WebFetch)
        || enabled_extra.contains(&CapabilityDomain::Browser);
    let env_note = match context {
        Some(ChatContext::Window { app_name, title, url }) => {
            window_line(app_name, title, url.as_deref())
        }
        _ => String::new(),
    };
    let voice_action_prompt = brain::system_prompt_with_env(
        "",
        true,
        has_web,
        &enabled_extra,
        &env_note,
    );
    let chat_action_prompt = format!(
        "{base_prompt}\n\n{voice_action_prompt}\nNote: This reply is shown in Coucou's visual Chat pane rather than spoken aloud, so light Markdown and code blocks are allowed."
    );
    let chat_only_prompt = system_prompt(false);

    let reply = executor::run_cowork_loop(
        app,
        adapter,
        &mut sess,
        query,
        TurnContext {
            settings: &action_settings,
            system_prompt_with_tools: &chat_action_prompt,
            system_prompt_chat_only: &chat_only_prompt,
            model_cache_key: &cache_key,
            initial_tool_support,
            context_window_hint,
            thinking_capable_hint,
            cancel: CancellationToken::new(),
        },
    )
    .await;

    if let Some(err) = reply.error {
        return Some(Err(executor::spoken_error_message(provider_id, &err)));
    }
    let answer = if reply.text.trim().is_empty() && reply.acted {
        crate::i18n::t("Done.")
    } else if reply.text.trim().is_empty() {
        return Some(Err(crate::i18n::t("No response text.")));
    } else {
        reply.text
    };

    if is_local {
        let _ = app.emit_to(crate::island::WINDOW_LABEL, "chat-delta", &answer);
    }
    let plain = plain_question(turn.first, context, query);
    chat.commit(
        &turn,
        json!({ "role": "user", "content": plain }),
        json!({ "role": "assistant", "content": answer }),
        &plain,
        &answer,
    );
    Some(Ok(ChatReply { text: answer }))
}

/// One chat turn with the provider chosen in the settings.
pub async fn send(
    app: &AppHandle,
    chat: &Chat,
    settings: &Settings,
    query: String,
    context: Option<ChatContext>,
) -> Result<ChatReply, String> {
    let context = context.map(checked_context).transpose()?;
    let provider = settings.chat_provider.as_str();
    let model = model_for(settings, provider);
    if let Some(res) = try_unified_action_chat(
        app,
        chat,
        settings,
        provider,
        &model,
        &query,
        context.as_ref(),
    )
    .await
    {
        return res;
    }
    if cli_relay::uses_subscription(settings, provider) {
        return cli_relay::send(chat, provider, &model, query, context).await;
    }
    if provider == ANTHROPIC || provider.is_empty() {
        return claude::send(chat, &model, query, context).await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        return openai_compat::send(chat, p, &model, query, context).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::send(app, chat, &server, &model, query, context).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

/// One turn of the phone's conversation with access to `AppHandle`, allowing
/// actionable prompts to execute through Coucou's unified desktop action loop.
pub(crate) async fn send_for_phone_with_app(
    app: &AppHandle,
    settings: &Settings,
    chat: &Chat,
    provider: &str,
    model: &str,
    query: String,
    on_delta: impl FnMut(String),
) -> Result<ChatReply, String> {
    if let Some(res) = try_unified_action_chat(
        app,
        chat,
        settings,
        provider,
        model,
        &query,
        None,
    )
    .await
    {
        return res;
    }
    send_for_phone(settings, chat, provider, model, query, on_delta).await
}

/// One turn of the phone's conversation (phone_link/chat_backend.rs): the same providers as
/// [`send`], with no file or window context and no `AppHandle`. `on_delta` gets the streamed
/// text so far, which only the model servers produce; the cloud providers answer all at once.
pub async fn send_for_phone(
    settings: &Settings,
    chat: &Chat,
    provider: &str,
    model: &str,
    query: String,
    on_delta: impl FnMut(String),
) -> Result<ChatReply, String> {
    if cli_relay::uses_subscription(settings, provider) {
        return cli_relay::send(chat, provider, model, query, None).await;
    }
    if provider == ANTHROPIC {
        return claude::send(chat, model, query, None).await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        return openai_compat::send(chat, p, model, query, None).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::send_with(chat, &server, model, query, None, on_delta).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

/// The models `provider` offers. Asked only when the user opens the picker on
/// that provider, and only once it has a key (or, for a local server, an
/// address): nothing is sent anywhere before that.
pub async fn models(settings: &Settings, provider: &str) -> Result<Vec<ModelInfo>, String> {
    let no_key = || crate::i18n::t("No API key — add it in Settings.");
    if cli_relay::uses_subscription(settings, provider) {
        return Ok(cli_relay::models(provider));
    }
    if provider == ANTHROPIC {
        return claude::available_models().await;
    }
    if let Some(p) = openai_compat::provider(provider) {
        let key = secrets::get(p.key).ok_or_else(no_key)?;
        return openai_compat::models(p, &key).await;
    }
    if let Some(server) = local_chat::server(settings, provider) {
        return local_chat::models(&server).await;
    }
    Err(format!("Unknown chat provider: {provider}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn_texts(history: &[Value]) -> Vec<(String, Value)> {
        history
            .iter()
            .map(|m| (m["role"].as_str().unwrap().to_string(), m["content"].clone()))
            .collect()
    }

    #[test]
    fn a_turn_is_recorded_only_once_it_succeeds() {
        let chat = Chat::default();
        let t = chat.begin("anthropic");
        assert!(t.first);
        assert!(t.history.is_empty());
        // A failed turn records nothing: the next one is still the first.
        let t = chat.begin("anthropic");
        assert!(t.first);
        chat.commit(&t, json!({"role":"user","content":[{"type":"text","text":"hi"}]}), json!({"role":"assistant","content":[{"type":"text","text":"hello"}]}), "hi", "hello");
        let t = chat.begin("anthropic");
        assert!(!t.first);
        assert_eq!(t.history.len(), 2);
        assert!(t.history[0]["content"].is_array());
    }

    #[test]
    fn switching_provider_never_sends_claude_blocks_to_another_one() {
        let chat = Chat::default();
        let t = chat.begin("anthropic");
        let blocks = json!([
            {"type":"server_tool_use","id":"srvtoolu_1","name":"web_search","input":{"query":"x"}},
            {"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[]},
            {"type":"text","text":"Found it."}
        ]);
        chat.commit(&t, json!({"role":"user","content":[{"type":"text","text":"look"}]}), json!({"role":"assistant","content":blocks}), "look", "Found it.");

        let t = chat.begin("openai");
        assert!(!t.first);
        assert_eq!(
            turn_texts(&t.history),
            vec![("user".into(), json!("look")), ("assistant".into(), json!("Found it."))]
        );
        let raw = serde_json::to_string(&t.history).unwrap();
        assert!(!raw.contains("web_search"), "{raw}");

        // And back: Claude gets the plain turns too, including OpenAI's answer.
        chat.commit(&t, json!({"role":"user","content":"more"}), json!({"role":"assistant","content":"Sure."}), "more", "Sure.");
        let t = chat.begin("anthropic");
        assert_eq!(t.history.len(), 4);
        assert_eq!(t.history[3], json!({"role":"assistant","content":"Sure."}));
        assert!(!serde_json::to_string(&t.history).unwrap().contains("web_search"));
    }

    #[test]
    fn an_answer_that_lands_after_a_reset_or_a_switch_is_dropped() {
        let chat = Chat::default();
        let t = chat.begin("openai");
        chat.reset();
        chat.commit(&t, json!({"role":"user","content":"q"}), json!({"role":"assistant","content":"a"}), "q", "a");
        assert!(chat.begin("openai").first);

        let t = chat.begin("openai");
        let _other = chat.begin("google");
        chat.commit(&t, json!({"role":"user","content":"q"}), json!({"role":"assistant","content":"a"}), "q", "a");
        assert!(chat.begin("google").first);
    }

    #[test]
    fn the_prompt_greets_by_first_name_and_claims_web_search_only_for_claude() {
        let p = system_prompt_for(Some("Louis"), true);
        assert!(p.starts_with("You are Mochi, Louis's personal AI assistant living at the top of their screen."));
        assert!(p.contains("web search access"));
        assert!(p.contains("light Markdown"));
        let p = system_prompt_for(None, false);
        assert!(p.starts_with("You are Mochi, a personal AI assistant living at the top of the user's screen."));
        assert!(!p.contains("web search"));
        assert!(p.contains("no web access"));
        let custom = system_prompt_for_companion(Some("Louis"), "Nova", true);
        assert!(custom.starts_with("You are Nova, Louis's personal AI assistant living at the top of their screen."));
    }

    #[test]
    fn context_goes_with_the_first_question_only() {
        let file = ChatContext::File { name: "a.txt".into(), path: "/x/a.txt".into() };
        assert_eq!(plain_question(true, Some(&file), "why?"), "File: a.txt\n\nwhy?");
        assert_eq!(plain_question(false, Some(&file), "why?"), "why?");
        let win = ChatContext::Window { app_name: "Code".into(), title: "main.rs".into(), url: None };
        assert_eq!(plain_question(true, Some(&win), "q"), "Context — App: Code, Window: main.rs\n\nq");
        assert_eq!(window_line("Edge", "Docs", Some("https://x.dev")), "Context — App: Edge, Window: Docs, URL: https://x.dev");
    }

    #[test]
    fn the_model_comes_from_the_settings_or_the_provider_default() {
        let mut s = Settings::default();
        assert_eq!(model_for(&s, "anthropic"), claude::DEFAULT_MODEL);
        assert_eq!(model_for(&s, "openai"), openai_compat::provider("openai").unwrap().default_model);
        assert_eq!(model_for(&s, "ollama"), "");
        s.chat_models.insert("openai".into(), " gpt-x ".into());
        s.chat_models.insert("ollama".into(), "llama3.2".into());
        s.model = "claude-haiku-4-5".into();
        assert_eq!(model_for(&s, "openai"), "gpt-x");
        assert_eq!(model_for(&s, "ollama"), "llama3.2");
        assert_eq!(model_for(&s, "anthropic"), "claude-haiku-4-5");
    }

    #[test]
    fn only_files_in_the_inbox_ride_along() {
        let base = std::env::temp_dir().join(format!("coucou-chat-ctx-{}", std::process::id()));
        let inbox = base.join("inbox");
        std::fs::create_dir_all(inbox.join("sub")).unwrap();
        std::fs::write(inbox.join("a.txt"), b"a").unwrap();
        std::fs::write(base.join("secret.txt"), b"s").unwrap();
        std::fs::write(inbox.join("sub").join("b.txt"), b"b").unwrap();
        assert!(is_inside(&inbox, &inbox.join("a.txt")));
        assert!(!is_inside(&inbox, &base.join("secret.txt")));
        assert!(!is_inside(&inbox, &inbox.join("..").join("secret.txt")));
        assert!(!is_inside(&inbox, &inbox.join("sub").join("b.txt")));
        assert!(!is_inside(&inbox, &inbox.join("missing.txt")));
        assert!(!is_inside(&inbox, &inbox));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(base.join("secret.txt"), inbox.join("link.txt")).unwrap();
            assert!(!is_inside(&inbox, &inbox.join("link.txt")));
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
