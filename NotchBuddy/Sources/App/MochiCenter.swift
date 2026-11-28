#if !APPSTORE
import AppKit
import CoreServices
import SwiftUI

// When a Mochi finishes on its own (its scheduled run, started by launchd while Coucou may be
// anywhere), Mochi says so in the notch: who finished, the first line of what it wrote, Read.
// Watching costs nothing at rest: FSEvents wakes Coucou only when brain writes in
// ~/CoucouBrain/.state/mochis/.

@MainActor
final class MochiCenter: ObservableObject {
    static let shared = MochiCenter()

    struct Finished: Equatable {
        let id: String
        let name: String
        let preview: String
        let file: String
    }

    /// The finished run the notch card shows.
    @Published private(set) var finished: Finished?

    private var stream: FSEventStreamRef?
    private static let lastSeenKey = "mochiLastSeenRun"
    private static var brain: URL { URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("CoucouBrain") }
    private static var runsDir: URL { brain.appendingPathComponent(".state/mochis") }

    func start() {
        guard stream == nil else { return }
        let dir = Self.runsDir
        // brain creates it on the first run; created empty here so it can be watched from now on
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        check(announce: false)   // runs already there are not news
        let callback: FSEventStreamCallback = { _, _, _, _, _, _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { MochiCenter.shared.check(announce: true) } }
        }
        guard let s = FSEventStreamCreate(nil, callback, nil, [dir.path] as CFArray,
                                          FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 2.0,
                                          FSEventStreamCreateFlags(kFSEventStreamCreateFlagNoDefer)) else { return }
        FSEventStreamSetDispatchQueue(s, DispatchQueue.main)
        FSEventStreamStart(s)
        stream = s
    }

    /// The last run of each Mochi: a scheduled one that went well and wasn't seen yet → the card.
    func check(announce: Bool) {
        var seen = UserDefaults.standard.dictionary(forKey: Self.lastSeenKey) as? [String: String] ?? [:]
        let dirs = (try? FileManager.default.contentsOfDirectory(at: Self.runsDir, includingPropertiesForKeys: nil)) ?? []
        var fresh: (id: String, t: String, file: String)?
        for dir in dirs {
            let id = dir.lastPathComponent
            guard let text = try? String(contentsOf: dir.appendingPathComponent("runs.jsonl"), encoding: .utf8),
                  let line = text.split(separator: "\n").last,
                  let run = try? JSONDecoder().decode(BrainMochiRun.self, from: Data(line.utf8)) else { continue }
            if let last = seen[id], last >= run.t { continue }
            seen[id] = run.t
            if run.status == "ok", run.trigger == "schedule", let file = run.file, run.t > (fresh?.t ?? "") {
                fresh = (id, run.t, file)
            }
        }
        UserDefaults.standard.set(seen, forKey: Self.lastSeenKey)
        guard announce, let fresh else { return }
        finished = Finished(id: fresh.id, name: Self.name(of: fresh.id), preview: Self.preview(of: fresh.file), file: fresh.file)
        tryShow(attempts: 20)
    }

    /// Not over an approval, a question or a card being used: it waits its turn.
    private func tryShow(attempts: Int) {
        let s = AppState.shared
        let busy = s.pendingApproval != nil || s.pendingQuestion != nil || s.view == .greeting
            || (s.mode == .expanded && s.view != .mochi)
        if busy {
            if attempts > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.tryShow(attempts: attempts - 1) }
            }
            return
        }
        NotificationCenter.default.post(name: .hookExpand, object: IslandView.mochi)
        NotificationCenter.default.post(name: .triggerEmote, object: BotEmote.proud)
        SoundEngine.shared.play("pop")
    }

    func read() {
        finished = nil
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
        FlowHubController.shared.show(.mochisResults)
    }

    func later() {
        finished = nil
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
    }

    // MARK: Reading brain's files

    /// The Mochi's name, from its file's frontmatter (`name: …`).
    private static func name(of id: String) -> String {
        let file = brain.appendingPathComponent("mochis/\(id).md")
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return id }
        for line in text.split(separator: "\n").prefix(30) where line.hasPrefix("name:") {
            return line.dropFirst(5).trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        }
        return id
    }

    /// The first line worth reading of the result: not a title, not a rule, without Markdown marks.
    private static func preview(of file: String) -> String {
        guard let text = try? String(contentsOfFile: file, encoding: .utf8) else { return "" }
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") || line.allSatisfy({ "-*_".contains($0) }) { continue }
            return line
                .replacingOccurrences(of: #"^([-*>]|\d+\.)\s*"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: "**", with: "")
                .replacingOccurrences(of: "`", with: "")
        }
        return ""
    }
}

// MARK: - Notch card

struct MochiResultCardView: View {
    @ObservedObject private var center = MochiCenter.shared

    var body: some View {
        ZStack {
            CardBackground(wash: .indigo)
            VStack(alignment: .leading, spacing: 6) {
                if let f = center.finished {
                    Text(String(format: String(localized: "mochi.card.title %@"), f.name))
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(Color(hex: "#F1F2F4"))
                        .lineLimit(1)
                    Text(verbatim: f.preview)
                        .font(.system(size: 11))
                        .foregroundColor(Color(hex: "#8E939C"))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        PrimaryButton(verbatim: String(localized: "mochi.card.read")) { center.read() }
                        SecondaryButton(verbatim: String(localized: "mochi.card.later")) { center.later() }
                    }
                    .padding(.top, 2)
                }
            }
            .padding(.leading, 116)
            .padding(.trailing, 16)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
#endif
