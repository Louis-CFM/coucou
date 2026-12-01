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

// MARK: - Memory: everything you did with your agents, found again

private struct MemoryMock: View {
    let color: String

    var body: some View {
        MockLoop(period: 9) { t in
            let query = String(localized: "onboarding.mock.memory.query")
            let fade = 1 - mockRamp(t, 8.3, 8.8)
            let results: [(project: String, tint: String, text: String, days: Double)] = [
                ("coucou", "#F5F6F8", String(localized: "onboarding.mock.memory.r1"), 3),
                ("coucou", "#F5F6F8", String(localized: "onboarding.mock.memory.r2"), 3),
                ("api", "#7C5CFF", String(localized: "onboarding.mock.memory.r3"), 21),
            ]
            MockScreen(color: color) {
                VStack(alignment: .leading, spacing: 9) {
                    HStack(spacing: 6) {
                        Image(systemName: "brain").font(.system(size: 11, weight: .semibold)).foregroundColor(Color(hex: color))
                        Text("hub.section.memory").font(.system(size: 12, weight: .semibold))
                    }
                    HStack(spacing: 6) {
                        Image(systemName: "magnifyingglass").font(.system(size: 10.5)).foregroundColor(HubTheme.secondary)
                        Text(verbatim: mockTyped(query, (t - 0.4) / 1.6)).font(.system(size: 11)).lineLimit(1)
                        MockCaret(t: t)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 9)
                    .frame(height: 26)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.06)))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Color(hex: color).opacity(0.5)))
                    ForEach(0..<3, id: \.self) { i in
                        let k = mockRamp(t, 2.4 + Double(i) * 0.35, 2.8 + Double(i) * 0.35)
                        HStack(alignment: .top, spacing: 8) {
                            HStack(spacing: 4) {
                                Circle().fill(Color(hex: results[i].tint)).frame(width: 6, height: 6)
                                Text(verbatim: results[i].project).font(.system(size: 9, weight: .semibold, design: .monospaced))
                            }
                            .padding(.horizontal, 6).padding(.vertical, 3)
                            .background(Capsule().fill(Color.white.opacity(0.07)))
                            Text(verbatim: results[i].text)
                                .font(.system(size: 10.5))
                                .foregroundColor(HubTheme.body)
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 4)
                            Text(verbatim: Self.ago(days: results[i].days))
                                .font(.system(size: 9))
                                .foregroundColor(HubTheme.secondary)
                        }
                        .padding(8)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.04)))
                        .opacity(k)
                        .offset(y: CGFloat(8 * (1 - k)))
                    }
                }
                .padding(14)
                .frame(width: 370, alignment: .topLeading)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(HubTheme.card.opacity(0.96)))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.08)))
                .opacity(fade)
                .padding(.top, 26)
            }
        }
    }

    private static func ago(days: Double) -> String {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .short
        return f.localizedString(for: Date().addingTimeInterval(-days * 86_400), relativeTo: Date())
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

// MARK: - iPhone: your sessions on the lock screen, approve from anywhere

private struct PhoneMock: View {
    let color: String

    var body: some View {
        MockLoop(period: 10) { t in
            let ask = mockRamp(t, 2.4, 2.8) * (1 - mockRamp(t, 5.0, 5.4))
            let allowed = t >= 4.6 && t < 5.4
            let status: String = t < 2.4
                ? String(format: String(localized: "onboarding.mock.phone.editing %@"), "auth.ts")
                : (t < 5.2 ? String(localized: "onboarding.mock.phone.waiting")
                   : (t < 7.6 ? String(localized: "onboarding.mock.phone.running") : String(localized: "onboarding.mock.phone.passed")))
            let progress = t < 2.4 ? 0.2 + 0.25 * t / 2.4 : (t < 5.2 ? 0.45 : min(1, 0.45 + 0.55 * (t - 5.2) / 2.4))
            MockScreen(color: color) {
                ZStack {
                    // the Mac: Mochi at work in the notch
                    VStack(spacing: 6) {
                        MockNotch(width: 150, height: 30, radius: 12) {
                            HStack(spacing: 8) {
                                HubLiveMochi(color: "#F5F6F8", size: 18, state: .working)
                                Text(verbatim: "Claude Code").font(.system(size: 9.5, weight: .semibold))
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 12)
                        }
                        Image(systemName: "laptopcomputer").font(.system(size: 40, weight: .thin)).foregroundColor(HubTheme.secondary)
                    }
                    .position(x: 105, y: 100)
                    // the link: dots running from the Mac to the iPhone
                    ForEach(0..<6, id: \.self) { k in
                        let p = (t * 0.6 + Double(k) / 6).truncatingRemainder(dividingBy: 1)
                        let arc = sin(p * Double.pi)
                        Circle().fill(Color(hex: color))
                            .frame(width: 4, height: 4)
                            .opacity(arc)
                            .position(x: CGFloat(175 + 95 * p), y: CGFloat(110 - 34 * arc))
                    }
                    phone(status: status, progress: progress, ask: ask, allowed: allowed)
                        .position(x: 330, y: 122)
                }
            }
        }
    }

    private func phone(status: String, progress: Double, ask: Double, allowed: Bool) -> some View {
        ZStack(alignment: .top) {
            RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.black)
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: color).opacity(0.35), Color(hex: "#0C1A14")], startPoint: .top, endPoint: .bottom))
                .padding(4)
            Capsule().fill(Color.black).frame(width: 36, height: 10).padding(.top, 9)
            VStack(spacing: 0) {
                Text(verbatim: Date().formatted(date: .omitted, time: .shortened))
                    .font(.system(size: 26, weight: .semibold, design: .rounded))
                    .padding(.top, 30)
                Spacer(minLength: 0)
                // the Live Activity
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 6) {
                        HubLiveMochi(color: "#F5F6F8", size: 15, state: .working)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: "Claude Code").font(.system(size: 8.5, weight: .semibold))
                            Text(verbatim: status).font(.system(size: 8)).foregroundColor(HubTheme.secondary).lineLimit(1)
                        }
                    }
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.white.opacity(0.15))
                            Capsule().fill(Color(hex: color)).frame(width: g.size.width * CGFloat(progress))
                        }
                    }
                    .frame(height: 3)
                }
                .padding(7)
                .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Color.black.opacity(0.55)))
                .padding(.horizontal, 9)
                .padding(.bottom, 14)
            }
            // a request: allow it from the iPhone
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 4) {
                    HubLiveMochi(color: "#F5F6F8", size: 11)
                    Text(verbatim: "Claude Code").font(.system(size: 8, weight: .semibold))
                }
                Text(verbatim: String(format: String(localized: "onboarding.mock.phone.ask %@"), "npm test"))
                    .font(.system(size: 8.5))
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 4) {
                    Text("Deny").font(.system(size: 8, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 16)
                        .background(Capsule().fill(Color.white.opacity(0.14)))
                    Text("Allow").font(.system(size: 8, weight: .semibold))
                        .foregroundColor(.black)
                        .frame(maxWidth: .infinity, minHeight: 16)
                        .background(Capsule().fill(Color.white.opacity(allowed ? 1 : 0.85)))
                        .scaleEffect(allowed ? 0.92 : 1)
                }
            }
            .padding(7)
            .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Color(hex: "#2A2C31").opacity(0.96)))
            .padding(.horizontal, 8)
            .padding(.top, 22)
            .opacity(ask)
            .offset(y: CGFloat(-16 * (1 - ask)))
            .animation(.spring(response: 0.2, dampingFraction: 0.6), value: allowed)
        }
        .frame(width: 128, height: 222)
        .foregroundColor(HubTheme.text)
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
