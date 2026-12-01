#if !APPSTORE
import AppKit
import SwiftUI

// Mochis › Cloud: Coucou Cloud, where a repo Mochi keeps working while the Mac sleeps.
// The setup (GitHub, the Anthropic key, the GitHub app on the repositories), then where it
// stands: the account, this month's runs, which Mochis run there, the last runs.
// Everything goes through `brain cloud …`: the app keeps no Cloud token of its own.

/// `brain cloud status --json`
struct BrainCloudStatus: Decodable {
    struct Mochi: Decodable, Identifiable {
        let id: String
        let name: String
        let color: String
        let outfit: String
        /// The repository's folder name, for a repo Mochi
        let repo: String?
        let on: String?
        let enabled: Bool
        let cloud: Bool
        /// It can run in the Cloud (all but those working from the Mac: memory, mails)
        let ready: Bool
        var level: String? = nil
        let reason: String?
    }

    struct Month: Decodable {
        let runs: Int
        let costUsd: Double
        let waiting: Int
    }

    struct Run: Decodable, Identifiable {
        let mochi: String
        let name: String
        let color: String
        let outfit: String
        let t: String
        let number: Int?
        let title: String
        let costUsd: Double?
        let status: String
        /// waiting, applied, discarded, failed — nil when it proposes nothing
        let state: String?
        let file: String?
        /// Posted on its own by an autonomous Mochi
        var auto: Bool? = nil
        var url: String? = nil
        var id: String { mochi + t }
    }

    let signedIn: Bool
    let login: String?
    let url: String?
    let installUrl: String?
    let reachable: Bool
    let installations: [String]
    let keyInCloud: Bool
    let error: String?
    let mochis: [Mochi]
    let month: Month
    let recent: [Run]
    /// The user's offer (nil: signed out, or a Cloud without billing)
    var plan: BrainCloudPlanState? = nil
    /// The offers, as the Cloud lists them
    var plans: [BrainCloudPlan]? = nil

    /// Its Mochis may run in the Cloud (a Cloud without billing says nothing: yes)
    var entitled: Bool { plan?.entitled ?? true }
}

/// The code to type on github.com (`brain cloud login-start --json`)
private struct BrainCloudDeviceCode: Decodable {
    let deviceCode: String?
    let userCode: String?
    let verificationUri: String?
    let interval: Int?
    let expiresIn: Int?
    let error: String?
}

private struct BrainCloudReply: Decodable {
    let ok: Bool?
    let login: String?
    let error: String?
}

/// The little cloud on a Mochi that runs in Coucou Cloud: on the team, on its results.
struct CloudBadge: View {
    static let tint = Color(hex: "#60A5FA")

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "cloud.fill").font(.system(size: 9, weight: .bold))
            Text(String(localized: "hub.cloud.badge"))
        }
        .font(.system(size: 11, weight: .semibold))
        .foregroundColor(Self.tint)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(Self.tint.opacity(0.12)))
        .lineLimit(1)
        .help(String(localized: "hub.cloud.badge-help"))
    }
}

struct HubMochisCloudPage: View {
    @ObservedObject var router: HubRouter
    @State private var status: BrainCloudStatus?
    @State private var loading = true
    @State private var failed = false
    @State private var notice: String?
    /// The sign-in in progress: the code shown until GitHub says yes
    @State private var code: BrainCloudDeviceCode?
    @State private var signingIn = false
    @State private var keyField = ""
    @State private var sendingKey = false
    @State private var editingKey = false
    @State private var moving: Set<String> = []
    /// Stripe Checkout or the portal is being opened; then the page waits for Stripe's word
    @State private var subscribing = false
    @State private var waitingStripe = false
    @State private var showPlans = false
    @State private var posting: Set<String> = []

    private let green = Color(hex: "#34D399")
    private let red = Color(hex: "#FF6B6B")

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.mochis-cloud"),
                        subtitle: String(localized: "hub.cloud.subtitle")) {
            if loading {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            } else if let st = status {
                if let notice {
                    Text(verbatim: notice)
                        .font(.system(size: 12))
                        .foregroundColor(red)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !st.signedIn || (st.reachable && (!st.entitled || !st.keyInCloud || st.installations.isEmpty)) {
                    setupCard(st)
                }
                if st.signedIn {
                    accountCard(st)
                    metrics(st)
                    mochisSection(st)
                    recentSection(st)
                }
                if let plans = st.plans, !plans.isEmpty, !st.signedIn || !st.entitled || showPlans {
                    VStack(alignment: .leading, spacing: 10) {
                        HubLabel(String(localized: "hub.plans.title"))
                        Text(String(localized: "hub.plans.subtitle"))
                            .font(.system(size: 12.5))
                            .foregroundColor(HubTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        CloudPlansView(plans: plans, current: st.plan?.plan ?? "free", busy: subscribing || waitingStripe,
                                       onSubscribe: st.signedIn ? { subscribe($0) } : nil,
                                       onManage: { manageBilling() })
                    }
                }
            } else {
                HubEmptyState(text: String(localized: "hub.cloud.error"), state: .sleeping, color: "#60A5FA")
            }
        }
        .task {
            await load()
            // the runs the Cloud finished since the last look, then again every minute while the page is open
            while !Task.isCancelled {
                if status?.signedIn == true { await load(pull: true) }
                try? await Task.sleep(for: .seconds(60))
            }
        }
    }

    private func load(pull: Bool = false) async {
        if pull, status?.signedIn == true {
            _ = try? await BrainRunner.shared.run(["cloud", "pull", "--json"])
        }
        do {
            status = try await BrainRunner.shared.run(["cloud", "status", "--json"], as: BrainCloudStatus.self)
            failed = false
        } catch {
            failed = true
        }
        loading = false
    }

    // MARK: Setup: GitHub, the key, the GitHub app

    @ViewBuilder
    private func setupCard(_ st: BrainCloudStatus) -> some View {
        HubCard(padding: 20) {
            HubLabel(String(localized: "hub.cloud.setup-title"))
            step(1, done: st.signedIn, active: true,
                 title: String(localized: "hub.cloud.step-github"),
                 detail: st.signedIn ? String(format: String(localized: "hub.cloud.signed-in %@"), "@" + (st.login ?? ""))
                                     : String(localized: "hub.cloud.step-github-detail")) {
                githubControls
            }
            HubDivider()
            step(2, done: st.entitled, active: st.signedIn,
                 title: String(localized: "hub.plans.step"),
                 detail: st.entitled ? CloudPlanText.name(st.plan?.plan ?? "byok") : String(localized: "hub.plans.step-detail")) {
                planControls(st)
            }
            HubDivider()
            step(3, done: st.keyInCloud, active: st.signedIn,
                 title: String(localized: "hub.cloud.step-key"),
                 detail: st.keyInCloud ? String(localized: "hub.cloud.key-ok") : String(localized: "hub.cloud.step-key-detail")) {
                keyControls
            }
            HubDivider()
            step(4, done: !st.installations.isEmpty, active: st.signedIn,
                 title: String(localized: "hub.cloud.step-install"),
                 detail: st.installations.isEmpty ? String(localized: "hub.cloud.step-install-detail")
                                                  : String(format: String(localized: "hub.cloud.installed-on %@"), st.installations.joined(separator: ", "))) {
                HStack(spacing: 10) {
                    Button {
                        openInstall(st)
                    } label: {
                        Label(String(localized: "hub.cloud.install"), systemImage: "arrow.up.right.square")
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    Button(String(localized: "hub.cloud.installed-check")) { Task { await load() } }
                        .buttonStyle(HubButtonStyle())
                }
            }
        }
    }

    private func step<C: View>(_ n: Int, done: Bool, active: Bool, title: String, detail: String,
                               @ViewBuilder controls: () -> C) -> some View {
        HStack(alignment: .top, spacing: 14) {
            ZStack {
                Circle()
                    .fill(done ? green.opacity(0.18) : (active ? CloudBadge.tint.opacity(0.18) : Color.white.opacity(0.05)))
                    .frame(width: 28, height: 28)
                if done {
                    Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundColor(green)
                } else {
                    Text(verbatim: "\(n)").font(.system(size: 12, weight: .bold))
                        .foregroundColor(active ? CloudBadge.tint : HubTheme.muted)
                }
            }
            VStack(alignment: .leading, spacing: 5) {
                Text(title)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(active || done ? HubTheme.text : HubTheme.muted)
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if active && !done {
                    controls().padding(.top, 6)
                }
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var githubControls: some View {
        if let c = code, let userCode = c.userCode {
            VStack(alignment: .leading, spacing: 10) {
                Text(String(localized: "hub.cloud.code-detail"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                HStack(spacing: 14) {
                    Text(verbatim: userCode)
                        .font(.system(size: 22, weight: .bold, design: .monospaced))
                        .tracking(2)
                        .textSelection(.enabled)
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(userCode, forType: .string)
                        if let u = c.verificationUri.flatMap(URL.init(string:)) { NSWorkspace.shared.open(u) }
                    } label: {
                        Label(String(localized: "hub.cloud.copy-open"), systemImage: "doc.on.doc")
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                }
                HStack(spacing: 7) {
                    ProgressView().controlSize(.mini)
                    Text(String(localized: "hub.cloud.waiting-github"))
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                }
            }
        } else {
            Button {
                signIn()
            } label: {
                HStack(spacing: 6) {
                    if signingIn { ProgressView().controlSize(.mini) }
                    Text(String(localized: "hub.cloud.sign-in"))
                }
            }
            .buttonStyle(HubButtonStyle(primary: true))
            .disabled(signingIn)
        }
    }

    @ViewBuilder
    private var keyControls: some View {
        let appKey = KeychainStore.shared.get("anthropic-api-key").flatMap { $0.isEmpty ? nil : $0 }
        VStack(alignment: .leading, spacing: 10) {
            if let appKey {
                Button {
                    sendKey(appKey)
                } label: {
                    Label(String(localized: "hub.cloud.use-coucou-key"), systemImage: "key.fill")
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .disabled(sendingKey)
            }
            HStack(spacing: 10) {
                SecureField(String(localized: "hub.cloud.key-placeholder"), text: $keyField)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .padding(.horizontal, 12)
                    .frame(width: 300, height: 34)
                    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
                    .onSubmit { sendKey(keyField) }
                Button(String(localized: "hub.cloud.send-key")) { sendKey(keyField) }
                    .buttonStyle(HubButtonStyle())
                    .disabled(sendingKey || keyField.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if sendingKey { ProgressView().controlSize(.mini) }
            }
        }
    }

    private func signIn() {
        signingIn = true
        notice = nil
        Task {
            let start = try? await BrainRunner.shared.run(["cloud", "login-start"], as: BrainCloudDeviceCode.self)
            guard let start, let deviceCode = start.deviceCode, start.userCode != nil else {
                notice = String(format: String(localized: "hub.cloud.signin-failed %@"), start?.error ?? String(localized: "hub.cloud.error"))
                signingIn = false
                return
            }
            code = start
            let done = try? await BrainRunner.shared.run(["cloud", "login-finish", deviceCode,
                                                          "--interval", String(start.interval ?? 5),
                                                          "--expires-in", String(start.expiresIn ?? 900)],
                                                         as: BrainCloudReply.self)
            code = nil
            signingIn = false
            if done?.login == nil {
                notice = String(format: String(localized: "hub.cloud.signin-failed %@"), done?.error ?? String(localized: "hub.cloud.error"))
            }
            await load()
        }
    }

    /// The key goes to brain on stdin (never in the arguments), brain hands it to the Cloud, which
    /// checks it with Anthropic and keeps it sealed.
    private func sendKey(_ key: String) {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty, !sendingKey else { return }
        sendingKey = true
        notice = nil
        Task {
            let r = try? await BrainRunner.shared.run(["cloud", "key", "--stdin", "--json"], stdin: Data(k.utf8), as: BrainCloudReply.self)
            sendingKey = false
            if r?.ok == true {
                keyField = ""
                editingKey = false
            } else {
                notice = String(format: String(localized: "hub.cloud.key-failed %@"), r?.error ?? String(localized: "hub.cloud.error"))
            }
            await load()
        }
    }

    private func openInstall(_ st: BrainCloudStatus) {
        if let u = URL(string: st.installUrl ?? "https://github.com/apps/coucou-cloud/installations/new") {
            NSWorkspace.shared.open(u)
        }
    }

    // MARK: The offer (Stripe, in the browser)

    @ViewBuilder
    private func planControls(_ st: BrainCloudStatus) -> some View {
        if waitingStripe {
            HStack(spacing: 7) {
                ProgressView().controlSize(.mini)
                Text(String(localized: "hub.plans.waiting-stripe"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                Button(String(localized: "hub.plans.check")) { Task { await load() } }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(CloudBadge.tint)
            }
        } else {
            let byok = st.plans?.first { $0.id == "byok" }
            HStack(spacing: 10) {
                Button {
                    subscribe("byok")
                } label: {
                    HStack(spacing: 6) {
                        if subscribing { ProgressView().controlSize(.mini) }
                        Text(byok.map { String(format: String(localized: "hub.plans.subscribe-price %@"), CloudPlanText.money($0.monthly, $0.currency)) }
                             ?? String(localized: "hub.plans.subscribe"))
                    }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .disabled(subscribing)
            }
        }
    }

    private func planLine(_ p: BrainCloudPlanState) -> String {
        let name = CloudPlanText.name(p.plan)
        if p.status == "past_due" { return String(format: String(localized: "hub.plans.past-due %@"), name) }
        if let d = CloudPlanText.renews(p.renews_at), p.plan != "free" {
            return String(format: p.cancels ? String(localized: "hub.plans.ends %@ %@") : String(localized: "hub.plans.renews %@ %@"), name, d)
        }
        return name
    }

    /// Stripe Checkout in the browser; the page then waits for Stripe's word (the webhook), a few seconds.
    private func subscribe(_ plan: String) {
        subscribing = true
        notice = nil
        Task {
            struct Reply: Decodable { let url: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["cloud", "subscribe", "--plan", plan, "--json"], as: Reply.self)
            subscribing = false
            guard let u = r?.url.flatMap(URL.init(string:)) else {
                notice = r?.error ?? String(localized: "hub.cloud.error")
                return
            }
            NSWorkspace.shared.open(u)
            waitingStripe = true
            for _ in 0..<200 {
                try? await Task.sleep(for: .seconds(3))
                await load()
                if status?.entitled == true { break }
            }
            waitingStripe = false
            if status?.entitled == true { showPlans = false }
        }
    }

    private func manageBilling() {
        notice = nil
        Task {
            struct Reply: Decodable { let url: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["cloud", "billing", "--json"], as: Reply.self)
            if let u = r?.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(u) }
            else { notice = r?.error ?? String(localized: "hub.cloud.error") }
        }
    }

    // MARK: Where it stands

    @ViewBuilder
    private func accountCard(_ st: BrainCloudStatus) -> some View {
        HubCard(padding: 20) {
            HStack(spacing: 14) {
                HubLiveMochi(color: "#60A5FA", size: 40, state: st.reachable ? .idle : .sleeping)
                    .frame(width: 48, height: 44)
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: "@" + (st.login ?? "")).font(.system(size: 15, weight: .bold))
                    HStack(spacing: 6) {
                        Circle().fill(st.reachable ? green : red).frame(width: 7, height: 7)
                        Text(st.reachable ? String(localized: "hub.cloud.online")
                                          : String(format: String(localized: "hub.cloud.unreachable %@"), st.error ?? ""))
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.secondary)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                Button {
                    openInstall(st)
                } label: {
                    Label(String(localized: "hub.cloud.manage"), systemImage: "arrow.up.right.square")
                }
                .buttonStyle(HubButtonStyle())
            }
            if !st.installations.isEmpty {
                HStack(spacing: 8) {
                    Text(String(localized: "hub.cloud.installed-label"))
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.muted)
                    ForEach(st.installations, id: \.self) { MochiTag(text: $0, color: CloudBadge.tint) }
                }
            }
            HubDivider()
            if let plan = st.plan, plan.billing || plan.plan == "comp" {
                HStack(spacing: 8) {
                    Image(systemName: "creditcard")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(plan.entitled ? green : HubTheme.muted)
                    Text(verbatim: planLine(plan))
                        .font(.system(size: 12.5))
                        .foregroundColor(plan.status == "past_due" ? Color(hex: "#F5A524") : HubTheme.body)
                    Spacer()
                    Button(showPlans ? String(localized: "hub.plans.hide") : String(localized: "hub.plans.see")) { withAnimation { showPlans.toggle() } }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(HubTheme.secondary)
                    if plan.plan != "comp" && plan.plan != "free" {
                        Button(String(localized: "hub.plans.manage")) { manageBilling() }
                            .buttonStyle(.plain)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(CloudBadge.tint)
                    }
                }
            }
            HStack(spacing: 8) {
                Image(systemName: st.keyInCloud ? "key.fill" : "key")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(st.keyInCloud ? green : HubTheme.muted)
                Text(st.keyInCloud ? String(localized: "hub.cloud.key-ok") : String(localized: "hub.cloud.key-missing"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.body)
                Spacer()
                if st.keyInCloud {
                    Button(String(localized: "hub.cloud.replace-key")) { editingKey.toggle() }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(CloudBadge.tint)
                }
            }
            if editingKey { keyControls }
        }
    }

    @ViewBuilder
    private func metrics(_ st: BrainCloudStatus) -> some View {
        HStack(spacing: 12) {
            tile(String(st.month.runs), String(localized: "hub.cloud.month-runs"), HubTheme.text)
            tile(String(format: "$%.2f", st.month.costUsd), String(localized: "hub.cloud.month-cost"), CloudBadge.tint)
            tile(String(st.month.waiting), String(localized: "hub.cloud.month-waiting"),
                 st.month.waiting > 0 ? Color(hex: "#F5A524") : HubTheme.text)
        }
    }

    private func tile(_ value: String, _ label: String, _ color: Color) -> some View {
        HubCard(padding: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: value)
                    .font(.system(size: 24, weight: .bold, design: .rounded))
                    .foregroundColor(color)
                Text(label)
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
            }
        }
    }

    @ViewBuilder
    private func mochisSection(_ st: BrainCloudStatus) -> some View {
        // the repo Mochis, and those that need no repository (Prod Watch)
        let repoMochis = st.mochis.filter { $0.repo != nil || $0.ready || $0.cloud }
        VStack(alignment: .leading, spacing: 10) {
            HubLabel(String(localized: "hub.cloud.mochis-title"))
            Text(String(localized: "hub.cloud.mochis-detail"))
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if repoMochis.isEmpty {
                HubCard(padding: 18) {
                    Text(String(localized: "hub.cloud.no-repo-mochis"))
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.body)
                        .fixedSize(horizontal: false, vertical: true)
                    Button(String(localized: "hub.cloud.go-team")) { router.page = .mochisTeam }
                        .buttonStyle(HubButtonStyle())
                }
            } else {
                // small tiles: ten Mochis still fit on a screen; the long rows are for the runs
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 168, maximum: 240), spacing: 12)], alignment: .leading, spacing: 12) {
                    ForEach(repoMochis) { m in
                        mochiTile(m, canMove: !st.installations.isEmpty && st.keyInCloud && st.entitled)
                    }
                }
            }
        }
    }

    private func mochiTile(_ m: BrainCloudStatus.Mochi, canMove: Bool) -> some View {
        let tint = Color(hex: m.color)
        let available = m.ready || m.cloud
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                HubLiveMochi(color: m.color, size: 34, state: m.cloud ? .working : .idle,
                             outfit: Outfit(rawValue: m.outfit) ?? .none, wearsOutfit: true)
                    .frame(width: 44, height: 40)
                    .opacity(available ? 1 : 0.45)
                Spacer(minLength: 4)
                if !available {
                    MochiTag(text: String(localized: "hub.cloud.soon"), color: HubTheme.muted)
                        .help(m.reason ?? String(localized: "hub.cloud.soon-detail"))
                } else if moving.contains(m.id) {
                    ProgressView().controlSize(.mini)
                } else {
                    Toggle("", isOn: Binding(get: { m.cloud }, set: { move(m, toCloud: $0) }))
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .labelsHidden()
                        .disabled(!canMove && !m.cloud)
                        .help(canMove || m.cloud ? String(localized: "hub.cloud.in-cloud") : String(localized: "hub.cloud.finish-setup"))
                }
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: m.name)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(available ? HubTheme.text : HubTheme.muted)
                    .lineLimit(1)
                Text(verbatim: m.repo ?? "")
                    .font(.system(size: 11.5))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
            }
            HStack(spacing: 6) {
                if m.cloud {
                    CloudBadge()
                } else {
                    Text(String(localized: "hub.cloud.on-mac"))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(HubTheme.muted)
                }
                if m.level == "autonome" {
                    MochiTag(text: String(localized: "hub.mochis.level-auto"), color: Color(hex: "#C084FC"))
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(m.cloud ? tint.opacity(0.10) : Color.white.opacity(0.03))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(m.cloud ? tint.opacity(0.45) : Color.white.opacity(0.08), lineWidth: 1)
        )
    }

    private func move(_ m: BrainCloudStatus.Mochi, toCloud: Bool) {
        moving.insert(m.id)
        notice = nil
        Task {
            let r = try? await BrainRunner.shared.run(["cloud", toCloud ? "add" : "remove", m.id, "--json"], as: BrainCloudReply.self)
            if r?.ok != true { notice = r?.error ?? String(localized: "hub.cloud.error") }
            moving.remove(m.id)
            await load()
        }
    }

    @ViewBuilder
    private func recentSection(_ st: BrainCloudStatus) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HubLabel(String(localized: "hub.cloud.recent-title"))
            if st.recent.isEmpty {
                HubCard(padding: 18) {
                    Text(String(localized: "hub.cloud.recent-empty"))
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                HubCard(padding: 6) {
                    VStack(spacing: 0) {
                        ForEach(Array(st.recent.enumerated()), id: \.element.id) { i, r in
                            if i > 0 { HubDivider() }
                            runRow(r)
                        }
                    }
                }
            }
        }
    }

    private func runRow(_ r: BrainCloudStatus.Run) -> some View {
        HStack(spacing: 12) {
            HubLiveMochi(color: r.color, size: 24, state: .idle, outfit: Outfit(rawValue: r.outfit) ?? .none, wearsOutfit: true)
                .frame(width: 34, height: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: (r.number.map { "#\($0) " } ?? "") + r.title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .lineLimit(1)
                Text(verbatim: [r.name, HubMochisTeamPage.when(r.t), r.costUsd.map { String(format: "$%.2f", $0) }]
                        .compactMap { $0 }.joined(separator: " · "))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            stateTag(r)
            if r.state == "applied", let u = r.url.flatMap(URL.init(string:)) {
                Button(String(localized: "hub.mochis.auto-open")) { NSWorkspace.shared.open(u) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(CloudBadge.tint)
            }
            if let file = r.file {
                Button(String(localized: "mochi.card.read")) { MochiResultsFocus.show(file) }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(HubTheme.text)
            }
            if r.state == "waiting" {
                if posting.contains(r.id) {
                    ProgressView().controlSize(.mini)
                } else {
                    Button(String(localized: "mochi.proposal.post-review")) { post(r) }
                        .buttonStyle(MochiSmallButtonStyle(tint: Color(hex: r.color)))
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func stateTag(_ r: BrainCloudStatus.Run) -> some View {
        if r.status == "error" || r.state == "failed" {
            MochiTag(text: String(localized: "hub.cloud.state-error"), color: red)
        } else {
            switch r.state ?? "" {
            case "applied" where r.auto == true:
                MochiTag(text: String(localized: "hub.cloud.state-auto"), color: Color(hex: "#C084FC"))
            case "waiting":   MochiTag(text: String(localized: "hub.cloud.state-waiting"), color: Color(hex: "#F5A524"))
            case "applied":   MochiTag(text: String(localized: "hub.cloud.state-applied"), color: green)
            case "discarded": MochiTag(text: String(localized: "hub.cloud.state-discarded"), color: HubTheme.muted)
            default:          EmptyView()
            }
        }
    }

    /// The click: the Cloud posts the review on GitHub, as Coucou Cloud.
    private func post(_ r: BrainCloudStatus.Run) {
        posting.insert(r.id)
        notice = nil
        Task {
            struct Reply: Decodable { let state: String; let url: String?; let error: String? }
            let reply = try? await BrainRunner.shared.run(["mochi", "apply", r.mochi, r.t, "--json"], as: Reply.self)
            if reply?.state == "applied", let url = reply?.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(url) }
            if reply == nil || reply?.state == "failed" {
                notice = String(format: String(localized: "mochi.proposal.failed %@"), reply?.error ?? String(localized: "hub.cloud.error"))
            }
            posting.remove(r.id)
            await load()
        }
    }
}
#endif
