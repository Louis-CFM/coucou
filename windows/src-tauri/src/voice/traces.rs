// Privacy-preserving execution trace recorder & benchmark/workflow export
// for « OK Coucou ». Records sanitized execution outcomes without credentials,
// raw screenshots, message bodies, or personal files, and never mutates model weights.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::verification::VerificationStatus;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceStepSummary {
    pub tool: String,
    pub status: VerificationStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedExecutionTrace {
    pub request_id: String,
    pub timestamp_ms: u64,
    pub provider: String,
    pub model: String,
    pub mode: String,
    pub category: String,
    pub final_state: String,
    pub acted: bool,
    pub false_success_blocked: bool,
    pub tool_sequence: Vec<TraceStepSummary>,
    pub duration_ms: u64,
    pub iterations: usize,
    pub recovery_events: usize,
}

fn default_trace_path() -> PathBuf {
    crate::settings::local_dir().join("voice_traces.jsonl")
}

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn append_trace(trace: &SanitizedExecutionTrace) {
    let path = default_trace_path();
    let _ = write_trace_to_path(&path, trace);
}

pub fn write_trace_to_path(path: &std::path::Path, trace: &SanitizedExecutionTrace) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating trace directory: {e}"))?;
    }
    let line = serde_json::to_string(trace).map_err(|e| format!("Failed serializing trace: {e}"))?;
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("Failed opening trace file: {e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("Failed writing trace: {e}"))
}

#[allow(dead_code)]
pub fn export_traces() -> Result<String, String> {
    let path = default_trace_path();
    if !path.is_file() {
        return Ok(String::new());
    }
    fs::read_to_string(&path).map_err(|e| format!("Failed reading traces: {e}"))
}

#[allow(dead_code)]
pub fn clear_traces() -> Result<(), String> {
    let path = default_trace_path();
    if path.is_file() {
        fs::remove_file(&path).map_err(|e| format!("Failed deleting traces: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traces_write_sanitized_jsonl_without_message_bodies() {
        let dir = std::env::temp_dir().join(format!("coucou-trace-test-{}", std::process::id()));
        let file = dir.join("voice_traces.jsonl");
        let _ = fs::remove_dir_all(&dir);

        let trace = SanitizedExecutionTrace {
            request_id: "v-99".into(),
            timestamp_ms: 1700000000,
            provider: "local".into(),
            model: "qwen3:8b".into(),
            mode: "autonomous".into(),
            category: "messaging".into(),
            final_state: "completed".into(),
            acted: true,
            false_success_blocked: false,
            tool_sequence: vec![TraceStepSummary {
                tool: "messaging_send".into(),
                status: VerificationStatus::Verified,
            }],
            duration_ms: 820,
            iterations: 2,
            recovery_events: 0,
        };
        write_trace_to_path(&file, &trace).unwrap();
        let contents = fs::read_to_string(&file).unwrap();
        assert!(contents.contains("\"messaging_send\""));
        assert!(!contents.contains("secret"));
        let _ = fs::remove_dir_all(&dir);
    }
}
