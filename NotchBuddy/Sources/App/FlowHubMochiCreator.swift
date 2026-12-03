#if !APPSTORE
import AppKit
import SwiftUI

// Mochis › New Mochi: made in four steps, the Mochi on the left taking shape as you go.
// 1. Its job: typed, or described in one sentence and written by Claude (`brain mochi draft`).
// 2. What wakes it up: a time, something on GitHub, a mail, a click.
// 3. What it may do: write from your memory, read a repository, change code and propose a PR
//    (the click opens it), or open it on its own.
// 4. Its look: name, colour, outfit.
// Before it's created, a dry run (`brain mochi try`) shows what it would write: nothing is saved
// or posted, a code Mochi only reads.

/// What `brain mochi draft --json` prints.
struct BrainMochiDraft: Decodable {
    let name: String
    let instructions: String
    let kind: String
    let on: String
    let schedule: String
    let tools: String
    let color: String
    let outfit: String
}

/// What `brain mochi try --json` prints.
struct BrainMochiTry: Decodable {
    let status: String
    let ms: Int
    var output: String? = nil
    var error: String? = nil
}

struct MochiCreator: View {
    /// The new Mochi's id once created, nil when cancelled
    let done: (String?) -> Void

    enum Step: Int, CaseIterable {
        case job, wake, power, look

        var title: String {
            switch self {
            case .job:   return String(localized: "hub.mochis.create-step-job")
            case .wake:  return String(localized: "hub.mochis.create-step-wake")
            case .power: return String(localized: "hub.mochis.create-step-power")
            case .look:  return String(localized: "hub.mochis.create-step-look")
            }
        }
    }

    enum Wake: String, CaseIterable { case schedule, github, after, mail, manual }
    enum Power: String, CaseIterable { case memory, read, write, auto }

    static let outfits = ["none", "partyHat", "beanie", "crown", "sunglasses", "roundGlasses", "bow", "scarf",
                          "headlamp", "hardHat", "monocle", "knightHelm", "deerstalker", "captainHat", "headset", "aviator", "gardenHat"]
    static let githubEvents = ["pr-opened", "issue-opened", "ci-failed", "issue-label"]

    @State private var step: Step = .job
    @State private var sentence = ""
    @State private var name = ""
    @State private var instructions = ""
    @State private var wake: Wake = .schedule
    @State private var every: MochiDraft.When = .daily
    @State private var time = Calendar.current.date(bySettingHour: 8, minute: 30, second: 0, of: Date()) ?? Date()
    @State private var weekday = 2
    @State private var githubOn = "pr-opened"
    @State private var mailFilter: MochiDraft.MailFilter = .vip
    @State private var mailWords = ""
    @State private var power: Power = .memory
    @State private var repo: String?
    @State private var budget = 3
    @State private var access = "subscription"
    @State private var color = MochiEditor.colors.filter { !["#8E939C", "#F5F6F8", "#D6B98C"].contains($0) }.randomElement() ?? "#22D3EE"
    @State private var outfit = MochiCreator.outfits.dropFirst().randomElement() ?? "beanie"
    @State private var turnOn = true
    @State private var tone = ""
    @State private var length = ""
    @State private var lang = ""
    @State private var teamName = ""
    @State private var learns = false
    /// Tasks Memory saw you redo (brain patterns, from its cache): each one can become this Mochi
    @State private var ideas: [BrainPattern] = []
    @State private var ideaWorking: String?
    /// The Mochis it can follow (wake-up "after another Mochi")
    @State private var team: [BrainMochi] = []
    @State private var afterId: String?

    @State private var drafting = false
    @State private var drafted = false
    @State private var trying = false
    @State private var tried: BrainMochiTry?
    @State private var showTry = false
    @State private var saving = false
    @State private var error: String?

    // MARK: What it becomes

    private var kind: String {
        if wake == .mail { return "mail" }
        return power == .memory ? "brief" : "repo"
    }

    private var schedule: String {
        guard wake == .schedule else { return "manual" }
        var d = MochiDraft()
        d.when = every; d.time = time; d.weekday = weekday
        return d.schedule
    }

    private var json: [String: Any] {
        var d: [String: Any] = [
            "name": name.trimmingCharacters(in: .whitespaces), "instructions": instructions, "schedule": schedule,
            "color": color, "outfit": outfit, "budget": budget, "access": access, "kind": kind, "enabled": turnOn,
            "tone": tone, "length": length, "lang": lang, "team": teamName, "learns": learns,
        ]
        switch kind {
        case "mail":
            d["level"] = "brouillon"
            d["mail"] = mailFilter == .words ? mailWords.trimmingCharacters(in: .whitespaces) : mailFilter.rawValue
        case "repo":
            d["on"] = wake == .github ? githubOn : wake == .after ? "after" : wake == .manual ? "manual" : "schedule"
            d["tools"] = power == .read ? "read" : "write"
            d["level"] = power == .auto ? "autonome" : "demander"
            if let repo { d["repo"] = repo }
        default:
            d["level"] = "lire"
            if wake == .after { d["on"] = "after" }
        }
        if wake == .after, let afterId { d["after"] = afterId }
        return d
    }

    private var mochiState: BotState {
        if drafting || ideaWorking != nil { return .thinking }
        if trying { return .working }
        if let tried, showTry { return tried.status == "ok" ? .finished : .error }
        return .idle
    }

    private func ready(_ s: Step) -> Bool {
        switch s {
        case .job:   return !instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .wake:  return (wake != .mail || mailFilter != .words || !mailWords.trimmingCharacters(in: .whitespaces).isEmpty)
                         && (wake != .after || afterId != nil)
        case .power: return kind != "repo" || repo != nil
        case .look:  return !name.trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    private var allReady: Bool { Step.allCases.allSatisfy(ready) }

    // MARK: Layout

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                rail
                Rectangle().fill(HubTheme.line).frame(width: 1)
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if showTry { tryPanel } else { content }
                        if let error {
                            Text(error)
                                .font(.system(size: 12))
                                .foregroundColor(Color(hex: "#FF6B6B"))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(26)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .frame(height: 540)
            HubDivider()
            footer
        }
        .frame(width: 800)
        .background(HubTheme.panel)
        .preferredColorScheme(.dark)
        .task {
            if let l = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) {
                team = l.mochis.filter { $0.kind != "watch" }
            }
            await SkillDetection.shared.load()
            ideas = Array((SkillDetection.shared.result?.patterns ?? []).prefix(4))
        }
    }

    private var rail: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(spacing: 12) {
                HubLiveMochi(color: color, size: 86, state: mochiState,
                             outfit: Outfit(rawValue: outfit) ?? .none, wearsOutfit: true)
                    .frame(width: 120, height: 100)
                    .background(Circle().fill(Color(hex: color).opacity(0.12)).frame(width: 128, height: 128))
                    .padding(.top, 10)
                Text(name.trimmingCharacters(in: .whitespaces).isEmpty ? String(localized: "hub.mochis.create-your-mochi") : name)
                    .font(.system(size: 15, weight: .bold))
                    .foregroundColor(name.isEmpty ? HubTheme.muted : HubTheme.text)
                    .lineLimit(1)
                    .padding(.top, 10)
            }
            .frame(maxWidth: .infinity)
            .padding(.bottom, 22)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Step.allCases, id: \.rawValue) { s in
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) { showTry = false; step = s }
                    } label: {
                        HStack(spacing: 10) {
                            ZStack {
                                Circle().fill(s == step ? Color(hex: color) : Color.white.opacity(0.07))
                                if ready(s) && s != step {
                                    Image(systemName: "checkmark").font(.system(size: 9, weight: .heavy)).foregroundColor(Color(hex: color))
                                } else {
                                    Text(verbatim: "\(s.rawValue + 1)")
                                        .font(.system(size: 10.5, weight: .bold))
                                        .foregroundColor(s == step ? Color.black.opacity(0.8) : HubTheme.secondary)
                                }
                            }
                            .frame(width: 20, height: 20)
                            Text(s.title)
                                .font(.system(size: 13, weight: s == step ? .bold : .medium))
                                .foregroundColor(s == step ? HubTheme.text : HubTheme.secondary)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 34)
                        .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(s == step && !showTry ? Color.white.opacity(0.06) : Color.clear))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(width: 230)
        .background(Color.black.opacity(0.25))
    }

    private var footer: some View {
        HStack(spacing: 10) {
            Button(String(localized: "hub.memory.settings.wipe.cancel")) { done(nil) }
                .buttonStyle(HubButtonStyle())
                .keyboardShortcut(.cancelAction)
            Spacer()
            if step == .look && !showTry {
                Toggle(String(localized: "hub.mochis.create-turn-on"), isOn: $turnOn)
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .font(.system(size: 12.5))
                    .padding(.trailing, 6)
            }
            if step != .job && !showTry {
                Button(String(localized: "hub.mochis.create-back")) {
                    withAnimation(.easeOut(duration: 0.18)) { step = Step(rawValue: step.rawValue - 1) ?? .job }
                }
                .buttonStyle(HubButtonStyle())
            }
            if kind != "mail" {
                Button {
                    tryIt()
                } label: {
                    HStack(spacing: 6) {
                        if trying { ProgressView().controlSize(.small) } else { Image(systemName: "flask").font(.system(size: 11)) }
                        Text(String(localized: "hub.mochis.create-try"))
                    }
                }
                .buttonStyle(HubButtonStyle())
                .disabled(trying || drafting || !ready(.job) || !ready(.power))
                .help(String(localized: "hub.mochis.create-try-help"))
            }
            if step == .look || showTry {
                Button {
                    create()
                } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small) }
                        Text(String(localized: "hub.mochis.create-done"))
                    }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
                .disabled(saving || trying || !allReady)
            } else {
                Button(String(localized: "hub.mochis.create-next")) {
                    withAnimation(.easeOut(duration: 0.18)) { step = Step(rawValue: step.rawValue + 1) ?? .look }
                }
                .buttonStyle(HubButtonStyle(primary: true))
                .keyboardShortcut(.defaultAction)
                .disabled(!ready(step) || drafting)
            }
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 16)
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .job:   jobStep
        case .wake:  wakeStep
        case .power: powerStep
        case .look:  lookStep
        }
    }

    private func header(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.system(size: 19, weight: .bold))
            Text(detail)
                .font(.system(size: 12.5))
                .foregroundColor(HubTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: 1. Its job

    private var jobStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            header(String(localized: "hub.mochis.create-job-title"), String(localized: "hub.mochis.create-job-detail"))
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 7) {
                    Image(systemName: "sparkles").font(.system(size: 11, weight: .bold)).foregroundColor(HubTheme.accent)
                    HubLabel(String(localized: "hub.mochis.create-sentence-label"))
                }
                HStack(alignment: .bottom, spacing: 10) {
                    TextField(String(localized: "hub.mochis.create-sentence-placeholder"), text: $sentence, axis: .vertical)
                        .textFieldStyle(.plain)
                        .font(.system(size: 13.5))
                        .lineLimit(2...4)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.field))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
                        .onSubmit { draft() }
                    Button {
                        draft()
                    } label: {
                        HStack(spacing: 6) {
                            if drafting { ProgressView().controlSize(.small) } else { Image(systemName: "wand.and.stars").font(.system(size: 11)) }
                            Text(drafting ? String(localized: "hub.mochis.create-writing") : String(localized: "hub.mochis.create-write"))
                        }
                    }
                    .buttonStyle(HubButtonStyle(primary: true))
                    .disabled(drafting || sentence.trimmingCharacters(in: .whitespacesAndNewlines).count < 4)
                }
                HubWrap(spacing: 6) {
                    ForEach(["hub.mochis.create-example-1", "hub.mochis.create-example-2", "hub.mochis.create-example-3"], id: \.self) { key in
                        let text = String(localized: String.LocalizationValue(key))
                        Button { sentence = text } label: {
                            Text(text)
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundColor(HubTheme.secondary)
                                .padding(.horizontal, 10)
                                .frame(height: 24)
                                .background(Capsule().fill(Color.white.opacity(0.05)))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.08)))
                        }
                        .buttonStyle(.plain)
                    }
                }
                if drafted {
                    Label(String(localized: "hub.mochis.create-drafted"), systemImage: "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(HubTheme.green)
                }
            }
            .padding(16)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(HubTheme.accent.opacity(0.25)))
            if !ideas.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 7) {
                        Image(systemName: "brain").font(.system(size: 11, weight: .bold)).foregroundColor(Color(hex: "#A78BFA"))
                        HubLabel(String(localized: "hub.mochis.create-ideas"))
                    }
                    Text(String(localized: "hub.mochis.create-ideas-detail"))
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    HubWrap(spacing: 6) {
                        ForEach(ideas) { p in
                            Button { fromIdea(p) } label: {
                                HStack(spacing: 6) {
                                    if ideaWorking == p.id { ProgressView().controlSize(.mini) }
                                    Text(verbatim: p.nom).font(.system(size: 12, weight: .semibold)).foregroundColor(HubTheme.text)
                                    Text(verbatim: "· \(p.count)×").font(.system(size: 11.5)).foregroundColor(HubTheme.muted)
                                }
                                .padding(.horizontal, 11)
                                .frame(height: 28)
                                .background(Capsule().fill(Color(hex: "#A78BFA").opacity(0.12)))
                                .overlay(Capsule().strokeBorder(Color(hex: "#A78BFA").opacity(0.3)))
                            }
                            .buttonStyle(.plain)
                            .disabled(ideaWorking != nil || drafting)
                            .help(p.description)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.field-instructions"))
                ZStack(alignment: .topLeading) {
                    if instructions.isEmpty {
                        Text(String(localized: "hub.mochis.field-instructions-placeholder"))
                            .font(.system(size: 13))
                            .foregroundColor(HubTheme.muted)
                            .padding(.horizontal, 12).padding(.vertical, 9)
                            .allowsHitTesting(false)
                    }
                    TextEditor(text: $instructions)
                        .font(.system(size: 13))
                        .scrollContentBackground(.hidden)
                        .padding(.horizontal, 7).padding(.vertical, 6)
                }
                .frame(height: 200)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(HubTheme.field))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.1)))
            }
        }
    }

    // MARK: 2. What wakes it up

    private var wakeStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            header(String(localized: "hub.mochis.create-wake-title"), String(localized: "hub.mochis.create-wake-detail"))
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                choice(selected: wake == .schedule, symbol: "alarm", title: String(localized: "hub.mochis.wake-schedule"),
                       detail: String(localized: "hub.mochis.wake-schedule-detail")) { wake = .schedule }
                choice(selected: wake == .github, symbol: "arrow.triangle.branch", title: String(localized: "hub.mochis.wake-github"),
                       detail: String(localized: "hub.mochis.wake-github-detail")) {
                    wake = .github
                    if power == .memory { power = .read }
                }
                if !team.isEmpty {
                    choice(selected: wake == .after, symbol: "arrow.turn.down.right", title: String(localized: "hub.mochis.wake-after"),
                           detail: String(localized: "hub.mochis.wake-after-detail")) {
                        wake = .after
                        if afterId == nil { afterId = team.first?.id }
                    }
                }
                choice(selected: wake == .mail, symbol: "envelope", title: String(localized: "hub.mochis.wake-mail"),
                       detail: String(localized: "hub.mochis.wake-mail-detail")) { wake = .mail }
                choice(selected: wake == .manual, symbol: "hand.tap", title: String(localized: "hub.mochis.wake-manual"),
                       detail: String(localized: "hub.mochis.wake-manual-detail")) { wake = .manual }
            }
            switch wake {
            case .schedule:
                VStack(alignment: .leading, spacing: 10) {
                    Picker("", selection: $every) {
                        Text(String(localized: "hub.mochis.when-daily")).tag(MochiDraft.When.daily)
                        Text(String(localized: "hub.mochis.when-weekdays")).tag(MochiDraft.When.weekdays)
                        Text(String(localized: "hub.mochis.when-weekly")).tag(MochiDraft.When.weekly)
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .fixedSize()
                    HStack(spacing: 8) {
                        if every == .weekly {
                            Picker("", selection: $weekday) {
                                ForEach(1...7, id: \.self) { d in Text(Calendar.current.weekdaySymbols[d - 1]).tag(d) }
                            }
                            .labelsHidden()
                            .fixedSize()
                        }
                        Text(String(localized: "hub.mochis.at")).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                        DatePicker("", selection: $time, displayedComponents: .hourAndMinute)
                            .labelsHidden()
                            .fixedSize()
                    }
                }
            case .github:
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Self.githubEvents, id: \.self) { on in
                        radio(selected: githubOn == on, text: MochiEditor.startText(on)) { githubOn = on }
                    }
                    Text(String(localized: "hub.mochis.create-github-note"))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case .after:
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        Text(String(localized: "hub.mochis.create-after-label")).font(.system(size: 12.5)).foregroundColor(HubTheme.secondary)
                        Picker("", selection: $afterId) {
                            ForEach(team) { m in Text(verbatim: m.name).tag(Optional(m.id)) }
                        }
                        .labelsHidden()
                        .fixedSize()
                    }
                    Text(String(localized: "hub.mochis.create-after-note"))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case .mail:
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        Picker("", selection: $mailFilter) {
                            Text(String(localized: "hub.mochis.mail-vip")).tag(MochiDraft.MailFilter.vip)
                            Text(String(localized: "hub.mochis.mail-all")).tag(MochiDraft.MailFilter.all)
                            Text(String(localized: "hub.mochis.mail-containing")).tag(MochiDraft.MailFilter.words)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .fixedSize()
                        if mailFilter == .words {
                            HubField(placeholder: String(localized: "hub.mochis.mail-words-placeholder"), text: $mailWords)
                        }
                    }
                    Text(String(localized: "hub.mochis.mail-note"))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case .manual:
                Text(String(localized: "hub.mochis.create-manual-note"))
                    .font(.system(size: 12))
                    .foregroundColor(HubTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: 3. What it may do

    private var powerStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            header(String(localized: "hub.mochis.create-power-title"), String(localized: "hub.mochis.create-power-detail"))
            if wake == .mail {
                choice(selected: true, symbol: "square.and.pencil", title: String(localized: "hub.mochis.create-power-mail"),
                       detail: String(localized: "hub.mochis.create-power-mail-detail")) {}
            } else {
                VStack(spacing: 10) {
                    if wake != .github {
                        choice(selected: power == .memory, symbol: "brain", title: String(localized: "hub.mochis.create-power-memory"),
                               detail: String(localized: "hub.mochis.create-power-memory-detail")) { power = .memory }
                    }
                    choice(selected: power == .read, symbol: "doc.text.magnifyingglass", title: String(localized: "hub.mochis.create-power-read"),
                           detail: String(localized: "hub.mochis.create-power-read-detail")) { power = .read }
                    choice(selected: power == .write, symbol: "arrow.triangle.pull", title: String(localized: "hub.mochis.create-power-write"),
                           detail: String(localized: "hub.mochis.create-power-write-detail")) { power = .write }
                    choice(selected: power == .auto, symbol: "bolt", title: String(localized: "hub.mochis.create-power-auto"),
                           detail: String(localized: "hub.mochis.create-power-auto-detail")) { power = .auto }
                }
            }
            if kind == "repo" {
                VStack(alignment: .leading, spacing: 8) {
                    HubLabel(String(localized: "hub.mochis.field-repo"))
                    HStack(spacing: 10) {
                        Image(systemName: "folder").foregroundColor(HubTheme.secondary)
                        Text(verbatim: repo ?? String(localized: "hub.mochis.create-no-repo"))
                            .font(.system(size: 12.5, design: repo == nil ? .default : .monospaced))
                            .foregroundColor(repo == nil ? HubTheme.muted : HubTheme.body)
                            .lineLimit(1)
                            .truncationMode(.head)
                        Spacer(minLength: 8)
                        Button(repo == nil ? String(localized: "hub.mochis.pick-repo-button") : String(localized: "hub.mochis.change")) {
                            if let r = HubMochisTeamPage.pickRepository() { repo = r }
                        }
                        .buttonStyle(HubButtonStyle(primary: repo == nil))
                    }
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(HubTheme.card))
                }
            }
            HStack(alignment: .top, spacing: 28) {
                VStack(alignment: .leading, spacing: 8) {
                    HubLabel(String(localized: "hub.mochis.field-budget"))
                    Stepper(String(format: String(localized: "hub.mochis.budget-per-day"), budget), value: $budget, in: 1...20)
                        .font(.system(size: 13))
                }
                VStack(alignment: .leading, spacing: 8) {
                    HubLabel(String(localized: "hub.mochis.field-access"))
                    Picker("", selection: $access) {
                        Text(String(localized: "hub.mochis.access-sub-short")).tag("subscription")
                        Text(String(localized: "hub.mochis.access-api-short")).tag("api")
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .fixedSize()
                }
            }
        }
    }

    // MARK: 4. Its look

    private var lookStep: some View {
        VStack(alignment: .leading, spacing: 18) {
            header(String(localized: "hub.mochis.create-look-title"), String(localized: "hub.mochis.create-look-detail"))
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.create-name"))
                HubField(placeholder: String(localized: "hub.mochis.field-name-placeholder"), text: $name)
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.look-color"))
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(24), spacing: 9), count: 12), alignment: .leading, spacing: 9) {
                    ForEach(MochiEditor.colors, id: \.self) { c in
                        Button { color = c } label: {
                            Circle().fill(Color(hex: c)).frame(width: 22, height: 22)
                                .overlay(Circle().strokeBorder(Color.white, lineWidth: 2).padding(-3)
                                    .opacity(color.uppercased() == c ? 1 : 0))
                                .frame(width: 24, height: 24)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .fixedSize()
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.look-outfit"))
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(78), spacing: 8), count: 6), alignment: .leading, spacing: 8) {
                    ForEach(Self.outfits, id: \.self) { o in
                        let picked = outfit == o
                        Button { outfit = o } label: {
                            VStack(spacing: 4) {
                                HubLiveMochi(color: color, size: 30, state: .idle,
                                             outfit: Outfit(rawValue: o) ?? .none, wearsOutfit: true)
                                    .frame(width: 40, height: 36)
                                Text((Outfit(rawValue: o) ?? .none).displayName)
                                    .font(.system(size: 9.5, weight: .medium))
                                    .foregroundColor(picked ? HubTheme.text : HubTheme.secondary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.8)
                            }
                            .frame(width: 78, height: 68)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(picked ? Color(hex: color).opacity(0.16) : HubTheme.card))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(picked ? Color(hex: color).opacity(0.7) : HubTheme.line))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.personality"))
                MochiPersonalityFields(tone: $tone, length: $length, lang: $lang)
            }
            VStack(alignment: .leading, spacing: 8) {
                HubLabel(String(localized: "hub.mochis.team-and-notes"))
                MochiTeamFields(team: $teamName, learns: $learns)
            }
        }
    }

    // MARK: The dry run

    private var tryPanel: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                header(String(localized: "hub.mochis.create-try"), kind == "repo" ? String(localized: "hub.mochis.create-try-note-repo")
                                                                                : String(localized: "hub.mochis.create-try-note"))
                Spacer(minLength: 8)
                Button(String(localized: "hub.mochis.create-back")) { withAnimation(.easeOut(duration: 0.18)) { showTry = false } }
                    .buttonStyle(HubButtonStyle())
            }
            if trying {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(kind == "repo" ? String(localized: "hub.mochis.create-trying-repo") : String(localized: "hub.mochis.create-trying"))
                        .font(.system(size: 12.5))
                        .foregroundColor(HubTheme.secondary)
                }
                .padding(.top, 10)
            } else if let tried {
                if tried.status == "ok", let out = tried.output {
                    MochiMarkdown(text: out)
                        .padding(16)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(HubTheme.card))
                    Text(String(format: String(localized: "hub.mochis.create-tried-in %lld"), tried.ms / 1000))
                        .font(.system(size: 11.5))
                        .foregroundColor(HubTheme.muted)
                } else {
                    Text(tried.error ?? String(localized: "hub.mochis.error"))
                        .font(.system(size: 12.5))
                        .foregroundColor(Color(hex: "#FF6B6B"))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: Pieces

    private func choice(selected: Bool, symbol: String, title: String, detail: String, action: @escaping () -> Void) -> some View {
        Button {
            withAnimation(.easeOut(duration: 0.15)) { action() }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: symbol)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(selected ? Color(hex: color) : HubTheme.secondary)
                    .frame(width: 22)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.system(size: 13.5, weight: .bold)).foregroundColor(HubTheme.text)
                    Text(detail)
                        .font(.system(size: 12))
                        .foregroundColor(HubTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 14))
                    .foregroundColor(selected ? Color(hex: color) : HubTheme.muted)
            }
            .padding(14)
            .frame(maxWidth: .infinity, minHeight: 74, alignment: .topLeading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(selected ? Color(hex: color).opacity(0.1) : HubTheme.card))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(selected ? Color(hex: color).opacity(0.6) : HubTheme.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func radio(selected: Bool, text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 13))
                    .foregroundColor(selected ? Color(hex: color) : HubTheme.muted)
                Text(text).font(.system(size: 13, weight: selected ? .semibold : .regular))
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: brain

    /// Claude writes the Mochi from the sentence: the steps fill in, nothing is saved.
    private func draft() {
        let text = sentence.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 4, !drafting else { return }
        drafting = true
        error = nil
        Task {
            defer { drafting = false }
            // brain answers the draft, or {error}; an older brain doesn't know the command at all
            let r = try? await BrainRunner.shared.run(["mochi", "draft", "--json", "--text", Data(text.utf8).base64EncodedString()],
                                                      as: DraftReply.self)
            if let d = r?.draft {
                withAnimation(.easeOut(duration: 0.25)) { apply(d) }
            } else {
                error = r?.error ?? String(localized: "hub.mochis.create-old-brain")
            }
        }
    }

    /// Claude writes the Mochi from one of the tasks Memory saw you redo (1 to 2 minutes).
    private func fromIdea(_ p: BrainPattern) {
        ideaWorking = p.id
        error = nil
        Task {
            defer { ideaWorking = nil }
            struct Reply: Decodable { let error: String? }
            guard let data = try? await BrainRunner.shared.run(["mochi", "from-pattern", p.id, "--json"]) else {
                error = String(localized: "hub.mochis.create-old-brain"); return
            }
            if let m = try? JSONDecoder().decode(BrainMochiFromPattern.self, from: data) {
                withAnimation(.easeOut(duration: 0.25)) {
                    apply(BrainMochiDraft(name: m.name, instructions: m.instructions, kind: "brief", on: "schedule",
                                          schedule: m.schedule, tools: "read", color: m.color, outfit: m.outfit))
                }
            } else {
                error = (try? JSONDecoder().decode(Reply.self, from: data))?.error ?? String(localized: "hub.mochis.error")
            }
        }
    }

    private struct DraftReply: Decodable {
        var name: String? = nil
        var instructions: String? = nil
        var kind: String? = nil
        var on: String? = nil
        var schedule: String? = nil
        var tools: String? = nil
        var color: String? = nil
        var outfit: String? = nil
        var error: String? = nil

        var draft: BrainMochiDraft? {
            guard let name, let instructions, let kind, let on, let schedule, let tools, let color, let outfit else { return nil }
            return BrainMochiDraft(name: name, instructions: instructions, kind: kind, on: on, schedule: schedule,
                                   tools: tools, color: color, outfit: outfit)
        }
    }

    private func apply(_ d: BrainMochiDraft) {
        name = d.name
        instructions = d.instructions
        color = d.color
        if Outfit(rawValue: d.outfit) != nil { outfit = d.outfit }
        if d.kind == "mail" {
            wake = .mail
        } else if Self.githubEvents.contains(d.on) {
            wake = .github
            githubOn = d.on
        } else if d.schedule != "manual" {
            wake = .schedule
            var parsed = MochiDraft(fromPattern: BrainMochiFromPattern(name: d.name, instructions: d.instructions,
                                                                      schedule: d.schedule, color: d.color, outfit: d.outfit))
            // weekly isn't read by the pattern draft: its day and time here
            let parts = d.schedule.split(separator: " ")
            if parts.count == 3, parts[0] == "weekly",
               let day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].firstIndex(of: String(parts[1])) {
                parsed.when = .weekly
                parsed.weekday = day + 1
                let hm = parts[2].split(separator: ":").compactMap { Int($0) }
                if hm.count == 2 { parsed.time = Calendar.current.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: Date()) ?? parsed.time }
            }
            every = [MochiDraft.When.daily, .weekdays, .weekly].contains(parsed.when) ? parsed.when : .daily
            time = parsed.time
            weekday = parsed.weekday
        } else {
            wake = .manual
        }
        if d.kind == "repo" {
            power = d.tools == "write" ? .write : .read
        } else if d.kind == "brief" {
            power = .memory
        }
        drafted = true
    }

    private func tryIt() {
        var d = json
        d.removeValue(forKey: "enabled")
        if (d["name"] as? String)?.isEmpty ?? true { d["name"] = "Mochi" }
        guard let data = try? JSONSerialization.data(withJSONObject: d) else { return }
        trying = true
        tried = nil
        error = nil
        withAnimation(.easeOut(duration: 0.18)) { showTry = true }
        Task {
            defer { trying = false }
            do {
                tried = try await BrainRunner.shared.run(["mochi", "try", "--json", "--data", data.base64EncodedString()], as: BrainMochiTry.self)
            } catch {
                tried = BrainMochiTry(status: "error", ms: 0, error: String(localized: "hub.mochis.create-old-brain"))
            }
        }
    }

    private func create() {
        guard allReady, let data = try? JSONSerialization.data(withJSONObject: json) else { return }
        saving = true
        error = nil
        Task {
            struct Reply: Decodable { let id: String?; let error: String? }
            let r = try? await BrainRunner.shared.run(["mochi", "save", "--json", "--data", data.base64EncodedString()], as: Reply.self)
            saving = false
            if let e = r?.error { error = e; return }
            guard let id = r?.id else { error = String(localized: "hub.mochis.error"); return }
            done(id)
        }
    }
}
#endif
