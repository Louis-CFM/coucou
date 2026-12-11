import CryptoKit
import Foundation

// MARK: - Android link: what the phone is told, and what it may decide
//
// The hub holds the last list of sessions, the one permission request and the one
// question still waiting, as the island publishes them. It knows nothing about
// sockets or AppState: connections subscribe to it, and a decision from a phone goes
// back to the app through `AndroidLinkHost`. That keeps every rule of
// docs/ANDROID_LINK.md testable without a window, exactly as the Rust `hub.rs` does.
//
// The rules that matter:
//   * a phone decision is applied only if its fingerprint is the one of the request that is
//     *still* pending (same session, tool, command and request);
//   * only one decision is ever applied per request;
//   * a request older than 115 s is dismissed, whatever the phone says;
//   * a command cut to 500 characters can be denied from the phone, never allowed;
//   * nothing here can block the agent: the Mac's own card keeps working, and a phone that never
//     answers changes nothing.

// MARK: What the island publishes

struct AndroidSessionIn: Equatable, Sendable {
    var pillId: String
    var agent: String
    var state: String = "idle"
    var statusText: String = ""
    var stepIndex: Int = 0
    var stepCount: Int = 0
    /// Details, sent only to phones that asked for and were offered `details`.
    var steps: [String] = []
    var finalLine: String? = nil
    /// The folder the session runs in; only its last segment is ever kept.
    var project: String? = nil
    var color: String? = nil
    /// The files the session changed, newest last; only phones with `diffs` hear of them.
    var files: [AndroidFileIn] = []
}

struct AndroidFileIn: Equatable, Sendable {
    var id: Int
    /// A name or a path: only its last part is ever kept.
    var name: String
    var added: Int
    var removed: Int
    var tooLarge: Bool = false
    var isNew: Bool = false
}

/// One line of a diff: `+`, `-`, a space (context) or `@` (a hunk starts).
struct AndroidDiffLine: Equatable, Sendable {
    var kind: String
    var text: String
}

/// The last completed week, in numbers (cap `recap`). `project` is a folder name.
struct AndroidRecapIn: Equatable, Sendable {
    var week: String
    var minutes = 0
    var sessions = 0
    var files = 0
    var added = 0
    var removed = 0
    var commands = 0
    var allowed = 0
    var denied = 0
    var topAgent: String? = nil
    var project: String? = nil
}

/// A read-only card of a service pill (cap `services`).
struct AndroidServiceCard: Equatable, Sendable {
    var id: String
    var title: String
    var headline: String
    var reason: String = ""
    var items: [Item] = []

    struct Item: Equatable, Sendable {
        var label: String
        var detail: String
    }
}

/// The permission request waiting on the island.
struct AndroidApprovalIn: Equatable, Sendable {
    var requestId: String
    var sessionId: String
    var pillId: String
    var tool: String
    var command: String
}

struct AndroidOptionIn: Equatable, Sendable {
    var label: String
    var description: String = ""
}

struct AndroidQuestionItemIn: Equatable, Sendable {
    var question: String
    var options: [AndroidOptionIn]
    var multiSelect: Bool = false
}

/// The question Claude Code is waiting on, as the island has it (cap `answers`).
struct AndroidQuestionIn: Equatable, Sendable {
    var requestId: String
    var sessionId: String
    var pillId: String
    var questions: [AndroidQuestionItemIn]
}

struct AndroidUsageWindowIn: Equatable, Sendable {
    var usedPct: Double
    var resetsAt: UInt64
}

struct AndroidUsagePlanIn: Equatable, Sendable {
    var fiveHour: AndroidUsageWindowIn? = nil
    var sevenDay: AndroidUsageWindowIn? = nil
    var plan: String? = nil
    var resetCredits: Int? = nil
    var updatedAt: UInt64? = nil
}

/// What the island's Claude and Codex pills show (cap `usage`).
struct AndroidUsageIn: Equatable, Sendable {
    var claude: AndroidUsagePlanIn? = nil
    var codex: AndroidUsagePlanIn? = nil
}

/// What a connection may have been offered.
struct AndroidLinkCaps: Equatable, Sendable {
    var details = false
    var answers = false
    var usage = false
    var launch = false
    /// The agent picker; only ever with `launch`.
    var launchAgents = false
    var memory = false
    var prefs = false
    var diffs = false
    var recap = false
    /// The services the user ticked; empty means `services` is not offered.
    var services: [String] = []
    var chat = false

    /// The `caps` of the welcome line, in the Rust order; empty means the field is left out.
    var offered: [String] {
        var list: [String] = []
        if chat { list.append("chat") }
        if details { list.append("details") }
        if answers { list.append("answers") }
        if prefs { list.append("prefs") }
        if diffs { list.append("diffs") }
        if usage { list.append("usage") }
        if recap { list.append("recap") }
        if !services.isEmpty { list.append("services") }
        if launch { list.append("launch") }
        if launch && launchAgents { list.append("launchAgents") }
        if memory { list.append("memory") }
        return list
    }
}

/// What reaches a connection's writer.
enum AndroidLinkOut: Equatable, Sendable {
    /// One JSON line, without its newline.
    case line(String)
    /// Tell the phone why, then close.
    case close(code: String, message: String)
}

/// How a decision gets back to the agent. The app's implementation answers the waiting
/// nb-hook exactly as a click on the island would, only for the request still pending.
protocol AndroidLinkHost: AnyObject, Sendable {
    func decide(requestId: String, allow: Bool)
    /// A phone answered a question: one list of labels per question, in order, already checked against
    /// the question's options. Only called for the question still pending; the app builds the agent's
    /// `{question: label}` shape with the island's own `AskQuestion.buildAnswers`.
    func answer(requestId: String, picks: [[String]])
    /// The agents installed on this Mac, by their wire ids.
    func agents() -> [String]
    /// A phone started a task: open a terminal in `folder` (one of the published projects) with
    /// `agent`. `done(false)` when no terminal could be opened.
    func launch(folder: String, prompt: String, agent: String, done: @escaping @Sendable (Bool) -> Void)
    /// A phone searched the memory. Answered once, on any thread.
    func memorySearch(query: String, done: @escaping @Sendable (AndroidMemoryAnswer) -> Void)
    /// The lines of a changed file, or nil when the island no longer has it.
    func diff(pillId: String, fileId: Int, done: @escaping @Sendable ([AndroidDiffLine]?) -> Void)
}

/// A host that offers neither starting tasks nor the memory.
extension AndroidLinkHost {
    func agents() -> [String] { [] }
    func launch(folder: String, prompt: String, agent: String, done: @escaping @Sendable (Bool) -> Void) { done(false) }
    func memorySearch(query: String, done: @escaping @Sendable (AndroidMemoryAnswer) -> Void) { done(.failed("unavailable")) }
    func diff(pillId: String, fileId: Int, done: @escaping @Sendable ([AndroidDiffLine]?) -> Void) { done(nil) }
}

/// One thing the memory found: nothing else of a conversation reaches the phone.
struct AndroidMemoryItem: Equatable, Sendable {
    var title: String
    var snippet: String
    var date: String
    /// `code` (a Claude Code session) or `claude` (a Claude conversation).
    var source: String
}

enum AndroidMemoryAnswer: Equatable, Sendable {
    case found([AndroidMemoryItem])
    /// A short reason: `unavailable`, `bad_query` or `failed`.
    case failed(String)
}

/// What became of a decision from a phone.
enum AndroidLinkOutcome: Equatable, Sendable {
    case applied
    /// Not the pending request (another command, or already answered).
    case noMatch
    /// The request was pending but is older than the TTL.
    case late
    /// Neither `allow` nor `deny`, or picks that do not match the question.
    case invalid
    /// `allow` for a request whose command was cut to fit the phone: refused, the request stays pending.
    case tooLong
}

/// A subscriber's way out: true when the line was taken, false when the phone cannot keep up
/// (it is then dropped and closes, and reconnects to a fresh picture).
typealias AndroidLinkSender = @Sendable (AndroidLinkOut) -> Bool

final class AndroidLinkHub: @unchecked Sendable {
    private struct Session: Equatable {
        var pillId: String
        var agent: String
        var state: String
        var statusText: String
        var stepIndex: Int
        var stepCount: Int
        var updatedAt: UInt64
        var steps: [String]
        var finalLine: String?
        var project: String?
        var color: String?
        var files: [AndroidFileIn]

        func sameContent(as other: Session) -> Bool {
            var a = self, b = other
            a.updatedAt = 0; b.updatedAt = 0
            return a == b
        }
    }

    private struct Approval {
        var requestId: String
        var fingerprint: String
        var pillId: String
        var tool: String
        var command: String
        /// The command was longer than `maxCommandChars` and the phone is shown only the start.
        var truncated: Bool
        var createdAt: UInt64
    }

    private struct Question {
        var requestId: String
        var fingerprint: String
        var pillId: String
        var items: [AndroidQuestionItemIn]
        var createdAt: UInt64
    }

    private struct Project: Equatable {
        var id: String
        var name: String
        var path: String
    }

    private struct Sub {
        let id: UInt64
        let send: AndroidLinkSender
        let caps: AndroidLinkCaps
    }

    private let host: AndroidLinkHost
    private let lock = NSLock()
    private var sessions: [Session] = []
    private var approval: Approval?
    private var question: Question?
    /// The last `usage` line (nil: the island has nothing to say).
    private var usage: String?
    private var subs: [Sub] = []
    private var nextSub: UInt64 = 0
    /// The projects a phone may start a task in. The paths never leave this Mac.
    private var projects: [Project] = []
    private let projectSalt = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) })
    private var launchIds: [String] = []
    private var launches: [UInt64] = []
    private var memoryAsks: [UInt64] = []
    private var memoryBusy = false
    private var outfit: String?
    private var recap: AndroidRecapIn?
    private var cards: [AndroidServiceCard] = []
    private var diffAsks: [UInt64: [UInt64]] = [:]

    init(host: AndroidLinkHost) {
        self.host = host
    }

    // MARK: Publishing

    /// The island's current picture. Sends the phones only what changed.
    func publish(sessions incoming: [AndroidSessionIn], approval incomingApproval: AndroidApprovalIn?, now: UInt64) {
        lock.lock(); defer { lock.unlock() }
        let P = AndroidLinkProtocol.self
        var next: [Session] = []
        for s in incoming.filter({ !$0.pillId.isEmpty }).prefix(P.maxSessions) {
            var fresh = Session(
                pillId: s.pillId,
                agent: P.clip(s.agent, 64),
                state: P.states.contains(s.state) ? s.state : "idle",
                statusText: P.clip(s.statusText, P.maxTextChars),
                stepIndex: s.stepIndex,
                stepCount: s.stepCount,
                updatedAt: now,
                steps: P.cleanSteps(s.steps),
                finalLine: s.finalLine.map { P.clip($0, P.maxTextChars) }.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 },
                project: s.project.flatMap(P.projectName),
                color: s.color.flatMap { P.isColor($0) ? $0 : nil },
                files: Self.cleanFiles(s.files))
            if let old = sessions.first(where: { $0.pillId == fresh.pillId }), old.sameContent(as: fresh) {
                fresh.updatedAt = old.updatedAt
            }
            next.append(fresh)
        }
        if next != sessions {
            sessions = next
            broadcastSessions()
        }

        // The pending request: a new one replaces the old, none retracts it.
        let same: Bool
        switch (approval, incomingApproval) {
        case (let a?, let b?): same = a.requestId == b.requestId
        case (nil, nil): same = true
        default: same = false
        }
        if same { return }
        if let old = approval {
            approval = nil
            broadcast(Self.resolvedLine(old.fingerprint))
        }
        if let a = incomingApproval, !a.requestId.isEmpty {
            let tool = P.clip(a.tool, 64)
            let truncated = P.length(a.command) > P.maxCommandChars
            let command = P.clip(a.command, P.maxCommandChars)
            let fresh = Approval(
                requestId: a.requestId,
                fingerprint: P.fingerprint(pillId: a.pillId, sessionId: a.sessionId, tool: tool, command: command, inputKey: a.requestId),
                pillId: a.pillId, tool: tool, command: command, truncated: truncated, createdAt: now)
            approval = fresh
            broadcast(Self.approvalLine(fresh))
        }
    }

    /// The question the island shows, or nil when none waits. Only phones with `answers` hear of it.
    func publishQuestion(_ incoming: AndroidQuestionIn?, now: UInt64) {
        lock.lock(); defer { lock.unlock() }
        let usable = incoming.flatMap { !$0.requestId.isEmpty && Self.fitsTheLimits($0.questions) ? $0 : nil }
        let same: Bool
        switch (question, usable) {
        case (let a?, let b?): same = a.requestId == b.requestId
        case (nil, nil): same = true
        default: same = false
        }
        if same { return }
        if let old = question {
            question = nil
            broadcast(Self.resolvedLine(old.fingerprint), onlyTo: { $0.answers })
        }
        if let q = usable {
            let texts = q.questions.map(\.question).joined(separator: "\n")
            let fresh = Question(
                requestId: q.requestId,
                fingerprint: AndroidLinkProtocol.fingerprint(pillId: q.pillId, sessionId: q.sessionId, tool: "AskUserQuestion",
                                                             command: texts, inputKey: q.requestId),
                pillId: q.pillId, items: q.questions, createdAt: now)
            question = fresh
            broadcast(Self.questionLine(fresh), onlyTo: { $0.answers })
        }
    }

    /// The plan usage. Only phones with `usage` hear of it; a change with nothing usable left is sent as a
    /// bare `{"type":"usage"}`, which makes the phone remove its panel.
    func publishUsage(_ incoming: AndroidUsageIn?) {
        lock.lock(); defer { lock.unlock() }
        let next = incoming.flatMap(Self.usageLine)
        if next == usage { return }
        usage = next
        broadcast(next ?? AndroidLinkProtocol.json(["type": "usage"]), onlyTo: { $0.usage })
    }

    // MARK: Subscribers

    /// Registers a connection that has authenticated. It is sent what brings it up to date: the
    /// sessions, then the request still waiting, the question (with `answers`) and the usage (with `usage`).
    @discardableResult
    func subscribe(caps: AndroidLinkCaps, now: UInt64, send: @escaping AndroidLinkSender) -> UInt64 {
        lock.lock(); defer { lock.unlock() }
        expire(now: now)
        let id = nextSub
        nextSub += 1
        _ = send(.line(Self.sessionsLine(sessions, details: caps.details, diffs: caps.diffs)))
        if let a = approval { _ = send(.line(Self.approvalLine(a))) }
        if caps.answers, let q = question { _ = send(.line(Self.questionLine(q))) }
        if caps.usage, let u = usage { _ = send(.line(u)) }
        if caps.prefs, let o = outfit { _ = send(.line(Self.prefsLine(o))) }
        if caps.recap, let r = recap { _ = send(.line(Self.recapLine(r, details: caps.details))) }
        if let line = Self.servicesLine(cards, ticked: caps.services), !Self.visible(cards, caps.services).isEmpty {
            _ = send(.line(line))
        }
        if caps.launch { _ = send(.line(Self.projectsLine(projects, agents: agentList()))) }
        subs.append(Sub(id: id, send: send, caps: caps))
        return id
    }

    func unsubscribe(_ id: UInt64) {
        lock.lock(); defer { lock.unlock() }
        subs.removeAll { $0.id == id }
    }

    /// Unpaired or switched off: every connection is told and closed.
    func kickAll(code: String, message: String) {
        lock.lock()
        let gone = subs
        subs = []
        lock.unlock()
        for s in gone { _ = s.send(.close(code: code, message: message)) }
    }

    var clients: Int {
        lock.lock(); defer { lock.unlock() }
        return subs.count
    }

    // MARK: Decisions

    /// A phone's answer. Applied only for the request that is still pending.
    func decide(fingerprint: String, decision: String, now: UInt64) -> AndroidLinkOutcome {
        let allow: Bool
        switch decision {
        case "allow": allow = true
        case "deny": allow = false
        default: return .invalid
        }
        lock.lock()
        guard let a = approval, AndroidLinkProtocol.constantEq(a.fingerprint, fingerprint) else {
            lock.unlock()
            return .noMatch
        }
        // A command the phone could not show in full is never allowed from the phone, whatever the phone says.
        if allow && a.truncated {
            lock.unlock()
            return .tooLong
        }
        // Taken in every case: a request is answered once, or dismissed.
        approval = nil
        broadcast(Self.resolvedLine(a.fingerprint))
        let late = Self.age(now, since: a.createdAt) > AndroidLinkProtocol.approvalTTLms
        lock.unlock()
        if late { return .late }
        // Outside the lock: the host answers the agent and touches the island.
        host.decide(requestId: a.requestId, allow: allow)
        return .applied
    }

    /// A phone's answer to the question that is still pending. `picks` has one list of labels per question,
    /// in order. Applied only if every label is exactly one of that question's options, one label for a
    /// single choice and at least one (each at most once) for a multiple choice; anything else changes nothing.
    func answer(fingerprint: String, picks: [[String]], now: UInt64) -> AndroidLinkOutcome {
        lock.lock()
        guard let q = question, AndroidLinkProtocol.constantEq(q.fingerprint, fingerprint) else {
            lock.unlock()
            return .noMatch
        }
        guard Self.picksMatch(q.items, picks: picks) else {
            lock.unlock()
            return .invalid
        }
        question = nil
        broadcast(Self.resolvedLine(q.fingerprint), onlyTo: { $0.answers })
        let late = Self.age(now, since: q.createdAt) > AndroidLinkProtocol.approvalTTLms
        lock.unlock()
        if late { return .late }
        host.answer(requestId: q.requestId, picks: picks)
        return .applied
    }

    // MARK: Starting a task (cap `launch`)

    static let maxProjects = 10
    static let maxPromptChars = 4000
    static let launchesPerWindow = 6
    static let launchWindowMs: UInt64 = 10 * 60 * 1000
    static let rememberedLaunchIds = 32
    static let launchAgentIds = ["claude", "codex", "cursor", "antigravity"]

    /// The folders sessions ran in, most recent first, as full paths. Phones that have `launch` get the
    /// folder's name and an id each.
    func publishProjects(_ paths: [String]) {
        var next: [Project] = []
        for path in paths {
            if next.count >= Self.maxProjects { break }
            guard !path.isEmpty, path.unicodeScalars.count <= 1024,
                  !path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
                  let name = AndroidLinkProtocol.projectName(path) else { continue }
            var salted = projectSalt
            salted.append(Data(path.utf8))
            let id = AndroidLinkProtocol.hex(Array(SHA256.hash(data: salted)).prefix(8))
            if next.contains(where: { $0.id == id }) { continue }
            next.append(Project(id: id, name: name, path: path))
        }
        let agents = agentList()
        lock.lock(); defer { lock.unlock() }
        if next == projects { return }
        projects = next
        broadcast(Self.projectsLine(next, agents: agents), onlyTo: { $0.launch })
    }

    /// A phone asks for a new task. Only a phone that has `launch` is heard; it is always answered with
    /// a `launchResult`. `enabled` is the user's switch as it is right now.
    func launch(sub: UInt64, id: String, project: String, prompt: String, agent: String?, enabled: Bool, now: UInt64) {
        guard Self.isLaunchId(id) else { return }   // nothing to answer to
        let text = Self.cleanLine(prompt)
        let wanted = agent ?? "claude"
        lock.lock()
        guard subs.contains(where: { $0.id == sub && $0.caps.launch }), !launchIds.contains(id) else {
            lock.unlock()
            return
        }
        launchIds.append(id)
        if launchIds.count > Self.rememberedLaunchIds { launchIds.removeFirst() }
        launches.removeAll { Self.age(now, since: $0) >= Self.launchWindowMs }
        var refused: String?
        var folder = ""
        if !enabled {
            refused = "off"
        } else if text.isEmpty {
            refused = "empty"
        } else if text.unicodeScalars.count > Self.maxPromptChars {
            refused = "too_long"
        } else if !Self.launchAgentIds.contains(wanted) {
            refused = "unknown_agent"
        } else if let found = projects.first(where: { AndroidLinkProtocol.constantEq($0.id, project) }) {
            if launches.count >= Self.launchesPerWindow {
                refused = "rate"
            } else {
                launches.append(now)
                folder = found.path
            }
        } else {
            refused = "unknown_project"
        }
        lock.unlock()
        if let refused {
            reply(to: sub, Self.launchResultLine(id, refused: refused))
            return
        }
        // Outside the lock: the host opens the terminal.
        host.launch(folder: folder, prompt: text, agent: wanted) { [weak self] ok in
            self?.reply(to: sub, Self.launchResultLine(id, refused: ok ? nil : "failed"))
        }
    }

    // MARK: Searching the memory (cap `memory`)

    static let maxMemoryQueryChars = 200
    static let maxMemoryItems = 20
    static let maxMemorySnippetChars = 240
    static let maxMemoryTitleChars = 120
    static let memorySearchesPerMinute = 10

    /// A phone searches the memory. Read only. Only a phone that has `memory` is heard; it is always
    /// answered with a `memoryResults`.
    func memorySearch(sub: UInt64, id: String, query: String, enabled: Bool, now: UInt64) {
        guard Self.isRequestId(id) else { return }
        let text = Self.cleanLine(query)
        lock.lock()
        guard subs.contains(where: { $0.id == sub && $0.caps.memory }) else {
            lock.unlock()
            return
        }
        memoryAsks.removeAll { Self.age(now, since: $0) >= 60_000 }
        var refused: String?
        if !enabled {
            refused = "off"
        } else if text.isEmpty || text.unicodeScalars.count > Self.maxMemoryQueryChars {
            refused = "bad_query"
        } else if memoryAsks.count >= Self.memorySearchesPerMinute {
            refused = "rate"
        } else if memoryBusy {
            refused = "busy"
        } else {
            memoryAsks.append(now)
            memoryBusy = true
        }
        lock.unlock()
        if let refused {
            reply(to: sub, Self.memoryLine(id, .failed(refused)))
            return
        }
        host.memorySearch(query: text) { [weak self] answer in
            guard let self else { return }
            self.lock.lock()
            self.memoryBusy = false
            self.lock.unlock()
            self.reply(to: sub, Self.memoryLine(id, answer))
        }
    }

    /// One line to the phone that asked, if it is still there.
    private func reply(to sub: UInt64, _ line: String) {
        lock.lock(); defer { lock.unlock() }
        guard let found = subs.first(where: { $0.id == sub }) else { return }
        if !found.send(.line(line)) { subs.removeAll { $0.id == sub } }
    }

    /// `claude` always, then the installed agents that are known, in the phone's order, each once.
    private func agentList() -> [String] {
        let installed = host.agents()
        return Self.launchAgentIds.filter { $0 == "claude" || installed.contains($0) }
    }

    /// Control characters become spaces, then trimmed.
    static func cleanLine(_ s: String) -> String {
        String(String.UnicodeScalarView(s.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : $0 }))
            .trimmingCharacters(in: .whitespaces)
    }

    static func isLaunchId(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.count <= 64
            && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    static func isRequestId(_ id: String) -> Bool {
        !id.isEmpty && id.utf8.count <= 64 && id.utf8.allSatisfy { $0 > 0x20 && $0 < 0x7F }
    }

    private static func projectsLine(_ projects: [Project], agents: [String]) -> String {
        AndroidLinkProtocol.json(["type": "projects", "projects": projects.map { ["id": $0.id, "name": $0.name] }, "agents": agents])
    }

    private static func launchResultLine(_ id: String, refused: String?) -> String {
        var v: [String: Any] = ["type": "launchResult", "id": id, "ok": refused == nil]
        if let refused { v["reason"] = refused }
        return AndroidLinkProtocol.json(v)
    }

    static func memoryLine(_ id: String, _ answer: AndroidMemoryAnswer) -> String {
        switch answer {
        case .failed(let reason):
            return AndroidLinkProtocol.json(["type": "memoryResults", "id": id, "ok": false, "items": [Any](), "error": reason])
        case .found(let found):
            func oneLine(_ s: String, _ max: Int) -> String {
                let words = cleanLine(s).split(separator: " ").joined(separator: " ")
                return AndroidLinkProtocol.clip(words, max)
            }
            let items: [[String: String]] = found
                .filter { $0.source == "code" || $0.source == "claude" }
                .map { item in
                    let date = String(item.date.prefix(10))
                    let isDate = date.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"#, options: .regularExpression) != nil
                    return ["title": oneLine(item.title, maxMemoryTitleChars),
                            "snippet": oneLine(item.snippet, maxMemorySnippetChars),
                            "date": isDate ? date : "", "source": item.source]
                }
                .filter { !($0["title"] ?? "").isEmpty || !($0["snippet"] ?? "").isEmpty }
            return AndroidLinkProtocol.json(["type": "memoryResults", "id": id, "ok": true, "items": Array(items.prefix(maxMemoryItems))])
        }
    }

    // MARK: Mochi's outfit (cap `prefs`)

    static let outfits = ["auto", "none", "partyHat", "beanie", "crown", "sunglasses", "roundGlasses", "bow", "scarf",
                          "witchHat", "pumpkin", "santaHat", "bunnyEars"]

    func publishOutfit(_ value: String) {
        guard Self.outfits.contains(value) else { return }
        lock.lock(); defer { lock.unlock() }
        if value == outfit { return }
        outfit = value
        broadcast(Self.prefsLine(value), onlyTo: { $0.prefs })
    }

    private static func prefsLine(_ outfit: String) -> String {
        AndroidLinkProtocol.json(["type": "prefs", "outfit": outfit])
    }

    // MARK: File changes (cap `diffs`)

    static let maxFiles = 20
    static let maxDiffLines = 200
    static let diffLinesPerPart = 100
    static let maxDiffLineChars = 400
    static let diffAsksPerTenSeconds = 20

    /// The newest files, each by its name only.
    static func cleanFiles(_ files: [AndroidFileIn]) -> [AndroidFileIn] {
        files.suffix(maxFiles).map { file in
            var clean = file
            let last = file.name.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? "file"
            clean.name = AndroidLinkProtocol.clip(cleanLine(last), 80)
            clean.added = max(0, file.added)
            clean.removed = max(0, file.removed)
            return clean
        }
    }

    private static func fileJSON(_ f: AndroidFileIn) -> [String: Any] {
        var v: [String: Any] = ["id": f.id, "name": f.name, "added": f.added, "removed": f.removed]
        if f.tooLarge { v["tooLarge"] = true }
        if f.isNew { v["isNew"] = true }
        return v
    }

    /// A phone asks for the lines of one file. Only a phone with `diffs` is heard.
    func getDiff(sub: UInt64, pillId: String, fileId: Int, now: UInt64) {
        lock.lock()
        guard subs.contains(where: { $0.id == sub && $0.caps.diffs }) else {
            lock.unlock()
            return
        }
        var asks = (diffAsks[sub] ?? []).filter { Self.age(now, since: $0) < 10_000 }
        guard asks.count < Self.diffAsksPerTenSeconds else {
            lock.unlock()
            return
        }
        asks.append(now)
        diffAsks[sub] = asks
        let file = sessions.first(where: { $0.pillId == pillId })?.files.first(where: { $0.id == fileId })
        lock.unlock()
        guard let file else {
            for line in Self.diffMessages(pillId: pillId, file: AndroidFileIn(id: fileId, name: "", added: 0, removed: 0), lines: nil) {
                reply(to: sub, line)
            }
            return
        }
        host.diff(pillId: pillId, fileId: fileId) { [weak self] lines in
            for line in Self.diffMessages(pillId: pillId, file: file, lines: lines) { self?.reply(to: sub, line) }
        }
    }

    /// At most 200 lines of at most 400 characters, in parts of 100. nil: the island no longer has it.
    static func diffMessages(pillId: String, file: AndroidFileIn, lines: [AndroidDiffLine]?) -> [String] {
        let all = file.tooLarge ? [] : (lines ?? [])
        let kept: [[String]] = all.prefix(maxDiffLines).map { line in
            let kind = ["+", "-", " ", "@"].contains(line.kind) ? line.kind : " "
            return [kind, AndroidLinkProtocol.clip(line.text, maxDiffLineChars)]
        }
        var parts: [[[String]]] = stride(from: 0, to: kept.count, by: diffLinesPerPart).map {
            Array(kept[$0 ..< min($0 + diffLinesPerPart, kept.count)])
        }
        if parts.isEmpty { parts = [[]] }
        return parts.enumerated().map { index, part in
            AndroidLinkProtocol.json([
                "type": "diff", "pillId": pillId, "fileId": file.id, "name": file.name, "added": file.added,
                "removed": file.removed, "tooLarge": file.tooLarge, "gone": lines == nil && !file.tooLarge,
                "truncated": all.count > maxDiffLines, "part": index, "parts": parts.count, "lines": part,
            ])
        }
    }

    // MARK: Weekly recap (cap `recap`)

    /// nil: nothing to show, the phone removes its card.
    func publishRecap(_ next: AndroidRecapIn?) {
        lock.lock(); defer { lock.unlock() }
        if next == recap { return }
        recap = next
        if let next {
            broadcast(Self.recapLine(next, details: true), onlyTo: { $0.recap && $0.details })
            broadcast(Self.recapLine(next, details: false), onlyTo: { $0.recap && !$0.details })
        } else {
            broadcast(AndroidLinkProtocol.json(["type": "recap"]), onlyTo: { $0.recap })
        }
    }

    /// Counts only; the project's folder name only for a phone that is shown session details.
    static func recapLine(_ r: AndroidRecapIn, details: Bool) -> String {
        func count(_ n: Int) -> Int { max(0, n) }
        var v: [String: Any] = ["type": "recap", "week": r.week, "minutes": min(10_080, count(r.minutes)),
                                "sessions": count(r.sessions), "files": count(r.files), "added": count(r.added),
                                "removed": count(r.removed), "commands": count(r.commands),
                                "allowed": count(r.allowed), "denied": count(r.denied)]
        if let agent = r.topAgent {
            let clean = String(agent.filter { $0.isLetter || $0.isNumber || " -._".contains($0) }.prefix(24))
            if !clean.isEmpty { v["topAgent"] = clean }
        }
        if details, let project = r.project.flatMap(AndroidLinkProtocol.projectName) { v["project"] = project }
        return AndroidLinkProtocol.json(v)
    }

    // MARK: Service cards (cap `services`)

    static let serviceIds = ["integration_stripe", "integration_github", "integration_vercel", "integration_n8n",
                             "integration_resend", "integration_notion", "integration_calcom"]

    func publishServices(_ next: [AndroidServiceCard]) {
        lock.lock(); defer { lock.unlock() }
        if next == cards { return }
        let old = cards
        cards = next
        subs.removeAll { s in
            guard !s.caps.services.isEmpty,
                  Self.visible(old, s.caps.services) != Self.visible(next, s.caps.services),
                  let line = Self.servicesLine(next, ticked: s.caps.services) else { return false }
            return !s.send(.line(line))
        }
    }

    /// The cards this phone may see: ticked, known, once each.
    static func visible(_ cards: [AndroidServiceCard], _ ticked: [String]) -> [AndroidServiceCard] {
        var seen: Set<String> = []
        return cards.filter { serviceIds.contains($0.id) && ticked.contains($0.id) && seen.insert($0.id).inserted }
    }

    static func servicesLine(_ cards: [AndroidServiceCard], ticked: [String]) -> String? {
        guard !ticked.isEmpty else { return nil }
        func one(_ s: String, _ max: Int) -> String { AndroidLinkProtocol.clip(cleanLine(s), max) }
        let list: [[String: Any]] = visible(cards, ticked).map { card in
            var v: [String: Any] = ["id": card.id, "title": one(card.title, 24), "headline": one(card.headline, 40),
                                    "items": card.items.prefix(3).map { ["label": one($0.label, 60), "detail": one($0.detail, 60)] }]
            let reason = one(card.reason, 80)
            if !reason.isEmpty { v["reason"] = reason }
            return v
        }
        return AndroidLinkProtocol.json(["type": "services", "services": list])
    }

    // MARK: Rules (pure, for the tests)

    static func fitsTheLimits(_ items: [AndroidQuestionItemIn]) -> Bool {
        let P = AndroidLinkProtocol.self
        guard !items.isEmpty, items.count <= P.maxQuestions else { return false }
        return items.allSatisfy { item in
            let labels = item.options.map(\.label)
            return !item.question.trimmingCharacters(in: .whitespaces).isEmpty
                && P.length(item.question) <= P.maxQuestionChars
                && !labels.isEmpty && labels.count <= P.maxOptions
                && labels.allSatisfy { !$0.trimmingCharacters(in: .whitespaces).isEmpty && P.length($0) <= P.maxLabelChars }
                && item.options.allSatisfy { P.length($0.description) <= P.maxDescriptionChars }
                // two options with the same label could not be told apart in an answer
                && Set(labels).count == labels.count
        }
    }

    /// One list per question; each label one of that question's (exact, case-sensitive), once; one label for a
    /// single choice, one or more for a multiple choice.
    static func picksMatch(_ items: [AndroidQuestionItemIn], picks: [[String]]) -> Bool {
        guard picks.count == items.count else { return false }
        for (item, chosen) in zip(items, picks) {
            if chosen.isEmpty || chosen.count > item.options.count || (!item.multiSelect && chosen.count != 1) { return false }
            var seen: Set<String> = []
            for label in chosen {
                guard item.options.contains(where: { $0.label == label }), !seen.contains(label) else { return false }
                seen.insert(label)
            }
        }
        return true
    }

    /// Milliseconds since `since`, 0 when the clock went backwards.
    static func age(_ now: UInt64, since: UInt64) -> UInt64 {
        now >= since ? now - since : 0
    }

    // MARK: Lines

    private func broadcast(_ line: String, onlyTo wants: (AndroidLinkCaps) -> Bool = { _ in true }) {
        subs.removeAll { s in wants(s.caps) && !s.send(.line(line)) }
    }

    /// Every phone gets the picture it asked for: the v1 line, or the one with details.
    private func broadcastSessions() {
        var lines: [Int: String] = [:]
        subs.removeAll { s in
            let key = (s.caps.details ? 1 : 0) + (s.caps.diffs ? 2 : 0)
            let line: String
            if let known = lines[key] { line = known } else {
                line = Self.sessionsLine(sessions, details: s.caps.details, diffs: s.caps.diffs)
                lines[key] = line
            }
            return !s.send(.line(line))
        }
    }

    private func expire(now: UInt64) {
        if let q = question, Self.age(now, since: q.createdAt) > AndroidLinkProtocol.approvalTTLms {
            question = nil
            broadcast(Self.resolvedLine(q.fingerprint), onlyTo: { $0.answers })
        }
        if let a = approval, Self.age(now, since: a.createdAt) > AndroidLinkProtocol.approvalTTLms {
            approval = nil
            broadcast(Self.resolvedLine(a.fingerprint))
        }
    }

    private static func sessionJSON(_ s: Session) -> [String: Any] {
        ["pillId": s.pillId, "agent": s.agent, "state": s.state, "statusText": s.statusText,
         "stepIndex": s.stepIndex, "stepCount": s.stepCount, "updatedAt": s.updatedAt]
    }

    /// The v1 line, or the one with `steps`, `finalLine`, `project` and `color` where there is something to
    /// say. Steps are dropped from the oldest first (and then from all sessions) until the line fits the budget.
    private static func sessionsLine(_ sessions: [Session], details: Bool, diffs: Bool) -> String {
        var keep = AndroidLinkProtocol.maxSteps
        while true {
            let list: [[String: Any]] = sessions.map { s in
                var v = sessionJSON(s)
                if details {
                    let steps = Array(s.steps.suffix(keep))
                    if !steps.isEmpty { v["steps"] = steps }
                    if let l = s.finalLine { v["finalLine"] = l }
                    if let p = s.project { v["project"] = p }
                    if let c = s.color { v["color"] = c }
                }
                if diffs && !s.files.isEmpty { v["files"] = s.files.map(fileJSON) }
                return v
            }
            let line = AndroidLinkProtocol.json(["type": "sessions", "sessions": list])
            if !details || line.utf8.count <= AndroidLinkProtocol.detailsLineBudget || keep == 0 { return line }
            keep /= 2
        }
    }

    private static func approvalLine(_ a: Approval) -> String {
        AndroidLinkProtocol.json(["type": "approval", "pillId": a.pillId, "fingerprint": a.fingerprint, "tool": a.tool,
                                  "command": a.command, "truncated": a.truncated, "createdAt": a.createdAt])
    }

    private static func resolvedLine(_ fingerprint: String) -> String {
        AndroidLinkProtocol.json(["type": "approvalResolved", "fingerprint": fingerprint])
    }

    private static func questionLine(_ q: Question) -> String {
        let questions: [[String: Any]] = q.items.map { item in
            ["question": item.question, "multiSelect": item.multiSelect,
             "options": item.options.map { ["label": $0.label, "description": $0.description] }]
        }
        return AndroidLinkProtocol.json(["type": "question", "pillId": q.pillId, "fingerprint": q.fingerprint,
                                         "createdAt": q.createdAt, "questions": questions])
    }

    private static func windowJSON(_ w: AndroidUsageWindowIn) -> [String: Any]? {
        guard w.usedPct.isFinite, w.resetsAt > 0 else { return nil }
        return ["pct": Int(min(100, max(0, w.usedPct)).rounded()), "resetsAt": w.resetsAt]
    }

    private static func planJSON(_ p: AndroidUsagePlanIn) -> [String: Any]? {
        var v: [String: Any] = [:]
        if let w = p.fiveHour.flatMap(windowJSON) { v["fiveHour"] = w }
        if let w = p.sevenDay.flatMap(windowJSON) { v["sevenDay"] = w }
        // A plan with no usable window is left out.
        if v.isEmpty { return nil }
        if let c = p.resetCredits { v["resetCredits"] = min(99, max(0, c)) }
        // "plus", "pro", "max 5x": ASCII letters, digits, spaces and dashes only, short.
        if let plan = p.plan {
            let clean = String(plan.filter { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == " " || $0 == "-" }.prefix(20))
                .trimmingCharacters(in: .whitespaces)
            if !clean.isEmpty { v["plan"] = clean }
        }
        if let t = p.updatedAt, t > 0 { v["updatedAt"] = t }
        return v
    }

    /// nil when neither plan has a usable window (the phone is then told so with a bare line).
    static func usageLine(_ u: AndroidUsageIn) -> String? {
        var v: [String: Any] = ["type": "usage"]
        if let c = u.claude.flatMap(planJSON) { v["claude"] = c }
        if let c = u.codex.flatMap(planJSON) { v["codex"] = c }
        return v.count > 1 ? AndroidLinkProtocol.json(v) : nil
    }
}
