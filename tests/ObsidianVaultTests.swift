import Foundation

@main @MainActor
enum ObsidianVaultTests {

    static var failures = 0

    static func check<T: Equatable>(_ label: String, _ got: T, _ expected: T) {
        if got == expected {
            print("  ✓ \(label)")
        } else {
            print("  ✗ \(label)")
            print("    got:      \(got)")
            print("    expected: \(expected)")
            failures += 1
        }
    }

    static func main() {
        print("Vaults")
        let two = Data(#"{"vaults":{"a":{"path":"/Users/me/Old","ts":5},"b":{"path":"/Users/me/Brain","ts":3,"open":true}}}"#.utf8)
        check("the open vault wins over a more recent one", ObsidianVault.pickVault(fromConfig: two)?.path, "/Users/me/Brain")
        let closed = Data(#"{"vaults":{"a":{"path":"/Users/me/Old","ts":5},"b":{"path":"/Users/me/New","ts":9}}}"#.utf8)
        check("else the last one used", ObsidianVault.pickVault(fromConfig: closed)?.path, "/Users/me/New")
        check("name is the folder's name", ObsidianVault.pickVault(fromConfig: two)?.name, "Brain")
        check("no vault", ObsidianVault.pickVault(fromConfig: Data(#"{"vaults":{}}"#.utf8)), nil)
        check("not JSON", ObsidianVault.pickVault(fromConfig: Data("nope".utf8)), nil)

        print("Daily notes settings")
        check("defaults without the file", ObsidianVault.dailyNotes(fromConfig: nil), ObsidianVault.DailyNotes())
        let set = ObsidianVault.dailyNotes(fromConfig: Data(#"{"folder":"/04-Journal/","format":"YYYY-MM-DD"}"#.utf8))
        check("folder without slashes", set.folder, "04-Journal")
        let blank = ObsidianVault.dailyNotes(fromConfig: Data(#"{"folder":"","format":""}"#.utf8))
        check("blank format keeps the default", blank.format, "YYYY-MM-DD")

        print("Date formats")
        check("YYYY-MM-DD", ObsidianVault.dateFormat(fromMoment: "YYYY-MM-DD"), "yyyy-MM-dd")
        check("weekday and month names", ObsidianVault.dateFormat(fromMoment: "dddd D MMMM YYYY"), "EEEE d MMMM yyyy")
        check("bracketed text stays", ObsidianVault.dateFormat(fromMoment: "[Week] ww"), "'Week' ww")
        check("folders in the format", ObsidianVault.dateFormat(fromMoment: "YYYY/MM/YYYY-MM-DD"), "yyyy/MM/yyyy-MM-dd")

        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let date = cal.date(from: DateComponents(year: 2026, month: 12, day: 7, hour: 14, minute: 5))!
        print("Daily note path")
        check("in its folder", ObsidianVault.dailyNotePath(.init(folder: "04-Journal", format: "YYYY-MM-DD"), date: date, calendar: cal),
              "04-Journal/2026-12-07.md")
        check("at the root", ObsidianVault.dailyNotePath(.init(), date: date, calendar: cal), "2026-12-07.md")
        check("English names", ObsidianVault.dailyNotePath(.init(folder: "", format: "dddd, MMMM Do"), date: date, calendar: cal),
              "Monday, December 7.md")

        print("Templates")
        let withTemplate = ObsidianVault.dailyNotes(fromConfig: Data(#"{"template":"Templates/Journal"}"#.utf8))
        check("template gets .md", withTemplate.template, "Templates/Journal.md")
        check("no template", ObsidianVault.dailyNotes(fromConfig: Data(#"{"template":""}"#.utf8)).template, nil)
        check("title, date and time", ObsidianVault.fillTemplate("# {{title}}\n{{date}} {{time}}", title: "2026-12-07", date: date, calendar: cal),
              "# 2026-12-07\n2026-12-07 14:05")
        check("custom formats", ObsidianVault.fillTemplate("{{date:dddd D MMMM}} at {{time:HH[h]mm}}", title: "x", date: date, calendar: cal),
              "Monday 7 December at 14h05")
        check("other braces stay", ObsidianVault.fillTemplate("{{tags}}", title: "x", date: date, calendar: cal), "{{tags}}")

        print("Capture")
        check("time and text", ObsidianVault.captureLine("  call the bank ", date: date, calendar: cal), "- 14:05 call the bank")
        check("lines joined", ObsidianVault.captureLine("one\ntwo", date: date, calendar: cal), "- 14:05 one two")
        check("blank is nothing", ObsidianVault.captureLine(" \n ", date: date, calendar: cal), nil)
        check("new note", ObsidianVault.appending("- a", to: ""), "- a\n")
        check("after a newline", ObsidianVault.appending("- a", to: "x\n"), "- a\n")
        check("adds the missing newline", ObsidianVault.appending("- a", to: "x"), "\n- a\n")

        print("Notes")
        check("title", ObsidianVault.title(ofRelativePath: "01-Projects/Coucou.md"), "Coucou")
        check("a note", ObsidianVault.isNote(relativePath: "01-Projects/Coucou.md"), true)
        check("settings are not notes", ObsidianVault.isNote(relativePath: ".obsidian/workspace.md"), false)
        check("trash is not a note", ObsidianVault.isNote(relativePath: "a/.trash/old.md"), false)
        check("a PDF is not a note", ObsidianVault.isNote(relativePath: "a/file.pdf"), false)
        let url = ObsidianVault.openURL(vault: .init(path: "/Users/me/Second Brain"), relativePath: "04-Journal/2026-12-07.md")
        check("obsidian link", url?.absoluteString, "obsidian://open?vault=Second%20Brain&file=04-Journal/2026-12-07")

        if failures > 0 { print("\(failures) failed"); exit(1) }
        print("All Obsidian checks passed")
    }
}
