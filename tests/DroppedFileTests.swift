import Foundation

@main
struct DroppedFileTests {
    static func main() {
        let a = URL(fileURLWithPath: "/tmp/a.pdf"), b = URL(fileURLWithPath: "/tmp/b.png"), c = URL(fileURLWithPath: "/tmp/c")
        let inbox = URL(fileURLWithPath: "/inbox/a (2).pdf")

        let one = DroppedFile(url: inbox, name: "a.pdf", originals: [a])
        precondition(one.label == "a.pdf" && one.count == 1)
        precondition(one.toSend(exists: { _ in true }) == [a], "the original goes out, under its own name")
        precondition(one.toSend(exists: { _ in false }) == [inbox], "the original is gone: its inbox copy")

        let three = DroppedFile(url: inbox, name: "a.pdf", originals: [a, b, c])
        precondition(three.label == "a.pdf +2" && three.count == 3)
        precondition(three.toSend(exists: { _ in true }) == [a, b, c], "every file of the drop goes out")
        precondition(three.toSend(exists: { $0 == c }) == [inbox, c], "a missing one is left out, the first is replaced")

        // A capture or a file found by voice: not a drop.
        let capture = DroppedFile(url: a, name: "Capture")
        precondition(capture.label == "Capture" && capture.toSend(exists: { _ in true }) == [a])
        print("PASS: dropped files")
    }
}
