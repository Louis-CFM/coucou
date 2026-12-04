#if !APPSTORE
import Foundation
import AppKit
import Combine

// MARK: - Music Controller

/// Observes Apple Music state via distributed notifications and drives it over AppleScript.
/// Singleton, @MainActor, GitHub build only.
@MainActor
final class MusicController: ObservableObject {
    static let shared = MusicController()
    nonisolated static let pillId   = "integration_music"
    nonisolated static let bundleId = "com.apple.Music"
    static let accentHex = "#FA2D48"

    @Published var trackTitle: String?
    @Published var artist: String?
    @Published var album: String?
    @Published private(set) var artwork: NSImage?
    @Published private(set) var duration: Double = 0
    @Published private(set) var shuffling = false
    @Published private(set) var repeating = false
    @Published private(set) var volume = 100

    nonisolated private static let grantedKey = "coucou.musicAutomationGranted"

    private var notifTokens: [Any] = []
    private var cancellables = Set<AnyCancellable>()
    private let queue = DispatchQueue(label: "fr.louisraille.coucou.music")

    // Position extrapolated from the last AppleScript read so no timer polls Music
    private var positionAnchor: Double = 0
    private var positionDate = Date()

    // Track key for artwork cache (persistent ID when available, else title|artist|album)
    private var currentTrackKey: String?
    private var artworkCache: [String: NSImage] = [:]
    private var artworkCacheOrder: [String] = []
    private var artworkLoadingKey: String?

    // Coalesce volume drags to one Apple Event every 120 ms
    private var pendingVolume: Int?
    private var volumeTask: Task<Void, Never>?
    private var isInitialized = false

    private var isPillActive: Bool {
        AppState.shared.activeIntegrations.contains(Self.pillId)
    }

    /// Extrapolated playback position in seconds.
    func position(at date: Date) -> Double {
        guard trackTitle != nil else { return 0 }
        let raw = AppState.shared.musicPlaying
            ? positionAnchor + max(0, date.timeIntervalSince(positionDate))
            : positionAnchor
        return duration > 0 ? min(duration, max(0, raw)) : max(0, raw)
    }

    private init() {
        // playerInfo fires whenever Music state changes (play/pause/track change).
        // Extract Sendable values before crossing into @MainActor.
        let tok1 = DistributedNotificationCenter.default().addObserver(
            forName: NSNotification.Name("com.apple.Music.playerInfo"),
            object: nil,
            queue: .main
        ) { [weak self] notif in
            let info        = notif.userInfo
            let playerState = info?["Player State"] as? String
            let name        = info?["Name"]          as? String
            let artist      = info?["Artist"]        as? String
            let album       = info?["Album"]         as? String
            let totalTimeMs = (info?["Total Time"]   as? NSNumber)?.doubleValue
            let persistentId = (info?["PersistentID"] as? NSNumber)?.stringValue
            Task { @MainActor [weak self] in
                self?.handlePlayerInfo(
                    playerState: playerState,
                    name: name,
                    artist: artist,
                    album: album,
                    totalTimeMs: totalTimeMs,
                    persistentId: persistentId
                )
            }
        }
        notifTokens.append(tok1)

        // Track Music launch — read current state only if granted and pill active
        let tok2 = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didLaunchApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] notif in
            let bundleId = (notif.userInfo?[NSWorkspace.applicationUserInfoKey]
                as? NSRunningApplication)?.bundleIdentifier
            guard bundleId == Self.bundleId else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.isPillActive,
                      UserDefaults.standard.bool(forKey: Self.grantedKey) else { return }
                self.refresh()
            }
        }
        notifTokens.append(tok2)

        // Clear state when Music quits
        let tok3 = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didTerminateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] notif in
            let bundleId = (notif.userInfo?[NSWorkspace.applicationUserInfoKey]
                as? NSRunningApplication)?.bundleIdentifier
            guard bundleId == Self.bundleId else { return }
            Task { @MainActor [weak self] in self?.clearState() }
        }
        notifTokens.append(tok3)

        // Observe activeIntegrations — pill activated → initial read; deactivated → clear
        AppState.shared.$activeIntegrations
            .sink { [weak self] integrations in
                guard let self else { return }
                if integrations.contains(Self.pillId) {
                    if self.isMusicRunning(),
                       UserDefaults.standard.bool(forKey: Self.grantedKey) {
                        self.refresh()
                    }
                } else {
                    self.clearState()
                }
            }
            .store(in: &cancellables)
        isInitialized = true
    }

    // MARK: - Private helpers

    private func isMusicRunning() -> Bool {
        NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == Self.bundleId }
    }

    private func anchor(_ position: Double) {
        positionAnchor = max(0, position)
        positionDate = Date()
    }

    private func setPlaying(_ playing: Bool) {
        let wasPlaying = AppState.shared.musicPlaying
        if playing != wasPlaying {
            anchor(position(at: Date()))
        }
        AppState.shared.musicPlaying = playing
        if isInitialized { CompactNowPlaying.syncLayout() }
        // Reveal only on transition from not-playing → playing
        if playing && !wasPlaying {
            NotificationCenter.default.post(name: .musicReveal, object: nil)
        }
    }

    private static func makeTrackKey(persistentId: String?, title: String?, artist: String?, album: String?) -> String? {
        if let pid = persistentId, !pid.isEmpty { return pid }
        let parts = [title ?? "", artist ?? "", album ?? ""]
        guard parts.contains(where: { !$0.isEmpty }) else { return nil }
        return parts.joined(separator: "|")
    }

    // MARK: - Metadata cleaners

    private static func shortTitle(_ raw: String) -> String {
        guard !raw.isEmpty else { return raw }
        var s = raw
        // Cut at first " - "
        if let r = s.range(of: " - ") {
            s = String(s[..<r.lowerBound])
        }
        // Strip trailing (...) or [...] groups repeatedly
        var changed = true
        while changed {
            changed = false
            let t = s.trimmingCharacters(in: .whitespaces)
            guard let last = t.last, (last == ")" || last == "]") else { break }
            let open: Character = last == ")" ? "(" : "["
            if let idx = t.lastIndex(of: open) {
                let candidate = String(t[..<idx]).trimmingCharacters(in: .whitespaces)
                if !candidate.isEmpty { s = candidate; changed = true }
            } else { break }
        }
        let result = s.trimmingCharacters(in: .whitespaces)
        return result.isEmpty ? raw : result
    }

    private static func shortArtist(_ raw: String) -> String {
        guard !raw.isEmpty else { return raw }
        let lower = raw.lowercased()
        for tag in [" feat.", " ft."] {
            if let r = lower.range(of: tag) {
                let result = String(raw[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
                return result.isEmpty ? raw : result
            }
        }
        return raw
    }

    private func handlePlayerInfo(
        playerState: String?,
        name: String?,
        artist inputArtist: String?,
        album inputAlbum: String?,
        totalTimeMs: Double?,
        persistentId: String?
    ) {
        guard isPillActive else { return }

        if playerState == "Stopped" {
            clearState()
            return
        }

        let newTitle  = name.map { Self.shortTitle($0) }.flatMap { $0.isEmpty ? nil : $0 }
        let newArtist = inputArtist.map { Self.shortArtist($0) }.flatMap { $0.isEmpty ? nil : $0 }
        let newAlbum  = inputAlbum.flatMap { $0.isEmpty ? nil : $0 }
        let newKey    = Self.makeTrackKey(persistentId: persistentId, title: newTitle, artist: newArtist, album: newAlbum)
        let changed   = newKey != currentTrackKey

        trackTitle = newTitle
        artist     = newArtist
        album      = newAlbum
        if let ms = totalTimeMs, ms > 0 {
            duration = ms / 1000.0
        }
        if changed {
            currentTrackKey = newKey
            artwork = newKey.flatMap { artworkCache[$0] }
            anchor(0)
        }

        setPlaying(playerState == "Playing")
        syncTaskName()

        if UserDefaults.standard.bool(forKey: Self.grantedKey) {
            refresh()
        } else if artwork == nil, let key = newKey {
            loadArtwork(key: key, title: name ?? "", artist: inputArtist ?? "", album: inputAlbum ?? "", allowAppleScript: false)
        }
    }

    // MARK: - Reading Apple Music

    /// Reads track, position, shuffle, repeat, volume and artwork. Never launches Music.
    /// The first call is what makes macOS ask for Automation.
    func refresh() {
        guard isPillActive, isMusicRunning() else { return }
        Task {
            let result = await runAppleScript("""
                tell application id "com.apple.Music"
                    set ps to player state as string
                    if ps is "stopped" then return {ps}
                    try
                        set tr to current track
                        set tid to persistent ID of tr
                    on error
                        return {"stopped"}
                    end try
                    set n to ""
                    set ar to ""
                    set al to ""
                    set du to 0
                    set pp to 0
                    set sh to false
                    set rp to "off"
                    set sv to 100
                    try
                        set n to name of tr
                    end try
                    try
                        set ar to artist of tr
                    end try
                    try
                        set al to album of tr
                    end try
                    try
                        set du to duration of tr
                    end try
                    try
                        set pp to player position
                    end try
                    try
                        set sh to shuffle enabled
                    end try
                    try
                        set rp to song repeat as string
                    end try
                    try
                        set sv to sound volume
                    end try
                    return {ps, tid, n, ar, al, du, pp, sh, rp, sv}
                end tell
            """)
            guard case .success(let v) = result, let ps = v.first?.text else { return }
            guard isPillActive else { return }
            if ps == "stopped" || v.count < 10 { clearState(); return }

            let rawTitle  = v[2].text
            let rawArtist = v[3].text
            let rawAlbum  = v[4].text
            let newTitle  = rawTitle.isEmpty ? nil : Self.shortTitle(rawTitle)
            let newArtist = rawArtist.isEmpty ? nil : Self.shortArtist(rawArtist)
            let newAlbum  = rawAlbum.isEmpty ? nil : rawAlbum
            let newKey    = Self.makeTrackKey(persistentId: v[1].text, title: newTitle, artist: newArtist, album: newAlbum)

            let changed = newKey != currentTrackKey
            currentTrackKey = newKey
            trackTitle = newTitle
            artist     = newArtist
            album      = newAlbum
            duration   = max(0, v[5].number)
            if changed {
                artwork = newKey.flatMap { artworkCache[$0] }
            }

            anchor(v[6].number)
            setPlaying(ps == "playing")
            shuffling = v[7].flag
            let repeatStr = v[8].text.lowercased()
            repeating = repeatStr == "all" || repeatStr == "one"
            if pendingVolume == nil { volume = min(100, max(0, Int(v[9].number.rounded()))) }
            syncTaskName()

            if artwork == nil, let key = newKey {
                loadArtwork(key: key, title: rawTitle, artist: rawArtist, album: rawAlbum, allowAppleScript: true)
            }
        }
    }

    // MARK: - Artwork

    private func loadArtwork(key: String, title: String, artist: String, album: String, allowAppleScript: Bool) {
        if let cached = artworkCache[key] { artwork = cached; return }
        guard artworkLoadingKey != key else { return }
        artworkLoadingKey = key
        Task {
            defer { if artworkLoadingKey == key { artworkLoadingKey = nil } }
            var loaded: NSImage?
            if allowAppleScript {
                loaded = await fetchAppleScriptArtwork()
            }
            if loaded == nil {
                loaded = await Self.fetchITunesArtwork(title: title, artist: artist, album: album)
            }
            guard let image = loaded else { return }
            cacheArtwork(image, for: key)
            if currentTrackKey == key { artwork = image }
        }
    }

    private func fetchAppleScriptArtwork() async -> NSImage? {
        guard isMusicRunning() else { return nil }
        let data: Data? = await withCheckedContinuation { cont in
            queue.async {
                let source = """
                    tell application id "com.apple.Music"
                        try
                            return raw data of artwork 1 of current track
                        on error
                            return ""
                        end try
                    end tell
                """
                guard let script = NSAppleScript(source: source) else {
                    cont.resume(returning: nil); return
                }
                var errDict: NSDictionary?
                let desc = script.executeAndReturnError(&errDict)
                guard errDict == nil else {
                    cont.resume(returning: nil); return
                }
                let raw = desc.data
                cont.resume(returning: raw.count > 16 ? raw : nil)
            }
        }
        return data.flatMap { NSImage(data: $0) }
    }

    /// Fallback for streamed tracks that don't expose local artwork bytes via AppleScript.
    nonisolated private static func fetchITunesArtwork(title: String, artist: String, album: String) async -> NSImage? {
        let term = [artist, album.isEmpty ? title : album]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard !term.isEmpty else { return nil }
        var comps = URLComponents(string: "https://itunes.apple.com/search")!
        comps.queryItems = [
            URLQueryItem(name: "term", value: term),
            URLQueryItem(name: "entity", value: "song"),
            URLQueryItem(name: "limit", value: "1"),
        ]
        guard let url = comps.url,
              let (data, response) = try? await URLSession.shared.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let results = json["results"] as? [[String: Any]],
              let rawURL = results.first?["artworkUrl100"] as? String else { return nil }
        let hiRes = rawURL.replacingOccurrences(of: "100x100", with: "300x300")
        guard let imageURL = appleArtworkURL(hiRes),
              let (imgData, imgResp) = try? await URLSession.shared.data(from: imageURL),
              (imgResp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return NSImage(data: imgData)
    }

    nonisolated private static func appleArtworkURL(_ string: String) -> URL? {
        guard let url = safeWebURL(string), url.scheme == "https",
              let host = url.host?.lowercased(),
              host.hasSuffix(".mzstatic.com") else { return nil }
        return url
    }

    private func cacheArtwork(_ image: NSImage, for key: String) {
        artworkCache[key] = image
        artworkCacheOrder.removeAll { $0 == key }
        artworkCacheOrder.append(key)
        while artworkCacheOrder.count > 12 {
            artworkCache[artworkCacheOrder.removeFirst()] = nil
        }
    }

    private func clearState() {
        trackTitle = nil
        artist = nil
        album = nil
        artwork = nil
        duration = 0
        currentTrackKey = nil
        AppState.shared.musicPlaying = false
        anchor(0)
        syncTaskName()
        if isInitialized { CompactNowPlaying.syncLayout() }
    }

    private func syncTaskName() {
        guard let idx = AppState.shared.tasks.firstIndex(where: { $0.id == Self.pillId }) else { return }
        let title = trackTitle ?? ""
        AppState.shared.tasks[idx].name = title.isEmpty
            ? (PillCatalog.definition(for: Self.pillId)?.name ?? "Apple Music")
            : title
    }

    // MARK: - Playback controls

    func getVolume() async -> Int? {
        guard isMusicRunning() else { return nil }
        let result = await runAppleScript(#"tell application id "com.apple.Music" to return sound volume"#)
        if case .success(let vals) = result, let first = vals.first {
            let v = Int(first.number.rounded())
            return min(100, max(0, v))
        }
        return nil
    }

    func playPause() {
        guard isMusicRunning() else { return }
        setPlaying(!AppState.shared.musicPlaying)
        command("playpause")
    }

    func play() {
        guard isMusicRunning() else { return }
        Task { await runAppleScript(#"tell application id "com.apple.Music" to play"#) }
    }

    func pause() {
        guard isMusicRunning() else { return }
        Task { await runAppleScript(#"tell application id "com.apple.Music" to pause"#) }
    }

    func nextTrack() {
        guard isMusicRunning() else { return }
        command("next track")
    }

    func previousTrack() {
        guard isMusicRunning() else { return }
        command("back track")
    }

    func seek(to seconds: Double) {
        guard isMusicRunning(), trackTitle != nil else { return }
        let target = min(max(0, seconds), max(0, duration - 1))
        anchor(target)
        command("set player position to \(Int(target.rounded()))", refreshAfter: false)
    }

    func setShuffling(_ on: Bool) {
        guard isMusicRunning() else { return }
        shuffling = on
        command("set shuffle enabled to \(on)", refreshAfter: false)
    }

    func setRepeating(_ on: Bool) {
        guard isMusicRunning() else { return }
        repeating = on
        command("set song repeat to \(on ? "all" : "off")", refreshAfter: false)
    }

    /// Coalesced: a slider drag sends at most one Apple Event every 120 ms.
    func setVolume(_ pct: Int) {
        guard isMusicRunning() else { return }
        let clamped = max(0, min(100, pct))
        volume = clamped
        pendingVolume = clamped
        guard volumeTask == nil else { return }
        volumeTask = Task {
            while let v = pendingVolume {
                pendingVolume = nil
                await runAppleScript(#"tell application id "com.apple.Music" to set sound volume to \#(v)"#)
                try? await Task.sleep(for: .milliseconds(120))
            }
            volumeTask = nil
        }
    }

    func adjustVolume(by delta: Int) {
        setVolume(volume + delta)
    }

    private func command(_ verb: String, refreshAfter: Bool = true) {
        Task {
            let result = await runAppleScript(#"tell application id "com.apple.Music" to \#(verb)"#)
            guard refreshAfter, case .success = result else { return }
            try? await Task.sleep(for: .milliseconds(350))
            refresh()
        }
    }

    func playArtist(_ name: String) async -> Bool {
        let escaped = name
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let result = await runAppleScript("""
            tell application id "com.apple.Music"
                try
                    set tr to (first track of library playlist 1 whose artist contains "\(escaped)")
                    play tr
                    return "ok"
                on error
                    return "notfound"
                end try
            end tell
        """)
        if case .success(let vals) = result, vals.first?.text == "ok" { return true }
        return false
    }

    func playSearch(_ query: String) async -> Bool {
        let escaped = query
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let result = await runAppleScript("""
            tell application id "com.apple.Music"
                try
                    set tr to (first track of library playlist 1 whose name contains "\(escaped)" or artist contains "\(escaped)")
                    play tr
                    return "ok"
                on error
                    return "notfound"
                end try
            end tell
        """)
        if case .success(let vals) = result, vals.first?.text == "ok" { return true }
        return false
    }

    func playPlaylist(_ name: String) async -> Bool {
        let escaped = name
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let result = await runAppleScript(#"tell application id "com.apple.Music" to play playlist "\#(escaped)""#)
        if case .success(_) = result { return true }
        return false
    }

    func openMusic() {
        // openApplication also brings a running Music forward; activate() is ignored on macOS 14+ (see openSpotify).
        NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: "/System/Applications/Music.app"),
                                           configuration: .init(), completionHandler: nil)
    }

    func openAutomationSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation") {
            NSWorkspace.shared.open(url)
        }
    }

    // MARK: - AppleScript runner

    struct ScriptValue: Sendable {
        let text: String
        let number: Double
        let flag: Bool
    }

    enum ScriptResult: Sendable { case success([ScriptValue]), denied, error }

    @discardableResult
    private func runAppleScript(_ source: String) async -> ScriptResult {
        let grantedKey = Self.grantedKey
        let result: ScriptResult = await withCheckedContinuation { cont in
            queue.async {
                guard let script = NSAppleScript(source: source) else {
                    cont.resume(returning: .error); return
                }
                var errDict: NSDictionary?
                let desc = script.executeAndReturnError(&errDict)
                if let errDict {
                    let code = (errDict[NSAppleScript.errorNumber] as? Int) ?? 0
                    cont.resume(returning: code == -1743 ? .denied : .error)
                    return
                }
                // Extract values on this queue before resuming (avoids NSAppleEventDescriptor Sendable issues)
                func value(_ d: NSAppleEventDescriptor?) -> ScriptValue {
                    ScriptValue(text: d?.stringValue ?? "", number: d?.doubleValue ?? 0, flag: d?.booleanValue ?? false)
                }
                let count = desc.numberOfItems
                let values = count > 0 ? (1...count).map { value(desc.atIndex($0)) } : [value(desc)]
                cont.resume(returning: .success(values))
            }
        }
        switch result {
        case .success:
            UserDefaults.standard.set(true, forKey: grantedKey)
            AppState.shared.musicAutomationDenied = false
        case .denied:
            UserDefaults.standard.set(false, forKey: grantedKey)
            AppState.shared.musicAutomationDenied = true
        case .error:
            break
        }
        return result
    }
}
#endif
