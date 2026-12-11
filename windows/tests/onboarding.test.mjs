// The first-launch onboarding: its steps and choices (src/onboarding/flow.ts),
// the « try it » card in the island (src/island/onboarding-try.ts), and the
// strings its page shows (src/onboarding/view.ts) in every language.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calls, emit } from "./tauri.mjs";
import {
  OnboardingFlow, SERVICES, STEPS, isBackShortcut, isStep, offeredPills, serviceValues,
} from "../src/onboarding/flow.ts";
import {
  PRETEND_REQUEST, TRY_EVENTS, isPretend, pretendAnswered, registerOnboardingTry, showPretend,
} from "../src/island/onboarding-try.ts";
import { MAX_DECLARED, pillDefinition } from "../src/core/pills.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";

const agent = (id, found, installed) => ({ id, name: id, found, installed, path: `~/.${id}/hooks.json` });

// ── The steps ─────────────────────────────────────────────────────────────────

test("the steps are Rust's, in their order", () => {
  assert.deepEqual([...STEPS], ["wake", "agents", "hooks", "pills", "services", "done"]);
  const rust = readFileSync(new URL("../src-tauri/src/onboarding.rs", import.meta.url), "utf8");
  const list = rust.match(/const STEPS: \[&str; \d+\] = \[([^\]]+)\]/);
  assert.ok(list);
  assert.deepEqual(list[1].split(",").map((s) => s.trim().replace(/"/g, "")), [...STEPS]);
  assert.ok(isStep("pills"));
  assert.ok(!isStep("cloud"));
});

test("with nothing chosen Next goes from the agents straight to the pills", () => {
  const flow = new OnboardingFlow();
  assert.equal(flow.next(), "agents");
  flow.go("agents");
  flow.setAgents([agent("claude", true, false), agent("codex", false, false)]);
  assert.equal(flow.next(), "pills");
  flow.toggleAgent("codex");
  assert.equal(flow.next(), "hooks");
});

test("the agents Coucou already plugs into come lit, only those on this computer", () => {
  const flow = new OnboardingFlow();
  flow.setAgents([agent("claude", true, true), agent("codex", true, false), agent("gemini", false, true)]);
  assert.deepEqual([...flow.chosenAgents], ["claude"]);
  assert.deepEqual(flow.toPlug(), []);
  flow.toggleAgent("codex");
  flow.toggleAgent("gemini");
  // the ones still to plug in, in their order
  assert.deepEqual(flow.toPlug().map((a) => a.id), ["codex"]);
  assert.equal(flow.toggleAgent("nobody"), false);
  flow.markInstalled("codex");
  assert.deepEqual(flow.toPlug(), []);
  assert.deepEqual(flow.watched().map((a) => a.id), ["claude", "codex", "gemini"]);
});

test("Back walks the pages seen, never before the first", () => {
  const flow = new OnboardingFlow();
  assert.equal(flow.canGoBack, false);
  assert.equal(flow.back(), null);
  flow.go("agents");
  flow.go("pills");
  flow.go("done");
  assert.equal(flow.back(), "pills");
  assert.equal(flow.back(), "agents");
  assert.equal(flow.step, "agents");
  assert.equal(flow.canGoBack, true);
  assert.equal(flow.back(), "wake");
  assert.equal(flow.canGoBack, false);
});

test("a resumed onboarding starts where it stopped, with nothing to go back to", () => {
  const flow = new OnboardingFlow({ step: "pills", name: "Alex" });
  assert.equal(flow.step, "pills");
  assert.equal(flow.canGoBack, false);
  assert.equal(flow.callName("you"), "Alex");
  assert.equal(new OnboardingFlow({ name: "  " }).callName("you"), "you");
});

test("Ctrl+[ goes back, with the physical key too", () => {
  assert.ok(isBackShortcut({ ctrlKey: true, key: "[" }));
  assert.ok(isBackShortcut({ ctrlKey: true, key: "^", code: "BracketLeft" }));
  assert.ok(!isBackShortcut({ ctrlKey: false, key: "[" }));
  assert.ok(!isBackShortcut({ ctrlKey: true, altKey: true, key: "[" }), "AltGr types [ on many layouts");
  assert.ok(!isBackShortcut({ ctrlKey: true, key: "]" }));
});

// ── The pills ─────────────────────────────────────────────────────────────────

test("the pills offered are the chat AIs and the services, never the main pill, an agent or what is coming", () => {
  const offered = offeredPills("integration_claude", "windows");
  assert.ok(offered.includes("integration_github"));
  assert.ok(offered.includes("ai_anthropic"));
  assert.ok(offered.includes("integration_mail"), "Mail is on Windows");
  assert.ok(!offeredPills("integration_claude", "linux").includes("integration_mail"));
  for (const id of offered) {
    const def = pillDefinition(id);
    assert.ok(def.category === "ai" || def.category === "service", id);
    assert.notEqual(def.support, "soon", id);
    assert.notEqual(def.support, "no", id);
  }
  assert.ok(!offered.includes("integration_claude"));
  assert.ok(!offered.includes("integration_whatsapp"), "WhatsApp is set up on its own page");
});

test("four pills at most, kept in the catalog's order", () => {
  const flow = new OnboardingFlow({ pills: ["integration_github", "integration_resend"], os: "windows" });
  assert.deepEqual(flow.chosenPills, ["integration_resend", "integration_github"]);
  assert.equal(flow.togglePill("integration_stripe"), "added");
  assert.equal(flow.togglePill("integration_vercel"), "added");
  assert.equal(flow.chosenPills.length, MAX_DECLARED);
  assert.equal(flow.togglePill("integration_notion"), "full");
  assert.equal(flow.togglePill("integration_github"), "removed");
  assert.equal(flow.togglePill("integration_claude"), null);
  const order = flow.offered;
  assert.deepEqual([...flow.chosenPills].sort((a, b) => order.indexOf(a) - order.indexOf(b)), flow.chosenPills);
});

test("saving keeps what this page does not offer, as long as there is room", () => {
  const flow = new OnboardingFlow({ pills: ["integration_github"], os: "windows" });
  flow.togglePill("integration_resend");
  assert.deepEqual(flow.declared(["integration_github", "integration_whatsapp"]),
    ["integration_resend", "integration_github", "integration_whatsapp"]);
  flow.togglePill("integration_stripe");
  flow.togglePill("integration_vercel");
  assert.equal(flow.declared(["integration_whatsapp"]).length, MAX_DECLARED);
});

test("Skip on the pills leaves them as they were", () => {
  const flow = new OnboardingFlow({ step: "pills", pills: ["integration_spotify"], os: "windows" });
  flow.togglePill("integration_github");
  assert.equal(flow.next(), "services");
  assert.equal(flow.skip(), "done");
  assert.deepEqual(flow.chosenPills, ["integration_spotify"]);
});

test("the pills that need a key get their page, with the Credential Manager names of Settings", () => {
  const flow = new OnboardingFlow({ pills: ["integration_n8n", "integration_spotify", "ai_openai"], os: "windows" });
  assert.deepEqual(flow.servicesToConnect().map((s) => s.pill), ["ai_openai", "integration_n8n"]);
  const settings = readFileSync(new URL("../src/settings/main.ts", import.meta.url), "utf8");
  const providers = readFileSync(new URL("../src/core/providers.ts", import.meta.url), "utf8");
  for (const service of Object.values(SERVICES)) {
    assert.ok(pillDefinition(service.pill), service.pill);
    for (const f of service.fields) {
      assert.ok(settings.includes(`"${f.key}"`) || providers.includes(`"${f.key}"`), f.key);
    }
    // the key a pill is connected by is one of its fields
    const connect = pillDefinition(service.pill).connect;
    if (connect.kind === "key") assert.ok(service.fields.some((f) => f.key === connect.key), service.pill);
    if (service.url) assert.match(service.url, /^https:\/\//);
  }
});

test("a key is connected only when every field of its service is typed", () => {
  const n8n = SERVICES.integration_n8n;
  assert.equal(serviceValues(n8n, { "n8n-url": "https://n8n.example.com" }), null);
  assert.deepEqual(serviceValues(n8n, { "n8n-url": " https://n8n.example.com ", "n8n-api-key": "k" }),
    ["https://n8n.example.com", "k"]);
  assert.equal(serviceValues(SERVICES.integration_github, { "github-token": "   " }), null);
});

// ── The « try it » card ───────────────────────────────────────────────────────

let asked;
const host = {
  alert: (view) => asked.push(`alert:${view}`),
  closeApproval: () => {
    asked.push("close");
    State.endApproval();
  },
};
await registerOnboardingTry(host);

const emitted = (event) =>
  calls.filter(([cmd, args]) => cmd === "plugin:event|emit_to" && args.event === event).map(([, args]) => args);

beforeEach(() => {
  asked = [];
  calls.length = 0;
  State.settings = { ...DEFAULT_SETTINGS };
  State.tasks = [{ id: "integration_claude", state: "idle" }];
  State.pendingApproval = null;
  State.approvalQueue = [];
  State.focusId = "integration_claude";
});

const settle = () => new Promise((r) => setTimeout(r, 0));

test("the card comes up under the main pill, and its answer goes to the window only", async () => {
  assert.equal(showPretend(host), true);
  assert.ok(isPretend(State.pendingApproval));
  assert.equal(State.pendingApproval.requestId, PRETEND_REQUEST);
  assert.equal(State.pendingApproval.pillId, "integration_claude");
  assert.deepEqual(asked, ["alert:approval"]);
  pretendAnswered(host, "allow");
  await settle();
  assert.equal(State.pendingApproval, null);
  // Mochi is as he was, not "working"
  assert.equal(State.tasks[0].state, "idle");
  const answers = emitted(TRY_EVENTS.answered);
  assert.deepEqual(answers.map((a) => a.payload), ["allow"]);
  assert.ok(JSON.stringify(answers[0]).includes('"settings"'), "sent to the Coucou window");
  assert.ok(!calls.some(([cmd]) => cmd === "approval_decision" || cmd === "approval_decline"));
});

test("a real request on screen wins: no pretend card on top", async () => {
  State.pendingApproval = { requestId: "real", sessionId: "s", pillId: "integration_claude", tool: "Bash", command: "ls" };
  emit(TRY_EVENTS.show, null);
  await settle();
  assert.equal(State.pendingApproval.requestId, "real");
  assert.deepEqual(emitted(TRY_EVENTS.shown).map((a) => a.payload), [false]);
  // and clearing never takes a real card away
  emit(TRY_EVENTS.clear, null);
  assert.equal(State.pendingApproval.requestId, "real");
  assert.deepEqual(asked, []);
});

test("leaving the page takes the card away", async () => {
  emit(TRY_EVENTS.show, null);
  await settle();
  assert.ok(isPretend(State.pendingApproval));
  assert.deepEqual(emitted(TRY_EVENTS.shown).map((a) => a.payload), [true]);
  emit(TRY_EVENTS.clear, null);
  assert.equal(State.pendingApproval, null);
  assert.ok(asked.includes("close"));
});

// ── The strings ───────────────────────────────────────────────────────────────

test("every string of the page and the replay button is translated in every language", () => {
  const MAC = JSON.parse(readFileSync(new URL("../src/i18n/strings.json", import.meta.url), "utf8")).strings;
  const EXTRA = JSON.parse(readFileSync(new URL("../src/i18n/extra.json", import.meta.url), "utf8")).strings;
  const LANGS = ["zh-Hans", "hi", "es", "ar", "fr", "bn", "pt-BR", "ru", "id", "de", "tr", "ko", "ja"];
  const view = readFileSync(new URL("../src/onboarding/view.ts", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../src/settings/main.ts", import.meta.url), "utf8");
  const keys = new Set();
  for (const m of view.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
  keys.add("See the onboarding again");
  keys.add("Mochi gives you the tour again, starting from what's already set up.");
  assert.ok(keys.size > 30, `only ${keys.size} strings found`);
  for (const key of keys) {
    const entry = EXTRA[key] ?? MAC[key];
    assert.ok(entry, `missing: ${JSON.stringify(key)}`);
    for (const lang of LANGS) assert.ok(entry[lang], `${lang}: ${JSON.stringify(key)}`);
  }
  assert.ok(settings.includes('t("See the onboarding again")'));
});
