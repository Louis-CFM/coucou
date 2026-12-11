#if !APPSTORE
import AppKit
import Foundation
import Observation

// MARK: - Your Mochis on Telegram
//
// Mochis → Telegram: you make a bot with @BotFather and paste its token (kept in the Keychain).
// Coucou then asks Telegram for new messages (a long poll, nothing open on this Mac) and only
// ever answers one chat: the one that sent `/start <code>` with the code the page shows. Every
// other chat is ignored.
// In that chat, your Mochis write after a run, or once in the morning (the team recap), and you
// talk to them: `@Night Shift run`, a reply to one of their messages, `/team <mission>` for the
// team lead, `/waiting`, `/recap`. What a Mochi made (a PR, a review, a reply) is only sent to
// GitHub when you tap its button, like on the Mochis page. Network calls go to api.telegram.org
// only, and only once a token is set.

// WhatsApp works the same way, through Coucou's WhatsApp integration (Settings → Integrations):
// you send `/start <code>` in your own chat ("Message yourself") from your account, and that chat
// becomes the Mochis' chat there. Only messages you write from your own account are read, and
// only in that chat. WhatsApp has no buttons: the choices come numbered, you answer with the number.

/// Where the chat goes on: Telegram or WhatsApp.
enum MochiChatChannel: String, Sendable {
    case telegram, whatsapp
}

/// The chat a message came from: the answers go back there (a task-local, so two chats at once
/// never mix up).
enum MochiChatRoute {
    @TaskLocal static var channel: MochiChatChannel = .telegram
}

@MainActor
@Observable
final class TelegramLink {
    static let shared = TelegramLink()

    /// What lands in the chat on its own: each run, one recap in the morning, or both.
    enum Reports: String, CaseIterable, Identifiable {
        case each, recap, both
        var id: String { rawValue }
    }

    private enum Keys {
        static let token = "telegram-bot-token"
        static let bot = "telegram.bot"
        static let chat = "telegram.chat"
        static let owner = "telegram.owner"
        static let offset = "telegram.offset"
        static let reports = "telegram.reports"
        static let recapHour = "telegram.recap-hour"
        static let lastRecap = "telegram.last-recap"
        static let muted = "telegram.muted"
        static let waChat = "mochis.whatsapp.chat"
    }

    // MARK: What the page shows

    private(set) var botName: String? = UserDefaults.standard.string(forKey: Keys.bot)
    private(set) var ownerName: String? = UserDefaults.standard.string(forKey: Keys.owner)
    private(set) var connecting = false
    /// Why the token didn't connect, said for the page: not a token, refused by Telegram (on
    /// Connect, or later: the bot was deleted or its token changed), or Telegram out of reach.
    private(set) var tokenProblem: String? = nil
    var tokenRefused: Bool { tokenProblem != nil }
    /// Sent with /start to pair a chat: new at each launch, never stored.
    let pairCode = String(format: "%06d", Int.random(in: 0...999_999))
    private(set) var reports = Reports(rawValue: UserDefaults.standard.string(forKey: Keys.reports) ?? "") ?? .each
    private(set) var recapHour = UserDefaults.standard.object(forKey: Keys.recapHour) as? Int ?? 8
    /// Mochis whose runs stay out of the Telegram chat (brain keeps it: `quiet: telegram`).
    var muted: Set<String> { Set(mochis.filter { $0.quiet?.contains("telegram") == true }.map(\.id)) }
    /// The WhatsApp chat paired with the Mochis (your own), nil until /start comes from it
    private(set) var waChat: String? = UserDefaults.standard.string(forKey: "mochis.whatsapp.chat")
    var waPaired: Bool { waChat != nil }
    /// The Mochis, as brain last listed them.
    private(set) var mochis: [BrainMochi] = []

    /// Stored, so the page follows them as they change.
    private(set) var hasToken = KeychainStore.shared.get("telegram-bot-token") != nil
    private(set) var chatId: Int64? = UserDefaults.standard.string(forKey: "telegram.chat").flatMap { Int64($0) }
    var paired: Bool { chatId != nil }

    private var token: String? { KeychainStore.shared.get(Keys.token) }
    private var offset: Int {
        get { UserDefaults.standard.integer(forKey: Keys.offset) }
        set { UserDefaults.standard.set(newValue, forKey: Keys.offset) }
    }

    @ObservationIgnored private var poll: Task<Void, Never>?
    @ObservationIgnored private var watch: Task<Void, Never>?

    // MARK: Settings

    func setReports(_ r: Reports) {
        // Turning the recap on after its hour: the first one comes tomorrow morning, not right now.
        if reports == .each, r != .each, Calendar.current.component(.hour, from: Date()) >= recapHour {
            UserDefaults.standard.set(Self.today(), forKey: Keys.lastRecap)
        }
        reports = r
        UserDefaults.standard.set(r.rawValue, forKey: Keys.reports)
    }

    /// Today, as the recap remembers it (this Mac's calendar).
    private static func today() -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        return "\(c.year ?? 0)-\(c.month ?? 0)-\(c.day ?? 0)"
    }

    func setRecapHour(_ h: Int) {
        recapHour = max(0, min(23, h))
        UserDefaults.standard.set(recapHour, forKey: Keys.recapHour)
    }

    func setMuted(_ id: String, _ mute: Bool) {
        Task {
            _ = try? await BrainRunner.shared.run(["mochi", "quiet", id, "telegram", mute ? "on" : "off", "--json"])
            await refreshMochis()
        }
    }

    /// The Mochis muted before brain kept it (0.13): moved to brain once.
    private func migrateMuted() async {
        let old = UserDefaults.standard.stringArray(forKey: Keys.muted) ?? []
        guard !old.isEmpty else { return }
        for id in old { _ = try? await BrainRunner.shared.run(["mochi", "quiet", id, "telegram", "on", "--json"]) }
        UserDefaults.standard.removeObject(forKey: Keys.muted)
    }

    /// Forgets the WhatsApp chat: a new /start with the code pairs again.
    func unpairWhatsApp() {
        UserDefaults.standard.removeObject(forKey: Keys.waChat)
        waChat = nil
        log("WhatsApp unpaired")
    }

    /// Sends a test message on WhatsApp (the page's button).
    func sendWhatsAppTest() async {
        await MochiChatRoute.$channel.withValue(.whatsapp) {
            await send("👋 " + esc(String(localized: "tg.test")))
        }
    }

    /// Checks the token with Telegram, keeps it in the Keychain, and starts listening.
    func connect(_ raw: String) async {
        // The token wherever it sits in what was pasted (the whole @BotFather message works too).
        guard let found = raw.range(of: #"\d{6,}:[A-Za-z0-9_-]{30,}"#, options: .regularExpression) else {
            tokenProblem = String(localized: "hub.telegram.bad-format")
            log("the pasted text holds no bot token (\(raw.count) characters)")
            return
        }
        let given = String(raw[found])
        connecting = true
        defer { connecting = false }
        do {
            let me = try await call("getMe", [:], as: TGUser.self, token: given)
            KeychainStore.shared.set(Keys.token, value: given)
            hasToken = true
            botName = me.username
            UserDefaults.standard.set(me.username, forKey: Keys.bot)
            tokenProblem = nil
            offset = 0
            log("connected to @\(me.username ?? "?")")
            await setCommands()
            start()
        } catch TGError.api(let code, let description) {
            tokenProblem = String(localized: "hub.telegram.bad-token")
            log("Telegram refused the token: \(code) \(description)")
        } catch {
            tokenProblem = String(localized: "hub.telegram.unreachable")
            log("couldn't reach Telegram: \(error.localizedDescription)")
        }
    }

    /// Forgets the bot, the chat, and stops.
    func disconnect() {
        stop()
        KeychainStore.shared.remove(Keys.token)
        for k in [Keys.bot, Keys.chat, Keys.owner, Keys.offset] { UserDefaults.standard.removeObject(forKey: k) }
        hasToken = false
        chatId = nil
        botName = nil
        ownerName = nil
        tokenProblem = nil
        log("disconnected")
    }

    /// Forgets the chat: a new /start with the code pairs again.
    func unpair() {
        UserDefaults.standard.removeObject(forKey: Keys.chat)
        chatId = nil
        UserDefaults.standard.removeObject(forKey: Keys.owner)
        ownerName = nil
        log("unpaired")
    }

    /// The link that opens the bot in Telegram with /start and the code.
    var pairLink: URL? {
        botName.flatMap { URL(string: "https://t.me/\($0)?start=\(pairCode)") }
    }

    // MARK: Running

    func start() {
        if token != nil, poll == nil {
            poll = Task { [weak self] in await self?.pollLoop() }
        }
        // the reports and the recap, for Telegram or WhatsApp
        if watch == nil, token != nil || waChat != nil {
            watch = Task { [weak self] in
                await self?.migrateMuted()
                await self?.watchLoop()
            }
        }
    }

    func stop() {
        poll?.cancel()
        watch?.cancel()
        poll = nil
        watch = nil
        seen = [:]
        seeded = false
    }

    private func pollLoop() async {
        var failures = 0
        while !Task.isCancelled {
            do {
                let updates = try await call("getUpdates", ["offset": offset, "timeout": 50,
                                                            "allowed_updates": ["message", "callback_query"]],
                                             as: [TGUpdate].self, timeout: 65)
                failures = 0
                for u in updates {
                    offset = u.updateId + 1
                    await handle(u)
                }
            } catch {
                if Task.isCancelled { return }
                if let e = error as? TGError, case .api(let code, _) = e, code == 401 || code == 404 {
                    log("the token no longer works")
                    tokenProblem = String(localized: "hub.telegram.bad-token")
                    stop()
                    return
                }
                failures += 1
                try? await Task.sleep(for: .seconds(min(60, 5 * failures)))
            }
        }
    }

    /// New runs (to report) and the morning recap.
    private func watchLoop() async {
        while !Task.isCancelled {
            if paired || waPaired {
                await checkRuns()
                await recapIfDue()
            }
            let busy = !asked.isEmpty || mochis.contains { $0.running }
            try? await Task.sleep(for: .seconds(busy ? 20 : 120), tolerance: .seconds(10))
        }
    }

    // MARK: Incoming

    private func handle(_ u: TGUpdate) async {
        if let c = u.callbackQuery { await tapped(c); return }
        guard let m = u.message, let text = m.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return }
        guard let chat = chatId else {
            // Not paired yet: only /start with this launch's code, in a private chat.
            if m.chat.type == "private", text == "/start \(pairCode)" { await pair(m) }
            return
        }
        guard m.chat.id == chat else { log("ignored a message from another chat"); return }
        await said(text, replyTo: m.replyToMessage?.messageId)
    }

    private func pair(_ m: TGMessage) async {
        UserDefaults.standard.set(String(m.chat.id), forKey: Keys.chat)
        chatId = m.chat.id
        let name = m.from?.firstName ?? m.from?.username ?? ""
        UserDefaults.standard.set(name, forKey: Keys.owner)
        ownerName = name
        seeded = false
        log("paired with a chat")
        await send(String(format: String(localized: "tg.welcome %@"), esc(name)) + "\n\n" + esc(String(localized: "tg.help")))
        NSApp.requestUserAttention(.informationalRequest)
    }

    private func said(_ text: String, replyTo: Int?) async {
        if text.hasPrefix("/") {
            var words = text.split(separator: " ", maxSplits: 1).map(String.init)
            // "/run@MyBot" in a menu tap
            let cmd = words.removeFirst().split(separator: "@").first.map { $0.lowercased() } ?? ""
            let arg = words.first?.trimmingCharacters(in: .whitespaces) ?? ""
            switch cmd {
            case "/mochis":  await listMochis()
            case "/waiting": await sendWaiting()
            case "/recap":   await sendRecap()
            case "/team":
                if arg.isEmpty { await send(esc(String(localized: "tg.team-hint"))) } else { await plan(arg) }
            case "/run", "/pause", "/wake", "/last":
                await command(cmd, name: arg)
            default:
                await send(esc(String(localized: "tg.help")))
            }
            return
        }
        guard await load() else { return }
        if let found = mention(in: text) {
            await talk(found.1, to: found.0)
        } else if let replyTo, let id = threads[replyTo], let m = mochis.first(where: { $0.id == id }) {
            await talk(text, to: m)
        } else {
            await toBotan(text)
        }
    }

    /// "@Night Shift run it": the Mochi named after the @, and what's left.
    private func mention(in text: String) -> (BrainMochi, String)? {
        guard text.hasPrefix("@") else { return nil }
        let rest = text.dropFirst().lowercased()
        let best = mochis.filter { rest.hasPrefix($0.name.lowercased()) }.max { $0.name.count < $1.name.count }
        guard let best else { return nil }
        return (best, String(text.dropFirst(1 + best.name.count)).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private typealias Intent = MochiTalk.Intent

    private static func intent(of text: String) -> Intent { MochiTalk.intent(of: text) }

    private func talk(_ text: String, to m: BrainMochi) async {
        if !text.hasSuffix("?") {
            if let time = MochiPhrases.newTime(in: text) { await setTime(m, time); return }
            if let until = MochiPhrases.snoozeUntil(in: text) { await snooze(m, until: until); return }
        }
        switch Self.intent(of: text) {
        case .run:      await startRun(m, ask: nil)
        case .on, .off: await setEnabled(m, Self.intent(of: text) == .on)
        case .last:     await sendLast(m)
        case .question: await answer(text, as: m)
        case .other:
            await send(String(format: String(localized: "tg.ask-what %@"), "<b>\(esc(m.name))</b>"),
                       buttons: [[button(String(localized: "tg.run-with"), .runWith(m.id, text)),
                                  button(String(localized: "tg.just-answer"), .answer(m.id, text))]],
                       mochi: m.id)
        }
    }

    private func toBotan(_ text: String) async {
        if Self.intent(of: text) == .question || mochis.isEmpty {
            await answer(text, as: nil)
            return
        }
        await send(esc(String(localized: "tg.botan-what")) + "\n\n" + esc(String(localized: "tg.help-short")),
                   buttons: [[button(String(localized: "tg.plan-it"), .plan(text))]])
    }

    private func command(_ command: String, name: String) async {
        guard await load() else { return }
        guard !mochis.isEmpty else { await send(esc(String(localized: "tg.none"))); return }
        let found = name.isEmpty ? (mochis.count == 1 ? mochis.first : nil) : find(name)
        guard let m = found else {
            if !name.isEmpty, find(name) == nil {
                await send(String(format: String(localized: "tg.unknown %@"), esc(name)))
            }
            // which one: a button per Mochi
            let rows = mochis.prefix(12).map { m -> [TGButton] in
                switch command {
                case "/pause": return [button(m.name, .off(m.id))]
                case "/wake":  return [button(m.name, .on(m.id))]
                case "/last":  return [button(m.name, .last(m.id))]
                default:       return [button(m.name, .run(m.id))]
                }
            }
            await send(esc(String(localized: "tg.which")), buttons: Array(rows))
            return
        }
        switch command {
        case "/pause": await setEnabled(m, false)
        case "/wake":  await setEnabled(m, true)
        case "/last":  await sendLast(m)
        default:       await startRun(m, ask: nil)
        }
    }

    private func find(_ name: String) -> BrainMochi? {
        let n = name.lowercased().folding(options: .diacriticInsensitive, locale: nil)
        func key(_ m: BrainMochi) -> String { m.name.lowercased().folding(options: .diacriticInsensitive, locale: nil) }
        return mochis.first { key($0) == n || $0.id == n } ?? mochis.first { key($0).hasPrefix(n) }
    }

    // MARK: Buttons

    private struct TGButton {
        let title: String
        let data: String
    }

    /// What a button does. Kept in memory: after Coucou restarts, an old button says so.
    private enum Pending {
        case run(String), on(String), off(String), last(String)
        case runWith(String, String), answer(String, String)
        case apply(String, String), discard(String, String)
        case plan(String), team(String, [String]), cancel
        /// The recap's one button: what waits, each with its text and its own buttons
        case waiting
    }

    @ObservationIgnored private var pending: [String: Pending] = [:]

    private func button(_ title: String, _ p: Pending) -> TGButton {
        let id = String(UUID().uuidString.prefix(12))
        pending[id] = p
        if pending.count > 300 { pending.removeAll() }
        return TGButton(title: String(title.prefix(60)), data: id)
    }

    private func tapped(_ c: TGCallback) async {
        _ = try? await call("answerCallbackQuery", ["callback_query_id": c.id], as: Bool.self)
        guard let chat = chatId, let message = c.message, message.chat?.id == chat else { return }
        guard let data = c.data, let p = pending.removeValue(forKey: data) else {
            await send(esc(String(localized: "tg.expired")))
            return
        }
        // One tap: the message keeps its text and loses its buttons.
        _ = try? await call("editMessageReplyMarkup", ["chat_id": chat, "message_id": message.messageId,
                                                       "reply_markup": ["inline_keyboard": [[String: String]]()]],
                            as: TGAny.self)
        await perform(p)
    }

    /// What a button does (a tap on Telegram, its number on WhatsApp).
    private func perform(_ p: Pending) async {
        guard await load() else { return }
        func mochi(_ id: String) -> BrainMochi? { mochis.first { $0.id == id } }
        switch p {
        case .run(let id):     if let m = mochi(id) { await startRun(m, ask: nil) }
        case .on(let id):      if let m = mochi(id) { await setEnabled(m, true) }
        case .off(let id):     if let m = mochi(id) { await setEnabled(m, false) }
        case .last(let id):    if let m = mochi(id) { await sendLast(m) }
        case .runWith(let id, let text): if let m = mochi(id) { await startRun(m, ask: text) }
        case .answer(let id, let text):  if let m = mochi(id) { await answer(text, as: m) }
        case .apply(let id, let t):      if let m = mochi(id) { await decide(m, t, apply: true) }
        case .discard(let id, let t):    if let m = mochi(id) { await decide(m, t, apply: false) }
        case .plan(let goal):            await plan(goal)
        case .team(let goal, let ids):   await runTeam(goal, ids)
        case .waiting:                   await sendWaiting()
        case .cancel:                    break
        }
    }

    // MARK: Doing

    /// The Mochis, from brain. Says so in the chat when brain doesn't answer.
    @discardableResult
    private func load() async -> Bool {
        guard let list = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) else {
            await send(esc(String(localized: "tg.brain-off")))
            return false
        }
        mochis = list.mochis
        HubMochisTeamPage.names = Dictionary(list.mochis.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        return true
    }

    /// Mochis whose next run is reported here whatever the settings: you asked from the chat.
    @ObservationIgnored private var asked: [String: MochiChatChannel] = [:]
    /// Mochis at work for the team: their runs are told once, by the team's message.
    @ObservationIgnored private var inTeam: Set<String> = []

    private func startRun(_ m: BrainMochi, ask: String?) async {
        guard !m.running else {
            await send(String(format: String(localized: "tg.busy %@"), "<b>\(esc(m.name))</b>"))
            return
        }
        asked[m.id] = MochiChatRoute.channel
        await send(String(format: String(localized: "tg.started %@"), "<b>\(esc(m.name))</b>"), mochi: m.id)
        log("\(m.name): run, asked from \(MochiChatRoute.channel.rawValue)")
        var args = ["mochi", "run", m.id, "--json"]
        if let ask, !ask.isEmpty { args += ["--ask", Data(ask.utf8).base64EncodedString()] }
        let argv = args
        Task {
            _ = try? await BrainRunner.shared.run(argv)
            await self.checkRuns()
        }
    }

    private func setEnabled(_ m: BrainMochi, _ on: Bool) async {
        _ = try? await BrainRunner.shared.run(["mochi", "enable", m.id, on ? "on" : "off", "--json"])
        // awake again: a pause with a date ends too
        if on, m.pausedUntil != nil { _ = try? await BrainRunner.shared.run(["mochi", "snooze", m.id, "--clear", "--json"]) }
        log("\(m.name): \(on ? "on" : "off"), from \(MochiChatRoute.channel.rawValue)")
        let text = on
            ? String(format: String(localized: "tg.woke %@"), "<b>\(esc(m.name))</b>") + "\n" + esc(HubMochisTeamPage.startText(m))
            : String(format: String(localized: "tg.paused %@"), "<b>\(esc(m.name))</b>")
        await send(text, mochi: m.id)
    }

    private func decide(_ m: BrainMochi, _ t: String, apply: Bool) async {
        guard m.waiting?.contains(where: { $0.t == t }) == true else {
            await send(esc(String(localized: "tg.gone")))
            return
        }
        let st = try? await BrainRunner.shared.run(["mochi", apply ? "apply" : "discard", m.id, t, "--json"], as: BrainMochiAuto.self)
        log("\(m.name): \(apply ? "apply" : "discard") \(t), tapped on \(MochiChatRoute.channel.rawValue)")
        if !apply {
            await send(esc(String(localized: "tg.dropped")), mochi: m.id)
        } else if let st, st.state == "applied" {
            await send(esc(String(localized: "tg.applied")) + (st.url.map { "\n" + esc($0) } ?? ""), mochi: m.id)
        } else {
            await send(String(format: String(localized: "tg.failed %@"), esc(st?.error ?? st?.state ?? "?")), mochi: m.id)
        }
    }

    private func sendLast(_ m: BrainMochi) async {
        let runs = (try? await BrainRunner.shared.run(["mochi", "runs", m.id, "--json"], as: [BrainMochiRun].self)) ?? []
        guard let last = runs.first(where: { $0.status != "skipped" }) ?? runs.first else {
            await send(String(format: String(localized: "tg.never %@"), "<b>\(esc(m.name))</b>"), mochi: m.id)
            return
        }
        await report(last, of: m, saysWhen: true)
    }

    // MARK: Questions

    private func answer(_ question: String, as m: BrainMochi?) async {
        guard FlowCleanup.isAvailable else {
            await send(esc(String(localized: "tg.no-ai")))
            return
        }
        if MochiChatRoute.channel == .telegram {
            _ = try? await call("sendChatAction", ["chat_id": chatId ?? 0, "action": "typing"], as: Bool.self)
        }
        let reply = await MochiTalk.answer(question, as: m, team: mochis, from: MochiChatRoute.channel == .telegram ? "Telegram" : "WhatsApp")
        await send(esc(reply ?? String(localized: "tg.no-answer")), mochi: m?.id)
    }

    /// "passe à 2 h": the same days, another time.
    private func setTime(_ m: BrainMochi, _ time: (hour: Int, minute: Int)) async {
        struct Reply: Decodable { var schedule: String? = nil; var error: String? = nil }
        let hhmm = MochiPhrases.hhmm(time)
        let r = try? await BrainRunner.shared.run(["mochi", "schedule", m.id, "--at", hhmm, "--json"], as: Reply.self)
        if r?.schedule != nil {
            log("\(m.name): wakes at \(hhmm) now, from \(MochiChatRoute.channel.rawValue)")
            await send(String(format: String(localized: "tg.new-time %@ %@"), "<b>\(esc(m.name))</b>", hhmm), mochi: m.id)
        } else {
            await send(String(format: String(localized: "tg.failed %@"), esc(r?.error ?? "?")), mochi: m.id)
        }
    }

    /// "pause cette semaine": asleep until a date, a click still runs it.
    private func snooze(_ m: BrainMochi, until: Date) async {
        _ = try? await BrainRunner.shared.run(["mochi", "snooze", m.id, "--until", ISO8601DateFormatter().string(from: until), "--json"])
        log("\(m.name): asleep until \(until), from \(MochiChatRoute.channel.rawValue)")
        await send(String(format: String(localized: "tg.snoozed %@ %@"), "<b>\(esc(m.name))</b>",
                          esc(until.formatted(date: .abbreviated, time: .omitted))), mochi: m.id)
    }

    // MARK: The team lead

    private struct PlanReply: Decodable {
        struct Step: Decodable { let id: String; let why: String }
        var steps: [Step]? = nil
        var note: String? = nil
        var error: String? = nil
    }

    private struct TeamReply: Decodable {
        struct Step: Decodable { let id: String; let status: String; var error: String? = nil; var file: String? = nil }
        let steps: [Step]
    }

    private func plan(_ goal: String) async {
        await send(esc(String(localized: "hub.mochis.lead-planning")))
        _ = try? await call("sendChatAction", ["chat_id": chatId ?? 0, "action": "typing"], as: Bool.self)
        guard await load() else { return }
        let r = try? await BrainRunner.shared.run(["team", "plan", "--json", "--goal", Data(goal.utf8).base64EncodedString()],
                                                  as: PlanReply.self)
        guard let steps = r?.steps, !steps.isEmpty else {
            await send(esc(r?.error ?? r?.note ?? String(localized: "tg.plan-empty")))
            return
        }
        var lines = ["<b>\(esc(String(localized: "hub.mochis.lead-title")))</b>"]
        if let note = r?.note, !note.isEmpty { lines.append(esc(note)) }
        lines.append("")
        for (i, s) in steps.enumerated() {
            let name = mochis.first { $0.id == s.id }?.name ?? s.id
            lines.append("\(i + 1). <b>\(esc(name))</b> — \(esc(s.why))")
        }
        await send(lines.joined(separator: "\n"),
                   buttons: [[button(String(localized: "hub.mochis.lead-run"), .team(goal, steps.map(\.id))),
                              button(String(localized: "hub.memory.settings.wipe.cancel"), .cancel)]])
    }

    private func runTeam(_ goal: String, _ ids: [String]) async {
        inTeam.formUnion(ids)
        await send(esc(String(localized: "hub.mochis.lead-running")))
        log("team run from Telegram: \(ids.joined(separator: ", "))")
        Task {
            let r = try? await BrainRunner.shared.run(["team", "run", "--json", "--goal", Data(goal.utf8).base64EncodedString(),
                                                       "--ids", ids.joined(separator: ",")], as: TeamReply.self)
            await self.checkRuns()
            self.inTeam.subtract(ids)
            guard let r else { await self.send(self.esc(String(localized: "tg.brain-off"))); return }
            var lines = ["<b>\(self.esc(String(localized: "tg.team-done")))</b>"]
            for s in r.steps {
                let name = self.mochis.first { $0.id == s.id }?.name ?? s.id
                lines.append((s.status == "ok" ? "✓ " : "✗ ") + "<b>\(self.esc(name))</b>" + (s.error.map { " — " + self.esc($0) } ?? ""))
            }
            // what the last one wrote: the mission's outcome
            if let file = r.steps.last(where: { $0.status == "ok" })?.file,
               let text = try? String(contentsOf: URL(fileURLWithPath: file), encoding: .utf8) {
                lines.append("\n" + self.esc(Self.clean(text, 900)))
            }
            // what waits for a tap, from the team's runs
            var rows: [[TGButton]] = []
            for m in self.mochis where ids.contains(m.id) {
                for w in m.waiting ?? [] where rows.count < 6 { rows.append(self.proposalButtons(w, of: m)) }
            }
            await self.send(lines.joined(separator: "\n"), buttons: rows)
        }
    }

    // MARK: Outgoing

    /// Each Mochi's last run, as last seen: a new one is reported.
    @ObservationIgnored private var seen: [String: String] = [:]
    @ObservationIgnored private var seeded = false

    private func checkRuns() async {
        guard paired || waPaired, let list = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) else { return }
        mochis = list.mochis
        HubMochisTeamPage.names = Dictionary(list.mochis.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        for m in list.mochis {
            guard let last = m.last else { continue }
            let before = seen[m.id]
            seen[m.id] = last.t
            guard seeded, before != last.t, !inTeam.contains(m.id) else { continue }
            // asked from a chat: told there, whatever the settings; otherwise on every chat it reports to
            if let channel = asked.removeValue(forKey: m.id) {
                await MochiChatRoute.$channel.withValue(channel) { await report(last, of: m) }
                continue
            }
            guard last.status != "skipped", reports != .recap else { continue }
            // in a team whose lead is on, the lead's report tells it: one message, not one per Mochi
            if MochiVoice.spokenFor(m, among: list.mochis) { continue }
            for channel in channels(for: m) {
                await MochiChatRoute.$channel.withValue(channel) { await report(last, of: m) }
            }
        }
        seeded = true
    }

    /// The chats a Mochi reports to: the paired ones it isn't quiet on.
    func channels(for m: BrainMochi?) -> [MochiChatChannel] {
        var out: [MochiChatChannel] = []
        if paired, m?.quiet?.contains("telegram") != true { out.append(.telegram) }
        if waPaired, m?.quiet?.contains("whatsapp") != true { out.append(.whatsapp) }
        return out
    }

    /// A run, as its Mochi tells it: how it went, what it worked on, the start of what it wrote,
    /// and a button for what waits for your tap.
    private func report(_ r: BrainMochiRun, of m: BrainMochi, saysWhen: Bool = false) async {
        // with its team: which project it's about
        let name = "<b>\(esc(MochiVoice.name(m)))</b>"
        var head: String
        switch r.status {
        case "ok":      head = "✓ " + String(format: String(localized: "tg.ran-ok %@"), name)
        case "skipped": head = "· " + String(format: String(localized: "tg.ran-skipped %@"), name)
        default:        head = "✗ " + String(format: String(localized: "tg.ran-error %@"), name)
        }
        // an older run (/last): when it was, so it doesn't read as news
        if saysWhen, let date = MochiDates.parse(r.t) {
            head += " · " + esc(date.formatted(.relative(presentation: .named)))
        }
        let body = excerpt(r, 700)
        // a Mochi whose result starts with ‼️ is raising an alarm: it goes first, so the
        // phone's notification shows it without opening the chat
        if r.status == "ok", body.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("‼️") {
            head = "‼️‼️‼️ " + head
        }
        var lines = [head]
        let t = title(of: r)
        if !t.isEmpty { lines.append(esc(t)) }
        if !body.isEmpty { lines.append("\n" + esc(body)) }
        let rows = (m.waiting ?? []).filter { $0.t == r.t }.map { proposalButtons($0, of: m) }
        await send(lines.joined(separator: "\n"), buttons: rows, mochi: m.id)
    }

    private func proposalButtons(_ w: BrainMochiWaiting, of m: BrainMochi) -> [TGButton] {
        [button(HubMochisTeamPage.applyLabel(w.proposal.type), .apply(m.id, w.t)),
         button(String(localized: "mochi.proposal.discard"), .discard(m.id, w.t))]
    }

    private func listMochis() async {
        guard await load() else { return }
        guard !mochis.isEmpty else { await send(esc(String(localized: "tg.none"))); return }
        let lines = mochis.map { m -> String in
            let state = m.running ? String(localized: "tg.state-working")
                : m.enabled ? String(localized: "tg.state-on") : String(localized: "tg.state-off")
            var line = "• <b>\(esc(m.name))</b> — \(esc(state)) · \(esc(HubMochisTeamPage.startText(m)))"
            if let n = m.waiting?.count, n > 0 { line += " · " + esc(String(format: String(localized: "tg.waiting-count %lld"), n)) }
            return line
        }
        await send(lines.joined(separator: "\n"))
    }

    /// What waits for your tap, newest first: each with what it answers and the text it would
    /// post, so a tap is never blind. The 10 newest; the rest are counted, and wait in Coucou.
    private func sendWaiting() async {
        guard await load() else { return }
        let all = mochis.flatMap { m in (m.waiting ?? []).map { (m: m, w: $0) } }.sorted { $0.w.t > $1.w.t }
        guard !all.isEmpty else { await send(esc(String(localized: "tg.nothing-waiting"))); return }
        for (m, w) in all.prefix(Self.waitingShown) {
            var lines = ["<b>\(esc(MochiVoice.name(m)))</b>", esc(HubMochisTeamPage.proposalText(w))]
            if let title = w.item?.title, !title.isEmpty { lines.append(esc(title)) }
            let body = Self.clean(w.proposal.body ?? "", 900)
            if !body.isEmpty { lines.append("\n" + esc(body)) }
            await send(lines.joined(separator: "\n"), buttons: [proposalButtons(w, of: m)], mochi: m.id)
        }
        if all.count > Self.waitingShown {
            await send(esc(String(format: String(localized: "tg.waiting-more %lld"), all.count - Self.waitingShown)))
        }
    }

    private static let waitingShown = 10

    private func recapIfDue() async {
        guard reports != .each else { return }
        let now = Date()
        guard Calendar.current.component(.hour, from: now) >= recapHour else { return }
        let day = Self.today()
        guard UserDefaults.standard.string(forKey: Keys.lastRecap) != day else { return }
        UserDefaults.standard.set(day, forKey: Keys.lastRecap)
        for channel in channels(for: nil) {
            await MochiChatRoute.$channel.withValue(channel) { await sendRecap() }
        }
    }

    /// The team recap: one message for every Mochi, what each did in the last 24 hours and what
    /// waits for you, with its buttons.
    private func sendRecap() async {
        guard await load() else { return }
        let since = Date().addingTimeInterval(-24 * 3600)
        var lines = ["<b>\(esc(String(localized: "tg.recap-title")))</b>", ""]
        var quiet: [String] = []
        var rows: [[TGButton]] = []
        var total = 0
        let here = MochiChatRoute.channel.rawValue
        for m in mochis where m.quiet?.contains(here) != true {
            let runs = (try? await BrainRunner.shared.run(["mochi", "runs", m.id, "--json"], as: [BrainMochiRun].self)) ?? []
            let recent = runs.filter { r in r.status != "skipped" && (MochiDates.parse(r.t).map { $0 > since } ?? false) }
            let waiting = m.waiting ?? []
            if recent.isEmpty && waiting.isEmpty { quiet.append(m.name); continue }
            var parts = [String(format: String(localized: "tg.recap-runs %lld"), recent.count)]
            let failed = recent.filter { $0.status == "error" }.count
            if failed > 0 { parts.append(String(format: String(localized: "tg.recap-failed %lld"), failed)) }
            if !waiting.isEmpty { parts.append(String(format: String(localized: "tg.waiting-count %lld"), waiting.count)) }
            var line = "• <b>\(esc(MochiVoice.name(m)))</b> — \(esc(parts.joined(separator: " · ")))"
            if let last = recent.first {
                let t = title(of: last)
                if !t.isEmpty { line += "\n   " + esc(t) }
            }
            lines.append(line)
            total += waiting.count
        }
        // no Open/Post buttons here: they wouldn't say which PR or what text; one tap shows each
        if total > 0 { rows = [[button(String(format: String(localized: "tg.recap-see-waiting %lld"), total), .waiting)]] }
        if lines.count == 2 { lines.append(esc(String(localized: "tg.recap-empty"))) }
        if !quiet.isEmpty { lines.append("\n" + esc(String(format: String(localized: "tg.recap-quiet %@"), quiet.joined(separator: ", ")))) }
        await send(lines.joined(separator: "\n"), buttons: rows)
    }

    /// Sends a message to the chat it answers (Telegram or WhatsApp), HTML with only <b>.
    @discardableResult
    private func send(_ html: String, buttons: [[TGButton]] = [], mochi: String? = nil) async -> Int? {
        if MochiChatRoute.channel == .whatsapp {
            await sendWhatsApp(html, buttons: buttons, mochi: mochi)
            return nil
        }
        guard let chat = chatId else { return nil }
        var body: [String: Any] = ["chat_id": chat, "text": html, "parse_mode": "HTML",
                                   "link_preview_options": ["is_disabled": true]]
        if !buttons.isEmpty {
            body["reply_markup"] = ["inline_keyboard": buttons.map { row in row.map { ["text": $0.title, "callback_data": $0.data] } }]
        }
        do {
            let sent = try await call("sendMessage", body, as: TGRef.self)
            if let mochi { remember(sent.messageId, mochi) }
            return sent.messageId
        } catch {
            log("couldn't send: \(error.localizedDescription)")
            return nil
        }
    }

    // MARK: WhatsApp

    /// The choices of the last message with buttons, by their number ("1", "2"…)
    @ObservationIgnored private var waOptions: [String: Pending] = [:]
    /// What was sent lately: its echo (your own account) isn't read back as yours
    @ObservationIgnored private var waSent: [String] = []
    /// The last Mochi that wrote on WhatsApp (WhatsApp's replies don't say which message they answer)
    @ObservationIgnored private var waLastMochi: String?

    /// A message you wrote from your own account (WhatsAppController): /start pairs its chat, then
    /// only that chat is read.
    func fromWhatsApp(_ message: WAMessage) {
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let chat = WAJID.normalized(message.chat)
        guard let paired = waChat else {
            // what came, never its text: enough to see why pairing doesn't happen
            if text.hasPrefix("/start") {
                log("a /start came from your WhatsApp: \(text == "/start \(pairCode)" ? "the right code" : "not this launch's code")")
            }
            if text == "/start \(pairCode)" {
                UserDefaults.standard.set(chat, forKey: Keys.waChat)
                waChat = chat
                log("WhatsApp paired")
                start()
                let name = message.senderName.isEmpty ? (ownerName ?? "") : message.senderName
                Task { [self] in
                    await MochiChatRoute.$channel.withValue(.whatsapp) {
                        await send(String(format: String(localized: "tg.welcome %@"), esc(name)) + "\n\n" + esc(String(localized: "tg.help")))
                    }
                }
            }
            return
        }
        guard chat == paired else { return }
        if let i = waSent.firstIndex(of: text) { waSent.remove(at: i); return }
        Task { [self] in
            await MochiChatRoute.$channel.withValue(.whatsapp) {
                if let p = waOptions[text] {
                    waOptions = [:]
                    await perform(p)
                } else if !text.hasPrefix("@"), !text.hasPrefix("/"), let id = waLastMochi, Self.intent(of: text) != .other || text.hasSuffix("?"),
                          await load(), let m = mochis.first(where: { $0.id == id }) {
                    // "relance-toi", "tu as fait quoi ?" right after a Mochi wrote: to that Mochi
                    await talk(text, to: m)
                } else {
                    await said(text, replyTo: nil)
                }
            }
        }
    }

    /// WhatsApp's text: *bold* instead of <b>, the choices numbered.
    private func sendWhatsApp(_ html: String, buttons: [[TGButton]], mochi: String?) async {
        guard let chat = waChat else { return }
        var text = html.replacingOccurrences(of: "<b>", with: "*").replacingOccurrences(of: "</b>", with: "*")
            .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">").replacingOccurrences(of: "&amp;", with: "&")
        let choices = buttons.flatMap { $0 }.prefix(9)
        if !choices.isEmpty {
            var options: [String: Pending] = [:]
            var lines: [String] = []
            for (i, b) in choices.enumerated() {
                if let p = pending[b.data] { options["\(i + 1)"] = p }
                lines.append("\(i + 1) · \(b.title)")
            }
            waOptions = options
            text += "\n\n" + lines.joined(separator: "\n") + "\n_" + String(localized: "tg.wa-reply-number") + "_"
        }
        waSent.append(text)
        if waSent.count > 30 { waSent.removeFirst() }
        if let mochi { waLastMochi = mochi }
        if !(await WhatsAppController.shared.sendMochi(text, to: chat)) { log("couldn't send on WhatsApp") }
    }

    /// Which Mochi wrote which message: a reply to it talks to that Mochi.
    @ObservationIgnored private var threads: [Int: String] = [:]

    private func remember(_ message: Int, _ mochi: String) {
        threads[message] = mochi
        if threads.count > 400, let oldest = threads.keys.min() { threads.removeValue(forKey: oldest) }
    }

    private func setCommands() async {
        let commands: [[String: String]] = [
            ["command": "mochis", "description": String(localized: "tg.cmd-mochis")],
            ["command": "waiting", "description": String(localized: "tg.cmd-waiting")],
            ["command": "recap", "description": String(localized: "tg.cmd-recap")],
            ["command": "team", "description": String(localized: "tg.cmd-team")],
            ["command": "run", "description": String(localized: "tg.cmd-run")],
            ["command": "last", "description": String(localized: "tg.cmd-last")],
            ["command": "pause", "description": String(localized: "tg.cmd-pause")],
            ["command": "wake", "description": String(localized: "tg.cmd-wake")],
            ["command": "help", "description": String(localized: "tg.cmd-help")],
        ]
        _ = try? await call("setMyCommands", ["commands": commands], as: Bool.self)
    }

    /// The Mochis for the page's list, without a word in the chat.
    func refreshMochis() async {
        if let list = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) { mochis = list.mochis }
    }

    /// Sends a test message (the page's button).
    func sendTest() async {
        await send("👋 " + esc(String(localized: "tg.test")))
    }

    /// The recap now (the page's button).
    func recapNow() async {
        for channel in channels(for: nil) {
            await MochiChatRoute.$channel.withValue(channel) { await sendRecap() }
        }
    }

    // MARK: Text

    private func title(of r: BrainMochiRun) -> String {
        if let item = r.item { return item.number.map { "#\($0) \(item.title)" } ?? item.title }
        if let input = r.input { return input.subject }
        return ""
    }

    private func excerpt(_ r: BrainMochiRun, _ max: Int) -> String {
        if let error = r.error { return String(error.prefix(max)) }
        guard let file = r.file, let text = try? String(contentsOf: URL(fileURLWithPath: file), encoding: .utf8) else { return "" }
        return Self.clean(text, max)
    }

    /// A Mochi's markdown, as plain text: no front matter, rules, bold marks or heading hashes.
    static func clean(_ text: String, _ max: Int) -> String {
        var s = text
        if s.hasPrefix("---\n"), let end = s.range(of: "\n---\n", range: s.index(s.startIndex, offsetBy: 4)..<s.endIndex) {
            s = String(s[end.upperBound...])
        }
        let lines = s.components(separatedBy: "\n").compactMap { line -> String? in
            let l = line.trimmingCharacters(in: .whitespaces)
            if l == "---" || l == "***" { return nil }
            var out = line.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
            while out.hasPrefix("#") { out.removeFirst() }
            return out.trimmingCharacters(in: .init(charactersIn: " "))
        }
        var joined = lines.joined(separator: "\n")
        while joined.contains("\n\n\n") { joined = joined.replacingOccurrences(of: "\n\n\n", with: "\n\n") }
        joined = joined.trimmingCharacters(in: .whitespacesAndNewlines)
        return joined.count > max ? String(joined.prefix(max)).trimmingCharacters(in: .whitespacesAndNewlines) + "…" : joined
    }

    private func esc(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
    }

    // MARK: Telegram's API

    private enum TGError: Error { case noToken, badURL, api(Int, String) }

    private struct Reply<T: Decodable>: Decodable {
        let ok: Bool
        var result: T? = nil
        var description: String? = nil
        var errorCode: Int? = nil
    }

    private func call<T: Decodable>(_ method: String, _ body: [String: Any], as type: T.Type,
                                    timeout: TimeInterval = 20, token given: String? = nil) async throws -> T {
        guard let token = given ?? token else { throw TGError.noToken }
        guard let url = URL(string: "https://api.telegram.org/bot\(token)/\(method)") else { throw TGError.badURL }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, _) = try await URLSession.shared.data(for: request)
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let reply = try decoder.decode(Reply<T>.self, from: data)
        guard reply.ok, let result = reply.result else { throw TGError.api(reply.errorCode ?? 0, reply.description ?? "") }
        return result
    }

    private func log(_ message: String) {
        appendAppLog("nb.log", "[Telegram] \(message)")
    }
}

// What Coucou reads from Telegram (snake_case keys, decoded as camelCase).

private struct TGUser: Decodable, Sendable {
    let id: Int64
    var firstName: String? = nil
    var username: String? = nil
}

private struct TGChat: Decodable, Sendable {
    let id: Int64
    let type: String
}

/// A message, by its id (a sent one, the one a reply answers, the one a button sits on).
private struct TGRef: Decodable, Sendable {
    let messageId: Int
    var chat: TGChat? = nil
}

private struct TGMessage: Decodable, Sendable {
    let messageId: Int
    let chat: TGChat
    var from: TGUser? = nil
    var text: String? = nil
    var replyToMessage: TGRef? = nil
}

private struct TGCallback: Decodable, Sendable {
    let id: String
    let from: TGUser
    var message: TGRef? = nil
    var data: String? = nil
}

private struct TGUpdate: Decodable, Sendable {
    let updateId: Int
    var message: TGMessage? = nil
    var callbackQuery: TGCallback? = nil
}

/// A result Coucou doesn't read (true, or the edited message).
private struct TGAny: Decodable, Sendable {
    init(from decoder: Decoder) throws {}
}
#endif
