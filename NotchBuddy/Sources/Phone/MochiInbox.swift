import SwiftUI

/// Botan's conversations, like a messaging app: Botan, then each team (as its lead) and each Mochi
/// with no team. A row shows the start of what it last did, when, and a dot when something waits
/// for your tap. A tap opens its thread in the chat.
struct MochiInbox: View {
    let mochis: [PhoneMochi]
    let open: (String?) -> Void
    @State private var chat = BotanChat.shared

    /// Who you can write to: leads first, then the Mochis that speak for themselves, the ones with
    /// something waiting before the rest, the newest news first.
    private var rows: [PhoneMochi] {
        mochis.filter { $0.spokenFor != true }.sorted { a, b in
            if (a.lead == true) != (b.lead == true) { return a.lead == true }
            if a.waiting.isEmpty != b.waiting.isEmpty { return !a.waiting.isEmpty }
            return (a.runs.first?.t ?? .distantPast) > (b.runs.first?.t ?? .distantPast)
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Button { open(nil) } label: {
                    row(name: "Botan", color: "#FF5A24", outfit: .none, state: .idle,
                        detail: chat.messages.last?.text ?? "Ask about your agents, services and OKs",
                        date: nil, badge: nil, failed: false)
                }
                .buttonStyle(.plain)
                .listRowBackground(Color.black)
                ForEach(rows) { m in
                    Button { open(m.id) } label: {
                        row(name: m.name, color: m.color, outfit: Outfit.mochiParts(m.outfit).head,
                            state: m.running ? .working : (m.enabled ? .idle : .sleeping),
                            detail: preview(m), date: m.runs.first?.t,
                            badge: waitingCount(m), failed: m.runs.first?.status == "error")
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Color.black)
                    .opacity(m.enabled ? 1 : 0.6)
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("Conversations")
            .navigationBarTitleDisplayMode(.inline)
        }
        // the sheet's own background, to its very bottom: nothing of the chat shows through
        .presentationBackground(Color.black)
        .preferredColorScheme(.dark)
    }

    /// What it last did; for a lead, how many Mochis it leads first.
    private func preview(_ m: PhoneMochi) -> String {
        let last = m.runs.first.map { r -> String in
            let s = MochiThreads.summary(r.text)
            return s.isEmpty ? MochiThreads.runTitle(r) : s
        } ?? "Hasn't run yet"
        guard m.lead == true, let team = m.team else { return last }
        let led = mochis.filter { $0.team == team && $0.lead != true }.count
        return "\(team) · leads \(led) · \(last)"
    }

    /// What waits for a tap: its own, and for a lead its team's.
    private func waitingCount(_ m: PhoneMochi) -> Int? {
        var n = m.waiting.count
        if m.lead == true, let team = m.team {
            n += mochis.filter { $0.team == team && $0.lead != true }.reduce(0) { $0 + $1.waiting.count }
        }
        return n > 0 ? n : nil
    }

    private func row(name: String, color: String, outfit: Outfit, state: BotState, detail: String,
                     date: Date?, badge: Int?, failed: Bool) -> some View {
        HStack(spacing: 12) {
            MochiLive(state: state, bodyHex: color, outfit: outfit, fps: 20)
                .frame(width: 40, height: 40)
                .background(Circle().fill(Color(hex: color).opacity(0.15)).frame(width: 48, height: 48))
                .frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(name).font(.body.weight(.semibold)).lineLimit(1)
                    Spacer(minLength: 6)
                    if let date {
                        Text(date.formatted(.relative(presentation: .named)))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                HStack(alignment: .top, spacing: 6) {
                    if failed {
                        Image(systemName: "exclamationmark.circle.fill").font(.caption).foregroundStyle(.red)
                    }
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                    if let badge {
                        Text("\(badge)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .frame(minWidth: 20, minHeight: 20)
                            .background(Capsule().fill(Color.botan))
                    }
                }
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}
