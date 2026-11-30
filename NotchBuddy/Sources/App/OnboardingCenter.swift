#if !APPSTORE
import AppKit
import SwiftUI

// The onboarding: a short story told by Mochi the first time Coucou opens. Mochi wakes up in the
// notch, drops into the window, asks your name, and every choice brings a Mochi onto the stage at
// the bottom; at the end the troupe is there and Mochi goes back up into the notch.
//
// Only a real first launch opens it: someone who already used Coucou never sees it on their own
// (Settings › Revoir l'onboarding). Every screen can be skipped, every choice is saved at once, and
// a launch after quitting halfway offers it once more, where it stopped.
//
// Plan: the "Coucou — onboarding : plan écran par écran" doc. This first part: the window, the
// steps, the wake-up and the name (screen 1), the troupe and the way back to the notch (screen 11).

@MainActor
final class OnboardingCenter: NSObject, NSWindowDelegate {
    static let shared = OnboardingCenter()

    static let doneKey = "onboardingDone"
    static let stepKey = "onboardingStep"
    static let resumeOfferedKey = "onboardingResumeOffered"
    /// What Mochi calls you (empty: « toi »). Also the Hub's hello and the chat's.
    static let nameKey = "coucouUserName"

    private var window: NSWindow?
    private var store: OnboardingStore?
    /// Decided at launch, before anything writes its settings.
    private(set) var showAtLaunch = false
    private var resuming = false

    /// Called first thing at launch. A first launch: no version seen yet, and no trace of Coucou
    /// having been used (hooks, pills, settings, a recap…). Or a first onboarding left halfway,
    /// offered again once.
    func noteLaunch() {
        let d = UserDefaults.standard
        if d.object(forKey: Self.doneKey) != nil {
            // started, not finished: offered once more, where it stopped
            if !d.bool(forKey: Self.doneKey), d.string(forKey: Self.stepKey) != nil, !d.bool(forKey: Self.resumeOfferedKey) {
                d.set(true, forKey: Self.resumeOfferedKey)
                showAtLaunch = true
                resuming = true
            }
            return
        }
        let firstLaunch = d.string(forKey: WhatsNewCenter.lastSeenKey) == nil && !WhatsNewCenter.usedBefore()
        if firstLaunch {
            d.set(false, forKey: Self.doneKey)
            showAtLaunch = true
        } else {
            // someone who already uses Coucou: never on its own
            d.set(true, forKey: Self.doneKey)
        }
    }

    private var greetObserver: NSObjectProtocol?
    private var openedAtLaunch = false

    /// After the greeting in the notch (or a few seconds, whichever comes first).
    func showAfterGreeting() {
        guard showAtLaunch else { return }
        greetObserver = NotificationCenter.default.addObserver(forName: .greetComplete, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(500))
                self?.openAtLaunch()
            }
        }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(6))
            self?.openAtLaunch()
        }
    }

    private func openAtLaunch() {
        guard !openedAtLaunch else { return }
        openedAtLaunch = true
        if let o = greetObserver { NotificationCenter.default.removeObserver(o) }
        greetObserver = nil
        show(replay: false, resume: resuming)
    }

    /// Settings › Revoir l'onboarding, or the first launch.
    func show(replay: Bool = true, resume: Bool = false) {
        if let window {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let d = UserDefaults.standard
        let start = resume ? OnboardingStore.Step(rawValue: d.string(forKey: Self.stepKey) ?? "") ?? .wake : .wake
        let store = OnboardingStore(start: start, resumed: resume, replay: replay)
        store.onClose = { [weak self] in self?.close(finished: true) }
        self.store = store

        let size = NSSize(width: OnboardingStore.width, height: OnboardingStore.height)
        let win = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                           styleMask: [.titled, .closable, .fullSizeContentView],
                           backing: .buffered, defer: false)
        win.title = "Coucou"
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.isMovableByWindowBackground = true
        win.appearance = NSAppearance(named: .darkAqua)
        win.backgroundColor = .black
        win.isReleasedWhenClosed = false
        win.delegate = self
        win.contentView = NSHostingView(rootView: OnboardingView(store: store))
        // Right under the notch: Mochi drops from it into the window.
        let screen = NSScreen.screens.first { $0.safeAreaInsets.top > 0 } ?? NSScreen.main
        if let vf = screen?.visibleFrame {
            win.setFrameOrigin(NSPoint(x: vf.midX - size.width / 2, y: vf.maxY - size.height - 18))
        } else {
            win.center()
        }
        window = win
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        d.set(start.rawValue, forKey: Self.stepKey)
    }

    private func close(finished: Bool) {
        if finished {
            UserDefaults.standard.set(true, forKey: Self.doneKey)
            UserDefaults.standard.removeObject(forKey: Self.stepKey)
        }
        let win = window
        window = nil
        store = nil
        win?.delegate = nil
        win?.orderOut(nil)
        win?.close()
        if finished { FlowHubController.shared.show() }
    }

    /// The red button: not finished. A first onboarding is offered once more at the next launch.
    func windowWillClose(_ notification: Notification) {
        guard (notification.object as? NSWindow) === window else { return }
        window = nil
        store = nil
    }
}

/// The onboarding's state: the step, the choices (saved at once), Mochi's sentence, the stage.
@MainActor
final class OnboardingStore: ObservableObject {
    nonisolated static let width: CGFloat = 880
    nonisolated static let height: CGFloat = 600

    /// In the plan's order. The next steps join this list as they are built.
    enum Step: String, CaseIterable {
        case wake, troupe
    }

    @Published private(set) var step: Step
    /// What Mochi says, typed in letter by letter.
    @Published var line = ""
    /// The current step's controls show (after Mochi has landed, after it spoke…).
    @Published var ready = false
    @Published var name: String
    let stage = OnboardingStage()
    let resumed: Bool
    let replay: Bool
    var onClose: () -> Void = {}

    init(start: Step, resumed: Bool, replay: Bool) {
        step = start
        self.resumed = resumed
        self.replay = replay
        name = UserDefaults.standard.string(forKey: OnboardingCenter.nameKey) ?? ""
    }

    /// The name Mochi uses: yours, or « toi ».
    var callName: String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? String(localized: "onboarding.you") : n
    }

    var steps: [Step] { Step.allCases }

    func go(_ next: Step) {
        ready = false
        step = next
        UserDefaults.standard.set(next.rawValue, forKey: OnboardingCenter.stepKey)
        enter(next)
    }

    /// The window is on screen: the first step starts.
    func begin() {
        enter(step)
    }

    func skip() {
        SoundEngine.shared.play("blip")
        go(.troupe)
    }

    private func enter(_ step: Step) {
        switch step {
        case .wake:
            stage.sleepInNotch()
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(900))
                guard self.step == .wake else { return }
                stage.wake()
                try? await Task.sleep(for: .milliseconds(700))
                guard self.step == .wake else { return }
                stage.dropHero { [weak self] in
                    guard let self, self.step == .wake else { return }
                    self.say(self.resumed ? String(localized: "onboarding.wake.resume") : String(localized: "onboarding.wake.hello"))
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(1500))
                        guard self.step == .wake else { return }
                        self.say(String(localized: "onboarding.name.ask"))
                        self.ready = true
                    }
                }
            }
        case .troupe:
            stage.placeHero()
            say(String(format: String(localized: "onboarding.troupe.ready %@"), callName))
            Task { @MainActor in
                // the editor Mochis (their own colours until screen 2 dresses them)
                // one after the other, from the right of the notch
                let ids = ["integration_claude", "agent_cursor", "agent_antigravity", "agent_codex"]
                for (i, id) in ids.enumerated() {
                    try? await Task.sleep(for: .milliseconds(i == 0 ? 500 : 620))
                    let color = PillCatalog.all.first { $0.id == id }?.color ?? "#F5F6F8"
                    stage.join(color: color, slot: i, of: ids.count)
                }
                try? await Task.sleep(for: .milliseconds(1900))
                stage.cheer()
                ready = true
            }
        }
    }

    func say(_ text: String) {
        line = text
    }

    /// Screen 1: the name typed (or not).
    func confirmName() {
        guard ready, step == .wake else { return }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let d = UserDefaults.standard
        if n.isEmpty { d.removeObject(forKey: OnboardingCenter.nameKey) } else { d.set(n, forKey: OnboardingCenter.nameKey) }
        ready = false
        if n.isEmpty {
            stage.hero.engine.triggerEmote(.wink, silent: true)
            SoundEngine.shared.play("wink")
            say(String(localized: "onboarding.name.toi"))
        } else {
            stage.hero.engine.triggerEmote(.love, duration: 2.2, silent: true)
            SoundEngine.shared.play("love")
            say(String(format: String(localized: "onboarding.name.hi %@"), n))
        }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1700))
            go(.troupe)
        }
    }

    /// Screen 11: Mochi goes back up into the notch, the window closes, Coucou opens.
    func finish() {
        guard ready else { return }
        ready = false
        SoundEngine.shared.play("finish")
        stage.cheer()
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(650))
            SoundEngine.shared.play("close")
            stage.flyHeroHome { [weak self] in
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(200))
                    self?.onClose()
                }
            }
        }
    }
}
#endif
