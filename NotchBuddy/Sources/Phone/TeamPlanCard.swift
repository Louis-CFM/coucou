import SwiftUI

// MARK: - The team lead, from the iPhone
//
// "/team prépare la release" in Botan's chat: the Mac's team lead picks the Mochis and their
// order (`brain team plan`), the plan shows here, and the team runs on your Mac only when you tap
// Run. How it went comes back on this card, each Mochi's run in its own thread.

extension MochiThreads {
    /// Asks the Mac's team lead for a plan.
    func plan(_ goal: String) async -> Bool {
        teamDismissed = nil
        return await PhoneLink.shared.sendMochiCommand(.plan, mochi: "", value: goal)
    }

    /// Runs the plan the Mac made, on a tap.
    func runTeam(_ plan: PhoneTeamPlan) async -> Bool {
        await PhoneLink.shared.sendMochiCommand(.team, mochi: "", value: plan.steps.map(\.id).joined(separator: ","))
    }
}

struct TeamPlanCard: View {
    let plan: PhoneTeamPlan
    let mochis: [PhoneMochi]
    @State private var sending = false
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "person.3.fill").foregroundStyle(Color.botan)
                Text("Team lead").font(.subheadline.weight(.semibold))
                Spacer()
                Text(stateText).font(.caption).foregroundStyle(.secondary)
                Button {
                    withAnimation(.spring(duration: 0.3)) { MochiThreads.shared.teamDismissed = plan.at }
                } label: {
                    Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(.secondary)
                }
                .accessibilityLabel("Close")
            }
            Text(plan.goal).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
            if plan.state == "planning" || plan.state == "running" && plan.steps.isEmpty {
                ProgressView().frame(maxWidth: .infinity)
            }
            if let error = plan.error {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            if !plan.note.isEmpty, plan.state == "planned" {
                Text(plan.note).font(.footnote)
            }
            ForEach(Array(plan.steps.enumerated()), id: \.element) { i, step in
                let m = mochis.first { $0.id == step.id }
                HStack(alignment: .top, spacing: 8) {
                    MochiLive(state: plan.state == "running" ? .working : .idle, bodyHex: m?.color ?? "#8E939C",
                              outfit: Outfit.mochiParts(m?.outfit ?? "").head)
                        .frame(width: 22, height: 22)
                    VStack(alignment: .leading, spacing: 1) {
                        Text("\(i + 1). \(m?.name ?? step.id)").font(.footnote.weight(.semibold))
                        Text(step.why).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    Spacer(minLength: 4)
                    if let status = step.status {
                        Image(systemName: status == "ok" ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .foregroundStyle(status == "ok" ? Color.green : Color.red)
                    }
                }
            }
            if plan.state == "planned" {
                Button {
                    sending = true
                    Task {
                        failed = !(await MochiThreads.shared.runTeam(plan))
                        sending = false
                        Haptics.impact()
                    }
                } label: {
                    HStack {
                        if sending { ProgressView().tint(.black) } else { Image(systemName: "play.fill") }
                        Text(failed ? "Couldn't reach your Mac" : "Run the team")
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(Color.botan, in: Capsule())
                }
                .disabled(sending)
            }
        }
        .padding(14)
        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.white.opacity(0.1), lineWidth: 0.5))
    }

    private var stateText: String {
        switch plan.state {
        case "planning": return "Making a plan…"
        case "planned":  return "Waiting for your tap"
        case "running":  return "At work on your Mac…"
        case "done":     return "Done"
        default:         return "Didn't work"
        }
    }
}
