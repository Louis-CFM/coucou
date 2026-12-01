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

    // MARK: The « try it » card (screen 4)

    /// The card the onboarding drops from the real notch: nothing waits behind it.
    nonisolated static let pretendSession = "onboarding_session"

    /// Shows it in the island, like a real request. False if a real one is on screen.
    @discardableResult
    func showPretendApproval(pill: String? = nil) -> Bool {
        let s = AppState.shared
        guard !HookServer.shared.hasRealPendingApproval, s.pendingApproval == nil else { return false }
        SoundEngine.shared.play("approval")
        s.pendingApproval = ApprovalInfo(sessionId: Self.pretendSession, tool: "Bash", command: "echo \"Coucou!\"",
                                         inputKey: #"{"command":"echo \"Coucou!\""}"#, pillId: pill ?? s.mainPillId,
                                         projectName: "Coucou")
        s.isPinned = true
        NotificationCenter.default.post(name: .hookExpand, object: IslandView.approval)
        return true
    }

    func clearPretendApproval() {
        let s = AppState.shared
        guard s.pendingApproval?.sessionId == Self.pretendSession else { return }
        s.pendingApproval = nil
        s.isPinned = false
        s.view = s.tasks.isEmpty ? .empty : .overview
        NotificationCenter.default.post(name: .islandCollapse, object: nil)
    }

    /// A click on the card in the notch.
    func pretendApprovalAnswered(_ decision: String) {
        store?.pretendAnswered(decision)
    }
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
        clearPretendApproval()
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
        clearPretendApproval()
        window = nil
        store = nil
    }
}

/// The onboarding's state: the step, the choices (saved at once), Mochi's sentence, the stage.
@MainActor
final class OnboardingStore: ObservableObject {
    nonisolated static let width: CGFloat = 880
    nonisolated static let height: CGFloat = 660

    /// In the plan's order. The next steps join this list as they are built.
    enum Step: String, CaseIterable {
        case wake, editors, agents, hooks, pills, services, feature, mochis, cloud, troupe
    }

    /// Screen 4's moments: what to plug in, the « try it » card, done.
    enum HookPhase { case choose, trying, done }

    /// The editors whose Mochis you dress on screen 2.
    nonisolated static let editorIds = ["integration_claude", "agent_cursor", "agent_antigravity", "agent_codex"]

    @Published private(set) var step: Step
    /// What Mochi says, typed in letter by letter.
    @Published var line = ""
    /// The current step's controls show (after Mochi has landed, after it spoke…).
    @Published var ready = false
    @Published var name: String
    /// Screen 2: each editor Mochi's colour and outfit, and the one being dressed.
    @Published var editorColors: [String]
    @Published var editorOutfits: [Outfit]
    @Published private(set) var selectedEditor = 0
    /// Screen 3: the agents on this Mac, how many have appeared, the ones to watch.
    @Published private(set) var agents: [OnboardingAgent] = []
    @Published private(set) var revealed = 0
    @Published var chosenAgents: Set<String> = []
    /// Screen 4.
    @Published private(set) var hookPhase: HookPhase = .choose
    /// Screen 5: the four pills on the right of the notch.
    @Published private(set) var chosenPills: [String] = []
    /// Screen 6: a page per feature, and the one on screen.
    @Published private(set) var chosenFeatures: [String] = []
    @Published private(set) var featureIndex = 0
    /// Screen 6's live try: something happened (a dictation typed, Mochi on the desktop…).
    @Published var featureTried = false
    /// Read again when a screen asks for a permission (they change in System Settings).
    @Published private(set) var permissionTick = 0

    var currentFeature: OnboardingFeature? {
        guard step == .feature, chosenFeatures.indices.contains(featureIndex) else { return nil }
        return OnboardingFeature.all.first { $0.id == chosenFeatures[featureIndex] }
    }
    @Published private(set) var hookError: String?
    /// Goes up at every page change: a page's timers check it, so none acts on the next page.
    private var epoch = 0
    let stage = OnboardingStage()
    let resumed: Bool
    let replay: Bool
    var onClose: () -> Void = {}

    init(start: Step, resumed: Bool, replay: Bool) {
        step = start
        self.resumed = resumed
        self.replay = replay
        name = UserDefaults.standard.string(forKey: OnboardingCenter.nameKey) ?? ""
        if replay {
            // seen again: they come as you dressed them
            editorColors = Self.editorIds.map { PillCatalog.definition(for: $0)?.color ?? "#F5F6F8" }
            editorOutfits = Self.editorIds.map { AppState.shared.pillOutfit(for: $0) }
        } else {
            // a first launch: white, bare, yours to dress
            editorColors = Self.editorIds.map { _ in "#F5F6F8" }
            editorOutfits = Self.editorIds.map { _ in .none }
        }
    }

    /// The name Mochi uses: yours, or « toi ».
    var callName: String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? String(localized: "onboarding.you") : n
    }

    var steps: [Step] { Step.allCases }

    /// Where Mochi stands (a share of the window's height) and how big, screen by screen: higher
    /// and smaller where there is more under it, so the buttons stay clear of the troupe.
    nonisolated static func heroLayout(_ step: Step) -> (ratio: CGFloat, scale: CGFloat) {
        switch step {
        case .pills:   return (0.24, 0.62)
        // the feature pages: a mockup beside what to do, so Mochi waits small at the top
        case .feature, .services, .mochis, .cloud: return (0.19, 0.48)
        case .hooks:           return (0.32, 0.85)
        default:               return (0.38, 1)
        }
    }

    /// The pages seen, to come back to them (with the feature page that was on screen).
    private var history: [(step: Step, feature: Int)] = []

    /// « Back »: from screen 3 on, once the page is ready (not in the middle of a transition).
    var canGoBack: Bool { ready && !history.isEmpty && step != .wake && step != .editors }

    func back() {
        guard canGoBack, let last = history.popLast() else { return }
        SoundEngine.shared.play("blip")
        featureIndex = last.feature
        go(last.step, remember: false)
    }

    func go(_ next: Step, remember: Bool = true) {
        if remember { history.append((step, featureIndex)) }
        // whatever page we leave, and however (Next or Skip), its things go: the pretend card, the
        // spotlight of screen 2, the orbs of screen 3; the page's timers stop
        epoch += 1
        if step == .hooks && next != .hooks { OnboardingCenter.shared.clearPretendApproval() }
        if next != .editors { stage.select(nil) }
        if next != .agents { stage.clearOrbs() }
        // the sky of the Mochis pages: the sun out on « Tes Mochis », the night on the Cloud page;
        // anywhere else, both gone and everyone awake
        if step == .cloud && next != .cloud {
            stage.wakeAll()
            stage.spotTags = []
            night = false
        }
        if next != .mochis && next != .cloud {
            stage.sunTarget = 0
            stage.moonTarget = 0
        }
        // the screens with more in them need room: Mochi moves up and gets a little smaller there
        let layout = Self.heroLayout(next)
        stage.heroRatio = layout.ratio
        stage.heroRestScale = layout.scale
        ready = false
        step = next
        UserDefaults.standard.set(next.rawValue, forKey: OnboardingCenter.stepKey)
        enter(next)
    }

    /// The window is on screen: the first step starts.
    func begin() {
        enter(step)
    }

    /// « Skip »: this page only, on to the next one (nothing on it is saved).
    func skip() {
        SoundEngine.shared.play("blip")
        switch step {
        case .wake:
            go(.editors)
        case .editors:
            stage.select(nil)
            go(.agents)
        case .agents:
            go(agents.contains { chosenAgents.contains($0.id) } ? .hooks : .pills)
        case .hooks:
            go(.pills)
        case .pills:
            // the pills stay as they are in the notch
            chosenPills = Self.pillOrder.filter { AppState.shared.activeIntegrations.contains($0) }
            afterPills()
        case .services:
            startFeatures()
        case .feature:
            advanceFeature()
        case .mochis, .cloud:
            go(.troupe)
        case .troupe:
            finish()
        }
    }

    /// On the stage, only the main Mochi of the editors: the others hop back up into the notch,
    /// and it comes down if it is not there yet (a page skipped, a resume). It stands first.
    private func settleMain() {
        let main = AppState.shared.mainPillId
        for a in stage.troupe where !a.leaving {
            if let tag = a.tag, Self.editorIds.contains(tag), tag != main { stage.leave(tag: tag) }
        }
        if !stage.troupe.contains(where: { $0.tag == main && !$0.leaving }) {
            let i = Self.editorIds.firstIndex(of: main)
            let color = i.map { editorColors[$0] } ?? PillCatalog.definition(for: main)?.color ?? "#F5F6F8"
            let outfit = i.map { editorOutfits[$0] } ?? AppState.shared.pillOutfit(for: main)
            stage.join(color: color, slot: 0, of: 1, outfit: outfit, tag: main)
        }
        stage.bringToFront(tag: main)
        stage.regroup()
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
        case .editors:
            stage.placeHero()
            stage.leadGap = false
            if !stage.troupe.isEmpty {
                // back here: the four editors again, in their order, spread out to be dressed
                for a in stage.troupe where !a.leaving {
                    if let tag = a.tag, !Self.editorIds.contains(tag) { stage.leave(tag: tag) }
                }
                for (i, id) in Self.editorIds.enumerated() where !stage.troupe.contains(where: { $0.tag == id && !$0.leaving }) {
                    stage.join(color: editorColors[i], slot: i, of: Self.editorIds.count,
                               gap: OnboardingStage.editorsGap, outfit: editorOutfits[i], tag: id)
                }
                stage.order(by: Self.editorIds)
                stage.regroup(gap: OnboardingStage.editorsGap)
            }
            say(String(localized: "onboarding.editors.main"))
            let e = epoch
            Task { @MainActor in
                // one after the other, from the right of the notch, spread out to be dressed
                if stage.troupe.isEmpty {
                    for i in Self.editorIds.indices {
                        try? await Task.sleep(for: .milliseconds(i == 0 ? 600 : 620))
                        guard epoch == e else { return }
                        stage.join(color: editorColors[i], slot: i, of: Self.editorIds.count,
                                   gap: OnboardingStage.editorsGap, outfit: editorOutfits[i], tag: Self.editorIds[i])
                    }
                    try? await Task.sleep(for: .milliseconds(1900))
                } else {
                    // back here: the others come down again first
                    try? await Task.sleep(for: .milliseconds(1400))
                }
                guard epoch == e else { return }
                // the main one picked last time, under the light
                selectedEditor = Self.editorIds.firstIndex(of: AppState.shared.mainPillId) ?? 0
                stage.select(selectedEditor)
                ready = true
            }
        case .agents:
            stage.placeHero()
            settleMain()
            // thinking, not searching: the search state sweeps the eyes from side to side, too far
            // for a big Mochi (they turn away on its round body); thinking keeps the « … » bubble
            stage.hero.engine.setState(.thinking, force: true)
            say(String(localized: "onboarding.agents.looking"))
            let list = OnboardingAgents.detect()
            agents = list
            revealed = 0
            // lit from the start: only the ones Coucou is already plugged into; the others come out
            // off, for you to pick
            chosenAgents = Set(list.filter { $0.found && $0.hooked }.map(\.id))
            stage.removeOrbs()
            let e = epoch
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1400))
                // every agent comes out of Mochi, one by one, as an orb that turns around it: lit if
                // Coucou is plugged into it, misty otherwise
                for agent in list {
                    guard epoch == e else { return }
                    revealed += 1
                    stage.addOrb(id: agent.id, name: agent.name, color: agent.color, on: agent.hooked && agent.found,
                                 plugged: agent.hooked, installed: agent.found)
                    if agent.hooked { stage.hero.engine.triggerEmote(.surprised, duration: 0.45, silent: true) }
                    SoundEngine.shared.play(agent.hooked ? "pop" : "tick")
                    try? await Task.sleep(for: .milliseconds(300))
                }
                guard epoch == e else { return }
                revealed = list.count
                stage.hero.engine.setState(.idle, force: true)
                if list.contains(where: \.found) {
                    stage.hero.engine.squash()
                    stage.hero.engine.triggerEmote(.wink, duration: 1.2, silent: true)
                    say(String(localized: "onboarding.agents.found"))
                } else {
                    stage.hero.engine.setState(.dizzy, force: true)
                    stage.hero.engine.doRoll(duration: 1, turns: 0)
                    say(String(localized: "onboarding.agents.none"))
                    try? await Task.sleep(for: .milliseconds(1200))
                    stage.hero.engine.setState(.idle, force: true)
                }
                ready = true
            }
        case .hooks:
            stage.placeHero()
            settleMain()
            hookError = nil
            if agentsToPlug.isEmpty {
                // already plugged in: straight to the « try it »
                // say which: the user may not remember plugging them in
                let names = agents.filter { chosenAgents.contains($0.id) }.map(\.name)
                crownAndTry(String(format: String(localized: "onboarding.hooks.already %@"),
                                   ListFormatter.localizedString(byJoining: names)))
            } else {
                hookPhase = .choose
                say(String(localized: "onboarding.hooks.intro"))
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(700))
                    guard step == .hooks else { return }
                    ready = true
                }
            }
        case .pills:
            stage.placeHero()
            say(String(localized: "onboarding.pills.intro"))
            // the pills in the notch now, ticked
            if chosenPills.isEmpty {
                chosenPills = Self.pillOrder.filter { AppState.shared.activeIntegrations.contains($0) }
            }
            settleMain()
            // the main Mochi hops to the left of the row (like the main pill in the island), then
            // the four come down from the notch one after the other, the way the editors came
            stage.leadGap = true
            let coming = chosenPills.filter { id in !stage.troupe.contains { $0.tag == id && !$0.leaving } }
            let total = stage.troupe.filter { !$0.leaving }.count + coming.count
            stage.regroup(of: total)
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(700))
                for (k, id) in coming.enumerated() {
                    if k > 0 { try? await Task.sleep(for: .milliseconds(620)) }
                    guard step == .pills, chosenPills.contains(id),
                          !stage.troupe.contains(where: { $0.tag == id && !$0.leaving }) else { continue }
                    let staying = stage.troupe.filter { !$0.leaving }.count
                    stage.join(color: PillCatalog.definition(for: id)?.color ?? "#F5F6F8",
                               slot: staying, of: max(total, staying + 1),
                               outfit: AppState.shared.pillOutfit(for: id), tag: id)
                }
            }
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(900))
                guard step == .pills else { return }
                ready = true
            }
        case .services:
            stage.placeHero()
            say(String(localized: "onboarding.services.intro"))
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(700))
                guard step == .services else { return }
                ready = true
            }
        case .feature:
            stage.placeHero()
            featureTried = false
            guard let f = currentFeature else { go(.mochis); return }
            // no Mochi for a feature: the stage keeps the main Mochi and the four pills
            let line = f.id == "flow"
                ? String(format: String(localized: String.LocalizationValue(f.detail)), FlowDictation.shared.key.label)
                : String(localized: String.LocalizationValue(f.detail))
            say(line)
            startFeature(f)
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(900))
                guard step == .feature else { return }
                ready = true
            }
        case .mochis:
            stage.placeHero()
            say(String(localized: "onboarding.mochis.intro"))
            // a sunny day: the sun comes out from behind the notch and goes to the right
            night = false
            stage.moonTarget = 0
            stage.sunTarget = 1
            let e = epoch
            Task { @MainActor in
                // the ready-made Mochis come from brain; without it (Memory not set up), no page
                let list = (try? await BrainRunner.shared.run(["mochi", "presets", "--json"], as: [BrainMochiPreset].self)) ?? []
                guard epoch == e else { return }
                if list.isEmpty { go(.troupe, remember: false); return }
                presets = list
                ready = true
            }
        case .cloud:
            stage.placeHero()
            say("")
            planReveal = 0
            let awake = Set(hired.map { "mochi:" + $0 })
            let e = epoch
            // the offers, while night falls
            Task { @MainActor in
                let st = try? await BrainRunner.shared.run(["cloud", "status", "--json"], as: BrainCloudStatus.self)
                guard epoch == e else { return }
                cloudPlans = st?.plans ?? []
                cloudPlan = st?.plan?.plan ?? "free"
            }
            Task { @MainActor in
                // the sun goes back into the notch, the sky darkens
                stage.sunTarget = 0
                night = true
                try? await Task.sleep(for: .milliseconds(700))
                guard epoch == e else { return }
                // Mochi dozes off, then the troupe, one by one: all but the Mochis just hired
                stage.hero.engine.setState(.sleeping, force: true)
                try? await Task.sleep(for: .milliseconds(600))
                guard epoch == e else { return }
                stage.doze(except: awake)
                try? await Task.sleep(for: .milliseconds(900))
                guard epoch == e else { return }
                // the moon rises on the left; the ones still awake get their light
                stage.moonTarget = 1
                try? await Task.sleep(for: .milliseconds(800))
                guard epoch == e else { return }
                stage.spotTags = awake
                say(String(localized: "onboarding.cloud.intro"))
                try? await Task.sleep(for: .milliseconds(700))
                // then the offers, one card after the other
                for _ in 0..<40 where cloudPlans.isEmpty {
                    try? await Task.sleep(for: .milliseconds(150))
                    guard epoch == e else { return }
                }
                ready = true
                for i in 1...max(1, cloudPlans.count) {
                    guard epoch == e else { return }
                    planReveal = i
                    SoundEngine.shared.play("tick")
                    try? await Task.sleep(for: .milliseconds(130))
                }
            }
        case .troupe:
            stage.placeHero()
            say(String(format: String(localized: "onboarding.troupe.ready %@"), callName))
            settleMain()
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1100))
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
            go(.editors)
        }
    }

    // MARK: Screen 2: the editor Mochis

    func selectEditor(_ i: Int) {
        guard ready, step == .editors, Self.editorIds.indices.contains(i) else { return }
        selectedEditor = i
        stage.select(i)
        SoundEngine.shared.play("blip")
    }

    func pickEditorColor(_ hex: String) {
        guard step == .editors else { return }
        editorColors[selectedEditor] = hex
        stage.dress(selectedEditor, color: hex)
        SoundEngine.shared.play("pop")
    }

    func pickEditorOutfit(_ outfit: Outfit) {
        guard step == .editors else { return }
        editorOutfits[selectedEditor] = outfit
        stage.dress(selectedEditor, outfit: outfit)
        SoundEngine.shared.play(outfit == .none ? "blip" : "proud")
    }

    // MARK: Screen 3: the agents

    func toggleAgent(_ id: String) {
        guard ready, step == .agents, agents.contains(where: { $0.id == id }) else { return }
        if chosenAgents.contains(id) {
            chosenAgents.remove(id)
            stage.setOrb(id, on: false)
            stage.hero.engine.triggerEmote(.surprised, duration: 0.6, silent: true)
            SoundEngine.shared.play("blip")
        } else {
            chosenAgents.insert(id)
            stage.setOrb(id, on: true)
            stage.hero.engine.squash()
            SoundEngine.shared.play("pop")
            // not on this Mac: say what picking it means
            if let agent = agents.first(where: { $0.id == id }), !agent.found {
                say(String(format: String(localized: "onboarding.agents.ready-for %@"), agent.name))
            }
        }
    }

    func confirmAgents() {
        guard ready, step == .agents else { return }
        // nothing to plug in and nothing plugged in: no « try it » to show
        let watched = agents.filter { chosenAgents.contains($0.id) }
        go(watched.isEmpty ? .pills : .hooks)
    }

    // MARK: Screen 4: plug them in, then try it

    /// The chosen agents Coucou is not plugged into yet.
    var agentsToPlug: [OnboardingAgent] {
        agents.filter { chosenAgents.contains($0.id) && !$0.hooked }
    }

    /// Everything that will be written, file by file, for « See exactly ».
    func hookPreview() -> String {
        agentsToPlug.map { agent in
            let text = (try? OnboardingAgents.preview(agent.id)) ?? ""
            return "── \(agent.name) · \(agent.file)\n\n" + text
        }.joined(separator: "\n\n")
    }

    /// « Plug in »: the click that writes.
    func plugIn() {
        guard ready, step == .hooks, hookPhase == .choose else { return }
        var failed: [String] = []
        for agent in agentsToPlug {
            do {
                try OnboardingAgents.plug(agent.id)
                if let i = agents.firstIndex(where: { $0.id == agent.id }) { agents[i].hooked = true }
            } catch {
                failed.append(agent.file)
            }
        }
        if !failed.isEmpty {
            hookError = String(format: String(localized: "onboarding.hooks.error %@"), failed.joined(separator: ", "))
        }
        if agents.contains(where: { chosenAgents.contains($0.id) && $0.hooked }) {
            crownAndTry(String(localized: "onboarding.hooks.try"))
        } else {
            stage.hero.engine.triggerEmote(.annoyed, duration: 1.2, silent: true)
            SoundEngine.shared.play("error")
        }
    }

    func plugLater() {
        guard step == .hooks else { return }
        go(.pills)
    }

    /// Plugged in: Mochi puts its crown on, and a request comes down from the real notch.
    private func crownAndTry(_ line: String) {
        ready = false
        hookPhase = .trying
        stage.hero.engine.setOutfit(.crown, animated: true)
        stage.hero.engine.triggerEmote(.proud, duration: 1.4, silent: true)
        SoundEngine.shared.play("proud")
        say(line)
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1300))
            guard step == .hooks else { return }
            // the card comes from the first agent chosen, under its own pill
            let first = agents.first { chosenAgents.contains($0.id) && $0.hooked }
            if !OnboardingCenter.shared.showPretendApproval(pill: first.flatMap { $0.id == "claude" ? nil : $0.pillId }) {
                // a real request is on screen: no pretend one on top of it
                hookPhase = .done
                say(String(localized: "onboarding.hooks.done"))
            }
            ready = true
        }
    }

    /// The card in the notch was answered.
    func pretendAnswered(_ decision: String) {
        guard step == .hooks, hookPhase == .trying else { return }
        hookPhase = .done
        if decision == "deny" {
            stage.hero.engine.triggerEmote(.wink, duration: 1.4, silent: true)
            SoundEngine.shared.play("wink")
            say(String(localized: "onboarding.hooks.denied"))
        } else {
            stage.hero.engine.squash()
            stage.hero.engine.triggerEmote(.proud, duration: 1.8, silent: true)
            SoundEngine.shared.play("approve")
            say(String(localized: "onboarding.hooks.done"))
        }
    }

    func leaveHooks() {
        guard step == .hooks else { return }
        go(.pills)
    }

    // MARK: Screen 5: the four pills on the right of the notch

    /// The pills you can put there, in the catalog's order. Not the editors: they are main
    /// pills (on the left of the notch), and nobody codes in two of them at once.
    static var pillOrder: [String] {
        let main = AppState.shared.mainPillId
        return PillCatalog.available
            .filter { !$0.comingSoon && !editorIds.contains($0.id) && $0.id != main }
            .map(\.id)
    }

    func togglePill(_ id: String) {
        guard ready, step == .pills else { return }
        if let i = chosenPills.firstIndex(of: id) {
            chosenPills.remove(at: i)
            stage.hero.engine.triggerEmote(.surprised, duration: 0.5, silent: true)
        } else {
            guard chosenPills.count < 4 else {
                // full: Mochi shakes its head
                stage.hero.engine.triggerEmote(.annoyed, duration: 0.8, silent: true)
                return
            }
            chosenPills.append(id)
            chosenPills.sort { (Self.pillOrder.firstIndex(of: $0) ?? 0) < (Self.pillOrder.firstIndex(of: $1) ?? 0) }
            stage.hero.engine.squash()
        }
        syncPillMochis()
    }

    /// The stage shows the pills chosen: one unticked hops back up, one ticked comes down; the
    /// others stay where they are.
    private func syncPillMochis() {
        // the main pill (on the left of the notch) is never one of the four: its Mochi stays
        let pillIds = Set(PillCatalog.all.map(\.id)).subtracting([AppState.shared.mainPillId])
        for a in stage.troupe where !a.leaving {
            if let tag = a.tag, pillIds.contains(tag), !chosenPills.contains(tag) { stage.leave(tag: tag) }
        }
        for id in chosenPills where !stage.troupe.contains(where: { $0.tag == id && !$0.leaving }) {
            let color = PillCatalog.definition(for: id)?.color ?? "#F5F6F8"
            stage.join(color: color, slot: stage.troupe.count, of: stage.troupe.count + 1,
                       outfit: AppState.shared.pillOutfit(for: id), tag: id)
        }
        stage.regroup()
    }

    func confirmPills() {
        guard ready, step == .pills else { return }
        let state = AppState.shared
        for id in state.activeIntegrations where !chosenPills.contains(id) { state.toggleIntegration(id) }
        for id in chosenPills where !state.activeIntegrations.contains(id) { state.toggleIntegration(id) }
        afterPills()
    }

    /// The pills chosen that need a key get their page; otherwise straight to the features.
    private func afterPills() {
        servicesToConnect.isEmpty ? startFeatures() : go(.services)
    }

    // MARK: Screen 5b: connect the pills that need a key

    /// A pill that needs a key (or two) to work: where they go in the Keychain, and where to get them.
    struct Service {
        struct Field { let key: String; let placeholder: String; let secure: Bool }
        let pill: String
        let fields: [Field]
        let url: String?
    }

    nonisolated static let services: [String: Service] = {
        func one(_ pill: String, _ key: String, _ placeholder: String, _ url: String?) -> Service {
            Service(pill: pill, fields: [.init(key: key, placeholder: placeholder, secure: true)], url: url)
        }
        let list: [Service] = [
            one("integration_github", "github-token", "Personal Access Token", "https://github.com/settings/tokens"),
            one("integration_vercel", "vercel-token", "Token", "https://vercel.com/account/tokens"),
            one("integration_stripe", "stripe-api-key", "Secret key  (sk_live_… or sk_test_…)", "https://dashboard.stripe.com/apikeys"),
            one("integration_notion", "notion-api-key", "Integration token  (secret_…)", "https://www.notion.so/my-integrations"),
            one("integration_calcom", "calcom-api-key", "API key  (cal_live_…)", "https://app.cal.com/settings/developer/api-keys"),
            Service(pill: "integration_resend", fields: [
                .init(key: "resend-api-key", placeholder: "API key  (re_…)", secure: true),
                .init(key: "resend-from", placeholder: "From address  (you@yourdomain.com)", secure: false),
            ], url: "https://resend.com/api-keys"),
            Service(pill: "integration_n8n", fields: [
                .init(key: "n8n-url", placeholder: "Instance URL  (https://…)", secure: false),
                .init(key: "n8n-api-key", placeholder: "API key", secure: true),
            ], url: nil),
            one("ai_anthropic", "anthropic-api-key", "API key", "https://console.anthropic.com/settings/keys"),
            one("ai_openai", "openai-api-key", "API key", "https://platform.openai.com/api-keys"),
            one("ai_google", "google-api-key", "API key", "https://aistudio.google.com/apikey"),
        ]
        return Dictionary(uniqueKeysWithValues: list.map { ($0.pill, $0) })
    }()

    /// The pills chosen on screen 5 that need a key, in their order.
    var servicesToConnect: [Service] { chosenPills.compactMap { Self.services[$0] } }

    /// What is typed in the fields, until « Connect ».
    @Published var serviceDrafts: [String: String] = [:]
    /// Read again after a key is saved.
    @Published private(set) var serviceTick = 0

    func isConnected(_ s: Service) -> Bool {
        _ = serviceTick
        return s.fields.allSatisfy { !(KeychainStore.shared.get($0.key) ?? "").isEmpty }
    }

    /// « Connect »: the keys go to the Keychain, the pill's Mochi is happy.
    func connect(_ s: Service) {
        guard step == .services else { return }
        let values = s.fields.map { (serviceDrafts[$0.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !values.contains(where: \.isEmpty) else {
            stage.hero.engine.triggerEmote(.annoyed, duration: 0.8, silent: true)
            SoundEngine.shared.play("error")
            return
        }
        for (f, v) in zip(s.fields, values) {
            KeychainStore.shared.set(f.key, value: v)
            serviceDrafts[f.key] = nil
        }
        if s.pill == "integration_github" {
            // as Settings does when the token changes
            AppState.shared.githubPulse = nil
            AppState.shared.githubActivity = nil
            GithubPoller.shared.triggerPulseNow()
            GithubPoller.shared.refreshActivityIfStale()
        }
        serviceTick += 1
        stage.celebrate(tag: s.pill)
        stage.hero.engine.triggerEmote(.proud, duration: 1.4, silent: true)
        SoundEngine.shared.play("proud")
        let name = PillCatalog.definition(for: s.pill)?.name ?? s.pill
        say(String(format: String(localized: "onboarding.services.done %@"), name))
    }

    func leaveServices() {
        guard ready, step == .services else { return }
        startFeatures()
    }

    /// Then a page for each feature, one after the other.
    private func startFeatures() {
        chosenFeatures = OnboardingFeature.all.map(\.id)
        featureIndex = 0
        go(chosenFeatures.isEmpty ? .mochis : .feature)
    }

    // MARK: Screen 6: one short screen per feature picked

    /// What a feature's screen turns on as it opens.
    private func startFeature(_ f: OnboardingFeature) {
        switch f.id {
        case "flow":
            // on, so the try below works; macOS asks for Accessibility if it is not given yet
            if !FlowDictation.shared.isEnabled { FlowDictation.shared.isEnabled = true }
        default:
            break
        }
    }

    /// « Allow »: the permission the feature needs.
    func allowFeature() {
        guard let f = currentFeature else { return }
        switch f.id {
        case "flow":
            FlowDictation.shared.openAccessibilitySettings()
        case "notetaker":
            Task { @MainActor in
                _ = await OnboardingPermissions.askMicrophone()
                permissionTick += 1
                if OnboardingPermissions.microphone { featureWorked() }
            }
        case "voice":
            Task { @MainActor in
                let ok = await VoiceSettings.requestPermissions()
                permissionTick += 1
                if ok {
                    VoiceEngine.shared.isEnabled = true
                    featureWorked()
                }
            }
        default:
            break
        }
    }

    /// Screen 6's try for Mochi on the desktop: out and back.
    func tryDesktop() {
        DesktopMochiController.shared.flyOutOrHome()
        featureWorked()
    }

    /// Something typed in Flow's try field: the dictation works.
    func flowTyped(_ text: String) {
        guard step == .feature, currentFeature?.id == "flow", !featureTried,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        featureWorked()
        say(String(localized: "onboarding.f.flow.done"))
    }

    /// A try worked: the feature's Mochi is proud, and so is Mochi.
    private func featureWorked() {
        featureTried = true
        // the troupe hops, happy
        for a in stage.troupe where !a.leaving { a.engine.squash() }
        stage.hero.engine.triggerEmote(.love, duration: 1.4, silent: true)
        SoundEngine.shared.play("proud")
    }

    func recheckPermissions() {
        FlowDictation.shared.recheckTrust()
        permissionTick += 1
    }

    func nextFeature() {
        guard ready, step == .feature else { return }
        advanceFeature()
    }

    private func advanceFeature() {
        if featureIndex + 1 < chosenFeatures.count {
            featureIndex += 1
            go(.feature)
        } else {
            go(.mochis)
        }
    }

    // MARK: Screen 7: the ready-made Mochis

    @Published private(set) var presets: [BrainMochiPreset] = []
    /// Prod Watch asks for its addresses first.
    @Published var askingURLs: BrainMochiPreset?
    /// The one being added (brain is working).
    @Published private(set) var hiring: String?
    /// The ones hired on this page.
    @Published private(set) var hired: [String] = []

    /// « Hire »: the same as Coucou › Mochis (its repository or its addresses first), then its Mochi
    /// joins the stage in its outfit. It joins the team switched off, as in the Hub.
    func hire(_ p: BrainMochiPreset, urls: String? = nil) {
        guard ready, step == .mochis, hiring == nil, p.added == nil else { return }
        var args = ["mochi", "add", p.id, "--json"]
        if p.needsRepo {
            guard let repo = HubMochisTeamPage.pickRepository() else { return }
            args += ["--repo", repo]
        }
        if p.kind == "watch" {
            guard let urls else { askingURLs = p; return }
            args += ["--urls", urls]
        }
        hiring = p.id
        Task { @MainActor in
            struct Reply: Decodable { let id: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(args, as: Reply.self)
            hiring = nil
            guard step == .mochis else { return }
            if r == nil || r?.error != nil {
                stage.hero.engine.triggerEmote(.annoyed, duration: 1.0, silent: true)
                SoundEngine.shared.play("error")
                say(r?.error ?? String(localized: "onboarding.mochis.error"))
                return
            }
            hired.append(p.id)
            presets = (try? await BrainRunner.shared.run(["mochi", "presets", "--json"], as: [BrainMochiPreset].self)) ?? presets
            let staying = stage.staying.count
            stage.join(color: p.color, slot: staying, of: staying + 1,
                       outfit: Outfit(rawValue: p.outfit) ?? .none, tag: "mochi:" + p.id)
            stage.regroup()
            stage.hero.engine.triggerEmote(.wink, duration: 1.2, silent: true)
            SoundEngine.shared.play("proud")
            say(String(format: String(localized: "onboarding.mochis.hired %@"), p.name))
        }
    }

    /// The Cloud page only when a Mochi hired here works on a repository or watches sites.
    func leaveMochis() {
        guard ready, step == .mochis, hiring == nil else { return }
        let cloudy = presets.contains { hired.contains($0.id) && ($0.kind == "repo" || $0.kind == "watch") }
        go(cloudy ? .cloud : .troupe)
    }

    // MARK: Screen 8: the Cloud and the offers

    @Published private(set) var cloudPlans: [BrainCloudPlan] = []
    @Published private(set) var cloudPlan = "free"
    /// GitHub sign-in if needed, then Stripe, for « Choose » on a card.
    let checkout = CloudCheckout()
    /// How many offers are on screen (they come in one after the other).
    @Published private(set) var planReveal = 0
    /// Night on the Cloud page: the window's sky goes from the day's yellow to violet.
    @Published private(set) var night = false
    /// « Set up the Cloud »: its page opens once the onboarding is over.
    private(set) var wantsCloud = false

    /// Free, or an offer: Mochi is as happy either way. An offer goes to Stripe (GitHub sign-in
    /// first if needed, its code shown on the page); the Cloud page opens at the end for the rest
    /// (the key, the GitHub app).
    func chooseCloud(_ plan: String) {
        guard ready, step == .cloud, checkout.working == nil else { return }
        // Mochi wakes up to answer
        stage.hero.engine.setState(.idle, force: true)
        stage.hero.engine.squash()
        if plan == "free" {
            wantsCloud = false
            stage.hero.engine.triggerEmote(.love, duration: 1.2, silent: true)
            SoundEngine.shared.play("love")
            ready = false
            say(String(localized: "onboarding.cloud.free-ok"))
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1400))
                guard step == .cloud else { return }
                go(.troupe)
            }
            return
        }
        say(String(localized: "onboarding.cloud.stripe"))
        Task { @MainActor in
            guard await checkout.start(plan: plan), step == .cloud else {
                stage.hero.engine.setState(.sleeping, force: true)
                return
            }
            wantsCloud = true
            stage.hero.engine.triggerEmote(.love, duration: 1.2, silent: true)
            SoundEngine.shared.play("proud")
            ready = false
            say(String(localized: "onboarding.cloud.later"))
            try? await Task.sleep(for: .milliseconds(1800))
            guard step == .cloud else { return }
            go(.troupe)
        }
    }

    /// The one picked becomes the main Mochi (the main pill, on the left of the notch); the others
    /// hop back up into the notch and it goes to the middle. Their colours and outfits become the
    /// pills' (Settings › Active pills changes them later).
    func confirmEditors() {
        guard ready, step == .editors else { return }
        let state = AppState.shared
        for (i, id) in Self.editorIds.enumerated() {
            state.setPillColor(id, editorColors[i])
            state.setPillOutfit(id, editorOutfits[i])
        }
        let main = Self.editorIds[selectedEditor]
        state.setMainPill(main)
        ready = false
        stage.select(nil)
        settleMain()
        stage.hero.engine.triggerEmote(.proud, duration: 1.6, silent: true)
        SoundEngine.shared.play("proud")
        say(String(format: String(localized: "onboarding.editors.chosen %@"),
                   PillCatalog.definition(for: main)?.name ?? main))
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1800))
            go(.agents)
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
            // everyone goes home to the island, then the window closes
            stage.goHome(square: chosenPills.isEmpty ? Self.pillOrder.filter { AppState.shared.activeIntegrations.contains($0) } : chosenPills) { [weak self] in
                guard let self else { return }
                let cloud = self.wantsCloud
                self.onClose()
                // « Set up the Cloud »: its page, with the steps (GitHub, the key, the GitHub app)
                if cloud { FlowHubController.shared.show(.mochisCloud) }
            }
        }
    }
}
#endif
