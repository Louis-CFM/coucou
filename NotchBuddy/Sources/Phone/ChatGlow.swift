import SwiftUI
import UIKit

// The light around the screen while Botan or a Mochi thinks in the Chat tab, like Siri's.
//
// iOS has no public API for Siri's light, so it's drawn here, from measures taken on a
// screenshot of it: an edge that waves slowly, 5 to 10 points thick, the same edge drawn three
// times with blurs of 0.75, 2.6 and 9.2 points (within 1 % of Siri's fall-off), over a mesh of
// eight colors that travel around the screen. Siri's colors are its own; here they all come
// from the Mochi you talk to.

/// The colors of one Mochi's light: its own, and its neighbours on the color wheel.
struct GlowPalette: Equatable {
    /// Eight colors around the screen (red, green, blue), clockwise.
    let ring: [SIMD3<Double>]
    /// The chat's background: left corner, middle, right corner.
    let left: Color
    let middle: Color
    let right: Color
    /// Bright colors (cyan, yellow) shine less in the background, so the text stays readable.
    let gain: Double

    init(hex: String) {
        // white and grey Mochis glow in a deep blue, as behind a session
        let base = UIColor(Color(hex: AgentBackdrop.glowHex(for: hex)))
        var hue: CGFloat = 0, saturation: CGFloat = 0, brightness: CGFloat = 0, alpha: CGFloat = 0
        base.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha)
        let h = Double(hue) * 360
        let s = max(0.55, Double(saturation))
        // The long way goes toward violet, never through the yellow-greens: blue turns to indigo,
        // orange to coral.
        let ahead = (285 - h + 360).truncatingRemainder(dividingBy: 360)
        let way: Double = ahead <= 180 ? 1 : -1

        ring = [
            Self.rgb(h, s * 0.85, 0.94),
            Self.rgb(h + way * 20, s * 0.55, 0.95),
            Self.rgb(h + way * 38, s * 0.62, 0.86),
            Self.rgb(h + way * 10, s * 0.35, 0.94),
            Self.rgb(h - way * 18, s * 0.8, 0.94),
            Self.rgb(h, s, 0.76),
            Self.rgb(h + way * 28, s * 0.75, 0.82),
            Self.rgb(h - way * 8, s * 0.5, 0.94),
        ]
        left = Self.color(Self.rgb(h + way * 26, s, 0.14))
        middle = Color(uiColor: base)
        right = Self.color(Self.rgb(h - way * 14, s, 0.12))
        let own = Self.rgb(h, Double(saturation), Double(brightness))
        let light = 0.2126 * pow(own.x, 2.2) + 0.7152 * pow(own.y, 2.2) + 0.0722 * pow(own.z, 2.2)
        gain = min(1, (0.3 / max(0.05, light)).squareRoot())
    }

    /// The color at a place around the screen (0 to 1, any turn), melting into the next one.
    func color(at place: Double) -> Color {
        let turn = (place - place.rounded(.down)) * Double(ring.count)
        let i = Int(turn) % ring.count
        let f = turn - turn.rounded(.down)
        let mix = f * f * (3 - 2 * f)
        return Self.color(ring[i] * (1 - mix) + ring[(i + 1) % ring.count] * mix)
    }

    private static func color(_ c: SIMD3<Double>) -> Color {
        Color(red: c.x, green: c.y, blue: c.z)
    }

    private static func rgb(_ hue: Double, _ saturation: Double, _ value: Double) -> SIMD3<Double> {
        let turn = (hue / 360) - (hue / 360).rounded(.down)
        let c = UIColor(hue: turn, saturation: min(1, saturation), brightness: value, alpha: 1)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        return SIMD3(Double(r), Double(g), Double(b))
    }
}

/// The light over the Chat tab (above the tab bar and the title too): on while the one you talk
/// to thinks, and a short, softer one in the new color when you change who you talk to.
struct ChatGlow: View {
    private struct Cue: Equatable {
        var hex: String
        var thinking: Bool
    }

    /// One light, from the moment it starts to the moment it goes out.
    private struct Run: Equatable {
        let id = UUID()
        let palette: GlowPalette
        let start: Date
        /// When it starts fading; nil while the answer is on its way.
        var end: Date?
        var strength: Double
        /// Where the colors start around the screen: another place each time.
        let seed = Double.random(in: 0..<1)
    }

    /// The hex of Botan's orange (Color.botan).
    static let botanHex = "#FF5A24"
    private static let fade = 0.9

    @State private var chat = BotanChat.shared
    @State private var threads = MochiThreads.shared
    @State private var run: Run?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var cue: Cue {
        if let m = threads.mochi(threads.selected) {
            return Cue(hex: m.color, thinking: threads.answering.contains(m.id))
        }
        return Cue(hex: Self.botanHex, thinking: chat.answering)
    }

    var body: some View {
        GeometryReader { screen in
            let insets = screen.safeAreaInsets
            // iPhones with a notch or an island have round corners, the others nearly square ones
            let corner: Double = max(insets.top, insets.leading) > 24 ? 55 : 14
            ZStack {
                if let run {
                    TimelineView(.animation(minimumInterval: 1 / 60)) { timeline in
                        light(run, at: timeline.date, corner: corner)
                    }
                    .id(run.id)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea()
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { if cue.thinking { begin(cue.hex) } }
        .onChange(of: cue) { old, new in
            if new.thinking {
                if !old.thinking || old.hex != new.hex { begin(new.hex) }
            } else if old.hex != new.hex {
                run = Run(palette: GlowPalette(hex: new.hex), start: .now, end: .now.addingTimeInterval(0.8), strength: 0.6)
            } else if let run, run.end == nil {
                // an instant answer still leaves the time to see it
                self.run?.end = max(Date.now, run.start.addingTimeInterval(1.4))
            }
        }
        // Nothing is drawn, and nothing runs, once it has gone out.
        .task(id: run?.end) {
            guard let end = run?.end else { return }
            try? await Task.sleep(for: .seconds(max(0, end.timeIntervalSinceNow) + Self.fade + 0.1))
            if !Task.isCancelled { run = nil }
        }
    }

    private func begin(_ hex: String) {
        run = Run(palette: GlowPalette(hex: hex), start: .now, end: nil, strength: 1)
    }

    // MARK: Drawing

    private func light(_ run: Run, at date: Date, corner: Double) -> some View {
        let age = max(0, date.timeIntervalSince(run.start))
        let fading = run.end.map { Self.ease(date.timeIntervalSince($0) / Self.fade) } ?? 0
        let time = reduceMotion ? 0 : age
        let shown = reduceMotion ? Self.ease(age / 0.5) : 1
        let edge = GlowEdge(time: time + run.seed * 20, age: reduceMotion ? 10 : age,
                            fading: reduceMotion ? 0 : fading, strength: run.strength, corner: corner)
        return MeshGradient(width: 3, height: 3,
                            points: Self.points(at: time),
                            colors: Self.colors(run.palette, turn: run.seed - time / 9))
            .mask {
                // Larger than the screen, so the blurs don't thin out at its border.
                Canvas { context, size in
                    let path = edge.path(in: size)
                    for radius in [0.75, 2.6, 9.2] {
                        context.drawLayer { layer in
                            layer.addFilter(.blur(radius: radius))
                            layer.fill(path, with: .color(.white), style: FillStyle(eoFill: true))
                        }
                    }
                }
                .padding(-GlowEdge.margin)
            }
            .opacity(shown * (1 - fading))
    }

    nonisolated static func ease(_ x: Double) -> Double {
        let c = min(1, max(0, x))
        return c * c * (3 - 2 * c)
    }

    /// Eight points around the screen and one in the middle; those between the corners drift.
    private static func points(at t: Double) -> [SIMD2<Float>] {
        let top = Float(0.5 + 0.12 * sin(t * 0.6))
        let bottom = Float(0.5 + 0.12 * cos(t * 0.5))
        let left = Float(0.5 + 0.12 * sin(t * 0.55 + 1))
        let right = Float(0.5 + 0.12 * cos(t * 0.65 + 2))
        return [
            SIMD2(0, 0), SIMD2(top, 0), SIMD2(1, 0),
            SIMD2(0, left), SIMD2(0.5, 0.5), SIMD2(1, right),
            SIMD2(0, 1), SIMD2(bottom, 1), SIMD2(1, 1),
        ]
    }

    /// The ring's colors, clockwise from the middle of the top, laid out as the mesh wants them.
    private static func colors(_ palette: GlowPalette, turn: Double) -> [Color] {
        let c = (0..<8).map { palette.color(at: Double($0) / 8 + turn) }
        return [c[7], c[0], c[1],
                c[6], c[0], c[2],
                c[5], c[4], c[3]]
    }
}

/// The shape of the light: everything outside a rounded rectangle whose sides wave.
private struct GlowEdge {
    /// How far past the screen it's drawn, on each side.
    static let margin: CGFloat = 60
    private static let steps = 240

    let time: Double
    let age: Double
    let fading: Double
    let strength: Double
    let corner: Double

    func path(in canvas: CGSize) -> Path {
        let margin = Double(Self.margin)
        let width = Double(canvas.width) - 2 * margin
        let height = Double(canvas.height) - 2 * margin
        var path = Path(CGRect(origin: .zero, size: canvas))
        guard width > 2 * corner, height > 2 * corner else { return path }

        // It leaves from the send button and runs along both sides, thicker at its front.
        let from = CGPoint(x: width - 34, y: height - 111)
        let front = 1150 * (1 - pow(1 - min(1, age / 0.95), 1.8))
        let swell = 16 * strength * (1 - ChatGlow.ease(age))

        for i in 0..<Self.steps {
            let place = Double(i) / Double(Self.steps)
            let (point, inward) = border(at: place, width: width, height: height)
            let far = hypot(point.x - from.x, point.y - from.y)
            let reached = ChatGlow.ease((front - far) / 220)
            let bump = (far - front + 60) / 110
            // 30 points past the border, nothing of it shows, not even its blur
            var depth = -30 + (thickness(at: place) * strength + 30) * reached
            depth += swell * exp(-bump * bump)
            depth -= 30 * fading
            let spot = CGPoint(x: point.x + inward.dx * depth + margin, y: point.y + inward.dy * depth + margin)
            if i == 0 { path.move(to: spot) } else { path.addLine(to: spot) }
        }
        path.closeSubpath()
        return path
    }

    /// Three slow waves that never line up, whole around the screen.
    private func thickness(at place: Double) -> Double {
        let turn = 2 * Double.pi * place
        let slow = 0.8 * sin(turn + 1.1 * time + 4)
        let wide = 1.7 * sin(2 * turn + 0.9 * time)
        let small = 1.2 * sin(3 * turn - 0.7 * time + 1.7)
        return max(0.8, 4.6 + slow + wide + small)
    }

    /// A point of the screen's border, clockwise from the middle of the top, and the way inside.
    private func border(at place: Double, width: Double, height: Double) -> (CGPoint, CGVector) {
        let r = corner
        let flat = width - 2 * r, tall = height - 2 * r
        let arc = Double.pi * r / 2
        var d = place * (2 * flat + 2 * tall + 4 * arc)

        if d < flat / 2 { return (CGPoint(x: width / 2 + d, y: 0), CGVector(dx: 0, dy: 1)) }
        d -= flat / 2
        if d < arc { return turn(d / r - .pi / 2, x: width - r, y: r) }
        d -= arc
        if d < tall { return (CGPoint(x: width, y: r + d), CGVector(dx: -1, dy: 0)) }
        d -= tall
        if d < arc { return turn(d / r, x: width - r, y: height - r) }
        d -= arc
        if d < flat { return (CGPoint(x: width - r - d, y: height), CGVector(dx: 0, dy: -1)) }
        d -= flat
        if d < arc { return turn(d / r + .pi / 2, x: r, y: height - r) }
        d -= arc
        if d < tall { return (CGPoint(x: 0, y: height - r - d), CGVector(dx: 1, dy: 0)) }
        d -= tall
        if d < arc { return turn(d / r + .pi, x: r, y: r) }
        d -= arc
        return (CGPoint(x: r + d, y: 0), CGVector(dx: 0, dy: 1))
    }

    /// A point of a corner's arc, around its center.
    private func turn(_ angle: Double, x: Double, y: Double) -> (CGPoint, CGVector) {
        let c = cos(angle), s = sin(angle)
        return (CGPoint(x: x + corner * c, y: y + corner * s), CGVector(dx: -c, dy: -s))
    }
}
