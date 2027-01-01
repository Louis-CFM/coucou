#if !APPSTORE
import AppKit
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Teams
//
// A Mochi can belong to a team (Code, Quality, Release, Watch, Memory, or one of yours): the
// pills of the Mochis page sort them by team, each with its colour. The team is a line of the
// Mochi's file (brain); the colours stay on this Mac.

enum MochiTeams {
    private static let key = "mochiTeamColors"
    static let palette = ["#3B9EFF", "#34D399", "#F472B6", "#22D3EE", "#A78BFA", "#FB923C", "#FACC15", "#FF6B6B"]
    /// The ready-made teams (in both of brain's languages)
    private static let known: [String: String] = [
        "code": "#3B9EFF", "qualité": "#34D399", "quality": "#34D399", "release": "#F472B6",
        "veille": "#22D3EE", "watch": "#22D3EE", "mémoire": "#A78BFA", "memory": "#A78BFA",
    ]

    private static var stored: [String: String] {
        UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:]
    }

    static func color(_ team: String) -> String {
        if let c = stored[team] { return c }
        if let c = known[team.lowercased()] { return c }
        let sum = team.unicodeScalars.reduce(0) { $0 &+ Int($1.value) }
        return palette[abs(sum) % palette.count]
    }

    static func set(_ team: String, color: String) {
        var all = stored
        all[team] = color
        UserDefaults.standard.set(all, forKey: key)
    }

    /// Keeps the teams the Mochis use, so the pickers offer them.
    static func remember(_ mochis: [BrainMochi]) {
        var all = stored
        var changed = false
        for t in Set(mochis.compactMap(\.team).filter { !$0.isEmpty }) where all[t] == nil {
            all[t] = color(t)
            changed = true
        }
        if changed { UserDefaults.standard.set(all, forKey: key) }
    }

    /// Every team this Mac knows, by name.
    static var names: [String] { stored.keys.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending } }
}

/// Its team and its notebook: in the editor and in the last step of the creator.
struct MochiTeamFields: View {
    @Binding var team: String
    @Binding var learns: Bool
    @State private var adding = false
    @State private var newName = ""
    @State private var newColor = MochiTeams.palette[0]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Text(String(localized: "hub.mochis.team"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .frame(width: 64, alignment: .leading)
                Menu {
                    Button(String(localized: "hub.mochis.team-none")) { team = "" }
                    ForEach(MochiTeams.names, id: \.self) { n in
                        Button(n) { team = n }
                    }
                    Divider()
                    Button(String(localized: "hub.mochis.team-new")) {
                        withAnimation(.easeOut(duration: 0.15)) { adding = true }
                    }
                } label: {
                    HStack(spacing: 7) {
                        Circle().fill(team.isEmpty ? HubTheme.muted : Color(hex: MochiTeams.color(team))).frame(width: 8, height: 8)
                        Text(team.isEmpty ? String(localized: "hub.mochis.team-none") : team)
                            .font(.system(size: 12.5, weight: .semibold))
                    }
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                Spacer(minLength: 0)
            }
            if adding {
                HStack(spacing: 10) {
                    HubField(placeholder: String(localized: "hub.mochis.team-name"), text: $newName, onSubmit: add)
                        .frame(width: 170)
                    HStack(spacing: 6) {
                        ForEach(MochiTeams.palette, id: \.self) { c in
                            Button { newColor = c } label: {
                                Circle().fill(Color(hex: c)).frame(width: 16, height: 16)
                                    .overlay(Circle().strokeBorder(Color.white, lineWidth: 2).padding(-2).opacity(newColor == c ? 1 : 0))
                                    .frame(width: 20, height: 20)
                                    .contentShape(Circle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    Button(String(localized: "hub.mochis.team-add"), action: add)
                        .buttonStyle(HubButtonStyle(primary: true))
                        .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .transition(.opacity)
            }
            Toggle(isOn: $learns) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(String(localized: "hub.mochis.learns")).font(.system(size: 13, weight: .semibold))
                    Text(String(localized: "hub.mochis.learns-detail"))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .toggleStyle(.switch)
            .controlSize(.small)
        }
    }

    private func add() {
        let name = String(newName.trimmingCharacters(in: .whitespaces).prefix(30))
        guard !name.isEmpty else { return }
        MochiTeams.set(name, color: newColor)
        team = name
        newName = ""
        withAnimation(.easeOut(duration: 0.15)) { adding = false }
    }
}

/// A Mochi's team, as a small coloured tag.
struct MochiTeamTag: View {
    let team: String

    var body: some View {
        HStack(spacing: 5) {
            Circle().fill(Color(hex: MochiTeams.color(team))).frame(width: 6, height: 6)
            Text(verbatim: team).font(.system(size: 10.5, weight: .semibold))
        }
        .foregroundColor(Color(hex: MochiTeams.color(team)))
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(Capsule().fill(Color(hex: MochiTeams.color(team)).opacity(0.13)))
        .lineLimit(1)
    }
}

// MARK: - Sharing

enum MochiShare {
    /// Writes Mochis to a .mochis.json file picked in a save panel, then shows it in the Finder.
    /// Nil when it worked or was cancelled; the error otherwise.
    @MainActor
    static func export(_ mochis: [BrainMochi], name: String) async -> String? {
        guard !mochis.isEmpty else { return nil }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "\(name).mochis.json"
        panel.allowedContentTypes = [.json]
        panel.message = String(localized: "hub.mochis.export-note")
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        struct Reply: Decodable { var file: String? = nil; var error: String? = nil }
        let r = try? await BrainRunner.shared.run(["mochi", "export"] + mochis.map(\.id) + ["--out", url.path, "--json"], as: Reply.self)
        if let file = r?.file {
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: file)])
            return nil
        }
        return r?.error ?? String(localized: "hub.mochis.create-old-brain")
    }
}

/// Import Mochis: from a .mochis.json file or a link, a preview first, then they're added, off.
struct MochiImportSheet: View {
    /// A file to read right away (a community team), nil to pick one
    var startURL: String? = nil
    /// The number of Mochis added (0 when cancelled)
    let done: (Int) -> Void

    struct Item: Decodable, Identifiable {
        let name: String
        let kind: String
        let team: String
        let color: String
        let outfit: String
        let needsRepo: Bool
        let instructions: String
        var id: String { name + kind + String(instructions.prefix(40)) }
    }

    @State private var file: String?
    @State private var url = ""
    @State private var items: [Item]?
    @State private var repo: String?
    @State private var working = false
    @State private var error: String?

    private var needsRepo: Bool { items?.contains { $0.needsRepo } == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(String(localized: "hub.mochis.import-title")).font(.system(size: 18, weight: .bold))
                    Text(String(localized: "hub.mochis.import-detail"))
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                HubIconButton(symbol: "xmark", help: String(localized: "hub.memory.settings.wipe.cancel")) { done(0) }
            }
            HStack(spacing: 10) {
                Button {
                    pickFile()
                } label: {
                    Label(String(localized: "hub.mochis.import-file"), systemImage: "doc")
                }
                .buttonStyle(HubButtonStyle())
                HubField(placeholder: String(localized: "hub.mochis.import-url"), text: $url) { peek(url: url) }
                Button(String(localized: "hub.mochis.import-read")) { peek(url: url) }
                    .buttonStyle(HubButtonStyle())
                    .disabled(!url.hasPrefix("https://") || working)
            }
            if working, items == nil {
                ProgressView().controlSize(.small)
            }
            if let items {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(items) { item in row(item) }
                    }
                }
                .frame(maxHeight: 300)
                if needsRepo {
                    HStack(spacing: 10) {
                        Text(String(localized: "hub.mochis.import-repo"))
                            .font(.system(size: 12.5))
                            .foregroundColor(HubTheme.secondary)
                        Text(verbatim: repo.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "—")
                            .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                        Button(String(localized: "hub.mochis.import-pick")) {
                            if let r = HubMochisTeamPage.pickRepository() { repo = r }
                        }
                        .buttonStyle(HubButtonStyle())
                    }
                }
            }
            if let error {
                Text(error).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(String(localized: "hub.memory.settings.wipe.cancel")) { done(0) }
                    .buttonStyle(HubButtonStyle())
                Button {
                    importNow()
                } label: {
                    HStack(spacing: 6) {
                        if working, items != nil { ProgressView().controlSize(.small) }
                        Text(String(format: String(localized: "hub.mochis.import-go %lld"), items?.count ?? 0))
                    }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .disabled(items?.isEmpty != false || working || (needsRepo && repo == nil))
            }
        }
        .padding(24)
        .frame(width: 620)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
        .onAppear {
            if let startURL, url.isEmpty { url = startURL; peek(url: startURL) }
        }
    }

    private func row(_ item: Item) -> some View {
        HStack(alignment: .top, spacing: 12) {
            HubLiveMochi(color: item.color, size: 30, state: .idle, look: item.outfit)
                .frame(width: 38, height: 34)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(verbatim: item.name).font(.system(size: 13.5, weight: .bold))
                    MochiTag(text: kindText(item.kind), color: HubTheme.secondary)
                    if !item.team.isEmpty { MochiTeamTag(team: item.team) }
                }
                Text(verbatim: item.instructions)
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(3)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.card))
    }

    private func kindText(_ kind: String) -> String {
        switch kind {
        case "repo":  return String(localized: "hub.mochis.import-kind-code")
        case "mail":  return String(localized: "hub.mochis.import-kind-mail")
        case "watch": return String(localized: "hub.mochis.import-kind-watch")
        default:      return String(localized: "hub.mochis.import-kind-memory")
        }
    }

    private struct Peek: Decodable { var mochis: [Item]? = nil; var error: String? = nil }
    private struct Added: Decodable { var added: [String]? = nil; var error: String? = nil }

    private var source: [String] {
        if let file { return ["--file", file] }
        return ["--url", url.trimmingCharacters(in: .whitespaces)]
    }

    private func pickFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let u = panel.url else { return }
        file = u.path
        url = ""
        load()
    }

    private func peek(url: String) {
        guard url.hasPrefix("https://") else { return }
        file = nil
        load()
    }

    private func load() {
        working = true
        error = nil
        items = nil
        Task {
            let r = try? await BrainRunner.shared.run(["mochi", "import"] + source + ["--peek", "--json"], as: Peek.self)
            working = false
            if let m = r?.mochis { withAnimation(.easeOut(duration: 0.2)) { items = m } } else {
                error = r?.error ?? String(localized: "hub.mochis.create-old-brain")
            }
        }
    }

    private func importNow() {
        working = true
        error = nil
        var args = ["mochi", "import"] + source + ["--json"]
        if needsRepo, let repo { args += ["--repo", repo] }
        Task {
            let r = try? await BrainRunner.shared.run(args, as: Added.self)
            working = false
            if let added = r?.added { done(added.count) } else {
                error = r?.error ?? String(localized: "hub.mochis.create-old-brain")
            }
        }
    }
}
// MARK: - The community's Mochis

/// Teams of Mochis people share in the repository (community/mochis/), read on a click from
/// GitHub (nothing is fetched before), each imported like a file: off, asking first.
struct MochiCommunityGallery: View {
    /// A team's file to import (its raw GitHub address)
    let importTeam: (String) -> Void

    struct Team: Decodable, Identifiable {
        struct Face: Decodable { let color: String; let outfit: String }
        let file: String
        let name: String
        let description: [String: String]
        let author: String
        var tags: [String]? = nil
        var mochis: Int? = nil
        var faces: [Face]? = nil
        var needsRepo: Bool? = nil
        var id: String { file }
    }
    private struct Index: Decodable { let teams: [Team] }

    static let base = "https://raw.githubusercontent.com/Louis-CFM/coucou/main/community/mochis/"

    @State private var teams: [Team]?
    @State private var loading = false
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                HubLabel(String(localized: "hub.community.title"))
                Spacer()
                if teams == nil {
                    Button {
                        load()
                    } label: {
                        HStack(spacing: 6) {
                            if loading { ProgressView().controlSize(.small) } else { Image(systemName: "person.3").font(.system(size: 11)) }
                            Text(String(localized: "hub.community.show"))
                        }
                    }
                    .buttonStyle(HubButtonStyle())
                    .disabled(loading)
                }
            }
            Text(String(localized: "hub.community.detail"))
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if failed {
                Text(String(localized: "hub.community.error")).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
            }
            if let teams {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 12, alignment: .top)], spacing: 12) {
                    ForEach(teams) { card($0) }
                }
            }
        }
    }

    private func card(_ t: Team) -> some View {
        let lang = Locale.current.language.languageCode?.identifier ?? "en"
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: -6) {
                ForEach(Array((t.faces ?? []).enumerated()), id: \.offset) { _, f in
                    HubLiveMochi(color: f.color, size: 26, state: .idle, look: f.outfit)
                        .frame(width: 32, height: 30)
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: t.name).font(.system(size: 14, weight: .bold))
                Text(verbatim: t.description[lang] ?? t.description["en"] ?? "")
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(6)
                    .help(t.description[lang] ?? t.description["en"] ?? "")
            }
            // every card the same height, its author and Import at the bottom
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                Text(verbatim: "@" + t.author)
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(HubTheme.muted)
                if let n = t.mochis {
                    Text(String(format: String(localized: "hub.community.count %lld"), n))
                        .font(.system(size: 11))
                        .foregroundColor(HubTheme.muted)
                }
                Spacer()
                Button(String(localized: "hub.community.import")) { importTeam(Self.base + t.file) }
                    .buttonStyle(MochiSmallButtonStyle(tint: HubTheme.accent))
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 236, maxHeight: 236, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(HubTheme.line))
    }

    /// Read on a click only: the index of the repository's community folder.
    private func load() {
        guard let url = URL(string: Self.base + "index.json") else { return }
        loading = true
        failed = false
        Task {
            defer { loading = false }
            do {
                let (data, response) = try await URLSession.shared.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { failed = true; return }
                let index = try JSONDecoder().decode(Index.self, from: data)
                withAnimation(.easeOut(duration: 0.2)) { teams = index.teams }
            } catch {
                failed = true
            }
        }
    }
}
#endif
