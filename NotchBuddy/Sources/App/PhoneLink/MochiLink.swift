#if PHONE_LINK && !APPSTORE
import AppKit
import CloudKit

// MARK: - The Mochis on the iPhone
//
// While the iPhone link is on, this Mac publishes its Mochis for Botan's chat (`MacMochis`, one
// record, its payload encrypted): each Mochi, what wakes it, its last runs with the start of what
// it wrote, and what waits for a tap. It republishes when something changed (every 2 minutes at
// most, at once after a command).
// The iPhone sends `MochiCommand` records: run, on, off, apply, discard. They are taken once
// (deleted on read), only when iPhone instructions are on (Settings → General → iPhone), only
// for a Mochi of this Mac and a proposal it still has, and run through brain like the buttons
// of the Mochis page. Nothing else can be asked.

@MainActor
final class MochiLink {
    static let shared = MochiLink()

    private var database: CKDatabase { CKContainer(identifier: CloudProbe.containerID).privateCloudDatabase }
    private var loop: Task<Void, Never>?
    private var changeToken: CKServerChangeToken?
    private var published: MacMochis?
    private var lastPublish = Date.distantPast
    /// The last mission sent from the iPhone (Botan's /team): its plan, then how it went
    private var team: PhoneTeamPlan?
    private var checking = false
    /// Commands older than this are dropped.
    private let maxAge: TimeInterval = 10 * 60

    func start() {
        guard loop == nil else { return }
        log("on")
        loop = Task { [weak self] in
            while !Task.isCancelled {
                if let self, Date().timeIntervalSince(self.lastPublish) > 120 { await self.publish() }
                await self?.check()
                try? await Task.sleep(for: .seconds(20), tolerance: .seconds(5))
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        published = nil
        log("off")
    }

    /// A CloudKit push arrived: a command may be waiting.
    func checkNow() async {
        guard loop != nil else { return }
        await check()
    }

    // MARK: Publishing

    func publish(force: Bool = false) async {
        if force { published = nil }
        lastPublish = Date()
        guard let list = try? await BrainRunner.shared.run(["mochi", "list", "--json"], as: BrainMochiList.self) else { return }
        var mochis: [PhoneMochi] = []
        for m in list.mochis {
            let runs = (try? await BrainRunner.shared.run(["mochi", "runs", m.id, "--json"], as: [BrainMochiRun].self)) ?? []
            let shown = runs.filter { $0.status != "skipped" }.prefix(5).compactMap { r -> PhoneMochi.Run? in
                guard let date = MochiDates.parse(r.t) else { return nil }
                let text = r.file.flatMap { try? String(contentsOf: URL(fileURLWithPath: $0), encoding: .utf8) } ?? ""
                return PhoneMochi.Run(t: date, status: r.status, trigger: r.trigger,
                                      title: Self.title(of: r), text: String((r.error ?? text).prefix(1500)))
            }
            let waiting = (m.waiting ?? []).map {
                PhoneMochi.Proposal(t: $0.t, type: $0.proposal.type, title: HubMochisTeamPage.proposalText($0))
            }
            mochis.append(PhoneMochi(id: m.id, name: m.name, color: m.color, outfit: m.outfit, enabled: m.enabled,
                                     cloud: m.cloud == true, running: m.running, wake: HubMochisTeamPage.startText(m),
                                     next: m.next.flatMap(MochiDates.parse), waiting: waiting, runs: Array(shown),
                                     quiet: m.quiet, pausedUntil: m.pausedUntil.flatMap(MochiDates.parse),
                                     team: m.team.flatMap { $0.isEmpty ? nil : $0 }, lead: m.lead == true ? true : nil,
                                     spokenFor: MochiVoice.spokenFor(m, among: list.mochis) ? true : nil,
                                     inChats: TelegramLink.shared.channels(for: m).isEmpty ? nil : true))
        }
        let now = MacMochis(mochis: mochis, team: team, updatedAt: Date())
        if let published, published.sameContent(as: now) { return }
        guard let data = try? JSONEncoder().encode(now) else { return }
        let record = CKRecord(recordType: MacMochis.recordType,
                              recordID: CKRecord.ID(recordName: MacMochis.recordName, zoneID: SessionSnapshot.zoneID))
        record.encryptedValues["payload"] = String(decoding: data, as: UTF8.self)
        do {
            _ = try await database.modifyRecords(saving: [record], deleting: [], savePolicy: .allKeys)
            published = now
            log("published \(mochis.count) Mochis")
        } catch {
            log("couldn't publish the Mochis: \(error.localizedDescription)")
        }
    }

    private static func title(of r: BrainMochiRun) -> String {
        if r.status == "error" { return String(localized: "hub.mochis.tile-error") }
        if let item = r.item { return item.number.map { "#\($0) \(item.title)" } ?? item.title }
        if let input = r.input { return input.subject }
        return ""
    }

    // MARK: Commands

    private func check() async {
        guard !checking else { return }
        checking = true
        defer { checking = false }
        var found: [CKRecord] = []
        do {
            var more = true
            while more {
                let changes = try await database.recordZoneChanges(inZoneWith: SessionSnapshot.zoneID, since: changeToken)
                for (_, result) in changes.modificationResultsByID {
                    if case .success(let mod) = result, mod.record.recordType == MochiCommand.recordType { found.append(mod.record) }
                }
                changeToken = changes.changeToken
                more = changes.moreComing
            }
        } catch let error as CKError where error.code == .changeTokenExpired {
            changeToken = nil
            return
        } catch {
            return
        }
        guard !found.isEmpty else { return }
        // Single use: gone from iCloud before anything runs.
        _ = try? await database.modifyRecords(saving: [], deleting: found.map(\.recordID))
        for record in found { await handle(record) }
        await publish()
    }

    private func handle(_ record: CKRecord) async {
        let createdAt = record["createdAt"] as? Date ?? .distantPast
        let id = record["mochiId"] as? String ?? ""
        let t = record["t"] as? String
        guard InstructionRunner.isEnabled else { log("ignored: iPhone instructions are off"); return }
        guard Date().timeIntervalSince(createdAt) < maxAge else { log("ignored: older than 10 min"); return }
        guard let action = MochiCommandAction(rawValue: record["action"] as? String ?? "") else { log("ignored: unknown action"); return }
        let value = (record.encryptedValues["value"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // the team lead: a mission, then its plan run on a tap
        if action == .plan { Task { await self.plan(value) }; return }
        if action == .team { Task { await self.runTeam(value) }; return }
        // only this Mac's own Mochis, and a proposal it still holds
        guard let m = published?.mochis.first(where: { $0.id == id }) else { log("ignored: unknown Mochi"); return }
        switch action {
        case .schedule:
            _ = try? await BrainRunner.shared.run(["mochi", "schedule", id, "--at", value, "--json"])
            log("\(m.name): wakes at \(value) now, from the iPhone")
        case .snooze:
            _ = try? await BrainRunner.shared.run(["mochi", "snooze", id] + (value.isEmpty ? ["--clear"] : ["--until", value]) + ["--json"])
            log("\(m.name): asleep until \(value.isEmpty ? "now" : value), from the iPhone")
        case .plan, .team:
            break
        case .run:
            log("\(m.name): run, asked from the iPhone")
            lastPublish = .distantPast
            Task { _ = try? await BrainRunner.shared.run(["mochi", "run", id, "--json"]); await self.publish() }
        case .on, .off:
            _ = try? await BrainRunner.shared.run(["mochi", "enable", id, action == .on ? "on" : "off", "--json"])
            log("\(m.name): \(action.rawValue), from the iPhone")
        case .apply, .discard:
            guard let t, m.waiting.contains(where: { $0.t == t }) else { log("ignored: no such proposal"); return }
            _ = try? await BrainRunner.shared.run(["mochi", action == .apply ? "apply" : "discard", id, t, "--json"])
            log("\(m.name): \(action.rawValue) \(t), tapped on the iPhone")
        }
    }

    // MARK: The team lead

    private struct PlanReply: Decodable {
        struct Step: Decodable { let id: String; let why: String }
        var steps: [Step]? = nil
        var note: String? = nil
        var error: String? = nil
    }

    private struct TeamReply: Decodable {
        struct Step: Decodable { let id: String; let status: String }
        let steps: [Step]
    }

    private func plan(_ goal: String) async {
        guard goal.count >= 3, team?.state != "running" else { return }
        log("a mission from the iPhone")
        team = PhoneTeamPlan(goal: goal, note: "", steps: [], state: "planning", at: Date())
        await publish(force: true)
        let r = try? await BrainRunner.shared.run(["team", "plan", "--json", "--goal", Data(goal.utf8).base64EncodedString()], as: PlanReply.self)
        if let steps = r?.steps, !steps.isEmpty {
            team = PhoneTeamPlan(goal: goal, note: r?.note ?? "", steps: steps.map { .init(id: $0.id, why: $0.why) }, state: "planned", at: Date())
        } else {
            team = PhoneTeamPlan(goal: goal, note: "", steps: [], state: "failed", error: r?.error ?? r?.note ?? "No Mochi fits this mission.", at: Date())
        }
        await publish(force: true)
    }

    /// Runs the plan made for the iPhone: only the Mochis of that plan, in its order.
    private func runTeam(_ value: String) async {
        guard var plan = team, plan.state == "planned" else { log("ignored: no plan waiting"); return }
        let asked = value.split(separator: ",").map(String.init)
        let ids = plan.steps.map(\.id).filter { asked.contains($0) }
        guard !ids.isEmpty else { return }
        plan.state = "running"
        team = plan
        await publish(force: true)
        log("the team runs, tapped on the iPhone: \(ids.joined(separator: ", "))")
        let r = try? await BrainRunner.shared.run(["team", "run", "--json", "--goal", Data(plan.goal.utf8).base64EncodedString(),
                                                   "--ids", ids.joined(separator: ",")], as: TeamReply.self)
        if let r {
            for i in plan.steps.indices { plan.steps[i].status = r.steps.first { $0.id == plan.steps[i].id }?.status }
            plan.state = r.steps.allSatisfy { $0.status == "ok" } ? "done" : "failed"
        } else {
            plan.state = "failed"
        }
        plan.at = Date()
        team = plan
        await publish(force: true)
    }

    private func log(_ message: String) {
        appendAppLog("nb.log", "[Mochis → iPhone] \(message)")
    }
}
#endif
