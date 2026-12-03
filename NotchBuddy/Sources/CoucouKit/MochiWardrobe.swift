import Foundation

enum Outfit: String, CaseIterable {
    case auto, none, partyHat, beanie, crown, sunglasses, roundGlasses,
         bow, scarf, witchHat, pumpkin, santaHat, bunnyEars,
         // the ready-made Mochis' outfits
         headlamp, hardHat, monocle, knightHelm, deerstalker, captainHat, headset, aviator, gardenHat

    var displayName: String {
        switch self {
        case .auto:         return String(localized: "Auto (seasons)")
        case .none:         return String(localized: "None")
        case .partyHat:     return String(localized: "Party hat")
        case .beanie:       return String(localized: "Beanie")
        case .crown:        return String(localized: "Crown")
        case .sunglasses:   return String(localized: "Sunglasses")
        case .roundGlasses: return String(localized: "Round glasses")
        case .bow:          return String(localized: "Bow")
        case .scarf:        return String(localized: "Scarf")
        case .witchHat:     return String(localized: "Witch hat")
        case .pumpkin:      return String(localized: "Pumpkin")
        case .santaHat:     return String(localized: "Santa hat")
        case .bunnyEars:    return String(localized: "Bunny ears")
        case .headlamp:     return String(localized: "Headlamp")
        case .hardHat:      return String(localized: "Hard hat")
        case .monocle:      return String(localized: "Monocle")
        case .knightHelm:   return String(localized: "Knight helm")
        case .deerstalker:  return String(localized: "Deerstalker")
        case .captainHat:   return String(localized: "Captain hat")
        case .headset:      return String(localized: "Headset")
        case .aviator:      return String(localized: "Aviator cap")
        case .gardenHat:     return String(localized: "Straw hat")
        }
    }

    // Returns the seasonal outfit for the given date (user's local calendar).
    // Priority: partyHat > santaHat > witchHat > bunnyEars > sunglasses > none
    static func seasonal(for date: Date, calendar: Calendar) -> Outfit {
        let day   = calendar.component(.day,   from: date)
        let month = calendar.component(.month, from: date)
        let year  = calendar.component(.year,  from: date)

        // Dec 31 – Jan 2 → party hat
        if (month == 12 && day == 31) || (month == 1 && day <= 2) { return .partyHat }

        // Dec 1–26 → santa hat
        if month == 12 && day <= 26 { return .santaHat }

        // Oct 1 – Nov 1 → witch hat
        if month == 10 || (month == 11 && day == 1) { return .witchHat }

        // Easter −2 / +1 → bunny ears (Meeus/Jones/Butcher algorithm)
        let (eMonth, eDay) = easterDate(year: year)
        let eComps         = DateComponents(year: year, month: eMonth, day: eDay)
        if let easterDate  = calendar.date(from: eComps) {
            let delta = calendar.dateComponents([.day], from: easterDate, to: date).day ?? 0
            if delta >= -2 && delta <= 1 { return .bunnyEars }
        }

        // Jun 21 – Aug 31 → sunglasses
        if (month == 6 && day >= 21) || month == 7 || month == 8 { return .sunglasses }

        return .none
    }

    // If selection == .auto → seasonal; otherwise selection itself.
    static func resolved(selection: Outfit, date: Date, calendar: Calendar) -> Outfit {
        selection == .auto ? seasonal(for: date, calendar: calendar) : selection
    }

    // UserDefaults key "mochiOutfit", default "auto", unknown value → .auto
    static var stored: Outfit {
        get {
            let raw = UserDefaults.standard.string(forKey: "mochiOutfit") ?? "auto"
            return Outfit(rawValue: raw) ?? .auto
        }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: "mochiOutfit")
        }
    }
}

// Meeus/Jones/Butcher algorithm — returns (month, day) of Easter Sunday for the given year.
private func easterDate(year: Int) -> (Int, Int) {
    let a = year % 19
    let b = year / 100
    let c = year % 100
    let d = b / 4
    let e = b % 4
    let f = (b + 8) / 25
    let g = (b - f + 1) / 3
    let h = (19 * a + b - d - g + 15) % 30
    let i = c / 4
    let k = c % 4
    let l = (32 + 2 * e + 2 * i - h - k) % 7
    let m = (a + 11 * h + 22 * l) / 451
    let month = (h + l - 7 * m + 114) / 31
    let day   = (h + l - 7 * m + 114) % 31 + 1
    return (month, day)
}


// MARK: - A Mochis agent's outfit, composed

extension Outfit {
    /// What a Mochi wears on its face or neck: it goes with a hat ("captainHat+sunglasses").
    static let faceItems: [Outfit] = [.sunglasses, .roundGlasses, .monocle, .scarf, .bow]

    var isFace: Bool { Self.faceItems.contains(self) }

    /// A Mochis agent's outfit as brain keeps it: one outfit, or a hat and a face accessory
    /// joined by "+". Unknown names are left out.
    static func mochiParts(_ raw: String) -> (head: Outfit, face: Outfit) {
        var head = Outfit.none, face = Outfit.none
        for part in raw.split(separator: "+") {
            guard let o = Outfit(rawValue: String(part)), o != .auto, o != .none else { continue }
            if o.isFace { if face == .none { face = o } } else if head == .none { head = o }
        }
        return (head, face)
    }

    /// The other way: a hat and a face accessory, as one name for brain.
    static func mochiRaw(head: Outfit, face: Outfit) -> String {
        switch (head == .none, face == .none) {
        case (true, true):   return Outfit.none.rawValue
        case (false, true):  return head.rawValue
        case (true, false):  return face.rawValue
        case (false, false): return "\(head.rawValue)+\(face.rawValue)"
        }
    }
}
