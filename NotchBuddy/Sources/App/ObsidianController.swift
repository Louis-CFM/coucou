import AppKit
import Combine
import Foundation

/// One note of the vault, for the card's "recent" list.
struct ObsidianNote: Identifiable, Equatable, Sendable {
    let path: String          // relative to the vault
    let modified: Date
    var id: String { path }
    var title: String { ObsidianVault.title(ofRelativePath: path) }
}

/// The Obsidian pill: the vault Obsidian has open, today's daily note, the last notes edited, and a
/// field that adds a line to today's note. Local files only: no account, no network, no plugin.
/// It reads only while the pill is declared, once a minute; nothing runs when it isn't.
@MainActor
final class ObsidianController: ObservableObject {
    static let shared = ObsidianController()
    nonisolated static let pillId = ObsidianVault.pillId

    @Published private(set) var vault: ObsidianVault.Vault?
    @Published private(set) var todayPath = ""
    @Published private(set) var todayExists = false
    @Published private(set) var recent: [ObsidianNote] = []
    @Published private(set) var loaded = false
    /// A short line after a capture ("Added to today's note") or an error, then nil again.
    @Published private(set) var notice: String?

    private var settings = ObsidianVault.DailyNotes()
    private var timer: Timer?
    private var cancellables = Set<AnyCancellable>()
    private var scanning = false

    private var isPillActive: Bool {
        AppState.shared.activeIntegrations.contains(Self.pillId)
            || AppState.shared.mainPillId == Self.pillId
    }

    private init() {
        AppState.shared.$activeIntegrations
            .map { $0.contains(Self.pillId) }
            .removeDuplicates()
            .sink { [weak self] _ in DispatchQueue.main.async { self?.updatePolling() } }
            .store(in: &cancellables)
    }

    func start() { updatePolling() }

    private func updatePolling() {
        if isPillActive {
            guard timer == nil else { return }
            timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in
                Task { @MainActor in ObsidianController.shared.refresh() }
            }
            timer?.tolerance = 10
            refresh()
        } else {
            timer?.invalidate()
            timer = nil
        }
    }

    /// Re-reads Obsidian's settings and the vault. Cheap: two small JSON files, then a walk of
    /// the vault off the main thread.
    func refresh() {
        guard !DemoEngine.isPollerPaused else { return }
        let found = (try? Data(contentsOf: ObsidianVault.configURL)).flatMap(ObsidianVault.pickVault(fromConfig:))
        let exists = found.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
        guard let vault = found, exists else {
            self.vault = nil
            recent = []
            loaded = true
            return
        }
        self.vault = vault
        let root = URL(fileURLWithPath: vault.path, isDirectory: true)
        settings = ObsidianVault.dailyNotes(fromConfig: try? Data(contentsOf:
            root.appendingPathComponent(".obsidian/daily-notes.json")))
        todayPath = ObsidianVault.dailyNotePath(settings, date: Date())
        todayExists = FileManager.default.fileExists(atPath: root.appendingPathComponent(todayPath).path)
        guard !scanning else { return }
        scanning = true
        Task.detached(priority: .utility) {
            let notes = Self.recentNotes(in: root, limit: 4)
            await MainActor.run {
                let me = ObsidianController.shared
                me.scanning = false
                if me.vault?.path == root.path { me.recent = notes }
                me.loaded = true
            }
        }
    }

    /// The most recently edited notes. Hidden folders (.obsidian, .trash, .git) are skipped, and
    /// the walk stops after 20 000 entries so a huge vault can't keep the Mac busy.
    nonisolated private static func recentNotes(in root: URL, limit: Int) -> [ObsidianNote] {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .isRegularFileKey]
        guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys,
                                                          options: [.skipsHiddenFiles, .skipsPackageDescendants])
        else { return [] }
        let base = root.standardizedFileURL.path + "/"
        var notes: [ObsidianNote] = []
        var seen = 0
        for case let url as URL in walker {
            seen += 1
            if seen > 20_000 { break }
            let full = url.standardizedFileURL.path
            guard full.hasPrefix(base) else { continue }
            let relative = String(full.dropFirst(base.count))
            guard ObsidianVault.isNote(relativePath: relative),
                  let values = try? url.resourceValues(forKeys: Set(keys)),
                  values.isRegularFile == true, let date = values.contentModificationDate else { continue }
            notes.append(ObsidianNote(path: relative, modified: date))
        }
        return Array(notes.sorted { $0.modified > $1.modified }.prefix(limit))
    }

    /// Adds "- HH:mm text" at the end of today's daily note. A missing note is created, from the
    /// Daily notes template when there is one, so it looks the same as one Obsidian made.
    @discardableResult
    func capture(_ text: String) -> Bool {
        guard let vault, let line = ObsidianVault.captureLine(text, date: Date()) else { return false }
        let root = URL(fileURLWithPath: vault.path, isDirectory: true)
        let path = ObsidianVault.dailyNotePath(settings, date: Date())
        let file = root.appendingPathComponent(path)
        do {
            if FileManager.default.fileExists(atPath: file.path) {
                let handle = try FileHandle(forUpdating: file)
                defer { try? handle.close() }
                let end = try handle.seekToEnd()
                var last = ""
                if end > 0 {
                    try handle.seek(toOffset: end - 1)
                    last = String(decoding: try handle.readToEnd() ?? Data(), as: UTF8.self)
                }
                try handle.seekToEnd()
                try handle.write(contentsOf: Data(ObsidianVault.appending(line, to: last).utf8))
            } else {
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                var start = ""
                if let template = settings.template,
                   let text = try? String(contentsOf: root.appendingPathComponent(template), encoding: .utf8) {
                    start = ObsidianVault.fillTemplate(text, title: ObsidianVault.title(ofRelativePath: path), date: Date())
                }
                try Data(ObsidianVault.appending(line, to: start).utf8).write(to: file, options: .atomic)
            }
        } catch {
            show(String(localized: "obsidian.capture.failed", defaultValue: "Couldn't write to today's note"))
            return false
        }
        show(String(localized: "obsidian.capture.done", defaultValue: "Added to today's note"))
        refresh()
        return true
    }

    /// Opens a note in Obsidian (or the vault itself with no path). Falls back to the file's
    /// default app when Obsidian isn't installed.
    func open(_ relativePath: String? = nil) {
        guard let vault else {
            if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "md.obsidian") {
                NSWorkspace.shared.openApplication(at: app, configuration: .init(), completionHandler: nil)
            }
            return
        }
        if NSWorkspace.shared.urlForApplication(withBundleIdentifier: "md.obsidian") != nil,
           let url = ObsidianVault.openURL(vault: vault, relativePath: relativePath) {
            NSWorkspace.shared.open(url)
        } else if let relativePath {
            NSWorkspace.shared.open(URL(fileURLWithPath: vault.path).appendingPathComponent(relativePath))
        }
    }

    private func show(_ text: String) {
        notice = text
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            if self?.notice == text { self?.notice = nil }
        }
    }
}
