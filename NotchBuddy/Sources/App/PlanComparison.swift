#if !APPSTORE
import AppKit
import SwiftUI

// The offers side by side, to compare them at a glance: the same rows on every card (works while
// the Mac sleeps, Mochis in the Cloud, AI credits), their names once on the left. A card is picked
// with a click (the ones coming soon can't be). Used by the onboarding's Cloud page and by
// Coucou › Plans. The prices come from the Cloud (`brain cloud status`), never from the app.

struct PlanComparison: View {
    let plans: [BrainCloudPlan]
    /// The user's offer ("free" when signed out).
    let current: String
    @Binding var selected: String
    /// How many cards are shown, one after the other (the onboarding brings them in); all by default.
    var reveal: Int = .max

    static let headerHeight: CGFloat = 104
    static let rowHeight: CGFloat = 30
    static let labelWidth: CGFloat = 104

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            labels
            ForEach(Array(plans.enumerated()), id: \.element.id) { i, p in
                card(p)
                    .opacity(i < reveal ? 1 : 0)
                    .offset(y: i < reveal ? 0 : 16)
                    .animation(.spring(response: 0.45, dampingFraction: 0.8), value: reveal)
            }
        }
    }

    static func tint(_ id: String) -> Color {
        switch id {
        case "free": return Color(hex: "#34D399")
        case "byok": return CloudBadge.tint
        case "max":  return Color(hex: "#F5A524")
        default:     return Color(hex: "#C084FC")
        }
    }

    private func isCurrent(_ p: BrainCloudPlan) -> Bool { p.id == current || (current == "comp" && p.id == "byok") }

    /// The rows' names, once, on the left of the cards.
    private var labels: some View {
        VStack(alignment: .trailing, spacing: 0) {
            // the card's top padding, its header and the line under it
            Color.clear.frame(height: 12 + Self.headerHeight + 13)
            label("moon.zzz", String(localized: "plans.row.sleep"))
            label("cloud", String(localized: "plans.row.mochis"))
            label("sparkles", String(localized: "plans.row.ai"))
        }
        .frame(width: Self.labelWidth, alignment: .trailing)
    }

    private func label(_ symbol: String, _ text: String) -> some View {
        HStack(spacing: 5) {
            Text(text)
                .font(.system(size: 10.5, weight: .medium))
                .multilineTextAlignment(.trailing)
                .fixedSize(horizontal: false, vertical: true)
            Image(systemName: symbol).font(.system(size: 9.5, weight: .semibold))
        }
        .foregroundColor(HubTheme.secondary)
        .frame(height: Self.rowHeight, alignment: .trailing)
    }

    private func card(_ p: BrainCloudPlan) -> some View {
        let color = Self.tint(p.id)
        let on = selected == p.id
        let current = isCurrent(p)
        return Button {
            guard p.available else { return }
            withAnimation(.spring(response: 0.3, dampingFraction: 0.75)) { selected = p.id }
        } label: {
            VStack(alignment: .leading, spacing: 0) {
                // the name, what it is, the price
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(verbatim: Self.shortName(p.id))
                            .font(.system(size: 14, weight: .bold))
                            .lineLimit(1)
                        Spacer(minLength: 2)
                        if current {
                            MochiTag(text: String(localized: "hub.plans.current"), color: color)
                        } else if !p.available {
                            MochiTag(text: String(localized: "hub.cloud.soon"), color: HubTheme.muted)
                        }
                    }
                    Text(Self.kind(p.id))
                        .font(.system(size: 10.5))
                        .foregroundColor(HubTheme.secondary)
                        .lineLimit(1)
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text(verbatim: CloudPlanText.money(p.monthly, p.currency))
                            .font(.system(size: 24, weight: .bold, design: .rounded))
                            .foregroundColor(p.available ? color : HubTheme.muted)
                        if p.monthly > 0 {
                            Text(String(localized: "hub.plans.per-month"))
                                .font(.system(size: 10.5))
                                .foregroundColor(HubTheme.secondary)
                        }
                    }
                    .padding(.top, 4)
                    Text(verbatim: p.yearly.map { String(format: String(localized: "hub.plans.yearly %@"), CloudPlanText.money($0, p.currency)) } ?? " ")
                        .font(.system(size: 10))
                        .foregroundColor(HubTheme.secondary)
                        .lineLimit(1)
                }
                .frame(height: Self.headerHeight, alignment: .top)
                Rectangle().fill(Color.white.opacity(0.07)).frame(height: 1).padding(.vertical, 6)
                // the same rows on every card
                row {
                    Image(systemName: p.id == "free" ? "xmark" : "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundColor(p.id == "free" ? HubTheme.muted : color)
                }
                row {
                    Text(verbatim: p.id == "free" ? "—" : "\(p.mochis)")
                        .font(.system(size: 13, weight: .semibold))
                }
                row {
                    Text(verbatim: Self.ai(p))
                        .font(.system(size: p.credits == nil ? 11 : 13, weight: .semibold))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            .foregroundColor(p.available ? HubTheme.text : HubTheme.muted)
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(on ? color.opacity(0.13) : Color.white.opacity(0.035))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(on ? color.opacity(0.85) : Color.white.opacity(0.08), lineWidth: on ? 1.5 : 1)
            )
            .shadow(color: color.opacity(on ? 0.35 : 0), radius: 14)
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .opacity(p.available ? 1 : 0.6)
    }

    private func row<V: View>(@ViewBuilder _ value: () -> V) -> some View {
        value().frame(height: Self.rowHeight, alignment: .leading)
    }

    /// The card's name: « Cloud » for the offer on your own key (its long name doesn't fit).
    static func shortName(_ id: String) -> String {
        id == "byok" ? "Cloud" : CloudPlanText.name(id)
    }

    /// One line under the name: where it runs, whose AI.
    static func kind(_ id: String) -> String {
        switch id {
        case "free": return String(localized: "plans.kind.free")
        case "byok": return String(localized: "plans.kind.byok")
        default:     return String(localized: "plans.kind.included")
        }
    }

    /// The AI row: the credits included each month, or your own key.
    static func ai(_ p: BrainCloudPlan) -> String {
        if let c = p.credits { return CloudPlanText.money(c, p.currency) }
        return p.id == "free" ? "—" : String(localized: "plans.ai.own-key")
    }
}

/// A word on the credits, under the cards.
struct PlanCreditsNote: View {
    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: "sparkles").font(.system(size: 10, weight: .semibold))
            Text(String(localized: "plans.credits-note"))
                .font(.system(size: 11.5))
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundColor(HubTheme.secondary)
    }
}

// MARK: - Coucou › Plans

/// The plans page of Coucou: the comparison, and what to do with the one picked (subscribe, manage,
/// or set up the Cloud first).
struct HubPlansPage: View {
    @ObservedObject var router: HubRouter
    @State private var status: BrainCloudStatus?
    @State private var loading = true
    @State private var selected = "free"
    @State private var busy = false
    @State private var notice: String?

    private var current: String { status?.plan?.plan ?? "free" }

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.plans"),
                        subtitle: String(localized: "hub.plans.subtitle")) {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if let st = status, let plans = st.plans, !plans.isEmpty {
                PlanComparison(plans: plans, current: current, selected: $selected)
                PlanCreditsNote()
                HStack(spacing: 12) {
                    action(st, plans)
                    if let notice {
                        Text(verbatim: notice).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
                    }
                }
            } else {
                HubEmptyState(text: String(localized: "hub.cloud.error"), state: .sleeping, color: "#60A5FA")
            }
        }
        .task { await load() }
    }

    @ViewBuilder
    private func action(_ st: BrainCloudStatus, _ plans: [BrainCloudPlan]) -> some View {
        let picked = plans.first { $0.id == selected }
        let mine = selected == current || (current == "comp" && selected == "byok")
        if mine || selected == "free" {
            // your offer (or Free, which a subscription leaves through its management page)
            if current != "free", current != "comp", st.plan?.billing == true {
                Button(String(localized: "hub.plans.manage")) { manage() }
                    .buttonStyle(HubButtonStyle())
            }
        } else if picked?.available == true {
            if st.signedIn {
                Button {
                    subscribe(selected)
                } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.mini) }
                        Text(String(localized: "hub.plans.subscribe"))
                    }
                    .frame(minWidth: 160)
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .disabled(busy)
            } else {
                // signed out: the Cloud's steps first (GitHub, the key, the GitHub app)
                Button { router.page = .mochisCloud } label: {
                    Text(String(localized: "onboarding.cloud.setup")).frame(minWidth: 160)
                }
                .buttonStyle(HubButtonStyle(primary: true))
            }
        }
    }

    private func load() async {
        status = try? await BrainRunner.shared.run(["cloud", "status", "--json"], as: BrainCloudStatus.self)
        if loading { selected = current == "comp" ? "byok" : current }
        loading = false
    }

    private func subscribe(_ plan: String) {
        busy = true
        notice = nil
        Task {
            struct Reply: Decodable { let url: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["cloud", "subscribe", "--plan", plan, "--json"], as: Reply.self)
            guard let u = r?.url.flatMap(URL.init(string:)) else {
                busy = false
                notice = r?.error ?? String(localized: "hub.cloud.error")
                return
            }
            NSWorkspace.shared.open(u)
            // then wait for Stripe's word, as the Cloud page does
            for _ in 0..<200 {
                try? await Task.sleep(for: .seconds(3))
                await load()
                if status?.entitled == true { break }
            }
            busy = false
        }
    }

    private func manage() {
        notice = nil
        Task {
            struct Reply: Decodable { let url: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["cloud", "billing", "--json"], as: Reply.self)
            if let u = r?.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(u) }
            else { notice = r?.error ?? String(localized: "hub.cloud.error") }
        }
    }
}

/// The plans' button at the top of Coucou's sidebar, lit so it stands apart from the rest.
struct HubPlansButton: View {
    @ObservedObject var router: HubRouter
    @State private var hover = false

    var body: some View {
        let on = router.page == .plans
        Button { router.page = .plans } label: {
            HStack(spacing: 4) {
                Image(systemName: "sparkles").font(.system(size: 9.5, weight: .bold))
                Text(String(localized: "hub.page.plans")).font(.system(size: 11.5, weight: .semibold))
            }
            .foregroundColor(.white)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(
                Capsule().fill(LinearGradient(colors: [Color(hex: "#7C5CFF").opacity(on || hover ? 0.55 : 0.35),
                                                       Color(hex: "#F472B6").opacity(on || hover ? 0.45 : 0.25)],
                                              startPoint: .leading, endPoint: .trailing))
            )
            .overlay(Capsule().strokeBorder(Color.white.opacity(0.22)))
            .shadow(color: Color(hex: "#A78BFA").opacity(on || hover ? 0.6 : 0.35), radius: 8)
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .animation(.easeOut(duration: 0.15), value: hover)
    }
}
#endif
