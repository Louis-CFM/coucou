import SwiftUI

/// The Obsidian pill's card: the vault and today's note, a field to jot a line into it, and the
/// last notes edited. A click on a note opens it in Obsidian.
struct ObsidianCardView: View {
    @ObservedObject private var obsidian = ObsidianController.shared
    @State private var draft = ""
    @FocusState private var focused: Bool

    private var accent: Color {
        Color(hex: PillCatalog.definition(for: ObsidianController.pillId)?.color ?? "#8B6CEF")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.top, 6)
                .padding(.leading, 108)
                .padding(.trailing, 36)
            if obsidian.vault == nil {
                Text(obsidian.loaded
                     ? String(localized: "obsidian.no-vault", defaultValue: "No Obsidian vault found. Open one in Obsidian.")
                     : String(localized: "Loading…"))
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#8E939C"))
                    .padding(.top, 6)
                    .padding(.leading, 108)
                    .padding(.trailing, 16)
            } else {
                capture
                    .padding(.top, 6)
                    .padding(.leading, 108)
                    .padding(.trailing, 12)
                notes
                    .padding(.top, 5)
                    .padding(.leading, 108)
                    .padding(.trailing, 12)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onAppear { obsidian.refresh() }
    }

    private var header: some View {
        HStack(spacing: 6) {
            Circle().fill(accent).frame(width: 7, height: 7)
            Text(verbatim: obsidian.vault?.name ?? "Obsidian")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(Color(hex: "#F5F6F8"))
                .lineLimit(1)
            if obsidian.vault != nil {
                Button { obsidian.open(obsidian.todayPath) } label: {
                    Text(obsidian.todayExists
                         ? String(localized: "obsidian.today", defaultValue: "Today's note")
                         : String(localized: "obsidian.today.none", defaultValue: "No note today yet"))
                        .font(.system(size: 11))
                        .foregroundColor(Color(hex: obsidian.todayExists ? "#C5C8CD" : "#8E939C"))
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
                .disabled(!obsidian.todayExists)
                .help(obsidian.todayPath)
            }
            Spacer(minLength: 2)
        }
    }

    private var capture: some View {
        HStack(spacing: 6) {
            TextField(String(localized: "obsidian.capture.placeholder", defaultValue: "Jot something into today's note"),
                      text: $draft)
                .textFieldStyle(.plain)
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "#F5F6F8"))
                .focused($focused)
                .onSubmit(save)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Color.white.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(accent.opacity(focused ? 0.6 : 0.18), lineWidth: 1))
            if let notice = obsidian.notice {
                Text(notice)
                    .font(.system(size: 10))
                    .foregroundColor(accent)
                    .lineLimit(1)
                    .fixedSize()
                    .transition(.opacity)
            } else {
                Button(String(localized: "obsidian.capture.add", defaultValue: "Add"), action: save)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(accent.opacity(draft.trimmingCharacters(in: .whitespaces).isEmpty ? 0.4 : 0.9))
                    .buttonStyle(.plain)
                    .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .animation(.easeOut(duration: 0.15), value: obsidian.notice)
    }

    @ViewBuilder
    private var notes: some View {
        if obsidian.recent.isEmpty {
            Text(obsidian.loaded ? String(localized: "obsidian.empty", defaultValue: "No notes yet")
                                 : String(localized: "Loading…"))
                .font(.system(size: 11))
                .foregroundColor(Color(hex: "#6B7079"))
                .padding(.leading, 4)
        } else {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(obsidian.recent.prefix(3)) { note in
                    Button { obsidian.open(note.path) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 9))
                                .foregroundColor(accent.opacity(0.8))
                            Text(verbatim: note.title)
                                .font(.system(size: 11))
                                .foregroundColor(Color(hex: "#E5E7EB"))
                                .lineLimit(1).truncationMode(.tail)
                            Spacer(minLength: 4)
                            Text(note.modified, format: .relative(presentation: .named))
                                .font(.system(size: 10))
                                .foregroundColor(Color(hex: "#6B7079"))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 4).padding(.vertical, 2)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(note.path)
                }
            }
        }
    }

    private func save() {
        if obsidian.capture(draft) { draft = "" }
    }
}
