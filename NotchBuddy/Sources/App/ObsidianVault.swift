import Foundation

/// What the Obsidian pill needs to know about the user's vault, read from Obsidian's own files.
/// Foundation only, so the rules are tested alone (scripts/test-obsidian.sh).
///
/// - Obsidian lists its vaults in ~/Library/Application Support/obsidian/obsidian.json
///   ({"vaults": {id: {"path": "...", "ts": <ms>, "open": true}}}): the open one wins, else the
///   last one used.
/// - The Daily notes core plugin keeps its folder and its date format (Moment.js tokens) in
///   <vault>/.obsidian/daily-notes.json. Without it, Obsidian's defaults: the vault root and
///   YYYY-MM-DD.
enum ObsidianVault {
    static let pillId = "integration_obsidian"

    struct Vault: Equatable {
        let path: String
        var name: String { (path as NSString).lastPathComponent }
    }

    struct DailyNotes: Equatable {
        var folder: String = ""
        var format: String = "YYYY-MM-DD"
        /// The note a new daily note starts from, relative to the vault ("Templates/Journal.md").
        var template: String? = nil
    }

    /// Where Obsidian keeps its list of vaults.
    static var configURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/obsidian/obsidian.json")
    }

    /// The vault to show: the one open in Obsidian, else the last one used.
    static func pickVault(fromConfig data: Data) -> Vault? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let vaults = root["vaults"] as? [String: Any] else { return nil }
        let entries: [(path: String, ts: Double, open: Bool)] = vaults.values.compactMap {
            guard let v = $0 as? [String: Any], let path = v["path"] as? String, !path.isEmpty else { return nil }
            return (path, (v["ts"] as? NSNumber)?.doubleValue ?? 0, (v["open"] as? Bool) ?? false)
        }
        let best = entries.max { ($0.open ? 1 : 0, $0.ts) < ($1.open ? 1 : 0, $1.ts) }
        return best.map { Vault(path: $0.path) }
    }

    /// The Daily notes settings, or Obsidian's defaults when the file is missing or blank.
    static func dailyNotes(fromConfig data: Data?) -> DailyNotes {
        var settings = DailyNotes()
        guard let data, let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return settings }
        if let folder = root["folder"] as? String {
            settings.folder = folder.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        }
        if let format = root["format"] as? String, !format.trimmingCharacters(in: .whitespaces).isEmpty {
            settings.format = format
        }
        if let template = root["template"] as? String {
            let clean = template.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
            if !clean.isEmpty { settings.template = clean.hasSuffix(".md") ? clean : clean + ".md" }
        }
        return settings
    }

    /// A template's text with Obsidian's variables filled in, as the Daily notes plugin does:
    /// {{title}}, {{date}}, {{time}} and {{date:FORMAT}} / {{time:FORMAT}} with Moment.js tokens.
    static func fillTemplate(_ text: String, title: String, date: Date, calendar: Calendar = .current) -> String {
        func formatted(_ moment: String) -> String {
            let f = DateFormatter()
            f.calendar = calendar
            f.timeZone = calendar.timeZone
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = dateFormat(fromMoment: moment)
            return f.string(from: date)
        }
        var out = text.replacingOccurrences(of: "{{title}}", with: title)
        let pattern = try! NSRegularExpression(pattern: #"\{\{\s*(date|time)\s*(?::([^}]*))?\}\}"#)
        for match in pattern.matches(in: out, range: NSRange(out.startIndex..., in: out)).reversed() {
            guard let whole = Range(match.range, in: out), let kind = Range(match.range(at: 1), in: out) else { continue }
            let custom = Range(match.range(at: 2), in: out).map { String(out[$0]).trimmingCharacters(in: .whitespaces) }
            let moment = custom.flatMap { $0.isEmpty ? nil : $0 } ?? (out[kind] == "date" ? "YYYY-MM-DD" : "HH:mm")
            out.replaceSubrange(whole, with: formatted(moment))
        }
        return out
    }

    /// Moment.js date tokens (what Obsidian uses) to a DateFormatter pattern. Text in [brackets]
    /// stays as it is; other letters are quoted so DateFormatter never reads them as fields.
    static func dateFormat(fromMoment moment: String) -> String {
        let tokens: [(String, String)] = [
            ("YYYY", "yyyy"), ("YY", "yy"), ("MMMM", "MMMM"), ("MMM", "MMM"), ("MM", "MM"), ("M", "M"),
            ("DDDD", "DDD"), ("DD", "dd"), ("Do", "d"), ("D", "d"), ("dddd", "EEEE"), ("ddd", "EEE"),
            ("ww", "ww"), ("w", "w"), ("HH", "HH"), ("H", "H"), ("mm", "mm"), ("ss", "ss"),
        ]
        var out = "", literal = ""
        let chars = Array(moment)
        var i = 0
        func flush() {
            if !literal.isEmpty { out += "'" + literal.replacingOccurrences(of: "'", with: "''") + "'"; literal = "" }
        }
        while i < chars.count {
            if chars[i] == "[", let close = chars[i...].firstIndex(of: "]") {
                literal += String(chars[(i + 1)..<close]); i = close + 1; continue
            }
            if let (token, pattern) = tokens.first(where: { t in
                i + t.0.count <= chars.count && String(chars[i..<(i + t.0.count)]) == t.0
            }) {
                flush(); out += pattern; i += token.count; continue
            }
            if chars[i].isLetter { literal.append(chars[i]) } else { flush(); out.append(chars[i] == "'" ? "''" : String(chars[i])) }
            i += 1
        }
        flush()
        return out
    }

    /// Today's daily note, relative to the vault ("04-Journal/2026-12-07.md").
    static func dailyNotePath(_ settings: DailyNotes, date: Date, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = dateFormat(fromMoment: settings.format)
        let name = f.string(from: date) + ".md"
        return settings.folder.isEmpty ? name : settings.folder + "/" + name
    }

    /// The line a capture adds to the daily note: "- 14:05 the idea". nil for blank text.
    static func captureLine(_ text: String, date: Date, calendar: Calendar = .current) -> String? {
        let clean = text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard !clean.isEmpty else { return nil }
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "- %02d:%02d %@", parts.hour ?? 0, parts.minute ?? 0, clean)
    }

    /// What to write to add a line at the end of a note, whatever its last character.
    static func appending(_ line: String, to existing: String) -> String {
        if existing.isEmpty { return line + "\n" }
        return (existing.hasSuffix("\n") ? "" : "\n") + line + "\n"
    }

    /// A note's name as Obsidian shows it: the file name without ".md".
    static func title(ofRelativePath path: String) -> String {
        let name = (path as NSString).lastPathComponent
        return name.hasSuffix(".md") ? String(name.dropLast(3)) : name
    }

    /// Hidden folders (.obsidian, .trash, .git…) and Obsidian's own trash are not notes.
    static func isNote(relativePath path: String) -> Bool {
        guard path.lowercased().hasSuffix(".md") else { return false }
        return !path.split(separator: "/").contains { $0.hasPrefix(".") }
    }

    /// The obsidian:// link that opens a note in its vault.
    static func openURL(vault: Vault, relativePath: String?) -> URL? {
        var parts = URLComponents()
        parts.scheme = "obsidian"
        parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "vault", value: vault.name)]
        if let relativePath {
            parts.queryItems?.append(URLQueryItem(name: "file", value: String(relativePath.dropLast(relativePath.hasSuffix(".md") ? 3 : 0))))
        }
        return parts.url
    }
}
