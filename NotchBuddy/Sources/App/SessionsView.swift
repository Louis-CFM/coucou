#if !APPSTORE
import AppKit
import SwiftUI

// MARK: - Reading the open sessions

/// The Claude Code sessions open in a terminal. Read only while the Sessions view shows.
@MainActor
final class OpenSessions: ObservableObject {
    static let shared = OpenSessions()
    /// The island's width for them, read by islandSize.
    nonisolated(unsafe) static var width = IslandConst.expandedWidth

    @Published private(set) var list: [OpenSession] = []
    /// False until the first answer, so an empty row is not said too early.
    @Published private(set) var loaded = false

    func refresh() async {
        let before = list
        guard let claude = CLILocator.shared.path(.claude) else { loaded = true; return }
        let next = await Task.detached { () -> [OpenSession]? in
            guard let found = Self.run(claude, ["agents", "--json"]).flatMap(OpenSession.parse),
                  let ps = Self.run("/bin/ps", ["-axo", "pid=,ppid=,tty="]) else { return nil }
            return OpenSession.located(found, ps: String(decoding: ps, as: UTF8.self), before: before)
        }.value
        guard !Task.isCancelled else { return }
        loaded = true
        guard let next, next != list else { return }
        withAnimation(.spring(response: 0.5, dampingFraction: 0.72)) { list = next }
        resize()
    }

    /// The island follows the number of boxes (at the notch: islandSize keeps a corner's width).
    func resize() {
        let widest = IslandWindowController.panelFrame.width - 2 * IslandPlacement.side
        let width = OpenSession.islandWidth(count: list.count, usual: IslandConst.expandedWidth, widest: widest)
        guard width != Self.width else { return }
        Self.width = width
        NotificationCenter.default.post(name: .islandResize, object: nil)
    }

    /// Brings the session's own tab forward in Terminal; elsewhere, the app it runs in.
    func open(_ session: OpenSession) {
        let app = session.parents.lazy.compactMap { NSRunningApplication(processIdentifier: $0) }
            .first { $0.bundleIdentifier != nil && $0.activationPolicy == .regular }
        guard app?.bundleIdentifier == "com.apple.Terminal" else {
            TerminalTarget.activate(sessionBundleId: app?.bundleIdentifier)
            return
        }
        Task {
            let found = await Task.detached {
                Self.run("/usr/bin/osascript", ["-e", Self.selectTab, session.tty])
            }.value
            // Automation refused, or the tab is gone: Terminal at least.
            if found.map({ String(decoding: $0, as: UTF8.self) }) != "done\n" {
                TerminalTarget.activate(sessionBundleId: "com.apple.Terminal")
            }
        }
    }

    private nonisolated static let selectTab = """
        on run argv
            with timeout of 5 seconds
                tell application id "com.apple.Terminal"
                    repeat with w in windows
                        try
                            repeat with t in tabs of w
                                if tty of t is item 1 of argv then
                                    set miniaturized of w to false
                                    set selected of t to true
                                    set index of w to 1
                                    activate
                                    return "done"
                                end if
                            end repeat
                        end try
                    end repeat
                end tell
            end timeout
        end run
        """

    /// What the tool prints, nil when it fails or takes too long.
    private nonisolated static func run(_ tool: String, _ arguments: [String]) -> Data? {
        let process = Process(), out = Pipe()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = arguments
        // An npm install of Claude Code is a Node script: Node sits next to it, or in the usual folders.
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = [(tool as NSString).deletingLastPathComponent, "/opt/homebrew/bin", "/usr/local/bin",
                       env["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        guard (try? process.run()) != nil else { return nil }
        let killer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 8, execute: killer)
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        killer.cancel()
        return process.terminationStatus == 0 ? data : nil
    }
}

// MARK: - Sessions side by side

/// Every open Claude Code session in one row, a box each. A click opens its terminal.
struct SessionsView: View {
    @ObservedObject var state: AppState
    @ObservedObject private var sessions = OpenSessions.shared
    @Environment(\.islandViewActive) private var active

    var body: some View {
        GeometryReader { geo in
            if sessions.list.isEmpty {
                CardBackground(wash: nil) {
                    if sessions.loaded {
                        Text("sessions.empty")
                            .font(.system(size: 12))
                            .foregroundColor(Color(hex: "#8E939C"))
                    }
                }
            } else {
                let width = OpenSession.boxWidth(count: sessions.list.count, row: geo.size.width)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: OpenSession.gap) {
                        ForEach(sessions.list) { session in
                            SessionBox(session: session, known: HookServer.shared.known(session: session.id))
                                .frame(width: max(0, width))
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            }
        }
        // Only while it shows: nothing runs behind another view or a folded island.
        .task(id: active) {
            guard active else { return }
            sessions.resize()
            while !Task.isCancelled {
                await sessions.refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }
}

private struct SessionBox: View {
    let session: OpenSession
    let known: HookServer.KnownSession
    @State private var hovered = false

    var body: some View {
        let color = OpenSession.colors[session.color % OpenSession.colors.count]
        let state = OpenSession.state(status: session.status, known: known.state, waiting: known.waiting)
        Button { OpenSessions.shared.open(session) } label: {
            CardBackground(wash: nil) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 7) {
                        MiniBotCanvasView(task: AgentTask(id: session.id, name: session.title, color: color,
                                                          state: state, steps: [], source: .claudeCode))
                            .frame(width: 22 / 0.6, height: 22 / 0.6)
                            .frame(width: 22, height: 22)
                            .accessibilityHidden(true)
                        Text(verbatim: session.title)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(Color(hex: "#F5F6F8"))
                            .lineLimit(1)
                    }
                    HStack(spacing: 5) {
                        Circle().fill(Color(hex: SessionLinesView.color(state))).frame(width: 5, height: 5)
                        Text(Self.label(state))
                            .foregroundColor(Color(hex: "#C5C8CD"))
                            .layoutPriority(1)
                        if session.title != session.project {
                            Text(verbatim: session.project).foregroundColor(Color(hex: "#6B7079"))
                        }
                    }
                    .font(.system(size: 11))
                    .lineLimit(1)
                    Text(verbatim: known.text)
                        .font(.system(size: 11))
                        .foregroundColor(Color(hex: "#8E939C"))
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .overlay(RoundedRectangle(cornerRadius: 20)
                .strokeBorder(Color(hex: color).opacity(hovered ? 1 : 0.55), lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 20))
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .animation(.easeOut(duration: 0.12), value: hovered)
    }

    static func label(_ state: BotState) -> LocalizedStringKey {
        switch state {
        case .approval, .question:     return "sessions.waiting"
        case .error, .ratelimit:       return "sessions.failed"
        case .finished:                return "sessions.done"
        case .idle, .sleeping, .dizzy: return "sessions.ready"
        default:                       return "sessions.working"
        }
    }
}
#endif
