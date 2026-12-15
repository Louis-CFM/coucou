import Foundation

// MARK: - What you can tell a Mochi in a sentence
//
// "passe à 2 h du matin", "every day at 7:30", "mets-toi en pause cette semaine", "pause until
// Monday": read the same way in Botan's chat on the iPhone, on Telegram, on WhatsApp and in the
// notch. The Mac then changes the Mochi through brain (`mochi schedule`, `mochi snooze`).

enum MochiPhrases {
    /// Lower case, no accents, the iPhone's ’ as ', spaces around.
    static func folded(_ text: String) -> String {
        " " + text.lowercased().folding(options: .diacriticInsensitive, locale: nil)
            .replacingOccurrences(of: "\u{2019}", with: "'")
            .trimmingCharacters(in: CharacterSet(charactersIn: " .!")) + " "
    }

    /// A new time to wake up at, when the sentence asks for one: "passe à 2 h", "à 14h30
    /// désormais", "every day at 7am", "move to 02:00", "réveille-toi à midi".
    static func newTime(in text: String) -> (hour: Int, minute: Int)? {
        let t = folded(text)
        let asks = [" passe a ", " passe-toi a ", " change ", " deplace", " decale", " reveille-toi a ", " lance-toi a ",
                    " tous les jours a ", " chaque jour a ", " desormais", " dorenavant", " maintenant a ",
                    " move to ", " move it to ", " switch to ", " every day at ", " wake up at ", " run at ", " from now on",
                    " instead", " plutot a "]
        guard asks.contains(where: { t.contains($0) }) else { return nil }
        return time(in: t)
    }

    /// The first time of day in the sentence: "2 h", "2h30", "14:30", "7am", "9 pm", "midi", "minuit".
    static func time(in text: String) -> (hour: Int, minute: Int)? {
        let t = folded(text)
        if t.contains(" midi ") || t.contains(" noon ") { return (12, 0) }
        if t.contains(" minuit ") || t.contains(" midnight ") { return (0, 0) }
        let patterns = [
            #"(\d{1,2})\s*(?:h|:)\s*(\d{2})?(?:\s*(am|pm|du matin|du soir|de l'apres-midi))?"#,
            #"(\d{1,2})()\s*(am|pm)"#,
        ]
        for p in patterns {
            guard let re = try? NSRegularExpression(pattern: p),
                  let m = re.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) else { continue }
            func group(_ i: Int) -> String? {
                guard let r = Range(m.range(at: i), in: t) else { return nil }
                let s = String(t[r])
                return s.isEmpty ? nil : s
            }
            guard var h = group(1).flatMap(Int.init) else { continue }
            let min = group(2).flatMap(Int.init) ?? 0
            let half = group(3)
            if half == "pm" || half == "du soir" || half == "de l'apres-midi", h < 12 { h += 12 }
            if half == "am", h == 12 { h = 0 }
            guard (0...23).contains(h), (0...59).contains(min) else { return nil }
            return (h, min)
        }
        return nil
    }

    /// Until when it should sleep, when the sentence asks for a pause with a length: "pause cette
    /// semaine", "dors jusqu'à demain", "pause 3 jours", "sleep for a week", "pause until monday".
    /// Nil for a plain "pause" (turned off until woken).
    static func snoozeUntil(in text: String, now: Date = Date(), calendar: Calendar = .current) -> Date? {
        let t = folded(text)
        let pauses = [" pause", " dors", " repose-toi", " stop", " arrete", " sleep", " off ", " rest ", " vacances", " break"]
        guard pauses.contains(where: { t.contains($0) }) else { return nil }
        let today = calendar.startOfDay(for: now)
        func days(_ n: Int) -> Date? { calendar.date(byAdding: .day, value: n, to: today) }
        func nextWeekday(_ w: Int) -> Date? {
            calendar.nextDate(after: now, matching: DateComponents(weekday: w), matchingPolicy: .nextTime)
        }
        if t.contains(" cette semaine ") || t.contains(" this week ") || t.contains(" ce week-end ") || t.contains(" this weekend ")
            || t.contains(" jusqu'a la semaine prochaine ") || t.contains(" until next week ") {
            return nextWeekday(2)
        }
        if t.contains(" demain ") || t.contains(" tomorrow ") { return days(1) }
        if t.contains(" aujourd'hui ") || t.contains(" today ") || t.contains(" ce soir ") || t.contains(" tonight ") { return days(1) }
        if t.contains(" une semaine ") || t.contains(" a week ") || t.contains(" 1 semaine ") || t.contains(" 1 week ") { return days(7) }
        if t.contains(" un mois ") || t.contains(" a month ") { return calendar.date(byAdding: .month, value: 1, to: today) }
        if let re = try? NSRegularExpression(pattern: #"(\d{1,2})\s*(jours?|days?|semaines?|weeks?)"#),
           let m = re.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)),
           let nr = Range(m.range(at: 1), in: t), let n = Int(t[nr]), let ur = Range(m.range(at: 2), in: t) {
            let unit = String(t[ur])
            return days(unit.hasPrefix("s") || unit.hasPrefix("w") ? n * 7 : n)
        }
        let weekdays: [(String, Int)] = [
            ("dimanche", 1), ("lundi", 2), ("mardi", 3), ("mercredi", 4), ("jeudi", 5), ("vendredi", 6), ("samedi", 7),
            ("sunday", 1), ("monday", 2), ("tuesday", 3), ("wednesday", 4), ("thursday", 5), ("friday", 6), ("saturday", 7),
        ]
        for (name, w) in weekdays where t.contains(" \(name) ") { return nextWeekday(w) }
        return nil
    }

    /// "HH:MM" for brain.
    static func hhmm(_ time: (hour: Int, minute: Int)) -> String {
        String(format: "%02d:%02d", time.hour, time.minute)
    }
}
