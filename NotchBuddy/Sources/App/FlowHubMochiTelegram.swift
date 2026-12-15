#if !APPSTORE
import AppKit
import SwiftUI

/// Mochis → Telegram: set up the bot, pair your chat, pick what lands there and which Mochis
/// report. The work itself is TelegramLink's.
struct HubMochisTelegramPage: View {
    @State private var link = TelegramLink.shared
    @ObservedObject private var whatsApp = WhatsAppController.shared
    @State private var token = ""
    @State private var testing = false

    private static let blue = Color(hex: "#2AABEE")
    /// A brand name, the same in every language
    private static let whatsapp = "WhatsApp"

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.page.mochis-telegram"), subtitle: String(localized: "hub.telegram.subtitle")) {
            VStack(alignment: .leading, spacing: 18) {
                botCard
                if link.hasToken, link.botName != nil {
                    phoneCard
                }
                whatsappCard
                if (link.hasToken && link.paired) || link.waPaired {
                    sendsCard
                    whoCard
                }
                sayCard
            }
        }
        .task { await link.refreshMochis() }
    }

    // MARK: The bot

    private var botCard: some View {
        HubCard {
            HubLabel(String(localized: "hub.telegram.bot-title"))
            if link.hasToken, let bot = link.botName {
                HStack(spacing: 12) {
                    icon("paperplane.fill")
                    Text(String(format: String(localized: "hub.telegram.connected %@"), bot))
                        .font(.system(size: 13.5, weight: .semibold))
                    Spacer()
                    Button(String(localized: "hub.telegram.disconnect")) {
                        withAnimation(.easeOut(duration: 0.2)) { link.disconnect() }
                    }
                    .buttonStyle(HubButtonStyle())
                }
                if let problem = link.tokenProblem {
                    warning(problem)
                }
            } else {
                Text(String(localized: "hub.telegram.bot-steps"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 10) {
                    SecureField(String(localized: "hub.telegram.token-placeholder"), text: $token)
                        .textFieldStyle(.plain)
                        .font(.system(size: 13, design: .monospaced))
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
                        .onSubmit(connect)
                    Button(action: connect) {
                        HStack(spacing: 6) {
                            if link.connecting { ProgressView().controlSize(.small) }
                            Text(String(localized: "hub.telegram.connect"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .disabled(token.trimmingCharacters(in: .whitespaces).isEmpty || link.connecting)
                }
                HStack(spacing: 10) {
                    Button {
                        if let url = URL(string: "https://t.me/BotFather") { NSWorkspace.shared.open(url) }
                    } label: {
                        Label(String(localized: "hub.telegram.open-botfather"), systemImage: "arrow.up.right")
                    }
                    .buttonStyle(MochiSmallButtonStyle(tint: Self.blue))
                    if let problem = link.tokenProblem {
                        warning(problem)
                    }
                }
            }
        }
    }

    private func connect() {
        let given = token
        Task {
            await link.connect(given)
            if link.hasToken, !link.tokenRefused { token = "" }
        }
    }

    // MARK: The chat

    private var phoneCard: some View {
        HubCard {
            HubLabel(String(localized: "hub.telegram.pair-title"))
            if link.paired {
                HStack(spacing: 12) {
                    icon("checkmark")
                    Text(String(format: String(localized: "hub.telegram.paired %@"), link.ownerName?.isEmpty == false ? link.ownerName! : "Telegram"))
                        .font(.system(size: 13.5, weight: .semibold))
                    Spacer()
                    Button {
                        testing = true
                        Task { await link.sendTest(); testing = false }
                    } label: {
                        HStack(spacing: 6) {
                            if testing { ProgressView().controlSize(.small) }
                            Text(String(localized: "hub.telegram.send-test"))
                        }
                    }
                    .buttonStyle(HubButtonStyle())
                    .disabled(testing)
                    Button(String(localized: "hub.telegram.unpair")) {
                        withAnimation(.easeOut(duration: 0.2)) { link.unpair() }
                    }
                    .buttonStyle(HubButtonStyle())
                }
            } else {
                Text(String(format: String(localized: "hub.telegram.pair-steps %@ %@"), link.botName ?? "", link.pairCode))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 12) {
                    Text(verbatim: "/start \(link.pairCode)")
                        .font(.system(size: 15, weight: .semibold, design: .monospaced))
                        .textSelection(.enabled)
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                    Button {
                        if let url = link.pairLink { NSWorkspace.shared.open(url) }
                    } label: {
                        Label(String(localized: "hub.telegram.open"), systemImage: "paperplane.fill")
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    Spacer()
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(String(localized: "hub.telegram.waiting"))
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.muted)
                    }
                }
            }
        }
    }

    // MARK: WhatsApp

    private var whatsappCard: some View {
        HubCard {
            HubLabel(Self.whatsapp)
            if link.waPaired {
                HStack(spacing: 12) {
                    Image(systemName: "message.fill")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(Color(hex: "#25D366")))
                    Text(String(localized: "hub.telegram.wa-paired"))
                        .font(.system(size: 13.5, weight: .semibold))
                    Spacer()
                    Button(String(localized: "hub.telegram.send-test")) { Task { await link.sendWhatsAppTest() } }
                        .buttonStyle(HubButtonStyle())
                    Button(String(localized: "hub.telegram.unpair")) {
                        withAnimation(.easeOut(duration: 0.2)) { link.unpairWhatsApp() }
                    }
                    .buttonStyle(HubButtonStyle())
                }
            } else if !WhatsAppSettings.enabled || !whatsApp.ready {
                Text(String(localized: "hub.telegram.wa-off"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(String(format: String(localized: "hub.telegram.wa-steps %@"), link.pairCode))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 12) {
                    Text(verbatim: "/start \(link.pairCode)")
                        .font(.system(size: 15, weight: .semibold, design: .monospaced))
                        .textSelection(.enabled)
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                    Spacer()
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.small)
                        Text(String(localized: "hub.telegram.waiting"))
                            .font(.system(size: 12))
                            .foregroundColor(HubTheme.muted)
                    }
                }
            }
        }
    }

    // MARK: What it sends

    private var sendsCard: some View {
        HubCard {
            HubLabel(String(localized: "hub.telegram.sends-title"))
            Picker("", selection: Binding(get: { link.reports }, set: { link.setReports($0) })) {
                Text(String(localized: "hub.telegram.mode-each")).tag(TelegramLink.Reports.each)
                Text(String(localized: "hub.telegram.mode-recap")).tag(TelegramLink.Reports.recap)
                Text(String(localized: "hub.telegram.mode-both")).tag(TelegramLink.Reports.both)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            Text(link.reports == .each ? String(localized: "hub.telegram.mode-each-detail") : String(localized: "hub.telegram.mode-recap-detail"))
                .font(.system(size: 12))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if link.reports != .each {
                HubDivider()
                HubRow(title: String(localized: "hub.telegram.recap-at")) {
                    HStack(spacing: 10) {
                        Picker("", selection: Binding(get: { link.recapHour }, set: { link.setRecapHour($0) })) {
                            ForEach(4..<13, id: \.self) { h in
                                Text(verbatim: String(format: "%02d:00", h)).tag(h)
                            }
                        }
                        .labelsHidden()
                        .frame(width: 92)
                        Button(String(localized: "hub.telegram.recap-now")) {
                            Task { await link.recapNow() }
                        }
                        .buttonStyle(HubButtonStyle())
                    }
                }
            }
        }
    }

    // MARK: Who reports

    private var whoCard: some View {
        HubCard {
            HubLabel(String(localized: "hub.telegram.who-title"))
            Text(String(localized: "hub.telegram.who-note"))
                .font(.system(size: 12))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if link.mochis.isEmpty {
                Text(String(localized: "tg.none"))
                    .font(.system(size: 12.5))
                    .foregroundColor(HubTheme.muted)
            }
            ForEach(link.mochis) { m in
                HStack(spacing: 10) {
                    HubLiveMochi(color: m.color, size: 24, state: m.running ? .working : .idle,
                                 look: m.outfit)
                        .frame(width: 28, height: 26)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: m.name).font(.system(size: 13, weight: .semibold))
                        Text(HubMochisTeamPage.startText(m))
                            .font(.system(size: 11.5))
                            .foregroundColor(HubTheme.secondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    Toggle("", isOn: Binding(get: { !link.muted.contains(m.id) }, set: { link.setMuted(m.id, !$0) }))
                        .toggleStyle(.switch)
                        .controlSize(.small)
                        .labelsHidden()
                }
                .padding(.vertical, 2)
            }
        }
    }

    // MARK: What you can say

    private var sayCard: some View {
        HubCard {
            HubLabel(String(localized: "hub.telegram.say-title"))
            Text(String(localized: "tg.help"))
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.body)
                .lineSpacing(3)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            Text(String(localized: "hub.telegram.privacy"))
                .font(.system(size: 11.5))
                .foregroundColor(HubTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Bits

    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 13, weight: .bold))
            .foregroundColor(.white)
            .frame(width: 30, height: 30)
            .background(Circle().fill(Self.blue))
    }

    private func warning(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 12))
            .foregroundColor(Color(hex: "#FF6B6B"))
            .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
