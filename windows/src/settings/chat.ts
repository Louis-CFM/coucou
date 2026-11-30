// Settings → Chat: Built-in Claude configuration, CLI subscriptions, alternate
// cloud AI providers (Google AI, OpenAI, OpenRouter), and local model servers
// (Ollama, LM Studio, OpenAI-compatible) arranged in a balanced two-column
// macOS System Settings layout.

import { Bridge, type SubscriptionStatus } from "../core/bridge";
import { CUSTOM_SERVER_KEY, providerDef, urlExposure } from "../core/providers";
import type { Settings } from "../core/state";
import { N_, t, tn } from "../i18n/i18n";
import { clear, h } from "../views/dom";
import { claudeModelControl } from "./claude-models";
import { KEY_STORE } from "./parts";

export interface ChatSettingsContext {
  settings: Settings;
  hasKey: boolean;
  claudeRelay: boolean;
  chatKeys: Record<string, boolean>;
  customKey: boolean;
  save: () => Promise<void>;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  onKeyChanged: (key: string, on: boolean) => void;
  onRegisterLocalSync?: (redraw: () => void) => void;
}

const SUBSCRIPTION_NAMES: Record<string, string> = {
  anthropic: "Claude",
  google: "Google Gemini",
  openai: "ChatGPT",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
};

const CHAT_STRINGS = {
  get providersTitle() { return t("Chat providers"); },
  get providersHint() {
    return t("Chat with Google AI, OpenAI or OpenRouter instead of Claude: add a key here, then click the model name above the chat box to switch provider and model. Keys stay in the system keychain. These providers get no web search and no tools: they can answer, never act on this computer.");
  },
  get stored() { return `••••••••  ${t("(stored)")}`; },
  get save() { return t("Save"); },
  get remove() { return t("Remove"); },
  get localTitle() { return t("Local models"); },
  get localHint() {
    return t("Chat with a model you run yourself: Ollama or LM Studio (leave the address empty for the usual one on this computer), or any server that speaks the OpenAI API, such as vLLM or llama.cpp. Once connected, pick it above the chat box.");
  },
  get connect() { return t("Connect"); },
  get connecting() { return t("Connecting…"); },
  get disconnect() { return t("Disconnect"); },
  get useInChat() { return t("Use in chat"); },
  get inUse() { return t("In use"); },
  get keyOptional() { return t("API key (optional)"); },
  get localOnly() { return t("Nothing leaves your PC: the server runs on this computer."); },
  get remote() { return t("This address is another machine: what you ask is sent to it."); },
  get remoteHttp() { return t("This address is another machine, over plain http: what you ask travels unencrypted."); },
  get keyOverHttp() {
    return t("Warning: the key would be sent unencrypted (http://) to another machine. Use https://, or a server on this computer.");
  },
  get invalid() { return t("Not a valid http:// or https:// address."); },
  noModels: (name: string) => t("No models yet. Download one in {name} first.", { name }),
  models: (n: number) => tn("{count} model", "{count} models", n),
};

interface CloudDef {
  id: "google" | "openai" | "openrouter";
  name: string;
  placeholder: string;
  where: string;
}

export const CLOUD: CloudDef[] = [
  { id: "google", name: "Google AI", placeholder: "AIza…", where: "aistudio.google.com" },
  { id: "openai", name: "OpenAI", placeholder: "sk-…", where: "platform.openai.com" },
  { id: "openrouter", name: "OpenRouter", placeholder: "sk-or-…", where: "openrouter.ai/keys" },
];

type LocalId = "ollama" | "lmstudio" | "custom";

const LOCAL: Record<LocalId, { name: string; usual: string }> = {
  ollama: { name: "Ollama", usual: "http://127.0.0.1:11434" },
  lmstudio: { name: "LM Studio", usual: "http://127.0.0.1:1234" },
  // No usual address: any server that speaks the OpenAI API.
  custom: { name: N_("OpenAI-compatible"), usual: "" },
};

function apiState(hasKey: boolean, relay: boolean): string {
  if (hasKey) return t("Key saved in the {store}.", { store: KEY_STORE });
  return relay
    ? t("No key: the chat can go through your Claude subscription above.")
    : t("No key yet — the chat needs one.");
}

function exposureNotice(url: string, withKey: boolean): HTMLElement | null {
  switch (urlExposure(url)) {
    case "local":
      return h("div", { class: "chat-exposure-note", text: CHAT_STRINGS.localOnly });
    case "remote":
      return h("div", { class: "chat-exposure-note", text: CHAT_STRINGS.remote });
    case "remote-http":
      return withKey
        ? h("div", { class: "chat-notice warn", text: CHAT_STRINGS.keyOverHttp })
        : h("div", { class: "chat-exposure-note", text: CHAT_STRINGS.remoteHttp });
    case "invalid":
      return url.trim() ? h("div", { class: "chat-notice err", text: CHAT_STRINGS.invalid }) : null;
  }
}

function buildClaudeSection(ctx: ChatSettingsContext): { element: HTMLElement; refresh: () => Promise<void> } {
  const { settings, hasKey, claudeRelay } = ctx;
  const readyDot = h("i", { class: "chat-pill-dot" });
  const readyText = h("span", {});
  const readyPill = h("span", { class: "chat-status-pill" }, readyDot, readyText);
  const stateLine = h("div", { class: "chat-surface-intro" });

  const field = h("input", {
    id: "chat-claude-key",
    class: "chat-input",
    type: "password",
    autocomplete: "off",
    spellcheck: "false",
  }) as HTMLInputElement;

  const saveBtn = h("button", { type: "button", class: "chat-btn", text: t("Save key") }) as HTMLButtonElement;
  const clearBtn = h("button", { type: "button", class: "chat-btn danger", text: t("Remove") }) as HTMLButtonElement;
  const feedback = h("div", { class: "chat-feedback" });

  const syncVisuals = (present: boolean, ready: boolean) => {
    readyPill.classList.toggle("is-ok", ready);
    readyPill.classList.toggle("is-warn", !ready);
    readyText.textContent = ready ? t("Ready") : t("Key not configured");
    stateLine.textContent = apiState(present, ready && !present);
    field.placeholder = present ? CHAT_STRINGS.stored : "sk-ant-...";
    clearBtn.hidden = !present;
    clearBtn.disabled = !present;
    saveBtn.classList.toggle("primary", (field.value ?? "").trim().length > 0);
  };

  const model = claudeModelControl(() => settings.model, async (value) => {
    await Bridge.saveSettings({ ...settings, model: value });
    settings.model = value;
  });

  const refresh = async () => {
    const present = (await Bridge.secretPresent("anthropic-api-key")) ?? false;
    const ready = (await Bridge.claudeReady()) ?? false;
    syncVisuals(present, ready);
    void model.reload(present);
  };

  const commitSave = async () => {
    const value = (field.value ?? "").trim();
    if (!value) return;
    clear(feedback);
    saveBtn.disabled = true;
    try {
      await Bridge.secretSet("anthropic-api-key", value);
      field.value = "";
      feedback.append(h("div", { class: "chat-notice ok", text: t("Saved. It never touches disk.") }));
      await refresh();
    } catch (err) {
      feedback.append(h("div", { class: "chat-notice err", text: t("Could not save: {error}", { error: String(err) }) }));
    } finally {
      saveBtn.disabled = false;
    }
  };

  saveBtn.addEventListener("click", () => void commitSave());
  field.addEventListener("input", () => {
    saveBtn.classList.toggle("primary", (field.value ?? "").trim().length > 0);
  });
  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commitSave();
    }
  });

  clearBtn.addEventListener("click", async () => {
    clear(feedback);
    clearBtn.disabled = true;
    try {
      await Bridge.secretClear("anthropic-api-key");
      feedback.append(h("div", { class: "chat-notice ok", text: t("Key removed.") }));
      await refresh();
    } catch (err) {
      feedback.append(h("div", { class: "chat-notice err", text: t("Could not remove: {error}", { error: String(err) }) }));
    } finally {
      clearBtn.disabled = false;
    }
  });

  syncVisuals(hasKey, hasKey || claudeRelay);
  void model.reload(hasKey);

  const surface = h(
    "div",
    { class: "chat-surface" },
    stateLine,
    h(
      "div",
      { class: "chat-claude-grid" },
      h(
        "div",
        { class: "chat-form-row" },
        h("label", { for: "chat-claude-key", class: "chat-form-label", text: t("API key") }),
        h(
          "div",
          { class: "chat-form-control" },
          field,
          saveBtn,
          clearBtn,
        ),
        feedback,
      ),
      h("div", { class: "chat-model-slot" }, model.element),
    ),
  );

  const element = h(
    "section",
    { class: "chat-section", "data-anchor": "chat.anthropic" },
    h(
      "div",
      { class: "chat-section-header" },
      h(
        "h2",
        { class: "chat-section-title" },
        h("i", { class: "chat-brand-dot", style: `background:${providerDef("anthropic").accent}` }),
        h("span", { text: "Claude" }),
      ),
      readyPill,
    ),
    surface,
  );

  return { element, refresh };
}

function buildSubscriptionsSection(
  toggle: ChatSettingsContext["toggle"],
  onClaudeToggle: () => void,
): HTMLElement {
  const list = h("div", { class: "chat-sub-list" });

  const draw = (rows: SubscriptionStatus[]) => {
    clear(list);
    for (const row of rows) {
      const p = providerDef(row.provider);
      const sw = toggle(row.on, (on) => {
        void Bridge.subscriptionSet(row.provider, on).then((next) => {
          if (next) draw(next);
          if (row.provider === "anthropic") onClaudeToggle();
        });
      });

      const metaLines: HTMLElement[] = [];
      if (row.installed) {
        metaLines.push(
          h("div", {
            class: "chat-sub-note",
            text: t("Not signed in yet? Run this once in a terminal: {command}", { command: row.signIn }),
          }),
        );
      }
      if (!row.subscriptionOnly && !row.on) {
        metaLines.push(h("div", { class: "chat-sub-note muted", text: t("Off: the chat uses your API key below.") }));
      }

      const statusChip = row.installed
        ? h("span", { class: "chat-status-pill is-ok", text: t("{tool} found ✓", { tool: row.tool }) })
        : h(
            "span",
            { class: "chat-sub-missing" },
            h("span", { class: "chat-sub-missing-label", text: t("{tool} not found.", { tool: row.tool }) }),
            h("button", {
              type: "button",
              class: "chat-btn subtle compact",
              text: t("Install it"),
              onclick: () => void Bridge.openUrl(row.installUrl),
            }),
          );

      list.append(
        h(
          "div",
          { class: "chat-sub-row" },
          h(
            "div",
            { class: "chat-sub-main" },
            h(
              "div",
              { class: "chat-sub-head" },
              h(
                "div",
                { class: "chat-sub-identity" },
                h("i", { class: "chat-brand-dot", style: `background:${p.accent}` }),
                h("span", { class: "chat-row-title", text: SUBSCRIPTION_NAMES[row.provider] ?? p.name }),
              ),
              statusChip,
            ),
            ...metaLines,
          ),
          h("div", { class: "chat-row-control" }, sw),
        ),
      );
    }
  };

  void Bridge.subscriptionStatus().then((rows) => draw(rows ?? []));

  const surface = h(
    "div",
    { class: "chat-surface" },
    h("div", {
      class: "chat-surface-intro",
      text: t("Chat on the plan you already pay for. Coucou asks your AI's official terminal tool, signed in with your own account: it never sees your password or your key."),
    }),
    list,
  );

  return h(
    "section",
    { class: "chat-section", "data-anchor": "chat.subscriptions" },
    h(
      "div",
      { class: "chat-section-header" },
      h("h2", { class: "chat-section-title", text: t("Your AI subscriptions") }),
    ),
    surface,
  );
}

function buildCloudProvidersSection(
  present: Record<string, boolean>,
  keyChanged: (key: string, on: boolean) => void,
): HTMLElement {
  const list = h("div", { class: "chat-providers-list" });
  const countBadge = h("span", { class: "chat-header-meta" });

  const updateCount = () => {
    const active = CLOUD.filter((def) => present[providerDef(def.id).key!]).length;
    countBadge.textContent = active > 0 ? `${active}/${CLOUD.length}` : "";
    countBadge.hidden = active === 0;
  };

  for (const def of CLOUD) {
    const p = providerDef(def.id);
    const key = p.key!;
    const inputId = `chat-cloud-${def.id}`;
    const statePill = h("span", { class: "chat-status-pill" });
    const input = h("input", {
      id: inputId,
      class: "chat-input",
      type: "password",
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;
    const saveBtn = h("button", { type: "button", class: "chat-btn", text: CHAT_STRINGS.save }) as HTMLButtonElement;
    const removeBtn = h("button", { type: "button", class: "chat-btn danger", text: CHAT_STRINGS.remove }) as HTMLButtonElement;
    const feedback = h("div", { class: "chat-feedback" });

    const refresh = () => {
      const has = !!present[key];
      input.placeholder = has ? CHAT_STRINGS.stored : def.placeholder;
      statePill.classList.toggle("is-ok", has);
      statePill.classList.toggle("is-muted", !has);
      statePill.textContent = has ? t("Key configured") : t("Key not configured");
      removeBtn.hidden = !has;
      removeBtn.disabled = !has;
      saveBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
      updateCount();
    };

    const commitSave = async () => {
      const value = (input.value ?? "").trim();
      if (!value) return;
      clear(feedback);
      saveBtn.disabled = true;
      try {
        await Bridge.secretSet(key, value);
        present[key] = true;
        input.value = "";
        keyChanged(key, true);
        refresh();
      } catch (err) {
        feedback.append(h("div", { class: "chat-notice err", text: t("Could not save: {error}", { error: String(err) }) }));
      } finally {
        saveBtn.disabled = false;
      }
    };

    input.addEventListener("input", () => {
      saveBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void commitSave();
      }
    });
    saveBtn.addEventListener("click", () => void commitSave());

    removeBtn.addEventListener("click", async () => {
      clear(feedback);
      removeBtn.disabled = true;
      try {
        await Bridge.secretClear(key);
        present[key] = false;
        keyChanged(key, false);
        refresh();
      } catch (err) {
        feedback.append(h("div", { class: "chat-notice err", text: t("Could not remove: {error}", { error: String(err) }) }));
      } finally {
        removeBtn.disabled = false;
      }
    });

    refresh();

    list.append(
      h(
        "div",
        { class: "chat-provider-block" },
        h(
          "div",
          { class: "chat-provider-head" },
          h(
            "div",
            { class: "chat-provider-meta" },
            h(
              "div",
              { class: "chat-provider-identity" },
              h("i", { class: "chat-brand-dot", style: `background:${p.accent}` }),
              h("label", { for: inputId, class: "chat-row-title", text: def.name }),
            ),
            h("span", { class: "chat-key-source", text: t("Key from {site}", { site: def.where }) }),
          ),
          statePill,
        ),
        h(
          "div",
          { class: "chat-form-control chat-provider-control" },
          input,
          saveBtn,
          removeBtn,
        ),
        feedback,
      ),
    );
  }

  updateCount();

  const surface = h(
    "div",
    { class: "chat-surface" },
    h("div", { class: "chat-surface-intro", text: CHAT_STRINGS.providersHint }),
    list,
  );

  return h(
    "section",
    { class: "chat-section", "data-anchor": "chat.others" },
    h(
      "div",
      { class: "chat-section-header" },
      h("h2", { class: "chat-section-title", text: CHAT_STRINGS.providersTitle }),
      countBadge,
    ),
    surface,
  );
}

function buildLocalSection(
  settings: Settings,
  initialCustomKey: boolean,
  save: () => Promise<void>,
): { element: HTMLElement; redraw: () => void } {
  let customKey = initialCustomKey;
  const list = h("div", { class: "chat-local-list" });

  function serverBlock(id: LocalId): HTMLElement {
    const def = LOCAL[id];
    const p = providerDef(id);
    const field = p.urlField!;
    const connected = settings[field] !== "";
    const status = h("div", { class: "chat-feedback" });
    const exposure = h("div", { class: "chat-local-exposure" });

    if (connected) {
      const inUse = settings.chatProvider === id;
      const useBtn = h("button", {
        type: "button",
        class: inUse ? "chat-btn subtle" : "chat-btn primary",
        text: inUse ? CHAT_STRINGS.inUse : CHAT_STRINGS.useInChat,
      }) as HTMLButtonElement;
      useBtn.disabled = inUse;
      useBtn.addEventListener("click", () => {
        settings.chatProvider = id;
        void save().then(redraw);
      });

      const disconnectBtn = h("button", {
        type: "button",
        class: "chat-btn danger",
        text: CHAT_STRINGS.disconnect,
      }) as HTMLButtonElement;
      disconnectBtn.addEventListener("click", async () => {
        disconnectBtn.disabled = true;
        settings[field] = "";
        if (settings.chatProvider === id) settings.chatProvider = "anthropic";
        if (id === "custom") {
          await Bridge.secretClear(CUSTOM_SERVER_KEY).catch(() => {});
          customKey = false;
        }
        await save();
        redraw();
      });

      const notice = exposureNotice(settings[field], id === "custom" && customKey);
      if (notice) exposure.append(notice);

      return h(
        "div",
        { class: "chat-local-block is-connected" },
        h(
          "div",
          { class: "chat-local-head" },
          h(
            "div",
            { class: "chat-local-identity" },
            h("i", { class: "chat-brand-dot", style: `background:${p.accent}` }),
            h("span", { class: "chat-row-title", text: t(def.name) }),
          ),
          h("span", { class: "chat-status-pill is-ok", text: t("Connected") }),
        ),
        h("div", { class: "chat-local-endpoint-row" }, h("code", { class: "chat-endpoint-badge", text: settings[field] })),
        h("div", { class: "chat-row-control chat-local-actions" }, useBtn, disconnectBtn),
        status,
        exposure,
      );
    }

    const inputId = `chat-local-url-${id}`;
    const input = h("input", {
      id: inputId,
      class: "chat-input",
      type: "text",
      placeholder: def.usual || "https://llm.example.com",
      spellcheck: "false",
      autocomplete: "off",
    }) as HTMLInputElement;

    const key = h("input", {
      class: "chat-input",
      type: "password",
      placeholder: customKey ? CHAT_STRINGS.stored : CHAT_STRINGS.keyOptional,
      autocomplete: "off",
      spellcheck: "false",
    }) as HTMLInputElement;

    const connectBtn = h("button", {
      type: "button",
      class: id === "custom" ? "chat-btn" : "chat-btn primary",
      text: CHAT_STRINGS.connect,
    }) as HTMLButtonElement;

    const showExposure = () => {
      clear(exposure);
      const withKey = id === "custom" && (customKey || (key.value ?? "").trim() !== "");
      const notice = exposureNotice(input.value || def.usual, withKey);
      if (notice) exposure.append(notice);
      if (id === "custom") {
        connectBtn.classList.toggle("primary", (input.value ?? "").trim().length > 0);
      }
    };

    input.addEventListener("input", showExposure);
    key.addEventListener("input", showExposure);

    const commitConnect = async () => {
      connectBtn.disabled = true;
      clear(status);
      status.append(h("div", { class: "chat-exposure-note", text: CHAT_STRINGS.connecting }));
      try {
        if (id === "custom" && (key.value ?? "").trim()) {
          await Bridge.localSetKey(input.value || def.usual, (key.value ?? "").trim());
          key.value = "";
          customKey = true;
        }
        const server = await Bridge.localConnect(id, input.value ?? "");
        if (!server.models.length) {
          clear(status);
          status.append(h("div", { class: "chat-notice err", text: CHAT_STRINGS.noModels(t(def.name)) }));
        } else {
          settings[field] = server.url;
          if (!server.models.includes(settings.chatModels[id] ?? "")) {
            settings.chatModels = { ...settings.chatModels, [id]: server.models[0] };
          }
          await save();
          redraw();
          return;
        }
      } catch (err) {
        clear(status);
        status.append(h("div", { class: "chat-notice err", text: String(err).replace(/^Error:\s*/, "") }));
      }
      connectBtn.disabled = false;
    };

    connectBtn.addEventListener("click", () => void commitConnect());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void commitConnect();
      }
    });
    key.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void commitConnect();
      }
    });

    const controls = h(
      "div",
      { class: "chat-local-fields" },
      h("div", { class: "chat-form-control" }, input, connectBtn),
      ...(id === "custom" ? [h("div", { class: "chat-form-control" }, key)] : []),
    );

    showExposure();

    return h(
      "div",
      { class: "chat-local-block" },
      h(
        "div",
        { class: "chat-local-head" },
        h(
          "div",
          { class: "chat-local-identity" },
          h("i", { class: "chat-brand-dot", style: `background:${p.accent}` }),
          h("label", { for: inputId, class: "chat-row-title", text: t(def.name) }),
        ),
      ),
      controls,
      status,
      exposure,
    );
  }

  function redraw() {
    clear(list);
    for (const id of Object.keys(LOCAL) as LocalId[]) {
      list.append(serverBlock(id));
    }
  }

  redraw();

  const surface = h(
    "div",
    { class: "chat-surface" },
    h("div", { class: "chat-surface-intro", text: CHAT_STRINGS.localHint }),
    list,
  );

  const element = h(
    "section",
    { class: "chat-section", "data-anchor": "chat.local" },
    h(
      "div",
      { class: "chat-section-header" },
      h("h2", { class: "chat-section-title", text: CHAT_STRINGS.localTitle }),
    ),
    surface,
  );

  return { element, redraw };
}

/** Builds the redesigned full-width macOS Chat settings workspace. */
export function chatSections(ctx: ChatSettingsContext): HTMLElement[] {
  const claude = buildClaudeSection(ctx);
  const subscriptions = buildSubscriptionsSection(ctx.toggle, () => void claude.refresh());
  const providers = buildCloudProvidersSection(ctx.chatKeys, ctx.onKeyChanged);
  const local = buildLocalSection(ctx.settings, ctx.customKey, ctx.save);

  ctx.onRegisterLocalSync?.(local.redraw);

  const root = h("div", { class: "chat-root" }, subscriptions, claude.element, providers, local.element);
  return [root];
}
