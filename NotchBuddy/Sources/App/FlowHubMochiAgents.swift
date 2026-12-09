#if !APPSTORE
import AppKit
import SwiftUI

// The Mochis section: small agents that work from your memory (`brain mochi …`).
// Team: each Mochi, its schedule, its switch, Run now. Results: what they wrote, newest first.
// Phase 0: a Mochi reads (your recent conversations, new memories, open tasks) and writes a result;
// it can't act. Each one is a Markdown file in ~/CoucouBrain/mochis/, readable and editable by hand.

/// The mail a mail Mochi answered (its text stays in Mail).
struct BrainMochiMailRef: Decodable, Equatable {
    let from: String
    let subject: String
    let date: String?
    let account: String?
    let mailbox: String?
    let messageId: Int?

    /// Enough of the message to open a reply to it in Mail.
    var message: MailMessage? {
        guard let account, let mailbox, let messageId else { return nil }
        return MailMessage(messageId: messageId, account: account, mailbox: mailbox, sender: from,
                           subject: subject, date: Date(), isRead: true)
    }
}

/// What a repo Mochi worked on: an issue, a pull request, a CI run.
struct BrainMochiItem: Decodable, Equatable {
    let type: String
    let number: Int?
    let title: String
    let url: String?
}

/// What a repo Mochi made and that waits for a click: open the draft PR, post the review, post the reply.
struct BrainMochiProposal: Decodable, Equatable {
    /// "pr", "review", "issue-comment" or "close" (PR Triage: PRs to close, each with its comment)
    let type: String
    let title: String?
    let pr: Int?
    let issue: Int?
    /// What would be posted or opened: shown before the click (Telegram, WhatsApp)
    var body: String? = nil
    var prs: [ClosePR]? = nil

    struct ClosePR: Decodable, Equatable {
        let number: Int
        let title: String
    }
}

struct BrainMochiRun: Decodable, Identifiable {
    let t: String
    let trigger: String
    let status: String
    let input: BrainMochiMailRef?
    let ms: Int
    let file: String?
    let error: String?
    var item: BrainMochiItem? = nil
    var proposal: BrainMochiProposal? = nil
    /// The Coucou Cloud run it mirrors, when the Cloud did it
    var cloud: String? = nil
    /// An autonomous Mochi did it on its own: posted (url), or tried and failed (error)
    var auto: BrainMochiAuto? = nil
    var usage: BrainMochiUsage? = nil
    var id: String { t + status }
}

struct BrainMochiAuto: Decodable {
    let state: String
    var url: String? = nil
    var error: String? = nil
}

struct BrainMochiWaiting: Decodable, Identifiable {
    let t: String
    let proposal: BrainMochiProposal
    let item: BrainMochiItem?
    var id: String { t }
}

struct BrainMochi: Decodable, Identifiable {
    let id: String
    let name: String
    /// "brief" (its schedule), "mail" (a mail that arrived), "repo" (works in a copy of a
    /// repository), "watch" (Prod Watch: checks addresses)
    let kind: String?
    /// The ready-made Mochi it was made from, if any
    var preset: String? = nil
    /// A repo Mochi's repository
    var repo: String? = nil
    /// What starts it: schedule, manual, issue-label, ci-failed, pr-opened, issue-opened, watch
    var on: String? = nil
    /// on "after": the Mochi it follows
    var after: String? = nil
    var label: String? = nil
    var urls: [String]? = nil
    /// Proposals waiting for a click, newest first
    var waiting: [BrainMochiWaiting]? = nil
    /// Runs in Coucou Cloud (Mochis › Cloud): the Mac no longer watches GitHub for it
    var cloud: Bool? = nil
    /// For a mail Mochi: "vip", "all", or words the sender or subject must contain
    let mail: String?
    let color: String
    let outfit: String
    let schedule: String
    let level: String
    let budget: Int
    let model: String
    let access: String
    let enabled: Bool
    let file: String
    let last: BrainMochiRun?
    let next: String?
    let runsToday: Int
    let running: Bool
    /// Its team on the Mochis page; empty or nil = none
    var team: String? = nil
    /// Leads its team: looks at the team's work, sends the right Mochis, writes one report
    var lead: Bool? = nil
    /// Keeps a notebook of what it learns from its runs
    var learns: Bool? = nil
    /// The services it may read (github, stripe…)
    var services: [String]? = nil
    /// Asleep until then (ISO), a click still runs it
    var pausedUntil: String? = nil
    /// Where it doesn't report: notch, phone, telegram, whatsapp
    var quiet: [String]? = nil
    /// Today's runs, for the Day view (absent from a brain older than 0.10)
    var today: [BrainMochiTodayRun]? = nil
}

/// One of today's runs: when, how it went, what woke it up.
struct BrainMochiTodayRun: Decodable, Hashable {
    let t: String
    let status: String
    let trigger: String
}

/// What a run cost, at API rates.
struct BrainMochiUsage: Decodable {
    let costUsd: Double
}

/// `brain mochi show <id> --json`: a Mochi with its instructions, for the editor.
struct BrainMochiFull: Decodable {
    let id: String
    let name: String
    let kind: String?
    var on: String? = nil
    var repo: String? = nil
    var urls: [String]? = nil
    let mail: String?
    let instructions: String
    let color: String
    let outfit: String
    let schedule: String
    let budget: Int
    let access: String
    var level: String? = nil
    var tools: String? = nil
    var tone: String? = nil
    var length: String? = nil
    var lang: String? = nil
    var after: String? = nil
    var team: String? = nil
    var learns: Bool? = nil
    var services: [String]? = nil
    var quiet: [String]? = nil
}

struct BrainMochiList: Decodable {
    let scheduler: Bool
    let mochis: [BrainMochi]
}

struct HubMochisTeamPage: View {
    @ObservedObject var router: HubRouter
    @State private var list: BrainMochiList?
    @State private var loading = true
    @State private var failed = false
    @State private var running: Set<String> = []
    @State private var notice: String?
    @State private var editing: MochiDraft?
    @State private var removing: BrainMochi?
    @State private var presets: [BrainMochiPreset] = []
    @State private var askingURLs: BrainMochiPreset?
    @State private var creating = false
    @State private var opened: MochiRef?
    @AppStorage("mochisTeamLayout") private var layoutRaw = MochiTeamLayout.tiles.rawValue
    /// Pinned Mochis (shown first) and the order set by hand: ids, comma-separated
    @AppStorage("mochisPinned") private var pinnedRaw = ""
    @AppStorage("mochisOrder") private var orderRaw = ""
    /// The teams folded on the page, by name ("" = No team), one per line
    @AppStorage("mochisTeamsFolded") private var foldedRaw = ""
    @State private var category = "all"
    @State private var query = ""
    @State private var importing = false
    /// A community team's file being imported
    @State private var communityFile: CommunityFile?
    struct CommunityFile: Identifiable { let url: String; var id: String { url } }
    /// The team sheet: a new team (nil) or the one changed
    @State private var teamSheet: TeamSheetRef?
    struct TeamSheetRef: Identifiable { let editing: String?; var id: String { editing ?? "" } }


    private var pinned: [String] { pinnedRaw.split(separator: ",").map(String.init) }

    /// The Mochi whose sheet is open (its latest state is read from the list).
    struct MochiRef: Identifiable { let id: String }

    private var layout: Binding<MochiTeamLayout> {
        Binding(get: { MochiTeamLayout(rawValue: layoutRaw) ?? .tiles }, set: { layoutRaw = $0.rawValue })
    }

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.mochis-team"),
                        subtitle: String(localized: "hub.mochis.subtitle")) {
            HStack(spacing: 10) {
                Button {
                    importing = true
                } label: {
                    Label(String(localized: "hub.mochis.import"), systemImage: "square.and.arrow.down")
                }
                .buttonStyle(HubButtonStyle())
                if !(list?.mochis.isEmpty ?? true) {
                    Button {
                        teamSheet = TeamSheetRef(editing: nil)
                    } label: {
                        Label(String(localized: "hub.teams.new"), systemImage: "person.3")
                    }
                    .buttonStyle(HubButtonStyle())
                }
                Button {
                    creating = true
                } label: {
                    Label(String(localized: "hub.mochis.new"), systemImage: "plus")
                }
                .buttonStyle(HubButtonStyle(primary: true))
            }
        } content: {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if let list {
                if let notice {
                    Text(notice).font(.system(size: 12)).foregroundColor(HubTheme.body)
                }
                if !list.mochis.isEmpty {
                    MochiTeamBar(mochis: list.mochis, layout: layout)
                    // once a team has its lead, missions go through it (in its card)
                    if !list.mochis.contains(where: { $0.lead == true }) {
                        MochiTeamLead(mochis: list.mochis) { Task { await load() } }
                    }
                    HStack(spacing: 12) {
                        MochiCategoryPills(categories: MochiCategories.team(list.mochis), selection: $category)
                        if list.mochis.count > 3 { MochiSearchField(query: $query) }
                    }
                    let shown = MochiCategories.apply(ordered(list.mochis), category: category, query: query)
                    if shown.isEmpty {
                        Text(String(localized: "hub.mochis.filter-none"))
                            .font(.system(size: 12.5))
                            .foregroundColor(HubTheme.secondary)
                    }
                    team(shown)
                }
                if !presets.isEmpty {
                    MochiPresetGallery(presets: presets) { add($0) }
                        .padding(.top, 10)
                }
                MochiCommunityGallery { communityFile = CommunityFile(url: $0) }
                    .padding(.top, 10)
            } else {
                HubEmptyState(text: failed ? String(localized: "hub.mochis.error") : String(localized: "hub.mochis.empty"), state: .sleeping, color: "#22D3EE")
            }
        }
        .task { await load() }
        // the board follows them live: read again every few seconds while it shows
        .task(id: layoutRaw) {
            while layoutRaw == MochiTeamLayout.board.rawValue, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(6))
                guard !Task.isCancelled, layoutRaw == MochiTeamLayout.board.rawValue else { break }
                if let l = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) { list = l }
            }
        }
        .sheet(item: $editing) { d in
            MochiEditor(draft: d) { editing = nil; Task { await load() } }
        }
        .sheet(isPresented: $creating) {
            MochiCreator { created in
                creating = false
                Task {
                    await load()
                    if let created { opened = MochiRef(id: created) }
                }
            }
        }
        .sheet(item: $opened) { ref in
            if let m = list?.mochis.first(where: { $0.id == ref.id }) {
                MochiSheet(mochi: m, busy: running.contains(m.id) || m.running,
                           run: { run(m) },
                           // another sheet or an alert can't open while this one is closing
                           edit: { opened = nil; Task { try? await Task.sleep(for: .milliseconds(350)); edit(m) } },
                           duplicate: { opened = nil; Task { try? await Task.sleep(for: .milliseconds(350)); duplicate(m) } },
                           setEnabled: { setEnabled(m, $0) },
                           remove: { opened = nil; Task { try? await Task.sleep(for: .milliseconds(350)); removing = m } },
                           close: { opened = nil })
            }
        }
        .sheet(item: $teamSheet) { ref in
            MochiTeamSheet(mochis: list?.mochis ?? [], editing: ref.editing) { changed in
                teamSheet = nil
                if changed { Task { await load() } }
            }
        }
        .sheet(item: $communityFile) { f in
            MochiImportSheet(startURL: f.url) { added in
                communityFile = nil
                if added > 0 {
                    notice = String(format: String(localized: "hub.mochis.import-done %lld"), added)
                    Task { await load() }
                }
            }
        }
        .sheet(isPresented: $importing) {
            MochiImportSheet { added in
                importing = false
                if added > 0 {
                    notice = String(format: String(localized: "hub.mochis.import-done %lld"), added)
                    Task { await load() }
                }
            }
        }
        .sheet(item: $askingURLs) { p in
            MochiURLsSheet(preset: p) { urls in
                askingURLs = nil
                if let urls { add(p, urls: urls) }
            }
        }
        .alert(String(format: String(localized: "hub.mochis.remove-title"), removing?.name ?? ""),
               isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button(String(localized: "hub.mochis.remove"), role: .destructive) {
                if let m = removing {
                    Task {
                        _ = try? await BrainRunner.shared.run(["mochi", "remove", m.id, "--json"])
                        await load()
                    }
                }
                removing = nil
            }
            Button(String(localized: "hub.memory.settings.wipe.cancel"), role: .cancel) { removing = nil }
        } message: {
            Text(String(localized: "hub.mochis.remove-message"))
        }
    }

    /// The Mochis in the order set by hand (the others after, as brain lists them).
    private func ordered(_ mochis: [BrainMochi]) -> [BrainMochi] {
        let order = orderRaw.split(separator: ",").map(String.init)
        return mochis.enumerated().sorted { a, b in
            let ia = order.firstIndex(of: a.element.id) ?? Int.max, ib = order.firstIndex(of: b.element.id) ?? Int.max
            return ia == ib ? a.offset < b.offset : ia < ib
        }.map(\.element)
    }

    /// The Mochis, the pinned ones first, in the layout picked above them. As tiles or the list,
    /// by team (all of them, or one team's pill): each team under its title, its lead on top.
    @ViewBuilder
    private func team(_ mochis: [BrainMochi]) -> some View {
        let pins = pinned
        let all = mochis.filter { pins.contains($0.id) } + mochis.filter { !pins.contains($0.id) }
        let groups = query.trimmingCharacters(in: .whitespaces).isEmpty && (category == "all" || category.hasPrefix("team:"))
            ? MochiTeamGroup.groups(all) : []
        switch layout.wrappedValue {
        case .day:
            MochiDayView(mochis: all) { opened = MochiRef(id: $0.id) }
        case .board:
            MochiBoardView(mochis: all, busy: running) { opened = MochiRef(id: $0.id) }
        case .list, .tiles:
            if groups.isEmpty {
                flat(all)
            } else {
                ForEach(groups) { g in
                    MochiTeamSection(group: g, busy: running,
                                     open: { opened = MochiRef(id: $0.id) },
                                     run: { run($0) },
                                     setEnabled: { setEnabled($0, $1) },
                                     edit: { teamSheet = TeamSheetRef(editing: g.team) },
                                     addLead: { addLead(g.team) },
                                     ungroup: { ungroup(g.team) },
                                     changed: { Task { await load() } },
                                     folded: foldedTeams.contains(Self.foldKey(g.team)),
                                     toggleFold: { toggleFold(g.team) }) { members in
                        flat(members, showTeam: g.team.isEmpty, ledBy: g.lead?.name)
                    }
                    .transition(.opacity)
                }
            }
        }
    }

    /// Mochis as tiles or as the list.
    @ViewBuilder
    private func flat(_ all: [BrainMochi], showTeam: Bool = true, ledBy: String? = nil) -> some View {
        if layout.wrappedValue == .list {
            ForEach(all) { m in
                mochiBlock(m).contextMenu { menu(m, in: all) }
                    .transition(.opacity.combined(with: .scale(scale: 0.97)))
            }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 200), spacing: 12)], spacing: 12) {
                ForEach(all) { m in
                    MochiTile(mochi: m, busy: running.contains(m.id) || m.running,
                              open: { opened = MochiRef(id: m.id) },
                              setEnabled: { setEnabled(m, $0) },
                              showTeam: showTeam, ledBy: ledBy)
                        .contextMenu { menu(m, in: all) }
                        .transition(.opacity.combined(with: .scale(scale: 0.92)))
                }
            }
        }
    }

    private var foldedTeams: [String] { foldedRaw.split(separator: "\n").map(String.init) }
    /// "No team" has no name: it is kept as "-"
    private static func foldKey(_ team: String) -> String { team.isEmpty ? "-" : team }

    private func toggleFold(_ team: String) {
        var folded = foldedTeams
        let key = Self.foldKey(team)
        if let i = folded.firstIndex(of: key) { folded.remove(at: i) } else { folded.append(key) }
        withAnimation(.easeOut(duration: 0.2)) { foldedRaw = folded.joined(separator: "\n") }
    }

    /// A lead for a team, at its usual time, off like any new Mochi.
    private func addLead(_ team: String) {
        notice = nil
        Task {
            struct Reply: Decodable { let id: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["team", "lead", team, "--color", MochiTeams.color(team), "--json"], as: Reply.self)
            if let e = r?.error { notice = e } else if r?.id == nil { notice = String(localized: "hub.mochis.create-old-brain") }
            await load()
        }
    }

    /// The team's Mochis leave it (they stay, without a team; its lead is turned off).
    private func ungroup(_ team: String) {
        teamChange(["team", "set", "", "--ids", "", "--was", team, "--json"])
    }

    /// One Mochi to another team, or out of its team ("").
    private func moveToTeam(_ m: BrainMochi, _ team: String) {
        teamChange(["team", "set", team, "--add", m.id, "--json"])
    }

    private func teamChange(_ args: [String]) {
        notice = nil
        Task {
            struct Reply: Decodable { let ok: Bool?; let error: String? }
            let r = try? await BrainRunner.shared.run(args, as: Reply.self)
            if let e = r?.error { notice = e } else if r?.ok != true { notice = String(localized: "hub.mochis.create-old-brain") }
            await load()
        }
    }

    /// A Mochi's right-click: run, pin, move, edit, duplicate, remove.
    @ViewBuilder
    private func menu(_ m: BrainMochi, in group: [BrainMochi]) -> some View {
        if m.kind != "watch" {
            Button(String(localized: "hub.mochis.run-now")) { run(m) }
                .disabled(running.contains(m.id) || m.running || m.runsToday >= m.budget)
        }
        Button(pinned.contains(m.id) ? String(localized: "hub.mochis.unpin") : String(localized: "hub.mochis.pin")) { togglePin(m) }
        Menu(String(localized: "hub.teams.move")) {
            ForEach(MochiTeams.names.filter { $0 != m.team }, id: \.self) { t in
                Button(t) { moveToTeam(m, t) }
            }
            if !(m.team ?? "").isEmpty {
                Divider()
                Button(String(localized: "hub.teams.none")) { moveToTeam(m, "") }
            }
            Divider()
            Button(String(localized: "hub.teams.new-ellipsis")) { teamSheet = TeamSheetRef(editing: nil) }
        }
        if group.count > 1 {
            Button(String(localized: "hub.mochis.move-up")) { move(m, by: -1, in: group) }
                .disabled(group.first?.id == m.id)
            Button(String(localized: "hub.mochis.move-down")) { move(m, by: 1, in: group) }
                .disabled(group.last?.id == m.id)
        }
        Divider()
        Button(String(localized: "hub.mochis.edit")) { edit(m) }
        Button(String(localized: "hub.mochis.duplicate")) { duplicate(m) }
        Button(String(localized: "hub.mochis.open-file")) { NSWorkspace.shared.open(URL(fileURLWithPath: m.file)) }
        Divider()
        Button(String(localized: "hub.mochis.export")) { share([m], name: m.id) }
        if let team = m.team, !team.isEmpty, let all = list?.mochis {
            Button(String(format: String(localized: "hub.mochis.export-team %@"), team)) {
                share(all.filter { $0.team == team }, name: team)
            }
        }
        Divider()
        Button(String(localized: "hub.mochis.remove"), role: .destructive) { removing = m }
    }

    private func share(_ mochis: [BrainMochi], name: String) {
        Task { if let e = await MochiShare.export(mochis, name: name) { notice = e } }
    }

    private func togglePin(_ m: BrainMochi) {
        var pins = pinned
        if let i = pins.firstIndex(of: m.id) { pins.remove(at: i) } else { pins.append(m.id) }
        withAnimation(.easeOut(duration: 0.2)) { pinnedRaw = pins.joined(separator: ",") }
    }

    /// Swaps a Mochi with its neighbour in its group; the order is kept for the whole team.
    private func move(_ m: BrainMochi, by step: Int, in group: [BrainMochi]) {
        guard let i = group.firstIndex(where: { $0.id == m.id }), group.indices.contains(i + step),
              let all = list?.mochis else { return }
        var order = ordered(all).map(\.id)
        let other = group[i + step].id
        guard let a = order.firstIndex(of: m.id), let b = order.firstIndex(of: other) else { return }
        order.swapAt(a, b)
        withAnimation(.easeOut(duration: 0.2)) { orderRaw = order.joined(separator: ",") }
    }

    /// A copy of the Mochi, opened in the editor: saved as a new one on click.
    private func duplicate(_ m: BrainMochi) {
        Task {
            if let full = try? await BrainRunner.shared.run(["mochi", "show", m.id, "--json"], as: BrainMochiFull.self) {
                var d = MochiDraft(full)
                d.mochiId = nil
                d.name = String(format: String(localized: "hub.mochis.copy-name %@"), full.name)
                editing = d
            }
        }
    }

    private func edit(_ m: BrainMochi) {
        Task {
            if let full = try? await BrainRunner.shared.run(["mochi", "show", m.id, "--json"], as: BrainMochiFull.self) {
                editing = MochiDraft(full)
            }
        }
    }

    private func load() async {
        do {
            let l = try await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self)
            Self.names = Dictionary(l.mochis.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
            MochiTeams.remember(l.mochis)
            #if PHONE_LINK
            MochiServiceFeed.remember(l.mochis)
            #endif
            list = l
            failed = false
        } catch {
            failed = true
        }
        presets = (try? await BrainRunner.shared.run(["mochi", "presets", "--json"], as: [BrainMochiPreset].self)) ?? []
        loading = false
    }

    /// A ready-made Mochi: its repository (or the addresses it watches) first, then it's added, off.
    private func add(_ p: BrainMochiPreset, urls: String? = nil) {
        var args = ["mochi", "add", p.id, "--json"]
        if p.needsRepo {
            guard let repo = Self.pickRepository() else { return }
            args += ["--repo", repo]
        }
        if p.kind == "watch" {
            guard let urls else { askingURLs = p; return }
            args += ["--urls", urls]
        }
        notice = nil
        Task {
            struct Reply: Decodable { let id: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(args, as: Reply.self)
            if let e = r?.error { notice = e }
            await load()
        }
    }

    /// The folder of a git repository, chosen in an open panel.
    static func pickRepository() -> String? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.message = String(localized: "hub.mochis.pick-repo")
        panel.prompt = String(localized: "hub.mochis.pick-repo-button")
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        return url.path
    }

    static func proposalText(_ w: BrainMochiWaiting) -> String {
        switch w.proposal.type {
        case "pr":     return String(format: String(localized: "hub.mochis.proposal-pr %@"), w.proposal.title ?? w.item?.title ?? "")
        case "review": return String(format: String(localized: "hub.mochis.proposal-review %lld"), w.proposal.pr ?? 0)
        case "close":  return String(format: String(localized: "hub.mochis.proposal-close %lld"), w.proposal.prs?.count ?? 0)
        default:       return String(format: String(localized: "hub.mochis.proposal-reply %lld"), w.proposal.issue ?? 0)
        }
    }

    static func applyLabel(_ type: String) -> String {
        switch type {
        case "pr":     return String(localized: "mochi.proposal.open-pr")
        case "review": return String(localized: "mochi.proposal.post-review")
        case "close":  return String(localized: "mochi.proposal.close-prs")
        default:       return String(localized: "mochi.proposal.post-reply")
        }
    }

    /// What starts a Mochi, said in a tag.
    static func startText(_ m: BrainMochi) -> String {
        if m.kind == "mail" { return mailText(m.mail ?? "vip") }
        switch m.on {
        case "issue-label":
            let label = String(format: String(localized: "hub.mochis.on-issue-label %@"), m.label ?? "mochi")
            return m.schedule == "manual" ? label : label + " · " + scheduleText(m.schedule)
        case "ci-failed":    return String(localized: "hub.mochis.on-ci-failed")
        case "pr-opened":    return String(localized: "hub.mochis.on-pr-opened")
        case "issue-opened": return String(localized: "hub.mochis.on-issue-opened")
        case "watch":        return String(localized: "hub.mochis.on-watch")
        case "after":        return String(format: String(localized: "hub.mochis.on-after %@"), names[m.after ?? ""] ?? m.after ?? "?")
        default:             return scheduleText(m.schedule)
        }
    }

    /// The Mochis' names by id, for "After Night Shift" (kept by the last list).
    nonisolated(unsafe) static var names: [String: String] = [:]

    private func run(_ m: BrainMochi) {
        running.insert(m.id)
        notice = nil
        if m.kind == "mail" {
            // a mail Mochi answers the latest mail it listens to; its draft comes in the notch
            Task {
                switch await MochiCenter.shared.answerLatest(m) {
                case .answering(let message):
                    notice = String(format: String(localized: "hub.mochis.answering %@"), message.senderName)
                case .mailClosed:
                    notice = String(localized: "hub.mochis.mail-closed")
                case .noMail:
                    notice = String(localized: "hub.mochis.no-mail")
                }
                running.remove(m.id)
                await load()
            }
            return
        }
        Task {
            _ = try? await BrainRunner.shared.run(["mochi", "run", m.id, "--json"])
            running.remove(m.id)
            await load()
        }
    }

    private func setEnabled(_ m: BrainMochi, _ on: Bool) {
        Task {
            struct Reply: Decodable { let ok: Bool; let scheduler: Bool; let error: String? }
            if let r = try? await BrainRunner.shared.run(["mochi", "enable", m.id, on ? "on" : "off", "--json"], as: Reply.self),
               let e = r.error {
                notice = String(format: String(localized: "hub.mochis.scheduler-error"), e)
            }
            await load()
        }
    }

    // MARK: One Mochi: its card, its last result, its runs

    @ViewBuilder
    private func mochiBlock(_ m: BrainMochi) -> some View {
        let busy = running.contains(m.id) || m.running
        HubCard(padding: 20) {
            HStack(alignment: .top, spacing: 16) {
                HubLiveMochi(color: m.color, size: 52,
                             state: busy ? .working : (m.enabled ? .idle : .sleeping),
                             look: m.outfit)
                    .frame(width: 60)
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: m.name).font(.system(size: 16, weight: .bold))
                    HStack(spacing: 8) {
                        if m.cloud == true { CloudBadge() }
                        MochiTag(text: Self.startText(m), color: HubTheme.secondary)
                        if let repo = m.repo {
                            MochiTag(text: URL(fileURLWithPath: repo).lastPathComponent, color: Color(hex: m.color))
                        }
                        if m.kind == "watch" {
                            // Prod Watch asks nothing and has no budget: its addresses instead
                            ForEach(m.urls ?? [], id: \.self) { u in
                                MochiTag(text: URL(string: u)?.host ?? u, color: Color(hex: m.color))
                            }
                        } else {
                            MochiTag(text: Self.levelText(m.level), color: Color(hex: m.level == "autonome" ? "#C084FC" : "#34D399"))
                            MochiTag(text: String(format: String(localized: "hub.mochis.budget"), m.runsToday, m.budget), color: HubTheme.secondary)
                        }
                    }
                    Text(m.kind == "watch" && m.last == nil ? String(localized: "hub.mochis.urls-note") : statusLine(m, busy: busy))
                        .font(.system(size: 12))
                        .foregroundColor(m.last?.status == "error" && !busy ? Color(hex: "#FF6B6B") : HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                HStack(spacing: 10) {
                    if m.kind != "watch" {
                    Button {
                        run(m)
                    } label: {
                        HStack(spacing: 5) {
                            if busy { ProgressView().controlSize(.mini) } else { Image(systemName: "play.fill").font(.system(size: 9)) }
                            Text(busy ? String(localized: "hub.mochis.running") : String(localized: "hub.mochis.run-now"))
                        }
                    }
                    .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: m.color)))
                    .disabled(busy || m.runsToday >= m.budget)
                    }
                    Toggle("", isOn: Binding(get: { m.enabled }, set: { setEnabled(m, $0) }))
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .labelsHidden()
                        .help(m.enabled ? String(localized: "hub.mochis.turn-off") : String(localized: "hub.mochis.turn-on"))
                }
            }
            HubDivider()
            HStack(spacing: 14) {
                Button(String(localized: "hub.mochis.open-sheet")) { opened = MochiRef(id: m.id) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(HubTheme.text)
                if m.last?.file != nil {
                    Button(String(localized: "hub.mochis.see-results")) { router.page = .mochisResults }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(Color(hex: "#A78BFA"))
                }
                Button(String(localized: "hub.mochis.edit")) { edit(m) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(HubTheme.text)
                Button(String(localized: "hub.mochis.open-file")) {
                    NSWorkspace.shared.open(URL(fileURLWithPath: m.file))
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: m.color))
                Text(m.kind == "watch" ? String(localized: "hub.mochis.watch-no-ai")
                     : m.access == "api" ? String(localized: "hub.mochis.access-api") : String(localized: "hub.mochis.access-subscription"))
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.muted)
                    .lineLimit(2)
                Spacer(minLength: 8)
                HubIconButton(symbol: "trash", help: String(localized: "hub.mochis.remove")) { removing = m }
            }
        }
    }

    private func statusLine(_ m: BrainMochi, busy: Bool) -> String {
        if busy { return String(localized: "hub.mochis.status-running") }
        var parts: [String] = []
        if let last = m.last {
            switch last.status {
            case "ok":    parts.append(String(format: String(localized: "hub.mochis.status-ok"), Self.when(last.t), Double(last.ms) / 1000))
            case "error": parts.append(String(format: String(localized: "hub.mochis.status-error"), last.error ?? ""))
            default:      parts.append(String(format: String(localized: "hub.mochis.status-skipped"), last.error ?? ""))
            }
        } else {
            parts.append(String(localized: "hub.mochis.status-never"))
        }
        if let next = m.next { parts.append(String(format: String(localized: "hub.mochis.status-next"), Self.when(next))) }
        // a mail Mochi listens only while Mail is open (Coucou never opens it)
        if m.kind == "mail", m.enabled,
           !NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier == "com.apple.mail" }) {
            parts.append(String(localized: "hub.mochis.mail-closed"))
        }
        return parts.joined(separator: " · ")
    }

    static func when(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let d = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return iso }
        return d.formatted(.relative(presentation: .named))
    }

    static func scheduleText(_ s: String) -> String {
        let parts = s.split(separator: " ")
        if parts.count == 3, parts[0].lowercased() == "weekly",
           let dow = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].firstIndex(of: parts[1].lowercased()) {
            return String(format: String(localized: "hub.mochis.schedule-weekly %@ %@"), Calendar.current.weekdaySymbols[dow], String(parts[2]))
        }
        guard parts.count == 2 else { return String(localized: "hub.mochis.schedule-manual") }
        let time = String(parts[1])
        switch parts[0].lowercased() {
        case "daily":    return String(format: String(localized: "hub.mochis.schedule-daily"), time)
        case "weekdays": return String(format: String(localized: "hub.mochis.schedule-weekdays"), time)
        default:         return String(localized: "hub.mochis.schedule-manual")
        }
    }

    static func mailText(_ filter: String) -> String {
        switch filter.lowercased() {
        case "vip":        return String(localized: "hub.mochis.mail-vip")
        case "all", "tous": return String(localized: "hub.mochis.mail-all")
        default:           return String(format: String(localized: "hub.mochis.mail-words %@"), filter)
        }
    }

    static func levelText(_ level: String) -> String {
        switch level {
        case "brouillon": return String(localized: "hub.mochis.level-draft")
        case "demander":  return String(localized: "hub.mochis.level-ask")
        case "autonome":  return String(localized: "hub.mochis.level-auto")
        default:          return String(localized: "hub.mochis.level-read")
        }
    }
}

/// Mochis › Results: everything the Mochis wrote, newest first. The newest is open; a click on
/// another opens it.
struct HubMochisResultsPage: View {
    struct Entry: Identifiable {
        let mochi: BrainMochi
        let run: BrainMochiRun
        var id: String { mochi.id + run.t }
    }

    @State private var entries: [Entry] = []
    @State private var loading = true
    @State private var open: String?
    @State private var notice: String?

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.mochis-results"),
                        subtitle: String(localized: "hub.mochis.results-subtitle")) {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if entries.isEmpty {
                HubEmptyState(text: String(localized: "hub.mochis.results-empty"), state: .sleeping, color: "#A78BFA")
            } else {
                VStack(spacing: 12) {
                    if let notice {
                        Text(notice).font(.system(size: 12)).foregroundColor(HubTheme.body)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    ForEach(entries) { e in entryCard(e) }
                }
            }
        }
        .task { await load() }
        .onReceive(NotificationCenter.default.publisher(for: MochiResultsFocus.changed)) { _ in
            Task { await load() }
        }
    }

    private func load() async {
        var out: [Entry] = []
        if let list = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) {
            for m in list.mochis {
                let runs = (try? await BrainRunner.shared.run(["mochi", "runs", m.id, "--json"], as: [BrainMochiRun].self)) ?? []
                out += runs.filter { $0.status == "ok" && $0.file != nil }.map { Entry(mochi: m, run: $0) }
            }
        }
        entries = out.sorted { $0.run.t > $1.run.t }
        if let f = MochiResultsFocus.file, let e = entries.first(where: { $0.run.file == f }) {
            open = e.id
            MochiResultsFocus.file = nil
        } else if open == nil {
            open = entries.first?.id
        }
        loading = false
    }

    @ViewBuilder
    private func entryCard(_ e: Entry) -> some View {
        let isOpen = open == e.id
        HubCard(padding: 18) {
            Button {
                withAnimation(.spring(response: 0.36, dampingFraction: 0.86)) { open = isOpen ? nil : e.id }
            } label: {
                HStack(spacing: 12) {
                    HubLiveMochi(color: e.mochi.color, size: 30, state: .idle, look: e.mochi.outfit)
                        .frame(width: 40)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 7) {
                            Text(verbatim: e.mochi.name).font(.system(size: 14, weight: .semibold)).foregroundColor(HubTheme.text)
                            if e.run.cloud != nil { CloudBadge() }
                        }
                        Text((e.run.input.map { String(format: String(localized: "hub.mochis.reply-to %@ %@"), $0.from, $0.subject) + " · " } ?? "")
                             + HubMochisTeamPage.when(e.run.t))
                            .font(.system(size: 12)).foregroundColor(HubTheme.secondary).lineLimit(1)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(HubTheme.muted)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            // what it proposes waits here too, open or not: no need to go back to the team
            if let w = e.mochi.waiting?.first(where: { $0.t == e.run.t }) {
                MochiProposalRow(mochi: e.mochi, waiting: w) { error in
                    notice = error
                    Task { await load() }
                }
            } else if e.run.auto?.state == "applied", let p = e.run.proposal {
                MochiAutoRow(mochi: e.mochi, proposal: p, url: e.run.auto?.url)
            }
            if isOpen, let file = e.run.file, let text = try? String(contentsOfFile: file, encoding: .utf8) {
                HubDivider()
                MochiMarkdown(text: text)
                    .transition(.opacity.combined(with: .move(edge: .top)))
                if let message = e.run.input?.message {
                    Button(String(localized: "mochi.card.open-draft")) {
                        MailController.shared.replyWithDraft(message, draft: text.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                }
            }
        }
    }
}

/// A repo Mochi's proposal waiting for the click: what it is, Discard, and the button that does it
/// (open the draft PR, post the review or the reply). On the team and on its result.
struct MochiProposalRow: View {
    let mochi: BrainMochi
    let waiting: BrainMochiWaiting
    /// Called when brain has answered: an error to show, or nil
    let done: (String?) -> Void
    @State private var acting = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: waiting.proposal.type == "pr" ? "arrow.triangle.pull" : "text.bubble")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: mochi.color))
            Text(verbatim: HubMochisTeamPage.proposalText(waiting))
                .font(.system(size: 12.5, weight: .medium))
                .lineLimit(1)
            Spacer(minLength: 8)
            if acting {
                ProgressView().controlSize(.mini)
            } else {
                Button(String(localized: "mochi.proposal.discard")) { act(apply: false) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(HubTheme.secondary)
                Button(HubMochisTeamPage.applyLabel(waiting.proposal.type)) { act(apply: true) }
                    .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: mochi.color)))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color(hex: mochi.color).opacity(0.1)))
    }

    /// The click: open the draft PR, post the review or the reply — or drop it.
    private func act(apply: Bool) {
        acting = true
        let (id, t) = (mochi.id, waiting.t)
        Task {
            struct Reply: Decodable { let state: String; let url: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["mochi", apply ? "apply" : "discard", id, t, "--json"], as: Reply.self)
            if apply, r?.state == "applied", let url = r?.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(url) }
            let failed = r?.state == "failed" || r == nil
            acting = false
            done(failed ? String(format: String(localized: "mochi.proposal.failed %@"), r?.error ?? String(localized: "hub.mochis.error")) : nil)
        }
    }
}

/// What an autonomous Mochi did on its own: said, with a link to it on GitHub. Nothing to click.
struct MochiAutoRow: View {
    let mochi: BrainMochi
    let proposal: BrainMochiProposal
    let url: String?

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: mochi.color))
            Text(verbatim: Self.text(proposal))
                .font(.system(size: 12.5, weight: .medium))
                .lineLimit(1)
            Spacer(minLength: 8)
            if let u = url.flatMap(URL.init(string:)) {
                Button(String(localized: "hub.mochis.auto-open")) { NSWorkspace.shared.open(u) }
                    .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: mochi.color)))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color(hex: mochi.color).opacity(0.1)))
    }

    static func text(_ p: BrainMochiProposal) -> String {
        switch p.type {
        case "pr":     return String(format: String(localized: "hub.mochis.auto-pr %@"), p.title ?? "")
        case "review": return String(format: String(localized: "hub.mochis.auto-review %lld"), p.pr ?? 0)
        default:       return String(format: String(localized: "hub.mochis.auto-reply %lld"), p.issue ?? 0)
        }
    }
}

/// The result the notch's Read asked for: the Results page opens it.
@MainActor
enum MochiResultsFocus {
    static var file: String?
    static let changed = Notification.Name("CoucouMochiResultsFocus")

    static func show(_ file: String?) {
        self.file = file
        FlowHubController.shared.show(.mochisResults)
        NotificationCenter.default.post(name: changed, object: nil)
    }
}

// MARK: - Ready-made Mochis

/// `brain mochi presets --json`: one ready-made Mochi of the gallery.
struct BrainMochiPreset: Decodable, Identifiable {
    let id: String
    let name: String
    let pitch: String
    let color: String
    let outfit: String
    /// "brief", "repo" or "watch"
    let kind: String
    let needsRepo: Bool
    /// The Mochi made from it, once added
    let added: String?
    /// What wakes it up, and when (its job line in the gallery)
    var on: String? = nil
    var schedule: String? = nil
}

/// Hire, under the team: the ready-made Mochis, like job offers. Pills pick a category.
struct MochiPresetGallery: View {
    let presets: [BrainMochiPreset]
    let add: (BrainMochiPreset) -> Void
    @State private var category = "all"

    private var categories: [MochiCategory] {
        var out = [MochiCategory(id: "all", title: String(localized: "hub.mochis.filter-all"), symbol: "square.grid.2x2", count: presets.count)]
        for w in MochiWake.allCases {
            let n = presets.filter { Self.wake($0) == w }.count
            if n > 0 { out.append(MochiCategory(id: w.rawValue, title: w.title, symbol: w.symbol, count: n)) }
        }
        return out
    }

    var body: some View {
        let shown = category == "all" ? presets : presets.filter { Self.wake($0).rawValue == category }
        VStack(alignment: .leading, spacing: 12) {
            HubLabel(String(localized: "hub.mochis.recruit-title"))
            Text(String(localized: "hub.mochis.presets-subtitle"))
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            MochiCategoryPills(categories: categories, selection: $category)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 12)], spacing: 12) {
                ForEach(shown) { p in
                    card(p).transition(.opacity.combined(with: .scale(scale: 0.92)))
                }
            }
        }
    }

    static func wake(_ p: BrainMochiPreset) -> MochiWake {
        if p.kind == "watch" || p.on == "watch" { return .watch }
        if MochiWake.githubTriggers.contains(p.on ?? "") { return .github }
        if let s = p.schedule, s != "manual" { return .schedule }
        return .manual
    }

    /// When it works, said like a job offer.
    static func hours(_ p: BrainMochiPreset) -> String {
        switch wake(p) {
        case .github: return MochiEditor.startText(p.on ?? "")
        case .watch:  return String(localized: "hub.mochis.tile-watching")
        case .schedule: return HubMochisTeamPage.scheduleText(p.schedule ?? "manual")
        default:      return String(localized: "hub.mochis.tile-manual")
        }
    }

    private func card(_ p: BrainMochiPreset) -> some View {
        HubCard(padding: 16) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    HubLiveMochi(color: p.color, size: 46, state: .idle,
                                 look: p.outfit)
                        .frame(width: 54, height: 52)
                    VStack(alignment: .leading, spacing: 5) {
                        Text(String(format: String(localized: "hub.mochis.recruit-wanted %@"), p.name))
                            .font(.system(size: 14, weight: .bold))
                            .lineLimit(1)
                        Text(verbatim: p.pitch)
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.secondary)
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 5) {
                            Image(systemName: "clock").font(.system(size: 10, weight: .semibold))
                            Text(String(format: String(localized: "hub.mochis.recruit-hours %@"), Self.hours(p)))
                                .font(.system(size: 11.5, weight: .semibold))
                                .lineLimit(1)
                        }
                        .foregroundColor(Color(hex: p.color))
                        .padding(.top, 2)
                    }
                    Spacer(minLength: 0)
                }
                Spacer(minLength: 8)
                HStack {
                    Spacer()
                    if p.added != nil {
                        Label(String(localized: "hub.mochis.recruit-hired"), systemImage: "checkmark")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(HubTheme.muted)
                    } else {
                        Button {
                            add(p)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "plus").font(.system(size: 9, weight: .bold))
                                Text(String(localized: "hub.mochis.recruit"))
                            }
                        }
                        .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: p.color)))
                    }
                }
            }
            // every card the same height, whatever its text
            .frame(height: 150, alignment: .top)
        }
    }
}

/// Prod Watch's addresses, asked for before it is added.
struct MochiURLsSheet: View {
    let preset: BrainMochiPreset
    let done: (String?) -> Void
    @State private var urls = ""

    private var valid: Bool {
        urls.split(whereSeparator: { $0 == "," || $0.isWhitespace })
            .contains { $0.hasPrefix("https://") || $0.hasPrefix("http://") }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 14) {
                HubLiveMochi(color: preset.color, size: 44, state: .idle,
                             look: preset.outfit)
                    .frame(width: 52, height: 50)
                Text(String(localized: "hub.mochis.urls-title"))
                    .font(.system(size: 15, weight: .bold))
                    .fixedSize(horizontal: false, vertical: true)
            }
            HubField(placeholder: String(localized: "hub.mochis.urls-placeholder"), text: $urls) {
                if valid { done(urls) }
            }
            Text(String(localized: "hub.mochis.urls-note"))
                .font(.system(size: 11.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(String(localized: "hub.memory.settings.wipe.cancel")) { done(nil) }
                    .buttonStyle(HubButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button(String(localized: "hub.mochis.preset-add")) { done(urls) }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .keyboardShortcut(.defaultAction)
                    .disabled(!valid)
            }
        }
        .padding(24)
        .frame(width: 460)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
    }
}

// MARK: - Creating and editing a Mochi

/// What `brain mochi from-pattern <id> --json` prints.
struct BrainMochiFromPattern: Decodable {
    let name: String
    let instructions: String
    let schedule: String
    let color: String
    let outfit: String
}

struct MochiDraft: Identifiable {
    enum When: String, CaseIterable { case manual, daily, weekdays, weekly, mail }
    enum MailFilter: String, CaseIterable { case vip, all, words }
    let id = UUID()
    var mochiId: String?
    var name = ""
    var instructions = ""
    var when: When = .daily
    var time = Calendar.current.date(bySettingHour: 8, minute: 30, second: 0, of: Date()) ?? Date()
    var color = "#22D3EE"
    var outfit = "none"
    var budget = 3
    var access = "subscription"
    var mailFilter: MailFilter = .vip
    var mailWords = ""
    /// Weekly: the day, as Calendar counts it (1 = Sunday)
    var weekday = 2
    /// A ready-made Mochi's kind ("repo", "watch"), kept as it is; nil for brief and mail Mochis
    var kind: String?
    /// What starts it (issue-label, ci-failed, pr-opened, issue-opened, watch…), kept as it is
    var on: String?
    var repo: String?
    var urls = ""
    /// A repo Mochi: "demander" (asks first) or "autonome" (does it on its own)
    var level = "demander"
    /// A repo Mochi: "read" or "write", kept as it is
    var tools: String?
    /// on "after": the Mochi it follows, kept as it is
    var after: String?
    /// How it writes: "dry", "fun", "warm" or plain; "short", "long" or normal; a language or Coucou's
    var tone = ""
    var length = ""
    var lang = ""
    /// Its team ("" = none), and whether it keeps a notebook
    var team = ""
    var learns = false
    /// The services it may read
    var services: [String] = []
    /// Where it doesn't report
    var quiet: [String] = []

    private static let days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

    init() {}

    /// A new Mochi written from a pattern (`brain mochi from-pattern`): reviewed in the editor, saved on click.
    init(fromPattern p: BrainMochiFromPattern) {
        name = p.name; instructions = p.instructions; color = p.color; outfit = p.outfit
        let parts = p.schedule.split(separator: " ")
        if parts.count == 2, let w = When(rawValue: String(parts[0])) {
            when = w
            let hm = parts[1].split(separator: ":").compactMap { Int($0) }
            if hm.count == 2 { time = Calendar.current.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: Date()) ?? time }
        } else {
            when = .manual
        }
    }

    init(_ m: BrainMochiFull) {
        mochiId = m.id; name = m.name; instructions = m.instructions
        color = m.color; outfit = m.outfit; budget = m.budget; access = m.access
        if m.kind == "repo" || m.kind == "watch" { kind = m.kind }
        on = m.on; repo = m.repo; urls = (m.urls ?? []).joined(separator: ", ")
        level = m.level == "autonome" ? "autonome" : "demander"
        tools = m.tools
        after = m.after
        tone = m.tone ?? ""; length = m.length ?? ""; lang = m.lang ?? ""
        team = m.team ?? ""; learns = m.learns ?? false; services = m.services ?? []; quiet = m.quiet ?? []
        if m.kind == "mail" {
            when = .mail
            switch (m.mail ?? "vip").lowercased() {
            case "vip": mailFilter = .vip
            case "all", "tous": mailFilter = .all
            default: mailFilter = .words; mailWords = m.mail ?? ""
            }
            return
        }
        let parts = m.schedule.split(separator: " ")
        if parts.count == 3, parts[0] == "weekly", let d = Self.days.firstIndex(of: String(parts[1])) {
            when = .weekly
            weekday = d + 1
            let hm = parts[2].split(separator: ":").compactMap { Int($0) }
            if hm.count == 2 { time = Calendar.current.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: Date()) ?? time }
        } else if parts.count == 2, let w = When(rawValue: String(parts[0])) {
            when = w
            let hm = parts[1].split(separator: ":").compactMap { Int($0) }
            if hm.count == 2 { time = Calendar.current.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: Date()) ?? time }
        } else {
            when = .manual
        }
    }

    var schedule: String {
        guard when != .manual, when != .mail else { return "manual" }
        let c = Calendar.current.dateComponents([.hour, .minute], from: time)
        if when == .weekly {
            return String(format: "weekly %@ %02d:%02d", Self.days[max(0, min(6, weekday - 1))], c.hour ?? 8, c.minute ?? 30)
        }
        return String(format: "%@ %02d:%02d", when.rawValue, c.hour ?? 8, c.minute ?? 30)
    }

    /// A GitHub Mochi starts on GitHub, not on a schedule (Night Shift: on issues, at night).
    var startsOnGitHub: Bool { ["issue-label", "ci-failed", "pr-opened", "issue-opened"].contains(on ?? "") }

    var json: [String: Any] {
        var d: [String: Any] = ["name": name, "instructions": instructions, "schedule": schedule,
                                "color": color, "outfit": outfit, "budget": budget, "access": access,
                                "kind": kind ?? (when == .mail ? "mail" : "brief")]
        if let repo { d["repo"] = repo }
        if kind == "repo" { d["level"] = level }
        // a copy keeps what wakes it and what it may do (an edit keeps them anyway)
        if let on { d["on"] = on }
        if on == "after", let after { d["after"] = after }
        if kind == "repo", let tools { d["tools"] = tools }
        d["tone"] = tone; d["length"] = length; d["lang"] = lang
        d["team"] = team; d["learns"] = learns; d["services"] = services; d["quiet"] = quiet
        if kind == "watch" { d["urls"] = urls }
        if when == .mail {
            d["mail"] = mailFilter == .words ? mailWords.trimmingCharacters(in: .whitespaces) : mailFilter.rawValue
        }
        if let mochiId { d["id"] = mochiId }
        return d
    }
}

struct MochiEditor: View {
    @State var draft: MochiDraft
    let done: () -> Void
    /// Called once the Mochi is saved (before done)
    var saved: (() -> Void)? = nil
    @State private var saving = false
    @State private var error: String?
    @State private var confirmRemove = false

    static let colors = [
        "#FF453A", "#FF6B6B", "#FB7185", "#F472B6", "#E879F9", "#C084FC", "#A78BFA", "#7C5CFF", "#6366F1", "#3B9EFF", "#38BDF8", "#22D3EE",
        "#2DD4BF", "#10B981", "#34D399", "#A3E635", "#FACC15", "#F7B32B", "#FB923C", "#F97316", "#E07950", "#D6B98C", "#8E939C", "#F5F6F8"
    ]

    /// The colour well's value, kept as the draft's hex.
    private var customColor: Binding<Color> {
        Binding(get: { Color(hex: draft.color) }, set: { draft.color = Self.hex($0) })
    }

    private static func hex(_ color: Color) -> String {
        guard let c = NSColor(color).usingColorSpace(.sRGB) else { return "#F5F6F8" }
        func byte(_ v: CGFloat) -> Int { Int((min(max(v, 0), 1) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", byte(c.redComponent), byte(c.greenComponent), byte(c.blueComponent))
    }

    var body: some View {
        VStack(spacing: 0) {
            // the Mochi, as it will look, and its name
            HStack(spacing: 16) {
                HubLiveMochi(color: draft.color, size: 54, state: .idle, look: draft.outfit)
                    .frame(width: 70, height: 56)
                    .background(Circle().fill(Color.white.opacity(0.06)).frame(width: 74, height: 74))
                VStack(alignment: .leading, spacing: 4) {
                    Text(draft.mochiId == nil ? String(localized: "hub.mochis.new") : String(localized: "hub.mochis.edit-title"))
                        .font(.system(size: 11.5, weight: .bold))
                        .tracking(1)
                        .foregroundColor(HubTheme.muted)
                    TextField(String(localized: "hub.mochis.field-name-placeholder"), text: $draft.name)
                        .textFieldStyle(.plain)
                        .font(.system(size: 20, weight: .bold))
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 24)
            .padding(.top, 22)
            .padding(.bottom, 16)
            HubDivider()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if draft.kind == "repo" || draft.repo != nil {
                        field(String(localized: "hub.mochis.field-repo")) {
                            HStack(spacing: 10) {
                                Text(verbatim: draft.repo ?? "—")
                                    .font(.system(size: 12.5, design: .monospaced))
                                    .foregroundColor(HubTheme.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.head)
                                Spacer(minLength: 8)
                                Button(String(localized: "hub.mochis.change")) {
                                    if let r = HubMochisTeamPage.pickRepository() { draft.repo = r }
                                }
                                .buttonStyle(HubButtonStyle())
                            }
                        }
                    }
                    if draft.kind == "watch" {
                        field(String(localized: "hub.mochis.field-urls")) {
                            HubField(placeholder: String(localized: "hub.mochis.urls-placeholder"), text: $draft.urls)
                            Text(String(localized: "hub.mochis.urls-note"))
                                .font(.system(size: 11.5))
                                .foregroundColor(HubTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } else {
                    field(String(localized: "hub.mochis.field-when")) {
                        if draft.startsOnGitHub {
                            Text(verbatim: MochiEditor.startText(draft.on ?? ""))
                                .font(.system(size: 13, weight: .medium))
                        }
                        if draft.on != "ci-failed" && draft.on != "pr-opened" && draft.on != "issue-opened" {
                        Picker("", selection: $draft.when) {
                            Text(String(localized: "hub.mochis.schedule-manual")).tag(MochiDraft.When.manual)
                            Text(String(localized: "hub.mochis.when-daily")).tag(MochiDraft.When.daily)
                            Text(String(localized: "hub.mochis.when-weekdays")).tag(MochiDraft.When.weekdays)
                            Text(String(localized: "hub.mochis.when-weekly")).tag(MochiDraft.When.weekly)
                            if draft.kind == nil {
                                Text(String(localized: "hub.mochis.when-mail")).tag(MochiDraft.When.mail)
                            }
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        }
                        if draft.when == .daily || draft.when == .weekdays || draft.when == .weekly {
                            HStack(spacing: 8) {
                                if draft.when == .weekly {
                                    Picker("", selection: $draft.weekday) {
                                        ForEach(1...7, id: \.self) { d in
                                            Text(Calendar.current.weekdaySymbols[d - 1]).tag(d)
                                        }
                                    }
                                    .labelsHidden()
                                    .fixedSize()
                                }
                                Text(String(localized: "hub.mochis.at")).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                                DatePicker("", selection: $draft.time, displayedComponents: .hourAndMinute)
                                    .labelsHidden()
                                    .fixedSize()
                            }
                        }
                        if draft.when == .mail {
                            HStack(spacing: 10) {
                                Picker("", selection: $draft.mailFilter) {
                                    Text(String(localized: "hub.mochis.mail-vip")).tag(MochiDraft.MailFilter.vip)
                                    Text(String(localized: "hub.mochis.mail-all")).tag(MochiDraft.MailFilter.all)
                                    Text(String(localized: "hub.mochis.mail-containing")).tag(MochiDraft.MailFilter.words)
                                }
                                .pickerStyle(.segmented)
                                .labelsHidden()
                                .fixedSize()
                                if draft.mailFilter == .words {
                                    HubField(placeholder: String(localized: "hub.mochis.mail-words-placeholder"), text: $draft.mailWords)
                                }
                            }
                            Text(String(localized: "hub.mochis.mail-note"))
                                .font(.system(size: 11.5))
                                .foregroundColor(HubTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    }
                    if draft.kind == "repo" {
                        field(String(localized: "hub.mochis.field-level")) {
                            Picker("", selection: $draft.level) {
                                Text(String(localized: "hub.mochis.level-ask")).tag("demander")
                                Text(String(localized: "hub.mochis.level-auto")).tag("autonome")
                            }
                            .pickerStyle(.segmented)
                            .labelsHidden()
                            .fixedSize()
                            Text(draft.level == "autonome" ? String(localized: "hub.mochis.level-auto-note") : String(localized: "hub.mochis.level-ask-note"))
                                .font(.system(size: 11.5))
                                .foregroundColor(HubTheme.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    field(String(localized: "hub.mochis.field-instructions")) {
                        ZStack(alignment: .topLeading) {
                            if draft.instructions.isEmpty {
                                Text(draft.when == .mail ? String(localized: "hub.mochis.field-instructions-mail")
                                                         : String(localized: "hub.mochis.field-instructions-placeholder"))
                                    .font(.system(size: 13))
                                    .foregroundColor(HubTheme.muted)
                                    .padding(.horizontal, 12).padding(.vertical, 9)
                                    .allowsHitTesting(false)
                            }
                            TextEditor(text: $draft.instructions)
                                .font(.system(size: 13))
                                .scrollContentBackground(.hidden)
                                .padding(.horizontal, 7).padding(.vertical, 6)
                        }
                        .frame(height: 170)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
                    }
                    field(String(localized: "hub.mochis.field-look")) {
                        VStack(alignment: .leading, spacing: 12) {
                            HStack(alignment: .top, spacing: 14) {
                                Text(String(localized: "hub.mochis.look-color"))
                                    .font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                                    .frame(width: 64, alignment: .leading)
                                    .padding(.top, 2)
                                LazyVGrid(columns: Array(repeating: GridItem(.fixed(22), spacing: 8), count: 12),
                                          alignment: .leading, spacing: 8) {
                                    ForEach(Self.colors, id: \.self) { c in
                                        Button { draft.color = c } label: {
                                            Circle().fill(Color(hex: c)).frame(width: 20, height: 20)
                                                .overlay(Circle().strokeBorder(Color.white, lineWidth: 2).padding(-3)
                                                    .opacity(draft.color.uppercased() == c ? 1 : 0))
                                                .frame(width: 22, height: 22)
                                                .contentShape(Circle())
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .fixedSize()
                                VStack(spacing: 4) {
                                    ColorPicker("", selection: customColor, supportsOpacity: false)
                                        .labelsHidden()
                                    Text(String(localized: "hub.mochis.look-custom"))
                                        .font(.system(size: 10.5)).foregroundColor(HubTheme.muted)
                                }
                                Spacer(minLength: 0)
                            }
                            HStack(spacing: 14) {
                                Text(String(localized: "hub.mochis.look-outfit"))
                                    .font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                                    .frame(width: 64, alignment: .leading)
                                MochiOutfitComposer(color: draft.color, outfit: $draft.outfit, compact: true)
                            }
                        }
                    }
                    if draft.kind != "watch" {
                        field(String(localized: "hub.mochis.personality")) {
                            MochiPersonalityFields(tone: $draft.tone, length: $draft.length, lang: $draft.lang)
                        }
                    }
                    field(String(localized: "hub.mochis.team-and-notes")) {
                        MochiTeamFields(team: $draft.team, learns: $draft.learns)
                    }
                    if draft.kind != "watch" {
                        field(String(localized: "hub.mochis.services")) {
                            MochiServicesField(services: $draft.services)
                        }
                    }
                    field(String(localized: "hub.mochis.channels")) {
                        MochiChannelsField(quiet: $draft.quiet)
                    }
                    HStack(alignment: .top, spacing: 24) {
                        field(String(localized: "hub.mochis.field-budget")) {
                            Stepper(String(format: String(localized: "hub.mochis.budget-per-day"), draft.budget),
                                    value: $draft.budget, in: 1...20)
                                .font(.system(size: 13))
                        }
                        field(String(localized: "hub.mochis.field-access")) {
                            Picker("", selection: $draft.access) {
                                Text(String(localized: "hub.mochis.access-sub-short")).tag("subscription")
                                Text(String(localized: "hub.mochis.access-api-short")).tag("api")
                            }
                            .pickerStyle(.segmented)
                            .labelsHidden()
                            .fixedSize()
                        }
                    }
                    if let error {
                        Text(error).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
                    }
                }
                .padding(24)
                // the sheet's width, whatever a row inside asks for: nothing is cut on the sides
                .frame(width: 620, alignment: .leading)
            }
            .frame(maxHeight: 520)
            HubDivider()
            HStack(spacing: 10) {
                if draft.mochiId != nil {
                    Button { confirmRemove = true } label: {
                        Label(String(localized: "hub.mochis.remove"), systemImage: "trash")
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(HubTheme.red)
                }
                Spacer()
                Button(String(localized: "hub.memory.settings.wipe.cancel")) { done() }
                    .buttonStyle(HubButtonStyle())
                    .keyboardShortcut(.cancelAction)
                Button {
                    save()
                } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small) }
                        Text(String(localized: "hub.mochis.save"))
                    }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
                .disabled(saving || draft.name.trimmingCharacters(in: .whitespaces).isEmpty
                          || (draft.when != .mail && draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                          || (draft.when == .mail && draft.mailFilter == .words && draft.mailWords.trimmingCharacters(in: .whitespaces).isEmpty))
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 16)
        }
        .frame(width: 620)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
        .alert(String(format: String(localized: "hub.mochis.remove-title"), draft.name), isPresented: $confirmRemove) {
            Button(String(localized: "hub.mochis.remove"), role: .destructive) { remove() }
            Button(String(localized: "hub.memory.settings.wipe.cancel"), role: .cancel) {}
        } message: {
            Text(String(localized: "hub.mochis.remove-message"))
        }
    }

    /// What starts a GitHub Mochi, for the editor.
    static func startText(_ on: String) -> String {
        switch on {
        case "issue-label":  return String(format: String(localized: "hub.mochis.on-issue-label %@"), "mochi")
        case "ci-failed":    return String(localized: "hub.mochis.on-ci-failed")
        case "pr-opened":    return String(localized: "hub.mochis.on-pr-opened")
        default:             return String(localized: "hub.mochis.on-issue-opened")
        }
    }

    private func field<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HubLabel(label)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func save() {
        guard let data = try? JSONSerialization.data(withJSONObject: draft.json) else { return }
        saving = true
        error = nil
        Task {
            struct Reply: Decodable { let id: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["mochi", "save", "--json", "--data", data.base64EncodedString()], as: Reply.self)
            saving = false
            if let e = r?.error { error = e; return }
            if r?.id == nil { error = String(localized: "hub.mochis.error"); return }
            saved?()
            done()
        }
    }

    private func remove() {
        guard let id = draft.mochiId else { return }
        Task {
            _ = try? await BrainRunner.shared.run(["mochi", "remove", id, "--json"])
            done()
        }
    }
}

/// A small capsule button in the Mochi's colour (Run now on its card).
struct MochiSmallButtonStyle: ButtonStyle {
    let tint: Color
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .semibold))
            .foregroundColor(enabled ? tint : HubTheme.muted)
            .padding(.horizontal, 11)
            .frame(height: 26)
            .background(Capsule().fill((enabled ? tint : HubTheme.muted).opacity(configuration.isPressed ? 0.26 : 0.16)))
            .overlay(Capsule().strokeBorder((enabled ? tint : HubTheme.muted).opacity(0.35)))
            .contentShape(Capsule())
    }
}

struct MochiTag: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Capsule().fill(color.opacity(0.12)))
            .lineLimit(1)
    }
}

/// The result, as Markdown: "## " titles, "- " bullets, paragraphs, **bold** and links inline.
struct MochiMarkdown: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, b in
                switch b.kind {
                case .title:
                    Text(inline(b.text)).font(.system(size: 14, weight: .bold)).padding(.top, 6)
                case .bullet:
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "•").foregroundColor(HubTheme.muted)
                        Text(inline(b.text)).fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.body)
                case .paragraph:
                    Text(inline(b.text)).font(.system(size: 13)).foregroundColor(HubTheme.body)
                        .fixedSize(horizontal: false, vertical: true)
                case .quote:
                    HStack(alignment: .top, spacing: 10) {
                        RoundedRectangle(cornerRadius: 1.5).fill(Color(hex: "#A78BFA").opacity(0.7)).frame(width: 3)
                        Text(inline(b.text)).font(.system(size: 13)).italic().foregroundColor(HubTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                case .rule:
                    HubDivider().padding(.vertical, 4)
                case .code:
                    // a fenced block (a repo Mochi quotes code): as it is, in mono, scrolling sideways
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(verbatim: b.text)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundColor(HubTheme.body)
                            .fixedSize(horizontal: true, vertical: true)
                            .padding(10)
                    }
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.05)))
                }
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    enum Kind { case title, bullet, paragraph, quote, rule, code }
    struct Block { let kind: Kind; let text: String }

    private var blocks: [Block] {
        var out: [Block] = []
        var fence: [String]? = nil
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") {
                if let f = fence { out.append(Block(kind: .code, text: f.joined(separator: "\n"))); fence = nil }
                else { fence = [] }
                continue
            }
            if fence != nil { fence!.append(String(raw)); continue }
            if let b = Self.block(line) { out.append(b) }
        }
        if let f = fence, !f.isEmpty { out.append(Block(kind: .code, text: f.joined(separator: "\n"))) }
        return out
    }

    private static func block(_ line: String) -> Block? {
        if line.isEmpty { return nil }
        if line.allSatisfy({ $0 == "-" || $0 == "*" || $0 == "_" }) && line.count >= 3 { return Block(kind: .rule, text: "") }
        if line.hasPrefix(">") { return Block(kind: .quote, text: line.dropFirst().trimmingCharacters(in: .whitespaces)) }
        if line.hasPrefix("#") { return Block(kind: .title, text: line.drop(while: { $0 == "#" }).trimmingCharacters(in: .whitespaces)) }
        if line.hasPrefix("- ") || line.hasPrefix("* ") { return Block(kind: .bullet, text: String(line.dropFirst(2))) }
        if let r = line.range(of: #"^\d+\. "#, options: .regularExpression) { return Block(kind: .bullet, text: String(line[r.upperBound...])) }
        return Block(kind: .paragraph, text: line)
    }

    private func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }
}
#endif
