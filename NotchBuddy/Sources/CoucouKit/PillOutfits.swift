import Foundation

/// An outfit of the user's own for each pill's Mochi (pill ID → `Outfit` raw value).
///
/// Like `PillColors`, this holds only what the user changed: an empty preference
/// leaves every pill's Mochi bare, as it always was.
enum PillOutfits {
    static let key = "pillOutfits"

    /// What a pill's Mochi can wear (not "auto": the seasons are the main Mochi's).
    static var choices: [Outfit] { Outfit.allCases.filter { $0 != .auto } }

    /// A stored preference → pill ID → outfit. Unknown outfits and bare entries are left out.
    static func parsed(_ raw: Any?) -> [String: Outfit] {
        guard let entries = raw as? [String: Any] else { return [:] }
        var outfits: [String: Outfit] = [:]
        for (id, value) in entries {
            guard !id.isEmpty, let name = value as? String, let outfit = Outfit(rawValue: name),
                  outfit != .none, outfit != .auto else { continue }
            outfits[id] = outfit
        }
        return outfits
    }

    static var stored: [String: Outfit] {
        get { parsed(UserDefaults.standard.dictionary(forKey: key)) }
        set {
            let raw = newValue.filter { $0.value != .none && $0.value != .auto }.mapValues(\.rawValue)
            if raw.isEmpty {
                UserDefaults.standard.removeObject(forKey: key)
            } else {
                UserDefaults.standard.set(raw, forKey: key)
            }
        }
    }
}
