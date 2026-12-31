#if !APPSTORE
import AppKit
import SwiftUI

// Coucou's offers, as the Cloud lists them (GET /v1/plans, through `brain cloud status`): the app
// has no prices of its own, so a price changes without an app update. Free stays first and fully
// visible: everything on the Mac is free and open source, the Cloud only sells working while the
// Mac sleeps. The same view ends the onboarding.

/// One offer (`brain cloud status --json` › plans)
struct BrainCloudPlan: Decodable, Identifiable {
    let id: String
    /// Cents a month; 0 for free
    let monthly: Int
    var yearly: Int? = nil
    /// AI credits included each month, in cents; nil when the AI runs on the user's own key
    var credits: Int? = nil
    let mochis: Int
    let available: Bool
    var currency: String? = nil
}

/// The user's offer (`brain cloud status --json` › plan)
struct BrainCloudPlanState: Decodable {
    /// free, byok, comp (offered), solo, pro, max
    let plan: String
    let status: String?
    let renews_at: String?
    let cancels: Bool
    let entitled: Bool
    let billing: Bool
}

enum CloudPlanText {
    static func name(_ id: String) -> String {
        switch id {
        case "free": return String(localized: "hub.plans.free")
        case "byok": return String(localized: "hub.plans.byok")
        case "solo": return String(localized: "hub.plans.solo")
        case "pro":  return String(localized: "hub.plans.pro")
        case "max":  return String(localized: "hub.plans.max")
        case "comp": return String(localized: "hub.plans.comp")
        default:     return id
        }
    }

    static func detail(_ id: String) -> String {
        switch id {
        case "free": return String(localized: "hub.plans.free-detail")
        case "byok": return String(localized: "hub.plans.byok-detail")
        default:     return String(localized: "hub.plans.credits-detail")
        }
    }

    static func money(_ cents: Int, _ currency: String?) -> String {
        let amount = Double(cents) / 100
        let whole = cents % 100 == 0
        return amount.formatted(.currency(code: (currency ?? "eur").uppercased()).precision(.fractionLength(whole ? 0 : 2)))
    }

    static func renews(_ iso: String?) -> String? {
        guard let iso else { return nil }
        let d = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)) ?? (try? Date(iso, strategy: .iso8601))
        return d?.formatted(date: .abbreviated, time: .omitted)
    }
}

/// The offers, side by side. `current` is the user's offer id ("free" when signed out).
struct CloudPlansView: View {
    let plans: [BrainCloudPlan]
    let current: String
    /// A subscription is being opened in the browser
    var busy = false
    /// Subscribe to an offer (nil: the button isn't shown, e.g. signed out)
    var onSubscribe: ((String) -> Void)? = nil
    var onManage: (() -> Void)? = nil

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 190, maximum: 260), spacing: 12)], alignment: .leading, spacing: 12) {
            ForEach(plans) { p in card(p) }
        }
    }

    private func tint(_ id: String) -> Color {
        switch id {
        case "free": return Color(hex: "#34D399")
        case "byok": return CloudBadge.tint
        case "max":  return Color(hex: "#F5A524")
        default:     return Color(hex: "#C084FC")
        }
    }

    private func card(_ p: BrainCloudPlan) -> some View {
        let isCurrent = p.id == current || (current == "comp" && p.id == "byok")
        let color = tint(p.id)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(CloudPlanText.name(p.id))
                    .font(.system(size: 14, weight: .bold))
                    .foregroundColor(p.available ? HubTheme.text : HubTheme.muted)
                Spacer(minLength: 4)
                if isCurrent {
                    MochiTag(text: String(localized: "hub.plans.current"), color: color)
                } else if !p.available {
                    MochiTag(text: String(localized: "hub.cloud.soon"), color: HubTheme.muted)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(verbatim: CloudPlanText.money(p.monthly, p.currency))
                    .font(.system(size: 26, weight: .bold, design: .rounded))
                    .foregroundColor(p.available ? color : HubTheme.muted)
                if p.monthly > 0 {
                    Text(String(localized: "hub.plans.per-month"))
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                }
            }
            if let y = p.yearly {
                Text(String(format: String(localized: "hub.plans.yearly %@"), CloudPlanText.money(y, p.currency)))
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.secondary)
            }
            Text(CloudPlanText.detail(p.id))
                .font(.system(size: 12))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let c = p.credits {
                Label(String(format: String(localized: "hub.plans.credits %@"), CloudPlanText.money(c, p.currency)), systemImage: "sparkles")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(p.available ? HubTheme.body : HubTheme.muted)
            }
            if p.id != "free" {
                Label(String(format: String(localized: "hub.plans.mochis %lld"), p.mochis), systemImage: "cloud")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(p.available ? HubTheme.body : HubTheme.muted)
            }
            Spacer(minLength: 0)
            if p.id != "free" && p.available {
                if isCurrent {
                    if let onManage, current != "comp" {
                        Button(String(localized: "hub.plans.manage")) { onManage() }
                            .buttonStyle(HubButtonStyle())
                    }
                } else if let onSubscribe {
                    Button {
                        onSubscribe(p.id)
                    } label: {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.mini) }
                            Text(String(localized: "hub.plans.subscribe"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .disabled(busy)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 210, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(isCurrent ? color.opacity(0.10) : Color.white.opacity(0.03))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(isCurrent ? color.opacity(0.5) : Color.white.opacity(0.08), lineWidth: 1)
        )
    }
}

/// Under the offers, wherever they are shown: who sells the Cloud, what renews, and the pages the law
/// wants within reach (terms of sale, cancelling, withdrawing). The texts themselves are on louisraille.fr.
struct CloudLegalView: View {
    private static let french = Bundle.main.preferredLocalizations.first?.hasPrefix("fr") == true
    private static func page(_ path: String) -> URL { URL(string: "https://louisraille.fr/coucou-cloud/" + path)! }

    var body: some View {
        VStack(spacing: 7) {
            Text(String(localized: "plans.legal"))
                .foregroundColor(HubTheme.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { links }
                VStack(spacing: 5) { links }
            }
        }
        .font(.system(size: 11))
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var links: some View {
        link("legal.sale", Self.page(Self.french ? "conditions" : "terms"))
        link("legal.privacy", LegalPages.privacy)
        link("legal.cancel", Self.page(Self.french ? "cancel?lang=fr" : "cancel"))
        link("legal.withdraw", Self.page(Self.french ? "withdraw?lang=fr" : "withdraw"))
    }

    private func link(_ key: String.LocalizationValue, _ url: URL) -> some View {
        Link(destination: url) {
            Text(String(localized: key)).underline()
        }
        .foregroundColor(HubTheme.body)
        .fixedSize()
    }
}
#endif
