#if !APPSTORE
import AppKit
import SwiftUI

// MARK: - The crew
//
// A hidden page (seven clicks on Mochi at the top of the sidebar): everyone who built Coucou with a
// commit, read from GitHub when the page opens (nothing before), each with a Mochi of their own.

struct HubCrewPage: View {
    struct Member: Decodable, Identifiable {
        let login: String
        let avatar_url: String
        let html_url: String
        let contributions: Int
        let type: String
        var id: String { login }
    }

    static let owner = "Louis-CFM"

    @State private var crew: [Member]?
    @State private var failed = false

    var body: some View {
        HubPageScaffold(title: String(localized: "hub.crew.title"), subtitle: String(localized: "hub.crew.detail")) {
            EmptyView()
        } content: {
            if let crew {
                if let founder = crew.first(where: { $0.login == Self.owner }) {
                    card(founder, founder: true)
                        .frame(maxWidth: 360)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: 12, alignment: .top)], spacing: 12) {
                    ForEach(crew.filter { $0.login != Self.owner }) { card($0, founder: false) }
                }
                Text(String(format: String(localized: "hub.crew.count %lld"), crew.count))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 6)
            } else if failed {
                HubEmptyState(text: String(localized: "hub.crew.error"), state: .dizzy, color: "#F472B6")
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            }
        }
        .task { await load() }
    }

    private func card(_ m: Member, founder: Bool) -> some View {
        let look = Self.look(m.login)
        return Button {
            if let url = URL(string: m.html_url) { NSWorkspace.shared.open(url) }
        } label: {
            HStack(spacing: 12) {
                ZStack(alignment: .bottomTrailing) {
                    AsyncImage(url: URL(string: m.avatar_url + "&s=96")) { image in
                        image.resizable().scaledToFill()
                    } placeholder: {
                        Circle().fill(Color.white.opacity(0.06))
                    }
                    .frame(width: founder ? 56 : 44, height: founder ? 56 : 44)
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(Color(hex: look.color).opacity(0.7), lineWidth: 2))
                    // their Mochi, at the corner of their picture
                    HubLiveMochi(color: look.color, size: founder ? 26 : 20, state: .idle,
                                 outfit: founder ? .crown : look.outfit, wearsOutfit: true)
                        .frame(width: founder ? 30 : 24, height: founder ? 28 : 22)
                        .offset(x: 8, y: 6)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "@" + m.login)
                        .font(.system(size: founder ? 15 : 13, weight: .bold))
                        .lineLimit(1)
                    Text(founder ? String(localized: "hub.crew.founder")
                                 : String(format: String(localized: "hub.crew.commits %lld"), m.contributions))
                        .font(.system(size: 11.5))
                        .foregroundColor(founder ? Color(hex: look.color) : HubTheme.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(founder ? Color(hex: look.color).opacity(0.5) : HubTheme.line))
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(.plain)
        .help(m.html_url)
    }

    /// Each person's Mochi: the same colour and hat every time, from their name.
    static func look(_ login: String) -> (color: String, outfit: Outfit) {
        let colors = ["#FF7A1A", "#3B9EFF", "#34D399", "#F472B6", "#A78BFA", "#22D3EE", "#FACC15", "#FB923C"]
        let outfits: [Outfit] = [.partyHat, .beanie, .roundGlasses, .bow, .headset, .captainHat, .deerstalker, .headlamp,
                                 .hardHat, .aviator, .gardenHat, .monocle, .sunglasses, .knightHelm]
        let sum = login.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return (colors[sum % colors.count], outfits[(sum / 7) % outfits.count])
    }

    /// Everyone with a commit on Coucou, most commits first, no bots. Three pages of 100 at most.
    private func load() async {
        var all: [Member] = []
        for page in 1...3 {
            guard let url = URL(string: "https://api.github.com/repos/Louis-CFM/coucou/contributors?per_page=100&page=\(page)") else { break }
            var request = URLRequest(url: url)
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
            guard let (data, response) = try? await URLSession.shared.data(for: request),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  let list = try? JSONDecoder().decode([Member].self, from: data) else {
                if all.isEmpty { failed = true }
                break
            }
            all += list
            if list.count < 100 { break }
        }
        guard !all.isEmpty else { return }
        let people = all.filter { $0.type == "User" && !$0.login.hasSuffix("[bot]") }
        withAnimation(.easeOut(duration: 0.3)) { crew = people }
    }
}
#endif
