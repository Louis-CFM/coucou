import Foundation

/// Record names of the iPhone's replies to the Mac (a Decision on a permission, an Answer to a
/// question), built from the fingerprint of the request they answer.
///
/// The Mac reads the reply to the one request it waits on by its name: one small fetch every
/// 2 s. Scanning the whole iCloud zone for it also downloads every session, service and turn
/// that changed meanwhile (a turn can weigh hundreds of KB), and with a busy zone the reply
/// never arrived before the request expired. Older iPhone builds still use random names: the
/// Mac keeps a lighter scan for them.
enum PhoneReply {
    static func decisionName(_ fingerprint: String) -> String { "decision-\(fingerprint.prefix(32))" }
    static func answerName(_ fingerprint: String) -> String { "answer-\(fingerprint.prefix(32))" }
}
