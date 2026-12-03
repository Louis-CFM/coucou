#if !APPSTORE
import AppKit
import SwiftUI

// MARK: - Teams on the Team page
//
// The Mochis grouped by team, each team with its lead on top and the Mochis it sends below, joined
// by a line in the team's colour: who works on what, for which project, and who leads whom. A team
// is made (or changed) in one sheet: its name, its colour, its Mochis, and a lead if it wants one.

/// Who speaks for a Mochi: in a team whose lead is on, the lead does. Its Mochis no longer write
/// on their own (notch, iPhone, Telegram, WhatsApp): the lead's report tells what they did, and
/// the lead answers for them. Without a lead, or with its lead off, each one speaks for itself.
enum MochiVoice {
    static func spokenFor(_ m: BrainMochi, among all: [BrainMochi]) -> Bool {
        guard m.lead != true, let team = m.team, !team.isEmpty else { return false }
        return all.contains { $0.lead == true && $0.team == team && $0.enabled }
    }

    /// "PR Triage · coucou": its name with its team, so a message says which project it's about.
    static func name(_ m: BrainMochi) -> String {
        guard let team = m.team, !team.isEmpty, !m.name.localizedCaseInsensitiveContains(team) else { return m.name }
        return "\(m.name) · \(team)"
    }
}

/// One team: its name, its lead, its Mochis.
struct MochiTeamGroup: Identifiable {
    /// "" = the Mochis with no team
    let team: String
    let lead: BrainMochi?
    let members: [BrainMochi]
    var id: String { "team:" + team }

    /// The teams of the Mochis given (in their order), the ones with a lead first, the Mochis
    /// without a team last. Empty when no Mochi has a team: the page stays as it was.
    static func groups(_ mochis: [BrainMochi]) -> [MochiTeamGroup] {
        let teams = Set(mochis.compactMap(\.team).filter { !$0.isEmpty })
        guard !teams.isEmpty else { return [] }
        var out = teams.map { t in
            MochiTeamGroup(team: t, lead: mochis.first { $0.team == t && $0.lead == true },
                           members: mochis.filter { $0.team == t && $0.lead != true })
        }
        out.sort { a, b in
            if (a.lead != nil) != (b.lead != nil) { return a.lead != nil }
            return a.team.localizedCaseInsensitiveCompare(b.team) == .orderedAscending
        }
        let alone = mochis.filter { ($0.team ?? "").isEmpty }
        if !alone.isEmpty { out.append(MochiTeamGroup(team: "", lead: nil, members: alone)) }
        return out
    }

    /// The repositories its Mochis work on, by folder name.
    var repos: [String] {
        var seen: [String] = []
        for m in members {
            if let r = m.repo {
                let name = URL(fileURLWithPath: r).lastPathComponent
                if !seen.contains(name) { seen.append(name) }
            }
        }
        return seen
    }
}

/// A team on the page: its title, its lead's card, then its Mochis under a line from the lead.
struct MochiTeamSection<Members: View>: View {
    let group: MochiTeamGroup
    let busy: Set<String>
    let open: (BrainMochi) -> Void
    let run: (BrainMochi) -> Void
    let setEnabled: (BrainMochi, Bool) -> Void
    let edit: () -> Void
    let addLead: () -> Void
    let ungroup: () -> Void
    let changed: () -> Void
    /// Folded: only its title, and its Mochis' faces
    var folded = false
    var toggleFold: () -> Void = {}
    /// Its Mochis, in the page's layout (tiles or list)
    @ViewBuilder let members: ([BrainMochi]) -> Members

    private var color: Color { group.team.isEmpty ? HubTheme.muted : Color(hex: MochiTeams.color(group.team)) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            if !folded, let lead = group.lead {
                MochiLeadCard(lead: lead, members: group.members, busy: busy.contains(lead.id) || lead.running,
                              open: { open(lead) }, run: { run(lead) }, setEnabled: { setEnabled(lead, $0) }, changed: changed)
            }
            if folded {
                // its title is enough
            } else if group.members.isEmpty {
                Text(String(localized: "hub.teams.empty"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .padding(.leading, group.lead == nil ? 0 : 51)
            } else if let lead = group.lead {
                // the line from the lead down to the Mochis it sends
                HStack(alignment: .top, spacing: 0) {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(LinearGradient(colors: [color.opacity(0.75), color.opacity(0.1)], startPoint: .top, endPoint: .bottom))
                        .frame(width: 3)
                        .padding(.leading, 47)
                        .padding(.trailing, 16)
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.turn.down.right").font(.system(size: 10.5, weight: .bold))
                            Text(String(format: String(localized: "hub.teams.sent-by %@"), lead.name))
                                .font(.system(size: 11.5, weight: .semibold))
                        }
                        .foregroundColor(color)
                        members(group.members)
                    }
                }
            } else {
                members(group.members)
            }
        }
        .padding(.top, 8)
        .contentShape(Rectangle())
        .animation(.easeOut(duration: 0.2), value: folded)
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 9) {
            Button(action: toggleFold) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(HubTheme.secondary)
                    .rotationEffect(.degrees(folded ? 0 : 90))
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(folded ? String(localized: "hub.teams.unfold") : String(localized: "hub.teams.fold"))
            Circle().fill(color).frame(width: 10, height: 10)
                .shadow(color: color.opacity(0.6), radius: 4)
            Text(verbatim: group.team.isEmpty ? String(localized: "hub.teams.none") : group.team)
                .font(.system(size: 16, weight: .bold))
                .foregroundColor(group.team.isEmpty ? HubTheme.secondary : HubTheme.text)
            Text(verbatim: "\(group.members.count + (group.lead == nil ? 0 : 1))")
                .font(.system(size: 10.5, weight: .bold, design: .rounded))
                .foregroundColor(HubTheme.secondary)
                .padding(.horizontal, 6)
                .frame(minWidth: 18, minHeight: 17)
                .background(Capsule().fill(Color.white.opacity(0.08)))
            if !group.repos.isEmpty {
                Text(verbatim: group.repos.joined(separator: " · "))
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundColor(HubTheme.muted)
                    .lineLimit(1)
            }
            if folded {
                // who's in it, at a glance: the lead first, the ones that are off faded
                HStack(spacing: -4) {
                    ForEach(([group.lead].compactMap { $0 } + group.members).prefix(12)) { m in
                        HubLiveMochi(color: m.color, size: 20, state: m.enabled ? .idle : .sleeping, look: m.outfit)
                            .frame(width: 24, height: 22)
                            .opacity(m.enabled ? 1 : 0.55)
                            .help(m.name)
                    }
                }
                .padding(.leading, 4)
            }
            Spacer(minLength: 8)
            if !group.team.isEmpty {
                if group.lead == nil {
                    Button(action: addLead) {
                        Label(String(localized: "hub.teams.add-lead"), systemImage: "crown")
                    }
                    .buttonStyle(MochiSmallButtonStyle(tint: color))
                }
                Menu {
                    Button(String(localized: "hub.teams.edit"), action: edit)
                    if group.lead == nil { Button(String(localized: "hub.teams.add-lead"), action: addLead) }
                    Divider()
                    Button(String(localized: "hub.teams.ungroup"), role: .destructive, action: ungroup)
                } label: {
                    Image(systemName: "ellipsis.circle").font(.system(size: 15))
                        .foregroundColor(HubTheme.secondary)
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(String(localized: "hub.teams.menu"))
            }
        }
    }
}

/// The lead, at the top of its team: who it is, when it runs, how many Mochis it leads, the start
/// of its last report, and a mission to give the team right now.
struct MochiLeadCard: View {
    let lead: BrainMochi
    let members: [BrainMochi]
    let busy: Bool
    let open: () -> Void
    let run: () -> Void
    let setEnabled: (Bool) -> Void
    let changed: () -> Void
    @State private var report: String?
    @State private var mission = false
    @State private var hover = false

    private var color: Color { Color(hex: MochiTeams.color(lead.team ?? "")) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 14) {
                HubLiveMochi(color: lead.color, size: 56, state: state, look: lead.outfit)
                    .frame(width: 70, height: 64)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        Text(verbatim: lead.name)
                            .font(.system(size: 15, weight: .bold))
                            .lineLimit(1)
                        HStack(spacing: 4) {
                            Image(systemName: "crown.fill").font(.system(size: 9, weight: .bold))
                            Text(String(localized: "hub.teams.lead-badge")).font(.system(size: 10.5, weight: .bold))
                        }
                        .foregroundColor(color)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(color.opacity(0.15)))
                    }
                    Text(verbatim: facts)
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                        .lineLimit(1)
                    if let report, !report.isEmpty {
                        Text(verbatim: report)
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.body)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 9) {
                    HStack(spacing: 7) {
                        Circle().fill(dot).frame(width: 6, height: 6)
                        Text(MochiStatusText.short(lead, busy: busy))
                            .font(.system(size: 11.5))
                            .foregroundColor(HubTheme.secondary)
                            .lineLimit(1)
                        notifications
                        Toggle("", isOn: Binding(get: { lead.enabled }, set: setEnabled))
                            .toggleStyle(.switch)
                            .controlSize(.mini)
                            .labelsHidden()
                            .help(lead.enabled ? String(localized: "hub.mochis.turn-off") : String(localized: "hub.mochis.turn-on"))
                    }
                    HStack(spacing: 8) {
                        Button {
                            withAnimation(.easeOut(duration: 0.2)) { mission.toggle() }
                        } label: {
                            Label(String(localized: "hub.teams.mission"), systemImage: "list.number")
                        }
                        .buttonStyle(MochiSmallButtonStyle(tint: HubTheme.secondary))
                        Button(action: run) {
                            Label(String(localized: "hub.teams.run-lead"), systemImage: "play.fill")
                        }
                        .buttonStyle(MochiSmallButtonStyle(tint: color))
                        .disabled(busy || lead.runsToday >= lead.budget)
                        .help(String(localized: "hub.teams.run-lead-help"))
                    }
                }
            }
            .contentShape(Rectangle())
            .onTapGesture(perform: open)
            if mission {
                MochiTeamLead(mochis: members, team: lead.team, lead: lead, embedded: true, changed: changed)
                    .transition(.opacity)
            }
        }
        .padding(16)
        .background(ZStack {
            RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card)
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(LinearGradient(colors: [color.opacity(0.1), .clear], startPoint: .topLeading, endPoint: .bottomTrailing))
        })
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(LinearGradient(colors: [color.opacity(hover ? 0.7 : 0.45), HubTheme.line], startPoint: .topLeading, endPoint: .bottomTrailing)))
        .opacity(lead.enabled || busy ? 1 : 0.8)
        .onHover { hover = $0 }
        .animation(.easeOut(duration: 0.15), value: hover)
        .task(id: lead.last?.t) { report = Self.firstLine(of: lead.last?.status == "ok" ? lead.last?.file : nil) }
    }

    /// Where the team's report goes (the lead speaks for the team): each place on or off, the
    /// Mochis keep working either way.
    private var notifications: some View {
        let quiet = lead.quiet ?? []
        let silent = MochiChannelsField.channels.allSatisfy { quiet.contains($0.id) }
        return Menu {
            Text(String(localized: "hub.mochis.channels"))
            ForEach(MochiChannelsField.channels, id: \.id) { c in
                Button {
                    setQuiet(c.id, !quiet.contains(c.id))
                } label: {
                    Label(c.title, systemImage: quiet.contains(c.id) ? c.symbol : "checkmark")
                }
            }
        } label: {
            Image(systemName: silent ? "bell.slash" : "bell")
                .font(.system(size: 12))
                .foregroundColor(silent ? HubTheme.muted : HubTheme.secondary)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(String(localized: "hub.teams.notifications-help"))
    }

    private func setQuiet(_ channel: String, _ quiet: Bool) {
        Task {
            _ = try? await BrainRunner.shared.run(["mochi", "quiet", lead.id, channel, quiet ? "on" : "off", "--json"])
            changed()
        }
    }

    /// When it runs, how many it leads, how many are on, what waits for you.
    private var facts: String {
        var parts = [HubMochisTeamPage.startText(lead),
                     String(format: String(localized: "hub.teams.leads %lld"), members.count)]
        let off = members.filter { !$0.enabled }.count
        if off > 0 { parts.append(String(format: String(localized: "hub.teams.off %lld"), off)) }
        let waiting = members.reduce(0) { $0 + ($1.waiting?.count ?? 0) }
        if waiting > 0 { parts.append(String(format: String(localized: "hub.teams.waiting %lld"), waiting)) }
        return parts.joined(separator: " · ")
    }

    private var state: BotState {
        if busy { return .working }
        if lead.last?.status == "error" { return .error }
        return lead.enabled ? .idle : .sleeping
    }

    private var dot: Color {
        if busy { return Color(hex: "#3B9EFF") }
        if !lead.enabled { return HubTheme.muted }
        if lead.last?.status == "error" { return Color(hex: "#FF6B6B") }
        return HubTheme.green
    }

    /// The first line of its last report that says something (not a title).
    static func firstLine(of file: String?) -> String? {
        guard let file, let text = try? String(contentsOfFile: file, encoding: .utf8) else { return nil }
        for raw in text.split(separator: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            return line.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "-•> "))
        }
        return nil
    }
}

// MARK: - Making a team

/// A new team, or one changed: its name and colour, its Mochis, and a lead if it wants one.
struct MochiTeamSheet: View {
    let mochis: [BrainMochi]
    /// The team changed; nil for a new one
    let editing: String?
    let done: (Bool) -> Void

    @State private var name = ""
    @State private var color = MochiTeams.palette[0]
    @State private var picked: Set<String> = []
    @State private var withLead = true
    @State private var everyDay = false
    @State private var time = Calendar.current.date(bySettingHour: 8, minute: 0, second: 0, of: Date()) ?? Date()
    @State private var saving = false
    @State private var error: String?

    /// The Mochis that can join: all but the leads (a lead stays with its team).
    private var candidates: [BrainMochi] { mochis.filter { $0.lead != true } }
    private var lead: BrainMochi? { editing.flatMap { t in mochis.first { $0.team == t && $0.lead == true } } }
    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(editing == nil ? String(localized: "hub.teams.new-title") : String(localized: "hub.teams.edit-title"))
                        .font(.system(size: 18, weight: .bold))
                    Text(String(localized: "hub.teams.new-detail"))
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                HubIconButton(symbol: "xmark", help: String(localized: "hub.memory.settings.wipe.cancel")) { done(false) }
            }
            HStack(spacing: 12) {
                HubField(placeholder: String(localized: "hub.teams.name"), text: $name, onSubmit: save)
                    .frame(width: 220)
                HStack(spacing: 6) {
                    ForEach(MochiTeams.palette, id: \.self) { c in
                        Button { color = c } label: {
                            Circle().fill(Color(hex: c)).frame(width: 16, height: 16)
                                .overlay(Circle().strokeBorder(Color.white, lineWidth: 2).padding(-2).opacity(color == c ? 1 : 0))
                                .frame(width: 20, height: 20)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(format: String(localized: "hub.teams.its-mochis %lld"), picked.count))
                // by project: the repository each works on (or the site it watches)
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(projects) { p in
                            VStack(alignment: .leading, spacing: 7) {
                                projectHeader(p)
                                LazyVGrid(columns: [GridItem(.adaptive(minimum: 180), spacing: 8)], spacing: 8) {
                                    ForEach(p.mochis) { m in pickTile(m) }
                                }
                            }
                        }
                    }
                    .padding(1)
                }
                .frame(maxHeight: 340)
            }
            leadRow
            if let error {
                Text(error).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(String(localized: "hub.memory.settings.wipe.cancel")) { done(false) }
                    .buttonStyle(HubButtonStyle())
                Button(action: save) {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small) }
                        Text(editing == nil ? String(localized: "hub.teams.create") : String(localized: "hub.teams.save"))
                    }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .disabled(cleanName.isEmpty || saving)
            }
        }
        .padding(24)
        .frame(width: 680)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
        .onAppear {
            guard let editing else { return }
            name = editing
            color = MochiTeams.color(editing)
            picked = Set(candidates.filter { $0.team == editing }.map(\.id))
        }
    }

    /// The candidates by project: the folder of their repository, the site a Prod Watch checks,
    /// the others last.
    struct Project: Identifiable { let name: String; let mochis: [BrainMochi]; var id: String { name } }

    private var projects: [Project] {
        var order: [String] = []
        var by: [String: [BrainMochi]] = [:]
        for m in candidates {
            // a Mochi that follows another one (Ship Log after Release Prep) goes with its project
            let followed = m.on == "after" ? mochis.first { $0.id == m.after } : nil
            let key = Self.project(of: m) ?? followed.flatMap { Self.project(of: $0) } ?? ""
            if by[key] == nil { order.append(key) }
            by[key, default: []].append(m)
        }
        order.sort { a, b in a.isEmpty != b.isEmpty ? !a.isEmpty : a.localizedCaseInsensitiveCompare(b) == .orderedAscending }
        return order.map { Project(name: $0, mochis: by[$0] ?? []) }
    }

    static func project(of m: BrainMochi) -> String? {
        if let r = m.repo, !r.isEmpty { return URL(fileURLWithPath: r).lastPathComponent }
        if let u = m.urls?.first, let host = URL(string: u)?.host { return host.replacingOccurrences(of: "www.", with: "") }
        return nil
    }

    private func projectHeader(_ p: Project) -> some View {
        let all = p.mochis.allSatisfy { picked.contains($0.id) }
        return HStack(spacing: 8) {
            Image(systemName: p.name.isEmpty ? "tray" : "folder")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(HubTheme.secondary)
            Text(verbatim: p.name.isEmpty ? String(localized: "hub.teams.no-project") : p.name)
                .font(.system(size: 12.5, weight: .bold, design: p.name.isEmpty ? .default : .monospaced))
            Text(verbatim: "\(p.mochis.count)")
                .font(.system(size: 10.5, weight: .bold, design: .rounded))
                .foregroundColor(HubTheme.secondary)
            Spacer(minLength: 0)
            Button(all ? String(localized: "hub.teams.pick-none") : String(localized: "hub.teams.pick-all")) {
                withAnimation(.easeOut(duration: 0.12)) {
                    for m in p.mochis { if all { picked.remove(m.id) } else { picked.insert(m.id) } }
                }
            }
            .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: color)))
        }
    }

    private func pickTile(_ m: BrainMochi) -> some View {
        let on = picked.contains(m.id)
        let elsewhere = (m.team ?? "").isEmpty || m.team == editing ? nil : m.team
        return Button {
            withAnimation(.easeOut(duration: 0.12)) { if on { picked.remove(m.id) } else { picked.insert(m.id) } }
        } label: {
            HStack(spacing: 9) {
                HubLiveMochi(color: m.color, size: 26, state: on ? .idle : .sleeping, look: m.outfit)
                    .frame(width: 32, height: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: m.name).font(.system(size: 12.5, weight: .semibold))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    // what starts it, then the team it's in for now
                    Text(verbatim: [HubMochisTeamPage.startText(m),
                                    elsewhere.map { String(format: String(localized: "hub.teams.in %@"), $0) }]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.system(size: 10.5))
                        .foregroundColor(HubTheme.secondary)
                        .lineLimit(1)
                }
                .help(m.name)
                Spacer(minLength: 4)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 15))
                    .foregroundColor(on ? Color(hex: color) : HubTheme.muted)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on ? Color(hex: color).opacity(0.12) : HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(on ? Color(hex: color).opacity(0.55) : HubTheme.line))
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var leadRow: some View {
        if let lead {
            HStack(spacing: 10) {
                HubLiveMochi(color: lead.color, size: 28, state: .idle, look: lead.outfit)
                    .frame(width: 34, height: 32)
                Text(String(format: String(localized: "hub.teams.led-by %@"), lead.name))
                    .font(.system(size: 12.5, weight: .semibold))
                Spacer(minLength: 0)
            }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                Toggle(isOn: $withLead) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(String(localized: "hub.teams.with-lead")).font(.system(size: 13, weight: .semibold))
                        Text(String(localized: "hub.teams.with-lead-detail"))
                            .font(.system(size: 11.5))
                            .foregroundColor(HubTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .toggleStyle(.switch)
                .controlSize(.small)
                if withLead {
                    HStack(spacing: 12) {
                        Picker("", selection: $everyDay) {
                            Text(String(localized: "hub.teams.weekdays")).tag(false)
                            Text(String(localized: "hub.teams.every-day")).tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .fixedSize()
                        DatePicker("", selection: $time, displayedComponents: .hourAndMinute)
                            .labelsHidden()
                            .fixedSize()
                    }
                    .padding(.leading, 2)
                    .transition(.opacity)
                }
            }
        }
    }

    private struct Reply: Decodable { var ok: Bool? = nil; var id: String? = nil; var error: String? = nil }

    private func save() {
        let team = cleanName
        guard !team.isEmpty, !saving else { return }
        saving = true
        error = nil
        MochiTeams.set(team, color: color)
        let ids = candidates.filter { picked.contains($0.id) }.map(\.id).joined(separator: ",")
        var args = ["team", "set", team, "--ids", ids, "--color", color, "--json"]
        if let editing, editing != team { args += ["--was", editing] }
        let hm = Calendar.current.dateComponents([.hour, .minute], from: time)
        let schedule = "\(everyDay ? "daily" : "weekdays") \(String(format: "%02d:%02d", hm.hour ?? 8, hm.minute ?? 0))"
        let addLead = lead == nil && withLead
        Task {
            defer { saving = false }
            let r = try? await BrainRunner.shared.run(args, as: Reply.self)
            guard r?.ok == true else { error = r?.error ?? String(localized: "hub.mochis.create-old-brain"); return }
            if addLead {
                let l = try? await BrainRunner.shared.run(["team", "lead", team, "--schedule", schedule, "--color", color, "--json"], as: Reply.self)
                if l?.id == nil { error = l?.error ?? String(localized: "hub.mochis.create-old-brain"); return }
            }
            done(true)
        }
    }
}
#endif
