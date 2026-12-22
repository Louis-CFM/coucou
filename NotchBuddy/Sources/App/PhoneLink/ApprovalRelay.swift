#if PHONE_LINK
import AppKit
import CloudKit
import Combine
import CryptoKit

// MARK: - iPhone plan, step 7: approve or deny from the iPhone
//
// While Claude Code (or Cursor, Codex) waits for a permission:
//  1. an `ApprovalRequest` record goes to iCloud; the iPhone's query subscription
//     turns it into a notification;
//  2. the Mac looks for a `Decision` record every 2 s — only while a request is
//     pending, so nothing runs at rest. It reads the one named after the request
//     (PhoneReply); beside it, a scan of the zone's changes (resumed where it stopped,
//     across launches) finds those of older iPhone builds;
//  3. a decision is applied only if its fingerprint matches the request still
//     pending (same session, tool, command and input). A late decision, or one
//     meant for another command, is ignored. Only "allow" and "deny" exist: no
//     "always" from the phone.
// The request record is deleted as soon as the approval is resolved, on either side.

@MainActor
final class ApprovalRelay {
    static let shared = ApprovalRelay()

    private let container = CKContainer(identifier: "iCloud.fr.louisraille.Coucou")
    private var database: CKDatabase { container.privateCloudDatabase }
    private var zoneID: CKRecordZone.ID { SessionSnapshot.zoneID }

    private var cancellable: AnyCancellable?
    private var current: (fingerprint: String, since: Date)?
    private var pollTask: Task<Void, Never>?
    /// The scan for decisions of older iPhone builds, run beside the 2 s reads (one at a time).
    private var legacyScan: (id: UUID, task: Task<Void, Never>)?

    /// Where the scan of the zone's changes stopped. Kept across launches: from scratch, the scan
    /// reads the whole zone, which took over a minute on a busy account.
    private var changeToken: CKServerChangeToken? {
        get {
            guard let data = UserDefaults.standard.data(forKey: Self.tokenKey) else { return nil }
            return try? NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: data)
        }
        set {
            if let newValue, let data = try? NSKeyedArchiver.archivedData(withRootObject: newValue, requiringSecureCoding: true) {
                UserDefaults.standard.set(data, forKey: Self.tokenKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.tokenKey)
            }
        }
    }
    private static let tokenKey = "phoneLink.approvalChangeToken"

    /// Stable identifier of one pending request.
    nonisolated static func fingerprint(_ approval: ApprovalInfo) -> String {
        let raw = [approval.pillId, approval.sessionId, approval.tool, approval.command, approval.inputKey]
            .joined(separator: "\u{1F}")
        return SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func start() {
        guard cancellable == nil else { return }
        // @Published sends the new value before the property changes, so the
        // value is passed along rather than read back from AppState.
        cancellable = AppState.shared.$pendingApproval
            .removeDuplicates { $0.map(Self.fingerprint) == $1.map(Self.fingerprint) }
            .sink { [weak self] approval in
                MainActor.assumeIsolated { self?.pendingChanged(to: approval) }
            }
        log("relay on")
    }

    func stop() {
        cancellable = nil
        pendingChanged(to: nil)
    }

    // MARK: Request lifecycle

    private func pendingChanged(to approval: ApprovalInfo?) {
        // Never publish demo or onboarding cards to iCloud
        if approval?.isPretend == true { return }
        let fingerprint = approval.map(Self.fingerprint)
        if let old = current, old.fingerprint != fingerprint {
            pollTask?.cancel()
            pollTask = nil
            legacyScan?.task.cancel()
            legacyScan = nil
            current = nil
            let id = requestID(old.fingerprint)
            Task { _ = try? await database.modifyRecords(saving: [], deleting: [id]) }
        }
        guard let fingerprint, let approval, current?.fingerprint != fingerprint else { return }
        current = (fingerprint, Date())
        Task { await publishRequest(approval, fingerprint: fingerprint) }
        pollTask = Task { [weak self] in
            // The Mac dismisses the request after 115 s anyway.
            for _ in 0..<60 {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled, let self else { return }
                if await self.checkDecisions(for: fingerprint) { return }
            }
        }
    }

    private func requestID(_ fingerprint: String) -> CKRecord.ID {
        CKRecord.ID(recordName: "approval-\(fingerprint.prefix(32))", zoneID: zoneID)
    }

    private func publishRequest(_ approval: ApprovalInfo, fingerprint: String) async {
        let record = CKRecord(recordType: "ApprovalRequest", recordID: requestID(fingerprint))
        record["pillId"] = approval.pillId
        record["fingerprint"] = fingerprint
        record["createdAt"] = Date()
        record.encryptedValues["tool"] = approval.tool
        record.encryptedValues["command"] = approval.command
        do {
            _ = try await database.modifyRecords(saving: [record], deleting: [], savePolicy: .allKeys)
            log("approval request sent to the iPhone (\(approval.tool))")
        } catch {
            log("approval request failed: \(error.localizedDescription)")
        }
    }

    // MARK: Decisions

    /// Returns true once a matching decision was applied.
    private func checkDecisions(for fingerprint: String) async -> Bool {
        guard current?.fingerprint == fingerprint, let since = current?.since else { return true }
        // 1. The iPhone names its decision after the request (PhoneReply): read that one record.
        let direct = CKRecord.ID(recordName: PhoneReply.decisionName(fingerprint), zoneID: zoneID)
        do {
            let results = try await database.records(for: [direct], desiredKeys: ["fingerprint", "decision", "decidedAt"])
            if case .success(let record)? = results[direct] {
                let decidedAt = record["decidedAt"] as? Date ?? .distantPast
                // One left from the same command earlier is stale: the iPhone overwrites it when it answers.
                if decidedAt >= since.addingTimeInterval(-5), (record["fingerprint"] as? String) == fingerprint {
                    // Decisions are single use.
                    Task { _ = try? await database.modifyRecords(saving: [], deleting: [direct]) }
                    apply(record["decision"] as? String ?? "", fingerprint: fingerprint)
                    return true
                }
            }
        } catch {
            if Task.isCancelled || (error as? CKError)?.code == .operationCancelled { return true }
            log("decision read failed: \(error.localizedDescription)")
        }
        // 2. Older iPhone builds give their decisions random names: scan the zone's changes for
        //    them beside these reads, so a slow scan never delays the read above.
        if legacyScan == nil {
            let id = UUID()
            legacyScan = (id, Task { [weak self] in
                await self?.scanForLegacyDecisions(fingerprint: fingerprint, since: since, direct: direct)
                if self?.legacyScan?.id == id { self?.legacyScan = nil }
            })
        }
        return false
    }

    private func scanForLegacyDecisions(fingerprint: String, since: Date, direct: CKRecord.ID) async {
        let started = Date()
        defer {
            let took = Date().timeIntervalSince(started)
            if took > 8 { log("decision scan took \(Int(took)) s") }
        }
        var found: [(CKRecord.ID, String, String)] = []   // id, fingerprint, decision
        do {
            var more = true
            while more {
                // Only the three fields read here: turns and services weigh a lot.
                let changes = try await database.recordZoneChanges(inZoneWith: zoneID, since: changeToken,
                                                                   desiredKeys: ["fingerprint", "decision", "decidedAt"])
                for (id, result) in changes.modificationResultsByID {
                    guard case .success(let mod) = result, mod.record.recordType == "Decision", id != direct else { continue }
                    let record = mod.record
                    let decidedAt = record["decidedAt"] as? Date ?? .distantPast
                    guard decidedAt >= since.addingTimeInterval(-5) else { continue }
                    found.append((id, record["fingerprint"] as? String ?? "", record["decision"] as? String ?? ""))
                }
                changeToken = changes.changeToken
                more = changes.moreComing
                if Task.isCancelled { return }
            }
        } catch let error as CKError where error.code == .changeTokenExpired {
            changeToken = nil
            return
        } catch {
            // The request was settled meanwhile: the scan is cancelled, not failed.
            if Task.isCancelled || (error as? CKError)?.code == .operationCancelled { return }
            log("decision scan failed: \(error.localizedDescription)")
            return
        }
        guard !found.isEmpty else { return }
        // Decisions are single use.
        let ids = found.map(\.0)
        Task { _ = try? await database.modifyRecords(saving: [], deleting: ids) }

        guard current?.fingerprint == fingerprint, let match = found.first(where: { $0.1 == fingerprint }) else {
            log("ignored \(found.count) decision(s) for another request")
            return
        }
        pollTask?.cancel()
        apply(match.2, fingerprint: fingerprint)
    }

    private func apply(_ decision: String, fingerprint: String) {
        // Check again on the main actor, right before answering the hook.
        guard let pending = AppState.shared.pendingApproval,
              Self.fingerprint(pending) == fingerprint else {
            log("decision arrived after the request was resolved, ignored")
            return
        }
        switch decision {
        case "allow":
            log("allowed from the iPhone: \(pending.tool)")
            HookServer.shared.sendApprovalDecision("allow", for: pending.id)
        case "deny":
            log("denied from the iPhone: \(pending.tool)")
            HookServer.shared.sendApprovalDecision("deny", for: pending.id)
        default:
            log("unknown decision '\(decision)', ignored")
        }
    }

    private func log(_ message: String) {
        CloudProbe.shared.log("[approval] \(message)")
    }
}
#endif
