// Settings → Shortcuts: Global desktop shortcuts (toggle, rebind, conflict
// detection, individual & bulk default reset, Wayland/portal diagnostics) and
// read-only in-island keyboard reference.

import { Bridge, type ShortcutsReport } from "../core/bridge";
import { resolveCompanionName } from "../core/companion-identity";
import {
  ISLAND_SHORTCUTS,
  SHORTCUTS,
  SHORTCUT_TEXT,
  activeKeys,
  displayKeys,
  duplicates,
  effective,
  normalizeKeys,
  recordPress,
  type Binding,
  type ShortcutDef,
} from "../core/shortcuts";
import type { Settings } from "../core/state";
import { t } from "../i18n/i18n";
import { clear, h, svg } from "../views/dom";

export interface ShortcutsContext {
  settings: Settings;
  initialReport: ShortcutsReport | null;
  save: () => Promise<void>;
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement;
  shortcutsSuspend?: (suspend: boolean) => Promise<unknown>;
  onRegisterListener: (listener: { report(fresh: ShortcutsReport): void; settingsChanged(): void }) => void;
}

const RESET_ICON = "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5";
const CLOSE_ICON = "M18 6L6 18M6 6l12 12";

const SHORTCUTS_UI = {
  get title() { return t("Shortcuts"); },
  get hint() {
    return t("Work from any app. Click a shortcut to change it, then press the new keys — Esc cancels, Backspace removes it.");
  },
  get global() { return t("From anywhere"); },
  get island() { return t("In the open island"); },
  get recording() { return t("Press keys…"); },
  get none() { return t("None"); },
  get cancel() { return t("Cancel"); },
  get reset() { return t("Reset to defaults"); },
  get restoreDefault() { return t("Default"); },
  get inUse() { return t("In use by another app"); },
  get duplicate() { return t("Used twice"); },
  get invalid() { return t("Not a valid shortcut"); },
  get unavailable() { return t("Not available"); },
  types: (ch: string) => t("Types “{char}”", { char: ch }),
  typesNote: (keys: string, ch: string) =>
    t("{keys} types “{char}” on your keyboard, so it can't be a shortcut. Pick another key.", { keys, char: ch }),
  get needsModifier() { return t("Hold Ctrl, Alt or the Windows key with it."); },
  get unsupportedKey() { return t("That key can't be used in a shortcut."); },
  get wayland() {
    return t("Your Wayland desktop doesn't let apps listen for keys outside their own windows. Add the shortcuts in your system's keyboard settings instead, with these commands:");
  },
  get noDisplay() { return t("No display server was found, so global shortcuts are off."); },
  get portalPending() {
    return t("Asking your desktop to register the shortcuts. It may show its own window to confirm them.");
  },
  get portalActive() {
    return t("These shortcuts are registered with your desktop. It may ask you to confirm them or to pick other keys; when it says which keys it uses, they show next to each shortcut.");
  },
  get portalFallback() {
    return t("If one doesn't work, you can also add it in your system's keyboard settings with these commands:");
  },
  desktopKeys: (keys: string) => t("Desktop: {keys}", { keys }),
  get refused() { return t("Not set by your desktop"); },
};

/** Splits formatted key text like "Ctrl+Alt+→" into clean keycap segments, keeping combo sequences readable. */
function renderKeyCombo(formatted: string, emptyLabel?: string): HTMLElement {
  const wrap = h("span", { class: "shortcut-combo" });
  if (!formatted) {
    wrap.append(h("span", { class: "shortcut-kbd is-empty", text: emptyLabel ?? "—" }));
    return wrap;
  }
  const tokens = formatted.split("+");
  tokens.forEach((tok, idx) => {
    if (idx > 0) wrap.append(h("span", { class: "shortcut-plus", text: "+" }));
    wrap.append(h("kbd", { class: "shortcut-kbd", text: tok }));
  });
  return wrap;
}

/** Renders read-only island shortcut strings cleanly, splitting dual alternatives like "Ctrl+→ / Ctrl+←". */
function renderStaticCombo(raw: string): HTMLElement {
  const wrap = h("span", { class: "shortcut-static-combos" });
  const parts = raw.split(" / ");
  parts.forEach((part, idx) => {
    if (idx > 0) wrap.append(h("span", { class: "shortcut-or", text: "/" }));
    wrap.append(renderKeyCombo(part));
  });
  return wrap;
}

/** Localized action title with dynamic companion interpolation for voice/desktop toggles. */
function shortcutTitle(def: ShortcutDef, companion: string): string {
  if (def.id === "muteToggle") return t("Mute or unmute {name}", { name: companion });
  if (def.id === "desktopToggle") return t("Send {name} to the desktop", { name: companion });
  return t(SHORTCUT_TEXT[def.id]);
}

/** Finds names of other enabled actions that collide with the same normalized accelerator. */
function conflictingActions(
  id: string,
  keys: string,
  stored: Settings["shortcuts"],
  companion: string,
): string[] {
  const norm = normalizeKeys(keys);
  if (!norm) return [];
  return activeKeys(stored)
    .filter(([otherId, otherKeys]) => otherId !== id && normalizeKeys(otherKeys) === norm)
    .map(([otherId]) => {
      const otherDef = SHORTCUTS.find((d) => d.id === otherId);
      return otherDef ? shortcutTitle(otherDef, companion) : otherId;
    });
}

/** Builds the redesigned macOS System Settings panel for Coucou keyboard shortcuts. */
export function shortcutsSection(ctx: ShortcutsContext): HTMLElement {
  const { settings, save, toggle, onRegisterListener } = ctx;
  const suspend = ctx.shortcutsSuspend ?? ((on: boolean) => Bridge.shortcutsSuspend(on));

  let report: ShortcutsReport | null = ctx.initialReport;
  let recordingId: string | null = null;
  let stopRecording: ((redraw?: boolean) => void) | null = null;
  let pendingFocusTarget: { id: string; kind: "keycap" | "switch" } | null = null;

  const list = h("div", { class: "shortcuts-surface-body" });
  const feedback = h("div", { class: "shortcuts-feedback" });
  const blockedNote = h("div", { class: "shortcuts-diagnostics" });
  const resetBarSlot = h("div", { class: "shortcuts-header-actions" });

  function store(id: string, binding: Binding) {
    settings.shortcuts = { ...settings.shortcuts, [id]: binding };
    void save();
  }

  function resetSingle(def: ShortcutDef) {
    stopRecording?.(false);
    const copy = { ...settings.shortcuts };
    delete copy[def.id];
    settings.shortcuts = copy;
    clear(feedback);
    void save();
    pendingFocusTarget = { id: def.id, kind: "keycap" };
    draw();
  }

  function resetAll() {
    stopRecording?.(false);
    settings.shortcuts = {};
    clear(feedback);
    void save();
    draw();
  }

  function statusTagFor(
    def: ShortcutDef,
    binding: Binding,
    dups: Set<string>,
    companion: string,
  ): HTMLElement | null {
    if (!binding.enabled) return null;
    if (dups.has(def.id)) {
      const others = conflictingActions(def.id, binding.keys, settings.shortcuts, companion);
      const label = others.length > 0 ? `${SHORTCUTS_UI.duplicate} · ${others[0]}` : SHORTCUTS_UI.duplicate;
      return h("span", { class: "shortcut-tag err", title: label, text: label });
    }
    const st = report?.actions.find((a) => a.id === def.id);
    switch (st?.status) {
      case "inUse":
        return h("span", { class: "shortcut-tag warn", text: SHORTCUTS_UI.inUse });
      case "duplicate":
        return h("span", { class: "shortcut-tag err", text: SHORTCUTS_UI.duplicate });
      case "invalid":
        return h("span", { class: "shortcut-tag err", text: SHORTCUTS_UI.invalid });
      case "typesCharacter":
        return h("span", { class: "shortcut-tag warn", text: SHORTCUTS_UI.types(st.typed ?? "?") });
      case "unsupported":
        return h("span", { class: "shortcut-tag", text: SHORTCUTS_UI.unavailable });
      case "refused":
        return h("span", { class: "shortcut-tag warn", text: SHORTCUTS_UI.refused });
      case "active":
        return st.trigger ? h("span", { class: "shortcut-tag", text: SHORTCUTS_UI.desktopKeys(st.trigger) }) : null;
      default:
        return null;
    }
  }

  function startRecording(def: ShortcutDef, binding: Binding) {
    // Cleanly detach any prior key listener BEFORE redrawing so switching directly
    // from one keycap to another never mutates detached elements or drops listeners.
    stopRecording?.(false);
    clear(feedback);
    recordingId = def.id;

    let detached = false;
    const finish = (redrawNow = true) => {
      if (detached) return;
      detached = true;
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      stopRecording = null;
      if (recordingId === def.id) recordingId = null;
      void suspend(false);
      if (redrawNow) {
        pendingFocusTarget = { id: def.id, kind: "keycap" };
        draw();
      }
    };

    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const result = recordPress(e);
      switch (result.kind) {
        case "pending":
          return;
        case "keys":
          finish(false);
          store(def.id, { keys: result.keys, enabled: true });
          pendingFocusTarget = { id: def.id, kind: "keycap" };
          draw();
          return;
        case "clear":
          finish(false);
          store(def.id, { keys: "", enabled: binding.enabled });
          pendingFocusTarget = { id: def.id, kind: "keycap" };
          draw();
          return;
        case "typesCharacter":
          finish(true);
          feedback.append(h("div", {
            class: "shortcut-notice warn",
            text: SHORTCUTS_UI.typesNote(displayKeys(result.keys), result.typed),
          }));
          return;
        case "needsModifier":
          feedback.replaceChildren(h("div", { class: "shortcut-notice warn", text: SHORTCUTS_UI.needsModifier }));
          return;
        case "unsupported":
          feedback.replaceChildren(h("div", { class: "shortcut-notice warn", text: SHORTCUTS_UI.unsupportedKey }));
          return;
        case "cancel":
          finish(true);
          return;
      }
    };

    const onBlur = () => finish(true);

    stopRecording = (redraw = true) => finish(redraw);
    void suspend(true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    draw();
  }

  function renderHeaderActions(hasOverrides: boolean) {
    clear(resetBarSlot);
    let confirmingReset = false;

    const drawHeaderControls = () => {
      clear(resetBarSlot);
      if (confirmingReset) {
        const confirmBtn = h("button", {
          class: "shortcuts-action-btn danger",
          type: "button",
          text: SHORTCUTS_UI.reset,
          onclick: () => resetAll(),
        });
        const cancelBtn = h("button", {
          class: "shortcuts-action-btn",
          type: "button",
          text: SHORTCUTS_UI.cancel,
          onclick: () => {
            confirmingReset = false;
            drawHeaderControls();
          },
        });
        resetBarSlot.append(confirmBtn, cancelBtn);
        return;
      }

      const resetBtn = h("button", {
        class: "shortcuts-action-btn",
        type: "button",
        text: SHORTCUTS_UI.reset,
        onclick: () => {
          confirmingReset = true;
          drawHeaderControls();
        },
      }) as HTMLButtonElement;
      resetBtn.disabled = !hasOverrides;

      resetBarSlot.append(resetBtn);
    };

    drawHeaderControls();
  }

  function renderDiagnostics() {
    clear(blockedNote);
    const commands = (command: string) => {
      const box = h("div", { class: "diff shortcuts-command-list" });
      for (const d of SHORTCUTS) {
        if (d.ported) box.append(h("div", { class: "ctx", text: `${command} ${d.id}` }));
      }
      return box;
    };

    if (report?.portal) {
      const active = report.portal === "active";
      blockedNote.append(
        h("div", {
          class: active ? "shortcut-notice ok" : "shortcut-notice",
          text: active ? SHORTCUTS_UI.portalActive : SHORTCUTS_UI.portalPending,
        }),
        h("div", { class: "shortcuts-diag-hint", text: SHORTCUTS_UI.portalFallback }),
        commands(report.command),
      );
    } else if (report?.blocked === "wayland") {
      blockedNote.append(
        h("div", { class: "shortcut-notice warn", text: SHORTCUTS_UI.wayland }),
        commands(report.command),
      );
    } else if (report?.blocked) {
      blockedNote.append(h("div", { class: "shortcut-notice warn", text: SHORTCUTS_UI.noDisplay }));
    }
  }

  function draw() {
    const companion = resolveCompanionName(settings);
    const focusMap = new Map<string, HTMLElement>();
    const dups = duplicates(activeKeys(settings.shortcuts));
    let hasOverrides = false;

    clear(list);
    for (const def of SHORTCUTS) {
      if (!def.ported) continue;
      const binding = effective(def, settings.shortcuts);
      const isCustom =
        settings.shortcuts?.[def.id] != null &&
        (binding.keys !== def.defaultKeys || binding.enabled !== def.enabledByDefault);
      if (isCustom || settings.shortcuts?.[def.id] != null) hasOverrides = true;

      const label = shortcutTitle(def, companion);
      const isRecording = recordingId === def.id;
      const tag = statusTagFor(def, binding, dups, companion);
      const isConflict = dups.has(def.id) && binding.enabled;

      const keycap = h("button", {
        class: isRecording ? "keycap shortcut-keycap recording" : "keycap shortcut-keycap",
        type: "button",
        "aria-label": `${label} · ${binding.keys ? displayKeys(binding.keys) : SHORTCUTS_UI.none}`,
      }) as HTMLButtonElement;
      keycap.dataset.shortcutId = def.id;
      keycap.disabled = !binding.enabled && !isRecording;
      if (isRecording) {
        keycap.textContent = SHORTCUTS_UI.recording;
      } else {
        keycap.append(renderKeyCombo(binding.keys ? displayKeys(binding.keys) : "", SHORTCUTS_UI.none));
      }
      keycap.addEventListener("click", () => {
        if (isRecording) stopRecording?.();
        else startRecording(def, binding);
      });
      focusMap.set(`${def.id}:keycap`, keycap);

      const sw = toggle(binding.enabled, (on) => {
        if (recordingId === def.id) stopRecording?.();
        pendingFocusTarget = { id: def.id, kind: "switch" };
        store(def.id, { keys: binding.keys, enabled: on });
        draw();
      });
      sw.setAttribute("aria-label", label);
      focusMap.set(`${def.id}:switch`, sw);

      const controls = h("div", { class: "shortcut-row-controls" });
      if (isRecording) {
        const cancelRec = h("button", {
          class: "shortcut-cancel-btn",
          type: "button",
          title: SHORTCUTS_UI.cancel,
          "aria-label": SHORTCUTS_UI.cancel,
          onclick: () => stopRecording?.(),
        }, svg(CLOSE_ICON, 12, { stroke: 2.2 }));
        controls.append(keycap, cancelRec, sw);
      } else {
        if (isCustom) {
          const revertBtn = h("button", {
            class: "shortcut-revert-btn",
            type: "button",
            title: SHORTCUTS_UI.restoreDefault,
            "aria-label": `${label} · ${SHORTCUTS_UI.restoreDefault}`,
            onclick: () => resetSingle(def),
          }, svg(RESET_ICON, 12, { stroke: 2 }));
          controls.append(revertBtn);
        }
        controls.append(keycap, sw);
      }

      const rowClasses = ["shortcut-row"];
      if (!binding.enabled) rowClasses.push("off");
      if (isRecording) rowClasses.push("is-recording");
      if (isConflict) rowClasses.push("is-conflict");

      const rowInfo = h(
        "div",
        { class: "shortcut-row-info" },
        h("span", { class: "shortcut-row-label", text: label }),
        tag,
      );

      list.append(h("div", { class: rowClasses.join(" ") }, rowInfo, controls));
    }

    renderHeaderActions(hasOverrides);
    renderDiagnostics();

    if (pendingFocusTarget) {
      const target = focusMap.get(`${pendingFocusTarget.id}:${pendingFocusTarget.kind}`);
      pendingFocusTarget = null;
      if (target && !(target as HTMLButtonElement).disabled) target.focus?.();
    }
  }

  const globalGroup = h(
    "div",
    { class: "shortcuts-group" },
    h("div", { class: "shortcuts-group-header" },
      h("div", { class: "shortcuts-group-title", text: SHORTCUTS_UI.global }),
      resetBarSlot,
    ),
    h("div", { class: "shortcuts-surface" },
      h("div", { class: "shortcuts-intro-row" },
        h("span", { class: "shortcuts-intro-text", text: SHORTCUTS_UI.hint }),
      ),
      list,
    ),
    feedback,
    blockedNote,
  );
  globalGroup.dataset.anchor = "shortcuts.global";

  const islandRows = ISLAND_SHORTCUTS.map((row) =>
    h("div", { class: "shortcut-row shortcut-row-static" },
      h("div", { class: "shortcut-row-info" },
        h("span", { class: "shortcut-row-label", text: t(row.description) }),
      ),
      h("div", { class: "shortcut-row-controls" },
        h("span", { class: "keycap static shortcut-keycap-static" }, renderStaticCombo(row.keys)),
      ),
    ),
  );

  const islandGroup = h(
    "div",
    { class: "shortcuts-group" },
    h("div", { class: "shortcuts-group-header" },
      h("div", { class: "shortcuts-group-title", text: SHORTCUTS_UI.island }),
    ),
    h("div", { class: "shortcuts-surface" }, ...islandRows),
  );
  islandGroup.dataset.anchor = "shortcuts.island";

  onRegisterListener({
    report(fresh) {
      report = fresh;
      if (!stopRecording) draw();
    },
    settingsChanged() {
      if (!stopRecording) draw();
    },
  });

  draw();
  return h("div", { class: "shortcuts-root" }, globalGroup, islandGroup);
}
