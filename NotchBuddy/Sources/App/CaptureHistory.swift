#if !APPSTORE
import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// Every screenshot Coucou took — ⌘⇧S (a part of the screen) and ⌘⇧2 (the whole screen), and the
/// annotated ones — kept 30 days on the Mac, in Coucou's folder, and shown in Memory → Screenshots.
/// They never leave the Mac unless you paste one somewhere or ask Claude about it.
@MainActor
final class CaptureHistory: ObservableObject {
    static let shared = CaptureHistory()
    /// How long a screenshot stays.
    static let keepDays = 30

    /// ~/Library/Application Support/Coucou/Captures (the temporary folder macOS empties on its own
    /// is only where the old ones were).
    static var folder: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Coucou/Captures", isDirectory: true)
    }

    enum Kind { case zone, screen, annotated }

    struct Item: Identifiable, Hashable {
        let url: URL
        let date: Date
        let kind: Kind
        var id: URL { url }
    }

    @Published private(set) var items: [Item] = []

    private init() {
        try? FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        bringOldOnes()
        reload()
    }

    /// The new file name of a capture, in the history's folder.
    static func file(_ prefix: String, at date: Date = Date()) -> URL {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        return folder.appendingPathComponent("\(prefix) \(f.string(from: date)).png")
    }

    /// A capture was saved: the old ones go, the page shows it.
    func added(keeping: Set<URL> = []) {
        prune(keeping: keeping)
        reload()
    }

    func reload() {
        let fm = FileManager.default
        let files = (try? fm.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: [.creationDateKey],
                                                 options: [.skipsHiddenFiles])) ?? []
        items = files.filter { $0.pathExtension.lowercased() == "png" }.map { url in
            let name = url.deletingPathExtension().lastPathComponent
            let kind: Kind = name.hasSuffix(" annotated") ? .annotated : name.hasPrefix("Screenshot ") ? .screen : .zone
            let date = (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            return Item(url: url, date: date, kind: kind)
        }.sorted { $0.date > $1.date }
    }

    /// Older than 30 days: to the Trash (never the one on the island or on screen).
    private func prune(keeping: Set<URL>) {
        let limit = Date().addingTimeInterval(-Double(Self.keepDays) * 86_400)
        for item in items where item.date < limit && !keeping.contains(item.url) {
            try? FileManager.default.trashItem(at: item.url, resultingItemURL: nil)
        }
    }

    /// The captures earlier versions kept in the temporary folder come along once.
    private func bringOldOnes() {
        let fm = FileManager.default
        let old = fm.temporaryDirectory.appendingPathComponent("CoucouCaptures", isDirectory: true)
        guard let files = try? fm.contentsOfDirectory(at: old, includingPropertiesForKeys: nil) else { return }
        for f in files where f.pathExtension.lowercased() == "png" {
            let to = Self.folder.appendingPathComponent(f.lastPathComponent)
            if !fm.fileExists(atPath: to.path) { try? fm.moveItem(at: f, to: to) }
        }
    }

    // MARK: - What you can do with one

    func open(_ item: Item) { NSWorkspace.shared.open(item.url) }

    func reveal(_ item: Item) { NSWorkspace.shared.activateFileViewerSelecting([item.url]) }

    func revealFolder() {
        try? FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        NSWorkspace.shared.open(Self.folder)
    }

    /// On the clipboard, as an image and as a file: ⌘V pastes it in a chat, a mail or a folder.
    func copy(_ item: Item) {
        guard let png = try? Data(contentsOf: item.url) else { return }
        let board = NSPasteboard.general
        board.clearContents()
        let entry = NSPasteboardItem()
        entry.setData(png, forType: .png)
        if let tiff = NSImage(data: png)?.tiffRepresentation { entry.setData(tiff, forType: .tiff) }
        entry.setString(item.url.absoluteString, forType: .fileURL)
        board.writeObjects([entry])
    }

    /// To the Trash, where it can still be put back.
    func delete(_ item: Item) {
        try? FileManager.default.trashItem(at: item.url, resultingItemURL: nil)
        reload()
    }

    // MARK: - Thumbnails

    private let thumbs = NSCache<NSURL, NSImage>()

    /// A decoded picture, handed from the background back to the page (it isn't changed after).
    private struct Decoded: @unchecked Sendable { let image: CGImage }

    /// A small copy of the picture (made once, off the main thread).
    func thumbnail(_ url: URL) async -> NSImage? {
        if let cached = thumbs.object(forKey: url as NSURL) { return cached }
        let made = await Task.detached(priority: .utility) { () -> Decoded? in
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                      kCGImageSourceCreateThumbnailFromImageAlways: true,
                      kCGImageSourceThumbnailMaxPixelSize: 640,
                      kCGImageSourceCreateThumbnailWithTransform: true,
                  ] as CFDictionary) else { return nil }
            return Decoded(image: cg)
        }.value
        guard let cg = made?.image else { return nil }
        let image = NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
        thumbs.setObject(image, forKey: url as NSURL)
        return image
    }
}

// MARK: - Memory → Screenshots

/// Every screenshot you took with Coucou, newest first, day by day. Click one to open it, drag it
/// where you want it, copy it, find it in the Finder or throw it away.
struct HubCapturesPage: View {
    @ObservedObject private var history = CaptureHistory.shared

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.captures"),
                        subtitle: String(localized: "hub.captures-sub")) {
            Button(String(localized: "hub.captures.folder")) { history.revealFolder() }
                .buttonStyle(HubButtonStyle())
        } content: {
            if history.items.isEmpty {
                HubEmptyState(text: String(localized: "hub.captures-empty"), color: "#22D3EE")
            }
            ForEach(days) { group in
                VStack(alignment: .leading, spacing: 10) {
                    HubLabel(title(of: group.day))
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 210, maximum: 320), spacing: 14)], alignment: .leading, spacing: 14) {
                        ForEach(group.items) { item in CaptureTile(item: item) }
                    }
                }
            }
        }
        .onAppear { history.reload() }
    }

    private struct Day: Identifiable { let day: Date; let items: [CaptureHistory.Item]; var id: Date { day } }

    /// The captures, by day.
    private var days: [Day] {
        let cal = Calendar.current
        let groups = Dictionary(grouping: history.items) { cal.startOfDay(for: $0.date) }
        return groups.keys.sorted(by: >).map { Day(day: $0, items: groups[$0] ?? []) }
    }

    private func title(of day: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(day) { return String(localized: "hub.captures.today") }
        if cal.isDateInYesterday(day) { return String(localized: "hub.captures.yesterday") }
        return day.formatted(.dateTime.weekday(.wide).day().month(.wide))
    }
}

private struct CaptureTile: View {
    let item: CaptureHistory.Item
    @State private var image: NSImage?
    @State private var hover = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack(alignment: .topTrailing) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color(hex: "#111214"))
                    .overlay {
                        if let image {
                            Image(nsImage: image)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .padding(6)
                        }
                    }
                    .aspectRatio(16 / 10, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(hover ? 0.18 : 0.07)))
                    .contentShape(Rectangle())
                    .onTapGesture { CaptureHistory.shared.open(item) }
                    .onDrag { NSItemProvider(contentsOf: item.url) ?? NSItemProvider() }
                if hover {
                    HStack(spacing: 4) {
                        HubIconButton(symbol: "doc.on.doc", help: String(localized: "hub.captures.copy")) { CaptureHistory.shared.copy(item) }
                        HubIconButton(symbol: "folder", help: String(localized: "hub.captures.reveal")) { CaptureHistory.shared.reveal(item) }
                        HubIconButton(symbol: "trash", help: String(localized: "hub.delete")) { CaptureHistory.shared.delete(item) }
                    }
                    .padding(6)
                    .background(RoundedRectangle(cornerRadius: 9).fill(Color.black.opacity(0.6)))
                    .padding(6)
                }
            }
            HStack(spacing: 6) {
                Text(item.date.formatted(date: .omitted, time: .shortened))
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(HubTheme.body)
                Spacer(minLength: 4)
                Text(badge)
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .foregroundColor(HubTheme.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(RoundedRectangle(cornerRadius: 5).fill(Color.white.opacity(0.06)))
            }
        }
        .onHover { hover = $0 }
        .task(id: item.url) { image = await CaptureHistory.shared.thumbnail(item.url) }
    }

    private var badge: String {
        switch item.kind {
        case .zone: return "⌘⇧S"
        case .screen: return "⌘⇧2"
        case .annotated: return String(localized: "hub.captures.annotated")
        }
    }
}
#endif
