import CloudKit
import Observation
import UIKit
import UserNotifications
import WidgetKit

/// A Ping written by the Mac, as seen by the iPhone.
struct PingItem: Identifiable {
    let id: CKRecord.ID
    let macName: String
    let app: String
    let message: String
    let sentAt: Date
    /// When this iPhone first saw it. nil for pings that were already there at launch.
    let receivedAt: Date?
    var delay: TimeInterval? { receivedAt.map { $0.timeIntervalSince(sentAt) } }
}

/// An agent session published by the Mac (SessionPublisher), as seen by the iPhone.
struct SessionItem: Identifiable, Codable, Equatable {
    let id: String          // pill ID
    let name: String
    let color: String
    let state: BotState
    let stepIndex: Int
    let steps: [String]
    let needsApproval: Bool
    let approvalCommand: String
    /// The tool asking ("Bash", "Edit"…), for Botan's one line. Optional: sessions cached by an
    /// earlier version have none, and must still load.
    let approvalTool: String?
    let approvalFingerprint: String
    /// The Mac runs instructions sent from here for this session (GitHub build, switch on).
    let acceptsInstructions: Bool
    let question: String
    /// The question's choices, when it can be answered from here.
    let questionPayload: QuestionPayload?
    let questionFingerprint: String
    let finalLine: String
    let cwd: String
    let updatedAt: Date
    let macName: String
    /// From a Windows or Linux PC over the Wi-Fi (PCLink), not from the Mac through iCloud.
    /// Optional: sessions cached by an earlier version have none.
    var pc: Bool? = nil

    init(record: CKRecord) {
        id = record["pillId"] as? String ?? record.recordID.recordName
        name = record.encryptedValues["name"] as? String ?? ""
        color = record["color"] as? String ?? "#C0C4CC"
        state = BotState(rawValue: record["state"] as? String ?? "") ?? .idle
        stepIndex = record["stepIndex"] as? Int ?? 0
        steps = record.encryptedValues["steps"] as? [String] ?? []
        needsApproval = record["needsApproval"] as? Bool ?? false
        approvalCommand = record.encryptedValues["approvalCommand"] as? String ?? ""
        approvalTool = record.encryptedValues["approvalTool"] as? String ?? ""
        approvalFingerprint = record["approvalFingerprint"] as? String ?? ""
        acceptsInstructions = record["acceptsInstructions"] as? Bool ?? false
        question = record.encryptedValues["question"] as? String ?? ""
        questionPayload = QuestionPayload.decode(record.encryptedValues["questionPayload"] as? String ?? "")
        questionFingerprint = record["questionFingerprint"] as? String ?? ""
        finalLine = record.encryptedValues["finalLine"] as? String ?? ""
        cwd = record.encryptedValues["cwd"] as? String ?? ""
        updatedAt = record["updatedAt"] as? Date ?? record.modificationDate ?? .now
        macName = record["macName"] as? String ?? ""
    }

    var pillName: String { PillCatalog.definition(for: id)?.name ?? id }
    var currentStep: String? { steps.indices.contains(stepIndex) ? steps[stepIndex] : steps.last }
}

private struct ZoneCache: Codable {
    var tokenData: Data?
    var sessions: [SessionItem] = []
    var services: [String: ServiceSnapshot] = [:]
    var serviceDetails: [String: ServiceDetail] = [:]
    var turns: [String: TurnSnapshot] = [:]
    var macMochis: MacMochis? = nil

    private static var fileURL: URL? {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("phone-link-cache.json")
    }

    static func load() -> ZoneCache? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(ZoneCache.self, from: data)
    }

    func save() {
        guard let url = Self.fileURL else { return }
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let data = try? JSONEncoder().encode(self) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func clear() {
        guard let url = fileURL else { return }
        try? FileManager.default.removeItem(at: url)
    }
}

@MainActor
@Observable
final class PhoneLink {
    static let shared = PhoneLink()

    enum Status: Equatable {
        case starting
        case noAccount(String)
        case zoneMissing
        case ready
        case failed(String)
    }

    static let containerID = "iCloud.fr.louisraille.Coucou"
    static let zoneID = CKRecordZone.ID(zoneName: "Coucou", ownerName: CKCurrentUserDefaultName)
    private static let subscriptionID = "coucou-zone-phone-silent"
    /// Step 1's subscription showed a "Ping from your Mac" banner. A saved
    /// subscription keeps its notification settings, so it is deleted rather than reused.
    private static let oldSubscriptionID = "coucou-zone-phone"

    var status: Status = .starting
    /// The first look at iCloud is over (whatever came of it): the intro can end.
    var firstSyncDone = false
    var pings: [PingItem] = []
    /// The Mac's sessions, from iCloud.
    var macSessions: [SessionItem] = []
    /// Every session the app shows: the Mac's, and those of a paired PC (PCLink) unless the demo is on.
    /// Setting it sets the Mac's (the demo and iCloud do); the PC's stay the PC's.
    var sessions: [SessionItem] {
        get {
            let pc = isDemo ? [] : PCLink.shared.sessions
            return pc.isEmpty ? macSessions : (macSessions + pc).sorted { $0.updatedAt > $1.updatedAt }
        }
        set { macSessions = newValue.filter { $0.pc != true } }
    }
    /// Service Mochi (GitHub, Stripe…) the Mac publishes, by pill ID.
    var services: [String: ServiceSnapshot] = [:]
    /// A service up close (figures, lists, actions), fetched by the Mac when its screen opens.
    var serviceDetails: [String: ServiceDetail] = [:]
    /// The last turn of each session (prompt, actions, diffs, answer), by pill ID.
    var turns: [String: TurnSnapshot] = [:]
    /// Turns seen before the latest one, and today's tally (this iPhone only).
    var archive = TurnArchive.load()
    var lastPong: String?
    var pushError: String?
    var notificationsAllowed: Bool?
    /// A session to open, from a notification, a shortcut or the Control Center.
    var openPillId: String?
    /// What the Mac can run for a new task (GitHub build with instructions on), nil otherwise.
    var macAgents: MacAgents?
    /// How the tasks started here ended, by task id.
    var taskResults: [String: TaskResult] = [:]
    /// The Mac's Mochis, for Botan's chat (published while the iPhone link is on).
    var macMochis: MacMochis?
    /// Sample data instead of the Mac's (Demo): nothing is sent to iCloud, saved or notified.
    var isDemo = false
    /// The real state, kept aside while the demo shows.
    @ObservationIgnored var demoStash: DemoStash?

    @ObservationIgnored private let container = CKContainer(identifier: PhoneLink.containerID)
    @ObservationIgnored private var database: CKDatabase { container.privateCloudDatabase }
    @ObservationIgnored private var changeToken: CKServerChangeToken?
    @ObservationIgnored private var firstFetchDone = false
    @ObservationIgnored private var subscribed = false
    @ObservationIgnored private var approvalsSubscribed = false
    @ObservationIgnored private var fetching = false
    /// Things to notify once the fetch is done (finished, failed, questions).
    @ObservationIgnored private var events: [AgentNotifier.Event] = []

    private init() {
        guard let cache = ZoneCache.load(),
              let tokenData = cache.tokenData,
              let token = try? NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: tokenData) else {
            return
        }
        changeToken = token
        macSessions = cache.sessions
        services = cache.services
        serviceDetails = cache.serviceDetails
        turns = cache.turns
        macMochis = cache.macMochis
        firstFetchDone = true
        status = .ready
        firstSyncDone = true
    }

    func start() async {
        // The fetch starts right away, not after the notification prompt: the
        // intro hides it and should end as soon as everything is there.
        // On the first launch the setup asks for notifications on its own page (OnboardingView),
        // where it explains why: until then, only read what was decided.
        let asks = UserDefaults.standard.bool(forKey: "onboardingDone")
        let authorization = Task { () -> Bool? in
            if asks {
                return (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            }
            switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
            case .authorized, .provisional, .ephemeral: return true
            case .denied: return false
            default: return nil
            }
        }
        await refresh()
        notificationsAllowed = await authorization.value
    }

    /// Checks the account, makes sure the subscription exists, then fetches new records.
    func refresh() async {
        guard !isDemo else { return }
        do {
            let accountStatus = try await container.accountStatus()
            guard accountStatus == .available else {
                status = .noAccount(describe(accountStatus))
                firstSyncDone = true
                return
            }
        } catch {
            status = .noAccount(error.localizedDescription)
            firstSyncDone = true
            return
        }
        if !subscribed { await subscribe() }
        if subscribed && !approvalsSubscribed { await subscribeToApprovals() }
        _ = await fetchChanges()
        // The demo started while iCloud answered: its sample data stays out of everything else.
        guard !isDemo else { return }
        await fetchMochisIfMissing()
        BotanBridge.shared.sessionsChanged()
        LiveActivityLink.shared.sessionsChanged(sessions)
        sharePendingApprovals()
        recordJournal()
        await notifyNewApprovals()
        await postEvents()
    }

    /// The Mac's Mochis, read straight from their record when none came through the changes
    /// (an older build of this app saw them first and moved past them).
    private func fetchMochisIfMissing() async {
        guard macMochis == nil else { return }
        let id = CKRecord.ID(recordName: MacMochis.recordName, zoneID: Self.zoneID)
        if let record = try? await database.record(for: id) { _ = add(record) }
    }

    /// Called on a CloudKit push (and on Botan's heartbeat). Returns true when new records arrived.
    func handlePush() async -> Bool {
        guard !isDemo else { return false }
        let gotNew = await fetchChanges()
        guard !isDemo else { return false }
        // Botan first: it is what a locked iPhone shows.
        BotanBridge.shared.sessionsChanged()
        LiveActivityLink.shared.sessionsChanged(sessions)
        sharePendingApprovals()
        recordJournal()
        await notifyNewApprovals()
        await postEvents()
        return gotNew
    }

    private func subscribe() async {
        let sub = CKDatabaseSubscription(subscriptionID: Self.subscriptionID)
        // Silent: the Mac writes on every session change, a banner each time
        // would be noise. Approvals have their own subscription below.
        let info = CKSubscription.NotificationInfo()
        info.shouldSendContentAvailable = true
        sub.notificationInfo = info
        do {
            _ = try await database.modifySubscriptions(saving: [sub], deleting: [Self.oldSubscriptionID])
            subscribed = true
        } catch {
            status = .failed("Subscription: \(error.localizedDescription)")
        }
    }

    /// A visible notification for each approval request the Mac sends
    /// (ApprovalRelay), with Review and Deny actions. Kept apart from the
    /// silent subscription so a failure here never stops the sessions.
    private func subscribeToApprovals() async {
        // A saved subscription keeps its sound: one ID per sound, the other one is deleted.
        let mochi = PhoneSettings.mochiSounds
        let approvals = CKQuerySubscription(recordType: "ApprovalRequest", predicate: NSPredicate(value: true),
                                            subscriptionID: mochi ? "coucou-approvals-mochi" : "coucou-approvals",
                                            options: [.firesOnRecordCreation])
        approvals.zoneID = Self.zoneID
        let alert = CKSubscription.NotificationInfo()
        alert.title = "Botan"
        alert.alertBody = "An agent is waiting for your OK"
        alert.soundName = mochi ? "approval.wav" : "default"
        alert.category = NotificationActions.approvalCategory
        alert.shouldSendContentAvailable = true
        // The notification service fills in the agent, the project and the command (one banner).
        alert.shouldSendMutableContent = true
        alert.desiredKeys = ["fingerprint", "pillId"]
        approvals.notificationInfo = alert
        do {
            _ = try await database.modifySubscriptions(saving: [approvals], deleting: [])
            _ = try? await database.modifySubscriptions(saving: [], deleting: [mochi ? "coucou-approvals" : "coucou-approvals-mochi"])
            approvalsSubscribed = true
            approvalsStatus = "On"
        } catch {
            // In the Development environment a query subscription needs the
            // record type to exist: create it once with a throwaway record.
            let seed = CKRecord(recordType: "ApprovalRequest",
                                recordID: CKRecord.ID(recordName: "approval-schema", zoneID: Self.zoneID))
            seed["pillId"] = ""
            seed["fingerprint"] = ""
            seed["createdAt"] = Date()
            seed.encryptedValues["tool"] = ""
            seed.encryptedValues["command"] = ""
            do {
                _ = try await database.modifyRecords(saving: [seed], deleting: [], savePolicy: .allKeys)
                _ = try await database.modifyRecords(saving: [], deleting: [seed.recordID])
                _ = try await database.modifySubscriptions(saving: [approvals], deleting: [])
                approvalsSubscribed = true
                approvalsStatus = "On (record type created)"
            } catch {
                approvalsStatus = "Failed: \(error.localizedDescription)"
            }
        }
    }

    @discardableResult
    private func fetchChanges() async -> Bool {
        guard !fetching, !isDemo else { return false }
        fetching = true
        defer { fetching = false }
        var gotNew = false
        do {
            var more = true
            while more {
                var pageGotNew = false
                let changes = try await database.recordZoneChanges(inZoneWith: Self.zoneID, since: changeToken)
                // The demo started meanwhile: the real records wait for its end (same token).
                guard !isDemo else { return false }
                for (_, result) in changes.modificationResultsByID {
                    if case .success(let mod) = result, add(mod.record) { pageGotNew = true }
                }
                for deletion in changes.deletions where deletion.recordType == MacAgents.recordType {
                    macAgents = nil
                }
                for deletion in changes.deletions where deletion.recordType == MacMochis.recordType {
                    macMochis = nil
                }
                for deletion in changes.deletions where deletion.recordType == "Session" {
                    macSessions.removeAll { "session-\($0.id)" == deletion.recordID.recordName }
                    pageGotNew = true
                }
                for deletion in changes.deletions where deletion.recordType == TurnSnapshot.recordType {
                    if let id = TurnSnapshot.pillId(fromRecordName: deletion.recordID.recordName) { turns[id] = nil }
                }
                for deletion in changes.deletions where deletion.recordType == ServiceDetail.recordType {
                    if let id = ServiceDetail.pillId(fromRecordName: deletion.recordID.recordName) { serviceDetails[id] = nil }
                }
                for deletion in changes.deletions where deletion.recordType == ServiceSnapshot.recordType {
                    if let id = ServiceSnapshot.pillId(fromRecordName: deletion.recordID.recordName) {
                        services[id] = nil
                        pageGotNew = true
                    }
                }
                changeToken = changes.changeToken
                more = changes.moreComing
                // Mark ready and persist the token as soon as the first page succeeds
                // so launches never stay stuck on "Connecting to iCloud" during follow-up pages.
                firstFetchDone = true
                status = .ready
                firstSyncDone = true
                if pageGotNew {
                    gotNew = true
                    updateWidgets()
                }
                let tokenData = changeToken.flatMap {
                    try? NSKeyedArchiver.archivedData(withRootObject: $0, requiringSecureCoding: true)
                }
                ZoneCache(
                    tokenData: tokenData,
                    sessions: macSessions,
                    services: services,
                    serviceDetails: serviceDetails,
                    turns: turns,
                    macMochis: macMochis
                ).save()
            }
        } catch let error as CKError where error.code == .zoneNotFound || error.code == .userDeletedZone {
            resetZoneCache()
            status = .zoneMissing
        } catch let error as CKError where error.code == .changeTokenExpired {
            let hadToken = changeToken != nil
            resetZoneCache()
            if hadToken {
                fetching = false
                return await fetchChanges()
            }
            status = .failed(error.localizedDescription)
        } catch let error as CKError where error.code == .notAuthenticated {
            status = .noAccount(error.localizedDescription)
        } catch {
            status = .failed(error.localizedDescription)
        }
        pings.sort { $0.sentAt > $1.sentAt }
        firstSyncDone = true
        return gotNew
    }

    private func resetZoneCache() {
        changeToken = nil
        ZoneCache.clear()
        macSessions = []
        services = [:]
        serviceDetails = [:]
        turns = [:]
        macMochis = nil
        firstFetchDone = false
    }

    private func add(_ record: CKRecord) -> Bool {
        if record.recordType == MacMochis.recordType {
            if let payload = record.encryptedValues["payload"] as? String,
               let mochis = try? JSONDecoder().decode(MacMochis.self, from: Data(payload.utf8)) {
                // what a Mochi did since the last time: it writes first (a notification with its name)
                if let before = macMochis, firstFetchDone {
                    for m in mochis.mochis {
                        let seen = before.mochis.first { $0.id == m.id }?.runs.first?.t ?? .distantPast
                        if let run = m.runs.first, run.t > seen {
                            Task { await MochiThreads.notify(m, run: run) }
                        }
                    }
                }
                macMochis = mochis
            }
            return false
        }
        if record.recordType == MacAgents.recordType {
            if let payload = record.encryptedValues["payload"] as? String,
               let agents = try? JSONDecoder().decode(MacAgents.self, from: Data(payload.utf8)) {
                macAgents = agents
            }
            return false
        }
        if record.recordType == TaskResult.recordType {
            if let payload = record.encryptedValues["payload"] as? String,
               let result = try? JSONDecoder().decode(TaskResult.self, from: Data(payload.utf8)) {
                taskResults[result.id] = result
                Journal.shared.record(task: result)
            }
            return false
        }
        if record.recordType == TurnSnapshot.recordType {
            guard let payload = record.encryptedValues["payload"] as? String,
                  let turn = try? JSONDecoder().decode(TurnSnapshot.self, from: Data(payload.utf8)) else { return false }
            let before = archive
            archive.update(from: turns[turn.pillId], to: turn)
            if archive.past != before.past || archive.today != before.today { archive.save() }
            turns[turn.pillId] = turn
            SpotlightIndex.index(turn)
            return false   // nothing for the widgets
        }
        if record.recordType == ServiceDetail.recordType {
            guard let payload = record.encryptedValues["payload"] as? String,
                  let detail = try? JSONDecoder().decode(ServiceDetail.self, from: Data(payload.utf8)) else { return false }
            serviceDetails[detail.pillId] = detail
            return false
        }
        if record.recordType == ServiceSnapshot.recordType {
            guard let payload = record.encryptedValues["payload"] as? String,
                  let snapshot = try? JSONDecoder().decode(ServiceSnapshot.self, from: Data(payload.utf8)) else { return false }
            services[snapshot.pillId] = snapshot
            return true
        }
        if record.recordType == "Session" {
            let item = SessionItem(record: record)
            // Services used to come as sessions; they have their own records now.
            guard PillCatalog.isSession(item.id) else { return false }
            if let event = AgentNotifier.event(for: item) { events.append(event) }
            macSessions.removeAll { $0.id == item.id }
            macSessions.append(item)
            macSessions.sort { $0.updatedAt > $1.updatedAt }
            return true
        }
        guard record.recordType == "Ping",
              !pings.contains(where: { $0.id == record.recordID }) else { return false }
        pings.append(PingItem(
            id: record.recordID,
            macName: record["macName"] as? String ?? "Mac",
            app: record["app"] as? String ?? "",
            message: record.encryptedValues["message"] as? String ?? "",
            sentAt: record["sentAt"] as? Date ?? record.creationDate ?? .now,
            receivedAt: firstFetchDone ? .now : nil
        ))
        return true
    }

    // MARK: Approval notifications (step 7)

    /// State of the "coucou-approvals" subscription, shown on the link test screen.
    var approvalsStatus = "Not set up yet"
    @ObservationIgnored private var notifiedFingerprints: Set<String> = []

    nonisolated static func approvalNotificationID(_ fingerprint: String) -> String { "approval-\(fingerprint)" }

    /// The iCloud alert for an approval doesn't always come. The silent push
    /// that updates the sessions does, so a new approval also gets a local
    /// notification, unless the iCloud one came, or the app is open.
    /// Notifications for requests no longer pending are removed.
    /// Everything seen so far, kept for History and the search (Journal).
    func recordJournal() {
        guard !isDemo else { return }
        Journal.shared.record(decisions: history, turns: Array(turns.values) + archive.past.values.flatMap { $0 },
                              services: services)
    }

    /// What the notification service needs to fill in an approval's banner (PendingApprovals).
    private func sharePendingApprovals() {
        var items: [String: PendingApprovals.Item] = [:]
        for s in sessions where s.needsApproval && !s.approvalFingerprint.isEmpty {
            items[s.approvalFingerprint] = .init(agent: s.pillName, project: s.title,
                                                command: s.approvalCommand, pillId: s.id)
        }
        if items != PendingApprovals.load() { PendingApprovals.save(items) }
    }

    private func notifyNewApprovals() async {
        await removeAnsweredNotifications()
        let fresh = sessions.filter {
            $0.needsApproval && !$0.approvalFingerprint.isEmpty && !notifiedFingerprints.contains($0.approvalFingerprint)
        }
        guard !fresh.isEmpty else { return }
        fresh.forEach { notifiedFingerprints.insert($0.approvalFingerprint) }
        // The app is open: the request is on screen.
        guard UIApplication.shared.applicationState != .active else { return }
        // The iCloud alert (filled in by the notification service) is the one banner. This one
        // is only for when it never comes: give it time to land, then check the request still waits.
        try? await Task.sleep(for: .seconds(12))
        _ = await fetchChanges()
        let shown = await Self.shownApprovals().map { $0.fingerprint }
        for session in fresh where !shown.contains(session.approvalFingerprint) {
            guard pendingFingerprints.contains(session.approvalFingerprint),
                  !iCloudAlerted.contains(session.approvalFingerprint) else { continue }
            let content = UNMutableNotificationContent()
            content.title = "\(session.pillName) · \(session.title)"
            content.body = session.approvalCommand.isEmpty
                ? "An agent is waiting for your OK"
                : "Waiting for your OK: \(session.approvalCommand.prefix(140))"
            content.sound = PhoneSettings.sound("approval")
            content.categoryIdentifier = NotificationActions.approvalCategory
            content.userInfo = ["fingerprint": session.approvalFingerprint, "pillId": session.id]
            let request = UNNotificationRequest(identifier: Self.approvalNotificationID(session.approvalFingerprint),
                                                content: content, trigger: nil)
            try? await UNUserNotificationCenter.current().add(request)
        }
    }

    /// Fingerprints of the requests the Mac is still waiting on.
    private var pendingFingerprints: Set<String> {
        Set(sessions.filter(\.needsApproval).map(\.approvalFingerprint).filter { !$0.isEmpty })
    }

    /// Fingerprints whose iCloud alert reached this iPhone (shown or tapped).
    @ObservationIgnored private var iCloudAlerted: Set<String> = []

    func noteICloudAlert(_ fingerprint: String) {
        iCloudAlerted.insert(fingerprint)
        notifiedFingerprints.insert(fingerprint)
    }

    /// Clears the banners of requests answered on the Mac, on the iPhone or expired.
    private func removeAnsweredNotifications() async {
        let pending = pendingFingerprints
        let stale = await Self.shownApprovals().filter { !pending.contains($0.fingerprint) }.map { $0.id }
        if !stale.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: stale) }
    }

    /// Approval notifications in Notification Center, local or from iCloud.
    nonisolated static func shownApprovals() async -> [(id: String, fingerprint: String)] {
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        return delivered.compactMap { notification in
            let request = notification.request
            return approvalFingerprint(in: request).map { (request.identifier, $0) }
        }
    }

    /// The approval fingerprint carried by a notification, local or from iCloud.
    nonisolated static func approvalFingerprint(in request: UNNotificationRequest) -> String? {
        let userInfo = request.content.userInfo
        // Finished and question notifications carry a "kind"; approvals don't.
        guard userInfo["kind"] == nil else { return nil }
        if let fingerprint = userInfo["fingerprint"] as? String { return fingerprint }
        let note = CKNotification(fromRemoteNotificationDictionary: userInfo) as? CKQueryNotification
        return note?.recordFields?["fingerprint"] as? String
    }

    /// Finished, failed and question notifications, after a fetch (in the
    /// background only; the app open shows it all already).
    private func postEvents() async {
        let pending = events
        events = []
        for event in pending {
            let pillId: String
            switch event {
            case .finished(let session), .failed(let session), .question(let session, _): pillId = session.id
            }
            await AgentNotifier.post(event, turn: turns[pillId])
        }
    }

    /// The approval subscription is made again with the new sound.
    func soundsChanged() {
        approvalsSubscribed = false
        Task { await refresh() }
    }

    // MARK: Questions

    /// Answers the question a session waits on. The Mac takes it within ~2 s,
    /// only if it is still the same question and the picks are among its choices.
    func answer(fingerprint: String, pillId: String, selections: [[String]]) async -> Bool {
        if isDemo { return await Demo.answer(fingerprint: fingerprint, pillId: pillId, selections: selections, link: self) }
        if PCLink.shared.owns(fingerprint) {
            let sent = await PCLink.shared.answer(fingerprint: fingerprint, selections: selections)
            if !sent { lastPong = PCLink.shared.problem }
            return sent
        }
        // Named after the question: the Mac reads this one record instead of scanning the zone.
        let record = CKRecord(recordType: "Answer",
                              recordID: CKRecord.ID(recordName: PhoneReply.answerName(fingerprint), zoneID: Self.zoneID))
        record["fingerprint"] = fingerprint
        record["pillId"] = pillId
        record["answeredAt"] = Date()
        record["deviceName"] = UIDevice.current.name
        record.encryptedValues["selections"] = QuestionPayload.encodeSelections(selections)
        do {
            // .allKeys: a second tap, or an earlier answer to the same question, is replaced.
            let (saved, _) = try await database.modifyRecords(saving: [record], deleting: [], savePolicy: .allKeys)
            if case .failure(let error)? = saved[record.recordID] { throw error }
            return true
        } catch {
            lastPong = "Answer failed: \(error.localizedDescription)"
            return false
        }
    }

    // MARK: Services up close

    /// Asks the Mac to read this service's API now (it answers within ~10 s).
    /// False when no new detail came back in time (Mac asleep, sync off, older build).
    @discardableResult
    /// `period`: a month ("2026-10") for services read month by month (Stripe); empty = now.
    func requestServiceDetail(_ pillId: String, period: String = "") async -> Bool {
        if isDemo { return await Demo.serviceDetail(pillId, period: period, link: self) }
        let previous = serviceDetails[pillId]?.fetchedAt
        guard await sendServiceRequest(kind: ServiceDetail.refreshKind, target: period, pillId: pillId) else { return false }
        // The new detail usually comes with a push; fetch anyway in case it doesn't.
        for _ in 0..<3 {
            // Screen left (task cancelled): stop rather than fetch back to back.
            do { try await Task.sleep(for: .seconds(6)) } catch { return false }
            _ = await fetchChanges()
            // Only the Mac's answer to this request counts, not an older detail.
            if let detail = serviceDetails[pillId], detail.fetchedAt != previous { return true }
        }
        return false
    }

    /// Asks the Mac to run an action it offered on this service. Face ID first.
    /// True only when the Mac's result for this request came back and it worked.
    func runServiceAction(_ action: ServiceActionDef, pillId: String) async -> Bool {
        guard await OwnerCheck.confirm(reason: "\(action.title) from your Mac") else { return false }
        if isDemo { return await Demo.action(action, pillId: pillId, link: self) }
        // The result already shown (from an earlier action) doesn't count for this one.
        let previous = serviceDetails[pillId]?.lastAction
        guard await sendServiceRequest(kind: action.kind, target: action.target, pillId: pillId) else { return false }
        for _ in 0..<6 {
            try? await Task.sleep(for: .seconds(5))
            _ = await fetchChanges()
            if let result = serviceDetails[pillId]?.lastAction, result != previous { return result.ok }
        }
        return false
    }

    private func sendServiceRequest(kind: String, target: String, pillId: String) async -> Bool {
        let record = CKRecord(recordType: ServiceDetail.requestType,
                              recordID: CKRecord.ID(recordName: "service-request-\(UUID().uuidString)", zoneID: Self.zoneID))
        record["pillId"] = pillId
        record["kind"] = kind
        record["requestedAt"] = Date()
        record.encryptedValues["target"] = target
        do {
            _ = try await database.save(record)
            return true
        } catch {
            lastPong = "Request failed: \(error.localizedDescription)"
            return false
        }
    }

    // MARK: Instructions (step B)

    /// Sends an instruction to continue a session on the Mac. The Mac takes it
    /// within ~15 s and deletes it; it never runs twice.
    func sendInstruction(_ text: String, pillId: String) async -> Bool {
        if isDemo { return await Demo.instruction(text, pillId: pillId, link: self) }
        let record = CKRecord(recordType: "Instruction",
                              recordID: CKRecord.ID(recordName: "instruction-\(UUID().uuidString)", zoneID: Self.zoneID))
        record["pillId"] = pillId
        record["createdAt"] = Date()
        record["deviceName"] = UIDevice.current.name
        record.encryptedValues["text"] = text
        do {
            _ = try await database.save(record)
            return true
        } catch {
            lastPong = "Instruction failed: \(error.localizedDescription)"
            return false
        }
    }

    /// A Mochi of the Mac: run it, turn it on or off, open its PR / post its review, or drop it.
    func sendMochiCommand(_ action: MochiCommandAction, mochi: String, proposal t: String? = nil, value: String? = nil) async -> Bool {
        guard !isDemo else { return true }
        let record = CKRecord(recordType: MochiCommand.recordType,
                              recordID: CKRecord.ID(recordName: "mochi-command-\(UUID().uuidString)", zoneID: Self.zoneID))
        record["mochiId"] = mochi
        record["action"] = action.rawValue
        if let t { record["t"] = t }
        // a time, a date, a mission or the Mochis of a plan: encrypted like the rest
        if let value { record.encryptedValues["value"] = value }
        record["createdAt"] = Date()
        record["deviceName"] = UIDevice.current.name
        do {
            _ = try await database.save(record)
            return true
        } catch {
            lastPong = "Mochi command failed: \(error.localizedDescription)"
            return false
        }
    }

    /// A new task for the agent of your choice, in one of the folders the Mac published.
    /// Returns the task id, or nil when iCloud refused it.
    func sendTask(_ text: String, agent: PhoneAgent, project: MacAgents.Project,
                  continuing previous: String? = nil) async -> String? {
        if isDemo { return await Demo.task(text, agent: agent, project: project, link: self) }
        let taskId = UUID().uuidString
        let record = CKRecord(recordType: "Instruction",
                              recordID: CKRecord.ID(recordName: "instruction-\(taskId)", zoneID: Self.zoneID))
        record["pillId"] = agent.pillId
        record["agent"] = agent.rawValue
        record["taskId"] = taskId
        // "Allow and continue": the Mac allows only what it reported as turned down for that task.
        if let previous { record["continueTask"] = previous }
        record["createdAt"] = Date()
        record["deviceName"] = UIDevice.current.name
        record.encryptedValues["text"] = text
        record.encryptedValues["project"] = project.path
        do {
            _ = try await database.save(record)
            return taskId
        } catch {
            lastPong = "Task failed: \(error.localizedDescription)"
            return nil
        }
    }

    // MARK: Decisions (step 7)

    /// Decisions taken on this iPhone, newest first.
    var history: [DecisionLog] = DecisionLog.load()

    /// Set when the user taps "Review" on an approval notification.
    var reviewFingerprint: String?
    /// Set when it's time to ask for an App Store review (HomeView asks, then clears it).
    var askForAppReview = false
    /// When the notification of the request under review arrived: a request older than the
    /// Mac's 2-minute wait has expired rather than been answered.
    var reviewSince: Date?

    /// Sends allow / deny for one exact request. The Mac applies it only if the
    /// fingerprint still matches the request it is waiting on.
    func decide(_ decision: Decision, fingerprint: String, pillId: String, summary: String) async -> Bool {
        if isDemo {
            return await Demo.decide(decision, fingerprint: fingerprint, pillId: pillId, summary: summary, link: self)
        }
        // A request of the PC goes back over the Wi-Fi.
        if PCLink.shared.owns(fingerprint) {
            guard PCLink.shared.decide(decision, fingerprint: fingerprint) else {
                lastPong = PCLink.shared.problem
                return false
            }
            logDecision(decision, pillId: pillId, summary: summary)
            return true
        }
        // Named after the request: the Mac reads this one record instead of scanning the zone.
        let record = CKRecord(recordType: "Decision",
                              recordID: CKRecord.ID(recordName: PhoneReply.decisionName(fingerprint), zoneID: Self.zoneID))
        record["fingerprint"] = fingerprint
        record["pillId"] = pillId
        record["decision"] = decision.rawValue
        record["decidedAt"] = Date()
        record["deviceName"] = UIDevice.current.name
        do {
            // .allKeys: a second tap, or a decision left from the same command earlier, is replaced.
            let (saved, _) = try await database.modifyRecords(saving: [record], deleting: [], savePolicy: .allKeys)
            if case .failure(let error)? = saved[record.recordID] { throw error }
            logDecision(decision, pillId: pillId, summary: summary)
            return true
        } catch {
            lastPong = "Decision failed: \(error.localizedDescription)"
            return false
        }
    }

    private func logDecision(_ decision: Decision, pillId: String, summary: String) {
        history.insert(DecisionLog(decision: decision, pillId: pillId, summary: summary, date: .now), at: 0)
        history = Array(history.prefix(50))
        DecisionLog.save(history)
        recordJournal()
        // A few decisions sent from the phone: a good moment to ask for a review (ReviewPolicy).
        if ReviewPolicy.note(needed: ReviewPolicy.phoneMoments) { askForAppReview = true }
    }

    /// The PC's sessions changed (PCLink): what follows the sessions follows them too.
    func pcSessionsChanged() {
        guard !isDemo else { return }
        BotanBridge.shared.sessionsChanged()
        LiveActivityLink.shared.sessionsChanged(sessions)
        sharePendingApprovals()
        updateWidgets()
    }

    /// Allow from the Live Activity or a notification, without opening the app
    /// (the iPhone was unlocked by its owner: iOS asks for it first).
    func allowFromOutside(fingerprint: String, pillId: String, from place: String) async -> Bool {
        noteICloudAlert(fingerprint)
        let command = sessions.first { $0.approvalFingerprint == fingerprint }?.approvalCommand ?? ""
        let summary = command.isEmpty ? "Allowed from \(place)" : String(command.prefix(200))
        let sent = await decide(.allow, fingerprint: fingerprint, pillId: pillId, summary: summary)
        if sent { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [Self.approvalNotificationID(fingerprint)]) }
        return sent
    }

    /// Hands the sessions to the widgets and asks them to redraw.
    private func updateWidgets() {
        SharedSessions.save(sessions.map(\.shared) + services.values.map(\.shared))
        WidgetCenter.shared.reloadAllTimelines()
        ControlCenter.shared.reloadAllControls()
    }

    /// Writes a Pong linked to the latest Ping.
    func sendPong() async {
        guard let ping = pings.first else { return }
        let record = CKRecord(recordType: "Pong",
                              recordID: CKRecord.ID(recordName: UUID().uuidString, zoneID: Self.zoneID))
        let repliedAt = Date()
        record["ping"] = CKRecord.Reference(recordID: ping.id, action: .none)
        record["pingSentAt"] = ping.sentAt
        record["repliedAt"] = repliedAt
        record["deviceName"] = UIDevice.current.name
        record.encryptedValues["message"] = "pong for \"\(ping.message)\""
        do {
            _ = try await database.save(record)
            lastPong = String(format: "Pong saved in %.1f s", Date().timeIntervalSince(repliedAt))
        } catch let error as CKError where error.code == .zoneNotFound {
            status = .zoneMissing
        } catch {
            lastPong = "Pong failed: \(error.localizedDescription)"
        }
    }

    private func describe(_ status: CKAccountStatus) -> String {
        switch status {
        case .available: "available"
        case .noAccount: "No iCloud account on this iPhone."
        case .restricted: "iCloud is restricted on this iPhone."
        case .couldNotDetermine: "Couldn't check the iCloud account."
        case .temporarilyUnavailable: "iCloud is temporarily unavailable."
        @unknown default: "Unknown iCloud status."
        }
    }
}
