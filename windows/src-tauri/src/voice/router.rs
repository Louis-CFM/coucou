// Provider router for « OK Coucou »: selects the user's configured AI provider
// explicitly without silently falling back to another provider.

use crate::settings::Settings;

use super::claude_adapter::ClaudeAgentAdapter;
use super::codex_adapter::CodexAgentAdapter;
use super::local::LocalAgentAdapter;
use super::provider::{AgentError, AgentProvider, VoiceModelInfo, VoiceProviderId, VoiceReadiness};

pub struct VoiceRouter {
    local: LocalAgentAdapter,
    claude: ClaudeAgentAdapter,
    codex: CodexAgentAdapter,
}

impl Default for VoiceRouter {
    fn default() -> Self {
        Self {
            local: LocalAgentAdapter::default(),
            claude: ClaudeAgentAdapter::default(),
            codex: CodexAgentAdapter::default(),
        }
    }
}

impl VoiceRouter {
    pub fn provider_id(settings: &Settings) -> VoiceProviderId {
        VoiceProviderId::from_setting(&settings.resolved_voice_provider())
    }

    pub fn adapter(&self, id: VoiceProviderId) -> &dyn AgentProvider {
        match id {
            VoiceProviderId::Local => &self.local,
            VoiceProviderId::Claude => &self.claude,
            VoiceProviderId::Codex => &self.codex,
        }
    }

    pub fn active(&self, settings: &Settings) -> &dyn AgentProvider {
        self.adapter(Self::provider_id(settings))
    }

    pub async fn readiness(&self, settings: &Settings, live_probe: bool) -> VoiceReadiness {
        self.active(settings).check_readiness(settings, live_probe).await
    }

    pub async fn list_models(&self, settings: &Settings) -> Result<Vec<VoiceModelInfo>, AgentError> {
        self.active(settings).list_models(settings).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_selects_explicit_provider_with_no_claude_fallback() {
        let router = VoiceRouter::default();
        let mut settings = Settings::default();
        assert_eq!(VoiceRouter::provider_id(&settings), VoiceProviderId::Local);
        assert_eq!(router.active(&settings).id(), VoiceProviderId::Local);

        settings.voice_provider = "claude".into();
        assert_eq!(VoiceRouter::provider_id(&settings), VoiceProviderId::Claude);
        assert_eq!(router.active(&settings).id(), VoiceProviderId::Claude);

        settings.voice_provider = "codex".into();
        assert_eq!(VoiceRouter::provider_id(&settings), VoiceProviderId::Codex);
        assert_eq!(router.active(&settings).id(), VoiceProviderId::Codex);

        settings.voice_provider = "unknown".into();
        assert_eq!(VoiceRouter::provider_id(&settings), VoiceProviderId::Local);
    }
}
