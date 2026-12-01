#if !APPSTORE
import AppKit
import AVFoundation

// The onboarding's screens 5 and 6: what you want from Coucou, then one short screen for each
// thing picked, with a live try where there is one. Every feature picked brings its Mochi onto
// the stage, in an outfit drawn at random from the wardrobe.

struct OnboardingFeature: Identifiable, Equatable {
    let id: String
    /// Its name (a catalog key, or a name that is never translated).
    let title: String
    let localizedTitle: Bool
    /// One line on its card.
    let card: String
    /// What Mochi says on its screen.
    let detail: String
    let color: String
    let symbol: String

    var name: String { localizedTitle ? String(localized: String.LocalizationValue(title)) : title }

    static var all: [OnboardingFeature] {
        var list: [OnboardingFeature] = [
            .init(id: "flow", title: "Flow", localizedTitle: false, card: "onboarding.f.flow.card",
                  detail: "onboarding.f.flow.detail %@", color: "#FB923C", symbol: "mic"),
            .init(id: "notetaker", title: "Notetaker", localizedTitle: false, card: "onboarding.f.notetaker.card",
                  detail: "onboarding.f.notetaker.detail", color: "#3B9EFF", symbol: "record.circle"),
            .init(id: "voice", title: "OK Coucou", localizedTitle: false, card: "onboarding.f.voice.card",
                  detail: "onboarding.f.voice.detail", color: "#F97316", symbol: "waveform"),
            .init(id: "mail", title: "Mail", localizedTitle: false, card: "onboarding.f.mail.card",
                  detail: "onboarding.f.mail.detail", color: "#2F8CFF", symbol: "tray"),
            .init(id: "memory", title: "hub.section.memory", localizedTitle: true, card: "onboarding.f.memory.card",
                  detail: "onboarding.f.memory.detail", color: "#22D3EE", symbol: "brain"),
            .init(id: "mochis", title: "Mochis", localizedTitle: false, card: "onboarding.f.mochis.card",
                  detail: "onboarding.f.mochis.detail", color: "#A78BFA", symbol: "person.2"),
        ]
        #if PHONE_LINK
        list.append(.init(id: "iphone", title: "iPhone", localizedTitle: false, card: "onboarding.f.iphone.card",
                          detail: "onboarding.f.iphone.detail", color: "#34D399", symbol: "iphone"))
        #endif
        list.append(.init(id: "desktop", title: "onboarding.f.desktop", localizedTitle: true, card: "onboarding.f.desktop.card",
                          detail: "onboarding.f.desktop.detail", color: "#F472B6", symbol: "macwindow"))
        return list
    }

    /// The outfit its Mochi wears: drawn at random once, then kept.
    static func outfit(for id: String) -> Outfit {
        let key = "onboardingFeatureOutfit." + id
        if let raw = UserDefaults.standard.string(forKey: key), let o = Outfit(rawValue: raw) { return o }
        let pick = PillOutfits.choices.filter { $0 != .none }.randomElement() ?? .beanie
        UserDefaults.standard.set(pick.rawValue, forKey: key)
        return pick
    }

    /// Already in use on this Mac: ticked when the onboarding is seen again.
    @MainActor
    var isOn: Bool {
        switch id {
        case "flow":    return FlowDictation.shared.isEnabled
        case "voice":   return VoiceEngine.shared.isEnabled
        case "desktop": return UserDefaults.standard.bool(forKey: "mochiOnDesktop")
        default:        return false
        }
    }
}

/// The permissions the feature screens ask for, read fresh each time.
@MainActor
enum OnboardingPermissions {
    static var accessibility: Bool { AXIsProcessTrusted() }
    static var microphone: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }
    static var speech: Bool { VoiceSettings.micStatus == .granted && VoiceSettings.speechStatus == .granted }

    static func askMicrophone() async -> Bool {
        await withCheckedContinuation { cont in
            AVCaptureDevice.requestAccess(for: .audio) { ok in cont.resume(returning: ok) }
        }
    }
}
#endif
