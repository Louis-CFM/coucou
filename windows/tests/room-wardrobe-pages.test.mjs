// Settings → NOTCH → Mochi's room & Wardrobe integration tests:
// single sidebar entries, search hits, off-state vs live room persistence,
// packaged artwork paths on disk, and Wardrobe catalog/fallback/sync behavior.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

const loadedAssetPaths = [];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\.(?:css|jpg|png|svg)$/.test(specifier)) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (/\.(?:jpg|png|svg)$/.test(url)) {
      const filePath = fileURLToPath(url);
      loadedAssetPaths.push(filePath);
      return { format: "module", source: `export default ${JSON.stringify(url)};`, shortCircuit: true };
    }
    if (url.endsWith("/hub/hero.ts") || url.endsWith("/hub/pages/room.ts")) {
      const filePath = fileURLToPath(url);
      const { outputText } = ts.transpileModule(readFileSync(filePath, "utf8"), {
        fileName: filePath,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
const noop = () => {};
const nowhere = new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : nowhere),
  apply: () => nowhere,
  construct: () => nowhere,
});
const make = document.createElement.bind(document);
document.createElement = (tag) => {
  const el = make(tag);
  if (tag === "canvas") el.getContext = () => nowhere;
  return el;
};
document.visibilityState = "visible";
document.hasFocus = () => true;
document.addEventListener = noop;
document.documentElement = { dataset: {} };
window.addEventListener = noop;
window.innerWidth = 1040;
window.innerHeight = 760;
window.setInterval = () => 1;
window.clearInterval = noop;
window.requestAnimationFrame = () => 1;
globalThis.requestAnimationFrame = () => 1;
globalThis.Path2D = class FakePath2D {
  moveTo() {} lineTo() {} bezierCurveTo() {} quadraticCurveTo() {} arc() {}
  ellipse() {} rect() {} roundRect() {} closePath() {} addPath() {}
};
globalThis.Image = class FakeImage {
  set src(_v) {}
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ ??= { unregisterListener: noop };
internals.metadata = { currentWindow: { label: "settings" }, currentWebview: { label: "settings", windowLabel: "settings" } };

const store = new Map();
window.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};

const { FLOW_PAGES, NOTCH_PAGES, startHub } = await import("../src/hub/shell.ts");
const { FLOW_PAGE_RENDERERS } = await import("../src/hub/pages.ts");
const { searchSettings } = await import("../src/hub/search.ts");
const { ROOM_EVENTS, ROOM_KEYS } = await import("../src/core/room.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { setLanguage } = await import("../src/i18n/i18n.ts");
const { OUTFIT_SELECTIONS, parseOutfit, resolveOutfit, wardrobeHeader } = await import("../src/mochi/wardrobe.ts");
const { skinSelections } = await import("../src/mochi/skins.ts");
const { buildWardrobe } = await import("../src/views/wardrobe.ts");
const { h } = await import("../src/views/dom.ts");

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => {
  setLanguage("en");
  store.clear();
  calls.length = 0;
  State.settings = { ...DEFAULT_SETTINGS };
  State.view = "wardrobe";
  State.wardrobePreview = null;
});

test("NOTCH sidebar and Settings search register Mochi's room and Wardrobe once alongside custom pages", () => {
  const roomEntries = NOTCH_PAGES.filter((p) => p.id === "room");
  const wardrobeEntries = NOTCH_PAGES.filter((p) => p.id === "wardrobe");
  assert.equal(roomEntries.length, 1);
  assert.equal(roomEntries[0].title(), "Mochi's room");
  assert.equal(wardrobeEntries.length, 1);
  assert.equal(wardrobeEntries[0].title(), "Wardrobe");

  const ids = NOTCH_PAGES.map((p) => p.id);
  assert.ok(ids.indexOf("room") < ids.indexOf("general"));
  assert.ok(ids.indexOf("general") < ids.indexOf("wardrobe"));
  for (const custom of ["appearance", "voice", "phone", "coudrop"]) {
    assert.ok(ids.includes(custom), `preserves custom Notch page: ${custom}`);
  }

  const titleOf = (id) => [...FLOW_PAGES, ...NOTCH_PAGES].find((p) => p.id === id)?.title() ?? String(id);
  assert.ok(searchSettings("Mochi's room", titleOf).some((hit) => hit.entry.page === "room"));
  assert.ok(searchSettings("Santa", titleOf).some((hit) => hit.entry.page === "wardrobe"));

  assert.ok(loadedAssetPaths.length >= 7, "room artwork assets imported");
  for (const assetPath of loadedAssetPaths) {
    assert.ok(existsSync(assetPath) && statSync(assetPath).size > 0, `asset exists and non-empty: ${assetPath}`);
  }
});

test("Mochi's room opens in off intro state, persists enable toggle across relaunch, and stops watching on leave", async () => {
  const openHub = async (initialPage = "general") => {
    const root = dom.root();
    const hub = await startHub(root, {
      version: "0.7.0",
      initialPage,
      flowPages: {
        ...Object.fromEntries(FLOW_PAGES.map((p) => [p.id, (c) => c.append(h("h1", { text: p.title() }))])),
        ...FLOW_PAGE_RENDERERS,
      },
      renderNotch: async (page, container) => {
        container.append(h("div", { class: "stub-notch", text: page }));
      },
    });
    for (const input of root.find(".hub-search-input")) input.value = "";
    await settle();
    return { root, hub };
  };

  const watchEvents = () => sent("plugin:event|emit_to")
    .filter((a) => a.event === ROOM_EVENTS.watch)
    .map((a) => a.payload);

  // Start in room with default disabled preference.
  const first = await openHub("room");
  assert.equal(first.root.find(".room-intro").length, 1, "off by default shows intro card");
  assert.equal(first.root.find(".room-scene").length, 0, "no live scene while off");
  assert.equal(watchEvents().includes(true), false, "off room does not watch island");

  // Enable via the primary CTA button ("Turn on the room").
  const turnOnBtn = first.root.find(".room-intro")[0].find("BUTTON")[0];
  turnOnBtn.fire("click");
  await settle();
  assert.equal(store.get(ROOM_KEYS.enabled), "true");
  assert.equal(first.root.find(".room-intro").length, 0);
  assert.equal(first.root.find(".room-scene").length, 1, "turning on mounts the room scene");
  assert.equal(first.root.find(".room-tag")[1].textContent, "0-day streak");
  assert.equal(watchEvents().at(-1), true);

  // Navigate away to General and confirm room stops watching cleanly.
  const generalBtn = first.root.find(".hub-item").find((b) => b.textContent === "General");
  generalBtn.fire("click");
  await settle();
  assert.equal(first.hub.current(), "general");
  assert.equal(watchEvents().at(-1), false);

  // Simulate app relaunch into Mochi's room: persisted "true" lands directly on live scene.
  calls.length = 0;
  const relaunched = await openHub("room");
  assert.equal(relaunched.root.find(".room-scene").length, 1, "relaunch opens live room when enabled");
  assert.equal(relaunched.root.find(".room-intro").length, 0);

  // Disable via the hero header switch ("Show the room"): persists false, stops watch, returns to intro.
  const headerToggle = relaunched.root.find(".hub-hero")[0].find(".actions")[0].find("BUTTON")[0];
  headerToggle.fire("click");
  await settle();
  assert.equal(store.get(ROOM_KEYS.enabled), "false");
  assert.equal(relaunched.root.find(".room-intro").length, 1);
  assert.equal(watchEvents().at(-1), false);
});

test("Tools on the walls reuses Integrations brand logos without tile wrappers across connected and disconnected rows", async () => {
  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "secret_present") {
      return args?.key === "github-token" || args?.key === "vercel-token";
    }
    return origInvoke(cmd, args);
  };

  try {
    store.set(ROOM_KEYS.enabled, "true");
    const root = dom.root();
    await startHub(root, {
      version: "0.7.0",
      initialPage: "room",
      flowPages: {
        ...Object.fromEntries(FLOW_PAGES.map((p) => [p.id, (c) => c.append(h("h1", { text: p.title() }))])),
        ...FLOW_PAGE_RENDERERS,
      },
      renderNotch: async (page, container) => {
        container.append(h("div", { class: "stub-notch", text: page }));
      },
    });
    await settle();

    const toolsCard = root.find(".hub-card").find((el) => el.dataset.anchor === "room.tools");
    assert.ok(toolsCard, "Tools on the walls card renders");
    assert.equal(toolsCard.find(".room-tool-logo").length, 0, "no small icon tile wrapper remains");

    const rows = toolsCard.find(".hub-row");
    assert.deepEqual(
      rows.map((r) => r.querySelector(".title")?.textContent),
      ["Stripe", "GitHub", "Vercel", "n8n", "Cal.com"],
    );

    const expected = [
      { name: "Stripe", viewBox: "0 0 24 24", w: "18", h: "18", detail: "Not connected", connected: false },
      { name: "GitHub", viewBox: "0 0 256 250", w: "20", h: "20", detail: "Connected", connected: true },
      { name: "Vercel", viewBox: "0 0 256 222", w: "18", h: "16", detail: "Connected", connected: true },
      { name: "n8n", viewBox: "0 0 256 135", w: "24", h: "13", detail: "Not connected", connected: false },
      { name: "Cal.com", viewBox: "0 0 24 24", w: "24", h: "24", detail: "Not connected", connected: false },
    ];

    rows.forEach((r, idx) => {
      const spec = expected[idx];
      const badge = r.querySelector(".integration-brand-icon");
      const brandSvg = badge?.querySelector(".integration-brand-svg");
      assert.ok(badge, `${spec.name} renders shared bare brand icon slot`);
      assert.equal(badge.getAttribute("aria-hidden"), "true");
      assert.ok(brandSvg, `${spec.name} renders shared vector SVG`);
      assert.equal(brandSvg.getAttribute("viewBox"), spec.viewBox);
      assert.equal(brandSvg.getAttribute("width"), spec.w);
      assert.equal(brandSvg.getAttribute("height"), spec.h);
      assert.equal(r.querySelector(".detail")?.textContent, spec.detail);
      const trailing = r.children.at(-1);
      assert.equal(trailing?.getAttribute("aria-label"), spec.name);
      assert.equal(trailing?.classList.contains("switch"), spec.connected);
    });
  } finally {
    internals.invoke = origInvoke;
  }
});

test("Wardrobe catalog exposes distinct auto/none, Santa hat, bundled skins, fallback, and synchronized selection", () => {
  const chosen = [];
  const host = buildWardrobe({
    setView: noop,
    setFocus: noop,
    toggleSound: noop,
    collapse: noop,
    blip: noop,
    keyboard: noop,
    holdOpen: noop,
    openSettingsWindow: noop,
    openTarget: noop,
    chooseOutfit: (sel) => {
      chosen.push(sel);
      State.settings = { ...State.settings, mochiOutfit: sel };
      host.sync();
    },
    previewOutfit: noop,
  });
  host.sync();

  const items = host.el.find(".wardrobe-item");
  const expected = [...OUTFIT_SELECTIONS, ...skinSelections()];
  assert.equal(skinSelections().length, 26);
  assert.equal(items.length, expected.length);

  // Distinct Auto (seasons) vs None vs Santa hat
  assert.equal(items[0].getAttribute("aria-label"), "Auto (seasons)");
  assert.equal(items[1].getAttribute("aria-label"), "None");
  const santaBtn = items.find((b) => b.getAttribute("aria-label") === "Santa hat");
  assert.ok(santaBtn);
  santaBtn.fire("click");
  assert.equal(chosen.at(-1), "santaHat");
  assert.equal(santaBtn.classList.contains("on"), true);
  assert.equal(host.el.find(".wardrobe-note")[0].textContent, "Santa hat");

  // None vs Auto stay distinct in stored values even outside seasonal dates
  items[1].fire("click");
  assert.equal(State.settings.mochiOutfit, "none");
  assert.equal(resolveOutfit("none", new Date(2026, 11, 20)), "none");
  items[0].fire("click");
  assert.equal(State.settings.mochiOutfit, "auto");
  assert.equal(resolveOutfit("auto", new Date(2026, 11, 20)), "santaHat");

  // Obsolete/missing identifiers fall back to auto without throwing
  assert.equal(parseOutfit("topHat"), "auto");
  assert.equal(parseOutfit("skin:missing-id"), "auto");
  assert.equal(wardrobeHeader(null, parseOutfit("skin:missing-id"), new Date(2026, 11, 20)), "Auto · Santa hat");
});
