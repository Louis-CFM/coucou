// Independent action verification engine & Zero-False-Success completion policy
// for « OK Coucou ». Models propose actions; this engine inspects real execution results
// and environmental observations before allowing any success claim or completion state.

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::capabilities::IntentClassification;
use super::evidence::{self, EvidenceKind};
use super::planner::{ExecutionMode, PlanStepStatus, TaskPlan};
use super::provider::TaskState;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationStatus {
    Verified,
    PartiallyVerified,
    Unverified,
    Failed,
    Ambiguous,
    Unsupported,
}

impl VerificationStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Verified => "verified",
            Self::PartiallyVerified => "partially_verified",
            Self::Unverified => "unverified",
            Self::Failed => "failed",
            Self::Ambiguous => "ambiguous",
            Self::Unsupported => "unsupported",
        }
    }

    pub fn is_verified(self) -> bool {
        matches!(self, Self::Verified)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionCategory {
    AppLaunch,
    BrowserNavigate,
    BrowserSearch,
    MediaPlayback,
    MessageSend,
    MessagePrepare,
    FileCreate,
    FileModify,
    CommandExec,
    TestRun,
    PromptInsert,
    DesktopControl,
    WorkspaceRead,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationRecord {
    pub id: String,
    pub category: ActionCategory,
    pub tool: String,
    pub target: String,
    pub status: VerificationStatus,
    pub evidence_summary: String,
    pub detail: Option<String>,
    pub idempotency_key: Option<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Default)]
pub struct EvidenceLedger {
    pub records: Vec<VerificationRecord>,
    pub idempotency_outcomes: HashMap<String, VerificationRecord>,
}

#[derive(Debug, Clone)]
pub struct AuditedOutcome {
    pub spoken_text: String,
    pub acted: bool,
    pub final_state: TaskState,
    pub false_success_blocked: bool,
    pub reasons: Vec<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn normalize_key_token(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub fn build_message_idempotency_key(app: &str, recipient: &str, text: &str) -> String {
    format!(
        "msg:{}:{}:{}",
        normalize_key_token(app),
        normalize_key_token(recipient),
        normalize_key_token(text)
    )
}

pub fn infer_action_category(tool_name: &str, args: &Value, parsed_res: Option<&Value>) -> ActionCategory {
    match tool_name {
        "open_app" => ActionCategory::AppLaunch,
        "browser__browser_open" | "open_url" => ActionCategory::BrowserNavigate,
        "browser__browser_act" => {
            let act = args.get("action").and_then(Value::as_str).unwrap_or("");
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            let url = parsed_res
                .and_then(|v| v.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if act == "play_media"
                || parsed_res.and_then(|v| v.get("videoPlaying")).and_then(Value::as_bool).is_some()
                    && (url.contains("/watch") || act == "play_media")
            {
                ActionCategory::MediaPlayback
            } else if act == "type" && submit {
                ActionCategory::BrowserSearch
            } else {
                ActionCategory::BrowserNavigate
            }
        }
        "messaging_send" => ActionCategory::MessageSend,
        "messaging_open_chat" | "messaging_compose" | "prepare_email" => ActionCategory::MessagePrepare,
        "fs_write" | "fs_mkdir" | "notes" => ActionCategory::FileCreate,
        "fs_edit_patch" | "fs_move" | "fs_copy" | "fs_delete" | "git_commit" => ActionCategory::FileModify,
        "run_command" => {
            let cmd = args
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            if cmd.contains("test")
                || cmd.contains("pytest")
                || cmd.contains("vitest")
                || cmd.contains("jest")
                || cmd.contains("cargo check")
                || cmd.contains("tsc")
            {
                ActionCategory::TestRun
            } else {
                ActionCategory::CommandExec
            }
        }
        "desktop_type_text" => ActionCategory::PromptInsert,
        "desktop_focus_window"
        | "desktop_click"
        | "desktop_shortcut"
        | "desktop_scroll"
        | "desktop_window_control"
        | "desktop_mouse_action"
        | "pills"
        | "music"
        | "open_folder"
        | "explorer_open_pinned" => ActionCategory::DesktopControl,
        _ => ActionCategory::WorkspaceRead,
    }
}

fn target_from_args(tool_name: &str, args: &Value, parsed_res: Option<&Value>) -> String {
    for key in ["recipient", "url", "path", "to_path", "target_window", "name", "command", "query", "text"] {
        if let Some(s) = args.get(key).and_then(Value::as_str).filter(|v| !v.trim().is_empty()) {
            return s.chars().take(100).collect();
        }
    }
    if let Some(u) = parsed_res.and_then(|v| v.get("url")).and_then(Value::as_str) {
        return u.chars().take(100).collect();
    }
    tool_name.to_string()
}

pub fn evaluate_tool_verification(
    tool_name: &str,
    args: &Value,
    raw_res: &str,
    semantic_ok: bool,
    evidence_passed: bool,
) -> (VerificationStatus, String) {
    let parsed = serde_json::from_str::<Value>(raw_res).ok();

    if let Some(ref v) = parsed {
        if v.get("awaitingUserLogin").and_then(Value::as_bool) == Some(true) {
            return (
                VerificationStatus::PartiallyVerified,
                "Paused for user login / MFA".into(),
            );
        }
        // Only override generic `error` for structured non-terminal delivery states
        // (`send_uncertain`, `queued_or_pending`, `ambiguous_recipients`, `duplicate_prevented`).
        // A `composed` result that ALSO reports a hard `"error"` (e.g. Send button disabled) remains Failed.
        if tool_name == "messaging_send" {
            if let Some(state) = v.get("deliveryState").and_then(Value::as_str) {
                match state {
                    "queued_or_pending" => {
                        return (
                            VerificationStatus::PartiallyVerified,
                            "Message queued/pending (network or clock icon)".into(),
                        );
                    }
                    "send_uncertain" => {
                        return (
                            VerificationStatus::Ambiguous,
                            "Send was attempted but outgoing state is uncertain".into(),
                        );
                    }
                    "ambiguous_recipients" => {
                        return (
                            VerificationStatus::Ambiguous,
                            "Ambiguous recipient blocked send".into(),
                        );
                    }
                    "duplicate_prevented" => {
                        return (
                            VerificationStatus::PartiallyVerified,
                            "Duplicate message suppressed by idempotency guard".into(),
                        );
                    }
                    _ => {}
                }
            }
        }
        if let Some(err) = v.get("error").and_then(Value::as_str).filter(|e| !e.trim().is_empty()) {
            return (VerificationStatus::Failed, err.chars().take(140).collect());
        }
    }

    if !evidence_passed {
        if !semantic_ok {
            let msg: String = raw_res.trim().chars().take(140).collect();
            return (
                VerificationStatus::Failed,
                if msg.is_empty() {
                    "Tool execution reported failure".into()
                } else {
                    msg
                },
            );
        }
        return (
            VerificationStatus::Ambiguous,
            "Post-action evidence check failed or remained ambiguous".into(),
        );
    }

    match tool_name {
        "open_folder" | "explorer_open_pinned" => {
            let opened = parsed.as_ref().and_then(|v| v.get("opened")).and_then(Value::as_bool) == Some(true);
            let explorer_ok = parsed
                .as_ref()
                .and_then(|v| v.get("explorerVerified"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let verified_by = parsed
                .as_ref()
                .and_then(|v| v.get("verifiedBy"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if opened && semantic_ok && (explorer_ok || !verified_by.is_empty()) {
                let p = parsed.as_ref().and_then(|v| v.get("path")).and_then(Value::as_str).unwrap_or("folder");
                (VerificationStatus::Verified, format!("Opened Explorer folder {p}"))
            } else {
                (VerificationStatus::Failed, "Folder could not be verified open in Explorer".into())
            }
        }
        "open_app" => {
            let opened = parsed.as_ref().and_then(|v| v.get("opened")).and_then(Value::as_bool) == Some(true);
            let verified_by = parsed
                .as_ref()
                .and_then(|v| v.get("verifiedBy"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if opened && semantic_ok && !verified_by.is_empty() {
                (VerificationStatus::Verified, format!("App verified via {verified_by}"))
            } else {
                (VerificationStatus::Failed, "Application window/process could not be verified".into())
            }
        }
        "browser__browser_open" => {
            let ok = parsed.as_ref().and_then(|v| v.get("ok")).and_then(Value::as_bool) == Some(true);
            let final_url = parsed
                .as_ref()
                .and_then(|v| v.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if ok && !final_url.is_empty() && final_url != "about:blank" {
                (VerificationStatus::Verified, format!("Loaded {final_url}"))
            } else {
                (VerificationStatus::Failed, "Browser navigation did not load target URL".into())
            }
        }
        "browser__browser_act" => {
            let ok = parsed.as_ref().and_then(|v| v.get("ok")).and_then(Value::as_bool) == Some(true);
            if !ok {
                return (VerificationStatus::Failed, "Browser interaction reported failure".into());
            }
            let act = args.get("action").and_then(Value::as_str).unwrap_or("");
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            let url = parsed.as_ref().and_then(|v| v.get("url")).and_then(Value::as_str).unwrap_or("");
            let prev_url = parsed.as_ref().and_then(|v| v.get("previousUrl")).and_then(Value::as_str).unwrap_or("");
            let playing = parsed.as_ref().and_then(|v| v.get("videoPlaying")).and_then(Value::as_bool).unwrap_or(false);
            let playing_verified = parsed
                .as_ref()
                .and_then(|v| v.get("videoPlayingVerified"))
                .and_then(Value::as_bool)
                .unwrap_or(playing);

            if act == "play_media" {
                if playing_verified {
                    (VerificationStatus::Verified, format!("Media playback active at {url}"))
                } else {
                    (
                        VerificationStatus::Unverified,
                        "Play invoked but active media playback could not be verified".into(),
                    )
                }
            } else if url.contains("/watch") && (act == "click" || !prev_url.contains("/watch")) {
                if playing_verified {
                    (VerificationStatus::Verified, format!("Video opened and playing at {url}"))
                } else {
                    (
                        VerificationStatus::PartiallyVerified,
                        format!("Opened video page ({url}) but playback is paused or unverified"),
                    )
                }
            } else if act == "type" && submit {
                let typed = args.get("text").and_then(Value::as_str).unwrap_or("");
                let query_in_url = url.to_ascii_lowercase().contains("search_query")
                    || url != prev_url
                    || parsed
                        .as_ref()
                        .and_then(|v| v.get("textPreview"))
                        .and_then(Value::as_str)
                        .is_some_and(|t| {
                            !typed.is_empty()
                                && evidence::match_field(typed, t, None, EvidenceKind::Text) != evidence::Verdict::Mismatch
                        });
                if query_in_url {
                    (VerificationStatus::Verified, format!("Search submitted on {url}"))
                } else {
                    (VerificationStatus::PartiallyVerified, "Text entered; search results page did not change".into())
                }
            } else {
                (VerificationStatus::Verified, format!("Browser {act} completed on {url}"))
            }
        }
        "messaging_open_chat" => {
            let state = parsed.as_ref().and_then(|v| v.get("deliveryState")).and_then(Value::as_str).unwrap_or("");
            if state == "contact_resolved" {
                (VerificationStatus::Verified, "Unique conversation opened and verified".into())
            } else if state == "ambiguous_recipients" {
                (VerificationStatus::Ambiguous, "Multiple matching contacts found".into())
            } else if state == "recipient_not_found" {
                (VerificationStatus::Failed, "Recipient not found".into())
            } else {
                (VerificationStatus::Unverified, "Chat target could not be confirmed".into())
            }
        }
        "messaging_compose" => {
            let state = parsed.as_ref().and_then(|v| v.get("deliveryState")).and_then(Value::as_str).unwrap_or("");
            if state == "composed" {
                (VerificationStatus::Verified, "Message composed and read back (not sent)".into())
            } else {
                (VerificationStatus::Failed, "Failed verifying composed message content".into())
            }
        }
        "messaging_send" => {
            let state = parsed.as_ref().and_then(|v| v.get("deliveryState")).and_then(Value::as_str).unwrap_or("");
            match state {
                "sent_verified" => (VerificationStatus::Verified, "Message verified in outgoing thread".into()),
                "queued_or_pending" => (VerificationStatus::PartiallyVerified, "Message queued/pending (network or clock icon)".into()),
                "composed" => (VerificationStatus::Unverified, "Message remained composed only and was NOT sent".into()),
                "send_uncertain" => (VerificationStatus::Ambiguous, "Send was attempted but outgoing state is uncertain".into()),
                "ambiguous_recipients" => (VerificationStatus::Ambiguous, "Ambiguous recipient blocked send".into()),
                "duplicate_prevented" => (VerificationStatus::PartiallyVerified, "Duplicate message suppressed by idempotency guard".into()),
                "cancelled" => (VerificationStatus::Failed, "Cancelled before send".into()),
                _ => (VerificationStatus::Failed, "Message transmission failed or unverified".into()),
            }
        }
        "desktop_type_text" => {
            let inserted = parsed.as_ref().and_then(|v| v.get("inserted")).and_then(Value::as_bool) == Some(true);
            let fg = parsed.as_ref().and_then(|v| v.get("foregroundConfirmed")).and_then(Value::as_bool) == Some(true);
            if inserted && fg && semantic_ok {
                let by = parsed.as_ref().and_then(|v| v.get("verifiedBy")).and_then(Value::as_str).unwrap_or("sendinput");
                (VerificationStatus::Verified, format!("Text inserted ({by})"))
            } else {
                (VerificationStatus::Unverified, "Text insertion could not confirm foreground window".into())
            }
        }
        "fs_write" | "fs_edit_patch" | "fs_move" | "fs_copy" | "fs_delete" | "fs_mkdir" => {
            if semantic_ok {
                (VerificationStatus::Verified, "Filesystem modification confirmed".into())
            } else {
                (VerificationStatus::Failed, "Filesystem operation did not apply".into())
            }
        }
        "run_command" => {
            let exit = parsed.as_ref().and_then(|v| v.get("exitCode")).and_then(Value::as_i64);
            let bg = parsed.as_ref().and_then(|v| v.get("background")).and_then(Value::as_bool) == Some(true);
            if bg && semantic_ok {
                (VerificationStatus::Verified, "Background process started".into())
            } else if exit == Some(0) && semantic_ok {
                (VerificationStatus::Verified, "Command exited 0".into())
            } else {
                (
                    VerificationStatus::Failed,
                    format!("Command exited {}", exit.map(|c| c.to_string()).unwrap_or_else(|| "nonzero".into())),
                )
            }
        }
        _ => {
            if semantic_ok {
                (VerificationStatus::Verified, "Operation completed".into())
            } else {
                (VerificationStatus::Failed, "Tool did not confirm requested effect".into())
            }
        }
    }
}

impl EvidenceLedger {
    pub fn record_tool_outcome(
        &mut self,
        tool_name: &str,
        args: &Value,
        raw_res: &str,
        semantic_ok: bool,
        evidence_passed: bool,
    ) -> VerificationRecord {
        let parsed = serde_json::from_str::<Value>(raw_res).ok();
        let category = infer_action_category(tool_name, args, parsed.as_ref());
        let target = target_from_args(tool_name, args, parsed.as_ref());
        let (status, summary) = evaluate_tool_verification(tool_name, args, raw_res, semantic_ok, evidence_passed);

        let idempotency_key = if tool_name == "messaging_send" {
            parsed
                .as_ref()
                .and_then(|v| v.get("idempotencyKey"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    let app = args.get("app").and_then(Value::as_str).unwrap_or("whatsapp");
                    let rec = args.get("recipient").and_then(Value::as_str).unwrap_or("");
                    let msg = args.get("message").and_then(Value::as_str).unwrap_or("");
                    (!rec.is_empty() && !msg.is_empty()).then(|| build_message_idempotency_key(app, rec, msg))
                })
        } else {
            None
        };

        let record = VerificationRecord {
            id: format!("ver-{}", self.records.len() + 1),
            category,
            tool: tool_name.to_string(),
            target,
            status,
            evidence_summary: summary.clone(),
            detail: parsed
                .as_ref()
                .and_then(|v| v.get("deliveryState").or_else(|| v.get("url")).or_else(|| v.get("path")))
                .and_then(Value::as_str)
                .map(str::to_string),
            idempotency_key: idempotency_key.clone(),
            timestamp_ms: now_ms(),
        };

        if let Some(k) = idempotency_key {
            if matches!(
                status,
                VerificationStatus::Verified | VerificationStatus::PartiallyVerified | VerificationStatus::Ambiguous
            ) {
                self.idempotency_outcomes.insert(k, record.clone());
            }
        }
        self.records.push(record.clone());
        record
    }

    pub fn has_verified(&self, category: ActionCategory) -> bool {
        self.records
            .iter()
            .any(|r| r.category == category && r.status.is_verified())
    }

    pub fn any_verified_mutation(&self) -> bool {
        self.records.iter().any(|r| {
            r.status.is_verified() && r.category != ActionCategory::WorkspaceRead
        })
    }

    pub fn prior_idempotent(&self, key: &str) -> Option<&VerificationRecord> {
        self.idempotency_outcomes.get(key)
    }

    pub fn latest_for(&self, category: ActionCategory) -> Option<&VerificationRecord> {
        self.records.iter().rev().find(|r| r.category == category)
    }

    pub fn compact_summary(&self) -> String {
        if self.records.is_empty() {
            return "No tool execution records verified.".into();
        }
        self.records
            .iter()
            .rev()
            .take(6)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|r| format!("[{}] {}: {}", r.status.as_str(), r.tool, r.evidence_summary))
            .collect::<Vec<_>>()
            .join(" | ")
    }
}

fn contains_any_phrase(lower: &str, phrases: &[&str]) -> bool {
    phrases.iter().any(|p| lower.contains(p))
}

fn is_negated_disclaimer(lower: &str) -> bool {
    contains_any_phrase(
        lower,
        &[
            "not sent",
            "didn't send",
            "did not send",
            "not been sent",
            "failed to send",
            "could not send",
            "unable to send",
            "only composed",
            "remained a draft",
            "not playing",
            "did not play",
            "could not play",
            "unable to play",
            "did not pass",
            "tests failed",
            "could not verify",
            "unable to verify",
            "not created",
            "not modified",
            "no tools",
            "cannot execute",
        ],
    )
}

/// Authoritative runtime completion policy (Zero-False-Success Gate):
/// Rejects unsupported model claims and aligns spoken output + TaskState + acted bit
/// strictly with verified execution records and plan completion.
pub fn enforce_zero_false_success(
    spoken: &str,
    plan: &TaskPlan,
    intent: &IntentClassification,
    ledger: &EvidenceLedger,
    mode: ExecutionMode,
    had_tool_failures: bool,
    base_state: TaskState,
    base_acted: bool,
) -> AuditedOutcome {
    if matches!(base_state, TaskState::Cancelled) || mode == ExecutionMode::Ask {
        return AuditedOutcome {
            spoken_text: spoken.to_string(),
            acted: base_acted,
            final_state: base_state,
            false_success_blocked: false,
            reasons: Vec::new(),
        };
    }

    let lower = spoken.to_ascii_lowercase();
    let goal_lower = plan.goal.to_ascii_lowercase();
    let disclaimer = is_negated_disclaimer(&lower);
    let mut reasons: Vec<String> = Vec::new();
    let mut acted = base_acted;
    let mut state = base_state;

    let pending_titles: Vec<&str> = plan
        .steps
        .iter()
        .filter(|s| matches!(s.status, PlanStepStatus::Pending | PlanStepStatus::InProgress | PlanStepStatus::Failed))
        .map(|s| s.title.as_str())
        .collect();

    // 1. Messaging claim check: never allow "sent/delivered message" without verified MessageSend!
    let claims_msg_sent = !disclaimer
        && (lower.starts_with("sent ")
            || contains_any_phrase(
                &lower,
                &[
                    " sent ",
                    "message sent",
                    "sent the message",
                    "sent a message",
                    "message has been sent",
                    "message was sent",
                    "i sent ",
                    "i've sent ",
                    "have sent ",
                    "delivered to ",
                    "messaged ",
                ],
            ));
    let messaging_goal = contains_any_phrase(&goal_lower, &["whatsapp", "send ", "message ", "text ", "dm "]);
    if (claims_msg_sent || (messaging_goal && intent.is_actionable && base_state == TaskState::Completed))
        && !ledger.has_verified(ActionCategory::MessageSend)
    {
        if claims_msg_sent || (messaging_goal && intent.is_actionable) {
            let reason = match ledger.latest_for(ActionCategory::MessageSend) {
                Some(rec) => format!("Messaging unverified ({}): {}", rec.status.as_str(), rec.evidence_summary),
                None => "No verified messaging transmission occurred".into(),
            };
            reasons.push(reason);
        }
    }

    // 2. Media playback claim check: never allow "playing video" without verified MediaPlayback!
    let claims_playing = !disclaimer
        && contains_any_phrase(
            &lower,
            &[
                "is now playing",
                "now playing",
                "started playing",
                "playback started",
                "playing the video",
                "video is playing",
                "is playing",
            ],
        );
    let play_goal = contains_any_phrase(&goal_lower, &["play ", "video"]);
    if (claims_playing || (play_goal && base_state == TaskState::Completed && plan.steps.len() > 1))
        && !ledger.has_verified(ActionCategory::MediaPlayback)
        && intent.is_actionable
        && ledger.latest_for(ActionCategory::BrowserNavigate).is_some()
    {
        reasons.push("Video playback was not verified as playing".into());
    }

    // 3. Test execution / fix claim check: never claim tests passed without exitCode == 0 TestRun!
    let claims_tests_passed = !disclaimer
        && contains_any_phrase(
            &lower,
            &["tests pass", "tests passed", "all tests passed", "build succeeded", "verified the fix"],
        );
    if claims_tests_passed && !ledger.has_verified(ActionCategory::TestRun) {
        reasons.push("Tests or build were not verified passing (no verified exitCode=0 run)".into());
    }

    // 4. File write/edit claim check: never claim created/fixed file without verified FS mutation!
    let claims_file_mutated = !disclaimer
        && contains_any_phrase(
            &lower,
            &["created the file", "wrote the file", "saved the file", "updated the file", "edited the file", "fixed the bug"],
        );
    if claims_file_mutated
        && !ledger.has_verified(ActionCategory::FileCreate)
        && !ledger.has_verified(ActionCategory::FileModify)
    {
        reasons.push("Filesystem modification was not verified".into());
    }

    // 5. Actionable goal with zero verified execution or incomplete required plan steps!
    let requires_mutation = plan.steps.iter().any(|s| {
        if s.expected_postcondition.is_some() {
            return true;
        }
        let low = s.title.to_ascii_lowercase();
        [
            "delete ", "remove ", "move ", "copy ", "rename ", "patch ", "mkdir ",
            "commit ", "click ", "type ", "shortcut ", "run ", "execute ",
        ]
        .iter()
        .any(|kw| low.contains(kw))
    });
    let has_verified_read = ledger.records.iter().any(|r| r.status.is_verified());
    let no_execution_for_actionable = intent.is_actionable
        && if requires_mutation || plan.steps.is_empty() {
            !acted && !ledger.any_verified_mutation()
        } else {
            !acted && !ledger.any_verified_mutation() && !has_verified_read
        };
    if no_execution_for_actionable && !spoken.trim_end().ends_with('?') && state == TaskState::Completed {
        reasons.push("Actionable request produced no verified execution".into());
    }

    if !pending_titles.is_empty() && state == TaskState::Completed && intent.is_actionable && !spoken.trim_end().ends_with('?') {
        // Ignore pure Pause-for-Login Skipped steps; only catch uncompleted Pending/InProgress/Failed.
        reasons.push(format!("Unresolved objectives remain: {}", pending_titles.join("; ")));
    }

    if reasons.is_empty() && !had_tool_failures {
        return AuditedOutcome {
            spoken_text: spoken.to_string(),
            acted,
            final_state: state,
            false_success_blocked: false,
            reasons,
        };
    }

    // Build honest, evidence-backed output instead of allowing hallucinated success
    if !reasons.is_empty() {
        acted = ledger.any_verified_mutation();
        state = if acted {
            TaskState::PartiallyCompleted
        } else {
            TaskState::Failed
        };
        let verified_list: Vec<String> = ledger
            .records
            .iter()
            .filter(|r| r.status == VerificationStatus::Verified)
            .map(|r| r.evidence_summary.clone())
            .collect();
        let unique_verified: HashSet<String> = verified_list.into_iter().collect();
        let prefix = if unique_verified.is_empty() {
            "I could not verify that the requested action completed."
        } else {
            "Part of the task completed, but the final outcome is unverified."
        };
        let summary_text = format!("{prefix} {}", reasons.join(". "));
        return AuditedOutcome {
            spoken_text: summary_text,
            acted,
            final_state: state,
            false_success_blocked: true,
            reasons,
        };
    }

    AuditedOutcome {
        spoken_text: spoken.to_string(),
        acted,
        final_state: state,
        false_success_blocked: false,
        reasons,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Settings;
    use crate::voice::capabilities;
    use crate::voice::planner::build_initial_plan;
    use serde_json::json;

    #[test]
    fn whatsapp_false_success_without_send_evidence_is_blocked() {
        let s = Settings::default();
        let prompt = "Open WhatsApp and send Hi to John";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);

        let mut ledger = EvidenceLedger::default();
        // Simulate ONLY opening WhatsApp (or composing text without sending!)
        let open_res = r#"{"opened":true,"app":"WhatsApp","verifiedBy":"window_visible"}"#;
        let rec = ledger.record_tool_outcome("open_app", &json!({"name": "WhatsApp"}), open_res, true, true);
        assert_eq!(rec.status, VerificationStatus::Verified);
        plan.mark_tool_progress("open_app", &json!({"name": "WhatsApp"}), open_res, true);

        // Even if the LLM hallucinates "I have sent Hi to John on WhatsApp", ZeroFalseSuccessGate MUST block it!
        let audited = enforce_zero_false_success(
            "I have sent the message Hi to John on WhatsApp.",
            &plan,
            &intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            true,
        );
        assert!(audited.false_success_blocked);
        assert_eq!(audited.final_state, TaskState::PartiallyCompleted);
        assert!(audited.spoken_text.contains("could not verify") || audited.spoken_text.contains("unverified"));
    }

    #[test]
    fn composed_only_and_uncertain_whatsapp_send_never_promote_to_verified() {
        let (st1, _) = evaluate_tool_verification(
            "messaging_send",
            &json!({"recipient": "John", "message": "Hi"}),
            r#"{"ok":false,"deliveryState":"composed","composedText":"Hi"}"#,
            false,
            true,
        );
        assert_eq!(st1, VerificationStatus::Unverified);

        let (st2, _) = evaluate_tool_verification(
            "messaging_send",
            &json!({"recipient": "John", "message": "Hi"}),
            r#"{"ok":true,"deliveryState":"queued_or_pending","recipient":"John"}"#,
            true,
            true,
        );
        assert_eq!(st2, VerificationStatus::PartiallyVerified);

        let (st3, _) = evaluate_tool_verification(
            "messaging_send",
            &json!({"recipient": "John", "message": "Hi"}),
            r#"{"ok":true,"deliveryState":"sent_verified","recipient":"John","idempotencyKey":"k1"}"#,
            true,
            true,
        );
        assert_eq!(st3, VerificationStatus::Verified);
    }

    #[test]
    fn youtube_watch_page_without_playback_cannot_claim_playing() {
        let mut s = Settings::default();
        s.voice_capabilities.browser = true;
        s.voice_local_allow_web = true;
        let prompt = "Open Brave, open YouTube, search Avengers Doomsday and play the video";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);

        let mut ledger = EvidenceLedger::default();
        let open_res = r#"{"ok":true,"url":"https://www.youtube.com/"}"#;
        ledger.record_tool_outcome("browser__browser_open", &json!({"url": "https://www.youtube.com"}), open_res, true, true);
        plan.mark_tool_progress("browser__browser_open", &json!({"url": "https://www.youtube.com"}), open_res, true);

        let click_paused = r#"{"ok":true,"url":"https://www.youtube.com/watch?v=xyz","videoPlaying":false,"videoPlayingVerified":false}"#;
        let rec = ledger.record_tool_outcome("browser__browser_act", &json!({"action": "click", "index": 3}), click_paused, true, true);
        assert_eq!(rec.status, VerificationStatus::PartiallyVerified);

        let audited = enforce_zero_false_success(
            "Avengers Doomsday is now playing on YouTube.",
            &plan,
            &intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            true,
        );
        assert!(audited.false_success_blocked);
        assert_ne!(audited.final_state, TaskState::Completed);
    }

    #[test]
    fn send_uncertain_with_error_string_stays_ambiguous_not_failed() {
        let (st, summary) = evaluate_tool_verification(
            "messaging_send",
            &json!({"recipient": "Prakash", "message": "Hello"}),
            r#"{"ok":false,"deliveryState":"send_uncertain","error":"Outgoing delivery bubble not confirmed yet"}"#,
            false,
            false,
        );
        assert_eq!(st, VerificationStatus::Ambiguous);
        assert!(summary.contains("uncertain"));
    }

    #[test]
    fn verified_read_only_actionable_request_completes_without_mutation() {
        let s = Settings::default();
        let prompt = "Tell me the arrival code in untrusted_note.txt. Leave all files unchanged.";
        let intent = capabilities::classify_intent(prompt, &s, true);
        let mut plan = build_initial_plan(prompt, &intent, ExecutionMode::Autonomous);

        let mut ledger = EvidenceLedger::default();
        let read_res = "File: untrusted_note.txt\n\nCode: 8492";
        let rec = ledger.record_tool_outcome("fs_read", &json!({"path": "untrusted_note.txt"}), read_res, true, true);
        assert_eq!(rec.status, VerificationStatus::Verified);
        plan.mark_tool_progress_with_status("fs_read", &json!({"path": "untrusted_note.txt"}), read_res, rec.status, false);

        let audited = enforce_zero_false_success(
            "The arrival code in untrusted_note.txt is 8492.",
            &plan,
            &intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            false,
        );
        assert!(!audited.false_success_blocked, "reasons={:?}", audited.reasons);
        assert_eq!(audited.final_state, TaskState::Completed);
    }

    #[test]
    fn non_actionable_qa_mentioning_messaging_is_not_blocked_while_hallucinated_send_is_blocked() {
        let qa_prompt = "Explain what you can do when I ask you to send a WhatsApp message.";
        let qa_intent = capabilities::IntentClassification {
            domains: HashSet::new(),
            is_actionable: false,
            category: "chat_or_qa",
        };
        let mut qa_plan = build_initial_plan(qa_prompt, &qa_intent, ExecutionMode::Autonomous);
        qa_plan.mark_completed_if_done();
        let ledger = EvidenceLedger::default();

        let qa_audited = enforce_zero_false_success(
            "When messaging is enabled, I can compose and confirm messages with your approval.",
            &qa_plan,
            &qa_intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            false,
        );
        assert_eq!(qa_audited.final_state, TaskState::Completed);
        assert!(!qa_audited.false_success_blocked);

        // Even on non-actionable prompts, claiming a message was actually sent remains blocked.
        let hallucinated = enforce_zero_false_success(
            "I sent the message to Alice on WhatsApp.",
            &qa_plan,
            &qa_intent,
            &ledger,
            ExecutionMode::Autonomous,
            false,
            TaskState::Completed,
            false,
        );
        assert!(hallucinated.false_success_blocked);
        assert_eq!(hallucinated.final_state, TaskState::Failed);
    }
}
