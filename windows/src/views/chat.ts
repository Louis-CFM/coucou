// Chat view — DOM port of PromptView / ChatBubble / TypingDotsView /
// ModelPickerView from IslandViewContent.swift.
//
// Answers are rendered as Markdown (markdown.ts). A local model streams its
// answer: Rust sends `chat-delta` events with the text visible so far.
// The model selector presents a clear 3-tier hierarchy:
// 1. Horizontal provider tabs
// 2. Spacious scrollable model list (loaded on demand when a provider is active)
// 3. Full-width message composer with a compact tools menu (Mail & model switch)

import { h, svg, clear } from "./dom";
import { ICONS } from "./icons";
import { dropdown, type DropdownEntry } from "./dropdown";
import { renderMarkdown } from "./markdown";
import { animate } from "../hub/motion";
import { Bridge, onEvent, type ChatContext, type ModelInfo } from "../core/bridge";
import {
  activeModel, pickModel, providerDef, visibleProviders, withModel, type ProviderDef, type ProviderId,
} from "../core/providers";
import { Sound } from "../core/sound";
import { chipLabel, loadSubscriptions, subscribedProviders, subscription } from "../core/subscriptions";
import { State, type ChatMessage } from "../core/state";
import type { ViewHost } from "./views";
import { N_, t, tl } from "../i18n/i18n";
import { HOST_OS } from "../core/pills";
import { MailChat, splitPlan } from "../core/mail";
import { mailPlanCard } from "./mailplan";

const STRINGS = {
  placeholderFirst: N_("Ask me anything…"),
  placeholderNext: N_("Continue…"),
  send: N_("Send"),
  switchModel: N_("Switch provider or model"),
  hideModels: N_("Hide models"),
  noModel: N_("Choose a model"),
  loading: N_("Loading models…"),
  emptyModels: N_("No models available."),
  noKey: N_("No API key — add it in Settings."),
  openSettings: N_("Open Settings"),
  retry: N_("Retry"),
  tools: N_("Tools"),
  mail: N_("Mail"),
  newChat: N_("Start a new chat"),
};

let nextId = 1;

function bubble(message: ChatMessage): HTMLElement {
  if (message.role === "user") {
    return h(
      "div",
      { class: "chat-row user" },
      h("div", { class: "bubble", text: message.content }),
    );
  }
  const reply = h("div", { class: "reply" });
  // A mail plan (```coucou-mail) is never shown as raw JSON: its card goes under the answer.
  const { prose, plan } = splitPlan(message.content);
  renderMarkdown(reply, prose);
  if (plan) reply.append(mailPlanCard(`chat-${message.id}-${message.content.length}`, "", message.content));
  return h("div", { class: "chat-row" }, reply);
}

function typingDots(): HTMLElement {
  return h(
    "div",
    { class: "chat-row" },
    h("div", { class: "typing" }, h("i"), h("i"), h("i")),
  );
}

/** The coloured chip showing what the question is about (a dropped file). */
function contextChip(label: string): HTMLElement {
  const chip = h("div", { class: "chip" }, h("i", { class: "chip-dot" }), h("span", { text: label }));
  requestAnimationFrame(() => chip.classList.add("settled"));
  return chip;
}

function saveSettings() {
  void Bridge.saveSettings(State.settings);
}

// ── Model picker ──────────────────────────────────────────────────────────────

interface Picker {
  el: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
}

/** Provider segmented strip + dedicated scrollable model list. */
function buildPicker(onChange: () => void, onPickModel: (changed: boolean) => void): Picker {
  const chips = h("div", { class: "picker-chips", role: "tablist" });
  const list = h("div", { class: "picker-list", role: "listbox" });
  const el = h("div", { class: "picker" }, chips, list);

  /** Models already asked for, by provider; a model server is asked again each time. */
  const cache = new Map<string, ModelInfo[]>();
  const chipMap = new Map<ProviderId, HTMLButtonElement>();
  let chipOrderKey = "";
  let listKey = "";
  let openedModelKey = "";
  let isOpen = false;
  let request = 0;

  function revealList() {
    animate(list, { opacity: [0.45, 1] }, { duration: 0.14, ease: "easeOut" });
  }

  function selectProvider(p: ProviderDef) {
    if (p.id === State.settings.chatProvider) return;
    State.settings = { ...State.settings, chatProvider: p.id };
    saveSettings();
    Sound.play("pop");
    drawChips();
    void loadModels();
    onChange();
  }

  function drawChips() {
    const providers = visibleProviders(State.settings, subscribedProviders());
    const nextOrderKey = providers.map((p) => p.id).join("|");
    if (nextOrderKey !== chipOrderKey) {
      chipOrderKey = nextOrderKey;
      chipMap.clear();
      clear(chips);
      for (const p of providers) {
        const on = p.id === State.settings.chatProvider;
        const chip = h(
          "button",
          {
            class: on ? "picker-chip on" : "picker-chip",
            type: "button",
            role: "tab",
            "aria-selected": String(on),
            tabIndex: on ? 0 : -1,
            style: `--accent:${p.accent}`,
          },
          h("i", { class: "picker-dot", "aria-hidden": "true" }),
          h("span", { text: t(p.name) }),
        ) as HTMLButtonElement;
        chip.addEventListener("click", () => selectProvider(p));
        chipMap.set(p.id, chip);
        chips.append(chip);
      }
      return;
    }

    // Update active state in place so provider tabs never flicker or remount.
    for (const p of providers) {
      const chip = chipMap.get(p.id);
      if (!chip) continue;
      const on = p.id === State.settings.chatProvider;
      chip.classList.toggle("on", on);
      chip.setAttribute("aria-selected", String(on));
      chip.tabIndex = on ? 0 : -1;
    }
  }

  chips.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
    const providers = visibleProviders(State.settings, subscribedProviders());
    if (providers.length === 0) return;
    const idx = providers.findIndex((p) => p.id === State.settings.chatProvider);
    let nextIdx = idx < 0 ? 0 : idx;
    if (key === "ArrowRight") nextIdx = (nextIdx + 1) % providers.length;
    else if (key === "ArrowLeft") nextIdx = (nextIdx - 1 + providers.length) % providers.length;
    else if (key === "Home") nextIdx = 0;
    else if (key === "End") nextIdx = providers.length - 1;
    e.preventDefault();
    e.stopPropagation();
    const target = providers[nextIdx];
    selectProvider(target);
    chipMap.get(target.id)?.focus();
  });

  function status(
    text: string,
    opts: { withSettings?: boolean; retry?: boolean; loading?: boolean } = {},
  ) {
    listKey = "";
    clear(list);
    const line = h(
      "div",
      { class: opts.loading ? "picker-status is-loading" : "picker-status" },
      opts.loading ? h("i", { class: "picker-status-dot", "aria-hidden": "true" }) : null,
      h("span", { class: "picker-status-text", text }),
    );
    if (opts.retry || opts.withSettings) {
      const actions = h("div", { class: "picker-status-actions" });
      if (opts.retry) {
        actions.append(
          h("button", {
            class: "picker-link",
            type: "button",
            text: tl(STRINGS.retry),
            onclick: () => void loadModels(true),
          }),
        );
      }
      if (opts.withSettings) {
        actions.append(
          h("button", {
            class: "picker-link",
            type: "button",
            text: tl(STRINGS.openSettings),
            onclick: () => void Bridge.openSettingsWindow("chat"),
          }),
        );
      }
      line.append(actions);
    }
    list.append(line);
  }

  function updateRowSelection(row: HTMLElement, on: boolean) {
    row.classList.toggle("on", on);
    row.setAttribute("aria-selected", String(on));
    const existingCheck = row.querySelector(".picker-model-check");
    if (on && !existingCheck) {
      row.append(h("span", { class: "picker-model-check", "aria-hidden": "true" }, svg(ICONS.check, 12, { stroke: 2.3 })));
    } else if (!on && existingCheck) {
      existingCheck.remove();
    }
  }

  function drawModels(p: ProviderDef, models: ModelInfo[], shouldScroll = true) {
    if (models.length === 0) {
      status(t(STRINGS.emptyModels), { retry: true, withSettings: Boolean(p.key || p.urlField) });
      return;
    }

    // Through a subscription, a tool other than Claude Code uses its own model ("").
    const ownModel = subscription(p.id)?.on && p.id !== "anthropic";
    const current = ownModel ? "" : activeModel(State.settings);
    const nextListKey = `${p.id}:${models.map((m) => `${m.id}\u0000${m.label}`).join("\u0001")}`;

    if (nextListKey === listKey) {
      const rows = Array.from(list.children).filter((n): n is HTMLElement => n.classList?.contains("picker-model"));
      for (let i = 0; i < models.length && i < rows.length; i++) {
        updateRowSelection(rows[i], models[i].id === current);
      }
      return;
    }

    listKey = nextListKey;
    clear(list);
    for (const m of models) {
      const on = m.id === current;
      const row = h(
        "button",
        {
          class: on ? "picker-model on" : "picker-model",
          type: "button",
          role: "option",
          "aria-selected": String(on),
          style: `--accent:${p.accent}`,
          title: m.id || m.label,
        },
        h("i", { class: "picker-model-dot", "aria-hidden": "true" }),
        h("span", { class: "picker-model-name", text: m.label }),
        on ? h("span", { class: "picker-model-check", "aria-hidden": "true" }, svg(ICONS.check, 12, { stroke: 2.3 })) : null,
      );
      row.addEventListener("click", () => {
        if (!m.id) {
          if (State.chatHistory.length > 0) close();
          onPickModel(false);
          return;
        }
        const changed = `${p.id}:${m.id}` !== openedModelKey;
        State.settings = withModel(State.settings, p.id, m.id);
        saveSettings();
        Sound.play("blip");
        if (State.chatHistory.length > 0) {
          close();
          onPickModel(changed);
        } else {
          drawModels(p, models, false);
          onPickModel(changed);
        }
      });
      list.append(row);
    }
    if (shouldScroll) {
      list.querySelector(".picker-model.on")?.scrollIntoView({ block: "nearest" });
    }
    revealList();
  }

  async function loadModels(forceRefresh = false) {
    const p = providerDef(State.settings.chatProvider);
    const ticket = ++request;
    const subscribed = subscription(p.id)?.on ?? false;
    // Nothing is asked of a provider that has no key yet (its subscription needs none).
    if (!subscribed && p.key && !(await Bridge.keyReady(p.key))) {
      if (ticket === request) status(t(STRINGS.noKey), { withSettings: true });
      return;
    }
    if (ticket !== request) return;
    const cacheKey = `${p.id}:${subscribed}`;
    const cached = forceRefresh || p.urlField ? undefined : cache.get(cacheKey);
    if (cached && cached.length > 0) {
      drawModels(p, cached);
      return;
    }
    status(t(STRINGS.loading), { loading: true });
    try {
      const models = await Bridge.chatModels(p.id);
      if (ticket !== request) return;
      if (!p.urlField && models.length > 0) cache.set(cacheKey, models);
      const keep = subscribed && p.id !== "anthropic" ? null : pickModel(p, models.map((m) => m.id), activeModel(State.settings));
      if (keep && keep !== activeModel(State.settings)) {
        State.settings = withModel(State.settings, p.id, keep);
        saveSettings();
        onChange();
      }
      drawModels(p, models);
    } catch (err) {
      if (ticket === request) {
        status(String(err).replace(/^Error:\s*/, ""), {
          withSettings: Boolean(p.key || p.urlField),
          retry: true,
        });
      }
    }
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    openedModelKey = `${State.settings.chatProvider}:${activeModel(State.settings)}`;
    State.chatPicking = true;
    el.classList.add("on");
    drawChips();
    onChange();
    // Which subscriptions are on may have changed in Settings: ask, then list.
    void loadSubscriptions().then(() => {
      if (!isOpen) return;
      drawChips();
      onChange();
      void loadModels();
    });
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    State.chatPicking = false;
    request++;
    el.classList.remove("on");
    onChange();
  }

  return {
    el,
    open,
    close,
    get isOpen() {
      return isOpen;
    },
  };
}

// ── View ──────────────────────────────────────────────────────────────────────

export function buildPrompt(onHeightChange: () => void): ViewHost {
  const chipRow = h("div", { class: "chip-row" });
  const log = h("div", { class: "chat-log" });
  const input = h("input", {
    type: "text",
    class: "chat-input",
    placeholder: t(STRINGS.placeholderFirst),
    spellcheck: "false",
  }) as HTMLInputElement;
  const mailBadge = h("i", { class: "chat-tools-dot", "aria-hidden": "true" });
  const toolsBtn = h(
    "button",
    {
      class: "chat-tools-btn",
      type: "button",
      "aria-haspopup": "menu",
      title: tl(STRINGS.tools),
    },
    svg(ICONS.sliders, 13, { stroke: 1.8 }),
    mailBadge,
  ) as HTMLButtonElement;
  const modelNoticeDot = h("i", { class: "chat-model-notice-dot", "aria-hidden": "true" });
  const modelNoticeText = h("span", { class: "chat-model-notice-text" });
  const modelNotice = h(
    "span",
    { class: "chat-model-notice", "aria-live": "polite" },
    modelNoticeDot,
    modelNoticeText,
  );
  const send = h("button", { class: "send-btn", type: "button", title: tl(STRINGS.send) }, svg(ICONS.arrowUp, 11)) as HTMLButtonElement;
  const bar = h("div", { class: "chat-bar" }, toolsBtn, input, modelNotice, send);

  const body = h("div", { class: "chat-body" });
  let sending = false;
  let renderedCount = -1;
  let userDismissedPicker = false;
  let noticeTimer: number | null = null;
  let toolsMenu: ReturnType<typeof dropdown> | null = null;
  // A local model answers token by token: where its text so far is shown.
  let live: HTMLElement | null = null;

  function clearModelNotice() {
    if (noticeTimer != null) {
      window.clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    modelNotice.classList.remove("on");
  }

  function showModelNotice() {
    if (picker.isOpen) return;
    const p = providerDef(State.settings.chatProvider);
    const label = chipLabel(State.settings, activeModel(State.settings));
    if (!label) return;
    clearModelNotice();
    modelNoticeDot.style.background = p.accent;
    modelNoticeText.textContent = label;
    modelNotice.classList.add("on");
    noticeTimer = window.setTimeout(() => {
      noticeTimer = null;
      modelNotice.classList.remove("on");
    }, 4200);
  }

  function syncToolsState() {
    const mailOn = HOST_OS === "windows" && MailChat.on;
    toolsBtn.classList.toggle("mail-on", mailOn);
    toolsBtn.disabled = sending;
    send.disabled = sending;
  }

  const picker = buildPicker(
    () => {
      body.classList.toggle("picking", picker.isOpen);
      if (picker.isOpen) clearModelNotice();
      syncToolsState();
      onHeightChange();
    },
    (changed) => {
      if (changed && !picker.isOpen) showModelNotice();
      if (State.view === "prompt") {
        input.disabled = sending;
        input.focus();
      }
    },
  );
  body.append(chipRow, log, picker.el, bar);
  void loadSubscriptions();

  const el = h("div", { class: "view" }, h("div", { class: "card wash chat-card" }, body));
  (el.querySelector(".card") as HTMLElement).style.setProperty("--wash", "rgba(99,102,241,0.5)");

  function openToolsMenu() {
    if (sending) return;
    const p = providerDef(State.settings.chatProvider);
    const modelLabel = chipLabel(State.settings, activeModel(State.settings)) || t(STRINGS.noModel);
    const items: DropdownEntry[] = [
      {
        label: picker.isOpen ? t(STRINGS.hideModels) : t(STRINGS.switchModel),
        dotColor: p.accent,
        shortcut: modelLabel,
        onClick: () => {
          if (picker.isOpen) {
            userDismissedPicker = true;
            picker.close();
            input.focus();
          } else {
            userDismissedPicker = false;
            picker.open();
          }
        },
      },
    ];
    if (HOST_OS === "windows") {
      items.push({
        label: t(STRINGS.mail),
        icon: "mail",
        checked: MailChat.on,
        onClick: () => {
          MailChat.on = !MailChat.on;
          syncToolsState();
        },
      });
    }
    if (State.chatHistory.length > 0) {
      items.push({ type: "separator" });
      items.push({
        label: t(STRINGS.newChat),
        icon: "x",
        onClick: () => {
          State.chatHistory = [];
          State.droppedFile = null;
          State.promptContext = null;
          userDismissedPicker = false;
          clearModelNotice();
          void Bridge.chatReset();
          Sound.play("blip");
          State.notify();
          picker.open();
          onHeightChange();
          input.focus();
        },
      });
    }
    toolsMenu = dropdown(items, {
      className: "chat-tools-menu",
      minWidth: 220,
      maxWidth: 330,
      matchAnchorWidth: false,
    });
    toolsMenu.open(toolsBtn);
  }

  toolsBtn.addEventListener("click", () => openToolsMenu());

  picker.el.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Escape" && picker.isOpen) {
      e.preventDefault();
      e.stopPropagation();
      userDismissedPicker = true;
      picker.close();
      input.focus();
    }
  });

  State.subscribe(() => {
    if (State.view !== "prompt" || State.mode !== "expanded") {
      toolsMenu?.close();
      userDismissedPicker = false;
      if (picker.isOpen) picker.close();
    }
  });

  void onEvent<string>("chat-delta", (text) => {
    if (!sending || !text) return; // nothing visible yet: the dots stay
    if (!live) {
      live = h("div", { class: "reply" });
      log.querySelector(".typing")?.parentElement?.remove();
      log.append(h("div", { class: "chat-row" }, live));
    }
    renderMarkdown(live, splitPlan(text).prose);
    log.scrollTop = log.scrollHeight;
  });

  async function submit() {
    const query = input.value.trim();
    if (!query || sending) return;
    toolsMenu?.close();
    clearModelNotice();
    if (picker.isOpen) picker.close();
    userDismissedPicker = false;
    input.value = "";
    sending = true;
    syncToolsState();
    Sound.play("send");

    State.chatHistory.push({ id: nextId++, role: "user", content: query });
    State.stateOverride = "thinking";
    State.notify();
    onHeightChange();

    const file = State.droppedFile;
    const context: ChatContext | null =
      State.chatHistory.length === 1 && file ? { kind: "file", name: file.name, path: file.path } : null;

    try {
      const reply = await Bridge.chatSend(query, context, MailChat.on && HOST_OS === "windows");
      State.chatHistory.push({ id: nextId++, role: "assistant", content: reply.text });
      State.stateOverride = null;
      Sound.play("finish");
    } catch (err) {
      State.stateOverride = null;
      State.noteMessage = String(err).replace(/^Error:\s*/, "");
      State.view = "note";
      Sound.play("error");
    } finally {
      sending = false;
      live = null;
      renderedCount = -1; // the finished answer replaces the streamed one
      syncToolsState();
      State.notify();
      onHeightChange();
      // Back to typing without a click. The field was disabled while the
      // answer came, which took the focus away, and the sync that enables it
      // again is a frame away: a disabled field can't take the focus.
      if (State.view === "prompt") {
        input.disabled = false;
        input.focus();
      }
    }
  }

  send.addEventListener("click", () => void submit());
  input.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (key === "Escape" && picker.isOpen) {
      e.preventDefault();
      userDismissedPicker = true;
      picker.close();
    }
    e.stopPropagation(); // Escape closes the island, not the chat
  });

  return {
    el,
    sync() {
      const file = State.droppedFile;
      const wantChip = file?.name ?? "";
      if (chipRow.dataset.label !== wantChip) {
        chipRow.dataset.label = wantChip;
        clear(chipRow);
        if (wantChip) chipRow.append(contextChip(wantChip));
      }

      const thinking = State.stateOverride === "thinking";
      const count = State.chatHistory.length + (thinking ? 0.5 : 0);
      if (count !== renderedCount && !live) {
        renderedCount = count;
        clear(log);
        for (const m of State.chatHistory) log.append(bubble(m));
        if (thinking) log.append(typingDots());
        log.scrollTop = log.scrollHeight;
      }

      if (State.chatHistory.length > 0) userDismissedPicker = false;

      if (State.view !== "prompt" || State.mode !== "expanded") {
        toolsMenu?.close();
        userDismissedPicker = false;
        if (picker.isOpen) picker.close();
      } else if (State.chatHistory.length === 0 && !picker.isOpen && !userDismissedPicker && !sending) {
        picker.open();
      }

      syncToolsState();
      input.placeholder = t(State.chatHistory.length === 0 ? STRINGS.placeholderFirst : STRINGS.placeholderNext);
      input.disabled = sending;
    },
    focus() {
      input.focus();
      input.select();
    },
  };
}
