import SwiftUI

/// The Apple Calendar pill: a quick look at the day, each event in its calendar's colour.
/// Today by default; Tomorrow and the next 7 days are one click away. For more, Calendar.app.
struct AppleCalendarCardView: View {
    enum Range: String, CaseIterable {
        case today, tomorrow, week
        var label: String {
            switch self {
            case .today:    return String(localized: "Today")
            case .tomorrow: return String(localized: "Tomorrow")
            case .week:     return String(localized: "7 days")
            }
        }
    }

    @ObservedObject private var appState = AppState.shared
    @AppStorage("appleCalendarRange") private var range: Range = .today

    var body: some View {
        // Re-drawn every minute so the current event and the past ones stay right.
        TimelineView(.periodic(from: .now, by: 60)) { context in
            VStack(alignment: .leading, spacing: 0) {
                header(now: context.date)
                    .padding(.top, 6)
                    .padding(.leading, 108)
                    .padding(.trailing, 36)
                content(now: context.date)
                    .padding(.top, 5)
                    .padding(.leading, 108)
                    .padding(.trailing, 12)
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
    }

    // MARK: Header

    private func header(now: Date) -> some View {
        HStack(spacing: 6) {
            Text(headerLabel(now: now))
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: "#F5F6F8"))
                .lineLimit(1)
            Spacer(minLength: 4)
            HStack(spacing: 2) {
                ForEach(Range.allCases, id: \.self) { r in
                    Button { withAnimation(.easeOut(duration: 0.15)) { range = r } } label: {
                        Text(r.label)
                            .font(.system(size: 9.5, weight: range == r ? .semibold : .regular))
                            .foregroundColor(Color(hex: range == r ? "#F5F6F8" : "#8E939C"))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Capsule().fill(Color.white.opacity(range == r ? 0.12 : 0)))
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func headerLabel(now: Date) -> String {
        let cal = Calendar.current
        switch range {
        case .today:    return now.formatted(.dateTime.weekday(.wide).day().month(.wide))
        case .tomorrow: return (cal.date(byAdding: .day, value: 1, to: now) ?? now)
                                .formatted(.dateTime.weekday(.wide).day().month(.wide))
        case .week:     return String(localized: "Next 7 days")
        }
    }

    // MARK: Events

    @ViewBuilder
    private func content(now: Date) -> some View {
        let cal = Calendar.current
        switch range {
        case .today:
            dayList(day: now, now: now)
        case .tomorrow:
            dayList(day: cal.date(byAdding: .day, value: 1, to: now) ?? now, now: now)
        case .week:
            weekList(now: now)
        }
    }

    private func events(on day: Date) -> [AppleCalendarEvent] {
        appState.appleCalendarEvents.filter { $0.occurs(on: day) }
    }

    @ViewBuilder
    private func dayList(day: Date, now: Date) -> some View {
        let list = events(on: day)
        if list.isEmpty {
            Text(String(localized: "Nothing on the calendar"))
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "#6B7079"))
                .padding(.leading, 6)
        } else {
            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 3) {
                        ForEach(list) { e in
                            AppleCalendarEventRow(event: e, now: now, showDay: false).id(e.id)
                        }
                    }
                }
                .frame(maxHeight: 96)
                .onAppear {
                    // Open on what's next, not on what's already over.
                    if let next = list.first(where: { !$0.isAllDay && $0.end > now }) {
                        proxy.scrollTo(next.id, anchor: .top)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func weekList(now: Date) -> some View {
        let cal = Calendar.current
        let days = (0..<7).compactMap { cal.date(byAdding: .day, value: $0, to: cal.startOfDay(for: now)) }
        let filled = days.map { ($0, events(on: $0)) }
                         .filter { !$0.1.isEmpty }
        if filled.isEmpty {
            Text(String(localized: "Nothing on the calendar"))
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "#6B7079"))
                .padding(.leading, 6)
        } else {
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(filled, id: \.0) { day, list in
                        Text(day.formatted(.dateTime.weekday(.abbreviated).day()))
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundColor(Color(hex: "#8E939C"))
                            .padding(.leading, 6).padding(.top, 2)
                        ForEach(list) { e in
                            AppleCalendarEventRow(event: e, now: now, showDay: false)
                        }
                    }
                }
            }
            .frame(maxHeight: 96)
        }
    }
}

/// One event: its calendar's colour bar, the time, the title and where.
private struct AppleCalendarEventRow: View {
    let event: AppleCalendarEvent
    let now: Date
    let showDay: Bool

    private var color: Color { Color(hex: event.colorHex) }
    private var isNow: Bool { !event.isAllDay && event.start <= now && event.end > now }
    private var isPast: Bool { !event.isAllDay && event.end <= now }

    var body: some View {
        Button {
            NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Calendar.app"))
        } label: {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(color)
                    .frame(width: 3, height: 14)
                Text(timeLabel)
                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                    .foregroundColor(isNow ? color : Color(hex: "#9398A1"))
                    .fixedSize()
                Text(event.title)
                    .font(.system(size: 11, weight: isNow ? .semibold : .regular))
                    .foregroundColor(Color(hex: "#E5E7EB"))
                    .lineLimit(1).truncationMode(.tail)
                    .layoutPriority(1)
                if let place = event.location {
                    Text(place)
                        .font(.system(size: 10))
                        .foregroundColor(Color(hex: "#6B7079"))
                        .lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 2)
                if isNow {
                    Text(String(localized: "Now"))
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(color)
                }
            }
            .padding(.horizontal, 6).padding(.vertical, 3)
            .background(color.opacity(isNow ? 0.18 : 0.07))
            .clipShape(RoundedRectangle(cornerRadius: 4))
            .opacity(isPast ? 0.45 : 1)
            .help(event.calendarName)
        }
        .buttonStyle(.plain)
    }

    private var timeLabel: String {
        if event.isAllDay { return String(localized: "All day") }
        let f = Date.FormatStyle().hour(.twoDigits(amPM: .omitted)).minute(.twoDigits)
        return "\(event.start.formatted(f))–\(event.end.formatted(f))"
    }
}
