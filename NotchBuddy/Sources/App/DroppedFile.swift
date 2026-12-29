import Foundation

/// What was dropped on the notch: the first file (the chat and the inbox work with it) and, for
/// what leaves the Mac (AirDrop, mail, Share), every file of the drop.
struct DroppedFile {
    var url: URL
    var name: String
    /// Every file of the drop, where it came from. Empty when the file isn't from a drop.
    var originals: [URL] = []

    var count: Int { max(1, originals.count) }

    /// "notes.pdf", or "notes.pdf +2" for three files.
    var label: String { count > 1 ? "\(name) +\(count - 1)" : name }

    /// The files to send: the originals, under their own names. The first one falls back to its inbox
    /// copy when it is gone (the floating screenshot thumbnail deletes its file after the drop).
    func toSend(exists: (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.path) }) -> [URL] {
        guard !originals.isEmpty else { return [url] }
        return originals.enumerated().compactMap { i, file in
            exists(file) ? file : (i == 0 ? url : nil)
        }
    }
}
