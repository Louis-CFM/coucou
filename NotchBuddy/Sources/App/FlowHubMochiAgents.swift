#if !APPSTORE
import AppKit
import SwiftUI

// Memory › Mochis: small agents that work from your memory (`brain mochi …`).
// Phase 0: a Mochi reads (your recent conversations, new memories, open tasks) and writes a result;
// it can't act. Each one is a Markdown file in ~/CoucouBrain/mochis/, readable and editable by hand.

struct BrainMochiRun: Decodable, Identifiable {
    let t: String
    let trigger: String
    let status: String
    let ms: Int
    let file: String?
    let error: String?
    var id: String { t + status }
}

struct BrainMochi: Decodable, Identifiable {
    let id: String
    let name: String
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
}

struct BrainMochiList: Decodable {
    let scheduler: Bool
    let mochis: [BrainMochi]
}

struct HubMemoryMochisPage: View {
    @State private var list: BrainMochiList?
    @State private var loading = true
    @State private var failed = false
    @State private var running: Set<String> = []
    @State private var runs: [String: [BrainMochiRun]] = [:]
    @State private var shown: [String: String] = [:]        // Mochi id → the result file shown
    @State private var notice: String?

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.memory-mochis"),
                        subtitle: String(localized: "hub.mochis.subtitle")) {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if let list {
                if let notice {
                    Text(notice).font(.system(size: 12)).foregroundColor(HubTheme.body)
                }
                ForEach(list.mochis) { m in mochiBlock(m) }
            } else {
                HubEmptyState(text: failed ? String(localized: "hub.mochis.error") : String(localized: "hub.mochis.empty"), state: .sleeping, color: "#22D3EE")
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            let l = try await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self)
            list = l
            failed = false
            for m in l.mochis { await loadRuns(m.id) }
        } catch {
            failed = true
        }
        loading = false
    }

    private func loadRuns(_ id: String) async {
        if let r = try? await BrainRunner.shared.run(["mochi", "runs", id, "--json"], as: [BrainMochiRun].self) {
            runs[id] = r
        }
    }

    private func run(_ m: BrainMochi) {
        running.insert(m.id)
        notice = nil
        Task {
            _ = try? await BrainRunner.shared.run(["mochi", "run", m.id, "--json"])
            running.remove(m.id)
            shown[m.id] = nil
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
                             outfit: Outfit(rawValue: m.outfit) ?? .none)
                    .frame(width: 60)
                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: m.name).font(.system(size: 16, weight: .bold))
                    HStack(spacing: 8) {
                        MochiTag(text: Self.scheduleText(m.schedule), color: HubTheme.secondary)
                        MochiTag(text: Self.levelText(m.level), color: Color(hex: "#34D399"))
                        MochiTag(text: String(format: String(localized: "hub.mochis.budget"), m.runsToday, m.budget), color: HubTheme.secondary)
                    }
                    Text(statusLine(m, busy: busy))
                        .font(.system(size: 12))
                        .foregroundColor(m.last?.status == "error" && !busy ? Color(hex: "#FF6B6B") : HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 10) {
                    Toggle("", isOn: Binding(get: { m.enabled }, set: { setEnabled(m, $0) }))
                        .toggleStyle(.switch)
                        .labelsHidden()
                        .help(m.enabled ? String(localized: "hub.mochis.turn-off") : String(localized: "hub.mochis.turn-on"))
                    Button {
                        run(m)
                    } label: {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.small) }
                            Text(busy ? String(localized: "hub.mochis.running") : String(localized: "hub.mochis.run-now"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: !busy))
                    .disabled(busy || m.runsToday >= m.budget)
                }
            }
            HubDivider()
            resultView(m)
            HStack(spacing: 14) {
                Button(String(localized: "hub.mochis.open-file")) {
                    NSWorkspace.shared.open(URL(fileURLWithPath: m.file))
                }
                .buttonStyle(.plain)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: "#22D3EE"))
                Text(m.access == "api" ? String(localized: "hub.mochis.access-api") : String(localized: "hub.mochis.access-subscription"))
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.muted)
                    .lineLimit(2)
            }
        }
    }

    @ViewBuilder
    private func resultView(_ m: BrainMochi) -> some View {
        let history = (runs[m.id] ?? []).filter { $0.file != nil }
        let file = shown[m.id] ?? history.first?.file
        if let file, let text = try? String(contentsOfFile: file, encoding: .utf8) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    HubLabel(String(localized: "hub.mochis.result"))
                    Spacer()
                    if history.count > 1 {
                        Picker("", selection: Binding(get: { file }, set: { shown[m.id] = $0 })) {
                            ForEach(history) { r in Text(Self.when(r.t)).tag(r.file ?? "") }
                        }
                        .pickerStyle(.menu)
                        .labelsHidden()
                        .fixedSize()
                    }
                }
                MochiMarkdown(text: text)
            }
        } else {
            Text(String(localized: "hub.mochis.no-result"))
                .font(.system(size: 13))
                .foregroundColor(HubTheme.secondary)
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
        guard parts.count == 2 else { return String(localized: "hub.mochis.schedule-manual") }
        let time = String(parts[1])
        switch parts[0].lowercased() {
        case "daily":    return String(format: String(localized: "hub.mochis.schedule-daily"), time)
        case "weekdays": return String(format: String(localized: "hub.mochis.schedule-weekdays"), time)
        default:         return String(localized: "hub.mochis.schedule-manual")
        }
    }

    static func levelText(_ level: String) -> String {
        switch level {
        case "brouillon": return String(localized: "hub.mochis.level-draft")
        case "demander":  return String(localized: "hub.mochis.level-ask")
        default:          return String(localized: "hub.mochis.level-read")
        }
    }
}

private struct MochiTag: View {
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
private struct MochiMarkdown: View {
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
                }
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    enum Kind { case title, bullet, paragraph }
    struct Block { let kind: Kind; let text: String }

    private var blocks: [Block] {
        text.split(separator: "\n", omittingEmptySubsequences: true).compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { return nil }
            if line.hasPrefix("#") { return Block(kind: .title, text: line.drop(while: { $0 == "#" }).trimmingCharacters(in: .whitespaces)) }
            if line.hasPrefix("- ") || line.hasPrefix("* ") { return Block(kind: .bullet, text: String(line.dropFirst(2))) }
            if let r = line.range(of: #"^\d+\. "#, options: .regularExpression) { return Block(kind: .bullet, text: String(line[r.upperBound...])) }
            return Block(kind: .paragraph, text: line)
        }
    }

    private func inline(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(s)
    }
}
#endif
