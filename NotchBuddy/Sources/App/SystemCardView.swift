import SwiftUI

/// The System pill's card: processor, memory and battery, with the apps working hardest.
/// Same layout as the other service cards (header right of Mochi, compact rows under it).
struct SystemCardView: View {
    @ObservedObject private var vitals = MachineVitals.shared

    private let accent = Color(hex: "#A3E635")

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Circle().fill(accent).frame(width: 7, height: 7)
                Text("System")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(Color(hex: "#F5F6F8"))
                if let s = vitals.stats, !s.top.isEmpty {
                    Text(s.top.joined(separator: ", "))
                        .font(.system(size: 11))
                        .foregroundColor(Color(hex: "#8E939C"))
                        .lineLimit(1).truncationMode(.tail)
                }
            }
            .padding(.top, 6)
            .padding(.leading, 108)
            .padding(.trailing, 36)

            if let s = vitals.stats {
                VStack(alignment: .leading, spacing: 4) {
                    SystemGaugeRow(label: String(localized: "CPU"),
                                   value: s.cpu,
                                   detail: "\(Int((s.cpu * 100).rounded())) %",
                                   color: Self.loadColor(s.cpu))
                    SystemGaugeRow(label: String(localized: "Memory"),
                                   value: s.memoryTotal > 0 ? Double(s.memoryUsed) / Double(s.memoryTotal) : 0,
                                   detail: "\(Self.gigabytes(s.memoryUsed)) / \(Self.gigabytes(s.memoryTotal))",
                                   color: s.memoryPressure >= 1 ? Color(hex: "#F4505E")
                                        : s.memoryPressure > 0 ? Color(hex: "#F59E0B") : accent)
                    if let pct = s.battery {
                        SystemGaugeRow(label: String(localized: "Battery"),
                                       value: Double(pct) / 100,
                                       detail: s.onPower ? "\(pct) % ⚡︎" : "\(pct) %",
                                       color: !s.onPower && pct < 20 ? Color(hex: "#F4505E") : accent)
                    }
                    if s.thermal == .serious || s.thermal == .critical {
                        Text(String(localized: "vitals.hot"))
                            .font(.system(size: 10))
                            .foregroundColor(Color(hex: "#F59E0B"))
                    }
                }
                .padding(.top, 6)
                .padding(.leading, 108)
                .padding(.trailing, 16)
            } else {
                Text(String(localized: "Loading…"))
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#6B7079"))
                    .padding(.top, 6)
                    .padding(.leading, 108)
            }
            Spacer(minLength: 0)
        }
    }

    private static func loadColor(_ v: Double) -> Color {
        v >= 0.85 ? Color(hex: "#F4505E") : v >= 0.6 ? Color(hex: "#F59E0B") : Color(hex: "#A3E635")
    }

    private static func gigabytes(_ bytes: UInt64) -> String {
        String(format: "%.1f GB", Double(bytes) / 1_073_741_824)
    }
}

private struct SystemGaugeRow: View {
    let label: String
    let value: Double
    let detail: String
    let color: Color

    var body: some View {
        HStack(spacing: 6) {
            Text(label)
                .font(.system(size: 10, weight: .medium))
                .foregroundColor(Color(hex: "#9398A1"))
                .frame(width: 50, alignment: .leading)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.08))
                    Capsule().fill(color)
                        .frame(width: max(3, geo.size.width * min(1, max(0, value))))
                        .animation(.easeOut(duration: 0.4), value: value)
                }
            }
            .frame(height: 5)
            Text(detail)
                .font(.system(size: 10))
                .foregroundColor(Color(hex: "#C5C8CD"))
                .monospacedDigit()
                .frame(width: 86, alignment: .trailing)
        }
    }
}
