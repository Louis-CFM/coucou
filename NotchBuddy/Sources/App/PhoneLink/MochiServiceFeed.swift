#if PHONE_LINK && !APPSTORE
import AppKit

// MARK: - What the Mochis may read of your services
//
// A Mochi given a service (its editor → Its tools) reads a short summary of it at each run:
// what Coucou already shows of GitHub, Stripe, Vercel, Resend, Cal.com, n8n, Notion, Crypto or
// Mail, built from the data the pollers keep (the same snapshots as the iPhone's). Only the
// services some Mochi was given are written, to one file brain reads, on this Mac only:
// ~/Library/Application Support/Coucou/Mochis/services.json. No key is ever in it. Every 10
// minutes; the file goes away when no Mochi needs it.

@MainActor
final class MochiServiceFeed {
    static let shared = MochiServiceFeed()

    /// The services the Mochis were given (the Mochis page keeps it up to date)
    static let neededKey = "mochiServicesNeeded"

    static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Coucou/Mochis/services.json")
    }

    private var loop: Task<Void, Never>?

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            // the pollers fill AppState first
            try? await Task.sleep(for: .seconds(60))
            while !Task.isCancelled {
                self?.write()
                try? await Task.sleep(for: .seconds(600), tolerance: .seconds(60))
            }
        }
    }

    /// The services the Mochis use, from the list brain gave the Mochis page.
    static func remember(_ mochis: [BrainMochi]) {
        let needed = Set(mochis.flatMap { $0.services ?? [] }).sorted()
        guard UserDefaults.standard.stringArray(forKey: neededKey) ?? [] != needed else { return }
        UserDefaults.standard.set(needed, forKey: neededKey)
        shared.write()
    }

    func write() {
        let needed = UserDefaults.standard.stringArray(forKey: Self.neededKey) ?? []
        guard !needed.isEmpty else {
            try? FileManager.default.removeItem(at: Self.file)
            return
        }
        var snapshots = ServiceSnapshots.all(from: AppState.shared)
        // Instagram is for the Mochis only: not in ServiceSnapshots.all, so not on the iPhone
        if needed.contains("instagram"), let ig = InstagramFeed.shared.snapshot() { snapshots[ig.pillId] = ig }
        // X and YouTube: the morning numbers an automation writes on GitHub (StatsWatchFeed)
        for id in ["x", "youtube"] where needed.contains(id) {
            if let s = StatsWatchFeed.shared.snapshot(id) { snapshots[s.pillId] = s }
        }
        var services: [String: String] = [:]
        for id in needed {
            guard let s = snapshots["integration_\(id)"] else { continue }
            services[id] = Self.markdown(s)
        }
        let payload: [String: Any] = ["updatedAt": ISO8601DateFormatter().string(from: Date()), "services": services]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? FileManager.default.createDirectory(at: Self.file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: Self.file, options: .atomic)
        // readable by this user only
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: Self.file.path)
    }

    /// A snapshot as a few lines of Markdown.
    static func markdown(_ s: ServiceSnapshot) -> String {
        let iso = ISO8601DateFormatter()
        var lines: [String] = []
        if !s.headline.isEmpty { lines.append(s.headline) }
        if !s.reason.isEmpty { lines.append(s.reason) }
        if let today = s.today, !today.isEmpty {
            lines.append("Today: " + today.map { "\($0.label) \($0.value)" }.joined(separator: " · "))
        }
        for section in s.sections where !section.items.isEmpty {
            lines.append("### \(section.title)")
            for item in section.items.prefix(12) {
                var line = "- \(item.title)"
                if !item.detail.isEmpty { line += " — \(item.detail)" }
                if let d = item.date { line += " (\(iso.string(from: d)))" }
                lines.append(line)
            }
        }
        if let months = s.months, !months.isEmpty {
            lines.append("### Month by month")
            for m in months.prefix(6) {
                lines.append("- \(m.month): " + m.stats.map { "\($0.label) \($0.value)" }.joined(separator: " · "))
            }
        }
        return lines.joined(separator: "\n")
    }
}
#endif
