// Lightweight async stdio MCP (Model Context Protocol) JSON-RPC 2.0 host for « OK Coucou ».
// Manages lazy-spawned capability sidecars (browser-use, Windows UIA/COM, user MCP servers)
// with scrubbed environments, bounded line reading, cancellation, idle auto-eviction,
// and reliable Windows process-tree teardown.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex as AsyncMutex;

use crate::companion_ai::CancellationToken;

use super::policy::{scrubbed_child_env, CapabilityDomain};

const MAX_LINE_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_CALL_TIMEOUT: Duration = Duration::from_secs(55);
const IDLE_EVICT_AFTER: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub domain: CapabilityDomain,
}

#[derive(Debug, Clone)]
pub struct McpToolSpec {
    pub server_id: String,
    pub raw_name: String,
    pub qualified_name: String,
    pub description: String,
    pub input_schema: Value,
    pub domain: CapabilityDomain,
}

struct ManagedChild {
    child: Child,
    pid: Option<u32>,
}

impl ManagedChild {
    fn kill_tree(&mut self) {
        if let Some(pid) = self.pid {
            kill_pid_tree(pid);
        }
        let _ = self.child.start_kill();
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        self.kill_tree();
    }
}

#[cfg(windows)]
fn kill_pid_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
fn kill_pid_tree(_pid: u32) {}

pub struct McpClient {
    config: McpServerConfig,
    child: AsyncMutex<Option<McpSession>>,
}

struct McpSession {
    _proc: ManagedChild,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
    tools: Vec<McpToolSpec>,
    last_used: Instant,
}

impl McpClient {
    pub fn new(config: McpServerConfig) -> Self {
        Self {
            config,
            child: AsyncMutex::new(None),
        }
    }

    pub async fn ensure_tools(&self, cancel: &CancellationToken) -> Result<Vec<McpToolSpec>, String> {
        let mut guard = self.child.lock().await;
        if let Some(sess) = guard.as_mut() {
            sess.last_used = Instant::now();
            return Ok(sess.tools.clone());
        }

        let mut sess = spawn_and_initialize(&self.config, cancel).await?;
        let tools = list_all_tools(&self.config, &mut sess, cancel).await?;
        sess.tools = tools.clone();
        sess.last_used = Instant::now();
        *guard = Some(sess);
        Ok(tools)
    }

    pub async fn call_tool(
        &self,
        raw_name: &str,
        arguments: &Value,
        cancel: &CancellationToken,
    ) -> Result<String, String> {
        let mut guard = self.child.lock().await;
        if guard.is_none() {
            let mut sess = spawn_and_initialize(&self.config, cancel).await?;
            sess.tools = list_all_tools(&self.config, &mut sess, cancel).await?;
            *guard = Some(sess);
        }

        let sess = guard.as_mut().expect("initialized");
        sess.last_used = Instant::now();
        let req_id = sess.next_id.fetch_add(1, Ordering::Relaxed);
        let payload = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {
                "name": raw_name,
                "arguments": arguments,
            }
        });

        let res = send_and_wait(sess, req_id, &payload, DEFAULT_CALL_TIMEOUT, cancel).await;
        match res {
            Ok(val) => Ok(extract_mcp_result_text(&val)),
            Err(err) => {
                // Drop broken session so next call restarts cleanly.
                *guard = None;
                Err(err)
            }
        }
    }

    pub async fn shutdown(&self) {
        let mut guard = self.child.lock().await;
        if let Some(mut sess) = guard.take() {
            sess._proc.kill_tree();
        }
    }

    pub async fn evict_if_idle(&self) {
        let mut guard = self.child.lock().await;
        let idle = guard
            .as_ref()
            .is_some_and(|s| s.last_used.elapsed() > IDLE_EVICT_AFTER);
        if idle {
            if let Some(mut sess) = guard.take() {
                sess._proc.kill_tree();
            }
        }
    }
}

async fn spawn_and_initialize(
    config: &McpServerConfig,
    cancel: &CancellationToken,
) -> Result<McpSession, String> {
    let mut cmd = Command::new(&config.command);
    cmd.args(&config.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear();

    for (k, v) in scrubbed_child_env() {
        cmd.env(k, v);
    }
    if let Some(cwd) = &config.cwd {
        cmd.current_dir(cwd);
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start MCP server '{}': {e}", config.id))?;
    let pid = child.id();
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| format!("MCP server '{}' missing stdin", config.id))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("MCP server '{}' missing stdout", config.id))?;

    let mut sess = McpSession {
        _proc: ManagedChild { child, pid },
        stdin,
        stdout: BufReader::new(stdout),
        next_id: AtomicU64::new(1),
        tools: Vec::new(),
        last_used: Instant::now(),
    };

    let init_id = sess.next_id.fetch_add(1, Ordering::Relaxed);
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": init_id,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": { "name": "coucou", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    send_and_wait(&mut sess, init_id, &init_req, Duration::from_secs(15), cancel).await?;

    let initialized = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized",
        "params": {}
    });
    write_json_line(&mut sess.stdin, &initialized).await?;
    Ok(sess)
}

async fn list_all_tools(
    config: &McpServerConfig,
    sess: &mut McpSession,
    cancel: &CancellationToken,
) -> Result<Vec<McpToolSpec>, String> {
    let mut all = Vec::new();
    let mut cursor: Option<String> = None;

    for _page in 0..8 {
        let req_id = sess.next_id.fetch_add(1, Ordering::Relaxed);
        let params = match &cursor {
            Some(c) => json!({ "cursor": c }),
            None => json!({}),
        };
        let req = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/list",
            "params": params
        });
        let resp = send_and_wait(sess, req_id, &req, Duration::from_secs(15), cancel).await?;
        let tools = resp["tools"].as_array().cloned().unwrap_or_default();
        for t in tools {
            let Some(raw_name) = t["name"].as_str().filter(|s| !s.is_empty()) else {
                continue;
            };
            let description = t["description"].as_str().unwrap_or("").chars().take(240).collect();
            let input_schema = if t["inputSchema"].is_object() {
                t["inputSchema"].clone()
            } else {
                json!({ "type": "object", "properties": {} })
            };
            all.push(McpToolSpec {
                server_id: config.id.clone(),
                raw_name: raw_name.to_string(),
                qualified_name: format!("{}__{}", config.id, raw_name),
                description,
                input_schema,
                domain: config.domain,
            });
        }
        cursor = resp["nextCursor"].as_str().filter(|s| !s.is_empty()).map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }

    Ok(all)
}

async fn write_json_line(stdin: &mut ChildStdin, payload: &Value) -> Result<(), String> {
    let mut line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    line.push('\n');
    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|e| format!("Failed writing to MCP server: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("Failed flushing MCP stdin: {e}"))?;
    Ok(())
}

async fn send_and_wait(
    sess: &mut McpSession,
    expected_id: u64,
    payload: &Value,
    timeout: Duration,
    cancel: &CancellationToken,
) -> Result<Value, String> {
    write_json_line(&mut sess.stdin, payload).await?;

    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);

    let mut raw_buf = Vec::with_capacity(4096);
    loop {
        raw_buf.clear();
        let read_fut = read_bounded_line(&mut sess.stdout, &mut raw_buf, MAX_LINE_BYTES);
        let n = tokio::select! {
            _ = cancel.cancelled() => return Err("Cancelled".into()),
            _ = &mut deadline => return Err("MCP server call timed out.".into()),
            res = read_fut => res?,
        };
        if n == 0 {
            return Err("MCP server closed stdout unexpectedly.".into());
        }
        let line = String::from_utf8_lossy(&raw_buf);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if msg.get("id").and_then(Value::as_u64) == Some(expected_id) {
            if let Some(err) = msg.get("error") {
                let code = err.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let emsg = err
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("Unknown MCP error");
                return Err(format!("MCP error ({code}): {emsg}"));
            }
            return Ok(msg.get("result").cloned().unwrap_or_else(|| json!({})));
        }
    }
}

async fn read_bounded_line(
    reader: &mut BufReader<ChildStdout>,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<usize, String> {
    let mut total = 0usize;
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|e| format!("MCP read error: {e}"))?;
        if available.is_empty() {
            return Ok(total);
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if total + take > max_bytes {
                return Err("MCP message exceeded size ceiling.".into());
            }
            out.extend_from_slice(&available[..take]);
            reader.consume(take);
            return Ok(total + take);
        }
        let len = available.len();
        if total + len > max_bytes {
            return Err("MCP message line exceeded size ceiling.".into());
        }
        out.extend_from_slice(available);
        total += len;
        reader.consume(len);
    }
}

fn extract_mcp_result_text(result: &Value) -> String {
    if let Some(sc) = result.get("structuredContent").filter(|v| !v.is_null()) {
        if let Ok(s) = serde_json::to_string(sc) {
            return s;
        }
    }
    if let Some(arr) = result.get("content").and_then(Value::as_array) {
        let texts: Vec<&str> = arr
            .iter()
            .filter_map(|item| {
                if item.get("type").and_then(Value::as_str) == Some("text") {
                    item.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect();
        if !texts.is_empty() {
            return texts.join("\n");
        }
    }
    result.to_string()
}

/// Global lazy registry managing pooled MCP sidecars.
pub struct McpHost {
    clients: Mutex<HashMap<String, std::sync::Arc<McpClient>>>,
}

impl Default for McpHost {
    fn default() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
        }
    }
}

impl McpHost {
    pub fn global() -> &'static Self {
        static HOST: std::sync::OnceLock<McpHost> = std::sync::OnceLock::new();
        HOST.get_or_init(McpHost::default)
    }

    pub fn get_or_register(&self, cfg: McpServerConfig) -> std::sync::Arc<McpClient> {
        let mut map = self.clients.lock().unwrap();
        map.entry(cfg.id.clone())
            .or_insert_with(|| std::sync::Arc::new(McpClient::new(cfg)))
            .clone()
    }

    pub async fn shutdown_all(&self) {
        let list: Vec<std::sync::Arc<McpClient>> = {
            let mut map = self.clients.lock().unwrap();
            map.drain().map(|(_, v)| v).collect()
        };
        for c in list {
            c.shutdown().await;
        }
    }

    pub async fn evict_idle(&self) {
        let list: Vec<std::sync::Arc<McpClient>> = {
            let map = self.clients.lock().unwrap();
            map.values().cloned().collect()
        };
        for c in list {
            c.evict_if_idle().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_structured_or_text_mcp_content() {
        let structured = json!({
            "content": [{"type": "text", "text": "ignored"}],
            "structuredContent": {"ok": true, "rows": 3}
        });
        assert!(extract_mcp_result_text(&structured).contains("\"rows\":3"));

        let plain = json!({
            "content": [{"type": "text", "text": "Line 1"}, {"type": "text", "text": "Line 2"}]
        });
        assert_eq!(extract_mcp_result_text(&plain), "Line 1\nLine 2");
    }

    #[test]
    fn mock_node_mcp_stdio_roundtrip_and_teardown() {
        // Uses node (already verified present in repo toolchain) as a lightweight echo MCP server
        let script = r#"
const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'mock', version: '1' } } }) + '\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping', description: 'Ping', inputSchema: { type: 'object' } }] } }) + '\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pong:' + (msg.params.arguments?.msg || '') }] } }) + '\n');
  }
});
"#;
        if crate::platform::find_on_path("node").is_none() {
            return;
        }
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let client = McpClient::new(McpServerConfig {
                id: "mock".into(),
                command: "node".into(),
                args: vec!["-e".into(), script.into()],
                cwd: None,
                domain: CapabilityDomain::Browser,
            });
            let cancel = CancellationToken::new();
            let tools = client.ensure_tools(&cancel).await.unwrap();
            assert_eq!(tools.len(), 1);
            assert_eq!(tools[0].qualified_name, "mock__ping");

            let out = client.call_tool("ping", &json!({"msg": "hi"}), &cancel).await.unwrap();
            assert_eq!(out, "pong:hi");

            client.shutdown().await;
        });
    }
}
