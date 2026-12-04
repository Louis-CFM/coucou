// Behavioral tests for Settings → Chat (src/settings/chat.ts).
// Verifies the two-column layout, search anchors, Claude API key & subscription live sync,
// alternate cloud provider keys & counters, and local model server workflows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { Bridge } from "../src/core/bridge.ts";
import { DEFAULT_SETTINGS } from "../src/core/state.ts";
import { chatSections } from "../src/settings/chat.ts";

const { root } = installFakeDom();
const flush = () => new Promise((resolve) => setTimeout(resolve, 15));

function makeToggle() {
  return (on, onChange) => {
    const btn = root("BUTTON");
    btn.className = on ? "switch on" : "switch";
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(on));
    btn.addEventListener("click", () => {
      const next = !btn.classList.contains("on");
      btn.classList.toggle("on", next);
      btn.setAttribute("aria-pressed", String(next));
      onChange(next);
    });
    return btn;
  };
}

function fireKey(el, key) {
  const ev = {
    type: "keydown",
    key,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  };
  for (const fn of el.listeners.get("keydown") ?? []) fn(ev);
  return ev;
}

test("chatSections arranges the four anchored sections in a single balanced flow", async (t) => {
  t.mock.method(Bridge, "subscriptionStatus", async () => []);
  t.mock.method(Bridge, "claudeApiModels", async () => []);

  const [rootEl] = chatSections({
    settings: structuredClone(DEFAULT_SETTINGS),
    hasKey: false,
    claudeRelay: false,
    chatKeys: {},
    customKey: false,
    save: async () => {},
    toggle: makeToggle(),
    onKeyChanged: () => {},
  });
  await flush();

  assert.ok(rootEl.classList.contains("chat-root"));
  assert.deepEqual(
    rootEl.find("section").map((s) => s.getAttribute("data-anchor")),
    ["chat.subscriptions", "chat.anthropic", "chat.others", "chat.local"],
  );
});

test("Claude card saves via Enter, reveals Remove, and clears stored API key", async (t) => {
  let stored = false;
  let claudeReadyValue = false;
  const sets = [];
  const clears = [];

  t.mock.method(Bridge, "subscriptionStatus", async () => []);
  t.mock.method(Bridge, "claudeApiModels", async () => []);
  t.mock.method(Bridge, "secretPresent", async (k) => (k === "anthropic-api-key" ? stored : false));
  t.mock.method(Bridge, "claudeReady", async () => claudeReadyValue);
  t.mock.method(Bridge, "secretSet", async (k, v) => {
    sets.push([k, v]);
    if (k === "anthropic-api-key") {
      stored = true;
      claudeReadyValue = true;
    }
  });
  t.mock.method(Bridge, "secretClear", async (k) => {
    clears.push(k);
    if (k === "anthropic-api-key") {
      stored = false;
      claudeReadyValue = false;
    }
  });

  const [grid] = chatSections({
    settings: structuredClone(DEFAULT_SETTINGS),
    hasKey: false,
    claudeRelay: false,
    chatKeys: {},
    customKey: false,
    save: async () => {},
    toggle: makeToggle(),
    onKeyChanged: () => {},
  });
  await flush();

  const claudeSec = grid.find("section").find((s) => s.getAttribute("data-anchor") === "chat.anthropic");
  const statusPill = claudeSec.querySelector(".chat-status-pill");
  const input = claudeSec.find("input")[0];
  const removeBtn = claudeSec.querySelector(".chat-btn.danger");

  assert.equal(statusPill.textContent, "Key not configured");
  assert.equal(statusPill.classList.contains("is-warn"), true);
  assert.equal(removeBtn.hidden, true);

  input.value = "  sk-ant-test-key  ";
  fireKey(input, "Enter");
  await flush();

  assert.deepEqual(sets, [["anthropic-api-key", "sk-ant-test-key"]]);
  assert.equal(input.value, "");
  assert.equal(statusPill.textContent, "Ready");
  assert.equal(statusPill.classList.contains("is-ok"), true);
  assert.equal(removeBtn.hidden, false);
  assert.match(claudeSec.textContent, /Saved\. It never touches disk\./);

  removeBtn.fire("click");
  await flush();

  assert.deepEqual(clears, ["anthropic-api-key"]);
  assert.equal(statusPill.textContent, "Key not configured");
  assert.equal(removeBtn.hidden, true);
  assert.match(claudeSec.textContent, /Key removed\./);
});

test("toggling Claude subscription refreshes the Claude readiness card and opens install URLs", async (t) => {
  const rows = [
    {
      provider: "anthropic",
      tool: "Claude Code",
      installed: true,
      on: false,
      signIn: "claude login",
      installUrl: "https://claude.ai/code",
      subscriptionOnly: false,
    },
    {
      provider: "google",
      tool: "Gemini CLI",
      installed: false,
      on: false,
      signIn: "gemini",
      installUrl: "https://geminicli.com",
      subscriptionOnly: true,
    },
  ];
  let ready = false;
  const opened = [];

  t.mock.method(Bridge, "subscriptionStatus", async () => rows);
  t.mock.method(Bridge, "subscriptionSet", async (provider, on) => {
    for (const r of rows) if (r.provider === provider) r.on = on;
    ready = rows.some((r) => r.provider === "anthropic" && r.on);
    return rows.map((r) => ({ ...r }));
  });
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "claudeReady", async () => ready);
  t.mock.method(Bridge, "claudeApiModels", async () => []);
  t.mock.method(Bridge, "openUrl", async (url) => { opened.push(url); });

  const [grid] = chatSections({
    settings: structuredClone(DEFAULT_SETTINGS),
    hasKey: false,
    claudeRelay: false,
    chatKeys: {},
    customKey: false,
    save: async () => {},
    toggle: makeToggle(),
    onKeyChanged: () => {},
  });
  await flush();

  const claudeSec = grid.find("section").find((s) => s.getAttribute("data-anchor") === "chat.anthropic");
  const subSec = grid.find("section").find((s) => s.getAttribute("data-anchor") === "chat.subscriptions");

  assert.match(subSec.textContent, /Claude Code found ✓/);
  assert.match(subSec.textContent, /Gemini CLI not found\./);
  assert.equal(claudeSec.querySelector(".chat-status-pill").textContent, "Key not configured");

  const installBtn = subSec.querySelector(".chat-btn.subtle.compact");
  installBtn.fire("click");
  await flush();
  assert.deepEqual(opened, ["https://geminicli.com"]);

  const anthropicSwitch = subSec.find(".switch")[0];
  anthropicSwitch.fire("click");
  await flush();

  assert.equal(claudeSec.querySelector(".chat-status-pill").textContent, "Ready");
  assert.match(claudeSec.textContent, /go through your Claude subscription above/);
});

test("cloud providers track configured count badge and notify on save and remove", async (t) => {
  const keyChanges = [];
  t.mock.method(Bridge, "subscriptionStatus", async () => []);
  t.mock.method(Bridge, "claudeApiModels", async () => []);
  t.mock.method(Bridge, "secretSet", async () => {});
  t.mock.method(Bridge, "secretClear", async () => {});

  const [grid] = chatSections({
    settings: structuredClone(DEFAULT_SETTINGS),
    hasKey: false,
    claudeRelay: false,
    chatKeys: { "openai-api-key": true },
    customKey: false,
    save: async () => {},
    toggle: makeToggle(),
    onKeyChanged: (k, on) => keyChanges.push([k, on]),
  });
  await flush();

  const othersSec = grid.find("section").find((s) => s.getAttribute("data-anchor") === "chat.others");
  const countBadge = othersSec.querySelector(".chat-header-meta");
  const blocks = othersSec.find(".chat-provider-block");

  assert.equal(countBadge.textContent, "1/3");
  assert.equal(countBadge.hidden, false);
  assert.equal(blocks[0].querySelector(".chat-status-pill").textContent, "Key not configured");
  assert.equal(blocks[1].querySelector(".chat-status-pill").textContent, "Key configured");

  const googleInput = blocks[0].find("input")[0];
  googleInput.value = "AIza-new";
  googleInput.fire("input");
  const googleSave = blocks[0].find("button")[0];
  assert.equal(googleSave.classList.contains("primary"), true);

  googleSave.fire("click");
  await flush();
  assert.equal(countBadge.textContent, "2/3");
  assert.equal(blocks[0].querySelector(".chat-status-pill").textContent, "Key configured");

  const openaiRemove = blocks[1].querySelector(".chat-btn.danger");
  openaiRemove.fire("click");
  await flush();

  assert.equal(countBadge.textContent, "1/3");
  assert.equal(blocks[1].querySelector(".chat-status-pill").textContent, "Key not configured");
  assert.deepEqual(keyChanges, [
    ["google-api-key", true],
    ["openai-api-key", false],
  ]);
});

test("local models show exposure notices, connect, switch active provider, disconnect, and sync", async (t) => {
  let registerSync = null;
  let saveCalls = 0;
  const connected = [];
  const setKeys = [];
  const clearedKeys = [];

  t.mock.method(Bridge, "subscriptionStatus", async () => []);
  t.mock.method(Bridge, "claudeApiModels", async () => []);
  t.mock.method(Bridge, "localConnect", async (id, url) => {
    connected.push([id, url]);
    return { url: url || "http://127.0.0.1:11434", models: ["llama3.2:latest"], loopback: true };
  });
  t.mock.method(Bridge, "localSetKey", async (url, key) => { setKeys.push([url, key]); });
  t.mock.method(Bridge, "secretClear", async (k) => { clearedKeys.push(k); });

  const settings = structuredClone(DEFAULT_SETTINGS);
  const [grid] = chatSections({
    settings,
    hasKey: false,
    claudeRelay: false,
    chatKeys: {},
    customKey: false,
    save: async () => { saveCalls++; },
    toggle: makeToggle(),
    onKeyChanged: () => {},
    onRegisterLocalSync: (fn) => { registerSync = fn; },
  });
  await flush();

  const localSec = grid.find("section").find((s) => s.getAttribute("data-anchor") === "chat.local");
  const localBlocks = () => localSec.find(".chat-local-block");

  // Initial Ollama block displays local-only exposure notice.
  assert.match(localBlocks()[0].textContent, /Nothing leaves your PC/);

  // OpenAI-compatible remote HTTP + key displays warning notice.
  const [customUrlInput, customKeyInput] = localBlocks()[2].find("input");
  customUrlInput.value = "http://192.168.1.50:8000";
  customKeyInput.value = "secret";
  customUrlInput.fire("input");
  assert.ok(localBlocks()[2].querySelector(".chat-notice.warn"));

  // Connect Ollama using default address.
  localBlocks()[0].find("button")[0].fire("click");
  await flush();

  assert.deepEqual(connected, [["ollama", ""]]);
  assert.equal(settings.ollamaUrl, "http://127.0.0.1:11434");
  assert.equal(settings.chatModels.ollama, "llama3.2:latest");
  assert.equal(saveCalls, 1);
  assert.equal(localBlocks()[0].classList.contains("is-connected"), true);

  // Switch active provider to Ollama.
  localBlocks()[0].querySelector(".chat-btn.primary").fire("click");
  await flush();
  assert.equal(settings.chatProvider, "ollama");
  assert.equal(localBlocks()[0].find("button")[0].textContent, "In use");
  assert.equal(localBlocks()[0].find("button")[0].disabled, true);

  // Disconnect Ollama and verify chatProvider falls back to anthropic.
  localBlocks()[0].querySelector(".chat-btn.danger").fire("click");
  await flush();
  assert.equal(settings.ollamaUrl, "");
  assert.equal(settings.chatProvider, "anthropic");

  // External settings sync updates LM Studio block when registered redraw is invoked.
  settings.lmstudioUrl = "http://127.0.0.1:1234";
  assert.equal(typeof registerSync, "function");
  registerSync();
  assert.equal(localBlocks()[1].classList.contains("is-connected"), true);
  assert.match(localBlocks()[1].textContent, /127\.0\.0\.1:1234/);
  assert.deepEqual(setKeys, []);
  assert.deepEqual(clearedKeys, []);
});
