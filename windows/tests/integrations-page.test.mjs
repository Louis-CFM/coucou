import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.activeElement = null;
document.documentElement = { lang: "en" };

globalThis.window = globalThis;
window.innerWidth = 1280;
window.innerHeight = 820;
window.addEventListener = () => {};
window.removeEventListener = () => {};
if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { MAX_DECLARED } = await import("../src/core/pills.ts");
const { CoucoudoroController } = await import("../src/core/coucoudoro.ts");
const { integrationsSection } = await import("../src/settings/integrations.ts");
const { whatsappSection } = await import("../src/settings/whatsapp.ts");

const flush = () => new Promise((r) => setTimeout(r, 20));

function makeToggleHarness() {
  const toggle = (on, onChange) => {
    const el = root("BUTTON");
    el.className = on ? "switch on" : "switch";
    el.type = "button";
    el.disabled = false;
    el.setAttribute("aria-pressed", String(on));
    el.addEventListener("click", () => {
      if (el.disabled) return;
      const next = !el.classList.contains("on");
      el.classList.toggle("on", next);
      el.setAttribute("aria-pressed", String(next));
      onChange(next);
    });
    return el;
  };
  const setSwitch = (el, on) => {
    el.classList.toggle("on", on);
    el.setAttribute("aria-pressed", String(on));
  };
  return { toggle, setSwitch };
}

function setupIntegrations(opts = {}) {
  document.body.replaceChildren();
  localStorage.clear();
  CoucoudoroController.shared.config = { work: 25 * 60, rest: 5 * 60 };
  calls.length = 0;

  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    companionName: "Tommy",
    companionSetupCompleted: true,
    activeIntegrations: opts.activeIntegrations ?? [],
    pillColors: {},
  };
  const present = { ...(opts.present ?? {}) };
  const declaredViews = [];
  const keyChanges = [];
  const { toggle, setSwitch } = makeToggleHarness();

  const el = integrationsSection({
    settings,
    present,
    declaredViews,
    onDeclaredChange: () => {
      for (const redraw of declaredViews) redraw();
    },
    onKeyChanged: (key, ok) => {
      keyChanges.push([key, ok]);
    },
    toggle,
    setSwitch,
  });

  document.body.append(el);
  return { el, settings, present, declaredViews, keyChanges };
}

function findItemByName(rootEl, name) {
  return rootEl.find(".integration-item").find(
    (item) => item.querySelector(".integration-name")?.textContent === name,
  );
}

test("Integrations renders search anchor, 4-pip slot meter, collapsed drawers, and Spotify detection", async () => {
  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "spotify_installed") return true;
    return origInvoke(cmd, args);
  };

  try {
    const ctx = setupIntegrations({
      activeIntegrations: ["integration_github"],
      present: { "github-token": true },
    });
    await flush();

    assert.equal(ctx.el.getAttribute("data-anchor"), "integrations.all");
    assert.equal(ctx.el.querySelector(".integrations-slot-badge")?.textContent, "1/4 slots used");
    assert.equal(ctx.el.find(".integrations-slot-pip.on").length, 0);
    assert.equal(ctx.el.find(".integrations-slot-pip").filter((el) => el.classList.contains("on")).length, 1);

    const stripe = findItemByName(ctx.el, "Stripe");
    const github = findItemByName(ctx.el, "GitHub");
    const spotify = findItemByName(ctx.el, "Spotify");
    assert.ok(stripe && github && spotify);

    assert.equal(stripe.querySelector(".integration-drawer").hidden, true);
    assert.equal(stripe.querySelector(".integration-status-text")?.textContent, "Key not configured");
    assert.equal(github.querySelector(".integration-status-text")?.textContent, "Key configured");
    assert.equal(github.querySelector(".switch")?.classList.contains("on"), true);
    assert.equal(github.querySelector(".integration-brand-svg")?.getAttribute("viewBox"), "0 0 256 250");
    assert.equal(findItemByName(ctx.el, "GitLab").querySelector(".integration-brand-svg")?.find("path").length, 4);
    assert.equal(findItemByName(ctx.el, "Cal.com").querySelector(".integration-brand-svg")?.getAttribute("viewBox"), "0 0 24 24");
    assert.equal(ctx.el.querySelector(".color-dot"), null);
    assert.equal(spotify.querySelector(".integration-drawer"), null);
    assert.equal(spotify.querySelector(".integration-disclosure-btn"), null);
    assert.equal(spotify.querySelector(".integration-status-text")?.textContent, "Installed");
  } finally {
    internals.invoke = origInvoke;
  }
});

test("Progressive disclosure toggles drawer cleanly without misfiring on switch", () => {
  const ctx = setupIntegrations();
  const stripe = findItemByName(ctx.el, "Stripe");
  const editBtn = stripe.querySelector(".integration-disclosure-btn");
  const drawer = stripe.querySelector(".integration-drawer");
  const sw = stripe.querySelector(".switch");

  assert.equal(drawer.hidden, true);
  assert.equal(editBtn.getAttribute("aria-expanded"), "false");

  // Clicking switch toggles active pill without opening drawer
  sw.fire("click");
  assert.equal(drawer.hidden, true);
  assert.equal(ctx.settings.activeIntegrations.includes("integration_stripe"), true);

  // Clicking Edit expands drawer; clicking Close collapses it
  editBtn.fire("click");
  assert.equal(drawer.hidden, false);
  assert.equal(editBtn.getAttribute("aria-expanded"), "true");
  assert.equal(stripe.classList.contains("is-open"), true);

  editBtn.fire("click");
  assert.equal(drawer.hidden, true);
  assert.equal(editBtn.getAttribute("aria-expanded"), "false");
});

test("Saving and clearing credentials persists via Bridge, updates badges, and handles partial multi-field state", async () => {
  const ctx = setupIntegrations();

  const stripe = findItemByName(ctx.el, "Stripe");
  stripe.querySelector(".integration-disclosure-btn").fire("click");
  const stripeInput = stripe.querySelector(".integration-input");
  const stripeSave = stripe.querySelector(".integration-save-btn");
  const stripeClear = stripe.querySelector(".integration-clear-btn");

  assert.equal(stripeClear.hidden, true);
  stripeInput.value = "sk_live_test_123";
  stripeSave.fire("click");
  await flush();

  assert.deepEqual(sent("secret_set").at(-1), { key: "stripe-api-key", value: "sk_live_test_123" });
  assert.equal(ctx.present["stripe-api-key"], true);
  assert.deepEqual(ctx.keyChanges.at(-1), ["stripe-api-key", true]);
  assert.equal(stripe.querySelector(".integration-status-text")?.textContent, "Key configured");
  assert.equal(stripe.querySelector(".integration-field-badge")?.textContent, "Key configured");
  assert.equal(stripeClear.hidden, false);
  assert.equal(stripe.querySelector(".integration-drawer-feedback")?.textContent, "✓ Key saved.");

  stripeClear.fire("click");
  await flush();
  assert.deepEqual(sent("secret_set").at(-1), { key: "stripe-api-key", value: "" });
  assert.equal(ctx.present["stripe-api-key"], false);
  assert.deepEqual(ctx.keyChanges.at(-1), ["stripe-api-key", false]);
  assert.equal(stripe.querySelector(".integration-status-text")?.textContent, "Key not configured");
  assert.equal(stripeClear.hidden, true);

  // GitLab requires both instance URL and token for full configured state
  const gitlab = findItemByName(ctx.el, "GitLab");
  const gitlabInputs = gitlab.find(".integration-input");
  const gitlabSaves = gitlab.find(".integration-save-btn");
  gitlabInputs[0].value = "https://gitlab.example.com";
  gitlabSaves[0].fire("click");
  await flush();
  assert.equal(gitlab.querySelector(".integration-status-text")?.textContent, "Key not configured");
  assert.equal(gitlab.querySelector(".integration-status-line")?.classList.contains("is-warn"), true);

  gitlabInputs[1].value = "glpat-secret";
  gitlabSaves[1].fire("click");
  await flush();
  assert.equal(gitlab.querySelector(".integration-status-text")?.textContent, "Key configured");
  assert.equal(gitlab.querySelector(".integration-status-line")?.classList.contains("is-ok"), true);
});

test("Slot cap locks at 4/4 across rows and syncs via declaredViews; Coucoudoro persists clamped minutes", () => {
  const ctx = setupIntegrations({
    activeIntegrations: ["integration_stripe", "integration_github", "integration_vercel"],
  });

  const n8n = findItemByName(ctx.el, "n8n");
  const resend = findItemByName(ctx.el, "Resend");
  const n8nSwitch = n8n.querySelector(".switch");
  const resendSwitch = resend.querySelector(".switch");

  assert.equal(n8nSwitch.disabled, false);
  n8nSwitch.fire("click");
  assert.equal(ctx.settings.activeIntegrations.length, MAX_DECLARED);
  assert.equal(ctx.el.querySelector(".integrations-slot-badge")?.textContent, "4/4 slots used");
  assert.equal(resendSwitch.disabled, true);
  assert.equal(resendSwitch.title, "4 active — remove which?");

  // External change synced through declaredViews unlocks remaining switches
  ctx.settings.activeIntegrations = ["integration_stripe"];
  for (const fn of ctx.declaredViews) fn();
  assert.equal(ctx.el.querySelector(".integrations-slot-badge")?.textContent, "1/4 slots used");
  assert.equal(resendSwitch.disabled, false);

  // Coucoudoro timer update and clamp
  const coucoudoro = findItemByName(ctx.el, "Coucoudoro");
  coucoudoro.querySelector(".integration-disclosure-btn").fire("click");
  const [workInput, restInput] = coucoudoro.find(".integration-duration-input");
  workInput.value = "90";
  workInput.fire("change");
  restInput.value = "0";
  restInput.fire("change");
  assert.equal(workInput.value, "60");
  assert.equal(restInput.value, "1");
  assert.equal(CoucoudoroController.shared.config.work, 3600);
  assert.equal(CoucoudoroController.shared.config.rest, 60);
  assert.equal(coucoudoro.querySelector(".integration-status-text")?.textContent, "Work 60 min · Rest 1 min");
});

test("WhatsApp section renders GOWA state, QR pairing, ignored list, gateway settings, and test flow", async () => {
  document.body.replaceChildren();
  calls.length = 0;

  const waState = {
    prefs: {
      enabled: true,
      gateway: "gowa",
      port: 47823,
      markReadOnOpen: true,
      muteGroups: false,
      ignored: ["120363@g.us"],
      autoStart: true,
      gowaPath: "",
      gowaVersion: "9.11.0",
    },
    url: "http://127.0.0.1:3000",
    defaultUrl: "http://127.0.0.1:3000",
    hasCredential: true,
    link: { state: "needsQr" },
    webhook: { state: "off" },
    qr: "data:image/png;base64,FAKEQR",
    me: null,
    install: { step: "done", version: "9.11.0" },
    installed: true,
    gowaDir: "C:/Coucou/gowa",
    pillActive: true,
    ignored: [{ id: "120363@g.us", name: "Weekend Chat" }],
  };

  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "whatsapp_settings") return waState;
    if (cmd === "whatsapp_test") return { result: "connected", who: "+15551234567" };
    return origInvoke(cmd, args);
  };

  try {
    const { toggle } = makeToggleHarness();
    const pillCalls = [];
    let registeredSync = null;
    const section = whatsappSection({
      toggle,
      maxPills: 4,
      pillActive: () => true,
      setPill: (on) => pillCalls.push(on),
      registerSync: (fn) => { registeredSync = fn; },
    });
    section.isConnected = true;
    document.body.append(section);
    await flush();

    assert.equal(section.classList.contains("wa-group"), true);
    assert.equal(section.querySelector(".wa-master-label")?.querySelector(".integration-brand-svg")?.getAttribute("viewBox"), "0 0 256 258");
    assert.equal(section.querySelector(".wa-master-label")?.querySelector(".integration-brand-svg")?.find("linearGradient").length, 2);
    assert.equal(section.querySelector(".wa-master-label")?.querySelector(".integration-brand-svg")?.find("path").length, 3);
    assert.equal(section.querySelector(".wa-header-status")?.hidden, false);
    assert.equal(section.querySelector(".wa-gateway-text")?.textContent, "Gateway GOWA 9.11.0 installed, started by Coucou");
    assert.equal(section.querySelector(".qr")?.getAttribute("src"), "data:image/png;base64,FAKEQR");
    assert.equal(section.querySelector(".wa-ignored-name")?.textContent, "Weekend Chat");

    // Unignore button invokes IPC
    section.querySelector(".wa-remove-btn").fire("click");
    assert.deepEqual(sent("whatsapp_unignore").at(-1), { chat: "120363@g.us" });

    // Adding ignored chat sends IPC and clears input
    const ignoredAdd = section.querySelector(".wa-ignored-add");
    const ignoreInput = ignoredAdd.querySelector(".wa-input");
    ignoreInput.value = "+33612345678";
    ignoredAdd.querySelector(".wa-btn").fire("click");
    assert.deepEqual(sent("whatsapp_ignore").at(-1), { chat: "+33612345678" });
    assert.equal(ignoreInput.value, "");

    // Master switch sync
    section.querySelector(".wa-master-row").querySelector(".switch").fire("click");
    await flush();
    assert.deepEqual(pillCalls, [false]);
    assert.deepEqual(sent("whatsapp_set_options").at(-1), {
      enabled: false,
      muteGroups: false,
      markReadOnOpen: true,
    });

    // Event updates connected state and advanced gateway drawer test works
    emit("whatsapp-settings", {
      ...waState,
      prefs: { ...waState.prefs, enabled: true },
      link: { state: "connected" },
      webhook: { state: "registered" },
      qr: null,
      me: "+15551234567",
      ignored: [],
    });
    assert.equal(section.querySelector(".wa-link-title")?.textContent, "Connected as +15551234567");
    assert.equal(section.querySelector(".wa-ignored-list")?.hidden, true);
    assert.equal(typeof registeredSync, "function");

    const advToggle = section.querySelector(".wa-advanced-toggle");
    const advDrawer = section.querySelector(".wa-advanced-drawer");
    assert.equal(advDrawer.style.display, "none");
    advToggle.fire("click");
    assert.equal(advDrawer.style.display, "");
    assert.equal(advToggle.getAttribute("aria-expanded"), "true");

    const buttons = advDrawer.querySelector(".wa-adv-actions").find("BUTTON");
    buttons[1].fire("click");
    await flush();
    assert.equal(sent("whatsapp_save_gateway").length >= 1, true);
    assert.equal(section.querySelector(".wa-test-note")?.textContent, "Connected as +15551234567.");
  } finally {
    internals.invoke = origInvoke;
  }
});
