import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

#if !APPSTORE

// MARK: - Settings → Android phone
//
// One box, styled like the iPhone one (same controls, same spacing). Off by default: turning the
// switch on starts the listener, turning it off stops everything. The pairing code (a QR code and
// the link) is shown only after a click, as on Windows/Linux, because whoever holds it can pair.

enum AndroidLinkQR {
    /// The link as a QR code, black on white with a quiet zone, scaled up without smoothing.
    static func image(for text: String, side: CGFloat = 180) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scale = max(1, floor(side / output.extent.width))
        let scaled = output.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let padded = scaled.composited(over: CIImage(color: .white).cropped(to: scaled.extent.insetBy(dx: -12, dy: -12)))
        let rep = NSCIImageRep(ciImage: padded)
        let image = NSImage(size: rep.size)
        image.addRepresentation(rep)
        return image
    }
}

struct AndroidLinkSettingsBox: View {
    @ObservedObject private var link = AndroidLinkService.shared
    @AppStorage(AndroidLinkService.enabledKey) private var enabled = false
    @AppStorage(AndroidLinkDefaultsFeatures.detailsKey) private var details = false
    @AppStorage(AndroidLinkDefaultsFeatures.answersKey) private var answers = false
    @AppStorage(AndroidLinkDefaultsFeatures.usageKey) private var usage = false
    @AppStorage(AndroidLinkDefaultsFeatures.launchKey) private var launch = false
    @AppStorage(AndroidLinkDefaultsFeatures.memoryKey) private var memory = false
    @AppStorage(AndroidLinkDefaultsFeatures.diffsKey) private var diffs = false
    @AppStorage(AndroidLinkDefaultsFeatures.recapKey) private var recap = false
    @AppStorage(AndroidLinkDefaultsFeatures.chatKey) private var chat = false
    @State private var services = Set(AndroidLinkDefaultsFeatures().services())
    @State private var showCode = false
    @State private var pairing: String?

    var body: some View {
        GroupBox("Android phone") {
            VStack(alignment: .leading, spacing: 6) {
                Toggle(String(localized: "android.link.toggle"), isOn: $enabled)
                    .onChange(of: enabled) { _, on in
                        showCode = false
                        pairing = nil
                        link.setEnabled(on)
                    }
                note(String(localized: "android.link.description"))
                if enabled {
                    status
                    if link.running {
                        Button(String(localized: showCode ? "android.link.hide" : "android.link.show")) {
                            showCode.toggle()
                            pairing = showCode ? link.pairingLink() : nil
                        }
                        if showCode { pairingCode }
                    }
                }
                Toggle(String(localized: "android.link.details"), isOn: $details)
                    .disabled(!enabled)
                    .onChange(of: details) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.details.description"))
                Toggle(String(localized: "android.link.answers"), isOn: $answers)
                    .disabled(!enabled)
                    .onChange(of: answers) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.answers.description"))
                Toggle(String(localized: "android.link.usage"), isOn: $usage)
                    .disabled(!enabled)
                    .onChange(of: usage) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.usage.description"))
                Toggle(String(localized: "android.link.launch"), isOn: $launch)
                    .disabled(!enabled)
                    .onChange(of: launch) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.launch.description"))
                Toggle(String(localized: "android.link.memory"), isOn: $memory)
                    .disabled(!enabled)
                    .onChange(of: memory) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.memory.description"))
                Toggle(String(localized: "android.link.diffs"), isOn: $diffs)
                    .disabled(!enabled)
                    .onChange(of: diffs) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.diffs.description"))
                Toggle(String(localized: "android.link.recap"), isOn: $recap)
                    .disabled(!enabled)
                    .onChange(of: recap) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.recap.description"))
                Toggle(String(localized: "android.link.chat"), isOn: $chat)
                    .disabled(!enabled)
                    .onChange(of: chat) { _, _ in link.switchesChanged() }
                note(String(localized: "android.link.chat.description"))
                note(String(localized: "android.link.services"))
                ForEach(AndroidLinkHub.serviceIds, id: \.self) { id in
                    Toggle(PillCatalog.definition(for: id)?.name ?? id, isOn: service(id))
                        .disabled(!enabled)
                }
            }
            .padding(6)
        }
    }

    /// One tick per service, none by default.
    private func service(_ id: String) -> Binding<Bool> {
        Binding(get: { services.contains(id) }, set: { on in
            if on { services.insert(id) } else { services.remove(id) }
            UserDefaults.standard.set(services.sorted(), forKey: AndroidLinkDefaultsFeatures.servicesKey)
            link.switchesChanged()
        })
    }

    @ViewBuilder private var status: some View {
        if let error = link.error {
            note(String(format: String(localized: "android.link.error %@"), error))
        } else if link.running {
            note(String(format: String(localized: "android.link.listening %lld"), Int64(link.port)))
        }
    }

    @ViewBuilder private var pairingCode: some View {
        if let text = pairing {
            note(String(localized: "android.link.scan"))
            if let image = AndroidLinkQR.image(for: text) {
                Image(nsImage: image)
                    .interpolation(.none)
                    .accessibilityLabel(Text("android.link.show"))
            }
            Text(text)
                .font(.system(size: 10, design: .monospaced))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Button(String(localized: "android.link.copy")) {
                    let pasteboard = NSPasteboard.general
                    pasteboard.clearContents()
                    pasteboard.setString(text, forType: .string)
                    // Mark pairing link/token as concealed and transient so clipboard managers do not persist it.
                    pasteboard.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
                    pasteboard.setData(Data(), forType: NSPasteboard.PasteboardType("org.nspasteboard.TransientType"))
                }
                Button(String(localized: "android.link.repair")) {
                    link.pairAgain()
                    pairing = link.pairingLink()
                }
            }
            note(String(localized: "android.link.repair.description"))
        } else {
            note(String(localized: "android.link.nolocal"))
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 11))
            .foregroundColor(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

#endif
