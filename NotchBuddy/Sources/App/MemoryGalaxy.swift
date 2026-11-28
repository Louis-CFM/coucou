#if !APPSTORE
import AppKit
import SwiftUI

// The Memory › Graph page: your memory as a galaxy around a black hole (you).
// Line-for-line port of design/prototype/memory-galaxy.html (the blocks marked "PORT").
// Distances are in the units of graph.json (brain/src/galaxy-layout.ts places everything);
// sizes on screen are in points.

// MARK: - Scene (built once per graph.json, off the main thread)

enum GalaxyKind: String, Sendable, CaseIterable {
    case moi, projet, conv, decision, lecon, fait, pref, personne

    var isElement: Bool { self == .decision || self == .lecon || self == .fait || self == .pref }

    var title: String {
        switch self {
        case .moi:      return String(localized: "hub.memory.galaxy.you")
        case .projet:   return String(localized: "hub.memory.galaxy.kind.projet")
        case .conv:     return String(localized: "hub.memory.galaxy.kind.conv")
        case .decision: return String(localized: "hub.memory.galaxy.kind.decision")
        case .lecon:    return String(localized: "hub.memory.galaxy.kind.lecon")
        case .fait:     return String(localized: "hub.memory.galaxy.kind.fait")
        case .pref:     return String(localized: "hub.memory.galaxy.kind.pref")
        case .personne: return String(localized: "hub.memory.galaxy.kind.personne")
        }
    }

    /// The filter chips of the Memories panel.
    var plural: String {
        switch self {
        case .conv:     return String(localized: "hub.memory.galaxy.kinds.conv")
        case .decision: return String(localized: "hub.memory.galaxy.kinds.decision")
        case .lecon:    return String(localized: "hub.memory.galaxy.kinds.lecon")
        case .fait:     return String(localized: "hub.memory.galaxy.kinds.fait")
        case .pref:     return String(localized: "hub.memory.galaxy.kinds.pref")
        case .personne: return String(localized: "hub.memory.galaxy.kinds.personne")
        default:        return title
        }
    }
}

struct GalaxyNode: Sendable {
    let id: String
    let kind: GalaxyKind
    let label: String
    let date: Date?
    let age: Double          // days
    var group: Int
    let x: Double
    let y: Double
    let phase: Double
    var degree: Int = 0
    var parentConv: Int = -1
}

struct GalaxyGroup: Sendable {
    let name: String
    let hub: Int
    var count: Int = 0
    var reach: Double = 0    // farthest point from the black hole
}

struct GalaxyScene: Sendable {
    var nodes: [GalaxyNode] = []
    var edgeA: [Int] = []
    var edgeB: [Int] = []
    var nodeEdges: [[Int]] = []
    var adj: [[Int]] = []
    var groups: [GalaxyGroup] = []
    var rOut: Double = 600
    var maxAge: Double = 1
    /// Links longer than 0.22 × the galaxy radius: drawn only when one end is chosen or hovered,
    /// so no long strokes cross everything (nor the black hole).
    var edgeLong: [Bool] = []
    /// The stars of each galaxy (its centre excepted): hovering the centre links it to all of them
    var members: [[Int]] = []
    /// Graph id → node index (the page's links)
    var index: [String: Int] = [:]

    static let holeClear = 175.0

    nonisolated static func build(_ g: BrainGraphResponse) -> GalaxyScene {
        var s = GalaxyScene()
        let day = DateFormatter()
        day.calendar = Calendar(identifier: .gregorian)
        day.locale = Locale(identifier: "en_US_POSIX")
        day.timeZone = TimeZone(identifier: "UTC")
        day.dateFormat = "yyyy-MM-dd"
        let now = Date()
        var index: [String: Int] = [:]
        for n in g.nodes where index[n.id] == nil {
            let kind = GalaxyKind(rawValue: n.kind) ?? .fait
            let date = n.date.flatMap { day.date(from: String($0.prefix(10))) }
            let age = date.map { max(0, now.timeIntervalSince($0) / 86_400) } ?? 0
            index[n.id] = s.nodes.count
            s.nodes.append(GalaxyNode(id: n.id, kind: kind, label: n.label, date: date, age: age, group: -1,
                                      x: n.x ?? 0, y: n.y ?? 0,
                                      phase: Double(galaxyHash(n.id) % 6283) / 1000))
            s.maxAge = max(s.maxAge, age)
        }
        // galaxies: one per "projet" node
        var groupByName: [String: Int] = [:]
        for (i, n) in s.nodes.enumerated() where n.kind == .projet {
            groupByName[n.label] = s.groups.count
            s.groups.append(GalaxyGroup(name: n.label, hub: i))
            s.nodes[i].group = s.groups.count - 1
        }
        let projets = Dictionary(g.nodes.map { ($0.id, $0.projet) }, uniquingKeysWith: { a, _ in a })
        for i in s.nodes.indices where s.nodes[i].kind != .projet && s.nodes[i].kind != .moi {
            if let p = projets[s.nodes[i].id] ?? nil, let gi = groupByName[p] {
                s.nodes[i].group = gi
            } else if !s.groups.isEmpty {   // unknown project: the nearest galaxy
                let n = s.nodes[i], nodes = s.nodes, groups = s.groups
                let nearest = groups.indices.min(by: {
                    hypot(nodes[groups[$0].hub].x - n.x, nodes[groups[$0].hub].y - n.y)
                        < hypot(nodes[groups[$1].hub].x - n.x, nodes[groups[$1].hub].y - n.y)
                }) ?? -1
                s.nodes[i].group = nearest
            }
        }
        // links
        s.nodeEdges = Array(repeating: [], count: s.nodes.count)
        s.adj = Array(repeating: [], count: s.nodes.count)
        var seen = Set<Int>()
        for e in g.edges {
            guard let a = index[e.from], let b = index[e.to], a != b else { continue }
            let key = min(a, b) * 1_000_003 + max(a, b)
            guard seen.insert(key).inserted else { continue }
            s.nodeEdges[a].append(s.edgeA.count); s.nodeEdges[b].append(s.edgeA.count)
            s.edgeA.append(a); s.edgeB.append(b)
            s.adj[a].append(b); s.adj[b].append(a)
        }
        let kinds = s.nodes.map(\.kind)
        for i in s.nodes.indices {
            let degree = s.adj[i].filter { kinds[$0] != .moi }.count
            s.nodes[i].degree = degree
            if kinds[i].isElement {
                let parent = s.adj[i].first { kinds[$0] == .conv } ?? -1
                s.nodes[i].parentConv = parent
            }
            let d = hypot(s.nodes[i].x, s.nodes[i].y)
            s.rOut = max(s.rOut, d + 10)
            let gi = s.nodes[i].group
            if gi >= 0, s.nodes[i].kind != .projet {
                s.groups[gi].count += 1
                s.groups[gi].reach = max(s.groups[gi].reach, d)
            }
        }
        s.members = Array(repeating: [], count: s.groups.count)
        for i in s.nodes.indices where s.nodes[i].group >= 0 && s.nodes[i].kind != .projet && s.nodes[i].kind != .moi {
            s.members[s.nodes[i].group].append(i)
        }
        s.index = index
        let longEdge = 0.22 * s.rOut, nodes = s.nodes
        s.edgeLong = s.edgeA.indices.map { k in
            hypot(nodes[s.edgeA[k]].x - nodes[s.edgeB[k]].x, nodes[s.edgeA[k]].y - nodes[s.edgeB[k]].y) > longEdge
        }
        return s
    }
}

nonisolated func galaxyHash(_ s: String) -> Int {
    var h: Int32 = 0
    for u in s.utf16 { h = h &* 31 &+ Int32(u) }
    return Int(h.magnitude)
}

// MARK: - Model

struct GalaxyTip: Equatable {
    let text: String
    let point: CGPoint
}

enum GalaxyPanel: Equatable { case closed, list, detail }

@MainActor
final class GalaxyModel: ObservableObject {
    // UI state (published)
    @Published var scene: GalaxyScene?
    @Published var loading = true
    @Published var selected = -1
    @Published var inGroup = -1
    @Published var tip: GalaxyTip?
    @Published var panel: GalaxyPanel = .closed
    @Published var dashboard = false
    @Published var paused = false
    @Published var query = ""
    @Published var kindFilter: Set<GalaxyKind> = []
    @Published var detail: BrainConversationDetail?
    /// What memory knows about the chosen star (`brain page`), for its page in the panel
    @Published var page: BrainNodePage?
    @Published var resumeCopied = false

    // Simulation state (not published: changes every frame)
    /// Arrival framing (and the one Recenter goes back to): the whole galaxy in view, with room
    /// around it — the same as one press on − from the old framing
    nonisolated static let homeZoom = 1.0 / 1.5
    struct Cam { var yaw = 0.0, pitch = 0.0, zoom = GalaxyModel.homeZoom, tx = 0.0, ty = 0.0 }
    struct Fly { let t0: Double; let d: Double; let from: Cam; let to: Cam }
    struct Signal { var a: Int; var b: Int; var t: Double; var sp: Double; var hops: Int }
    var cam = Cam()
    var spin = 0.0
    var fly: Fly?
    var velYaw = 0.0, velPitch = 0.0
    var grow = 1.0
    var dragging = false
    var hover = -1
    var px: [Double] = [], py: [Double] = [], pf: [Double] = []   // on screen, after the suction
    var ux: [Double] = [], uy: [Double] = []                      // on screen, before the suction
    var wa: [Double] = []                                         // opacity left by the suction
    var hx = 0.0, hy = 0.0, hr = 1.0, hw = 1.0                    // black hole on screen: centre, shadow, suction radius
    var vis: [Bool] = []
    var focus: [Bool] = []
    var signals: [Signal] = []
    var lastTime: Double?
    var labelRects: [(group: Int, rect: CGRect)] = []
    var size: CGSize = .zero
    let stars: [(x: Double, y: Double, r: Double, a: Double)] = (0..<160).map { _ in
        (Double.random(in: 0..<1), Double.random(in: 0..<1), Double.random(in: 0.3..<1.0), Double.random(in: 0.1..<0.4))
    }
    /// Field stars: small white stars that are NOT memories (not clickable), flat; they turn with
    /// everything else (spin). 1 800 over the whole disc, plus 320 starting at the edge of the lens
    /// circle and getting rarer (exponential, over 200 units): they carry on the density of the shader's
    /// sky, so there is no border between "around the black hole" and the rest. Inside the circle, the
    /// shader's stars take over. Built when the scene arrives (they need its radius).
    var field: [(r: Double, a: Double, s: Double, al: Double, z: Double)] = []
    /// Height of each memory above or below the disc's plane: seen edge-on, the galaxy keeps a little
    /// thickness (a bulge around the black hole, thinner towards the edge) instead of a hairline.
    var nz: [Double] = []
    /// Where each field star was on screen last frame, and when: moving the camera fast draws
    /// a short streak behind each star (a sense of speed)
    var fieldPrev: [CGPoint] = []
    var fieldPrevT = 0.0
    /// The camera's motion over the last ~80 ms (yaw, pitch), smoothed: the stars seen through the
    /// black hole's lens leave a streak along it
    var lookPrev: (yaw: Double, pitch: Double, t: Double)?
    var lookTrail = (yaw: 0.0, pitch: 0.0)

    static let graphPath = "\(NSHomeDirectory())/CoucouBrain/.state/graph.json"
    private static var cache: (scene: GalaxyScene, mtime: Date?)?

    // MARK: Loading

    func load() {
        let mtime = (try? FileManager.default.attributesOfItem(atPath: Self.graphPath))?[.modificationDate] as? Date
        if let c = Self.cache, c.mtime != nil, c.mtime == mtime { apply(c.scene); return }
        loading = true
        Task {
            var data = FileManager.default.contents(atPath: Self.graphPath)
            if data == nil { data = try? await BrainRunner.shared.run(["graph", "--json"]) }
            guard let data else { loading = false; return }
            let scene = await Task.detached(priority: .userInitiated) { () -> GalaxyScene? in
                guard let g = try? JSONDecoder().decode(BrainGraphResponse.self, from: data) else { return nil }
                return GalaxyScene.build(g)
            }.value
            if let scene {
                Self.cache = (scene, mtime)
                apply(scene)
            }
            loading = false
        }
    }

    private func apply(_ s: GalaxyScene) {
        scene = s
        loading = false
        let n = s.nodes.count
        px = Array(repeating: 0, count: n); py = px; pf = px; ux = px; uy = px
        wa = Array(repeating: 1, count: n)
        vis = Array(repeating: false, count: n); focus = vis
        signals = (0..<(s.edgeA.isEmpty ? 0 : 50)).map { _ in newSignal(from: nil, random: true) }
        let rOut = s.rOut
        let lensEdge = GalaxyRenderer.bhR * 3.3 * 0.75
        nz = s.nodes.indices.map { i in
            let n = s.nodes[i]
            if n.kind == .projet || n.kind == .moi { return 0 }   // the galaxy cores stay on the plane
            return Self.thickness(hypot(n.x, n.y), rOut) * Self.gauss(i, 3.1)
        }
        let star = { (r: Double, a: Double, s: Double, al: Double, i: Int) -> (r: Double, a: Double, s: Double, al: Double, z: Double) in
            (r: r, a: a, s: s, al: al, z: Self.thickness(r, rOut) * Self.gauss(i, 7.7))
        }
        field = (0..<1800).map { i in
            star(sqrt(Double.random(in: 0..<1)) * rOut * 1.08, Double.random(in: 0..<(2 * .pi)),
                 Double.random(in: 0.5..<1.1), 0.15 + Double.random(in: 0..<0.45), i)
        } + (0..<320).map { i in   // fewer stars around the black hole than before (900)
            star(lensEdge - log(1 - Double.random(in: 0..<0.999)) * 200, Double.random(in: 0..<(2 * .pi)),
                 Double.random(in: 0.5..<1.1), 0.2 + Double.random(in: 0..<0.5), 1800 + i)
        }
    }

    /// Spread of the disc's height at distance r from the black hole: about 5 % of the radius at the
    /// centre (the bulge), a little over 1 % at the edge. Just enough to see a volume edge-on.
    static func thickness(_ r: Double, _ rOut: Double) -> Double {
        rOut * (0.012 + 0.036 * exp(-r / (0.25 * rOut)))
    }

    /// A bell-shaped number (most near 0, rarely past ±2.5), the same for the same index every launch.
    static func gauss(_ i: Int, _ seed: Double) -> Double {
        func h(_ x: Double) -> Double { let v = sin(x) * 43758.5453; return v - v.rounded(.down) }
        let u1 = max(1e-6, h(Double(i) * 12.9898 + seed)), u2 = h(Double(i) * 78.233 + seed * 1.7)
        return max(-2.5, min(2.5, (-2 * log(u1)).squareRoot() * cos(2 * .pi * u2)))
    }

    // MARK: Camera (PORT project)

    static let F = 1500.0
    /// Suction: near the black hole (circle of 3.3 × the shadow, the same as the shader's lens), everything
    /// drawn in the plane (memories, links, signals) is pulled toward it and turns in a spiral (up to 2.4 rad,
    /// and 60 % closer at the centre); at the shadow's edge it fades out.
    func warp(_ x: Double, _ y: Double) -> (x: Double, y: Double, a: Double) {
        let dx = x - hx, dy = y - hy, d = hypot(dx, dy)
        if d >= hw || d < 1e-3 { return (x, y, 1) }
        let t = 1 - d / hw, t2 = t * t, ang = 2.4 * t2, k = 1 - 0.6 * t2, c = cos(ang), s = sin(ang)
        return (hx + (dx * c - dy * s) * k, hy + (dx * s + dy * c) * k, min(1, max(0, (d * k - hr * 1.02) / (hr * 0.6))))
    }

    /// Framing: at zoom 1 the disc fills the height (it overflows a little); the page opens at homeZoom.
    var scale: Double { cam.zoom * min(size.width, size.height) / (2 * (scene?.rOut ?? 600) * 0.95) }

    func spun(_ x: Double, _ y: Double) -> (Double, Double) {
        let c = cos(spin), s = sin(spin)
        return (x * c - y * s, x * s + y * c)
    }

    /// world (flat plane) → screen: disk spin, translation to the target, yaw, pitch, perspective.
    func project(_ x: Double, _ y: Double, _ z: Double = 0) -> (x: Double, y: Double, f: Double) {
        let r = spun(x, y)
        let px = r.0 - cam.tx, py = r.1 - cam.ty
        let cy = cos(cam.yaw), sy = sin(cam.yaw), cp = cos(cam.pitch), sp = sin(cam.pitch)
        let x1 = px * cy + z * sy, z1 = -px * sy + z * cy
        let y1 = py * cp - z1 * sp, z2 = py * sp + z1 * cp
        let k = scale, f = Self.F / max(150, Self.F + z2)
        return (size.width / 2 + x1 * k * f, size.height / 2 + y1 * k * f, f)
    }

    /// Black hole disk opening (sine of its inclination): 0.05 seen from the front; opens with |sin pitch| and |sin yaw|.
    var diskOpen: Double { min(0.7, 0.05 + max(abs(sin(cam.pitch)) * 0.7, abs(sin(cam.yaw)) * 0.42)) }

    // MARK: Frame step

    func advance(now: Double) {
        guard let s = scene else { return }
        let dt = min(0.05, now - (lastTime ?? now)); lastTime = now
        // The galaxy turns around the black hole: one turn in 4 min, stopped inside a galaxy or with a star chosen.
        if !paused && inGroup < 0 && selected < 0 { spin += dt * (2 * .pi / 240) }
        if grow < 1 { grow = min(1, grow + dt / 5) }
        if let f = fly {
            let k = min(1, (now - f.t0) / f.d), e = k < 0.5 ? 4 * k * k * k : 1 - pow(-2 * k + 2, 3) / 2
            cam.tx = f.from.tx + (f.to.tx - f.from.tx) * e
            cam.ty = f.from.ty + (f.to.ty - f.from.ty) * e
            cam.zoom = f.from.zoom + (f.to.zoom - f.from.zoom) * e
            cam.yaw = f.from.yaw + (f.to.yaw - f.from.yaw) * e
            cam.pitch = f.from.pitch + (f.to.pitch - f.from.pitch) * e
            if k >= 1 { fly = nil }
        }
        if !dragging && (abs(velYaw) > 1e-5 || abs(velPitch) > 1e-5) {
            cam.yaw += velYaw * dt * 1000
            cam.pitch = clampPitch(cam.pitch + velPitch * dt * 1000)
            let decay = pow(0.94, dt * 60)
            velYaw *= decay; velPitch *= decay
        }
        // the suction follows the black hole on screen
        let hole = project(0, 0)
        hx = hole.x; hy = hole.y; hr = GalaxyRenderer.bhR * scale * hole.f; hw = hr * 3.3
        // every point floats ±1.6 around its place, then goes through the suction
        let maxAge = s.maxAge
        for i in s.nodes.indices {
            let n = s.nodes[i]
            let p = project(n.x + sin(now * 0.45 + n.phase) * 1.6, n.y + cos(now * 0.4 + n.phase * 1.3) * 1.6,
                            i < nz.count ? nz[i] : 0)
            let w = warp(p.x, p.y)
            ux[i] = p.x; uy[i] = p.y; px[i] = w.x; py[i] = w.y; pf[i] = p.f; wa[i] = w.a
            let kindOK = kindFilter.isEmpty || kindFilter.contains(n.kind) || n.kind == .projet
            let grown = grow >= 1 || n.kind == .projet || n.kind == .personne || n.age >= maxAge * (1 - grow)
            vis[i] = n.kind != .moi && kindOK && grown && p.f > 0
        }
        // signals: light trails running along the links, point to point (3 to 7 hops)
        for k in signals.indices {
            signals[k].t += signals[k].sp * dt * 60
            if signals[k].t >= 1 {
                let s0 = signals[k]
                signals[k] = s0.hops > 0 ? newSignal(from: s0.b, hops: s0.hops - 1) : newSignal(from: nil)
                if selected >= 0 && Double.random(in: 0..<1) < 0.35 { signals[k] = newSignal(from: selected) }
            }
        }
    }

    func newSignal(from: Int?, hops: Int? = nil, random: Bool = false) -> Signal {
        guard let s = scene, !s.edgeA.isEmpty else { return Signal(a: 0, b: 0, t: 1, sp: 0, hops: 0) }
        var a: Int, e: Int
        if let from, !s.nodeEdges[from].isEmpty {
            e = s.nodeEdges[from].randomElement()!; a = from
        } else {
            e = Int.random(in: 0..<s.edgeA.count); a = Bool.random() ? s.edgeA[e] : s.edgeB[e]
        }
        let b = s.edgeA[e] == a ? s.edgeB[e] : s.edgeA[e]
        return Signal(a: a, b: b, t: (from == nil || random) ? Double.random(in: 0..<1) : 0,
                      sp: 0.005 + Double.random(in: 0..<0.009), hops: hops ?? Int.random(in: 3...7))
    }

    // MARK: Input (PORT interactions)

    func clampPitch(_ p: Double) -> Double { max(-1.35, min(1.35, p)) }

    /// Drag = turn around (yaw, pitch) with inertia; Shift-drag or right-drag = move.
    func drag(dx: Double, dy: Double, pan: Bool, dtMs: Double) {
        fly = nil; dragging = true
        if pan { panScreen(dx: dx, dy: dy); return }
        let ky = 0.0055, kp = 0.0045
        cam.yaw += dx * ky
        cam.pitch = clampPitch(cam.pitch - dy * kp)
        velYaw = dx * ky / max(1, dtMs); velPitch = -dy * kp / max(1, dtMs)
    }

    func endDrag() { dragging = false }

    /// Moves in the plane of the memory (undoing yaw/pitch).
    func panScreen(dx: Double, dy: Double) {
        fly = nil
        let k = scale, cy = cos(cam.yaw), cp = cos(cam.pitch)
        cam.tx -= dx / k / max(0.25, abs(cy)) * (cy < 0 ? -1 : 1)
        cam.ty -= dy / k / max(0.25, abs(cp)) * (cp < 0 ? -1 : 1)
    }

    /// Zoom toward the cursor (pinch, mouse wheel, + / −).
    func zoom(at p: CGPoint, by f: Double) {
        fly = nil
        let k0 = scale, cy = abs(cos(cam.yaw)) < 1e-3 ? 1e-3 : cos(cam.yaw), cp = abs(cos(cam.pitch)) < 1e-3 ? 1e-3 : cos(cam.pitch)
        let mx = p.x - size.width / 2, my = p.y - size.height / 2
        let wx = mx / k0 / cy + cam.tx, wy = my / k0 / cp + cam.ty
        cam.zoom = max(0.35, min(40, cam.zoom * f))
        let k1 = scale
        cam.tx = wx - mx / k1 / cy; cam.ty = wy - my / k1 / cp
    }

    func pick(_ p: CGPoint) -> Int {
        guard let s = scene else { return -1 }
        var best = -1, bd = 11.0 * 11.0
        for i in s.nodes.indices where vis[i] {
            let d = (px[i] - p.x) * (px[i] - p.x) + (py[i] - p.y) * (py[i] - p.y) - (s.nodes[i].kind == .projet ? 64 : 0)
            if d < bd { bd = d; best = i }
        }
        return best
    }

    func groupAt(_ p: CGPoint) -> Int { labelRects.first { $0.rect.contains(p) }?.group ?? -1 }

    /// How many interface pieces (buttons, panels) the pointer is over: the stars under them are
    /// not hovered (the galaxy's tracking area doesn't know they cover it).
    private var chromeHovers = 0

    func overChrome(_ inside: Bool) {
        chromeHovers = max(0, chromeHovers + (inside ? 1 : -1))
        if chromeHovers > 0 {
            if hover != -1 { hover = -1 }
            if tip != nil { tip = nil }
            NSCursor.arrow.set()
        }
    }

    func hover(at p: CGPoint?) {
        if chromeHovers > 0 {
            if hover != -1 { hover = -1 }
            if tip != nil { tip = nil }
            return
        }
        guard let p, let s = scene else { hover = -1; tip = nil; return }
        var h = pick(p)
        // the name of a galaxy counts as its centre
        if h < 0 { let gi = groupAt(p); if gi >= 0 { h = s.groups[gi].hub } }
        hover = h
        // a big galaxy's centre already has its name written under it: no label on top
        let named = h >= 0 && s.nodes[h].kind == .projet && s.nodes[h].group >= 0
            && s.groups[s.nodes[h].group].count >= GalaxyRenderer.labelMin
        if named {
            if tip != nil { tip = nil }
            NSCursor.pointingHand.set()
        } else if h >= 0 && h != selected {
            let next = GalaxyTip(text: "\(s.nodes[h].label) · \(s.nodes[h].kind.title)", point: p)
            if tip != next { tip = next }
            NSCursor.pointingHand.set()
        } else {
            if tip != nil { tip = nil }
            (groupAt(p) >= 0 ? NSCursor.pointingHand : NSCursor.arrow).set()
        }
    }

    func click(at p: CGPoint) {
        guard let s = scene else { return }
        tip = nil
        let gi = groupAt(p)
        if gi >= 0 && selected < 0 { enterGroup(gi); return }
        let i = pick(p)
        if i >= 0 && s.nodes[i].kind == .projet { enterGroup(s.nodes[i].group); return }
        select(i)
        // a big star (6 links or more): the camera comes closer
        if i >= 0 && s.nodes[i].degree >= 6 { flyTo(i, zoom: max(cam.zoom, 3.2), d: 0.9) }
    }

    func doubleClick(at p: CGPoint) {
        let i = pick(p)
        if i >= 0 { flyTo(i, zoom: max(cam.zoom, 5)) }
    }

    func flyTo(_ i: Int, zoom: Double, d: Double = 0.85) {
        guard let s = scene else { return }
        let r = spun(s.nodes[i].x, s.nodes[i].y)
        var to = cam; to.tx = r.0; to.ty = r.1; to.zoom = zoom
        fly = Fly(t0: lastTime ?? 0, d: d, from: cam, to: to)
    }

    func enterGroup(_ gi: Int) {
        guard let s = scene, s.groups.indices.contains(gi) else { return }
        inGroup = gi
        let g = s.groups[gi], h = s.nodes[g.hub], r = spun(h.x, h.y)
        let depth = max(60, g.reach - GalaxyScene.holeClear)
        var to = cam
        to.tx = r.0; to.ty = r.1
        to.zoom = min(4.5, max(1.8, (2 * s.rOut * 0.95) / (depth * 2.4)))
        to.yaw = cam.yaw * 0.3; to.pitch = -0.18
        fly = Fly(t0: lastTime ?? 0, d: 1, from: cam, to: to)
    }

    func leaveGroup() {
        inGroup = -1
        select(-1)
        fly = Fly(t0: lastTime ?? 0, d: 1, from: cam, to: Cam())
    }

    func zoomButton(_ f: Double) { zoom(at: CGPoint(x: size.width / 2, y: size.height / 2), by: f) }

    func replayGrowth() { leaveGroup(); grow = 0 }

    func select(_ i: Int) {
        selected = i
        guard let s = scene else { return }
        focus = Array(repeating: false, count: s.nodes.count)
        detail = nil
        page = nil
        if i < 0 {
            if panel == .detail { panel = .closed }
            return
        }
        focus[i] = true
        for j in s.adj[i] { focus[j] = true }
        panel = .detail
        let nodeId = s.nodes[i].id
        Task {
            if let p = try? await BrainRunner.shared.run(["page", nodeId, "--json"], as: BrainNodePage.self),
               self.selected == i { self.page = p }
        }
        if s.nodes[i].kind == .conv {
            let convId = String(s.nodes[i].id.dropFirst("conv_".count))
            Task {
                if let d = try? await BrainRunner.shared.run(["show", convId, "--json"], as: BrainConversationDetail.self),
                   self.selected == i { self.detail = d }
            }
        }
    }

    func selectAndFly(_ i: Int) {
        flyTo(i, zoom: max(cam.zoom, 4))
        select(i)
    }

    /// Opens the conversation: on claude.ai, or copies `claude --resume` for a Claude Code session.
    func openSelected() {
        guard let s = scene, selected >= 0 else { return }
        let n = s.nodes[selected]
        if n.kind != .conv {                       // a memory: go to its conversation
            if n.parentConv >= 0 { selectAndFly(n.parentConv) }
            return
        }
        if let d = detail, !d.lien.isEmpty, let url = URL(string: d.lien) {
            NSWorkspace.shared.open(url)
            return
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("claude --resume \(n.id.dropFirst("conv_".count))", forType: .string)
        resumeCopied = true
        Task { try? await Task.sleep(nanoseconds: 2_000_000_000); self.resumeCopied = false }
    }

    func listResults() -> [Int] {
        guard let s = scene else { return [] }
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        return s.nodes.indices.filter { i in
            let n = s.nodes[i]
            guard n.kind != .projet && n.kind != .moi else { return false }
            guard kindFilter.isEmpty || kindFilter.contains(n.kind) else { return false }
            guard !q.isEmpty else { return true }
            let g = n.group >= 0 ? s.groups[n.group].name.lowercased() : ""
            return n.label.lowercased().contains(q) || g.contains(q)
        }.sorted { s.nodes[$0].age < s.nodes[$1].age }.prefix(60).map { $0 }
    }
}

// MARK: - Rendering (PORT frame, drawBlackHole, drawOrbits, drawPoints)

@MainActor
enum GalaxyRenderer {
    static let bg = Color.black   // OLED black: space is empty
    static func warm(_ a: Double, _ k: Double = 0) -> Color {
        Color(red: 1, green: (226 - k * 60) / 255, blue: (186 - k * 110) / 255).opacity(max(0, min(1, a)))
    }

    static func draw(_ ctx: inout GraphicsContext, size: CGSize, now: Double, m: GalaxyModel) {
        m.size = size
        m.advance(now: now)
        let W = size.width, H = size.height
        ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(bg))
        // no nebula; 160 very faint far stars
        var starPath = Path()
        for st in m.stars {
            let x = ((st.x - m.cam.yaw * 0.05).truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) * W
            let y = ((st.y + m.cam.pitch * 0.05).truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) * H
            starPath.addRect(CGRect(x: x, y: y, width: st.r, height: st.r))
        }
        ctx.fill(starPath, with: .color(.white.opacity(0.12)))
        guard let s = m.scene else { return }

        drawOrbits(&ctx, now: now, m: m, s: s)
        let sel = m.selected

        drawField(&ctx, m: m, now: now)

        // links: fine, white, in 3 groups whose opacity breathes
        let base = min(0.2, 0.11 + (m.cam.zoom - 1) * 0.025) * (sel >= 0 ? 0.3 : 1)
        var bent: [Int] = []
        func segNear(_ a: Int, _ c: Int) -> Bool {   // does the segment (before suction) cross the suction circle?
            let ax = m.ux[a], ay = m.uy[a], dx = m.ux[c] - ax, dy = m.uy[c] - ay, L = max(1e-6, dx * dx + dy * dy)
            let t = max(0, min(1, ((m.hx - ax) * dx + (m.hy - ay) * dy) / L))
            return hypot(ax + dx * t - m.hx, ay + dy * t - m.hy) < m.hw
        }
        for b in 0..<3 {
            var p = Path()
            var k = b
            while k < s.edgeA.count {
                let a = s.edgeA[k], c = s.edgeB[k]
                if !s.edgeLong[k] && m.vis[a] && m.vis[c] && s.nodes[a].kind != .moi && s.nodes[c].kind != .moi {
                    if segNear(a, c) { bent.append(k) } else {
                        p.move(to: CGPoint(x: m.px[a], y: m.py[a])); p.addLine(to: CGPoint(x: m.px[c], y: m.py[c]))
                    }
                }
                k += 3
            }
            ctx.stroke(p, with: .color(.white.opacity(base * (0.62 + 0.38 * sin(now * 1.1 + Double(b) * 2.1)))), lineWidth: 0.6)
        }
        // signals
        do {
            var l = ctx; l.blendMode = .plusLighter
            for sg in m.signals where sg.t < 1 && m.vis[sg.a] && m.vis[sg.b] {
                let ax = m.ux[sg.a], ay = m.uy[sg.a], bx = m.ux[sg.b], by = m.uy[sg.b]
                let t0 = max(0, sg.t - 0.16), amp = 0.4 * sin(.pi * min(1, sg.t * 1.2))
                var q = m.warp(ax + (bx - ax) * t0, ay + (by - ay) * t0)
                for j in 1...6 {   // 6 small pieces, faint to bright, sucked in too
                    let tt = t0 + (sg.t - t0) * Double(j) / 6, w = m.warp(ax + (bx - ax) * tt, ay + (by - ay) * tt)
                    var p = Path(); p.move(to: CGPoint(x: q.x, y: q.y)); p.addLine(to: CGPoint(x: w.x, y: w.y))
                    l.stroke(p, with: .color(.white.opacity(amp * Double(j) / 6 * w.a)), lineWidth: 0.6)
                    q = w
                }
            }
        }
        func lit(_ i: Int, _ a: Double, _ w: Double) {
            var p = Path()
            // a galaxy's centre: one line to every star of the galaxy (fainter, there are many)
            let n = s.nodes[i], all = n.kind == .projet && n.group >= 0
            let targets = all ? s.members[n.group] : s.adj[i]
            for j in targets where m.vis[j] { p.move(to: CGPoint(x: m.px[i], y: m.py[i])); p.addLine(to: CGPoint(x: m.px[j], y: m.py[j])) }
            ctx.stroke(p, with: .color(.white.opacity(all ? a * 0.55 : a)), lineWidth: all ? w * 0.75 : w)
        }
        if sel >= 0 { lit(sel, 0.8, 1) }
        if m.hover >= 0 && m.hover != sel { lit(m.hover, 0.4, 0.8) }

        drawPoints(&ctx, now: now, m: m, s: s)
        let bh = drawBlackHole(&ctx, now: now, m: m, open: m.diskOpen)
        // links passing near the black hole: drawn OVER it, cut into 32 pieces, each one sucked in
        // (spiral, and fading out at the shadow's edge)
        if !bent.isEmpty {
            var buckets: [Int: Path] = [:]
            for k in bent {
                let a = s.edgeA[k], c = s.edgeB[k], ax = m.ux[a], ay = m.uy[a], cx = m.ux[c], cy = m.uy[c]
                var prev = (x: m.px[a], y: m.py[a], a: m.wa[a])
                for j in 1...32 {
                    let t = Double(j) / 32, w = m.warp(ax + (cx - ax) * t, ay + (cy - ay) * t)
                    let al = min(prev.a, w.a)
                    if al > 0.02 {
                        let key = Int((al * 10).rounded())
                        buckets[key, default: Path()].move(to: CGPoint(x: prev.x, y: prev.y))
                        buckets[key, default: Path()].addLine(to: CGPoint(x: w.x, y: w.y))
                    }
                    prev = w
                }
            }
            for (key, path) in buckets {
                ctx.stroke(path, with: .color(.white.opacity(min(0.5, base * 2.2) * Double(key) / 10)), style: StrokeStyle(lineWidth: 0.7, lineCap: .round))
            }
        }
        drawLabels(&ctx, m: m, s: s, bh: bh)
    }

    // Field stars: simple dots.
    static func drawField(_ ctx: inout GraphicsContext, m: GalaxyModel, now: Double) {
        var l = ctx; l.blendMode = .plusLighter
        var paths: [Int: Path] = [:], trails: [Int: Path] = [:]
        let W = m.size.width, H = m.size.height, zs = pow(m.cam.zoom, 0.3)
        if m.fieldPrev.count != m.field.count { m.fieldPrev = Array(repeating: CGPoint(x: -1e9, y: 0), count: m.field.count) }
        let dt = now - m.fieldPrevT
        // streak = the path of the last ~80 ms, only when the camera really moves
        let k = dt > 0 && dt < 0.25 ? 0.08 / dt : 0
        m.fieldPrevT = now
        for (fi, f) in m.field.enumerated() {
            let p = m.project(cos(f.a) * f.r, sin(f.a) * f.r, f.z)
            let last = m.fieldPrev[fi]
            m.fieldPrev[fi] = CGPoint(x: p.x, y: p.y)
            guard p.f > 0, p.x > -4, p.y > -4, p.x < W + 4, p.y < H + 4 else { continue }
            // inside the circle, the shader's stars take over (the sky through the lens)
            let fa = min(1, max(0, (hypot(p.x - m.hx, p.y - m.hy) - m.hw * 0.75) / (m.hw * 0.25)))
            guard fa > 0 else { continue }
            // never smaller than 1.2 pt: a sub-pixel dot sliding with the spin covers a varying share of a
            // pixel and twinkles. A small star is drawn at 1.2 pt but dimmer (same light).
            let raw = f.s * zs, sz = max(1.2, raw), dim = min(1, (raw / sz) * (raw / sz))
            // 32 shades of opacity, not 10: a star fading near the lens no longer jumps from one to the next
            let key = Int((f.al * fa * dim * 32).rounded())
            paths[key, default: Path()].addRect(CGRect(x: p.x - sz / 2, y: p.y - sz / 2, width: sz, height: sz))
            let vx = (p.x - last.x) * k, vy = (p.y - last.y) * k, len = hypot(vx, vy)
            if len > 3 && len < 160 {
                trails[key, default: Path()].move(to: CGPoint(x: p.x, y: p.y))
                trails[key, default: Path()].addLine(to: CGPoint(x: p.x - vx, y: p.y - vy))
            }
        }
        for (key, path) in trails where key > 0 {
            l.stroke(path, with: .color(Color(red: 1, green: 252 / 255, blue: 246 / 255).opacity(Double(key) / 32 * 0.45)),
                     style: StrokeStyle(lineWidth: 1, lineCap: .round))
        }
        for (k, path) in paths where k > 0 { l.fill(path, with: .color(Color(red: 1, green: 252 / 255, blue: 246 / 255).opacity(Double(k) / 32))) }
    }

    // Comets: 5 circles crossing the galaxy (0.45 to 1.05 × its radius), one turn in 35 to 70 s, continuous trail.
    static func drawOrbits(_ ctx: inout GraphicsContext, now: Double, m: GalaxyModel, s: GalaxyScene) {
        var l = ctx; l.blendMode = .plusLighter
        for k in 0..<5 {
            let r = s.rOut * (0.45 + Double(k) * 0.15)
            let sp = (2 * .pi / (35 + Double(k) * 8)) * (k % 2 == 1 ? -1 : 1)
            let head = Double(k) * 1.3 + now * sp, dir = sp < 0 ? -1.0 : 1.0, len = 1.25, N = 48
            var pts: [CGPoint] = []
            for i in 0...N {
                let a = head - dir * len * Double(i) / Double(N)
                let p = m.project(cos(a) * r, sin(a) * r)
                pts.append(CGPoint(x: p.x, y: p.y))
            }
            for i in 0..<N {
                var p = Path(); p.move(to: pts[i]); p.addLine(to: pts[i + 1])
                let f = Double(i) / Double(N)
                l.stroke(p, with: .color(.white.opacity(0.35 * pow(1 - f, 1.8))), style: StrokeStyle(lineWidth: 1.3 - f * 0.7, lineCap: .butt))
            }
            let h = pts[0]
            l.fill(Path(ellipseIn: CGRect(x: h.x - 4, y: h.y - 4, width: 8, height: 8)),
                   with: .radialGradient(Gradient(stops: [.init(color: .white, location: 0), .init(color: .white.opacity(0.5), location: 0.3), .init(color: .white.opacity(0), location: 1)]),
                                         center: h, startRadius: 0, endRadius: 4))
        }
    }

    // Sizes follow the hierarchy: galaxy core 1 + 0.09·√memories pt (≈ 2.5 pt for 290), with a faint
    // glow only for galaxies of 50 memories or more; conversations 0.8 → 1.6 pt; memories 0.7 pt; no
    // other halo. Calm brightness: few things shine. Sucked-in points fade at the shadow.
    static func drawPoints(_ ctx: inout GraphicsContext, now: Double, m: GalaxyModel, s: GalaxyScene) {
        let W = m.size.width, H = m.size.height, sel = m.selected
        var buckets: [Int: Path] = [:], people: [Int: Path] = [:]
        for i in s.nodes.indices where m.vis[i] {
            let n = s.nodes[i], x = m.px[i], y = m.py[i]
            if x < -40 || y < -40 || x > W + 40 || y > H + 40 { continue }
            let zf = pow(m.cam.zoom, 0.35) * min(1.6, m.pf[i])
            var a = (n.kind == .projet ? 0.9 : (n.kind == .conv || n.kind == .personne) ? 0.4 + min(0.3, Double(n.degree) * 0.03) : 0.32)
                * (0.9 + 0.1 * sin(now * 2 + n.phase * 3))
            if sel >= 0 && !m.focus[i] { a *= 0.15 } else if m.inGroup >= 0 && n.group != m.inGroup { a *= 0.3 }
            if i == sel || i == m.hover { a = 1 }
            a *= m.wa[i]
            if n.kind == .projet && n.group >= 0 && s.groups[n.group].count >= labelMin {
                let count = n.group >= 0 ? Double(s.groups[n.group].count) : 1
                let r = (1.0 + 0.09 * sqrt(count)) * zf
                var l = ctx; l.blendMode = .plusLighter
                l.fill(Path(ellipseIn: CGRect(x: x - r * 3, y: y - r * 3, width: r * 6, height: r * 6)),
                       with: .radialGradient(Gradient(colors: [Color(red: 1, green: 252 / 255, blue: 246 / 255).opacity(0.25 * a),
                                                               Color(red: 1, green: 240 / 255, blue: 220 / 255).opacity(0)]),
                                             center: CGPoint(x: x, y: y), startRadius: 0, endRadius: r * 3))
                l.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(Color(red: 1, green: 250 / 255, blue: 242 / 255).opacity(a)))
                continue
            }
            let r = ((n.kind == .conv || n.kind == .personne) ? 0.8 + min(0.8, Double(n.degree) * 0.08) : 0.7) * zf
            let key = Int((a * 20).rounded())
            let dot = Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
            if n.kind == .personne { people[key, default: Path()].addPath(dot) } else { buckets[key, default: Path()].addPath(dot) }
            if i == sel {
                ctx.stroke(Path(ellipseIn: CGRect(x: x - r - 5, y: y - r - 5, width: (r + 5) * 2, height: (r + 5) * 2)), with: .color(.white.opacity(0.85)), lineWidth: 1.1)
            }
        }
        for (k, p) in buckets { ctx.fill(p, with: .color(Color(red: 236 / 255, green: 238 / 255, blue: 243 / 255).opacity(Double(k) / 20))) }
        for (k, p) in people { ctx.fill(p, with: .color(Color(red: 1, green: 220 / 255, blue: 180 / 255).opacity(Double(k) / 20))) }
    }

    // Black hole (you), from the reference video: Gargantua. Computed per pixel on the GPU by
    // GalaxyBlackHole.metal (light bent by gravity, turning gas disk, Doppler, photon ring);
    // nothing orbits around it: the field stars and the memories are what surrounds it.
    static let bhR = 40.0     // shadow radius, in units of the memory plane
    static let labelMin = 50  // only galaxies of at least 50 memories get a name and a brighter core
    static let bhQuad = 7.5   // half side of the computed square, in shadow radii

    static func drawBlackHole(_ ctx: inout GraphicsContext, now t: Double, m: GalaxyModel, open: Double) -> (x: Double, y: Double, r: Double) {
        let p = m.project(0, 0)
        let bx = p.x, by = p.y, R = bhR * m.scale * p.f
        let W = m.size.width, H = m.size.height, Q = bhQuad
        if bx < -R * Q || by < -R * Q || bx > W + R * Q || by > H + R * Q { return (bx, by, R) }
        let square = CGRect(x: bx - R * Q, y: by - R * Q, width: R * Q * 2, height: R * Q * 2)
            .intersection(CGRect(origin: .zero, size: m.size))
        guard !square.isEmpty else { return (bx, by, R) }
        let rOut = m.scene?.rOut ?? 600   // the sky behind turns with the camera (yaw, pitch + pan) and the galaxy
        let lookYaw = m.cam.yaw + m.cam.tx / rOut * 0.6, lookPitch = m.cam.pitch + m.cam.ty / rOut * 0.6
        // camera motion of the last ~80 ms, smoothed: it fades away when the camera stops
        if let prev = m.lookPrev, t > prev.t {
            let dt = t - prev.t
            m.lookTrail.yaw = m.lookTrail.yaw * 0.6 + (lookYaw - prev.yaw) / dt * 0.08 * 0.4
            m.lookTrail.pitch = m.lookTrail.pitch * 0.6 + (lookPitch - prev.pitch) / dt * 0.08 * 0.4
        }
        m.lookPrev = (lookYaw, lookPitch, t)
        let shader = ShaderLibrary.galaxyBlackHole(
            .float2(Float(bx), Float(by)),
            .float(Float(R)),
            .float(Float(t.truncatingRemainder(dividingBy: 3600))),
            .float(Float(asin(open))),
            .float(Float(Q)),
            .float3(Float(lookYaw), Float(lookPitch), Float(m.spin)),
            .float3(Float(m.lookTrail.yaw), Float(m.lookTrail.pitch), 0))
        ctx.fill(Path(square), with: .shader(shader))
        return (bx, by, R)
    }

    // Names: tiny and light. From afar only the galaxies of 50 memories or more (under their core: name 10 pt + "N memories"
    // 8 pt), moved or hidden if they overlap; no name on the black hole; closer, at most 18 titles,
    // never on top of each other.
    static func drawLabels(_ ctx: inout GraphicsContext, m: GalaxyModel, s: GalaxyScene, bh: (x: Double, y: Double, r: Double)) {
        m.labelRects = []
        var taken: [CGRect] = [CGRect(x: bh.x - bh.r * 4, y: bh.y - bh.r * 2.4, width: bh.r * 8, height: bh.r * 4.8)]
        func free(_ r: CGRect) -> Bool {
            if taken.contains(where: { $0.intersects(r) }) { return false }
            taken.append(r); return true
        }
        let sel = m.selected
        if m.inGroup < 0 || m.cam.zoom < 2.2 {
            for gi in s.groups.indices.filter({ s.groups[$0].count >= labelMin }).sorted(by: { s.groups[$0].count > s.groups[$1].count }) {
                let g = s.groups[gi], i = g.hub
                guard m.vis[i] else { continue }
                let alpha = sel >= 0 ? 0.35 : (m.inGroup >= 0 && m.inGroup != gi ? 0.4 : 1)
                let name = ctx.resolve(Text(g.name).font(.system(size: 10, weight: .semibold)).foregroundColor(Color(red: 236 / 255, green: 238 / 255, blue: 242 / 255).opacity(0.92 * alpha)))
                let count = ctx.resolve(Text(String(format: String(localized: "hub.memory.galaxy.memories"), g.count))
                    .font(.system(size: 8)).foregroundColor(Color(red: 200 / 255, green: 204 / 255, blue: 210 / 255).opacity(0.5 * alpha)))
                let w = max(name.measure(in: CGSize(width: 600, height: 40)).width, 50) + 8, h = 24.0
                // always right under its centre: never moved to another row (it jumped as the galaxy turned)
                let x = m.px[i], y = m.py[i] + 8
                taken.append(CGRect(x: x - w / 2, y: y - 4, width: w, height: h))
                ctx.draw(name, at: CGPoint(x: x, y: y + 5), anchor: .center)
                ctx.draw(count, at: CGPoint(x: x, y: y + 16), anchor: .center)
                m.labelRects.append((gi, CGRect(x: x - w / 2, y: y - 4, width: w, height: h)))
            }
        }
        if m.cam.zoom >= 2.2 || (m.inGroup >= 0 && m.cam.zoom >= 1.2) {
            let W = m.size.width, H = m.size.height
            let cand = s.nodes.indices.filter { i in
                let n = s.nodes[i]
                guard m.vis[i], n.kind == .conv || n.kind == .personne else { return false }
                if m.inGroup >= 0 && n.group != m.inGroup { return false }
                return m.px[i] >= 0 && m.py[i] >= 0 && m.px[i] <= W && m.py[i] <= H
            }.sorted { s.nodes[$0].degree > s.nodes[$1].degree }
            var shown = 0
            for i in cand {
                if shown > 18 { break }
                let a = sel >= 0 && !m.focus[i] ? 0.22 : 0.72
                let t = ctx.resolve(Text(s.nodes[i].label).font(.system(size: 9.5, weight: .medium)).foregroundColor(Color(red: 220 / 255, green: 224 / 255, blue: 230 / 255).opacity(a)))
                let w = t.measure(in: CGSize(width: 600, height: 40)).width + 8
                let x = m.px[i], y = m.py[i] - 13
                guard free(CGRect(x: x - w / 2, y: y - 8, width: w, height: 15)) else { continue }
                ctx.draw(t, at: CGPoint(x: x, y: y), anchor: .center)
                shown += 1
            }
        }
        if sel >= 0 { pill(&ctx, at: CGPoint(x: m.px[sel], y: m.py[sel] - 18), text: s.nodes[sel].label) }
    }

    static func pill(_ ctx: inout GraphicsContext, at p: CGPoint, text: String) {
        let t = ctx.resolve(Text(text).font(.system(size: 11.5, weight: .semibold)).foregroundColor(Color(red: 242 / 255, green: 243 / 255, blue: 245 / 255)))
        let sz = t.measure(in: CGSize(width: 600, height: 40))
        let rect = CGRect(x: p.x - (sz.width + 18) / 2, y: p.y - 11, width: sz.width + 18, height: 22)
        let shape = Path(roundedRect: rect, cornerRadius: 11)
        ctx.fill(shape, with: .color(Color(red: 20 / 255, green: 21 / 255, blue: 25 / 255).opacity(0.85)))
        ctx.stroke(shape, with: .color(.white.opacity(0.12)), lineWidth: 1)
        ctx.draw(t, at: p, anchor: .center)
    }
}

// MARK: - Input (mouse, trackpad)

/// Drag = turn around; Shift-drag or right-drag = move; two-finger scroll = move;
/// pinch or mouse wheel = zoom toward the cursor; click / double-click; hover.
struct GalaxyInput: NSViewRepresentable {
    let model: GalaxyModel
    func makeNSView(context: Context) -> GalaxyInputView { let v = GalaxyInputView(); v.model = model; return v }
    func updateNSView(_ v: GalaxyInputView, context: Context) { v.model = model }
}

final class GalaxyInputView: NSView {
    weak var model: GalaxyModel?
    private var last: CGPoint?
    private var moved = 0.0
    private var pan = false
    private var lastT: TimeInterval = 0
    private var area: NSTrackingArea?

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let a = NSTrackingArea(rect: bounds, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(a); area = a
    }

    private func point(_ e: NSEvent) -> CGPoint { convert(e.locationInWindow, from: nil) }

    private func begin(_ e: NSEvent, pan: Bool) {
        window?.makeFirstResponder(self)
        last = point(e); moved = 0; self.pan = pan; lastT = e.timestamp
        model?.velYaw = 0; model?.velPitch = 0
    }
    private func move(_ e: NSEvent) {
        guard let last, let model else { return }
        let p = point(e), dx = p.x - last.x, dy = p.y - last.y
        moved += abs(dx) + abs(dy)
        self.last = p
        let dtMs = max(1, (e.timestamp - lastT) * 1000); lastT = e.timestamp
        if moved > 4 { model.drag(dx: dx, dy: dy, pan: pan, dtMs: dtMs) }
    }
    private func end(_ e: NSEvent) {
        guard let model else { return }
        let wasDrag = moved > 4
        model.endDrag()
        last = nil
        if wasDrag { return }
        if e.clickCount >= 2 { model.doubleClick(at: point(e)) } else { model.click(at: point(e)) }
    }

    override func mouseDown(with e: NSEvent) { begin(e, pan: e.modifierFlags.contains(.shift)) }
    override func mouseDragged(with e: NSEvent) { move(e) }
    override func mouseUp(with e: NSEvent) { end(e) }
    override func rightMouseDown(with e: NSEvent) { begin(e, pan: true) }
    override func rightMouseDragged(with e: NSEvent) { move(e) }
    override func rightMouseUp(with e: NSEvent) { model?.endDrag(); last = nil }
    override func mouseMoved(with e: NSEvent) { model?.hover(at: point(e)) }
    override func mouseExited(with e: NSEvent) { model?.hover(at: nil) }
    override func magnify(with e: NSEvent) { model?.zoom(at: point(e), by: 1 + e.magnification) }
    override func scrollWheel(with e: NSEvent) {
        guard let model else { return }
        if e.hasPreciseScrollingDeltas {
            model.panScreen(dx: e.scrollingDeltaX, dy: e.scrollingDeltaY)       // trackpad: two fingers move
        } else {
            model.zoom(at: point(e), by: exp(e.scrollingDeltaY * 0.08))          // mouse wheel: zoom
        }
    }
}

// MARK: - Page

struct HubMemoryGraphPage: View {
    @StateObject private var model = GalaxyModel()
    @Environment(\.hubVisible) private var visible

    var body: some View {
        ZStack {
            TimelineView(.animation(paused: !visible)) { timeline in
                Canvas { ctx, size in
                    GalaxyRenderer.draw(&ctx, size: size, now: timeline.date.timeIntervalSinceReferenceDate, m: model)
                }
            }
            .allowsHitTesting(false)
            GalaxyInput(model: model)
            if model.loading {
                Text(String(localized: "hub.memory.graph.loading"))
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.secondary)
            } else if (model.scene?.nodes.count ?? 0) <= 1 {
                VStack(spacing: 6) {
                    Text(String(localized: "hub.memory.index-missing")).font(.system(size: 15, weight: .semibold))
                    Text(String(localized: "hub.memory.index-missing.detail")).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                }
            }
            GalaxyChrome(model: model)
            if let tip = model.tip {
                Text(tip.text)
                    .font(.system(size: 11.5, weight: .semibold))
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(RoundedRectangle(cornerRadius: 7).fill(Color(red: 14 / 255, green: 15 / 255, blue: 18 / 255).opacity(0.86)))
                    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(Color.white.opacity(0.09)))
                    .fixedSize()
                    .position(x: tip.point.x, y: tip.point.y - 22)
                    .allowsHitTesting(false)
            }
        }
        .background(GalaxyRenderer.bg)
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .onAppear { model.load() }
    }
}

// MARK: - Interface around the galaxy (glass, Coucou style)

extension View {
    /// The panels that open over the galaxy (Memories, a memory's page, Home): Liquid Glass on
    /// macOS 26, darkened a little so the words stay readable over the stars; before macOS 26, the
    /// dark material they had.
    @ViewBuilder
    func galaxyGlass(cornerRadius: CGFloat, fill: Color) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if #available(macOS 26.0, *) {
            self
                .glassEffect(.regular.tint(Color.black.opacity(0.38)), in: shape)
                .overlay(shape.strokeBorder(Color.white.opacity(0.06)))
        } else {
            self
                .background(shape.fill(fill))
                .background(.ultraThinMaterial, in: shape)
                .overlay(shape.strokeBorder(Color.white.opacity(0.09)))
        }
    }
}

private struct GlassCapsule: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.system(size: 12.5, weight: .semibold))
            .padding(.horizontal, 14).padding(.vertical, 7)
            .background(Capsule().fill(Color(red: 22 / 255, green: 23 / 255, blue: 27 / 255).opacity(0.72)))
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.white.opacity(0.09)))
            .contentShape(Capsule())
    }
}

/// Interface over the galaxy: while the pointer is on it, the stars beneath aren't hovered.
private struct ChromeHover: ViewModifier {
    let model: GalaxyModel
    @State private var inside = false
    func body(content: Content) -> some View {
        content
            .onHover { h in
                guard h != inside else { return }
                inside = h
                model.overChrome(h)
            }
            .onDisappear { if inside { inside = false; model.overChrome(false) } }
    }
}

private struct GalaxyChrome: View {
    @ObservedObject var model: GalaxyModel

    var body: some View {
        ZStack {
            VStack {
                HStack(alignment: .top) {
                    if model.inGroup >= 0 {
                        Button { model.leaveGroup() } label: { Text(verbatim: "← " + String(localized: "hub.memory.galaxy.back")).modifier(GlassCapsule()) }
                            .buttonStyle(.plain)
                            .modifier(ChromeHover(model: model))
                    } else {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(String(localized: "hub.section.memory")).font(.system(size: 14, weight: .semibold))
                            Text(String(format: String(localized: "hub.memory.galaxy.memories"),
                                        model.scene?.nodes.filter { $0.kind != .moi && $0.kind != .projet }.count ?? 0))
                                .font(.system(size: 11.5)).foregroundColor(HubTheme.secondary)
                        }
                        .padding(.leading, 6)
                    }
                    Spacer()
                    Button { model.panel = model.panel == .list ? .closed : .list } label: {
                        Text(String(localized: "hub.memory.galaxy.list")).modifier(GlassCapsule())
                    }
                    .buttonStyle(.plain)
                    .modifier(ChromeHover(model: model))
                }
                .overlay(alignment: .top) {
                    Button { model.dashboard.toggle() } label: { Text(String(localized: "hub.memory.galaxy.home")).modifier(GlassCapsule()) }
                        .buttonStyle(.plain)
                        .modifier(ChromeHover(model: model))
                }
                Spacer()
                // the map's controls go away while Home is open (they control nothing there)
                controls
                    .opacity(model.dashboard ? 0 : 1)
                    .allowsHitTesting(!model.dashboard)
            }
            .padding(16)

            if model.panel != .closed {
                HStack { Spacer(); GalaxySidePanel(model: model).frame(width: 360).modifier(ChromeHover(model: model)) }
                    .padding(.top, 58).padding([.trailing, .bottom], 16)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
            if model.dashboard {
                GalaxyDashboard(model: model)
                    .modifier(ChromeHover(model: model))
                    // lower than before, away from "Memory · Home · Memories"; the bottom is free now
                    // that the controls are hidden
                    .padding(.top, 76).padding(.horizontal, 20).padding(.bottom, 28)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: model.panel)
        .animation(.easeOut(duration: 0.2), value: model.dashboard)
    }

    private var controls: some View {
        HStack(spacing: 2) {
            icon("minus", String(localized: "hub.memory.galaxy.zoom-out")) { model.zoomButton(1 / 1.5) }
            icon("plus", String(localized: "hub.memory.galaxy.zoom-in")) { model.zoomButton(1.5) }
            icon("arrow.counterclockwise", String(localized: "hub.memory.graph.recenter")) { model.leaveGroup() }
            icon("sparkles", String(localized: "hub.memory.graph.replay")) { model.replayGrowth() }
            icon(model.paused ? "play.fill" : "pause.fill",
                 model.paused ? String(localized: "hub.memory.graph.resume") : String(localized: "hub.memory.graph.pause")) { model.paused.toggle() }
            icon("arrow.up.left.and.arrow.down.right", String(localized: "hub.memory.galaxy.fullscreen")) { NSApp.keyWindow?.toggleFullScreen(nil) }
        }
        .padding(.horizontal, 8).padding(.vertical, 5)
        .background(Capsule().fill(Color(red: 22 / 255, green: 23 / 255, blue: 27 / 255).opacity(0.72)))
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.09)))
        .contentShape(Capsule())
        .modifier(ChromeHover(model: model))
    }

    private func icon(_ symbol: String, _ help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .semibold))
                .frame(width: 34, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(GalaxyIconStyle())
        .help(help)
        .accessibilityLabel(help)
    }
}

/// A button of the zoom bar: lights up under the pointer (white icon on a soft round),
/// a little smaller while pressed.
private struct GalaxyIconStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Lit(configuration: configuration) }

    private struct Lit: View {
        let configuration: ButtonStyleConfiguration
        @State private var hover = false

        var body: some View {
            configuration.label
                .foregroundColor(hover ? .white : Color(red: 201 / 255, green: 205 / 255, blue: 211 / 255))
                .background(
                    Capsule()
                        .fill(Color.white.opacity(configuration.isPressed ? 0.16 : (hover ? 0.10 : 0)))
                        .padding(.vertical, 1)
                )
                .scaleEffect(configuration.isPressed ? 0.92 : 1)
                .animation(.easeOut(duration: 0.12), value: hover)
                .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
                .onHover { hover = $0 }
        }
    }
}

private struct GalaxySidePanel: View {
    @ObservedObject var model: GalaxyModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(String(localized: "hub.memory.galaxy.list")).font(.system(size: 12, weight: .semibold)).foregroundColor(HubTheme.body)
                Spacer()
                Button { model.panel = .closed; model.select(-1) } label: {
                    Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundColor(HubTheme.secondary).frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
            }
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundColor(HubTheme.secondary)
                TextField(String(localized: "hub.memory.galaxy.search"), text: $model.query)
                    .textFieldStyle(.plain).font(.system(size: 12.5))
                    .onChange(of: model.query) { _, _ in if model.panel == .detail { model.panel = .list } }
            }
            .padding(.horizontal, 11).frame(height: 34)
            .background(RoundedRectangle(cornerRadius: 9).fill(Color.white.opacity(0.05)))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.white.opacity(0.09)))
            if model.panel == .detail, model.selected >= 0, let s = model.scene {
                // the page shown: click to go back to the list (like a menu of pages)
                Button { model.panel = .list } label: {
                    HStack {
                        Text(verbatim: String(format: String(localized: "hub.memory.galaxy.page.selector"),
                                             s.nodes[model.selected].kind.title, model.page?.title ?? s.nodes[model.selected].label))
                            .font(.system(size: 12.5, weight: .medium)).foregroundColor(HubTheme.body).lineLimit(1)
                        Spacer(minLength: 6)
                        Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold)).foregroundColor(HubTheme.secondary)
                    }
                    .padding(.horizontal, 12).frame(height: 36)
                    .background(RoundedRectangle(cornerRadius: 9).fill(Color.white.opacity(0.05)))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.white.opacity(0.09)))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
            HubWrap(spacing: 5) {
                ForEach([GalaxyKind.conv, .decision, .lecon, .fait, .pref, .personne], id: \.self) { k in
                    let on = model.kindFilter.contains(k)
                    Button {
                        if on { model.kindFilter.remove(k) } else { model.kindFilter.insert(k) }
                        model.panel = .list
                    } label: {
                        Text(k.plural).font(.system(size: 11))
                            .padding(.horizontal, 9).padding(.vertical, 3)
                            .foregroundColor(on ? Color(red: 11 / 255, green: 12 / 255, blue: 14 / 255) : HubTheme.body)
                            .background(Capsule().fill(on ? HubTheme.text : Color.clear))
                            .overlay(Capsule().strokeBorder(Color.white.opacity(on ? 0 : 0.09)))
                    }
                    .buttonStyle(.plain)
                }
            }
            }
            ScrollView {
                if model.panel == .detail, model.selected >= 0, let s = model.scene {
                    GalaxyDetail(model: model, s: s, i: model.selected)
                } else {
                    list
                }
            }
            .scrollIndicators(.never)
        }
        .padding(14)
        .galaxyGlass(cornerRadius: 16, fill: Color(red: 16 / 255, green: 17 / 255, blue: 20 / 255).opacity(0.82))
    }

    @ViewBuilder private var list: some View {
        let results = model.listResults()
        if results.isEmpty {
            Text(String(localized: "hub.memory.galaxy.nothing")).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary).padding(.top, 8)
        } else if let s = model.scene {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(results, id: \.self) { i in
                    let n = s.nodes[i]
                    Button { model.selectAndFly(i) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(n.label).font(.system(size: 12.5)).foregroundColor(HubTheme.body).lineLimit(2)
                            Text(galaxyMeta(n, s)).font(.system(size: 11)).foregroundColor(HubTheme.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

@MainActor
func galaxyMeta(_ n: GalaxyNode, _ s: GalaxyScene) -> String {
    let g = n.group >= 0 ? s.groups[n.group].name : ""
    let d = n.date.map { $0.formatted(date: .abbreviated, time: .omitted) } ?? ""
    return [n.kind.title, g, d].filter { !$0.isEmpty }.joined(separator: " · ")
}

private struct GalaxyDetail: View {
    @ObservedObject var model: GalaxyModel
    let s: GalaxyScene
    let i: Int

    private let body2 = Color(red: 195 / 255, green: 199 / 255, blue: 206 / 255)

    var body: some View {
        let n = s.nodes[i]
        let page = model.page
        VStack(alignment: .leading, spacing: 12) {
            // kind, title, date
            Text(n.kind.title.uppercased())
                .font(.system(size: 10, weight: .bold)).tracking(1.1).foregroundColor(HubTheme.body)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.06)))
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Color.white.opacity(0.09)))
            Text(page?.title ?? n.label)
                .font(.system(size: 21, weight: .bold))
                .fixedSize(horizontal: false, vertical: true)
            if let d = page?.date ?? n.date.map({ $0.formatted(date: .abbreviated, time: .omitted) }), !d.isEmpty {
                Text(String(format: String(localized: "hub.memory.galaxy.updated"), d))
                    .font(.system(size: 11.5)).foregroundColor(HubTheme.secondary)
            }
            // what can be opened
            HStack(spacing: 8) {
                if let file = page?.file {
                    pageButton(String(localized: "hub.memory.galaxy.open-file") + " ↗") {
                        NSWorkspace.shared.open(URL(fileURLWithPath: file))
                    }
                }
                if n.kind == .conv {
                    pageButton(model.resumeCopied ? String(localized: "hub.memory.show.resume.copied")
                               : (page?.link?.isEmpty == false || model.detail?.lien.isEmpty == false)
                                 ? String(localized: "hub.memory.show.open-claude") + " ↗"
                                 : String(localized: "hub.memory.show.resume")) { model.openSelected() }
                }
            }
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1).padding(.vertical, 2)

            // the page itself: what it is, with the stars it is linked to written as links
            Text(intro(n, page))
                .font(.system(size: 12.5)).foregroundColor(body2)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .tint(Color(red: 236 / 255, green: 238 / 255, blue: 242 / 255))
                .environment(\.openURL, OpenURLAction { url in
                    // coucou-galaxy://node/<index>: open that star's page and fly to it
                    if let j = Int(url.lastPathComponent), s.nodes.indices.contains(j) {
                        MainActor.assumeIsolated { model.selectAndFly(j) }
                    }
                    return .handled
                })
                .textSelection(.enabled)

            if let summary = page?.summary, !summary.isEmpty {
                heading(String(localized: "hub.memory.galaxy.page.summary"))
                Text(summary).font(.system(size: 12.5)).foregroundColor(body2).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if let page, !page.sections.isEmpty {
                ForEach(Array(page.sections.enumerated()), id: \.offset) { _, sec in
                    heading(sec.title)
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(Array(sec.items.enumerated()), id: \.offset) { _, item in
                            HStack(alignment: .firstTextBaseline, spacing: 7) {
                                Text(verbatim: "•").foregroundColor(HubTheme.secondary)
                                Text(item).font(.system(size: 12.5)).foregroundColor(body2)
                                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                            }
                        }
                    }
                }
            } else if page == nil {
                ProgressView().controlSize(.small).padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func heading(_ t: String) -> some View {
        Text(t).font(.system(size: 12.5, weight: .semibold)).foregroundColor(HubTheme.text).padding(.top, 6)
    }

    private func pageButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 12, weight: .medium)).foregroundColor(HubTheme.body)
                .padding(.horizontal, 11).padding(.vertical, 6)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.white.opacity(0.04)))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.white.opacity(0.09)))
        }
        .buttonStyle(.plain)
    }

    /// One paragraph: what this star is, then the stars it is linked to, each one a link to its page.
    private func intro(_ n: GalaxyNode, _ page: BrainNodePage?) -> AttributedString {
        var out = AttributedString()
        func add(_ t: String) { out += AttributedString(t) }
        switch n.kind {
        case .conv:
            let src = page?.link?.isEmpty == false ? "Claude.ai" : "Claude Code"
            if let page, let count = page.messages {
                add(String(format: String(localized: "hub.memory.galaxy.page.conv-intro"), src, page.date ?? "", count))
            }
            if let ask = page?.firstRequest, !ask.isEmpty {
                add(" " + String(format: String(localized: "hub.memory.galaxy.page.asked"), ask))
            }
        case .projet:
            add(String(format: String(localized: "hub.memory.galaxy.memories"), n.group >= 0 ? s.groups[n.group].count : 0) + ".")
            if let t = page?.text, !t.isEmpty { add(" " + t) }
        default:
            if let t = page?.text, !t.isEmpty { add(t) } else { add(n.label) }
            if let r = page?.reason, !r.isEmpty { add(" " + String(format: String(localized: "hub.memory.galaxy.page.why"), r)) }
        }
        // linked stars: its conversations first, then the rest of its links
        var linked: [Int] = []
        for src in page?.sources ?? [] { if let j = s.index[src.id], !linked.contains(j) { linked.append(j) } }
        let neighbours = (n.kind == .projet && n.group >= 0 ? s.members[n.group] : s.adj[i])
            .filter { s.nodes[$0].kind != .moi && s.nodes[$0].kind != .projet }
            .sorted { a, b in
                let ka = s.nodes[a].kind == .conv ? 0 : 1, kb = s.nodes[b].kind == .conv ? 0 : 1
                return ka != kb ? ka < kb : s.nodes[a].age < s.nodes[b].age
            }
        for j in neighbours where !linked.contains(j) { linked.append(j) }
        if n.group >= 0, n.kind != .projet { linked.append(s.groups[n.group].hub) }
        let shown = linked.prefix(12)
        if !shown.isEmpty {
            if !out.characters.isEmpty { add(" ") }
            add(String(localized: "hub.memory.galaxy.page.linked") + " ")
            for (k, j) in shown.enumerated() {
                var link = AttributedString(s.nodes[j].label)
                link.link = URL(string: "coucou-galaxy://node/\(j)")
                link.underlineStyle = .single
                link.foregroundColor = Color(red: 236 / 255, green: 238 / 255, blue: 242 / 255)
                out += link
                add(k == shown.count - 1 ? (linked.count > shown.count ? " …" : ".") : ", ")
            }
        }
        return out
    }
}

private struct GalaxyDashboard: View {
    @ObservedObject var model: GalaxyModel
    @State private var search = ""

    var body: some View {
        if let s = model.scene {
            let convs = s.nodes.indices.filter { s.nodes[$0].kind == .conv }
            let els = s.nodes.indices.filter { s.nodes[$0].kind.isElement }
            let week = s.nodes.filter { $0.kind != .moi && $0.kind != .projet && $0.age < 7 }.count
            let total = max(1, s.nodes.count - 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(String(localized: "hub.memory.galaxy.home")).font(.system(size: 20, weight: .bold))
                        Spacer()
                        Button { model.dashboard = false } label: {
                            Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundColor(HubTheme.secondary).frame(width: 24, height: 24)
                        }
                        .buttonStyle(.plain)
                    }
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass").font(.system(size: 13)).foregroundColor(HubTheme.secondary)
                        TextField(String(localized: "hub.memory.galaxy.dash.search"), text: $search)
                            .textFieldStyle(.plain).font(.system(size: 13))
                            .onSubmit { model.query = search; model.dashboard = false; model.panel = .list }
                    }
                    .padding(.horizontal, 12).frame(height: 40)
                    .background(RoundedRectangle(cornerRadius: 9).fill(Color.white.opacity(0.05)))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.white.opacity(0.09)))
                    HStack(spacing: 10) {
                        card(convs.count, String(localized: "hub.memory.galaxy.kinds.conv"), "#FB923C", hist(convs.map { s.nodes[$0].age }, 8, 50),
                             String(format: String(localized: "hub.memory.galaxy.dash.this-week"), convs.filter { s.nodes[$0].age < 7 }.count))
                        card(els.count, String(localized: "hub.memory.galaxy.list"), "#34D399", hist(els.map { s.nodes[$0].age }, 8, 50),
                             String(format: "%.1f", Double(els.count) / Double(max(1, convs.count))) + " / conv.")
                        card(s.edgeA.count, String(localized: "hub.memory.galaxy.dash.links"), "#60A5FA", hist(convs.map { s.nodes[$0].age }, 8, 50),
                             String(format: "%.1f", Double(s.edgeA.count) / Double(total)))
                        card(week, String(localized: "hub.memory.galaxy.dash.week"), "#A78BFA", hist(s.nodes.filter { $0.age < 56 }.map(\.age), 8, 7),
                             "\(Int((Double(week) / Double(total) * 100).rounded())) %")
                    }
                    HStack(alignment: .top, spacing: 10) {
                        box(String(localized: "hub.memory.galaxy.dash.activity")) {
                            let days = hist(s.nodes.filter { $0.kind != .moi && $0.kind != .projet }.map(\.age), 30, 1)
                            let mx = Double(max(1, days.max() ?? 1))
                            HStack(alignment: .bottom, spacing: 3) {
                                ForEach(days.indices, id: \.self) { d in
                                    RoundedRectangle(cornerRadius: 2).fill(Color(hex: "#A78BFA")).frame(height: max(1, 120 * Double(days[d]) / mx))
                                }
                            }
                            .frame(height: 120, alignment: .bottom)
                        }
                        box(String(localized: "hub.memory.galaxy.dash.by-project")) {
                            let order = s.groups.indices.sorted { s.groups[$0].count > s.groups[$1].count }.prefix(7)
                            let mx = Double(max(1, s.groups.map(\.count).max() ?? 1))
                            ForEach(Array(order), id: \.self) { gi in
                                Button { model.dashboard = false; model.enterGroup(gi) } label: { bar(s.groups[gi].name, s.groups[gi].count, Double(s.groups[gi].count) / mx, "#34D399") }
                                    .buttonStyle(.plain)
                            }
                        }
                        box(String(localized: "hub.memory.galaxy.dash.top")) {
                            let top = convs.sorted { s.nodes[$0].degree > s.nodes[$1].degree }.prefix(6)
                            let mx = Double(max(1, top.first.map { s.nodes[$0].degree } ?? 1))
                            ForEach(Array(top), id: \.self) { i in
                                Button { model.dashboard = false; model.flyTo(i, zoom: 5); model.select(i) } label: { bar(s.nodes[i].label, s.nodes[i].degree, Double(s.nodes[i].degree) / mx, "#60A5FA") }
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                    HStack(alignment: .top, spacing: 10) {
                        box(String(localized: "hub.memory.galaxy.dash.recent")) {
                            ForEach(Array(convs.sorted { s.nodes[$0].age < s.nodes[$1].age }.prefix(4)), id: \.self) { i in row(s, i) }
                        }
                        box(String(localized: "hub.memory.galaxy.dash.latest")) {
                            ForEach(Array(els.sorted { s.nodes[$0].age < s.nodes[$1].age }.prefix(4)), id: \.self) { i in row(s, i) }
                        }
                    }
                }
                .padding(.horizontal, 22).padding(.vertical, 20)
            }
            .frame(maxWidth: 1040)
            .galaxyGlass(cornerRadius: 18, fill: Color(red: 13 / 255, green: 14 / 255, blue: 17 / 255).opacity(0.92))
        }
    }

    private func hist(_ ages: [Double], _ buckets: Int, _ span: Double) -> [Int] {
        var h = Array(repeating: 0, count: buckets)
        for a in ages { let b = buckets - 1 - Int(a / span); if b >= 0 && b < buckets { h[b] += 1 } }
        return h
    }

    private func card(_ n: Int, _ label: String, _ hex: String, _ h: [Int], _ badge: String) -> some View {
        let c = Color(hex: hex), mx = Double(max(1, h.max() ?? 1))
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .top) {
                Text("\(n)").font(.system(size: 24, weight: .bold))
                Spacer()
                Text(badge).font(.system(size: 10)).foregroundColor(c)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(c.opacity(0.35)))
            }
            Text(label).font(.system(size: 11.5)).foregroundColor(HubTheme.body)
            HStack(alignment: .bottom, spacing: 4) {
                ForEach(h.indices, id: \.self) { k in
                    RoundedRectangle(cornerRadius: 2).fill(c.opacity(0.35 + 0.65 * Double(h[k]) / mx)).frame(height: max(1.2, 30 * Double(h[k]) / mx))
                }
            }
            .frame(height: 30, alignment: .bottom).padding(.top, 10)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 13).fill(Color.white.opacity(0.035)))
        .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(Color.white.opacity(0.09)))
        .overlay(alignment: .leading) { Rectangle().fill(c).frame(width: 3).clipShape(RoundedRectangle(cornerRadius: 2)).padding(.vertical, 1) }
    }

    private func box<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 12.5, weight: .semibold)).padding(.bottom, 4)
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 13).fill(Color.white.opacity(0.035)))
        .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(Color.white.opacity(0.09)))
    }

    private func bar(_ label: String, _ value: Int, _ frac: Double, _ hex: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(label).font(.system(size: 12)).foregroundColor(HubTheme.body).lineLimit(1)
                Spacer()
                Text("\(value)").font(.system(size: 12)).foregroundColor(HubTheme.secondary)
            }
            GeometryReader { geo in
                RoundedRectangle(cornerRadius: 2).fill(Color(hex: hex)).frame(width: geo.size.width * frac, height: 3)
            }
            .frame(height: 3)
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }

    private func row(_ s: GalaxyScene, _ i: Int) -> some View {
        Button { model.dashboard = false; model.flyTo(i, zoom: 5); model.select(i) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(s.nodes[i].label).font(.system(size: 12.5)).foregroundColor(HubTheme.body).lineLimit(1)
                Text(galaxyMeta(s.nodes[i], s)).font(.system(size: 11)).foregroundColor(HubTheme.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
#endif
