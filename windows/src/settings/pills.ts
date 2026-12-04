// Settings → Active pills & Plan usage: Main tool selector, categorized
// island pills (with 4-slot cap and Mochi colour swatches), and Claude / Codex
// plan-usage controls shared with Agents.

import { Bridge, type HookStatus } from "../core/bridge";
import {
  MAX_DECLARED,
  PILL_CATEGORIES,
  availablePills,
  chooseMainPill,
  isComingSoon,
  mainPillChoices,
  toggleDeclared,
  type PillDefinition,
} from "../core/pills";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { clear, h } from "../views/dom";
import { dropdownSelect } from "../views/dropdown";
import { colorDot } from "./colors";
import { reviewChange, statusDot, type Change } from "./parts";

export interface ActivePillsContext {
  settings: Settings;
  connected: Record<string, boolean>;
  declaredViews: (() => void)[];
  pickColor: (next: Record<string, string>) => void;
  onDeclaredChange: () => void;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  setSwitch: (el: HTMLElement, on: boolean) => void;
}

export interface PlanSectionContext {
  settings: Settings;
  status: HookStatus;
  save: () => Promise<void>;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  hooksStatus?: () => Promise<HookStatus | null>;
}

const PLAN_SETTINGS_TEXT = {
  get claude() {
    return t("Shows your Claude plan usage (5-hour and weekly limits) in the island's header. Coucou adds a status line relay in ~/.claude/settings.json. If you already have a status line, it keeps working as before. Pro and Max plans only.");
  },
  get claudeCli() {
    return t("The numbers come from the Claude Code command-line tool. The Claude desktop app does not report them, so the gauge stays empty if you only use the desktop app.");
  },
  get showClaude() {
    return t("Show Claude plan in the notch");
  },
  get showClaudeCompact() {
    return t("Show in compact island");
  },
  get codex() {
    return t("Shows your Codex plan usage (weekly limit and free resets left) in the island's header. Coucou asks the Codex CLI (codex app-server) when the pill shows; nothing is installed. Codex must be signed in with ChatGPT.");
  },
  get showCodex() {
    return t("Show Codex plan in the notch");
  },
};

const STATUS_LINE_CHANGE: Change = {
  preview: Bridge.statusLinePreview,
  apply: Bridge.statusLineApply,
  get installText() {
    return t("This is exactly what will change: only the status line. If you already have one it keeps working, Coucou's relay runs it for you.");
  },
  get removeText() {
    return t("This puts your previous status line back, or removes the entry if there was none.");
  },
  get installButton() {
    return t("Back up and write");
  },
  get removeButton() {
    return t("Back up and remove");
  },
  done: (backup) =>
    backup
      ? t("Done. Previous settings saved as {backup}. The numbers appear after the next reply of a Claude Code session.", { backup })
      : t("Done. The numbers appear after the next reply of a Claude Code session."),
};

/** Returns a short localized availability note when a pill cannot receive live events yet. */
function eligibilityHint(def: PillDefinition, connected: Record<string, boolean>, settings: Settings): string | null {
  if (isComingSoon(def.id)) return t("Coming soon");
  if (def.connect.kind === "hooks" && !connected[def.id]) return t("Hooks not installed");
  if (def.connect.kind === "key" && !connected[def.id]) return t("Key not configured");
  if (def.connect.kind === "server" && !settings[def.connect.field]) return t("Not connected");
  return null;
}

/** Renders the 4-pip slot capacity gauge alongside the localized slot count label. */
function renderSlotPips(meter: HTMLElement, used: number, max: number) {
  clear(meter);
  meter.classList.toggle("full", used >= max);
  for (let i = 0; i < max; i++) {
    meter.append(h("span", { class: i < used ? "pills-slot-pip filled" : "pills-slot-pip" }));
  }
}

/**
 * Active pills panel: Overview + Main tool selector and categorized pill groups.
 * Respects MAX_DECLARED slot cap and shares state updates with Integrations via `declaredViews`.
 */
export function activePillsSection(ctx: ActivePillsContext): HTMLElement {
  const { settings, connected, declaredViews, pickColor, onDeclaredChange, toggle, setSwitch } = ctx;

  const slotsText = h("div", { class: "pills-slots-text hint" });
  const slotsMeter = h("div", { class: "pills-slot-meter", "aria-hidden": "true" });

  const pillChoices: [string, string][] = mainPillChoices().map((def) => [def.id, def.name]);
  const mainSelect = dropdownSelect(pillChoices, settings.mainPill, (chosenId) => {
    const next = chooseMainPill(settings, chosenId);
    if (!next) return;
    settings.mainPill = next.mainPill;
    settings.activeIntegrations = next.activeIntegrations;
    onDeclaredChange();
  }, { ariaLabel: t("Main tool"), class: "pills-main-select" });

  const overviewCard = h(
    "div",
    { class: "pills-group pills-overview-group" },
    h("div", { class: "pills-group-header" },
      h("h3", { class: "pills-group-title", text: t("Active pills") }),
    ),
    h("div", { class: "pills-surface pills-overview-surface" },
      h("div", { class: "pills-summary-bar" },
        h("div", { class: "pills-summary-copy" },
          h("div", { class: "pills-summary-subtitle", text: t("Choose the tools you use. Coucou only shows what you declare here.") }),
          slotsText,
        ),
        slotsMeter,
      ),
      h("div", { class: "pills-main-row" },
        h("div", { class: "pills-main-label-wrap" },
          h("label", { class: "pills-main-label", text: t("Main tool") }),
        ),
        h("div", { class: "pills-main-control" }, mainSelect),
      ),
    ),
  );
  overviewCard.dataset.anchor = "pills.main";

  const groups = h("div", { class: "pills-groups" });

  function buildRow(def: PillDefinition, focusTargets: Map<string, HTMLElement>): HTMLElement {
    const isMain = def.id === settings.mainPill;
    const on = settings.activeIntegrations.includes(def.id);
    const full = !isMain && !on && settings.activeIntegrations.length >= MAX_DECLARED;
    const why = isMain ? null : eligibilityHint(def, connected, settings);
    const rowClasses = ["pill-item-row"];
    if (isMain) rowClasses.push("is-main");
    else if (on) rowClasses.push("is-active");
    if (full) rowClasses.push("full");

    const dot = colorDot(def, "", () => settings.pillColors, pickColor);
    const colorKey = `${def.id}:color`;
    dot.dataset.pillFocus = colorKey;
    focusTargets.set(colorKey, dot);

    const info = h(
      "div",
      { class: "pill-item-info" },
      h("span", { class: "pill-item-name", text: def.name }),
      why
        ? h("span", {
            class: isComingSoon(def.id) ? "pill-item-status soon" : "pill-item-status pending",
            text: why,
          })
        : null,
    );

    const right = h("div", { class: "pill-item-right" });
    if (isMain) {
      right.append(h("span", { class: "pill-main-badge", text: t("Main") }));
    } else {
      const sw = toggle(on, () => {
        const next = toggleDeclared(settings, def.id);
        if (!next) {
          setSwitch(sw, on);
          return;
        }
        settings.activeIntegrations = next;
        onDeclaredChange();
      }) as HTMLButtonElement;
      sw.disabled = full;
      sw.setAttribute("aria-label", def.name);
      const swKey = `${def.id}:switch`;
      sw.dataset.pillFocus = swKey;
      focusTargets.set(swKey, sw);
      right.append(sw);
    }

    return h(
      "div",
      { class: rowClasses.join(" ") },
      h("div", { class: "pill-item-left" }, dot, info),
      right,
    );
  }

  function draw() {
    // Preserve keyboard focus across row rebuilds when toggling switches or main tool.
    const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.pillFocus;
    const focusTargets = new Map<string, HTMLElement>();

    const used = settings.activeIntegrations.length;
    slotsText.textContent = t("{used}/{max} slots in use — the main tool doesn't take one.", {
      used,
      max: MAX_DECLARED,
    });
    slotsText.classList.toggle("full", used >= MAX_DECLARED);
    renderSlotPips(slotsMeter, used, MAX_DECLARED);
    mainSelect.value = settings.mainPill;

    clear(groups);
    for (const cat of PILL_CATEGORIES) {
      if (cat.id === "service") continue;
      const pills = availablePills().filter((p) => p.category === cat.id);
      if (pills.length === 0) continue;
      groups.append(
        h("div", { class: "pills-group" },
          h("div", { class: "pills-group-header" },
            h("h3", { class: "pills-group-title", text: t(cat.title) }),
          ),
          h("div", { class: "pills-surface" }, ...pills.map((p) => buildRow(p, focusTargets))),
        ),
      );
    }

    const timerPills = availablePills().filter((p) => p.id === "integration_coucoudoro");
    if (timerPills.length > 0) {
      groups.append(
        h("div", { class: "pills-group" },
          h("div", { class: "pills-group-header" },
            h("h3", { class: "pills-group-title", text: t("Services") }),
          ),
          h("div", { class: "pills-surface" }, ...timerPills.map((p) => buildRow(p, focusTargets))),
        ),
      );
    }

    if (focusedKey) {
      const target = focusTargets.get(focusedKey);
      if (target && !(target as HTMLButtonElement).disabled) target.focus();
    }
  }

  declaredViews.push(draw);
  draw();

  return h("div", { class: "pills-root" }, overviewCard, groups);
}

/**
 * Plan usage preferences card: Claude CLI status line relay + toggle and Codex CLI usage toggle.
 * Rendered below Active pills and also shared cleanly on the Agents page.
 */
export function planSection(ctx: PlanSectionContext): HTMLElement {
  const { settings, status, save, toggle } = ctx;
  const fetchHooks = ctx.hooksStatus ?? (() => Bridge.hooksStatus());

  const body = h("div", { class: "pills-plan-body" });
  const section = h(
    "section",
    { class: "pills-group pills-plan-group" },
    h("div", { class: "pills-group-header" },
      h("h2", { class: "pills-group-title" }, h("span", { text: t("Plan usage") })),
    ),
    h("div", { class: "pills-surface pills-plan-surface" }, body),
  );

  const redraw = () => {
    clear(body);
    draw();
  };

  const rebuild = async () => {
    const fresh = await fetchHooks();
    if (fresh) Object.assign(status, fresh);
    settings.planRelayInstalled = status.planRelayInstalled;
    // Cancelled or failed: a switch that was waiting for the install falls back.
    if (!status.planRelayInstalled) {
      settings.showPlanInNotch = false;
      settings.showPlanInCompactIsland = false;
    }
    redraw();
  };

  function draw() {
    const sw = toggle(settings.showPlanInNotch, (on) => {
      if (!on) {
        settings.showPlanInNotch = false;
        void save();
      } else if (status.planRelayInstalled) {
        settings.showPlanInNotch = true;
        void save();
      } else {
        // Turned on before the relay is in: install it first; it stays on once confirmed.
        void reviewChange(body, STATUS_LINE_CHANGE, true, () => void rebuild(), () => {
          settings.planRelayInstalled = true;
          settings.showPlanInNotch = true;
          void save().then(rebuild);
        });
      }
    });
    sw.setAttribute("aria-label", PLAN_SETTINGS_TEXT.showClaude);

    const swCompact = toggle(settings.showPlanInCompactIsland, (on) => {
      if (!on) {
        settings.showPlanInCompactIsland = false;
        void save();
      } else if (status.planRelayInstalled) {
        settings.showPlanInCompactIsland = true;
        void save();
      } else {
        void reviewChange(body, STATUS_LINE_CHANGE, true, () => void rebuild(), () => {
          settings.planRelayInstalled = true;
          settings.showPlanInCompactIsland = true;
          void save().then(rebuild);
        });
      }
    });

    const codexSw = toggle(settings.showCodexPlanInNotch, (on) => {
      settings.showCodexPlanInNotch = on;
      void save();
    });
    codexSw.setAttribute("aria-label", PLAN_SETTINGS_TEXT.showCodex);

    const relayBtn = status.planRelayInstalled
      ? h("button", {
          class: "danger pills-relay-btn",
          type: "button",
          text: t("Uninstall relay…"),
          onclick: () => void reviewChange(body, STATUS_LINE_CHANGE, false, redraw, () => void rebuild()),
        })
      : h("button", {
          class: "primary pills-relay-btn",
          type: "button",
          text: t("Install relay…"),
          onclick: () => void reviewChange(body, STATUS_LINE_CHANGE, true, redraw, () => void rebuild()),
        });

    body.append(
      h("div", { class: "pills-plan-row" },
        h("div", { class: "pills-plan-info" },
          h("div", { class: "pills-plan-label", text: PLAN_SETTINGS_TEXT.showClaude }),
          h("div", { class: "pills-plan-desc", text: PLAN_SETTINGS_TEXT.claude }),
          h("div", { class: "pills-plan-desc sub", text: PLAN_SETTINGS_TEXT.claudeCli }),
        ),
        h("div", { class: "pills-plan-control" }, sw),
      ),
      h("div", { class: "pills-plan-row pills-plan-hidden", hidden: true },
        h("label", { text: PLAN_SETTINGS_TEXT.showClaudeCompact }),
        swCompact,
      ),
      h("div", { class: "pills-plan-row pills-plan-relay-row" },
        h("div", { class: "pills-plan-info pills-relay-info" },
          h("span", { class: "pills-plan-label", text: t("Relay") }),
          h("span", { class: "pills-relay-badge" },
            statusDot(status.planRelayInstalled),
            h("span", { text: status.planRelayInstalled ? t("installed") : t("not installed") }),
          ),
        ),
        h("div", { class: "pills-plan-control" }, relayBtn),
      ),
      h("div", { class: "pills-plan-row" },
        h("div", { class: "pills-plan-info" },
          h("div", { class: "pills-plan-label", text: PLAN_SETTINGS_TEXT.showCodex }),
          h("div", { class: "pills-plan-desc", text: PLAN_SETTINGS_TEXT.codex }),
        ),
        h("div", { class: "pills-plan-control" }, codexSw),
      ),
    );
  }

  draw();
  return section;
}
