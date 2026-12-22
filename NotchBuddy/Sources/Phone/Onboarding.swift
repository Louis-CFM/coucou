import ActivityKit
import SwiftUI
import UIKit
import UserNotifications

// MARK: - First launch: a real setup, one page at a time
//
// Botan only shows something once Coucou runs on the Mac, its iPhone switch is on and both
// devices share an Apple Account; most people skip a page of text. So the first launch walks
// through it a page at a time, with the Mac's own settings drawn as they look on the Mac, the
// iPhone's prompts (notifications) asked right where they are explained, a live check that the
// Mac is reachable, Botan's link for those who have one, and the demo at the end for those who
// want to see it work before setting anything up. Also opened from Settings → "How to connect
// your Mac".

struct OnboardingView: View {
    let link: PhoneLink
    @Environment(\.dismiss) private var dismiss
    @State private var page: Page = .welcome
    /// Which way the pages slide (forward: from the right).
    @State private var forward = true

    enum Page: Int, CaseIterable {
        case welcome, mac, settings, icloud, alerts, botan, ready
    }

    init(link: PhoneLink = .shared) {
        self.link = link
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            ZStack {
                content(page)
                    .id(page)
                    .transition(.asymmetric(
                        insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity),
                        removal: .move(edge: forward ? .leading : .trailing).combined(with: .opacity)))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color.black.ignoresSafeArea())
        .preferredColorScheme(.dark)
        // A swipe goes back or forward, like a page view (beside the scroll, never instead of it).
        .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { value in
            guard abs(value.translation.width) > abs(value.translation.height) * 1.5 else { return }
            if value.translation.width < -60 { next() } else if value.translation.width > 60 { back() }
        })
    }

    // MARK: Navigation

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                back()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.body.weight(.semibold))
                    .frame(width: 36, height: 36)
            }
            .opacity(page == .welcome ? 0 : 1)
            .disabled(page == .welcome)
            .accessibilityLabel("Back")

            // How far along: one short bar per page, Botan orange up to here.
            HStack(spacing: 5) {
                ForEach(Page.allCases, id: \.self) { p in
                    Capsule()
                        .fill(p.rawValue <= page.rawValue ? Color.botan : Color.white.opacity(0.15))
                        .frame(height: 4)
                }
            }
            .animation(.easeInOut(duration: 0.3), value: page)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Step \(page.rawValue + 1) of \(Page.allCases.count)")

            Button("Skip") { go(.ready) }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.secondary)
                .opacity(page == .ready ? 0 : 1)
                .disabled(page == .ready)
        }
        .tint(.white)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    private func next() {
        guard let to = Page(rawValue: page.rawValue + 1) else { return }
        go(to)
    }

    private func back() {
        guard let to = Page(rawValue: page.rawValue - 1) else { return }
        go(to)
    }

    private func go(_ to: Page) {
        guard to != page else { return }
        forward = to.rawValue > page.rawValue
        withAnimation(.spring(duration: 0.45, bounce: 0.15)) { page = to }
        Haptics.impact()
    }

    @ViewBuilder
    private func content(_ page: Page) -> some View {
        switch page {
        case .welcome: WelcomePage(next: next)
        case .mac: MacPage(next: next)
        case .settings: MacSettingsPage(next: next)
        case .icloud: ICloudPage(link: link, next: next)
        case .alerts: AlertsPage(link: link, next: next)
        case .botan: BotanPage(next: next)
        case .ready: ReadyPage(link: link, finish: { dismiss() })
        }
    }
}

// MARK: - The frame every page shares

/// A picture on top, a title and a few lines, and the page's buttons at the bottom.
private struct OnboardingPage<Art: View, Extra: View, Actions: View>: View {
    let title: String
    let text: String
    @ViewBuilder var art: () -> Art
    @ViewBuilder var extra: () -> Extra
    @ViewBuilder var actions: () -> Actions
    @State private var shown = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    art()
                        .frame(maxWidth: .infinity)
                        .padding(.top, 12)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(title)
                            .font(.largeTitle.weight(.bold))
                            .fixedSize(horizontal: false, vertical: true)
                        Text(text)
                            .font(.body)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .opacity(shown ? 1 : 0)
                    .offset(y: shown ? 0 : 12)
                    extra()
                        .opacity(shown ? 1 : 0)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(spacing: 6) { actions() }
                .padding(.horizontal, 24)
                .padding(.top, 10)
                .padding(.bottom, 8)
                .background(Color.black)
        }
        .onAppear { withAnimation(.easeOut(duration: 0.4).delay(0.1)) { shown = true } }
    }
}

/// Botan orange, full width: the page's main button.
private struct PrimaryButton: View {
    let title: String
    var systemImage: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage { Image(systemName: systemImage) }
                Text(title)
            }
            .font(.headline)
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(Color.botan, in: Capsule())
        }
        .buttonStyle(PressableButtonStyle())
    }
}

/// The quiet way on (Skip, Not now): text only.
private struct SecondaryButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(title, action: action)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.vertical, 10)
    }
}

/// A line with a check, a dot or a warning: where things stand on this iPhone.
private struct StatusLine: View {
    enum Tone { case ok, waiting, problem }
    let tone: Tone
    let text: String

    var body: some View {
        HStack(spacing: 10) {
            switch tone {
            case .ok:
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
            case .waiting:
                ProgressView().controlSize(.small)
            case .problem:
                Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange)
            }
            Text(text)
                .font(.callout.weight(.semibold))
                .foregroundStyle(tone == .ok ? Color.green : tone == .problem ? Color.orange : Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
        .animation(.easeInOut(duration: 0.25), value: text)
    }
}

// MARK: - 1. Welcome

private struct WelcomePage: View {
    let next: () -> Void

    var body: some View {
        OnboardingPage(
            title: "Your agents, in your pocket",
            text: "Botan shows what Claude Code, Codex, Cursor and your services are doing on your Mac, and lets you answer them from here."
        ) {
            ZStack {
                Circle().fill(Color.botan).blur(radius: 50).opacity(0.35).frame(width: 170, height: 170)
                MochiLive(state: .idle).frame(width: 120, height: 120)
            }
            .frame(height: 200)
        } extra: {
            VStack(alignment: .leading, spacing: 16) {
                feature("checkmark.shield", "Allow or deny a command", "From the Lock Screen, a notification or the app, with Face ID.")
                feature("bubble.left.and.text.bubble.right", "Answer Claude's questions", "Pick an answer without going back to your Mac.")
                feature("sparkles", "Mochi in your Dynamic Island", "While your agents work, and when they're done.")
            }
            .padding(.top, 4)
        } actions: {
            PrimaryButton(title: "Set up Botan", action: next)
            Text("About two minutes, once.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .padding(.vertical, 6)
        }
    }

    private func feature(_ icon: String, _ title: String, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: icon)
                .font(.title3)
                .foregroundStyle(Color.botan)
                .frame(width: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(text).font(.callout).foregroundStyle(.secondary)
            }
        }
    }
}

// MARK: - 2. Coucou on the Mac

private struct MacPage: View {
    let next: () -> Void

    var body: some View {
        OnboardingPage(
            title: "Coucou on your Mac",
            text: "Botan talks to Coucou, the little Mochi in your Mac's notch. Install it from the Mac App Store or the Coucou website, open it, and let it set up Claude Code's hooks when it asks."
        ) {
            MacNotchArt()
        } extra: {
            Text("Coucou asks before it touches Claude Code's settings, and keeps a copy of them.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        } actions: {
            PrimaryButton(title: "Coucou is on my Mac", action: next)
        }
    }
}

/// The top of a MacBook screen: the notch, Mochi in it, and the OK card that drops from it.
private struct MacNotchArt: View {
    @State private var open = false

    var body: some View {
        ZStack(alignment: .top) {
            // The screen, its menu bar and a dim wallpaper.
            RoundedRectangle(cornerRadius: 18)
                .fill(LinearGradient(colors: [Color(white: 0.16), Color(white: 0.07)], startPoint: .top, endPoint: .bottom))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
            HStack {
                Image(systemName: "apple.logo").font(.caption2)
                Text("Coucou").font(.caption2.weight(.semibold))
                Spacer()
                Image(systemName: "wifi").font(.caption2)
                Image(systemName: "battery.75percent").font(.caption2)
            }
            .foregroundStyle(.white.opacity(0.6))
            .padding(.horizontal, 14)
            .padding(.top, 7)
            // The notch grows into Coucou's island.
            VStack(spacing: 8) {
                HStack(spacing: 10) {
                    MochiLive(state: open ? .approval : .idle).frame(width: 30, height: 30)
                    if open {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Claude Code asks to run").font(.system(size: 10, weight: .semibold)).foregroundStyle(.orange)
                            Text("npm run build").font(.system(size: 10, design: .monospaced)).foregroundStyle(.white.opacity(0.85))
                        }
                        .transition(.opacity)
                        Spacer(minLength: 0)
                    }
                }
                if open {
                    HStack(spacing: 6) {
                        Text("Deny").frame(maxWidth: .infinity).padding(.vertical, 5)
                            .background(Color.white.opacity(0.14), in: Capsule())
                        Text("Allow").foregroundStyle(.black).frame(maxWidth: .infinity).padding(.vertical, 5)
                            .background(Color.white, in: Capsule())
                    }
                    .font(.system(size: 10, weight: .semibold))
                    .transition(.opacity)
                }
            }
            .padding(.horizontal, open ? 12 : 8)
            .padding(.vertical, open ? 10 : 2)
            .frame(width: open ? 230 : 90)
            .background(Color.black, in: UnevenRoundedRectangle(bottomLeadingRadius: open ? 18 : 9, bottomTrailingRadius: open ? 18 : 9))
        }
        .frame(height: 190)
        .padding(.horizontal, 6)
        .task {
            // Closed, then the request comes: the island opens, a little later it folds back, again.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(0.9))
                withAnimation(.spring(duration: 0.55, bounce: 0.25)) { open = true }
                try? await Task.sleep(for: .seconds(2.6))
                withAnimation(.spring(duration: 0.45, bounce: 0.1)) { open = false }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Coucou in the Mac's notch, showing a command waiting for your OK")
    }
}

// MARK: - 3. The iPhone switches, as they look on the Mac

private struct MacSettingsPage: View {
    let next: () -> Void

    var body: some View {
        OnboardingPage(
            title: "Turn on the iPhone switches",
            text: "On your Mac, open Coucou's Settings, then General. In the iPhone box, turn on the first switch: that's the one Botan needs."
        ) {
            MacSettingsArt()
        } extra: {
            VStack(alignment: .leading, spacing: 10) {
                hint("1", "Your sessions on this iPhone. Needed.")
                hint("2", "Mochi moves to your Dynamic Island when the Mac locks.")
                hint("3", "Send Claude Code a task from Botan. GitHub build of Coucou only.")
            }
        } actions: {
            PrimaryButton(title: "The switch is on", action: next)
        }
    }

    private func hint(_ n: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(n)
                .font(.caption.weight(.bold))
                .foregroundStyle(.black)
                .frame(width: 20, height: 20)
                .background(Color.white.opacity(0.85), in: Circle())
            Text(text).font(.callout).foregroundStyle(.secondary)
        }
    }
}

/// Coucou's Settings window on the Mac, General, the "iPhone" box: the switches turn on one by one.
private struct MacSettingsArt: View {
    @State private var on = 0

    private let rows = [
        "Show my agent sessions on my iPhone",
        "Move Mochi to my iPhone's Dynamic Island when my Mac is locked",
        "Let my iPhone send instructions to Claude Code",
    ]

    var body: some View {
        VStack(spacing: 0) {
            // The title bar, with its three lights.
            HStack(spacing: 6) {
                Circle().fill(Color(red: 1, green: 0.37, blue: 0.34)).frame(width: 9, height: 9)
                Circle().fill(Color(red: 1, green: 0.74, blue: 0.18)).frame(width: 9, height: 9)
                Circle().fill(Color(red: 0.16, green: 0.79, blue: 0.25)).frame(width: 9, height: 9)
                Spacer()
                Text("Settings").font(.system(size: 11, weight: .semibold)).foregroundStyle(.white.opacity(0.7))
                Spacer()
                Color.clear.frame(width: 39, height: 9)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            HStack(alignment: .top, spacing: 0) {
                // The sidebar, General selected.
                VStack(alignment: .leading, spacing: 4) {
                    // As on the Mac: each section with its colored tile.
                    sidebar("gearshape.fill", "General", Color(red: 0.56, green: 0.58, blue: 0.61), selected: true)
                    sidebar("square.grid.2x2.fill", "Active pills", Color(red: 0.96, green: 0.65, blue: 0.14), selected: false)
                    sidebar("terminal.fill", "Agents", Color(red: 0.23, green: 0.62, blue: 1), selected: false)
                }
                .padding(8)
                .frame(width: 104, alignment: .topLeading)
                .frame(maxHeight: .infinity, alignment: .top)
                .background(Color.white.opacity(0.04))
                // The "iPhone" box.
                VStack(alignment: .leading, spacing: 8) {
                    Text("iPhone").font(.system(size: 11, weight: .semibold)).foregroundStyle(.white.opacity(0.85))
                    VStack(alignment: .leading, spacing: 9) {
                        ForEach(rows.indices, id: \.self) { i in
                            HStack(alignment: .top, spacing: 8) {
                                MacSwitch(on: on > i)
                                Text(rows[i])
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(.white.opacity(i == 0 ? 0.95 : 0.7))
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .overlay(alignment: .leading) {
                                if i == 0 {
                                    RoundedRectangle(cornerRadius: 7)
                                        .strokeBorder(Color.botan, lineWidth: 1.5)
                                        .padding(-5)
                                        .opacity(on > 0 ? 1 : 0)
                                }
                            }
                        }
                    }
                    .padding(10)
                    .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
                }
                .padding(10)
            }
        }
        .background(Color(white: 0.13), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
        .shadow(color: .black.opacity(0.5), radius: 20, y: 10)
        .task {
            while !Task.isCancelled {
                for i in 1...rows.count {
                    try? await Task.sleep(for: .seconds(i == 1 ? 0.7 : 0.55))
                    withAnimation(.spring(duration: 0.35, bounce: 0.2)) { on = i }
                }
                try? await Task.sleep(for: .seconds(2.8))
                withAnimation(.easeInOut(duration: 0.3)) { on = 0 }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Coucou Settings on the Mac, General, iPhone: Show my agent sessions on my iPhone, turned on")
    }

    private func sidebar(_ icon: String, _ title: String, _ color: Color, selected: Bool) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 7, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 13, height: 13)
                .background(color, in: RoundedRectangle(cornerRadius: 3.5))
            Text(title).font(.system(size: 10, weight: selected ? .semibold : .regular)).lineLimit(1)
        }
        .foregroundStyle(.white.opacity(selected ? 1 : 0.55))
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(selected ? Color.white.opacity(0.12) : .clear, in: RoundedRectangle(cornerRadius: 5))
    }
}

/// A macOS switch, small.
private struct MacSwitch: View {
    let on: Bool

    var body: some View {
        Capsule()
            .fill(on ? Color(red: 0.04, green: 0.52, blue: 1) : Color.white.opacity(0.2))
            .frame(width: 24, height: 14)
            .overlay(alignment: on ? .trailing : .leading) {
                Circle().fill(.white).frame(width: 12, height: 12).padding(1)
                    .shadow(color: .black.opacity(0.3), radius: 1, y: 0.5)
            }
            .padding(.top, 1)
    }
}

// MARK: - 4. iCloud, checked live

private struct ICloudPage: View {
    let link: PhoneLink
    let next: () -> Void

    var body: some View {
        OnboardingPage(
            title: "Same Apple Account",
            text: "Your sessions go from the Mac to this iPhone through your own iCloud, encrypted. Both need to be signed in with the same Apple Account."
        ) {
            ZStack {
                Image(systemName: "icloud.fill")
                    .font(.system(size: 92))
                    .foregroundStyle(LinearGradient(colors: [.white, Color(white: 0.75)], startPoint: .top, endPoint: .bottom))
                Image(systemName: "lock.fill")
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundStyle(Color.botan)
                    .offset(y: 8)
            }
            .frame(height: 170)
        } extra: {
            VStack(alignment: .leading, spacing: 10) {
                StatusLine(tone: tone, text: statusText)
                if case .noAccount = link.status {
                    Text("On this iPhone: Settings → sign in at the top, with the Apple Account your Mac uses.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        } actions: {
            PrimaryButton(title: link.status == .ready ? "Continue" : "Continue anyway", action: next)
        }
        // Checks now, then every few seconds while this page shows: the Mac may be switching on.
        .task {
            while !Task.isCancelled {
                await link.refresh()
                try? await Task.sleep(for: .seconds(4))
            }
        }
    }

    private var tone: StatusLine.Tone {
        switch link.status {
        case .ready: .ok
        case .starting: .waiting
        default: .problem
        }
    }

    private var statusText: String {
        switch link.status {
        case .ready:
            let count = link.macSessions.count
            return count == 0 ? "Linked to your Mac" : "Linked: \(count) session\(count == 1 ? "" : "s") from your Mac"
        case .starting: return "Checking iCloud…"
        case .zoneMissing: return "iCloud is fine. Waiting for your Mac: turn on its iPhone switch."
        case .noAccount: return "This iPhone isn't signed in to iCloud"
        case .failed(let why): return "Can't reach iCloud (\(why))"
        }
    }
}

// MARK: - 5. Notifications and Live Activities, asked here

private struct AlertsPage: View {
    let link: PhoneLink
    let next: () -> Void
    @State private var notifications: UNAuthorizationStatus = .notDetermined
    @State private var liveActivities = ActivityAuthorizationInfo().areActivitiesEnabled

    var body: some View {
        OnboardingPage(
            title: "Know when they need you",
            text: "A notification when an agent waits for your OK, asks a question, finishes or fails. Allow and Deny right from it, without opening Botan."
        ) {
            NotificationArt()
        } extra: {
            VStack(alignment: .leading, spacing: 10) {
                StatusLine(tone: notificationTone, text: notificationText)
                StatusLine(tone: liveActivities ? .ok : .problem,
                           text: liveActivities ? "Live Activities are on: Mochi can sit in your Dynamic Island"
                                                : "Live Activities are off for Botan (iPhone Settings → Botan)")
            }
        } actions: {
            switch notifications {
            case .notDetermined:
                PrimaryButton(title: "Turn on notifications", systemImage: "bell.badge", action: ask)
                SecondaryButton(title: "Not now", action: next)
            case .denied:
                PrimaryButton(title: "Open iPhone Settings", systemImage: "gear", action: openSettings)
                SecondaryButton(title: "Continue without", action: next)
            default:
                if liveActivities {
                    PrimaryButton(title: "Continue", action: next)
                } else {
                    PrimaryButton(title: "Open iPhone Settings", systemImage: "gear", action: openSettings)
                    SecondaryButton(title: "Continue", action: next)
                }
            }
        }
        .task { await refresh() }
        // Back from Settings: read the switches again.
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { await refresh() }
        }
    }

    private var notificationTone: StatusLine.Tone {
        switch notifications {
        case .authorized, .provisional, .ephemeral: .ok
        case .notDetermined: .waiting
        default: .problem
        }
    }

    private var notificationText: String {
        switch notifications {
        case .authorized, .provisional, .ephemeral: "Notifications are on"
        case .notDetermined: "Notifications aren't set yet"
        default: "Notifications are off for Botan"
        }
    }

    private func ask() {
        Task {
            let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            link.notificationsAllowed = granted
            if granted { UIApplication.shared.registerForRemoteNotifications() }
            await refresh()
            Haptics.impact()
        }
    }

    private func refresh() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        notifications = settings.authorizationStatus
        liveActivities = ActivityAuthorizationInfo().areActivitiesEnabled
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }
}

/// A Lock Screen notification, as Botan sends it: Mochi, the command, Allow and Deny.
private struct NotificationArt: View {
    @State private var shown = false

    var body: some View {
        VStack(spacing: 8) {
            Text("9:41")
                .font(.system(size: 44, weight: .semibold, design: .rounded))
                .foregroundStyle(.white.opacity(0.9))
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top, spacing: 10) {
                    MochiLive(state: .approval)
                        .frame(width: 30, height: 30)
                        .background(Color.black, in: RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text("Claude Code · korus").font(.footnote.weight(.semibold))
                            Spacer()
                            Text("now").font(.caption2).foregroundStyle(.secondary)
                        }
                        Text("Waiting for your OK: npm run build")
                            .font(.footnote)
                            .foregroundStyle(.white.opacity(0.85))
                    }
                }
                HStack(spacing: 8) {
                    Text("Deny").frame(maxWidth: .infinity).padding(.vertical, 7)
                        .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
                    Text("Allow").frame(maxWidth: .infinity).padding(.vertical, 7)
                        .background(Color.white.opacity(0.22), in: RoundedRectangle(cornerRadius: 9))
                }
                .font(.footnote.weight(.semibold))
            }
            .padding(12)
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 20))
            .offset(y: shown ? 0 : -30)
            .opacity(shown ? 1 : 0)
        }
        .frame(maxWidth: 320)
        .padding(.vertical, 8)
        .onAppear { withAnimation(.spring(duration: 0.6, bounce: 0.3).delay(0.35)) { shown = true } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("A notification: Claude Code waits for your OK, with Allow and Deny")
    }
}

// MARK: - 6. Botan, for those who have one

private struct BotanPage: View {
    let next: () -> Void
    @AppStorage(BotanBridge.enabledKey) private var botanOn = false
    private var bridge: BotanBridge { BotanBridge.shared }

    var body: some View {
        OnboardingPage(
            title: "Botan, if you have one",
            text: "The little screen with one button on the back of your iPhone: your agents at a glance, and a press to allow, iPhone locked."
        ) {
            BotanSign()
                .foregroundStyle(Color.botan)
                .padding(28)
                .frame(width: 140, height: 140)
                .background(Color(white: 0.08), in: RoundedRectangle(cornerRadius: 34))
                .overlay(RoundedRectangle(cornerRadius: 34).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                .frame(height: 170)
        } extra: {
            VStack(alignment: .leading, spacing: 12) {
                step(1, "Turn Botan on and keep it near your iPhone.")
                step(2, "Tap Find my Botan, then pick it in the list iOS shows.")
                step(3, "Botan shows a code on its screen: type it when your iPhone asks.")
                if botanOn {
                    StatusLine(tone: statusTone, text: statusText)
                }
            }
        } actions: {
            if isLinked {
                PrimaryButton(title: "Continue", action: next)
            } else {
                PrimaryButton(title: botanOn ? "Find my Botan again" : "Find my Botan",
                              systemImage: "dot.radiowaves.left.and.right") {
                    if botanOn { bridge.findBotan() } else { bridge.setEnabled(true) }
                }
                SecondaryButton(title: botanOn ? "Continue" : "I don't have a Botan", action: next)
            }
        }
    }

    private func step(_ n: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(n)")
                .font(.caption.weight(.bold))
                .foregroundStyle(.black)
                .frame(width: 20, height: 20)
                .background(Color.botan, in: Circle())
            Text(text).font(.callout).foregroundStyle(.secondary)
        }
    }

    private var isLinked: Bool {
        if case .linked = bridge.status { return true }
        return false
    }

    private var statusTone: StatusLine.Tone {
        switch bridge.status {
        case .linked: .ok
        case .bluetoothOff, .unauthorized: .problem
        default: .waiting
        }
    }

    private var statusText: String {
        if let problem = bridge.problem { return problem }
        switch bridge.status {
        case .linked(let name): return "Linked to \(name)"
        case .bluetoothOff: return "Bluetooth is off"
        case .unauthorized: return "Botan isn't allowed to use Bluetooth (iPhone Settings → Botan)"
        case .pairing: return "Type the code Botan shows"
        case .connecting: return "Connecting…"
        case .searching: return "Looking for your Botan…"
        case .setup, .off: return "Pick your Botan in the list"
        }
    }
}

// MARK: - 7. Ready, and the demo

private struct ReadyPage: View {
    let link: PhoneLink
    let finish: () -> Void
    @State private var demoShown = false

    var body: some View {
        OnboardingPage(
            title: "You're set",
            text: link.status == .ready && !link.macSessions.isEmpty
                ? "Your Mac's sessions are here. Start an agent on your Mac and watch Mochi."
                : "Start Claude Code, Codex or Cursor on your Mac: they show up here."
        ) {
            ZStack {
                Circle().fill(Color.green).blur(radius: 50).opacity(0.25).frame(width: 170, height: 170)
                MochiLive(state: .finished).frame(width: 120, height: 120)
            }
            .frame(height: 200)
        } extra: {
            // Not at the Mac, or not sure yet: see it work first, with sample agents.
            VStack(alignment: .leading, spacing: 8) {
                Label("See it work first", systemImage: "sparkles")
                    .font(.headline)
                    .foregroundStyle(Color.botan)
                Text("The demo shows sample agents, services and a command waiting for your OK. Nothing is sent or saved, and you can leave it from the bar at the top.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.botan.opacity(0.10), in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Color.botan.opacity(0.35), lineWidth: 1))
            .opacity(demoShown ? 1 : 0)
            .offset(y: demoShown ? 0 : 20)
        } actions: {
            PrimaryButton(title: "Try the demo", systemImage: "play.fill") {
                Demo.start(link)
                finish()
            }
            .opacity(demoShown ? 1 : 0)
            .offset(y: demoShown ? 0 : 16)
            SecondaryButton(title: "Open Botan", action: finish)
        }
        .onAppear { withAnimation(.spring(duration: 0.6, bounce: 0.25).delay(0.45)) { demoShown = true } }
    }
}
