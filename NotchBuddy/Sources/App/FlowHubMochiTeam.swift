#if !APPSTORE
import AppKit
import SwiftUI

// Mochis › Team, the way it's laid out: what waits for you first, then the Mochis grouped by what
// wakes them up (a time, GitHub, a mail, a watch, a click), as tiles, as the list, or as today's
// day. A click on a Mochi opens its sheet: its runs, what it cost, when it wakes next.

/// What wakes a Mochi up: the groups of the Team page.
enum MochiWake: String, CaseIterable, Identifiable {
    case schedule, github, after, mail, watch, manual
    var id: String { rawValue }

    static let githubTriggers: Set<String> = ["issue-label", "ci-failed", "pr-opened", "issue-opened"]

    init(_ m: BrainMochi) {
        if m.kind == "mail" { self = .mail }
        else if m.kind == "watch" || m.on == "watch" { self = .watch }
        else if Self.githubTriggers.contains(m.on ?? "") { self = .github }
        else if m.on == "after" { self = .after }
        else if m.schedule != "manual" { self = .schedule }
        else { self = .manual }
    }

    var title: String {
        switch self {
        case .schedule: return String(localized: "hub.mochis.wake-schedule")
        case .github:   return String(localized: "hub.mochis.wake-github")
        case .after:    return String(localized: "hub.mochis.wake-after")
        case .mail:     return String(localized: "hub.mochis.wake-mail")
        case .watch:    return String(localized: "hub.mochis.wake-watch")
        case .manual:   return String(localized: "hub.mochis.wake-manual")
        }
    }

    var detail: String {
        switch self {
        case .schedule: return String(localized: "hub.mochis.wake-schedule-detail")
        case .github:   return String(localized: "hub.mochis.wake-github-detail")
        case .after:    return String(localized: "hub.mochis.wake-after-detail")
        case .mail:     return String(localized: "hub.mochis.wake-mail-detail")
        case .watch:    return String(localized: "hub.mochis.wake-watch-detail")
        case .manual:   return String(localized: "hub.mochis.wake-manual-detail")
        }
    }

    var symbol: String {
        switch self {
        case .schedule: return "alarm"
        case .github:   return "arrow.triangle.branch"
        case .after:    return "arrow.turn.down.right"
        case .mail:     return "envelope"
        case .watch:    return "eye"
        case .manual:   return "hand.tap"
        }
    }
}

/// Tiles, list or day: how the team is shown (kept between launches).
enum MochiTeamLayout: String, CaseIterable {
    case tiles, list, board, day

    var symbol: String {
        switch self {
        case .tiles: return "square.grid.2x2"
        case .list:  return "list.bullet"
        case .board: return "rectangle.split.3x1"
        case .day:   return "clock"
        }
    }

    var help: String {
        switch self {
        case .tiles: return String(localized: "hub.mochis.layout-tiles")
        case .list:  return String(localized: "hub.mochis.layout-list")
        case .board: return String(localized: "hub.mochis.layout-board")
        case .day:   return String(localized: "hub.mochis.layout-day")
        }
    }
}

enum MochiDates {
    static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    /// Where a schedule wakes the Mochi today (nil when it doesn't today).
    static func slotToday(_ schedule: String, now: Date = Date()) -> Date? {
        let parts = schedule.lowercased().split(separator: " ").map(String.init)
        let cal = Calendar.current
        let weekday = cal.component(.weekday, from: now)   // 1 = Sunday
        let time: String
        switch parts.first ?? "" {
        case "daily" where parts.count == 2:
            time = parts[1]
        case "weekdays" where parts.count == 2:
            guard (2...6).contains(weekday) else { return nil }
            time = parts[1]
        case "weekly" where parts.count == 3:
            guard let d = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].firstIndex(of: parts[1]), d + 1 == weekday else { return nil }
            time = parts[2]
        default:
            return nil
        }
        let hm = time.split(separator: ":").compactMap { Int($0) }
        guard hm.count == 2 else { return nil }
        return cal.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: now)
    }
}

// MARK: - The bar above the team

struct MochiTeamBar: View {
    let mochis: [BrainMochi]
    @Binding var layout: MochiTeamLayout

    var body: some View {
        HStack(spacing: 12) {
            Text(summary)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundColor(HubTheme.secondary)
            Spacer(minLength: 8)
            HStack(spacing: 2) {
                ForEach(MochiTeamLayout.allCases, id: \.rawValue) { l in
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) { layout = l }
                    } label: {
                        Image(systemName: l.symbol)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(layout == l ? HubTheme.text : HubTheme.muted)
                            .frame(width: 32, height: 26)
                            .background(RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(layout == l ? Color.white.opacity(0.1) : Color.clear))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(l.help)
                    .accessibilityLabel(l.help)
                }
            }
            .padding(3)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(HubTheme.line))
        }
    }

    private var summary: String {
        var parts = [String(format: String(localized: "hub.mochis.count %lld"), mochis.count),
                     String(format: String(localized: "hub.mochis.count-on %lld"), mochis.filter(\.enabled).count)]
        let cloud = mochis.filter { $0.cloud == true }.count
        if cloud > 0 { parts.append(String(format: String(localized: "hub.mochis.count-cloud %lld"), cloud)) }
        return parts.joined(separator: " · ")
    }
}

/// How the team is grouped: by what wakes them, or by where they run.
enum MochiGrouping: String, CaseIterable {
    case wake, place

    var title: String {
        switch self {
        case .wake:  return String(localized: "hub.mochis.group-wake")
        case .place: return String(localized: "hub.mochis.group-place")
        }
    }
}

/// Where a Mochi runs: on this Mac, in the Cloud, or nowhere for now.
enum MochiPlace: String, CaseIterable, Identifiable {
    case mac, cloud, paused
    var id: String { rawValue }

    init(_ m: BrainMochi) {
        if !m.enabled { self = .paused }
        else if m.cloud == true { self = .cloud }
        else { self = .mac }
    }

    var title: String {
        switch self {
        case .mac:    return String(localized: "hub.mochis.place-mac")
        case .cloud:  return String(localized: "hub.mochis.place-cloud")
        case .paused: return String(localized: "hub.mochis.place-paused")
        }
    }

    var detail: String {
        switch self {
        case .mac:    return String(localized: "hub.mochis.place-mac-detail")
        case .cloud:  return String(localized: "hub.mochis.place-cloud-detail")
        case .paused: return String(localized: "hub.mochis.place-paused-detail")
        }
    }

    var symbol: String {
        switch self {
        case .mac:    return "laptopcomputer"
        case .cloud:  return "cloud"
        case .paused: return "pause.circle"
        }
    }
}

/// One group of the team, whatever it's grouped by.
struct MochiGroup: Identifiable {
    let id: String
    let title: String
    let detail: String
    let symbol: String
    let mochis: [BrainMochi]
}

/// A group's title: what it is, and how many.
struct MochiWakeHeader: View {
    let title: String
    let detail: String
    let symbol: String
    let count: Int

    init(wake: MochiWake, count: Int) {
        self.init(title: wake.title, detail: wake.detail, symbol: wake.symbol, count: count)
    }

    init(title: String, detail: String, symbol: String, count: Int) {
        self.title = title; self.detail = detail; self.symbol = symbol; self.count = count
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol)
                .font(.system(size: 11.5, weight: .bold))
                .foregroundColor(HubTheme.muted)
            HubLabel(title)
            Text(verbatim: "\(count)")
                .font(.system(size: 11, weight: .bold))
                .foregroundColor(HubTheme.muted)
            Text(detail)
                .font(.system(size: 12))
                .foregroundColor(HubTheme.muted)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.top, 4)
    }
}

/// A category of Mochis, as a pill above the cards.
struct MochiCategory: Identifiable, Equatable {
    let id: String
    let title: String
    let symbol: String
    let count: Int
    /// A team's colour, for its dot
    var tint: String? = nil
}

/// The pills above the cards: All, then each category. A tap shows only that one; the orange
/// capsule slides to the pill picked.
struct MochiCategoryPills: View {
    let categories: [MochiCategory]
    @Binding var selection: String
    @Namespace private var pill

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(categories) { c in
                    MochiCategoryPill(category: c, selected: selection == c.id, namespace: pill) {
                        withAnimation(.spring(response: 0.35, dampingFraction: 0.78)) { selection = c.id }
                    }
                }
            }
            .padding(.vertical, 3)
            .padding(.horizontal, 2)
        }
    }
}

private struct MochiCategoryPill: View {
    let category: MochiCategory
    let selected: Bool
    let namespace: Namespace.ID
    let action: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: category.symbol)
                    .font(.system(size: category.tint == nil ? 11 : 7, weight: .bold))
                    .foregroundColor(category.tint.map { selected ? HubTheme.onAccent : Color(hex: $0) })
                Text(category.title)
                    .font(.system(size: 12.5, weight: .semibold))
                Text(verbatim: "\(category.count)")
                    .font(.system(size: 10.5, weight: .bold, design: .rounded))
                    .padding(.horizontal, 6)
                    .frame(minWidth: 18, minHeight: 17)
                    .background(Capsule().fill(selected ? Color.black.opacity(0.18) : Color.white.opacity(0.08)))
            }
            .foregroundColor(selected ? HubTheme.onAccent : (hover ? HubTheme.text : HubTheme.secondary))
            .padding(.horizontal, 12)
            .frame(height: 32)
            .background {
                if selected {
                    Capsule().fill(HubTheme.accent)
                        .matchedGeometryEffect(id: "selected", in: namespace)
                        .shadow(color: HubTheme.accent.opacity(0.35), radius: 8, y: 2)
                } else {
                    Capsule().fill(Color.white.opacity(hover ? 0.1 : 0.05))
                }
            }
            .overlay(Capsule().strokeBorder(selected ? Color.clear : Color.white.opacity(hover ? 0.16 : 0.08)))
            .contentShape(Capsule())
        }
        .buttonStyle(MochiPillPressStyle())
        .scaleEffect(hover && !selected ? 1.04 : 1)
        .animation(.spring(response: 0.25, dampingFraction: 0.7), value: hover)
        .onHover { hover = $0 }
    }
}

/// A pill pressed in, then back with a little bounce.
struct MochiPillPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

/// The search field next to the pills.
struct MochiSearchField: View {
    @Binding var query: String

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundColor(HubTheme.muted)
            TextField(String(localized: "hub.mochis.search"), text: $query)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
        }
        .padding(.horizontal, 10)
        .frame(width: 200, height: 32)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.08)))
    }
}

enum MochiCategories {
    /// All, what wakes them (the ones there are), then the Cloud and the paused ones.
    static func team(_ mochis: [BrainMochi]) -> [MochiCategory] {
        var out = [MochiCategory(id: "all", title: String(localized: "hub.mochis.filter-all"), symbol: "square.grid.2x2", count: mochis.count)]
        for w in MochiWake.allCases {
            let n = mochis.filter { MochiWake($0) == w }.count
            if n > 0 { out.append(MochiCategory(id: w.rawValue, title: w.title, symbol: w.symbol, count: n)) }
        }
        // the teams, each with its colour
        let teams = Set(mochis.compactMap(\.team).filter { !$0.isEmpty }).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
        for t in teams {
            out.append(MochiCategory(id: "team:" + t, title: t, symbol: "circle.fill",
                                     count: mochis.filter { $0.team == t }.count, tint: MochiTeams.color(t)))
        }
        let cloud = mochis.filter { $0.cloud == true }.count
        if cloud > 0 { out.append(MochiCategory(id: "cloud", title: String(localized: "hub.mochis.place-cloud"), symbol: "cloud", count: cloud)) }
        let off = mochis.filter { !$0.enabled }.count
        if off > 0 { out.append(MochiCategory(id: "off", title: String(localized: "hub.mochis.place-paused"), symbol: "pause.circle", count: off)) }
        return out
    }

    static func apply(_ mochis: [BrainMochi], category: String, query: String) -> [BrainMochi] {
        var list: [BrainMochi]
        switch category {
        case "all":   list = mochis
        case "cloud": list = mochis.filter { $0.cloud == true }
        case "off":   list = mochis.filter { !$0.enabled }
        case let c where c.hasPrefix("team:"):
            list = mochis.filter { $0.team == String(c.dropFirst(5)) }
        default:      list = mochis.filter { MochiWake($0).rawValue == category }
        }
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return list }
        return list.filter { m in
            m.name.localizedCaseInsensitiveContains(q) || (m.repo ?? "").localizedCaseInsensitiveContains(q)
                || HubMochisTeamPage.startText(m).localizedCaseInsensitiveContains(q)
                || (m.team ?? "").localizedCaseInsensitiveContains(q)
        }
    }
}

/// How a Mochi writes: its tone, its length, its language (empty = plain, normal, Coucou's language).
struct MochiPersonalityFields: View {
    @Binding var tone: String
    @Binding var length: String
    @Binding var lang: String

    static let languages = ["en", "fr", "es", "de", "pt-BR", "it", "ja", "ko", "zh-Hans"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            row(String(localized: "hub.mochis.tone")) {
                Picker("", selection: $tone) {
                    Text(String(localized: "hub.mochis.tone-plain")).tag("")
                    Text(String(localized: "hub.mochis.tone-dry")).tag("dry")
                    Text(String(localized: "hub.mochis.tone-fun")).tag("fun")
                    Text(String(localized: "hub.mochis.tone-warm")).tag("warm")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
            }
            row(String(localized: "hub.mochis.length")) {
                Picker("", selection: $length) {
                    Text(String(localized: "hub.mochis.length-short")).tag("short")
                    Text(String(localized: "hub.mochis.length-normal")).tag("")
                    Text(String(localized: "hub.mochis.length-long")).tag("long")
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
            }
            row(String(localized: "hub.mochis.lang")) {
                Picker("", selection: $lang) {
                    Text(String(localized: "hub.mochis.lang-auto")).tag("")
                    ForEach(Self.languages, id: \.self) { code in
                        Text(Locale.current.localizedString(forIdentifier: code)?.capitalized(with: .current) ?? code).tag(code)
                    }
                }
                .labelsHidden()
                .fixedSize()
            }
        }
    }

    private func row<C: View>(_ label: String, @ViewBuilder _ control: () -> C) -> some View {
        HStack(spacing: 14) {
            Text(label)
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.secondary)
                .frame(width: 80, alignment: .leading)
            control()
            Spacer(minLength: 0)
        }
    }
}

// MARK: - Waits for you

/// Everything that waits for a click, from every Mochi, at the top of the page.
struct MochiWaitingSection: View {
    let mochis: [BrainMochi]
    let done: (String?) -> Void

    var body: some View {
        let waiting = mochis.filter { !($0.waiting ?? []).isEmpty }
        if !waiting.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Circle().fill(HubTheme.accent).frame(width: 7, height: 7)
                    HubLabel(String(localized: "hub.mochis.waiting-title"))
                    Text(verbatim: "\(waiting.reduce(0) { $0 + ($1.waiting?.count ?? 0) })")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(HubTheme.accent)
                }
                HubCard(padding: 14) {
                    ForEach(waiting) { m in
                        HStack(alignment: .top, spacing: 12) {
                            HubLiveMochi(color: m.color, size: 30, state: .approval,
                                         look: m.outfit)
                                .frame(width: 36, height: 34)
                            VStack(alignment: .leading, spacing: 6) {
                                Text(verbatim: m.name).font(.system(size: 13, weight: .bold))
                                ForEach(m.waiting ?? []) { w in
                                    MochiProposalRow(mochi: m, waiting: w, done: done)
                                }
                            }
                        }
                        if m.id != waiting.last?.id { HubDivider() }
                    }
                }
            }
        }
    }
}

// MARK: - Tiles

struct MochiTile: View {
    let mochi: BrainMochi
    let busy: Bool
    let open: () -> Void
    let setEnabled: (Bool) -> Void
    /// In its team's section: the team is the section's title, not a tag
    var showTeam = true
    /// Its team's lead: a Mochi started by a click is also sent by it
    var ledBy: String? = nil
    @State private var hover = false

    var body: some View {
        let m = mochi
        VStack(spacing: 10) {
            ZStack(alignment: .top) {
                HubLiveMochi(color: m.color, size: 58, state: state,
                             look: m.outfit)
                    .frame(width: 70, height: 66)
                    .frame(maxWidth: .infinity)
                HStack(spacing: 6) {
                    if m.cloud == true { CloudBadge() }
                    if showTeam, let team = m.team, !team.isEmpty { MochiTeamTag(team: team) }
                    Spacer()
                    if let n = m.waiting?.count, n > 0 {
                        Text(verbatim: "\(n)")
                            .font(.system(size: 10.5, weight: .bold))
                            .foregroundColor(HubTheme.onAccent)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(Circle().fill(HubTheme.accent))
                            .help(String(localized: "hub.mochis.waiting-title"))
                    }
                }
            }
            VStack(spacing: 3) {
                Text(verbatim: m.name)
                    .font(.system(size: 14, weight: .bold))
                    .lineLimit(1)
                Text(start)
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
                // always there (empty without a repository): every tile is the same height
                Text(verbatim: m.repo.map { URL(fileURLWithPath: $0).lastPathComponent } ?? " ")
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(Color(hex: m.color))
                    .lineLimit(1)
            }
            HubDivider()
            HStack(spacing: 7) {
                Circle().fill(dot).frame(width: 6, height: 6)
                Text(status)
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Toggle("", isOn: Binding(get: { m.enabled }, set: setEnabled))
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .labelsHidden()
                    .help(m.enabled ? String(localized: "hub.mochis.turn-off") : String(localized: "hub.mochis.turn-on"))
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(hover ? Color(hex: m.color).opacity(0.5) : HubTheme.line))
        .opacity(m.enabled || busy ? 1 : 0.72)
        .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .onTapGesture(perform: open)
        .onHover { hover = $0 }
        .animation(.easeOut(duration: 0.15), value: hover)
    }

    /// What starts it; "When its lead sends it" for one only a click starts, in a led team.
    private var start: String {
        if let ledBy, mochi.on == "manual" || ((mochi.on ?? "schedule") == "schedule" && mochi.schedule == "manual"),
           mochi.kind != "mail", mochi.kind != "watch" {
            return String(format: String(localized: "hub.teams.when-sent %@"), ledBy)
        }
        return HubMochisTeamPage.startText(mochi)
    }

    private var state: BotState {
        if busy { return .working }
        if !(mochi.waiting ?? []).isEmpty { return .approval }
        if mochi.last?.status == "error" { return .error }
        return mochi.enabled ? .idle : .sleeping
    }

    private var dot: Color {
        if busy { return Color(hex: "#3B9EFF") }
        if !mochi.enabled { return HubTheme.muted }
        if mochi.last?.status == "error" { return Color(hex: "#FF6B6B") }
        return HubTheme.green
    }

    private var status: String {
        MochiStatusText.short(mochi, busy: busy)
    }
}

enum MochiStatusText {
    /// One short line: what the Mochi is doing or when it wakes next.
    static func short(_ m: BrainMochi, busy: Bool) -> String {
        if busy { return String(localized: "hub.mochis.status-running") }
        if !m.enabled { return String(localized: "hub.mochis.tile-off") }
        if let p = m.pausedUntil, let until = MochiDates.parse(p), until > Date() {
            return String(format: String(localized: "hub.mochis.paused-until %@"), until.formatted(date: .abbreviated, time: .omitted))
        }
        if m.last?.status == "error" { return String(localized: "hub.mochis.tile-error") }
        if let next = m.next { return String(format: String(localized: "hub.mochis.tile-next %@"), HubMochisTeamPage.when(next)) }
        switch MochiWake(m) {
        case .github: return String(localized: "hub.mochis.tile-listening")
        case .after:  return HubMochisTeamPage.startText(m)
        case .watch:  return String(localized: "hub.mochis.tile-watching")
        case .mail:   return String(localized: "hub.mochis.tile-mail")
        default:      return String(localized: "hub.mochis.tile-manual")
        }
    }
}

// MARK: - Today

/// Today, hour by hour: when each Mochi woke up, when it will, who listens all day.
struct MochiDayView: View {
    let mochis: [BrainMochi]
    let open: (BrainMochi) -> Void

    private let nameWidth: CGFloat = 170

    var body: some View {
        let shown = mochis.filter { $0.enabled || !($0.today ?? []).isEmpty }
        let off = mochis.count - shown.count
        VStack(alignment: .leading, spacing: 12) {
            HubCard(padding: 18) {
                TimelineView(.periodic(from: .now, by: 60)) { ctx in
                    VStack(alignment: .leading, spacing: 0) {
                        axis(now: ctx.date)
                        if shown.isEmpty {
                            Text(String(localized: "hub.mochis.day-empty"))
                                .font(.system(size: 12.5))
                                .foregroundColor(HubTheme.secondary)
                                .padding(.vertical, 18)
                        }
                        ForEach(shown) { m in
                            row(m, now: ctx.date)
                            if m.id != shown.last?.id { HubDivider() }
                        }
                    }
                }
            }
            HStack(spacing: 18) {
                legend(String(localized: "hub.mochis.day-legend-done")) { Circle().fill(HubTheme.text).frame(width: 8, height: 8) }
                legend(String(localized: "hub.mochis.day-legend-next")) { Circle().strokeBorder(HubTheme.text, lineWidth: 1.5).frame(width: 9, height: 9) }
                legend(String(localized: "hub.mochis.day-legend-listening")) {
                    Capsule().stroke(HubTheme.secondary, style: StrokeStyle(lineWidth: 1.5, dash: [3, 3])).frame(width: 18, height: 1.5)
                }
                legend(String(localized: "hub.mochis.day-legend-watch")) { Capsule().fill(HubTheme.secondary).frame(width: 18, height: 2) }
                Spacer(minLength: 0)
                if off > 0 {
                    Text(String(format: String(localized: "hub.mochis.day-off %lld"), off))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.muted)
                }
            }
        }
    }

    private func legend<S: View>(_ text: String, @ViewBuilder _ mark: () -> S) -> some View {
        HStack(spacing: 6) {
            mark()
            Text(text).font(.system(size: 11.5)).foregroundColor(HubTheme.secondary)
        }
    }

    private static func fraction(_ d: Date) -> CGFloat {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return CGFloat((c.hour ?? 0) * 60 + (c.minute ?? 0)) / 1440
    }

    private func axis(now: Date) -> some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: nameWidth, height: 1)
            GeometryReader { geo in
                ZStack(alignment: .topLeading) {
                    ForEach(Array(stride(from: 0, through: 24, by: 3)), id: \.self) { h in
                        Text(verbatim: Self.hourLabel(h))
                            .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(HubTheme.muted)
                            .fixedSize()
                            .position(x: geo.size.width * CGFloat(h) / 24, y: 8)
                    }
                    Text(now.formatted(date: .omitted, time: .shortened))
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundColor(HubTheme.onAccent)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Capsule().fill(HubTheme.accent))
                        .fixedSize()
                        .position(x: geo.size.width * Self.fraction(now), y: 8)
                }
            }
            .frame(height: 18)
            .padding(.horizontal, 10)
        }
        .padding(.bottom, 8)
    }

    private static func hourLabel(_ h: Int) -> String {
        let d = Calendar.current.date(bySettingHour: h % 24, minute: 0, second: 0, of: Date()) ?? Date()
        return d.formatted(.dateTime.hour(.defaultDigits(amPM: .narrow)))
    }

    private func row(_ m: BrainMochi, now: Date) -> some View {
        let wake = MochiWake(m)
        let runs = (m.today ?? []).compactMap { r in MochiDates.parse(r.t).map { DayMark(run: r, date: $0) } }
        let slot = MochiDates.slotToday(m.schedule, now: now)
        let color = Color(hex: m.color)
        return HStack(spacing: 0) {
            Button { open(m) } label: {
                HStack(spacing: 9) {
                    HubLiveMochi(color: m.color, size: 22, state: m.running ? .working : (m.enabled ? .idle : .sleeping),
                                 look: m.outfit)
                        .frame(width: 26, height: 24)
                    Text(verbatim: m.name)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundColor(m.enabled ? HubTheme.text : HubTheme.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                }
                .frame(width: nameWidth, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            GeometryReader { geo in
                let w = geo.size.width
                let mid = geo.size.height / 2
                ZStack(alignment: .topLeading) {
                    // the hours, faint
                    ForEach(Array(stride(from: 0, through: 24, by: 3)), id: \.self) { h in
                        Rectangle().fill(Color.white.opacity(0.04))
                            .frame(width: 1, height: geo.size.height)
                            .offset(x: w * CGFloat(h) / 24)
                    }
                    if m.enabled && wake == .github {
                        Path { p in p.move(to: CGPoint(x: 0, y: mid)); p.addLine(to: CGPoint(x: w, y: mid)) }
                            .stroke(color.opacity(0.45), style: StrokeStyle(lineWidth: 1.5, dash: [3, 4]))
                    }
                    if m.enabled && wake == .watch {
                        Capsule().fill(color.opacity(0.5)).frame(width: w, height: 2).offset(y: mid - 1)
                    }
                    if m.enabled, let slot {
                        Circle().strokeBorder(color, lineWidth: 1.8)
                            .background(Circle().fill(HubTheme.card))
                            .frame(width: 11, height: 11)
                            .offset(x: w * Self.fraction(slot) - 5.5, y: mid - 5.5)
                            .help(slot.formatted(date: .omitted, time: .shortened))
                    }
                    ForEach(runs) { mark in
                        Circle().fill(mark.run.status == "error" ? Color(hex: "#FF6B6B") : color)
                            .frame(width: 10, height: 10)
                            .offset(x: w * Self.fraction(mark.date) - 5, y: mid - 5)
                            .help(mark.date.formatted(date: .omitted, time: .shortened) + " · " + MochiRunText.trigger(mark.run.trigger))
                    }
                    Rectangle().fill(HubTheme.accent.opacity(0.8))
                        .frame(width: 1.5, height: geo.size.height)
                        .offset(x: w * Self.fraction(now))
                }
            }
            .frame(height: 38)
            .padding(.horizontal, 10)
        }
        .padding(.vertical, 4)
    }
}

/// One of today's runs, placed on the day.
struct DayMark: Identifiable {
    let run: BrainMochiTodayRun
    let date: Date
    var id: String { run.t }
}

enum MochiRunText {
    static func trigger(_ t: String) -> String {
        switch t {
        case "schedule": return String(localized: "hub.mochis.trigger-schedule")
        case "github":   return String(localized: "hub.mochis.trigger-github")
        case "mail":     return String(localized: "hub.mochis.trigger-mail")
        case "watch":    return String(localized: "hub.mochis.trigger-watch")
        case "chain":    return String(localized: "hub.mochis.trigger-chain")
        case "team":     return String(localized: "hub.mochis.trigger-team")
        default:         return String(localized: "hub.mochis.trigger-manual")
        }
    }
}

// MARK: - A Mochi's sheet

/// One Mochi up close: its runs (each result opens in place), what it cost, when it wakes next.
struct MochiSheet: View {
    let mochi: BrainMochi
    let busy: Bool
    let run: () -> Void
    let edit: () -> Void
    let duplicate: () -> Void
    let setEnabled: (Bool) -> Void
    let remove: () -> Void
    let close: () -> Void

    @State private var runs: [BrainMochiRun] = []
    @State private var loaded = false
    @State private var cost: Double?
    /// What it got done over 30 days (PRs, reviews, replies, time saved)
    @State private var stats: Stats?
    struct Stats: Decodable { let prsOpened: Int; let prsMerged: Int; let reviews: Int; let replies: Int; let closed: Int; let savedMinutes: Int }
    @State private var expanded: String?
    @State private var texts: [String: String] = [:]
    /// What it wrote down after its runs (its notebook)
    @State private var notes: [String] = []

    var body: some View {
        let m = mochi
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: 16) {
                HubLiveMochi(color: m.color, size: 62, state: busy ? .working : (m.enabled ? .idle : .sleeping),
                             look: m.outfit)
                    .frame(width: 76, height: 64)
                    .background(Circle().fill(Color(hex: m.color).opacity(0.1)).frame(width: 84, height: 84))
                VStack(alignment: .leading, spacing: 7) {
                    Text(verbatim: m.name).font(.system(size: 20, weight: .bold))
                    HubWrap(spacing: 6) {
                        if m.cloud == true { CloudBadge() }
                        if let team = m.team, !team.isEmpty { MochiTeamTag(team: team) }
                        MochiTag(text: HubMochisTeamPage.startText(m), color: HubTheme.secondary)
                        if let repo = m.repo {
                            MochiTag(text: URL(fileURLWithPath: repo).lastPathComponent, color: Color(hex: m.color))
                        }
                        if m.kind != "watch" {
                            MochiTag(text: HubMochisTeamPage.levelText(m.level), color: Color(hex: m.level == "autonome" ? "#C084FC" : "#34D399"))
                        }
                    }
                }
                Spacer(minLength: 8)
                Toggle("", isOn: Binding(get: { m.enabled }, set: setEnabled))
                    .toggleStyle(.switch)
                    .labelsHidden()
                    .help(m.enabled ? String(localized: "hub.mochis.turn-off") : String(localized: "hub.mochis.turn-on"))
                HubIconButton(symbol: "xmark", help: String(localized: "hub.mochis.sheet-close"), action: close)
            }
            .padding(.horizontal, 24)
            .padding(.top, 22)
            .padding(.bottom, 16)
            HStack(spacing: 10) {
                stat(String(localized: "hub.mochis.stat-next"), nextText)
                stat(String(localized: "hub.mochis.stat-runs"), "\(month.count)")
                stat(String(localized: "hub.mochis.stat-ok"), Self.okText(month))
                stat(String(localized: "hub.mochis.stat-cost"), cost.map { String(format: "$%.2f", $0) } ?? "—")
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 14)
            // what it got done: shown once it did something
            doneRow
            HStack(spacing: 10) {
                if m.kind != "watch" {
                    Button(action: run) {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.small) } else { Image(systemName: "play.fill").font(.system(size: 10)) }
                            Text(busy ? String(localized: "hub.mochis.running") : String(localized: "hub.mochis.run-now"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .disabled(busy || m.runsToday >= m.budget)
                }
                Button(String(localized: "hub.mochis.edit"), action: edit).buttonStyle(HubButtonStyle())
                Button(String(localized: "hub.mochis.duplicate"), action: duplicate).buttonStyle(HubButtonStyle())
                Button(String(localized: "hub.mochis.open-file")) { NSWorkspace.shared.open(URL(fileURLWithPath: m.file)) }
                    .buttonStyle(HubButtonStyle())
                Spacer()
                HubIconButton(symbol: "trash", help: String(localized: "hub.mochis.remove"), action: remove)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 16)
            HubDivider()
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if mochi.learns == true || !notes.isEmpty {
                        notebook
                    }
                    HubLabel(String(localized: "hub.mochis.log-title"))
                    if !loaded {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 20)
                    } else if runs.isEmpty {
                        Text(String(localized: "hub.mochis.status-never"))
                            .font(.system(size: 12.5))
                            .foregroundColor(HubTheme.secondary)
                    }
                    ForEach(runs) { r in runRow(r) }
                }
                .padding(24)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(height: 340)
        }
        .frame(width: 660)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
        .task(id: mochi.last?.t) { await load() }
    }

    /// What it learned: each line can be forgotten, or all of them.
    private var notebook: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                HubLabel(String(localized: "hub.mochis.notes-title"))
                Spacer()
                if !notes.isEmpty {
                    Button(String(localized: "hub.mochis.notes-clear")) { changeNotes(["--clear"]) }
                        .buttonStyle(MochiSmallButtonStyle(tint: HubTheme.secondary))
                }
            }
            if notes.isEmpty {
                Text(String(localized: "hub.mochis.notes-empty"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
            }
            ForEach(Array(notes.enumerated()), id: \.offset) { i, note in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "lightbulb")
                        .font(.system(size: 11))
                        .foregroundColor(Color(hex: mochi.color))
                        .padding(.top, 2)
                    Text(verbatim: note)
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.body)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 6)
                    HubIconButton(symbol: "xmark", help: String(localized: "hub.mochis.notes-remove")) {
                        changeNotes(["--remove", "\(i + 1)"])
                    }
                }
            }
        }
        .padding(.bottom, 12)
    }

    private struct Notes: Decodable { let notes: [String] }

    private func changeNotes(_ args: [String]) {
        Task {
            if let r = try? await BrainRunner.shared.run(["mochi", "notes", mochi.id, "--json"] + args, as: Notes.self) {
                withAnimation(.easeOut(duration: 0.15)) { notes = r.notes }
            }
        }
    }

    /// The runs of the last 30 days (the log keeps the last 30 at most)
    private var month: [BrainMochiRun] {
        let since = Date().addingTimeInterval(-30 * 86_400)
        return runs.filter { r in r.status != "skipped" && (MochiDates.parse(r.t).map { $0 >= since } ?? false) }
    }

    private var nextText: String {
        if busy { return String(localized: "hub.mochis.status-running") }
        if let next = mochi.next, let d = MochiDates.parse(next) {
            return d.formatted(.relative(presentation: .named))
        }
        return MochiStatusText.short(mochi, busy: busy)
    }

    private func stat(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label.uppercased(with: .current))
                .font(.system(size: 10, weight: .bold))
                .tracking(1)
                .foregroundColor(HubTheme.muted)
                .lineLimit(1)
            Text(value)
                .font(.system(size: 15, weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(HubTheme.line))
    }

    @ViewBuilder
    private func runRow(_ r: BrainMochiRun) -> some View {
        let open = expanded == r.id
        VStack(alignment: .leading, spacing: 10) {
            Button {
                guard let file = r.file else { return }
                withAnimation(.easeOut(duration: 0.18)) { expanded = open ? nil : r.id }
                if texts[r.id] == nil {
                    texts[r.id] = (try? String(contentsOf: URL(fileURLWithPath: file), encoding: .utf8)) ?? ""
                }
            } label: {
                HStack(spacing: 10) {
                    Circle().fill(r.status == "ok" ? HubTheme.green : r.status == "error" ? Color(hex: "#FF6B6B") : HubTheme.muted)
                        .frame(width: 7, height: 7)
                    Text(MochiDates.parse(r.t)?.formatted(date: .abbreviated, time: .shortened) ?? r.t)
                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                        .foregroundColor(HubTheme.body)
                        .fixedSize()
                    MochiTag(text: MochiRunText.trigger(r.trigger), color: HubTheme.secondary)
                    Text(verbatim: what(r))
                        .font(.system(size: 12.5))
                        .foregroundColor(r.status == "error" ? Color(hex: "#FF6B6B") : HubTheme.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    if let c = r.usage?.costUsd {
                        Text(String(format: "$%.2f", c))
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundColor(HubTheme.muted)
                    }
                    Text(String(format: "%.0f s", Double(r.ms) / 1000))
                        .font(.system(size: 11.5, design: .monospaced))
                        .foregroundColor(HubTheme.muted)
                    if r.file != nil {
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(HubTheme.muted)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open, let text = texts[r.id], !text.isEmpty {
                MochiMarkdown(text: text)
                    .padding(14)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.card))
            }
        }
        .padding(.vertical, 4)
    }

    private func what(_ r: BrainMochiRun) -> String {
        if let e = r.error, r.status != "ok" { return e }
        if let item = r.item { return item.number.map { "#\($0) " } .map { $0 + item.title } ?? item.title }
        if let input = r.input { return input.subject }
        return r.file.map { URL(fileURLWithPath: $0).deletingPathExtension().lastPathComponent } ?? ""
    }

    private func load() async {
        runs = (try? await BrainRunner.shared.run(["mochi", "runs", mochi.id, "--json"], as: [BrainMochiRun].self)) ?? []
        notes = (try? await BrainRunner.shared.run(["mochi", "notes", mochi.id, "--json"], as: Notes.self))?.notes ?? []
        struct Usage: Decodable { let id: String; let totalUsd: Double; let priced: Int }
        if let all = try? await BrainRunner.shared.run(["mochi", "usage", "--days", "30", "--json"], as: [Usage].self),
           let u = all.first(where: { $0.id == mochi.id }), u.priced > 0 {
            cost = u.totalUsd
        }
        stats = try? await BrainRunner.shared.run(["mochi", "stats", mochi.id, "--json"], as: Stats.self)
        loaded = true
    }

    /// The share of runs that went well, "—" without any.
    static func okText(_ runs: [BrainMochiRun]) -> String {
        guard !runs.isEmpty else { return "—" }
        let ok = Double(runs.filter { $0.status == "ok" }.count)
        let share = Int((ok / Double(runs.count) * 100).rounded())
        return "\(share) %"
    }

    /// PRs, what it posted, the time it saved: once it did something.
    @ViewBuilder
    private var doneRow: some View {
        if let s = stats, s.savedMinutes > 0 || s.prsOpened + s.reviews + s.replies + s.closed > 0 {
            let posted: Int = s.reviews + s.replies + s.closed
            HStack(spacing: 10) {
                if mochi.kind == "repo" {
                    stat(String(localized: "hub.mochis.stat-prs"),
                         String(format: String(localized: "hub.mochis.stat-prs-value %lld %lld"), s.prsOpened, s.prsMerged))
                    stat(String(localized: "hub.mochis.stat-posted"), "\(posted)")
                }
                stat(String(localized: "hub.mochis.stat-saved"), Self.saved(s.savedMinutes))
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 14)
        }
    }

    /// "~45 min", "~3 h", "~2 d" (an estimate, never more precise than that)
    static func saved(_ minutes: Int) -> String {
        if minutes < 60 { return "~\(minutes) min" }
        let h = (Double(minutes) / 60).rounded()
        return h < 24 ? "~\(Int(h)) h" : String(format: String(localized: "hub.mochis.stat-saved-days %lld"), Int((h / 8).rounded()))
    }
}
#endif

#if !APPSTORE
// MARK: - The team lead

/// The team lead, at the top of the team: a mission in a sentence, Claude picks which Mochis do it
/// and in what order (`brain team plan`), you see the plan and change it, and on your click they
/// run one after the other, each reading the mission and what the ones before wrote (`brain team run`).
struct MochiTeamLead: View {
    let mochis: [BrainMochi]
    /// One team's mission, given to its lead (in the lead's card): only that team's Mochis
    var team: String? = nil
    var lead: BrainMochi? = nil
    /// Inside the lead's card: no card and no title of its own
    var embedded = false
    let changed: () -> Void

    struct Plan: Decodable {
        struct Step: Decodable, Identifiable, Equatable {
            let id: String
            let why: String
        }
        var steps: [Step]
        var note: String
    }

    private struct PlanReply: Decodable {
        var steps: [Plan.Step]? = nil
        var note: String? = nil
        var error: String? = nil
    }

    private struct RunReply: Decodable {
        struct Step: Decodable { let id: String; let status: String; var error: String? = nil; var file: String? = nil }
        let steps: [Step]
    }

    @State private var goal = ""
    @State private var plan: Plan?
    @State private var planning = false
    @State private var running = false
    @State private var working: Set<String> = []
    @State private var done: [String: RunReply.Step] = [:]
    @State private var error: String?

    var body: some View {
        if embedded {
            VStack(alignment: .leading, spacing: 10) { content }
        } else {
            HubCard(padding: 16) { content }
        }
    }

    @ViewBuilder
    private var content: some View {
        if !embedded {
            HStack(alignment: .center, spacing: 12) {
                HubLiveMochi(color: "#FF7A1A", size: 34, state: planning ? .thinking : running ? .working : .idle,
                             outfit: .captainHat, wearsOutfit: true)
                    .frame(width: 42, height: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text(String(localized: "hub.mochis.lead-title")).font(.system(size: 14, weight: .bold))
                    Text(String(localized: "hub.mochis.lead-detail"))
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
        }
        HStack(spacing: 10) {
            TextField(lead.map { String(format: String(localized: "hub.teams.mission-placeholder %@"), $0.name) }
                      ?? String(localized: "hub.mochis.lead-placeholder"), text: $goal)
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .padding(.horizontal, 12)
                .frame(height: 34)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
                .onSubmit { makePlan() }
                .disabled(running)
            Button {
                makePlan()
            } label: {
                HStack(spacing: 6) {
                    if planning { ProgressView().controlSize(.small) } else { Image(systemName: "list.number").font(.system(size: 11)) }
                    Text(planning ? String(localized: "hub.mochis.lead-planning") : String(localized: "hub.mochis.lead-plan"))
                }
            }
            .buttonStyle(HubButtonStyle(primary: plan == nil))
            .disabled(planning || running || goal.trimmingCharacters(in: .whitespaces).count < 3)
        }
        if let plan {
            if !plan.note.isEmpty {
                Text(plan.note)
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array(plan.steps.enumerated()), id: \.element.id) { i, step in
                stepRow(i, step)
            }
            if !plan.steps.isEmpty {
                HStack(spacing: 10) {
                    Spacer()
                    if !running {
                        Button(String(localized: "hub.memory.settings.wipe.cancel")) {
                            withAnimation(.easeOut(duration: 0.2)) { self.plan = nil; done = [:] }
                        }
                        .buttonStyle(HubButtonStyle())
                    }
                    Button {
                        launch(plan)
                    } label: {
                        HStack(spacing: 6) {
                            if running { ProgressView().controlSize(.small) } else { Image(systemName: "play.fill").font(.system(size: 10)) }
                            Text(running ? String(localized: "hub.mochis.lead-running") : String(localized: "hub.mochis.lead-run"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .disabled(running)
                }
            }
        }
        if let error {
            Text(error).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
        }
    }

    /// The team the mission is for, for brain.
    private var teamArgs: [String] { team.map { ["--team", $0] } ?? [] }

    private func stepRow(_ i: Int, _ step: Plan.Step) -> some View {
        let m = mochis.first { $0.id == step.id }
        let result = done[step.id]
        return HStack(spacing: 10) {
            Text(verbatim: "\(i + 1)")
                .font(.system(size: 11, weight: .bold))
                .foregroundColor(HubTheme.secondary)
                .frame(width: 20, height: 20)
                .background(Circle().fill(Color.white.opacity(0.07)))
            if let m {
                HubLiveMochi(color: m.color, size: 24, state: working.contains(step.id) ? .working : .idle,
                             look: m.outfit)
                    .frame(width: 28, height: 26)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: m?.name ?? step.id).font(.system(size: 13, weight: .semibold))
                Text(verbatim: result?.error ?? step.why)
                    .font(.system(size: 11.5))
                    .foregroundColor(result?.status == "error" ? Color(hex: "#FF6B6B") : HubTheme.secondary)
                    .lineLimit(2)
            }
            Spacer(minLength: 6)
            if let result {
                if result.status == "ok", let file = result.file {
                    Button(String(localized: "hub.mochis.lead-open")) { NSWorkspace.shared.open(URL(fileURLWithPath: file)) }
                        .buttonStyle(MochiSmallButtonStyle(tint: HubTheme.green))
                }
                Image(systemName: result.status == "ok" ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .foregroundColor(result.status == "ok" ? HubTheme.green : Color(hex: "#FF6B6B"))
            } else if working.contains(step.id) {
                ProgressView().controlSize(.small)
            } else if !running {
                HubIconButton(symbol: "xmark", help: String(localized: "hub.mochis.lead-remove")) {
                    withAnimation(.easeOut(duration: 0.2)) { plan?.steps.removeAll { $0.id == step.id } }
                }
            }
        }
        .padding(.vertical, 4)
    }

    private func makePlan() {
        let text = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 3, !planning else { return }
        planning = true
        error = nil
        done = [:]
        Task {
            defer { planning = false }
            let r = try? await BrainRunner.shared.run(["team", "plan", "--json", "--goal", Data(text.utf8).base64EncodedString()] + teamArgs, as: PlanReply.self)
            if let steps = r?.steps {
                withAnimation(.easeOut(duration: 0.25)) { plan = Plan(steps: steps, note: r?.note ?? "") }
            } else {
                error = r?.error ?? String(localized: "hub.mochis.create-old-brain")
            }
        }
    }

    private func launch(_ plan: Plan) {
        let text = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        let ids = plan.steps.map(\.id)
        guard !ids.isEmpty else { return }
        running = true
        error = nil
        done = [:]
        // which one works right now: the list's running flags, every few seconds
        let watch = Task {
            while !Task.isCancelled {
                if let l = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) {
                    working = Set(l.mochis.filter { $0.running && ids.contains($0.id) }.map(\.id))
                }
                try? await Task.sleep(for: .seconds(4))
            }
        }
        Task {
            let r = try? await BrainRunner.shared.run(["team", "run", "--json", "--goal", Data(text.utf8).base64EncodedString(),
                                                       "--ids", ids.joined(separator: ",")] + teamArgs, as: RunReply.self)
            watch.cancel()
            working = []
            running = false
            if let r {
                withAnimation(.easeOut(duration: 0.25)) { done = Dictionary(r.steps.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a }) }
            } else {
                error = String(localized: "hub.mochis.create-old-brain")
            }
            changed()
        }
    }
}
#endif
