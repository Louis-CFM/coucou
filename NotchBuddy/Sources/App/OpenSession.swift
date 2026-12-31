import Foundation

// MARK: - OpenSession
//
// One Claude Code session open in a terminal, as `claude agents --json` lists it: that finds the
// ones started before Coucou too, which no hook has told us about yet. What a session is doing
// comes from the hooks (SessionBoard) when they have said something.
// Foundation only; tested by scripts/test-open-sessions.sh.

struct OpenSession: Identifiable, Equatable, Sendable {
    let id: String
    let pid: Int32
    let cwd: String
    let name: String
    let status: String
    /// The terminal device ("/dev/ttys003"): what tells one tab from another.
    var tty = ""
    /// The processes above it, nearest first: one of them is the app the session runs in.
    var parents: [Int32] = []
    /// Its place in `colors`, kept while it stays open.
    var color = 0

    var project: String { (cwd as NSString).lastPathComponent }
    var title: String { name.isEmpty ? project : name }

    static let colors = ["#38BDF8", "#EC4899", "#2EC4A0", "#F29B38", "#7C5CFF", "#A3E635"]

    // MARK: Reading

    /// nil when the answer isn't the list (an older Claude Code, say).
    static func parse(_ data: Data) -> [OpenSession]? {
        guard let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return nil }
        return list.compactMap { s in
            guard let id = s["sessionId"] as? String, let pid = s["pid"] as? Int else { return nil }
            return OpenSession(id: id, pid: Int32(truncatingIfNeeded: pid), cwd: s["cwd"] as? String ?? "",
                               name: s["name"] as? String ?? "", status: s["status"] as? String ?? "")
        }
    }

    /// Adds each session's terminal from `ps -axo pid=,ppid=,tty=` and drops the ones without
    /// (an editor's or the Claude app's own). A session keeps the color it had in `before`; a
    /// new one takes the first color nobody has.
    static func located(_ list: [OpenSession], ps: String, before: [OpenSession]) -> [OpenSession] {
        var table: [Int32: (parent: Int32, tty: String)] = [:]
        for line in ps.split(separator: "\n") {
            let f = line.split(separator: " ")
            guard f.count == 3, let pid = Int32(f[0]), let parent = Int32(f[1]) else { continue }
            table[pid] = (parent, String(f[2]))
        }
        let had = Dictionary(before.map { ($0.id, $0.color) }, uniquingKeysWith: { a, _ in a })
        var taken = Set(list.compactMap { had[$0.id] })
        return list.compactMap { session in
            guard let own = table[session.pid], own.tty.hasPrefix("ttys") else { return nil }
            var s = session
            s.tty = "/dev/" + own.tty
            var pid = own.parent
            while pid > 1, s.parents.count < 32, let next = table[pid] {
                s.parents.append(pid)
                pid = next.parent
            }
            s.color = had[s.id] ?? (0...).first { !taken.contains($0) }!
            taken.insert(s.color)
            return s
        }
    }

    // MARK: Showing

    /// `known` is the state the hooks last gave, `waiting` what Coucou holds a card for.
    static func state(status: String, known: BotState?, waiting: BotState?) -> BotState {
        if let waiting { return waiting }
        switch status {
        case "waiting": return .question
        case "busy":
            if let known, [.thinking, .searching, .ratelimit].contains(known) { return known }
            return .working
        default:
            if let known, [.finished, .error].contains(known) { return known }
            return .idle
        }
    }

    static let gap = 10.0

    /// The island at the notch: its usual width for one or two sessions, wider for three, its
    /// widest from four.
    static func islandWidth(count: Int, usual: Double, widest: Double) -> Double {
        max(usual, min(widest, count < 3 ? usual : count == 3 ? 840 : 1040))
    }

    /// The boxes always fill the row, four at most. With more, the next one shows its edge, so
    /// the row reads as one that scrolls.
    static func boxWidth(count: Int, row: Double) -> Double {
        let fit = max(1, min(4, Int((row + gap) / (190 + gap))))
        guard count > fit else { return (row - gap * Double(max(1, count) - 1)) / Double(max(1, count)) }
        return (row - gap * Double(fit) - 24) / Double(fit)
    }
}
