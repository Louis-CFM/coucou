// Multi-step Task Planning, Execution Modes, Context Memory, Pause/Resume & Emergency Stop
// for « OK Coucou ». Ensures multi-clause voice instructions decompose into tracked
// subtasks, prevents premature single-tool completion, and supports real-time UI sync.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Notify;

use super::capabilities::IntentClassification;
use super::policy::CapabilityDomain;
use super::verification::VerificationStatus;

/// Global emergency-stop switch triggered from Desktop Island or Mobile.
static EMERGENCY_STOP_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ExecutionMode {
    Ask,
    #[default]
    Action,
    Autonomous,
}

impl ExecutionMode {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ask" | "qa" | "read" | "readonly" | "read_only" => Self::Ask,
            "autonomous" | "auto" | "mission" | "agent" => Self::Autonomous,
            _ => Self::Action,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Action => "action",
            Self::Autonomous => "autonomous",
        }
    }

    pub fn max_iterations(self) -> usize {
        match self {
            Self::Ask => 4,
            Self::Action => 14,
            Self::Autonomous => 20,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStepStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
    Skipped,
}

impl PlanStepStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "in_progress",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub id: String,
    pub title: String,
    pub domain: String,
    pub status: PlanStepStatus,
    pub tool: Option<String>,
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_postcondition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification_status: Option<VerificationStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPlan {
    pub goal: String,
    pub mode: ExecutionMode,
    pub steps: Vec<PlanStep>,
}

impl TaskPlan {
    #[cfg(test)]
    pub fn has_unresolved_action_steps(&self) -> bool {
        if self.mode == ExecutionMode::Ask {
            return false;
        }
        self.steps
            .iter()
            .any(|s| matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress))
    }

    pub fn next_pending_steps(&self) -> Vec<&PlanStep> {
        self.steps
            .iter()
            .filter(|s| matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress))
            .collect()
    }

    pub fn active_step_title(&self) -> Option<&str> {
        self.steps
            .iter()
            .find(|s| s.status == PlanStepStatus::InProgress)
            .or_else(|| self.steps.iter().find(|s| s.status == PlanStepStatus::Pending))
            .map(|s| s.title.as_str())
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn mark_tool_progress(&mut self, tool_name: &str, args: &Value, raw_result: &str, succeeded: bool) {
        let inferred = if succeeded {
            VerificationStatus::Verified
        } else {
            VerificationStatus::Failed
        };
        let is_read_only = matches!(
            tool_name,
            "desktop_active_window"
                | "desktop_list_windows"
                | "desktop_inspect_controls"
                | "desktop_read_screen"
                | "desktop_list_installed_apps"
                | "messaging_inspect"
                | "browser__browser_state"
                | "browser__browser_extract"
                | "browser__browser_screenshot"
                | "fs_list"
                | "fs_read"
                | "fs_search"
                | "fs_stat"
                | "git_status"
                | "git_diff"
                | "git_log"
                | "service_info"
                | "system_info"
                | "authorized_files"
                | "integrations_info"
        );
        self.mark_tool_progress_with_status(tool_name, args, raw_result, inferred, !is_read_only);
    }

    pub fn mark_tool_progress_with_status(
        &mut self,
        tool_name: &str,
        args: &Value,
        raw_result: &str,
        verdict: VerificationStatus,
        mutates_state: bool,
    ) {
        if self.steps.is_empty() {
            return;
        }
        let lower_res = raw_result.to_ascii_lowercase();
        let lower_url = args
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();

        // Pause awaiting manual user sign-in: mark remaining steps skipped/awaiting instead of looping.
        if lower_res.contains("\"awaitinguserlogin\":true") {
            for s in &mut self.steps {
                if matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    s.status = PlanStepStatus::Skipped;
                    s.verification_status = Some(VerificationStatus::PartiallyVerified);
                    s.detail = Some("Paused for manual login".into());
                }
            }
            return;
        }

        // Read-only observations can complete pure read/inspect/check steps once verified,
        // while leaving mutating steps open until an actual mutating action is verified.
        if !mutates_state {
            if let Some(cur) = self
                .steps
                .iter_mut()
                .find(|s| matches!(s.status, PlanStepStatus::InProgress | PlanStepStatus::Pending))
            {
                if verdict == VerificationStatus::Verified && step_is_read_only_objective(cur) {
                    cur.status = PlanStepStatus::Completed;
                    cur.tool = Some(tool_name.to_string());
                    cur.verification_status = Some(verdict);
                    cur.detail = Some(compact_snippet(raw_result, 120));
                    if !self.steps.iter().any(|s| s.status == PlanStepStatus::InProgress) {
                        if let Some(next) = self.steps.iter_mut().find(|s| s.status == PlanStepStatus::Pending) {
                            next.status = PlanStepStatus::InProgress;
                        }
                    }
                    return;
                }
                if cur.detail.is_none() {
                    cur.detail = Some(format!("Observed via {tool_name}"));
                }
            }
            return;
        }

        if verdict != VerificationStatus::Verified {
            if let Some(cur) = self
                .steps
                .iter_mut()
                .find(|s| matches!(s.status, PlanStepStatus::InProgress | PlanStepStatus::Pending))
            {
                cur.tool = Some(tool_name.to_string());
                cur.verification_status = Some(verdict);
                cur.detail = Some(compact_snippet(raw_result, 120));
            }
            return;
        }

        let mut matched_any = false;
        if tool_name == "browser__browser_open" || tool_name == "open_url" {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("brave")
                    || st.contains("chrome")
                    || st.contains("edge")
                    || st.contains("browser")
                    || (!lower_url.is_empty()
                        && (lower_url.contains("youtube") && st.contains("youtube")
                            || st.contains("visit ")
                            || st.contains("navigate")))
                {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                }
            }
        } else if tool_name == "open_app" || tool_name == "open_folder" || tool_name == "explorer_open_pinned" {
            let app_arg = args
                .get("name")
                .or_else(|| args.get("target"))
                .or_else(|| args.get("path"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if (!app_arg.is_empty() && st.contains(&app_arg))
                    || tool_name == "open_folder"
                    || tool_name == "explorer_open_pinned"
                    || (app_arg.contains("brave") && st.contains("brave"))
                    || (app_arg.contains("code") && st.contains("code"))
                    || (app_arg.contains("whatsapp") && st.contains("whatsapp") && (st.contains("open") || st.contains("launch")))
                    || st.contains("open ")
                {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                    break;
                }
            }
        } else if tool_name == "browser__browser_act" {
            let act = args.get("action").and_then(Value::as_str).unwrap_or("");
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            let typed_text = args.get("text").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
            let res_url = serde_json::from_str::<Value>(raw_result)
                .ok()
                .and_then(|v| v.get("url").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default()
                .to_ascii_lowercase();
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if act == "type" && (st.contains("search") || st.contains("type") || (!typed_text.is_empty() && st.contains(&typed_text))) {
                    if submit || !lower_res.contains("error") {
                        s.status = PlanStepStatus::Completed;
                        s.verification_status = Some(verdict);
                        s.tool = Some(tool_name.to_string());
                        s.detail = Some(format!("Typed '{}'", compact_snippet(&typed_text, 40)));
                        matched_any = true;
                        break;
                    }
                } else if act == "play_media" || (act == "click" && (res_url.contains("/watch") || lower_res.contains("\"videoplaying\":true"))) {
                    if st.contains("play") || st.contains("video") || st.contains("watch") || st.contains("click") {
                        s.status = PlanStepStatus::Completed;
                        s.verification_status = Some(verdict);
                        s.tool = Some(tool_name.to_string());
                        s.detail = Some(compact_snippet(raw_result, 110));
                        matched_any = true;
                        break;
                    }
                }
            }
        } else if tool_name == "messaging_open_chat" {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("whatsapp") || st.contains("find ") || st.contains("open chat") {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                    break;
                }
            }
        } else if tool_name == "messaging_send" {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("send") || st.contains("message") || st.contains("reply") || st.contains("whatsapp") {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                }
            }
        } else if tool_name == "desktop_type_text" {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("type") || st.contains("insert") || st.contains("prompt") || st.contains("write") {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                    break;
                }
            }
        } else if matches!(tool_name, "fs_write" | "fs_edit_patch" | "fs_move" | "fs_copy" | "fs_delete" | "fs_mkdir") {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("create")
                    || st.contains("write")
                    || st.contains("save")
                    || st.contains("fix")
                    || st.contains("edit")
                    || st.contains("modify")
                    || st.contains("move")
                    || st.contains("copy")
                    || st.contains("delete")
                    || st.contains("document")
                {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                    break;
                }
            }
        } else if tool_name == "run_command" {
            for s in &mut self.steps {
                if !matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                    continue;
                }
                let st = s.title.to_ascii_lowercase();
                if st.contains("test")
                    || st.contains("build")
                    || st.contains("run")
                    || st.contains("server")
                    || st.contains("check")
                {
                    s.status = PlanStepStatus::Completed;
                    s.verification_status = Some(verdict);
                    s.tool = Some(tool_name.to_string());
                    s.detail = Some(compact_snippet(raw_result, 110));
                    matched_any = true;
                    break;
                }
            }
        } else if !matches!(
            tool_name,
            "desktop_focus_window" | "desktop_click" | "desktop_shortcut" | "desktop_mouse_action"
        ) {
            // Core deterministic tools (`pills`, `music`, `open_folder`, `notes`, `prepare_email`)
            if let Some(cur) = self
                .steps
                .iter_mut()
                .find(|s| matches!(s.status, PlanStepStatus::InProgress | PlanStepStatus::Pending))
            {
                cur.status = PlanStepStatus::Completed;
                cur.verification_status = Some(verdict);
                cur.tool = Some(tool_name.to_string());
                cur.detail = Some(compact_snippet(raw_result, 110));
                matched_any = true;
            }
        }

        let _ = matched_any;
        // Promote next pending step to InProgress.
        if !self.steps.iter().any(|s| s.status == PlanStepStatus::InProgress) {
            if let Some(next) = self.steps.iter_mut().find(|s| s.status == PlanStepStatus::Pending) {
                next.status = PlanStepStatus::InProgress;
            }
        }
    }

    pub fn mark_remaining_failed(&mut self, reason: &str) {
        for s in &mut self.steps {
            if matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                s.status = PlanStepStatus::Failed;
                if s.detail.is_none() {
                    s.detail = Some(compact_snippet(reason, 110));
                }
            }
        }
    }

    pub fn mark_completed_if_done(&mut self) {
        for s in &mut self.steps {
            if matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress) {
                s.status = PlanStepStatus::Completed;
            }
        }
    }

    pub fn prompt_summary(&self) -> String {
        if self.steps.is_empty() {
            return String::new();
        }
        let lines: Vec<String> = self
            .steps
            .iter()
            .enumerate()
            .map(|(idx, s)| format!("{}. [{}] {}", idx + 1, s.status.as_str(), s.title))
            .collect();
        format!(
            "ExecutionMode: {}\nPlan:\n{}",
            self.mode.as_str(),
            lines.join("\n")
        )
    }
}

/// Decomposes single or multi-clause spoken instructions into concrete ordered subtasks.
pub fn build_initial_plan(
    transcript: &str,
    intent: &IntentClassification,
    mode: ExecutionMode,
) -> TaskPlan {
    let trimmed = transcript.trim();
    if !intent.is_actionable || mode == ExecutionMode::Ask {
        return TaskPlan {
            goal: trimmed.to_string(),
            mode,
            steps: vec![PlanStep {
                id: "s1".into(),
                title: if mode == ExecutionMode::Ask {
                    "Analyze request without modifying state".into()
                } else {
                    "Answer query".into()
                },
                domain: intent.category.to_string(),
                status: PlanStepStatus::InProgress,
                tool: None,
                detail: None,
                depends_on: Vec::new(),
                expected_postcondition: None,
                verification_status: None,
            }],
        };
    }

    let clauses = split_action_clauses(trimmed);
    let mut steps = Vec::with_capacity(clauses.len());
    for (idx, clause) in clauses.into_iter().enumerate() {
        let lower_clause = clause.to_ascii_lowercase();
        let postcondition = infer_expected_postcondition(&lower_clause);
        steps.push(PlanStep {
            id: format!("s{}", idx + 1),
            title: clause,
            domain: infer_clause_domain(idx, trimmed, &intent.domains).to_string(),
            status: if idx == 0 {
                PlanStepStatus::InProgress
            } else {
                PlanStepStatus::Pending
            },
            tool: None,
            detail: None,
            depends_on: if idx > 0 { vec![format!("s{}", idx)] } else { Vec::new() },
            expected_postcondition: postcondition,
            verification_status: None,
        });
    }

    if steps.is_empty() {
        steps.push(PlanStep {
            id: "s1".into(),
            title: compact_snippet(trimmed, 100),
            domain: intent.category.to_string(),
            status: PlanStepStatus::InProgress,
            tool: None,
            detail: None,
            depends_on: Vec::new(),
            expected_postcondition: infer_expected_postcondition(&trimmed.to_ascii_lowercase()),
            verification_status: None,
        });
    }

    TaskPlan {
        goal: trimmed.to_string(),
        mode,
        steps,
    }
}

fn infer_clause_domain(_idx: usize, full: &str, domains: &std::collections::HashSet<CapabilityDomain>) -> &'static str {
    if domains.contains(&CapabilityDomain::Browser) {
        "browser"
    } else if domains.contains(&CapabilityDomain::FilesGit) {
        "workspace"
    } else if domains.contains(&CapabilityDomain::DesktopUia) {
        "desktop"
    } else if full.to_ascii_lowercase().contains("youtube") {
        "browser"
    } else {
        "core"
    }
}

fn split_action_clauses(input: &str) -> Vec<String> {
    // Normalize common multi-step delimiters cleanly without breaking file paths or sentences inside quotes.
    let mut normalized = input
        .replace("; ", " | ")
        .replace(", and then ", " | ")
        .replace(" and then ", " | ")
        .replace(", then ", " | ")
        .replace(" then ", " | ")
        .replace(", and ", " | ")
        .replace(", ", " | ");

    // Also split standalone " and <verb> " chains cleanly
    for verb in [
        "open ", "search ", "play ", "send ", "message ", "reply ", "compose ", "fix ", "edit ",
        "create ", "write ", "save ", "run ", "test ", "check ", "inspect ", "analyze ", "implement ",
        "click ", "type ", "close ", "minimize ", "maximize ", "move ", "copy ", "delete ",
        "verify ", "scroll ", "navigate ", "visit ",
    ] {
        let pat = format!(" and {verb}");
        if normalized.to_ascii_lowercase().contains(&pat) {
            normalized = replace_case_insensitive_and(&normalized, verb);
        }
    }

    let raw_parts: Vec<String> = normalized
        .split('|')
        .map(|s| s.trim().trim_end_matches('.').trim().to_string())
        .filter(|s| s.len() >= 3)
        .collect();

    // Limit extreme splits and capitalize first letter cleanly
    raw_parts
        .into_iter()
        .take(8)
        .map(|s| {
            let mut ch = s.chars();
            match ch.next() {
                None => s,
                Some(first) => first.to_uppercase().collect::<String>() + ch.as_str(),
            }
        })
        .collect()
}

fn replace_case_insensitive_and(src: &str, verb: &str) -> String {
    let lower = src.to_ascii_lowercase();
    let needle = format!(" and {verb}");
    let mut out = String::with_capacity(src.len() + 8);
    let mut i = 0;
    while let Some(pos) = lower[i..].find(&needle) {
        let abs = i + pos;
        out.push_str(&src[i..abs]);
        out.push_str(" | ");
        let after_and = abs + 5; // len(" and ")
        let end = after_and + verb.len();
        out.push_str(&src[after_and..end]);
        i = end;
    }
    out.push_str(&src[i..]);
    out
}

fn infer_expected_postcondition(lower_clause: &str) -> Option<String> {
    if lower_clause.contains("send") || lower_clause.contains("message") || lower_clause.contains("reply") {
        Some("Outgoing message transmission verified (`sent_verified`)".into())
    } else if lower_clause.contains("play") || lower_clause.contains("video") {
        Some("Active media playback verified (`videoPlaying=true`)".into())
    } else if lower_clause.contains("test") || lower_clause.contains("build") {
        Some("Command exitCode=0 confirmed".into())
    } else if lower_clause.contains("create") || lower_clause.contains("save") || lower_clause.contains("write") || lower_clause.contains("fix") || lower_clause.contains("edit") {
        Some("Filesystem change verified on disk".into())
    } else if lower_clause.contains("open") || lower_clause.contains("visit") || lower_clause.contains("navigate") {
        Some("Target app window or page URL verified".into())
    } else {
        None
    }
}

fn compact_snippet(text: &str, max_chars: usize) -> String {
    let single = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = single.chars().take(max_chars).collect();
    if single.chars().count() > max_chars {
        out.push('…');
    }
    out
}

/// Coordinates runtime pause/resume and emergency stop for an active voice mission.
#[derive(Clone, Default)]
pub struct ExecutionControl {
    paused: Arc<AtomicBool>,
    notify: Arc<Notify>,
    emergency_epoch: u64,
}

impl ExecutionControl {
    pub fn new() -> Self {
        Self {
            paused: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
            emergency_epoch: current_emergency_epoch(),
        }
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
        if !paused {
            self.notify.notify_waiters();
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn is_emergency_stopped(&self) -> bool {
        current_emergency_epoch() != self.emergency_epoch
    }

    pub async fn wait_if_paused(&self, cancel: &crate::companion_ai::CancellationToken) -> Result<(), &'static str> {
        while self.paused.load(Ordering::SeqCst) {
            if self.is_emergency_stopped() || cancel.is_cancelled() {
                return Err("cancelled");
            }
            tokio::select! {
                _ = cancel.cancelled() => return Err("cancelled"),
                _ = self.notify.notified() => {}
                _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => {}
            }
        }
        if self.is_emergency_stopped() || cancel.is_cancelled() {
            return Err("cancelled");
        }
        Ok(())
    }
}

pub fn current_emergency_epoch() -> u64 {
    EMERGENCY_STOP_EPOCH.load(Ordering::SeqCst)
}

pub fn trigger_emergency_stop() -> u64 {
    let next = EMERGENCY_STOP_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    global_pause_registry().notify_waiters();
    next
}

pub fn global_pause_registry() -> &'static Notify {
    static NOTIFY: OnceLock<Notify> = OnceLock::new();
    NOTIFY.get_or_init(Notify::new)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionProgress {
    pub request_id: String,
    pub state: String,
    pub mode: ExecutionMode,
    pub active_step: Option<String>,
    pub steps: Vec<PlanStep>,
    pub modified_files: Vec<String>,
    pub observation: Option<String>,
    pub generated_prompt: Option<String>,
}

/// Durable cross-turn working facts so follow-up commands never lose confirmed
/// targets (contacts, search queries, active app/window, selected folders/files,
/// or unresolved objectives) across pauses >90s or bounded retries.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmedFacts {
    pub active_app: Option<String>,
    pub active_window: Option<String>,
    pub confirmed_contact: Option<String>,
    pub active_search_query: Option<String>,
    pub selected_resource: Option<String>,
    pub pending_goal: Option<String>,
    pub last_error: Option<String>,
}

fn clean_extracted_entity(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | '.' | '!' | '?' | ':' | ';'))
        .trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "it" | "that"
            | "this"
            | "them"
            | "him"
            | "her"
            | "the chat"
            | "chat"
            | "his chat"
            | "her chat"
            | "the contact"
            | "contact"
            | "right"
            | "yes"
            | "yeah"
            | "ok"
            | "okay"
            | "section"
            | "pinned"
            | "pind"
            | "peend"
            | "folder"
            | "whatsapp"
            | "file explorer"
    ) {
        return None;
    }
    Some(trimmed.to_string())
}

fn extract_after_cue(original: &str, cue: &str) -> Option<String> {
    let lower = original.to_ascii_lowercase();
    let idx = lower.find(cue)?;
    let tail = &original[idx + cue.len()..];
    // Take until clause terminator ('.', ',', ';', " and ", " open ", " type ", " in ", " on ")
    let tail_lower = tail.to_ascii_lowercase();
    let mut end = tail.len();
    for sep in [".", ",", ";", " and ", " open ", " type ", " on whatsapp", " in whatsapp", " now "] {
        if let Some(pos) = tail_lower.find(sep) {
            end = end.min(pos);
        }
    }
    clean_extracted_entity(&tail[..end])
}

impl ConfirmedFacts {
    pub fn is_empty(&self) -> bool {
        self.active_app.is_none()
            && self.active_window.is_none()
            && self.confirmed_contact.is_none()
            && self.active_search_query.is_none()
            && self.selected_resource.is_none()
            && self.pending_goal.is_none()
    }

    pub fn absorb_from(&mut self, other: &ConfirmedFacts) {
        if let Some(ref v) = other.active_app {
            self.active_app = Some(v.clone());
        }
        if let Some(ref v) = other.active_window {
            self.active_window = Some(v.clone());
        }
        if let Some(ref v) = other.confirmed_contact {
            self.confirmed_contact = Some(v.clone());
        }
        if let Some(ref v) = other.active_search_query {
            self.active_search_query = Some(v.clone());
        }
        if let Some(ref v) = other.selected_resource {
            self.selected_resource = Some(v.clone());
        }
        if let Some(ref v) = other.pending_goal {
            self.pending_goal = Some(v.clone());
        }
        self.last_error = other.last_error.clone();
    }

    /// Updates durable facts deterministically from natural user instructions and clarifications.
    pub fn extract_from_transcript(&mut self, transcript: &str) {
        let trimmed = transcript.trim();
        if trimmed.is_empty() {
            return;
        }
        let lower = trimmed.to_ascii_lowercase();

        // 1. Messaging / Desktop App cues
        for (kw, canonical) in [
            ("whatsapp", "WhatsApp"),
            ("telegram", "Telegram"),
            ("slack", "Slack"),
            ("discord", "Discord"),
            ("microsoft teams", "Teams"),
            ("file explorer", "File Explorer"),
        ] {
            if lower.contains(kw) {
                self.active_app = Some(canonical.to_string());
                if kw == "file explorer" {
                    // Switching context cleanly to File Explorer clears stale chat recipient
                    self.confirmed_contact = None;
                    self.active_search_query = None;
                }
                break;
            }
        }

        // 2. Quoted explicit names/entities (e.g. `Yes the name is "Prakash".`)
        if let Some(q1) = trimmed.find('"') {
            if let Some(q2_rel) = trimmed[q1 + 1..].find('"') {
                if let Some(entity) = clean_extracted_entity(&trimmed[q1 + 1..q1 + 1 + q2_rel]) {
                    self.confirmed_contact = Some(entity.clone());
                    self.active_search_query = Some(entity);
                }
            }
        }

        // 3. Explicit contact/recipient phrases
        for cue in [
            "name of the contact is ",
            "contact name is ",
            "the contact is ",
            "contact is ",
            "yes the name is ",
            "the name is ",
            "recipient is ",
            "chat with ",
            "conversation with ",
            "message to ",
            "whatsapp to ",
        ] {
            if let Some(entity) = extract_after_cue(trimmed, cue) {
                self.confirmed_contact = Some(entity.clone());
                self.active_search_query = Some(entity);
                if self.active_app.is_none() {
                    self.active_app = Some("WhatsApp".to_string());
                }
                break;
            }
        }

        // 4. Folder / pinned section cues
        for folder in ["documents", "downloads", "desktop", "pictures", "videos", "music"] {
            if lower.contains(folder) {
                let mut cap = String::with_capacity(folder.len());
                let mut ch = folder.chars();
                if let Some(first) = ch.next() {
                    cap.push(first.to_ascii_uppercase());
                    cap.push_str(ch.as_str());
                }
                self.selected_resource = Some(cap);
                break;
            }
        }
    }

    pub fn record_tool_outcome(&mut self, tool_name: &str, args: &Value, raw_res: &str, succeeded: bool) {
        let parsed = serde_json::from_str::<Value>(raw_res).ok();
        match tool_name {
            "open_app" => {
                if let Some(app) = args.get("name").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    self.active_app = Some(app.trim().to_string());
                }
                if let Some(wt) = parsed.as_ref().and_then(|v| v.get("windowTitle")).and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    self.active_window = Some(wt.trim().to_string());
                }
            }
            "messaging_open_chat" | "messaging_compose" | "messaging_send" | "messaging_inspect" => {
                let app = args.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
                if !app.trim().is_empty() {
                    self.active_app = Some(app.trim().to_string());
                }
                if let Some(rec) = args.get("recipient").and_then(Value::as_str).and_then(clean_extracted_entity) {
                    self.confirmed_contact = Some(rec.clone());
                    self.active_search_query = Some(rec);
                }
                if let Some(sel) = parsed.as_ref().and_then(|v| v.get("selectedControl")).and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    self.selected_resource = Some(sel.trim().to_string());
                }
            }
            "desktop_type_text" => {
                if let Some(tw) = args.get("target_window").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    self.active_app = Some(tw.trim().to_string());
                }
                if let Some(txt) = args.get("text").and_then(Value::as_str).filter(|s| !s.trim().is_empty() && s.len() <= 64) {
                    self.active_search_query = Some(txt.trim().to_string());
                    if self.active_app.as_deref().is_some_and(|a| a.eq_ignore_ascii_case("WhatsApp"))
                        && self.confirmed_contact.is_none()
                    {
                        if let Some(c) = clean_extracted_entity(txt) {
                            self.confirmed_contact = Some(c);
                        }
                    }
                }
            }
            "explorer_open_pinned" | "open_folder" => {
                self.active_app = Some("File Explorer".to_string());
                if let Some(p) = parsed.as_ref().and_then(|v| v.get("path")).and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                    self.selected_resource = Some(p.trim().to_string());
                } else if let Some(t) = args.get("target").or_else(|| args.get("path")).and_then(Value::as_str) {
                    if let Some(c) = clean_extracted_entity(t) {
                        self.selected_resource = Some(c);
                    }
                }
            }
            _ => {}
        }

        if let Some(err) = parsed
            .as_ref()
            .and_then(|v| v.get("error"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            self.last_error = Some(compact_snippet(err, 140));
        } else if succeeded {
            self.last_error = None;
        }
    }

    pub fn prompt_line(&self) -> Option<String> {
        if self.is_empty() {
            return None;
        }
        let mut parts = Vec::new();
        if let Some(ref v) = self.active_app {
            parts.push(format!("active_app={v}"));
        }
        if let Some(ref v) = self.active_window {
            parts.push(format!("active_window={v}"));
        }
        if let Some(ref v) = self.confirmed_contact {
            parts.push(format!("confirmed_contact={v}"));
        }
        if let Some(ref v) = self.active_search_query {
            parts.push(format!("active_search_query={v}"));
        }
        if let Some(ref v) = self.selected_resource {
            parts.push(format!("selected_resource={v}"));
        }
        if let Some(ref v) = self.pending_goal {
            parts.push(format!("pending_goal={v}"));
        }
        if let Some(ref v) = self.last_error {
            parts.push(format!("prior_error={v}"));
        }
        Some(format!("ConfirmedSessionFacts: {}", parts.join(" | ")))
    }
}

/// Condensed working memory for long autonomous loops so critical task state never falls out of context.
#[derive(Debug, Clone, Default)]
pub struct TaskMemory {
    pub original_instruction: String,
    pub modified_files: Vec<String>,
    pub observations: Vec<String>,
    pub latest_screenshot_b64: Option<String>,
    pub generated_prompt: Option<String>,
    pub confirmed_facts: ConfirmedFacts,
}

impl TaskMemory {
    pub fn record_tool_outcome(&mut self, tool_name: &str, args: &Value, raw_res: &str, did_mutate: bool) {
        self.confirmed_facts
            .record_tool_outcome(tool_name, args, raw_res, did_mutate || !raw_res.contains("\"error\""));
        if did_mutate && (tool_name.starts_with("fs_") || tool_name == "git_commit") {
            if let Some(p) = args
                .get("path")
                .or_else(|| args.get("to_path"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let s = p.trim().to_string();
                if !self.modified_files.contains(&s) {
                    self.modified_files.push(s);
                }
            }
        }
        if tool_name == "desktop_type_text" {
            if let Some(text) = args.get("text").and_then(Value::as_str).filter(|s| s.len() >= 12) {
                self.generated_prompt = Some(text.to_string());
            }
        }
        if let Ok(val) = serde_json::from_str::<Value>(raw_res) {
            if let Some(b64) = val.get("imageBase64").and_then(Value::as_str) {
                if !b64.is_empty() {
                    self.latest_screenshot_b64 = Some(b64.to_string());
                }
            }
        }
        let obs = format!("{tool_name}: {}", compact_snippet(raw_res, 160));
        self.observations.push(obs);
        if self.observations.len() > 14 {
            let excess = self.observations.len() - 14;
            self.observations.drain(..excess);
        }
    }

    pub fn compact_context_note(&self, plan: &TaskPlan) -> String {
        let mut lines = vec![format!("OriginalGoal: {}", self.original_instruction)];
        if let Some(facts) = self.confirmed_facts.prompt_line() {
            lines.push(facts);
        }
        lines.push(plan.prompt_summary());
        if !self.modified_files.is_empty() {
            lines.push(format!("ModifiedFiles: {}", self.modified_files.join(", ")));
        }
        if !self.observations.is_empty() {
            let tail: Vec<&str> = self.observations.iter().rev().take(4).map(String::as_str).collect();
            lines.push(format!("RecentObservations: {}", tail.into_iter().rev().collect::<Vec<_>>().join(" | ")));
        }
        lines.join("\n")
    }
}

/// Strips large embedded base64 blobs from tool output before appending to textual LLM history.
pub fn strip_base64_for_history(raw: &str) -> String {
    if !raw.contains("imageBase64") {
        return raw.to_string();
    }
    if let Ok(mut v) = serde_json::from_str::<Value>(raw) {
        if v.get("imageBase64").is_some() {
            v["imageBase64"] = Value::String("[screenshot attached for visual inspection]".into());
            return v.to_string();
        }
    }
    raw.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Settings;
    use crate::voice::capabilities;

    #[test]
    fn splits_compound_youtube_command_into_ordered_steps() {
        let s = Settings::default();
        let prompt = "Open Brave browser, open YouTube, search for React tutorials, and play a video.";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);

        assert_eq!(plan.steps.len(), 4);
        assert!(plan.steps[0].title.to_ascii_lowercase().contains("brave"));
        assert!(plan.steps[1].title.to_ascii_lowercase().contains("youtube"));
        assert!(plan.steps[2].title.to_ascii_lowercase().contains("search"));
        assert!(plan.steps[3].title.to_ascii_lowercase().contains("play"));
        assert!(plan.has_unresolved_action_steps());

        // Opening Brave + YouTube should resolve steps 1 & 2 while keeping search & play pending!
        plan.mark_tool_progress(
            "browser__browser_open",
            &serde_json::json!({"url": "https://www.youtube.com"}),
            r#"{"ok":true,"url":"https://www.youtube.com/"}"#,
            true,
        );
        assert_eq!(plan.steps[0].status, PlanStepStatus::Completed);
        assert_eq!(plan.steps[1].status, PlanStepStatus::Completed);
        assert_eq!(plan.steps[2].status, PlanStepStatus::InProgress);
        assert!(plan.has_unresolved_action_steps());

        // Search submission advances step 3
        plan.mark_tool_progress(
            "browser__browser_act",
            &serde_json::json!({"action": "type", "text": "React tutorials", "submit": true}),
            r#"{"ok":true,"url":"https://www.youtube.com/results?search_query=React+tutorials"}"#,
            true,
        );
        assert_eq!(plan.steps[2].status, PlanStepStatus::Completed);
        assert_eq!(plan.steps[3].status, PlanStepStatus::InProgress);

        // Playing video finishes final step
        plan.mark_tool_progress(
            "browser__browser_act",
            &serde_json::json!({"action": "click", "index": 4}),
            r#"{"ok":true,"url":"https://www.youtube.com/watch?v=abc","videoPlaying":true}"#,
            true,
        );
        assert!(!plan.has_unresolved_action_steps());
    }

    #[test]
    fn ask_mode_never_marks_unresolved_mutating_steps() {
        let s = Settings::default();
        let intent = capabilities::classify_intent("Open Chrome and delete files", &s, true);
        let plan = build_initial_plan("Open Chrome and delete files", &intent, ExecutionMode::Ask);
        assert!(!plan.has_unresolved_action_steps());
        assert_eq!(plan.mode, ExecutionMode::Ask);
    }

    #[test]
    fn strip_base64_replaces_blob_without_losing_ocr_fields() {
        let raw = r#"{"captured":true,"ocrText":"Hello Coucou","imageBase64":"AAAAABBBBBCCCCC"}"#;
        let stripped = strip_base64_for_history(raw);
        assert!(stripped.contains("Hello Coucou"));
        assert!(!stripped.contains("AAAAABBBBBCCCCC"));
    }

    #[test]
    fn read_only_step_completes_on_verified_read_without_completing_save_step() {
        let s = Settings::default();
        let prompt = "Read the venue from booking.txt and save just its name in venue.txt";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);
        assert_eq!(plan.steps.len(), 2);

        plan.mark_tool_progress_with_status(
            "fs_read",
            &serde_json::json!({"path": "booking.txt"}),
            "File: booking.txt\n\nVenue: Orion Hall",
            VerificationStatus::Verified,
            false,
        );
        assert_eq!(plan.steps[0].status, PlanStepStatus::Completed);
        assert_eq!(plan.steps[1].status, PlanStepStatus::InProgress);
        assert!(plan.has_unresolved_action_steps());

        plan.mark_tool_progress_with_status(
            "fs_write",
            &serde_json::json!({"path": "venue.txt", "content": "Orion Hall"}),
            r#"{"written":true,"path":"venue.txt"}"#,
            VerificationStatus::Verified,
            true,
        );
        assert_eq!(plan.steps[1].status, PlanStepStatus::Completed);
        assert!(!plan.has_unresolved_action_steps());
    }
}

fn step_is_read_only_objective(step: &PlanStep) -> bool {
    if step.expected_postcondition.is_some() {
        return false;
    }
    let low = step.title.to_ascii_lowercase();
    let tokens: Vec<&str> = low
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let has_mutating_verb = tokens.iter().any(|w| {
        matches!(
            *w,
            "save"
                | "write"
                | "create"
                | "edit"
                | "patch"
                | "fix"
                | "delete"
                | "remove"
                | "move"
                | "copy"
                | "rename"
                | "send"
                | "message"
                | "reply"
                | "compose"
                | "open"
                | "launch"
                | "start"
                | "click"
                | "type"
                | "press"
                | "shortcut"
                | "run"
                | "execute"
                | "commit"
                | "play"
                | "scroll"
                | "close"
                | "minimize"
                | "maximize"
                | "mkdir"
        )
    });
    if has_mutating_verb {
        return false;
    }
    tokens.iter().any(|w| {
        matches!(
            *w,
            "read"
                | "check"
                | "inspect"
                | "find"
                | "list"
                | "search"
                | "tell"
                | "show"
                | "verify"
                | "summarize"
                | "explain"
                | "analyze"
                | "answer"
                | "what"
                | "which"
                | "where"
                | "who"
                | "look"
                | "get"
                | "report"
                | "confirm"
        )
    })
}
