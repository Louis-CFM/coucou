# Changelog

## Unreleased

- **Botan on iPhone: the demo bar above the tabs** — "Demo mode · Sample agents, nothing is sent" and an orange "Exit demo" now sit right above the tab bar, where Music keeps its player (iOS 26.1 and later), instead of over the screen's title and buttons
- **Botan on iPhone: a real first launch** — seven short pages instead of one page of text: what Botan does, Coucou on the Mac, the Mac's iPhone switches drawn as they look in Coucou's Settings, a live check that iCloud reaches your Mac (with the number of sessions found), notifications asked on their own page (no longer at the very first launch) with the Live Activities state, Botan's link for those who have one (Find my Botan, then the code its screen shows) with "I don't have a Botan", and the demo at the end. Skip goes straight to the end; Settings → "How to connect your Mac" opens it again
- **Botan on iPhone: "Allowed" where Botan's antenna is** — after an Allow, a small green "✓ Allowed" takes the corner of Mochi's card for a moment instead of a big ringed check over the card; in a session, the check draws itself without its ring
- **Botan on iPhone: the screen lights up while Botan thinks** — ask something in Chat and a light runs around the edges of the screen, like Siri's, until the answer is there. Its colors are those of whoever you talk to: orange to coral for Botan, blue to indigo for a blue Mochi. Change Mochi and the chat's background, your bubbles and a short light at the edges take its color. With Reduce Motion on, the light fades in and out without moving
- **Botan on iPhone: Allow and Deny land in 2 s** — Botan now names its answer after the request, so the Mac (0.11.0 or later) reads that one record instead of looking for it. Answers to questions work the same way
- **Coucou Cloud: who sells it, how it stops, how to be refunded** *(macOS, GitHub build)* — under the plans, one line says it renews each month until you cancel, that Anthropic bills your key separately, and that you have 14 days to change your mind, refunded in full. Next to it: the terms of sale, what the Cloud keeps, *Cancel your contract* and *Withdraw from the contract here*, which need no account. The same is said on Stripe's page before you pay, and an email confirms your subscription with the terms attached. The website's legal notice, terms and privacy policy cover the Cloud too; its runs are now deleted after 12 months
- **Settings → App → Legal** *(macOS)* — the terms of use, the privacy policy and the legal notice, one click away
- **Your iPhone with your Windows or Linux PC** — Botan on iPhone now pairs with Coucou on a PC, like Coucou for Android does: on the PC, Settings › Phone, turn the link on and show the pairing code, then scan it with the iPhone's Camera app. The PC's agents show up in Botan next to your Mac's, and you allow (Face ID) or deny their requests and answer their questions from the phone. It goes straight over your Wi-Fi, end to end with the PC's pinned certificate, while Botan is open; Botan finds the PC again if its address changes. The PC's settings page is now called Phone
- **Your Android phone can do more** *(Windows and Linux)* — send a skin to the phone, start a task with Codex, Cursor Agent or Antigravity as well as Claude Code, and search your Memory from the phone (off by default; the phone gets titles and short excerpts, never a whole conversation)
- **"Away from home Wi-Fi" is always shown in Settings → Android phone** *(Windows and Linux)* — the block that points the phone link at your own relay no longer waits for `COUCOU_RELAY_SETTINGS=1`. The relay itself is unchanged: it is still yours (a free Cloudflare account), still end-to-end encrypted, and the block is off by default. `android/relay` now deploys with one click from the README, which asks for the access key as a secret (by @Rhytam23)
- **Settings › Hide after works** *(Windows)* — the compact island now hides after the delay you set (180 s by default, as on the Mac) instead of a fixed minute; the setting had been saved but never read (#1087)
- **Sound off really is off** *(Windows, Linux)* — a muted Coucou closes its audio stream instead of keeping it open, which could overflow PipeWire and freeze sound for other apps (#420)
- **Gemini works again in the chat** *(Windows, Linux, macOS)* — the default model is `gemini-flash-latest`, since `gemini-2.0-flash` has been shut down; on Windows and Linux, a saved retired model falls back to it (#616)
- **No more "Resetting…" for days** *(Windows, macOS)* — the plan card says "Resetting…" for ten minutes after a limit's reset, then "—" until fresh numbers arrive (#1334)
- **The chat stays where you scrolled** *(Windows, Linux)* — scroll up while an answer streams and it no longer jumps back to the bottom (#1163)
- **brain finds its hooks, and Node under fnm** *(Windows, Linux, coucou-brain)* — `brain-hooks.json` names the real hooks folder and is written on Windows too, and the app finds a Node managed by fnm (#1265)
- **Projects with a dash in their name** *(coucou-brain)* — a project is named after the folder Claude Code ran in, so `my-app` is no longer filed under its parent folder, and Windows drives are kept. Run `brain index` again to rename the ones already indexed (#1266)
- **OpenCode 2 loads Coucou's plugin** *(macOS)* — reinstall it once from Settings → Agents → OpenCode (#609)
- **Linux downloads** — the README links the current release, and `linux-latest` now carries the `.deb` and `.rpm` too (#1053)

<!-- Kept for the release that comes out with Botan, the device, and the iPhone app's 3.0 (Coucou & Botan):

Comes out with Botan, the device, and the iPhone app's 3.0 on the App Store (Coucou & Botan).

- **Botan, one button for your agents** *(GitHub build)* — Settings → Botan → **Link with Botan**: the little screen next to your Mac shows what your agents do, the command waiting for your OK or the question Claude asks. One press allows the request it shows, a double press denies it (firmware 0.8.3 or later), a hold picks the answer shown. The first link asks for the 6-digit code Botan shows: the Bluetooth link is then encrypted, and Coucou only talks to that Botan. A press only answers the exact request Botan showed, checked again right before the answer, as a click on the island's card. With Botan on the back of your iPhone, the iPhone app links it instead, iPhone locked
- **Start a task from your iPhone** *(GitHub build)* — in the iPhone app, the pencil: pick Claude Code, Codex, Cursor Agent or Antigravity (the ones installed on this Mac) and a folder your Mac worked in lately (its own list, and the folders in Claude Code's and Codex's history), write or dictate, Face ID. Your Mac runs it in the background, only in a folder of its own list, and the iPhone shows how it ended. When Claude Code was turned down for some actions because nobody could say yes, **Allow and continue** resumes the same conversation allowing exactly those, nothing more. Needs Settings → General → iPhone → *Let my iPhone send instructions to Claude Code*
- **The iPhone app is now Botan** — black and orange, Mochi live everywhere, a Chat tab that answers with Apple's on-device model, History and search across everything it saw (90 days, on the iPhone), a page for each payment, payout, repo, project and deployment, Stripe month by month, Crypto and Mail, and a demo to see it all without a Mac. See the iPhone's own notes in the App Store
- **Mochi stays on your iPhone** — Settings → General → iPhone → *Also while my Mac is unlocked*: Mochi stays in the iPhone's Dynamic Island as long as an agent works, not only while the Mac is locked. Allow and Deny show in the Live Activity at once, and an approval rings once
- **Your services on the iPhone, in detail** — your Mac also writes the totals of Stripe's last 12 months (received, payments, failed, refunded, paid out), reads an older month when the iPhone asks, and sends Cal.com, n8n, Resend, Notion, Crypto and, in the GitHub build, Mail. No key ever leaves your Mac
- **Denied stays denied** — an action you turned down on the iPhone, on Botan or in the notch shows as *Denied* in the iPhone's turn: it never ran
- **The relay** forwards a Live Activity to the app its token belongs to (Coucou or Botan), from an allowlist
- **Talk to your Mochis from Botan** — in Botan's chat, pills above the field pick Botan, a team (its lead) or a Mochi; **Conversations** lists them like a messaging app, with a badge for what waits for a tap. A Mochi's thread shows its runs, folded, and its proposals as cards (Open the PR, Post the review, Drop: only on a tap). `@` picks a Mochi, `/` its commands (/run, /last, /waiting, /pause, /wake, /team), and a sentence such as "every day at 7:30" or "pause until monday" changes it. Run, pause and wake go to the Mac only when iPhone instructions are on
-->

## 0.11.0 — December 29, 2026

- **AirDrop from the notch** — drag a file over the notch and let go on the new **AirDrop** disc: AirDrop opens at once, with no detour through Coucou. The disc sends out waves, and the whole card turns blue when the file is on it. Dropped on Mochi as before, the file now has an **AirDrop** button next to the question and the email, and a **…** menu: Messages, the Mac's Share menu, copy the file, copy its path, show it in Finder
- **Several files at once** — Coucou kept only the first file of a drop. AirDrop, email, Messages, Share and copy now take them all, and the notch says how many ("notes.pdf +2"); the question to Claude is still about the first one, by name in the … menu. Files leave under their own names, and a long name no longer runs off the card
- **Allow and Deny from the iPhone reach the Mac sooner** — the iPhone app could show « Allowed » while the Mac hadn't got it: the Mac looked for your answer in everything that had changed in iCloud, and on a busy day it didn't find it before the request expired. That search now reads only what it needs and resumes where it stopped, even after a restart. With the next version of the iPhone app, which names its answer after the request, an Allow lands in about 2 s. Answers to questions work the same way
- **Chat from your Android phone through your Mac** *(GitHub build)* — with its own switch, off by default: the phone talks to the model your Mac's chat uses, with the Mac's key, which never leaves it. Text only (by @Rhytam23)
- **Your Android phone sees more of your Mac** *(GitHub build)* — Mochi's outfit follows the Mac's, and new switches in Settings → Android phone (all off by default) show the files an agent changed, last week's recap and the service cards you tick (by @Rhytam23)
- **Start a task and search your memory from your Android phone** *(GitHub build)* — Settings → Android phone has two new switches, both off by default: the phone can start Claude Code, Codex, Cursor Agent or Antigravity in a project you worked in lately, and search your memory (it gets titles and short excerpts, never a whole conversation) (by @Rhytam23)
- **Yandex Music pill** *(GitHub build)* — title and artist, a progress bar you drag to seek, play/pause and previous/next, read from the system's Now Playing (no permission, no account; no cover or volume), and Mochi dances while it plays (#837 by @PeachyCad)
- **The Telegram and WhatsApp recap no longer asks for blind taps** *(Mochis)* — the morning recap had up to eight *Open the PR* and *Post the reply* buttons that didn't say which PR or what text they'd post. It now has one button, **See what's waiting**, that sends the newest ten, each with its PR or issue, the text it would post and its own buttons; the rest are counted and wait in Coucou. `/waiting` does the same
- **What waits for a click clears itself** *(Mochis)* — a review or a reply for a PR or an issue that was closed or merged, PRs to close that are all closed already, an older proposal for the same PR as a newer one, and anything older than a week are dropped on their own, once an hour, as if you had clicked Discard: nothing is posted. Mochis that run in the Coucou Cloud are cleaned too, and the Cloud drops them as well. `brain mochi prune` does it now and says what still waits (coucou-brain 0.15.10)
- **The memory finds what you did with the other AIs** *(coucou-brain 0.16.0)* — the search now reads Codex, Gemini CLI and Qwen Code sessions on your computer, and `brain import` takes a ChatGPT or DeepSeek export as well as Claude's; `brain search --source` filters on each of them
- **The memory plugs into every AI** *(coucou-brain 0.16.0)* — `brain connect` adds the memory (its MCP server) to Claude Code (with its hooks), Claude Desktop, Codex, Cursor, Gemini CLI, Antigravity, Qwen Code, Windsurf, OpenCode and VS Code. It shows the change first, and writes only with `--yes`, after a dated backup. brain also runs on Windows now: `claude.cmd` from npm works, and the Coucou app wakes the Mochis there
- **brain 0.16.4** — the Mochis, team lead and memory changes here come with it: `npm install -g coucou-brain@latest`

Fixes:

- **Open Claude** on a notification opens your last Claude Code session instead of just bringing the app forward (#1064 by @pterisaur)
- **A team lead reads this morning's reports, even when the Mac woke late** — asleep or off at the team's times, the Mac caught every Mochi up at once on waking, the lead first, so it read yesterday's reports and said its Mochis hadn't run. Leads now run after their team (coucou-brain 0.16.4)
- **A team lead reads GitHub again on a busy repository** — with hundreds of open PRs, its GitHub read (every PR with its review state, in one ask) took over a minute and stopped, so the report said GitHub couldn't be read and sent no one. It now reads the PRs without their review state, asks that only for the 25 newest, tries once more after a timeout, and still gets the CI and the issues when the PRs don't come back (coucou-brain 0.16.3)
- **A team lead with no repository** writes its one message again, without an empty « Sent » part (coucou-brain 0.16.2)
- **Mochis: memory and Ship Log work again** *(Memory, Mochis)* — the hourly memory and the Mochis now find Claude Code where its installer puts it (`~/.local/bin`) even when the background task's PATH leaves it out: every session had been failing with `spawnSync claude ENOENT`, so the memory stopped growing and Ship Log had nothing to write from
- **Ship Log and the briefs read what was merged on GitHub** — the commits of the week are read from the remote's default branch after a fetch, not only from your local copy, which is often behind
- **A failed Mochi says why** — the error Claude Code writes in its reply is shown instead of an empty `claude a échoué (1) :`, in your language; when your Claude login has expired, Coucou says so and how to fix it (`claude`, then `/login`) (#1336)
- **The memory keeps out brain's own sessions** *(Memory)* — the conversations brain has with Claude to digest your memory or run a Mochi are never digested themselves, even when their marker sits too far in the file: they're recognised by their temporary folder. A memory that took some in is cleaned at the next ingestion: their pages go, and so do the memories only they brought, even when a session was digested more than once (coucou-brain 0.15.8)

## Android 0.7.2 — 2026-12-27

- **Coucou for Android 0.7.2**, by @Rhytam23 (versionCode 9)
  - **The year recap waits for 3 days of counting** — the phone only counts from the day it runs this version, so the recap now shows once it holds at least 3 days of the year, instead of a nearly empty year for someone who installed it the day before. Days after 31 December don't count for the year that ended. If you installed 0.7.1, install this one over it

## Android 0.7.1 — 2026-12-27

- **Coucou for Android 0.7.1**, by @Rhytam23 (versionCode 8)
  - **Your year, as a story** — from 29 December to 5 January, Home says your year is ready: **Play my year** opens full-screen slides with Mochi, one fact each: the tasks your agents finished, the type your answers make you (Trusting, Balanced, Careful or Hands-Off), your top three agents, and the whole year on one card. Tap to go on, tap the start side to go back, hold to pause. It has a light and a dark version that follow the app's theme, and it stands still with animations off.
  - **Share my year** — the last slide makes a picture on the phone and opens Android's share menu. It holds counts, the type and the agent's name; nothing leaves the phone unless you send it.

## Android 0.7.0 — Unreleased

- **Coucou for Android 0.7.0**, by @Rhytam23 (versionCode 7)
  - **Custom themes** — Settings → Display → **Import a theme file**: a small `.json` with a background, a text and an accent colour (`{"name": "Midnight", "background": "#0B0F1A", "text": "#E6EAF5", "accent": "#7AA2FF"}`) makes a whole theme; optional `surface`, `line`, `textDim`, `onAccent`, `danger` and `dark`. Colours are `#RRGGBB` or `#AARRGGBB` only, the file is at most 4 KB, and anything else in it is ignored (nothing is downloaded or run). A file whose text is hard to read (under 4.5:1 on the page and the cards), whose button disappears into the page or whose given colours do not read is refused with a message and nothing changes; it stays on the phone. Mochi and the state colours stay the same (asked in #1086)
  - **Allow it to run in the background, in one tap** — Android pauses apps on a locked phone, and a permission request cannot reach a paused app, with nothing to say it was missed. Settings now offers, to every paired phone Android still restricts, a card whose button shows Android's own *"Allow Coucou to run in the background?"* dialog; Home still shows it after a connection that dropped with the screen off. The app only asks: you answer, and you can undo it in Android's settings. Samsung keeps its two-step route (Sleeping apps is a second place the dialog does not touch). This adds the `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` permission, which Google's store restricts: this build is installed from the release page, and a store build would drop that line and keep the settings route
  - **26 skins in Mochi's wardrobe** — the PC's skins (alien, apple, bear, cape, cat, ghost, robot, strawberry, top hat…) come to the phone: Settings → Mochi's wardrobe, after the outfits. Mochi wears one in Home's hero and in the wardrobe's preview like any outfit (the island and the small Mochis are never dressed): hats drop on, faces fade in, fruits and the robot recolour his body, and a nose or a screen follows his eyes. A skin is a small data file the phone reads with the PC's own rules (formulas parsed, never run; every number and colour checked), and every drawing call was compared with the PC's, number by number, on every skin in five head poses and the fade states. The phone also understands a `skin:` choice sent by the computer; the computer's phone link does not send one yet, so pick a skin on the phone
  - **Nine more outfits** — headlamp, hard hat, monocle, knight helm, deerstalker, captain hat, headset, aviator cap and straw hat, the outfits of Mac 0.8.0's ready-made Mochis, drawn like on the PC. They were added to the phone's source after 0.6.0 and ship now
  - **Mochi no longer weighs down 120 Hz phones** — every Mochi on screen (the hero, the small ones in the agent list) was redrawn on every frame, 120 times a second on a 120 Hz screen. Frames that come too soon are now skipped, so a 120 Hz screen draws him 60 times a second and a 60 or 90 Hz screen is left as it was; his motion runs at the same speed. The same fix as Mac 0.6.1
  - **Winter theme** — from 23 December to 5 January (the phone's calendar), every screen but the camera gets light snow and a faint frosty tint, Home's card gets a little snowman made of three stacked Mochis, and a Mochi on *Auto* wears a scarf on the days the season has nothing for him. It is always on inside those dates and off everywhere else, so there is no switch (an older "off" is ignored). An outfit or a skin you chose is never replaced. The snow stops with the screen off, in the background or with animations reduced (then it is a still picture), so it costs nothing when you do not see it.
  - **Your year with Coucou** — from 29 December to 5 January it says "Happy New Year" and shows a card with what the phone counted: agent tasks finished, permissions allowed and denied, the agent used most, and the real day counting started ("Since 9 Dec 2026", counted on this phone only; the totals begin with this version, so it never claims a full year). On the island if you have it on, otherwise on Home. Closed once, it never comes back for that year. The phone keeps only counts, never a command, a file or a message, and nothing goes anywhere.
  - **Mochi's room** — Settings → Display → *Mochi's room* (off by default) adds a little room to Home, as on Windows, Linux and the Mac, drawn in the app (no pictures): Mochi naps on the bed when nothing runs, sits at the desk while an agent works, and runs to the door when one asks you something, where a light turns on over the door and a tap opens the request. He wears the outfit you chose, and the room is dark at night. It is furnished like a real room: striped wallpaper over panelling, a plank floor with a rug, curtains, a picture, a shelf of books, a quilted bed, a desk with drawers, a keyboard and a mug, a door with a mat, and fairy lights that glow at night. The CI weather and the frames of your tools are not here: the phone does not receive that data.
  - **Start a task with another agent** — when your computer offers it (the new `launchAgents` capability, with the session sheet's `launch`), the sheet shows a picker: Claude Code, Codex, Cursor Agent or Antigravity, the iPhone's four. The `launch` message carries an optional `agent`, left out for Claude Code, so nothing changes for a computer that does not know it. **Needs the updated Windows app** (it must offer `launchAgents`); an older computer shows the Claude Code-only sheet as before.
  - **Search your computer's memory from the phone** — when your computer offers the new `memory` capability, Home gets a *Search my memory* row: type a few words, the computer searches its own memory and the phone shows up to 20 short results (title, a few lines, source, date). They are shown in memory only, never saved or logged, and forgotten when the screen closes; the screen is hidden from screenshots and says plainly that it stays on your computer. **Needs the updated Windows app** (it must offer `memory`); without it the row is not shown.
  - **Party time** — a short greeting when Home opens, drawn in the app: snow, "Merry Christmas" and Mochi in a Santa hat on 24 and 25 December; fireworks, confetti, "Happy New Year" and Mochi in a party hat on 31 December from 18:00 and on 1 January. The greeting opens like an app's splash screen, a full-screen gradient with a bigger Mochi, and fades into Home; on 25 December Santa's sleigh and two reindeer, drawn in the app, cross the sky. Once a day, a tap closes it, it never shows with animations off, and it has its own switch in Settings → Display. On 1 January the year recap card comes after it.
  - New text in the 16 languages (winter theme, year recap, Mochi's room, agent picker, memory search, party time), listed in `android/i18n/REVIEW.md` for a native speaker to check

## 0.10.0 — December 4, 2026

- **Mochi teams with a lead** *(GitHub build)* — Mochis → Team now shows your Mochis by project, each team under its name and repositories, its lead on top. A **Team Lead** reads what its Mochis did, what waits for your click and the team's pull requests, issues and CI, sends up to four of them with a precise ask, and writes one report. In a team whose lead is on, only the lead speaks: no card or message from each Mochi, and what went wrong is in its report. Give a team a mission in one sentence and the lead picks who does what, in what order; you trim the plan and run it. Make or change a team in one sheet; fold it; turning the lead on wakes the whole team. Nothing is merged, closed or posted without your click
- **Your Mochis on Telegram and WhatsApp** *(GitHub build)* — Mochis → Telegram: paste a @BotFather token (kept in the Keychain), pair one chat with /start and a code, and your Mochis write there after each run or in one morning recap. From the chat: /mochis, /waiting, /recap, /team and a mission, /run, /last, /pause, /wake, or @Name to talk to one. "every day at 7:30" or "pause until monday" changes a Mochi in a sentence. The same works in your own WhatsApp chat, through Coucou's WhatsApp integration. A proposal only reaches GitHub on a button tap. Pick, per Mochi, where it reports: the notch, the iPhone, Telegram or WhatsApp
- **PR Triage, a Mochi for busy repositories** *(GitHub build)* — a new ready-made Mochi that reads your whole pull request queue against your repository's CLAUDE.md, every Monday at 7:30 (or every morning): the best first, then what needs work, the duplicates and what goes against the rules, what can wait, and the weakest. PRs whose files moved since are noted. What it would close is one proposal, 15 PRs at most each with its own comment, closed only on your click. It never merges, and stays on your Mac
- **Make your own Mochi in 4 steps** *(GitHub build)* — **New Mochi**: its job (one sentence is enough: Claude writes its name, instructions, wake-up and outfit), what wakes it (a time, GitHub, a mail, a watch, **after another Mochi**), what it may do, and its look, with a hat and a face accessory. A dry run shows what it would write before it's saved. **Hire a Mochi** lists the ready-made ones as job offers, and the creator suggests Mochis from the tasks Memory saw you redo. A Mochi can now **learn from its runs** (a notebook it reads again next time), get a personality (tone, length, language), be given your tools (GitHub, Stripe, Vercel, Resend, Cal.com, n8n, Notion, Crypto, Mail: what Coucou already shows, never a key), be duplicated, pinned, grouped by team, and **exported** to a .mochis.json file or imported from one
- **What each Mochi got done** *(GitHub build)* — a click on a Mochi opens its sheet: next wake, runs and success over 30 days, the PRs it opened and that were merged, reviews and replies posted, and the time saved (an estimate). A fourth view, the **status board**, moves each Mochi between Asleep, At work, Waiting for your OK and Done today
- **The community's Mochis** *(GitHub build)* — Mochis → Team → **From the community**: teams shared in Coucou's repository (Maintainer team, Night shift, Solo builder to start), read from GitHub only on your click. Imported Mochis arrive off and asking first. Share yours with a pull request: see community/mochis in the repository
- **Memory → Copies** *(GitHub build)* — the last 30 texts you copy stay in memory (gone when Coucou quits), and **Keep** saves one on your Mac. Claude can sum a kept text up or correct it, the way Flow cleans up dictation; the correction only replaces it on your click. Passwords copied from a password manager are left out
- **Memory → Screenshots** *(GitHub build)* — every ⌘⇧S and ⌘⇧2 capture stays 30 days instead of the last 20, day by day: open it, drag it where you want it, copy it, show it in the Finder or put it in the Trash
- **Plans, said plainly** *(GitHub build)* — each offer says where its AI comes from (your Mac, your Anthropic key, or included), what the credits buy in Mochi runs, and what runs in the Cloud. A link such as `coucou://plans` on the website now opens the page in Coucou
- **Open the agent's window on a pill click** *(optional)* — Settings → General: a click on a session's pill also brings its terminal or editor forward. A pill with a request waiting stays on its card (#1108 by @rollecode, on Windows and Linux too)
- **Claude Desktop can be the main pill**, for those who run Claude Code only from the Claude app (#1181 by @m-r-souffir)
- **Maestri** is recognised as a Claude Code host (#1168 by @Ohualtex)
- **The crew** — there is a hidden page somewhere in the Coucou window, for everyone who built it. Seven clicks
- **brain 0.15.6** — `brain team plan|run|set|lead`, `brain mochi draft|try|notes|export|import|schedule|snooze|stats`. `npm install -g coucou-brain`

Fixes:

- **A timed-out approval stays marked on its pill** until the session moves on (#1143 by @Ohualtex)
- **Mochi on the desktop stays above your windows** after he flies back (#1252 by @tatsuki26)
- **An island opened by an alert folds again** after the auto-close delay (#1253 by @tatsuki26)
- **Coucou finds brain when Node comes from nvm** with a short default alias such as `22` (#1254 by @nicolas-de-letter)

## Windows and Linux 0.8.4 — December 15, 2026

- **The memory no longer spends your Claude limit in the background** — Coucou used to read your whole history of Claude Code sessions on its own, with no limit and no question, as soon as the memory was set up. Now the background run does nothing at the default depth (Search only); choosing Live digest or Full backfill asks first, saying that it uses your own Claude account. It then reads at most 20 sessions a day (`dailyLimit`), only one run at a time, and stops after three failures in a row or when Claude says a limit is reached, in more of the ways Claude says it (coucou-brain 0.16.1: **Update brain** in Memory › Sources, or `npm install -g coucou-brain@latest`) The Memory page shows *Summing up 3 of 20 conversations…* with a Stop button, and turning the switch off or closing Coucou ends a run in progress, with the `claude` calls it started.
- **Connecting Claude Code on Windows** — Connect no longer fails with `spawn EINVAL` when Claude Code was installed with npm: brain now starts Claude Code's own `claude.exe` (or the script behind `claude.cmd`) instead of the `.cmd` shim, and skips a `.cmd` left behind by an older install (coucou-brain 0.16.1)
- **A Graph you can read with a young memory** — with a few hundred memories, the stars spread over the whole disc instead of crowding the black hole, they're bigger, with a soft halo, and each project's name shows from 3 memories. The first frame is drawn right away, so the Graph never opens on a black screen

## Windows and Linux 0.8.3 — December 10, 2026

- **Memory › Graph no longer stays black** — the black hole is traced at 320 pixels at most and every third frame, a slow graphics card halves it, a software renderer or a lost GPU context gets the plain shadow, and anything that breaks the drawing is said over the galaxy instead of leaving it black
- **Memory › Sources › Reading depth** — search only, live digest (Claude sums up each new conversation into memories), or full backfill (your past conversations too, a few a day): the memories and the Graph fill up from there, as on the Mac
- **Connecting Claude Code when its settings are already right** — when the hooks are already in settings.json but the coucou-brain server isn't in Claude Code's own list, Connect says so and adds it with `claude mcp add`, instead of showing nothing to change and staying unconnected

## Windows and Linux 0.8.2 — December 10, 2026

- **Settings › Phone, laid out like the Mac's** — cards of settings, each with its title and what it does on the left and its switch on the right; the pairing code and its notes in their own card; the services and the chat models as orange ticks instead of the system's blue boxes. Nothing changes in what the page does

## Windows and Linux 0.8.1 — December 10, 2026

- **Memory › Graph** — your memory as a galaxy around a black hole (you), as on the Mac: your projects, your conversations and what was retained from them, linked. Drag to turn around it, scroll or pinch to zoom, click a project to fly into it, click a star to open its page; **Home** sums it all up, **Memories** lists and filters them
- **Memory › Copies** — what you copy, kept at hand: the last 30 copies stay in memory only, **Keep** saves one on the PC, and Claude can sum a kept text up or correct it. What password managers mark as not to be watched (Windows) and Coucou's own pastes are left out; *Watch the clipboard* turns it off

## Windows and Linux 0.8.0 — December 10, 2026

- **The Coucou window, laid out like the Mac's** — the sidebar has Flow, Mail *(Windows)*, the Mochis and Memory, one section open at a time; every setting sits behind **Settings** at its foot, which slides the sidebar to the Settings menu (General, Flow, Agents, Integrations, Mail, Memory) with its way back; **Plans** shines at the top. The search field still finds any setting
- **Memory** — search everything you did with your AIs: Claude Code, claude.ai, Codex, Gemini CLI, Qwen Code, and ChatGPT or DeepSeek exports, with a filter per source and the conversation beside the results. **Patterns** shows the topics and errors that keep coming back and what Claude created, **Usage** which memories your agents actually use. Coucou installs coucou-brain with npm on your click (and Node.js with winget when it's missing), reads your conversations once, then keeps the memory up to date every 15 minutes while it runs. Everything stays on your PC
- **Your memory in every AI** — Memory › Sources plugs it into Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI, Antigravity, Qwen Code, Windsurf, OpenCode and VS Code: Coucou shows the change to the AI's settings file, writes it only after your click, and keeps a dated backup. ChatGPT, DeepSeek and claude.ai come in with their data export
- **The Mochis** — hire ready-made Mochis (PR Reviewer, Night Shift, CI Fixer, Prod Watch…), turn them on, run them now; they wake up on their own, and what they propose waits in **Results** with the text they would post: nothing is posted on GitHub without your click. **Cloud** signs in with GitHub and keeps them working while the PC sleeps, on your Anthropic key
- **Plans** — the offers, compared, with the questions people ask before they pay; payment goes through Stripe in your browser
- **Yandex Music pill** *(Windows)* — the same pill and card, cover included, read from the system media controls; the volume comes from the Windows mixer; **Open Yandex Music** goes through its `yandexmusic:` link, else **Get Yandex Music** opens its download page

## Windows and Linux 0.7.0 — December 4, 2026

- **Mochi's room** — the Mac's room comes to Windows and Linux: a page at the top of the Notch section, off by default. Mochi naps on the bed when nothing runs, sits at the desk while an agent works and runs to the door when one asks something; Deny and Allow wait under the room. The window shows your CI and deploy weather, the frames on the wall your tools (#1162 by @arnavaggarwal-dev)
- **The Wardrobe** — Settings → Wardrobe, with big previews: 26 new skins (hats, glasses, animals, fruits, a robot, a ghost…), and your own in the skins folder, as small data files checked when they load. The glow behind Mochi can take the skin's colour (#1025 by @CODEX-cpp)
- **Nine new outfits** — headlamp, hard hat, monocle, knight helm, deerstalker, captain hat, headset, aviator cap and straw hat
- **Open the agent's window on a pill click** *(optional)* — Settings → General: a click on a session's pill also brings its terminal or editor forward (#1108 by @rollecode)
- **The island on GNOME** *(Linux)* — on Ubuntu and other GNOME desktops the island sits under the top panel, its buttons answer and hovering it opens it (#1285 by @Mtheusgs)
- **Zed on Hyprland** *(Linux)* — "Open terminal" now brings the session's window forward on Hyprland, native Wayland windows such as Zed's included. Without `code`, "Open terminal" and the diff card's ↗ open the folder or file in Zed (#1155 by @untypequicode)
- **Type into the chat right after its shortcut** *(Linux, Wayland)* — the keyboard goes to the island when a shortcut opens it (#1109 by @rollecode)
- **WhatsApp messages show their time** (#1031 by @ce017)
- **NixOS module** — `programs.coucou.enable = true;`, with an optional desktop shortcut (#1115 by @DurianTheWAV)

Fixes:

- **The open Coucou window no longer keeps a CPU core busy** — about 100 % of a core on Linux before, 24 % focused and 10 % behind other windows now (#1149 by @Manos-G, fixes #792)
- **Mochi always finishes shrinking into the closed island**, and no frozen second Mochi stays over the compact island on Linux
- **The compact island's clock no longer runs under the plan pill**
- **German says « Erlauben »**, like the Mac

## 0.9.1 — December 1, 2026

- **Every ready-made Mochi in the Cloud** *(GitHub build)* — Coucou Cloud no longer runs only PR Reviewer. **Issue Triage** answers each new issue, **Night Shift** takes the oldest issue labelled `mochi` at night, **CI Fixer** looks into a failed run on your main branch, **Deps & Security** and **Ship Log** run on their day, **Release Prep** runs when you click Run, and **Prod Watch** checks your sites every 15 minutes, with no AI. Schedules follow your time zone. What a Mochi made waits for your click as before: a review, a reply on the issue, or a draft PR the Cloud opens from the files it changed, on a branch of its own, never on your main branch. The sandbox only ever reads your code. Only the **Memory Gardener** stays on your Mac: it works from your memory, which never leaves it. Mochis → Cloud: move a Mochi there with its switch
- **brain 0.9.1** — a Mochi in the Cloud no longer runs on the Mac's schedule, **Run** sends it to the Cloud, and turning it on or off reaches the Cloud. `npm install -g coucou-brain`

## 0.9.0 — December 1, 2026

- **A brand-new first launch** — Mochi wakes up in the notch, asks your name and sets Coucou up with you: the agents on your Mac come out as orbs around him (lit when Coucou already sees them), you see exactly which lines plugging one in adds before anything is written, and you answer a real request in the notch. Then you dress your editors' Mochis, pick the four pills on the right of the notch and paste the keys the ones that need it use (kept in the Keychain), see each feature on a page of its own with a live preview, and hire ready-made Mochis. **Back** (⌘[) returns to the page before, **Skip** skips one page and leaves nothing behind. Replay it any time: Settings → App → Onboarding *(GitHub build)*
- **Coucou Cloud: Mochis that work while your Mac sleeps** *(GitHub build)* — Mochis → Cloud: sign in with GitHub (a code shown in Coucou), give your Anthropic key, install the Coucou Cloud app on your repositories, and move a Mochi to the Cloud. For now the Cloud runs the Mochis that review new pull requests. What it made reaches your Mac like a Mochi's own run: in the notch, in Mochis → Results, and on GitHub only after your click (or right away for an Autonomous Mochi). The AI runs on your own Anthropic key: you pay Anthropic directly, and the Cloud is $9 a month, paid on Stripe in your browser (Coucou never sees your card), cancel any time. A Mochi only runs on repositories where you installed the app, with a token limited to that repository. Everything on your Mac stays free and open source
- **Plans** *(GitHub build)* — the **Plans** button next to Coucou's name opens a page with the offers side by side, a table to compare them and answers to the usual questions. Solo, Pro and Max, with the AI included and no key to set up, are coming
- **Settings in one place** — the sidebar keeps what Coucou does (Flow, Mail, Mochis, Memory), and every setting moves behind one **Settings** button at its foot, grouped by what it belongs to: General, Flow, Agents (a page per agent), Integrations, Mail, Memory. The search finds every setting on its new page. Mochi's room is no longer in the window
- **Autonomous Mochis** *(GitHub build)* — a repo Mochi can now be Autonomous (its editor → What it may do): it does what is safe and can be undone on its own — opens the draft PR, posts the review as a comment, replies on the issue — and tells you after. It never merges, pushes to main, approves or sends a mail
- **Mochis, the details** *(GitHub build)* — each run keeps what it cost (`brain mochi usage`); a review stops after 25 turns or 20 minutes and only runs the tests of the part the PR touches; a review is written in the PR's language; your sessions are read with Sonnet, and a usage limit no longer marks them failed. `npm install -g coucou-brain` updates the brain to 0.9.0

## 0.8.0 — November 29, 2026

- **Ready-made Mochis for your repositories** *(GitHub build)* — Mochis → Team → **Ready-made Mochis**: nine agents, each in its own outfit. **Night Shift** fixes the issues you label `mochi`, at night. **CI Fixer** looks into a failed CI run on your main branch. **PR Reviewer** reviews each new pull request. **Deps & Security** updates your dependencies once a week. **Issue Triage** answers new issues. **Ship Log** writes on Friday what shipped this week. **Release Prep** prepares the next version's changelog and number. **Memory Gardener** tidies your memory on Sunday. **Prod Watch** checks your sites every 15 minutes, with no AI, and only speaks when one goes down or comes back. Add one, pick its repository, turn it on
- **Nothing leaves without your click** *(GitHub build)* — a repo Mochi works in its own copy of your repository (a git worktree) with Claude Code and no network: no push, no `gh`, no `curl`. What it made waits for you — a draft PR, a review, a reply — in the notch and in Mochis → Results: **Open the PR**, **Post the review** or **Post the reply** does it with your own `git` and `gh`, **Discard** drops it. What is posted is written in the repository's language, and the notes it leaves for you never leave Coucou. A repository is checked before a Mochi gets it, and a GitHub error shows in its results instead of a silent nothing
- **Nine new outfits** — headlamp, hard hat, monocle, knight helm, deerstalker, captain hat, headset, aviator cap and straw hat, the outfits of the ready-made Mochis, are in Mochi's wardrobe too. Windows, Linux and Android draw them as well, from their next release
- **Mochis, the details** *(GitHub build)* — a Mochi can run once a week; **Read** in the notch opens that very result; code in a Mochi's result shows as code; `brain mochi due` says what each GitHub Mochi did, and `brain mochi list` what starts it. `npm install -g coucou-brain` updates the brain to 0.8.0

## 0.7.0 — November 29, 2026

- **Memory** *(GitHub build, optional)* — a new section of the Coucou window that remembers your Claude Code sessions and your Claude conversations (import your Claude.ai export in Memory → Sources). **Search** finds a past discussion in a second, **Graph** shows your projects as a galaxy you fly through, **Patterns** spots the tasks you keep asking Claude and writes their skill, and **Usage** shows which memories help the most, which you never use, and archives those in a click. Claude Code reads it too, at the start of a session and through an MCP server, only what relates to what you ask (Memory → Sources → What Claude Code receives). Everything stays on your Mac, secrets masked. Install it once: `npm install -g coucou-brain`, then `brain index`
- **Mochis, small agents that work from your memory** *(GitHub build)* — Mochis → Team → **New Mochi**: say what it writes and when (on demand, every day or on weekdays at a time you pick), and give it a colour and an outfit. The first one is ready to turn on: a **morning brief** of what moved on your projects, your open tasks and the memories that contradict each other. When a Mochi is done it shows up in the notch in its own colours, and **Read** opens its result in Mochis → Results. A Mochi can only write — no tools, no files, no internet — and it runs on your Claude subscription through Claude Code, or on an Anthropic API key kept in the Keychain, within a daily number of runs you set
- **A Mochi that drafts your replies** *(GitHub build)* — When: *When a mail arrives*, for your VIPs, every mail, or mails containing a word. With Mail open, it writes the reply from what your memory knows of the sender and the project; **Open the draft** opens Mail's reply with the draft pasted in, and you send it yourself. A Mochi never sends anything
- **Make a task into a Mochi** *(GitHub build)* — Memory → Patterns → **Make it a Mochi** on a task you keep asking Claude: Claude rereads those conversations and writes the Mochi, which opens in its editor for you to check before it's saved
- **A shorter sidebar** — the sections of the Coucou window fold, one open at a time: the one of the page you're on
- **Asleep, Mochi closes his eyes properly** — two small arcs, well apart, everywhere he sleeps (on a small Mochi they used to meet in the middle)

## 0.6.2 — November 24, 2026

- **Mochi's room** *(GitHub build)* — a new page at the top of the Notch section of the Coucou window, off by default: Mochi in a little room where every object is live data. He naps on the bed when nothing runs, sits at the desk while an agent works (code types itself on the screen) and runs to the door when one asks something: the permission request opens under the room with Deny, Always and Allow, each a click. The window is your weather: sun when the CI of your main branches and your last Vercel deploy are green, clouds while something builds, rain when a build fails, a storm when a deploy fails, stars at night. The frames on the wall are your connected tools with their logos — Stripe paid today, GitHub stars, the last Vercel deploy, n8n runs, your next Cal.com call — a click opens them. The clock gives the real time and the time coded with agents today, and the plant on the shelf grows with your streak. Under the room: time coded, approvals, deploys and streak for today, and the room's settings (door, weather, day and night, which tools hang on the wall). It only reads what Coucou already has, and draws nothing while it is off or the window is hidden. The idea came from the community

## 0.6.1 — November 19, 2026

- **Mochi no longer weighs down 120 Hz Macs** — on a ProMotion screen Mochi was redrawn 120 times a second, even folded in the notch: 35 to 60 % CPU, and as much again in WindowServer. He is now drawn at 60 fps while the island is open and 30 folded, the mini Mochis at 30, with the same motion on every screen; on a ProMotion Mac he also stops moving twice as fast (#1116, found by @liztim17)
- **Botan, the founders list** — the "Your Coucou so far" step of the card shown after an update has one more line: *Botan: Mochi is leaving the notch. Join the founders ↗*, which opens [louisraille.fr/botan](https://louisraille.fr/botan). Botan is Mochi on a little device that snaps onto the back of your iPhone. The Coucou page has the same link
- **No crash when Coucou asks for speech recognition** (#1128 by @luchdom)
- **Flow on macOS 27** — Flow no longer crashes when it reads your keyboard layouts (#1110 by @chennurivarun)
- **Flow pastes your words as heard** when the clean-up model answers or refuses instead of rewriting them (#1124 by @liztim17)
- **Hermes approvals** also work when Hermes is installed as a shell script that starts Python (#1080 by @liztim17)
- **Open terminal without VS Code** — the ↗ button opens the session's terminal when VS Code isn't installed, instead of nothing (#679, #1079 by @InesZenkri)
- **Long pill names** no longer run under Mochi (#1058 by @pterisaur)
- **Security hygiene** — the copied Android pairing link is marked as concealed for clipboard managers, and the editor fallback only opens a regular file (#1102 by @Ohualtex)
- **iPhone** — the app no longer waits on "Connecting to iCloud" at every launch: it keeps what it last synced and fetches only the changes (#1096 by @Ohualtex, in the next iPhone build)

## 0.6.0 — November 12, 2026

- **Start a Claude Code session from the notch** *(GitHub build)* — the terminal tab in the island's header, or ⌃⌥N: pick the project (the folders your sessions ran in, or any folder), type or dictate what Claude should do, and your terminal opens there with Claude Code and your words. Terminal, iTerm2, Ghostty, kitty, WezTerm and Alacritty; the prompt is never written into a command line
- **Drop a file on a session** *(GitHub build)* — drag a file over the notch (a ⌘⇧2 thumbnail, a capture, anything from Finder) and let go on one of the sessions listed on the right of the drop card: its terminal comes forward and the file lands in its prompt, as if dropped on the terminal itself
- **Screenshot of the whole screen, copied** *(GitHub build)* — ⌘⇧2 takes the whole screen the pointer is on, with the Mac's shutter sound. The picture is on the clipboard right away, so ⌘V pastes it into a chat (⌃V in Claude Code's terminal), and a thumbnail shows in the bottom right corner like macOS's own: drag it into a chat, a folder or a mail, click it to open it in Preview, swipe it to the right to put it away. It leaves by itself after a few seconds, and stays while the pointer is on it. Both screenshot shortcuts, the whole screen and a zone (⌘⇧S), now have their own Screenshots box at the top of Settings → Shortcuts, to change or turn each off (GitHub build; not in the App Store build)
- **Approve Antigravity commands from the notch** *(GitHub build, optional)* — turn on Settings → Antigravity → **Approve commands from the notch**, and a shell command that none of your Antigravity rules covers waits for you on the approval card, as with Claude Code: **Allow**, **Deny**, or **Reply in terminal** for Antigravity's own prompt (and its *Always allow*). Commands your rules allow or deny are left to Antigravity, and with no answer in 2 min, or Coucou closed, Antigravity asks in its terminal as before. Coucou can't see Antigravity's mode, so in Auto mode the notch also asks about commands Antigravity would have run on its own. Install the Antigravity hooks once more, then restart Antigravity: its command hook now waits up to 2 min (#934 by @Brendon20011007)
- **Android phone link** — Coucou for Android can now pair with your Mac, the way it already does with Windows and Linux (Settings → Android phone, off by default). Scan the QR code on the same Wi-Fi, see your agent sessions, and allow or deny a permission request from the phone; Allow still needs the phone's fingerprint or screen lock. Optional switches show session details, let the phone answer Claude Code's questions and show your plan usage. Coucou listens on your local network only while the switch is on, the certificate and the pairing code stay in the Keychain, and nothing runs while it is off (GitHub build; not in the App Store build)
- **Coucoudoro** — a work and rest timer in the notch: start, pause and stop from its card, lengths in Settings (#1055 by @PeachyCad)
- **Flow: one press starts hands-free** — a new setting: a short press of the dictation key starts hands-free, a hold stays push-to-talk (#1063 by @Brezinben, on Windows and Linux too)
- **Flow on your Claude plan** — with Claude's subscription switch on, clean-up, prompt mode and translation go through your own Claude Code, no API key (#971 by @NikitaBulichev)
- **Flow hears better on macOS 26** — the Mac's newer speech model when its languages are installed (#968 by @lovyestar); the history keeps what was heard beside the rewrite, with its own copy button (#952 by @lovyestar)
- **Mochi gets sleepy** after long hours with the agents, and fresh again after a break (#970 by @lovyestar)
- **Voice speed** — a Speed slider for Coucou's voice (#967 by @BilliamsFluster)
- **App Store build: a review, once in a while** — after a good moment (a few finished sessions on the Mac, a few decisions sent from the iPhone), never in the first days and once per version, Apple's own review request; macOS and iOS show it at most three times a year

Fixes:

- **Open terminal, ↗, Spotify and Music bring their app forward again on macOS 14+** (#678 by @orrrrli)
- **No approval card for Codex requests its own automatic reviewer handles** (#767 by @Danielweng0902)
- **The step ticker keeps moving after 20 steps** (#722 by @Arochell)
- **Claude plan gauge**: a stale session no longer moves the numbers back (#672), labels fit on one line in every language (#673), a shorter Russian reset label (#674), by @orrrrli
- **The finished card goes away when a new prompt comes** (#587 by @rollecode) and **the GitHub week strip is graded against its own week** (#611 by @rollecode)
- **Open terminal for external agents** such as Hermes reaches the right app (#991 by @liztim17); **T3 Code** is recognised as a terminal (#1030 by @rafahenrique-prime)
- **Mochi reads the memory pressure** as soon as he comes back on screen (#795 by @orrrrli)
- **iPhone link**: the relay is sturdier (#1035) and no longer retries a bad device token forever (#1036), by @hasnain-amir

## Windows and Linux 0.6.0 — November 21, 2026

- **The n8n card fills in on start** and shows each new execution, with its sound (#1093, #1095 by @Ohualtex)
- **Hardening** — the hook pipe only accepts your own account, Coucou's folders are restricted to you, and the hook relay is checked by its SHA-256 (#1076, #1100 by @Ohualtex)
- **Start a Claude Code session from the island** — the terminal tab in the island's header: pick the project (the folders your sessions ran in, or any folder), say what Claude should do, and your terminal opens there with Claude Code and your words. Windows Terminal or PowerShell on Windows; your own terminal on Linux. The prompt is never written into a command line
- **Drop a file on a session** — drag a file over the island and let go on one of the sessions listed on the right of the drop card: its window comes forward and the file's path lands in its prompt
- **Approve Antigravity commands from the island** *(optional)* — the Mac's setting comes to Windows and Linux: turn on Settings → Agents → Antigravity → **Approve commands from the notch**, and a shell command that none of your Antigravity rules covers waits for you on the approval card: **Allow**, **Deny**, or **Reply in terminal** for Antigravity's own prompt. Commands your rules allow or deny are left to Antigravity, and with no answer in 2 min, or Coucou closed, Antigravity asks in its terminal as before. Reinstall the Antigravity hooks once, then restart Antigravity: its command hook now waits up to 2 min
- **Relay settings for testers** — the *Away from home Wi-Fi* block in Settings → Android phone stays hidden until a relay is ready for everyone, but now shows when Coucou starts with `COUCOU_RELAY_SETTINGS=1` (or when a relay is already on), so the Android relay link can be tested; how in [docs/RELAY_DEPLOY.md](docs/RELAY_DEPLOY.md)
- **Start a Claude Code session from your Android phone** *(optional, off by default)* — Settings → Android phone → **Let the phone start Claude Code sessions**: Coucou for Android 0.6.0 can then pick one of the projects of the island's own list and say what Claude should do, and your terminal opens here as from the island, through the same launcher (the prompt is never written into a command line). The phone is told the projects' folder names only, never a path, and cannot name a folder itself; it asks for its fingerprint or screen lock each time; at most 6 sessions in 10 minutes. A session started from the phone always starts in Claude Code's standard permission mode, whatever your own settings say, so it asks for approval. With the switch off the phone is offered nothing. Not on the Mac yet (by @Rhytam23)
- **Approve OpenCode from the island** — OpenCode's permission requests get Allow and Deny on the island; with no click, OpenCode asks as usual (#442 by @ValentinoMartz)
- **A card answered in the terminal goes away** — allow or deny in the terminal (or Claude's app) and the island's card closes by itself (#740 by @arnavaggarwal-dev)
- **Flow: one press starts hands-free** (#1063 by @Brezinben)
- **Flow: hide the pill until you dictate** *(optional, off by default)* — Flow → Settings → **Hide the pill until I dictate**: the pill shows only while you dictate, record a call or get a message, and the dictation key still works (by @Rhytam23)
- **« OK Coucou » with a Brazilian or a Spanish accent** (#828 by @afpruivo, #791 by @alexisrja)
- **Cal.com bookings in detail** — month, day, then the booking (#1006 by @lazarevtill); **notes exported where you choose** *(Windows)* (#1007 by @lazarevtill)
- **WhatsApp's ↗ opens WhatsApp Desktop** at the open chat, else WhatsApp Web (#1070 by @Joshuabarradas234)
- **PDFs in the Google AI and OpenAI chats** — their text goes along; and the island leaves the drop card when a drag goes out (#1038 by @Ohualtex)
- **Open terminal selects the session's herdr pane** (#1062 by @Brezinben)
- **NixOS** — a Nix flake to build and run Coucou (#954 by @DurianTheWAV)

Fixes:

- **Less memory** from the windows nobody is looking at *(Windows)* (#1022 by @CODEX-cpp)
- **The island and its overlays stay off the taskbar and Alt+Tab** *(Windows)*, the upload bar moves with Mochi, and a background task's notification no longer shows as the session's prompt (#726, #731, #735 by @arnavaggarwal-dev)
- **Settings → General follows changes made from the island**, and a failed drop's note no longer reopens a folded island (#695, #696 by @mahach666)
- **Instant page switches in Settings** *(Linux)* (#906 by @RomainBrocheton)
- **The finished card goes away when a new prompt comes** (#587) and **the GitHub week strip is graded against its own week** (#611), by @rollecode
- **Botan, the founders list** — the second step of the card shown after an update has one more line, *Botan: Mochi is leaving the notch. Join the founders ↗*, which opens [louisraille.fr/botan](https://louisraille.fr/botan). The card is a little taller for it

## Android 0.6.0 — November 21, 2026

- **Coucou for Android 0.6.0**, by @Rhytam23 (versionCode 6)
  - **Start a Claude Code session from your phone** — a row on Home, **New Claude Code session**: pick one of the projects your computer lists, write what Claude should do, and send. Your terminal opens on the computer with Claude Code and your words, and the session shows on the phone like any other. Sending asks for your fingerprint or screen lock, like Allow. The phone sees the projects' folder names only and cannot type a path; the sheet says whether it was sent, refused (and why) or got no answer. It needs Coucou 0.6.0 on Windows or Linux with Settings → Android phone → **Let the phone start Claude Code sessions** turned on (off by default); with an older computer or a Mac the phone says "Your computer doesn't offer this yet" and everything else works as before
  - **Spoken alerts** *(optional, off by default)* — Settings → Sound → **Spoken alerts**: the phone says one short line with its own voice when an agent needs you or finishes, like "Claude Code needs your approval". It names the agent and the kind of event, never the command, a file name or the message, and it never answers anything. Silent in Do Not Disturb, on silent or vibrate, during a call, and when the phone has no offline voice for the app's language; a finish also follows the agents you muted and your quiet hours. No network, no microphone
  - The texts of both are in the app's 16 languages (written by a machine, listed in `android/i18n/REVIEW.md` for a native speaker to check)
  - **Quiet hours: "To" reads as the end of the hours** in Indonesian, Russian, Simplified Chinese, Bengali, Hindi, Spanish and Brazilian Portuguese; it was the "To" of a message's recipient
  - **Settings → Vibration for a request: "Standard" is no longer cut to "Stan…"** on a narrow phone; the three choices keep their look with less space inside each pill

## Android 0.5.0 — November 13, 2026

- **Coucou for Android 0.5.0**, by @Rhytam23 (versionCode 5)
  - **A steadier link through your own relay** — the connection no longer drops after a quiet moment (from #554 by @rollecode), and the phone reconnects at once when the computer comes back instead of waiting on a dead connection (from #1041 by @lazarevtill). The relay settings are still hidden on Windows and Linux, so this is for testers for now (see Windows and Linux 0.6.0)
  - **Swipe the island up to put it away** — it goes back into the camera hole and stays there while the same thing goes on (the same agent working, the same request); anything new brings it back down. TalkBack has a *Dismiss the island* action for it
  - **Nothing is lost with the swipe** — a finish, an error, a usage limit or a question becomes a quiet notification, and a permission request keeps its own notification with Deny and Allow
  - **Hide the island in Do Not Disturb** *(optional, off by default)* — Settings → **Hide the island in Do Not Disturb**: while the phone is in Do Not Disturb, nothing drops from the top of the screen; requests still arrive as notifications, which Android handles by its own Do Not Disturb rules
  - **The island fits again** when the phone is rotated or the screen resolution or font size changes while it is open
  - **Six more languages** — German, Japanese, Korean, Traditional Chinese and Thai (from #1043 to #1047 by @Ohualtex) and Italian (from #974 by @roccordx); the app now has 16 translations

## Android 0.4.0 — November 3, 2026

- **The island sits in the middle again** when the screen resolution is set below the panel's (#900 by @pfTheTrial)
- **Coucou for Android 0.4.0** — works with a Mac as well as with Windows and Linux: pair it the same way (Settings → Android phone on the Mac, then scan the QR code). The app itself does not change for this; the Mac speaks the same link as the PC. Needs the Mac release that carries the Android phone link

## Windows and Linux 0.5.9 — November 3, 2026

- **The island never disappears** — once closed, a small island stays at the top of the screen, as on a Mac without a notch: Mochi in it (he blinks and looks around), or the time, the date, your Claude usage or what's playing (Settings → General → Closed island shows). Hovering it brings the compact island, and it always wakes up again
- **✕ folds the open island** — at the top right, as on the Mac, with the Mac's icons in the header; the Claude plan card fills its card again
- **Dictation keeps your language** — it no longer starts in English and switches mid-sentence when you speak right away
- **Your own dictation key** — Left Ctrl, Left Alt and Left Shift join the list, or record a shortcut of your own (Alt + Shift + F, F9…). On Windows its letter no longer reaches the app in front, and a held Alt or Win opens no menu
- **Silence while you speak** *(Windows)* — videos, music and calls go quiet while Coucou listens to you, then come back (Flow → Settings → Microphone)
- **The Coucou window comes alive on Windows** — the particles and the little Mochis of each page now show, on the deep black, and follow your voice while you dictate; thin scrollbars without arrows, one box for the settings search
- **A forgotten call stops by itself** — the Notetaker stops recording after 15 minutes with nobody speaking, or after 4 hours
- **Lighter on the processor** — the island no longer follows a cursor that is far from it, and the closed island polls nothing
- **Claude API models** — the model picker lists your account's models and keeps your choice (#1000 by @lazarevtill)
- **Flow keeps your edits** — a dictionary, snippet, style or history change that can't be saved says so and lets you retry (#1003 by @lazarevtill)

## 0.5.8 — October 31, 2026

Fixes by @Ohualtex.

- **Approval comes back after a question** — answering a question now brings back the approval that was waiting behind it (#993 by @Ohualtex, #851)
- **Questions stay put** — a new permission request or switching pills no longer sends a waiting question back to the terminal; opening the island shows it again (#994 by @Ohualtex, #852)
- **Desktop Mochi stays visible** — Mochi no longer disappears from the desktop when you switch apps (#992 by @Ohualtex, #921)
- **Dropped files no longer overwrite each other** — a second file with the same name is kept beside the first, and the copies Coucou keeps are cleaned up after 7 days (#986 by @Ohualtex, #856)
- **No misplaced Writing Tools button** — the island's text fields no longer show the macOS Writing Tools button near the notch (#997 by @Ohualtex, #936)

## Windows and Linux 0.5.8 — October 31, 2026

Fourteen fixes and features by @Ohualtex.

- **Permission requests wait their turn** — up to 5 requests now queue in the island instead of the second one going back to the terminal (#984 by @Ohualtex, #870)
- **Claude Desktop cards** *(Windows)* — permission requests and questions from Claude Desktop sessions are answered from the island (#441 by @Ohualtex, #328); **Claude Desktop pill on Linux**: Anthropic's Linux app gets its pill, and ↗ opens it (#975 by @Ohualtex, #941)
- **Plan usage in the compact island** — a new option shows your Claude plan percentage next to the agent dots; click it for the details (#979 by @Ohualtex, #889)
- **Alerts from every pill** — a new option: when another pill finishes or hits an error, the island shows it for a moment, then your pill comes back (#976 by @Ohualtex, #942)
- **Flow pill in a corner** — bottom-left and bottom-right join bottom, left and right in Flow settings, out of the way of a centred dock (#980 by @Ohualtex, #958)
- **"Open terminal" brings the window forward** *(Windows)* — Coucou raises the session's terminal or editor instead of falling back to VS Code (#704 by @Ohualtex, #604)
- **The dictation pill stays out of sight when dictation is off** *(Windows)* — it is parked off-screen at launch and draws nothing while hidden (#699 by @Ohualtex, #698, #711); the idle Flow pill lets clicks through until the pointer is on it (#981 by @Ohualtex, #929)
- **The island sits under a taskbar at the top** *(Windows)* — it starts below a top taskbar, on every display, instead of covering it (#989 by @Ohualtex, #956)
- **Uninstalling keeps your status line** *(Windows)* — the status line Coucou stands in for is saved outside the folder the uninstaller removes, and an existing copy is moved there at launch (#995 by @Ohualtex, #855)
- **Apps opened from Coucou keep your own display settings** *(Linux)* — browsers, editors and apps no longer inherit Coucou's GDK and GStreamer overrides (#977 by @Ohualtex, #859)
- **Gitea and Forgejo Actions CI** — the default branch's CI shows the latest Actions run when the instance reports no commit statuses (#988 by @Ohualtex, #891)
- **The sidebar follows the language** — changing the language now relabels the Coucou window's sidebar and the dictation status too (#705 by @Ohualtex)

## 0.5.7 — October 31, 2026

GitHub build: the App Store build is unchanged.

- **Mail in the notch** — the Mail pill searches every Apple Mail inbox from its magnifier: free words, `from:anne`, `subject:"May quote"`, and quick filters (All, Unread, Important, Today). Click a message to read it in the notch, which grows under the Mail card; Open, Reply (Mail's own window: nothing leaves from Coucou), Mark as read, Important, Junk, and in ⋯ Always important (VIP) or Always ignore this sender. The unread badge is just the number. Coucou no longer slows Mail down: it reads messages in small batches, never with whole-mailbox searches, and waits for Mail to settle after it opens
- **Mail sorted for you** — a Mail section in the Coucou window: Overview, Rules, Banned words, VIP. **Sort new messages automatically** (off by default) looks only at what arrives after you turn it on, each message once: VIPs are flagged, banned words (whole words) send to Junk, then the first rule that matches marks as important or read, sends to Junk or moves to a folder. A journal lists every action with its reason and **Undo**. Coucou never deletes a message
- **Your mail in the chat** — turn on **Mail** next to the model and the chat's AI sees your 40 newest messages and can answer with a plan: sort, reply drafts, sends, or a mail merge that gives each recipient their page of a PDF. The plan shows as a card; nothing happens before **Send me a test** or **Run**, which waits 5 seconds (Cancel). Works with every chat provider, key or subscription
- **Search the settings** — a field at the top of the Coucou window's sidebar finds any setting as you type, whatever the accents; a click opens the page, scrolls to the box and makes it glow. Enter opens the first result
- **Coucou in a corner of the screen** — Settings → General → Display → Position, or drag Mochi to a corner and let go: a magnet shows where he'll land. At rest, a small rounded tile with Mochi alone; hover it and the other pills come out one after the other. Open, Mochi sits in the corner with the other pills' Mochis on a quarter circle around him; click one and they swap places. Drop him at the top centre to bring him back to the notch

## Windows and Linux 0.5.7 — October 31, 2026

- **Mail with classic Outlook** *(Windows)* — the Mail pill reads the classic Outlook already open on your PC through its own COM objects: no sign-in, no app to register at Microsoft, no admin consent, and Coucou never starts Outlook. Search and filters, reading and actions, the Mail section with automatic sorting, rules, banned words, VIPs and a journal with Undo, and the chat's Mail switch with plans that run only after Run, as on the Mac. Outlook's scripts use unique temporary files that are always removed, and a script that hangs is stopped and reaped (#1004 by @Ohualtex). The new Outlook for Windows has no COM objects and Linux has no Outlook, so the pill is for classic Outlook only
- **Search the settings** — a field under the brand in the Coucou window's sidebar finds any setting as you type; Enter opens the first result, Esc clears it, and the box found glows (#1002 by @Ohualtex)

## 0.5.6 — October 30, 2026

- **Chat on your own AI subscription** — Settings → Chat → Your AI subscriptions: one switch per provider. On, the chat goes through the provider's official terminal tool, signed in with your own account: Claude Code (Claude plan), Antigravity CLI or Gemini CLI (Google AI plan), Codex CLI (ChatGPT plan), and two new choices in the chat, Cursor CLI and GitHub Copilot CLI. Off, the API key as before. Replaces 0.5.5's hidden rule (empty the key and Claude Code answers): each row says whether the tool is installed, how to install it and how to sign in, and the chat's model chip names the tool that answers. Every run is read-only (plan or ask modes, no shell, no edits), loads none of your hooks, MCP servers or extensions where the tool lets Coucou turn them off, saves no session, and searches the web for the chat only; a dropped file is read with no web. Coucou reads no credential. GitHub build: the App Store build is sandboxed and still needs a key
- **The tools are found where you installed them** — nvm, fnm, Volta, Bun, pnpm, Homebrew or the tools' own installers, and else through your login shell (a Claude Code installed with npm under nvm was not found before)
- **Korean** (#880 by @lovyestar) **and Japanese**: 16 languages

## Windows and Linux 0.5.6 — October 30, 2026

- **Chat on your own AI subscription** — the same switches as on the Mac in Settings → Chat (Claude Code, Antigravity CLI or Gemini CLI, Codex CLI, Cursor CLI, Copilot CLI), read-only runs, and the phone's chat takes the same path. Through npm's `.cmd` shims on Windows the prompt goes in on stdin. Without a key and with Claude's switch off, the chat asks for a key instead of answering through Claude Code anyway; Flow's clean-up and the notes of a call still use Claude Code when no key is saved
- **Korean** (#880 by @lovyestar) **and Japanese**: 14 languages

## 0.5.5 — October 29, 2026

- **Chat on your Claude plan, no API key** — with no Anthropic key saved, the chat is answered by your own Claude Code (`claude -p`), signed in with your account. Each run loads none of your settings or hooks, no MCP server, saves no session, and may only search the web or, with no web at all, read the file you dropped (copied alone into a folder of its own). GitHub build: the App Store build is sandboxed and still needs a key. Saving a key switches back to the API
- **Each session apart behind its pill** — two terminals or two VS Code windows stay one pill, but each session keeps its own name, steps and finish; a session waiting for you takes a place in the grid beside the pill, and the open card lists the sessions (#878 by @NikitaBulichev, #429)
- **Questions from several sessions wait side by side** instead of sending each other back to the terminal, and every waiting question reaches the iPhone (#877, #874 by @NikitaBulichev)
- **Sessions named after their title** — Claude Code's own title when you never used /rename, so two sessions in one repository no longer both read its folder (#876 by @NikitaBulichev)
- **Claude Code on a remote machine** — the relay runs on a Linux server reached over SSH, follows `COUCOU_SOCKET`, and counts VS Code Remote sessions as VS Code; setup in [docs/REMOTE.md](docs/REMOTE.md) (#875 by @NikitaBulichev)

## Windows and Linux 0.5.5 — October 29, 2026

- **Chat on your Claude plan, no API key** — with no Anthropic key saved, the chat, Flow's clean-up and the notes of a call run through your own Claude Code (`claude -p`), signed in with your account. Each run loads none of your settings or hooks, no MCP server, saves no session, and may only search the web or, with no web at all, read the file you dropped. « OK Coucou » still needs the key. Saving a key switches everything back to the API (#903 by @RomainBrocheton)

## 0.5.4 — October 29, 2026

Reliability: bugs reported by @romainb82 and others, fixed by the community.

- **The hook server never gives up** — one failed connection no longer stops Coucou from hearing Claude Code until the next launch (#872 by @seongj-un, #853)
- **Your own hooks are safe** — installing or removing Coucou's hooks only touches Coucou's own entries, never a hook of yours whose path mentions "coucou" (#944 by @rahul05ranjan, #854)
- **No crash without a microphone** (#950 by @gabbe-swe, #949)
- **"Hide after" is used** — the delay set in Settings now hides the compact island (#780 by @Ohualtex, #675)
- **Nothing drawn over the real notch while hidden** (#789 by @orrrrli); a third-party agent's finished card no longer says "Claude Code finished" (#865 by @Ohualtex, #593)
- **Service pills tell the truth** — n8n no longer replays an old run as new at launch, and keeps each run's real time (#948, #861); Stripe no longer adds different currencies together (#938, #860); GitHub counts the stars of all your repositories, past the first 100 (#939, #862); Kraken keeps tickers such as XTZ and ZRX whole (#926, #863). All by @Ohualtex
- **WhatsApp statuses aren't chats** — a contact's WhatsApp Status and channel posts no longer show up as a conversation in the WhatsApp pill (#901, same fix as #910)

## Windows and Linux 0.5.4 — October 29, 2026

Reliability: 25 community fixes, shared with the Mac where they apply.

- **The hook relay never gives up** — a failed pipe connection no longer stops Coucou from hearing Claude Code (#872 by @seongj-un, #853); the pipe no longer crashes under many connections (mio 1.2.4, #911 by @afpruivo)
- **Windows: an approval card goes once the terminal has taken over** (#890 by @afpruivo, #857); the hooks go where `CLAUDE_CONFIG_DIR` points (#810 by @afpruivo)
- **Settings saved at the same moment no longer collide** (#888 by @Ohualtex, #858)
- **The Flow pill's buttons take clicks** and the pill keeps its edge (#760 by @arnavaggarwal-dev, #759); on Linux its toolbar folds even when the leave event is lost (#946 by @dougkusanagi, #584)
- **Windows: the Settings window opens even when creating it at startup failed** (#807 by @afpruivo, #775); the last edit stays on the ticker after Claude Code finishes (#846 by @afpruivo, #840); the chat field keeps the focus after an answer (#931 by @ce017); no coloured bar under Mochi at 150 % scale (#867 by @PythonTilk)
- **WhatsApp groups show their names** instead of "Group <id>" (#907 by @arnavaggarwal-dev)
- **OpenCode 2 sessions finish properly in the island** (#808 by @afpruivo, #717)
- **Service pills tell the truth** — n8n, Stripe and GitHub, as on the Mac (#948, #938, #939 by @Ohualtex)
- **Linux: 24-bit microphones work for Flow and notes** (#785 by @eduardo-qts); on Arch, the desktop entry uses the portal's app id (#947 by @rahul05ranjan, #804); the build has no warnings left (#893 by @ZouaouiB)

## Windows and Linux 0.5.3 — October 22, 2026

WhatsApp comes to Windows and Linux, as on the Mac.

- **WhatsApp in the island** *(experimental)* — your incoming WhatsApp messages in a green pill, one row per conversation with initials, name, the last message and the unread count; photos, voice messages and documents show as a label. Click a conversation to read its last ten messages and reply: Enter sends, Shift+Enter starts a new line, Esc goes back. Mochi smiles at a new message. Groups stay quiet unless you're mentioned, chats you ignore never show, and read receipts go only when you open a conversation or reply. Off by default: Settings → Integrations → WhatsApp
- **Install WhatsApp in one click** — Coucou downloads GOWA, the open-source gateway, from its GitHub page, checks it against the SHA-256 GOWA publishes, starts it on this computer only and shows the QR code to scan; **Update** fetches GOWA's latest version, and your own GOWA or OpenWA goes under **Advanced**. Messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. Use it on your own account only: WhatsApp may restrict accounts that abuse it
- **Statuses aren't chats** — a contact's WhatsApp Status and channel posts no longer show up as a conversation in the pill (#910 by @afpruivo, reported by @orphic07 in #901)
- **Mochi stays whole on another monitor** — moving the island or Mochi on the desktop to a screen with another scale no longer cuts him off or blurs him; the mini Mochis and the wardrobe follow too (#892 by @ZouaouiB, tested on two monitors by @afpruivo; fixes #344)

## Android 0.3.0 — October 22, 2026

- **Coucou for Android 0.3.0**, by @Rhytam23 — a bigger release (versionCode 3). It works with Coucou 0.5.0 or later on Windows and Linux; the weekly recap needs Coucou 0.5.2 on Windows or Linux.
  - **Clearer link** — Home names the likely cause when the computer is out of reach (computer closed, other network, phone link off); predictive back; the ongoing notification is updated only when its text changes.
  - **Permission requests** — choose the vibration (default, short, off) and whether a request wakes the screen (off by default). Allow still needs your fingerprint or screen lock, and approvals are never muted or hidden.
  - **Look** — a light theme (System, Light, Dark) and the phone's own colours on Android 12 and later; Reduce motion, TalkBack in words, large text and 48 dp touch targets.
  - **Nine more languages** — French, Spanish, Brazilian Portuguese, Simplified Chinese, Hindi, Bengali, Russian, Indonesian and Arabic (right to left), with a language picker.
  - **Quick actions** — launcher shortcuts (Chat, Recent decisions, Pair again), a Team widget, and Share to Coucou (the text lands in the chat box and is never sent).
  - **Weekly recap and history** — last week's counts on Home (optional, off by default, behind its own switch on the computer), search and export of recent decisions as text, and a per-agent mute for finished, failed and limit notices (requests and questions are never muted).
  - Fixes #629: the *Away from home Wi-Fi* section only shows when the pairing carries a relay (#682 by @Rhytam23)

## 0.5.3 — October 22, 2026

Mochi tells you a new version waits, and after the update he shows you what it brings.

- **Mochi turns blue when a new version waits** *(macOS, GitHub build)* — once you agreed to look for updates, a newer Coucou turns Mochi blue with a little up arrow whenever he has nothing else to tell you, in the notch and in the menu bar, and opening the notch shows **Update now** first (it is also the first line of the menu). Later hides it for a day. Approvals and questions always come first
- **What's new, after the update** — once Coucou updated itself, the notch shows what the new version brings (with an icon each, in your language), then *Your Coucou so far*: agent sessions, time with your agents, lines written, approvals from the notch, words dictated and time saved with Flow, calls transcribed. All of it is counted on your Mac and never leaves it
- **Buy Mochi a coffee** — Coucou stays free and open source; if it saves you time, the last step of What's new has a coffee for Mochi (Stripe, the same page as Coucou's website)

## Windows and Linux 0.5.2 — October 22, 2026

- **Mochi turns blue when a new version waits** — once you agreed to look for updates, a newer version turns Mochi blue with a little up arrow, in the island and in the tray, and opening the island shows **Update now** first. Later hides it for a day. Approvals and questions always come first
- **What's new, after the update** — the island shows once what the new version brings, then *Your Coucou so far* (counted on your computer, never sent) and **Buy Mochi a coffee**
- **GitLab and Gitea** — two new pills like GitHub's: open merge and pull requests, reviews asked of you, the default branch's CI and your activity, for gitlab.com or your own instance; tokens stay in the system's credential store (#831 by @Andrey89711, from #591 and #585)
- **Weekly recap on Coucou for Android** — Settings → Android phone → *Show my weekly recap on the phone*: last week's counts only, off by default (#682 by @Rhytam23)

## 0.5.2 — October 20, 2026

New versions now come to you: Mochi says it in the notch and one click installs it. Plus four new languages and a round of community work.

- **New version in the notch** *(macOS, GitHub build)* — Coucou asks once whether it may look at its releases on GitHub; then, a few times a day, Mochi tells you when a new Coucou is out: **Update now**, What's new, Later. The click downloads it from GitHub, checks it is Coucou at the announced version, signed with its developer's Developer ID and notarized by Apple, swaps the app and restarts. Also in the menu bar and in Settings → General → Updates (Check now). Nothing is checked before you say yes, and nothing about you is sent
- **Four new languages** — German and Turkish (by @Ohualtex), Thai (by @XBalanceZ) and Traditional Chinese (by @shawn-t516): 14 languages in Settings → General → Language
- **Homebrew** — `brew tap louis-cfm/coucou https://github.com/Louis-CFM/coucou`, then `brew install --cask coucou` (#340 by @espensgr)
- **Plan approval from the notch** — when Claude Code has a plan ready, the card offers the terminal's own choices: Auto mode, Manual, or Change plan, which brings the terminal forward to type the change (#703 by @orrrrli)
- **The pill's name** — a Claude Code session's pill is named after its `/rename` title, else the folder it started in (no longer the subfolder it moved into), and with several sessions it follows the one that is working (#761 by @orrrrli)
- **Quiet when you're watching** — a turn that ends while its terminal is in front only takes a badge: no sound, no reveal (#719 by @orrrrli)
- **Alerts from every pill** — Settings → General → Behavior → *Open for every pill's alerts*: another pill that finishes or fails opens the notch for a moment, then the pill you had comes back (#683, asked by @Arochell). Off by default
- **Claude Desktop chats** *(GitHub build, experimental)* — Mochi jumps when a regular chat reply is ready in the Claude app, while you're elsewhere (#686, idea by @GreGCerisier). Settings → Agents → Claude Desktop chats, off by default; it uses Accessibility and reads nothing of the chat
- **Antigravity questions** — when Antigravity asks you something, its pill says so with a sound (#709 by @Ohualtex, #690)
- **Conductor** — Claude Code sessions run from Conductor land on the Claude Code pill, and Open terminal brings Conductor forward (#793, asked by @victorlohezic)
- DeepSeek, Qwen and Moonshot chats work again: streaming sent the wrong key (#803 and #730 by @itgoodojo, fix from #667 by @pedrozampiroli)

## Windows and Linux 0.5.1 — October 20, 2026

- **New version in the island** — Coucou asks once whether it may look at its releases on GitHub, then tells you when a new one is out. On Windows, **Update now** downloads the installer that matches how you installed Coucou (setup.exe or MSI), checks its SHA-256 against the one GitHub publishes, installs it and comes back by itself; the portable exe and Linux get the release page. Settings → General → Updates and the tray menu too (#812, plan by @afpruivo)
- **German and Turkish** (by @Ohualtex): 12 languages
- **Optional clock** in the middle of the compact island, for the place a Mac has its notch: Settings → General → Show clock in the island (#788 by @eduardo-qts)
- **Antigravity questions** — the pill turns to a question with a sound and the island shows up (#709 by @Ohualtex)
- **Linux**: the Coucou window no longer keeps a core busy once closed, on KDE and other desktops whose webview doesn't report it hidden (#792, reported by @Michael-1103)
- The island's error view shows the real error and who stopped

## 0.5.1 — October 18, 2026

- **WhatsApp in one click** *(macOS, GitHub build)* — no more GitHub, zip or Terminal: Settings → Integrations → WhatsApp → **Install WhatsApp**. Coucou downloads GOWA, the open-source gateway, for your Mac (about 15 MB, once), checks it against the SHA-256 GOWA publishes, starts it, and shows the QR code to scan. It starts and stops with Coucou, and **Update** fetches GOWA's latest version. Your own gateway (GOWA by hand, OpenWA, another address) moves under **Advanced**
- GOWA started by Coucou no longer fetches its own web dashboard from GitHub at each start (Coucou is the interface)

## 0.5.0 — October 18, 2026

WhatsApp in the notch, Mochi who feels your Mac, a screen capture for Claude, and dictation that writes prompts or translates. All of it free and open source.

- **WhatsApp in the notch** *(macOS, GitHub build, experimental)* — your incoming WhatsApp messages in a new green pill, one row per conversation with initials, name, the last message and the unread count; photos, voice messages and documents show as a label. Click a conversation to see its last ten messages and reply: Return sends, Shift-Return starts a new line, Esc goes back. Mochi smiles at a new message (with a sound if sounds are on). Groups stay quiet unless you're mentioned, chats you ignore never show, and read receipts go only when you open a conversation or reply. It goes through an unofficial gateway that runs on your Mac ([GOWA](https://github.com/aldinokemal/go-whatsapp-web-multidevice), or [OpenWA](https://github.com/rmyndharis/OpenWA)), which Coucou can start and stop for you; scan its QR code right in Settings → Integrations → WhatsApp. Nothing leaves your Mac: messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. Use it on your own account only: WhatsApp may restrict accounts that abuse it. Off by default; see [WhatsApp (experimental)](README.md#whatsapp-experimental)
- **Mochi feels your Mac** — under full processor load he panics (hops, trembling eyes, sweat), he flushes when the Mac is warm, puffs up when memory is short, gets heavy eyelids under 20 % battery and falls asleep under 10 %; plugging in wakes him. Point at Mochi to see why ("CPU 94 % · node, Google Chrome"). Read only while Mochi is on screen. Settings → General → Mochi and your Mac
- **Screen capture for Claude** *(macOS, GitHub build)* — ⌃⌥X: select part of the screen, Mochi swallows the image, then Paste (⌘V, or ⌃V in a terminal where Claude Code takes images), Copy, Annotate (arrows, boxes, pen) or Ask Claude. With a capture on the island, holding the Flow key pastes the image, then your words
- **Flow: prompt mode and translation** *(macOS, GitHub build)* — what you say can become a structured prompt for an agent (goal, context, steps, constraints), or be pasted in another language: about 70 languages and regional variants. One Claude call with your key; if it's late, your words are pasted as heard. Coucou → Flow → Settings
- **Notetaker** — the other person's voice coming back through your speakers is no longer written as yours, one voice is no longer split into two persons, and Claude fixes misheard words and keeps the names it learns for your next calls. Any line can be edited or given to another person
- **iPhone** — a request you open from a notification now says whether it expired or was already answered on your Mac
- The island's error view shows the real error and who stopped (Claude Code, an agent or n8n), with buttons that work; no false "your words are copied" after dictating into Electron apps; the Coucou window's sidebar is centred

## Windows and Linux 0.5.0 — October 15, 2026

Windows and Linux catch up with the Mac's 0.3.0 and 0.4.0: the Coucou window, Flow dictation, the Notetaker and « OK Coucou ». All of it free and open source.

- **Coucou, the app** — Coucou now has its own window and sits in the taskbar. On the left, **Flow** (Dictation, Notetaker, Statistics, Dictionary, Snippets, Styles, Settings), then **Notch** (General, Active pills, Agents, Chat, OK Coucou, Integrations, Android phone, Shortcuts): the settings you had, in the same place as on the Mac, with the little Mochis walking around each page. It opens when you launch Coucou yourself, not when it starts with your computer (Flow → Settings → App)
- **Flow dictation** — hold a key anywhere (right Ctrl by default, or right Alt, right Shift, Ctrl + Win / Ctrl + Super), speak, let go: your words are pasted where you type. Two quick taps keep it listening hands-free until the next tap; Esc cancels; the pill's toolbar pastes the last dictation again. Clipboard history managers leave the dictation out and the clipboard gets back what it held. Off by default. On Linux it works on X11 and on Wayland: there the desktop holds the key for Coucou through its shortcuts portal (Ctrl+Alt+V unless you pick others) and the first paste asks once to let Coucou type for you
- **Parakeet, on your computer** — dictation, the Notetaker and « OK Coucou » run on NVIDIA's Parakeet through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), on the CPU: accurate, offline, 25 languages. Nothing is downloaded until you click Download (about 700 MB, once, checked against its SHA-256)
- **The pill** — the same see-through pill as on the Mac, at the bottom of the screen or on its left or right edge: hover it for the toolbar (dictate, record a call, open Coucou), Mochi and nine dots that follow your voice while you speak, messages in a bubble next to it
- **Your words, your way** — Dictionary, Snippets, Styles per app (an optional clean-up by Claude with your own key) and Statistics, as on the Mac. The history stays on your computer, kept as long as you choose
- **Notetaker** — click Record a call: Coucou records your microphone and what the computer plays (WASAPI loopback on Windows, the PulseAudio or PipeWire monitor on Linux; no bot joins the call), shows the words live, then writes the transcript person by person — you, Person 2, Person 3… which you can rename — with a summary, key points and to-dos by Claude with your key. Copy it as Markdown or export it. The audio is deleted once the transcript is written; tell the people in the call that you record
- **« OK Coucou »** — say it, then ask anything, in any of Parakeet's languages: add or swap pills, play, pause or search on Spotify, how much you made on Stripe today, what your agents are doing, the weather or the news (web search), open an app, prepare an email that opens in your mail app for you to send. Claude is the brain, with your own key; only the words after « OK Coucou » leave the computer, never audio. Coucou answers in the pill and out loud, with the system's voice or ElevenLabs with your key. Off by default: Notch → OK Coucou
- **Spotify on Windows** — the Spotify pill and card, read from the system media controls, and Mochi dances to it (#493 by @alexisrja)
- The island's size follows the webview's zoom, so it no longer comes up cut on scaled displays (#467 by @Ohualtex); pill labels leave room for Mochi (#522 by @Ohualtex); the Claude Desktop pill opens the Microsoft Store app through its link (#417 by @Ohualtex); the Claude Code pill has the same name everywhere (#409 by @Ohualtex); the OpenCode plugin works with OpenCode 2 (#530 by @Ohualtex)

## 0.4.0 — October 14, 2026

Coucou becomes a real app: a window in the Dock, dictation everywhere on the Mac, and notes of your calls. All of it free and open source.

- **Coucou, the app** *(macOS, GitHub build)* — Coucou now has its own window and sits in the Dock. Open it and everything is in one place: on the left, **Flow** (Dictation, Notetaker, Statistics, Dictionary, Snippets, Styles, Settings), then **Notch** (General, Active pills, Agents, Chat, Integrations, Voice, Shortcuts), the same settings as before. The window opens when you launch Coucou yourself, not when it starts with your Mac; ⌘, opens the settings, and the Dock icon can be turned off in Settings → App. Each page has its own colour and a band of little Mochis that walk around, wave, hop and react when you poke them, over a deep black with particles that drift away from the pointer
- **Flow dictation** *(macOS, GitHub build)* — hold a key anywhere on the Mac (right ⌥ by default, or fn, right ⌘ or right ⌃), speak, let go: your words are pasted where you type, like Wispr Flow. Two quick taps keep it listening hands-free until the next tap; Esc cancels; ⌃⌘V pastes the last dictation again. ⌘V follows your keyboard layout, clipboard managers leave the dictation out, and the clipboard gets back what it held. When no text field has the focus, the words are kept on the clipboard and a message says so. Off by default; it needs the Accessibility permission to see the key and paste
- **The pill** — a small see-through pill rests at the bottom of the screen while Flow dictation is on. Hover it and it opens into a toolbar: Mochi, dictate hands-free, record a call, open the Coucou window, each with its tip. When you speak, Mochi and nine dots rise and fall with the low and high notes of your voice. Put it at the bottom, on the left or on the right of the screen: on the sides it stands up and everything in it is stacked. Messages (a dictation kept on the clipboard, a microphone that is off) show in a bubble next to it, with a button to act
- **Your words, your way** — **Dictionary**: names Coucou always spells right, and replacements (« cloud code » → « Claude Code »). **Snippets**: say a short phrase, the whole text is pasted, untouched. **Styles**: an optional clean-up by Claude with your own key (no « um », no repeats, your corrections applied), as said, natural or polished, per app. **Statistics**: words, time saved, speed, words per day and the apps you dictate in. Your history stays on your Mac, kept as long as you choose
- **Parakeet** *(macOS, GitHub build)* — dictation can run on NVIDIA's Parakeet through [FluidAudio](https://github.com/FluidInference/FluidAudio), on the Mac's Neural Engine: more accurate, offline, 25 languages. Nothing is downloaded until you click Download in Coucou → Settings (about 650 MB, once); until then the Mac's own recognition is used. Apple silicon only
- **Notetaker** *(macOS, GitHub build)* — click Record a call: Coucou records your microphone and what the Mac plays (no bot joins the call), shows the words live, then writes the transcript person by person — you, Person 2, Person 3… which you can rename — with a summary, key points and the to-dos, by Claude with your key or by Apple Intelligence on your Mac. Copy it as Markdown or export it. The pill turns red with the time and a button to stop. Notes stay on your Mac and the audio is deleted once the transcript is written; tell the people in the call that you record

## Android 0.2.0 — October 13, 2026

- **Home-screen widgets** — nine to pick from, each with a real preview in the widget picker: Mochi at a glance, Mochi's mood, Approvals waiting, Finished today, Plan usage, a one-line status with four buttons, all your agents, Mochi big (Mochi, plan usage and six buttons), and the agents summary, now on the same card. The colour follows your most urgent agent: orange when something waits for you, blue while it works, green when it's done, grey when the computer isn't there. Plan usage has its own colours (teal, yellow from 75 %, red from 90 %, with the time it resets). Read-only: the buttons only open a screen of the app, and a request is always decided in the app, behind your fingerprint. No background refresh: they redraw when something changes, plus once at midnight so Finished today starts again at zero, and that count stays on the phone (#620 by @Rhytam23)
- Working notes that were not meant to ship are gone from `android/` (#618 by @Rhytam23)

## Android 0.1.0 — October 11, 2026

- **Coucou for Android**, by @Rhytam23 — your agents, Allow and Deny with your fingerprint or screen lock (even on a locked phone), answers to Claude's questions, chat through the computer's own keys, plan usage and services, an optional island over other apps, a widget, a quick-settings tile and an ongoing notification. It pairs with Coucou 0.4.0 or later on Windows or Linux. Android 11 or later, English only; a signed APK on the [release page](https://github.com/Louis-CFM/coucou/releases/tag/android-v0.1.0) (#501 by @Rhytam23)

## Windows and Linux 0.4.0 — October 11, 2026

- **Your Android phone** — Settings → Android phone: the link for [Coucou for Android](android/README.md), an opt-in server on your local network, off by default (nothing listens until you turn it on), paired with a QR code and a pinned certificate. "Pair again" disconnects every phone, a command too long to show in full can only be allowed on the computer, and each extra (session details, answers, chat through your own keys, file changes, plan usage, services) has its own switch (#500 by @Rhytam23)
- **Plan usage**: Settings and the README say that the Claude gauge needs the Claude Code command-line tool, not the Claude desktop app (#479 by @Rhytam23)
- Newer versions of the GitHub actions in the build workflows (#499 by @Rhytam23)

## 0.3.0 — October 11, 2026

- **« OK Coucou »: talk to Mochi** *(macOS, GitHub build)* — say « OK Coucou » and ask anything, in English or French. Claude is Coucou's brain, with your own Anthropic API key: add or swap pills, play music, ask how much you made on Stripe today, your GitHub stars, your Vercel deploys, what your agents are doing, search the web, open an app. It keeps the thread, asks back when something is missing, and listens again for your answer. Speech recognition runs on your Mac; your words and the data Coucou reads to answer go to Anthropic, never audio. Turn it on in Settings → Voice
- **Emails by voice** — « send an email to Enzo to tell him the image is ready »: Coucou finds the address in your contacts, writes the email, opens it in the notch, and you drop an attachment on the notch if you want one. Nothing is sent until you click Send
- **Mochi lives the conversation** — he listens (his eyes follow your voice), thinks, talks back, and winks when he's done. The answer shows under the notch: click it to read it in full. You can open the island while he talks
- **His voice** — the Mac's voices with Woman / Man and pitch, the best installed voice picked automatically (Premium voices recommended), or ElevenLabs with your own key
- **Smoother and lighter** — animations at the display's full rate, a hidden island that really rests, and less background work everywhere (pollers, logs, Mochi on the desktop)

## Windows and Linux 0.3.0 — October 9, 2026

The first Linux release since 0.1.1, so on Linux it also brings everything in Windows and Linux 0.2.0 below.

- **Open on hover**: the island opens when the pointer reaches it and folds again shortly after it leaves; a click inside keeps it open — Settings → General, off by default
- **Your own sounds**: put a file named like one of Mochi's sounds (`finish.wav`, `approval.mp3`, `greet.m4a`…) in the sounds folder to replace it — Settings → General → Open sounds folder, Reload sounds
- **A colour of your own for each Mochi**: click a pill's colour dot in Settings (#320 by @shakibbinkabir)
- **Mochi to the desktop from the keyboard**: `Ctrl+Alt+D` sends him out and brings him home, like ⌃⌥D on the Mac
- **Keyboard in the open island**: `Ctrl+↑` / `Ctrl+↓` move through the GitHub lists and `Ctrl+O` opens the row; `Ctrl+E` opens the latest diff
- **Spotify pill** *(Linux)*: the track, play/pause and next on the pill; the cover, progress with seek, shuffle, repeat and volume on the card, read from Spotify over MPRIS — and Mochi dances to it, in the island and on the desktop
- **Global shortcuts on Wayland** *(Linux)*: registered with the desktop through the GlobalShortcuts portal (KDE Plasma 6, GNOME 48+, Hyprland, COSMIC…); where there is none, the commands to bind by hand stay in Settings → Shortcuts
- **Open terminal brings the terminal forward** *(Linux)*: on X11 and KDE Plasma (Wayland too), and the right tab in kitty; GNOME on Wayland still opens the folder in VS Code
- Antigravity runs its tools again: Coucou answers "ask", so Antigravity keeps its own prompt and nothing is allowed on its own (#317 by @kobaltgit)

## Windows and Linux 0.2.0 — October 8, 2026

The Windows and Linux app catches up with the Mac, from 0.1.1 to 0.2.1 — everything except Apple Music and the iPhone, which depend on macOS and iCloud.

- **Agents**: Codex, GitHub Copilot CLI and Muse Code sessions with Allow / Deny in the island; Gemini CLI, Antigravity, Cursor Agent, OpenCode, Amp and Hermes sessions on their own pills; Claude Code sessions from the Claude app on Windows. Install them all from Settings → Agents, which shows the diff and takes a dated backup before writing — one hardened writer for every agent's config (#278 by @Totopo27, #298 by @kobaltgit, #231 by @BeyondBirthday07)
- **Questions**: answer Claude Code's multiple-choice questions from the island; answers are checked against the questions asked, and a question answered in the terminal takes the card down (#216 by @PythonTilk)
- **The permission card** comes up for every agent, brings its pill forward, can be folded without answering, and never decides on its own
- **Chat**: Anthropic, Google AI, OpenAI and OpenRouter, switchable by clicking the model name; local models through Ollama, LM Studio or any OpenAI-compatible server, streamed, thinking hidden; Markdown answers with a copy button; full answers; your first name in the greeting; `COUCOU_ANTHROPIC_BASE_URL` for a gateway, https only (#161 by @4rchila, #166 by @AlphaIsYour, #173 by @AinzDerErste, #206 by @Totopo27)
- **Plan usage**: Claude's 5-hour and weekly limits and Codex's, in the island header (#171 by @AinzDerErste)
- **Live diff**: each file Claude edits shows in the ticker with its +N −M, and a click opens the diff; the finished card shows Claude's final message
- **GitHub**: your pull requests with their CI, reviews waiting for you, the CI of your default branches, alerts when CI turns red or green, and your contribution grid
- **Mochi**: the wardrobe and seasonal outfits, the new greeting and its sound, and Mochi on the desktop (Windows, X11 and layer-shell compositors)
- **Keyboard shortcuts** from anywhere, changeable in Settings → Shortcuts; the defaults never type an AltGr character on French, German, Spanish, Italian or Portuguese keyboards
- **Weekly recap** on Monday mornings, shareable as an image; history stays on your computer
- **Pills**: declare the tools you use and pick your main one; hook-based pills no longer ask for a key; "Open terminal" brings the session's own window forward on Windows
- **10 languages**: English, 中文, हिन्दी, Español, العربية, Français, বাংলা, Português (Brasil), Русский, Bahasa Indonesia — Settings → General → Language (#228; picker from #226 by @alexisrja)
- **File drop** works from every Explorer view, and Cancel works (#240 by @KauaDc, #126); only files a real drop delivered can be read
- **Linux**: auto-close on KDE/Wayland and GNOME (#160 by @4rchila, #136), the island at the top on GNOME (#149 by @betodoescher), pinned to its display on Hyprland and Sway with a display picker (#227 by @chuxclay), GNOME large text no longer cuts the island (#122), an Arch Linux PKGBUILD (#299 by @FabioLukas123, #230)
- The step ticker no longer stops at a session's 20th step (#265 by @PythonTilk), ticker steps keep their own line (from #203 by @shakibbinkabir), `tauri dev` no longer crashes on EBUSY (#202 by @Andrev-91)

## 0.2.3 — October 8, 2026

- **Terminal sessions**: Claude Code sessions started in Warp, Terminal, iTerm, Ghostty, cmux or Orca show in the notch, and "Open terminal" brings back the app the session runs in. Answering their questions and permissions from the notch is opt-in — Settings → Agents (#282 by @guerraOrzc, #238 by @mateuslamaral)
- **Spotify pill**: what's playing in Spotify, with play/pause and skip (#246 by @JhoanG956)
- **A colour of your own for each Mochi**: click a pill's colour dot in Settings → Active pills (#320 by @shakibbinkabir)
- **Dictate in the chat** *(GitHub build)*: click the mic and talk in any of your languages — Coucou listens in your Mac's languages and keyboard layouts and keeps the one you spoke; right-click the mic to pick a language. On-device when the Mac supports it (#116 by @xynlaze234)
- **Open on hover**: the island opens when the pointer reaches the notch and closes when it leaves — Settings → General → Behavior, off by default (asked by felix11zx)
- **Your own sounds**: drop a file named after one of Mochi's sounds in the sounds folder to replace it — Settings → General → Sound (#116)
- Antigravity runs its tools again: Coucou answers "ask", so Antigravity keeps its own prompt and nothing is allowed on its own (#317 by @kobaltgit)

## 0.2.2 — October 8, 2026

- **Choose Mochi's screen**: the screen with the notch, the main screen, a specific display, or "Follow the mouse" — Settings → General → Display. The island moves right away and finds its place again when screens are plugged in or out; Mochi's gaze is right on any display arrangement (#236 by @steeven-th)
- **Claude Desktop pill**: Claude Code sessions started from the Claude app's Code tab get their own pill instead of being ignored; their permission prompts stay in the Claude app (#191 by @samuelmtz2000)
- **Codex plan usage**: a Codex pill next to the Claude one shows your Codex limits and free resets, read from the Codex CLI — Settings → Agents → Plan usage *(GitHub build)* (#244 by @Ace3Z)
- **Questions** show in full, with each option's description (#249 by @Mehdi-fsn)
- A pending permission can be folded away with Escape in the notch or the toggle shortcut, without answering it; Escape typed in another app never hides it (#290 by @jhannesreimann)
- Pills that run on hooks (Claude Code, Cursor, Codex, Gemini CLI, Antigravity, Copilot CLI, Muse Code, OpenCode, Amp, Hermes) say whether their hooks are installed instead of asking for a key (#183 by @TheodoreRiant)
- The chat keeps Claude's whole answer — web-search answers were cut after the first block (#67 by @RAMZI0TO99)
- `~/.claude/settings.json` is never rewritten from scratch when it can't be read, the backup must succeed before anything is written, and nothing is written if the file changed since the preview (#243 by @Fabian-2026)
- The auto-close delay set in Settings is respected (#25 by @Kamasoutra); reopening Coucou brings the island back (#270 by @AndersonPGS)
- Fixed a crash an hour after a file edit (#286 by @i87ce)
- Lighter when hidden: the island checks the pointer 8 times a second instead of 60 while it is hidden and the pointer is away from it

## 0.2.1 — October 7, 2026

- **Hermes Agent** (Nous Research, open-source): sessions appear in the notch — live tool steps, the final response when done, and the platform (Telegram, Discord…) when running via the gateway. Install from Settings → Agents → Hermes: it writes a small Python plugin to `~/.hermes/plugins/coucou/` and enables it in `~/.hermes/config.yaml`, with the same preview, backup and confirmation flow as other agents *(macOS, GitHub build)* (#288)
- Hermes approval requests show a "⏳ Approval pending in Hermes" step in the notch. Approving directly from the notch isn't supported yet — current Hermes versions (0.15.x) don't expose the transport API. The Approvals toggle in Settings will activate automatically once Hermes adds it (#288)
- Coucou never blocks Hermes: if the app is closed or unreachable, Hermes continues normally and handles approvals itself (#288)

## 0.2.0 — October 6, 2026

- GitHub Copilot CLI and Muse Code sessions show up in the notch: see every step live and approve or deny permissions right from the island. Install from Settings → Agents → Copilot CLI / Muse Code, which shows what will change in your config and backs it up before writing *(GitHub build)* (#263)
- OpenCode sessions appear in the notch via a small JavaScript plugin: install it from Settings → Agents → OpenCode. Same installer flow — preview, backup, confirm. OpenCode never blocks on the plugin (fire-and-forget), so Coucou never slows it down *(macOS, GitHub build)* (#263)
- Amp sessions appear in the notch the same way, via a TypeScript plugin: Settings → Agents → Amp *(macOS, GitHub build)* (#263)
- Weekly recap: on Monday morning, the first time an agent starts working or your Mac wakes, Coucou shows a card for the past week — time spent, sessions, files and lines changed, commands run, permissions and questions, plus your top agent, top project, busiest day and longest session. Open it any time from the menu bar with "Weekly recap" (#264)
- Share your week as a 1080 × 1920 image with Mochi: copy it, save it or share it from the notch. A privacy toggle lets you hide project names before sharing (#264)
- Everything stays on your Mac: the recap reads from a local history file (12-week rolling window) that never leaves your machine. Clear it any time in Settings → General → Weekly recap (#264)
- Coucou now speaks English, 中文, हिन्दी, Español, العربية, Français, বাংলা, Português, Русский and Bahasa Indonesia. Pick your language in Settings → General → Language, independent of your system locale. Translations welcome — open a pull request (#268)

## 0.1.9 — October 6, 2026

- Services up close on the iPhone: tap a service and your Mac fetches live data from its API — Vercel, GitHub, Stripe, Resend, Cal.com, n8n and Notion. The keys never leave the Mac; the detail is written to your iCloud encrypted (#251)
- Act from the iPhone: Vercel (redeploy, promote to production, cancel a build), GitHub (re-run failed jobs, approve, squash and merge), n8n (activate, deactivate, retry a failed run). Each action runs only if it was offered on an item in the last detail the Mac published for that service, is used once, and must be less than 5 minutes old. Nothing that moves money or sends an email (#251)
- The Live Activity starts 20 seconds after the Mac locks, not immediately, so a quick lock and unlock doesn't spend one of iOS's hourly starts. It starts right away when an agent is waiting for a permission or has a question (#251)
- After unlocking, the Live Activity waits 30 seconds before ending, in case the Mac locks again — useful on a laptop that goes to sleep the moment you put it down (#251)
- If the iPhone has no update token yet (iOS held back the start), and an approval or question is waiting, the Mac starts the activity again once for that specific request (#251)
- Cal.com upcoming bookings work again: the API v2 expects `afterStart` / `beforeEnd`, not `start` / `end`, so the bookings page was empty (#251)

## 0.1.8 — October 5, 2026

- Coucou on iPhone: turn on Settings → General → iPhone (off by default) and your agent sessions show up live in the Coucou iPhone app and its widgets, through your own private iCloud. Project names, commands and questions are encrypted with your iCloud keys; turning it off deletes them (#209, #211, #212, #213)
- Allow or deny a permission from the iPhone: a notification with the command, Deny right from it, Allow behind Face ID. Your Mac only applies a decision meant for the exact request it is waiting on, and the request expires after 2 minutes. The iPhone keeps a history of your decisions (#220)
- Lock your Mac while an agent works and Mochi moves to your iPhone's Lock Screen and Dynamic Island, then comes back to the notch when you unlock. Turn it on under Settings → General → iPhone. It goes through a small relay that only sees the agent's name and state (#221)
- Mochi, the pills and the diff engine now live in a shared package used by both apps; nothing changes in the notch (#210)
- The iPhone sees more of what your Mac sees: every service Mochi (GitHub, Stripe, Vercel, Resend, Cal.com, n8n, Notion) with its latest items, and the last turn of each session with its commands and diffs, all encrypted with your iCloud keys. No API key ever leaves the Mac (#224)
- Send the next instruction to Claude Code from the iPhone (GitHub build, off by default): your Mac picks it up within 15 seconds and continues the session in its own folder (#224)
- Answer Claude's questions from the iPhone: your Mac applies an answer only if it matches the question still waiting (#241)
- The Live Activity counts the time since Mochi left, and shows Allow and Deny while a command waits for you (#232, #241)
- A new coucou sound for Mochi's greeting (#241)

## 0.1.7 — October 4, 2026

- Keyboard shortcuts from anywhere: ⌃⌥Space opens the chat, ⌃⌥A jumps to a waiting permission or question, ⌃⌥T brings your terminal forward, ⌃⌥] and ⌃⌥[ switch pills, ⌃⌥M mutes Mochi, ⌃⌥D sends him to the desktop and back, ⌃⌥G opens the wardrobe, and ⌃⌥W attaches the front window to the chat (GitHub build) (#205)
- In the open island: ⌘← ⌘→ and ⌘1–9 switch pills, ⌘↑ ⌘↓ and ⌘O move through a card's list, ⌘E opens the diff, ⌘↩ sends, ⌘K starts a new chat, ⌘P pins the island (#205)
- Every global shortcut can be changed or turned off in Settings → Shortcuts, which also flags combinations another app already uses. They need no Accessibility permission (#205)
- ⌘⇧N now opens and closes the island (#205)

## 0.1.6 — October 4, 2026

- Mochi on the desktop: drag him out of the notch and drop him anywhere on your desktop. He hangs out there, follows your cursor with his eyes, wears his outfit and dances to your music (#198)
- When Claude needs you, he flies back to the notch with the permission or the question, then returns to his spot once you answer. He does a happy jump when a task finishes (#198)
- Click him to poke him, right-click for the wardrobe, drop him on a window to attach it to the chat (GitHub build), and drop him on the notch or double-click him to bring him home (#198)
- He falls asleep when nothing is going on, and remembers his spot between launches (#198)

## 0.1.5 — October 4, 2026

- Dress Mochi up: right-click him to open the wardrobe and pick a party hat, beanie, crown, witch hat, Santa hat, bunny ears, bow, sunglasses, round glasses, scarf or pumpkin, all drawn in code (#195)
- Auto mode dresses Mochi for the seasons on his own (#195)
- Outfits follow his head in 3D, glasses stay on his eyes, soft parts react when you tap or move him, and outfits come and go with a transition. Only the main Mochi wears them (#195)
- A new launch greeting: Mochi drops into the island, bounces, slides to the side and waves hello with a quick little hand, then comes back, with a new soft whisper of a sound (#196)
- Mochi's body is no longer clipped at two corners during the greeting (#196)

## 0.1.4 — October 3, 2026

- See what Claude is editing, live: each file edit shows up in the session ticker with its +N −M lines, and a click opens the diff right in the notch (#177)
- When Claude finishes, the session card shows its final message instead of the last step, without the shimmer (#177, #179)
- GitHub pill: your open pull requests with their CI status, the pull requests waiting for your review, and the CI of the default branch of your recent repos. Click a row for the list, then an item to open it on github.com (#181)
- GitHub alerts: a badge and a sound when the CI of one of your pull requests turns red or green, when a default branch breaks, or when someone requests your review. Fast CI runs are caught too, and the card refreshes when you open it (#181, #185)
- Your GitHub contribution grid: the last 7 days in the GitHub card header, click it for the past 23 weeks, and click a day for its count (#187)
- The GitHub token needs read access to pull requests and CI: a classic token with the repo scope, or a fine-grained token with read access to Pull requests, Commit statuses and Actions (#181)
- The finished view no longer overflows the card (#179)

## 0.1.3 — October 3, 2026

- Answer Claude's questions from the notch: when Claude Code asks a multiple-choice question, pick an option or type your own answer right in the island, and Reply in terminal hands it back. Update your hooks in Settings to turn it on (#165) — thanks @Vega8991 for the idea (#94)
- Claude plan usage (GitHub build): turn on Settings → Agents → Plan usage to see your 5-hour and weekly limits in a small pill in the notch header, and click it for the details and reset times. Pro and Max plans; your current status line keeps working (#159)
- Chat with local models through Ollama or LM Studio, no API key needed: connect them in Settings → Chat → Local models. Answers stream in, and thinking blocks stay hidden (#156)
- Markdown in chat answers: bold, lists, headings, quotes, and code blocks with a copy button. Links open only when they are web links (#156)
- Apple Music (GitHub build): see what is playing in the notch, play, pause and skip on hover, and Mochi dances along (#144, #153)
- Settings are now organized in a sidebar (#153)
- The chat greets you by your own first name (#154)

## 0.1.2 — October 2, 2026

- Codex support (GitHub build): sessions show up live on the Codex pill, and permission requests get Allow and Deny in the notch. Install from Settings → Codex Hooks, then trust the hooks once with /hooks in Codex (#130) — thanks @lacatu5
- Cursor: Claude Code started in Cursor's terminal shows up on the Cursor pill, and you can answer its permission requests from the notch (#120).
- Pick your main coding tool in Settings → Active pills: VS Code, Cursor, Codex or Antigravity (Codex and Antigravity: GitHub build). It stays on and no longer takes one of the 4 slots (#120).
- The permission card stays in the notch until you answer it: the mouse no longer folds it, and reopening the island shows the request again (#117).
- The permission card also shows when the island is already open, and the pill you were on comes back once you answer (#120).

## 0.1.1 — October 2, 2026

- Declare the tools you use in Settings: Gemini CLI, Antigravity, Anthropic, Google AI and OpenAI pills join the existing ones (Cursor and Codex pills are coming soon), and you pick the main pill.
- Chat now supports Google AI (Gemini) and OpenAI in addition to Anthropic; switch provider and model by clicking the model name in the chat view, on macOS.
- Linux version: the Tauri app now builds for Linux too (AppImage, .deb, .rpm), with the island as a layer-shell overlay on Wayland and Claude Code hooks over a private Unix socket (#21) — thanks @Davy133
- Compact island on screens without a notch (#22) — thanks @Kamasoutra
- Only web links (http/https) open from the notch; other kinds of links from Claude or integrations are ignored (#16) — thanks @Cris1670
- Hook socket limited to your own user account, with size and time limits; logs no longer keep commands, n8n data or full URLs, and stay under 1 MB (#16) — thanks @Cris1670 and @Vignesh-Thangamariappan
- The island always reopens after folding, and Settings opens below it, resizable — thanks @rouderz
- Choose the Claude model for the chat in Settings; the list comes from your Anthropic account, and Claude Sonnet 4.6 stays the default — thanks @rouderz
- Windows build artifacts are now downloadable from a manual CI run — thanks @MysJofR
- Any agent can talk to Mochi: tag a hook payload with `coucou_agent` (e.g. `nb-hook --agent my-agent`) and it gets its own pill in the island (#7, #9) — thanks @lacatu5
- Gemini CLI and Antigravity (agy) hook support on macOS: install from Settings and their sessions show up in the island — thanks @corefusiion

## 0.1.0 — September 27, 2026

- First release: Mochi lives in your notch, breathing, blinking, with eyes that follow your cursor
- Claude Code sessions: live steps, approve permissions, answer questions, jump to the terminal
- Chat with Claude from the notch
- Drop a file on the notch to ask a question about it or send it by email
- Drag Mochi onto any window to attach it as context
- Integrations: Stripe, n8n, GitHub, Vercel, Resend, Notion, Cal.com
- 28 handcrafted sounds
- Hides when idle, peeks out when you hover
