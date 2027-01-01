# Coucou for Android: what the Mac and the PC did since 0.6.0, and what can come to the phone

Written for Android 0.7.0 (5 December 2026), from `CHANGELOG.md` (Mac 0.6.1 to 0.10.0, Windows and Linux 0.6.0 and 0.7.0) and the sources of `main`.
"Cost" is the work, "Blocker" is what stops it from being done from the Android code alone.

## Done in 0.7.0

| What | From | Notes |
|---|---|---|
| 26 skins in the wardrobe | Windows and Linux 0.7.0 (#1025) | Same rules as the PC: `mochi/skin/*`. Every drawing call is compared with the PC's, 728 cases (`SkinParityTest`). |
| The nine new outfits | Mac 0.8.0, Windows and Linux 0.7.0 | Were in the source after 0.6.0; ship now. |
| Mochi at most ~60 fps on 120 Hz screens | Mac 0.6.1 (the Mac redrew him 120 times a second) | `core/FramePolicy.kt`. |
| One-tap "run in the background" | Android's own doze finding (Galaxy A12s, 0.5) | Not a port: the fix for requests that cannot reach a sleeping phone. |
| Relay shown on Windows and Linux, one-click deploy | Windows and Linux 0.6.0 "Relay settings for testers" | The gate was a decision, now lifted. Rust edit not compiled here (no GTK/WebKit in the sandbox): CI is its first build. |

## Already on the phone (no work)

Approvals with the fingerprint, questions, chat, session details, file changes, plan usage, services, the weekly recap, starting a Claude Code session
(Windows and Linux), spoken alerts, the island, ten widgets, 16 languages, the relay. Approvals are agent-agnostic, so what the computer routes
(Antigravity and OpenCode since Windows and Linux 0.6.0, Hermes, Maestri...) reaches the phone with no phone change; `PillsTest` keeps the pill ids equal.
A card answered in the terminal already goes away on the phone (`approvalResolved`).

## Worth doing next, in this order

1. **Send a skin from the computer** (small). The phone already reads a `skin:<id>` value in `prefs`. The computer never sends one: `phone_link/hub.rs`
   `publish_outfit` only accepts the fixed `OUTFIT_CHOICES` and keeps `&'static str`. It needs to accept `skin:` plus 1 to 40 of `[A-Za-z0-9_-]` and own the string;
   the Mac's `AndroidLinkService.swift` the same. Blocker: Rust and Swift that this sandbox cannot build.
2. **Push wake-up (FCM)** (large, and not Android's alone). It fixes what the background setting cannot: a phone the user did not exempt, and vendors that
   ignore the exemption. It needs a Firebase project and a gateway that holds its signing key (Louis's `relay/` already does that for APNs), a "wake" message
   from each computer app, and the `firebase-messaging` library in the APK (closed-source, a Google account behind it), which `CLAUDE.md` says to avoid unless unavoidable.
   Decision D6 of the relay plan is still "not now". The honest status: the one-tap setting removes most of the need, and FCM is Louis's call because the
   publisher must own the Firebase project. Alternative with no Google dependency: UnifiedPush (needs the user to run a distributor such as ntfy).
3. **Mochi's room** (medium; Mac 0.6.2, Windows and Linux 0.7.0). Mochi naps on the bed when nothing runs, sits at the desk while an agent works and runs to the
   door when one asks something. The phone already has the states; it lacks the art and the CI and deploy "weather". Delight, not usability.
4. **Start a task with another agent** (small on the phone, medium on the computer; iPhone has it). The phone's `launch` is Claude Code only; the iPhone picks
   Claude Code, Codex, Cursor Agent or Antigravity. Needs an `agent` field and `launch.rs` to take it.
5. **Mochis: proposals, status board, Team Lead** (large; Mac 0.7.0 to 0.10.0, GitHub build). "Open the PR", "Post the review" on a tap, what waits for your OK. This is
   what the iPhone's Botan app gets and the most useful thing a phone could add. Blocker: it exists only in the Mac app and `brain`, behind a new protocol capability,
   and the Mac side is Swift. Propose it to Louis before building anything.

## Not for a phone

Memory (copies, screenshots, the graph), Telegram and WhatsApp (they are already a phone), Coucoudoro, drop a file on a session (needs a file transfer channel
and paths on the computer: a privacy design of its own), "open the agent's window on a pill click", Flow dictation, Coucou Cloud and Plans.

## Verified here, and not

Verified: the Android unit tests (`./gradlew test`), the Windows and Linux TypeScript tests for the relay change, the skin parity against the PC's TypeScript.
Not verified: the Rust change (not compiled), the Cloudflare deploy button (needs a Cloudflare account), the one-tap dialog and the skins on a real phone
(drawing is checked call by call against the PC, but nobody has looked at it on a screen).
