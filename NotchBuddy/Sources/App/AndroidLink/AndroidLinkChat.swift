import Foundation

// MARK: - Android link: chat from the phone (docs/ANDROID_LINK.md, "Chat")
//
// The phone sends text, this Mac asks the provider with ITS key, and the answer comes back as
// `chatDelta` lines. Nothing here knows a key or a provider's address, and a provider's own error
// text never reaches the phone: it may echo part of a key. The same rules as the Rust `chat.rs`:
// the switch is read again for every message, only the offered model, 4000 characters, one answer
// at a time, 12 messages per 10 minutes, and an answer is cancelled when its phone leaves.

struct AndroidChatModel: Equatable, Sendable {
    /// "provider/model".
    var id: String
    var provider: String
    var label: String
}

/// Why a turn failed, as far as the phone may know.
enum AndroidChatFail: String, Error, Sendable {
    case noKey = "no_key"
    case unreachable, auth, provider
    case failed = "internal"
}

protocol AndroidChatBackend: AnyObject, Sendable {
    /// One turn of the phone's conversation. `soFar` gets the whole visible answer each time it grows.
    func send(model: String, text: String, soFar: @escaping @Sendable (String) -> Void) async -> Result<String, AndroidChatFail>
    /// Forget the phone's conversation.
    func reset()
}

/// Turns "the answer so far" into appended pieces. A text that stops being an extension of what was
/// sent is held back, and the final answer corrects it in `chatDone`.
struct AndroidChatSplitter {
    /// Characters per piece: even when every one needs escaping, a line stays under 64 KiB.
    static let piece = 2_000
    static let doneTextMax = 8_000
    private var sent: [Unicode.Scalar] = []

    mutating func feed(_ soFar: String) -> [String] {
        let all = Array(soFar.unicodeScalars)
        guard all.count > sent.count, all.starts(with: sent) else { return [] }
        let rest = Array(all[sent.count...])
        sent = all
        return stride(from: 0, to: rest.count, by: Self.piece).map {
            String(String.UnicodeScalarView(rest[$0 ..< min($0 + Self.piece, rest.count)]))
        }
    }

    /// The last pieces, and the full answer when what was sent is not its beginning.
    mutating func finish(_ answer: String) -> (pieces: [String], correction: String?) {
        if answer.unicodeScalars.starts(with: sent) { return (feed(answer), nil) }
        return ([], String(String.UnicodeScalarView(answer.unicodeScalars.prefix(Self.doneTextMax))))
    }
}

final class AndroidLinkChat: @unchecked Sendable {
    typealias Send = @Sendable (String) -> Void

    static let maxTextChars = 4000
    static let maxSends = 12
    static let rateWindowMs: UInt64 = 10 * 60 * 1000

    private struct Run {
        var token: Int
        var id: String
        var conn: UInt64
        var task: Task<Void, Never>?
    }

    private let backend: AndroidChatBackend
    private let lock = NSLock()
    private var model: AndroidChatModel?
    private var running: Run?
    private var sends: [UInt64] = []
    private var tokens = 0

    init(backend: AndroidChatBackend) {
        self.backend = backend
    }

    /// The one model the phone may use: the Mac's current chat model, or none.
    func publishModel(_ next: AndroidChatModel?) {
        lock.lock(); defer { lock.unlock() }
        model = next
    }

    /// The switch went off (or the link stopped): nothing keeps running and the conversation is forgotten.
    func shutdown() {
        _ = cancel { _ in true }
        backend.reset()
    }

    /// A phone left: its answer, if any, stops.
    func cancelConnection(_ conn: UInt64) {
        _ = cancel { $0.conn == conn }
    }

    func models(conn: UInt64, enabled: Bool, send: Send) {
        lock.lock()
        let current = enabled ? model : nil
        lock.unlock()
        let list = current.map { [["id": $0.id, "provider": $0.provider, "label": $0.label]] } ?? []
        send(AndroidLinkProtocol.json(["type": "chatModels", "models": list]))
    }

    func reset(conn: UInt64, send: Send) {
        if let id = cancel({ $0.conn == conn }) { send(Self.errorLine(id, "canceled")) }
        backend.reset()
    }

    func cancel(conn: UInt64, id: String, send: Send) {
        if let found = cancel({ $0.conn == conn && $0.id == id }) { send(Self.errorLine(found, "canceled")) }
    }

    func ask(conn: UInt64, id: String, model wanted: String, text: String, enabled: Bool, now: UInt64,
             send: @escaping Send) {
        // Without a usable id there is nothing to answer to.
        guard AndroidLinkHub.isLaunchId(id) else { return }
        lock.lock()
        var refused: String?
        sends.removeAll { AndroidLinkHub.age(now, since: $0) >= Self.rateWindowMs }
        if !enabled {
            refused = "off"
        } else if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            refused = "empty"
        } else if text.unicodeScalars.count > Self.maxTextChars {
            refused = "too_long"
        } else if model?.id != wanted {
            refused = "not_allowed"
        } else if running != nil {
            refused = "busy"
        } else if sends.count >= Self.maxSends {
            refused = "rate"
        }
        if let refused {
            lock.unlock()
            send(Self.errorLine(id, refused))
            return
        }
        sends.append(now)
        tokens += 1
        let token = tokens
        running = Run(token: token, id: id, conn: conn, task: nil)
        lock.unlock()

        let backend = self.backend
        let task = Task { [weak self] in
            let stream = AndroidChatStream(id: id, send: send)
            let result = await backend.send(model: wanted, text: text) { stream.grew($0) }
            if !Task.isCancelled { stream.end(result) }
            self?.finished(token)
        }
        lock.lock()
        if running?.token == token { running?.task = task }
        lock.unlock()
    }

    private func finished(_ token: Int) {
        lock.lock(); defer { lock.unlock() }
        if running?.token == token { running = nil }
    }

    /// Stops the running answer if it matches; its id.
    private func cancel(_ matches: (Run) -> Bool) -> String? {
        lock.lock()
        guard let run = running, matches(run) else {
            lock.unlock()
            return nil
        }
        running = nil
        lock.unlock()
        run.task?.cancel()
        return run.id
    }

    /// The fixed message for a failure; never anything a provider wrote.
    static func reason(_ code: String) -> String {
        switch code {
        case "off": "Chat from the phone is turned off on the computer."
        case "not_allowed": "That model is not allowed for the phone."
        case "busy": "Another answer is still being written."
        case "rate": "Too many messages. Try again in a few minutes."
        case "too_long": "The message is too long."
        case "empty": "Nothing to send."
        case "no_key": "The computer has no key for that provider."
        case "unreachable": "The computer could not reach the provider."
        case "auth": "The provider refused the computer's key."
        case "provider": "The provider returned an error."
        case "canceled": "Canceled."
        default: "Something went wrong on the computer."
        }
    }

    static func errorLine(_ id: String, _ code: String) -> String {
        AndroidLinkProtocol.json(["type": "chatError", "id": id, "reason": code, "message": reason(code)])
    }
}

/// One answer on its way to the phone.
private final class AndroidChatStream: @unchecked Sendable {
    private let id: String
    private let send: AndroidLinkChat.Send
    private let lock = NSLock()
    private var splitter = AndroidChatSplitter()
    private var ended = false

    init(id: String, send: @escaping AndroidLinkChat.Send) {
        self.id = id
        self.send = send
    }

    func grew(_ soFar: String) {
        lock.lock(); defer { lock.unlock() }
        guard !ended else { return }
        for piece in splitter.feed(soFar) { delta(piece) }
    }

    func end(_ result: Result<String, AndroidChatFail>) {
        lock.lock(); defer { lock.unlock() }
        ended = true
        switch result {
        case .success(let full):
            let last = splitter.finish(full)
            for piece in last.pieces { delta(piece) }
            var done: [String: Any] = ["type": "chatDone", "id": id]
            if let correction = last.correction { done["text"] = correction }
            send(AndroidLinkProtocol.json(done))
        case .failure(let fail):
            send(AndroidLinkChat.errorLine(id, fail.rawValue))
        }
    }

    private func delta(_ text: String) {
        send(AndroidLinkProtocol.json(["type": "chatDelta", "id": id, "text": text]))
    }
}
