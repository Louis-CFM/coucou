#if !APPSTORE
import Foundation

/// Links that open a page of the Coucou window, from the website or a README:
/// `coucou://plans`, `coucou://cloud`, `coucou://mochis`, `coucou://hire`.
/// A link only ever opens a page: it never changes a setting, runs a Mochi or sends anything.
enum CoucouLink {
    static let scheme = "coucou"

    /// The page a link opens, or nil when it isn't one of Coucou's links.
    static func page(for url: URL) -> HubPage? {
        guard url.scheme?.lowercased() == scheme else { return nil }
        // coucou://plans and coucou:plans both name the page.
        let name = (url.host ?? url.path).trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        switch name {
        case "plans", "offers", "pricing": return .plans
        case "cloud":                      return .mochisCloud
        case "mochis", "team", "hire":     return .mochisTeam
        case "results":                    return .mochisResults
        case "memory":                     return .memorySearch
        default:                           return nil
        }
    }
}
#endif
