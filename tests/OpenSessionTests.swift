import Foundation

// The real BotState lives in Sources/CoucouKit/IslandTypes.swift.
enum BotState: String, CaseIterable {
    case idle, working, thinking, searching
    case approval, question, error, finished
    case ratelimit, sleeping, dizzy
}

@main
enum OpenSessionTests {
    static func main() {
        // The list, and answers that are not one.
        let json = #"[{"pid":30,"cwd":"/u/me/app","sessionId":"a","name":"Fix login","status":"busy"},{"pid":40,"cwd":"/u/me/site","sessionId":"b","status":"idle"},{"pid":50,"sessionId":"c"},{"name":"no id"}]"#
        let list = OpenSession.parse(Data(json.utf8))!
        precondition(list.map(\.id) == ["a", "b", "c"])
        precondition(list[0].title == "Fix login" && list[0].project == "app" && list[1].title == "site")
        precondition(OpenSession.parse(Data("error: unknown command".utf8)) == nil)
        precondition(OpenSession.parse(Data("[]".utf8)) == [])

        // Terminals from ps; "c" has none and is left out.
        let ps = "    1     0 ??\n   10     1 ??\n   20    10 ttys003\n   30    20 ttys003\n   40    20 ttys004\n   50    10 ??\n"
        let open = OpenSession.located(list, ps: ps, before: [])
        precondition(open.map(\.tty) == ["/dev/ttys003", "/dev/ttys004"])
        precondition(open[0].parents == [20, 10])
        precondition(open.map(\.color) == [0, 1])

        // A session keeps its color when another closes; a new one takes the free color.
        let left = OpenSession.located([list[1]], ps: ps, before: open)
        precondition(left.map(\.color) == [1])
        precondition(OpenSession.located([list[0], list[1]], ps: ps, before: left).map(\.color) == [0, 1])

        // State: Coucou's own card first, then Claude Code's word, detailed by the hooks.
        precondition(OpenSession.state(status: "busy", known: .working, waiting: .approval) == .approval)
        precondition(OpenSession.state(status: "waiting", known: .working, waiting: nil) == .question)
        precondition(OpenSession.state(status: "busy", known: .thinking, waiting: nil) == .thinking)
        precondition(OpenSession.state(status: "busy", known: .finished, waiting: nil) == .working)
        precondition(OpenSession.state(status: "idle", known: .finished, waiting: nil) == .finished)
        precondition(OpenSession.state(status: "idle", known: .working, waiting: nil) == .idle)
        precondition(OpenSession.state(status: "idle", known: nil, waiting: nil) == .idle)

        // The island: usual, usual, wider, widest; never past the screen, never under its usual width.
        precondition((0...6).map { OpenSession.islandWidth(count: $0, usual: 640, widest: 1040) } == [640, 640, 640, 840, 1040, 1040, 1040])
        precondition(OpenSession.islandWidth(count: 4, usual: 640, widest: 944) == 944)
        precondition(OpenSession.islandWidth(count: 4, usual: 640, widest: 500) == 640)

        // The boxes fill the row exactly up to four; from five on, the fifth shows its edge.
        for (count, row) in [(1, 620.0), (2, 620), (3, 820), (4, 1020)] {
            let w = OpenSession.boxWidth(count: count, row: row)
            precondition(abs(w * Double(count) + OpenSession.gap * Double(count - 1) - row) < 0.001)
        }
        let five = OpenSession.boxWidth(count: 5, row: 1020)
        precondition(five * 4 + OpenSession.gap * 4 == 1020 - 24)
        // In a corner the island stays at 640: three fit, a fourth scrolls.
        precondition(OpenSession.boxWidth(count: 4, row: 620) * 3 + OpenSession.gap * 3 == 620 - 24)
        print("OpenSession tests: all passed")
    }
}
