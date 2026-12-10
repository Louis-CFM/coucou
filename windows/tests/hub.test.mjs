// Language changes must update the existing sidebar as well as its page.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, sent } from "./tauri.mjs";

// The shell imports its stylesheet; layout is checked in the browser.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    // The canvas helper has a parameter property beyond Node's type stripping.
    if (url.endsWith("/hub/hero.ts")) {
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const dom = installFakeDom();
// Keep canvas animation asleep: these tests exercise the shell's DOM only.
document.visibilityState = "hidden";
document.addEventListener = () => {};
document.documentElement = { dataset: {} };
window.addEventListener = () => {};

const { h } = await import("../src/views/dom.ts");
const { onLanguageChange, setLanguage, t } = await import("../src/i18n/i18n.ts");
const { FLOW_PAGES, MEMORY_PAGES, MOCHI_PAGES, NOTCH_PAGES, startHub } = await import("../src/hub/shell.ts");
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** The sidebar's own pages, in order: Flow, then the Mochis, then Memory (Mail is Windows only). */
const MAIN = [...FLOW_PAGES, ...MOCHI_PAGES, ...MEMORY_PAGES];
const GENERAL = NOTCH_PAGES.find((page) => page.id === "general");

beforeEach(() => {
  setLanguage("en");
  calls.length = 0;
});

async function openHub() {
  const root = dom.root();
  const hub = await startHub(root, {
    version: "test",
    flowPages: Object.fromEntries(FLOW_PAGES.map((page) => [page.id, (container) => {
      container.append(h("h1", { text: page.title() }));
    }])),
    renderNotch: async () => {},
  });
  // The fake DOM keeps no input value: the settings search field starts empty.
  for (const input of root.find(".hub-search-input")) input.value = "";
  // The settings entry point wires language changes to this public method.
  const off = onLanguageChange(() => hub.redraw());
  return { root, hub, off, buttons: root.find(".hub-item") };
}

test("language redraw relabels sidebar nodes and preserves selection and navigation", async () => {
  const { root, hub, off, buttons } = await openHub();
  try {
    const logo = root.find(".hub-brand")[0].find("CANVAS")[0];
    assert.deepEqual(buttons.map((button) => button.textContent), MAIN.map((page) => page.title()));
    // Every setting is behind the Settings button: the sidebar slides to its menu.
    root.find(".hub-settings-btn")[0].fire("click");
    await settle();
    const settings = root.find(".hub-item");
    const general = settings.find((button) => button.textContent === GENERAL.title());
    assert.ok(general, "General is in the Settings menu");
    assert.equal(root.find(".hub-back").length, 1, "the Settings menu has its way back");
    general.fire("click");
    await settle();
    assert.equal(hub.current(), "general");
    assert.equal(root.find("H1")[0].textContent, "General");
    const labels = settings.map((button) => button.find("SPAN")[0]);
    const heads = root.find(".hub-sec");
    calls.length = 0;

    for (const language of ["fr", "ar", "en"]) {
      setLanguage(language);
      await settle();
      assert.deepEqual(root.find(".hub-item"), settings, "keep the existing buttons");
      assert.deepEqual(settings.map((button) => button.find("SPAN")[0]), labels);
      assert.equal(general.textContent, t("General"));
      assert.deepEqual(root.find(".hub-sec"), heads, "keep the existing section headers");
      assert.equal(heads[0].textContent, t("General"));
      assert.equal(root.find(".hub-back")[0].textContent, t("Settings"));
      assert.equal(root.find(".hub-status")[0].textContent, t("Dictation is off"));
      assert.equal(root.find(".hub-brand")[0].find("CANVAS")[0], logo);
      assert.equal(hub.current(), "general");
      assert.deepEqual(settings.filter((button) => button.classList.contains("on")), [general]);
      assert.equal(root.find("H1")[0].textContent, t("General"));
      assert.equal(document.documentElement.dataset.dir, language === "ar" ? "rtl" : "ltr");
    }
    assert.deepEqual(calls, [], "redrawing must not save settings or request data");
    // The way back returns to the pages, and their clicks still work.
    root.find(".hub-back")[0].fire("click");
    await settle();
    const main = root.find(".hub-item");
    assert.deepEqual(main.map((button) => button.textContent), MAIN.map((page) => page.title()));
    main[0].fire("click");
    await settle();
    assert.equal(hub.current(), "dictation", "existing click listeners still work");
  } finally {
    off();
  }
});

test("language redraw retains the latest dictation state and key in the status line", async () => {
  const { root, off } = await openHub();
  try {
    const status = root.find(".hub-status")[0];
    emit("flow-prefs", { enabled: true, key: "right_ctrl" });
    emit("speech-models", { parakeet: { state: "ready" } });
    const english = status.textContent;
    assert.match(english, /^Ready · hold /);
    calls.length = 0;
    setLanguage("fr");
    await settle();
    assert.notEqual(status.textContent, english);
    assert.equal(status.textContent, "Prête · maintiens Ctrl de droite");
    setLanguage("en");
    await settle();
    assert.equal(status.textContent, english);
    assert.deepEqual(sent("flow_set_prefs"), []);
    assert.deepEqual(calls, []);
  } finally {
    off();
  }
});

test("the sidebar uses the selected language on its first render", async () => {
  setLanguage("es");
  const { root, off, buttons } = await openHub();
  try {
    assert.deepEqual(buttons.map((button) => button.textContent), MAIN.map((page) => page.title()));
    assert.equal(root.find(".hub-sec")[2].textContent, t("Memory"));
    assert.equal(root.find(".hub-settings-btn")[0].textContent, t("Settings"));
    assert.equal(root.find(".hub-plans")[0].textContent, t("Plans"));
    assert.equal(root.find(".hub-status")[0].textContent, t("Dictation is off"));
  } finally {
    off();
  }
});
