#if !APPSTORE
import AppKit
import SwiftUI

// The plans page: the offers as cards (what each is, its price, what you get, a button), then a
// comparison table, then the questions people ask before they pay. The same page is Coucou › Plans
// and the onboarding's Cloud page (there it scrolls over the troupe). The prices come from the
// Cloud (`brain cloud status`), never from the app. Paying goes through Stripe in the browser,
// after a GitHub sign-in when needed (CloudCheckout).

// MARK: - Subscribing: GitHub sign-in if needed, then Stripe

/// Takes someone from « Choose » to Stripe's page: signs in with GitHub first when needed (the
/// code to type is shown on the page), then opens Stripe Checkout in the browser.
@MainActor
final class CloudCheckout: ObservableObject {
    struct DeviceCode: Decodable {
        let deviceCode: String?
        let userCode: String?
        let verificationUri: String?
        let interval: Int?
        let expiresIn: Int?
        let error: String?
    }
    private struct Reply: Decodable { let ok: Bool?; let login: String?; let url: String?; let error: String? }

    /// The GitHub code to type, while the sign-in waits for it.
    @Published private(set) var code: DeviceCode?
    /// The offer on its way to Stripe.
    @Published private(set) var working: String?
    @Published private(set) var notice: String?

    /// True once Stripe's page is open in the browser.
    func start(plan: String) async -> Bool {
        guard working == nil else { return false }
        working = plan
        notice = nil
        defer { working = nil; code = nil }
        let status = try? await BrainRunner.shared.run(["cloud", "status", "--json"], as: BrainCloudStatus.self)
        if status?.signedIn != true {
            guard let start = try? await BrainRunner.shared.run(["cloud", "login-start"], as: DeviceCode.self),
                  let device = start.deviceCode, start.userCode != nil else {
                notice = String(localized: "hub.cloud.error")
                return false
            }
            code = start
            let done = try? await BrainRunner.shared.run(["cloud", "login-finish", device,
                                                          "--interval", String(start.interval ?? 5),
                                                          "--expires-in", String(start.expiresIn ?? 900)], as: Reply.self)
            code = nil
            guard done?.login != nil else {
                notice = String(format: String(localized: "hub.cloud.signin-failed %@"), done?.error ?? String(localized: "hub.cloud.error"))
                return false
            }
        }
        let r = try? await BrainRunner.shared.run(["cloud", "subscribe", "--plan", plan, "--json"], as: Reply.self)
        guard let u = r?.url.flatMap(URL.init(string:)) else {
            notice = r?.error ?? String(localized: "hub.cloud.error")
            return false
        }
        NSWorkspace.shared.open(u)
        return true
    }

    func manage() {
        Task {
            let r = try? await BrainRunner.shared.run(["cloud", "billing", "--json"], as: Reply.self)
            if let u = r?.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(u) }
            else { notice = r?.error ?? String(localized: "hub.cloud.error") }
        }
    }
}

// MARK: - The page

struct PlansPageContent: View {
    let plans: [BrainCloudPlan]
    /// The user's offer ("free" when signed out).
    let current: String
    /// The subscription can be managed on Stripe (cancel, card, invoices).
    var billing = false
    @ObservedObject var checkout: CloudCheckout
    /// How many cards are shown, one after the other (the onboarding brings them in).
    var reveal: Int = .max
    /// The onboarding's page: Free's button says « Stay free ».
    var onboarding = false
    /// A card's button: "free" or the offer to subscribe to.
    var choose: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 26) {
            if let c = checkout.code, let userCode = c.userCode { signIn(userCode, c.verificationUri) }
            if let n = checkout.notice {
                Text(verbatim: n).font(.system(size: 12)).foregroundColor(Color(hex: "#FF6B6B"))
            }
            cards
            Text(String(localized: "hub.plans.step-detail"))
                .font(.system(size: 11.5))
                .foregroundColor(HubTheme.secondary)
                .frame(maxWidth: .infinity)
            CloudLegalView()
            section(String(localized: "plans.compare")) { table }
            section(String(localized: "plans.questions")) { faq }
        }
    }

    // MARK: Cards

    private var cards: some View {
        HStack(alignment: .top, spacing: 10) {
            ForEach(Array(plans.enumerated()), id: \.element.id) { i, p in
                card(p)
                    .opacity(i < reveal ? 1 : 0)
                    .offset(y: i < reveal ? 0 : 18)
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

    /// Where the AI comes from: your Mac, your Anthropic key, or included.
    static func whoPays(_ p: BrainCloudPlan) -> String {
        if p.id == "free" { return String(localized: "plans.who.mac") }
        return p.credits != nil ? String(localized: "plans.who.included") : String(localized: "plans.who.key")
    }

    /// What the credits buy, as Mochi runs: about 25 cents a run (a Sonnet run, its tools and its
    /// report; a long code task costs more). An estimate, said as one.
    static let centsPerRun = 25
    static func runs(_ p: BrainCloudPlan) -> Int? { p.credits.map { max(1, $0 / Self.centsPerRun) } }

    private func isCurrent(_ p: BrainCloudPlan) -> Bool { p.id == current || (current == "comp" && p.id == "byok") }

    private func card(_ p: BrainCloudPlan) -> some View {
        let color = Self.tint(p.id)
        let mine = isCurrent(p)
        let lit = mine || (p.id == "byok" && current == "free")
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Text(verbatim: Self.shortName(p.id)).font(.system(size: 15, weight: .bold)).lineLimit(1)
                Spacer(minLength: 2)
                if mine {
                    MochiTag(text: String(localized: "hub.plans.current"), color: color)
                } else if !p.available {
                    MochiTag(text: String(localized: "hub.cloud.soon"), color: HubTheme.muted)
                }
            }
            Text(String(localized: String.LocalizationValue("plans.sub." + p.id)))
                .font(.system(size: 11))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(height: 30, alignment: .topLeading)
                .padding(.top, 3)
            // who pays the AI: the line that tells the plans apart
            Label(Self.whoPays(p), systemImage: p.id == "free" ? "laptopcomputer" : p.credits != nil ? "sparkles" : "key")
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(p.available ? color : HubTheme.muted)
                .lineLimit(1)
                .padding(.top, 8)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(verbatim: CloudPlanText.money(p.monthly, p.currency))
                    .font(.system(size: 26, weight: .bold, design: .rounded))
                    .foregroundColor(p.available ? color : HubTheme.muted)
                if p.monthly > 0 {
                    Text(String(localized: "hub.plans.per-month")).font(.system(size: 10.5)).foregroundColor(HubTheme.secondary)
                }
            }
            .padding(.top, 8)
            Text(verbatim: p.yearly.map { String(format: String(localized: "hub.plans.yearly %@"), CloudPlanText.money($0, p.currency)) } ?? " ")
                .font(.system(size: 10))
                .foregroundColor(HubTheme.secondary)
                .lineLimit(1)
            Rectangle().fill(Color.white.opacity(0.07)).frame(height: 1).padding(.vertical, 10)
            VStack(alignment: .leading, spacing: 7) {
                ForEach(Array(bullets(p).enumerated()), id: \.offset) { _, b in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: b.0).font(.system(size: 9.5, weight: .semibold)).foregroundColor(color)
                            .frame(width: 12)
                        Text(verbatim: b.1).font(.system(size: 11)).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            Spacer(minLength: 12)
            button(p, color: color)
        }
        .foregroundColor(p.available ? HubTheme.text : HubTheme.muted)
        .padding(12)
        .frame(maxWidth: .infinity, minHeight: 300, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(lit ? color.opacity(0.11) : Color(hex: "#141518").opacity(0.94)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
            .strokeBorder(lit ? color.opacity(0.7) : Color.white.opacity(0.08), lineWidth: lit ? 1.4 : 1))
        .shadow(color: color.opacity(lit ? 0.3 : 0), radius: 14)
        .opacity(p.available ? 1 : 0.7)
    }

    /// What you get, in three short lines.
    private func bullets(_ p: BrainCloudPlan) -> [(String, String)] {
        switch p.id {
        case "free":
            return [("rectangle.topthird.inset.filled", String(localized: "plans.b.free1")),
                    ("brain", String(localized: "plans.b.free2")),
                    ("chevron.left.forwardslash.chevron.right", String(localized: "plans.b.free3"))]
        case "byok":
            return [("cloud", String(format: String(localized: "hub.plans.mochis %lld"), p.mochis)),
                    ("key", String(localized: "plans.b.own-key")),
                    ("person.3", String(localized: "plans.b.leads-mac")),
                    ("xmark.circle", String(localized: "plans.b.cancel"))]
        default:
            return [("cloud", String(format: String(localized: "hub.plans.mochis %lld"), p.mochis)),
                    ("sparkles", String(format: String(localized: "plans.b.credits %@"), CloudPlanText.money(p.credits ?? 0, p.currency))),
                    ("arrow.triangle.2.circlepath", String(format: String(localized: "plans.b.runs %lld"), Self.runs(p) ?? 0)),
                    ("checkmark.seal", String(localized: "plans.b.no-key"))]
        }
    }

    @ViewBuilder
    private func button(_ p: BrainCloudPlan, color: Color) -> some View {
        let mine = isCurrent(p)
        Group {
            if !p.available {
                Text(String(localized: "hub.cloud.soon"))
                    .frame(maxWidth: .infinity, minHeight: 30)
                    .background(Capsule().fill(Color.white.opacity(0.05)))
                    .foregroundColor(HubTheme.muted)
            } else if p.id == "free" {
                if onboarding && current == "free" {
                    cta(String(localized: "onboarding.cloud.free"), color: color, filled: false) { choose("free") }
                } else if mine {
                    Text(String(localized: "plans.cta.yours"))
                        .frame(maxWidth: .infinity, minHeight: 30)
                        .foregroundColor(color)
                } else if billing, current != "comp" {
                    // a paid offer: going back to Free is cancelling it on Stripe
                    cta(String(localized: "hub.plans.manage"), color: color, filled: false) { checkout.manage() }
                }
            } else if mine {
                if billing, current != "comp" {
                    cta(String(localized: "hub.plans.manage"), color: color, filled: false) { checkout.manage() }
                } else {
                    Text(String(localized: "plans.cta.yours")).frame(maxWidth: .infinity, minHeight: 30).foregroundColor(color)
                }
            } else {
                cta(String(localized: "plans.cta.choose"), color: color, filled: true, busy: checkout.working == p.id) { choose(p.id) }
            }
        }
        .font(.system(size: 12, weight: .semibold))
    }

    private func cta(_ title: String, color: Color, filled: Bool, busy: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if busy { ProgressView().controlSize(.mini) }
                Text(verbatim: title).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 30)
            .foregroundColor(filled ? .black : color)
            .background(Capsule().fill(filled ? color : color.opacity(0.12)))
            .overlay(Capsule().strokeBorder(color.opacity(filled ? 0 : 0.5)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(checkout.working != nil)
    }

    /// The GitHub code, while the sign-in before Stripe waits for it.
    private func signIn(_ userCode: String, _ uri: String?) -> some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(String(localized: "plans.signin-title")).font(.system(size: 13, weight: .semibold))
                Text(String(localized: "hub.cloud.code-detail")).font(.system(size: 11.5)).foregroundColor(HubTheme.secondary)
            }
            Spacer(minLength: 8)
            Text(verbatim: userCode)
                .font(.system(size: 20, weight: .bold, design: .monospaced))
                .tracking(2)
                .textSelection(.enabled)
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(userCode, forType: .string)
                if let u = uri.flatMap(URL.init(string:)) { NSWorkspace.shared.open(u) }
            } label: {
                Label(String(localized: "hub.cloud.copy-open"), systemImage: "doc.on.doc")
            }
            .buttonStyle(HubButtonStyle(primary: true))
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(CloudBadge.tint.opacity(0.12)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(CloudBadge.tint.opacity(0.5)))
    }

    // MARK: Comparison

    private func section<C: View>(_ title: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: title).font(.system(size: 16, weight: .bold))
            content()
        }
    }

    private enum Cell { case yes, no, text(String) }

    private var rows: [(String, [Cell])] {
        let paid: (BrainCloudPlan) -> Bool = { $0.id != "free" }
        return [
            (String(localized: "plans.row.mac"), plans.map { _ -> Cell in .yes }),
            (String(localized: "plans.row.open"), plans.map { _ -> Cell in .yes }),
            (String(localized: "plans.row.sleep"), plans.map { p -> Cell in paid(p) ? .yes : .no }),
            (String(localized: "plans.row.mochis"), plans.map { p -> Cell in paid(p) ? .text("\(p.mochis)") : .text("—") }),
            (String(localized: "plans.row.ai"), plans.map { p -> Cell in
                if let c = p.credits { return .text(CloudPlanText.money(c, p.currency)) }
                return p.id == "free" ? .text("—") : .text(String(localized: "plans.ai.own-key"))
            }),
            (String(localized: "plans.row.runs"), plans.map { p -> Cell in
                if let n = Self.runs(p) { return .text("≈ \(n)") }
                return p.id == "free" ? .text("—") : .text(String(localized: "plans.ai.own-key"))
            }),
            (String(localized: "plans.row.no-key"), plans.map { p -> Cell in p.credits != nil ? .yes : .no }),
            (String(localized: "plans.row.leads"), plans.map { _ -> Cell in .text(String(localized: "plans.leads.mac")) }),
            (String(localized: "plans.row.yearly"), plans.map { p -> Cell in .text(p.yearly.map { CloudPlanText.money($0, p.currency) } ?? "—") }),
            (String(localized: "plans.row.cancel"), plans.map { p -> Cell in paid(p) ? .yes : .text("—") }),
        ]
    }

    private var table: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Color.clear.frame(width: 200, height: 1)
                ForEach(plans) { p in
                    Text(verbatim: Self.shortName(p.id))
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(Self.tint(p.id))
                        .frame(maxWidth: .infinity)
                }
            }
            .padding(.vertical, 10)
            ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                HStack(spacing: 0) {
                    Text(verbatim: row.0)
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.body)
                        .frame(width: 200, alignment: .leading)
                        .padding(.leading, 12)
                    ForEach(Array(row.1.enumerated()), id: \.offset) { j, cell in
                        cellView(cell, color: Self.tint(plans[j].id)).frame(maxWidth: .infinity)
                    }
                }
                .frame(minHeight: 34)
                .background(i % 2 == 0 ? Color.white.opacity(0.03) : Color.clear)
            }
        }
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(hex: "#141518").opacity(0.94)))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.08)))
    }

    @ViewBuilder
    private func cellView(_ c: Cell, color: Color) -> some View {
        switch c {
        case .yes:
            Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundColor(color)
        case .no:
            Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundColor(HubTheme.muted)
        case .text(let t):
            Text(verbatim: t).font(.system(size: 12, weight: .semibold))
        }
    }

    // MARK: Questions

    private var faq: some View {
        VStack(spacing: 8) {
            ForEach(1...6, id: \.self) { i in
                // the key is built as a plain String: an interpolation inside LocalizationValue
                // becomes the format key "plans.q%lld", which isn't in the catalog
                PlanQuestion(question: String(localized: String.LocalizationValue("plans.q" + String(i))),
                             answer: String(localized: String.LocalizationValue("plans.a" + String(i))))
            }
        }
    }

    /// The card's name: « Cloud » for the offer on your own key (its long name doesn't fit).
    static func shortName(_ id: String) -> String {
        id == "byok" ? "Cloud" : CloudPlanText.name(id)
    }
}

/// A question that opens on its answer.
private struct PlanQuestion: View {
    let question: String
    let answer: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { open.toggle() }
            } label: {
                HStack {
                    Text(verbatim: question).font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .rotationEffect(.degrees(open ? 180 : 0))
                        .foregroundColor(HubTheme.secondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Text(verbatim: answer)
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity)
            }
        }
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(hex: "#141518").opacity(0.94)))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.08)))
    }
}

// MARK: - Coucou › Plans

struct HubPlansPage: View {
    @ObservedObject var router: HubRouter
    @StateObject private var checkout = CloudCheckout()
    @State private var status: BrainCloudStatus?
    @State private var loading = true
    @State private var waiting = false

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.plans"),
                        subtitle: String(localized: "hub.plans.subtitle")) {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if let st = status, let plans = st.plans, !plans.isEmpty {
                if waiting {
                    HStack(spacing: 7) {
                        ProgressView().controlSize(.mini)
                        Text(String(localized: "hub.plans.waiting-stripe")).font(.system(size: 12)).foregroundColor(HubTheme.secondary)
                    }
                }
                PlansPageContent(plans: plans, current: st.plan?.plan ?? "free", billing: st.plan?.billing == true,
                                 checkout: checkout) { id in choose(id) }
            } else {
                HubEmptyState(text: String(localized: "hub.cloud.error"), state: .sleeping, color: "#60A5FA")
            }
        }
        .task { await load() }
    }

    private func load() async {
        status = try? await BrainRunner.shared.run(["cloud", "status", "--json"], as: BrainCloudStatus.self)
        loading = false
    }

    private func choose(_ id: String) {
        guard id != "free" else { return }
        Task {
            guard await checkout.start(plan: id) else { await load(); return }
            // Stripe is open in the browser: wait for its word, as the Cloud page does
            waiting = true
            for _ in 0..<200 {
                try? await Task.sleep(for: .seconds(3))
                await load()
                if status?.entitled == true { break }
            }
            waiting = false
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
                    .lineLimit(1)
                    .fixedSize()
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
            .fixedSize()
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .animation(.easeOut(duration: 0.15), value: hover)
    }
}
#endif
