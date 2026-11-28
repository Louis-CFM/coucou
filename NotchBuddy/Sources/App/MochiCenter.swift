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
        /// Its skin: the Mochi in the notch takes its colour and outfit, the card its light.
        let color: String
        let outfit: String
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
        let fm = Self.frontmatter(of: fresh.id)
        finished = Finished(id: fresh.id, name: fm["name"] ?? fresh.id, preview: Self.preview(of: fresh.file), file: fresh.file,
                            color: fm["color"].flatMap { $0.range(of: #"^#[0-9a-fA-F]{6}$"#, options: .regularExpression) != nil ? $0 : nil } ?? "#22D3EE",
                            outfit: fm["outfit"] ?? "none")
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
        close()
        FlowHubController.shared.show(.mochisResults)
    }

    func later() { close() }

    /// The island folds first; the card and Mochi's borrowed skin go once it is out of sight.
    private func close() {
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
        let shown = finished
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            if self?.finished == shown { self?.finished = nil }
        }
    }

    // MARK: Reading brain's files

    /// The Mochi's settings, from its file's frontmatter (`name: …`, `color: …`, `outfit: …`).
    private static func frontmatter(of id: String) -> [String: String] {
        let file = brain.appendingPathComponent("mochis/\(id).md")
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return [:] }
        var out: [String: String] = [:]
        for (i, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if line.hasPrefix("---") { if i > 0 { break } else { continue } }
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].trimmingCharacters(in: .whitespaces)
            out[key] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        }
        return out
    }

    /// What the card says of the result: its first lines worth reading (no titles, no rules),
    /// without Markdown marks, joined until there is a sentence's worth (a lone "Botan" says nothing).
    static func preview(of file: String) -> String {
        guard let text = try? String(contentsOfFile: file, encoding: .utf8) else { return "" }
        var parts: [String] = []
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") || line.allSatisfy({ "-*_=".contains($0) }) { continue }
            let clean = line
                .replacingOccurrences(of: #"^([-*+>]|\d+[.)])\s*"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"[*`]"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"\[([^\]]+)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
            guard clean.contains(where: \.isLetter) else { continue }
            parts.append(clean)
            if parts.joined(separator: " ").count >= 70 || parts.count == 3 { break }
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Notch card

struct MochiResultCardView: View {
    @ObservedObject private var center = MochiCenter.shared

    var body: some View {
        ZStack {
            CardBackground(wash: .custom(Color(hex: center.finished?.color ?? "#6366F1").opacity(0.5)))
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
            .padding(.top, 12)      // the title sat a little high with two lines under it
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
#endif
