#if !APPSTORE
import AppKit
import SwiftUI

// The feature pages' mockups (onboarding, screen 6): each one plays the feature on a loop, the way
// it looks in Coucou, in a small Mac screen. The dictation pill and the Notetaker's pill are the
// real ones (FlowPillView), driven by a pretend model.

// MARK: - Pieces

/// A clock that loops: `t` runs from 0 to `period`, again and again, from when the page opened.
struct MockLoop<Content: View>: View {
    let period: Double
    @ViewBuilder let content: (Double) -> Content
    @State private var start = Date()

    var body: some View {
        TimelineView(.animation) { timeline in
            content(max(0, timeline.date.timeIntervalSince(start)).truncatingRemainder(dividingBy: period))
        }
    }
}

/// 0 before `a`, 1 after `b`, eased in between.
func mockRamp(_ t: Double, _ a: Double, _ b: Double) -> Double {
    guard b > a else { return t >= a ? 1 : 0 }
    let x = min(1, max(0, (t - a) / (b - a)))
    return x * x * (3 - 2 * x)
}

/// The first `k` (0…1) of a text, for a text typed in.
func mockTyped(_ text: String, _ k: Double) -> String {
    String(text.prefix(Int((Double(text.count) * min(1, max(0, k))).rounded(.down))))
}

enum MockSize {
    static let screen = CGSize(width: 430, height: 236)
}

/// A small Mac screen: a night wallpaper in the feature's colour, the notch at the top.
struct MockScreen<Content: View>: View {
    var color: String
    var notch = true
    @ViewBuilder var content: () -> Content

    var body: some View {
        ZStack(alignment: .top) {
            LinearGradient(colors: [Color(hex: color).opacity(0.26), Color(hex: "#111217"), Color(hex: "#0A0B0E")],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
            RadialGradient(colors: [Color(hex: color).opacity(0.22), .clear],
                           center: UnitPoint(x: 0.82, y: 0.1), startRadius: 0, endRadius: 230)
            content()
            if notch { MockNotch(width: 96, height: 15) }
        }
        .frame(width: MockSize.screen.width, height: MockSize.screen.height)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
        .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
    }
}

/// The notch, or the island it opens into: black, rounded at the bottom only.
struct MockNotch<Content: View>: View {
    var width: CGFloat
    var height: CGFloat
    var radius: CGFloat = 8
    @ViewBuilder var content: () -> Content

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(Color.black)
                .frame(width: width, height: height + radius)
                .offset(y: -radius / 2)
            content()
                .frame(width: width, height: height)
        }
        .frame(width: width, height: height)
        .clipped()
    }
}

extension MockNotch where Content == EmptyView {
    init(width: CGFloat, height: CGFloat, radius: CGFloat = 8) {
        self.init(width: width, height: height, radius: radius) { EmptyView() }
    }
}

/// A window of an app: the three lights, a title, what is in it.
struct MockWindow<Content: View>: View {
    var title: String
    var width: CGFloat
    var height: CGFloat
    var glow: Double = 0
    var glowColor: String = "#FFFFFF"
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 5) {
                ForEach(["#FF5F57", "#FEBC2E", "#28C840"], id: \.self) { c in
                    Circle().fill(Color(hex: c)).frame(width: 7, height: 7)
                }
                Spacer(minLength: 4)
                Text(verbatim: title)
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Color.clear.frame(width: 31, height: 1)
            }
            .padding(.horizontal, 9)
            .frame(height: 22)
            Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1)
            content()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(width: width, height: height)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color(hex: "#1A1C21")))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous)
            .strokeBorder(Color(hex: glowColor).opacity(0.08 + 0.7 * glow), lineWidth: 1 + 1.5 * glow))
        .shadow(color: Color(hex: glowColor).opacity(0.35 * glow), radius: 14)
        .shadow(color: .black.opacity(0.4), radius: 10, y: 5)
    }
}

/// A blinking caret after a text being typed.
struct MockCaret: View {
    var t: Double
    var body: some View {
        Rectangle().fill(Color.white.opacity(0.85)).frame(width: 1.4, height: 12)
            .opacity(t.truncatingRemainder(dividingBy: 1) < 0.55 ? 1 : 0)
    }
}

/// A grey line standing for text (a page, a document).
private struct MockTextBar: View {
    var width: CGFloat
    var body: some View {
        Capsule().fill(Color.white.opacity(0.10)).frame(width: width, height: 5)
    }
}

/// The real dictation pill (FlowPillView), on a pretend model and pretend microphone levels.
@MainActor
final class MockFlowPill: ObservableObject {
    let model = FlowPillModel()
    let bands = FlowAudioBands()
    let smoother = FlowLevelSmoother()

    init() {
        model.edge = .bottom
        model.keyLabel = FlowDictation.shared.key.label
    }

    var view: some View {
        FlowPillView(model: model, bands: bands, smoother: smoother)
            .scaleEffect(0.8, anchor: .bottom)
            .frame(width: MockSize.screen.width, height: MockSize.screen.height, alignment: .bottom)
            .allowsHitTesting(false)
    }
}

// MARK: - The mockup of a feature

struct OnboardingMockup: View {
    let feature: OnboardingFeature

    var body: some View {
        switch feature.id {
        case "flow":      FlowMock(color: feature.color)
        case "notetaker": NotetakerMock(color: feature.color)
        case "voice":     VoiceMock(color: feature.color)
        case "memory":    MemoryMock(color: feature.color)
        case "mochis":    MochisMock(color: feature.color)
        case "iphone":    PhoneMock(color: feature.color)
        case "desktop":   DesktopMock(color: feature.color)
        default:          MockScreen(color: feature.color) { EmptyView() }
        }
    }
}

// MARK: - Flow: hold the key, talk, the words are typed

private struct FlowMock: View {
    let color: String
    @StateObject private var pill = MockFlowPill()

    private enum Phase { case idle, listening, thinking }

    var body: some View {
        MockLoop(period: 8.4) { t in
            let phase: Phase = t >= 1.0 && t < 3.5 ? .listening : (t >= 3.5 && t < 4.0 ? .thinking : .idle)
            let reply = String(localized: "onboarding.mock.flow.reply")
            let typed = mockTyped(reply, (t - 4.0) / 1.5)
            let fade = 1 - mockRamp(t, 7.6, 8.2)
            // the voice: nine levels rising and falling, louder in the middle of the words
            let _ = pill.bands.setDemoLevels(phase == .listening ? Self.levels(t) : nil)
            MockScreen(color: color) {
                ZStack(alignment: .top) {
                    MockWindow(title: "Sarah", width: 300, height: 132) {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .bottom, spacing: 6) {
                                Circle().fill(Color(hex: "#2DD4BF")).frame(width: 16, height: 16)
                                    .overlay(Text(verbatim: "S").font(.system(size: 8.5, weight: .bold)).foregroundColor(.black))
                                Text("onboarding.mock.flow.in")
                                    .font(.system(size: 11))
                                    .padding(.horizontal, 9).padding(.vertical, 6)
                                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.09)))
                            }
                            Spacer(minLength: 0)
                            HStack(spacing: 1) {
                                Text(verbatim: typed)
                                    .font(.system(size: 11))
                                    .opacity(fade)
                                    .lineLimit(1)
                                MockCaret(t: t)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 9)
                            .frame(height: 26)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.06)))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(Color(hex: color).opacity(0.55)))
                        }
                        .padding(10)
                    }
                    .padding(.top, 30)
                    // the key, held down while you talk
                    MockKeyCap(label: FlowDictation.shared.key.label, pressed: phase == .listening, color: color)
                        .position(x: 52, y: 200)
                    pill.view
                }
            }
            .onChange(of: phase) { _, p in
                switch p {
                case .idle:      pill.model.phase = .idle
                case .listening: pill.model.phase = .listening
                case .thinking:  pill.model.phase = .thinking
                }
            }
        }
    }

    private static func levels(_ t: Double) -> [Float] {
        let words = 0.55 + 0.45 * sin(t * 4.1) * sin(t * 1.7 + 0.6)
        return (0..<FlowBands.count).map { i in
            let x = Double(i)
            let shape = exp(-pow((x - 3.5) / 3.2, 2))
            return Float(max(0.05, min(1, words * shape * (0.7 + 0.3 * abs(sin(t * 9 + x * 1.3))))))
        }
    }
}

/// A key of the keyboard, pressed or not.
private struct MockKeyCap: View {
    var label: String
    var pressed: Bool
    var color: String

    var body: some View {
        Text(verbatim: label)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(pressed ? .black : HubTheme.text)
            .padding(.horizontal, 10)
            .frame(minWidth: 34, minHeight: 28)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(pressed ? Color(hex: color) : Color.white.opacity(0.10)))
            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous)
                .strokeBorder(Color.white.opacity(pressed ? 0 : 0.18)))
            .shadow(color: Color(hex: color).opacity(pressed ? 0.6 : 0), radius: 10)
            .offset(y: pressed ? 1.5 : 0)
            .scaleEffect(pressed ? 0.95 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.7), value: pressed)
    }
}

// MARK: - Notetaker: a call recorded, then its notes

private struct NotetakerMock: View {
    let color: String
    @StateObject private var pill = MockFlowPill()

    var body: some View {
        MockLoop(period: 10) { t in
            let recording = t < 5.4
            let card = mockRamp(t, 5.7, 6.3) * (1 - mockRamp(t, 9.3, 9.8))
            let lines: [(String, String, String)] = [
                ("Sarah", "#2DD4BF", String(localized: "onboarding.mock.note.l1")),
                ("Tom", "#A78BFA", String(localized: "onboarding.mock.note.l2")),
                ("Sarah", "#2DD4BF", String(localized: "onboarding.mock.note.l3")),
            ]
            let shown = t < 1.0 ? 0 : (t < 2.6 ? 1 : (t < 4.0 ? 2 : 3))
            let speaking = shown == 2 ? 1 : 0
            MockScreen(color: color) {
                ZStack(alignment: .top) {
                    MockWindow(title: String(localized: "onboarding.mock.note.title"), width: 330, height: 150) {
                        HStack(alignment: .top, spacing: 10) {
                            VStack(spacing: 6) {
                                MockCallTile(initial: "S", name: "Sarah", color: "#2DD4BF", speaking: recording && speaking == 0, t: t)
                                MockCallTile(initial: "T", name: "Tom", color: "#A78BFA", speaking: recording && speaking == 1, t: t)
                            }
                            .frame(width: 92)
                            // the live transcript, line by line
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(0..<shown, id: \.self) { i in
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(verbatim: lines[i].0)
                                            .font(.system(size: 9, weight: .semibold))
                                            .foregroundColor(Color(hex: lines[i].1))
                                        Text(verbatim: lines[i].2)
                                            .font(.system(size: 10))
                                            .foregroundColor(HubTheme.body)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                                }
                                Spacer(minLength: 0)
                            }
                            .animation(.easeOut(duration: 0.3), value: shown)
                        }
                        .padding(9)
                    }
                    .padding(.top, 26)
                    .opacity(1 - 0.5 * card)
                    // the notes, once the call is over
                    MockNoteCard(color: color)
                        .opacity(card)
                        .offset(x: CGFloat(30 * (1 - card)), y: 34)
                    pill.view
                }
            }
            .onAppear { pill.model.noteStartedAt = Date().addingTimeInterval(-12 * 60) }
            .onChange(of: recording) { _, on in
                pill.model.noteStartedAt = on ? Date().addingTimeInterval(-12 * 60) : nil
            }
        }
    }
}

private struct MockCallTile: View {
    var initial: String
    var name: String
    var color: String
    var speaking: Bool
    var t: Double

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.05))
            Circle().fill(Color(hex: color)).frame(width: 26, height: 26)
                .overlay(Text(verbatim: initial).font(.system(size: 12, weight: .bold)).foregroundColor(.black))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Text(verbatim: name).font(.system(size: 8.5, weight: .medium)).foregroundColor(HubTheme.secondary).padding(5)
        }
        .frame(height: 51)
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(Color(hex: "#34D399").opacity(speaking ? 0.5 + 0.4 * sin(t * 8) : 0), lineWidth: 1.5))
    }
}

private struct MockNoteCard: View {
    var color: String

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                Image(systemName: "doc.text.fill").font(.system(size: 11)).foregroundColor(Color(hex: color))
                Text("onboarding.mock.note.title").font(.system(size: 12, weight: .semibold))
                Spacer(minLength: 6)
                Text(verbatim: "12 min").font(.system(size: 9.5)).foregroundColor(HubTheme.secondary)
            }
            Text("notes.summary").font(.system(size: 9.5, weight: .semibold)).foregroundColor(HubTheme.secondary)
            VStack(alignment: .leading, spacing: 4) {
                bullet("onboarding.mock.note.s1")
                bullet("onboarding.mock.note.s2")
            }
            Text("notes.todos").font(.system(size: 9.5, weight: .semibold)).foregroundColor(HubTheme.secondary)
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 3).strokeBorder(Color(hex: color), lineWidth: 1.2).frame(width: 10, height: 10)
                Text("onboarding.mock.note.t1").font(.system(size: 10.5))
            }
        }
        .padding(12)
        .frame(width: 250, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
        .shadow(color: .black.opacity(0.45), radius: 14, y: 6)
    }

    private func bullet(_ key: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Circle().fill(Color.white.opacity(0.5)).frame(width: 3.5, height: 3.5)
            Text(key).font(.system(size: 10.5)).fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - OK Coucou: ask out loud, Mochi answers in the notch

private struct VoiceMock: View {
    let color: String

    private var asks: [(ask: String, reply: String, symbol: String, tint: String)] {
        [
            (String(localized: "onboarding.mock.voice.ask1"), String(localized: "onboarding.mock.voice.reply1"), "timer", "#FB923C"),
            (String(localized: "onboarding.mock.voice.ask2"), String(localized: "onboarding.mock.voice.reply2"), "cloud.sun.fill", "#FACC15"),
            (String(localized: "onboarding.mock.voice.ask3"), String(localized: "onboarding.mock.voice.reply3"), "checkmark.circle.fill", "#34D399"),
        ]
    }

    var body: some View {
        MockLoop(period: 10.5) { t in
            let i = min(2, Int(t / 3.5))
            let u = t - Double(i) * 3.5
            let open = mockRamp(u, 0.1, 0.45) * (1 - mockRamp(u, 3.0, 3.35))
            let item = asks[i]
            let listening = u > 0.4 && u < 1.5
            MockScreen(color: color, notch: false) {
                ZStack(alignment: .top) {
                    // a desktop with a window behind, to feel the scale
                    MockWindow(title: "", width: 260, height: 120) {
                        VStack(alignment: .leading, spacing: 8) {
                            MockTextBar(width: 180); MockTextBar(width: 210); MockTextBar(width: 150); MockTextBar(width: 190)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    }
                    .opacity(0.55)
                    .padding(.top, 96)
                    MockNotch(width: CGFloat(96 + 214 * open), height: CGFloat(15 + 52 * open), radius: CGFloat(8 + 10 * open)) {
                        HStack(spacing: 10) {
                            HubLiveMochi(color: "#F5F6F8", size: 24)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: "« " + mockTyped(item.ask, (u - 0.45) / 0.9) + " »")
                                    .font(.system(size: 10))
                                    .foregroundColor(HubTheme.secondary)
                                    .lineLimit(1)
                                Text(verbatim: item.reply)
                                    .font(.system(size: 11.5, weight: .semibold))
                                    .lineLimit(1)
                                    .opacity(mockRamp(u, 1.6, 1.9))
                            }
                            Spacer(minLength: 0)
                            Image(systemName: item.symbol)
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundColor(Color(hex: item.tint))
                                .opacity(mockRamp(u, 1.7, 2.0))
                        }
                        .padding(.horizontal, 14)
                        .opacity(mockRamp(open, 0.6, 1))
                    }
                    // your voice, while Mochi listens
                    HStack(spacing: 3) {
                        ForEach(0..<7, id: \.self) { k in
                            Capsule().fill(Color(hex: color))
                                .frame(width: 3, height: CGFloat(4 + (listening ? 14 * abs(sin(t * 9 + Double(k) * 0.8)) : 0)))
                        }
                    }
                    .frame(height: 20)
                    .opacity(listening ? 1 : 0)
                    .animation(.easeOut(duration: 0.2), value: listening)
                    .padding(.top, 74)
                }
            }
        }
    }
}

// MARK: - Memory: the galaxy of everything you did with your agents

/// A small galaxy drawn like Memory › Graph: projects as clusters of stars around the black hole
/// (the real shader), turning slowly; then one memory is picked and its links light up.
private struct MemoryMock: View {
    let color: String
    @State private var start = Date()
    private static let scene = MockGalaxy.make()

    var body: some View {
        TimelineView(.animation) { timeline in
            let now = max(0, timeline.date.timeIntervalSince(start))
            let loop = now.truncatingRemainder(dividingBy: 11)
            let focus = mockRamp(loop, 4.2, 4.9) * (1 - mockRamp(loop, 9.8, 10.5))
            ZStack(alignment: .topLeading) {
                Canvas { ctx, size in
                    Self.scene.draw(&ctx, size: size, time: now, focus: focus)
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text("hub.section.memory").font(.system(size: 11, weight: .semibold))
                    Text(verbatim: String(format: String(localized: "hub.memory.galaxy.memories"), Self.scene.total))
                        .font(.system(size: 9)).foregroundColor(HubTheme.secondary)
                }
                .padding(12)
                // the memory picked, on the right, like the Memories panel
                VStack(alignment: .leading, spacing: 6) {
                    Text("onboarding.mock.memory.node").font(.system(size: 12, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(verbatim: Self.ago(days: 3)).font(.system(size: 8.5)).foregroundColor(HubTheme.secondary)
                    VStack(alignment: .leading, spacing: 5) {
                        MockTextBar(width: 116); MockTextBar(width: 124); MockTextBar(width: 98); MockTextBar(width: 110)
                    }
                    .padding(.top, 3)
                }
                .padding(11)
                .frame(width: 146, alignment: .topLeading)
                .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Color(hex: "#141518").opacity(0.94)))
                .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
                .opacity(focus)
                .offset(x: CGFloat(272 + 24 * (1 - focus)), y: 44)
            }
            .frame(width: MockSize.screen.width, height: MockSize.screen.height, alignment: .topLeading)
            .background(Color.black)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
            .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
        }
    }

    private static func ago(days: Double) -> String {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f.localizedString(for: Date().addingTimeInterval(-days * 86_400), relativeTo: Date())
    }
}

/// The stars of the mock galaxy, made once (always the same, from a fixed seed).
private struct MockGalaxy {
    struct Star { var x, y, z: Double; var group: Int; var size: Double; var bright: Double }
    let stars: [Star]
    let links: [(Int, Int)]
    /// Each project: its name, how many memories, the star at its heart.
    let groups: [(name: String, count: Int, hub: Int)]
    /// The memory picked, and the stars it is linked to.
    let picked: Int
    let pickedLinks: [Int]
    var total: Int { groups.reduce(0) { $0 + $1.count } }

    static func make() -> MockGalaxy {
        var seed: UInt64 = 0x9E3779B97F4A7C15
        func rnd() -> Double {
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            return Double(seed >> 11) / Double(1 << 53)
        }
        func gauss() -> Double { (rnd() + rnd() + rnd() - 1.5) / 0.5 }
        var stars: [Star] = []
        var links: [(Int, Int)] = []
        var groups: [(String, Int, Int)] = []
        let names: [(String, Int)] = [("coucou", 292), ("portfolio", 222), ("api", 113), ("lessons", 110), ("reels", 79), ("notes", 62)]
        for (gi, g) in names.enumerated() {
            let a = Double(gi) / Double(names.count) * 2 * .pi + rnd() * 0.5
            let r = 78 + rnd() * 46
            let cx = cos(a) * r, cz = sin(a) * r, cy = gauss() * 6
            let hub = stars.count
            stars.append(Star(x: cx, y: cy, z: cz, group: gi, size: 2.3, bright: 1))
            let n = 16 + g.1 / 14
            for k in 0..<n {
                let i = stars.count
                stars.append(Star(x: cx + gauss() * 17, y: cy + gauss() * 7, z: cz + gauss() * 17, group: gi,
                                  size: 0.9 + rnd() * 0.9, bright: 0.45 + rnd() * 0.5))
                links.append((k % 3 == 0 ? hub : i - 1, i))
            }
            groups.append((g.0, g.1, hub))
        }
        // the dust of the disk, between and around the projects
        for _ in 0..<240 {
            let a = rnd() * 2 * .pi, r = 30 + pow(rnd(), 0.7) * 150
            stars.append(Star(x: cos(a) * r, y: gauss() * 9, z: sin(a) * r, group: -1, size: 0.6 + rnd() * 0.6, bright: 0.15 + rnd() * 0.35))
        }
        let picked = groups[0].2 + 5
        return MockGalaxy(stars: stars, links: links, groups: groups.map { (name: $0.0, count: $0.1, hub: $0.2) },
                          picked: picked, pickedLinks: [groups[0].2, picked + 3, picked + 7, groups[2].2])
    }

    func draw(_ ctx: inout GraphicsContext, size: CGSize, time: Double, focus: Double) {
        let yaw = time * 0.09
        let pitch = 0.40 + 0.05 * sin(time * 0.21)
        let cx = Double(size.width) / 2 - 22, cy = Double(size.height) / 2 + 6
        let cyw = cos(yaw), syw = sin(yaw), cp = cos(pitch), sp = sin(pitch)
        var px = [Double](repeating: 0, count: stars.count)
        var py = px, depth = px, scale = px
        for (i, s) in stars.enumerated() {
            let x1 = s.x * cyw - s.z * syw, z1 = s.x * syw + s.z * cyw
            let y2 = s.y * cp - z1 * sp, z2 = s.y * sp + z1 * cp
            let f = 420 / (420 + z2)
            px[i] = cx + x1 * f * 0.95
            py[i] = cy - y2 * f * 0.95
            depth[i] = z2
            scale[i] = f
        }
        let dim = 1 - 0.6 * focus
        // the threads between memories
        var lines = Path()
        for (a, b) in links {
            lines.move(to: CGPoint(x: px[a], y: py[a]))
            lines.addLine(to: CGPoint(x: px[b], y: py[b]))
        }
        ctx.stroke(lines, with: .color(.white.opacity(0.07 * dim)), lineWidth: 0.5)

        func dot(_ i: Int) {
            let s = stars[i]
            let r = s.size * scale[i] * (i == picked ? 1 + 0.8 * focus : 1)
            let a = s.bright * (0.45 + 0.55 * (depth[i] < 0 ? 1 : 0.7)) * (i == picked || pickedLinks.contains(i) ? 1 : dim)
            ctx.fill(Path(ellipseIn: CGRect(x: px[i] - r, y: py[i] - r, width: 2 * r, height: 2 * r)), with: .color(.white.opacity(a)))
        }
        // behind the black hole first, then the hole (the real shader), then the front
        for i in stars.indices where depth[i] > 0 { dot(i) }
        let R = 9.0, Q = 7.5   // GalaxyRenderer.bhQuad: the half side of the square the shader computes
        let hole = CGRect(x: cx - R * Q, y: cy - R * Q, width: 2 * R * Q, height: 2 * R * Q)
        ctx.fill(Path(hole), with: .shader(ShaderLibrary.galaxyBlackHole(
            .float2(Float(cx), Float(cy)), .float(Float(R)), .float(Float(time.truncatingRemainder(dividingBy: 3600))),
            .float(Float(asin(0.12))), .float(Float(Q)), .float3(Float(yaw), Float(pitch), 0), .float3(0, 0, 0))))
        for i in stars.indices where depth[i] <= 0 { dot(i) }

        // the projects' names, under their heart
        for g in groups {
            let i = g.hub
            let name = ctx.resolve(Text(verbatim: g.name).font(.system(size: 9, weight: .semibold))
                .foregroundColor(Color.white.opacity(0.9 * dim)))
            let count = ctx.resolve(Text(verbatim: String(format: String(localized: "hub.memory.galaxy.memories"), g.count))
                .font(.system(size: 7)).foregroundColor(Color.white.opacity(0.5 * dim)))
            ctx.draw(name, at: CGPoint(x: px[i], y: py[i] + 10), anchor: .center)
            ctx.draw(count, at: CGPoint(x: px[i], y: py[i] + 20), anchor: .center)
        }

        // a memory picked: its links light up, a ring around it
        guard focus > 0.01 else { return }
        var lit = Path()
        for j in pickedLinks {
            lit.move(to: CGPoint(x: px[picked], y: py[picked]))
            lit.addLine(to: CGPoint(x: px[j], y: py[j]))
        }
        ctx.stroke(lit, with: .color(.white.opacity(0.75 * focus)), lineWidth: 0.9)
        let ring = 6.0
        ctx.stroke(Path(ellipseIn: CGRect(x: px[picked] - ring, y: py[picked] - ring, width: 2 * ring, height: 2 * ring)),
                   with: .color(.white.opacity(0.9 * focus)), lineWidth: 1)
        let label = ctx.resolve(Text("onboarding.mock.memory.node").font(.system(size: 9.5, weight: .semibold))
            .foregroundColor(.white.opacity(focus)))
        let w = label.measure(in: CGSize(width: 300, height: 30)).width + 14
        let box = CGRect(x: px[picked] - w / 2, y: py[picked] - 26, width: w, height: 17)
        ctx.fill(Path(roundedRect: box, cornerRadius: 8.5), with: .color(Color(hex: "#141518").opacity(0.92 * focus)))
        ctx.stroke(Path(roundedRect: box, cornerRadius: 8.5), with: .color(.white.opacity(0.12 * focus)), lineWidth: 0.8)
        ctx.draw(label, at: CGPoint(x: box.midX, y: box.midY), anchor: .center)
    }
}

// MARK: - Mochis: little agents with a job and a schedule

private struct MochisMock: View {
    let color: String

    private struct Hire {
        let name: String
        let color: String
        let outfit: Outfit
        let symbol: String
        let when: String
        let result: String
        let doneAt: Double
    }

    private var hires: [Hire] {
        [
            Hire(name: "Night Shift", color: "#6366F1", outfit: .headlamp, symbol: "moon.stars.fill",
                 when: Self.time(hour: 1, minute: 30), result: String(localized: "onboarding.mock.mochis.r1"), doneAt: 2.8),
            Hire(name: "PR Reviewer", color: "#A78BFA", outfit: .monocle, symbol: "arrow.triangle.pull",
                 when: String(localized: "onboarding.mock.mochis.onpr"), result: String(localized: "onboarding.mock.mochis.r2"), doneAt: 4.3),
            Hire(name: "Ship Log", color: "#F472B6", outfit: .captainHat, symbol: "calendar",
                 when: Self.friday(), result: String(localized: "onboarding.mock.mochis.r3"), doneAt: 5.8),
        ]
    }

    var body: some View {
        MockLoop(period: 10.5) { t in
            let note = mockRamp(t, 6.6, 7.0) * (1 - mockRamp(t, 9.6, 10.0))
            MockScreen(color: color, notch: false) {
                ZStack(alignment: .top) {
                    HStack(spacing: 10) {
                        ForEach(0..<3, id: \.self) { i in
                            card(hires[i], done: t >= hires[i].doneAt, t: t)
                        }
                    }
                    .padding(.top, 58)
                    // when one is done, Mochi says so in the notch
                    MockNotch(width: CGFloat(96 + 200 * note), height: CGFloat(15 + 21 * note), radius: CGFloat(8 + 6 * note)) {
                        HStack(spacing: 7) {
                            Circle().fill(Color(hex: hires[0].color)).frame(width: 8, height: 8)
                            Text(verbatim: hires[0].name + " · " + hires[0].result)
                                .font(.system(size: 10, weight: .semibold))
                                .lineLimit(1)
                            Spacer(minLength: 0)
                            Text("mochi.card.read")
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundColor(.black)
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(Capsule().fill(Color.white))
                        }
                        .padding(.horizontal, 12)
                        .opacity(mockRamp(note, 0.6, 1))
                    }
                }
            }
        }
    }

    private func card(_ h: Hire, done: Bool, t: Double) -> some View {
        VStack(spacing: 7) {
            HubLiveMochi(color: h.color, size: 34, state: done ? .idle : .working, outfit: h.outfit, wearsOutfit: true)
                .frame(height: 44)
            Text(verbatim: h.name).font(.system(size: 11.5, weight: .semibold)).lineLimit(1)
            HStack(spacing: 4) {
                Image(systemName: h.symbol).font(.system(size: 8.5))
                Text(verbatim: h.when).font(.system(size: 9)).lineLimit(1)
            }
            .foregroundColor(HubTheme.secondary)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(Color.white.opacity(0.07)))
            HStack(spacing: 4) {
                if done {
                    Image(systemName: "checkmark.circle.fill").font(.system(size: 9.5)).foregroundColor(Color(hex: "#34D399"))
                    Text(verbatim: h.result).font(.system(size: 9.5, weight: .medium)).lineLimit(1)
                } else {
                    HStack(spacing: 2.5) {
                        ForEach(0..<3, id: \.self) { k in
                            Circle().fill(Color(hex: h.color))
                                .frame(width: 3.5, height: 3.5)
                                .opacity(0.35 + 0.65 * max(0, sin(t * 6 - Double(k) * 0.9)))
                        }
                    }
                    Text("hub.mochis.running").font(.system(size: 9.5)).foregroundColor(HubTheme.secondary)
                }
            }
            .frame(height: 14)
        }
        .padding(.vertical, 12)
        .frame(width: 128)
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(HubTheme.card.opacity(0.95)))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous)
            .strokeBorder(done ? Color(hex: h.color).opacity(0.5) : Color.white.opacity(0.08)))
    }

    private static func time(hour: Int, minute: Int) -> String {
        let d = Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: Date()) ?? Date()
        return d.formatted(date: .omitted, time: .shortened)
    }

    /// « Fri 17:00 », in the Mac's language.
    private static func friday() -> String {
        var c = DateComponents()
        c.weekday = 6; c.hour = 17; c.minute = 0
        let d = Calendar.current.nextDate(after: Date(), matching: c, matchingPolicy: .nextTime) ?? Date()
        return d.formatted(.dateTime.weekday(.abbreviated)) + " " + d.formatted(date: .omitted, time: .shortened)
    }
}

// MARK: - iPhone: the request in the notch, the same one on the iPhone

/// The island asks (the real approval card: amber, Deny · Allow · Always), and the same request
/// shows on the iPhone's lock screen, where it is allowed.
private struct PhoneMock: View {
    let color: String

    var body: some View {
        MockLoop(period: 9.5) { t in
            let open = mockRamp(t, 0.3, 0.8) * (1 - mockRamp(t, 6.0, 6.5))
            let phone = mockRamp(t, 1.4, 2.0) * (1 - mockRamp(t, 8.6, 9.2))
            let note = mockRamp(t, 2.1, 2.5) * (1 - mockRamp(t, 6.0, 6.4))
            let tapped = t >= 5.0 && t < 6.0
            MockScreen(color: color, notch: false) {
                ZStack(alignment: .top) {
                    // the island, opened on the request
                    ZStack(alignment: .top) {
                        MockNotch(width: 96, height: 15)
                            .opacity(1 - open)
                        MockApprovalIsland()
                            .scaleEffect(0.52, anchor: .top)
                            .frame(width: 640 * 0.52, height: 160 * 0.52, alignment: .top)
                            .scaleEffect(x: CGFloat(0.3 + 0.7 * open), y: CGFloat(0.1 + 0.9 * open), anchor: .top)
                            .opacity(open)
                    }
                    // the iPhone, below, the same request on its lock screen
                    MockPhone(waiting: Int(max(0, t - 2.1)), note: note, tapped: tapped, done: t >= 6.0)
                        .scaleEffect(0.44, anchor: .top)
                        .frame(width: 150 * 0.44, height: 304 * 0.44, alignment: .top)
                        .padding(.top, 88)
                        .opacity(phone)
                        .offset(y: CGFloat(14 * (1 - phone)))
                }
            }
        }
    }
}

/// The open island on a permission request, at its real size (640 × 160): the header, Mochi
/// waiting in amber, the real card with its buttons.
private struct MockApprovalIsland: View {
    var body: some View {
        ZStack(alignment: .topLeading) {
            MockNotch(width: 640, height: 160, radius: IslandConst.expandedCorner)
            HStack(spacing: 6) {
                Circle().fill(Color(hex: "#F5F6F8")).frame(width: 8, height: 8)
                Text(verbatim: "VS Code").font(.system(size: 12, weight: .semibold))
            }
            .padding(.leading, 22)
            .frame(height: 34)
            .offset(y: 8)
            CardBackground(wash: .amber) {
                VStack(alignment: .leading, spacing: 5) {
                    AgentWho(task: AgentTask(id: "integration_claude", name: "VS Code", color: "#F5F6F8", state: .approval,
                                             steps: [], source: .claudeCode, isIntegration: true),
                             label: "needs permission")
                    CodeBlock(text: "npm test")
                    HStack(spacing: 8) {
                        SecondaryButton("Deny") {}
                        PrimaryButton("Allow") {}
                        SecondaryButton("Always") {}
                    }
                }
                .padding(.leading, 116)
                .padding(.trailing, 16)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(width: 620, height: 108)
            .offset(x: 10, y: 42)
            HubLiveMochi(color: "#F5C451", size: 56, state: .approval)
                .position(x: 62, y: 96)
        }
        .frame(width: 640, height: 160, alignment: .topLeading)
        .foregroundColor(HubTheme.text)
        .allowsHitTesting(false)
    }
}

/// An iPhone 15 Pro (titanium edge, Dynamic Island) on its lock screen, drawn at 150 × 304 and
/// shown smaller: the request, as Coucou's notification shows it.
private struct MockPhone: View {
    var waiting: Int
    var note: Double
    var tapped: Bool
    var done: Bool

    var body: some View {
        ZStack(alignment: .top) {
            // the titanium edge, the black border, the screen
            RoundedRectangle(cornerRadius: 30, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: "#9A9DA3"), Color(hex: "#55585E"), Color(hex: "#8B8E94")],
                                     startPoint: .topLeading, endPoint: .bottomTrailing))
            RoundedRectangle(cornerRadius: 28, style: .continuous).fill(Color.black).padding(2)
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: "#3C3A52"), Color(hex: "#5B4A3E"), Color(hex: "#2B3A33")],
                                     startPoint: .top, endPoint: .bottom))
                .padding(6)
            Capsule().fill(Color.black).frame(width: 44, height: 13).padding(.top, 12)
            VStack(spacing: 0) {
                Text(verbatim: Date().formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated)))
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(.white.opacity(0.85))
                    .padding(.top, 38)
                Text(verbatim: Date().formatted(date: .omitted, time: .shortened))
                    .font(.system(size: 40, weight: .bold, design: .rounded))
                    .foregroundColor(.white.opacity(0.9))
                Spacer(minLength: 0)
                notification
                    .opacity(note)
                    .offset(y: CGFloat(10 * (1 - note)))
                    .padding(.horizontal, 10)
                HStack {
                    Circle().fill(Color.white.opacity(0.18)).frame(width: 22, height: 22)
                        .overlay(Image(systemName: "flashlight.off.fill").font(.system(size: 9)).foregroundColor(.white))
                    Spacer()
                    Circle().fill(Color.white.opacity(0.18)).frame(width: 22, height: 22)
                        .overlay(Image(systemName: "camera.fill").font(.system(size: 9)).foregroundColor(.white))
                }
                .padding(.horizontal, 20)
                .padding(.top, 12)
                Capsule().fill(Color.white.opacity(0.85)).frame(width: 48, height: 3).padding(.top, 9).padding(.bottom, 12)
            }
        }
        .frame(width: 150, height: 304)
    }

    /// Coucou's request on the lock screen: Mochi in amber, who asks, how long it has waited,
    /// Deny and Allow.
    private var notification: some View {
        HStack(alignment: .center, spacing: 8) {
            ZStack(alignment: .topLeading) {
                HubLiveMochi(color: "#F5C451", size: 22, state: .approval)
                Circle().fill(Color(hex: "#F59E0B")).frame(width: 5, height: 5)
                    .overlay(Circle().strokeBorder(Color.black.opacity(0.4), lineWidth: 0.6))
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: "VS Code").font(.system(size: 9.5, weight: .semibold)).foregroundColor(.white)
                HStack(spacing: 3) {
                    Text(LocalizedStringKey(done ? "onboarding.mock.phone.allowed" : "onboarding.mock.phone.waiting-ok"))
                        .font(.system(size: 7.5, weight: .semibold))
                        .foregroundColor(done ? Color(hex: "#5FCB64") : Color(hex: "#F59E0B"))
                        .lineLimit(1)
                    Text(verbatim: "· 0:" + String(format: "%02d", min(59, waiting)))
                        .font(.system(size: 7.5)).foregroundColor(.white.opacity(0.55))
                        .opacity(done ? 0 : 1)
                }
                HStack(spacing: 4) {
                    HStack(spacing: 3) {
                        Image(systemName: "xmark").font(.system(size: 6.5, weight: .bold))
                        Text("Deny").font(.system(size: 7.5, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity, minHeight: 15)
                    .background(Capsule().fill(Color(hex: "#6B2F2A")))
                    HStack(spacing: 3) {
                        Image(systemName: "faceid").font(.system(size: 6.5, weight: .semibold))
                        Text("Allow").font(.system(size: 7.5, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity, minHeight: 15)
                    .background(Capsule().fill(Color(hex: "#5FCB64").opacity(tapped ? 0.7 : 1)))
                    .scaleEffect(tapped ? 0.92 : 1)
                    .animation(.spring(response: 0.2, dampingFraction: 0.6), value: tapped)
                }
                .opacity(done ? 0.35 : 1)
            }
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color(hex: "#1E1C1E").opacity(0.82)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Color.white.opacity(0.10), lineWidth: 0.6))
    }
}

// MARK: - Mochi on the desktop: drag it onto a window, the chat opens with it

private struct DesktopMock: View {
    let color: String

    var body: some View {
        MockLoop(period: 9.5) { t in
            let windowTitle = String(localized: "onboarding.mock.desk.title")
            let mochi = Self.mochiAt(t)
            let cursor = Self.cursorAt(t, mochi: mochi)
            let holding = t >= 1.1 && t < 3.1
            let glow = mockRamp(t, 2.2, 2.7) * (1 - mockRamp(t, 3.1, 3.5))
            let open = mockRamp(t, 3.4, 3.8) * (1 - mockRamp(t, 8.6, 9.1))
            let prompt = String(localized: "onboarding.mock.desk.prompt")
            MockScreen(color: color, notch: false) {
                ZStack(alignment: .topLeading) {
                    MockWindow(title: windowTitle, width: 250, height: 136, glow: glow, glowColor: color) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("onboarding.mock.desk.title").font(.system(size: 12, weight: .bold))
                            MockTextBar(width: 200); MockTextBar(width: 214); MockTextBar(width: 170)
                            MockTextBar(width: 205); MockTextBar(width: 120)
                        }
                        .padding(12)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    }
                    .position(x: 168, y: 140)
                    HubLiveMochi(color: "#F5F6F8", size: 34)
                        .scaleEffect(holding ? 1.12 : 1)
                        .animation(.spring(response: 0.25, dampingFraction: 0.6), value: holding)
                        .position(mochi)
                    Image(systemName: holding ? "hand.raised.fill" : "cursorarrow")
                        .font(.system(size: 15))
                        .foregroundColor(.white)
                        .shadow(color: .black.opacity(0.6), radius: 2)
                        .position(cursor)
                    // dropped: the island opens on the chat, the window attached
                    MockNotch(width: CGFloat(96 + 214 * open), height: CGFloat(15 + 62 * open), radius: CGFloat(8 + 10 * open)) {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 5) {
                                Image(systemName: "macwindow").font(.system(size: 9))
                                Text(verbatim: windowTitle).font(.system(size: 9.5, weight: .medium)).lineLimit(1)
                            }
                            .padding(.horizontal, 7).padding(.vertical, 3)
                            .background(Capsule().fill(Color(hex: color).opacity(0.25)))
                            .overlay(Capsule().strokeBorder(Color(hex: color).opacity(0.6)))
                            HStack(spacing: 1) {
                                Text(verbatim: mockTyped(prompt, (t - 4.2) / 1.8)).font(.system(size: 11)).lineLimit(1)
                                MockCaret(t: t)
                                Spacer(minLength: 0)
                            }
                        }
                        .padding(.horizontal, 14)
                        .opacity(mockRamp(open, 0.6, 1))
                    }
                    .frame(width: MockSize.screen.width)
                }
                .frame(width: MockSize.screen.width, height: MockSize.screen.height, alignment: .topLeading)
            }
        }
    }

    private static let home = CGPoint(x: 372, y: 196)
    private static let onWindow = CGPoint(x: 168, y: 128)

    private static func mix(_ a: CGPoint, _ b: CGPoint, _ k: Double) -> CGPoint {
        let f = CGFloat(k)
        return CGPoint(x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f)
    }

    /// Where Mochi is: dragged onto the window, then, let go, it hops back to its place.
    private static func mochiAt(_ t: Double) -> CGPoint {
        if t < 3.1 { return mix(home, onWindow, mockRamp(t, 1.4, 2.7)) }
        let back = mockRamp(t, 3.1, 3.6)
        var p = mix(onWindow, home, back)
        p.y -= CGFloat(30 * sin(back * Double.pi))
        return p
    }

    /// Where the pointer is: it comes to Mochi, takes it, and stays on the window once it lets go.
    private static func cursorAt(_ t: Double, mochi: CGPoint) -> CGPoint {
        if t < 1.1 { return mix(CGPoint(x: 420, y: 120), CGPoint(x: home.x + 8, y: home.y + 6), mockRamp(t, 0.2, 1.1)) }
        if t >= 3.1 { return CGPoint(x: onWindow.x + 8, y: onWindow.y + 6) }
        return CGPoint(x: mochi.x + 8, y: mochi.y + 6)
    }
}
#endif
