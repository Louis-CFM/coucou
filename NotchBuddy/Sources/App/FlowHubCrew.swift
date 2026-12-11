#if !APPSTORE
import AppKit
import SwiftUI

// MARK: - The knock

/// Seven clicks in a row on Mochi and "Coucou" at the top of the sidebar. Counted from the window's
/// own clicks, whoever answers them: Mochi answers his clicks, and the top of the window belongs to
/// the title bar (where a double click would zoom the window, so those clicks stop here).
@MainActor
final class HubSecretKnock {
    /// Mochi and the name, in the window (top left origin).
    var frame: CGRect = .zero
    private var onOpen: (@MainActor () -> Void)?
    private var taps: [TimeInterval] = []
    private var monitor: Any?

    func start(_ open: @escaping @MainActor () -> Void) {
        onOpen = open
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            guard let self else { return event }
            let swallow = MainActor.assumeIsolated { self.count(event) }
            return swallow ? nil : event
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    /// Whether the click is kept from the window (the knock, in the title bar).
    private func count(_ event: NSEvent) -> Bool {
        guard let view = event.window?.contentView, view is NSHostingView<FlowHubView>, frame.width > 0 else { return false }
        let p = view.convert(event.locationInWindow, from: nil)
        let point = CGPoint(x: p.x, y: view.isFlipped ? p.y : view.bounds.height - p.y)
        guard frame.insetBy(dx: -8, dy: -8).contains(point) else {
            taps = []
            return false
        }
        let now = event.timestamp
        taps = taps.filter { now - $0 < 4 } + [now]
        if taps.count >= 7 {
            taps = []
            onOpen?()
        }
        return point.y < 30
    }
}

// MARK: - The crew

/// The page behind the knock: the whole window, everyone who built Coucou (read from GitHub when it
/// opens, nothing before), and a Mochi for each of them, jumping from name to name.
struct HubCrewPage: View {
    struct Member: Decodable, Identifiable {
        let login: String
        let avatar_url: String
        let html_url: String
        let contributions: Int
        let type: String
        var id: String { login }
    }

    static let owner = "Louis-CFM"
    /// The one who crashed the party with every commit's co-author line.
    static let claude = "claude"
    static let pink = Color(hex: "#F472B6")

    var close: () -> Void

    @State private var crew: [Member]?
    @State private var failed = false
    @State private var platforms: [String: CGRect] = [:]
    @State private var party = HubCrewParty()
    @State private var shown = false
    @Environment(\.hubVisible) private var visible

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topTrailing) {
                Color.black
                RadialGradient(colors: [Self.pink.opacity(0.22), .clear], center: .top, startRadius: 0, endRadius: 620)
                RadialGradient(colors: [HubTheme.accent.opacity(0.12), .clear], center: .bottomLeading, startRadius: 0, endRadius: 520)

                ScrollView {
                    page(width: geo.size.width)
                        .frame(maxWidth: .infinity)
                        .coordinateSpace(.named("crew"))
                        .onPreferenceChange(HubCrewPlatforms.self) { platforms = $0 }
                        // where the Mochis live: over everything, letting the clicks through
                        .overlay {
                            TimelineView(.animation(minimumInterval: MochiFrameClock.interval(fps: 60), paused: !visible)) { timeline in
                                Canvas { context, size in
                                    _ = timeline.date
                                    party.step(size: size, platforms: platforms)
                                    party.draw(&context)
                                }
                            }
                            .allowsHitTesting(false)
                        }
                        // a click sends the Mochis around it flying
                        .simultaneousGesture(SpatialTapGesture(coordinateSpace: .named("crew")).onEnded { party.poke($0.location) })
                }
                .scrollIndicators(.never)
                // the part of the page on screen: some Mochis come along when it scrolls
                .onScrollGeometryChange(for: CGRect.self) { $0.visibleRect } action: { _, rect in party.view = rect }

                Button(action: close) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .frame(width: 32, height: 32)
                        .background(Circle().fill(Color.white.opacity(0.1)))
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .help(String(localized: "hub.crew.close"))
                .padding(.top, 16)
                .padding(.trailing, 18)
            }
        }
        .ignoresSafeArea()
        .task {
            withAnimation(.spring(response: 0.7, dampingFraction: 0.7).delay(0.15)) { shown = true }
            // a cascade from above onto the crew's names, once GitHub has answered
            party.add(HubCrewParty.extras(14))
            party.add([HubCrewParty.Look(home: "you", color: "#F5F6F8", outfit: .partyHat, size: 34)])
            await load()
            if let crew {
                party.add(crew.map { m in
                    let look = Self.look(m.login)
                    let founder = m.login == Self.owner
                    return HubCrewParty.Look(home: m.login, color: look.color,
                                             outfit: founder ? .crown : look.outfit, size: founder ? 42 : 30)
                })
            } else {
                party.add(HubCrewParty.extras(30))
            }
        }
    }

    // MARK: The page

    private func page(width: CGFloat) -> some View {
        let columns = max(3, Int((width - 80 + 14) / (184 + 14)))
        return VStack(spacing: 28) {
            VStack(spacing: 10) {
                Text(String(localized: "hub.crew.kicker"))
                    .font(.system(size: 12, weight: .bold))
                    .tracking(2.4)
                    .textCase(.uppercase)
                    .foregroundColor(Self.pink)
                Text(String(localized: "hub.crew.title"))
                    .font(.system(size: 58, weight: .heavy))
                    .foregroundColor(HubTheme.text)
            }
            .padding(.top, 70)
            .offset(y: shown ? 0 : 40)
            .opacity(shown ? 1 : 0)

            message
                .offset(y: shown ? 0 : 60)
                .opacity(shown ? 1 : 0)

            if let crew {
                if let founder = crew.first(where: { $0.login == Self.owner }) {
                    card(founder, founder: true)
                        .frame(width: 340)
                        .padding(.top, 34)
                }
                let rest = crew.filter { $0.login != Self.owner }
                let starts = Array(stride(from: 0, to: rest.count + 1, by: columns))
                // room above each row for the Mochis standing on it
                VStack(spacing: 46) {
                    ForEach(starts, id: \.self) { start in
                        HStack(spacing: 14) {
                            ForEach(start..<min(start + columns, rest.count + 1), id: \.self) { i in
                                if i < rest.count {
                                    card(rest[i], founder: false).frame(width: 184)
                                } else {
                                    you.frame(width: 184)
                                }
                            }
                        }
                    }
                }
                .padding(.top, 34)
                Text(String(format: String(localized: "hub.crew.count %lld"), crew.count))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .padding(.top, 10)
            } else if failed {
                Text(String(localized: "hub.crew.error"))
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.secondary)
                    .padding(.top, 30)
                you.frame(width: 184).padding(.top, 30)
            } else {
                ProgressView().padding(.top, 40)
            }

            Button(action: close) {
                Text(String(localized: "hub.crew.close"))
                    .font(.system(size: 13, weight: .semibold))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 9)
                    .background(Capsule().fill(Color.white.opacity(0.1)))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 20)
        }
        .padding(.horizontal, 40)
        // the floor, where the ones that miss land
        .padding(.bottom, 150)
    }

    /// The thank-you: to the crew, then to whoever found the page.
    private var message: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(String(localized: "hub.crew.thanks.crew"))
            Text(String(localized: "hub.crew.thanks.you"))
            Text(verbatim: "— Louis")
                .font(.system(size: 15, weight: .semibold, design: .serif).italic())
                .foregroundColor(Self.pink)
        }
        .font(.system(size: 15.5))
        .foregroundColor(HubTheme.body)
        .lineSpacing(4)
        .fixedSize(horizontal: false, vertical: true)
        .padding(26)
        .frame(maxWidth: 640, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(HubTheme.card.opacity(0.85)))
        .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous)
            .strokeBorder(LinearGradient(colors: [Self.pink.opacity(0.7), HubTheme.accent.opacity(0.5)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 1.2))
    }

    private func card(_ m: Member, founder: Bool) -> some View {
        let look = Self.look(m.login)
        let color = look.color
        return Button {
            if let url = URL(string: m.html_url) { NSWorkspace.shared.open(url) }
        } label: {
            HStack(spacing: 11) {
                AsyncImage(url: URL(string: m.avatar_url + "&s=96")) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Circle().fill(Color(hex: color).opacity(0.25))
                }
                .frame(width: founder ? 52 : 38, height: founder ? 52 : 38)
                .clipShape(Circle())
                .overlay(Circle().strokeBorder(Color(hex: color).opacity(0.8), lineWidth: 2))
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "@" + m.login)
                        .font(.system(size: founder ? 16 : 12.5, weight: .bold))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(founder ? String(localized: "hub.crew.founder")
                         : m.login == Self.claude ? String(localized: "hub.crew.claude")
                         : String(format: String(localized: "hub.crew.commits %lld"), m.contributions))
                        .font(.system(size: 11))
                        .foregroundColor(founder ? Color(hex: color) : HubTheme.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, founder ? 12 : 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(founder ? Color(hex: color).opacity(0.55) : HubTheme.line))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .help(m.html_url)
        .platform(m.login)
    }

    /// The last card: whoever is looking.
    private var you: some View {
        HStack(spacing: 11) {
            Image(systemName: "heart.fill")
                .font(.system(size: 15))
                .foregroundColor(Self.pink)
                .frame(width: 38, height: 38)
                .background(Circle().fill(Self.pink.opacity(0.15)))
                .overlay(Circle().strokeBorder(Self.pink.opacity(0.8), style: StrokeStyle(lineWidth: 2, dash: [4, 3])))
            VStack(alignment: .leading, spacing: 2) {
                Text(String(localized: "hub.crew.you.title"))
                    .font(.system(size: 12.5, weight: .bold))
                    .lineLimit(1)
                Text(String(localized: "hub.crew.you.detail"))
                    .font(.system(size: 11))
                    .foregroundColor(Self.pink)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Self.pink.opacity(0.08)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Self.pink.opacity(0.45)))
        .platform("you")
    }

    /// Each person's Mochi: the same colour and hat every time, from their name.
    static func look(_ login: String) -> (color: String, outfit: Outfit) {
        if login == owner { return ("#FACC15", .crown) }
        if login == claude { return ("#D97757", .headset) }
        let sum = login.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return (HubCrewParty.colors[sum % HubCrewParty.colors.count], HubCrewParty.outfits[(sum / 7) % HubCrewParty.outfits.count])
    }

    /// Everyone with a commit on Coucou, most commits first, no bots. Three pages of 100 at most.
    private func load() async {
        var all: [Member] = []
        for page in 1...3 {
            guard let url = URL(string: "https://api.github.com/repos/Louis-CFM/coucou/contributors?per_page=100&page=\(page)") else { break }
            var request = URLRequest(url: url)
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let list = try? JSONDecoder().decode([Member].self, from: data) else { break }
            all += list
            if list.count < 100 { break }
        }
        let people = all.filter { $0.type == "User" && !$0.login.hasSuffix("[bot]") }
        if people.isEmpty {
            withAnimation { failed = true }
        } else {
            withAnimation(.spring(response: 0.6, dampingFraction: 0.8)) { crew = people }
        }
    }
}

// MARK: - Where the Mochis land

/// The cards' frames in the page, by name: the tops the Mochis jump between.
private struct HubCrewPlatforms: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { $1 }
    }
}

private extension View {
    func platform(_ name: String) -> some View {
        background(GeometryReader { geo in
            Color.clear.preference(key: HubCrewPlatforms.self, value: [name: geo.frame(in: .named("crew"))])
        })
    }
}

// MARK: - The party

/// The crew's Mochis: they fall in from above, land on the cards, walk along them and jump from
/// one name to another (their own often), in one canvas.
@MainActor
final class HubCrewParty {
    static let colors = ["#FF7A1A", "#3B9EFF", "#34D399", "#F472B6", "#A78BFA", "#22D3EE", "#FACC15", "#FB923C", "#F5F6F8"]
    static let outfits: [Outfit] = [.partyHat, .beanie, .roundGlasses, .bow, .headset, .captainHat, .deerstalker, .headlamp,
                                    .hardHat, .aviator, .gardenHat, .monocle, .sunglasses, .knightHelm, .bunnyEars, .scarf]
    /// The most Mochis at once.
    static let most = 90

    struct Look {
        var home: String
        var color: String
        var outfit: Outfit
        var size: CGFloat
    }

    /// Mochis of nobody in particular, for the first bang.
    static func extras(_ count: Int) -> [Look] {
        (0..<count).map { _ in
            Look(home: "", color: colors.randomElement() ?? "#F5F6F8", outfit: outfits.randomElement() ?? .partyHat,
                 size: CGFloat.random(in: 24...32))
        }
    }

    @MainActor final class Jumper {
        let engine: BotEngine
        let size: CGFloat
        let home: String
        var x: CGFloat
        var y: CGFloat
        var vx: CGFloat = 0
        var vy: CGFloat
        /// The card it stands on; nil in the air.
        var on: String?
        /// The card it is falling or jumping to: it goes through the others.
        var target: String?
        var walkTo: CGFloat = 0
        var speed: CGFloat = 60
        var restUntil: Double = 0
        var hop: CGFloat = 0

        init(_ look: Look, x: CGFloat, y: CGFloat) {
            let e = BotEngine()
            e.isMini = true
            e.miniWearsOutfit = true
            e.bodyColor = cgColorFromHex(look.color)
            e.setOutfit(look.outfit, animated: false)
            engine = e
            size = look.size
            home = look.home
            self.x = x
            self.y = y
            vy = CGFloat.random(in: 0...260)
        }
    }

    private struct Dust {
        var x: CGFloat
        var y: CGFloat
        var dir: CGFloat
        var age: CGFloat = 0
    }

    /// The part of the page on screen.
    var view: CGRect = .zero
    private var waiting: [Look] = []
    private var nextDrop: Double = 0
    private var nextCheck: Double = 0
    private var jumpers: [Jumper] = []
    private var dust: [Dust] = []
    private var last = CACurrentMediaTime()
    private let gravity: CGFloat = 2100

    func add(_ looks: [Look]) {
        waiting += looks
    }

    /// A click: the Mochis around it fly up.
    func poke(_ point: CGPoint) {
        for j in jumpers where hypot(j.x - point.x, j.y - point.y) < 150 {
            j.on = nil
            j.vy = -CGFloat.random(in: 620...900)
            j.vx = (j.x - point.x) * CGFloat.random(in: 2...4)
            j.engine.triggerEmote(.love, silent: true)
            if Bool.random() { j.engine.doRoll(duration: 650, turns: 1) }
        }
    }

    func step(size: CGSize, platforms: [String: CGRect]) {
        let now = CACurrentMediaTime()
        let dt = CGFloat(min(1.0 / 30, max(0, now - last)))
        last = now
        let floor = size.height - 30

        // what is on screen (the whole first screen until the scroll says)
        let screen = view.height > 0 ? view : CGRect(x: 0, y: 0, width: size.width, height: min(size.height, 800))
        let names = platforms.filter { $0.key != "floor" }
        let inView = names.filter { $0.value.minY > screen.minY + 40 && $0.value.minY < screen.maxY - 10 }

        if jumpers.count >= Self.most { waiting.removeAll() }
        // the cascade: one by one from above the screen, each onto a name in view
        if !waiting.isEmpty, now >= nextDrop, jumpers.count < Self.most, let card = inView.randomElement() {
            let j = Jumper(waiting.removeFirst(), x: 0, y: 0)
            drop(j, onto: card, above: screen.minY)
            jumpers.append(j)
            nextDrop = now + Double.random(in: 0.03...0.08)
        }

        // a few come along when the page scrolls, so the screen is never empty
        if now >= nextCheck, waiting.isEmpty, !inView.isEmpty {
            nextCheck = now + 0.3
            let wanted = min(26, jumpers.count / 2)
            // (not the ones already on their way down)
            let away = jumpers.filter { ($0.on != nil || $0.target == nil) && ($0.y < screen.minY - 20 || $0.y > screen.maxY + 40) }
            let here = jumpers.count - away.count
            if here < wanted {
                for j in away.shuffled().prefix(min(3, wanted - here)) {
                    if let card = inView.randomElement() { drop(j, onto: card, above: screen.minY) }
                }
            }
        }
        for j in jumpers {
            MochiFrameClock.advance(j.engine)
            if let key = j.on {
                let ground: CGRect
                if key == "floor" {
                    ground = CGRect(x: 0, y: floor, width: size.width, height: 0).insetBy(dx: j.size / 2, dy: 0)
                } else if let r = platforms[key] {
                    ground = r.insetBy(dx: min(j.size * 0.3, r.width / 2), dy: 0)
                } else {
                    j.on = nil   // its card went away: it falls
                    continue
                }
                // the page grew under it (the crew came in): it falls to where its card went
                if ground.minY > j.y + 3 {
                    j.on = nil
                    continue
                }
                j.y = ground.minY
                let left = ground.minX, right = ground.maxX
                if now < j.restUntil {
                    j.hop = max(0, j.hop - dt * 4)
                    continue
                }
                let d = j.walkTo - j.x
                if abs(d) < 2 || (j.x <= left && d < 0) || (j.x >= right && d > 0) {
                    next(j, now: now, platforms: platforms, left: left, right: right)
                } else {
                    j.x += d > 0 ? min(d, j.speed * dt) : max(d, -j.speed * dt)
                    j.hop += dt * 13
                }
            } else {
                let before = j.y
                j.vy += gravity * dt
                j.x += j.vx * dt
                j.y += j.vy * dt
                if j.x < j.size / 2 { j.x = j.size / 2; j.vx = abs(j.vx) * 0.5 }
                if j.x > size.width - j.size / 2 { j.x = size.width - j.size / 2; j.vx = -abs(j.vx) * 0.5 }
                guard j.vy > 0 else { continue }
                // missed its card (it moved): anything will do
                if let t = j.target, let r = platforms[t], j.y > r.minY + 40 { j.target = nil }
                if j.target != nil, platforms[j.target!] == nil { j.target = nil }
                // a card's top, crossed from above: it lands (only on its own target, when it has one)
                let hit = platforms.first { (j.target == nil || j.target == $0.key)
                    && before <= $0.value.minY && j.y >= $0.value.minY
                    && j.x > $0.value.minX + 6 && j.x < $0.value.maxX - 6 }
                if let hit {
                    land(j, on: hit.key, top: hit.value.minY, now: now)
                } else if j.y >= floor {
                    land(j, on: "floor", top: floor, now: now)
                }
            }
        }

        for i in dust.indices { dust[i].age += dt * 2.2 }
        dust.removeAll { $0.age >= 1 }
    }

    private func land(_ j: Jumper, on key: String, top: CGFloat, now: Double) {
        let hard = j.vy > 700
        j.y = top
        j.vy = 0
        j.vx = 0
        j.on = key
        j.target = nil
        j.walkTo = j.x
        j.hop = 0
        j.restUntil = now + Double.random(in: 0.15...1.2)
        j.engine.squash()
        if hard {
            for dir: CGFloat in [-1, -0.4, 0.4, 1] { dust.append(Dust(x: j.x, y: top, dir: dir)) }
        }
        // home: its own name
        if key == j.home {
            j.engine.triggerEmote(.proud, silent: true)
        } else if Int.random(in: 0..<4) == 0 {
            j.engine.triggerEmote([BotEmote.happy, .wink, .love, .surprised].randomElement() ?? .happy, silent: true)
        }
    }

    /// What it does next, once where it was going.
    private func next(_ j: Jumper, now: Double, platforms: [String: CGRect], left: CGFloat, right: CGFloat) {
        let roll = Int.random(in: 0..<20)
        if roll < 11 {
            // to another name: its own one time in three, else one not too far
            let others = platforms.filter { $0.key != j.on }
            let near = others.filter { abs($0.value.minY - j.y) < 420 && abs($0.value.midX - j.x) < 640 }
            let home = Int.random(in: 0..<3) == 0 ? others[j.home] : nil
            if let r = home ?? near.randomElement()?.value ?? others.randomElement()?.value {
                let inset = min(j.size * 0.4, r.width / 2 - 1)
                jump(j, to: CGPoint(x: CGFloat.random(in: (r.minX + inset)...(r.maxX - inset)), y: r.minY))
                j.target = platforms.first { $0.value == r }?.key
                return
            }
        }
        if roll < 16 {
            j.walkTo = CGFloat.random(in: left...max(left + 1, right))
            j.speed = CGFloat.random(in: 45...95)
        } else if roll < 18 {
            // a hop on the spot
            j.on = nil
            j.vy = -CGFloat.random(in: 380...560)
            j.engine.squash()
        } else {
            j.restUntil = now + Double.random(in: 0.8...2.5)
            j.engine.triggerEmote([BotEmote.happy, .wink, .yawn, .love].randomElement() ?? .happy, silent: true)
        }
    }

    /// From just above the screen, down onto a card.
    private func drop(_ j: Jumper, onto card: (key: String, value: CGRect), above top: CGFloat) {
        let r = card.value
        let inset = min(j.size * 0.4, r.width / 2 - 1)
        j.on = nil
        j.target = card.key
        j.x = CGFloat.random(in: (r.minX + inset)...(r.maxX - inset))
        j.y = top - CGFloat.random(in: 30...110)
        j.vx = 0
        j.vy = CGFloat.random(in: 80...320)
        if Int.random(in: 0..<5) == 0 { j.engine.doRoll(duration: 600, turns: 1) }
    }

    /// A jump that lands on `point`: over the higher of the two tops, then down.
    private func jump(_ j: Jumper, to point: CGPoint) {
        let apex = min(j.y, point.y) - CGFloat.random(in: 50...150)
        let up = sqrt(2 * gravity * (j.y - apex))
        let time = up / gravity + sqrt(2 * (point.y - apex) / gravity)
        j.on = nil
        j.vy = -up
        j.vx = (point.x - j.x) / max(time, 0.1)
        j.engine.squash()
        // now and then a flip
        if Int.random(in: 0..<4) == 0 { j.engine.doRoll(duration: time * 1000, turns: 1) }
    }

    func draw(_ context: inout GraphicsContext) {
        for d in dust {
            let r = 2.5 + d.age * 4
            let p = CGPoint(x: d.x + d.dir * d.age * 22, y: d.y - d.age * 8)
            context.fill(Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2)),
                         with: .color(.white.opacity(0.35 * Double(1 - d.age))))
        }
        for j in jumpers {
            let w = j.size
            let lift = j.on != nil ? abs(sin(j.hop)) * w * 0.08 : 0
            if j.on != nil {
                let shadow = CGRect(x: j.x - w * 0.24, y: j.y - w * 0.05, width: w * 0.48, height: w * 0.08)
                context.fill(Path(ellipseIn: shadow), with: .color(.black.opacity(0.35)))
            }
            var c = context
            c.translateBy(x: j.x - w / 2, y: j.y - w * 0.92 - lift)
            let box = CGSize(width: w, height: w)
            let engine = j.engine
            // leaning into the jump
            if j.on == nil {
                c.translateBy(x: w / 2, y: w * 0.6)
                c.rotate(by: .radians(Double(max(-0.35, min(0.35, j.vx / 1400)))))
                c.translateBy(x: -w / 2, y: -w * 0.6)
            }
            if engine.outfitPresence > 0.05 && abs(engine.roll) > 0.001 {
                let center = engine.bodyCenter(size: box)
                c.translateBy(x: center.x, y: center.y)
                c.rotate(by: .radians(Double(engine.roll)))
                c.translateBy(x: -center.x, y: -center.y)
            }
            engine.drawOutfitBehind(context: c, size: box)
            engine.draw(context: c, size: box)
            engine.drawOutfitFront(context: c, size: box)
        }
    }
}
#endif
