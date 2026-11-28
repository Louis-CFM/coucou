#if !APPSTORE
import SwiftUI

// Memory › Usage: which memories the agents actually use (`brain usage --json`).
// brain counts every memory that reaches an agent (the session hook, the prompt hook, the MCP tools),
// on the Mac only. This page shows the ones that serve the most, the most useful ones, the ones that
// never served.

struct BrainUsageItem: Decodable, Identifiable {
    let id: String
    let kind: String
    let text: String
    let project: String
    let date: String
    let uses: Int
    let sessions: Int
    let picks: Int
    let last: String?
}

struct BrainUsageReport: Decodable {
    struct Day: Decodable { let date: String; let n: Int }
    struct Project: Decodable { let name: String; let n: Int }
    let since: String?
    let memories: Int
    let used: Int
    let uses30: Int
    let picks30: Int
    let sessions30: Int
    let days: [Day]
    let top: [BrainUsageItem]
    let useful: [BrainUsageItem]
    let unused: [BrainUsageItem]
    let unusedCount: Int
    let projects: [Project]
}

struct HubMemoryUsagePage: View {
    @State private var report: BrainUsageReport?
    @State private var loading = true
    @State private var failed = false

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.memory-usage"),
                        subtitle: String(localized: "hub.memory.usage.subtitle")) {
            if loading {
                ProgressView()
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.top, 40)
            } else if let r = report, r.used > 0 {
                content(r)
            } else {
                HubEmptyState(text: failed ? String(localized: "hub.memory.usage.error") : String(localized: "hub.memory.usage.empty"),
                              state: .sleeping, color: "#22D3EE")
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            report = try await BrainRunner.shared.run(["usage", "--json"], as: BrainUsageReport.self)
        } catch {
            failed = true
        }
        loading = false
    }

    @ViewBuilder
    private func content(_ r: BrainUsageReport) -> some View {
        let share = Double(r.used) / Double(max(1, r.memories))
        HStack(spacing: 14) {
            HubStatCard(label: String(localized: "hub.memory.usage.uses"),
                        value: "\(r.uses30)",
                        note: String(format: String(localized: "hub.memory.usage.uses-note"), r.sessions30))
            HubStatCard(label: String(localized: "hub.memory.usage.served"),
                        value: share.formatted(.percent.precision(.fractionLength(0))),
                        note: String(format: String(localized: "hub.memory.usage.served-note"), r.used, r.memories))
            HubStatCard(label: String(localized: "hub.memory.usage.picks"),
                        value: "\(r.picks30)",
                        note: String(localized: "hub.memory.usage.picks-note"))
            HubStatCard(label: String(localized: "hub.memory.usage.never"),
                        value: "\(r.unusedCount)",
                        note: String(localized: "hub.memory.usage.never-note"))
        }
        HStack(alignment: .top, spacing: 14) {
            HubCard(padding: 20) {
                Text("hub.memory.usage.per-day").font(.system(size: 14, weight: .bold))
                HubBars(days: r.days.map { (date: Self.day($0.date), words: $0.n) })
                    .frame(height: 170)
            }
            .frame(maxWidth: .infinity)
            HubCard(padding: 20) {
                Text("hub.memory.usage.projects").font(.system(size: 14, weight: .bold))
                HubAppBars(apps: Dictionary(r.projects.map { ($0.name, $0.n) }, uniquingKeysWith: +),
                           empty: "hub.memory.usage.projects-empty")
            }
            .frame(width: 300)
        }
        if !r.useful.isEmpty {
            section(String(localized: "hub.memory.usage.useful"), String(localized: "hub.memory.usage.useful-detail"),
                    r.useful) { u in
                u.picks > 0
                    ? String(format: String(localized: "hub.memory.usage.sessions-picks"), u.sessions, u.picks)
                    : String(format: String(localized: "hub.memory.usage.sessions"), u.sessions)
            }
        }
        section(String(localized: "hub.memory.usage.top"), nil, r.top) { u in
            String(format: String(localized: "hub.memory.usage.times"), u.uses)
        }
        if !r.unused.isEmpty {
            section(String(format: String(localized: "hub.memory.usage.unused"), r.unusedCount),
                    String(localized: "hub.memory.usage.unused-detail"), r.unused) { u in Self.shortDate(u.date) }
        }
    }

    private func section(_ title: String, _ detail: String?, _ items: [BrainUsageItem],
                         stat: @escaping (BrainUsageItem) -> String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                HubLabel(title)
                if let detail {
                    Text(detail)
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            HubCard(padding: 6) {
                VStack(spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { i, u in
                        if i > 0 { HubDivider().padding(.horizontal, 10) }
                        UsageRow(item: u, stat: stat(u))
                    }
                }
            }
        }
    }

    private static let parser: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.locale = Locale(identifier: "en_US_POSIX")
        return f
    }()

    static func day(_ s: String) -> Date { parser.date(from: String(s.prefix(10))) ?? Date() }

    static func shortDate(_ s: String) -> String {
        guard let d = parser.date(from: String(s.prefix(10))) else { return s }
        return d.formatted(.dateTime.day().month(.abbreviated).year())
    }
}

/// One memory: its kind, the text, its project, and the number that ranks it.
private struct UsageRow: View {
    let item: BrainUsageItem
    let stat: String
    @State private var hover = false

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Text(Self.kindTitle(item.kind))
                .font(.system(size: 10, weight: .bold))
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(RoundedRectangle(cornerRadius: 4).fill(Self.kindColor(item.kind).opacity(0.2)))
                .foregroundColor(Self.kindColor(item.kind))
                .frame(width: 84, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: item.text)
                    .font(.system(size: 13))
                    .foregroundColor(HubTheme.body)
                    .lineLimit(hover ? 6 : 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(verbatim: item.project)
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.muted)
            }
            Text(stat)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(HubTheme.secondary)
                .monospacedDigit()
                .lineLimit(1)
                .fixedSize()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 9).fill(Color.white.opacity(hover ? 0.035 : 0)))
        .contentShape(Rectangle())
        .onHover { h in withAnimation(.easeOut(duration: 0.15)) { hover = h } }
        .help(item.text)
    }

    static func kindTitle(_ kind: String) -> String {
        switch kind {
        case "décision":   return GalaxyKind.decision.title
        case "leçon":      return GalaxyKind.lecon.title
        case "fait":       return GalaxyKind.fait.title
        case "préférence": return GalaxyKind.pref.title
        case "tâche":      return String(localized: "hub.memory.usage.kind.task")
        default:           return String(localized: "hub.memory.usage.kind.other")
        }
    }

    static func kindColor(_ kind: String) -> Color {
        switch kind {
        case "décision":   return Color(hex: "#A78BFA")
        case "leçon":      return Color(hex: "#34D399")
        case "fait":       return Color(hex: "#F7B32B")
        case "préférence": return Color(hex: "#F472B6")
        case "tâche":      return Color(hex: "#3B9EFF")
        default:           return HubTheme.secondary
        }
    }
}
#endif
