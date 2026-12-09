import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";

const { root } = installFakeDom();
const winListeners = new Map();
document.addEventListener = () => {};
document.removeEventListener = () => {};
document.activeElement = null;
document.documentElement = { lang: "en" };

globalThis.window = globalThis;
window.addEventListener = (type, fn) => {
  winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
};
window.removeEventListener = (type, fn) => {
  winListeners.set(type, (winListeners.get(type) ?? []).filter((f) => f !== fn));
};

const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");
const { ISLAND_SHORTCUTS, SHORTCUTS } = await import("../src/core/shortcuts.ts");
const { shortcutsSection } = await import("../src/settings/shortcuts.ts");

function keyEvent(over) {
  return {
    key: "",
    code: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    preventDefault() {},
    stopPropagation() {},
    ...over,
  };
}

function dispatchWinKey(over) {
  for (const fn of [...(winListeners.get("keydown") ?? [])]) fn(keyEvent(over));
}

function setupShortcuts(shortcutOverrides = {}, initialReport = null) {
  winListeners.clear();
  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    companionName: "Tommy",
    companionSetupCompleted: true,
    shortcuts: shortcutOverrides,
  };
  let saves = 0;
  const suspendCalls = [];
  let listener = null;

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

  const el = shortcutsSection({
    settings,
    initialReport,
    save: async () => { saves++; },
    toggle,
    shortcutsSuspend: async (on) => { suspendCalls.push(on); },
    onRegisterListener: (l) => { listener = l; },
  });

  return {
    el,
    settings,
    getSaves: () => saves,
    suspendCalls,
    report: (r) => listener?.report(r),
    settingsChanged: () => listener?.settingsChanged(),
  };
}

test("Shortcuts renders right-aligned global controls, segmented keycaps, and island legend", () => {
  const ctx = setupShortcuts();

  assert.equal(ctx.el.classList.contains("shortcuts-root"), true);
  const anchors = [...ctx.el.walk()].map((n) => n.dataset?.anchor).filter(Boolean);
  assert.deepEqual(anchors, ["shortcuts.global", "shortcuts.island"]);

  const portedCount = SHORTCUTS.filter((d) => d.ported).length;
  const globalRows = ctx.el.find(".shortcut-row").filter((r) => !r.classList.contains("shortcut-row-static"));
  assert.equal(globalRows.length, portedCount);

  const islandRows = ctx.el.find(".shortcut-row-static");
  assert.equal(islandRows.length, ISLAND_SHORTCUTS.length);

  // Each global row has left info before right controls (label first, keycap + toggle on right).
  const firstRowChildren = globalRows[0].children;
  assert.equal(firstRowChildren[0].classList.contains("shortcut-row-info"), true);
  assert.equal(firstRowChildren[1].classList.contains("shortcut-row-controls"), true);

  // Dynamic companion name interpolation works on Mute & Desktop shortcuts.
  assert.ok(ctx.el.textContent.includes("Mute or unmute Tommy"));
  assert.ok(ctx.el.textContent.includes("Send Tommy to the desktop"));

  // Default disabled toggleIsland has disabled keycap.
  const toggleBtn = ctx.el.find(".shortcut-keycap").find((b) => b.dataset.shortcutId === "toggleIsland");
  assert.equal(toggleBtn.disabled, true);

  // Reset button disabled until a shortcut is customized.
  const resetBtn = ctx.el.find(".shortcuts-action-btn").find((b) => b.textContent === "Reset to defaults");
  assert.equal(resetBtn.disabled, true);
});

test("Recording captures keys, handles direct keycap switch, warnings, Backspace clear, and Cancel", () => {
  const ctx = setupShortcuts();

  const keyBtn = (id) => ctx.el.find(".shortcut-keycap").find((b) => b.dataset.shortcutId === id);

  // Click openChat keycap -> enters recording & suspends OS hotkeys
  keyBtn("openChat").fire("click");
  assert.equal(keyBtn("openChat").classList.contains("recording"), true);
  assert.equal(keyBtn("openChat").textContent, "Press keys…");
  assert.equal(ctx.suspendCalls.at(-1), true);

  // Bare key prompts modifier warning cleanly without leaving recording
  dispatchWinKey({ key: "k", code: "KeyK" });
  assert.ok(ctx.el.find(".shortcut-notice")[0].textContent.includes("Hold Ctrl, Alt or the Windows key"));
  assert.equal(keyBtn("openChat").classList.contains("recording"), true);

  // Switching directly to goToAlert keycap cleans up prior recording cleanly
  keyBtn("goToAlert").fire("click");
  assert.equal(keyBtn("goToAlert").classList.contains("recording"), true);
  assert.equal(keyBtn("openChat").classList.contains("recording"), false);

  // Pressing Cancel button exits recording & resumes OS hotkeys
  ctx.el.find(".shortcut-cancel-btn")[0].fire("click");
  assert.equal(keyBtn("goToAlert").classList.contains("recording"), false);
  assert.equal(ctx.suspendCalls.at(-1), false);

  // Record valid Ctrl+Shift+K on openChat
  keyBtn("openChat").fire("click");
  dispatchWinKey({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true });
  assert.deepEqual(ctx.settings.shortcuts.openChat, { keys: "Ctrl+Shift+K", enabled: true });
  assert.ok(ctx.getSaves() >= 1);
  assert.equal(keyBtn("openChat").textContent, "Ctrl+Shift+K");

  // Single-row revert button appears for customized row
  const revertBtn = ctx.el.find(".shortcut-revert-btn")[0];
  assert.ok(revertBtn);

  // Backspace clears keys to None cleanly
  keyBtn("openChat").fire("click");
  dispatchWinKey({ key: "Backspace", code: "Backspace" });
  assert.deepEqual(ctx.settings.shortcuts.openChat, { keys: "", enabled: true });
  assert.equal(keyBtn("openChat").textContent, "None");

  // AltGr warning displays on Ctrl+Alt+€
  keyBtn("goToAlert").fire("click");
  dispatchWinKey({ key: "€", code: "KeyE", ctrlKey: true, altKey: true });
  assert.ok(ctx.el.find(".shortcut-notice")[0].textContent.includes("€"));
});

test("Conflict detection names conflicting action and individual/bulk reset restore defaults", () => {
  const ctx = setupShortcuts({
    openChat: { keys: "Ctrl+Alt+A", enabled: true },
  });

  const tags = ctx.el.find(".shortcut-tag").map((n) => n.textContent);
  assert.ok(tags.some((txt) => txt.includes("Used twice") && txt.includes("Go to the waiting permission or question")));
  assert.ok(tags.some((txt) => txt.includes("Used twice") && txt.includes("Open the chat")));

  // Toggling openChat off clears conflict badge cleanly
  const openChatSw = ctx.el.find(".switch").find((b) => b.getAttribute("aria-label") === "Open the chat");
  openChatSw.fire("click");
  assert.equal(ctx.el.find(".shortcut-tag").length, 0);

  // Re-enable then test two-step confirmed Reset to defaults
  openChatSw.fire("click");
  const resetBtn = ctx.el.find(".shortcuts-action-btn").find((b) => b.textContent === "Reset to defaults");
  assert.equal(resetBtn.disabled, false);
  resetBtn.fire("click");

  // Inline confirmation offers Reset to defaults + Cancel
  const cancelConfirm = ctx.el.find(".shortcuts-action-btn").find((b) => b.textContent === "Cancel");
  assert.ok(cancelConfirm);
  const confirmReset = ctx.el.find(".shortcuts-action-btn").find((b) => b.classList.contains("danger"));
  confirmReset.fire("click");

  assert.deepEqual(ctx.settings.shortcuts, {});
  assert.equal(ctx.el.find(".shortcut-tag").length, 0);

  // Wayland diagnostic report renders cleanly via shortcutsListener.report
  ctx.report({ blocked: "wayland", portal: null, command: "coucou-shortcut", actions: [] });
  assert.ok(ctx.el.find(".shortcuts-diagnostics")[0].textContent.includes("coucou-shortcut toggleIsland"));
});
