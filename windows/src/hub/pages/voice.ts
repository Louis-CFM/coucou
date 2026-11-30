// « OK Coucou »: say it, then ask anything. Turning it on, how Coucou answers
// out loud, and what leaves the computer. Port of the Mac's Settings → Voice.

import { Bridge, onEvent } from "../../core/bridge";
import type { ModelsStatus, VoiceOutput } from "../../core/flow";
import { t } from "../../i18n/i18n";
import { clear, h } from "../../views/dom";
import type { HubContext } from "../shell";
import { button, segmented, toggle } from "../ui";
import { modelsControl } from "./flowsettings";

const ELEVEN = "elevenlabs-api-key";
/** Where secrets.rs keeps the keys on this OS (same words as Notch → Chat). */
const KEY_STORE = navigator.userAgent.includes("Windows")
  ? "Windows Credential Manager"
  : "Secret Service (GNOME Keyring, KWallet)";

function statusPill(kind: "ok" | "warn" | "muted", label: string): HTMLElement {
  return h(
    "span",
    { class: `voice-status-pill is-${kind}` },
    h("i", { class: "voice-pill-dot" }),
    h("span", { text: label }),
  );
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

/** Renders the redesigned full-width OK Coucou page inside the Hub shell. */
export async function voicePage(page: HTMLElement, ctx: HubContext) {
  page.classList.add("voice-page");
  const status = await ctx.refresh();
  const prefs = status.prefs;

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

  const syncListeningState = () => {
    const modelReady = ctx.status.models.parakeet.state === "ready";
    clear(listeningPillSlot);
    clear(listeningNoticeSlot);

    if (!ctx.status.prefs.voice) {
      listeningPillSlot.append(statusPill("muted", t("Off")));
      return;
    }

    if (!ctx.status.hasClaudeKey) {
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

    listeningPillSlot.append(statusPill("ok", t("Ready")));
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

  // ── 2. Answers (Spoken voice output + ElevenLabs options) ──────────────────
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

  // ── 3. Privacy & Guarantees ────────────────────────────────────────────────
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
        h("div", {
          class: "voice-pane voice-privacy-cell",
          text: t("Your voice never leaves this computer: Parakeet turns it into text here. Only the words after « OK Coucou » go to Anthropic with your Claude key, and to ElevenLabs if you picked it for the answers."),
        }),
        h("div", {
          class: "voice-pane voice-privacy-cell",
          text: t("An email is never sent by Coucou: your mail app opens with it written, and you send it."),
        }),
      ),
    ),
  );

  syncListeningState();
  renderElevenDrawer();

  page.append(
    h("div", { class: "voice-root" }, listeningSection, answersSection, privacySection),
  );

  void onEvent<ModelsStatus>("speech-models", (models) => {
    if (!page.isConnected) return;
    ctx.status.models = models;
    syncListeningState();
  });
}
