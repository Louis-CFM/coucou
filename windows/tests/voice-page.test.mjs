// Behavioral tests for OK Coucou (src/hub/pages/voice.ts).
// Verifies hero + anchors (Listening, AI agent, Answers, Privacy), Local AI
// readiness without any Claude key, Claude warning isolation, Codex unavailable
// state, runtime & model selection, Test connection, Answers, and Privacy text.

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
const { FlowBridge } = await import("../src/core/flow.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { voicePage } = await import("../src/hub/pages/voice.ts");

const flush = () => new Promise((r) => setTimeout(r, 25));

function resetSettings(overrides = {}) {
  State.settings = {
    ...DEFAULT_SETTINGS,
    chatModels: { ...DEFAULT_SETTINGS.chatModels },
    ...overrides,
  };
}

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

test("Local mode operates without a Claude key and AI agent controls persist runtime and model", async (t) => {
  resetSettings({
    voiceProvider: "local",
    ollamaUrl: "http://127.0.0.1:11434",
    chatModels: { ollama: "qwen3:8b" },
    voiceLocalModel: "",
  });

  const saved = [];
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "saveSettings", async (s) => { saved.push(s); });
  t.mock.method(FlowBridge, "voiceStatus", async () => ({
    listening: true,
    wanted: true,
    speechReady: true,
    mic: "",
    hasClaudeKey: false,
    readiness: {
      provider: "local",
      state: "ready",
      canActivate: true,
      summary: "Local model ready.",
      detail: null,
      runtime: "ollama",
      runtimeName: "Ollama",
      runtimeUrl: "http://127.0.0.1:11434",
      model: "qwen3:8b",
      loopback: true,
      isCloudBacked: false,
      latencyMs: 9,
      capabilities: {
        streaming: true,
        toolCalling: "supported",
        builtInWebSearch: false,
        vision: false,
        thinkingControl: true,
      },
      models: [
        {
          id: "qwen3:8b",
          label: "qwen3:8b",
          runtime: "ollama",
          isCloudBacked: false,
          toolSupport: "supported",
          loaded: true,
          thinkingCapable: true,
          contextWindow: 32768,
          parameterSize: "8B",
          sizeBytes: 5000000000,
        },
        {
          id: "gemma:2b",
          label: "gemma:2b",
          runtime: "ollama",
          isCloudBacked: false,
          toolSupport: "unsupported",
          loaded: false,
          thinkingCapable: false,
          contextWindow: 8192,
          parameterSize: "2B",
          sizeBytes: 1500000000,
        },
      ],
    },
  }));

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });

  await voicePage(page, ctx);
  await flush();

  assert.equal(page.classList.contains("voice-page"), true);
  assert.ok(page.querySelector(".hub-hero.voice-hero"));
  assert.deepEqual(
    page.find("section").map((s) => s.getAttribute("data-anchor")),
    ["voice.wake", "voice.agent", "voice.tts", null],
  );

  // Listening must be Ready with zero Claude API key warning in Local mode.
  const wakeSec = page.find("section")[0];
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Ready");
  assert.equal(wakeSec.querySelector(".voice-notice.warn"), null);

  // AI agent section shows Local ready, selectable Codex button, discovered models, and capabilities.
  const agentSec = page.find("section")[1];
  assert.equal(agentSec.querySelector(".voice-status-pill").textContent, "Local model ready");
  assert.match(agentSec.textContent, /Ollama/);
  assert.match(agentSec.textContent, /Agent tools supported/);
  const codexBtn = agentSec.find("BUTTON").find((b) => b.textContent.trim() === "Codex");
  assert.ok(codexBtn);
  assert.equal(codexBtn.getAttribute("disabled"), null);
  assert.equal(codexBtn.getAttribute("aria-disabled"), null);

  // Both runtime and model pickers use Coucou's styled dropdown trigger (`.dd-trigger.hub-select`),
  // while keeping hidden `<select>` accessibility/form controls synced.
  const triggers = agentSec.find(".voice-select");
  assert.equal(triggers.length, 2);
  assert.equal(triggers.every((t) => t.classList.contains("dd-trigger") && t.classList.contains("hub-select")), true);
  assert.equal(triggers[0].getAttribute("aria-label"), "Local runtime");
  assert.equal(triggers[1].getAttribute("aria-label"), "Selected model");

  // Switching model persists voiceLocalModel cleanly.
  const selects = agentSec.find("SELECT");
  assert.equal(selects.length, 2);
  selects[1].value = "gemma:2b";
  selects[1].fire("change");
  await flush();
  assert.equal(saved.at(-1).voiceLocalModel, "gemma:2b");

  // Privacy text states local execution rather than Anthropic.
  const privacySec = page.find("section")[3];
  assert.match(privacySec.textContent, /queries run locally on Ollama/);
  assert.match(privacySec.textContent, /An email is never sent by Coucou/);
});

test("Switching to Claude without a key restores Claude warning only when Claude is selected", async (t) => {
  resetSettings({ voiceProvider: "local", ollamaUrl: "", chatModels: {} });
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "saveSettings", async () => {});
  t.mock.method(FlowBridge, "voiceStatus", async () => null);
  t.mock.method(FlowBridge, "voiceTestConnection", async () => null);

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });

  await voicePage(page, ctx);
  await flush();

  const wakeSec = page.find("section")[0];
  const agentSec = page.find("section")[1];

  // In Local mode with no runtime configured, warning mentions local runtime—never Claude.
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Local runtime unavailable");
  assert.doesNotMatch(wakeSec.textContent, /add your Claude key/);

  // Switch provider to Claude: now the Claude key warning appears.
  const claudeBtn = agentSec.find("BUTTON").find((b) => b.textContent === "Claude");
  claudeBtn.fire("click");
  await flush();

  assert.equal(State.settings.voiceProvider, "claude");
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Key not configured");
  assert.match(wakeSec.querySelector(".voice-notice.warn").textContent, /add your Claude key in Notch → Chat/);

  // Turning listening OFF hides the warning; ON with key & missing Parakeet prompts download -> Ready.
  wakeSec.querySelector(".switch").fire("click");
  await flush();
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Off");

  ctx.status.hasClaudeKey = true;
  ctx.status.models = { parakeet: { state: "missing" }, downloadMb: 650 };
  wakeSec.querySelector(".switch").fire("click");
  await flush();
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Download");

  await emit("speech-models", { parakeet: { state: "ready" }, downloadMb: 650 });
  await flush();
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Ready");
});

test("Test connection refreshes Local readiness state and flags cloud-backed privacy", async (t) => {
  resetSettings({ voiceProvider: "local", ollamaUrl: "http://127.0.0.1:11434", voiceLocalModel: "deepseek-v3:cloud" });
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(FlowBridge, "voiceStatus", async () => null);

  let probes = 0;
  t.mock.method(FlowBridge, "voiceTestConnection", async () => {
    probes += 1;
    return {
      listening: true,
      wanted: true,
      speechReady: true,
      mic: "",
      hasClaudeKey: false,
      readiness: {
        provider: "local",
        state: "ready",
        canActivate: true,
        summary: "Local model ready.",
        detail: null,
        runtime: "ollama",
        runtimeName: "Ollama",
        runtimeUrl: "http://127.0.0.1:11434",
        model: "deepseek-v3:cloud",
        loopback: true,
        isCloudBacked: true,
        latencyMs: 14,
        capabilities: {
          streaming: true,
          toolCalling: "supported",
          builtInWebSearch: false,
          vision: false,
          thinkingControl: true,
        },
        models: [
          {
            id: "deepseek-v3:cloud",
            label: "deepseek-v3:cloud",
            runtime: "ollama",
            isCloudBacked: true,
            toolSupport: "supported",
            loaded: true,
            thinkingCapable: true,
            contextWindow: 65536,
            parameterSize: null,
            sizeBytes: 0,
          },
        ],
      },
    };
  });

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });

  await voicePage(page, ctx);
  await flush();

  const agentSec = page.find("section")[1];
  const testBtn = agentSec.find("BUTTON").find((b) => b.textContent === "Test connection");
  testBtn.fire("click");
  await flush();

  assert.equal(probes, 1);
  assert.match(agentSec.textContent, /Cloud model/);

  const privacySec = page.find("section")[3];
  assert.match(privacySec.textContent, /not to Anthropic/);
});

test("Answers switches in-place without navigating and manages ElevenLabs voice & key lifecycle", async (t) => {
  resetSettings({ voiceProvider: "local", ollamaUrl: "http://127.0.0.1:11434", chatModels: { ollama: "qwen3:8b" } });
  let hasEleven = false;
  const sets = [];
  const clears = [];
  let failSave = false;

  t.mock.method(FlowBridge, "voiceStatus", async () => null);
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

  const ttsSec = page.find("section")[2];
  const drawer = ttsSec.querySelector(".voice-eleven-drawer");
  assert.equal(drawer.hidden, true);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "System voice");

  const elevenBtn = ttsSec.find("BUTTON").find((b) => b.textContent === "ElevenLabs");
  elevenBtn.fire("click");
  await flush();

  assert.deepEqual(navigations, []);
  assert.equal(ctx.status.prefs.voiceOutput, "elevenlabs");
  assert.equal(drawer.hidden, false);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "ElevenLabs");

  // Privacy reflects ElevenLabs + Local model separation clearly.
  const privacySec = page.find("section")[3];
  assert.match(privacySec.textContent, /Only spoken reply text goes to ElevenLabs/);

  const maleBtn = drawer.find("BUTTON").find((b) => b.textContent === "Male");
  maleBtn.fire("click");
  await flush();
  assert.equal(ctx.status.prefs.voiceGender, "male");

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

  const textOnlyBtn = ttsSec.find("BUTTON").find((b) => b.textContent === "Text only");
  textOnlyBtn.fire("click");
  await flush();
  assert.equal(drawer.hidden, true);
  assert.equal(ttsSec.querySelector(".voice-header-meta").textContent, "Text only");
});

test("Switching to Codex shows readiness, sandbox scope, auth guidance, and privacy without Claude key", async (t) => {
  resetSettings({
    voiceProvider: "local",
    ollamaUrl: "",
    voiceWorkspaceRoots: ["C:\\Work\\repo"],
  });
  let probeState = "ready";
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "saveSettings", async () => {});
  t.mock.method(FlowBridge, "voiceStatus", async () => null);
  t.mock.method(FlowBridge, "voiceCapabilitiesDiagnostics", async () => null);
  t.mock.method(FlowBridge, "voiceTestConnection", async () => ({
    listening: true,
    wanted: true,
    speechReady: true,
    mic: "",
    hasClaudeKey: false,
    readiness: {
      provider: "codex",
      state: probeState,
      canActivate: probeState === "ready",
      summary: probeState === "ready" ? "Codex ready." : "Sign in to Codex in your terminal (`codex login`) to use Codex.",
      detail: probeState === "ready" ? null : "Run codex login in a terminal.",
      runtime: "codex",
      runtimeName: "Codex CLI",
      runtimeUrl: null,
      model: "gpt-5.3-codex",
      loopback: null,
      isCloudBacked: true,
      latencyMs: 22,
      capabilities: {
        streaming: true,
        toolCalling: "supported",
        builtInWebSearch: false,
        vision: false,
        thinkingControl: false,
      },
      models: [],
    },
  }));

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });
  await voicePage(page, ctx);
  await flush();

  const wakeSec = page.find("section")[0];
  const agentSec = page.find("section")[1];
  const privacySec = page.find("section")[3];

  const codexBtn = agentSec.find("BUTTON").find((b) => b.textContent.trim() === "Codex");
  codexBtn.fire("click");
  await flush();

  assert.equal(State.settings.voiceProvider, "codex");
  assert.equal(wakeSec.querySelector(".voice-status-pill").textContent, "Ready");
  assert.equal(agentSec.querySelector(".voice-status-pill").textContent, "Ready");
  assert.match(agentSec.textContent, /Codex configuration/);
  assert.match(agentSec.textContent, /Sandbox: Workspace write/);
  assert.match(agentSec.textContent, /gpt-5\.3-codex/);
  assert.match(privacySec.textContent, /signed-in Codex CLI within your granted workspace folders/);

  probeState = "missing_auth";
  const testBtn = agentSec.find("BUTTON").find((b) => b.textContent === "Test connection");
  testBtn.fire("click");
  await flush();

  assert.equal(agentSec.querySelector(".voice-status-pill").textContent, "Sign in required");
  assert.match(agentSec.textContent, /codex login/);
});

test("Capabilities & permissions panel persists capability switches, workspace roots, allowed domains, and health badges", async (t) => {
  resetSettings({
    voiceProvider: "local",
    ollamaUrl: "http://127.0.0.1:11434",
    chatModels: { ollama: "qwen3:8b" },
    voiceWorkspaceRoots: [],
    voiceBrowserAllowedDomains: [],
    voiceLocalAllowWeb: false,
  });
  const saved = [];
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "saveSettings", async (s) => { saved.push(s); });
  t.mock.method(FlowBridge, "voiceStatus", async () => null);
  t.mock.method(FlowBridge, "voiceCapabilitiesDiagnostics", async () => ({
    pythonPath: "C:\\Python312\\python.exe",
    pythonFound: true,
    codexCliFound: true,
    browserSidecarScript: "sidecars/coucou-browser-mcp/server.py",
    desktopSidecarScript: "sidecars/coucou-desktop-mcp/server.py",
  }));

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });
  await voicePage(page, ctx);
  await flush();

  const agentSec = page.find("section")[1];
  const privacySec = page.find("section")[3];
  const capsDrawer = agentSec.querySelector(".voice-caps-drawer");
  assert.ok(capsDrawer);
  assert.match(capsDrawer.textContent, /Python ready/);
  assert.match(capsDrawer.textContent, /Codex CLI ready/);
  assert.match(capsDrawer.textContent, /Browser sidecar ready/);
  assert.match(capsDrawer.textContent, /Desktop sidecar ready/);

  const switches = capsDrawer.find(".switch");
  assert.equal(switches.length, 6);
  // First toggle = Workspace files & Git; last toggle = Allow Local AI web access
  switches[0].fire("click");
  switches[5].fire("click");
  await flush();

  assert.equal(State.settings.voiceCapabilities.filesGit, true);
  assert.equal(State.settings.voiceLocalAllowWeb, true);
  assert.match(privacySec.textContent, /only web lookups you ask for reach public sites/);

  const inputs = capsDrawer.find("INPUT");
  const saveBtns = capsDrawer.find("BUTTON").filter((b) => b.textContent === "Save");
  assert.equal(inputs.length, 3);
  assert.equal(saveBtns.length, 3);

  inputs[0].value = "C:\\Code\\a; C:\\Code\\b";
  saveBtns[0].fire("click");
  inputs[1].value = "github.com, docs.rs";
  saveBtns[1].fire("click");
  await flush();

  assert.deepEqual(saved.at(-1).voiceWorkspaceRoots, ["C:\\Code\\a", "C:\\Code\\b"]);
  assert.deepEqual(saved.at(-1).voiceBrowserAllowedDomains, ["github.com", "docs.rs"]);
});

test("Full PC Access panel controls explicit consent, duration, categories, confirmation gates, and immediate revocation", async (t) => {
  resetSettings({
    voiceProvider: "local",
    ollamaUrl: "http://127.0.0.1:11434",
    chatModels: { ollama: "qwen3:8b" },
  });
  const saved = [];
  let revokedCalls = 0;
  t.mock.method(Bridge, "secretPresent", async () => false);
  t.mock.method(Bridge, "saveSettings", async (s) => { saved.push(s); });
  t.mock.method(FlowBridge, "voiceStatus", async () => null);
  t.mock.method(FlowBridge, "voiceCapabilitiesDiagnostics", async () => null);
  t.mock.method(FlowBridge, "voiceRevokeFullPcAccess", async () => {
    revokedCalls += 1;
    return { revoked: true, enabled: false };
  });

  const page = root("DIV");
  page.isConnected = true;
  const { ctx } = makeHubContext({ prefs: { voice: true }, hasClaudeKey: false });
  await voicePage(page, ctx);
  await flush();

  const fpcDrawer = page.querySelector(".voice-full-pc-drawer");
  assert.ok(fpcDrawer);
  assert.match(fpcDrawer.textContent, /Disabled \(Workspace only\)/);

  // Master toggle ON
  const fpcSwitches = fpcDrawer.find(".switch");
  assert.ok(fpcSwitches.length >= 11);
  fpcSwitches[0].fire("click");
  await flush();
  assert.equal(State.settings.fullPcAccess.enabled, true);
  assert.match(fpcDrawer.textContent, /Active · This session/);

  // Switch duration to 15 min
  const btn15m = fpcDrawer.find("BUTTON").find((b) => b.textContent.trim() === "15 min");
  assert.ok(btn15m);
  btn15m.fire("click");
  await flush();
  assert.equal(State.settings.fullPcAccess.durationMode, "timed_15m");
  assert.ok(typeof State.settings.fullPcAccess.expiresAtMs === "number" && State.settings.fullPcAccess.expiresAtMs > Date.now());

  // Save custom folder list
  const customInput = fpcDrawer.find("INPUT")[0];
  customInput.value = "D:\\Projects; E:\\Docs";
  const saveCustomBtn = fpcDrawer.find("BUTTON").find((b) => b.textContent.trim() === "Save");
  saveCustomBtn.fire("click");
  await flush();
  assert.deepEqual(State.settings.fullPcAccess.customRoots, ["D:\\Projects", "E:\\Docs"]);

  // Immediate revocation disables access via backend + updates UI state
  const revokeBtn = fpcDrawer.find("BUTTON").find((b) => b.textContent.trim() === "Revoke access immediately");
  assert.ok(revokeBtn);
  revokeBtn.fire("click");
  await flush();
  assert.equal(revokedCalls, 1);
  assert.equal(State.settings.fullPcAccess.enabled, false);
  assert.match(saved.at(-1).fullPcAccess.enabled.toString(), /false/);
});
