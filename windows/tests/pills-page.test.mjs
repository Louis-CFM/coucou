import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { internals } from "./tauri.mjs";

const { root } = installFakeDom();
const docListeners = new Map();
document.addEventListener = (type, fn) => {
  docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
};
document.removeEventListener = (type, fn) => {
  docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn));
};
document.activeElement = null;
document.documentElement = { lang: "en" };

globalThis.window = globalThis;
window.innerWidth = 1280;
window.innerHeight = 820;
window.addEventListener = () => {};
window.removeEventListener = () => {};

const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { MAX_DECLARED } = await import("../src/core/pills.ts");
const { PILL_PALETTE } = await import("../src/core/pill-colors.ts");
const { activePillsSection, planSection } = await import("../src/settings/pills.ts");

const flush = () => new Promise((r) => setTimeout(r, 15));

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

function setupActivePills(overrides = {}, connectedOverrides = {}) {
  document.body.replaceChildren();
  docListeners.clear();

  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    mainPill: "integration_claude",
    activeIntegrations: [],
    pillColors: {},
    ...overrides,
  };
  const connected = {
    integration_claude: true,
    agent_cursor: true,
    agent_gemini: false,
    ai_anthropic: true,
    ...connectedOverrides,
  };

  const declaredViews = [];
  const onDeclaredChange = () => {
    for (const fn of declaredViews) fn();
  };
  const { toggle, setSwitch } = makeToggleHarness();
  let colorUpdates = 0;

  const el = activePillsSection({
    settings,
    connected,
    declaredViews,
    pickColor: (next) => {
      settings.pillColors = next;
      colorUpdates++;
    },
    onDeclaredChange,
    toggle,
    setSwitch,
  });

  return {
    el,
    settings,
    connected,
    declaredViews,
    onDeclaredChange,
    getColorUpdates: () => colorUpdates,
  };
}

test("Active pills renders categorized cards, Main tool dropdown, and 4-pip slot capacity meter", () => {
  const ctx = setupActivePills();

  assert.equal(ctx.el.classList.contains("pills-root"), true);
  const anchors = [...ctx.el.walk()].map((n) => n.dataset?.anchor).filter(Boolean);
  assert.deepEqual(anchors, ["pills.main"]);

  const titles = ctx.el.find(".pills-group-title").map((n) => n.textContent);
  assert.deepEqual(titles, [
    "Active pills",
    "Where you code",
    "Agents",
    "AI for the chat",
    "Services",
  ]);

  assert.equal(ctx.el.find(".pills-slots-text")[0].textContent, `0/${MAX_DECLARED} slots in use — the main tool doesn't take one.`);
  assert.equal(ctx.el.find(".pills-slot-pip").filter((n) => n.classList.contains("filled")).length, 0);

  // Main row displays "Main" badge and has no toggle switch.
  const mainRows = ctx.el.find(".pill-item-row").filter((n) => n.classList.contains("is-main"));
  assert.equal(mainRows.length, 1);
  assert.equal(mainRows[0].find(".pill-main-badge")[0].textContent, "Main");
  assert.equal(mainRows[0].find("BUTTON").length, 0);

  // Disconnected status hints appear cleanly on eligible rows.
  const statusTexts = ctx.el.find(".pill-item-status").map((n) => n.textContent);
  assert.ok(statusTexts.includes("Hooks not installed"));
  assert.ok(statusTexts.includes("Key not configured"));
  assert.ok(statusTexts.includes("Not connected"));
});

test("Active pills enforces 4-slot cap and Main tool swap frees a slot immediately", () => {
  const ctx = setupActivePills();

  const clickSwitch = (pillName) => {
    const sw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === pillName);
    assert.ok(sw, `Expected switch for ${pillName}`);
    sw.fire("click");
    return sw;
  };

  clickSwitch("Cursor");
  clickSwitch("Codex");
  clickSwitch("Anthropic");
  clickSwitch("Coucoudoro");

  assert.equal(ctx.settings.activeIntegrations.length, MAX_DECLARED);
  assert.equal(ctx.el.find(".pills-slot-pip").filter((n) => n.classList.contains("filled")).length, MAX_DECLARED);
  assert.equal(ctx.el.find(".pills-slot-meter").filter((n) => n.classList.contains("full")).length, 1);
  assert.equal(ctx.el.find(".pills-slots-text").filter((n) => n.classList.contains("full")).length, 1);

  // 5th pill switch is locked disabled and ignores clicks.
  const openAiSw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === "OpenAI");
  assert.equal(openAiSw.disabled, true);
  assert.equal(openAiSw.parentNode.parentNode.classList.contains("full"), true);
  openAiSw.fire("click");
  assert.equal(ctx.settings.activeIntegrations.includes("ai_openai"), false);

  // Changing Main tool to Cursor removes it from slots, freeing 1 slot (3/4).
  const select = ctx.el.find("SELECT")[0];
  select.value = "agent_cursor";
  select.fire("change");

  assert.equal(ctx.settings.mainPill, "agent_cursor");
  assert.equal(ctx.settings.activeIntegrations.length, 3);
  assert.equal(ctx.settings.activeIntegrations.includes("agent_cursor"), false);
  assert.equal(ctx.el.find(".pills-slot-pip").filter((n) => n.classList.contains("filled")).length, 3);
  assert.equal(ctx.el.find(".pills-slot-meter").filter((n) => n.classList.contains("full")).length, 0);

  // Claude Code now has an interactive switch while Cursor holds the "Main" badge.
  const mainNames = ctx.el.find(".pill-item-row").filter((n) => n.classList.contains("is-main"))[0].find(".pill-item-name")[0].textContent;
  assert.equal(mainNames, "Cursor");
  const claudeSw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === "Claude Code");
  assert.equal(claudeSw.disabled, false);

  // External key update triggers redraw via declaredViews.
  ctx.connected.agent_gemini = true;
  ctx.onDeclaredChange();
  const geminiRow = ctx.el.find(".pill-item-name").find((n) => n.textContent === "Gemini CLI").parentNode.parentNode.parentNode;
  assert.equal(geminiRow.find(".pill-item-status").length, 0);
});

test("Color dot opens palette, updates pillColors, shows Default reset, and closes on Escape", () => {
  const ctx = setupActivePills();
  const dots = ctx.el.find(".color-dot");
  assert.ok(dots.length > 0);

  // Open palette for Claude Code dot.
  const firstDot = dots[0];
  firstDot.fire("click");
  assert.equal(firstDot.getAttribute("aria-expanded"), "true");

  let palette = document.body.find(".palette")[0];
  assert.ok(palette, "palette mounted on body");
  const swatches = palette.find(".swatch");
  assert.equal(swatches.length, PILL_PALETTE.length);
  assert.equal(palette.find(".reset").length, 0, "no Default button before customization");

  // Pick a custom swatch.
  const chosenHex = PILL_PALETTE[2];
  swatches[2].fire("click");
  assert.equal(ctx.settings.pillColors.integration_claude, chosenHex);
  assert.equal(ctx.getColorUpdates(), 1);
  assert.equal(document.body.find(".palette").length, 0);
  assert.equal(firstDot.getAttribute("aria-expanded"), "false");

  // Reopen -> Default reset button appears; clicking it restores catalog default.
  firstDot.fire("click");
  palette = document.body.find(".palette")[0];
  const resetBtn = palette.find(".reset")[0];
  assert.ok(resetBtn, "Default reset button shown after color override");
  assert.equal(resetBtn.textContent, "Default");
  resetBtn.fire("click");
  assert.equal(ctx.settings.pillColors.integration_claude, undefined);
  assert.equal(ctx.getColorUpdates(), 2);

  // Reopen and press Escape via document keydown listener.
  firstDot.fire("click");
  assert.equal(document.body.find(".palette").length, 1);
  const keyListeners = docListeners.get("keydown") ?? [];
  for (const fn of keyListeners) fn({ key: "Escape", preventDefault() {} });
  assert.equal(document.body.find(".palette").length, 0);
  assert.equal(firstDot.getAttribute("aria-expanded"), "false");
});

test("Plan usage handles Codex toggle, direct Claude toggle when installed, and relay diff review flow", async (t) => {
  let saves = 0;
  let previewCalls = 0;
  t.mock.method(internals, "invoke", async (cmd, args) => {
    if (cmd === "status_line_preview") {
      previewCalls++;
      return {
        diff: "+ statusLine: coucou-relay",
        backup: "settings.json.bak",
        fingerprint: "fp-1",
      };
    }
    if (cmd === "status_line_apply") {
      assert.equal(args.install, true);
      return "settings.json.bak";
    }
    return null;
  });

  const settings = { ...structuredClone(DEFAULT_SETTINGS), showPlanInNotch: false, showCodexPlanInNotch: false };
  const status = {
    installed: true,
    settingsPath: "~/.claude/settings.json",
    hookPath: "coucou-hook.exe",
    hookReady: true,
    planRelayInstalled: false,
    relayError: null,
  };
  const { toggle } = makeToggleHarness();

  const section = planSection({
    settings,
    status,
    save: async () => { saves++; },
    toggle,
    hooksStatus: async () => ({ ...status, planRelayInstalled: true }),
  });

  assert.equal(section.classList.contains("pills-plan-group"), true);
  assert.equal(section.find(".pills-plan-title").length, 0);
  assert.equal(section.find(".pills-group-title")[0].textContent, "Plan usage");
  assert.equal(section.find(".pills-relay-badge")[0].textContent, "not installed");
  assert.equal(section.find(".pills-relay-btn")[0].textContent, "Install relay…");

  // Codex toggles directly and persists without installing a relay.
  const codexSw = section.find(".switch").find((b) => b.getAttribute("aria-label") === "Show Codex plan in the notch");
  codexSw.fire("click");
  await flush();
  assert.equal(settings.showCodexPlanInNotch, true);
  assert.equal(saves, 1);

  // Turning Claude on without relay invokes statusLinePreview and displays diff view.
  const claudeSw = section.find(".switch").find((b) => b.getAttribute("aria-label") === "Show Claude plan in the notch");
  claudeSw.fire("click");
  await flush();
  assert.equal(previewCalls, 1);
  assert.equal(section.find(".diff").length, 1);
  assert.ok(section.textContent.includes("settings.json.bak"));

  // Cancelling returns cleanly to the plan usage controls via hooksStatus rebuild.
  const cancelBtn = section.find("BUTTON").find((b) => b.textContent === "Cancel");
  cancelBtn.fire("click");
  await flush();
  assert.equal(status.planRelayInstalled, true);
  assert.equal(section.find(".pills-relay-badge")[0].textContent, "installed");
  assert.equal(section.find(".pills-relay-btn")[0].textContent, "Uninstall relay…");

  // Now with relay installed, Claude toggles immediately.
  const installedClaudeSw = section.find(".switch").find((b) => b.getAttribute("aria-label") === "Show Claude plan in the notch");
  installedClaudeSw.fire("click");
  await flush();
  assert.equal(settings.showPlanInNotch, true);
  assert.equal(saves, 2);
});
