// « OK Coucou »'s brain: coordinates system prompts, capability hints,
// session memory, and the provider-independent agent loop.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Manager};

use crate::companion_ai::CancellationToken;
use crate::local_chat::{self, ToolSupport};

use super::agent_prompt;
pub use super::executor::Reply;
use super::executor::{next_request_id, run_cowork_loop, TurnContext, VoiceSession};
use super::planner::ExecutionMode;
use super::policy::CapabilityDomain;
use super::provider::{AgentError, ReadinessState, TaskState, VoiceProviderId};
use super::router::VoiceRouter;
use super::{capabilities, desktop_native};

#[derive(Clone)]
struct CachedHints {
    tool_support: ToolSupport,
    context_window: Option<u32>,
    thinking_capable: Option<bool>,
    vision_capable: bool,
    cached_at: Instant,
}

pub struct Brain {
    session: VoiceSession,
    router: VoiceRouter,
    local_hints: HashMap<String, CachedHints>,
}

impl Default for Brain {
    fn default() -> Self {
        Self {
            session: VoiceSession::default(),
            router: VoiceRouter::default(),
            local_hints: HashMap::new(),
        }
    }
}

pub(crate) fn format_environment_context(
    settings: &crate::settings::Settings,
    active_win: Option<&desktop_native::ActiveWindowContext>,
) -> String {
    let mut parts = Vec::new();
    if let Some(w) = active_win {
        let mut line = format!("ActiveWindow: {} (process: {})", w.title, w.process_name);
        if let Some(ref ctrl) = w.focused_control_type {
            line.push_str(&format!(", focus: {ctrl}"));
        }
        if !w.is_password {
            if let Some(ref sel) = w.selected_text {
                let clamped: String = sel.chars().take(120).collect();
                line.push_str(&format!(", selectedText: {:?}", clamped));
            }
        }
        parts.push(line);
    }
    if settings.is_full_pc_access_active() {
        parts.push(format!(
            "FullPcAccess: ENABLED (duration: {}, confirmExternalWrites: {}, confirmDestructive: {})",
            settings.full_pc_access.duration_mode,
            settings.full_pc_access.confirm_external_writes,
            settings.full_pc_access.confirm_destructive
        ));
    } else {
        parts.push("FullPcAccess: DISABLED (restricted to granted workspaces and known safe folders)".into());
    }
    let known = super::explorer_fs::resolve_known_folders();
    let known_summary: Vec<String> = known
        .iter()
        .filter(|k| k.exists && matches!(k.id.as_str(), "desktop" | "documents" | "downloads" | "pictures" | "videos"))
        .map(|k| format!("{}={}", k.name, k.path))
        .collect();
    if !known_summary.is_empty() {
        parts.push(format!("KnownFolders: {}", known_summary.join(", ")));
    }
    let drives: Vec<String> = super::explorer_fs::enumerate_drives()
        .into_iter()
        .map(|d| format!("{} ({})", d.root, d.drive_type))
        .collect();
    if !drives.is_empty() {
        parts.push(format!("Drives: {}", drives.join(", ")));
    }
    if !settings.voice_workspace_roots.is_empty() {
        parts.push(format!("GrantedWorkspaces: {}", settings.voice_workspace_roots.join("; ")));
    } else {
        let recent = crate::session_window::recent_cwds();
        if !recent.is_empty() {
            parts.push(format!("DetectedProjectWorkspaces: {}", recent.into_iter().take(3).collect::<Vec<_>>().join("; ")));
        } else if !settings.is_full_pc_access_active() {
            parts.push("GrantedWorkspaces: none yet (workspace tools can ask the user via Island confirmation to pick/authorize one)".into());
        }
    }
    parts.join("\n")
}

pub fn system_prompt_with_env(
    pills: &str,
    with_tools: bool,
    has_web_search: bool,
    extra_domains: &[CapabilityDomain],
    env_context: &str,
) -> String {
    system_prompt_full(pills, with_tools, has_web_search, false, extra_domains, env_context, "general", ExecutionMode::Action)
}

#[allow(clippy::too_many_arguments)]
pub fn system_prompt_full(
    pills: &str,
    with_tools: bool,
    has_web_search: bool,
    vision_capable: bool,
    extra_domains: &[CapabilityDomain],
    env_context: &str,
    category: &str,
    mode: ExecutionMode,
) -> String {
    system_prompt_for_model(
        pills,
        with_tools,
        has_web_search,
        vision_capable,
        extra_domains,
        env_context,
        category,
        mode,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn system_prompt_for_model(
    pills: &str,
    with_tools: bool,
    has_web_search: bool,
    vision_capable: bool,
    extra_domains: &[CapabilityDomain],
    env_context: &str,
    category: &str,
    mode: ExecutionMode,
    model_id: Option<&str>,
) -> String {
    let companion = crate::settings::active_companion_name();
    let t = crate::platform::local_time();
    let os = if cfg!(windows) { "Windows" } else { "Linux" };
    let ts = format!("{:04}-{:02}-{:02} {:02}:{:02}", t.year, t.month, t.day, t.hour, t.minute);
    agent_prompt::build_system_prompt_for_model(
        &companion,
        os,
        &ts,
        pills,
        with_tools,
        has_web_search,
        vision_capable,
        extra_domains,
        env_context,
        category,
        mode,
        model_id,
    )
}

pub fn system_prompt(pills: &str, with_tools: bool, has_web_search: bool) -> String {
    system_prompt_full(
        pills,
        with_tools,
        has_web_search,
        false,
        &[],
        "",
        "general",
        ExecutionMode::Action,
    )
}

impl Brain {
    pub fn respond(&mut self, app: &AppHandle, transcript: &str, cancel: CancellationToken) -> (VoiceProviderId, Reply) {
        let settings = app
            .try_state::<crate::Shared>()
            .map(|s| s.settings.lock().unwrap().clone())
            .unwrap_or_default();
        let provider_id = VoiceRouter::provider_id(&settings);
        let active_win = desktop_native::capture_preferred_target();
        let pills = super::ask_island(app, "pills", json!({ "action": "list" })).unwrap_or_default();

        let (cache_key, hints) = if provider_id == VoiceProviderId::Local {
            let preferred_rt = settings.resolved_voice_local_runtime();
            let server_opt = local_chat::resolve_server(&settings, &preferred_rt);
            let Some(server) = server_opt else {
                let err = AgentError::Unreachable("No local runtime configured".into());
                crate::log::line(format!("voice: readiness failed provider={:?} err={err}", provider_id));
                return (
                    provider_id,
                    Reply {
                        text: String::new(),
                        acted: false,
                        final_state: TaskState::Failed,
                        request_id: next_request_id(),
                        error: Some(err),
                        plan: None,
                        modified_files: Vec::new(),
                        generated_prompt: None,
                    },
                );
            };
            let model = local_chat::effective_model_for(&settings, &server, &settings.voice_local_model);
            if model.is_empty() {
                let err = AgentError::ModelUnavailable("No local model selected".into());
                crate::log::line(format!("voice: readiness failed provider={:?} err={err}", provider_id));
                return (
                    provider_id,
                    Reply {
                        text: String::new(),
                        acted: false,
                        final_state: TaskState::Failed,
                        request_id: next_request_id(),
                        error: Some(err),
                        plan: None,
                        modified_files: Vec::new(),
                        generated_prompt: None,
                    },
                );
            }
            let key = format!("{}:{}:{}", server.id, server.url, model);
            let cached = if let Some(h) = self.local_hints.get(&key).filter(|h| {
                h.tool_support != ToolSupport::Unknown && h.cached_at.elapsed() < Duration::from_secs(120)
            }) {
                h.clone()
            } else {
                let readiness = tauri::async_runtime::block_on(self.router.adapter(provider_id).check_readiness(&settings, true));
                match readiness.state {
                    ReadinessState::Unavailable => {
                        let msg = readiness.detail.unwrap_or(readiness.summary);
                        crate::log::line(format!("voice: local runtime unavailable err={msg}"));
                        return (
                            provider_id,
                            Reply {
                                text: String::new(),
                                acted: false,
                                final_state: TaskState::Failed,
                                request_id: next_request_id(),
                                error: Some(AgentError::Unreachable(msg)),
                                plan: None,
                                modified_files: Vec::new(),
                                generated_prompt: None,
                            },
                        );
                    }
                    ReadinessState::ModelMissing => {
                        let msg = readiness.detail.unwrap_or(readiness.summary);
                        crate::log::line(format!("voice: local model missing err={msg}"));
                        return (
                            provider_id,
                            Reply {
                                text: String::new(),
                                acted: false,
                                final_state: TaskState::Failed,
                                request_id: next_request_id(),
                                error: Some(AgentError::ModelUnavailable(msg)),
                                plan: None,
                                modified_files: Vec::new(),
                                generated_prompt: None,
                            },
                        );
                    }
                    _ => {}
                }
                let matched = readiness.models.iter().find(|m| m.id == readiness.model);
                let discovered = CachedHints {
                    tool_support: readiness.capabilities.tool_calling,
                    context_window: matched.and_then(|m| m.context_window),
                    thinking_capable: matched.and_then(|m| m.thinking_capable),
                    vision_capable: readiness.capabilities.vision
                        || matched.and_then(|m| m.vision_capable).unwrap_or(false),
                    cached_at: Instant::now(),
                };
                self.local_hints.insert(key.clone(), discovered.clone());
                discovered
            };
            (key, cached)
        } else if provider_id == VoiceProviderId::Codex {
            let readiness = tauri::async_runtime::block_on(
                self.router.adapter(provider_id).check_readiness(&settings, true),
            );
            match readiness.state {
                ReadinessState::Unavailable => {
                    let msg = readiness.detail.unwrap_or(readiness.summary);
                    crate::log::line(format!("voice: codex unavailable err={msg}"));
                    return (
                        provider_id,
                        Reply {
                            text: String::new(),
                            acted: false,
                            final_state: TaskState::Failed,
                            request_id: next_request_id(),
                            error: Some(AgentError::Unreachable(msg)),
                            plan: None,
                            modified_files: Vec::new(),
                            generated_prompt: None,
                        },
                    );
                }
                ReadinessState::MissingAuth => {
                    crate::log::line(format!("voice: codex auth missing err={}", readiness.summary));
                    return (
                        provider_id,
                        Reply {
                            text: String::new(),
                            acted: false,
                            final_state: TaskState::Failed,
                            request_id: next_request_id(),
                            error: Some(AgentError::MissingCredentials(readiness.summary)),
                            plan: None,
                            modified_files: Vec::new(),
                            generated_prompt: None,
                        },
                    );
                }
                _ => {}
            }
            (
                "codex".to_string(),
                CachedHints {
                    tool_support: ToolSupport::Supported,
                    context_window: None,
                    thinking_capable: Some(true),
                    vision_capable: true,
                    cached_at: Instant::now(),
                },
            )
        } else {
            (
                provider_id.as_str().to_string(),
                CachedHints {
                    tool_support: ToolSupport::Supported,
                    context_window: None,
                    thinking_capable: None,
                    vision_capable: true,
                    cached_at: Instant::now(),
                },
            )
        };

        let is_local = provider_id == VoiceProviderId::Local;
        let enabled_extra = capabilities::enabled_optional_domains(&settings, is_local);
        let has_web_search = provider_id == VoiceProviderId::Claude
            || provider_id == VoiceProviderId::Codex
            || enabled_extra.contains(&CapabilityDomain::WebFetch)
            || enabled_extra.contains(&CapabilityDomain::Browser);
        let intent = capabilities::classify_intent(transcript, &settings, is_local);
        let mode = ExecutionMode::from_str_lossy(&settings.voice_execution_mode);
        let env_ctx = format_environment_context(&settings, active_win.as_ref());
        let active_local_model = is_local.then(|| {
            let rt = settings.resolved_voice_local_runtime();
            crate::local_chat::resolve_server(&settings, &rt)
                .map(|srv| crate::local_chat::effective_model_for(&settings, &srv, &settings.voice_local_model))
                .unwrap_or_default()
        });
        let prompt_tools = system_prompt_for_model(
            &pills,
            true,
            has_web_search,
            hints.vision_capable,
            &enabled_extra,
            &env_ctx,
            intent.category,
            mode,
            active_local_model.as_deref(),
        );
        let prompt_chat_only = system_prompt(&pills, false, false);
        let adapter = self.router.adapter(provider_id);

        let reply = tauri::async_runtime::block_on(run_cowork_loop(
            app,
            adapter,
            &mut self.session,
            transcript,
            TurnContext {
                settings: &settings,
                system_prompt_with_tools: &prompt_tools,
                system_prompt_chat_only: &prompt_chat_only,
                model_cache_key: &cache_key,
                initial_tool_support: hints.tool_support,
                context_window_hint: hints.context_window,
                thinking_capable_hint: hints.thinking_capable,
                cancel,
            },
        ));

        (provider_id, reply)
    }
}

#[cfg(test)]
mod tests {
    use super::super::executor::spoken_text;
    use super::super::tools;
    use super::*;

    #[test]
    fn markdown_and_citations_are_not_read_aloud() {
        assert_eq!(spoken_text("**Done** — Stripe [1] is in the island."), "Done — Stripe is in the island.");
        assert_eq!(spoken_text("  Il fait  20 °C à Bordeaux. "), "Il fait 20 °C à Bordeaux.");
    }

    #[test]
    fn every_tool_has_a_schema() {
        for tool in tools::definitions() {
            assert!(!tool.name.is_empty());
            assert!(tool.parameters.is_object());
        }
    }

    #[test]
    fn local_prompt_disables_web_search_claims() {
        let local_p = system_prompt("GitHub", true, false);
        assert!(local_p.contains("do NOT have live web search"));
        assert!(!local_p.contains("and web_search for anything current"));

        let claude_p = system_prompt("GitHub", true, true);
        assert!(claude_p.contains("web_search for anything current"));

        let no_tools_p = system_prompt("GitHub", false, false);
        assert!(no_tools_p.contains("No tools are attached in this mode"));
    }
}
