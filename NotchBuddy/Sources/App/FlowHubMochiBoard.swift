#if !APPSTORE
import AppKit
import SwiftUI

// MARK: - The outfit composer
//
// A Mochis agent wears a hat and a face accessory (glasses, monocle, scarf, bow), drawn in code
// like every outfit. brain keeps them as one name: "captainHat+sunglasses".

struct MochiOutfitComposer: View {
    let color: String
    @Binding var outfit: String
    /// Two menus (the editor) instead of the two grids (the creator)
    var compact = false

    private var parts: (head: Outfit, face: Outfit) { Outfit.mochiParts(outfit) }

    static let heads: [Outfit] = [.none, .partyHat, .beanie, .crown, .headlamp, .hardHat, .knightHelm, .deerstalker,
                                  .captainHat, .headset, .aviator, .gardenHat]
    static let faces: [Outfit] = [.none] + Outfit.faceItems

    var body: some View {
        if compact {
            HStack(spacing: 14) {
                menu(String(localized: "hub.mochis.outfit-head"), Self.heads, parts.head) { setHead($0) }
                menu(String(localized: "hub.mochis.outfit-face"), Self.faces, parts.face) { setFace($0) }
                Spacer(minLength: 0)
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                HubLabel(String(localized: "hub.mochis.outfit-head"))
                grid(Self.heads, picked: parts.head) { setHead($0) } preview: { Outfit.mochiRaw(head: $0, face: parts.face) }
                HubLabel(String(localized: "hub.mochis.outfit-face"))
                grid(Self.faces, picked: parts.face) { setFace($0) } preview: { Outfit.mochiRaw(head: parts.head, face: $0) }
            }
        }
    }

    private func setHead(_ o: Outfit) { outfit = Outfit.mochiRaw(head: o, face: parts.face) }
    private func setFace(_ o: Outfit) { outfit = Outfit.mochiRaw(head: parts.head, face: o) }

    private func menu(_ title: String, _ items: [Outfit], _ picked: Outfit, set: @escaping (Outfit) -> Void) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
            Picker("", selection: Binding(get: { picked }, set: set)) {
                ForEach(items, id: \.rawValue) { o in Text(o.displayName).tag(o) }
            }
            .labelsHidden()
            .fixedSize()
        }
    }

    private func grid(_ items: [Outfit], picked: Outfit, set: @escaping (Outfit) -> Void,
                      preview: @escaping (Outfit) -> String) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(78), spacing: 8), count: 6), alignment: .leading, spacing: 8) {
            ForEach(items, id: \.rawValue) { o in
                let on = picked == o
                Button { withAnimation(.easeOut(duration: 0.15)) { set(o) } } label: {
                    VStack(spacing: 4) {
                        HubLiveMochi(color: color, size: 30, state: .idle, look: preview(o))
                            .frame(width: 40, height: 36)
                        Text(o.displayName)
                            .font(.system(size: 9.5, weight: .medium))
                            .foregroundColor(on ? HubTheme.text : HubTheme.secondary)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .frame(width: 78, height: 68)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(on ? Color(hex: color).opacity(0.16) : HubTheme.card))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(on ? Color(hex: color).opacity(0.7) : HubTheme.line))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

// MARK: - The status board
//
// Asleep / At work / Waiting for your OK / Done today: each Mochi sits in the column of what it's
// doing now, and slides to the next one as it changes (the page reads them again every few
// seconds while the board shows).

enum MochiBoardColumn: String, CaseIterable, Identifiable {
    case asleep, working, waiting, done
    var id: String { rawValue }

    var title: String {
        switch self {
        case .asleep:  return String(localized: "hub.mochis.board-asleep")
        case .working: return String(localized: "hub.mochis.board-working")
        case .waiting: return String(localized: "hub.mochis.board-waiting")
        case .done:    return String(localized: "hub.mochis.board-done")
        }
    }

    var symbol: String {
        switch self {
        case .asleep:  return "moon.zzz"
        case .working: return "bolt.fill"
        case .waiting: return "hand.raised.fill"
        case .done:    return "checkmark.circle.fill"
        }
    }

    var color: Color {
        switch self {
        case .asleep:  return HubTheme.muted
        case .working: return Color(hex: "#3B9EFF")
        case .waiting: return HubTheme.accent
        case .done:    return HubTheme.green
        }
    }

    static func of(_ m: BrainMochi, busy: Bool) -> MochiBoardColumn {
        if busy || m.running { return .working }
        if !(m.waiting ?? []).isEmpty { return .waiting }
        if !(m.today ?? []).isEmpty { return .done }
        return .asleep
    }
}

struct MochiBoardView: View {
    let mochis: [BrainMochi]
    let busy: Set<String>
    let open: (BrainMochi) -> Void
    @Namespace private var board

    private var signature: String {
        mochis.map { "\($0.id):\(MochiBoardColumn.of($0, busy: busy.contains($0.id)).rawValue)" }.joined(separator: ",")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            ForEach(MochiBoardColumn.allCases) { col in
                let here = mochis.filter { MochiBoardColumn.of($0, busy: busy.contains($0.id)) == col }
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 7) {
                        Image(systemName: col.symbol).font(.system(size: 11, weight: .bold)).foregroundColor(col.color)
                        Text(col.title.uppercased(with: .current))
                            .font(.system(size: 11, weight: .bold))
                            .tracking(1)
                            .foregroundColor(HubTheme.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text(verbatim: "\(here.count)")
                            .font(.system(size: 10.5, weight: .bold, design: .rounded))
                            .foregroundColor(HubTheme.muted)
                    }
                    .padding(.horizontal, 4)
                    ForEach(here) { m in
                        card(m, col)
                            .matchedGeometryEffect(id: m.id, in: board)
                    }
                    if here.isEmpty {
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(HubTheme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                            .frame(height: 64)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .top)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.025)))
            }
        }
        .animation(.spring(response: 0.55, dampingFraction: 0.82), value: signature)
    }

    private func card(_ m: BrainMochi, _ col: MochiBoardColumn) -> some View {
        let state: BotState = col == .working ? .working : col == .waiting ? .approval : col == .done ? (m.last?.status == "error" ? .error : .finished) : (m.enabled ? .idle : .sleeping)
        return Button { open(m) } label: {
            HStack(spacing: 10) {
                HubLiveMochi(color: m.color, size: 28, state: state, look: m.outfit)
                    .frame(width: 34, height: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: m.name).font(.system(size: 12.5, weight: .bold)).lineLimit(1)
                    Text(detail(m, col))
                        .font(.system(size: 11))
                        .foregroundColor(HubTheme.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color(hex: m.color).opacity(0.25)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func detail(_ m: BrainMochi, _ col: MochiBoardColumn) -> String {
        switch col {
        case .waiting:
            return (m.waiting?.first).map { HubMochisTeamPage.proposalText($0) } ?? ""
        case .done, .working:
            return MochiStatusText.short(m, busy: col == .working)
        case .asleep:
            if !m.enabled { return String(localized: "hub.mochis.place-paused") }
            if let next = m.next, let d = MochiDates.parse(next) { return d.formatted(.relative(presentation: .named)) }
            return HubMochisTeamPage.startText(m)
        }
    }
}

// MARK: - Where it reports

/// The notch, the iPhone, Telegram, WhatsApp: a lit chip reports there (brain keeps the others in `quiet`).
struct MochiChannelsField: View {
    @Binding var quiet: [String]

    static let channels: [(id: String, symbol: String, title: String)] = [
        ("notch", "macbook", String(localized: "hub.mochis.channel-notch")),
        ("phone", "iphone", "iPhone"),
        ("telegram", "paperplane", "Telegram"),
        ("whatsapp", "message", "WhatsApp"),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                ForEach(Self.channels, id: \.id) { c in
                    let on = !quiet.contains(c.id)
                    Button {
                        withAnimation(.easeOut(duration: 0.12)) {
                            if on { quiet.append(c.id) } else { quiet.removeAll { $0 == c.id } }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: on ? "checkmark" : c.symbol).font(.system(size: 10.5, weight: .bold))
                            Text(verbatim: c.title).font(.system(size: 12, weight: .semibold))
                        }
                        .foregroundColor(on ? HubTheme.onAccent : HubTheme.secondary)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Capsule().fill(on ? HubTheme.accent : Color.white.opacity(0.05)))
                        .overlay(Capsule().strokeBorder(on ? Color.clear : Color.white.opacity(0.1)))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            Text(String(localized: "hub.mochis.channels-detail"))
                .font(.system(size: 11.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Its tools: the services it may read
//
// A Mochi can be given what Coucou already knows of your services (GitHub, Stripe, Vercel,
// Resend, Cal.com, n8n, Notion, Crypto, Mail): Coucou writes a short summary of the ones a Mochi
// was given (MochiServiceFeed), and brain adds it to that Mochi's instructions. No key ever
// reaches brain, nothing is sent anywhere else.

enum MochiService: String, CaseIterable, Identifiable {
    case github, stripe, vercel, resend, calcom, n8n, notion, crypto, mail, instagram, x, youtube
    var id: String { rawValue }

    var name: String {
        switch self {
        case .github: return "GitHub"
        case .stripe: return "Stripe"
        case .vercel: return "Vercel"
        case .resend: return "Resend"
        case .calcom: return "Cal.com"
        case .n8n:    return "n8n"
        case .notion: return "Notion"
        case .crypto: return "Crypto"
        case .mail:   return "Mail"
        case .instagram: return "Instagram"
        case .x:      return "X"
        case .youtube: return "YouTube"
        }
    }

    var symbol: String {
        switch self {
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .stripe: return "creditcard"
        case .vercel: return "triangle.fill"
        case .resend: return "paperplane"
        case .calcom: return "calendar"
        case .n8n:    return "point.3.connected.trianglepath.dotted"
        case .notion: return "doc.text"
        case .crypto: return "bitcoinsign.circle"
        case .mail:   return "envelope"
        case .instagram: return "camera"
        case .x:      return "xmark"
        case .youtube: return "play.rectangle"
        }
    }

    /// The pill whose data it reads (PillCatalog)
    var pillId: String { "integration_\(rawValue)" }
}

struct MochiServicesField: View {
    @Binding var services: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HubWrap(spacing: 6) {
                ForEach(MochiService.allCases) { s in
                    let on = services.contains(s.rawValue)
                    Button {
                        withAnimation(.easeOut(duration: 0.12)) {
                            if on { services.removeAll { $0 == s.rawValue } } else { services.append(s.rawValue) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: on ? "checkmark" : s.symbol).font(.system(size: 10.5, weight: .bold))
                            Text(verbatim: s.name).font(.system(size: 12, weight: .semibold))
                        }
                        .foregroundColor(on ? HubTheme.onAccent : HubTheme.secondary)
                        .padding(.horizontal, 10)
                        .frame(height: 28)
                        .background(Capsule().fill(on ? HubTheme.accent : Color.white.opacity(0.05)))
                        .overlay(Capsule().strokeBorder(on ? Color.clear : Color.white.opacity(0.1)))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            Text(String(localized: "hub.mochis.services-detail"))
                .font(.system(size: 11.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
#endif
