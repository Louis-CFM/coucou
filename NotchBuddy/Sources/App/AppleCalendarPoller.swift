import AppKit
import EventKit
import Foundation

/// Reads the next 60 days of events from the Mac's own calendars (Calendar.app and every
/// account it syncs: iCloud, Google, Exchange…) through EventKit. Local only: no key, no
/// network. Access is asked only when the user taps Connect on the pill, never at launch.
@MainActor
final class AppleCalendarPoller {
    static let shared = AppleCalendarPoller()
    static let pillId = "integration_applecalendar"

    private let store = EKEventStore()
    private var timer: Timer?
    private var observer: NSObjectProtocol?
    private init() {}

    static var isAuthorized: Bool {
        EKEventStore.authorizationStatus(for: .event) == .fullAccess
    }

    /// True once the user said no (or a profile blocks it): the prompt won't show again,
    /// only System Settings can change it.
    static var isDenied: Bool {
        let s = EKEventStore.authorizationStatus(for: .event)
        return s == .denied || s == .restricted || s == .writeOnly
    }

    func start() {
        guard timer == nil else { return }
        // Calendar.app edits and account syncs post this: refresh right away instead of waiting.
        observer = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged,
                                                          object: store, queue: .main) { _ in
            Task { @MainActor in AppleCalendarPoller.shared.pollNow() }
        }
        timer = Timer.scheduledTimer(withTimeInterval: 300, repeats: true) { _ in
            Task { @MainActor in AppleCalendarPoller.shared.pollNow() }
        }
        timer?.tolerance = 30
        pollNow()
    }

    /// Shows the system prompt (first time only), then loads the events.
    func requestAccess() {
        if Self.isDenied {
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars") {
                NSWorkspace.shared.open(url)
            }
            return
        }
        store.requestFullAccessToEvents { granted, _ in
            Task { @MainActor in
                AppState.shared.setIfChanged(\.appleCalendarError,
                                             granted ? nil : String(localized: "Calendar access not allowed"))
                if granted { AppleCalendarPoller.shared.pollNow() }
            }
        }
    }

    func pollNow() {
        guard !DemoEngine.isPollerPaused, Self.isAuthorized else { return }
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        // Today, tomorrow and the week: the card picks what it shows.
        guard let end = cal.date(byAdding: .day, value: 7, to: today) else { return }
        let predicate = store.predicateForEvents(withStart: today, end: end, calendars: nil)
        let events = store.events(matching: predicate)
            .filter { $0.status != .canceled }
            .sorted { ($0.isAllDay ? 0 : 1, $0.startDate) < ($1.isAllDay ? 0 : 1, $1.startDate) }
            .prefix(300)
            .map(Self.event(from:))
        AppState.shared.setIfChanged(\.appleCalendarError, nil)
        AppState.shared.setIfChanged(\.appleCalendarEvents, Array(events))
        AppState.shared.setIfChanged(\.appleCalendarLoaded, true)
    }

    private static func event(from e: EKEvent) -> AppleCalendarEvent {
        // A repeating event shares its identifier across occurrences: add the start date.
        let id = "\(e.calendarItemIdentifier)|\(e.startDate.timeIntervalSince1970)"
        let location = e.location?.trimmingCharacters(in: .whitespacesAndNewlines)
        return AppleCalendarEvent(id: id,
                                  title: e.title?.isEmpty == false ? e.title! : String(localized: "Event"),
                                  start: e.startDate,
                                  end: e.endDate ?? e.startDate,
                                  isAllDay: e.isAllDay,
                                  calendarName: e.calendar?.title ?? "",
                                  colorHex: hex(e.calendar?.color),
                                  location: location?.isEmpty == false ? location : nil)
    }

    /// The calendar's own colour, as Calendar.app paints it.
    private static func hex(_ color: NSColor?) -> String {
        guard let c = color?.usingColorSpace(.sRGB) else { return "#FF3B30" }
        return String(format: "#%02X%02X%02X",
                      Int((c.redComponent * 255).rounded()),
                      Int((c.greenComponent * 255).rounded()),
                      Int((c.blueComponent * 255).rounded()))
    }
}

/// One event from the Mac's calendars, with its calendar's colour.
struct AppleCalendarEvent: Identifiable, Equatable {
    let id: String
    let title: String
    let start: Date
    let end: Date
    let isAllDay: Bool
    let calendarName: String
    let colorHex: String
    let location: String?

    /// Touches the given day (an all-day or multi-day event counts on each of its days).
    func occurs(on day: Date, calendar: Calendar = .current) -> Bool {
        let dayStart = calendar.startOfDay(for: day)
        guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return false }
        return start < dayEnd && (end > dayStart || (end == start && start >= dayStart))
    }
}
