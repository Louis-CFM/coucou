// Settings → General: Companion identity & care, sound, notch behavior,
// display placement, startup & language, weekly recap history, and updates.

import { CompanionMemory } from "../companion/memory";
import { Bridge } from "../core/bridge";
import { closedIsland } from "../core/closed";
import { resolveCompanionName } from "../core/companion-identity";
import { Sound, SOUND_NAMES } from "../core/sound";
import type { Settings } from "../core/state";
import { GlobalWelcomeMessages } from "../core/welcome";
import { LANGUAGES, t } from "../i18n/i18n";
import { h } from "../views/dom";
import { dropdownSelect } from "../views/dropdown";
import { buildCompanionNameRow } from "./companion-name";
import { updateRows } from "./updates";

export interface GeneralContext {
  settings: Settings;
  version: string;
  save: () => Promise<void>;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  setSwitch: (el: HTMLElement, on: boolean) => void;
  onRenamed: () => void;
  onLanguageChanged: () => void;
  onRegisterSync: (sync: () => void) => void;
}

/** Builds a standardized right-aligned macOS preference row inside a General card. */
function prefRow(
  labelText: string,
  descNode: string | HTMLElement | null,
  control: HTMLElement,
  anchor?: string,
): HTMLElement {
  const info = h(
    "div",
    { class: "general-row-info" },
    h("div", { class: "general-row-label", text: labelText }),
    typeof descNode === "string"
      ? h("div", { class: "general-row-desc", text: descNode })
      : descNode,
  );
  const row = h("div", { class: "general-row" }, info, h("div", { class: "general-row-control" }, control));
  if (anchor) row.dataset.anchor = anchor;
  return row;
}

/** Builds a macOS settings group with an uppercase header and unified `#111113` card. */
function settingsGroup(title: string, children: HTMLElement[], anchor?: string): HTMLElement {
  const group = h(
    "div",
    { class: "general-group" },
    h("div", { class: "general-group-title", text: title }),
    h("div", { class: "general-surface" }, ...children),
  );
  if (anchor) group.dataset.anchor = anchor;
  return group;
}

function buildCompanionCareRows(companion: string, toggle: GeneralContext["toggle"]): HTMLElement[] {
  const previewBtn = h("button", {
    class: "general-btn",
    type: "button",
    text: "Preview message",
    onclick: () => GlobalWelcomeMessages.triggerPreview(),
  });

  const careRow = prefRow(
    "Companion & Care",
    `${companion} shares heartwarming greetings, hydration reminders, posture check-ins, and circadian awareness in the Dynamic Island Notch.`,
    previewBtn,
  );

  const nameInput = h("input", {
    type: "text",
    class: "general-input",
    value: GlobalWelcomeMessages.preferredName,
    placeholder: GlobalWelcomeMessages.detectedGreetingName
      ? `e.g. ${GlobalWelcomeMessages.detectedGreetingName}`
      : "Your preferred name",
    "aria-label": "Preferred name",
  }) as HTMLInputElement;

  const preferredDesc = () =>
    GlobalWelcomeMessages.detectedGreetingName
      ? `Auto-detected: ${GlobalWelcomeMessages.detectedGreetingName}. Enter a custom name to override, or leave blank to use auto-detected.`
      : "By default, Coucou uses your Windows account name. Enter a preferred name to personalize your companion messages.";

  const descEl = h("div", {
    class: "general-row-desc",
    text: preferredDesc(),
  });

  nameInput.addEventListener("input", () => {
    GlobalWelcomeMessages.preferredName = nameInput.value.trim();
  });

  const resetBtn = h("button", {
    class: "general-btn general-btn-subtle",
    type: "button",
    text: "Reset",
    onclick: () => {
      nameInput.value = "";
      GlobalWelcomeMessages.preferredName = "";
      updateIdentityDisplay();
    },
  });

  const updateIdentityDisplay = () => {
    nameInput.placeholder = GlobalWelcomeMessages.detectedGreetingName
      ? `e.g. ${GlobalWelcomeMessages.detectedGreetingName}`
      : "Your preferred name";
    descEl.textContent = preferredDesc();
  };
  GlobalWelcomeMessages.subscribe(updateIdentityDisplay);

  const preferredNameRow = prefRow(
    "Preferred name",
    descEl,
    h("div", { class: "general-inline-controls" }, nameInput, resetBtn),
  );

  const companionSw = toggle(GlobalWelcomeMessages.enabled, (v) => {
    GlobalWelcomeMessages.enabled = v;
    GlobalWelcomeMessages.saveState();
  });
  companionSw.setAttribute("aria-label", "Companion messages");

  const companionMsgRow = prefRow(
    "Companion messages",
    "Greets you upon launch and when returning from a break.",
    companionSw,
  );

  const routingOptions: [string, string][] = [
    ["auto", "Auto (Local + Fallback)"],
    ["local_only", "Local AI Only (Ollama)"],
    ["cloud_only", "Cloud AI Only"],
    ["classic", "Classic (Deterministic)"],
  ];
  const routingSelect = dropdownSelect(
    routingOptions,
    GlobalWelcomeMessages.routingMode || "auto",
    (v) => {
      GlobalWelcomeMessages.routingMode = v as typeof GlobalWelcomeMessages.routingMode;
      GlobalWelcomeMessages.saveState();
    },
    { ariaLabel: "AI generation engine", class: "general-select" },
  );
  const routingRow = prefRow(
    "AI generation engine",
    "Runs dynamic on-device local AI via Ollama, consented Cloud APIs, or instant classic fallback.",
    routingSelect,
  );

  const personalityLabel = t("{name} personality", { name: companion });
  const personalityOptions: [string, string][] = [
    ["warm_playful", "Warm & Playful"],
    ["witty_sarcastic", "Witty & Sarcastic"],
    ["zen_mindful", "Zen & Mindful"],
    ["focus_coach", "Focus & Productivity Coach"],
  ];
  const personalitySelect = dropdownSelect(
    personalityOptions,
    GlobalWelcomeMessages.personalityMode || "warm_playful",
    (v) => {
      GlobalWelcomeMessages.personalityMode = v as typeof GlobalWelcomeMessages.personalityMode;
      GlobalWelcomeMessages.saveState();
    },
    { ariaLabel: personalityLabel, class: "general-select" },
  );
  const personalityRow = prefRow(
    personalityLabel,
    t("Choose {name}'s companion tone and conversational style in the Dynamic Island.", { name: companion }),
    personalitySelect,
  );

  const wellnessSw = toggle(GlobalWelcomeMessages.wellnessEnabled, (v) => {
    GlobalWelcomeMessages.wellnessEnabled = v;
    GlobalWelcomeMessages.saveState();
  });
  wellnessSw.setAttribute("aria-label", "Wellness & hydration nudges");

  const wellnessRow = prefRow(
    "Wellness & hydration nudges",
    "Ambient reminders to drink water, roll shoulders, and rest eyes during continuous work.",
    wellnessSw,
  );

  const intvOptions: [string, string][] = [
    ["30", "Every 30 minutes"],
    ["45", "Every 45 minutes"],
    ["60", "Every 60 minutes"],
  ];
  const intvSelect = dropdownSelect(
    intvOptions,
    String(GlobalWelcomeMessages.hydrationIntervalMinutes || 45),
    (v) => {
      GlobalWelcomeMessages.hydrationIntervalMinutes = Number(v) || 45;
      GlobalWelcomeMessages.saveState();
    },
    { ariaLabel: "Hydration interval", class: "general-select" },
  );
  const intvRow = prefRow(
    "Hydration interval",
    "Frequency of gentle ambient hydration nudges during active screen time.",
    intvSelect,
  );

  const memoryDescText = (count: number) =>
    `Cached messages: ${count} in memory. Exact duplicate & phrase repetition prevention active.`;
  const memoryDesc = h("div", {
    class: "general-row-desc",
    text: memoryDescText(CompanionMemory.count),
  });
  const clearMemBtn = h("button", {
    class: "general-btn",
    type: "button",
    text: "Clear Memory",
    onclick: () => {
      CompanionMemory.clear();
      memoryDesc.textContent = memoryDescText(0);
    },
  });
  const memoryRow = prefRow("Companion memory", memoryDesc, clearMemBtn);

  return [
    careRow,
    preferredNameRow,
    companionMsgRow,
    routingRow,
    personalityRow,
    wellnessRow,
    intvRow,
    memoryRow,
  ];
}

function buildRecapRows(toggle: GeneralContext["toggle"]): HTMLElement[] {
  const feedback = h("span", { class: "general-recap-feedback" });
  const sw = toggle(true, (v) => {
    void Bridge.recapSetEnabled(v);
  });
  sw.setAttribute("aria-label", t("Keep a history of my coding sessions"));
  void Bridge.recapPrefs().then((prefs) => {
    if (prefs) {
      sw.classList.toggle("on", prefs.enabled);
      sw.setAttribute("aria-pressed", String(prefs.enabled));
    }
  });

  const clearBtn = h("button", {
    class: "danger general-btn general-btn-danger",
    type: "button",
    text: t("Clear history"),
    onclick: async () => {
      clearBtn.disabled = true;
      await Bridge.recapClear();
      feedback.textContent = t("History cleared.");
      window.setTimeout(() => {
        clearBtn.disabled = false;
        feedback.textContent = "";
      }, 2400);
    },
  }) as HTMLButtonElement;

  return [
    prefRow(t("Keep a history of my coding sessions"), null, sw),
    prefRow(
      t("Weekly recap"),
      t("Counts and project names only — never commands, files or prompts. Kept on this computer for 12 weeks."),
      h("div", { class: "general-inline-controls" }, feedback, clearBtn),
    ),
  ];
}

/** Builds the redesigned macOS General preferences page without duplicate Smart mode. */
export function generalSection(ctx: GeneralContext): HTMLElement {
  const { settings, version, save, toggle, setSwitch, onRenamed, onLanguageChanged, onRegisterSync } = ctx;
  const companion = resolveCompanionName(settings);

  // ── 1. Companion Identity & Care ───────────────────────────────────────────
  const companionNameControl = buildCompanionNameRow({
    settings,
    save,
    onRenamed,
  });
  const companionNameRow = h("div", { class: "general-companion-name" }, companionNameControl.el);
  const companionGroup = settingsGroup(companion, [
    companionNameRow,
    ...buildCompanionCareRows(companion, toggle),
  ]);

  // ── 2. Sound ───────────────────────────────────────────────────────────────
  const soundSw = toggle(settings.soundEnabled, (v) => {
    settings.soundEnabled = v;
    void save();
  });
  soundSw.setAttribute("aria-label", t("Enable sounds"));

  const volume = h("input", {
    class: "general-range",
    type: "range",
    min: "0",
    max: "0.2",
    step: "0.005",
    value: String(settings.soundVolume),
    "aria-label": t("Volume"),
  }) as HTMLInputElement;
  const volumeLabel = h("span", { class: "general-volume-val" });

  const updateVolumeFill = () => {
    const min = Number(volume.min) || 0;
    const max = Number(volume.max) || 0.2;
    const val = Number(volume.value) || 0;
    const ratio = max > min ? (val - min) / (max - min) : 0;
    const pct = Math.max(0, Math.min(100, ratio * 100));
    volume.style.setProperty("--pct", `${pct}%`);
    volumeLabel.textContent = `${Math.round(pct)}%`;
  };
  updateVolumeFill();

  volume.addEventListener("input", () => {
    updateVolumeFill();
    settings.soundVolume = Number(volume.value);
    Sound.setVolume(settings.soundVolume);
    Sound.resume();
    Sound.play("tick");
    void save();
  });

  const customCount = h("span", { class: "general-custom-count" });
  const countCustom = () =>
    void Bridge.customSounds(SOUND_NAMES).then((own) => {
      const n = own?.length ?? 0;
      customCount.textContent = n > 0 ? t("{0} custom", { 0: n }) : "";
    });
  countCustom();

  const soundsFolder = h("button", {
    class: "general-btn",
    type: "button",
    text: t("Open sounds folder"),
    onclick: () => void Bridge.revealSoundsFolder(),
  });
  const reloadSounds = h("button", {
    class: "general-btn",
    type: "button",
    text: t("Reload sounds"),
    onclick: () => void Bridge.reloadSounds().then(() => window.setTimeout(countCustom, 300)),
  });

  const soundGroup = settingsGroup(
    t("Sound"),
    [
      prefRow(t("Enable sounds"), null, soundSw),
      prefRow(t("Volume"), null, h("div", { class: "general-range-wrap" }, volume, volumeLabel)),
      prefRow(
        "Custom sounds",
        t("Drop a file named like one of {name}'s sounds (finish.wav, approval.mp3, greet.m4a…) in the sounds folder to replace it, then Reload.", {
          name: companion,
        }),
        h("div", { class: "general-inline-controls" }, customCount, soundsFolder, reloadSounds),
      ),
    ],
    "general.sound",
  );

  // ── 3. Behavior ────────────────────────────────────────────────────────────
  const openOnHoverSw = toggle(settings.openOnHover, (v) => {
    settings.openOnHover = v;
    void save();
  });
  openOnHoverSw.setAttribute("aria-label", t("Open on hover"));

  const alertsSw = toggle(settings.alertsFromAllPills, (v) => {
    settings.alertsFromAllPills = v;
    void save();
  });
  alertsSw.setAttribute("aria-label", t("Open for every pill’s alerts"));

  const clickOpensWindowSw = toggle(settings.clickOpensWindow, (v) => {
    settings.clickOpensWindow = v;
    void save();
  });
  clickOpensWindowSw.setAttribute("aria-label", t("Clicking an agent opens its window"));

  const autoClose = h("input", {
    class: "general-number-input",
    type: "number",
    min: "5",
    max: "120",
    step: "1",
    value: String(Math.round(settings.autoCloseInterval)),
    "aria-label": t("Auto-close"),
  }) as HTMLInputElement;
  autoClose.addEventListener("change", () => {
    settings.autoCloseInterval = Math.max(5, Math.min(120, Number(autoClose.value) || 15));
    autoClose.value = String(settings.autoCloseInterval);
    void save();
  });

  const behaviorGroup = settingsGroup(
    t("Behavior"),
    [
      prefRow(
        t("Open on hover"),
        t("Hovering the island opens it; it folds again shortly after the pointer leaves. Click inside to keep it open."),
        openOnHoverSw,
      ),
      prefRow(
        t("Open for every pill’s alerts"),
        t("When a pill other than the one shown finishes or hits an error, the notch shows it for a moment, then the pill you had comes back."),
        alertsSw,
      ),
      prefRow(
        t("Clicking an agent opens its window"),
        t("A click on a session's pill brings its terminal or editor forward, as Open terminal does."),
        clickOpensWindowSw,
      ),
      prefRow(
        t("Auto-close"),
        t("seconds after you leave the island"),
        autoClose,
      ),
    ],
    "general.behavior",
  );

  // ── 4. Display & Resting Island ────────────────────────────────────────────
  const closedOptions: [string, string][] = [
    ["mochi", t("{name}, as on a Mac without a notch", { name: companion })],
    ["time", t("The time")],
    ["datetime", t("The date and the time")],
    ["claude", t("Claude usage")],
    ["music", t("What's playing")],
    ["coucoudoro", t("Coucoudoro timer")],
    ["empty", t("Nothing, just the island")],
    ["hidden", t("Hide the island")],
  ];
  const closedSelect = dropdownSelect(
    closedOptions,
    closedIsland(settings.closedIsland),
    (v) => {
      settings.closedIsland = v;
      void save();
    },
    { ariaLabel: t("Closed island shows"), class: "general-select" },
  );

  const showClockSw = toggle(settings.showClock, (v) => {
    settings.showClock = v;
    void save();
  });
  showClockSw.setAttribute("aria-label", t("Show clock in the island"));

  const screenOptions: [string, string][] = [
    ["primary", t("Main display")],
    ["cursor", t("Display under the cursor")],
  ];
  const screenSelect = dropdownSelect(
    screenOptions,
    settings.screen,
    (v) => {
      settings.screen = v;
      void save();
    },
    { ariaLabel: t("Island lives on"), class: "general-select" },
  );
  void Bridge.listMonitors().then((list) => {
    const extra: [string, string][] = (list ?? []).map((m) => [m.key, m.label]);
    screenSelect.setOptions([...screenOptions, ...extra]);
    // Set again now the option exists, with position/name fallback for re-ordered displays.
    const saved = settings.screen;
    const [place, name] = saved.split("|");
    const keys = (list ?? []).map((m) => m.key);
    screenSelect.value =
      keys.find((k) => k === saved) ??
      (saved.startsWith("at:") ? keys.find((k) => k.split("|")[0] === place) : undefined) ??
      (name ? keys.find((k) => k.split("|")[1] === name) : undefined) ??
      saved;
    if (!screenSelect.value) screenSelect.value = "primary";
  });

  const displayGroup = settingsGroup(
    t("Display"),
    [
      prefRow(
        t("Closed island shows"),
        t("A PC has no notch: once closed, a small island stays at the top of the screen. Hover it to bring Coucou back. Hidden, move the pointer to the very top of the screen."),
        closedSelect,
      ),
      prefRow(
        t("Show clock in the island"),
        t("The date and the time in the middle of the island when it is compact."),
        showClockSw,
      ),
      prefRow(t("Island lives on"), null, screenSelect),
    ],
    "general.display",
  );

  // ── 5. Startup & Language ──────────────────────────────────────────────────
  const autostartSw = toggle(settings.autostart, (v) => {
    settings.autostart = v;
    void save();
  });
  autostartSw.setAttribute("aria-label", t("Launch at startup"));

  const langOptions: [string, string][] = [
    ["", t("System")],
    ...LANGUAGES.map((l) => [l.code, l.name] as [string, string]),
  ];
  const resolveLangCode = () => (LANGUAGES.some((l) => l.code === settings.language) ? settings.language : "");
  const langSelect = dropdownSelect(
    langOptions,
    resolveLangCode(),
    (v) => {
      settings.language = v;
      void save();
      onLanguageChanged();
    },
    { ariaLabel: t("Language"), class: "general-select" },
  );

  const startupGroup = settingsGroup(t("Startup"), [
    prefRow(t("Launch at startup"), null, autostartSw, "general.startup"),
    prefRow(t("Language"), null, langSelect, "general.language"),
  ]);

  // ── 6. Weekly Recap ────────────────────────────────────────────────────────
  const recapGroup = settingsGroup(t("Weekly recap"), buildRecapRows(toggle), "general.recap");

  // ── 7. Updates ─────────────────────────────────────────────────────────────
  const updatesGroup = settingsGroup(t("Updates"), updateRows(toggle, version), "general.update");

  // ── External Sync ──────────────────────────────────────────────────────────
  const syncGeneral = () => {
    companionNameControl.sync();
    setSwitch(soundSw, settings.soundEnabled);
    setSwitch(openOnHoverSw, settings.openOnHover);
    setSwitch(alertsSw, settings.alertsFromAllPills);
    setSwitch(clickOpensWindowSw, settings.clickOpensWindow);
    setSwitch(showClockSw, settings.showClock);
    setSwitch(autostartSw, settings.autostart);
    closedSelect.value = closedIsland(settings.closedIsland);
    screenSelect.value = settings.screen || "primary";
    langSelect.value = resolveLangCode();
    if (document.activeElement !== volume) {
      volume.value = String(settings.soundVolume);
      updateVolumeFill();
    }
    if (document.activeElement !== autoClose) {
      autoClose.value = String(Math.round(settings.autoCloseInterval));
    }
  };
  volume.addEventListener("blur", syncGeneral);
  autoClose.addEventListener("blur", syncGeneral);
  onRegisterSync(syncGeneral);

  const telemetryNote = h("div", {
    class: "general-telemetry-note",
    text: t("No telemetry. Network requests only go to the services you configure yourself."),
  });

  return h(
    "div",
    { class: "general-root" },
    companionGroup,
    soundGroup,
    behaviorGroup,
    displayGroup,
    startupGroup,
    recapGroup,
    updatesGroup,
    telemetryNote,
  );
}
