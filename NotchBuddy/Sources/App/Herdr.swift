import Foundation

// "Open terminal" for a session inside herdr-core: herdr selects the session's pane, then the
// existing activate code brings Herdr forward. Mirrors windows/src-tauri/src/herdr.rs.
// The relay forwards HC_TERMINAL_ID as `herdr_terminal` and sets bundle_id to dev.herdr.app.

enum Herdr {
    static let maxSessions = 64

    /// Sessions seen in herdr, by session ID. In memory only, like herdr.rs.
    @MainActor private static var panes: [(session: String, terminal: String)] = []

    /// The terminal id ends up as a process argument: only plain names, never something
    /// an argument parser would read as an option.
    static func validName(_ value: String) -> Bool {
        guard (1...64).contains(value.unicodeScalars.count), !value.hasPrefix("-") else { return false }
        return value.unicodeScalars.allSatisfy { c in
            c.isASCII && (CharacterSet.alphanumerics.contains(c) || ":._-".unicodeScalars.contains(c))
        }
    }

    static func commandArgs(_ terminal: String) -> [String] {
        ["do", "agent.focus", "--terminal", terminal]
    }

    /// Keeps or drops a session's pane from its hook events.
    @MainActor static func observe(_ payload: [String: Any], event: String) {
        guard let session = payload["session_id"] as? String, (1...128).contains(session.count) else { return }
        // Apps started from a herdr pane (`code .`) inherit HC_TERMINAL_ID but keep their own bundle id,
        // and the relay sends "" outside herdr: either way the session forgets its pane.
        let terminal = payload["bundle_id"] as? String == "dev.herdr.app" ? payload["herdr_terminal"] as? String : ""
        if event == "SessionEnd" || terminal == "" {
            panes.removeAll { $0.session == session }
            return
        }
        guard let terminal, validName(terminal) else { return }
        panes.removeAll { $0.session == session }
        panes.append((session, terminal))
        if panes.count > maxSessions { panes.removeFirst(panes.count - maxSessions) }
    }

    @MainActor static func terminal(for session: String) -> String? {
        panes.first { $0.session == session }?.terminal
    }

    /// Apps opened from Finder or the Dock get a PATH without ~/.local/bin, where herdr installs it.
    static func binary() -> URL? {
        let fm = FileManager.default
        let dirs = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
            + [fm.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path]
        return dirs.lazy
            .filter { $0.hasPrefix("/") }  // a relative PATH entry would resolve against the working directory
            .map { URL(fileURLWithPath: $0).appendingPathComponent("herdr-app") }
            .first { fm.isExecutableFile(atPath: $0.path) }
    }

    /// Asks herdr to select the session's pane. False for a session that does not run in herdr,
    /// or when herdr-app could not be started; the caller still raises the app.
    // shortcut: true once herdr-app starts, not once it succeeds, so a stale pane only shows up in
    // nb.log; wait for the exit status before raising the app if that confuses users.
    @discardableResult
    @MainActor static func focus(session: String?) -> Bool {
        guard let session, let terminal = terminal(for: session) else { return false }
        guard let bin = binary() else {
            appendAppLog("nb.log", "herdr focus \(terminal): herdr-app not found")
            return false
        }
        let process = Process()
        process.executableURL = bin
        process.arguments = commandArgs(terminal)
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { p in
            if p.terminationStatus != 0 {
                appendAppLog("nb.log", "herdr focus \(terminal): herdr-app exited \(p.terminationStatus)")
            }
        }
        do {
            try process.run()
            return true
        } catch {
            appendAppLog("nb.log", "herdr focus \(terminal) via \(bin.path) failed: \(error)")
            return false
        }
    }
}
