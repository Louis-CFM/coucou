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

    func publish() async {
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
                                     next: m.next.flatMap(MochiDates.parse), waiting: waiting, runs: Array(shown)))
        }
        let now = MacMochis(mochis: mochis, updatedAt: Date())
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
        // only this Mac's own Mochis, and a proposal it still holds
        guard let m = published?.mochis.first(where: { $0.id == id }) else { log("ignored: unknown Mochi"); return }
        switch action {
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

    private func log(_ message: String) {
        appendAppLog("nb.log", "[Mochis → iPhone] \(message)")
    }
}
#endif
