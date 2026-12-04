import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
document.addEventListener = () => {};
window.addEventListener = () => {};
document.documentElement = { lang: "en" };

const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { appearanceSection } = await import("../src/settings/appearance.ts");

const flush = () => new Promise((r) => setTimeout(r, 15));

function setupAppearance(t, overrides = {}, monitors = [{ key: "at:1920,0|DELL", label: "DELL U2723QE" }]) {
  t.mock.method(internals, "invoke", async (cmd) => {
    if (cmd === "list_monitors") return monitors;
    return null;
  });

  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...overrides };
  let saves = 0;
  let syncFn = null;
  const switches = [];

  const toggle = (on, onChange) => {
    const el = root("BUTTON");
    el.className = on ? "switch on" : "switch";
    el.setAttribute("aria-pressed", String(on));
    el.addEventListener("click", () => {
      const next = !el.classList.contains("on");
      el.classList.toggle("on", next);
      el.setAttribute("aria-pressed", String(next));
      onChange(next);
    });
    switches.push(el);
    return el;
  };

  const setSwitch = (el, on) => {
    el.classList.toggle("on", on);
    el.setAttribute("aria-pressed", String(on));
  };

  const el = appearanceSection(
    settings,
    async () => { saves++; },
    toggle,
    setSwitch,
    () => root(),
    (fn) => { syncFn = fn; },
  );

  return { el, settings, getSaves: () => saves, syncFn: () => syncFn?.(), switches };
}

test("Appearance groups all visibility, style, resting notch, navigation, display, and wardrobe controls without decorative banners", async (t) => {
  const ctx = setupAppearance(t);
  await flush();

  assert.equal(ctx.el.classList.contains("appearance-root"), true);
  const anchors = [...ctx.el.walk()].map((n) => n.dataset?.anchor).filter(Boolean);
  assert.ok(anchors.includes("appearance.notch"));
  assert.ok(anchors.includes("appearance.wardrobe"));
  assert.equal(ctx.el.textContent.includes("Liquid Glass"), false, "no decorative non-interactive banner");
  assert.equal(ctx.el.textContent.includes("macOS Dynamic Island"), false);
  assert.equal(ctx.switches.length, 9, "5 resting-notch + 4 remaining or 4+5 switches (battery, batteryPct, clock, hover, 5 tabs)");
});

test("Visibility and style cards switch modes, update resting state, and persist", async (t) => {
  const ctx = setupAppearance(t, { visibility: "smart", smartNotch: true, closedIsland: "mochi", notchStyle: "notch" });
  await flush();

  const visCards = ctx.el.find(".visibility-card");
  assert.equal(visCards.length, 4);
  assert.equal(visCards[1].classList.contains("selected"), true);
  assert.equal(visCards[1].getAttribute("aria-checked"), "true");

  // Select Hidden -> updates smart/closedIsland
  visCards[3].fire("click");
  await flush();
  assert.equal(ctx.settings.visibility, "hidden");
  assert.equal(ctx.settings.closedIsland, "hidden");
  assert.equal(visCards[3].classList.contains("selected"), true);
  assert.equal(visCards[3].getAttribute("aria-checked"), "true");
  assert.equal(visCards[1].classList.contains("selected"), false);

  // Switch closed-island select back to "time" -> unhides visibility
  const selects = ctx.el.find("SELECT");
  const closedSelect = selects[0];
  closedSelect.value = "time";
  closedSelect.fire("change");
  await flush();
  assert.equal(ctx.settings.closedIsland, "time");
  assert.equal(ctx.settings.visibility, "smart");
  assert.equal(visCards[1].classList.contains("selected"), true);

  // Style selection (Notch -> Island)
  const styleCards = ctx.el.find(".style-card");
  assert.equal(styleCards.length, 2);
  styleCards[1].fire("click");
  await flush();
  assert.equal(ctx.settings.notchStyle, "island");
  assert.equal(styleCards[1].classList.contains("selected"), true);
});

test("Size slider, display monitor select, resting toggles, wardrobe, and external sync all update state cleanly", async (t) => {
  const ctx = setupAppearance(t, { notchScale: 1.0, screen: "primary", mochiOutfit: "auto" });
  await flush();

  // Size slider input
  const range = ctx.el.find(".appearance-range")[0];
  range.value = "115";
  range.fire("input");
  await flush();
  assert.equal(ctx.settings.notchScale, 1.15);
  assert.equal(ctx.el.find(".size-value")[0].textContent, "115%");
  assert.equal(range.getAttribute("aria-valuetext"), "115%");

  // Monitor list loaded asynchronously into second select
  const screenSelect = ctx.el.find("SELECT")[1];
  const optionTexts = screenSelect.find("OPTION").map((o) => o.textContent);
  assert.ok(optionTexts.includes("DELL U2723QE"));
  screenSelect.value = "at:1920,0|DELL";
  screenSelect.fire("change");
  await flush();
  assert.equal(ctx.settings.screen, "at:1920,0|DELL");

  // Toggles update all resting and tab flags
  ctx.switches.forEach((sw) => sw.fire("click"));
  await flush();
  assert.equal(ctx.settings.showBattery, false);
  assert.equal(ctx.settings.showBatteryPercentage, false);
  assert.equal(ctx.settings.showClock, true);
  assert.equal(ctx.settings.openOnHover, true);
  assert.equal(ctx.settings.showTabChat, false);
  assert.equal(ctx.settings.showTabShelf, false);
  assert.equal(ctx.settings.showTabDrop, false);
  assert.equal(ctx.settings.showTabCoudrop, false);
  assert.equal(ctx.settings.showTabLaunch, false);

  // Wardrobe outfit click & external sync
  const outfits = ctx.el.find(".wardrobe-item");
  assert.ok(outfits.length >= 10);
  outfits[4].fire("click");
  await flush();
  assert.notEqual(ctx.settings.mochiOutfit, "auto");
  assert.equal(outfits[4].classList.contains("on"), true);

  // External settings update reflected via syncFn
  ctx.settings.notchScale = 0.85;
  ctx.settings.mochiOutfit = "auto";
  ctx.settings.showClock = false;
  ctx.syncFn();
  assert.equal(ctx.el.find(".size-value")[0].textContent, "85%");
  assert.equal(outfits[0].classList.contains("on"), true);
  assert.equal(ctx.switches[2].classList.contains("on"), false);
});
