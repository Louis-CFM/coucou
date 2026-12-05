// Behavioral tests for Settings → Agents (src/settings/agents.ts).
// Verifies layout hierarchy & search anchors, Claude Code hooks + relay + pipe-error events,
// Coding Agents grid, inline diff review & backup confirm/cancel, empty fallback, and
// Antigravity command approvals toggle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { emit } from "./tauri.mjs";
import { Bridge } from "../src/core/bridge.ts";
import { DEFAULT_SETTINGS } from "../src/core/state.ts";
import { agentsPageSections, agentsSection, claudeSection } from "../src/settings/agents.ts";

const { root } = installFakeDom();
const flush = () => new Promise((resolve) => setTimeout(resolve, 15));

function makeToggle() {
  return (on, onChange) => {
    const btn = root("BUTTON");
    btn.className = on ? "switch on" : "switch";
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-checked", String(on));
    btn.addEventListener("click", () => {
      const next = !btn.classList.contains("on");
      btn.classList.toggle("on", next);
      btn.setAttribute("aria-pressed", String(next));
      btn.setAttribute("aria-checked", String(next));
      onChange(next);
    });
    return btn;
  };
}

const sampleHookStatus = (overrides = {}) => ({
  installed: false,
  planRelayInstalled: false,
  settingsPath: "C:/Users/me/.claude/settings.json",
  hookPath: "C:/Coucou/coucou-hook.exe",
  hookReady: true,
  relayError: null,
  ...overrides,
});

const sampleAgents = [
  {
    id: "codex",
    name: "Codex",
    installed: true,
    path: "C:/Users/me/.codex/hooks.json",
    hookReady: true,
    approvals: true,
    note: "Start Codex and review hooks with /hooks.",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    installed: false,
    path: "C:/Users/me/.gemini/settings.json",
    hookReady: true,
    approvals: false,
    note: "Start a new Gemini CLI session.",
  },
  {
    id: "muse",
    name: "Muse Code",
    installed: false,
    path: "C:/Users/me/.config/muse/settings.json",
    hookReady: true,
    approvals: true,
    note: "Start a new Muse Code session.",
  },
];

test("agentsPageSections pairs Claude Code and Plan usage above the Agents grid with search anchors", () => {
  const [workspace] = agentsPageSections({
    settings: structuredClone(DEFAULT_SETTINGS),
    status: sampleHookStatus(),
    agents: sampleAgents,
    save: async () => {},
    toggle: makeToggle(),
  });

  assert.ok(workspace.classList.contains("agents-root"));
  const topGrid = workspace.querySelector(".agents-top-grid");
  assert.ok(topGrid);
  assert.deepEqual(
    topGrid.find("section").map((s) => s.getAttribute("data-anchor")),
    ["agents.claude", "agents.plan"],
  );

  const cards = workspace.find(".agent-card");
  assert.deepEqual(
    cards.map((c) => c.getAttribute("data-anchor")),
    ["agents.codex", "agents.gemini", "agents.muse"],
  );
  assert.equal(workspace.querySelector(".agents-header-meta").textContent, "1/3");
});

test("claudeSection shows relay warnings, disables broken install, reviews diff, and tracks pipe-error", async (t) => {
  const unready = claudeSection(sampleHookStatus({ hookReady: false, relayError: "Pipe busy" }));
  assert.equal(unready.querySelector(".agents-status-pill").textContent, "Hooks not installed");
  assert.match(unready.textContent, /coucou-hook\.exe is not in place yet/);
  assert.match(unready.textContent, /Pipe busy/);
  assert.equal(unready.querySelector(".agents-btn.primary").disabled, true);

  let appliedArgs = null;
  t.mock.method(Bridge, "hooksPreview", async (install) => ({
    diff: "+ coucou-hook.exe",
    backup: "C:/Users/me/.claude/settings.json.bak",
    settingsPath: "C:/Users/me/.claude/settings.json",
    fingerprint: install ? "fp-claude" : "fp-rm",
  }));
  t.mock.method(Bridge, "hooksApply", async (install, fp) => {
    appliedArgs = [install, fp];
    return "settings.json.bak";
  });

  const live = claudeSection(sampleHookStatus({ hookReady: true, installed: false }));
  live.isConnected = true;

  await emit("pipe-error", "Named pipe denied");
  assert.match(live.textContent, /Named pipe denied/);

  live.querySelector(".agents-btn.primary").fire("click");
  await flush();
  assert.equal(live.find(".diff").length, 1);
  assert.match(live.textContent, /settings\.json\.bak/);

  live.querySelector(".primary").fire("click");
  await flush();
  assert.deepEqual(appliedArgs, [true, "fp-claude"]);
  assert.match(live.textContent, /Done\. Previous settings saved as settings\.json\.bak/);
});

test("agentsSection handles empty fallback, preview/cancel, error recovery, and write confirmation", async (t) => {
  const empty = agentsSection(null, makeToggle());
  assert.match(empty.textContent, /Coucou could not list the agents\./);
  assert.equal(empty.querySelector(".agents-header-meta").hidden, true);

  let rejectPreview = false;
  let applyCall = null;
  t.mock.method(Bridge, "agentHooksPreview", async (id, install) => {
    if (rejectPreview) throw new Error("Error: Invalid JSON");
    return { diff: `+ ${id}`, backup: `${id}.bak`, fingerprint: `${id}-${install}` };
  });
  t.mock.method(Bridge, "agentHooksApply", async (id, install, fp) => {
    applyCall = [id, install, fp];
    return `${id}.bak`;
  });

  const listEl = agentsSection(sampleAgents, makeToggle());
  const geminiCard = listEl.find(".agent-card")[1];
  const geminiInstall = geminiCard.querySelector(".agents-btn.primary");

  // Preview error shows notice + Back button cleanly.
  rejectPreview = true;
  geminiInstall.fire("click");
  await flush();
  assert.equal(geminiCard.classList.contains("is-reviewing"), true);
  assert.match(geminiCard.textContent, /Invalid JSON/);
  geminiCard.find("BUTTON").find((b) => b.textContent === "Back").fire("click");
  assert.equal(geminiCard.classList.contains("is-reviewing"), false);

  // Opening preview expands card with diff and Cancel restores it.
  rejectPreview = false;
  geminiCard.querySelector(".agents-btn.primary").fire("click");
  await flush();
  assert.equal(geminiCard.classList.contains("is-reviewing"), true);
  assert.equal(geminiCard.find(".diff").length, 1);
  geminiCard.find("BUTTON").find((b) => b.textContent === "Cancel").fire("click");
  assert.equal(geminiCard.classList.contains("is-reviewing"), false);

  // Confirming write applies diff and renders confirmation message.
  geminiCard.querySelector(".agents-btn.primary").fire("click");
  await flush();
  geminiCard.querySelector(".agents-btn.primary").fire("click");
  await flush();
  assert.deepEqual(applyCall, ["gemini", true, "gemini-true"]);
  assert.match(geminiCard.textContent, /Done\. Previous version saved as gemini\.bak/);
});

test("Antigravity card surfaces approval toggle, stale-hook warning, and error rollback", async (t) => {
  const agyAgent = {
    id: "antigravity",
    name: "Antigravity",
    installed: true,
    path: "C:/Users/me/.gemini/config/hooks.json",
    hookReady: true,
    approvals: false,
    note: "Start a new Antigravity conversation.",
  };

  let agyState = { enabled: true, hooksReady: false };
  let failToggle = false;
  t.mock.method(Bridge, "agentHooksList", async () => [agyAgent]);
  t.mock.method(Bridge, "agyApprovalsStatus", async () => agyState);
  t.mock.method(Bridge, "agyApprovalsSetEnabled", async (enabled) => {
    if (failToggle) throw new Error("Write refused");
    agyState = { enabled, hooksReady: true };
    return agyState;
  });

  const listEl = agentsSection([agyAgent], makeToggle());
  await flush();

  const card = listEl.querySelector(".agent-card");
  assert.match(card.querySelector(".agent-card-cap").textContent, /Allow \/ Deny from the island/);
  assert.equal(card.querySelector(".agents-notice.warn").hidden, false);

  const sw = card.querySelector(".switch");
  assert.equal(sw.classList.contains("on"), true);

  // Toggling OFF updates hint and hides warning cleanly.
  sw.fire("click");
  await flush();
  assert.match(card.querySelector(".agent-agy-hint").textContent, /permission in its terminal/);
  assert.equal(card.querySelector(".agents-notice.warn").hidden, true);

  // Failed toggle rolls switch state back and displays error notice.
  failToggle = true;
  sw.fire("click");
  await flush();
  assert.equal(sw.classList.contains("on"), false);
  assert.equal(card.querySelector(".agents-notice.err").hidden, false);
  assert.match(card.querySelector(".agents-notice.err").textContent, /Write refused/);
});
