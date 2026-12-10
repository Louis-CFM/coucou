import CryptoKit
import Foundation
import Network
import Observation
import Security
import UIKit
import UserNotifications

// The iPhone and a Windows or Linux PC: the PC's phone link (Settings › Phone on the PC), the one
// Coucou for Android uses, spoken by this app. Protocol v1, docs/ANDROID_LINK.md: TLS on the local
// network, the PC's certificate pinned at pairing, one JSON object per line.
//
// The Mac keeps going through iCloud (PhoneLink). A PC has no iCloud, so its sessions come over the
// Wi-Fi, while the app is open (iOS doesn't keep a connection alive in the background). They join the
// Mac's in PhoneLink.sessions, so every screen, Botan and the Live Activity show them the same way.
//
// Nothing goes anywhere else: no server, no account, no telemetry. The pairing token lives in the
// Keychain, this iPhone only.

/// The PC this iPhone is paired with. The token is in the Keychain, not here.
struct PCPairing: Codable, Equatable, Sendable {
    var host: String
    var port: UInt16
    /// SHA-256 of the PC's TLS certificate, lowercase hex: the only certificate accepted.
    var fingerprint: String
    var name: String

    /// `coucou://pair?v=1&host=…&port=…&fp=…&token=…&name=…`, as the PC's QR code says it.
    static func parse(_ url: URL) -> (pairing: PCPairing, token: String)? {
        guard url.scheme?.lowercased() == "coucou", url.host?.lowercased() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ key: String) -> String? { items.first { $0.name == key }?.value }
        guard value("v") == "1",
              let host = value("host"), !host.isEmpty, host.count <= 253,
              let port = value("port").flatMap(UInt16.init), port > 0,
              let fp = value("fp")?.lowercased(), fp.count == 64, fp.allSatisfy(\.isHexDigit),
              let token = value("token"), (16...128).contains(token.count),
              token.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        let name = String((value("name") ?? "").prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
        return (PCPairing(host: host, port: port, fingerprint: fp, name: name.isEmpty ? "PC" : name), token)
    }

    private static let key = "pcPairing"

    static func load() -> PCPairing? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(PCPairing.self, from: data)
    }

    static func save(_ pairing: PCPairing?) {
        if let pairing, let data = try? JSONEncoder().encode(pairing) {
            UserDefaults.standard.set(data, forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
}

/// The pairing token, in the Keychain (this iPhone only, after the first unlock).
enum PCToken {
    private static let service = "fr.louisraille.Coucou.pc-link"
    private static let account = "token"

    static func load() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true,
                                    kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func save(_ token: String) -> Bool {
        delete()
        let item: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                   kSecAttrAccount as String: account, kSecValueData as String: Data(token.utf8),
                                   kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    static func delete() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
    }
}

/// Lines of at most 64 KiB, cut at "\n" (protocol v1).
struct PCLineReader {
    private var buffer = Data()
    static let maxLine = 64 * 1024

    /// The complete lines in what came so far; nil when a line is too long (a protocol error).
    mutating func feed(_ data: Data) -> [Data]? {
        buffer.append(data)
        var lines: [Data] = []
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<newline]
            buffer.removeSubrange(buffer.startIndex...newline)
            if line.count > Self.maxLine { return nil }
            if !line.isEmpty { lines.append(Data(line)) }
        }
        return buffer.count > Self.maxLine ? nil : lines
    }

    mutating func reset() { buffer = Data() }
}

@MainActor
@Observable
final class PCLink {
    static let shared = PCLink()

    enum State: Equatable {
        /// Not paired, or the link was stopped.
        case off
        case connecting
        case connected
        /// Waiting before trying again; the reason is in `problem`.
        case waiting
        /// The PC refused the pairing: it has to be paired again.
        case refused
    }

    private(set) var pairing: PCPairing? = PCPairing.load()
    private(set) var state: State = .off
    /// What went wrong last, in a sentence (shown in Settings and on a failed decision).
    private(set) var problem: String?
    /// The PC's name as it says it in its welcome.
    private(set) var desktopName: String?
    /// Capabilities the PC offered this time.
    private(set) var offered: Set<String> = []
    /// The PC's sessions, as the app's screens show them (PhoneLink.sessions adds them to the Mac's).
    private(set) var sessions: [SessionItem] = []
    /// A pairing link opened from the camera or pasted, waiting for "Pair" (HomeView asks).
    var pendingPairing: (pairing: PCPairing, token: String)?

    private struct Session {
        var pillId: String
        var agent: String
        var state: String
        var statusText: String
        var stepIndex: Int
        var stepCount: Int
        var updatedAt: Date
        var steps: [String]
        var finalLine: String
        var project: String
        var color: String?
    }

    private struct Approval {
        var pillId: String
        var fingerprint: String
        var tool: String
        var command: String
        var truncated: Bool
        var createdAt: Date
    }

    private struct Question {
        var pillId: String
        var fingerprint: String
        var payload: QuestionPayload
        var createdAt: Date
    }

    @ObservationIgnored private var rawSessions: [Session] = []
    @ObservationIgnored private var approvals: [String: Approval] = [:]
    @ObservationIgnored private var questions: [String: Question] = [:]
    @ObservationIgnored private var connection: NWConnection?
    @ObservationIgnored private var reader = PCLineReader()
    @ObservationIgnored private var welcomed = false
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var attempts = 0
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var pingTask: Task<Void, Never>?
    @ObservationIgnored private var expiryTask: Task<Void, Never>?
    @ObservationIgnored private var lastHeard = Date.distantPast
    @ObservationIgnored private var browser: NWBrowser?
    @ObservationIgnored private var searchFound = false
    @ObservationIgnored private var notified: Set<String> = []
    @ObservationIgnored private var background: UIBackgroundTaskIdentifier = .invalid

    /// Approvals are offered for 120 s at most (the PC lets go at 115 s).
    private static let approvalLife: TimeInterval = 120

    private init() {}

    var isPaired: Bool { pairing != nil }

    /// The name to show for the PC.
    var computerName: String { desktopName ?? pairing?.name ?? "PC" }

    // MARK: Pairing

    /// A `coucou://pair` link: kept for HomeView to confirm. False when it isn't a valid pairing link.
    func offer(_ url: URL) -> Bool {
        guard let parsed = PCPairing.parse(url) else { return false }
        pendingPairing = parsed
        return true
    }

    /// The pairing link on the clipboard (Settings › "Paste the pairing link").
    func offerFromClipboard() -> Bool {
        guard let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: text) else { return false }
        return offer(url)
    }

    /// Pairs with the PC the user confirmed, and connects.
    func confirmPairing() {
        guard let pending = pendingPairing else { return }
        let pairing = pending.pairing, token = pending.token
        pendingPairing = nil
        disconnect()
        guard PCToken.save(token) else {
            problem = "Couldn't keep the pairing code in the Keychain."
            return
        }
        PCPairing.save(pairing)
        self.pairing = pairing
        desktopName = nil
        problem = nil
        attempts = 0
        connect()
    }

    /// Forgets the PC: its token leaves the Keychain and its sessions leave the app.
    func unpair() {
        send(["type": "bye"])
        disconnect()
        PCToken.delete()
        PCPairing.save(nil)
        pairing = nil
        desktopName = nil
        problem = nil
        state = .off
        clear()
    }

    // MARK: The connection

    /// Called when the app comes to the front.
    func start() {
        guard pairing != nil, state != .refused else { return }
        if connection == nil { attempts = 0; connect() }
    }

    /// The app went to the background: iOS gives it a few seconds; the link closes after them.
    func appWentToBackground() {
        guard connection != nil, background == .invalid else { return }
        background = UIApplication.shared.beginBackgroundTask(withName: "PC link") { [weak self] in
            MainActor.assumeIsolated { self?.goToSleep() }
        }
    }

    func appCameBack() {
        endBackgroundTask()
        start()
    }

    /// The background time is over: say goodbye, keep the pairing, show nothing stale.
    private func goToSleep() {
        send(["type": "bye"])
        disconnect()
        if state != .refused { state = .off }
        clear()
        endBackgroundTask()
    }

    private func endBackgroundTask() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    private func connect(to endpoint: NWEndpoint? = nil) {
        guard let pairing, let token = PCToken.load() else {
            if self.pairing != nil { problem = "The pairing code is missing. Pair again from your PC."; state = .refused }
            return
        }
        retryTask?.cancel()
        disconnect()
        generation += 1
        let mine = generation
        state = .connecting

        // No certificate authority, no host name: exactly the certificate seen at pairing.
        let tls = Self.pinnedTLS(pairing.fingerprint)
        let tcp = NWProtocolTCP.Options()
        tcp.connectionTimeout = 5
        tcp.enableKeepalive = true
        let parameters = NWParameters(tls: tls, tcp: tcp)
        parameters.includePeerToPeer = false

        let searchable = endpoint == nil
        let target = endpoint ?? NWEndpoint.hostPort(host: NWEndpoint.Host(pairing.host),
                                                     port: NWEndpoint.Port(rawValue: pairing.port) ?? 47821)
        let connection = NWConnection(to: target, using: parameters)
        self.connection = connection
        reader.reset()
        welcomed = false
        connection.stateUpdateHandler = { [weak self] newState in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                switch newState {
                case .ready:
                    self.send(["type": "hello", "v": 1, "token": token, "device": UIDevice.current.name,
                               "caps": ["details", "answers"]])
                    self.receiveNext(generation: mine)
                case .failed(let error):
                    self.lost(reason: Self.describe(error), searchable: searchable)
                case .waiting(let error):
                    // No route yet (Wi-Fi off, local network not allowed): don't wait forever on it.
                    self.lost(reason: Self.describe(error), searchable: searchable)
                case .cancelled:
                    break
                default:
                    break
                }
            }
        }
        connection.start(queue: .main)
        // The TLS handshake and the welcome get 10 s.
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard let self, self.generation == mine, !self.welcomed else { return }
            self.lost(reason: "Your PC didn't answer.", searchable: searchable)
        }
    }

    private func receiveNext(generation mine: Int) {
        guard let connection else { return }
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                if let data, !data.isEmpty {
                    guard let lines = self.reader.feed(data) else {
                        self.lost(reason: "Your PC sent something this app doesn't understand.", searchable: false)
                        return
                    }
                    for line in lines where self.generation == mine { self.handle(line) }
                }
                guard self.generation == mine else { return }
                if isComplete || error != nil {
                    self.lost(reason: "Your PC closed the connection.", searchable: false)
                    return
                }
                self.receiveNext(generation: mine)
            }
        }
    }

    private func handle(_ line: Data) {
        guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any],
              let type = message["type"] as? String else { return }
        lastHeard = .now
        switch type {
        case "welcome":
            guard (message["v"] as? Int) == 1 else {
                problem = "Your PC speaks another version of the link. Update Coucou on the PC and Botan here."
                refuse()
                return
            }
            welcomed = true
            attempts = 0
            state = .connected
            problem = nil
            if let name = message["desktop"] as? String, !name.isEmpty { desktopName = String(name.prefix(64)) }
            offered = Set(message["caps"] as? [String] ?? [])
            startPinging()
        case "error":
            if (message["code"] as? String) == "auth" {
                problem = "Your PC refused this pairing (it was paired again, or the link was reset). Pair again from its Settings › Phone."
                refuse()
            }
        case "sessions":
            rawSessions = (message["sessions"] as? [[String: Any]] ?? []).compactMap(Self.session)
            rebuild()
        case "approval":
            guard let approval = Self.approval(message) else { return }
            approvals[approval.fingerprint] = approval
            rebuild()
            notify(approval)
        case "question":
            guard offered.contains("answers"), let question = Self.question(message) else { return }
            questions[question.fingerprint] = question
            rebuild()
        case "approvalResolved":
            guard let fingerprint = message["fingerprint"] as? String else { return }
            approvals[fingerprint] = nil
            questions[fingerprint] = nil
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [PhoneLink.approvalNotificationID(fingerprint)])
            rebuild()
        default:
            break   // pong and anything newer: ignored
        }
    }

    /// The PC refused: stop trying until the user pairs again.
    private func refuse() {
        disconnect()
        state = .refused
        clear()
    }

    /// The connection is gone: try the saved address again later, or look for the PC on this Wi-Fi.
    private func lost(reason: String, searchable: Bool) {
        guard state != .refused else { return }
        disconnect()
        problem = reason
        clear()
        guard pairing != nil, UIApplication.shared.applicationState != .background || background != .invalid else {
            state = .off
            return
        }
        // The PC may have another address on this network now: it announces itself (_coucou._tcp).
        if searchable && attempts % 2 == 0 {
            attempts += 1
            search()
            return
        }
        attempts += 1
        state = .waiting
        let delay: Double = [2, 5, 10, 20, 30][min(attempts - 1, 4)]
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard let self, !Task.isCancelled, self.state == .waiting else { return }
            self.connect()
        }
    }

    private func disconnect() {
        generation += 1
        connection?.stateUpdateHandler = nil
        connection?.cancel()
        connection = nil
        pingTask?.cancel()
        pingTask = nil
        browser?.cancel()
        browser = nil
        welcomed = false
    }

    private func clear() {
        rawSessions = []
        approvals = [:]
        questions = [:]
        rebuild()
    }

    private func send(_ object: [String: Any]) {
        guard let connection, var data = try? JSONSerialization.data(withJSONObject: object) else { return }
        data.append(0x0A)
        connection.send(content: data, completion: .contentProcessed { _ in })
    }

    /// A ping every 20 s; nothing heard for 50 s means the PC is gone.
    private func startPinging() {
        pingTask?.cancel()
        let mine = generation
        pingTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard let self, self.generation == mine, !Task.isCancelled else { return }
                if Date.now.timeIntervalSince(self.lastHeard) > 50 {
                    self.lost(reason: "Your PC stopped answering.", searchable: true)
                    return
                }
                self.send(["type": "ping"])
            }
        }
    }

    // MARK: Finding the PC again

    /// Looks for the paired PC on this Wi-Fi for 10 s: only an announcement carrying the start of its
    /// certificate's fingerprint is tried, and the connection still checks the whole certificate.
    private func search() {
        guard let pairing else { return }
        state = .connecting
        let prefix = String(pairing.fingerprint.prefix(16))
        let parameters = NWParameters()
        parameters.includePeerToPeer = false
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_coucou._tcp", domain: nil), using: parameters)
        self.browser = browser
        let mine = generation
        searchFound = false
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine, !self.searchFound else { return }
                for result in results {
                    guard case .bonjour(let txt) = result.metadata,
                          txt["fp"]?.lowercased() == prefix, (txt["v"] ?? "1") == "1" else { continue }
                    self.searchFound = true
                    self.connect(to: result.endpoint)
                    self.rememberAddress(mine: self.generation)
                    return
                }
            }
        }
        browser.start(queue: .main)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard let self, self.generation == mine, !self.searchFound else { return }
            self.browser?.cancel()
            self.browser = nil
            self.lost(reason: self.problem ?? "Your PC isn't on this Wi-Fi.", searchable: false)
        }
    }

    /// Once connected through the announcement, the PC's new address replaces the saved one.
    private func rememberAddress(mine: Int) {
        Task { [weak self] in
            for _ in 0..<20 {
                try? await Task.sleep(for: .milliseconds(500))
                guard let self, self.generation == mine else { return }
                guard self.welcomed else { continue }
                if case .hostPort(let host, let port) = self.connection?.currentPath?.remoteEndpoint,
                   var pairing = self.pairing {
                    let address: String
                    switch host {
                    case .ipv4(let ip): address = "\(ip)"
                    case .name(let name, _): address = name
                    default: return
                    }
                    pairing.host = address.components(separatedBy: "%").first ?? address
                    pairing.port = port.rawValue
                    self.pairing = pairing
                    PCPairing.save(pairing)
                }
                return
            }
        }
    }

    // MARK: Decisions and answers

    /// True when this fingerprint is waiting on the PC (PhoneLink routes the decision here).
    func owns(_ fingerprint: String) -> Bool {
        approvals[fingerprint] != nil || questions[fingerprint] != nil
    }

    /// Allow or Deny one exact request. Face ID was asked before Allow (ApprovalCard, QuickDecision),
    /// or iOS had the iPhone unlocked (a notification's Allow).
    func decide(_ decision: Decision, fingerprint: String) -> Bool {
        guard let approval = approvals[fingerprint] else {
            problem = "This request was already answered or expired on your PC."
            return false
        }
        guard state == .connected else {
            problem = "Not connected to your PC. Open Botan on the same Wi-Fi as your PC."
            return false
        }
        // The command was cut: the PC wouldn't take an Allow for text nobody saw whole.
        if decision == .allow && approval.truncated {
            problem = "This command is longer than shown: allow it on your PC."
            return false
        }
        send(["type": "decision", "fingerprint": fingerprint, "decision": decision.rawValue])
        approvals[fingerprint] = nil
        rebuild()
        return true
    }

    /// The picks for the question waiting on the PC. The owner confirms first (Face ID or passcode).
    func answer(fingerprint: String, selections: [[String]]) async -> Bool {
        guard questions[fingerprint] != nil else {
            problem = "This question was already answered or expired on your PC."
            return false
        }
        guard await OwnerCheck.confirm(reason: "Answer this question on your PC") else {
            problem = "Face ID didn't confirm. Nothing was sent."
            return false
        }
        guard state == .connected, questions[fingerprint] != nil else {
            problem = "Not connected to your PC. Open Botan on the same Wi-Fi as your PC."
            return false
        }
        send(["type": "answer", "fingerprint": fingerprint, "picks": selections])
        questions[fingerprint] = nil
        rebuild()
        return true
    }

    // MARK: What the screens show

    private func rebuild() {
        let now = Date.now
        approvals = approvals.filter { now.timeIntervalSince($0.value.createdAt) < Self.approvalLife }
        questions = questions.filter { now.timeIntervalSince($0.value.createdAt) < Self.approvalLife }
        let name = computerName
        var items: [SessionItem] = rawSessions.map { session in
            let approval = approvals.values.filter { $0.pillId == session.pillId }.max { $0.createdAt < $1.createdAt }
            let question = questions.values.filter { $0.pillId == session.pillId }.max { $0.createdAt < $1.createdAt }
            return SessionItem(pc: session.pillId, name: session.project, color: session.color,
                               state: approval != nil ? .approval : question != nil ? .question
                                   : BotState(rawValue: session.state) ?? .idle,
                               stepIndex: session.steps.isEmpty ? 0 : min(session.stepIndex, session.steps.count - 1),
                               steps: session.steps.isEmpty ? [session.statusText].filter { !$0.isEmpty } : session.steps,
                               approval: approval.map { (fingerprint: $0.fingerprint, tool: $0.tool, command: $0.command) },
                               question: question.map { (fingerprint: $0.fingerprint, payload: $0.payload) },
                               finalLine: session.finalLine, cwd: session.project,
                               updatedAt: session.updatedAt, computer: name)
        }
        // A request for a session the list doesn't have (yet): shown on its own.
        for approval in approvals.values where !rawSessions.contains(where: { $0.pillId == approval.pillId }) {
            items.append(SessionItem(pc: approval.pillId, name: "", color: nil, state: .approval, stepIndex: 0, steps: [],
                                     approval: (fingerprint: approval.fingerprint, tool: approval.tool, command: approval.command),
                                     question: nil,
                                     finalLine: "", cwd: "", updatedAt: approval.createdAt, computer: name))
        }
        let sorted = items.filter { PillCatalog.isSession($0.id) || $0.needsApproval }.sorted { $0.updatedAt > $1.updatedAt }
        if sorted != sessions {
            sessions = sorted
            PhoneLink.shared.pcSessionsChanged()
        }
        scheduleExpiry()
    }

    /// Requests leave the screen when the PC stops waiting on them, even if nothing else comes.
    private func scheduleExpiry() {
        expiryTask?.cancel()
        let dates = approvals.values.map(\.createdAt) + questions.values.map(\.createdAt)
        guard let oldest = dates.min() else { return }
        let wait = max(1, Self.approvalLife - Date.now.timeIntervalSince(oldest))
        expiryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard let self, !Task.isCancelled else { return }
            self.rebuild()
        }
    }

    /// A request that came while Botan is in the background (the few seconds iOS gives it).
    private func notify(_ approval: Approval) {
        guard !notified.contains(approval.fingerprint) else { return }
        notified.insert(approval.fingerprint)
        PhoneLink.shared.noteICloudAlert(approval.fingerprint)
        guard UIApplication.shared.applicationState != .active else { return }
        Task { [weak self] in await self?.post(approval) }
    }

    private func post(_ approval: Approval) async {
        let content = UNMutableNotificationContent()
        let agent = PillCatalog.definition(for: approval.pillId)?.name ?? "An agent"
        content.title = "\(agent) · \(computerName)"
        content.body = approval.command.isEmpty ? "An agent is waiting for your OK"
                                                : "Waiting for your OK: \(approval.command.prefix(140))"
        content.sound = PhoneSettings.sound("approval")
        content.categoryIdentifier = NotificationActions.approvalCategory
        content.userInfo = ["fingerprint": approval.fingerprint, "pillId": approval.pillId]
        let request = UNNotificationRequest(identifier: PhoneLink.approvalNotificationID(approval.fingerprint),
                                            content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    // MARK: Reading the PC's lines

    private static func date(_ value: Any?) -> Date {
        guard let ms = (value as? NSNumber)?.doubleValue, ms > 0 else { return .now }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    private static func line(_ value: Any?, _ limit: Int) -> String {
        String((value as? String ?? "").prefix(limit))
    }

    private static func session(_ raw: [String: Any]) -> Session? {
        guard let pillId = raw["pillId"] as? String, !pillId.isEmpty, pillId.count <= 64 else { return nil }
        let color = (raw["color"] as? String).flatMap { value -> String? in
            value.count == 7 && value.hasPrefix("#") && value.dropFirst().allSatisfy(\.isHexDigit) ? value : nil
        }
        // A folder name, never a path: keep the last segment, whatever came.
        let project = line(raw["project"], 200).split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        return Session(pillId: pillId, agent: line(raw["agent"], 64), state: line(raw["state"], 20),
                       statusText: line(raw["statusText"], 200),
                       stepIndex: max(0, (raw["stepIndex"] as? Int) ?? 0), stepCount: max(0, (raw["stepCount"] as? Int) ?? 0),
                       updatedAt: date(raw["updatedAt"]),
                       steps: ((raw["steps"] as? [String]) ?? []).suffix(20).map { String($0.prefix(200)) },
                       finalLine: line(raw["finalLine"], 200), project: String(project.prefix(64)), color: color)
    }

    private static func approval(_ raw: [String: Any]) -> Approval? {
        guard let pillId = raw["pillId"] as? String, !pillId.isEmpty,
              let fingerprint = raw["fingerprint"] as? String, !fingerprint.isEmpty, fingerprint.count <= 128 else { return nil }
        return Approval(pillId: pillId, fingerprint: fingerprint, tool: line(raw["tool"], 64),
                        command: line(raw["command"], 500), truncated: (raw["truncated"] as? Bool) ?? false,
                        createdAt: min(date(raw["createdAt"]), .now))
    }

    private static func question(_ raw: [String: Any]) -> Question? {
        guard let pillId = raw["pillId"] as? String, !pillId.isEmpty,
              let fingerprint = raw["fingerprint"] as? String, !fingerprint.isEmpty, fingerprint.count <= 128,
              let list = raw["questions"] as? [[String: Any]], (1...4).contains(list.count) else { return nil }
        var items: [QuestionPayload.Item] = []
        for entry in list {
            guard let text = entry["question"] as? String,
                  let options = entry["options"] as? [[String: Any]], (1...8).contains(options.count) else { return nil }
            let parsed = options.compactMap { option -> QuestionPayload.Option? in
                guard let label = option["label"] as? String, !label.isEmpty else { return nil }
                return QuestionPayload.Option(label: label, description: option["description"] as? String ?? "")
            }
            // The answer must carry the labels back exactly: a question that doesn't fit isn't offered.
            guard parsed.count == options.count, Set(parsed.map(\.label)).count == parsed.count else { return nil }
            items.append(QuestionPayload.Item(question: text, header: "", options: parsed,
                                              multiSelect: (entry["multiSelect"] as? Bool) ?? false))
        }
        return Question(pillId: pillId, fingerprint: fingerprint, payload: QuestionPayload(items: items),
                        createdAt: min(date(raw["createdAt"]), .now))
    }

    /// TLS that accepts exactly one certificate. Made outside the main actor on purpose: iOS runs the
    /// check on its own queue, and a closure made on the main actor would trap there (Swift 6 checks it).
    nonisolated static func pinnedTLS(_ pinned: String) -> NWProtocolTLS.Options {
        let tls = NWProtocolTLS.Options()
        let security = tls.securityProtocolOptions
        sec_protocol_options_set_min_tls_protocol_version(security, .TLSv12)
        sec_protocol_options_set_verify_block(security, { @Sendable _, trust, complete in
            let secTrust = sec_trust_copy_ref(trust).takeRetainedValue()
            guard let chain = SecTrustCopyCertificateChain(secTrust) as? [SecCertificate], let leaf = chain.first else {
                complete(false)
                return
            }
            let der = SecCertificateCopyData(leaf) as Data
            complete(PCLink.hex(SHA256.hash(data: der)) == pinned)
        }, DispatchQueue.global(qos: .userInitiated))
        return tls
    }

    nonisolated static func hex(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }

    private static func describe(_ error: NWError) -> String {
        switch error {
        case .tls:
            return "This isn't the PC you paired with (its certificate changed). Pair again from its Settings › Phone."
        case .posix(let code) where code == .ECONNREFUSED:
            return "Your PC's phone link is off, or Coucou isn't running on it."
        case .posix(let code) where code == .ETIMEDOUT || code == .EHOSTUNREACH || code == .ENETUNREACH:
            return "Your PC isn't reachable. Is it on the same Wi-Fi, and awake?"
        default:
            return "Couldn't reach your PC (\(error.localizedDescription))."
        }
    }
}

extension SessionItem {
    /// A session of the PC, as the app's screens expect it.
    init(pc pillId: String, name: String, color: String?, state: BotState, stepIndex: Int, steps: [String],
         approval: (fingerprint: String, tool: String, command: String)?,
         question: (fingerprint: String, payload: QuestionPayload)?,
         finalLine: String, cwd: String, updatedAt: Date, computer: String) {
        self.id = pillId
        self.name = name
        self.color = color ?? PillCatalog.definition(for: pillId)?.defaultColor ?? "#C0C4CC"
        self.state = state
        self.stepIndex = stepIndex
        self.steps = steps
        self.needsApproval = approval != nil
        self.approvalCommand = approval?.command ?? ""
        self.approvalTool = approval?.tool ?? ""
        self.approvalFingerprint = approval?.fingerprint ?? ""
        self.acceptsInstructions = false
        self.question = question?.payload.items.first?.question ?? ""
        self.questionPayload = question?.payload
        self.questionFingerprint = question?.fingerprint ?? ""
        self.finalLine = finalLine
        self.cwd = cwd
        self.updatedAt = updatedAt
        self.macName = computer
        self.pc = true
    }
}
