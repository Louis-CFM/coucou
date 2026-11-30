// Behavioral tests for OK Coucou (src/hub/pages/voice.ts).
// Verifies hero + anchors, Listening readiness states & live speech-models sync,
// in-place Answers mode switching (System voice / ElevenLabs / Text only),
// Voice gender selector, ElevenLabs API key persistence/removal, and Privacy text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit } from "./tauri.mjs";

const { root } = installFakeDom();
const proto = Object.getPrototypeOf(root("DIV"));
if (typeof proto.querySelectorAll !== "function") {
  proto.querySelectorAll = function (sel) { return this.find(sel); };
}

const { Bridge } = await import("../src/core/bridge.ts");
const { voicePage } = await import("../src/hub/pages/voice.ts");

const flush = () => new Promise((r) => setTimeout(r, 20));

function makeHubContext(statusOverrides = {}) {
  const status = {
    prefs: {
      enabled: true,
      key: "right_alt",
      keyCombo: [],
      edge: "bottom",
      hidePill: false,
      mic: "",
      keepDays: 30,
      cleanup: false,
      defaultStyle: "natural",
      summaryEngine: "claude",
      openAtLaunch: true,
      voice: true,
      voiceOutput: "system",
      voiceGender: "female",
      muteOthers: true,
      oneTapHandsFree: false,
      ...(statusOverrides.prefs ?? {}),
    },
    models: {
      parakeet: { state: "ready" },
      downloadMb: 650,
      ...(statusOverrides.models ?? {}),
    },
    keys: "ok",
    hasClaudeKey: statusOverrides.hasClaudeKey ?? true,
    mics: [],
    platform: "windows",
    autostarted: false,
  };

  const navigations = [];
  const prefWrites = [];
  const ctx = {
    get status() { return status; },
    navigate: (p) => navigations.push(p),
    refresh: async () => status,
    setPrefs: async (change) => {
      const next = { ...status.prefs };
      change(next);
      status.prefs = next;
      prefWrites.push(next);
    },
    hero: (page, title, subtitle) => {
      const el = root("DIV");
      el.className = "hub-hero";
      el.dataset.page = page;
      const h1 = root("H1");
      h1.textContent = title;
      const p = root("P");
      p.textContent = subtitle ?? "";
      el.append(h1, p);
      return el;
    },
  };
  return { ctx, status, navigations, prefWrites };
}

test("voicePage renders hero, anchored sections, Listening readiness states, and Privacy guarantees", async (t) => {
  t.mock.method(Bridge, "secretPresent", async () => false);

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false, models: { parakeet: { state: "ready" }, downloadMb: 650 } });

  await voicePage(page, ctx);
  await flush();

  assert.equal(page.classList.contains("voice-page"), true);
  assert.ok(page.querySelector(".hub-hero.voice-hero"));
  assert.deepEqual(
    page.find("section").map((s) => s.getAttribute("data-anchor")),
    ["voice.wake", "voice.tts", null],
  );

  const wakeSec = page.find("section")[0];
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Key not configured");
  assert.match(wakeSec.querySelector(".voice-notice.warn").textContent, /add your Claude key in Notch → Chat/);

  // Turning listening OFF hides the warning and flips pill to Off without re-navigating.
  wakeSec.querySelector(".switch").fire("click");
  await flush();
  assert.equal(ctx.status.prefs.voice, false);
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Off");
  assert.equal(wakeSec.querySelector(".voice-notice.warn"), null);

  // Turning back ON with key present and model missing warns to download the model, then Ready on download complete.
  ctx.status.hasClaudeKey = true;
  ctx.status.models = { parakeet: { state: "missing" }, downloadMb: 650 };
  wakeSec.querySelector(".switch").fire("click");
  await flush();
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Download");
  assert.match(wakeSec.querySelector(".voice-notice.warn").textContent, /Download the voice model/);

  await emit("speech-models", { parakeet: { state: "ready" }, downloadMb: 650 });
  await flush();
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Ready");
  assert.equal(wakeSec.querySelector(".voice-notice.warn"), null);

  const privacySec = page.find("section")[2];
  assert.match(privacySec.textContent, /Your voice never leaves this computer/);
  assert.match(privacySec.textContent, /An email is never sent by Coucou/);
});

test("Answers switches in-place without navigating and manages ElevenLabs voice & key lifecycle", async (t) => {
  let hasEleven = false;
  const sets = [];
  const clears = [];
  let failSave = false;

  t.mock.method(Bridge, "secretPresent", async (k) => (k === "elevenlabs-api-key" ? hasEleven : false));
  t.mock.method(Bridge, "secretSet", async (k, v) => {
    if (failSave) throw new Error("Error: Keychain locked");
    sets.push([k, v]);
    hasEleven = true;
  });
  t.mock.method(Bridge, "secretClear", async (k) => {
    clears.push(k);
    hasEleven = false;
  });

  const page = root("DIV");
  page.isConnected = true;
  const { ctx, navigations } = makeHubContext({ prefs: { voiceOutput: "system", voiceGender: "female" } });

  await voicePage(page, ctx);
  await flush();

  const ttsSec = page.find("section")[1];
  const drawer = ttsSec.querySelector(".voice-eleven-drawer");
  assert.equal(drawer.hidden, true);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "System voice");

  // Switch in place to ElevenLabs.
  const elevenBtn = ttsSec.find("BUTTON").find((b) => b.textContent === "ElevenLabs");
  elevenBtn.fire("click");
  await flush();

  assert.deepEqual(navigations, []);
  assert.equal(ctx.status.prefs.voiceOutput, "elevenlabs");
  assert.equal(drawer.hidden, false);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "ElevenLabs");

  // Change voice gender to Male.
  const maleBtn = drawer.find("BUTTON").find((b) => b.textContent === "Male");
  maleBtn.fire("click");
  await flush();
  assert.equal(ctx.status.prefs.voiceGender, "male");

  // Failed key save displays error notice cleanly.
  const keyInput = drawer.find("INPUT")[0];
  const saveBtn = drawer.find("BUTTON").find((b) => b.textContent === "Save key");
  failSave = true;
  keyInput.value = "el_secret_123";
  keyInput.fire("input");
  assert.equal(saveBtn.classList.contains("primary"), true);
  saveBtn.fire("click");
  await flush();
  assert.equal(keyInput.classList.contains("err"), true);
  assert.match(drawer.querySelector(".voice-notice.err").textContent, /Keychain locked/);

  // Successful save switches to stored state and Remove clears it.
  failSave = false;
  keyInput.fire("input");
  saveBtn.fire("click");
  await flush();
  assert.deepEqual(sets, [["elevenlabs-api-key", "el_secret_123"]]);
  assert.match(drawer.textContent, /Key saved in the/);

  const removeBtn = drawer.find("BUTTON").find((b) => b.textContent === "Remove");
  removeBtn.fire("click");
  await flush();
  assert.deepEqual(clears, ["elevenlabs-api-key"]);
  assert.equal(drawer.find("INPUT").length, 1);

  // Switching to Text only collapses the drawer without losing mounted section.
  const textOnlyBtn = ttsSec.find("BUTTON").find((b) => b.textContent === "Text only");
  textOnlyBtn.fire("click");
  await flush();
  assert.equal(drawer.hidden, true);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "Text only");
});
