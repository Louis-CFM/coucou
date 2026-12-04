// « OK Coucou »: say it, then ask anything. Turning it on, which AI answers
// (Local model, Claude, or Codex), spoken output, capabilities, and privacy guarantees.

import { Bridge, onEvent } from "../../core/bridge";
import {
  FlowBridge,
  type ModelsStatus,
  type VoiceCapabilityDiagnostics,
  type VoiceOutput,
  type VoiceProviderId,
  type VoiceReadiness,
  type VoiceStatus,
} from "../../core/flow";
import { DEFAULT_SETTINGS, State, type Settings } from "../../core/state";
import { t } from "../../i18n/i18n";
import { clear, h } from "../../views/dom";
import type { HubContext } from "../shell";
import { button, segmented, select, toggle } from "../ui";
import { modelsControl } from "./flowsettings";

const ELEVEN = "elevenlabs-api-key";
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

type LocalRuntimeId = "ollama" | "lmstudio" | "custom";

function statusPill(kind: "ok" | "warn" | "muted", label: string): HTMLElement {
  return h(
    "span",
    { class: `voice-status-pill is-${kind}` },
    h("i", { class: "voice-pill-dot" }),
    h("span", { text: label }),
  );
}

function capPill(kind: "ok" | "warn" | "muted", label: string): HTMLElement {
  return h("span", { class: `voice-cap-pill${kind === "muted" ? "" : ` is-${kind}`}`, text: label });
}

function runtimeName(id: string | null | undefined): string {
  switch (id) {
    case "ollama":
      return "Ollama";
    case "lmstudio":
      return "LM Studio";
    case "custom":
      return "OpenAI-compatible";
    default:
      return t("Local runtime");
  }
}

function isLoopbackUrl(raw: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(raw.trim());
}

function configuredServers(s: Settings): { id: LocalRuntimeId; name: string; url: string }[] {
  const out: { id: LocalRuntimeId; name: string; url: string }[] = [];
  if (s.ollamaUrl?.trim()) out.push({ id: "ollama", name: "Ollama", url: s.ollamaUrl.trim() });
  if (s.lmstudioUrl?.trim()) out.push({ id: "lmstudio", name: "LM Studio", url: s.lmstudioUrl.trim() });
  if (s.customUrl?.trim()) out.push({ id: "custom", name: "OpenAI-compatible", url: s.customUrl.trim() });
  return out;
}

function resolveProvider(s: Settings): VoiceProviderId {
  if (s.voiceProvider === "claude") return "claude";
  if (s.voiceProvider === "codex") return "codex";
  return "local";
}

function resolveServer(s: Settings): { id: LocalRuntimeId; name: string; url: string } | null {
  const servers = configuredServers(s);
  const pref = s.voiceLocalRuntime;
  if (pref === "ollama" || pref === "lmstudio" || pref === "custom") {
    return servers.find((x) => x.id === pref) ?? null;
  }
  if (s.chatProvider === "ollama" || s.chatProvider === "lmstudio" || s.chatProvider === "custom") {
    const chatHit = servers.find((x) => x.id === s.chatProvider);
    if (chatHit) return chatHit;
  }
  return servers[0] ?? null;
}

function effectiveLocalModel(s: Settings, runtime: LocalRuntimeId | null): string {
  const override = s.voiceLocalModel?.trim();
  if (override) return override;
  if (!runtime) return "";
  return s.chatModels?.[runtime]?.trim() ?? "";
}

function fallbackReadiness(s: Settings, hasClaudeKey: boolean): VoiceReadiness {
  const provider = resolveProvider(s);
  if (provider === "claude") {
    return {
      provider: "claude",
      state: hasClaudeKey ? "ready" : "missing_auth",
      canActivate: hasClaudeKey,
      summary: hasClaudeKey
        ? t("Claude ready.")
        : t("Coucou answers with Claude: add your Claude key in Notch → Chat."),
      detail: null,
      runtime: "anthropic",
      runtimeName: "Claude API",
      runtimeUrl: "https://api.anthropic.com",
      model: s.model?.trim() || "claude-haiku-4-5",
      loopback: false,
      isCloudBacked: true,
      latencyMs: null,
      capabilities: {
        streaming: false,
        toolCalling: "supported",
        builtInWebSearch: true,
        vision: true,
        thinkingControl: false,
      },
      models: [],
    };
  }

  if (provider === "codex") {
    const hasRoots = (s.voiceWorkspaceRoots?.length ?? 0) > 0;
    return {
      provider: "codex",
      state: "connecting",
      canActivate: false,
      summary: t("Checking Codex CLI status…"),
      detail: hasRoots
        ? null
        : t("Add a workspace folder in Capabilities & permissions for write access."),
      runtime: "codex",
      runtimeName: "Codex CLI",
      runtimeUrl: null,
      model: s.chatModels?.codex?.trim() || "default",
      loopback: null,
      isCloudBacked: true,
      latencyMs: null,
      capabilities: {
        streaming: true,
        toolCalling: "supported",
        builtInWebSearch: false,
        vision: false,
        thinkingControl: false,
      },
      models: [],
    };
  }

  const srv = resolveServer(s);
  if (!srv) {
    return {
      provider: "local",
      state: "unavailable",
      canActivate: false,
      summary: s.voiceLocalRuntime
        ? t("Connect {name} first.", { name: runtimeName(s.voiceLocalRuntime) })
        : t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server."),
      detail: null,
      runtime: s.voiceLocalRuntime || null,
      runtimeName: s.voiceLocalRuntime ? runtimeName(s.voiceLocalRuntime) : null,
      runtimeUrl: null,
      model: "",
      loopback: null,
      isCloudBacked: false,
      latencyMs: null,
      capabilities: {
        streaming: true,
        toolCalling: "unknown",
        builtInWebSearch: false,
        vision: false,
        thinkingControl: false,
      },
      models: [],
    };
  }

  const model = effectiveLocalModel(s, srv.id);
  const loopback = isLoopbackUrl(srv.url);
  const isCloudBacked = !loopback || model.toLowerCase().endsWith(":cloud");

  return {
    provider: "local",
    state: model ? "ready" : "model_missing",
    canActivate: Boolean(model),
    summary: model ? t("Local model ready.") : t("Select a local model."),
    detail: null,
    runtime: srv.id,
    runtimeName: srv.name,
    runtimeUrl: srv.url,
    model,
    loopback,
    isCloudBacked,
    latencyMs: null,
    capabilities: {
      streaming: true,
      toolCalling: "unknown",
      builtInWebSearch: false,
      vision: false,
      thinkingControl: srv.id === "ollama",
    },
    models: [],
  };
}

function elevenKey(): HTMLElement {
  const wrap = h("div", { class: "voice-key-wrap" });
  const feedback = h("div", { class: "voice-key-feedback" });

  const draw = async () => {
    const present = (await Bridge.secretPresent(ELEVEN)) ?? false;
    clear(wrap);
    if (present) {
      const removeBtn = button(t("Remove"), async () => {
        clear(feedback);
        removeBtn.disabled = true;
        try {
          await Bridge.secretClear(ELEVEN);
          await draw();
        } catch (err) {
          removeBtn.disabled = false;
          feedback.append(h("div", { class: "voice-notice err", text: t("Could not remove: {error}", { error: String(err) }) }));
        }
      }, "danger", true);
      removeBtn.className = "voice-btn danger";

      wrap.append(
        h(
          "div",
          { class: "voice-key-stored" },
          h("span", { class: "voice-key-ok", text: `✓ ${t("Key saved in the {store}.", { store: KEY_STORE })}` }),
          removeBtn,
        ),
        feedback,
      );
      return;
    }

    const input = h("input", {
      id: "voice-elevenlabs-key",
      class: "voice-input",
      type: "password",
      placeholder: t("ElevenLabs key"),
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;

    const saveBtn = h("button", { type: "button", class: "voice-btn", text: t("Save key") }) as HTMLButtonElement;

    const commit = async () => {
      const value = (input.value ?? "").trim();
      if (!value) return;
      clear(feedback);
      saveBtn.disabled = true;
      try {
        await Bridge.secretSet(ELEVEN, value);
        await draw();
      } catch (err) {
        saveBtn.disabled = false;
        input.classList.add("err");
        feedback.append(h("div", { class: "voice-notice err", text: t("Could not save: {error}", { error: String(err) }) }));
      }
    };

    input.addEventListener("input", () => {
      input.classList.remove("err");
      saveBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void commit();
      }
    });
    saveBtn.addEventListener("click", () => void commit());

    wrap.append(
      h("div", { class: "voice-key-form" }, input, saveBtn),
      feedback,
    );
  };

  void draw();
  return wrap;
}

/** Renders the full-width OK Coucou page inside the Hub shell. */
export async function voicePage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("voice-page");
  const status = await ctx.refresh();
  const prefs = status.prefs;

  let settingsSnapshot: Settings = { ...DEFAULT_SETTINGS, ...State.settings };
  let liveVoiceStatus: VoiceStatus | null = null;
  let liveDiagnostics: VoiceCapabilityDiagnostics | null = null;
  let probing = false;

  const parseListInput = (raw: string): string[] =>
    raw
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter((s, idx, arr) => s.length > 0 && arr.indexOf(s) === idx);

  const [initialVoiceStatus, initialDiagnostics] = await Promise.all([
    FlowBridge.voiceStatus(true),
    FlowBridge.voiceCapabilitiesDiagnostics(),
  ]);
  if (initialVoiceStatus) {
    liveVoiceStatus = initialVoiceStatus;
  }
  if (initialDiagnostics) {
    liveDiagnostics = initialDiagnostics;
  }

  const getSettings = (): Settings => ({ ...DEFAULT_SETTINGS, ...State.settings, ...settingsSnapshot });

  const saveVoiceSettings = async (patch: (next: Settings) => void) => {
    const next = { ...getSettings() };
    patch(next);
    settingsSnapshot = next;
    State.settings = next;
    await Bridge.saveSettings(next);
  };

  const getReadiness = (): VoiceReadiness => {
    const cur = getSettings();
    const provider = resolveProvider(cur);
    if (liveVoiceStatus && liveVoiceStatus.readiness.provider === provider) {
      if (provider !== "local") return liveVoiceStatus.readiness;
      const wantedModel = cur.voiceLocalModel?.trim() || "";
      const liveRt = liveVoiceStatus.readiness.runtime || "";
      const curRt = cur.voiceLocalRuntime || "";
      const rtMatches = !curRt || curRt === liveRt;
      const modelMatches = !wantedModel || wantedModel === liveVoiceStatus.readiness.model;
      if (rtMatches && modelMatches) return liveVoiceStatus.readiness;
    }
    return fallbackReadiness(cur, liveVoiceStatus?.hasClaudeKey ?? ctx.status.hasClaudeKey);
  };

  const heroEl = ctx.hero(
    "voice",
    "OK Coucou",
    t("Say « OK Coucou », then ask anything: add a pill, play music, the weather, an email to prepare."),
  );
  heroEl.classList.add("voice-hero");
  page.append(heroEl);

  // ── 1. Listening (Wake word + Local Parakeet recognition) ──────────────────
  const listeningPillSlot = h("div", { class: "voice-section-meta" });
  const listeningNoticeSlot = h("div", { class: "voice-notice-slot" });

  // Forward declarations for synchronized updates.
  const agentPillSlot = h("div", { class: "voice-section-meta" });
  const agentDrawerSlot = h("div", { class: "voice-agent-drawer" });
  const privacyAiCell = h("div", { class: "voice-pane voice-privacy-cell" });

  const syncListeningState = () => {
    const modelReady = ctx.status.models.parakeet.state === "ready";
    const readiness = getReadiness();
    clear(listeningPillSlot);
    clear(listeningNoticeSlot);

    if (!ctx.status.prefs.voice) {
      listeningPillSlot.append(statusPill("muted", t("Off")));
      return;
    }

    if (readiness.provider === "claude" && readiness.state === "missing_auth") {
      listeningPillSlot.append(statusPill("warn", t("Key not configured")));
      listeningNoticeSlot.append(
        h("div", {
          class: "voice-notice warn",
          text: t("Coucou answers with Claude: add your Claude key in Notch → Chat."),
        }),
      );
      return;
    }

    if (!modelReady) {
      listeningPillSlot.append(statusPill("warn", t("Download")));
      listeningNoticeSlot.append(
        h("div", {
          class: "voice-notice warn",
          text: t("Download the voice model so Coucou can hear you."),
        }),
      );
      return;
    }

    if (readiness.provider === "codex") {
      if (probing || readiness.state === "connecting") {
        listeningPillSlot.append(statusPill("muted", t("Checking Codex…")));
        return;
      }
      if (readiness.state === "missing_auth") {
        listeningPillSlot.append(statusPill("warn", t("Sign in required")));
        listeningNoticeSlot.append(
          h("div", {
            class: "voice-notice warn",
            text: readiness.summary,
          }),
        );
        return;
      }
      if (readiness.state === "unavailable") {
        listeningPillSlot.append(statusPill("warn", t("Unavailable")));
        listeningNoticeSlot.append(
          h("div", {
            class: "voice-notice warn",
            text: readiness.summary,
          }),
        );
        return;
      }
      listeningPillSlot.append(statusPill("ok", t("Ready")));
      return;
    }

    if (readiness.state === "unsupported") {
      listeningPillSlot.append(statusPill("warn", t("Unavailable")));
      listeningNoticeSlot.append(
        h("div", {
          class: "voice-notice warn",
          text: readiness.summary,
        }),
      );
      return;
    }

    if (readiness.provider === "local") {
      if (probing || readiness.state === "connecting") {
        listeningPillSlot.append(statusPill("muted", t("Connecting to local runtime")));
        return;
      }
      if (readiness.state === "loading") {
        listeningPillSlot.append(statusPill("warn", t("Local model loading")));
        return;
      }
      if (readiness.state === "unavailable") {
        listeningPillSlot.append(statusPill("warn", t("Local runtime unavailable")));
        listeningNoticeSlot.append(
          h("div", { class: "voice-notice warn", text: readiness.summary }),
        );
        return;
      }
      if (readiness.state === "model_missing") {
        listeningPillSlot.append(statusPill("warn", t("Selected model unavailable")));
        listeningNoticeSlot.append(
          h("div", { class: "voice-notice warn", text: readiness.summary }),
        );
        return;
      }
    }

    listeningPillSlot.append(statusPill("ok", t("Ready")));
  };

  const syncPrivacy = () => {
    const s = getSettings();
    const r = getReadiness();
    const tts = ctx.status.prefs.voiceOutput;
    if (r.provider === "claude") {
      privacyAiCell.textContent = t(
        "Your voice never leaves this computer: Parakeet turns it into text here. Only the words after « OK Coucou » go to Anthropic with your Claude key, and to ElevenLabs if you picked it for the answers.",
      );
      return;
    }
    if (r.provider === "codex") {
      privacyAiCell.textContent = t(
        "Your voice stays on this computer: Parakeet turns it into text here. Queries run through your signed-in Codex CLI within your granted workspace folders.",
      );
      return;
    }
    const target = r.runtimeName || runtimeName(r.runtime) || "Local";
    if (r.isCloudBacked) {
      const endpointLabel = r.runtimeUrl ? `${target} (${r.runtimeUrl})` : target;
      privacyAiCell.textContent = t(
        "Parakeet turns your voice into text on this computer. Queries go to the configured model endpoint ({target}), not to Anthropic.",
        { target: endpointLabel },
      );
      return;
    }
    if (tts === "elevenlabs") {
      privacyAiCell.textContent = t(
        "Your voice stays on this computer: Parakeet and your local model process requests here. Only spoken reply text goes to ElevenLabs.",
      );
      return;
    }
    if (s.voiceLocalAllowWeb) {
      privacyAiCell.textContent = t(
        "Your voice stays on this computer: Parakeet and your local model run locally; only web lookups you ask for reach public sites.",
      );
      return;
    }
    privacyAiCell.textContent = t(
      "Your voice never leaves this computer: Parakeet turns it into text here, and your queries run locally on {runtime}.",
      { runtime: target },
    );
  };

  const runLiveProbe = async () => {
    probing = true;
    syncListeningState();
    syncAgentSection();
    try {
      const [fresh, freshDiag] = await Promise.all([
        FlowBridge.voiceTestConnection(),
        FlowBridge.voiceCapabilitiesDiagnostics(),
      ]);
      if (fresh) liveVoiceStatus = fresh;
      if (freshDiag) liveDiagnostics = freshDiag;
    } finally {
      probing = false;
      syncListeningState();
      syncAgentSection();
      syncPrivacy();
      syncCapabilitiesDrawer();
    }
  };

  const renderAgentStatusPill = (r: VoiceReadiness) => {
    clear(agentPillSlot);
    if (probing || r.state === "connecting") {
      agentPillSlot.append(
        statusPill("muted", r.provider === "codex" ? t("Checking Codex…") : t("Connecting to local runtime")),
      );
      return;
    }
    switch (r.state) {
      case "ready":
        agentPillSlot.append(
          statusPill("ok", r.provider === "local" ? t("Local model ready") : t("Ready")),
        );
        if (r.provider === "local" && r.isCloudBacked) {
          agentPillSlot.append(capPill("warn", t("Cloud model")));
        }
        break;
      case "loading":
        agentPillSlot.append(statusPill("warn", t("Local model loading")));
        break;
      case "unavailable":
        agentPillSlot.append(
          statusPill(
            "warn",
            r.provider === "codex" ? t("Codex CLI unavailable") : t("Local runtime unavailable"),
          ),
        );
        break;
      case "model_missing":
        agentPillSlot.append(statusPill("warn", t("Selected model unavailable")));
        break;
      case "missing_auth":
        agentPillSlot.append(
          statusPill(
            "warn",
            r.provider === "codex" ? t("Sign in required") : t("Key not configured"),
          ),
        );
        break;
      case "unsupported":
        agentPillSlot.append(statusPill("muted", t("Unavailable")));
        break;
    }
  };

  const syncAgentSection = () => {
    const s = getSettings();
    const provider = resolveProvider(s);
    const r = getReadiness();
    renderAgentStatusPill(r);
    clear(agentDrawerSlot);

    if (provider === "claude") {
      const chatBtn = h("button", {
        type: "button",
        class: "voice-btn",
        text: t("Open Notch → Chat"),
        onclick: () => ctx.navigate("chat"),
      });
      agentDrawerSlot.append(
        h(
          "div",
          { class: "voice-split-grid" },
          h(
            "div",
            { class: "voice-pane voice-pane-row" },
            h(
              "div",
              { class: "voice-pane-copy" },
              h("div", { class: "voice-item-title", text: t("Claude configuration") }),
              h("div", {
                class: "voice-item-desc",
                text: r.state === "ready"
                  ? t("Using {model} with tools and web search.", { model: r.model })
                  : t("Coucou answers with Claude: add your Claude key in Notch → Chat."),
              }),
            ),
            chatBtn,
          ),
          h(
            "div",
            { class: "voice-pane" },
            h("div", { class: "voice-item-title", text: t("Capabilities") }),
            h(
              "div",
              { class: "voice-caps-row" },
              capPill("ok", t("Agent tools supported")),
              capPill("ok", t("Web search")),
              capPill("warn", t("Cloud API")),
            ),
          ),
        ),
      );
      return;
    }

    if (provider === "codex") {
      const testCodexBtn = button(
        probing ? t("Connecting…") : t("Test connection"),
        () => void runLiveProbe(),
        "",
        true,
      );
      testCodexBtn.className = "voice-btn";
      testCodexBtn.disabled = probing;

      const hasRoots = (s.voiceWorkspaceRoots?.length ?? 0) > 0;
      const modelLabel = r.model || s.chatModels?.codex?.trim() || "default";
      const codexDesc =
        r.state === "ready"
          ? t("Codex is available through your signed-in Codex CLI.")
          : r.state === "missing_auth"
            ? t("Run codex login in a terminal, then test connection.")
            : r.summary;

      agentDrawerSlot.append(
        h(
          "div",
          { class: "voice-split-grid" },
          h(
            "div",
            { class: "voice-pane voice-pane-row" },
            h(
              "div",
              { class: "voice-pane-copy" },
              h("div", { class: "voice-item-title", text: t("Codex configuration") }),
              h("div", { class: "voice-item-desc", text: `${codexDesc} (${t("Model: {model}", { model: modelLabel })})` }),
            ),
            testCodexBtn,
          ),
          h(
            "div",
            { class: "voice-pane" },
            h("div", { class: "voice-item-title", text: t("Capabilities") }),
            h(
              "div",
              { class: "voice-caps-row" },
              capPill(hasRoots ? "ok" : "muted", hasRoots ? t("Sandbox: Workspace write") : t("Sandbox: Read-only")),
              capPill("ok", t("Agent tools supported")),
              capPill("ok", t("Approval cards active")),
              capPill("warn", t("Cloud API")),
            ),
          ),
        ),
      );

      if (r.state === "missing_auth" || r.state === "unavailable") {
        agentDrawerSlot.append(
          h(
            "div",
            { class: "voice-notice-slot" },
            h("div", { class: "voice-notice warn", text: r.detail || r.summary }),
          ),
        );
      } else if (r.detail) {
        agentDrawerSlot.append(
          h(
            "div",
            { class: "voice-notice-slot" },
            h("div", { class: "voice-notice", text: r.detail }),
          ),
        );
      }
      return;
    }

    // ── Local provider panel ────────────────────────────────────────────────
    const servers = configuredServers(s);
    const currentRtPref = (s.voiceLocalRuntime ?? "") as "" | LocalRuntimeId;
    const rtChoices: [LocalRuntimeId, string][] = [
      ["ollama", "Ollama"],
      ["lmstudio", "LM Studio"],
      ["custom", "OpenAI-compatible"],
    ];
    const rtOptions: ["" | LocalRuntimeId, string][] = [
      ["", servers.length > 0 ? t("Auto ({name})", { name: servers[0].name }) : t("Auto")],
      ...rtChoices.map(([id, label]): [LocalRuntimeId, string] => {
        const configured = servers.find((sv) => sv.id === id);
        return [id, configured ? label : `${label} (${t("Not connected")})`];
      }),
    ];
    const runtimeSelect = select(rtOptions, currentRtPref, (picked) => {
      void saveVoiceSettings((next) => {
        next.voiceLocalRuntime = picked;
        next.voiceLocalModel = "";
      }).then(() => runLiveProbe());
    });
    runtimeSelect.classList.add("voice-select");
    runtimeSelect.setAttribute("aria-label", t("Local runtime"));

    const discovered = r.models ?? [];
    const currentModel = r.model || "";
    const modelOptions: [string, string][] = [];
    if (discovered.length === 0 && !currentModel) {
      modelOptions.push(["", t("No models found in this local runtime.")]);
    } else {
      modelOptions.push(["", t("Select a local model.")]);
      let foundInList = false;
      for (const m of discovered) {
        const suffix = [
          m.edition || null,
          m.parameterSize || null,
          m.isCloudBacked ? t("Cloud model") : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const text = suffix ? `${m.label} (${suffix})` : m.label;
        if (m.id === currentModel) foundInList = true;
        modelOptions.push([m.id, text]);
      }
      if (currentModel && !foundInList) {
        const label = r.state === "model_missing"
          ? `${currentModel} (${t("Unavailable")})`
          : currentModel;
        modelOptions.push([currentModel, label]);
      }
    }
    const modelSelect = select(modelOptions, currentModel, (pickedModel) => {
      void saveVoiceSettings((next) => {
        next.voiceLocalModel = pickedModel;
      }).then(() => runLiveProbe());
    });
    modelSelect.classList.add("voice-select");
    modelSelect.setAttribute("aria-label", t("Selected model"));
    if (discovered.length === 0 && !currentModel) {
      modelSelect.disabled = true;
    }

    const testBtn = button(
      probing ? t("Connecting…") : t("Test connection"),
      () => void runLiveProbe(),
      "",
      true,
    );
    testBtn.className = "voice-btn";
    testBtn.disabled = probing;

    const manageBtn = button(
      t("Manage in Notch → Chat"),
      () => ctx.navigate("chat"),
      "",
      true,
    );
    manageBtn.className = "voice-btn";

    const caps: HTMLElement[] = [];
    if (r.runtimeUrl) {
      caps.push(
        capPill(
          r.state === "unavailable" ? "warn" : "ok",
          r.state === "unavailable"
            ? t("Unavailable")
            : r.latencyMs != null
              ? `${r.runtimeName ?? runtimeName(r.runtime)} · ${r.latencyMs} ms`
              : t("Reachable"),
        ),
      );
      caps.push(
        capPill(
          r.loopback === false || r.isCloudBacked ? "warn" : "ok",
          r.isCloudBacked
            ? t("Cloud-backed model")
            : r.loopback === false
              ? t("Remote address")
              : t("Loopback local"),
        ),
      );
    }

    const toolCap = r.capabilities.toolCalling;
    if (toolCap === "supported") {
      caps.push(capPill("ok", t("Agent tools supported")));
    } else if (toolCap === "unsupported") {
      caps.push(capPill("warn", t("Chat only (tools unsupported)")));
    } else if (r.model) {
      caps.push(capPill("muted", t("Tool support unknown")));
    }

    const activeModelInfo = r.models.find((m) => m.id === r.model);
    if (activeModelInfo?.specialized) {
      caps.push(capPill("ok", activeModelInfo.edition || t("Coucou Edition")));
    }
    if (activeModelInfo?.loaded === true) {
      caps.push(capPill("ok", t("Model loaded")));
    } else if (activeModelInfo?.loaded === false) {
      caps.push(capPill("muted", t("On disk")));
    }

    const rollbackTarget = activeModelInfo?.specialized && activeModelInfo.baseModel
      ? discovered.find((m) => m.id === activeModelInfo.baseModel)?.id ?? null
      : null;
    const specializedCandidate = !activeModelInfo?.specialized
      ? discovered.find((m) => m.specialized)?.id ?? null
      : null;
    const switchTarget = rollbackTarget || specializedCandidate;
    const switchBtn = switchTarget
      ? (() => {
          const b = button(
            rollbackTarget ? t("Roll back to {model}", { model: rollbackTarget }) : t("Use Coucou Edition"),
            () => {
              void saveVoiceSettings((next) => {
                next.voiceLocalModel = switchTarget;
              }).then(() => runLiveProbe());
            },
            "",
            true,
          );
          b.className = "voice-btn";
          b.disabled = probing;
          return b;
        })()
      : null;

    const runtimeDesc = r.runtimeUrl
      ? t("Endpoint: {url}", { url: r.runtimeUrl })
      : t("No local runtime configured. Connect Ollama, LM Studio, or an OpenAI-compatible server.");

    const grid = h(
      "div",
      { class: "voice-split-grid" },
      h(
        "div",
        { class: "voice-pane voice-agent-stack" },
        h("div", { class: "voice-item-title", text: t("Local runtime") }),
        h("div", { class: "voice-item-desc", text: runtimeDesc }),
        h("div", { class: "voice-field-row" }, runtimeSelect, manageBtn),
      ),
      h(
        "div",
        { class: "voice-pane voice-agent-stack" },
        h("div", { class: "voice-item-title", text: t("Selected model") }),
        h(
          "div",
          { class: "voice-field-row" },
          ...(switchBtn ? [modelSelect, testBtn, switchBtn] : [modelSelect, testBtn]),
        ),
        h("div", { class: "voice-caps-row" }, ...caps),
      ),
    );
    agentDrawerSlot.append(grid);

    const noticeMsg =
      r.state === "unavailable"
        ? (r.detail || r.summary)
        : r.state === "model_missing"
          ? r.models.length === 0 && r.runtimeUrl
            ? t("No models found in this local runtime.")
            : r.summary
          : r.capabilities.toolCalling === "unsupported"
            ? t("Selected local model does not support tools: it can answer questions, not run actions.")
            : null;

    if (noticeMsg) {
      const cls = r.state === "unavailable" ? "voice-notice err" : "voice-notice warn";
      agentDrawerSlot.append(
        h(
          "div",
          { class: "voice-notice-slot" },
          h("div", { class: cls, text: noticeMsg }),
        ),
      );
    }
  };

  const wakeToggle = toggle(prefs.voice, (on) => {
    void ctx.setPrefs((p) => {
      p.voice = on;
    }).then(() => syncListeningState());
  });

  const modelControl = modelsControl(ctx, () => syncListeningState());

  const listeningSurface = h(
    "div",
    { class: "voice-surface" },
    h(
      "div",
      { class: "voice-split-grid" },
      h(
        "div",
        { class: "voice-pane voice-pane-row" },
        h(
          "div",
          { class: "voice-pane-copy" },
          h("div", { class: "voice-item-title", text: t("Listen for « OK Coucou »") }),
          h("div", {
            class: "voice-item-desc",
            text: t("The microphone stays open; only what follows « OK Coucou » goes further."),
          }),
        ),
        h("div", { class: "voice-pane-control" }, wakeToggle),
      ),
      h(
        "div",
        { class: "voice-pane voice-pane-row" },
        h(
          "div",
          { class: "voice-pane-copy" },
          h("div", { class: "voice-item-title", text: t("Parakeet, on your computer") }),
          h("div", { class: "voice-item-desc", text: t("Hears « OK Coucou » here, without the internet.") }),
        ),
        h("div", { class: "voice-pane-control voice-model-slot" }, modelControl),
      ),
    ),
    listeningNoticeSlot,
  );

  const listeningSection = h(
    "section",
    { class: "voice-group", "data-anchor": "voice.wake" },
    h(
      "div",
      { class: "voice-group-header" },
      h("h2", { class: "voice-group-title", text: t("Listening") }),
      listeningPillSlot,
    ),
    listeningSurface,
  );

  // ── 2. AI Agent (Local vs Claude vs Codex + Capabilities) ─────────────────
  const capsDrawer = h("details", { class: "voice-caps-drawer" }) as HTMLDetailsElement;
  const syncCapabilitiesDrawer = () => {
    const cur = getSettings();
    const caps = {
      filesGit: cur.voiceCapabilities?.filesGit ?? false,
      webFetch: cur.voiceCapabilities?.webFetch ?? false,
      browser: cur.voiceCapabilities?.browser ?? false,
      desktopUia: cur.voiceCapabilities?.desktopUia ?? false,
      officeCom: cur.voiceCapabilities?.officeCom ?? false,
    };
    const diag = liveDiagnostics;
    clear(capsDrawer);

    const summaryPills: HTMLElement[] = [capPill("ok", t("Core tools always on"))];
    if (caps.filesGit) summaryPills.push(capPill("ok", t("Workspace files & Git")));
    if (caps.webFetch) summaryPills.push(capPill("ok", t("Public web fetch")));
    if (caps.browser) summaryPills.push(capPill("ok", t("Browser automation")));
    if (caps.desktopUia) summaryPills.push(capPill("ok", t("Windows UI automation")));
    if (caps.officeCom) summaryPills.push(capPill("ok", t("Word & Excel automation")));

    const summary = h(
      "summary",
      { class: "voice-caps-summary" },
      h("span", { class: "voice-item-title", text: t("Capabilities & permissions") }),
      h("div", { class: "voice-caps-row" }, ...summaryPills),
    );

    const capRow = (
      title: string,
      desc: string,
      checked: boolean,
      onChange: (on: boolean) => void,
    ) =>
      h(
        "div",
        { class: "voice-cap-item" },
        h(
          "div",
          { class: "voice-pane-copy" },
          h("div", { class: "voice-item-title", text: title }),
          h("div", { class: "voice-item-desc", text: desc }),
        ),
        toggle(checked, onChange),
      );

    const saveCap = (key: keyof typeof caps, on: boolean) => {
      void saveVoiceSettings((next) => {
        next.voiceCapabilities = {
          filesGit: next.voiceCapabilities?.filesGit ?? false,
          webFetch: next.voiceCapabilities?.webFetch ?? false,
          browser: next.voiceCapabilities?.browser ?? false,
          desktopUia: next.voiceCapabilities?.desktopUia ?? false,
          officeCom: next.voiceCapabilities?.officeCom ?? false,
          [key]: on,
        };
      }).then(() => {
        syncCapabilitiesDrawer();
        syncAgentSection();
      });
    };

    const capsList = h(
      "div",
      { class: "voice-caps-list" },
      capRow(
        t("Workspace files & Git"),
        t("Read, edit, and run scoped git commands inside your granted workspace folders."),
        caps.filesGit,
        (on) => saveCap("filesGit", on),
      ),
      capRow(
        t("Public web fetch"),
        t("Fetch public HTTPS pages safely with SSRF IP pinning."),
        caps.webFetch,
        (on) => saveCap("webFetch", on),
      ),
      capRow(
        t("Browser automation"),
        t("Control headless or attached Chrome via the browser-use sidecar."),
        caps.browser,
        (on) => saveCap("browser", on),
      ),
      capRow(
        t("Windows UI automation"),
        t("Inspect and click non-sensitive Windows controls via UIA."),
        caps.desktopUia,
        (on) => saveCap("desktopUia", on),
      ),
      capRow(
        t("Word & Excel automation"),
        t("Read and edit Office documents inside workspace folders with read-back verification."),
        caps.officeCom,
        (on) => saveCap("officeCom", on),
      ),
      capRow(
        t("Allow Local AI web access"),
        t("Keep off to keep local AI sessions completely offline."),
        cur.voiceLocalAllowWeb ?? false,
        (on) => {
          void saveVoiceSettings((next) => {
            next.voiceLocalAllowWeb = on;
          }).then(() => {
            syncPrivacy();
            syncCapabilitiesDrawer();
          });
        },
      ),
    );

    const rootsInput = h("input", {
      class: "voice-input",
      type: "text",
      value: (cur.voiceWorkspaceRoots ?? []).join("; "),
      placeholder: "C:\\Projects\\my-app; D:\\Notes",
      "aria-label": t("Workspace folders"),
    }) as HTMLInputElement;
    const saveRootsBtn = button(
      t("Save"),
      () => {
        void saveVoiceSettings((next) => {
          next.voiceWorkspaceRoots = parseListInput(rootsInput.value ?? "");
        }).then(() => {
          syncAgentSection();
          syncCapabilitiesDrawer();
        });
      },
      "",
      true,
    );
    saveRootsBtn.className = "voice-btn";

    const domainsInput = h("input", {
      class: "voice-input",
      type: "text",
      value: (cur.voiceBrowserAllowedDomains ?? []).join(", "),
      placeholder: "docs.python.org, github.com",
      "aria-label": t("Allowed browser domains"),
    }) as HTMLInputElement;
    const saveDomainsBtn = button(
      t("Save"),
      () => {
        void saveVoiceSettings((next) => {
          next.voiceBrowserAllowedDomains = parseListInput(domainsInput.value ?? "");
        }).then(() => syncCapabilitiesDrawer());
      },
      "",
      true,
    );
    saveDomainsBtn.className = "voice-btn";

    const pythonInput = h("input", {
      class: "voice-input",
      type: "text",
      value: cur.voiceSidecarPython ?? "",
      placeholder: diag?.pythonPath || "python",
      "aria-label": t("Python path (optional)"),
    }) as HTMLInputElement;
    const savePythonBtn = button(
      t("Save"),
      () => {
        void saveVoiceSettings((next) => {
          next.voiceSidecarPython = (pythonInput.value ?? "").trim();
        }).then(() => runLiveProbe());
      },
      "",
      true,
    );
    savePythonBtn.className = "voice-btn";

    const healthPills: HTMLElement[] = [];
    if (diag) {
      if (diag.nativeDesktopReady) {
        healthPills.push(capPill("ok", t("Windows UIA native ready")));
      }
      const browserReady = diag.browserSidecarDepsReady ?? Boolean(diag.browserSidecarScript);
      healthPills.push(
        capPill(diag.nodeFound ? "ok" : "warn", diag.nodeFound ? t("Node.js ready") : t("Node.js missing")),
        capPill(diag.pythonFound ? "ok" : "muted", diag.pythonFound ? t("Python ready") : t("Python missing")),
        capPill(diag.codexCliFound ? "ok" : "muted", diag.codexCliFound ? t("Codex CLI ready") : t("Codex CLI missing")),
        capPill(
          browserReady ? "ok" : "warn",
          browserReady
            ? (diag.browserEngine ? `${t("Browser sidecar ready")} (${diag.browserEngine})` : t("Browser sidecar ready"))
            : t("Browser sidecar missing"),
        ),
        capPill(diag.desktopSidecarScript ? "ok" : "warn", diag.desktopSidecarScript ? t("Desktop sidecar ready") : t("Desktop sidecar missing")),
      );
    }

    const scopeGrid = h(
      "div",
      { class: "voice-scope-grid" },
      h(
        "div",
        { class: "voice-scope-card" },
        h("div", { class: "voice-item-title", text: t("Workspace folders") }),
        h("div", {
          class: "voice-item-desc",
          text: t("Folders Coucou and Codex may read or edit (comma or semicolon separated)."),
        }),
        h("div", { class: "voice-field-row" }, rootsInput, saveRootsBtn),
      ),
      h(
        "div",
        { class: "voice-scope-card" },
        h("div", { class: "voice-item-title", text: t("Allowed browser domains") }),
        h("div", {
          class: "voice-item-desc",
          text: t("Optional domain allowlist (leave empty to allow any public website)."),
        }),
        h("div", { class: "voice-field-row" }, domainsInput, saveDomainsBtn),
      ),
    );

    const sidecarRow = h(
      "div",
      { class: "voice-scope-card" },
      h("div", { class: "voice-item-title", text: t("Sidecar runtime & health") }),
      ...(healthPills.length > 0 ? [h("div", { class: "voice-caps-row" }, ...healthPills)] : []),
      h("div", { class: "voice-field-row" }, pythonInput, savePythonBtn),
    );

    capsDrawer.append(summary, h("div", { class: "voice-caps-body" }, capsList, scopeGrid, sidecarRow));
  };

  const fullPcDrawer = h("details", { class: "voice-caps-drawer voice-full-pc-drawer" }) as HTMLDetailsElement;
  type FullPcConfig = NonNullable<Settings["fullPcAccess"]>;
  const defaultFullPc = (): FullPcConfig => ({
    enabled: false,
    durationMode: "session",
    expiresAtMs: null,
    categories: {
      drives: true,
      userFolders: true,
      projects: true,
      customDirs: true,
      removableMedia: true,
      apps: true,
      documents: true,
    },
    customRoots: [],
    confirmExternalWrites: true,
    confirmDestructive: true,
    allowCodeOutsideWorkspace: false,
  });
  const normalizeFullPc = (cur: Settings): FullPcConfig => {
    const def = defaultFullPc();
    const raw = cur.fullPcAccess;
    return {
      ...def,
      ...raw,
      categories: { ...def.categories, ...(raw?.categories ?? {}) },
      customRoots: Array.isArray(raw?.customRoots) ? raw!.customRoots : [],
    };
  };
  let fullPcAuditEntries: Array<{ timestampMs: number; action: string; target: string; allowed: boolean; category: string; detail: string }> = [];

  const syncFullPcDrawer = () => {
    const cfg = normalizeFullPc(getSettings());
    const now = Date.now();
    const expired = cfg.enabled && cfg.expiresAtMs !== null && cfg.expiresAtMs <= now;
    const effectiveEnabled = cfg.enabled && !expired;
    const durationLabels: Record<FullPcConfig["durationMode"], string> = {
      session: t("This session"),
      timed_15m: t("15 min"),
      timed_1h: t("1 hour"),
      permanent: t("Permanent"),
    };
    const enabledCatCount = Object.values(cfg.categories).filter(Boolean).length;
    clear(fullPcDrawer);

    const fpcRow = (title: string, desc: string, checked: boolean, onChange: (on: boolean) => void) =>
      h(
        "div",
        { class: "voice-cap-item" },
        h(
          "div",
          { class: "voice-pane-copy" },
          h("div", { class: "voice-item-title", text: title }),
          h("div", { class: "voice-item-desc", text: desc }),
        ),
        toggle(checked, onChange),
      );

    const saveFullPc = (mutate: (draft: FullPcConfig) => void) => {
      void saveVoiceSettings((next) => {
        const draft = normalizeFullPc(next);
        mutate(draft);
        next.fullPcAccess = draft;
      }).then(() => {
        syncFullPcDrawer();
        syncCapabilitiesDrawer();
        syncAgentSection();
        syncPrivacy();
      });
    };

    const expiryForDuration = (mode: FullPcConfig["durationMode"]): number | null => {
      if (mode === "timed_15m") return Date.now() + 15 * 60_000;
      if (mode === "timed_1h") return Date.now() + 60 * 60_000;
      return null;
    };

    const summary = h(
      "summary",
      { class: "voice-caps-summary" },
      h("span", { class: "voice-item-title", text: t("Full PC Access") }),
      h(
        "div",
        { class: "voice-caps-row" },
        capPill(
          effectiveEnabled ? "warn" : "muted",
          effectiveEnabled
            ? `${t("Active")} · ${durationLabels[cfg.durationMode]}`
            : expired
              ? t("Expired (Safe mode)")
              : t("Disabled (Workspace only)"),
        ),
        capPill("muted", `${enabledCatCount}/7 ${t("categories")}`),
      ),
    );

    const masterList = h(
      "div",
      { class: "voice-caps-list" },
      fpcRow(
        t("Enable Full PC Access"),
        t("Explicit opt-in granting OS-permitted access to drives, File Explorer folders, documents, and external projects. System folders, credentials, and UAC boundaries stay strictly blocked."),
        effectiveEnabled,
        (on) =>
          saveFullPc((d) => {
            d.enabled = on;
            d.expiresAtMs = on ? expiryForDuration(d.durationMode) : null;
          }),
      ),
    );

    const durationControl = segmented<FullPcConfig["durationMode"]>(
      [
        ["session", t("This session")],
        ["timed_15m", t("15 min")],
        ["timed_1h", t("1 hour")],
        ["permanent", t("Permanent")],
      ],
      cfg.durationMode,
      (mode) =>
        saveFullPc((d) => {
          d.durationMode = mode;
          d.expiresAtMs = d.enabled ? expiryForDuration(mode) : null;
        }),
    );

    const durationCard = h(
      "div",
      { class: "voice-primary-row" },
      h(
        "div",
        { class: "voice-pane-copy" },
        h("div", { class: "voice-item-title", text: t("Access authorization lifetime") }),
        h("div", {
          class: "voice-item-desc",
          text:
            effectiveEnabled && cfg.expiresAtMs
              ? `${t("Auto-revokes at")} ${new Date(cfg.expiresAtMs).toLocaleTimeString()}`
              : t("Session grants reset automatically when Coucou restarts."),
        }),
      ),
      h("div", { class: "voice-pane-control" }, durationControl),
    );

    const catRowItem = (key: keyof FullPcConfig["categories"], title: string, desc: string) =>
      fpcRow(title, desc, cfg.categories[key], (on) =>
        saveFullPc((d) => {
          d.categories[key] = on;
        }),
      );

    const categoryList = h(
      "div",
      { class: "voice-caps-list" },
      catRowItem("drives", t("Mounted drives & volumes"), t("Inspect drive free space and search authorized directories across C:, D:, and mounted drives.")),
      catRowItem("userFolders", t("User folders"), t("Desktop, Downloads, Pictures, Videos, Music, and Windows Quick Access pinned folders.")),
      catRowItem("documents", t("Documents & rich files"), t("Read and create Markdown, text, PDF, Word (.docx), Excel (.xlsx), and PowerPoint (.pptx) files.")),
      catRowItem("projects", t("External project folders"), t("Locate and inspect repositories outside your pinned workspace roots.")),
      catRowItem("customDirs", t("Custom folders list"), t("Allow access to extra explicit folders listed below.")),
      catRowItem("removableMedia", t("Removable media"), t("Inspect connected USB drives and SD storage where permitted by Windows.")),
      catRowItem("apps", t("Installed applications"), t("Launch and interact with user-authorized desktop applications.")),
    );

    const safetyList = h(
      "div",
      { class: "voice-caps-list" },
      fpcRow(
        t("Confirm external writes"),
        t("Ask before creating or modifying files outside your primary workspace folders."),
        cfg.confirmExternalWrites,
        (on) =>
          saveFullPc((d) => {
            d.confirmExternalWrites = on;
          }),
      ),
      fpcRow(
        t("Confirm destructive actions"),
        t("Require explicit confirmation before deleting files, overwriting external files, or running state-changing shell commands."),
        cfg.confirmDestructive,
        (on) =>
          saveFullPc((d) => {
            d.confirmDestructive = on;
          }),
      ),
      fpcRow(
        t("Allow coding & tests outside workspace"),
        t("Run inspect/build/test commands on external repositories when Full PC Access is active."),
        cfg.allowCodeOutsideWorkspace,
        (on) =>
          saveFullPc((d) => {
            d.allowCodeOutsideWorkspace = on;
          }),
      ),
    );

    const customRootsInput = h("input", {
      class: "voice-input",
      type: "text",
      value: cfg.customRoots.join("; "),
      placeholder: "D:\\Projects; E:\\Archive",
      "aria-label": t("Custom accessible folders"),
    }) as HTMLInputElement;
    const saveCustomRootsBtn = button(
      t("Save"),
      () =>
        saveFullPc((d) => {
          d.customRoots = parseListInput(customRootsInput.value ?? "");
        }),
      "",
      true,
    );
    saveCustomRootsBtn.className = "voice-btn";

    const revokeBtn = button(
      t("Revoke access immediately"),
      () => {
        void Promise.resolve(FlowBridge.voiceRevokeFullPcAccess?.()).then(() =>
          saveFullPc((d) => {
            d.enabled = false;
            d.expiresAtMs = null;
          }),
        );
      },
      "",
      !effectiveEnabled,
    );
    revokeBtn.className = "voice-btn danger";

    const auditWrap = h("div", { class: "voice-audit-list" });
    const renderAuditRows = () => {
      clear(auditWrap);
      if (fullPcAuditEntries.length === 0) {
        auditWrap.append(h("div", { class: "voice-audit-row", text: t("No Full PC Access actions logged in this session yet.") }));
        return;
      }
      for (const entry of fullPcAuditEntries.slice(-8).reverse()) {
        auditWrap.append(
          h(
            "div",
            { class: `voice-audit-row${entry.allowed ? "" : " is-denied"}` },
            h("span", { text: `${entry.allowed ? "ALLOW" : "BLOCK"} · ${entry.action} · ${entry.target}` }),
            h("span", { text: entry.detail }),
          ),
        );
      }
    };
    renderAuditRows();

    const refreshAuditBtn = button(
      t("Refresh log"),
      () => {
        void Promise.resolve(FlowBridge.voiceFullPcAudit?.()).then((entries) => {
          if (Array.isArray(entries)) {
            fullPcAuditEntries = entries;
            renderAuditRows();
          }
        });
      },
      "",
      false,
    );
    refreshAuditBtn.className = "voice-btn";

    const customCard = h(
      "div",
      { class: "voice-scope-card" },
      h("div", { class: "voice-item-title", text: t("Custom accessible folders & controls") }),
      h("div", { class: "voice-field-row" }, customRootsInput, saveCustomRootsBtn),
      h("div", { class: "voice-caps-row" }, revokeBtn, refreshAuditBtn),
      auditWrap,
    );

    fullPcDrawer.append(
      summary,
      h("div", { class: "voice-caps-body" }, masterList, durationCard, categoryList, safetyList, customCard),
    );
  };

  const activeProv = resolveProvider(getSettings());
  const providerSegmented = segmented<VoiceProviderId>(
    [
      ["local", t("Local")],
      ["claude", "Claude"],
      ["codex", "Codex"],
    ],
    activeProv,
    (prov) => {
      void saveVoiceSettings((next) => {
        next.voiceProvider = prov;
      }).then(() => {
        syncListeningState();
        syncAgentSection();
        syncPrivacy();
        syncCapabilitiesDrawer();
        if (prov === "local" || prov === "codex") void runLiveProbe();
      });
    },
  );

  const currentMode = getSettings().voiceExecutionMode ?? "action";
  const modeSegmented = segmented<"ask" | "action" | "autonomous">(
    [
      ["ask", t("Ask")],
      ["action", t("Action")],
      ["autonomous", t("Autonomous")],
    ],
    currentMode,
    (mode) => {
      void saveVoiceSettings((next) => {
        next.voiceExecutionMode = mode;
      }).then(() => {
        syncPrivacy();
        syncCapabilitiesDrawer();
      });
    },
  );

  const emergencyStopBtn = button(
    t("Emergency stop"),
    () => {
      void FlowBridge.voiceEmergencyStop();
    },
    "",
    false,
  );
  emergencyStopBtn.className = "voice-btn";

  const agentSurface = h(
    "div",
    { class: "voice-surface" },
    h(
      "div",
      { class: "voice-primary-row" },
      h("div", { class: "voice-item-title", text: t("Coucou answers with") }),
      h("div", { class: "voice-pane-control" }, providerSegmented),
    ),
    h(
      "div",
      { class: "voice-primary-row" },
      h("div", { class: "voice-item-title", text: t("Autonomy mode") }),
      h("div", { class: "voice-pane-control" }, modeSegmented),
    ),
    agentDrawerSlot,
    capsDrawer,
    fullPcDrawer,
  );

  const agentSection = h(
    "section",
    { class: "voice-group", "data-anchor": "voice.agent" },
    h(
      "div",
      { class: "voice-group-header" },
      h("h2", { class: "voice-group-title", text: t("AI agent") }),
      h("div", { class: "voice-pane-control" }, agentPillSlot, emergencyStopBtn),
    ),
    agentSurface,
  );

  // ── 3. Answers (Spoken voice output + ElevenLabs options) ──────────────────
  const outputs: [VoiceOutput, string][] = [
    ["system", t("System voice")],
    ["elevenlabs", "ElevenLabs"],
    ["off", t("Text only")],
  ];
  const outputLabel = (v: VoiceOutput) => outputs.find(([id]) => id === v)?.[1] ?? t("System voice");

  const answersBadge = h("span", { class: "voice-header-meta", text: outputLabel(prefs.voiceOutput) });
  const elevenDrawer = h("div", { class: "voice-eleven-drawer" });

  const renderElevenDrawer = () => {
    const isEleven = ctx.status.prefs.voiceOutput === "elevenlabs";
    elevenDrawer.hidden = !isEleven;
    clear(elevenDrawer);
    if (!isEleven) return;

    const genderControl = segmented(
      [["female", t("Female")], ["male", t("Male")]],
      ctx.status.prefs.voiceGender,
      (g) => {
        void ctx.setPrefs((p) => {
          p.voiceGender = g;
        });
      },
    );

    elevenDrawer.append(
      h(
        "div",
        { class: "voice-eleven-grid" },
        h(
          "div",
          { class: "voice-pane voice-pane-row voice-gender-pane" },
          h("div", { class: "voice-item-title", text: t("Voice") }),
          h("div", { class: "voice-pane-control" }, genderControl),
        ),
        h(
          "div",
          { class: "voice-pane voice-key-pane" },
          h("label", { for: "voice-elevenlabs-key", class: "voice-item-title", text: t("ElevenLabs key") }),
          elevenKey(),
        ),
      ),
    );
  };

  const outputControl = segmented(outputs, prefs.voiceOutput, (v) => {
    void ctx.setPrefs((p) => {
      p.voiceOutput = v;
    }).then(() => {
      answersBadge.textContent = outputLabel(v);
      renderElevenDrawer();
      syncPrivacy();
    });
  });

  const answersSurface = h(
    "div",
    { class: "voice-surface" },
    h(
      "div",
      { class: "voice-primary-row" },
      h("div", { class: "voice-item-title", text: t("Coucou answers out loud") }),
      h("div", { class: "voice-pane-control" }, outputControl),
    ),
    elevenDrawer,
  );

  const answersSection = h(
    "section",
    { class: "voice-group", "data-anchor": "voice.tts" },
    h(
      "div",
      { class: "voice-group-header" },
      h("h2", { class: "voice-group-title", text: t("Answers") }),
      answersBadge,
    ),
    answersSurface,
  );

  // ── 4. Privacy & Guarantees ────────────────────────────────────────────────
  const privacySection = h(
    "section",
    { class: "voice-group" },
    h(
      "div",
      { class: "voice-group-header" },
      h("h2", { class: "voice-group-title", text: t("Privacy") }),
    ),
    h(
      "div",
      { class: "voice-surface" },
      h(
        "div",
        { class: "voice-split-grid voice-privacy-grid" },
        privacyAiCell,
        h("div", {
          class: "voice-pane voice-privacy-cell",
          text: t("An email is never sent by Coucou: your mail app opens with it written, and you send it."),
        }),
      ),
    ),
  );

  syncListeningState();
  syncAgentSection();
  syncCapabilitiesDrawer();
  syncFullPcDrawer();
  renderElevenDrawer();
  syncPrivacy();

  page.append(
    h("div", { class: "voice-root" }, listeningSection, agentSection, answersSection, privacySection),
  );

  void onEvent<ModelsStatus>("speech-models", (models) => {
    if (!page.isConnected) return;
    ctx.status.models = models;
    syncListeningState();
  });

  void onEvent<VoiceStatus>("voice-status", (fresh) => {
    if (!page.isConnected) return;
    liveVoiceStatus = fresh;
    syncListeningState();
    syncAgentSection();
    syncPrivacy();
  });

  void onEvent<Settings>("settings-changed", (fresh) => {
    if (!page.isConnected) return;
    settingsSnapshot = { ...DEFAULT_SETTINGS, ...fresh };
    syncListeningState();
    syncAgentSection();
    syncCapabilitiesDrawer();
    syncFullPcDrawer();
    syncPrivacy();
  });
}
