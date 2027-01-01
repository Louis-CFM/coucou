import Foundation
import Observation
import UIKit
import UserNotifications
#if canImport(FoundationModels)
import FoundationModels
#endif

// MARK: - Talking to a Mochi in Botan's chat
//
// A pill above the field picks who you talk to: Botan, or one of the Mac's Mochis. A Mochi's
// thread is what it did (its last runs, written by it, newest at the bottom), what waits for your
// tap (open the PR, post the review), and what you said to it. A few words are commands, sent to
// the Mac: run, pause, wake up. Anything else is a question: Apple's model answers on this iPhone,
// as the Mochi, from its last runs only. "@Night Shift run" from Botan's thread goes to that Mochi.

@MainActor
@Observable
final class MochiThreads {
    static let shared = MochiThreads()

    /// The Mochi you're talking to; nil = Botan.
    var selected: String?

    /// One line of a Mochi's thread.
    struct Line: Identifiable, Equatable {
        let id: String
        let date: Date
        let fromYou: Bool
        var title: String
        var text: String
        var failed = false
    }

    /// What you said to each Mochi, and its answers (this iPhone only, until the app quits).
    private(set) var said: [String: [Line]] = [:]
    /// Mochis answering a question right now.
    private(set) var answering: Set<String> = []
    /// Proposals tapped, waiting for the Mac (a run's t)
    private(set) var sent: Set<String> = []
    /// The team lead's card closed by hand (the plan's date)
    var teamDismissed: Date?

    func mochi(_ id: String?) -> PhoneMochi? {
        guard let id else { return nil }
        return PhoneLink.shared.macMochis?.mochis.first { $0.id == id }
    }

    /// The thread: its runs as its own messages, and what was said, oldest first.
    func lines(for m: PhoneMochi) -> [Line] {
        let runs = m.runs.map { r in
            Line(id: "run-\(r.t.timeIntervalSince1970)", date: r.t, fromYou: false,
                 title: Self.runTitle(r), text: Self.excerpt(r.text), failed: r.status == "error")
        }
        return (runs + (said[m.id] ?? [])).sorted { $0.date < $1.date }
    }

    // MARK: Sending

    enum Intent { case run, on, off, question }

    /// A few words make a command; the rest is a question.
    static func intent(of text: String) -> Intent {
        let t = " " + text.lowercased().folding(options: .diacriticInsensitive, locale: nil) + " "
        func has(_ words: [String]) -> Bool { words.contains { t.contains($0) } }
        if has([" pause", " stop", " eteins", " arrete", " off ", " dors", " sleep", " turn off", " desactive"]) { return .off }
        if has([" allume", " reprends", " reveille", " turn on", " wake up", " resume", " active "]) { return .on }
        if has([" relance", " lance", " vas-y", " vas y", " go ", " go!", " run", " start", " again", " refais", " fonce"]) { return .run }
        return .question
    }

    /// "@Night Shift run it": the Mochi named after the @, and what's left.
    static func mention(in text: String, among mochis: [PhoneMochi]) -> (PhoneMochi, String)? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("@") else { return nil }
        let rest = trimmed.dropFirst().lowercased()
        let best = mochis.filter { rest.hasPrefix($0.name.lowercased()) }.max { $0.name.count < $1.name.count }
        guard let best else { return nil }
        let after = String(trimmed.dropFirst(1 + best.name.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        return (best, after)
    }

    func send(_ text: String, to m: PhoneMochi) async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        append(Line(id: UUID().uuidString, date: Date(), fromYou: true, title: "", text: words), to: m.id)
        let link = PhoneLink.shared
        // "passe à 2 h", "pause cette semaine": the Mac changes it through brain
        if !words.hasSuffix("?"), let time = MochiPhrases.newTime(in: words) {
            let ok = await link.sendMochiCommand(.schedule, mochi: m.id, value: MochiPhrases.hhmm(time))
            reply(ok ? "Done: from now on I wake up at \(MochiPhrases.hhmm(time))." : "I couldn't reach your Mac.", to: m, failed: !ok)
            return
        }
        if !words.hasSuffix("?"), let until = MochiPhrases.snoozeUntil(in: words) {
            let ok = await link.sendMochiCommand(.snooze, mochi: m.id, value: ISO8601DateFormatter().string(from: until))
            reply(ok ? "Asleep until \(until.formatted(date: .abbreviated, time: .omitted)). Say \"run\" if you need me before." : "I couldn't reach your Mac.",
                  to: m, failed: !ok)
            return
        }
        switch Self.intent(of: words) {
        case .run:
            let ok = await link.sendMochiCommand(.run, mochi: m.id)
            reply(ok ? "On it. I'll write here when I'm done." : "I couldn't reach your Mac. Is the iPhone link on?", to: m, failed: !ok)
        case .off:
            let ok = await link.sendMochiCommand(.off, mochi: m.id)
            reply(ok ? "Going to sleep. Tell me to wake up when you need me." : "I couldn't reach your Mac.", to: m, failed: !ok)
        case .on:
            let ok = await link.sendMochiCommand(.on, mochi: m.id)
            reply(ok ? "Awake. \(m.wake)." : "I couldn't reach your Mac.", to: m, failed: !ok)
        case .question:
            await answer(words, as: m)
        }
    }

    /// Open the PR / post the review (apply), or drop it: only on a tap.
    func act(_ apply: Bool, on p: PhoneMochi.Proposal, of m: PhoneMochi) async {
        sent.insert(p.t)
        let ok = await PhoneLink.shared.sendMochiCommand(apply ? .apply : .discard, mochi: m.id, proposal: p.t)
        if !ok { sent.remove(p.t) }
        reply(ok ? (apply ? "Done on my side, it's on its way to GitHub." : "Dropped.") : "I couldn't reach your Mac.", to: m, failed: !ok)
    }

    private func append(_ line: Line, to id: String) {
        said[id, default: []].append(line)
    }

    private func reply(_ text: String, to m: PhoneMochi, failed: Bool = false) {
        append(Line(id: UUID().uuidString, date: Date(), fromYou: false, title: "", text: text, failed: failed), to: m.id)
    }

    // MARK: Questions

    private func answer(_ question: String, as m: PhoneMochi) async {
        answering.insert(m.id)
        defer { answering.remove(m.id) }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), case .available = SystemLanguageModel.default.availability {
            let session = LanguageModelSession(instructions: Self.instructions(for: m))
            if let r = try? await session.respond(to: question, options: GenerationOptions(temperature: 0.4)) {
                reply(r.content, to: m)
                return
            }
        }
        #endif
        // No model here: what it did last, plainly.
        if let last = m.runs.first {
            reply("Last time (\(last.t.formatted(.relative(presentation: .named)))): \(Self.runTitle(last))\n\(Self.excerpt(last.text, 300))", to: m)
        } else {
            reply("I haven't run yet. Say \"run\" and I'll start.", to: m)
        }
    }

    private static func instructions(for m: PhoneMochi) -> String {
        let runs = m.runs.prefix(5).map { r in
            "- \(r.t.formatted(date: .abbreviated, time: .shortened)), \(r.status), woken by \(r.trigger): \(runTitle(r))\n  \(excerpt(r.text, 500))"
        }.joined(separator: "\n")
        let waiting = m.waiting.map { "- \($0.title)" }.joined(separator: "\n")
        // a lead answers for its team: what each of its Mochis did last
        let team: String
        if m.lead == true, let name = m.team {
            let members = (PhoneLink.shared.macMochis?.mochis ?? []).filter { $0.team == name && $0.lead != true }
            team = "\nYou lead the team \"\(name)\". Your Mochis, and what each did last:\n" + members.map { x in
                "- \(x.name) (\(x.enabled ? "on" : "off"), \(x.wake))"
                    + (x.runs.first.map { ": \($0.t.formatted(date: .abbreviated, time: .shortened)), \($0.status), \(runTitle($0)). \(excerpt($0.text, 300))" } ?? ": never ran")
                    + (x.waiting.isEmpty ? "" : " Waiting for the user's tap: \(x.waiting.map(\.title).joined(separator: "; ")).")
            }.joined(separator: "\n")
        } else {
            team = ""
        }
        return """
        You are \(m.name), a Mochi: a small agent that works on the user's Mac. You speak in the \
        first person, short and friendly, like a teammate. What wakes you up: \(m.wake). \
        You are \(m.enabled ? "on" : "off")\(m.running ? ", working right now" : "").
        What you did lately, newest first:
        \(runs.isEmpty ? "nothing yet" : runs)
        Waiting for the user's tap:
        \(waiting.isEmpty ? "nothing" : waiting)\(team)
        Answer only from this; if it isn't there, say you don't know. One to three sentences, in \
        the language of the user's message. To make you run, pause or wake up, the user just says \
        so ("run", "pause", "wake up").
        """
    }

    // MARK: Text

    static func runTitle(_ r: PhoneMochi.Run) -> String {
        if !r.title.isEmpty { return r.title }
        switch r.trigger {
        case "schedule": return "My scheduled run"
        case "github":   return "Something on GitHub"
        case "mail":     return "A mail"
        case "chain":    return "Right after another Mochi"
        case "team":     return "A team mission"
        default:         return "The run you asked for"
        }
    }

    /// One line about a run: its first real sentence, without Markdown's marks.
    static func summary(_ text: String) -> String {
        let line = text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty && !$0.allSatisfy { "-*_=|".contains($0) } } ?? ""
        let plain = line.replacingOccurrences(of: "[`*_]", with: "", options: .regularExpression)
        if let end = plain.range(of: ". "), plain.distance(from: plain.startIndex, to: end.lowerBound) > 30 {
            return String(plain[..<end.lowerBound]) + "."
        }
        return plain
    }

    /// The start of what it wrote, without Markdown's marks.
    static func excerpt(_ text: String, _ count: Int = 700) -> String {
        let plain = text.split(separator: "\n").map { line in
            line.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "^#+\\s*", with: "", options: .regularExpression)
        }.filter { !$0.isEmpty && !$0.allSatisfy { "-*_=".contains($0) } }.joined(separator: "\n")
        return plain.count > count ? String(plain.prefix(count)) + "…" : plain
    }

    // MARK: It writes first

    /// A Mochi finished a run while you were away: a notification with its name.
    static func notify(_ m: PhoneMochi, run: PhoneMochi.Run) async {
        // set not to report on the iPhone (its editor on the Mac → Where it reports)
        guard UIApplication.shared.applicationState != .active, !(m.quiet ?? []).contains("phone") else { return }
        // its team's lead tells it, or Telegram / WhatsApp already got it: one message, not two
        guard m.spokenFor != true, m.inChats != true else { return }
        let content = UNMutableNotificationContent()
        content.title = m.team.map { m.name.localizedCaseInsensitiveContains($0) ? m.name : "\(m.name) · \($0)" } ?? m.name
        let waiting = m.waiting.isEmpty ? "" : (m.waiting.count == 1 ? "\nOne thing needs you." : "\n\(m.waiting.count) things need you.")
        content.body = (run.status == "error" ? "I ran into a problem: " : "") + runTitle(run) + waiting
        content.threadIdentifier = "mochi-\(m.id)"
        content.userInfo = ["mochiId": m.id, "kind": "mochi"]
        if PhoneSettings.isQuiet() { content.interruptionLevel = .passive } else { content.sound = .default }
        let request = UNNotificationRequest(identifier: "mochi-\(m.id)-\(run.t.timeIntervalSince1970)", content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }
}
