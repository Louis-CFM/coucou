import AppKit
import Combine
import Foundation

// MARK: - Android link: the bridge to the island (GitHub build)
//
// Lets Coucou for Android pair with this Mac (docs/ANDROID_LINK.md, protocol v1), the same way it
// pairs with a PC. Off by default and opt-in in Settings → Android phone. While it is off nothing
// listens, nothing is announced on the network and no timer runs. While it is on, the work is event
// driven: AppState changes (debounced) are published to the hub, and phones' lines are handled as
// they arrive. No polling anywhere.
//
// The island keeps owning the sessions and the pending request. A phone's decision goes through
// `AndroidLinkHub.decide`, which applies it only if its fingerprint is the request still pending, and
// then `AndroidLinkAppHost` answers the waiting nb-hook through `HookServer.sendApprovalDecision`,
// the very path a click on the Mac's own card takes, so that card keeps working all along.
//
// Compiled out of the App Store build: the sandbox has no server entitlement, and that build has its
// own iPhone link.

#if !APPSTORE

// MARK: Switches

/// The switches in Settings → Android phone, read again for every connection.
final class AndroidLinkDefaultsFeatures: AndroidLinkFeatures, @unchecked Sendable {
    static let detailsKey = "androidLinkDetails"
    static let answersKey = "androidLinkAnswers"
    static let usageKey = "androidLinkUsage"
    static let launchKey = "androidLinkLaunch"
    static let memoryKey = "androidLinkMemory"
    static let diffsKey = "androidLinkDiffs"
    static let recapKey = "androidLinkRecap"
    static let servicesKey = "androidLinkServices"
    static let chatKey = "androidLinkChat"

    func details() -> Bool { UserDefaults.standard.bool(forKey: Self.detailsKey) }
    func answers() -> Bool { UserDefaults.standard.bool(forKey: Self.answersKey) }
    func usage() -> Bool { UserDefaults.standard.bool(forKey: Self.usageKey) }
    func launch() -> Bool { UserDefaults.standard.bool(forKey: Self.launchKey) }
    func memory() -> Bool { UserDefaults.standard.bool(forKey: Self.memoryKey) }
    func diffs() -> Bool { UserDefaults.standard.bool(forKey: Self.diffsKey) }
    func recap() -> Bool { UserDefaults.standard.bool(forKey: Self.recapKey) }
    func services() -> [String] { UserDefaults.standard.stringArray(forKey: Self.servicesKey) ?? [] }
    func chat() -> Bool { UserDefaults.standard.bool(forKey: Self.chatKey) }
}

// MARK: Host

/// Applies a phone's decision as a click on the Mac's own card would.
final class AndroidLinkAppHost: AndroidLinkHost, @unchecked Sendable {
    func decide(requestId: String, allow: Bool) {
        Task { @MainActor in
            // Checked again on the main actor, right before answering the hook: the request must
            // still be the one on the card.
            guard let pending = AppState.shared.pendingApproval, pending.id.uuidString == requestId else {
                AndroidLinkService.log("decision arrived after the request was resolved, ignored")
                return
            }
            AndroidLinkService.log("\(allow ? "allowed" : "denied") from the Android phone: \(pending.tool)")
            HookServer.shared.sendApprovalDecision(allow ? "allow" : "deny", for: pending.id)
        }
    }

    func answer(requestId: String, picks: [[String]]) {
        Task { @MainActor in
            guard let entry = AppState.shared.waitingQuestions.first(where: { $0.id.uuidString == requestId }) else {
                AndroidLinkService.log("answer for a question no longer waiting, ignored")
                return
            }
            // Never what was picked.
            AndroidLinkService.log("answered a question from the Android phone")
            HookServer.shared.sendQuestionAnswers(
                AskQuestion.buildAnswers(questions: entry.question.questions, selections: picks), for: entry.id)
        }
    }

    func diff(pillId: String, fileId: Int, done: @escaping @Sendable ([AndroidDiffLine]?) -> Void) {
        Task { @MainActor in
            guard let file = AppState.shared.sessionDiffs[pillId]?.first(where: { $0.id == fileId }) else {
                done(nil)
                return
            }
            var lines: [AndroidDiffLine] = []
            for hunk in file.hunks {
                lines.append(AndroidDiffLine(kind: "@", text: "@@ \(hunk.newStart)"))
                for line in hunk.lines {
                    let kind = switch line.kind {
                    case .added: "+"
                    case .removed: "-"
                    case .context: " "
                    }
                    lines.append(AndroidDiffLine(kind: kind, text: line.text))
                }
                if lines.count > AndroidLinkHub.maxDiffLines { break }
            }
            done(lines)
        }
    }

    /// Where each agent's command usually lives; the app doesn't get the shell's PATH.
    func agents() -> [String] {
        let home = NSHomeDirectory()
        let folders = ["\(home)/.claude/local", "\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin",
                       "\(home)/.npm-global/bin", "\(home)/.bun/bin", "\(home)/.volta/bin", "\(home)/.cargo/bin"]
        let programs = [("claude", "claude"), ("codex", "codex"), ("cursor", "cursor-agent"), ("antigravity", "agy")]
        return programs.filter { _, program in
            folders.contains { FileManager.default.isExecutableFile(atPath: "\($0)/\(program)") }
        }.map { id, _ in id }
    }

    func launch(folder: String, prompt: String, agent: String, done: @escaping @Sendable (Bool) -> Void) {
        Task { @MainActor in
            // Never the prompt.
            AndroidLinkService.log("a task started from the Android phone (\(agent))")
            done(SessionLauncher.shared.launchFromPhone(folder: folder, prompt: prompt, agent: agent))
        }
    }

    /// The same memory as Coucou's window (brain), Claude Code sessions only. Neither the question nor
    /// what was found is logged.
    func memorySearch(query: String, done: @escaping @Sendable (AndroidMemoryAnswer) -> Void) {
        let once = AndroidLinkOnce(done)
        Task { @MainActor in
            AndroidLinkService.log("the Android phone searched the memory")
            guard query.count >= 3 else { once.call(.failed("bad_query")); return }
            // The phone gives up after 15 seconds.
            Task {
                try? await Task.sleep(for: .seconds(12))
                once.call(.failed("failed"))
            }
            do {
                let data = try await BrainRunner.shared.run(
                    ["search", "--json", "--limit", "20", "--source", "code", "--", query])
                once.call(Self.memoryAnswer(data))
            } catch BrainError.notInstalled {
                once.call(.failed("unavailable"))
            } catch {
                once.call(.failed("failed"))
            }
        }
    }

    /// brain's JSON (French field names). The id, the link and the project stay on this Mac.
    nonisolated static func memoryAnswer(_ data: Data) -> AndroidMemoryAnswer {
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return .failed("failed") }
        if let error = json["error"] as? String {
            return .failed(error == "index_missing" ? "unavailable" : error == "query_too_short" ? "bad_query" : "failed")
        }
        let results = json["results"] as? [[String: Any]] ?? []
        return .found(results.map { r in
            AndroidMemoryItem(title: r["titre"] as? String ?? "", snippet: r["extrait"] as? String ?? "",
                              date: r["date"] as? String ?? "", source: r["source"] as? String == "claude" ? "claude" : "code")
        })
    }
}

/// Calls its closure the first time only: the search's answer, or the timeout.
private final class AndroidLinkOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done: (@Sendable (AndroidMemoryAnswer) -> Void)?
    init(_ done: @escaping @Sendable (AndroidMemoryAnswer) -> Void) { self.done = done }
    func call(_ answer: AndroidMemoryAnswer) {
        lock.lock()
        let first = done
        done = nil
        lock.unlock()
        first?(answer)
    }
}

// MARK: Service

@MainActor
final class AndroidLinkService: ObservableObject {
    static let shared = AndroidLinkService()
    static let enabledKey = "androidLinkEnabled"

    @Published private(set) var running = false
    @Published private(set) var port: UInt16 = 0
    @Published private(set) var error: String?

    private var hub: AndroidLinkHub?
    private var server: AndroidLinkServer?
    private var chat: AndroidLinkChat?
    private var identity: AndroidLinkIdentity?
    private var cancellable: AnyCancellable?
    private let store = AndroidLinkKeychainStore()

    nonisolated static func log(_ message: String) {
        appendAppLog("AndroidLink.log", message)
    }

    static var isEnabled: Bool { UserDefaults.standard.bool(forKey: enabledKey) }

    /// At launch: starts only if the user turned it on.
    func startIfEnabled() {
        if Self.isEnabled { start() }
    }

    func setEnabled(_ on: Bool) {
        UserDefaults.standard.set(on, forKey: Self.enabledKey)
        if on { start() } else { stop() }
    }

    // MARK: Start and stop

    private func start() {
        guard server == nil else { return }
        guard let identity = AndroidLinkIdentity.loadOrCreate(store: store),
              let token = AndroidLinkIdentity.token(store: store) else {
            fail("no secure storage for the certificate or the pairing code")
            return
        }
        guard let secIdentity = AndroidLinkSecIdentity.make(for: identity) else {
            fail("the certificate could not be loaded")
            return
        }
        let hub = AndroidLinkHub(host: AndroidLinkAppHost())
        let server = AndroidLinkServer(hub: hub, features: AndroidLinkDefaultsFeatures(),
                                       name: AndroidLinkProtocol.computerName(), token: token)
        let chat = AndroidLinkChat(backend: AndroidLinkAppChat())
        server.chat = chat
        self.chat = chat
        server.onState = { [weak self] state in
            Task { @MainActor in self?.serverState(state) }
        }
        self.hub = hub
        self.server = server
        self.identity = identity
        error = nil
        server.start(identity: secIdentity, txt: AndroidLinkProtocol.txtRecord(fingerprint: identity.fingerprint) ?? [:])
        observe()
        Self.log("starting")
    }

    private func stop() {
        cancellable = nil
        chat?.shutdown()
        chat = nil
        server?.stop()
        server = nil
        hub = nil
        identity = nil
        AndroidLinkSecIdentity.remove()
        running = false
        port = 0
        error = nil
        Self.log("stopped")
    }

    private func fail(_ message: String) {
        error = message
        running = false
        Self.log("could not start: \(message)")
    }

    private func serverState(_ state: AndroidLinkServer.State) {
        guard server != nil else { return }
        switch state {
        case .ready(let p):
            port = p
            running = true
            error = nil
            Self.log("listening on port \(p)")
            publish()
        case .failed(let message):
            // Nothing is left half running: the listener is gone, so is everything else.
            stop()
            fail(message)
        }
    }

    // MARK: Pairing

    /// The pairing link for this Mac, or nil while the link is not running.
    func pairingLink() -> String? {
        guard running, let identity, let server, let host = AndroidLinkNetwork.lanAddress() else { return nil }
        return AndroidLinkProtocol.pairingLink(host: host, port: port, fingerprint: identity.fingerprint,
                                               token: server.currentToken, name: AndroidLinkProtocol.computerName())
    }

    /// A new pairing code: the phone that held the old one is locked out and disconnected.
    func pairAgain() {
        guard let server, let hub, let token = AndroidLinkIdentity.newToken(store: store) else { return }
        server.replaceToken(token)
        hub.kickAll(code: "auth", message: "unpaired")
        Self.log("paired again")
    }

    /// A switch changed: phones reconnect once, to be told what is offered now.
    func switchesChanged() {
        if !AndroidLinkDefaultsFeatures().chat() { chat?.shutdown() }
        hub?.kickAll(code: "closed", message: "settings changed")
    }

    // MARK: From the island to the phones

    /// Event driven: the island's state changes, debounced, are published. Nothing else wakes this up.
    private func observe() {
        let s = AppState.shared
        let sources: [AnyPublisher<Void, Never>] = [
            s.$tasks.map { _ in () }.eraseToAnyPublisher(),
            s.$pendingApproval.map { _ in () }.eraseToAnyPublisher(),
            s.$waitingQuestions.map { _ in () }.eraseToAnyPublisher(),
            s.$claudePlanUsage.map { _ in () }.eraseToAnyPublisher(),
            s.$codexPlanUsage.map { _ in () }.eraseToAnyPublisher(),
            SessionLauncher.shared.$projects.map { _ in () }.eraseToAnyPublisher(),
            // The outfit is a preference, not part of AppState.
            NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification)
                .map { _ in () }.eraseToAnyPublisher(),
        ]
        // @Published sends before the property changes: the debounce lets the value settle, and it is read back.
        cancellable = Publishers.MergeMany(sources)
            .debounce(for: .milliseconds(150), scheduler: RunLoop.main)
            .sink { [weak self] in
                MainActor.assumeIsolated { self?.publish() }
            }
    }

    private func publish() {
        guard let hub else { return }
        let state = AppState.shared
        let now = AndroidLinkProtocol.nowMs()
        // The demo is not real: nothing of it leaves the Mac.
        let demo = DemoEngine.shared.isActive
        let sessions = demo ? [] : Self.sessions(from: state.tasks)
        let approval = demo ? nil : state.pendingApproval.flatMap(Self.approval(from:))
        hub.publish(sessions: sessions, approval: approval, now: now)
        hub.publishQuestion(demo ? nil : Self.question(from: state.waitingQuestions), now: now)
        hub.publishUsage(Self.usage(claude: state.claudePlanUsage, codex: state.codexPlanUsage))
        hub.publishProjects(demo ? [] : SessionLauncher.shared.projects)
        hub.publishOutfit(Outfit.stored.rawValue)
        chat?.publishModel(demo ? nil : AndroidLinkAppChat.currentModel(state))
        hub.publishRecap(demo ? nil : Self.recap(hideProject: state.recapHideProjects))
        hub.publishServices(demo ? [] : Self.serviceCards(from: state))
    }

    // MARK: Mapping (AppState → the phone's picture)

    /// One session per agent pill, as the iPhone gets them: services (Stripe, GitHub…) and chat providers are not sessions.
    static func sessions(from tasks: [AgentTask]) -> [AndroidSessionIn] {
        tasks.filter { $0.source != .n8n && PillCatalog.isSession($0.id) }
            .map { task in
                let current = task.steps.indices.contains(task.stepIndex) ? task.steps[task.stepIndex] : (task.steps.last ?? "")
                return AndroidSessionIn(
                    pillId: task.id, agent: task.name, state: task.state.rawValue, statusText: current,
                    stepIndex: task.stepIndex, stepCount: task.steps.count,
                    steps: task.steps, finalLine: task.finalLine, project: task.sessionCwd, color: task.color,
                    files: (AppState.shared.sessionDiffs[task.id] ?? []).map {
                        AndroidFileIn(id: $0.id, name: $0.name, added: $0.added, removed: $0.removed,
                                      tooLarge: $0.tooLarge, isNew: $0.isNewFile)
                    })
            }
    }

    /// The request on the card. Its queue id is the request id, so asking for the same command twice
    /// gives two different fingerprints, and a late decision for the first can never answer the second.
    static func approval(from info: ApprovalInfo) -> AndroidApprovalIn? {
        guard !info.isPretend else { return nil }
        return AndroidApprovalIn(requestId: info.id.uuidString, sessionId: info.sessionId, pillId: info.pillId,
                                 tool: info.tool, command: info.command)
    }

    /// The first waiting question that fits what a phone can show whole; the others stay on the Mac.
    static func question(from waiting: [QueuedQuestion]) -> AndroidQuestionIn? {
        for entry in waiting {
            let items = entry.question.questions.map { item in
                AndroidQuestionItemIn(question: item.question,
                                      options: item.options.map { AndroidOptionIn(label: $0.label, description: $0.description) },
                                      multiSelect: item.multiSelect)
            }
            if AndroidLinkHub.fitsTheLimits(items) {
                return AndroidQuestionIn(requestId: entry.id.uuidString, sessionId: entry.sessionId, pillId: entry.displayPill, questions: items)
            }
        }
        return nil
    }

    /// The last completed week, as the recap card on the Mac shows it.
    static func recap(hideProject: Bool) -> AndroidRecapIn? {
        guard let w = RecapStore.shared.weeklySummary() else { return nil }
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.dateFormat = "yyyy-MM-dd"
        return AndroidRecapIn(week: date.string(from: w.weekStart), minutes: w.totalMinutes, sessions: w.sessionCount,
                              files: w.filesChanged, added: w.linesAdded, removed: w.linesRemoved,
                              commands: w.commandsRun, allowed: w.permissionsAllowed, denied: w.permissionsDenied,
                              topAgent: w.topAgent, project: hideProject ? nil : w.topProject)
    }

    /// One card per service that has data. Only what docs/ANDROID_LINK.md lists: no customer, address,
    /// subject, link, repository or error text.
    static func serviceCards(from s: AppState) -> [AndroidServiceCard] {
        let relative = RelativeDateTimeFormatter()
        relative.unitsStyle = .abbreviated
        // Whole minutes, so a card does not change (and is not sent again) every second.
        let now = Date(timeIntervalSince1970: (Date().timeIntervalSince1970 / 60).rounded(.down) * 60)
        func ago(_ d: Date) -> String { relative.localizedString(for: min(d, now), relativeTo: now) }
        func money(_ cents: Int, _ code: String) -> String { String(format: "%.2f %@", Double(cents) / 100, code.uppercased()) }
        var cards: [AndroidServiceCard] = []
        if s.stripeLoaded {
            cards.append(AndroidServiceCard(
                id: "integration_stripe", title: "Stripe", headline: money(s.stripeBalance, s.stripeCurrency), reason: "Payments",
                items: s.stripePayments.prefix(3).map {
                    .init(label: $0.isSuccess ? "Paid" : "Failed", detail: "\(money($0.amount, $0.currency)) · \(ago($0.createdAt))")
                }))
        }
        if let pulse = s.githubPulse {
            let n = pulse.myPRs.count
            cards.append(AndroidServiceCard(id: "integration_github", title: "GitHub",
                                            headline: "\(n) open pull request\(n == 1 ? "" : "s")"))
        }
        if let latest = s.vercelDeployments.first {
            cards.append(AndroidServiceCard(
                id: "integration_vercel", title: "Vercel", headline: latest.isSuccess ? "Ready" : "Failed", reason: "Deployments",
                items: s.vercelDeployments.prefix(3).map {
                    .init(label: $0.projectName, detail: "\($0.isSuccess ? "ready" : "failed") · \(ago($0.createdAt))")
                }))
        }
        if let latest = s.n8nRuns.first {
            cards.append(AndroidServiceCard(id: "integration_n8n", title: "n8n",
                                            headline: latest.success ? "Succeeded" : "Failed", reason: latest.workflow))
        }
        if !s.resendEmails.isEmpty {
            cards.append(AndroidServiceCard(
                id: "integration_resend", title: "Resend",
                headline: s.resendTotal.map { "\($0) emails" } ?? "Emails",
                items: s.resendEmails.prefix(3).map {
                    .init(label: $0.lastEvent, detail: ago($0.createdAt))
                }))
        }
        if s.notionLoaded {
            let pages = s.notionPages.sorted { $0.lastEditedAt > $1.lastEditedAt }
            cards.append(AndroidServiceCard(
                id: "integration_notion", title: "Notion", headline: "\(pages.count) recent pages",
                items: pages.prefix(3).map { .init(label: $0.title, detail: ago($0.lastEditedAt)) }))
        }
        if s.calcomLoaded {
            let upcoming = s.calcomBookings.filter { $0.endTime > now && $0.isActive }.sorted { $0.startTime < $1.startTime }
            let time = Date.FormatStyle(date: .abbreviated, time: .shortened)
            cards.append(AndroidServiceCard(
                id: "integration_calcom", title: "Cal.com",
                headline: upcoming.first.map { $0.startTime.formatted(time) } ?? "No upcoming call",
                items: upcoming.prefix(3).map { .init(label: $0.title, detail: $0.startTime.formatted(time)) }))
        }
        return cards
    }

    static func usage(claude: PlanUsage?, codex: CodexPlanUsage?) -> AndroidUsageIn? {
        func ms(_ d: Date) -> UInt64 { UInt64(max(0, d.timeIntervalSince1970 * 1000)) }
        func window(_ w: PlanWindow?) -> AndroidUsageWindowIn? {
            w.map { AndroidUsageWindowIn(usedPct: $0.usedPct, resetsAt: ms($0.resetsAt)) }
        }
        let c = claude.map { AndroidUsagePlanIn(fiveHour: window($0.fiveHour), sevenDay: window($0.sevenDay), updatedAt: ms($0.updatedAt)) }
        let x = codex.map {
            AndroidUsagePlanIn(fiveHour: window($0.fiveHour), sevenDay: window($0.sevenDay), plan: $0.planType,
                               resetCredits: $0.resetCredits, updatedAt: ms($0.updatedAt))
        }
        return (c == nil && x == nil) ? nil : AndroidUsageIn(claude: c, codex: x)
    }
}

// MARK: Network

enum AndroidLinkNetwork {
    /// This Mac's address on the local network: the one the system would use to reach the outside.
    /// Connecting a UDP socket sends nothing; it only makes the system pick the interface.
    static func lanAddress() -> String? {
        let fd = socket(AF_INET, SOCK_DGRAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var remote = sockaddr_in()
        remote.sin_family = sa_family_t(AF_INET)
        remote.sin_port = UInt16(9).bigEndian
        guard inet_pton(AF_INET, "192.0.2.1", &remote.sin_addr) == 1 else { return nil }
        let connected = withUnsafePointer(to: &remote) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard connected == 0 else { return nil }
        var local = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let named = withUnsafeMutablePointer(to: &local) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) }
        }
        guard named == 0 else { return nil }
        var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
        var address = local.sin_addr
        guard inet_ntop(AF_INET, &address, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil else { return nil }
        let text = String(cString: buffer)
        return text == "0.0.0.0" ? nil : text
    }
}

#endif
