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
    /// Optional: a JSON Lines file on GitHub ("owner/repo/path") listing the trial reels an
    /// automation published, one {"media_id": …} per line. Instagram's API doesn't say which
    /// reels are trials, so Coucou reads that list (with the GitHub token of Integrations)
    /// and marks each post TRIAL or PUBLIC for the Mochis.
    static let trialLogKey = "instagramTrialLog"

    @Published private(set) var username: String?
    @Published private(set) var followers: Int?
    @Published private(set) var posts: [InstagramPost] = []
    @Published private(set) var viewsToday: Int?
    @Published private(set) var error: String?
    @Published private(set) var readAt: Date?
    /// The trial reels' media IDs from the trial log; nil when no log is set
    @Published private(set) var trialIds: Set<String>?
    @Published private(set) var trialLogError: String?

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
        await readTrialLog()
        do {
            let id = try await accountId(token)
            let account = try await get("/\(id)", ["fields": "username,followers_count"], token: token)
            let media = try await get("/\(id)/media", [
                "fields": "id,caption,media_product_type,timestamp,permalink,like_count,comments_count", "limit": "50",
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
        trialIds = nil; trialLogError = nil
    }

    // MARK: Which reels are trials

    private func readTrialLog() async {
        let spec = (UserDefaults.standard.string(forKey: Self.trialLogKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "https://github.com/", with: "")
            .replacingOccurrences(of: "/blob/main/", with: "/")
        guard !spec.isEmpty else { trialIds = nil; trialLogError = nil; return }
        let parts = spec.split(separator: "/", maxSplits: 2).map(String.init)
        guard parts.count == 3,
              let path = parts[2].addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://api.github.com/repos/\(parts[0])/\(parts[1])/contents/\(path)") else {
            trialLogError = "Trial reels list: write it as owner/repo/path/to/file.jsonl"
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.setValue("application/vnd.github.raw+json", forHTTPHeaderField: "Accept")
        if let gh = KeychainStore.shared.get("github-token"), !gh.isEmpty {
            req.setValue("Bearer \(gh)", forHTTPHeaderField: "Authorization")
        }
        guard let result = try? await URLSession.shared.data(for: req) else {
            trialLogError = "No connection to GitHub for the trial reels list"
            return
        }
        let (data, response) = result
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            trialLogError = code == 404
                ? "Trial reels list not found on GitHub: check the path, and that the GitHub token in Integrations can read that repository"
                : "GitHub refused the trial reels list (HTTP \(code))"
            return
        }
        var ids = Set<String>()
        for line in String(decoding: data, as: UTF8.self).split(whereSeparator: \.isNewline) {
            guard let row = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
            if let id = row["media_id"] as? String { ids.insert(id) }
            else if let id = row["media_id"] as? Int { ids.insert(String(id)) }
        }
        trialIds = ids
        trialLogError = nil
    }

    /// TRIAL or PUBLIC, when a trial list is set
    private func isTrial(_ p: InstagramPost) -> Bool? {
        trialIds.map { $0.contains(p.id) }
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
        let day1: ([InstagramPost]) -> Int = { $0.filter { now.timeIntervalSince($0.date) <= 24 * 3600 }.count }
        let day2: ([InstagramPost]) -> Int = { $0.filter { (86_400.0...172_800.0).contains(now.timeIntervalSince($0.date)) }.count }
        func last(_ list: [InstagramPost], _ what: String) {
            if let date = list.map(\.date).max() {
                lines.append("Last \(what) \(Int(now.timeIntervalSince(date) / 3600)) h ago (\(date.formatted(local)), local time)")
            } else {
                lines.append("No \(what) in the last 50 posts")
            }
        }
        if trialIds != nil {
            let trials = posts.filter { isTrial($0) == true }, publics = posts.filter { isTrial($0) == false }
            last(trials, "trial reel")
            lines.append("\(day1(trials)) trial reels in the last 24 h, \(day2(trials)) in the 24 h before")
            lines.append("\(day1(publics)) public posts in the last 24 h")
        } else {
            last(posts, "post")
            lines.append("\(day1(posts)) posts in the last 24 h, \(day2(posts)) in the 24 h before")
        }
        if let trialLogError { lines.append(trialLogError) }
        if let viewsToday { lines.append("Account views today: \(number(viewsToday))") }
        if let error { lines.append("Last read failed: \(error)") }
        if let readAt { lines.append("Read at \(readAt.formatted(local)), local time") }

        // by local day, so "yesterday" is whole for the morning recap (a section shows 12 posts at most)
        var sections: [ServiceSection] = []
        let calendar = Calendar.current
        let read = "views read \(readAt?.formatted(local) ?? "?")"
        let groups: [(String, (InstagramPost) -> Bool)] = trialIds != nil
            ? [("TRIAL reels", { self.isTrial($0) == true }), ("PUBLIC posts", { self.isTrial($0) == false })]
            : [("Posts", { _ in true })]
        for (name, belongs) in groups {
            let today = posts.filter { belongs($0) && calendar.isDateInToday($0.date) }
            let yesterday = posts.filter { belongs($0) && calendar.isDateInYesterday($0.date) }
            let views = yesterday.compactMap(\.views)
            lines.append("Yesterday: \(yesterday.count) \(name.lowercased()), \(number(views.reduce(0, +))) views in all")
            if !today.isEmpty {
                sections.append(ServiceSection(title: "\(name) — today, newest first (\(read))", items: today.prefix(12).map(item)))
            }
            if !yesterday.isEmpty {
                // yesterday by views, most viewed first: the top and the flop are the first and the last
                let ranked = yesterday.sorted { ($0.views ?? -1) > ($1.views ?? -1) }
                let shown = ranked.count > 12 ? Array(ranked.prefix(6) + ranked.suffix(6)) : ranked
                sections.append(ServiceSection(title: "\(name) — yesterday, most viewed first (\(read))", items: shown.map(item)))
            }
        }
        let older = posts.filter { !calendar.isDateInToday($0.date) && !calendar.isDateInYesterday($0.date) }.prefix(8)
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
        let kind = p.kind.isEmpty ? "POST" : p.kind
        var parts = [isTrial(p).map { $0 ? "TRIAL \(kind)" : "PUBLIC \(kind)" } ?? kind]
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
