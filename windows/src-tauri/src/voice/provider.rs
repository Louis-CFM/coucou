// Provider-independent contract for « OK Coucou » voice agent execution.

use std::borrow::Cow;
use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::companion_ai::CancellationToken;
use crate::local_chat::{DiscoveredModel, ToolSupport};
use crate::settings::Settings;

use super::policy::{CapabilityDomain, ToolRiskTier, VerifyMode};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceProviderId {
    Local,
    Claude,
    Codex,
}

impl VoiceProviderId {
    pub fn from_setting(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "claude" | "anthropic" => Self::Claude,
            "codex" => Self::Codex,
            _ => Self::Local,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalRuntimeId {
    Ollama,
    LmStudio,
    Custom,
}

impl LocalRuntimeId {
    pub fn from_setting(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ollama" => Some(Self::Ollama),
            "lmstudio" => Some(Self::LmStudio),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ollama => "ollama",
            Self::LmStudio => "lmstudio",
            Self::Custom => "custom",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Ollama => "Ollama",
            Self::LmStudio => "LM Studio",
            Self::Custom => "OpenAI-compatible",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub streaming: bool,
    pub tool_calling: ToolSupport,
    pub built_in_web_search: bool,
    pub vision: bool,
    pub thinking_control: bool,
}

impl Default for ProviderCapabilities {
    fn default() -> Self {
        Self {
            streaming: false,
            tool_calling: ToolSupport::Unknown,
            built_in_web_search: false,
            vision: false,
            thinking_control: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelInfo {
    pub id: String,
    pub label: String,
    pub runtime: String,
    pub is_cloud_backed: bool,
    pub tool_support: ToolSupport,
    pub loaded: Option<bool>,
    pub thinking_capable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vision_capable: Option<bool>,
    pub context_window: Option<u32>,
    pub parameter_size: Option<String>,
    pub size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specialized: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_model: Option<String>,
}

impl VoiceModelInfo {
    pub fn from_discovered(runtime: &str, m: DiscoveredModel) -> Self {
        let is_specialized = super::agent_prompt::is_coucou_specialized_model(&m.id);
        let tool_support = if is_specialized && m.tool_support == ToolSupport::Unknown {
            ToolSupport::Supported
        } else {
            m.tool_support
        };
        let thinking_capable = if is_specialized && m.thinking_capable.is_none() {
            Some(true)
        } else {
            m.thinking_capable
        };
        Self {
            id: m.id,
            label: m.label,
            runtime: runtime.to_string(),
            is_cloud_backed: m.is_cloud_backed,
            tool_support,
            loaded: m.loaded,
            thinking_capable,
            vision_capable: m.vision_capable,
            context_window: m.context_window,
            parameter_size: m.parameter_size,
            size_bytes: m.size_bytes,
            specialized: is_specialized.then_some(true),
            edition: is_specialized.then(|| super::agent_prompt::COUCOU_QWEN3_EDITION_LABEL.to_string()),
            base_model: is_specialized.then(|| super::agent_prompt::COUCOU_QWEN3_BASE_MODEL_ID.to_string()),
        }
    }

    pub fn capability_profile(&self) -> super::agent_prompt::ModelCapabilityProfile {
        super::agent_prompt::infer_model_capabilities(
            &self.runtime,
            &self.id,
            self.tool_support,
            self.thinking_capable,
            self.context_window,
            self.vision_capable.unwrap_or(false),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadinessState {
    Ready,
    Connecting,
    Loading,
    Unavailable,
    MissingAuth,
    ModelMissing,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceReadiness {
    pub provider: VoiceProviderId,
    pub state: ReadinessState,
    pub can_activate: bool,
    pub summary: String,
    pub detail: Option<String>,
    pub runtime: Option<String>,
    pub runtime_name: Option<String>,
    pub runtime_url: Option<String>,
    pub model: String,
    pub loopback: Option<bool>,
    pub is_cloud_backed: bool,
    pub latency_ms: Option<u64>,
    pub capabilities: ProviderCapabilities,
    pub models: Vec<VoiceModelInfo>,
}

#[derive(Debug, Clone)]
pub enum VoiceMessage {
    User(String),
    AssistantText(String),
    AssistantToolCalls {
        text: String,
        tool_calls: Vec<ToolCallRequest>,
    },
    ToolResult {
        call_id: String,
        tool_name: String,
        content: String,
    },
    /// Preserves Anthropic server tool-use/pause_turn blocks within one command.
    RawClaudeAssistant(Vec<Value>),
}

#[derive(Debug, Clone)]
pub struct ToolDefinition {
    pub name: Cow<'static, str>,
    pub description: Cow<'static, str>,
    pub parameters: Value,
    pub mutates_state: bool,
    pub capability: CapabilityDomain,
    pub risk_tier: ToolRiskTier,
    pub verify_mode: VerifyMode,
    pub mcp_server: Option<String>,
    pub mcp_raw_name: Option<String>,
}

impl ToolDefinition {
    pub fn core(
        name: &'static str,
        description: &'static str,
        parameters: Value,
        mutates_state: bool,
        risk_tier: ToolRiskTier,
    ) -> Self {
        Self {
            name: Cow::Borrowed(name),
            description: Cow::Borrowed(description),
            parameters,
            mutates_state,
            capability: CapabilityDomain::Core,
            risk_tier,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ToolCallRequest {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

pub struct AgentTurnRequest<'a> {
    pub settings: &'a Settings,
    pub system_prompt: &'a str,
    pub messages: &'a [VoiceMessage],
    pub tools: &'a [ToolDefinition],
    pub include_builtin_web_search: bool,
    pub context_window_hint: Option<u32>,
    pub thinking_capable_hint: Option<bool>,
    pub cancel: CancellationToken,
}

#[derive(Debug, Clone)]
pub struct AgentTurnOutput {
    pub text: String,
    pub tool_calls: Vec<ToolCallRequest>,
    pub pause_turn: bool,
    pub raw_claude_content: Option<Vec<Value>>,
    pub backend_acted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentError {
    Unreachable(String),
    MissingCredentials(String),
    AuthRejected(String),
    ModelUnavailable(String),
    ModelLoading(String),
    ToolsUnsupported(String),
    ContextLimit(String),
    InsufficientMemory(String),
    #[allow(dead_code)]
    UnsupportedProvider(String),
    Timeout(String),
    Cancelled,
    Protocol(String),
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AgentError::Unreachable(m)
            | AgentError::MissingCredentials(m)
            | AgentError::AuthRejected(m)
            | AgentError::ModelUnavailable(m)
            | AgentError::ModelLoading(m)
            | AgentError::ToolsUnsupported(m)
            | AgentError::ContextLimit(m)
            | AgentError::InsufficientMemory(m)
            | AgentError::UnsupportedProvider(m)
            | AgentError::Timeout(m)
            | AgentError::Protocol(m) => write!(f, "{m}"),
            AgentError::Cancelled => write!(f, "Cancelled"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState {
    Idle,
    Listening,
    Transcribing,
    Understanding,
    Planning,
    AwaitingApproval,
    Executing,
    Paused,
    Verifying,
    Completed,
    PartiallyCompleted,
    Failed,
    Cancelled,
}

impl TaskState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Listening => "listening",
            Self::Transcribing => "transcribing",
            Self::Understanding => "understanding",
            Self::Planning => "planning",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Executing => "executing",
            Self::Paused => "paused",
            Self::Verifying => "verifying",
            Self::Completed => "completed",
            Self::PartiallyCompleted => "partially_completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

pub trait AgentProvider: Send + Sync {
    fn id(&self) -> VoiceProviderId;
    fn check_readiness<'a>(&'a self, settings: &'a Settings, live_probe: bool) -> BoxFuture<'a, VoiceReadiness>;
    fn list_models<'a>(&'a self, settings: &'a Settings) -> BoxFuture<'a, Result<Vec<VoiceModelInfo>, AgentError>>;
    fn generate_turn<'a>(&'a self, request: AgentTurnRequest<'a>) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>>;
    /// Optional structured JSON-schema constrained generation pass used during multi-layer recovery.
    fn generate_structured_turn<'a>(
        &'a self,
        request: AgentTurnRequest<'a>,
        _schema: Value,
    ) -> BoxFuture<'a, Result<AgentTurnOutput, AgentError>> {
        self.generate_turn(request)
    }
}
