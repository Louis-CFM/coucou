#if !APPSTORE
import Foundation

// MARK: - Android link: the Mac's side of the phone's chat
//
// The phone talks to the model the Mac's own chat is set to, with the Mac's key, in a
// conversation of its own that is kept in memory only. Text only: no tools, no web search, no
// files, no window context, and never a subscription's terminal tool (those can run commands).

final class AndroidLinkAppChat: AndroidChatBackend, @unchecked Sendable {
    @MainActor private var history: [[String: String]] = []
    private static let maxHistory = 20
    private static let system = "You are Coucou, a helpful assistant. The user is writing from their phone: answer briefly, in plain text."

    /// The model the phone is offered: none when the Mac's chat goes through a subscription.
    @MainActor
    static func currentModel(_ state: AppState) -> AndroidChatModel? {
        let provider = state.chatProvider
        guard provider != .cursor, provider != .copilot, !state.usesSubscription(provider) else { return nil }
        let model = state.activeChatModel
        guard !model.isEmpty else { return nil }
        return AndroidChatModel(id: "\(provider.rawValue)/\(model)", provider: provider.displayName, label: model)
    }

    func send(model: String, text: String, soFar: @escaping @Sendable (String) -> Void) async -> Result<String, AndroidChatFail> {
        await ask(model: model, text: text, soFar: soFar)
    }

    func reset() {
        Task { @MainActor in self.history = [] }
    }

    @MainActor
    private func ask(model: String, text: String, soFar: @escaping @Sendable (String) -> Void) async -> Result<String, AndroidChatFail> {
        let state = AppState.shared
        guard Self.currentModel(state)?.id == model else { return .failure(.failed) }
        let provider = state.chatProvider
        let name = state.activeChatModel
        let messages = history + [["role": "user", "content": text]]
        let result: Result<String, AndroidChatFail>
        if provider == .anthropic {
            result = await Self.anthropic(model: name, messages: messages)
        } else {
            let baseURL: String
            var key: String?
            if provider.isLocal {
                baseURL = LocalChat.normaliseURL(provider == .ollama ? state.ollamaServerURL : state.lmstudioServerURL)
            } else {
                switch provider {
                case .google: baseURL = "https://generativelanguage.googleapis.com/v1beta/openai"
                case .openai: baseURL = "https://api.openai.com/v1"
                case .deepseek: baseURL = "https://api.deepseek.com/v1"
                case .qwen: baseURL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
                case .moonshot: baseURL = "https://api.moonshot.cn/v1"
                case .anthropic, .ollama, .lmstudio, .cursor, .copilot: return .failure(.failed)
                }
                key = KeychainStore.shared.get(provider.keychainKey)
                if key?.isEmpty ?? true { return .failure(.noKey) }
            }
            do {
                let all = [["role": "system", "content": Self.system]] + messages
                result = .success(try await LocalChat.streamChat(baseURL: baseURL, model: name, messages: all, apiKey: key,
                                                                 onToken: { soFar($0) }))
            } catch LocalChatError.serverUnreachable {
                result = .failure(.unreachable)
            } catch {
                result = .failure(.provider)
            }
        }
        if case .success(let answer) = result, !Task.isCancelled {
            history = Array((messages + [["role": "assistant", "content": answer]]).suffix(Self.maxHistory))
        }
        return result
    }

    /// Claude, in one piece: the phone gets it when it is complete.
    @MainActor
    private static func anthropic(model: String, messages: [[String: String]]) async -> Result<String, AndroidChatFail> {
        guard let key = KeychainStore.shared.get("anthropic-api-key"), !key.isEmpty else { return .failure(.noKey) }
        var request = URLRequest(url: URL(string: "https://api.anthropic.com/v1/messages")!, timeoutInterval: 90)
        request.httpMethod = "POST"
        request.setValue(key, forHTTPHeaderField: "x-api-key")
        request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        // A conversation starts with the user's message.
        let turns = Array(messages.drop { $0["role"] != "user" })
        request.httpBody = try? JSONSerialization.data(withJSONObject: [
            "model": model, "max_tokens": 4096, "system": system, "messages": turns,
        ] as [String: Any])
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode else { return .failure(.unreachable) }
        if status == 401 || status == 403 { return .failure(.auth) }
        guard status == 200,
              let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let blocks = json["content"] as? [[String: Any]] else { return .failure(.provider) }
        let answer = blocks.compactMap { $0["text"] as? String }.joined()
        return answer.isEmpty ? .failure(.provider) : .success(answer)
    }
}
#endif
