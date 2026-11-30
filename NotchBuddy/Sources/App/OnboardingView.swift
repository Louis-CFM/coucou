#if !APPSTORE
import AppKit
import SwiftUI

// The onboarding's window: the night of the Hub's bands, the notch at the top where Mochi sleeps,
// Mochi in the middle (it falls, bounces, looks at the pointer, reacts), its sentence typed under
// it, the step's controls, and the stage at the bottom where the troupe gathers.

// MARK: - The stage: Mochi and the troupe, drawn in one canvas

@MainActor
final class OnboardingStage: ObservableObject {
    @MainActor final class Figure {
        let engine: BotEngine
        /// The drawing's width, in points.
        var size: CGFloat
        /// Its centre, and the line its feet stand on.
        var x: CGFloat
        var y: CGFloat
        var vy: CGFloat = 0
        var scale: CGFloat = 1
        var mode: Mode = .resting
        var hop: CGFloat = 0
        var walkTo: CGFloat?
        var restUntil: Double = 0
        var onLand: (() -> Void)?
        var onArrive: (() -> Void)?
        enum Mode { case resting, falling, flying, walking }

        init(engine: BotEngine, size: CGFloat, x: CGFloat, y: CGFloat) {
            self.engine = engine
            self.size = size
            self.x = x
            self.y = y
        }
    }

    let hero: Figure
    private(set) var troupe: [Figure] = []
    private var area = CGSize(width: OnboardingStore.width, height: OnboardingStore.height)
    private var last = CACurrentMediaTime()

    // Where things are, in the window
    static let notch = CGRect(x: OnboardingStore.width / 2 - 92, y: -14, width: 184, height: 46)
    var heroFeet: CGFloat { area.height * 0.38 }
    var floor: CGFloat { area.height - 28 }
    static let heroSize: CGFloat = 150
    static let notchSize: CGFloat = 40
    static let troupeSize: CGFloat = 58

    init() {
        let e = BotEngine()
        hero = Figure(engine: e, size: Self.heroSize, x: OnboardingStore.width / 2, y: OnboardingStore.height * 0.38)
    }

    // MARK: What the steps ask of it

    /// Screen 1 starts: Mochi asleep in the notch, small.
    func sleepInNotch() {
        hero.mode = .resting
        hero.x = area.width / 2
        hero.y = Self.notch.maxY - 4
        hero.scale = Self.notchSize / Self.heroSize
        hero.engine.setState(.sleeping, force: true)
    }

    /// One eye, then the other.
    func wake() {
        hero.engine.setState(.idle, force: true)
        hero.engine.triggerEmote(.surprised, duration: 1.2, silent: true)
        SoundEngine.shared.play("peek")
    }

    /// Out of the notch, down to the middle, a bounce or two.
    func dropHero(then landed: @escaping () -> Void) {
        hero.mode = .falling
        hero.vy = -120
        hero.onLand = landed
        SoundEngine.shared.play("open")
    }

    /// A later step opened directly (skip, resume): Mochi already stands in the middle.
    func placeHero() {
        if hero.mode == .flying { return }
        hero.engine.setState(.idle, force: true)
        hero.x = area.width / 2
        hero.y = heroFeet
        hero.scale = 1
        hero.vy = 0
        hero.onLand = nil
        hero.mode = .resting
    }

    /// A Mochi joins the troupe: it falls from the top onto the stage, then finds its place.
    func join(color: String, outfit: Outfit = .none) {
        let e = BotEngine()
        e.isMini = true
        e.bodyColor = cgColorFromHex(color)
        if outfit != .none {
            e.miniWearsOutfit = true
            e.setOutfit(outfit, animated: false)
        }
        let count = troupe.count
        let a = Figure(engine: e, size: Self.troupeSize, x: slotX(count, of: count + 1), y: -20)
        a.mode = .falling
        a.onLand = { [weak e] in
            e?.triggerEmote(.happy, silent: true)
        }
        troupe.append(a)
        // everyone makes room
        for (i, m) in troupe.enumerated() where m !== a {
            m.walkTo = slotX(i, of: troupe.count)
            if m.mode == .resting { m.mode = .walking }
        }
        SoundEngine.shared.play("pop")
    }

    /// Everybody jumps.
    func cheer() {
        let all = [hero] + troupe
        Task { @MainActor in
            for a in all {
                a.engine.squash()
                a.engine.triggerEmote(.happy, duration: 1.4, silent: true)
                if a.mode == .resting {
                    a.mode = .falling
                    a.vy = -520
                }
                try? await Task.sleep(for: .milliseconds(70))
            }
        }
    }

    /// Back up into the notch, getting small on the way.
    func flyHeroHome(then arrived: @escaping () -> Void) {
        hero.mode = .flying
        hero.onArrive = arrived
        hero.engine.triggerEmote(.wink, silent: true)
    }

    private func slotX(_ i: Int, of n: Int) -> CGFloat {
        let gap: CGFloat = 92
        let total = CGFloat(max(n - 1, 0)) * gap
        return area.width / 2 - total / 2 + CGFloat(i) * gap
    }

    // MARK: Pointer

    func look(at p: CGPoint?) {
        guard let p else {
            hero.engine.lookX = 0
            hero.engine.lookY = 0
            return
        }
        let cy = hero.y - hero.size * 0.45 * hero.scale
        hero.engine.lookX = max(-1, min(1, (p.x - hero.x) / 260))
        hero.engine.lookY = max(-1, min(1, (p.y - cy) / 260))
    }

    func poke(at p: CGPoint) -> Bool {
        let cy = hero.y - hero.size * 0.45 * hero.scale
        guard hypot(p.x - hero.x, p.y - cy) < hero.size * 0.4 * hero.scale else { return false }
        hero.engine.squash()
        hero.engine.triggerEmote(.love, silent: true)
        SoundEngine.shared.play("love")
        return true
    }

    // MARK: Frame

    func step(size: CGSize) {
        area = size
        let now = CACurrentMediaTime()
        let dt = CGFloat(min(0.05, max(0, now - last)))
        last = now
        for a in [hero] + troupe {
            MochiFrameClock.advance(a.engine)
            move(a, dt: dt, now: now)
        }
    }

    private func move(_ a: Figure, dt: CGFloat, now: Double) {
        let isHero = a === hero
        switch a.mode {
        case .resting:
            a.hop = max(0, a.hop - dt * 4)
        case .falling:
            let ground = isHero ? heroFeet : floor
            if isHero { a.scale += (1 - a.scale) * min(1, dt * 7) }
            a.vy += 2400 * dt
            a.y += a.vy * dt
            if a.y >= ground {
                a.y = ground
                if a.vy > 260 {
                    a.vy = -a.vy * 0.34
                    a.engine.squash()
                    if isHero { SoundEngine.shared.play("slap") }
                } else {
                    a.vy = 0
                    a.mode = .resting
                    if isHero { a.scale = 1 }
                    let land = a.onLand
                    a.onLand = nil
                    land?()
                }
            }
        case .flying:
            let tx = area.width / 2, ty = Self.notch.maxY - 4
            a.x += (tx - a.x) * min(1, dt * 6)
            a.y += (ty - a.y) * min(1, dt * 6)
            a.scale += (Self.notchSize / Self.heroSize - a.scale) * min(1, dt * 6)
            if abs(a.y - ty) < 3 {
                a.mode = .resting
                a.engine.setState(.sleeping, force: true)
                let arrive = a.onArrive
                a.onArrive = nil
                arrive?()
            }
        case .walking:
            guard let to = a.walkTo else { a.mode = .resting; return }
            let d = to - a.x
            if abs(d) < 1.5 {
                a.x = to
                a.walkTo = nil
                a.mode = .resting
                a.hop = 0
                return
            }
            a.x += (d > 0 ? 1 : -1) * min(abs(d), 160 * dt)
            a.hop += dt * 11
        }
    }

    func draw(_ context: inout GraphicsContext) {
        // the notch, where Mochi sleeps and goes back to
        let notch = Path(roundedRect: Self.notch, cornerRadius: 18, style: .continuous)
        context.fill(notch, with: .color(.black))
        context.stroke(notch, with: .color(.white.opacity(0.06)), lineWidth: 1)

        for a in troupe.sorted(by: { $0.y < $1.y }) { draw(a, &context, shadowOn: floor) }
        draw(hero, &context, shadowOn: hero.mode == .flying || hero.y < Self.notch.maxY + 10 ? nil : heroFeet)
    }

    private func draw(_ a: Figure, _ context: inout GraphicsContext, shadowOn ground: CGFloat?) {
        let w = a.size * a.scale
        let lift = a.mode == .walking ? abs(sin(a.hop)) * w * 0.07 : 0
        if let ground {
            let height = max(0, ground - a.y)
            let fade = max(0.05, 0.3 - Double(height / 900))
            let shrink = max(0.4, 1 - height / 600)
            let sw = w * 0.52 * shrink
            context.fill(Path(ellipseIn: CGRect(x: a.x - sw / 2, y: ground - w * 0.1, width: sw, height: w * 0.09)),
                         with: .color(.black.opacity(fade)))
        }
        var c = context
        c.translateBy(x: a.x - w / 2, y: a.y - w * 0.92 - lift)
        let box = CGSize(width: w, height: w)
        let e = a.engine
        if e.outfit != .none && (e.miniWearsOutfit || !e.isMini) {
            e.drawOutfitBehind(context: c, size: box)
            e.draw(context: c, size: box)
            e.drawOutfitFront(context: c, size: box)
        } else {
            e.draw(context: c, size: box)
        }
    }
}

private struct OnboardingStageCanvas: View {
    let stage: OnboardingStage

    var body: some View {
        TimelineView(.animation(minimumInterval: MochiFrameClock.interval(fps: 60))) { timeline in
            let frame = timeline.date
            Canvas { context, size in
                _ = frame
                stage.step(size: size)
                stage.draw(&context)
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - The window

struct OnboardingView: View {
    @ObservedObject var store: OnboardingStore
    @StateObject private var light = HubHeroLight()
    @FocusState private var nameFocused: Bool

    var body: some View {
        ZStack {
            HubHeroBackdrop(color: accent, light: light, cornerRadius: 0)
            OnboardingStageCanvas(stage: store.stage)
            VStack(spacing: 0) {
                topBar
                Spacer().frame(height: OnboardingStore.height * 0.38 - 10)
                OnboardingLine(text: store.line)
                    .frame(maxWidth: 560)
                    .frame(height: 64, alignment: .top)
                content
                    .opacity(store.ready ? 1 : 0)
                    .offset(y: store.ready ? 0 : 8)
                    .animation(.spring(response: 0.42, dampingFraction: 0.86), value: store.ready)
                Spacer()
            }
            .padding(.horizontal, 32)
        }
        .frame(width: OnboardingStore.width, height: OnboardingStore.height)
        .foregroundColor(HubTheme.text)
        .preferredColorScheme(.dark)
        .tint(HubTheme.accent)
        .contentShape(Rectangle())
        .onContinuousHover { phase in
            switch phase {
            case .active(let p):
                light.target = p
                store.stage.look(at: p)
            case .ended:
                light.target = nil
                store.stage.look(at: nil)
            }
        }
        .simultaneousGesture(SpatialTapGesture().onEnded { tap in _ = store.stage.poke(at: tap.location) })
        .onAppear { store.begin() }
    }

    private var accent: Color {
        switch store.step {
        case .wake:   return Color(hex: "#A78BFA")
        case .troupe: return Color(hex: "#34D399")
        }
    }

    private var topBar: some View {
        HStack(spacing: 6) {
            // the window's buttons sit on the left
            Spacer().frame(width: 72)
            ForEach(store.steps, id: \.self) { s in
                Capsule()
                    .fill(s == store.step ? Color.white.opacity(0.9) : Color.white.opacity(0.18))
                    .frame(width: s == store.step ? 18 : 6, height: 6)
                    .animation(.spring(response: 0.35, dampingFraction: 0.8), value: store.step)
            }
            Spacer()
            if store.step != .troupe {
                Button(String(localized: "onboarding.skip")) { store.skip() }
                    .buttonStyle(.plain)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(HubTheme.secondary)
            }
        }
        .frame(height: 26)
        .padding(.top, 2)
    }

    @ViewBuilder
    private var content: some View {
        switch store.step {
        case .wake:
            VStack(spacing: 14) {
                TextField(String(localized: "onboarding.name.placeholder"), text: $store.name)
                    .textFieldStyle(.plain)
                    .font(.system(size: 20, weight: .semibold))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .frame(width: 300, height: 48)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.06)))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(nameFocused ? 0.3 : 0.12)))
                    .focused($nameFocused)
                    .onSubmit { store.confirmName() }
                    .onChange(of: store.name) { _, _ in
                        store.stage.hero.engine.triggerEmote(.listening, duration: 1.0, silent: true)
                    }
                Button {
                    store.confirmName()
                } label: {
                    Text(String(localized: "onboarding.go"))
                        .frame(minWidth: 120)
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
            }
            .onChange(of: store.ready) { _, ready in
                if ready { nameFocused = true }
            }
        case .troupe:
            VStack(spacing: 14) {
                Text(store.replay ? String(localized: "onboarding.troupe.detail-replay") : String(localized: "onboarding.troupe.detail"))
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 460)
                Button {
                    store.finish()
                } label: {
                    Text(String(localized: "onboarding.open"))
                        .frame(minWidth: 140)
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
            }
        }
    }
}

/// Mochi's sentence, typed in letter by letter.
private struct OnboardingLine: View {
    let text: String
    @State private var shown = 0

    var body: some View {
        Text(verbatim: String(text.prefix(shown)))
            .font(.system(size: 22, weight: .semibold))
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
            .task(id: text) {
                shown = 0
                for i in 1...max(1, text.count) {
                    shown = i
                    try? await Task.sleep(for: .milliseconds(18))
                    if Task.isCancelled { return }
                }
            }
    }
}
#endif
