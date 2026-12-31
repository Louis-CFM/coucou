# Coucou for Android

> **Something new is coming to Coucou for Android.** Stay tuned.

The Android app of [Coucou](https://github.com/Louis-CFM/coucou) by Louis Raillé, by Rhytam Biswas. It shows your coding
agents as Mochi on your phone and lets you approve or deny their permission requests, answer their questions and chat
through your computer's AI providers.

The name, the Mochi character, the icon and the sounds are © Louis Raillé and used with permission (see
[PERMISSION.md](PERMISSION.md)). The Android code is © Rhytam Biswas under the MIT License (see [LICENSE](LICENSE)). The app is free: no ads, no billing, no analytics.
It speaks English, French, Spanish, Brazilian Portuguese, Simplified Chinese, Hindi, Bengali, Russian, Indonesian and Arabic (Settings > Language, or Android 13's own per-app language screen); the look is dark or light (Settings > Theme). Download the signed APK from the [Releases](https://github.com/Louis-CFM/coucou/releases/tag/android-v0.5.0) (Android 11 or later; it needs Coucou 0.4.0 or later on Windows or Linux).

## Screenshots

Real screenshots from a Galaxy A12s. The pairing, chat and approval screens are protected on purpose (Android shows them black in a screenshot), so they are not shown here. Other apps’ notifications and the location are blurred.

| Home | The island over other apps | Alert on a locked phone | Allow or Deny |
|---|---|---|---|
| <img src="../docs/media/android-home.jpg" width="180" alt="Home: Mochi, the agent list, plan usage and a service"> | <img src="../docs/media/android-island.jpg" width="180" alt="The island over the home screen while an agent works"> | <img src="../docs/media/android-lock-alert.jpg" width="180" alt="The lock screen: Approval needed, the command hidden"> | <img src="../docs/media/android-allow-deny.jpg" width="180" alt="A notification with Deny and Allow"> |

## Build and test

Needs JDK 17 and the Android SDK (platform 35). From this folder:

```bash
./gradlew test assembleDebug lint
node scripts/gen-strings.mjs --check      # res/values/strings.xml is generated from i18n/app-strings.json
```

A release build (R8 shrinking and obfuscation, resources shrunk, `android.util.Log` calls removed, not debuggable) is `./gradlew assembleRelease`;
`lint` already depends on it in CI, with a check that no debug log text is left in the APK. Signing keys are never in the repository: set
`COUCOU_KEYSTORE_FILE`, `COUCOU_KEYSTORE_PASSWORD`, `COUCOU_KEY_ALIAS` (and `COUCOU_KEY_PASSWORD` if it differs) in the environment or in
`~/.gradle/gradle.properties`. Without them the release APK is unsigned (it cannot be installed), never signed with a debug key. Keep
`app/build/outputs/mapping/release/mapping.txt` with the build you ship. Nothing is published from here.

Without a computer: open the app and tap *Try the demo*. Or run the pretend computer (fake sessions, a fake approval; a test tool):

```bash
node tools/dev-desktop.mjs --host <LAN IP>     # prints a pairing link; flags: --details --answers --diffs --usage --services --fake-chat --launch
```

The desktop side is in `windows/src-tauri/src/phone_link`; the protocol is `docs/ANDROID_LINK.md`, the internet relay
`docs/RELAY_LINK.md` (deploy and test it with `docs/RELAY_DEPLOY.md`).

## What it does

- **Home**: the focused agent as a black hero panel (Mochi in the agent's colour, a plain sentence), the other agents below, plan
  usage and service cards when the computer offers them, and *Recent* (your own Allow/Deny decisions, kept only on the phone).
  Raw tool names become plain words (`core/ToolLabels.kt`); a command or path is never shown without a deliberate tap (`core/SafeText.kt`).
- **Languages** (Settings > Display > Language, or Android 13 and later: Android's own Apps > Coucou > Language): the phone's own, English, French (informal "tu", like the rest of Coucou), Spanish, Brazilian Portuguese, Simplified Chinese, Hindi, Bengali, Russian, Indonesian, Arabic (written right to left, the layout and the arrows mirror) and Turkish. The English source is `i18n/app-strings.json` (strings and plurals); each language is a file in `i18n/translations/`; `node scripts/gen-strings.mjs` writes the resources (`values-<language>`), `res/xml/locales_config.xml` and the table `app/TextIds.kt`, and `--check` (run by CI) fails on a missing key, a placeholder that does not match, a missing plural form or a stale file. Texts the Mac and Windows apps already have in a language are reused; the rest was written for Android and is listed in `i18n/REVIEW.md` so a native speaker can check it. The words that the pure rules produce ("Running a command", "2 agents are working", the Widgets' state words) go through `core/Texts.kt`, so they are translated too. Before Android 13 there is no system per-app language, so the choice is kept in the app (the Widgets' fixed texts, drawn by the launcher, then follow the phone's language). Not translated yet: the "Can't connect?" report and its steps, and the demo's made-up sessions.
- **Party time** (Settings > Display, on by default): a short greeting over Home when it opens, once a day by the phone's clock: Merry Christmas on 24 and 25 December (snow, Mochi in a Santa hat), Happy New Year on 31 December from 18:00 and on 1 January (fireworks, confetti, Mochi in a party hat), then the year recap card follows on Home. Drawn in code (Canvas); positions are pure functions of the time (`core/PartyParticles.kt`), the date rules take an injectable clock (`core/PartyTime.kt`, tested at 23 and 26 December, 31 December 17:59 and 18:00, 1, 5 and 6 January). The frame loop runs only while the greeting is up and the app is on screen (about 30 frames a second) and the greeting never shows with animations off. A tap closes it.
- **Winter theme** (always on, only from 23 December to 5 January by the phone's calendar, no switch): light snow and a faint frosty tint over every screen but the camera, a small snowman of stacked Mochis on Home's card, and a scarf on a Mochi that is on *Auto* when the season has nothing for that day (Santa hat and party hat keep their days). An outfit or a skin you chose is never replaced, and outside those dates nothing changes. The snow stops with the screen off or the app in the background (the frame loop only runs while the lifecycle is STARTED, about 20 frames a second) and is a still picture when animations are reduced, so it costs no CPU when you do not see it. Rules in `core/WinterSeason.kt` and `core/Snow.kt` (pure, tested, clock injectable); `ui/WinterSnow.kt` draws.
- **Theme** (Settings > Display): System (the default), Light or Dark, and an optional *Use my phone's colours* (Material You, Android 12 and later, off by default). The hero panel, the sheets and the file-change view take their colours from `core/Tokens.kt` (`DARK` and `LIGHT`, every text pair checked for WCAG AA in `TokensTest` and `LightThemeTest`); the island over other apps and the camera screen stay black. Mochi, his colours per agent and the state colours are the same in both. **Custom themes**: Settings > Display > *Import a theme file* takes a small JSON (`core/CustomTheme.kt`): `background`, `text` and `accent` are required, `name`, `surface`, `line`, `textDim`, `onAccent`, `danger` and `dark` are optional, everything else is derived and unknown keys are ignored. Colours are `#RRGGBB` or `#AARRGGBB` (alpha must be FF) and nothing else; the file is one JSON object of at most 4 KB, read through the system picker (no storage permission), never fetched or run. The file is refused, with one line saying so and the theme left as it was, when text is under 4.5:1 (WCAG AA) on the page or the cards, a given `textDim`, `onAccent` or `danger` does not read either, or the accent is under 3:1 against the page and the cards; derived colours (cards, dim text, the button label, the danger, online and diff colours) are pulled back or swapped until they read. A stored file that no longer parses falls back to System. It is kept in the app's settings, which are excluded from backup. The Widgets keep the system light/dark colours.
- **Accessibility**: TalkBack says an agent as "Claude Code, waiting for your OK" (name, state in words, then the line), a tab with an alert as "Home, a request is waiting", and a request sheet or the island is announced when it appears (`core/SpokenLabels.kt`, `core/WidgetSpoken.kt`: every tapped area of every Widget speaks one sentence built from what it shows). Every control is at least 48 dp, sheets scroll and status lines may wrap so the app holds at a font scale of 1.3, and Settings > Display > *Reduce motion* (System, On, Off; System follows Android's "Remove animations") stops Mochi's idle animations and turns the island's and sheets' springs into a fade (`core/MotionPolicy.kt`).
- **Request alerts** (Settings > Permission requests): *Don't wake the screen for a request* (off by default, the screen wakes as before) and the vibration (Standard is the old pattern, Short, or Off). A request is never muted or hidden by either: it still arrives with Mochi's sound and its notification. The vibration is a notification channel setting that Android cannot change later, so each choice has its own channel id and the old one is deleted (`core/ApprovalAlerts.kt`).
- **Home says why the link was lost** (not on Wi-Fi, the computer closed the connection, or it cannot be reached: Coucou closed there, phone link off, another network), and the ongoing notification is posted again only when its text changes (`core/OngoingGate.kt`). Predictive back is on (`enableOnBackInvokedCallback`).
- **Requests**: a sheet rises over any screen. Allow needs the fingerprint or screen lock, Deny does not, taps in the first 600 ms
  are ignored, and each request expires after 120 s. Questions from Claude Code can be answered the same way (the computer must allow it).
- **Island over other apps** (optional, off by default): a black island from the camera cut-out drops while an agent works, shows
  the result for 10 s and goes back up with the computer's motion. Needs Android's "Display over other apps". Rules are pure and
  tested (`core/Island*.kt`); `ui/IslandOverlay.kt` draws.
- **Spoken alerts** (Settings > Sound, off by default): the phone says one short line with Android's own voice when an agent needs you
  (a permission request or a question) or finishes, like "Claude Code needs your approval". The agent and the kind of event, never a
  command, a file name or a message, and it never answers anything. Silent in Do Not Disturb, on silent or vibrate, during a call, and
  when the phone has no offline voice for the app's language; a finish also follows the muted agents and the quiet hours. No network,
  no library, no microphone. Rules in `core/SpokenAlerts.kt` (pure, tested); `app/SpokenAlerts.kt` speaks.
- **New Claude Code session** (a row on Home once a computer is paired; the computer must allow it, Settings > Android phone > "Let the
  phone start Claude Code sessions", off by default; Windows and Linux): pick one of the projects the computer lists (folder names, never
  a path), write what Claude should do, and Send, which asks for the fingerprint or screen lock like Allow. The sheet says what became of
  it (sent, refused and why, no answer) or what is missing (the computer does not offer it yet, no project yet, not connected). The words
  are not stored or logged. Rules in `core/LaunchFlow.kt` (pure, tested), `ui/LaunchSheet.kt`; protocol in `docs/ANDROID_LINK.md`.
- **Another agent for a new session** (the computer must offer `launchAgents` too): the same sheet gets a picker (Claude Code, Codex, Cursor Agent, Antigravity, the iPhone's four, narrowed to what the computer lists). The `launch` message carries an optional `agent`, omitted for Claude Code, and never sent to a computer that did not offer the picker (`core/PhoneAgent.kt`, `docs/ANDROID_LINK.md`).
- **Search my memory** (a row on Home, only while the computer offers `memory`): a few words (at most 200 characters) go to the computer, which answers with up to 20 short results. Shown in memory only: no preferences, no file, no log, not in the saved instance state, forgotten when the screen closes or the link drops; the screen is hidden from screenshots (`core/SecureScreens.kt`) and says the memory stays on the computer. Parsing is defensive (cut lengths, control characters out, unknown fields ignored). Rules in `core/MemoryFlow.kt`, `ui/MemoryScreen.kt`, wire in `docs/ANDROID_LINK.md`.
- **Chat** (a tab, when the computer offers it), **session details**, **file changes** and **plan usage** are opt-in switches on the
  computer (Settings > Android phone), all off by default; the phone is told only what it asks for and the computer allows.
- **Pairing**: scan the QR code with the in-app camera (CameraX + zxing, offline) or paste the link; a scan or a `coucou://pair`
  link always asks to confirm. The certificate is pinned. If the computer's address changes the phone finds it again by itself (mDNS,
  checked against the pinned certificate before the token is sent), or you can type the address.
- **Away from home Wi-Fi** (optional): through your own Cloudflare relay, end-to-end encrypted; the direct link is always tried first.
- **Keeping the link alive with the screen off**: an alarm every few minutes checks that the computer still answers and reconnects if not (Doze allows nothing more); Home says when and why the link was lost; Settings > Computer > *Can't connect?* checks the network, address, discovery, certificate, pairing code and relay; Settings offers, to every paired phone Android still restricts, a card whose button shows Android's one-tap "Allow Coucou to run in the background?" dialog (Samsung keeps its two-step route with its Sleeping-apps steps); Home shows it too after a connection that dropped with the screen off. Details and limits: `docs/ANDROID_LINK.md`, "Keeping the link alive".
- **Widget, quick-settings tile, ongoing notification**: agent names and state words only. Updated when something changes, never on a timer.
- **Widgets**: ten to pick from on the home screen, all on one card (24dp corners, a thin border, dark by default and light when the system is in day mode) with a gradient, a 1dp border and a glow in the colour of the state, the same palette for every Widget (`WidgetTone` in `core/WidgetData.kt`, `res/values/colors.xml`): green when an agent has finished, blue while it works, orange while something waits for you, soft grey when all is calm, and a muted grey with the "not connected" icon when the computer is not there. With several agents the most urgent one sets the colour (waiting, then working, then happy, then idle). Plan usage has a palette of its own so it never looks like a state: teal, yellow from 75% and red from 90% (`PlanUsageLook`); only from 90% is the percentage big and bold, with "Near limit" and the clock time it resets at ("resets at 14:30"). In the Widget picker each one shows a large, realistic preview with sample data (Android 12 and later; Android 11 shows a still picture of the card with Mochi), its name and a one-line description. The previews are static: vector Mochi faces in `res/drawable/preview_*`, layouts in `res/layout/widget_preview_*`.
  - *Agents summary* (3x2, the first Widget, same receiver as before): its text and counts are unchanged, now on the shared card with a small Mochi in the state of your most urgent agent, a headline with a badge for what waits for you and up to three short lines with a state dot each. A tap anywhere opens the app; it has no buttons.
  - *Mochi at a glance* (Solo, 2x2): Mochi in the state of your most urgent agent, its name and a state word.
  - *All your agents* (List, 4x3): one row of at least 48dp per agent (Mochi's face, name, state word, dot), up to five, with a badge for what waits for you; with no agent, a centred empty state ("Waiting for your computer" / "No agents running").
  - *Mochi, big* (4x4): no speech bubble any more. On the left Mochi with his glow and badge, then the agent's name and state word; on the right your plan usage (Claude and Codex, each with a thin bar that is teal, yellow from 75% and red from 90%, and a small percentage that becomes big and bold with "Near limit" from 90%), or "Plan usage is off" (a tap opens Settings) or "Not connected". Under them rounded buttons: two rows of three (Home, Chat, Settings, Recent, Top agent, Pair again; tinted orange while something waits), one row of four when medium, none when small.
  - *One-line status* (Status Pill, 4x1): one slim line with a dot, the agent's name and its state word, and four round buttons that open Home, Chat, Settings and Recent decisions. Narrower, the state word goes first, then the name; the text never runs under the buttons.
  - *Approvals waiting* (Waiting Alert, 2x2): calm when nothing waits, a bright orange "N waiting" when something does. A tap opens the app and the sheet rises by itself.
  - *Plan usage* (Usage Ring, 2x2): a ring for your Claude or Codex plan usage; "Turn on plan usage in the app" when it is off.
  - *Finished today* (Today, 2x2): agent tasks finished today, counted on this phone only and started again at local midnight by one inexact alarm (no exact-alarm permission, no wake-ups).
  - *Mochi's mood* (Mood, 1x1): just his face.
  - *Your team* (Team, 4x2): up to four agents you pick (a choice screen opens when you add it, and again from its long-press menu "Reconfigure"; skip it and it shows the busiest ones), two by two, each with Mochi's face, name and state word; an agent you picked that is not running says "Not running". The choice is kept per Widget on the phone only (`app/TeamStore.kt`, `core/TeamChoice.kt`) and goes with the Widget. A tap opens that agent, or the app.

  The buttons only open a screen of the app, from a closed list (`core/LaunchScreen.kt`) through the non-exported `LaunchActivity`; none approves, denies or sends anything, and `MainActivity` still reads no intent extra. A tap on Solo, Mochi Big, Status Pill, Mochi Mood or a List row opens that agent in the app. A request is still decided in the app, behind the fingerprint, never from a Widget. Widgets show agent names, state words and colours only, are redrawn when something changes (`updatePeriodMillis` stays 0) and a redraw that would look the same is skipped. On Android 12 and later they adapt to their size (small, medium, large). Code: `core/WidgetData.kt` (pure, tested), `app/WidgetHub.kt`, one class per Widget in `app/`, `app/MochiBitmap.kt`, `app/RingBitmap.kt`.
- **History**: *Weekly recap* (optional, needs Coucou with the `recap` capability on the computer; Settings → Android phone → "Show my weekly recap on the phone", off by default): a card on Home with last week's time with agents, sessions, files, lines, commands, permissions allowed and denied and the agent used most, counts only (`link/Protocol.kt`, `core/RecapText.kt`, `ui/RecapPanel.kt`; held in memory, never stored). *Activity* (Settings > More) has a search box and *Export as text*, which shares the same wording the list shows (never the commands) through Android's share sheet (`core/HistoryExport.kt`). Settings > Notices > *Mute an agent's notices* silences the finished / failed / limit notices of the agents you pick; requests and questions are never muted (`core/AgentMute.kt`, rule in `StatusPolicy.announce`).
- **Mochi's room** (Settings > Display, off by default; Windows and Linux 0.7.0, Mac 0.6.2): a small room card on Home, drawn in code (Canvas: a bed, a desk with a screen, a plant, a door and a window that is dark from 20:00 to 6:59), with the same Mochi, dressed as on the hero. He naps on the bed when nothing runs, sits at the desk while an agent works (the screen lights in the agent's colour) and runs to the door when a request or a question waits, where a light turns on over the door in the colour of what waits; a tap on the room then opens the request (or the answerable question). He walks between the spots with a short frame loop that exists only while he is on his way and the app is on screen; with reduced motion he is simply where he should be, so nothing runs when nothing moves. The computers' weather at the window (CI and deploys), the frames of your tools, the clock of time coded and the streak plant need data the phone is not sent, so they are not here. Rules in `core/RoomLogic.kt` (pure, tested: where he stands, his face, the walk, the night), `ui/RoomPanel.kt` draws, `ui/RoomHome.kt` reads what the phone knows. No picture, no library, nothing sent; the second skin engine of Louis-CFM/coucou#1328 is not used.
- **Your year with Coucou** (a card, once, from 29 December to 5 January, and only with at least 3 days counted in that year): the phone keeps small running totals of its own, counts only and never contents: agent tasks finished, permissions allowed and denied, how many tasks each agent finished (by its pill id, so the agent used most can be named) and the day counting started (`core/YearRecap.kt`, kept in the app's private preferences by `app/YearRecapStore.kt`, like the Today count; no network, no telemetry, the demo never counts). The first time the app runs from 29 December to 5 January it says "Happy New Year" and shows that year's totals with the real start date ("Since 9 Dec 2026"): the totals only run from the day this version first ran, so the card never claims a full year (the computers keep 12 weeks of history, `RecapStore.swift` and `recap.rs`). It goes on the island if the island is on (it stays until you swipe it up or tap it), otherwise on Home (`ui/YearRecapCard.kt`, one Close). Closed once, it never comes back for that year. Only the year in force and the one before are kept.
- **The year as a story** (0.7.1): that card opens full-screen slides (`ui/RecapStoryScreen.kt`, rules in `core/RecapStory.kt`): intro, tasks finished, a type from the share of requests allowed (90 % and up Trusting, 70 % and up Balanced, below Careful, no request Hands-Off), top three agents, summary. Light and dark colours follow the app's theme; with motion reduced or a screen reader exploring by touch, nothing moves on by itself. *Share my year* draws a PNG into the app's cache and hands it to Android's share sheet through a non-exported `FileProvider` that can only serve that folder.
- **Quick actions**: long-press the app icon for *Chat*, *Recent decisions* and *Pair again* (`res/xml/shortcuts.xml`). They start the private `LaunchActivity` with the key of one screen of the closed list, like the Widget buttons: they only open a screen. *Share to Coucou*: in another app, Share > Coucou chat puts the text in the chat box as a draft, cut to the chat's limit and stripped of control characters (`core/ShareDraft.kt`, `app/ShareActivity.kt`). It is never sent by itself; if the computer does not offer chat the text is dropped with a short message, and while the computer is not reachable yet it waits for up to two minutes.
- **Looking at every state without a computer** (debug builds only): `adb shell am broadcast -n com.coucou.android/.app.WidgetPreviewReceiver -a com.coucou.android.debug.WIDGET_STATE --es state <disconnected|empty|working|waiting|done|live>`; `live` goes back to the real state. The receiver is in `app/src/debug` and does not exist in a release build.
- Mochi, his outfits and **26 skins** (Settings > Mochi's wardrobe: the built-in outfits, then the PC's skins), sounds, a tap on Mochi slaps him, a long press pets him.
  A skin is a small JSON file in `app/src/main/assets/skins/` (copies of `windows/src/mochi/skin-files`, kept equal by `SkinAssetsTest`) read with the PC's own
  rules: `mochi/skin/SkinFormula.kt` (formulas parsed, never run), `Skin.kt` (every number and colour checked), `SkinDraw.kt` (drawing). `SkinParityTest` runs
  `tools/skin-trace.mjs` (the PC's TypeScript on every skin, five head poses, the fade states, the icon) and compares every drawing call number by number.
  Skins are worn by the Home hero, the wardrobe preview and Mochi in his room (when it is on), as the outfits are. The phone reads a `skin:<id>` choice from the computer, which
  the computer's phone link does not send yet. The skins' art is Louis's and its contributors' (LICENSE-ASSETS.md), used under the same permission as Mochi.

## Getting the phone link running on Windows

1. Download and run the latest **[Coucou-Windows.msi](https://github.com/Louis-CFM/coucou/releases/download/windows-latest/Coucou-Windows.msi)**
   or **[Coucou-Windows-setup.exe](https://github.com/Louis-CFM/coucou/releases/download/windows-latest/Coucou-Windows-setup.exe)**.
   The phone link is included in Coucou **0.4.0 or later** for Windows.
2. Quit any other installed or portable copy of Coucou, then open the version you just installed.
   If Settings has no **Android phone** page, update Coucou and restart it.
3. Open **Settings > Android phone** and turn **Phone link** on. It is off by default and listens on your local network only.
   If Windows asks about the firewall, allow Coucou on **private networks**.
4. Select **Show pairing code**, then scan the QR code with the Android app or paste the pairing link.
   The phone and the computer must be on the same Wi-Fi.
5. Optional features have their own switches on the same page: session details, answers to questions, file changes,
   chat through the computer's own keys, plan usage and services.
6. To start Claude Code sessions from the phone, use **Coucou 0.6.0 or later on both Windows and Android** and enable
   **Let the phone start Claude Code sessions** on the computer. This setting is off by default.

What to know when you try approvals from the phone:

- Only **Claude Code** (the command-line tool), Codex, Copilot CLI and Muse Code can be approved from Coucou or the phone. Requests
  from the **Claude Desktop app** are asked in that app only: the computer declines them at once (`windows/src/island/agents.ts`,
  `APPROVAL_AGENTS`; the same rule as on the Mac).
- Claude Code must be in a mode that **asks**. In auto or bypass mode it never asks, so nothing reaches the phone. To test:
  `claude --permission-mode default "…"`, or press Shift+Tab until it says manual mode.
- The plan usage numbers also come from Claude Code's status line, so they update from the command-line tool and not from the
  Claude Desktop app.
- In Windows PowerShell, `claude` can be blocked by the script policy (`claude.ps1 cannot be loaded`). Run `claude.cmd`, use
  Command Prompt, or allow local scripts for your user with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

For testing without a cable once the phone has been connected by USB once: `adb tcpip 5555`, then
`adb connect <phone address>:5555`. It resets when the phone restarts or its address changes.

## Getting the phone link running on a Mac

1. Use a Coucou for Mac that carries the Android phone link (the GitHub build; it is not in the App Store build). Update Coucou first if
   Settings has no **Android phone** box.
2. Settings > **Android phone** > turn **Link with Coucou for Android** on. It is off by default and listens on your local network only.
   If macOS asks to find devices on your local network, allow it.
3. **Show pairing code**, then scan the QR code with the app (or paste the link). The phone and the Mac must be on the same Wi-Fi.
4. Optional, each with its own switch on the same page: session details, answers to Claude Code's questions, plan usage, file changes, the weekly recap, service cards, starting a task and searching the memory. Chat too, with the model the Mac uses. The relay is not available from a Mac yet.

Allow still asks for your fingerprint or screen lock on the phone, and only the request still waiting on the Mac can be answered.
Turning the switch off stops the listener and the announcement at once. As on Windows, Claude Code must be in a mode that asks for
permission, or nothing reaches the phone.

## Security rules the tests guard

Certificate pinning and the pairing token; approval fingerprints, 120 s expiry and decide-once; the biometric gate for Allow;
`MainActivity` ignores intent extras (only the non-exported `LaunchActivity` can ask for the Allow prompt); `FLAG_SECURE` on pairing,
chat, approval and question screens; secrets only in the Android Keystore blob; no logging of tokens, answers or relay keys; no ad,
billing or analytics library.

## Layout

- `app/src/main/kotlin/.../mochi` the engine (pure Kotlin) and the Compose painter; `mochi/outfit` the outfits (ported line by line)
- `.../link` protocol, pairing, TLS client, WebSocket client, relay, transport choice, demo link
- `.../core` pure rules (island, navigation, safe text, home text, glance); `.../ui` Compose screens; `.../app` model, notifications, service, storage
- `relay/` the relay (Cloudflare Worker + Node twin); `tools/` the pretend computer and the outfit trace; `i18n/` the English strings
- Tests compare pill IDs, colours, outfits and sounds with the desktop sources, so a drift fails the build
