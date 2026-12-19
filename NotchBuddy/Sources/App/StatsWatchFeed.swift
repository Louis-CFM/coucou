#if !APPSTORE
import Foundation

// MARK: - X and YouTube, for the Mochis
//
// The morning numbers of an automation that posts on X and YouTube, read from a JSON file on
// GitHub (with the GitHub token of Integrations), for the X Watch and YouTube Watch Mochis.
// Coucou never holds an X or YouTube key: the automation that has them writes the file, Coucou
// only reads it. The file:
//   {"updatedAt": "2026-12-13T06:02:11Z", "date": "2026-12-13",
//    "platforms": {"x":  {"name": "XWatch", "ok": true, "problems": [], "lines": ["Abonnés : 1 834 (+12)", …]},
//                  "yt": {"name": "YouTubeWatch", "ok": false, "problems": ["…"], "lines": […]}}}
// Where it is: UserDefaults "statsWatchFile" ("owner/repo/path/to/file.json"), or else
// watch_today.json next to Instagram's trial reels list (same repository, same folder).
// Read every 10 minutes; nothing shows in the notch.

@MainActor
final class StatsWatchFeed {
    static let shared = StatsWatchFeed()

    static let fileKey = "statsWatchFile"

    struct Platform {
        let name: String
        let ok: Bool
        let problems: [String]
        let lines: [String]
    }

    private(set) var platforms: [String: Platform] = [:]
    private(set) var writtenAt: Date?
    private(set) var readAt: Date?
    private(set) var error: String?

    private var loop: Task<Void, Never>?

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            try? await Task.sleep(for: .seconds(30))
            while !Task.isCancelled {
                await self?.read()
                try? await Task.sleep(for: .seconds(600), tolerance: .seconds(60))
            }
        }
    }

    /// "owner/repo/path" of the file, or nil when nothing says where it is.
    static var spec: String? {
        let clean: (String) -> String = {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "https://github.com/", with: "")
                .replacingOccurrences(of: "/blob/main/", with: "/")
        }
        let own = clean(UserDefaults.standard.string(forKey: fileKey) ?? "")
        if !own.isEmpty { return own }
        let trial = clean(UserDefaults.standard.string(forKey: InstagramFeed.trialLogKey) ?? "")
        guard !trial.isEmpty, let slash = trial.lastIndex(of: "/") else { return nil }
        return String(trial[..<slash]) + "/watch_today.json"
    }

    private func read() async {
        guard let spec = Self.spec else { platforms = [:]; error = nil; return }
        let parts = spec.split(separator: "/", maxSplits: 2).map(String.init)
        guard parts.count == 3,
              let path = parts[2].addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://api.github.com/repos/\(parts[0])/\(parts[1])/contents/\(path)") else {
            error = "Stats file: write it as owner/repo/path/to/file.json"
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.setValue("application/vnd.github.raw+json", forHTTPHeaderField: "Accept")
        if let gh = KeychainStore.shared.get("github-token"), !gh.isEmpty {
            req.setValue("Bearer \(gh)", forHTTPHeaderField: "Authorization")
        }
        guard let result = try? await URLSession.shared.data(for: req) else {
            error = "No connection to GitHub for the stats file"
            return
        }
        let (data, response) = result
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            error = code == 404
                ? "Stats file not found on GitHub (\(spec)): check the path, and that the GitHub token in Integrations can read that repository"
                : "GitHub refused the stats file (HTTP \(code))"
            return
        }
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            error = "The stats file on GitHub is not valid JSON"
            return
        }
        var found: [String: Platform] = [:]
        for (id, value) in json["platforms"] as? [String: Any] ?? [:] {
            guard let p = value as? [String: Any] else { continue }
            found[id] = Platform(name: p["name"] as? String ?? id,
                                 ok: p["ok"] as? Bool ?? true,
                                 problems: p["problems"] as? [String] ?? [],
                                 lines: p["lines"] as? [String] ?? [])
        }
        platforms = found
        writtenAt = (json["updatedAt"] as? String).flatMap { ISO8601DateFormatter().date(from: $0) }
        readAt = Date()
        error = nil
        #if PHONE_LINK
        MochiServiceFeed.shared.write()
        #endif
    }

    // MARK: What the Mochis read

    /// The summary a Mochi given "x" or "youtube" reads (MochiServiceFeed), nil when no file is set.
    /// The file calls YouTube "yt".
    func snapshot(_ service: String) -> ServiceSnapshot? {
        guard Self.spec != nil else { return nil }
        let pill = "integration_\(service)"
        let label = service == "x" ? "X" : "YouTube"
        if platforms.isEmpty {
            return ServiceSnapshot(pillId: pill, tone: .error, headline: "Can't read the \(label) numbers",
                                   reason: error ?? "The stats file has not been read yet", sections: [], updatedAt: Date())
        }
        guard let p = platforms[service == "youtube" ? "yt" : service] else {
            return ServiceSnapshot(pillId: pill, tone: .error, headline: "No \(label) numbers in the stats file",
                                   reason: error ?? "", sections: [], updatedAt: readAt ?? Date())
        }
        let local = Date.FormatStyle(date: .abbreviated, time: .shortened)
        var reason: [String] = []
        if let writtenAt {
            let hours = Int(Date().timeIntervalSince(writtenAt) / 3600)
            reason.append("Numbers written by the automation \(writtenAt.formatted(local)) local time, \(hours) h ago"
                          + (hours >= 20 ? " — STALE: the automation did not write today's numbers" : ""))
        }
        if let error { reason.append("Last read failed: \(error)") }
        var sections: [ServiceSection] = []
        if !p.problems.isEmpty {
            sections.append(ServiceSection(title: "PROBLEMS (the automation is broken)",
                                           items: p.problems.map { ServiceItem(title: $0, tone: .error) }))
        }
        if !p.lines.isEmpty {
            sections.append(ServiceSection(title: "Yesterday's report", items: p.lines.map { ServiceItem(title: $0) }))
        }
        return ServiceSnapshot(pillId: pill, tone: p.ok ? .ok : .error,
                               headline: p.ok ? "\(label): everything runs" : "\(label): PROBLEM",
                               reason: reason.joined(separator: " · "), sections: sections, updatedAt: readAt ?? Date())
    }
}
#endif
