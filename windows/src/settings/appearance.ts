// Settings → Appearance: Visibility mode, notch shape & scale, resting notch,
// expanded navigation tabs, display monitor, and companion wardrobe.

import { Bridge } from "../core/bridge";
import { resolveCompanionName } from "../core/companion-identity";
import { Sound } from "../core/sound";
import { closedIsland } from "../core/closed";
import {
  resolveVisibility,
  resolveNotchScale,
  resolveNotchStyle,
  resolveShowBattery,
  resolveShowBatteryPercentage,
  resolveShowTabChat,
  resolveShowTabShelf,
  resolveShowTabDrop,
  resolveShowTabCoudrop,
  resolveShowTabLaunch,
  type NotchVisibility,
  type NotchStyle,
  type Settings,
} from "../core/state";
import { dropdownSelect } from "../views/dropdown";
import { h, svg } from "../views/dom";
import { t, tl } from "../i18n/i18n";
import { drawWardrobeIcon } from "../mochi/skin-outfits";
import { isSkinSelection, skinLabel, skinSelections } from "../mochi/skins";
import {
  OUTFIT_KEYS,
  OUTFIT_SELECTIONS,
  WARDROBE_STRINGS,
  parseOutfit,
  seasonalOutfit,
  wardrobeHeader,
  type Outfit,
  type OutfitSelection,
} from "../mochi/wardrobe";

const ICON_SIZE = 28;

/** Enables Arrow/Home/End keyboard navigation across radio tiles in a radiogroup. */
function wireRadioGroupKeyNav(group: HTMLElement) {
  group.addEventListener("keydown", (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== "ArrowRight" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
    const radios = Array.from(group.children).filter((el): el is HTMLElement => el.getAttribute("role") === "radio");
    if (radios.length === 0) return;
    const idx = radios.indexOf(document.activeElement as HTMLElement);
    let next = idx < 0 ? 0 : idx;
    if (key === "ArrowRight" || key === "ArrowDown") next = (next + 1) % radios.length;
    else if (key === "ArrowLeft" || key === "ArrowUp") next = (next - 1 + radios.length) % radios.length;
    else if (key === "Home") next = 0;
    else if (key === "End") next = radios.length - 1;
    e.preventDefault();
    const target = radios[next];
    target.focus();
    target.click();
  });
}

/** Builds a standardized right-aligned preference row inside an Appearance card. */
function prefRow(labelText: string, descText: string | null, control: HTMLElement): HTMLElement {
  const info = h(
    "div",
    { class: "appearance-row-info" },
    h("div", { class: "appearance-row-label", text: labelText }),
    descText ? h("div", { class: "appearance-row-desc", text: descText }) : null,
  );
  return h("div", { class: "appearance-row" }, info, h("div", { class: "appearance-row-control" }, control));
}

/** Wires radiogroup keyboard activation (Enter / Space / Arrow keys) for selectable preview tiles. */
function makeSelectableTile(
  className: string,
  selected: boolean,
  onSelect: () => void,
  previewContent: HTMLElement,
  titleText: string,
  descText: string,
): HTMLElement {
  const checkMark = h(
    "span",
    { class: "appearance-tile-check", "aria-hidden": "true" },
    svg("M5 12.5 9.5 17 19 7.5", 10, { stroke: 2.5 }),
  );
  const el = h(
    "button",
    {
      class: `${className}${selected ? " selected" : ""}`,
      type: "button",
      role: "radio",
      "aria-checked": String(selected),
      onclick: () => onSelect(),
    },
    h("div", { class: `${className === "visibility-card" ? "visibility-preview" : "style-preview"}` }, previewContent, checkMark),
    h(
      "div",
      { class: `${className === "visibility-card" ? "visibility-info" : "style-info"}` },
      h("div", { class: `${className === "visibility-card" ? "visibility-title" : "style-title"}`, text: titleText }),
      h("div", { class: `${className === "visibility-card" ? "visibility-desc" : "style-desc"}`, text: descText }),
    ),
  );
  return el;
}

export function appearanceSection(
  settings: Settings,
  save: () => Promise<void>,
  toggle: (on: boolean, onChange: (v: boolean) => void) => HTMLElement,
  setSwitch: (el: HTMLElement, on: boolean) => void,
  _buildSmartNotchCard: (
    settings: Settings,
    save: () => Promise<void>,
    onRegisterSync: (sync: () => void) => void,
  ) => HTMLElement,
  onRegisterSync: (sync: () => void) => void,
): HTMLElement {
  // ── Visibility Category ───────────────────────────────────────────────────
  const cardMap = new Map<NotchVisibility, HTMLElement>();

  const syncVisibilityCards = () => {
    const current = resolveVisibility(settings);
    for (const [mode, cardEl] of cardMap) {
      const active = mode === current;
      cardEl.classList.toggle("selected", active);
      cardEl.setAttribute("aria-checked", String(active));
    }
  };

  const selectVisibility = (mode: NotchVisibility) => {
    settings.visibility = mode;
    if (mode === "smart") {
      settings.smartNotch = true;
      if (settings.closedIsland === "hidden") settings.closedIsland = "mochi";
    } else if (mode === "always" || mode === "minimal") {
      settings.smartNotch = false;
      if (settings.closedIsland === "hidden") settings.closedIsland = "mochi";
    } else if (mode === "hidden") {
      settings.closedIsland = "hidden";
    }

    Sound.resume();
    Sound.play("tick");
    syncVisibilityCards();
    syncRestingControls();
    void save();
  };

  const createVisibilityCard = (
    mode: NotchVisibility,
    titleText: string,
    descText: string,
    previewContent: HTMLElement,
  ): HTMLElement => {
    const tile = makeSelectableTile(
      "visibility-card",
      resolveVisibility(settings) === mode,
      () => selectVisibility(mode),
      previewContent,
      titleText,
      descText,
    );
    cardMap.set(mode, tile);
    return tile;
  };

  const previewAlways = h(
    "div",
    { class: "preview-always" },
    h("div", { class: "screen-edge" }),
    h("div", { class: "notch-full" }),
  );

  const previewSmart = h(
    "div",
    { class: "preview-smart" },
    h(
      "div",
      { class: "pane-desktop" },
      h("div", { class: "screen-edge" }),
      h("div", { class: "notch-full" }),
    ),
    h(
      "div",
      { class: "pane-maximized" },
      h(
        "div",
        { class: "max-app-window" },
        h("div", { class: "notch-tucked" }, svg("M6 9l6 6 6-6", 9, { stroke: 2.2 })),
      ),
    ),
  );

  const previewMinimal = h(
    "div",
    { class: "preview-minimal" },
    h("div", { class: "screen-edge" }),
    h("div", { class: "notch-tucked" }, svg("M6 9l6 6 6-6", 9, { stroke: 2.2 })),
  );

  const previewHidden = h(
    "div",
    { class: "preview-hidden" },
    h("div", { class: "screen-edge" }),
    h("div", { class: "notch-dashed" }),
  );

  const visibilityGrid = h(
    "div",
    { class: "visibility-grid", role: "radiogroup", "aria-label": t("Visibility") },
    createVisibilityCard("always", t("Always"), "Always on screen. Fullscreen rules below still apply.", previewAlways),
    createVisibilityCard("smart", t("Smart"), t("Full on the desktop; tucked away over maximized apps."), previewSmart),
    createVisibilityCard("minimal", t("Minimal"), "Just a small arrow at the top. Hover to peek, open on hover or click.", previewMinimal),
    createVisibilityCard("hidden", "Hidden", "Nothing on screen. Open it from the tray icon (or set a shortcut in General).", previewHidden),
  );
  wireRadioGroupKeyNav(visibilityGrid);

  // ── Style & Scale Category ────────────────────────────────────────────────
  const styleCardMap = new Map<NotchStyle, HTMLElement>();

  const syncStyleCards = () => {
    const current = resolveNotchStyle(settings);
    for (const [st, cardEl] of styleCardMap) {
      const active = st === current;
      cardEl.classList.toggle("selected", active);
      cardEl.setAttribute("aria-checked", String(active));
    }
  };

  const selectStyle = (mode: NotchStyle) => {
    settings.notchStyle = mode;
    Sound.resume();
    Sound.play("tick");
    syncStyleCards();
    void save();
  };

  const createStyleCard = (
    mode: NotchStyle,
    titleText: string,
    descText: string,
    previewContent: HTMLElement,
  ): HTMLElement => {
    const tile = makeSelectableTile(
      "style-card",
      resolveNotchStyle(settings) === mode,
      () => selectStyle(mode),
      previewContent,
      titleText,
      descText,
    );
    styleCardMap.set(mode, tile);
    return tile;
  };

  const previewNotch = h(
    "div",
    { class: "preview-style-notch" },
    h("div", { class: "screen-edge" }),
    h("div", { class: "notch-full" }),
  );

  const previewIsland = h(
    "div",
    { class: "preview-style-island" },
    h("div", { class: "screen-edge" }),
    h("div", { class: "island-pill" }),
  );

  const styleGrid = h(
    "div",
    { class: "style-grid", role: "radiogroup", "aria-label": t("Style") },
    createStyleCard("notch", t("Notch"), "Grows out of the screen edge", previewNotch),
    createStyleCard("island", t("Island"), "A pill floating just below the edge", previewIsland),
  );
  wireRadioGroupKeyNav(styleGrid);

  // ── Size Slider ───────────────────────────────────────────────────────────
  const currentScale = resolveNotchScale(settings);
  const sizePctText = (scale: number) => `${Math.round(scale * 100)}%`;
  const sizeValueEl = h("span", {
    class: "size-value",
    text: sizePctText(currentScale),
  });

  const sizeInput = h("input", {
    class: "appearance-range",
    type: "range",
    min: "70",
    max: "130",
    step: "1",
    value: String(Math.round(currentScale * 100)),
    "aria-label": "Size",
    "aria-valuetext": sizePctText(currentScale),
  }) as HTMLInputElement;

  const updateSizeFill = () => {
    const min = Number(sizeInput.min) || 70;
    const max = Number(sizeInput.max) || 130;
    const val = Number(sizeInput.value) || 100;
    const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
    sizeInput.style.setProperty("--pct", `${pct}%`);
  };
  updateSizeFill();

  sizeInput.addEventListener("input", () => {
    updateSizeFill();
    const val = parseInt(sizeInput.value, 10);
    sizeValueEl.textContent = `${val}%`;
    sizeInput.setAttribute("aria-valuetext", `${val}%`);
    settings.notchScale = val / 100;
    Sound.resume();
    Sound.play("tick");
    void save();
  });

  const sizeRow = h(
    "div",
    { class: "appearance-row appearance-size-row" },
    h(
      "div",
      { class: "appearance-row-info" },
      h("div", { class: "appearance-row-label", text: "Size" }),
      h("div", { class: "appearance-row-desc", text: "Scales the resting notch" }),
    ),
    h("div", { class: "appearance-row-control size-control" }, sizeValueEl, sizeInput),
  );

  // ── Companion Wardrobe ────────────────────────────────────────────────────
  const wardrobeNote = h("span", { class: "wardrobe-note" });
  const wardrobeGrid = h("div", { class: "wardrobe-grid", role: "radiogroup", "aria-label": t("Wardrobe") });

  let hovered: OutfitSelection | null = null;
  let drawnSeason: Outfit | null = null;
  let drawnDpr = 0;
  const items = new Map<OutfitSelection, { button: HTMLButtonElement; canvas: HTMLCanvasElement }>();

  const updateWardrobeNote = () => {
    wardrobeNote.textContent = wardrobeHeader(hovered, parseOutfit(settings.mochiOutfit), new Date());
  };

  const drawWardrobeIcons = () => {
    const season = seasonalOutfit(new Date());
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (season === drawnSeason && drawnDpr === dpr) return;
    const first = drawnSeason == null || drawnDpr !== dpr;
    drawnSeason = season;
    drawnDpr = dpr;
    for (const [sel, { canvas }] of items) {
      if (!first && sel !== "auto") continue;
      canvas.width = Math.round(ICON_SIZE * dpr);
      canvas.height = Math.round(ICON_SIZE * dpr);
      const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
      if (!ctx) continue;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawWardrobeIcon(ctx, ICON_SIZE, sel, season, WARDROBE_STRINGS.autoBadge);
    }
  };

  const outfitNameOf = (sel: OutfitSelection) => (isSkinSelection(sel) ? skinLabel(sel) : tl(OUTFIT_KEYS[sel]));
  const allOutfits = [...new Set<OutfitSelection>([...OUTFIT_SELECTIONS, ...(skinSelections() as OutfitSelection[])])];
  for (const sel of allOutfits) {
    const canvas = h("canvas") as HTMLCanvasElement;
    const selected = sel === parseOutfit(settings.mochiOutfit);
    const btn = h(
      "button",
      {
        class: `wardrobe-item${selected ? " on" : ""}`,
        title: outfitNameOf(sel),
        "aria-label": outfitNameOf(sel),
        role: "radio",
        "aria-checked": String(selected),
        type: "button",
      },
      canvas,
    ) as HTMLButtonElement;

    btn.addEventListener("mouseenter", () => {
      hovered = sel;
      updateWardrobeNote();
    });

    btn.addEventListener("mouseleave", () => {
      if (hovered !== sel) return;
      hovered = null;
      updateWardrobeNote();
    });

    btn.addEventListener("click", () => {
      settings.mochiOutfit = sel;
      Sound.resume();
      Sound.play("tick");
      for (const [s, item] of items) {
        const active = s === sel;
        item.button.classList.toggle("on", active);
        item.button.setAttribute("aria-checked", String(active));
      }
      updateWardrobeNote();
      void save();
    });

    items.set(sel, { button: btn, canvas });
    wardrobeGrid.append(btn);
  }

  setTimeout(drawWardrobeIcons, 0);
  updateWardrobeNote();
  wireRadioGroupKeyNav(wardrobeGrid);

  // ── Resting Notch Options ───────────────────────────────────────────────────
  const companion = resolveCompanionName(settings);
  const closedOptions: [string, string][] = [
    ["mochi", t("{name}, as on a Mac without a notch", { name: companion })],
    ["time", t("The time")],
    ["datetime", t("The date and the time")],
    ["claude", t("Claude usage")],
    ["music", t("What's playing")],
    ["coucoudoro", t("Coucoudoro timer")],
    ["empty", t("Nothing, just the island")],
  ];
  const closed = dropdownSelect(
    closedOptions,
    closedIsland(settings.closedIsland),
    (v) => {
      settings.closedIsland = v;
      if (settings.visibility === "hidden" && v !== "hidden") {
        settings.visibility = settings.smartNotch ? "smart" : "always";
        syncVisibilityCards();
      }
      void save();
    },
    { class: "hub-select appearance-select", ariaLabel: t("Closed island shows") },
  );

  // ── Monitor Selection ───────────────────────────────────────────────────────
  const screenOptions: [string, string][] = [
    ["primary", t("Main display")],
    ["cursor", t("Display under the cursor")],
  ];
  const screen = dropdownSelect(
    screenOptions,
    settings.screen,
    (v) => {
      settings.screen = v;
      void save();
    },
    { class: "hub-select appearance-select", ariaLabel: t("Island lives on") },
  );
  void Bridge.listMonitors().then((list) => {
    const extra: [string, string][] = (list ?? []).map((m) => [m.key, m.label]);
    screen.setOptions([...screenOptions, ...extra]);
    const saved = settings.screen;
    const [place, name] = saved.split("|");
    const keys = (list ?? []).map((m) => m.key);
    screen.value =
      keys.find((k) => k === saved) ??
      (saved.startsWith("at:") ? keys.find((k) => k.split("|")[0] === place) : undefined) ??
      (name ? keys.find((k) => k.split("|")[1] === name) : undefined) ??
      saved;
    if (!screen.value) screen.value = "primary";
  });

  // ── Toggles ─────────────────────────────────────────────────────────────────
  const openOnHover = toggle(settings.openOnHover, (v) => {
    settings.openOnHover = v;
    void save();
  });

  const showClock = toggle(settings.showClock, (v) => {
    settings.showClock = v;
    void save();
  });

  const showBattery = toggle(resolveShowBattery(settings), (v) => {
    settings.showBattery = v;
    void save();
  });

  const showBatteryPct = toggle(resolveShowBatteryPercentage(settings), (v) => {
    settings.showBatteryPercentage = v;
    void save();
  });

  const showTabChat = toggle(resolveShowTabChat(settings), (v) => {
    settings.showTabChat = v;
    void save();
  });

  const showTabShelf = toggle(resolveShowTabShelf(settings), (v) => {
    settings.showTabShelf = v;
    void save();
  });

  const showTabDrop = toggle(resolveShowTabDrop(settings), (v) => {
    settings.showTabDrop = v;
    void save();
  });

  const showTabCoudrop = toggle(resolveShowTabCoudrop(settings), (v) => {
    settings.showTabCoudrop = v;
    void save();
  });

  const showTabLaunch = toggle(resolveShowTabLaunch(settings), (v) => {
    settings.showTabLaunch = v;
    void save();
  });

  const syncRestingControls = () => {
    closed.value = closedIsland(settings.closedIsland);
    setSwitch(openOnHover, settings.openOnHover);
    setSwitch(showClock, settings.showClock);
    setSwitch(showBattery, resolveShowBattery(settings));
    setSwitch(showBatteryPct, resolveShowBatteryPercentage(settings));
    setSwitch(showTabChat, resolveShowTabChat(settings));
    setSwitch(showTabShelf, resolveShowTabShelf(settings));
    setSwitch(showTabDrop, resolveShowTabDrop(settings));
    setSwitch(showTabCoudrop, resolveShowTabCoudrop(settings));
    setSwitch(showTabLaunch, resolveShowTabLaunch(settings));
  };

  // ── External Sync ───────────────────────────────────────────────────────────
  const syncAppearance = () => {
    syncVisibilityCards();
    syncStyleCards();
    const sc = resolveNotchScale(settings);
    sizeInput.value = String(Math.round(sc * 100));
    sizeValueEl.textContent = sizePctText(sc);
    sizeInput.setAttribute("aria-valuetext", sizePctText(sc));
    updateSizeFill();
    syncRestingControls();
    const current = parseOutfit(settings.mochiOutfit);
    for (const [sel, { button }] of items) {
      const active = sel === current;
      button.classList.toggle("on", active);
      button.setAttribute("aria-checked", String(active));
    }
    updateWardrobeNote();
  };

  onRegisterSync(syncAppearance);

  // ── Assemble Grouped Preferences Surface ────────────────────────────────────
  const visibilityGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: t("Visibility") }),
    visibilityGrid,
  );
  visibilityGroup.dataset.anchor = "appearance.notch";

  const styleGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: t("Style") }),
    h("div", { class: "appearance-surface appearance-style-surface" },
      h("div", { class: "appearance-style-pad" }, styleGrid),
      sizeRow,
    ),
  );

  const restingGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: t("Resting Notch") }),
    h("div", { class: "appearance-surface appearance-list-surface" },
      prefRow(t("Closed island shows"), "What appears in the compact notch when resting at the top of the screen.", closed),
      prefRow("Battery indicator", "Show dynamic battery level and charging status on the right side of the resting notch.", showBattery),
      prefRow("Battery percentage", "Show exact numeric percentage next to the battery icon.", showBatteryPct),
      prefRow(t("Show clock in the island"), t("The date and the time in the middle of the island when it is compact."), showClock),
      prefRow(t("Open on hover"), t("Hovering the island opens it; it folds again shortly after the pointer leaves. Click inside to keep it open."), openOnHover),
    ),
  );

  const navigationGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: "Navigation & Features" }),
    h("div", { class: "appearance-surface appearance-list-surface" },
      prefRow("Ask (AI Chat)", "Show the chat bubble tab in the header to ask Claude or local models.", showTabChat),
      prefRow("File Shelf", "Show the folder tab for parking files and documents in the notch.", showTabShelf),
      prefRow("Drop & Upload", "Show the plus tab to drop and ingest files into active sessions.", showTabDrop),
      prefRow("Coudrop (Quick Share)", "Show the phone transfer tab to beam files between your PC and phone.", showTabCoudrop),
      prefRow("Terminal (Claude Code)", "Show the terminal tab to start new Claude Code sessions from the island.", showTabLaunch),
    ),
  );

  const displayGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: t("Display") }),
    h("div", { class: "appearance-surface appearance-list-surface" },
      prefRow(t("Island lives on"), null, screen),
    ),
  );

  const wardrobeGroup = h(
    "div",
    { class: "appearance-group" },
    h("div", { class: "appearance-group-title", text: t("{name}'s Wardrobe", { name: companion }) }),
    h("div", { class: "appearance-surface appearance-surface-padded appearance-wardrobe-surface" },
      h("div", { class: "wardrobe-head" },
        h("span", { class: "wardrobe-title", text: t("Wardrobe") }),
        wardrobeNote,
      ),
      wardrobeGrid,
      h("div", {
        class: "appearance-wardrobe-desc",
        text: t("Select an outfit for {name}, or choose Auto to dress for holidays and seasons.", { name: companion }),
      }),
    ),
  );
  wardrobeGroup.dataset.anchor = "appearance.wardrobe";

  return h(
    "div",
    { class: "appearance-root" },
    visibilityGroup,
    styleGroup,
    restingGroup,
    navigationGroup,
    displayGroup,
    wardrobeGroup,
  );
}
