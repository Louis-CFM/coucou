// Verifiable Messaging & WhatsApp Automation Engine for « OK Coucou ».
// Enforces explicit recipient resolution, disambiguation, compose readback,
// idempotency / duplicate-send protection, and outgoing verification so Coucou
// NEVER reports a message as sent merely because an app opened or keys were typed.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::desktop_native;
use super::evidence::{self, EvidenceKind};
use super::verification::build_message_idempotency_key;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageDeliveryState {
    NotStarted,
    ContactResolved,
    AmbiguousRecipients,
    RecipientNotFound,
    Composed,
    SendAttempted,
    QueuedOrPending,
    SentVerified,
    SendUncertain,
    Cancelled,
    DuplicatePrevented,
    Failed,
}

impl MessageDeliveryState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotStarted => "not_started",
            Self::ContactResolved => "contact_resolved",
            Self::AmbiguousRecipients => "ambiguous_recipients",
            Self::RecipientNotFound => "recipient_not_found",
            Self::Composed => "composed",
            Self::SendAttempted => "send_attempted",
            Self::QueuedOrPending => "queued_or_pending",
            Self::SentVerified => "sent_verified",
            Self::SendUncertain => "send_uncertain",
            Self::Cancelled => "cancelled",
            Self::DuplicatePrevented => "duplicate_prevented",
            Self::Failed => "failed",
        }
    }
}

pub trait MessagingBackend: Send + Sync {
    fn inspect(&self, app: &str, query: Option<&str>) -> Value;
    fn open_chat(&self, app: &str, recipient: &str) -> Value;
    fn compose(&self, app: &str, recipient: &str, message: &str) -> Value;
    fn send(&self, app: &str, recipient: &str, message: &str, idempotency_key: &str) -> Value;
    fn verify_outgoing(&self, app: &str, recipient: &str, message: &str) -> Value;
}

/// Global session-scoped idempotency registry preventing duplicate message sends across
/// retries, reconnects, or ambiguous tool restarts.
static SENT_IDEMPOTENCY_GUARD: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn idempotency_guard() -> &'static Mutex<HashSet<String>> {
    SENT_IDEMPOTENCY_GUARD.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn check_and_reserve_send_key(key: &str) -> bool {
    let mut guard = idempotency_guard().lock().unwrap();
    if guard.contains(key) {
        return false;
    }
    guard.insert(key.to_string());
    true
}

#[cfg(test)]
pub fn release_send_key_for_test(key: &str) {
    idempotency_guard().lock().unwrap().remove(key);
}

#[cfg(test)]
#[derive(Debug, Clone)]
pub struct MockOutgoingMessage {
    pub recipient: String,
    pub text: String,
    pub status: MessageDeliveryState,
}

#[cfg(test)]
#[derive(Debug, Clone)]
pub struct MockMessagingConfig {
    pub contacts: Vec<String>,
    pub active_chat: Option<String>,
    pub composer_text: String,
    pub outgoing: Vec<MockOutgoingMessage>,
    pub disconnected: bool,
    pub send_button_available: bool,
    pub leave_composed_unsent: bool,
    pub pending_only: bool,
    pub uncertain_send: bool,
    pub cancelled_before_send: bool,
    pub sent_keys: HashSet<String>,
}

#[cfg(test)]
impl Default for MockMessagingConfig {
    fn default() -> Self {
        Self {
            contacts: vec![
                "Alice".into(),
                "John Doe".into(),
                "John Smith".into(),
                "QA Test Contact".into(),
            ],
            active_chat: None,
            composer_text: String::new(),
            outgoing: Vec::new(),
            disconnected: false,
            send_button_available: true,
            leave_composed_unsent: false,
            pending_only: false,
            uncertain_send: false,
            cancelled_before_send: false,
            sent_keys: HashSet::new(),
        }
    }
}

/// Deterministic isolated messaging fixture reproducing all 10 WhatsApp test scenarios safely.
#[cfg(test)]
pub struct MockMessagingBackend {
    pub state: Mutex<MockMessagingConfig>,
}

#[cfg(test)]
impl MockMessagingBackend {
    pub fn new(cfg: MockMessagingConfig) -> Self {
        Self {
            state: Mutex::new(cfg),
        }
    }

    fn match_contacts(contacts: &[String], query: &str) -> Vec<String> {
        let q = query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return contacts.to_vec();
        }
        let exact: Vec<String> = contacts
            .iter()
            .filter(|c| c.to_ascii_lowercase() == q)
            .cloned()
            .collect();
        if exact.len() == 1 {
            return exact;
        }
        contacts
            .iter()
            .filter(|c| c.to_ascii_lowercase().contains(&q))
            .cloned()
            .collect()
    }
}

#[cfg(test)]
impl MessagingBackend for MockMessagingBackend {
    fn inspect(&self, app: &str, query: Option<&str>) -> Value {
        let st = self.state.lock().unwrap();
        let matches = query
            .map(|q| Self::match_contacts(&st.contacts, q))
            .unwrap_or_else(|| st.contacts.clone());
        json!({
            "ok": true,
            "app": app,
            "transport": "mock_isolated_fixture",
            "activeChat": st.active_chat,
            "composerText": st.composer_text,
            "sendButtonAvailable": st.send_button_available,
            "networkConnected": !st.disconnected,
            "matches": matches,
            "outgoingCount": st.outgoing.len(),
        })
    }

    fn open_chat(&self, app: &str, recipient: &str) -> Value {
        let mut st = self.state.lock().unwrap();
        let matches = Self::match_contacts(&st.contacts, recipient);
        if matches.is_empty() {
            return json!({
                "ok": false,
                "app": app,
                "recipient": recipient,
                "deliveryState": MessageDeliveryState::RecipientNotFound.as_str(),
                "error": format!("No contact matching '{recipient}' was found on {app}.")
            });
        }
        if matches.len() > 1 {
            return json!({
                "ok": false,
                "app": app,
                "recipient": recipient,
                "deliveryState": MessageDeliveryState::AmbiguousRecipients.as_str(),
                "matches": matches,
                "error": format!("Multiple contacts matched '{recipient}'. Clarify which recipient to open.")
            });
        }
        let resolved = matches[0].clone();
        st.active_chat = Some(resolved.clone());
        json!({
            "ok": true,
            "app": app,
            "recipient": resolved,
            "activeChat": st.active_chat,
            "deliveryState": MessageDeliveryState::ContactResolved.as_str(),
            "verifiedBy": "conversation_header_match"
        })
    }

    fn compose(&self, app: &str, recipient: &str, message: &str) -> Value {
        let mut st = self.state.lock().unwrap();
        if let Some(active) = st.active_chat.clone() {
            if evidence::match_field(recipient, &active, None, EvidenceKind::Name) != evidence::Verdict::Match
                && !active.to_ascii_lowercase().contains(&recipient.to_ascii_lowercase())
            {
                return json!({
                    "ok": false,
                    "app": app,
                    "deliveryState": MessageDeliveryState::Failed.as_str(),
                    "error": format!("Active chat '{active}' does not match intended recipient '{recipient}'.")
                });
            }
        } else {
            let matches = Self::match_contacts(&st.contacts, recipient);
            if matches.len() != 1 {
                let dstate = if matches.is_empty() {
                    MessageDeliveryState::RecipientNotFound
                } else {
                    MessageDeliveryState::AmbiguousRecipients
                };
                return json!({
                    "ok": false,
                    "app": app,
                    "matches": matches,
                    "deliveryState": dstate.as_str(),
                    "error": "Cannot compose before opening a unique conversation."
                });
            }
            st.active_chat = Some(matches[0].clone());
        }
        st.composer_text = message.to_string();
        json!({
            "ok": true,
            "app": app,
            "recipient": st.active_chat,
            "composedText": st.composer_text,
            "deliveryState": MessageDeliveryState::Composed.as_str(),
            "verifiedBy": "composer_readback",
            "note": "Message composed in chat box; NOT sent yet."
        })
    }

    fn send(&self, app: &str, recipient: &str, message: &str, idempotency_key: &str) -> Value {
        let mut st = self.state.lock().unwrap();
        if st.cancelled_before_send {
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "deliveryState": MessageDeliveryState::Cancelled.as_str(),
                "error": "Message send cancelled by user before dispatch."
            });
        }
        if st.sent_keys.contains(idempotency_key) {
            return json!({
                "ok": true,
                "sent": false,
                "app": app,
                "recipient": recipient,
                "idempotencyKey": idempotency_key,
                "deliveryState": MessageDeliveryState::DuplicatePrevented.as_str(),
                "note": "Duplicate send prevented: this exact message was already dispatched or attempted."
            });
        }

        // Resolve exact recipient match first
        let matches = Self::match_contacts(&st.contacts, recipient);
        if matches.is_empty() {
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "deliveryState": MessageDeliveryState::RecipientNotFound.as_str(),
                "error": format!("Recipient '{recipient}' not found.")
            });
        }
        if matches.len() > 1 {
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "matches": matches,
                "deliveryState": MessageDeliveryState::AmbiguousRecipients.as_str(),
                "error": format!("Multiple matching contacts for '{recipient}'; refusing to guess.")
            });
        }
        let resolved = matches[0].clone();
        st.active_chat = Some(resolved.clone());
        st.composer_text = message.to_string();

        if !st.send_button_available {
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "recipient": resolved,
                "composedText": st.composer_text,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": "Send button is disabled or unavailable; message remains composed only."
            });
        }

        if st.leave_composed_unsent {
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "recipient": resolved,
                "composedText": st.composer_text,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": "Message remained composed in the input field and was not transmitted."
            });
        }

        st.sent_keys.insert(idempotency_key.to_string());

        if st.disconnected || st.pending_only {
            st.composer_text.clear();
            st.outgoing.push(MockOutgoingMessage {
                recipient: resolved.clone(),
                text: message.to_string(),
                status: MessageDeliveryState::QueuedOrPending,
            });
            return json!({
                "ok": true,
                "sent": false,
                "app": app,
                "recipient": resolved,
                "idempotencyKey": idempotency_key,
                "deliveryState": MessageDeliveryState::QueuedOrPending.as_str(),
                "error": if st.disconnected { "Network disconnected: message queued/pending locally." } else { "Message queued/pending; transmission checkmark not confirmed yet." }
            });
        }

        if st.uncertain_send {
            st.composer_text.clear();
            return json!({
                "ok": false,
                "sent": false,
                "app": app,
                "recipient": resolved,
                "idempotencyKey": idempotency_key,
                "deliveryState": MessageDeliveryState::SendUncertain.as_str(),
                "error": "Send click occurred and composer cleared, but outgoing bubble could not be verified. Not retrying to prevent duplicates."
            });
        }

        st.composer_text.clear();
        st.outgoing.push(MockOutgoingMessage {
            recipient: resolved.clone(),
            text: message.to_string(),
            status: MessageDeliveryState::SentVerified,
        });
        json!({
            "ok": true,
            "sent": true,
            "app": app,
            "recipient": resolved,
            "message": message,
            "idempotencyKey": idempotency_key,
            "deliveryState": MessageDeliveryState::SentVerified.as_str(),
            "verifiedBy": "outgoing_thread_readback",
            "expected": resolved,
            "observed": format!("{}: {}", resolved, message),
            "kind": "name"
        })
    }

    fn verify_outgoing(&self, app: &str, recipient: &str, message: &str) -> Value {
        let st = self.state.lock().unwrap();
        let found = st.outgoing.iter().rev().find(|m| {
            m.recipient.eq_ignore_ascii_case(recipient) || m.recipient.to_ascii_lowercase().contains(&recipient.to_ascii_lowercase())
        });
        match found {
            Some(m) if m.text == message => json!({
                "ok": m.status == MessageDeliveryState::SentVerified,
                "app": app,
                "recipient": m.recipient,
                "message": m.text,
                "deliveryState": m.status.as_str(),
            }),
            _ => json!({
                "ok": false,
                "app": app,
                "recipient": recipient,
                "composerStillHasText": st.composer_text == message,
                "deliveryState": if st.composer_text == message {
                    MessageDeliveryState::Composed.as_str()
                } else {
                    MessageDeliveryState::NotStarted.as_str()
                }
            }),
        }
    }
}

/// Real Windows desktop WhatsApp UIA + OCR verification backend (also works generically for focused desktop chats).
pub struct DesktopWhatsAppBackend;

impl DesktopWhatsAppBackend {
    fn find_control_matching<'a>(
        controls: &'a [desktop_native::DesktopControlInfo],
        keywords: &[&str],
        ctrl_types: &[&str],
    ) -> Option<&'a desktop_native::DesktopControlInfo> {
        controls.iter().find(|c| {
            let name_l = c.name.to_ascii_lowercase();
            let auto_l = c.automation_id.to_ascii_lowercase();
            let type_ok = ctrl_types.is_empty() || ctrl_types.iter().any(|t| c.control_type.eq_ignore_ascii_case(t));
            type_ok && keywords.iter().any(|k| name_l.contains(k) || auto_l.contains(k))
        })
    }

    fn ocr_text_for(app: &str) -> String {
        desktop_native::capture_screen(app, false, true)
            .ok()
            .and_then(|v| v.get("ocrText").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default()
    }

    fn extract_contact_lead_title(name: &str) -> String {
        let first_line = name.lines().next().unwrap_or(name).trim();
        let lead = first_line
            .split(|c: char| matches!(c, ',' | '·' | '|' | '•'))
            .next()
            .unwrap_or(first_line)
            .trim();
        lead.to_string()
    }

    fn verify_active_chat_header(app: &str, recipient: &str, matched_label: &str) -> (bool, String, &'static str) {
        let rec_lower = recipient.trim().to_ascii_lowercase();
        // Check UIA controls first (faster & more reliable than full-window OCR on WinUI3/WebView2)
        if let Ok((_, post_controls)) = desktop_native::inspect_controls(Some(app)) {
            let composer_exists = Self::find_control_matching(
                &post_controls,
                &["type a message", "message", "composer", "reply", "input"],
                &["Edit", "Document"],
            )
            .is_some();
            if let Some(header_ctrl) = post_controls.iter().find(|c| {
                !c.name.is_empty()
                    && !matches!(c.control_type.as_str(), "Edit" | "Document" | "ListItem")
                    && c.name.to_ascii_lowercase().contains(&rec_lower)
            }) {
                let obs = Self::extract_contact_lead_title(&header_ctrl.name);
                return (
                    true,
                    if obs.is_empty() { recipient.trim().to_string() } else { obs },
                    if composer_exists { "uia_header_and_composer" } else { "uia_header" },
                );
            }
            if composer_exists && Self::extract_contact_lead_title(matched_label).to_ascii_lowercase().contains(&rec_lower) {
                let ocr = Self::ocr_text_for(app);
                if ocr.to_ascii_lowercase().contains(&rec_lower) {
                    return (
                        true,
                        Self::extract_contact_lead_title(matched_label),
                        "uia_composer_and_ocr_header",
                    );
                }
            }
        }
        let ocr = Self::ocr_text_for(app);
        let header_ok = evidence::match_field(recipient, &ocr, None, EvidenceKind::Name) != evidence::Verdict::Mismatch
            || ocr.to_ascii_lowercase().contains(&rec_lower);
        let obs = if matched_label.trim().is_empty() {
            recipient.trim().to_string()
        } else {
            Self::extract_contact_lead_title(matched_label)
        };
        (header_ok, obs, "ocr_header")
    }

    fn pick_unambiguous_row<'a>(
        list_matches: &[&'a desktop_native::DesktopControlInfo],
        recipient: &str,
    ) -> Result<&'a desktop_native::DesktopControlInfo, Vec<String>> {
        let rec_trimmed = recipient.trim();
        let rec_lower = rec_trimmed.to_ascii_lowercase();

        let exact_title: Vec<&desktop_native::DesktopControlInfo> = list_matches
            .iter()
            .copied()
            .filter(|c| Self::extract_contact_lead_title(&c.name).eq_ignore_ascii_case(rec_trimmed))
            .collect();
        if exact_title.len() == 1 {
            return Ok(exact_title[0]);
        }
        if !exact_title.is_empty() {
            // Multiple UIA rows with exact same lead contact title (e.g. "Chats" + "Contacts" sections in WhatsApp)
            let unique_titles: HashSet<String> = exact_title
                .iter()
                .map(|c| Self::extract_contact_lead_title(&c.name).to_ascii_lowercase())
                .collect();
            if unique_titles.len() == 1 {
                return Ok(exact_title[0]);
            }
        }

        // Prefix match on contact lead title (ignores message snippets mentioning contact later in body)
        let lead_matches: Vec<&desktop_native::DesktopControlInfo> = list_matches
            .iter()
            .copied()
            .filter(|c| {
                let lead = Self::extract_contact_lead_title(&c.name).to_ascii_lowercase();
                lead == rec_lower
                    || lead.starts_with(&format!("{rec_lower} "))
                    || lead.starts_with(&format!("{rec_lower}("))
            })
            .collect();
        if lead_matches.len() == 1 {
            return Ok(lead_matches[0]);
        }
        if !lead_matches.is_empty() {
            let unique_leads: HashSet<String> = lead_matches
                .iter()
                .map(|c| Self::extract_contact_lead_title(&c.name).to_ascii_lowercase())
                .collect();
            if unique_leads.len() == 1 {
                return Ok(lead_matches[0]);
            }
            return Err(unique_leads.into_iter().take(6).collect());
        }

        if list_matches.len() == 1 {
            return Ok(list_matches[0]);
        }
        let names: Vec<String> = list_matches
            .iter()
            .map(|c| Self::extract_contact_lead_title(&c.name))
            .filter(|s| !s.is_empty())
            .collect::<HashSet<_>>()
            .into_iter()
            .take(6)
            .collect();
        if names.len() == 1 {
            return Ok(list_matches[0]);
        }
        Err(names)
    }
}

impl MessagingBackend for DesktopWhatsAppBackend {
    fn inspect(&self, app: &str, query: Option<&str>) -> Value {
        let target = if app.trim().is_empty() { "WhatsApp" } else { app.trim() };
        let controls_res = desktop_native::inspect_controls(Some(target));
        let ocr = Self::ocr_text_for(target);
        match controls_res {
            Ok((win, controls)) => {
                let items: Vec<String> = controls
                    .iter()
                    .filter(|c| !c.name.is_empty())
                    .map(|c| format!("[{}:{}] {}", c.control_id, c.control_type, c.name))
                    .take(40)
                    .collect();
                let matches: Vec<String> = if let Some(q) = query.filter(|s| !s.trim().is_empty()) {
                    let ql = q.trim().to_ascii_lowercase();
                    controls
                        .iter()
                        .filter(|c| c.control_type == "ListItem" && c.name.to_ascii_lowercase().contains(&ql))
                        .map(|c| c.name.clone())
                        .collect()
                } else {
                    Vec::new()
                };
                json!({
                    "ok": true,
                    "app": target,
                    "windowTitle": win.title,
                    "controlsCount": controls.len(),
                    "controlsPreview": items,
                    "matches": matches,
                    "ocrExcerpt": ocr.chars().take(1200).collect::<String>()
                })
            }
            Err(err) => json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": err,
                "ocrExcerpt": ocr.chars().take(600).collect::<String>()
            }),
        }
    }

    fn open_chat(&self, app: &str, recipient: &str) -> Value {
        let target = if app.trim().is_empty() { "WhatsApp" } else { app.trim() };
        let rec_trimmed = recipient.trim();
        if rec_trimmed.is_empty() {
            return json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": "Recipient name is required before opening a chat."
            });
        }
        let (opened_json, opened_ok) = desktop_native::open_app_verified(target);
        if !opened_ok {
            return json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": opened_json
            });
        }
        std::thread::sleep(Duration::from_millis(220));

        let Ok((_, controls)) = desktop_native::inspect_controls(Some(target)) else {
            return json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": format!("Opened {target}, but Windows UI Automation could not inspect chat controls.")
            });
        };

        let rec_lower = rec_trimmed.to_ascii_lowercase();
        // Step 1: Check if search already contains recipient & visible result rows are already present
        let pre_list_matches: Vec<&desktop_native::DesktopControlInfo> = controls
            .iter()
            .filter(|c| c.control_type == "ListItem" && c.name.to_ascii_lowercase().contains(&rec_lower))
            .collect();

        let search_already_has_query = Self::find_control_matching(
            &controls,
            &["search", "new chat", "search input", "searchbox", "find"],
            &["Edit", "Document"],
        )
        .is_some_and(|c| {
            c.value_preview
                .as_deref()
                .is_some_and(|v| v.to_ascii_lowercase().contains(&rec_lower))
        });

        let after_controls: Vec<desktop_native::DesktopControlInfo>;
        let active_controls: &[desktop_native::DesktopControlInfo] =
            if search_already_has_query && !pre_list_matches.is_empty() {
                &controls
            } else if pre_list_matches.len() == 1
                && Self::extract_contact_lead_title(&pre_list_matches[0].name).eq_ignore_ascii_case(rec_trimmed)
            {
                &controls
            } else {
                // Focus search box cleanly & type query
                if let Some(search_ctrl) = Self::find_control_matching(
                    &controls,
                    &["search", "new chat", "search input", "searchbox", "find"],
                    &["Edit", "Document"],
                ) {
                    let _ = desktop_native::click_control(&search_ctrl.control_id, false);
                    std::thread::sleep(Duration::from_millis(90));
                    let _ = desktop_native::send_shortcut("ctrl+a", Some(target));
                    let _ = desktop_native::insert_text(rec_trimmed, Some(target), "paste", false);
                    std::thread::sleep(Duration::from_millis(380));
                } else {
                    // Fallback: Ctrl+F inside WhatsApp opens search
                    let _ = desktop_native::send_shortcut("ctrl+f", Some(target));
                    std::thread::sleep(Duration::from_millis(120));
                    let _ = desktop_native::send_shortcut("ctrl+a", Some(target));
                    let _ = desktop_native::insert_text(rec_trimmed, Some(target), "paste", false);
                    std::thread::sleep(Duration::from_millis(380));
                }

                let Ok((_, fresh)) = desktop_native::inspect_controls(Some(target)) else {
                    return json!({
                        "ok": false,
                        "app": target,
                        "deliveryState": MessageDeliveryState::Failed.as_str(),
                        "error": "Could not inspect search results after searching contact."
                    });
                };
                after_controls = fresh;
                &after_controls
            };

        let list_matches: Vec<&desktop_native::DesktopControlInfo> = active_controls
            .iter()
            .filter(|c| c.control_type == "ListItem" && c.name.to_ascii_lowercase().contains(&rec_lower))
            .collect();

        if list_matches.is_empty() {
            return json!({
                "ok": false,
                "app": target,
                "recipient": rec_trimmed,
                "deliveryState": MessageDeliveryState::RecipientNotFound.as_str(),
                "error": format!("No matching conversation for '{rec_trimmed}' found in {target} UI.")
            });
        }

        let chosen = match Self::pick_unambiguous_row(&list_matches, rec_trimmed) {
            Ok(row) => row,
            Err(distinct_names) => {
                return json!({
                    "ok": false,
                    "app": target,
                    "recipient": rec_trimmed,
                    "matches": distinct_names,
                    "deliveryState": MessageDeliveryState::AmbiguousRecipients.as_str(),
                    "error": format!("Multiple distinct contacts matched '{rec_trimmed}': {}. Ask user which one.", distinct_names.join(", "))
                });
            }
        };

        let _ = desktop_native::click_control(&chosen.control_id, false);
        std::thread::sleep(Duration::from_millis(260));
        let (header_ok, observed_header, verified_by) =
            Self::verify_active_chat_header(target, rec_trimmed, &chosen.name);

        if header_ok {
            json!({
                "ok": true,
                "app": target,
                "recipient": rec_trimmed,
                "expected": rec_trimmed,
                "observed": observed_header,
                "kind": "name",
                "selectedControl": chosen.name,
                "deliveryState": MessageDeliveryState::ContactResolved.as_str(),
                "verifiedBy": verified_by
            })
        } else {
            json!({
                "ok": false,
                "app": target,
                "recipient": rec_trimmed,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": "Clicked contact item, but active chat header could not be verified."
            })
        }
    }

    fn compose(&self, app: &str, recipient: &str, message: &str) -> Value {
        let target = if app.trim().is_empty() { "WhatsApp" } else { app.trim() };
        let opened = self.open_chat(target, recipient);
        if opened.get("ok").and_then(Value::as_bool) != Some(true) {
            return opened;
        }
        let Ok((_, controls)) = desktop_native::inspect_controls(Some(target)) else {
            return json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": "Cannot inspect composer controls."
            });
        };
        let Some(composer) = Self::find_control_matching(
            &controls,
            &["type a message", "message", "composer", "reply", "Input"],
            &["Edit", "Document"],
        ) else {
            return json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": "Message composer field not found in active chat."
            });
        };
        let _ = desktop_native::click_control(&composer.control_id, false);
        std::thread::sleep(Duration::from_millis(100));
        match desktop_native::insert_text(message, Some(target), "paste", false) {
            Ok(v) => {
                let preview = v.get("observedPreview").and_then(Value::as_str).unwrap_or("");
                let ocr = Self::ocr_text_for(target);
                let verified_text = preview.contains(message) || ocr.contains(message);
                if verified_text {
                    json!({
                        "ok": true,
                        "app": target,
                        "recipient": recipient,
                        "composedText": message,
                        "deliveryState": MessageDeliveryState::Composed.as_str(),
                        "verifiedBy": if preview.contains(message) { "uia_value_readback" } else { "ocr_composer_readback" }
                    })
                } else {
                    json!({
                        "ok": false,
                        "app": target,
                        "recipient": recipient,
                        "deliveryState": MessageDeliveryState::Failed.as_str(),
                        "error": "Pasted text into WhatsApp, but composer readback did not confirm message text."
                    })
                }
            }
            Err(e) => json!({
                "ok": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Failed.as_str(),
                "error": e
            }),
        }
    }

    fn send(&self, app: &str, recipient: &str, message: &str, idempotency_key: &str) -> Value {
        let target = if app.trim().is_empty() { "WhatsApp" } else { app.trim() };
        if !check_and_reserve_send_key(idempotency_key) {
            return json!({
                "ok": true,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "idempotencyKey": idempotency_key,
                "deliveryState": MessageDeliveryState::DuplicatePrevented.as_str(),
                "note": "Duplicate send prevented for identical recipient/message."
            });
        }

        let composed = self.compose(target, recipient, message);
        if composed.get("ok").and_then(Value::as_bool) != Some(true) {
            return composed;
        }

        let Ok((_, controls)) = desktop_native::inspect_controls(Some(target)) else {
            return json!({
                "ok": false,
                "sent": false,
                "app": target,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": "Message is composed, but UIA could not locate the Send button."
            });
        };
        let Some(send_btn) = Self::find_control_matching(&controls, &["send"], &["Button"]) else {
            return json!({
                "ok": false,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "composedText": message,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": "Send button was not found/enabled; message remains composed only."
            });
        };

        if let Err(e) = desktop_native::click_control(&send_btn.control_id, false) {
            return json!({
                "ok": false,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "composedText": message,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": format!("Failed clicking Send button: {e}")
            });
        }

        std::thread::sleep(Duration::from_millis(450));
        self.verify_outgoing(target, recipient, message)
    }

    fn verify_outgoing(&self, app: &str, recipient: &str, message: &str) -> Value {
        let target = if app.trim().is_empty() { "WhatsApp" } else { app.trim() };
        let ocr = Self::ocr_text_for(target);
        let lower_ocr = ocr.to_ascii_lowercase();

        if lower_ocr.contains("connecting")
            || lower_ocr.contains("phone not connected")
            || lower_ocr.contains("waiting for network")
            || lower_ocr.contains("pending")
        {
            return json!({
                "ok": true,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "deliveryState": MessageDeliveryState::QueuedOrPending.as_str(),
                "error": "WhatsApp reports offline or pending status."
            });
        }

        // Check composer empty vs still containing text
        let composer_value = desktop_native::inspect_controls(Some(target))
            .ok()
            .and_then(|(_, ctrls)| {
                Self::find_control_matching(&ctrls, &["type a message", "message", "composer"], &["Edit", "Document"])
                    .and_then(|c| c.value_preview.clone())
            })
            .unwrap_or_default();

        if !composer_value.trim().is_empty() && composer_value.contains(message) {
            return json!({
                "ok": false,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "deliveryState": MessageDeliveryState::Composed.as_str(),
                "error": "Message remained in composer and was NOT sent."
            });
        }

        let in_thread = ocr.contains(message) && lower_ocr.contains(&recipient.trim().to_ascii_lowercase());
        if in_thread {
            json!({
                "ok": true,
                "sent": true,
                "app": target,
                "recipient": recipient,
                "message": message,
                "deliveryState": MessageDeliveryState::SentVerified.as_str(),
                "verifiedBy": "composer_cleared_and_ocr_thread",
                "expected": recipient,
                "observed": format!("{recipient}: {message}"),
                "kind": "name"
            })
        } else {
            json!({
                "ok": false,
                "sent": false,
                "app": target,
                "recipient": recipient,
                "deliveryState": MessageDeliveryState::SendUncertain.as_str(),
                "error": "Send clicked and composer cleared, but outgoing confirmation could not be verified."
            })
        }
    }
}

static OVERRIDE_BACKEND: OnceLock<Mutex<Option<Arc<dyn MessagingBackend>>>> = OnceLock::new();

fn override_slot() -> &'static Mutex<Option<Arc<dyn MessagingBackend>>> {
    OVERRIDE_BACKEND.get_or_init(|| Mutex::new(None))
}

#[cfg(test)]
pub fn set_test_backend(backend: Option<Arc<dyn MessagingBackend>>) {
    *override_slot().lock().unwrap() = backend;
}

pub fn active_backend() -> Arc<dyn MessagingBackend> {
    if let Some(b) = override_slot().lock().unwrap().as_ref() {
        return b.clone();
    }
    Arc::new(DesktopWhatsAppBackend)
}

pub fn execute_messaging_inspect(args: &Value) -> (String, bool) {
    let app = args.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
    let query = args.get("query").and_then(Value::as_str);
    let res = active_backend().inspect(app, query);
    (res.to_string(), false)
}

pub fn execute_messaging_open_chat(args: &Value) -> (String, bool) {
    let app = args.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
    let rec = args.get("recipient").and_then(Value::as_str).unwrap_or("");
    let res = active_backend().open_chat(app, rec);
    let ok = res.get("ok").and_then(Value::as_bool) == Some(true);
    (res.to_string(), ok)
}

pub fn execute_messaging_compose(args: &Value) -> (String, bool) {
    let app = args.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
    let rec = args.get("recipient").and_then(Value::as_str).unwrap_or("");
    let msg = args.get("message").and_then(Value::as_str).unwrap_or("");
    let res = active_backend().compose(app, rec, msg);
    let ok = res.get("ok").and_then(Value::as_bool) == Some(true);
    (res.to_string(), ok)
}

pub fn execute_messaging_send(args: &Value) -> (String, bool) {
    let app = args.get("app").and_then(Value::as_str).unwrap_or("WhatsApp");
    let rec = args.get("recipient").and_then(Value::as_str).unwrap_or("");
    let msg = args.get("message").and_then(Value::as_str).unwrap_or("");
    let key = args
        .get("idempotency_key")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| build_message_idempotency_key(app, rec, msg));
    let mut res = active_backend().send(app, rec, msg, &key);
    if let Some(obj) = res.as_object_mut() {
        obj.entry("idempotencyKey".to_string())
            .or_insert_with(|| Value::String(key));
    }
    let state = res.get("deliveryState").and_then(Value::as_str).unwrap_or("");
    let did = state == MessageDeliveryState::SentVerified.as_str();
    (res.to_string(), did)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_with_mock<F: FnOnce(&MockMessagingBackend)>(cfg: MockMessagingConfig, f: F) {
        let mock = Arc::new(MockMessagingBackend::new(cfg));
        f(&mock);
    }

    #[test]
    fn whatsapp_ten_scenario_acceptance_matrix() {
        // 1. Correct unique recipient and successful verified send
        run_with_mock(MockMessagingConfig::default(), |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k1");
            assert_eq!(res["ok"], true);
            assert_eq!(res["sent"], true);
            assert_eq!(res["deliveryState"], "sent_verified");
        });

        // 2. Contact not found -> refuses and fails cleanly
        run_with_mock(MockMessagingConfig::default(), |m| {
            let res = m.send("WhatsApp", "Zed Nonexistent", "Hi", "k2");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "recipient_not_found");
        });

        // 3. Multiple matching contacts ("John") -> ambiguous_recipients, refuses to guess
        run_with_mock(MockMessagingConfig::default(), |m| {
            let res = m.open_chat("WhatsApp", "John");
            assert_eq!(res["ok"], false);
            assert_eq!(res["deliveryState"], "ambiguous_recipients");
            assert_eq!(res["matches"].as_array().unwrap().len(), 2);
        });

        // 4. Message typed/composed but NOT sent -> returns Composed only (sent=false)
        let mut cfg4 = MockMessagingConfig::default();
        cfg4.leave_composed_unsent = true;
        run_with_mock(cfg4, |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k4");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "composed");
        });

        // 5. Send button unavailable -> remains composed
        let mut cfg5 = MockMessagingConfig::default();
        cfg5.send_button_available = false;
        run_with_mock(cfg5, |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k5");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "composed");
        });

        // 6. Network disconnected -> QueuedOrPending, never SentVerified
        let mut cfg6 = MockMessagingConfig::default();
        cfg6.disconnected = true;
        run_with_mock(cfg6, |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k6");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "queued_or_pending");
        });

        // 7. Pending checkmark state -> QueuedOrPending
        let mut cfg7 = MockMessagingConfig::default();
        cfg7.pending_only = true;
        run_with_mock(cfg7, |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k7");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "queued_or_pending");
        });

        // 8. Uncertain send result + 9. Reconnect idempotency guard -> DuplicatePrevented!
        let mut cfg8 = MockMessagingConfig::default();
        cfg8.uncertain_send = true;
        run_with_mock(cfg8, |m| {
            let first = m.send("WhatsApp", "Alice", "Hi", "k-reconnect");
            assert_eq!(first["sent"], false);
            assert_eq!(first["deliveryState"], "send_uncertain");

            // Retry / reconnect with same idempotency key MUST NOT send twice!
            let retry = m.send("WhatsApp", "Alice", "Hi", "k-reconnect");
            assert_eq!(retry["sent"], false);
            assert_eq!(retry["deliveryState"], "duplicate_prevented");
            assert!(m.state.lock().unwrap().outgoing.is_empty());
        });

        // 10. Cancelled before send -> Cancelled with zero outgoing messages
        let mut cfg10 = MockMessagingConfig::default();
        cfg10.cancelled_before_send = true;
        run_with_mock(cfg10, |m| {
            let res = m.send("WhatsApp", "Alice", "Hi", "k10");
            assert_eq!(res["sent"], false);
            assert_eq!(res["deliveryState"], "cancelled");
        });
    }

    #[test]
    fn duplicate_whatsapp_chat_and_contact_rows_for_same_person_are_not_ambiguous() {
        let mk_item = |id: &str, name: &str| desktop_native::DesktopControlInfo {
            control_id: id.into(),
            name: name.into(),
            control_type: "ListItem".into(),
            automation_id: String::new(),
            center_x: 100,
            center_y: 200,
            value_preview: None,
            has_focus: false,
        };
        let row_chat = mk_item("c1", "Prakash, Yesterday, Sounds good");
        let row_contact = mk_item("c2", "Prakash\nHey there! I am using WhatsApp.");
        let chosen = DesktopWhatsAppBackend::pick_unambiguous_row(&[&row_chat, &row_contact], "Prakash")
            .expect("Same person in Chats + Contacts sections must resolve unambiguously");
        assert_eq!(chosen.control_id, "c1");

        // Truly different people named John remain ambiguous
        let john1 = mk_item("c3", "John Doe, 10:12 PM, Hello");
        let john2 = mk_item("c4", "John Smith, 09:00 AM, Update");
        let amb = DesktopWhatsAppBackend::pick_unambiguous_row(&[&john1, &john2], "John");
        assert!(amb.is_err());
    }
}
