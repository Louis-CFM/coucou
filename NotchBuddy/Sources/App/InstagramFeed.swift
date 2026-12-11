#if !APPSTORE
import Foundation

// MARK: - Instagram, for the Mochis
//
// Settings → Integrations → Instagram: an Instagram Graph API token for a professional account,
// kept in the Keychain ("instagram-token"). Every 30 minutes Coucou reads the account (username,
// followers), its last 30 posts, and the views of the posts of the last 3 days. Nothing shows in
// the notch: a Mochi given Instagram (its editor → Its tools) reads a summary of it at each run
// (MochiServiceFeed), to say what worked, what didn't, and when posting stopped.
// Read-only, only to graph.facebook.com or graph.instagram.com, with the user's own token.

struct InstagramPost: Equatable, Sendable {
    let id: String
    let caption: String
    let kind: String            // REELS, FEED…
    let date: Date
    let permalink: String
    var views: Int?
    let likes: Int?
    let comments: Int?
}

@MainActor
final class InstagramFeed: ObservableObject {
    static let shared = InstagramFeed()

    static let tokenKey = "instagram-token"
    /// The account's ID, found from the token on the first read (or typed in Settings)
    static let accountKey = "instagramAccountId"
    /// The first follower count seen each day ("2026-12-11": 59860), the last 14 days
    private static let followersKey = "instagramFollowersByDay"

    @Published private(set) var username: String?
    @Published private(set) var followers: Int?
    @Published private(set) var posts: [InstagramPost] = []
    @Published private(set) var viewsToday: Int?
    @Published private(set) var error: String?
    @Published private(set) var readAt: Date?

    private var loop: Task<Void, Never>?
    private var polling = false

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            while !Task.isCancelled {
                await self?.poll()
                try? await Task.sleep(for: .seconds(1800), tolerance: .seconds(120))
            }
        }
    }

    /// After the token changed in Settings.
    func pollNow() {
        Task { await poll() }
    }

    // MARK: Reading

    private struct GraphError: Error { let message: String }

    private var token: String? {
        KeychainStore.shared.get(Self.tokenKey)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Instagram Login tokens start with "IG" and live on graph.instagram.com; Facebook Login
    /// tokens (EAA…) on graph.facebook.com.
    private func base(_ token: String) -> String {
        token.hasPrefix("IG") ? "https://graph.instagram.com/v22.0" : "https://graph.facebook.com/v22.0"
    }

    private func get(_ path: String, _ params: [String: String], token: String) async throws -> [String: Any] {
        var c = URLComponents(string: base(token) + path)!
        c.queryItems = params.map { URLQueryItem(name: $0.key, value: $0.value) }
        var req = URLRequest(url: c.url!, timeoutInterval: 20)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await URLSession.shared.data(for: req) }
        catch { throw GraphError(message: "No connection to Instagram (\(error.localizedDescription))") }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            let e = json["error"] as? [String: Any]
            let message = (e?["message"] as? String) ?? "HTTP \(code)"
            if (e?["code"] as? Int) == 190 {
                throw GraphError(message: "The Instagram token is expired or revoked: paste a new one in Settings → Integrations → Instagram (\(message))")
            }
            throw GraphError(message: "Instagram refused: \(message)")
        }
        return json
    }

    /// The professional account behind the token: typed in Settings, or found once and kept.
    private func accountId(_ token: String) async throws -> String {
        if let id = UserDefaults.standard.string(forKey: Self.accountKey)?.trimmingCharacters(in: .whitespaces), !id.isEmpty {
            return id
        }
        if token.hasPrefix("IG") {
            let me = try await get("/me", ["fields": "user_id,username"], token: token)
            guard let id = (me["user_id"] as? String) ?? (me["id"] as? String) else {
                throw GraphError(message: "Instagram didn't say which account this token is for")
            }
            UserDefaults.standard.set(id, forKey: Self.accountKey)
            return id
        }
        let pages = try await get("/me/accounts", ["fields": "instagram_business_account", "limit": "50"], token: token)
        let found = (pages["data"] as? [[String: Any]] ?? [])
            .compactMap { ($0["instagram_business_account"] as? [String: Any])?["id"] as? String }
            .first
        guard let found else {
            throw GraphError(message: "No Instagram professional account linked to this token's Facebook pages: type the account ID in Settings → Integrations → Instagram")
        }
        UserDefaults.standard.set(found, forKey: Self.accountKey)
        return found
    }

    private func poll() async {
        guard !DemoEngine.isPollerPaused, !polling else { return }
        guard let token, !token.isEmpty else {
            if username != nil || error != nil || !posts.isEmpty { clear() }
            return
        }
        polling = true
        defer { polling = false }
        do {
            let id = try await accountId(token)
            let account = try await get("/\(id)", ["fields": "username,followers_count"], token: token)
            let media = try await get("/\(id)/media", [
                "fields": "id,caption,media_product_type,timestamp,permalink,like_count,comments_count", "limit": "30",
            ], token: token)
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime]
            var list: [InstagramPost] = (media["data"] as? [[String: Any]] ?? []).compactMap { m in
                guard let mid = m["id"] as? String, let ts = m["timestamp"] as? String,
                      let date = iso.date(from: ts.replacingOccurrences(of: "+0000", with: "Z")) else { return nil }
                return InstagramPost(id: mid, caption: (m["caption"] as? String) ?? "",
                                     kind: (m["media_product_type"] as? String) ?? "",
                                     date: date, permalink: (m["permalink"] as? String) ?? "",
                                     views: nil, likes: m["like_count"] as? Int, comments: m["comments_count"] as? Int)
            }
            // views of the last 3 days: what a morning recap needs, a few calls every 30 minutes
            let recent = Date().addingTimeInterval(-3 * 24 * 3600)
            let old = Dictionary(uniqueKeysWithValues: posts.map { ($0.id, $0.views) })
            for i in list.indices {
                guard list[i].date > recent else { list[i].views = old[list[i].id] ?? nil; continue }
                if let ins = try? await get("/\(list[i].id)/insights", ["metric": "views"], token: token),
                   let row = (ins["data"] as? [[String: Any]])?.first(where: { $0["name"] as? String == "views" }),
                   let value = ((row["values"] as? [[String: Any]])?.first?["value"] as? Int)
                    ?? ((row["total_value"] as? [String: Any])?["value"] as? Int) {
                    list[i].views = value
                }
            }
            let today = try? await get("/\(id)/insights", ["metric": "views", "period": "day", "metric_type": "total_value"], token: token)
            let todayViews = ((today?["data"] as? [[String: Any]])?.first?["total_value"] as? [String: Any])?["value"] as? Int

            username = account["username"] as? String
            followers = account["followers_count"] as? Int
            if let f = followers { rememberFollowers(f) }
            posts = list
            viewsToday = todayViews
            error = nil
            readAt = Date()
        } catch let e as GraphError {
            error = e.message
        } catch {
            self.error = error.localizedDescription
        }
        #if PHONE_LINK
        MochiServiceFeed.shared.write()
        #endif
    }

    private func clear() {
        username = nil; followers = nil; posts = []; viewsToday = nil; error = nil; readAt = nil
    }

    // MARK: Followers by day

    private static func dayKey(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    private func rememberFollowers(_ count: Int) {
        var byDay = UserDefaults.standard.dictionary(forKey: Self.followersKey) as? [String: Int] ?? [:]
        let key = Self.dayKey(Date())
        guard byDay[key] == nil else { return }
        byDay[key] = count
        let keep = byDay.keys.sorted().suffix(14)
        byDay = byDay.filter { keep.contains($0.key) }
        UserDefaults.standard.set(byDay, forKey: Self.followersKey)
    }

    // MARK: What the Mochis read

    /// The summary a Mochi given Instagram reads (MochiServiceFeed), nil without a token.
    func snapshot() -> ServiceSnapshot? {
        guard token?.isEmpty == false else { return nil }
        if username == nil, let error {
            return ServiceSnapshot(pillId: "integration_instagram", tone: .error, headline: "Can't read Instagram",
                                   reason: error, sections: [], updatedAt: Date())
        }
        guard let username else { return nil }
        let now = Date()
        let local = Date.FormatStyle(date: .abbreviated, time: .shortened)
        let number: (Int) -> String = { $0.formatted(.number) }

        var lines: [String] = []
        if let last = posts.map(\.date).max() {
            let hours = Int(now.timeIntervalSince(last) / 3600)
            lines.append("Last post \(hours) h ago (\(last.formatted(local)), local time)")
        } else {
            lines.append("No post yet")
        }
        let day1 = posts.filter { now.timeIntervalSince($0.date) <= 24 * 3600 }.count
        let day2 = posts.filter { (86_400.0...172_800.0).contains(now.timeIntervalSince($0.date)) }.count
        lines.append("\(day1) posts in the last 24 h, \(day2) in the 24 h before")
        if let viewsToday { lines.append("Account views today: \(number(viewsToday))") }
        if let error { lines.append("Last read failed: \(error)") }
        if let readAt { lines.append("Read at \(readAt.formatted(local)), local time") }

        var sections: [ServiceSection] = []
        let recent = posts.filter { now.timeIntervalSince($0.date) <= 3 * 24 * 3600 }
        if !recent.isEmpty {
            sections.append(ServiceSection(title: "Posts of the last 3 days, newest first (views read \(readAt?.formatted(local) ?? "?"))",
                                           items: recent.map(item)))
        }
        let older = posts.filter { now.timeIntervalSince($0.date) > 3 * 24 * 3600 }.prefix(10)
        if !older.isEmpty {
            sections.append(ServiceSection(title: "Older posts", items: older.map(item)))
        }
        let byDay = UserDefaults.standard.dictionary(forKey: Self.followersKey) as? [String: Int] ?? [:]
        if !byDay.isEmpty {
            let items = byDay.keys.sorted(by: >).prefix(7).map {
                ServiceItem(title: "\($0): \(number(byDay[$0] ?? 0)) followers (first read of the day)")
            }
            sections.append(ServiceSection(title: "Followers by day", items: Array(items)))
        }
        let followerLine = followers.map { " · \(number($0)) followers" } ?? ""
        return ServiceSnapshot(pillId: "integration_instagram", tone: error == nil ? .ok : .warning,
                               headline: "@\(username)\(followerLine)", reason: lines.joined(separator: " · "),
                               sections: sections, updatedAt: readAt ?? now)
    }

    private func item(_ p: InstagramPost) -> ServiceItem {
        let first = p.caption.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let title = first.isEmpty ? "(no caption)" : String(first.prefix(90))
        var parts = [p.kind.isEmpty ? "POST" : p.kind]
        if let v = p.views { parts.append("\(v.formatted(.number)) views") }
        if let l = p.likes { parts.append("\(l.formatted(.number)) likes") }
        if let c = p.comments { parts.append("\(c.formatted(.number)) comments") }
        parts.append("posted \(p.date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened))) local time")
        if !p.permalink.isEmpty { parts.append(p.permalink) }
        return ServiceItem(title: title, detail: parts.joined(separator: " · "),
                           tone: .idle, date: p.date, url: p.permalink.isEmpty ? nil : p.permalink)
    }
}
#endif
