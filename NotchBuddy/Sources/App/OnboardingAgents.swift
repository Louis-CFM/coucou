#if !APPSTORE
import Foundation

// The onboarding's screens 3 and 4: which agents live on this Mac, and how Coucou plugs into
// each of them. Every write goes through the same preview and check as Settings › Agents: the
// file is read, the change is computed, and it is written only if the file did not change since.

struct OnboardingAgent: Identifiable, Equatable {
    /// "claude", "codex"…
    let id: String
    let name: String
    /// The colour of its chip (its pill's).
    let color: String
    /// The file Coucou writes, as shown to you.
    let file: String
    /// Its pill in the island (the « try it » card comes under it).
    var pillId: String {
        id == "claude" ? "integration_claude" : "agent_" + id
    }
    /// Somewhere on this Mac (its folder, its app or its command).
    var found: Bool
    /// Coucou is already plugged in.
    var hooked: Bool
}

@MainActor
enum OnboardingAgents {
    /// In the order they are shown.
    static func detect() -> [OnboardingAgent] {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        func exists(_ path: String) -> Bool { fm.fileExists(atPath: path.hasPrefix("/") ? path : home + "/" + path) }
        // A command in one of the places installers put them (a Mac app does not see the shell's
        // PATH), node version managers included.
        var bins = ["/opt/homebrew/bin/", "/usr/local/bin/", home + "/.local/bin/", home + "/.npm-global/bin/",
                    home + "/.bun/bin/", home + "/.volta/bin/", home + "/.claude/local/"]
        for manager in [".nvm/versions/node", ".fnm/node-versions"] {
            let root = home + "/" + manager
            for v in (try? fm.contentsOfDirectory(atPath: root)) ?? [] {
                bins.append(root + "/" + v + (manager.hasPrefix(".fnm") ? "/installation/bin/" : "/bin/"))
            }
        }
        func command(_ name: String) -> Bool { bins.contains { fm.isExecutableFile(atPath: $0 + name) } }
        // Only what the agent itself leaves: its command, its app, its login or history. Never the
        // folders Coucou's own hooks create (~/.copilot/hooks, ~/.codex/hooks.json…), so hooks left
        // from an old test don't make an agent you never installed look installed.
        let list: [OnboardingAgent] = [
            .init(id: "claude", name: "Claude Code", color: "#D97757", file: "~/.claude/settings.json",
                  found: command("claude") || exists(".claude.json") || exists(".claude/projects"),
                  hooked: HookServer.claudeHooksInstalled()),
            .init(id: "codex", name: "Codex", color: "#2DD4BF", file: "~/.codex/hooks.json",
                  found: command("codex") || exists("/Applications/Codex.app") || exists(".codex/auth.json") || exists(".codex/sessions"),
                  hooked: HookServer.codexHooksInstalled()),
            .init(id: "gemini", name: "Gemini CLI", color: "#8AB4F8", file: "~/.gemini/settings.json",
                  found: command("gemini") || exists(".gemini/oauth_creds.json") || exists(".gemini/google_accounts.json"),
                  hooked: HookServer.geminiHooksInstalled()),
            .init(id: "antigravity", name: "Antigravity", color: "#E879F9", file: "~/.gemini/config/hooks.json",
                  found: exists("/Applications/Antigravity.app") || exists("Applications/Antigravity.app"),
                  hooked: HookServer.agyHooksInstalled()),
            .init(id: "copilot", name: "Copilot CLI", color: "#818CF8", file: "~/.copilot/hooks/coucou.json",
                  found: command("copilot") || exists(".copilot/config.json") || exists(".copilot/session-state"),
                  hooked: HookServer.copilotHooksInstalled()),
            .init(id: "muse", name: "Muse Code", color: "#38BDF8", file: "~/.config/muse/settings.json",
                  found: command("muse"),
                  hooked: HookServer.museHooksInstalled()),
            .init(id: "opencode", name: "OpenCode", color: "#4ADE80", file: "~/.config/opencode/plugins/coucou.js",
                  found: command("opencode") || exists(".local/share/opencode"),
                  hooked: HookServer.openCodePluginInstalled()),
            .init(id: "amp", name: "Amp", color: "#F59E0B", file: "~/.config/amp/plugins/coucou.ts",
                  found: command("amp") || exists(".local/share/amp"),
                  hooked: HookServer.ampPluginInstalled()),
            .init(id: "hermes", name: "Hermes", color: "#C084FC", file: "~/.hermes/plugins/coucou/__init__.py",
                  found: command("hermes"),
                  hooked: HookServer.hermesPluginInstalled()),
        ]
        // found first, in this order; the others after
        return list.filter(\.found) + list.filter { !$0.found }
    }

    /// What will be written for an agent: the whole new file, as Settings shows it.
    static func preview(_ id: String) throws -> String {
        let h = HookServer.shared
        switch id {
        case "claude":      return try h.previewClaudeHooks()
        case "codex":       return try h.previewCodexHooks(install: true)
        case "gemini":      return try h.previewGeminiHooks(install: true)
        case "antigravity": return try h.previewAgyHooks(install: true)
        case "copilot":     return try h.previewCopilotHooks(install: true)
        case "muse":        return try h.previewMuseHooks(install: true)
        case "opencode":    return try h.previewOpenCodePlugin(install: true)
        case "amp":         return try h.previewAmpPlugin(install: true)
        case "hermes":      return try h.previewHermesPlugin(install: true)
        default:            return ""
        }
    }

    /// Writes it: computed again just now, then written only if the file has not moved since
    /// (Claude Code's settings.json gets its dated backup first, as always).
    static func plug(_ id: String) throws {
        let h = HookServer.shared
        _ = try preview(id)
        switch id {
        case "claude":      try h.writeClaudeHooks()
        case "codex":       try h.writeCodexHooks()
        case "gemini":      try h.writeGeminiHooks()
        case "antigravity": try h.writeAgyHooks()
        case "copilot":     try h.writeCopilotHooks()
        case "muse":        try h.writeMuseHooks()
        case "opencode":    try h.writeOpenCodePlugin()
        case "amp":         try h.writeAmpPlugin()
        case "hermes":      try h.writeHermesPlugin()
        default:            break
        }
    }
}
#endif
