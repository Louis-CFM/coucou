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
        /// The drawing's width at full size, in points.
        var size: CGFloat
        /// Its centre, and the line its feet stand on.
        var x: CGFloat
        var y: CGFloat
        var vy: CGFloat = 0
        var scale: CGFloat = 1
        var mode: Mode = .resting
        /// The line it stands on now (the notch's floor, the middle, the stage).
        var ground: CGFloat
        /// Where it falls once it trips out of the notch, and where it lands.
        var fallGround: CGFloat = 0
        var landX: CGFloat?
        /// Its little hops along the notch before it trips.
        var hopsLeft = 0
        var dir: CGFloat = 1
        var pauseUntil: Double = 0
        var hop: CGFloat = 0
        var walkTo: CGFloat?
        var bounced = false
        /// Which Mochi it is (an editor's or a feature's), and whether it is going back to the notch.
        var tag: String?
        var leaving = false
        var onLand: (() -> Void)?
        var onArrive: (() -> Void)?
        /// Flying home: where to, and how small once there.
        var flyTo: CGPoint = .zero
        var flyScale: CGFloat = 1
        /// A jump on a set arc: from, to, when it started, how long, the size at each end.
        var jumpFrom: CGPoint = .zero
        var jumpTo: CGPoint = .zero
        var jumpStart: Double = 0
        var jumpTime: Double = 0.7
        var jumpScale: (CGFloat, CGFloat) = (1, 1)
        enum Mode { case resting, strolling, falling, flying, walking, jumping }

        init(engine: BotEngine, size: CGFloat, x: CGFloat, y: CGFloat) {
            self.engine = engine
            self.size = size
            self.x = x
            self.y = y
            self.ground = y
        }
    }

    let hero: Figure
    private(set) var troupe: [Figure] = []
    private var area = CGSize(width: OnboardingStore.width, height: OnboardingStore.height)
    private var last = CACurrentMediaTime()

    // Where things are, in the window
    /// The notch: the camera's at first, as wide as the island once everyone goes home.
    private var notchWidth: CGFloat = 260
    private var notchTarget: CGFloat = 260
    var notch: CGRect { CGRect(x: area.width / 2 - notchWidth / 2, y: -14, width: notchWidth, height: 48) }
    /// The line Mochi stands on inside the notch.
    var notchFloor: CGFloat { notch.maxY - 3 }
    /// The island the troupe goes home to: Mochi on the left, the four in a square on the right.
    static let homeWidth: CGFloat = 400
    static let homeMini: CGFloat = 20
    var heroFeet: CGFloat { area.height * heroRatio }
    /// Where Mochi stands, as a share of the window's height, and how big: it moves up and gets a
    /// little smaller on the screens that need room (the features). It eases there on its own.
    var heroRatio: CGFloat = 0.38
    var heroRestScale: CGFloat = 1
    /// Where the troupe lands: low in the window, well under the step's buttons, centred.
    var floor: CGFloat { area.height - 58 }
    static let heroSize: CGFloat = 150
    static let troupeSize: CGFloat = 58
    /// How big they are inside the notch.
    static let inNotch: CGFloat = 30
    static let gravity: CGFloat = 2000

    init() {
        let e = BotEngine()
        hero = Figure(engine: e, size: Self.heroSize, x: OnboardingStore.width / 2, y: OnboardingStore.height * 0.38)
    }

    // MARK: What the steps ask of it

    /// Screen 1 starts: Mochi asleep in the left part of the notch, small.
    func sleepInNotch() {
        hero.mode = .resting
        hero.x = notch.minX + 40
        hero.y = notchFloor
        hero.ground = notchFloor
        hero.vy = 0
        hero.scale = Self.inNotch / Self.heroSize
        hero.engine.setState(.sleeping, force: true)
    }

    /// One eye, then the other.
    func wake() {
        hero.engine.setState(.idle, force: true)
        hero.engine.triggerEmote(.surprised, duration: 1.2, silent: true)
        SoundEngine.shared.play("peek")
    }

    /// Three little hops along the notch, a trip, and the fall into the middle of the window.
    /// `landed` comes once Mochi has shaken off the fall.
    func dropHero(then landed: @escaping @MainActor () -> Void) {
        stroll(hero, dir: 1, hops: 3, fallTo: heroFeet, landX: area.width / 2)
        hero.onLand = { [weak self] in
            guard let self else { return }
            // a little dizzy, then back on its feet
            hero.engine.setState(.dizzy, force: true)
            // the dizzy state spins Mochi twice, and its eyes roll out of sight and back: the
            // spiral eyes stay in front here
            hero.engine.doRoll(duration: 1, turns: 0)
            SoundEngine.shared.play("dizzy")
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1100))
                self.hero.engine.setState(.idle, force: true)
                self.hero.engine.squash()
                landed()
            }
        }
    }

    /// A later step opened directly (skip, resume): Mochi already stands in the middle.
    func placeHero() {
        if hero.mode == .flying { return }
        hero.engine.setState(.idle, force: true)
        hero.x = area.width / 2
        hero.y = heroFeet
        hero.ground = heroFeet
        hero.scale = heroRestScale
        hero.vy = 0
        hero.onLand = nil
        hero.mode = .resting
    }

    /// A Mochi joins the troupe the way Mochi came: it appears at the right of the notch, hops
    /// along it, trips and falls onto the stage, at its place in the row.
    func join(color: String, slot: Int, of count: Int, gap: CGFloat? = nil, outfit: Outfit = .none, tag: String? = nil) {
        let e = BotEngine()
        e.isMini = true
        e.bodyColor = cgColorFromHex(color)
        if outfit != .none {
            e.miniWearsOutfit = true
            e.setOutfit(outfit, animated: false)
        }
        let a = Figure(engine: e, size: Self.troupeSize, x: notch.maxX - 34, y: notchFloor)
        a.tag = tag
        troupe.append(a)
        stroll(a, dir: -1, hops: 3, fallTo: floor, landX: slotX(slot, of: count, gap: gap))
        SoundEngine.shared.play("pop")
    }

    private func stroll(_ a: Figure, dir: CGFloat, hops: Int, fallTo ground: CGFloat, landX: CGFloat) {
        a.mode = .strolling
        a.y = notchFloor
        a.ground = notchFloor
        a.vy = 0
        a.scale = Self.inNotch / a.size
        a.dir = dir
        a.hopsLeft = hops
        a.fallGround = ground
        a.landX = landX
        a.bounced = false
        a.pauseUntil = CACurrentMediaTime() + 0.15
    }

    /// The one you are dressing: a stage light on it.
    private(set) var selected: Int?
    private var spotlight: CGFloat = 0

    func select(_ i: Int?) {
        selected = i
        if i == nil { spotlight = min(spotlight, 0.6) }
        let on = staying
        guard let i, on.indices.contains(i) else { return }
        hopInPlace(on[i])
    }

    /// A colour or an outfit picked for a Mochi of the troupe: it changes, and is happy about it.
    func dress(_ i: Int, color: String? = nil, outfit: Outfit? = nil) {
        let on = staying
        guard on.indices.contains(i) else { return }
        let e = on[i].engine
        if let color { e.bodyColor = cgColorFromHex(color) }
        if let outfit {
            if outfit != .none { e.miniWearsOutfit = true }
            e.setOutfit(outfit, animated: true)
        }
        if let outfit, outfit != .none { e.triggerEmote(.love, duration: 1.2, silent: true) }
        hopInPlace(on[i])
    }

    /// The troupe on the stage, without the ones going back up into the notch.
    var staying: [Figure] { troupe.filter { !$0.leaving } }

    /// The troupe in this order (the editors' on screen 2, when you come back to it).
    func order(by ids: [String]) {
        troupe.sort { (ids.firstIndex(of: $0.tag ?? "") ?? ids.count) < (ids.firstIndex(of: $1.tag ?? "") ?? ids.count) }
    }

    private func hopInPlace(_ a: Figure) {
        a.engine.squash()
        guard a.mode == .resting else { return }
        a.mode = .falling
        a.bounced = true
        a.vy = -330
    }

    /// The troupe walks together into a tight row.
    /// A Mochi of the troupe goes back up into the notch (a feature unticked), the others close up.
    func leave(tag: String) {
        guard let a = troupe.first(where: { $0.tag == tag && !$0.leaving }) else { return }
        a.leaving = true
        // silent: going back up needs no sound
        jump(a, to: CGPoint(x: notch.maxX - 40, y: notchFloor), scale: Self.inNotch / a.size)
        regroup()
    }

    // MARK: The sky (the Mochis pages)

    /// The sun, out of the notch (1) or back in it (0); the moon, up on the left (1) or gone (0).
    /// They ease there on their own, slowly.
    var sunTarget: CGFloat = 0
    var moonTarget: CGFloat = 0
    private var sunK: CGFloat = 0
    private var moonK: CGFloat = 0
    /// The Mochis that stay awake at night, each under its own light.
    var spotTags: Set<String> = []
    private var spotK: CGFloat = 0

    /// Night falls: one after the other, the troupe dozes off, except the ones under a light.
    func doze(except tags: Set<String>) {
        let sleepers = troupe.filter { !$0.leaving && !tags.contains($0.tag ?? "") }
        Task { @MainActor in
            for a in sleepers {
                a.engine.setState(.sleeping, force: true)
                a.engine.squash()
                try? await Task.sleep(for: .milliseconds(160))
            }
        }
    }

    func wakeAll() {
        for a in troupe { a.engine.setState(.idle, force: true) }
        hero.engine.setState(.idle, force: true)
    }

    /// The sun: from behind the notch to the top right, a round cartoon face in its glow.
    private func drawSun(_ context: inout GraphicsContext) {
        let k = sunK
        guard k > 0.01 else { return }
        let from = CGPoint(x: area.width / 2, y: notch.midY + 6)
        let to = CGPoint(x: area.width * 0.86, y: 74)
        let c = CGPoint(x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k - sin(k * .pi) * 14)
        let r: CGFloat = 21
        let t = CACurrentMediaTime()
        var glow = context
        glow.opacity = Double(k)
        glow.fill(Path(ellipseIn: CGRect(x: c.x - r * 4, y: c.y - r * 4, width: r * 8, height: r * 8)),
                  with: .radialGradient(Gradient(colors: [Color(hex: "#FFC94A").opacity(0.45), Color(hex: "#FFB020").opacity(0.12), .clear]),
                                        center: c, startRadius: r * 0.6, endRadius: r * 4))
        // rays, turning slowly
        var rays = Path()
        for i in 0..<10 {
            let a = Double(i) / 10 * 2 * .pi + t * 0.25
            rays.move(to: CGPoint(x: c.x + cos(a) * (r + 6), y: c.y + sin(a) * (r + 6)))
            rays.addLine(to: CGPoint(x: c.x + cos(a) * (r + 12), y: c.y + sin(a) * (r + 12)))
        }
        glow.stroke(rays, with: .color(Color(hex: "#FFD25E").opacity(0.9)), style: StrokeStyle(lineWidth: 3.2, lineCap: .round))
        glow.fill(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)),
                  with: .linearGradient(Gradient(colors: [Color(hex: "#FFE58A"), Color(hex: "#FFB52E")]),
                                        startPoint: CGPoint(x: c.x, y: c.y - r), endPoint: CGPoint(x: c.x, y: c.y + r)))
        // a face like a Mochi's: two eyes, pink cheeks
        for dx in [-6.5, 6.5] {
            glow.fill(Path(ellipseIn: CGRect(x: c.x + dx - 2.2, y: c.y - 4, width: 4.4, height: 5.6)), with: .color(Color(hex: "#5A3A12")))
            glow.fill(Path(ellipseIn: CGRect(x: c.x + dx * 1.5 - 3, y: c.y + 3, width: 6, height: 3.4)), with: .color(Color(hex: "#FF8A6B").opacity(0.55)))
        }
    }

    /// The moon: it rises on the left, pale, its eyes closed, in a cool glow.
    private func drawMoon(_ context: inout GraphicsContext) {
        let k = moonK
        guard k > 0.01 else { return }
        let from = CGPoint(x: -40, y: 140)
        let to = CGPoint(x: area.width * 0.14, y: 74)
        let c = CGPoint(x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k)
        let r: CGFloat = 20
        var m = context
        m.opacity = Double(k)
        m.fill(Path(ellipseIn: CGRect(x: c.x - r * 4, y: c.y - r * 4, width: r * 8, height: r * 8)),
               with: .radialGradient(Gradient(colors: [Color(hex: "#C9BFFF").opacity(0.4), Color(hex: "#8B7CF6").opacity(0.1), .clear]),
                                     center: c, startRadius: r * 0.6, endRadius: r * 4))
        m.fill(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)),
               with: .linearGradient(Gradient(colors: [Color(hex: "#FFF8DF"), Color(hex: "#E9E1C4")]),
                                     startPoint: CGPoint(x: c.x - r, y: c.y - r), endPoint: CGPoint(x: c.x + r, y: c.y + r)))
        for (dx, dy, cr) in [(-9.0, -8.0, 3.6), (8.0, 7.0, 2.8), (10.0, -9.0, 2.0)] {
            m.fill(Path(ellipseIn: CGRect(x: c.x + dx - cr, y: c.y + dy - cr, width: 2 * cr, height: 2 * cr)),
                   with: .color(Color(hex: "#D8CFAE").opacity(0.8)))
        }
        // asleep: two closed eyes
        var eyes = Path()
        for dx in [-6.0, 6.0] {
            eyes.move(to: CGPoint(x: c.x + dx - 3.2, y: c.y + 1))
            eyes.addQuadCurve(to: CGPoint(x: c.x + dx + 3.2, y: c.y + 1), control: CGPoint(x: c.x + dx, y: c.y + 4))
        }
        m.stroke(eyes, with: .color(Color(hex: "#5B5170")), style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
    }

    /// A key saved for a pill: its Mochi hops, happy.
    func celebrate(tag: String) {
        guard let a = troupe.first(where: { $0.tag == tag && !$0.leaving }) else { return }
        a.engine.triggerEmote(.love, duration: 1.2, silent: true)
        hopInPlace(a)
    }

    /// The main Mochi first in the row, so it stands on the left (like in the island).
    func bringToFront(tag: String) {
        guard let i = troupe.firstIndex(where: { $0.tag == tag && !$0.leaving }), i > 0 else { return }
        let a = troupe.remove(at: i)
        troupe.insert(a, at: 0)
    }

    /// Everyone still on the stage walks (in little hops) to its place in a row that fits them
    /// all, or `total` of them when more are about to come down.
    func regroup(of total: Int? = nil, gap: CGFloat? = nil) {
        let staying = troupe.filter { !$0.leaving }
        for (i, a) in staying.enumerated() {
            let to = slotX(i, of: max(total ?? 0, staying.count), gap: gap)
            switch a.mode {
            case .resting, .walking: a.walkTo = to; a.mode = .walking
            case .falling, .strolling: a.landX = to
            default: break
            }
        }
    }

    func gather(of count: Int) {
        selected = nil
        for (i, a) in troupe.enumerated() {
            a.walkTo = slotX(i, of: max(count, troupe.count))
            if a.mode == .resting { a.mode = .walking }
        }
    }

    /// The Mochi of the troupe under a click, if any.
    func troupeIndex(at p: CGPoint) -> Int? {
        let on = staying
        return on.indices.first { i in
            let a = on[i]
            let cy = a.y - a.size * 0.45 * a.scale
            return hypot(p.x - a.x, p.y - cy) < a.size * 0.6 * a.scale
        }
    }

    /// Everybody jumps.
    func cheer() {
        let all = [hero] + troupe
        Task { @MainActor in
            for a in all {
                a.engine.squash()
                if a.mode == .resting {
                    a.mode = .falling
                    a.bounced = true
                    a.vy = -400
                }
                try? await Task.sleep(for: .milliseconds(70))
            }
        }
    }

    /// Everyone goes home: the notch widens into the island, Mochi flies up to its place on the
    /// left, and the four hop up one after the other into their square on the right.
    func goHome(square: [String], then done: @escaping @MainActor () -> Void) {
        notchTarget = Self.homeWidth
        let home = CGRect(x: area.width / 2 - Self.homeWidth / 2, y: -14, width: Self.homeWidth, height: 48)
        let floorY = home.maxY - 3
        hero.mode = .flying
        hero.flyTo = CGPoint(x: home.minX + 46, y: floorY)
        hero.flyScale = Self.inNotch / Self.heroSize
        hero.engine.triggerEmote(.wink, silent: true)
        hero.onArrive = nil
        // the square: two columns, two rows, like the pills in the island
        let spots = [CGPoint(x: home.maxX - 58, y: floorY - 14), CGPoint(x: home.maxX - 36, y: floorY - 14),
                     CGPoint(x: home.maxX - 58, y: floorY), CGPoint(x: home.maxX - 36, y: floorY)]
        // the four pills' Mochis take the island's square, in the island's order
        let inSquare: (Figure) -> Bool = { square.contains($0.tag ?? "") }
        let present = troupe.filter { !$0.leaving }
        let minis = present.filter(inSquare).sorted { (square.firstIndex(of: $0.tag ?? "") ?? 0) < (square.firstIndex(of: $1.tag ?? "") ?? 0) }
            + present.filter { !inSquare($0) }
        let squareCount = present.filter(inSquare).count
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(420))
            for (i, a) in minis.enumerated() {
                // the four pills take the square; the others jump into the middle of the notch,
                // the island itself
                let inIt = i < squareCount && i < spots.count
                let spot = inIt ? spots[i] : CGPoint(x: home.midX, y: floorY)
                // a little hop to take off, then up into the island
                a.engine.squash()
                try? await Task.sleep(for: .milliseconds(110))
                self.jump(a, to: spot, scale: Self.homeMini / a.size)
                if !inIt { a.leaving = true }
                SoundEngine.shared.play("pop")
                try? await Task.sleep(for: .milliseconds(240))
            }
            try? await Task.sleep(for: .milliseconds(900))
            done()
        }
    }

    private func jump(_ a: Figure, to p: CGPoint, scale: CGFloat) {
        a.mode = .jumping
        a.jumpFrom = CGPoint(x: a.x, y: a.y)
        a.jumpTo = p
        a.jumpStart = CACurrentMediaTime()
        a.jumpTime = 0.72
        a.jumpScale = (a.scale, scale)
        a.walkTo = nil
    }

    /// The troupe's row, close together; and spread out on the screen where you dress them.
    static let troupeGap: CGFloat = 84
    static let editorsGap: CGFloat = 150

    /// The row's spacing: close together, tighter as the troupe grows so it stays in the window.
    func autoGap(_ n: Int) -> CGFloat { n <= 1 ? 0 : min(Self.troupeGap, 700 / CGFloat(n - 1)) }

    /// From the pills screen on, the main Mochi stands a little apart on the left of the row,
    /// like the main pill on the left of the island.
    var leadGap = false
    static let leadExtra: CGFloat = 40

    func slotX(_ i: Int, of n: Int, gap: CGFloat? = nil) -> CGFloat {
        let extra = leadGap && gap == nil && n > 1 ? Self.leadExtra : 0
        let gap = gap ?? autoGap(n)
        let total = CGFloat(max(n - 1, 0)) * gap + extra
        return area.width / 2 - total / 2 + CGFloat(i) * gap + (i > 0 ? extra : 0)
    }

    // MARK: Pointer

    func look(at p: CGPoint?) {
        guard let p else {
            hero.engine.lookX = 0
            hero.engine.lookY = 0
            return
        }
        // the engine looks up for a positive y; the window's y grows downwards
        let cy = hero.y - hero.size * 0.45 * hero.scale
        // Looking far down squeezes the eyes into lines (they turn away on the round body):
        // Mochi glances down only a little.
        hero.engine.lookX = 0.85 * tanh((p.x - hero.x) / 300)
        hero.engine.lookY = max(-0.3, 0.6 * tanh((cy - p.y) / 300))
    }

    func poke(at p: CGPoint) -> Bool {
        let cy = hero.y - hero.size * 0.45 * hero.scale
        guard hero.mode == .resting, hypot(p.x - hero.x, p.y - cy) < hero.size * 0.4 * hero.scale else { return false }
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
        notchWidth += (notchTarget - notchWidth) * min(1, dt * 5)
        moveOrbs(dt: dt)
        spotlight += ((selected == nil ? 0 : 1) - spotlight) * min(1, dt * 6)
        sunK += (sunTarget - sunK) * min(1, dt * 1.1)
        moonK += (moonTarget - moonK) * min(1, dt * 1.0)
        spotK += ((spotTags.isEmpty ? 0 : 1) - spotK) * min(1, dt * 3)
        for a in [hero] + troupe {
            MochiFrameClock.advance(a.engine)
            move(a, dt: dt, now: now)
        }
        if !gone.isEmpty {
            troupe.removeAll { gone.contains(ObjectIdentifier($0)) }
            gone.removeAll()
        }
    }

    private var gone: [ObjectIdentifier] = []

    private func move(_ a: Figure, dt: CGFloat, now: Double) {
        let isHero = a === hero
        switch a.mode {
        case .resting:
            a.hop = max(0, a.hop - dt * 4)
            // Mochi eases to where the screen wants it (up and smaller for the features)
            if isHero && a.ground > notch.maxY + 20 {
                let k = min(1, dt * 5)
                a.y += (heroFeet - a.y) * k
                a.ground = a.y
                a.scale += (heroRestScale - a.scale) * k
            }
        case .strolling:
            let airborne = a.y < a.ground - 0.01 || a.vy < 0
            if airborne {
                a.vy += Self.gravity * 0.7 * dt
                a.y += a.vy * dt
                a.x += a.dir * 95 * dt
                if a.y >= a.ground {
                    a.y = a.ground
                    a.vy = 0
                    a.engine.squash()
                    a.hopsLeft -= 1
                    a.pauseUntil = now + 0.13
                    if isHero { SoundEngine.shared.play("tick") }
                }
            } else if now >= a.pauseUntil {
                if a.hopsLeft > 0 {
                    a.vy = -165
                } else {
                    // the trip: a stumble forward, a roll, out of the notch
                    a.mode = .falling
                    a.ground = a.fallGround
                    a.vy = -230
                    // short enough to be over before the landing (no switch of eyes on the ground)
                    a.engine.triggerEmote(.surprised, duration: 0.5, silent: true)
                    a.engine.doRoll(duration: 720, turns: 1)
                    if isHero { SoundEngine.shared.play("gulp") }
                }
            }
        case .falling:
            a.scale += (1 - a.scale) * min(1, dt * 4.5)
            if let to = a.landX { a.x += (to - a.x) * min(1, dt * 5) }
            a.vy += Self.gravity * dt
            a.y += a.vy * dt
            if a.y >= a.ground {
                a.y = a.ground
                if a.vy > 260 {
                    a.vy = -a.vy * 0.34
                    a.engine.squash()
                    if !a.bounced { SoundEngine.shared.play(isHero ? "slap" : "pop") }
                    a.bounced = true
                } else {
                    a.vy = 0
                    a.mode = a.walkTo == nil ? .resting : .walking
                    a.scale = 1
                    if let to = a.landX { a.x = to }
                    a.landX = nil
                    let land = a.onLand
                    a.onLand = nil
                    land?()
                }
            }
        case .flying:
            let tx = a.flyTo.x, ty = a.flyTo.y
            a.x += (tx - a.x) * min(1, dt * 6)
            a.y += (ty - a.y) * min(1, dt * 6)
            a.scale += (a.flyScale - a.scale) * min(1, dt * 6)
            if abs(a.y - ty) < 2, abs(a.x - tx) < 2 {
                a.x = tx
                a.y = ty
                a.mode = .resting
                a.ground = ty
                a.engine.squash()
                let arrive = a.onArrive
                a.onArrive = nil
                arrive?()
            }
        case .jumping:
            // a set arc: it lands exactly on its spot, getting small on the way
            let k = min(1, (now - a.jumpStart) / a.jumpTime)
            let t = CGFloat(k), T = CGFloat(a.jumpTime)
            let g = Self.gravity
            let vy0 = (a.jumpTo.y - a.jumpFrom.y - 0.5 * g * T * T) / T
            let time = t * T
            a.x = a.jumpFrom.x + (a.jumpTo.x - a.jumpFrom.x) * t
            a.y = a.jumpFrom.y + vy0 * time + 0.5 * g * time * time
            a.scale = a.jumpScale.0 + (a.jumpScale.1 - a.jumpScale.0) * t
            if k >= 1 {
                a.x = a.jumpTo.x
                a.y = a.jumpTo.y
                a.ground = a.jumpTo.y
                a.vy = 0
                a.mode = .resting
                a.engine.squash()
                if a.leaving { gone.append(ObjectIdentifier(a)) }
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
        // the sky first: the sun goes behind the notch
        drawSun(&context)
        drawMoon(&context)
        // the notch, where Mochi walks, falls from and goes back to
        let notchPath = Path(roundedRect: notch, cornerRadius: 20, style: .continuous)
        context.fill(notchPath, with: .color(.black))
        context.stroke(notchPath, with: .color(.white.opacity(0.06)), lineWidth: 1)

        if let i = selected, staying.indices.contains(i) { drawSpotlight(on: staying[i], k: spotlight, &context) }
        // the night's lights, on the Mochis still awake
        for a in staying where spotTags.contains(a.tag ?? "") { drawSpotlight(on: a, k: spotK, &context) }
        for a in troupe.sorted(by: { $0.y < $1.y }) { draw(a, &context) }
        // the agents' orbs turn around Mochi: the ones behind first, then Mochi, then the front
        let placed = orbPlaces()
        for o in placed where o.depth < 0.5 { drawOrb(o, &context) }
        draw(hero, &context)
        for o in placed where o.depth >= 0.5 { drawOrb(o, &context) }
    }

    /// The one you are dressing: a stage light from above, its pool of light on the floor.
    private func drawSpotlight(on a: Figure, k: CGFloat, _ context: inout GraphicsContext) {
        guard k > 0.01 else { return }
        let poolW = a.size * 1.5, poolH = a.size * 0.32
        let top = floor - 230
        var beam = Path()
        beam.move(to: CGPoint(x: a.x - 12, y: top))
        beam.addLine(to: CGPoint(x: a.x + 12, y: top))
        beam.addLine(to: CGPoint(x: a.x + poolW / 2, y: floor))
        beam.addLine(to: CGPoint(x: a.x - poolW / 2, y: floor))
        beam.closeSubpath()
        var l = context
        l.addFilter(.blur(radius: 6))
        l.fill(beam, with: .linearGradient(Gradient(colors: [.white.opacity(0), .white.opacity(0.16 * k)]),
                                           startPoint: CGPoint(x: a.x, y: top), endPoint: CGPoint(x: a.x, y: floor)))
        let pool = CGRect(x: a.x - poolW / 2, y: floor - poolH / 2 - 2, width: poolW, height: poolH)
        l.fill(Path(ellipseIn: pool), with: .radialGradient(Gradient(colors: [.white.opacity(0.42 * k), .white.opacity(0.12 * k), .white.opacity(0)]),
                                                            center: CGPoint(x: pool.midX, y: pool.midY),
                                                            startRadius: 0, endRadius: poolW / 2))
    }

    // MARK: The agents' orbs (screen 3)

    struct Orb {
        let id: String
        let name: String
        let color: String
        var on: Bool
        /// Coucou is already plugged into it (said under its name).
        var plugged = false
        /// The agent is on this Mac (otherwise « not installed » under its name).
        var installed = true
        /// Where it sits on the ring (radians), easing to its share of the ring as others arrive.
        var slot: CGFloat
        var slotTarget: CGFloat
        /// 0 inside Mochi … 1 on the ring: out on arrival, back in when they leave.
        var out: CGFloat = 0
        var outTarget: CGFloat = 1
        /// How lit it is (dimmed when not watched), eased.
        var lit: CGFloat = 1
        /// The pointer on it, eased: it grows and glows, so you see it can be clicked.
        var hover: CGFloat = 0
        /// Its own phase, so no two skies move together.
        let seed: CGFloat
        let born: Double
    }

    private(set) var orbs: [Orb] = []
    private var orbTurn: CGFloat = 0
    /// The orb under the pointer.
    private(set) var hoveredOrb: String?
    private var orbPointer: CGPoint?

    /// The pointer moved: the orb under it, if any (true when there is one, for the cursor).
    @discardableResult
    func hoverOrbs(at p: CGPoint?) -> Bool {
        orbPointer = p
        hoveredOrb = p.flatMap { orbID(at: $0) }
        return hoveredOrb != nil
    }
    /// The ring's width, eased: it opens as orbs arrive.
    private var ringNow: CGFloat = 0

    /// An agent found: its orb swirls out of Mochi onto the ring; the others make room.
    func addOrb(id: String, name: String, color: String, on: Bool, plugged: Bool = false, installed: Bool = true) {
        let n = CGFloat(orbs.count + 1)
        for i in orbs.indices { orbs[i].slotTarget = CGFloat(i) * 2 * .pi / n }
        let slot = CGFloat(orbs.count) * 2 * .pi / n
        orbs.append(Orb(id: id, name: name, color: color, on: on, plugged: plugged, installed: installed, slot: slot, slotTarget: slot,
                        seed: CGFloat.random(in: 0...(2 * .pi)), born: CACurrentMediaTime()))
        hero.engine.squash()
    }

    func setOrb(_ id: String, on: Bool) {
        guard let i = orbs.firstIndex(where: { $0.id == id }) else { return }
        orbs[i].on = on
    }

    /// Leaving the screen: the orbs swirl back into Mochi one after the other.
    func clearOrbs() {
        let list = orbs.map(\.id)
        guard !list.isEmpty else { return }
        hoveredOrb = nil
        Task { @MainActor in
            for id in list.reversed() {
                if let i = orbs.firstIndex(where: { $0.id == id }) { orbs[i].outTarget = 0 }
                try? await Task.sleep(for: .milliseconds(110))
            }
            try? await Task.sleep(for: .milliseconds(450))
            hero.engine.squash()
            SoundEngine.shared.play("gulp")
            // back inside Mochi: gone for good, and the ring with them
            orbs.removeAll { list.contains($0.id) }
            if orbs.isEmpty { ringNow = 0 }
        }
    }

    func removeOrbs() { orbs.removeAll(); ringNow = 0 }

    /// The ring grows with the number of orbs: two turn close together, nine on a wide circle.
    private var ringTarget: CGFloat { orbs.isEmpty ? 0 : 118 + CGFloat(orbs.count - 1) * 24 }
    private var ringCenter: CGPoint { CGPoint(x: area.width / 2, y: heroFeet - Self.heroSize * 0.45) }

    private func moveOrbs(dt: CGFloat) {
        guard !orbs.isEmpty else { return }
        // the orbs turn under a still pointer too
        hoveredOrb = orbPointer.flatMap { orbID(at: $0) }
        orbTurn += dt * 0.3
        ringNow += (ringTarget - ringNow) * min(1, dt * 3)
        for i in orbs.indices {
            orbs[i].slot += (orbs[i].slotTarget - orbs[i].slot) * min(1, dt * 3.2)
            // out a little slower than in: a swirl you can follow, a quick swallow back
            let speed: CGFloat = orbs[i].outTarget > orbs[i].out ? 1.25 : 2.2
            if orbs[i].out < orbs[i].outTarget { orbs[i].out = min(orbs[i].outTarget, orbs[i].out + dt * speed) }
            if orbs[i].out > orbs[i].outTarget { orbs[i].out = max(orbs[i].outTarget, orbs[i].out - dt * speed) }
            orbs[i].lit += ((orbs[i].on ? 1 : 0.35) - orbs[i].lit) * min(1, dt * 6)
            orbs[i].hover += ((hoveredOrb == orbs[i].id ? 1 : 0) - orbs[i].hover) * min(1, dt * 10)
        }
        if orbs.allSatisfy({ $0.outTarget == 0 && $0.out <= 0 }) { removeOrbs() }
    }

    struct OrbPlace { let orb: Orb; let at: CGPoint; let radius: CGFloat; let depth: CGFloat }

    /// Where each orb is now: on a tilted ring around Mochi, smaller and dimmer at the back;
    /// on its way out (or back in) it swirls along a spiral from Mochi's middle.
    private func orbPlaces() -> [OrbPlace] {
        guard !orbs.isEmpty else { return [] }
        let rx = ringNow, ry = ringNow * 0.24
        let c = ringCenter
        return orbs.map { o in
            let k = o.out
            let path = k * k * (3 - 2 * k)                       // smooth along the spiral
            let a = orbTurn + o.slot - (1 - path) * .pi * 1.1    // the swirl
            let x = c.x + cos(a) * rx * path
            let y = c.y + sin(a) * ry * path - sin(path * .pi) * 26   // a little arc up on the way
            let depth = (sin(a) + 1) / 2
            // grows with a soft overshoot, like a bubble finding its size
            let grow = k >= 1 ? 1 : max(0, 1 + 2.2 * pow(k - 1, 3) + 1.2 * pow(k - 1, 2))
            return OrbPlace(orb: o, at: CGPoint(x: x, y: y),
                            radius: 23 * (0.74 + 0.26 * depth) * grow * (1 + 0.16 * o.hover), depth: depth)
        }
    }

    /// The orb under a click, if any (front ones first).
    func orbID(at p: CGPoint) -> String? {
        orbPlaces().filter { $0.orb.out > 0.9 }.sorted { $0.depth > $1.depth }
            .first { hypot($0.at.x - p.x, $0.at.y - p.y) < $0.radius * 1.25 }?.orb.id
    }

    /// An orb like a voice assistant's: a small sky of the agent's colour, deep at the top, a band
    /// of white cloud across the middle, pale below, the band drifting and tilting slowly.
    private func drawOrb(_ o: OrbPlace, _ context: inout GraphicsContext) {
        let r = o.radius
        guard r > 0.8 else { return }
        let c = o.at
        let t = CGFloat(CACurrentMediaTime() - o.orb.born)
        let seed = o.orb.seed
        var ctx = context
        let h = o.orb.hover
        // 0 lit … 1 misty: an orb not watched is washed out, soft and veiled, like seen through fog
        let mist = max(0, min(1, (1 - o.orb.lit) / 0.65)) * (1 - 0.6 * h)
        ctx.opacity = Double((1 - 0.4 * mist) * (0.6 + 0.4 * o.depth) * min(1, o.orb.out * 3))
        let lc = ctx   // the names stay sharp
        if mist > 0.01 {
            ctx.addFilter(.saturation(Double(1 - 0.7 * mist)))
            ctx.addFilter(.blur(radius: r * 0.16 * mist))
        }
        let rect = CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2)
        let sphere = Path(ellipseIn: rect)
        let deep = Self.tint(o.orb.color, -0.18), mid = Self.tint(o.orb.color, 0.12), pale = Self.tint(o.orb.color, 0.62)
        // a faint glow of its colour
        // a soft glow of its colour that fades out slowly (no edge), a little stronger under the pointer
        let glow = Color(hex: o.orb.color)
        let peak = 0.2 + 0.16 * h
        var g = ctx
        g.addFilter(.blur(radius: r * 0.22))
        g.fill(Path(ellipseIn: rect.insetBy(dx: -r * 0.9, dy: -r * 0.9)),
               with: .radialGradient(Gradient(stops: [
                    .init(color: glow.opacity(peak), location: 0.48),
                    .init(color: glow.opacity(peak * 0.55), location: 0.62),
                    .init(color: glow.opacity(peak * 0.2), location: 0.8),
                    .init(color: glow.opacity(0), location: 1)]),
                                     center: c, startRadius: 0, endRadius: r * 1.9))
        ctx.drawLayer { l in
            l.clip(to: sphere)
            // the sky turns a little: the band tilts and rises and falls
            l.translateBy(x: c.x, y: c.y)
            l.rotate(by: .radians(Double(0.22 * sin(t * 0.42 + seed))))
            l.translateBy(x: -c.x, y: -c.y)
            let band = c.y - r * 0.08 + r * 0.16 * sin(t * 0.31 + seed * 1.7)
            let big = rect.insetBy(dx: -r * 0.5, dy: -r * 0.5)
            l.fill(Path(big), with: .linearGradient(
                Gradient(stops: [.init(color: deep, location: 0), .init(color: mid, location: 0.3),
                                 .init(color: .white, location: 0.5), .init(color: Color.white.opacity(0.92), location: 0.56),
                                 .init(color: pale, location: 0.78), .init(color: pale, location: 1)]),
                startPoint: CGPoint(x: c.x, y: band - r * 1.25), endPoint: CGPoint(x: c.x, y: band + r * 1.25)))
            // wisps on the top of the cloud band, drifting sideways and coming round again
            var w = l
            w.addFilter(.blur(radius: max(0.6, r * 0.1)))
            for k in 0..<7 {
                let kk = CGFloat(k)
                let span = r * 3
                let x = c.x - r * 1.5 + ((kk * span / 7 + t * r * (0.16 + 0.03 * kk)).truncatingRemainder(dividingBy: span))
                let y = band - r * (0.18 + 0.1 * sin(kk * 1.9 + seed)) + r * 0.05 * sin(t * 0.8 + kk)
                let ww = r * (0.5 + 0.18 * sin(kk * 2.3 + seed)), hh = r * (0.16 + 0.06 * cos(kk * 1.3))
                w.fill(Path(ellipseIn: CGRect(x: x - ww / 2, y: y - hh / 2, width: ww, height: hh)), with: .color(.white.opacity(0.75)))
            }
            // a few streaks of deeper colour high in the sky
            for k in 0..<3 {
                let kk = CGFloat(k)
                let span = r * 3
                let x = c.x - r * 1.5 + ((kk * span / 3 + t * r * 0.1).truncatingRemainder(dividingBy: span))
                let y = band - r * (0.62 + 0.14 * kk)
                w.fill(Path(ellipseIn: CGRect(x: x - r * 0.45, y: y - r * 0.08, width: r * 0.9, height: r * 0.16)),
                       with: .color(deep.opacity(0.5)))
            }
            // the light underneath the band
            w.fill(Path(ellipseIn: CGRect(x: c.x - r * 0.8, y: band + r * 0.05, width: r * 1.6, height: r * 0.4)),
                   with: .color(.white.opacity(0.35)))
        }
        ctx.stroke(sphere, with: .color(.white.opacity(0.12 + 0.3 * h)), lineWidth: 0.8 + 0.7 * h)
        if mist > 0.01 {
            // the fog: a pale veil over it and a haze around it
            ctx.fill(sphere, with: .color(.white.opacity(0.2 * mist)))
            ctx.fill(Path(ellipseIn: rect.insetBy(dx: -r * 0.35, dy: -r * 0.35)),
                     with: .radialGradient(Gradient(colors: [.white.opacity(0.1 * mist), .clear]),
                                           center: c, startRadius: r * 0.7, endRadius: r * 1.35))
        }
        // its name under it, once it is out
        if o.orb.out > 0.85 {
            lc.draw(Text(verbatim: o.orb.name)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(.white.opacity(0.85)),
                     at: CGPoint(x: c.x, y: c.y + r + 11))
            let status = !o.orb.installed ? String(localized: "onboarding.agents.absent")
                : o.orb.plugged ? String(localized: "onboarding.agents.plugged") : String(localized: "onboarding.agents.unplugged")
            lc.draw(Text(status)
                        .font(.system(size: 9.5, weight: .medium))
                        .foregroundColor(o.orb.plugged && o.orb.installed ? Color(hex: "#34D399").opacity(0.9) : Color.white.opacity(0.45)),
                     at: CGPoint(x: c.x, y: c.y + r + 24))
        }
    }

    /// A colour lighter (k > 0) or darker (k < 0).
    private static func tint(_ hex: String, _ k: CGFloat) -> Color {
        var v: UInt64 = 0
        Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
        let comp = [CGFloat((v >> 16) & 0xFF), CGFloat((v >> 8) & 0xFF), CGFloat(v & 0xFF)].map { $0 / 255 }
        let mixed = comp.map { k >= 0 ? $0 + (1 - $0) * k : $0 * (1 + k) }
        return Color(red: Double(mixed[0]), green: Double(mixed[1]), blue: Double(mixed[2]))
    }

    private func draw(_ a: Figure, _ context: inout GraphicsContext) {
        let w = a.size * a.scale
        let lift = a.mode == .walking ? abs(sin(a.hop)) * w * 0.07 : 0
        // a shadow on the line it is falling to or standing on, out of the notch only
        let shadowLine = a.mode == .falling ? a.ground : a.y
        if a.mode != .strolling && a.mode != .flying && a.mode != .jumping && shadowLine > notch.maxY + 20 {
            let height = max(0, shadowLine - a.y)
            let fade = max(0.05, 0.3 - Double(height / 900))
            let shrink = max(0.4, 1 - height / 600)
            let sw = a.size * 0.52 * shrink
            context.fill(Path(ellipseIn: CGRect(x: a.x - sw / 2, y: shadowLine - a.size * 0.1, width: sw, height: a.size * 0.09)),
                         with: .color(.black.opacity(fade)))
        }
        var c = context
        c.translateBy(x: a.x - w / 2, y: a.y - w * 0.92 - lift)
        let box = CGSize(width: w, height: w)
        let e = a.engine
        // as in the notch: hands, outfit, body, and the badge and particles on top (the
        // searching dots, the hearts, the stars)
        var body = c
        if e.outfit != .none && e.outfitPresence > 0.05 && abs(e.roll) > 0.001 {
            let center = e.bodyCenter(size: box)
            body.translateBy(x: center.x, y: center.y)
            body.rotate(by: .radians(e.roll))
            body.translateBy(x: -center.x, y: -center.y)
        }
        e.drawHandsBehind(context: body, size: box)
        if e.outfit != .none && (e.miniWearsOutfit || !e.isMini) { e.drawOutfitBehind(context: body, size: box) }
        e.draw(context: body, size: box)
        if e.outfit != .none && (e.miniWearsOutfit || !e.isMini) { e.drawOutfitFront(context: body, size: box) }
        e.drawHandsAndExtras(context: c, size: box)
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
    @State private var showingPreview = false
    @State private var pointingAtOrb = false
    @State private var flowTry = ""
    @State private var editingKey = false
    @FocusState private var flowFocused: Bool
    /// Where the buttons' foot sits: above the heads of the troupe on the stage.
    static let actionsBottom: CGFloat = OnboardingStore.height - 112 - 100
    @State private var previewText = ""

    var body: some View {
        ZStack {
            HubHeroBackdrop(color: accent, light: light, cornerRadius: 0)
                .animation(.easeInOut(duration: 1.8), value: store.night)
            // the night, over the sky
            Color(hex: "#0A0620")
                .opacity(store.night ? 0.42 : 0)
                .animation(.easeInOut(duration: 1.8), value: store.night)
                .allowsHitTesting(false)
            OnboardingStageCanvas(stage: store.stage)
            if store.step == .editors && store.ready { editorNames }
            VStack(spacing: 0) {
                topBar
                // on screen 3 the orbs' ring turns around Mochi: the sentence moves down to make room
                Spacer().frame(height: OnboardingStore.height * OnboardingStore.heroLayout(store.step).ratio
                               - 10 + (store.step == .agents ? 46 : 0))
                    .animation(.spring(response: 0.5, dampingFraction: 0.85), value: store.step)
                OnboardingLine(text: store.line, size: store.step == .feature ? 18 : 22)
                    .frame(maxWidth: store.step == .feature ? 660 : 560)
                    .frame(height: 64, alignment: .top)
                content
                    .padding(.top, store.step == .agents ? -16 : 10)
                    .opacity(store.ready ? 1 : 0)
                    .offset(y: store.ready ? 0 : 8)
                    .animation(.spring(response: 0.42, dampingFraction: 0.86), value: store.ready)
                // the buttons, a clear gap under what is above them
                actions
                    .padding(.top, 30)
                    .opacity(store.ready ? 1 : 0)
                    .offset(y: store.ready ? 0 : 8)
                    .animation(.spring(response: 0.42, dampingFraction: 0.86), value: store.ready)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 32)
            // pinned to the top: what appears in it never moves the page
            .frame(width: OnboardingStore.width, height: OnboardingStore.height, alignment: .top)
            // on top of everything, the sentence and the buttons included
            if showingPreview { previewPanel }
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
                if store.step == .agents && store.ready {
                    let on = store.stage.hoverOrbs(at: p)
                    if on != pointingAtOrb {
                        pointingAtOrb = on
                        if on { NSCursor.pointingHand.push() } else { NSCursor.pop() }
                    }
                } else if pointingAtOrb {
                    store.stage.hoverOrbs(at: nil)
                    pointingAtOrb = false
                    NSCursor.pop()
                }
            case .ended:
                light.target = nil
                store.stage.look(at: nil)
                store.stage.hoverOrbs(at: nil)
                if pointingAtOrb { pointingAtOrb = false; NSCursor.pop() }
            }
        }
        .simultaneousGesture(SpatialTapGesture().onEnded { tap in
            if store.step == .editors, store.ready, let i = store.stage.troupeIndex(at: tap.location) {
                store.selectEditor(i)
            } else if store.step == .agents, store.ready, let id = store.stage.orbID(at: tap.location) {
                store.toggleAgent(id)
            } else {
                _ = store.stage.poke(at: tap.location)
            }
        })
        .onAppear { store.begin() }
        // Prod Watch's addresses, before it is hired
        .sheet(item: $store.askingURLs) { p in
            MochiURLsSheet(preset: p) { urls in
                store.askingURLs = nil
                if let urls { store.hire(p, urls: urls) }
            }
        }
    }

    private var accent: Color {
        switch store.step {
        case .wake:    return Color(hex: "#A78BFA")
        case .editors: return Color(hex: "#38BDF8")
        case .agents:  return Color(hex: "#3B9EFF")
        case .hooks:   return Color(hex: "#F7B32B")
        case .pills:    return Color(hex: "#A78BFA")
        case .services: return Color(hex: "#7C5CFF")
        // a sunny day for the Mochis, then the night falls on the Cloud page
        case .mochis:   return Color(hex: "#F5B82E")
        case .cloud:    return store.night ? Color(hex: "#8B5CF6") : Color(hex: "#F5B82E")
        case .feature:  return Color(hex: store.currentFeature?.color ?? "#F472B6")
        case .troupe:  return Color(hex: "#34D399")
        }
    }

    /// « See exactly what changes »: every file as it will be written, in Coucou's dark card.
    private var previewPanel: some View {
        ZStack {
            Color.black.opacity(0.55)
                .onTapGesture { showingPreview = false }
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(String(localized: "onboarding.hooks.see"))
                        .font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Button(String(localized: "Close")) { showingPreview = false }
                        .buttonStyle(HubButtonStyle())
                        .keyboardShortcut(.cancelAction)
                }
                ScrollView {
                    Text(verbatim: previewText.isEmpty ? "—" : previewText)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundColor(HubTheme.body)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                }
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.window))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.07)))
            }
            .padding(18)
            .frame(width: 640, height: 440)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Color.white.opacity(0.08)))
        }
        .frame(width: OnboardingStore.width, height: OnboardingStore.height)
        .transition(.opacity)
    }

    /// A pill that needs a key: its name, where to get the key, the field(s), « Connect »; once
    /// connected, a tick.
    private func serviceCard(_ s: OnboardingStore.Service) -> some View {
        let def = PillCatalog.definition(for: s.pill)
        let color = def?.color ?? "#F5F6F8"
        let on = store.isConnected(s)
        return VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 7) {
                Circle().fill(Color(hex: color)).frame(width: 9, height: 9)
                Text(verbatim: def?.name ?? s.pill).font(.system(size: 13, weight: .semibold))
                Spacer(minLength: 8)
                if on {
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark.circle.fill")
                        Text(String(localized: "onboarding.services.connected"))
                    }
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(HubTheme.green)
                } else if let link = s.url, let url = URL(string: link) {
                    Button { NSWorkspace.shared.open(url) } label: {
                        HStack(spacing: 3) {
                            Text(String(localized: "onboarding.services.get-key"))
                            Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .semibold))
                        }
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(Color(hex: color == "#F5F6F8" ? "#A78BFA" : color))
                    }
                    .buttonStyle(.plain)
                }
            }
            if !on {
                HStack(spacing: 8) {
                    ForEach(s.fields, id: \.key) { f in
                        let text = Binding(get: { store.serviceDrafts[f.key] ?? "" },
                                           set: { store.serviceDrafts[f.key] = $0 })
                        Group {
                            if f.secure {
                                SecureField(LocalizedStringKey(f.placeholder), text: text)
                            } else {
                                TextField(LocalizedStringKey(f.placeholder), text: text)
                            }
                        }
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                        .padding(.horizontal, 10)
                        .frame(height: 32)
                        .onboardingField(cornerRadius: 9)
                        .onSubmit { store.connect(s) }
                    }
                    Button(String(localized: "onboarding.services.connect")) { store.connect(s) }
                        .buttonStyle(HubButtonStyle(primary: true))
                }
            }
        }
        .padding(12)
        .frame(width: 370, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(on ? Color(hex: color).opacity(0.55) : Color.white.opacity(0.07)))
        .animation(.easeOut(duration: 0.2), value: on)
    }

    /// A ready-made Mochi: in its outfit, its name, what it does, « Hire » (or hired).
    private func presetCard(_ p: BrainMochiPreset) -> some View {
        HStack(alignment: .center, spacing: 10) {
            HubLiveMochi(color: p.color, size: 30, state: .idle, outfit: Outfit(rawValue: p.outfit) ?? .none, wearsOutfit: true)
                .frame(width: 40, height: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: p.name).font(.system(size: 12.5, weight: .bold)).lineLimit(1)
                Text(verbatim: p.pitch)
                    .font(.system(size: 10.5))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            if p.added != nil {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 15))
                    .foregroundColor(Color(hex: p.color))
            } else if store.hiring == p.id {
                ProgressView().controlSize(.small)
            } else {
                Button { store.hire(p) } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "plus").font(.system(size: 9, weight: .bold))
                        Text(String(localized: "hub.mochis.preset-add"))
                    }
                }
                .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: p.color)))
                .disabled(store.hiring != nil)
            }
        }
        .padding(.horizontal, 10)
        .frame(width: 262, height: 66)
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
            .strokeBorder(p.added != nil ? Color(hex: p.color).opacity(0.5) : Color.white.opacity(0.07)))
    }

    /// A pill on screen 5: its colour, its name; chosen, it lights up (four at most).
    private func pillChip(_ id: String) -> some View {
        let def = PillCatalog.definition(for: id)
        let color = def?.color ?? "#F5F6F8"
        let on = store.chosenPills.contains(id)
        let full = store.chosenPills.count >= 4 && !on
        return Button { store.togglePill(id) } label: {
            HStack(spacing: 7) {
                Circle().fill(Color(hex: color)).frame(width: 9, height: 9)
                Text(verbatim: def?.name ?? id)
                    .font(.system(size: 12, weight: on ? .semibold : .regular))
                    .foregroundColor(on ? HubTheme.text : Color(hex: "#C7CAD0"))
                    .lineLimit(1)
                Spacer(minLength: 0)
                if on {
                    Image(systemName: "checkmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(Color(hex: color))
                }
            }
            .padding(.horizontal, 10)
            .frame(width: 128, height: 28)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(on ? Color(hex: color).opacity(0.14) : HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(on ? Color(hex: color).opacity(0.6) : Color.white.opacity(0.07)))
            .opacity(full ? 0.45 : 1)
            .contentShape(Rectangle())
            .animation(.easeOut(duration: 0.16), value: on)
        }
        .buttonStyle(.plain)
    }

    /// A feature's own screen: what it needs, and a try when there is one.
    @ViewBuilder
    private func featureScreen(_ f: OnboardingFeature) -> some View {
        let _ = store.permissionTick
        HStack(alignment: .center, spacing: 24) {
            OnboardingMockup(feature: f)
                .id(f.id)
            VStack(alignment: .leading, spacing: 12) {
            ForEach(Self.bullets(f.id), id: \.1) { symbol, key in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: symbol)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(Color(hex: f.color))
                        .frame(width: 18)
                    Text(String(localized: String.LocalizationValue(key)))
                        .font(.system(size: 13))
                        .foregroundColor(HubTheme.body)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            switch f.id {
            case "flow":
                permissionRow(String(localized: "onboarding.f.accessibility"), granted: OnboardingPermissions.accessibility)
                // the key to hold (fn may not work on every keyboard): chosen right here
                VStack(spacing: 0) {
                    HStack(spacing: 12) {
                        Image(systemName: "keyboard")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(HubTheme.secondary)
                        Text(String(localized: "hub.settings.hold"))
                            .font(.system(size: 13, weight: .medium))
                        Spacer(minLength: 16)
                        FlowKeyPicker(editing: $editingKey)
                    }
                    .frame(height: 50)
                    if editingKey {
                        FlowShortcutEditor(active: editingKey) { _ in
                            withAnimation(FlowMotion.fold) { editingKey = false }
                            flowFocused = true
                        }
                        .padding(.bottom, 12)
                    }
                }
                .padding(.horizontal, 16)
                .frame(width: 340)
                .onboardingField(cornerRadius: 12)
                TextField(String(format: String(localized: "onboarding.f.flow.try %@"), FlowDictation.shared.key.label),
                          text: $flowTry)
                    .textFieldStyle(.plain)
                    .font(.system(size: 15, weight: .medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 14)
                    .frame(width: 340, height: 44)
                    .onboardingField(cornerRadius: 12, focused: flowFocused)
                    .focused($flowFocused)
                    .onChange(of: flowTry) { _, text in store.flowTyped(text) }
            case "notetaker":
                permissionRow(String(localized: "onboarding.f.mic"), granted: OnboardingPermissions.microphone)
            case "voice":
                permissionRow(String(localized: "onboarding.f.speech"), granted: OnboardingPermissions.speech)
            case "desktop":
                Button { store.tryDesktop() } label: {
                    Label(String(localized: "onboarding.f.desktop.try"), systemImage: "arrow.up.forward.app")
                        .frame(minWidth: 200)
                }
                .buttonStyle(HubButtonStyle())
            default:
                EmptyView()
            }
            }
            .frame(width: 340, alignment: .leading)
        }
        .onAppear {
            flowTry = ""
            store.recheckPermissions()
            // the cursor already in the field: hold the key, speak, and it lands here
            if f.id == "flow" {
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(1000))
                    flowFocused = true
                }
            }
        }
        // back from System Settings: read the permissions again
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            store.recheckPermissions()
        }
    }

    /// What a feature page says beside its mockup (SF Symbol, catalog key).
    private static func bullets(_ id: String) -> [(String, String)] {
        switch id {
        case "notetaker": return [("person.slash", "onboarding.f.notetaker.b1"), ("trash", "onboarding.f.notetaker.b2")]
        case "memory":    return [("magnifyingglass", "onboarding.f.memory.b1"), ("sparkles", "onboarding.f.memory.b2")]
        case "mochis":    return [("calendar.badge.clock", "onboarding.f.mochis.b1"), ("bell", "onboarding.f.mochis.b2")]
        case "iphone":    return [("lock.iphone", "onboarding.f.iphone.b1"), ("hand.tap", "onboarding.f.iphone.b2"),
                                  ("link", "onboarding.f.iphone.b3")]
        case "desktop":   return [("hand.draw", "onboarding.f.desktop.b1"), ("cursorarrow.click.2", "onboarding.f.desktop.b2"),
                                  ("tshirt", "onboarding.f.desktop.b3")]
        default:          return []
        }
    }

    /// A permission a feature needs: given, or a button to give it.
    private func permissionRow(_ title: String, granted: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: granted ? "checkmark.circle.fill" : "lock.circle")
                .font(.system(size: 15, weight: .semibold))
                .foregroundColor(granted ? HubTheme.green : HubTheme.secondary)
            Text(title)
                .font(.system(size: 13, weight: .medium))
            Spacer(minLength: 16)
            if granted {
                Text(String(localized: "onboarding.f.granted"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.green)
            } else {
                Button(String(localized: "onboarding.f.allow")) { store.allowFeature() }
                    .buttonStyle(HubButtonStyle(primary: true))
            }
        }
        .padding(.horizontal, 16)
        .frame(width: 340, height: 50)
        .onboardingField(cornerRadius: 12)
    }

    /// The editors' names under their Mochis: a click picks the one you dress.
    private var editorNames: some View {
        ZStack {
            ForEach(Array(OnboardingStore.editorIds.enumerated()), id: \.offset) { i, id in
                let on = store.selectedEditor == i
                Button { store.selectEditor(i) } label: {
                    Text(verbatim: PillCatalog.definition(for: id)?.name ?? id)
                        .font(.system(size: 12.5, weight: on ? .semibold : .regular))
                        .foregroundColor(on ? HubTheme.text : HubTheme.secondary)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .position(x: store.stage.slotX(i, of: OnboardingStore.editorIds.count, gap: OnboardingStage.editorsGap),
                          y: store.stage.floor + 18)
            }
        }
        .frame(width: OnboardingStore.width, height: OnboardingStore.height)
        .transition(.opacity)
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
            if store.canGoBack {
                Button { store.back() } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                        Text("Back")
                    }
                }
                .buttonStyle(.plain)
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(HubTheme.secondary)
                .padding(.trailing, 14)
            }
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

    /// The step's buttons, in one place at the foot of the window, clear of the sentence and of
    /// what is above them (the name's button stays under its field).
    @ViewBuilder
    private var actions: some View {
        switch store.step {
        case .wake:
            EmptyView()
        case .editors:
            primary(String(localized: "onboarding.next")) { store.confirmEditors() }
        case .agents:
            primary(String(localized: "onboarding.next")) { store.confirmAgents() }
        case .hooks:
            if store.hookPhase == .choose {
                HStack(spacing: 12) {
                    Button { store.plugLater() } label: {
                        Text(String(localized: "onboarding.hooks.later")).frame(minWidth: 110)
                    }
                    .buttonStyle(HubButtonStyle())
                    primary(String(localized: "onboarding.hooks.plug")) { store.plugIn() }
                }
            } else {
                Button { store.leaveHooks() } label: {
                    Text(String(localized: "onboarding.next")).frame(minWidth: 140)
                }
                .buttonStyle(HubButtonStyle(primary: store.hookPhase == .done))
                .keyboardShortcut(.defaultAction)
            }
        case .pills:
            primary(String(localized: "onboarding.next")) { store.confirmPills() }
        case .services:
            primary(String(localized: "onboarding.next")) { store.leaveServices() }
        case .mochis:
            primary(String(localized: "onboarding.next")) { store.leaveMochis() }
        case .cloud:
            // one button, saying what the card picked means: no wrong answer
            let cloud = store.cloudChoice != "free"
            primary(String(localized: cloud ? "onboarding.cloud.setup" : "onboarding.cloud.free")) {
                store.chooseCloud(cloud)
            }
        case .feature:
            primary(String(localized: "onboarding.next")) { store.nextFeature() }
        case .troupe:
            primary(String(localized: "onboarding.open")) { store.finish() }
        }
    }

    private func primary(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).frame(minWidth: 140)
        }
        .buttonStyle(HubButtonStyle(primary: true))
        .keyboardShortcut(.defaultAction)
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
                    .frame(width: 300, height: 50)
                    .onboardingField(cornerRadius: 12, focused: nameFocused)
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
        case .editors:
            HStack(spacing: 12) {
                // the selected Mochi's colour (the pills' palette: readable on the island's black)
                HStack(spacing: 9) {
                    ForEach(PillColors.palette, id: \.self) { hex in
                        let on = PillColors.normalized(store.editorColors[store.selectedEditor]) == hex
                        Button { store.pickEditorColor(hex) } label: {
                            Circle().fill(Color(hex: hex)).frame(width: 22, height: 22)
                                .overlay(Circle().strokeBorder(Color.white, lineWidth: 2).padding(-4).opacity(on ? 1 : 0))
                                .frame(width: 28, height: 28)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(hex))
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .onboardingField(cornerRadius: 22)
                // and its outfit
                HStack(spacing: 10) {
                    Text(String(localized: "hub.mochis.look-outfit"))
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(HubTheme.secondary)
                    Picker("", selection: Binding(
                        get: { store.editorOutfits[store.selectedEditor] },
                        set: { store.pickEditorOutfit($0) }
                    )) {
                        ForEach(PillOutfits.choices, id: \.rawValue) { o in
                            Text(o.displayName).tag(o)
                        }
                    }
                    .labelsHidden()
                    .fixedSize()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 6)
                .onboardingField(cornerRadius: 12)
            }
        case .agents:
            VStack(spacing: 14) {
                Text(String(localized: "onboarding.agents.tap"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .opacity(store.revealed > 0 ? 1 : 0)
            }
        case .hooks:
            VStack(spacing: 12) {
                switch store.hookPhase {
                case .choose:
                    // in plain words: who, and what it means
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(store.agentsToPlug) { agent in
                            HStack(spacing: 10) {
                                Circle().fill(Color(hex: agent.color)).frame(width: 8, height: 8)
                                Text(verbatim: agent.name)
                                    .font(.system(size: 13, weight: .semibold))
                                Spacer(minLength: 16)
                                Text(agent.found ? String(localized: "onboarding.hooks.now")
                                                 : String(localized: "onboarding.hooks.when-installed"))
                                    .font(.system(size: 12))
                                    .foregroundColor(HubTheme.secondary)
                            }
                        }
                        HubDivider()
                        Text(String(localized: "onboarding.hooks.explain"))
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .frame(width: 500)
                    .onboardingField(cornerRadius: 12)
                    // the code itself, for the curious
                    Button(String(localized: "onboarding.hooks.code")) {
                        previewText = store.hookPreview()
                        showingPreview = true
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.muted)
                case .trying, .done:
                    if let error = store.hookError {
                        Text(verbatim: error)
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.accent)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 520)
                    }
                }
            }
        case .pills:
            // every pill you can put on the right of the notch; four at most
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(128), spacing: 7), count: 6), spacing: 7) {
                ForEach(OnboardingStore.pillOrder, id: \.self) { id in
                    pillChip(id)
                }
            }
        case .services:
            VStack(spacing: 12) {
                LazyVGrid(columns: [GridItem(.fixed(370), spacing: 12), GridItem(.fixed(370))], spacing: 12) {
                    ForEach(store.servicesToConnect, id: \.pill) { s in
                        serviceCard(s)
                    }
                }
                HStack(spacing: 6) {
                    Image(systemName: "lock.fill").font(.system(size: 10))
                    Text(String(localized: "onboarding.services.keychain")).font(.system(size: 11.5))
                }
                .foregroundColor(HubTheme.secondary)
            }
        case .mochis:
            VStack(spacing: 12) {
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(262), spacing: 10), count: 3), spacing: 10) {
                    ForEach(store.presets) { p in presetCard(p) }
                }
                HStack(spacing: 6) {
                    Image(systemName: "power").font(.system(size: 10, weight: .semibold))
                    Text(String(localized: "onboarding.mochis.off")).font(.system(size: 11.5))
                }
                .foregroundColor(HubTheme.secondary)
            }
        case .cloud:
            VStack(spacing: 10) {
                if store.cloudPlans.isEmpty {
                    Text(String(localized: "onboarding.cloud.detail"))
                        .font(.system(size: 13))
                        .foregroundColor(HubTheme.body)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 520)
                } else {
                    // the offers side by side, Free first and picked; a click picks another
                    PlanComparison(plans: store.cloudPlans, current: store.cloudPlan,
                                   selected: $store.cloudChoice, reveal: store.planReveal)
                        .frame(width: 816)
                    HStack(spacing: 18) {
                        PlanCreditsNote()
                        Text(String(localized: "onboarding.cloud.detail"))
                            .font(.system(size: 11.5))
                            .foregroundColor(HubTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(width: 816, alignment: .leading)
                }
            }
        case .feature:
            if let f = store.currentFeature {
                featureScreen(f)
            }
        case .troupe:
            VStack(spacing: 14) {
                Text(store.replay ? String(localized: "onboarding.troupe.detail-replay") : String(localized: "onboarding.troupe.detail"))
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 460)
            }
        }
    }
}

/// Where you type or pick something in the onboarding: Coucou's own dark card (the Hub's
/// fields), with the orange edge of the search field while it has the focus.
private struct OnboardingField: ViewModifier {
    let cornerRadius: CGFloat
    let focused: Bool

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background(shape.fill(HubTheme.card))
            .overlay(shape.strokeBorder(focused ? HubTheme.accent.opacity(0.6) : Color.white.opacity(0.07)))
            .animation(.easeOut(duration: 0.18), value: focused)
    }
}

extension View {
    fileprivate func onboardingField(cornerRadius: CGFloat = 12, focused: Bool = false) -> some View {
        modifier(OnboardingField(cornerRadius: cornerRadius, focused: focused))
    }
}

/// Mochi's sentence, typed in letter by letter.
private struct OnboardingLine: View {
    let text: String
    var size: CGFloat = 22
    @State private var shown = 0

    var body: some View {
        Text(verbatim: String(text.prefix(shown)))
            .font(.system(size: size, weight: .semibold))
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
