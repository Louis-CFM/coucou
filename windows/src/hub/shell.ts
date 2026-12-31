// The Coucou window, laid out like the Mac's (FlowHub.swift): what Coucou does in
// the sidebar (Flow, Mail, Mochis, Memory, one section open at a time, and the
// Plans button at the top), and every setting behind the Settings button at its
// foot, which slides the sidebar to the Settings menu. The page is on the right,
// under its coloured band.

import "./hub.css";
import { h, clear } from "../views/dom";
import { t, onLanguageChange } from "../i18n/i18n";
import { onEvent } from "../core/bridge";
import { FlowBridge, type FlowPrefs, type FlowStatus, type ModelsStatus, flowKeyId } from "../core/flow";
import { hero, liveMochi, setVoiceLevel, setWindowShown } from "./hero";
import { icon, keyLabel } from "./ui";
import { searchSettings, type SettingsSearchHit } from "./search";

export type PageId =
  | "dictation" | "notes" | "insights" | "dictionary" | "snippets" | "styles" | "flowsettings"
  | "room" | "general" | "wardrobe" | "pills" | "agents" | "chat" | "voice" | "integrations" | "phone" | "shortcuts"
  | "mailOverview" | "mailRules" | "mailBanned" | "mailVIP"
  | "mochisTeam" | "mochisResults" | "mochisCloud"
  | "memorySearch" | "memoryGraph" | "memoryRecurrences" | "clips" | "memoryUsage" | "memorySettings"
  | "plans";

interface PageDef {
  id: PageId;
  icon: string;
  title: () => string;
  /** The band's line; none for pages that draw their own band. */
  subtitle?: () => string;
}

export const FLOW_PAGES: PageDef[] = [
  { id: "dictation", icon: "mic", title: () => t("Dictation") },
  { id: "notes", icon: "record", title: () => t("Notetaker") },
  { id: "insights", icon: "chart", title: () => t("Statistics") },
  { id: "dictionary", icon: "book", title: () => t("Dictionary") },
  { id: "snippets", icon: "bolt", title: () => t("Snippets") },
  { id: "styles", icon: "text", title: () => t("Styles") },
];

/** Flow's own settings: in the Settings menu, under Flow (the Mac's "Dictation" there). */
export const FLOW_SETTINGS: PageDef = { id: "flowsettings", icon: "mic", title: () => t("Dictation") };

/** The Mochis: small agents that wake up on their own (brain, as on the Mac). */
export const MOCHI_PAGES: PageDef[] = [
  { id: "mochisTeam", icon: "people", title: () => t("Team") },
  { id: "mochisResults", icon: "tray", title: () => t("Results") },
  { id: "mochisCloud", icon: "cloud", title: () => t("Cloud") },
];

/** The memory: what you did with your AIs, searchable, and given back to them. */
export const MEMORY_PAGES: PageDef[] = [
  { id: "memorySearch", icon: "search", title: () => t("Search") },
  { id: "memoryGraph", icon: "graph", title: () => t("Graph") },
  { id: "memoryRecurrences", icon: "repeat", title: () => t("Patterns") },
  { id: "clips", icon: "copy", title: () => t("Copies") },
  { id: "memoryUsage", icon: "chart", title: () => t("Usage") },
];

export const MEMORY_SETTINGS: PageDef = { id: "memorySettings", icon: "archive", title: () => t("Sources") };

/** The offers, compared: the lit button at the top of the sidebar. */
export const PLANS_PAGE: PageDef = { id: "plans", icon: "sparkles", title: () => t("Plans") };

export const NOTCH_PAGES: PageDef[] = [
  { id: "room", icon: "door", title: () => t("Mochi's room") },
  { id: "general", icon: "gear", title: () => t("General"), subtitle: () => t("Mochi, his sounds and how the island behaves.") },
  { id: "wardrobe", icon: "shirt", title: () => t("Wardrobe"), subtitle: () => t("What Mochi wears: outfits and skins.") },
  { id: "pills", icon: "grid", title: () => t("Active pills"), subtitle: () => t("The pills shown in the island, their order and their colours.") },
  { id: "agents", icon: "terminal", title: () => t("Agents"), subtitle: () => t("Claude Code, Codex and the other agents Mochi follows.") },
  { id: "chat", icon: "chat", title: () => t("Chat"), subtitle: () => t("The AI of the island's chat, with your own keys.") },
  { id: "voice", icon: "wave", title: () => "OK Coucou" },
  { id: "integrations", icon: "puzzle", title: () => t("Integrations"), subtitle: () => t("Stripe, GitHub, Vercel, n8n, Notion and the rest.") },
  { id: "phone", icon: "phone", title: () => t("Phone"), subtitle: () => t("Your agents and their approvals on your iPhone or Android phone, over your Wi-Fi.") },
  { id: "shortcuts", icon: "keyboard", title: () => t("Shortcuts"), subtitle: () => t("The keys that open the island and its actions.") },
];

/** Mail (classic Outlook): Windows only, Linux has no Outlook. */
export const MAIL_PAGES: PageDef[] = [
  { id: "mailOverview", icon: "tray", title: () => t("Overview") },
  { id: "mailRules", icon: "filter", title: () => t("Rules") },
  { id: "mailBanned", icon: "nosign", title: () => t("Banned words") },
  { id: "mailVIP", icon: "star", title: () => t("VIP") },
];

const ALL = [...FLOW_PAGES, FLOW_SETTINGS, ...NOTCH_PAGES, ...MAIL_PAGES, ...MOCHI_PAGES, ...MEMORY_PAGES, MEMORY_SETTINGS, PLANS_PAGE];

const byId = (id: PageId) => ALL.find((p) => p.id === id)!;

interface Section {
  id: string;
  title: () => string;
  pages: PageDef[];
}

/** The sections of the sidebar, in order (HubSidebarSection.all). */
function mainSections(windows: boolean): Section[] {
  const list: Section[] = [{ id: "flow", title: () => "Flow", pages: FLOW_PAGES }];
  if (windows) list.push({ id: "mail", title: () => "Mail", pages: [byId("mailOverview")] });
  list.push({ id: "mochis", title: () => "Mochis", pages: MOCHI_PAGES });
  list.push({ id: "memory", title: () => t("Memory"), pages: MEMORY_PAGES });
  return list;
}

/** The groups of the Settings menu: every setting of Coucou, by what it belongs to (HubSettingsGroup.all). */
function settingsGroups(windows: boolean): Section[] {
  const list: Section[] = [
    { id: "general", title: () => t("General"), pages: ["general", "room", "wardrobe", "pills", "shortcuts", "voice", "phone"].map((id) => byId(id as PageId)) },
    { id: "flow", title: () => "Flow", pages: [FLOW_SETTINGS] },
    { id: "agents", title: () => t("Agents"), pages: [byId("agents"), byId("chat")] },
    { id: "integrations", title: () => t("Integrations"), pages: [byId("integrations")] },
  ];
  if (windows) list.push({ id: "mail", title: () => "Mail", pages: ["mailRules", "mailBanned", "mailVIP"].map((id) => byId(id as PageId)) });
  list.push({ id: "memory", title: () => t("Memory"), pages: [MEMORY_SETTINGS] });
  return list;
}

const SETTINGS_IDS = new Set<PageId>(["general", "room", "wardrobe", "pills", "shortcuts", "voice", "phone", "flowsettings",
  "agents", "chat", "integrations", "mailRules", "mailBanned", "mailVIP", "memorySettings"]);

/** A page of the Settings menu: the sidebar shows the Settings menu while it is open. */
export function isSettingsPage(id: PageId): boolean {
  return SETTINGS_IDS.has(id);
}

/** Which section is open, kept between launches (one open at a time; "" = all closed). */
function remembered(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** What a page gets to draw itself and reach the rest of the window. */
export interface HubContext {
  status: FlowStatus;
  navigate(page: PageId): void;
  /** Reads the status again (prefs, models) and redraws the sidebar's line. */
  refresh(): Promise<FlowStatus>;
  /** Saves new preferences and keeps them as the window's. */
  setPrefs(change: (p: FlowPrefs) => void): Promise<void>;
  /** The band of a page, its Mochis walking. */
  hero(page: PageId, title: string, subtitle: string | null, actions?: HTMLElement[], compact?: boolean): HTMLElement;
  /** Set by a page: called when the page is left. */
  onLeave?: () => void;
}

export type FlowPageRenderer = (container: HTMLElement, ctx: HubContext) => void | Promise<void>;

export interface HubOptions {
  version: string;
  flowPages: Partial<Record<PageId, FlowPageRenderer>>;
  /** Draws the island's settings for one of the Notch pages into `container`. */
  renderNotch(page: PageId, container: HTMLElement): Promise<void>;
}

const DEFAULT_STATUS: FlowStatus = {
  prefs: {
    enabled: false, key: "right_ctrl", keyCombo: [], edge: "bottom", hidePill: false, mic: "", keepDays: 30, cleanup: false,
    defaultStyle: "natural", summaryEngine: "claude", openAtLaunch: true, voice: false, voiceOutput: "system", voiceGender: "female", muteOthers: true,
    oneTapHandsFree: false, dictationLanguage: "",
  },
  models: { parakeet: { state: "missing" }, downloadMb: 700 },
  keys: "ok",
  hasClaudeKey: false,
  mics: [],
  platform: navigator.userAgent.includes("Windows") ? "windows" : "linux",
  autostarted: false,
};

export async function startHub(root: HTMLElement, opts: HubOptions) {
  document.body.classList.add("hub-window");
  // The window is created hidden and only shown and hidden afterwards: its
  // canvases animate only while it is on screen (#792).
  await onEvent<boolean>("hub-visible", setWindowShown);
  // While you dictate: the loudest of the pill's bands.
  await onEvent<number[]>("flow-bands", (bands) => setVoiceLevel(Math.max(0, ...bands)));
  const shown = await FlowBridge.hubShown();
  if (shown !== null) setWindowShown(shown);
  let current: PageId = "dictation";
  /** Where the Settings button and the way back lead: the last page on each side. */
  let lastContent: PageId = "dictation";
  let lastSettings: PageId = "general";
  let activeAnchor: string | null = null;
  let searchHits: SettingsSearchHit[] = [];
  let status: FlowStatus = (await FlowBridge.status()) ?? DEFAULT_STATUS;
  const items = new Map<PageId, HTMLElement>();
  const labels = new Map<PageId, HTMLElement>();
  const searchRows = new Map<string, HTMLElement>();
  const statusLine = h("div", { class: "hub-status" });
  const scroll = h("div", { class: "hub-scroll" });
  let rendering = 0;

  const ctx: HubContext = {
    get status() {
      return status;
    },
    navigate: (page) => void show(page),
    refresh: async () => {
      status = (await FlowBridge.status()) ?? status;
      drawStatus();
      return status;
    },
    setPrefs: async (change) => {
      const next = { ...status.prefs };
      change(next);
      status = { ...status, prefs: next };
      drawStatus();
      await FlowBridge.setPrefs(next);
    },
    hero: (page, title, subtitle, actions = [], compact = false) => hero(page, title, subtitle, actions, compact),
  };

  function drawStatus() {
    clear(statusLine);
    const models = status.models.parakeet.state;
    let color = "#6b7079";
    let text: string;
    if (!status.prefs.enabled) {
      text = t("Dictation is off");
    } else if (models !== "ready") {
      color = "#f7b32b";
      text = models === "downloading" ? t("Downloading the voice model…") : t("Download the voice model to dictate");
    } else if (status.keys !== "ok" && status.keys !== "wayland") {
      color = "#f7b32b";
      text = t("Use the pill's microphone to dictate");
    } else {
      color = "#34d399";
      text = t("Ready · hold {0}", { 0: keyLabel(status.keys === "wayland" ? "wayland" : flowKeyId(status.prefs), status.platform) });
    }
    statusLine.append(h("i", { class: "dot", style: `background:${color}` }), h("span", { text }));
  }

  function updateSearchRowHighlights() {
    for (const [id, rowEl] of searchRows) {
      rowEl.classList.toggle("on", id === activeAnchor);
    }
  }

  async function show(page: PageId, targetAnchor?: string) {
    const def = ALL.find((p) => p.id === page) ?? FLOW_PAGES[0];
    ctx.onLeave?.();
    ctx.onLeave = undefined;
    const wasSettings = isSettingsPage(current);
    current = def.id;
    if (isSettingsPage(current)) lastSettings = current; else lastContent = current;
    activeAnchor = targetAnchor ?? null;
    // The section of the page opens (a link from the island, a search hit), and the
    // sidebar slides to the Settings menu, or back, when the page is on the other side.
    openSectionOf(current);
    if (wasSettings !== isSettingsPage(current) || items.size === 0) drawNav(true);
    for (const [id, el] of items) el.classList.toggle("on", id === current);
    plansButton.classList.toggle("on", current === "plans");
    updateSearchRowHighlights();
    const token = ++rendering;
    const page_ = h("div", { class: "hub-page" });
    const renderer = opts.flowPages[def.id];
    if (renderer) {
      await renderer(page_, ctx);
    } else {
      page_.append(hero(def.id, def.title(), def.subtitle?.() ?? null));
      const container = h("div", { id: "settings-root" });
      page_.append(container);
      await opts.renderNotch(def.id, container);
    }
    if (token !== rendering) return;
    clear(scroll);
    scroll.append(page_);
    if (targetAnchor) {
      const el = page_.querySelector(`[data-anchor="${targetAnchor}"]`) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.remove("hub-card-glowing");
        void el.offsetWidth;
        el.classList.add("hub-card-glowing");
      } else {
        scroll.scrollTop = 0;
      }
    } else {
      scroll.scrollTop = 0;
    }
  }

  // ── The sidebar ──
  const side = h("nav", { class: "hub-side" });
  const logo = h("canvas", {});
  const plansLabel = h("span", { text: PLANS_PAGE.title() });
  const plansButton = h("button", { class: "hub-plans", onclick: () => void show("plans") }, icon("sparkles"), plansLabel);
  side.append(h("div", { class: "hub-brand" }, logo, h("span", { text: "Coucou" }), h("div", { class: "spacer" }), plansButton));
  liveMochi(logo as HTMLCanvasElement);

  // Settings search field
  const searchInput = h("input", {
    class: "hub-search-input",
    type: "text",
    placeholder: t("Search settings"),
    spellcheck: "false",
  }) as HTMLInputElement;

  const searchClear = h("button", {
    class: "hub-search-clear",
    title: t("Close"),
    style: "display:none",
  }, icon("x"));

  const searchBox = h("div", { class: "hub-search" },
    icon("search"),
    searchInput,
    searchClear,
  );
  searchBox.querySelector("svg")?.classList.add("hub-search-icon");
  side.append(searchBox);

  const groupsContainer = h("div", { class: "hub-groups" });
  const resultsContainer = h("div", { class: "hub-search-results", style: "display:none" });
  side.append(groupsContainer, resultsContainer);

  const windows = status.platform === "windows";
  let openSection = remembered("hub.sidebar.open-section", "flow");
  let openGroup = remembered("hub.sidebar.open-settings-group", "general");
  const heads = new Map<string, [HTMLElement, HTMLElement]>();
  /** The texts of the sidebar that follow the language, relabelled in place. */
  const relabels: [HTMLElement, () => string][] = [];

  function setOpen(id: string) {
    const settingsMode = isSettingsPage(current);
    if (settingsMode) { openGroup = id; remember("hub.sidebar.open-settings-group", id); }
    else { openSection = id; remember("hub.sidebar.open-section", id); }
    for (const [secId, [head, body]] of heads) {
      const open = secId === id;
      head.classList.toggle("open", open);
      head.setAttribute("aria-expanded", String(open));
      body.classList.toggle("open", open);
    }
  }

  function openSectionOf(page: PageId) {
    const settingsMode = isSettingsPage(page);
    const list = settingsMode ? settingsGroups(windows) : mainSections(windows);
    const sec = list.find((x) => x.pages.some((p) => p.id === page));
    if (!sec) return;
    if (settingsMode) { if (openGroup !== sec.id) { openGroup = sec.id; remember("hub.sidebar.open-settings-group", sec.id); } }
    else if (openSection !== sec.id) { openSection = sec.id; remember("hub.sidebar.open-section", sec.id); }
    const pair = heads.get(sec.id);
    if (pair && !pair[1].classList.contains("open")) setOpen(sec.id);
  }

  /** The sidebar's sections, or the Settings menu (with its way back) while a setting is shown. */
  function drawNav(slide = false) {
    const settingsMode = isSettingsPage(current);
    clear(groupsContainer);
    items.clear();
    labels.clear();
    heads.clear();
    relabels.length = 0;
    groupsContainer.classList.toggle("settings", settingsMode);
    if (slide) {
      groupsContainer.classList.remove("slide-in-left", "slide-in-right");
      void groupsContainer.offsetWidth;
      groupsContainer.classList.add(settingsMode ? "slide-in-right" : "slide-in-left");
    }
    if (settingsMode) {
      const backLabel = h("span", { text: t("Settings") });
      relabels.push([backLabel, () => t("Settings")]);
      groupsContainer.append(h("button", { class: "hub-back", onclick: () => void show(lastContent) }, icon("back"), backLabel));
    }
    const openId = settingsMode ? openGroup : openSection;
    for (const sec of settingsMode ? settingsGroups(windows) : mainSections(windows)) {
      const open = sec.id === openId;
      const headLabel = h("span", { text: sec.title() });
      relabels.push([headLabel, sec.title]);
      const head = h("button", { class: open ? "hub-sec open" : "hub-sec", "aria-expanded": String(open) }, headLabel, icon("chevron"));
      head.addEventListener("click", () => setOpen(head.classList.contains("open") ? "" : sec.id));
      const inner = h("div", { class: "hub-sec-inner" });
      for (const p of sec.pages) {
        const b = h("button", { class: p.id === current ? "hub-item on" : "hub-item", onclick: () => void show(p.id) });
        const label = h("span", { text: p.title() });
        b.append(icon(p.icon), label);
        items.set(p.id, b);
        labels.set(p.id, label);
        inner.append(b);
      }
      const body = h("div", { class: open ? "hub-sec-body open" : "hub-sec-body" }, inner);
      heads.set(sec.id, [head, body]);
      groupsContainer.append(head, body);
    }
    settingsButton.style.display = settingsMode ? "none" : "";
  }

  // Apart from the sections: every setting of Coucou, in one place.
  const settingsLabel = h("span", { text: t("Settings") });
  const settingsButton = h("button", { class: "hub-settings-btn", onclick: () => void show(lastSettings) },
    icon("gear"), settingsLabel, icon("chevron-right"));

  function renderSearchResults() {
    clear(resultsContainer);
    searchRows.clear();
    const query = searchInput.value.trim();
    if (!query) {
      searchClear.style.display = "none";
      resultsContainer.style.display = "none";
      groupsContainer.style.display = "";
      searchHits = [];
      return;
    }
    searchClear.style.display = "";
    groupsContainer.style.display = "none";
    resultsContainer.style.display = "";
    searchHits = searchSettings(query, (pageId) => ALL.find((p) => p.id === pageId)?.title() ?? pageId);
    if (searchHits.length === 0) {
      resultsContainer.append(h("div", { class: "hub-search-empty", text: t("No setting found") }));
      return;
    }
    for (const hit of searchHits) {
      const pageDef = ALL.find((p) => p.id === hit.entry.page);
      const row = h("button", { class: "hub-search-row" });
      if (activeAnchor === hit.entry.id && current === hit.entry.page) {
        row.classList.add("on");
      }
      row.append(icon(pageDef?.icon ?? "sliders"));
      const textContainer = h("div", { class: "hub-search-row-text" });
      const rowTitle = h("div", { class: "hub-search-row-title", text: hit.label ?? t(hit.entry.title) });
      const rowSubtitle = h("div", {
        class: "hub-search-row-subtitle",
        text: hit.label
          ? `${pageDef?.title() ?? ""} › ${t(hit.entry.title)}`
          : (pageDef?.title() ?? ""),
      });
      textContainer.append(rowTitle, rowSubtitle);
      row.append(textContainer);
      row.addEventListener("click", () => {
        void show(hit.entry.page, hit.entry.id);
      });
      searchRows.set(hit.entry.id, row);
      resultsContainer.append(row);
    }
  }

  searchInput.addEventListener("input", renderSearchResults);
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      searchInput.value = "";
      renderSearchResults();
    } else if (e.key === "Enter") {
      if (searchHits.length > 0) {
        void show(searchHits[0].entry.page, searchHits[0].entry.id);
      }
    }
  });

  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    renderSearchResults();
    searchInput.focus();
  });

  onLanguageChange(() => {
    searchInput.placeholder = t("Search settings");
    if (searchInput.value.trim()) renderSearchResults();
  });

  // The status line opens Flow's settings, as on the Mac.
  statusLine.addEventListener("click", () => void show("flowsettings"));
  side.append(h("div", { class: "spacer" }), settingsButton, statusLine, h("div", { class: "hub-version", text: `Coucou ${opts.version}` }));

  clear(root);
  root.append(side, h("main", { class: "hub-panel" }, scroll));
  drawStatus();
  await show(current);

  void onEvent<string>("hub-page", (page) => {
    const id = (page === "settings" ? "flowsettings" : page) as PageId;
    if (ALL.some((p) => p.id === id)) void show(id);
  });
  void onEvent<FlowPrefs>("flow-prefs", (prefs) => {
    status = { ...status, prefs };
    drawStatus();
  });
  void onEvent<ModelsStatus>("speech-models", (models) => {
    status = { ...status, models };
    drawStatus();
  });
  return {
    redraw: () => {
      // In place: the same nodes, new words (a view keeps its state through a language change).
      for (const [id, el] of labels) el.textContent = byId(id).title();
      for (const [el, text] of relabels) el.textContent = text();
      plansLabel.textContent = PLANS_PAGE.title();
      settingsLabel.textContent = t("Settings");
      drawStatus();
      void show(current);
    },
    current: () => current,
  };
}
