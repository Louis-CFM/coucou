import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.activeElement = null;
document.documentElement = { lang: "en" };
globalThis.window = globalThis;

const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { CompanionMemory } = await import("../src/companion/memory.ts");
const { GlobalWelcomeMessages } = await import("../src/core/welcome.ts");
const { NO_UPDATE } = await import("../src/core/update.ts");
const { generalSection } = await import("../src/settings/general.ts");

const flush = () => new Promise((r) => setTimeout(r, 15));

function setupGeneral(t, overrides = {}) {
  t.mock.method(internals, "invoke", async (cmd) => {
    if (cmd === "custom_sounds") return ["finish.wav"];
    if (cmd === "list_monitors") return [{ key: "at:1920,0|DELL", label: "DELL U2723QE" }];
    if (cmd === "recap_prefs") return { enabled: true, hideProjects: false, lastShownWeek: "" };
    if (cmd === "update_status") {
      return {
        ...NO_UPDATE,
        consent: true,
        current: "0.7.0",
        latest: { version: "0.7.1", headline: "Memory", pageUrl: "https://example.com" },
        canInstall: false,
      };
    }
    if (cmd === "update_check") {
      return { ...NO_UPDATE, consent: true, current: "0.7.0", check: "upToDate" };
    }
    return null;
  });

  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    companionName: "Tommy",
    companionSetupCompleted: true,
    soundEnabled: true,
    soundVolume: 0.1,
    autoCloseInterval: 10,
    openOnHover: true,
    alertsFromAllPills: true,
    showClock: false,
    autostart: true,
    closedIsland: "datetime",
    screen: "primary",
    language: "",
    ...overrides,
  };

  let saves = 0;
  let renamed = 0;
  let langChanges = 0;
  let syncFn = null;

  const toggle = (on, onChange) => {
    const el = root("BUTTON");
    el.className = on ? "switch on" : "switch";
    el.type = "button";
    el.setAttribute("aria-pressed", String(on));
    el.addEventListener("click", () => {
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

  const el = generalSection({
    settings,
    version: "0.7.0",
    save: async () => { saves++; },
    toggle,
    setSwitch,
    onRenamed: () => { renamed++; },
    onLanguageChanged: () => { langChanges++; },
    onRegisterSync: (fn) => { syncFn = fn; },
  });

  return {
    el,
    settings,
    getSaves: () => saves,
    getRenamed: () => renamed,
    getLangChanges: () => langChanges,
    sync: () => syncFn?.(),
  };
}

test("General page groups settings cleanly, preserves anchors, and excludes duplicate Smart card", async (t) => {
  const ctx = setupGeneral(t);
  await flush();

  assert.equal(ctx.el.classList.contains("general-root"), true);

  // Smart card is excluded (owned by Appearance)
  assert.equal(ctx.el.find(".smart-notch-card").length, 0);
  assert.equal(
    ctx.el.textContent.includes("Full on the desktop; tucked away over maximized apps."),
    false,
  );

  // Every General search anchor exists cleanly
  const anchors = [...ctx.el.walk()].map((n) => n.dataset?.anchor).filter(Boolean);
  for (const id of [
    "general.sound",
    "general.behavior",
    "general.display",
    "general.startup",
    "general.language",
    "general.recap",
    "general.update",
  ]) {
    assert.ok(anchors.includes(id), `Expected data-anchor=${id}`);
  }

  // Telemetry footer present cleanly inside .general-root
  assert.equal(ctx.el.find(".general-telemetry-note").length, 1);

  // Custom sound badge and version pill hydrated
  assert.equal(ctx.el.find(".general-custom-count")[0].textContent, "1 custom");
  assert.equal(ctx.el.find(".general-version-badge")[0].textContent, "You have 0.7.0");
  const installBtn = ctx.el.find("BUTTON").find((b) => b.textContent === "Get 0.7.1 on GitHub");
  assert.ok(installBtn);
});

test("General interactions update volume, auto-close bounds, dropdowns, companion care, recap, updates, and sync", async (t) => {
  const ctx = setupGeneral(t);
  await flush();

  // Volume range updates percentage readout & persists
  const range = ctx.el.find("INPUT").find((i) => i.getAttribute("type") === "range");
  range.value = "0.2";
  range.fire("input");
  assert.equal(ctx.settings.soundVolume, 0.2);
  assert.equal(ctx.el.find(".general-volume-val")[0].textContent, "100%");
  assert.ok(ctx.getSaves() >= 1);

  // Auto-close numeric input clamps to 5..120
  const autoClose = ctx.el.find("INPUT").find((i) => i.getAttribute("type") === "number");
  autoClose.value = "999";
  autoClose.fire("change");
  assert.equal(ctx.settings.autoCloseInterval, 120);
  assert.equal(autoClose.value, "120");
  autoClose.value = "2";
  autoClose.fire("change");
  assert.equal(ctx.settings.autoCloseInterval, 5);

  // Alerts and Clock switches mutate settings and stay synced externally
  const alertsSw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === "Open for every pill’s alerts");
  alertsSw.fire("click");
  assert.equal(ctx.settings.alertsFromAllPills, false);

  // Language select notifies parent listener
  const selects = ctx.el.find("SELECT");
  const langSelect = selects[selects.length - 1];
  langSelect.value = "fr";
  langSelect.fire("change");
  assert.equal(ctx.settings.language, "fr");
  assert.equal(ctx.getLangChanges(), 1);

  // Clear history updates recap feedback text
  const clearHistBtn = ctx.el.find("BUTTON").find((b) => b.textContent === "Clear history");
  clearHistBtn.fire("click");
  await flush();
  assert.equal(ctx.el.find(".general-recap-feedback")[0].textContent, "History cleared.");

  // Check now updates status to up to date
  const checkBtn = ctx.el.find("BUTTON").find((b) => b.textContent === "Check now");
  checkBtn.fire("click");
  await flush();
  assert.equal(ctx.el.find(".general-update-feedback")[0].textContent, "Coucou is up to date");

  // Companion memory clear resets cached count description
  CompanionMemory.record("hello", "test");
  const clearMemBtn = ctx.el.find("BUTTON").find((b) => b.textContent === "Clear Memory");
  clearMemBtn.fire("click");
  assert.ok(ctx.el.textContent.includes("Cached messages: 0 in memory."));

  // External settings update re-syncs controls cleanly
  ctx.settings.alertsFromAllPills = true;
  ctx.settings.showClock = true;
  ctx.settings.autoCloseInterval = 22;
  ctx.sync();
  assert.equal(alertsSw.classList.contains("on"), true);
  const clockSw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === "Show clock in the island");
  assert.equal(clockSw.classList.contains("on"), true);
  assert.equal(autoClose.value, "22");

  // Restore GlobalWelcomeMessages defaults after test
  GlobalWelcomeMessages.preferredName = "";
});
