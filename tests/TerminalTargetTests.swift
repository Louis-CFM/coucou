import Foundation

@main
struct TerminalTargetTests {
    @MainActor static func main() {
        var failures = 0
        func check(_ cond: Bool, _ msg: String) {
            if cond { print("✓ \(msg)") } else { print("✗ \(msg)"); failures += 1 }
        }

        // The session's own app wins over the fixed list
        check(TerminalTarget.pick(sessionBundleId: "com.cmuxterm.app",
                                  running: ["com.apple.Terminal", "com.cmuxterm.app"]) == "com.cmuxterm.app",
              "session app (cmux) is preferred over a running Terminal")

        // Conductor (no TERM_PROGRAM, bundle id only) goes back to Conductor
        check(TerminalTarget.pick(sessionBundleId: "com.conductor.app",
                                  running: ["com.apple.Terminal", "com.conductor.app"]) == "com.conductor.app",
              "Conductor session goes back to Conductor")
        check(!TerminalTarget.knownTerminals.contains("com.conductor.app"),
              "Conductor is not a fallback terminal")

        // VS Code integrated terminal goes back to VS Code
        check(TerminalTarget.pick(sessionBundleId: "com.microsoft.VSCode",
                                  running: ["com.microsoft.VSCode", "com.googlecode.iterm2"]) == "com.microsoft.VSCode",
              "VS Code session goes back to VS Code")

        // Session app not running → fall back to known terminals, in order
        check(TerminalTarget.pick(sessionBundleId: "com.cmuxterm.app",
                                  running: ["com.googlecode.iterm2", "com.mitchellh.ghostty"]) == "com.googlecode.iterm2",
              "falls back to the first running known terminal")

        // No bundle id → known terminals only, cmux included
        check(TerminalTarget.pick(sessionBundleId: nil, running: ["com.cmuxterm.app"]) == "com.cmuxterm.app",
              "cmux is in the fallback list")
        check(TerminalTarget.pick(sessionBundleId: "  ", running: ["dev.warp.Warp-Stable"]) == "dev.warp.Warp-Stable",
              "blank bundle id is ignored")

        // Nothing running → nil (caller opens Terminal.app as before)
        check(TerminalTarget.pick(sessionBundleId: "com.cmuxterm.app", running: []) == nil,
              "nothing running returns nil")

        // No duplicates when the session app is already a known terminal
        let c = TerminalTarget.candidates(sessionBundleId: "com.mitchellh.ghostty")
        check(c.first == "com.mitchellh.ghostty" && c.filter { $0 == "com.mitchellh.ghostty" }.count == 1,
              "session app is listed once, first")

        // herdr: only plain terminal ids reach herdr-app, as in herdr.rs
        check(Herdr.validName("t5"), "herdr terminal id t5 is accepted")
        for bad in ["", "-x", "t5;rm", "t 5", "t5\n", "é5", String(repeating: "t", count: 65)] {
            check(!Herdr.validName(bad), "herdr terminal id \(bad.debugDescription) is refused")
        }
        check(Herdr.commandArgs("t5") == ["do", "agent.focus", "--terminal", "t5"], "herdr-app focuses the pane")
        func herdr(_ s: String, _ t: String) -> [String: Any] { ["session_id": s, "herdr_terminal": t, "bundle_id": "dev.herdr.app"] }
        Herdr.observe(herdr("s1", "t5"), event: "UserPromptSubmit")
        check(Herdr.terminal(for: "s1") == "t5", "a herdr session keeps its pane")
        Herdr.observe(["session_id": "s1", "herdr_terminal": "t5", "bundle_id": "com.microsoft.VSCode"], event: "PreToolUse")
        check(Herdr.terminal(for: "s1") == nil, "an app started from a herdr pane is not a herdr session")
        Herdr.observe(herdr("s2", "t6"), event: "SessionStart")
        Herdr.observe(herdr("s2", "t6"), event: "SessionEnd")
        check(Herdr.terminal(for: "s2") == nil, "SessionEnd forgets the pane")
        for i in 0...Herdr.maxSessions { Herdr.observe(herdr("cap\(i)", "t1"), event: "PreToolUse") }
        check(Herdr.terminal(for: "cap0") == nil && Herdr.terminal(for: "cap\(Herdr.maxSessions)") == "t1",
              "the pane list is capped")

        if failures > 0 { print("\(failures) failure(s)"); exit(1) }
        print("All terminal target tests passed")
    }
}
