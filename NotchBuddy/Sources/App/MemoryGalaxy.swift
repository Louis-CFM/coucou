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
        return s
    }
}

nonisolated func galaxyHash(_ s: String) -> Int {
    var h: Int32 = 0
    for u in s.utf16 { h = h &* 31 &+ Int32(u) }
    return Int(h.magnitude)
}

// MARK: - Textures (drawn once)

@MainActor
enum GalaxyTextures {
    /// Grey nebula: fractal value noise, 4 octaves (PORT buildNebula).
    static let nebula: CGImage? = {
        let S = 384
        var rng = SystemRandomNumberGenerator()
        let octs: [(n: Int, w: Double, v: [Double])] = [(6, 0.5), (12, 0.25), (24, 0.15), (48, 0.1)].map { o in
            (o.0, o.1, (0..<((o.0 + 1) * (o.0 + 1))).map { _ in Double.random(in: 0..<1, using: &rng) })
        }
        let sm: (Double) -> Double = { $0 * $0 * (3 - 2 * $0) }
        var px = [UInt8](repeating: 0, count: S * S * 4)
        for y in 0..<S {
            for x in 0..<S {
                var v = 0.0
                for o in octs {
                    let fx = Double(x) / Double(S) * Double(o.n), fy = Double(y) / Double(S) * Double(o.n)
                    let ix = Int(fx), iy = Int(fy), ux = sm(fx - Double(ix)), uy = sm(fy - Double(iy)), r = o.n + 1
                    let a = o.v[iy * r + ix], b = o.v[iy * r + ix + 1], c = o.v[(iy + 1) * r + ix], d = o.v[(iy + 1) * r + ix + 1]
                    v += o.w * (a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy)
                }
                let al = min(255, max(0, v - 0.48) * 2.2 * 120) / 255
                let k = (y * S + x) * 4
                px[k] = UInt8(150 * al); px[k + 1] = UInt8(152 * al); px[k + 2] = UInt8(158 * al); px[k + 3] = UInt8(255 * al)
            }
        }
        guard let provider = CGDataProvider(data: Data(px) as CFData) else { return nil }
        return CGImage(width: S, height: S, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: S * 4,
                       space: CGColorSpaceCreateDeviceRGB(),
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }()

    /// Accretion disk seen from above: 4 200 golden/brown streaks (PORT buildDisk).
    static let diskSize = 900.0
    static let diskR0 = 900.0 / 2 / 3.7
    static let disk: CGImage? = {
        let S = Int(diskSize), C = diskSize / 2, R0 = diskR0
        guard let ctx = CGContext(data: nil, width: S, height: S, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        let center = CGPoint(x: C, y: C)
        let rgb = { (r: Double, g: Double, b: Double, a: Double) in CGColor(red: r / 255, green: g / 255, blue: b / 255, alpha: a) }
        ctx.saveGState()
        ctx.addArc(center: center, radius: R0 * 3.7, startAngle: 0, endAngle: .pi * 2, clockwise: false)
        ctx.addArc(center: center, radius: R0 * 1.35, startAngle: 0, endAngle: .pi * 2, clockwise: false)
        ctx.clip(using: .evenOdd)
        if let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(),
                                 colors: [rgb(255, 236, 205, 0.7), rgb(240, 190, 130, 0.4), rgb(170, 110, 60, 0.28), rgb(90, 55, 30, 0)] as CFArray,
                                 locations: [0, 0.18, 0.5, 1]) {
            ctx.drawRadialGradient(grad, startCenter: center, startRadius: R0 * 1.35, endCenter: center, endRadius: R0 * 3.7, options: [])
        }
        ctx.restoreGState()
        for _ in 0..<4200 {
            let r = R0 * (1.38 + pow(Double.random(in: 0..<1), 1.1) * 2.3)
            let a = Double.random(in: 0..<(2 * .pi)), len = 0.08 + Double.random(in: 0..<0.5)
            let t = (r / R0 - 1.38) / 2.3
            let col: (Double, Double, Double) = t < 0.25 ? (255, 238, 210) : t < 0.6 ? (226, 168, 104) : (150, 98, 56)
            ctx.setStrokeColor(rgb(col.0, col.1, col.2, (0.06 + Double.random(in: 0..<0.26)) * (1 - t * 0.6)))
            ctx.setLineWidth(0.6 + Double.random(in: 0..<2.2))
            ctx.beginPath()
            ctx.addArc(center: center, radius: r, startAngle: a, endAngle: a + len, clockwise: false)
            ctx.strokePath()
        }
        return ctx.makeImage()
    }()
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
    @Published var resumeCopied = false

    // Simulation state (not published: changes every frame)
    struct Cam { var yaw = 0.0, pitch = 0.0, zoom = 1.0, tx = 0.0, ty = 0.0 }
    struct Fly { let t0: Double; let d: Double; let from: Cam; let to: Cam }
    struct Signal { var a: Int; var b: Int; var t: Double; var sp: Double; var hops: Int }
    var cam = Cam()
    var spin = 0.0
    var fly: Fly?
    var velYaw = 0.0, velPitch = 0.0
    var grow = 1.0
    var dragging = false
    var hover = -1
    var px: [Double] = [], py: [Double] = [], pf: [Double] = []
    var vis: [Bool] = []
    var focus: [Bool] = []
    var signals: [Signal] = []
    var lastTime: Double?
    var labelRects: [(group: Int, rect: CGRect)] = []
    var size: CGSize = .zero
    let stars: [(x: Double, y: Double, r: Double, a: Double)] = (0..<420).map { _ in
        (Double.random(in: 0..<1), Double.random(in: 0..<1), Double.random(in: 0.2..<1.1), Double.random(in: 0.15..<0.65))
    }
    let dust: [(r: Double, a: Double, s: Double, z: Double)] = (0..<900).map { _ in
        (1.5 + pow(Double.random(in: 0..<1), 1.2) * 2.1, Double.random(in: 0..<(2 * .pi)), Double.random(in: 0.6..<1.4), Double.random(in: 0..<1))
    }
    let arcs: [(r: Double, a0: Double, len: Double, w: Double, sp: Double, al: Double)] = (0..<18).map { _ in
        (1.06 + Double.random(in: 0..<0.42), Double.random(in: 0..<(2 * .pi)), 1.2 + Double.random(in: 0..<3.8),
         0.4 + Double.random(in: 0..<1.1), (0.15 + Double.random(in: 0..<0.3)) * (Double.random(in: 0..<1) < 0.85 ? 1 : -1),
         0.2 + Double.random(in: 0..<0.5))
    }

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
        px = Array(repeating: 0, count: n); py = px; pf = px
        vis = Array(repeating: false, count: n); focus = vis
        signals = (0..<(s.edgeA.isEmpty ? 0 : 80)).map { _ in newSignal(from: nil, random: true) }
    }

    // MARK: Camera (PORT project)

    static let F = 1500.0
    var scale: Double { cam.zoom * min(size.width, size.height) / (2 * (scene?.rOut ?? 600) + 240) }

    func spun(_ x: Double, _ y: Double) -> (Double, Double) {
        let c = cos(spin), s = sin(spin)
        return (x * c - y * s, x * s + y * c)
    }

    /// world (flat plane) → screen: disk spin, translation to the target, yaw, pitch, perspective.
    func project(_ x: Double, _ y: Double) -> (x: Double, y: Double, f: Double) {
        let r = spun(x, y)
        let px = r.0 - cam.tx, py = r.1 - cam.ty
        let cy = cos(cam.yaw), sy = sin(cam.yaw), cp = cos(cam.pitch), sp = sin(cam.pitch)
        let x1 = px * cy, z1 = -px * sy
        let y1 = py * cp - z1 * sp, z2 = py * sp + z1 * cp
        let k = scale, f = Self.F / max(150, Self.F + z2)
        return (size.width / 2 + x1 * k * f, size.height / 2 + y1 * k * f, f)
    }

    /// Black hole disk opening: 0.035 seen from the front; opens with |sin yaw| and |sin pitch|.
    var diskOpen: Double { min(0.62, 0.035 + max(abs(sin(cam.pitch)), abs(sin(cam.yaw)) * 0.75)) }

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
        // every point floats ±1.6 around its place
        let maxAge = s.maxAge
        for i in s.nodes.indices {
            let n = s.nodes[i]
            let p = project(n.x + sin(now * 0.45 + n.phase) * 1.6, n.y + cos(now * 0.4 + n.phase * 1.3) * 1.6)
            px[i] = p.x; py[i] = p.y; pf[i] = p.f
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

    func hover(at p: CGPoint?) {
        guard let p, let s = scene else { hover = -1; tip = nil; return }
        let h = pick(p)
        hover = h
        if h >= 0 && h != selected {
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
        to.zoom = min(4.5, max(1.8, (2 * s.rOut + 240) / (depth * 2.4)))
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
        if i < 0 {
            if panel == .detail { panel = .closed }
            return
        }
        focus[i] = true
        for j in s.adj[i] { focus[j] = true }
        panel = .detail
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
    static let bg = Color(red: 4 / 255, green: 4 / 255, blue: 5 / 255)
    static func warm(_ a: Double, _ k: Double = 0) -> Color {
        Color(red: 1, green: (226 - k * 60) / 255, blue: (186 - k * 110) / 255).opacity(max(0, min(1, a)))
    }

    static func draw(_ ctx: inout GraphicsContext, size: CGSize, now: Double, m: GalaxyModel) {
        m.size = size
        m.advance(now: now)
        let W = size.width, H = size.height
        ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(bg))
        // nebula, slight parallax
        if let neb = GalaxyTextures.nebula {
            let s = max(W, H) * 1.6
            let rect = CGRect(x: -m.cam.yaw * W * 0.12 - (s - W) / 2, y: m.cam.pitch * H * 0.12 - (s - H) / 2, width: s, height: s)
            var l = ctx; l.opacity = 0.45
            l.draw(Image(decorative: neb, scale: 1), in: rect)
        }
        var starPath = Path()
        for st in m.stars {
            let x = ((st.x - m.cam.yaw * 0.05).truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) * W
            let y = ((st.y + m.cam.pitch * 0.05).truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) * H
            starPath.addRect(CGRect(x: x, y: y, width: st.r, height: st.r))
        }
        ctx.fill(starPath, with: .color(.white.opacity(0.28)))
        guard let s = m.scene else { return }

        drawOrbits(&ctx, now: now, m: m, s: s)
        let hole = m.project(0, 0)
        let sel = m.selected

        // faint tree lines: black hole → each galaxy core
        var tree = Path()
        for g in s.groups { tree.move(to: CGPoint(x: hole.x, y: hole.y)); tree.addLine(to: CGPoint(x: m.px[g.hub], y: m.py[g.hub])) }
        ctx.stroke(tree, with: .color(Color(red: 1, green: 220 / 255, blue: 180 / 255).opacity(sel >= 0 ? 0.03 : 0.07)), lineWidth: 0.7)

        // links: fine, white, in 3 groups whose opacity breathes
        let base = min(0.2, 0.11 + (m.cam.zoom - 1) * 0.025) * (sel >= 0 ? 0.3 : 1)
        for b in 0..<3 {
            var p = Path()
            var k = b
            while k < s.edgeA.count {
                let a = s.edgeA[k], c = s.edgeB[k]
                if m.vis[a] && m.vis[c] && s.nodes[a].kind != .moi && s.nodes[c].kind != .moi {
                    p.move(to: CGPoint(x: m.px[a], y: m.py[a])); p.addLine(to: CGPoint(x: m.px[c], y: m.py[c]))
                }
                k += 3
            }
            ctx.stroke(p, with: .color(.white.opacity(base * (0.62 + 0.38 * sin(now * 1.1 + Double(b) * 2.1)))), lineWidth: 0.6)
        }
        // signals
        do {
            var l = ctx; l.blendMode = .plusLighter
            for sg in m.signals where sg.t < 1 && m.vis[sg.a] && m.vis[sg.b] {
                let ax = m.px[sg.a], ay = m.py[sg.a], bx = m.px[sg.b], by = m.py[sg.b]
                let t0 = max(0, sg.t - 0.3)
                let p0 = CGPoint(x: ax + (bx - ax) * t0, y: ay + (by - ay) * t0), p1 = CGPoint(x: ax + (bx - ax) * sg.t, y: ay + (by - ay) * sg.t)
                var p = Path(); p.move(to: p0); p.addLine(to: p1)
                let a = 0.55 * sin(.pi * min(1, sg.t * 1.2))
                l.stroke(p, with: .linearGradient(Gradient(colors: [.white.opacity(0), .white.opacity(a)]), startPoint: p0, endPoint: p1), lineWidth: 1)
            }
        }
        func lit(_ i: Int, _ a: Double, _ w: Double) {
            var p = Path()
            for j in s.adj[i] where m.vis[j] { p.move(to: CGPoint(x: m.px[i], y: m.py[i])); p.addLine(to: CGPoint(x: m.px[j], y: m.py[j])) }
            ctx.stroke(p, with: .color(.white.opacity(a)), lineWidth: w)
        }
        if sel >= 0 { lit(sel, 0.8, 1) }
        if m.hover >= 0 && m.hover != sel { lit(m.hover, 0.4, 0.8) }

        drawPoints(&ctx, now: now, m: m, s: s)
        let bh = drawBlackHole(&ctx, now: now, m: m, open: m.diskOpen)
        drawLabels(&ctx, m: m, s: s, bh: bh)
    }

    // Comets: 5 circles just beyond the galaxy, one turn in 35 to 70 s, continuous trail.
    static func drawOrbits(_ ctx: inout GraphicsContext, now: Double, m: GalaxyModel, s: GalaxyScene) {
        var l = ctx; l.blendMode = .plusLighter
        for k in 0..<5 {
            let r = s.rOut + 50 + Double(k) * 70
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
                l.stroke(p, with: .color(.white.opacity(0.5 * pow(1 - f, 1.8))), style: StrokeStyle(lineWidth: 1.3 - f * 0.7, lineCap: .butt))
            }
            let h = pts[0]
            l.fill(Path(ellipseIn: CGRect(x: h.x - 7, y: h.y - 7, width: 14, height: 14)),
                   with: .radialGradient(Gradient(stops: [.init(color: .white, location: 0), .init(color: .white.opacity(0.5), location: 0.3), .init(color: .white.opacity(0), location: 1)]),
                                         center: h, startRadius: 0, endRadius: 7))
        }
    }

    // Sizes follow the hierarchy: galaxy core 1.6 + 0.28·√memories pt with halo and cross;
    // conversations 0.75 → 1.6 pt; memories 0.55 pt; light cross from 7 links.
    static func drawPoints(_ ctx: inout GraphicsContext, now: Double, m: GalaxyModel, s: GalaxyScene) {
        let W = m.size.width, H = m.size.height, sel = m.selected
        var buckets: [Int: Path] = [:], people: [Int: Path] = [:]
        var crosses = Path()
        for i in s.nodes.indices where m.vis[i] {
            let n = s.nodes[i], x = m.px[i], y = m.py[i]
            if x < -40 || y < -40 || x > W + 40 || y > H + 40 { continue }
            let zf = pow(m.cam.zoom, 0.35) * min(1.6, m.pf[i])
            var a = (n.kind == .projet ? 1 : (n.kind == .conv || n.kind == .personne) ? 0.5 + min(0.4, Double(n.degree) * 0.045) : 0.35)
                * (0.82 + 0.18 * sin(now * 2 + n.phase * 3))
            if sel >= 0 && !m.focus[i] { a *= 0.15 } else if m.inGroup >= 0 && n.group != m.inGroup { a *= 0.3 }
            if i == sel || i == m.hover { a = 1 }
            if n.kind == .projet {
                let count = n.group >= 0 ? Double(s.groups[n.group].count) : 1
                let r = (1.6 + 0.28 * sqrt(count)) * zf
                var l = ctx; l.blendMode = .plusLighter
                l.fill(Path(ellipseIn: CGRect(x: x - r * 6, y: y - r * 6, width: r * 12, height: r * 12)),
                       with: .radialGradient(Gradient(stops: [
                        .init(color: Color(red: 1, green: 246 / 255, blue: 232 / 255).opacity(0.45 * a), location: 0),
                        .init(color: Color(red: 1, green: 236 / 255, blue: 210 / 255).opacity(0.12 * a), location: 0.25),
                        .init(color: Color(red: 1, green: 230 / 255, blue: 200 / 255).opacity(0), location: 1)]),
                                             center: CGPoint(x: x, y: y), startRadius: 0, endRadius: r * 6))
                var c = Path(), L = r * 5
                c.move(to: CGPoint(x: x - L, y: y)); c.addLine(to: CGPoint(x: x + L, y: y))
                c.move(to: CGPoint(x: x, y: y - L * 0.8)); c.addLine(to: CGPoint(x: x, y: y + L * 0.8))
                l.stroke(c, with: .color(Color(red: 1, green: 248 / 255, blue: 236 / 255).opacity(0.4 * a)), lineWidth: 0.8)
                l.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(Color(red: 1, green: 250 / 255, blue: 242 / 255).opacity(a)))
                continue
            }
            let r = ((n.kind == .conv || n.kind == .personne) ? 0.75 + min(0.85, Double(n.degree) * 0.08) : 0.55) * zf
            let key = Int((a * 20).rounded())
            let dot = Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
            if n.kind == .personne { people[key, default: Path()].addPath(dot) } else { buckets[key, default: Path()].addPath(dot) }
            if n.degree >= 7 || i == sel {
                let L = r * 4.5
                crosses.move(to: CGPoint(x: x - L, y: y)); crosses.addLine(to: CGPoint(x: x + L, y: y))
                crosses.move(to: CGPoint(x: x, y: y - L)); crosses.addLine(to: CGPoint(x: x, y: y + L))
            }
            if i == sel {
                ctx.stroke(Path(ellipseIn: CGRect(x: x - r - 5, y: y - r - 5, width: (r + 5) * 2, height: (r + 5) * 2)), with: .color(.white.opacity(0.85)), lineWidth: 1.1)
            }
        }
        for (k, p) in buckets { ctx.fill(p, with: .color(Color(red: 236 / 255, green: 238 / 255, blue: 243 / 255).opacity(Double(k) / 20))) }
        for (k, p) in people { ctx.fill(p, with: .color(Color(red: 1, green: 220 / 255, blue: 180 / 255).opacity(Double(k) / 20))) }
        ctx.stroke(crosses, with: .color(.white.opacity(sel >= 0 ? 0.08 : 0.25)), lineWidth: 0.6)
    }

    // Black hole (you), from the reference video: Gargantua.
    static func drawBlackHole(_ ctx: inout GraphicsContext, now t: Double, m: GalaxyModel, open: Double) -> (x: Double, y: Double, r: Double) {
        let p = m.project(0, 0)
        let bx = p.x, by = p.y, R = 72 * m.scale * p.f
        let W = m.size.width, H = m.size.height
        if bx < -R * 6 || by < -R * 6 || bx > W + R * 6 || by > H + R * 6 { return (bx, by, R) }
        let c = CGPoint(x: bx, y: by)
        do {
            var l = ctx; l.blendMode = .plusLighter
            // halo
            let hr = R * (4.5 + open * 2)
            l.fill(Path(ellipseIn: CGRect(x: bx - hr, y: by - hr, width: hr * 2, height: hr * 2)),
                   with: .radialGradient(Gradient(stops: [
                    .init(color: Color(red: 1, green: 176 / 255, blue: 102 / 255).opacity(0.2 + open * 0.12), location: 0),
                    .init(color: Color(red: 1, green: 140 / 255, blue: 70 / 255).opacity(0.05), location: 0.4),
                    .init(color: .clear, location: 1)]), center: c, startRadius: R * 0.9, endRadius: hr))
            // dust orbiting in the plane of the memory (fast near the hole, slower at the edge)
            var buckets: [Int: Path] = [:]
            for d in m.dust {
                let a = d.a + t * 1.1 * d.s / pow(d.r, 1.5)
                let q = m.project(cos(a) * d.r * 72, sin(a) * d.r * 72)
                let al = (1 - (d.r - 1.5) / 2.2) * (0.2 + d.z * 0.4)
                buckets[Int((al * 10).rounded()), default: Path()].addRect(CGRect(x: q.x, y: q.y, width: 1.1, height: 1.1))
            }
            for (k, path) in buckets { l.fill(path, with: .color(warm(Double(k) / 10, 0.4))) }
        }
        let ry = max(0.035, open)
        drawDiskHalf(&ctx, c: c, R: R, ry: ry, t: t, back: true)
        do {   // lensed rings: the image of the disk bent around the horizon
            var l = ctx; l.blendMode = .plusLighter
            for a in m.arcs {
                let a0 = a.a0 + t * a.sp, seg = 10
                let w = a.w * min(2.2, max(0.7, R / 40))
                for k in 0..<seg {
                    let s0 = a0 + a.len * Double(k) / Double(seg), s1 = a0 + a.len * Double(k + 1) / Double(seg), mid = (s0 + s1) / 2
                    let dop = 0.35 + 0.65 * (0.5 + 0.5 * cos(mid - .pi))
                    var p = Path()
                    p.addArc(center: c, radius: R * a.r, startAngle: .radians(s0), endAngle: .radians(s1), clockwise: false)
                    l.stroke(p, with: .color(warm(a.al * dop * sin(.pi * (Double(k) + 0.5) / Double(seg)) * (1 - open * 0.55), (a.r - 1.06) / 0.42 * 0.8)),
                             style: StrokeStyle(lineWidth: w, lineCap: .butt))
                }
            }
        }
        // horizon: very dark brown, not pure black
        ctx.fill(Path(ellipseIn: CGRect(x: bx - R, y: by - R, width: R * 2, height: R * 2)),
                 with: .radialGradient(Gradient(stops: [
                    .init(color: Color(red: 13 / 255, green: 10 / 255, blue: 8 / 255), location: 0),
                    .init(color: Color(red: 22 / 255, green: 16 / 255, blue: 11 / 255), location: 0.75),
                    .init(color: Color(red: 42 / 255, green: 27 / 255, blue: 16 / 255), location: 1)]),
                                      center: CGPoint(x: bx - R * 0.15, y: by - R * 0.1), startRadius: 0, endRadius: R))
        do {
            var l = ctx; l.blendMode = .plusLighter
            l.stroke(Path(ellipseIn: CGRect(x: bx - R * 1.02, y: by - R * 1.02, width: R * 2.04, height: R * 2.04)),
                     with: .color(Color(red: 1, green: 240 / 255, blue: 215 / 255).opacity(0.85)), lineWidth: max(1, R * 0.035))
            l.stroke(Path(ellipseIn: CGRect(x: bx - R * 0.9, y: by - R * 0.9, width: R * 1.8, height: R * 1.8)),
                     with: .color(Color(red: 1, green: 236 / 255, blue: 210 / 255).opacity(0.3)),
                     style: StrokeStyle(lineWidth: 0.8, dash: [3, 5], dashPhase: -t * 6))
        }
        drawDiskHalf(&ctx, c: c, R: R, ry: ry, t: t, back: false)
        // the horizon stays dark: the part of the disk passing in front of it is only a veil
        var veil = Path()
        veil.addArc(center: c, radius: R * 0.99, startAngle: .zero, endAngle: .radians(.pi), clockwise: false)
        veil.closeSubpath()
        ctx.fill(veil, with: .linearGradient(Gradient(stops: [
            .init(color: Color(red: 15 / 255, green: 11 / 255, blue: 8 / 255).opacity(0.94), location: 0),
            .init(color: Color(red: 15 / 255, green: 11 / 255, blue: 8 / 255).opacity(0.85), location: 0.7),
            .init(color: Color(red: 15 / 255, green: 11 / 255, blue: 8 / 255).opacity(0.45), location: 1)]),
                                             startPoint: c, endPoint: CGPoint(x: bx, y: by + R)))
        do {   // flare on the left
            var l = ctx; l.blendMode = .plusLighter
            let fc = CGPoint(x: bx - R, y: by)
            l.fill(Path(ellipseIn: CGRect(x: fc.x - R * 1.3, y: fc.y - R * 1.3, width: R * 2.6, height: R * 2.6)),
                   with: .radialGradient(Gradient(stops: [
                    .init(color: Color(red: 1, green: 252 / 255, blue: 245 / 255).opacity(0.7), location: 0),
                    .init(color: Color(red: 1, green: 214 / 255, blue: 160 / 255).opacity(0.22), location: 0.3),
                    .init(color: .clear, location: 1)]), center: fc, startRadius: 0, endRadius: R * 1.3))
        }
        return (bx, by, R)
    }

    static func drawDiskHalf(_ ctx: inout GraphicsContext, c: CGPoint, R: Double, ry: Double, t: Double, back: Bool) {
        let clip = back ? CGRect(x: c.x - R * 5, y: c.y - R * 5, width: R * 10, height: R * 5)
                        : CGRect(x: c.x - R * 5, y: c.y, width: R * 10, height: R * 5)
        if let tex = GalaxyTextures.disk {
            var l = ctx
            l.clip(to: Path(clip))
            l.blendMode = .plusLighter
            l.opacity = min(0.85, 0.5 + ry * 0.7)
            l.translateBy(x: c.x, y: c.y)
            l.rotate(by: .radians(-0.03))
            l.scaleBy(x: 1, y: ry)
            l.rotate(by: .radians(t * 0.08))
            let k = R / GalaxyTextures.diskR0, S = GalaxyTextures.diskSize * k
            l.draw(Image(decorative: tex, scale: 1), in: CGRect(x: -S / 2, y: -S / 2, width: S, height: S))
        }
        if ry < 0.2 {   // almost closed: the edge shines as a thin band
            var l = ctx
            l.clip(to: Path(clip))
            l.blendMode = .plusLighter
            l.opacity = (0.2 - ry) / 0.2
            l.translateBy(x: c.x, y: c.y)
            l.rotate(by: .radians(-0.03))
            let L = R * 3.7
            l.fill(Path(CGRect(x: -L, y: back ? -R * 0.06 : 0, width: 2 * L, height: R * 0.06)),
                   with: .linearGradient(Gradient(stops: [
                    .init(color: Color(red: 1, green: 150 / 255, blue: 80 / 255).opacity(0), location: 0),
                    .init(color: Color(red: 1, green: 214 / 255, blue: 160 / 255).opacity(0.55), location: 0.25),
                    .init(color: Color(red: 1, green: 250 / 255, blue: 240 / 255), location: 0.42),
                    .init(color: Color(red: 1, green: 226 / 255, blue: 186 / 255).opacity(0.8), location: 0.58),
                    .init(color: Color(red: 1, green: 170 / 255, blue: 95 / 255).opacity(0.3), location: 0.82),
                    .init(color: Color(red: 1, green: 140 / 255, blue: 70 / 255).opacity(0), location: 1)]),
                                         startPoint: CGPoint(x: -L, y: 0), endPoint: CGPoint(x: L, y: 0)))
        }
        do {   // left side brighter (Doppler)
            var l = ctx
            l.clip(to: Path(clip))
            l.blendMode = .plusLighter
            l.translateBy(x: c.x, y: c.y)
            l.scaleBy(x: 1, y: max(ry, 0.06))
            var ring = Path(ellipseIn: CGRect(x: -R * 3.6, y: -R * 3.6, width: R * 7.2, height: R * 7.2))
            ring.addEllipse(in: CGRect(x: -R * 1.35, y: -R * 1.35, width: R * 2.7, height: R * 2.7))
            l.fill(ring, with: .radialGradient(Gradient(stops: [
                .init(color: Color(red: 1, green: 244 / 255, blue: 228 / 255).opacity(0.26), location: 0),
                .init(color: Color(red: 1, green: 200 / 255, blue: 140 / 255).opacity(0), location: 1)]),
                                                 center: CGPoint(x: -R * 1.3, y: 0), startRadius: 0, endRadius: R * 2.4),
                   style: FillStyle(eoFill: true))
        }
    }

    // Names: from afar only the galaxies (under their core: name + "N memories"), moved or hidden if
    // they overlap; closer, at most 18 titles, never on top of each other.
    static func drawLabels(_ ctx: inout GraphicsContext, m: GalaxyModel, s: GalaxyScene, bh: (x: Double, y: Double, r: Double)) {
        m.labelRects = []
        var taken: [CGRect] = [CGRect(x: bh.x - bh.r * 3.8, y: bh.y - bh.r * 1.6, width: bh.r * 7.6, height: bh.r * 3.4)]
        func free(_ r: CGRect) -> Bool {
            if taken.contains(where: { $0.intersects(r) }) { return false }
            taken.append(r); return true
        }
        pill(&ctx, at: CGPoint(x: bh.x, y: bh.y + bh.r * 1.9), text: String(localized: "hub.memory.galaxy.you"))
        let sel = m.selected
        if m.inGroup < 0 || m.cam.zoom < 2.2 {
            for gi in s.groups.indices.sorted(by: { s.groups[$0].count > s.groups[$1].count }) {
                let g = s.groups[gi], i = g.hub
                guard m.vis[i] else { continue }
                let alpha = sel >= 0 ? 0.35 : (m.inGroup >= 0 && m.inGroup != gi ? 0.4 : 1)
                let name = ctx.resolve(Text(g.name).font(.system(size: 12.5, weight: .semibold)).foregroundColor(Color(red: 236 / 255, green: 238 / 255, blue: 242 / 255).opacity(alpha)))
                let count = ctx.resolve(Text(String(format: String(localized: "hub.memory.galaxy.memories"), g.count))
                    .font(.system(size: 10.5)).foregroundColor(Color(red: 200 / 255, green: 204 / 255, blue: 210 / 255).opacity(0.6 * alpha)))
                let w = max(name.measure(in: CGSize(width: 600, height: 40)).width, 70) + 12, h = 32.0
                let x = m.px[i], y0 = m.py[i] + 16
                guard let y = [0.0, 1, -2, 2, 3].map({ y0 + $0 * 20 }).first(where: { free(CGRect(x: x - w / 2, y: $0 - 4, width: w, height: h)) }) else { continue }
                ctx.draw(name, at: CGPoint(x: x, y: y + 4), anchor: .center)
                ctx.draw(count, at: CGPoint(x: x, y: y + 18), anchor: .center)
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
                let t = ctx.resolve(Text(s.nodes[i].label).font(.system(size: 11, weight: .medium)).foregroundColor(Color(red: 220 / 255, green: 224 / 255, blue: 230 / 255).opacity(a)))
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

private struct GalaxyChrome: View {
    @ObservedObject var model: GalaxyModel

    var body: some View {
        ZStack {
            VStack {
                HStack(alignment: .top) {
                    if model.inGroup >= 0 {
                        Button { model.leaveGroup() } label: { Text(verbatim: "← " + String(localized: "hub.memory.galaxy.back")).modifier(GlassCapsule()) }
                            .buttonStyle(.plain)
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
                }
                .overlay(alignment: .top) {
                    Button { model.dashboard.toggle() } label: { Text(String(localized: "hub.memory.galaxy.home")).modifier(GlassCapsule()) }
                        .buttonStyle(.plain)
                }
                Spacer()
                controls
            }
            .padding(16)

            if model.panel != .closed {
                HStack { Spacer(); GalaxySidePanel(model: model).frame(width: 360) }
                    .padding(.top, 58).padding([.trailing, .bottom], 16)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
            if model.dashboard {
                GalaxyDashboard(model: model)
                    .padding(.top, 54).padding(.horizontal, 20).padding(.bottom, 64)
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
    }

    private func icon(_ symbol: String, _ help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(red: 201 / 255, green: 205 / 255, blue: 211 / 255))
                .frame(width: 34, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(help)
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
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(red: 16 / 255, green: 17 / 255, blue: 20 / 255).opacity(0.82)))
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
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

    var body: some View {
        let n = s.nodes[i]
        let group = n.group >= 0 ? s.groups[n.group].name : ""
        let kids = s.adj[i].filter { s.nodes[$0].kind.isElement && s.nodes[$0].parentConv == i }
        let related = s.adj[i].filter { s.nodes[$0].kind == .conv || s.nodes[$0].kind == .personne }.prefix(8)
        VStack(alignment: .leading, spacing: 10) {
            Text(n.kind.title.uppercased())
                .font(.system(size: 10, weight: .bold)).tracking(1.1).foregroundColor(HubTheme.body)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Color.white.opacity(0.09)))
            Text(n.label).font(.system(size: 19, weight: .bold)).fixedSize(horizontal: false, vertical: true)
            Text(galaxyMeta(n, s)).font(.system(size: 11.5)).foregroundColor(HubTheme.secondary)
            if n.kind == .conv || n.kind.isElement {
                Button { model.openSelected() } label: {
                    Text(n.kind.isElement ? String(localized: "hub.memory.galaxy.see-conv")
                         : model.resumeCopied ? String(localized: "hub.memory.show.resume.copied")
                         : (model.detail?.lien.isEmpty == false ? String(localized: "hub.memory.show.open-claude") + " ↗" : String(localized: "hub.memory.show.resume")))
                        .font(.system(size: 12)).foregroundColor(HubTheme.body)
                        .padding(.horizontal, 11).padding(.vertical, 6)
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.white.opacity(0.09)))
                }
                .buttonStyle(.plain)
            }
            if n.kind == .projet {
                Text(String(format: String(localized: "hub.memory.galaxy.memories"), n.group >= 0 ? s.groups[n.group].count : 0))
                    .font(.system(size: 12.5)).foregroundColor(Color(red: 195 / 255, green: 199 / 255, blue: 206 / 255))
            } else if n.kind == .personne {
                Text(String(format: String(localized: "hub.memory.galaxy.person-summary"), s.adj[i].filter { s.nodes[$0].kind == .conv }.count, group))
                    .font(.system(size: 12.5)).foregroundColor(Color(red: 195 / 255, green: 199 / 255, blue: 206 / 255))
            } else if n.kind.isElement, n.parentConv >= 0 {
                Text(String(format: String(localized: "hub.memory.galaxy.element-from"), s.nodes[n.parentConv].label))
                    .font(.system(size: 12.5)).foregroundColor(Color(red: 195 / 255, green: 199 / 255, blue: 206 / 255))
            }
            if !kids.isEmpty {
                Text(String(localized: "hub.memory.show.elements")).font(.system(size: 12.5, weight: .semibold)).padding(.top, 6)
                ForEach(kids.prefix(6), id: \.self) { k in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(s.nodes[k].kind.title).font(.system(size: 10, weight: .bold)).foregroundColor(HubTheme.body)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color.white.opacity(0.09)))
                        Text(s.nodes[k].label).font(.system(size: 12.5)).foregroundColor(Color(red: 195 / 255, green: 199 / 255, blue: 206 / 255))
                    }
                }
            }
            if !related.isEmpty {
                Text(String(localized: "hub.memory.show.related")).font(.system(size: 12.5, weight: .semibold)).padding(.top, 6)
                HubWrap(spacing: 6) {
                    ForEach(Array(related), id: \.self) { j in
                        Button { model.selectAndFly(j) } label: {
                            Text(s.nodes[j].label).font(.system(size: 12)).underline(color: .white.opacity(0.35)).foregroundColor(HubTheme.text)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color(red: 13 / 255, green: 14 / 255, blue: 17 / 255).opacity(0.92)))
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.white.opacity(0.09)))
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
