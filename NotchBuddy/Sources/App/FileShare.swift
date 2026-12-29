import AppKit
import SwiftUI

/// Sends the dropped files out of the notch: AirDrop, Messages, the system's Share menu, the
/// clipboard. Everything goes through macOS's own sharing services: the person picks who receives
/// it there, and Coucou sends nothing by itself.
@MainActor
final class FileShare: NSObject {
    static let shared = FileShare()

    static let airDropExists = NSSharingService(named: .sendViaAirDrop) != nil

    /// Where the AirDrop tile sits on the drop card, in the island's hosting view (top-left origin).
    static var airDropFrame: CGRect = .zero

    // Kept while macOS shows its window: neither is retained by the system.
    private var service: NSSharingService?
    private var picker: NSSharingServicePicker?
    /// The app to give the focus back to once the sharing window closes.
    private var previousApp: NSRunningApplication?

    /// True when the pointer is on the AirDrop tile of the drop card.
    static func isOverAirDrop(_ point: CGPoint, state: AppState) -> Bool {
        airDropExists && state.view == .upload && airDropFrame.insetBy(dx: -4, dy: -4).contains(point)
    }

    // MARK: - Services

    func airDrop(_ files: [URL]) {
        if !start(.sendViaAirDrop, files) {
            SoundEngine.shared.play("error")
            AppState.shared.noteMessage = String(localized: "share.airdrop-unavailable")
            NotificationCenter.default.post(name: .hookExpand, object: IslandView.note)
        }
    }

    @discardableResult
    private func start(_ name: NSSharingService.Name, _ files: [URL]) -> Bool {
        guard !files.isEmpty, let service = NSSharingService(named: name),
              service.canPerform(withItems: files) else { return false }
        let front = NSWorkspace.shared.frontmostApplication
        previousApp = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : front
        self.service = service
        service.delegate = self
        // The island makes room, and Coucou comes forward: macOS opens the window behind otherwise.
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
        NSApp.activate(ignoringOtherApps: true)
        service.perform(withItems: files)
        appendAppLog("nb.log", "[Share] \(files.count) file(s) to \(name.rawValue)")
        return true
    }

    private func finished() {
        service = nil
        // A long transfer can end while the person is elsewhere: only Coucou's own turn is given back.
        if NSApp.isActive { previousApp?.activate() }
        previousApp = nil
    }

    // MARK: - The "…" menu

    func showMenu(state: AppState) {
        guard let drop = state.droppedFile, let window = NSApp.windows.first(where: { $0 is IslandPanel }),
              let view = window.contentView else { return }
        let files = drop.toSend()
        let menu = NSMenu()
        menu.autoenablesItems = false

        func add(_ title: String, _ symbol: String, _ action: Selector) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            item.representedObject = files
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            menu.addItem(item)
        }
        // Several files: the chat reads one, so the question is about the first, by name.
        if drop.count > 1 {
            add("\(String(localized: "Ask a question")) (\(drop.name))", "bubble.left", #selector(askAboutFirst))
            menu.addItem(.separator())
        }
        if let messages = NSSharingService(named: .composeMessage), messages.canPerform(withItems: files) {
            add(messages.title, "message", #selector(sendByMessages(_:)))
        }
        add(String(localized: "Share…"), "square.and.arrow.up", #selector(openPicker(_:)))
        menu.addItem(.separator())
        add(String(localized: "Copy"), "doc.on.doc", #selector(copyFiles(_:)))
        add(String(localized: "share.copy-path"), "link", #selector(copyPaths(_:)))
        add(String(localized: "share.show-in-finder"), "folder", #selector(showInFinder(_:)))
        menu.popUp(positioning: nil, at: pointer(in: view), in: view)
    }

    private func pointer(in view: NSView) -> NSPoint {
        guard let window = view.window else { return .zero }
        return view.convert(window.convertPoint(fromScreen: NSEvent.mouseLocation), from: nil)
    }

    private func files(of sender: NSMenuItem) -> [URL] { sender.representedObject as? [URL] ?? [] }

    @objc private func askAboutFirst() {
        withAnimation(.easeInOut(duration: 0.22)) { AppState.shared.view = .prompt }
    }

    @objc private func sendByMessages(_ sender: NSMenuItem) { start(.composeMessage, files(of: sender)) }

    /// The system's Share menu: Notes, Mail, and whatever apps the person has.
    @objc private func openPicker(_ sender: NSMenuItem) {
        guard let view = NSApp.windows.first(where: { $0 is IslandPanel })?.contentView else { return }
        let picker = NSSharingServicePicker(items: files(of: sender))
        self.picker = picker
        let p = pointer(in: view)
        // After the first menu has closed.
        Task { @MainActor in
            picker.show(relativeTo: NSRect(x: p.x, y: p.y, width: 1, height: 1), of: view, preferredEdge: .minY)
        }
    }

    @objc private func copyFiles(_ sender: NSMenuItem) {
        put(files(of: sender).map { $0 as NSURL })
    }

    @objc private func copyPaths(_ sender: NSMenuItem) {
        put([files(of: sender).map(\.path).joined(separator: "\n") as NSString])
    }

    private func put(_ objects: [any NSPasteboardWriting]) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects(objects)
        SoundEngine.shared.play("pop")
        NotificationCenter.default.post(name: .triggerEmote, object: BotEmote.happy)
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
    }

    @objc private func showInFinder(_ sender: NSMenuItem) {
        NSWorkspace.shared.activateFileViewerSelecting(files(of: sender))
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
    }
}

extension FileShare: @preconcurrency NSSharingServiceDelegate {
    func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
        finished()
        SoundEngine.shared.play("send")
        NotificationCenter.default.post(name: .triggerEmote, object: BotEmote.wink)
    }

    /// Also called when the person closes the window without sending: nothing to say then.
    func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: any Error) {
        finished()
        let e = error as NSError
        if !(e.domain == NSCocoaErrorDomain && e.code == NSUserCancelledError) {
            appendAppLog("nb.log", "[Share] failed: \(e.domain) \(e.code)")
        }
    }
}

// MARK: - Views

/// On the drop card while a file is dragged over it: let go here and AirDrop opens at once.
struct AirDropTarget: View {
    @ObservedObject var state: AppState

    var body: some View {
        if FileShare.airDropExists {
            let on = state.dropOnAirDrop
            let blue = Color(hex: "#0A84FF")
            VStack(spacing: 6) {
                Image(systemName: "dot.radiowaves.left.and.right")
                    .font(.system(size: 17, weight: .medium))
                Text(verbatim: "AirDrop")
                    .font(.system(size: 10.5, weight: .medium))
            }
            .foregroundColor(on ? .white : Color(hex: "#D5D7DB"))
            .frame(width: 60, height: 84)
            .background(on ? blue.opacity(0.75) : Color.white.opacity(0.07))
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(on ? blue : Color.clear, lineWidth: 1))
            .scaleEffect(on ? 1.05 : 1)
            .animation(.spring(response: 0.28, dampingFraction: 0.7), value: on)
            .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { FileShare.airDropFrame = $0 }
        }
    }
}

/// What to do with the dropped files. One file: ask, mail, AirDrop. Several: AirDrop first, since
/// a question is about one file (it's in the "…" menu). The rest is behind "…".
struct ChooseActions: View {
    @ObservedObject var state: AppState
    let askTitle: LocalizedStringKey
    let go: (IslandView) -> Void

    var body: some View {
        let several = (state.droppedFile?.count ?? 1) > 1
        HStack(spacing: 8) {
            if several {
                if FileShare.airDropExists { airDrop(primary: true) }
                pill(primary: !FileShare.airDropExists, action: { go(.mail) }) { Text("Send by email") }
            } else {
                pill(primary: true, action: { go(.prompt) }) { Text(askTitle) }
                pill(primary: false, action: { go(.mail) }) { Text("Send by email") }
                if FileShare.airDropExists { airDrop(primary: false) }
            }
            Button { FileShare.shared.showMenu(state: state) } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(Color(hex: "#F1F2F4"))
                    .frame(width: 26, height: 26)
                    .background(Color.white.opacity(0.09), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("share.more"))
        }
    }

    private func airDrop(primary: Bool) -> some View {
        pill(primary: primary, action: { FileShare.shared.airDrop(state.droppedFile?.toSend() ?? []) }) {
            HStack(spacing: 5) {
                Image(systemName: "dot.radiowaves.left.and.right").font(.system(size: 11, weight: .medium))
                Text(verbatim: "AirDrop")
            }
        }
    }

    private func pill<L: View>(primary: Bool, action: @escaping () -> Void, @ViewBuilder label: () -> L) -> some View {
        Button(action: action) {
            label()
                .font(.system(size: 12.5, weight: .medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .foregroundColor(primary ? Color(hex: "#0B0C0E") : Color(hex: "#F1F2F4"))
                .padding(.horizontal, 13)
                .frame(height: 26)
                .background(primary ? Color(hex: "#F5F6F8") : Color.white.opacity(0.09), in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }
}
