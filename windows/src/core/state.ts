// App state — mirror of AppState.swift (the parts the island needs).

import type { BotEmoteName, BotStateName, IslandMode, IslandViewName } from "./layout";
import type { EyeShape } from "../mochi/engine";
import {
  DEFAULT_MAIN_PILL, HOST_OS, availablePills, orderPills, pillDefinition, sanitizeDeclared,
  toggleDeclared, type HostOs, type PillDefinition,
} from "./pills";
import type { CodexPlanUsage, PlanUsage } from "./plan";
import type { ProviderId } from "./providers";
import type { FileDiff } from "./diff";
import type { Bindings } from "./shortcuts";
import { DEFAULT_OUTFIT, type Outfit } from "../mochi/wardrobe";
import { pillColor } from "./pill-colors";
import { Spotify, musicPlaying } from "./spotify";
import { YandexMusic, yandexMusicPlaying } from "./yandex-music";
import { resolveCompanionName } from "./companion-identity";

export type AgentSource = "claudeCode" | "n8n" | "agent";
export type PillBadge = "approval" | "finished" | "error";

export interface AgentTask {
  id: string;
  name: string;
  color: string;
  state: BotStateName;
  stepIndex: number;
  steps: string[];
  /**
   * Position of the newest step in the whole session. `steps` is capped, so
   * `stepIndex` stops moving once it is full; this keeps counting.
   */
  stepSeq?: number;
  source: AgentSource;
  isIntegration: boolean;
  emote?: BotEmoteName | null;
  miniEye?: EyeShape | null;
  pillBadge?: PillBadge | null;
  sessionCwd?: string | null;
  /** Claude Code's session, so "Open terminal" can find the window it runs in. */
  sessionId?: string | null;
  /** Claude's final message after Stop, one line; cleared when a new turn starts. */
  finalLine?: string | null;
}

export interface ApprovalInfo {
  requestId: string;
  sessionId: string;
  /** The pill the request belongs to: VS Code's or Cursor's (Claude Code), or an agent's (Codex…). */
  pillId: string;
  tool: string;
  command: string;
  /** Set when Claude Code is asking a question rather than for a permission. */
  questions?: AskedQuestion[];
}

/** One question of an AskUserQuestion call. */
export interface AskedQuestion {
  question: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
}

export type PromptContext =
  | { kind: "window"; appName: string; title: string; url?: string }
  | { kind: "file"; name: string; path?: string };

export interface ResultItem {
  label: string;
  detail: string;
  url?: string;
}

export interface SearchResult {
  title: string;
  items: ResultItem[];
  note?: string;
}

/** A fresh, idle task for a catalog pill, in the colour the user gave it if any. */
function taskFor(def: PillDefinition, colors: unknown, name = def.name): AgentTask {
  return {
    id: def.id, name, color: pillColor(def.id, def.color, colors), state: "idle", stepIndex: 0, steps: [],
    source: def.source, isIntegration: true,
  };
}

/** What an integration poller last reported. */
export interface IntegrationInfo {
  data: Record<string, unknown>;
  error: string | null;
  loaded: boolean;
  configured: boolean;
}

export type NotchVisibility = "always" | "smart" | "minimal" | "hidden";

export function resolveVisibility(settings: Partial<Settings>): NotchVisibility {
  if (settings.visibility) return settings.visibility;
  if (settings.closedIsland === "hidden") return "hidden";
  if (settings.smartNotch) return "smart";
  return "always";
}

export type NotchStyle = "notch" | "island";

export function resolveNotchStyle(settings: Partial<Settings>): NotchStyle {
  if (settings.notchStyle === "island" || settings.notchStyle === "notch") {
    return settings.notchStyle;
  }
  return "notch";
}

export function resolveNotchScale(settings: Partial<Settings>): number {
  if (typeof settings.notchScale === "number" && !isNaN(settings.notchScale)) {
    return Math.min(1.3, Math.max(0.7, settings.notchScale));
  }
  return 1.0;
}

export function resolveShowBattery(settings: Partial<Settings>): boolean {
  return settings.showBattery !== false;
}

export function resolveShowBatteryPercentage(settings: Partial<Settings>): boolean {
  return settings.showBatteryPercentage !== false;
}

export function resolveShowTabChat(settings: Partial<Settings>): boolean {
  return settings.showTabChat !== false;
}

export function resolveShowTabShelf(settings: Partial<Settings>): boolean {
  return settings.showTabShelf !== false;
}

export function resolveShowTabDrop(settings: Partial<Settings>): boolean {
  return settings.showTabDrop !== false;
}

export function resolveShowTabCoudrop(settings: Partial<Settings>): boolean {
  return settings.showTabCoudrop !== false;
}

export function resolveShowTabClipboard(settings: Partial<Settings>): boolean {
  return settings.showTabClipboard !== false;
}

export function resolveShowTabLaunch(settings: Partial<Settings>): boolean {
  return settings.showTabLaunch !== false;
}

export interface Settings {
  soundEnabled: boolean;
  soundVolume: number;
  autoCloseInterval: number;
  /** Hovering the island opens it all the way (off: hovering only peeks). */
  openOnHover: boolean;
  /** Open the island for a moment when any pill finishes or hits an error. */
  alertsFromAllPills: boolean;
  /** Clicking a session pill brings its terminal or editor forward, as Open terminal does. */
  clickOpensWindow: boolean;
  /** Date and time in the middle of the compact island. */
  showClock: boolean;
  /** What the closed island shows at the top of the screen (see core/closed.ts). */
  closedIsland: string;
  /** Notch visibility mode: "always" on screen, "smart" tucking over maximized apps, "minimal" tab, or "hidden". */
  visibility: NotchVisibility;
  /** Notch physical style: "notch" (attached to screen edge) or "island" (floating Dynamic Island pill). */
  notchStyle: NotchStyle;
  /** Scale factor for the resting notch / island (0.7 to 1.3, default 1.0). */
  notchScale: number;
  /** Show dynamic battery indicator in the resting notch / island. */
  showBattery?: boolean;
  /** Show numeric percentage next to battery glyph. */
  showBatteryPercentage?: boolean;
  /** Show Ask (AI chat) tab in the expanded island header. */
  showTabChat?: boolean;
  /** Show File Shelf (folder) tab in the expanded island header. */
  showTabShelf?: boolean;
  /** Show Drop & Upload (plus) tab in the expanded island header. */
  showTabDrop?: boolean;
  /** Show Coudrop (peer-to-peer file transfer) tab in the expanded island header. */
  showTabCoudrop?: boolean;
  /** Show Clipboard Manager tab in the expanded island header. */
  showTabClipboard?: boolean;
  /** Show Terminal (Claude Code launch) tab in the expanded island header. */
  showTabLaunch?: boolean;
  /** Smart notch: full on the desktop, tucked away over maximized apps. */
  smartNotch: boolean;
  absenceInterval: number;
  /** Declared pills next to the main one (at most 4), in the order they were added. */
  activeIntegrations: string[];
  /** The always-on workspace pill: VS Code, Cursor, Codex or Antigravity. */
  mainPill: string;
  /** "primary", "cursor", or `at:<x>,<y>` for one display (logical origin). */
  screen: string;
  autostart: boolean;
  hooksInstalled: boolean;
  /** Claude model used by the chat. */
  model: string;
  /** Show the Claude plan pill (5 h and weekly limits) in the island's header. */
  showPlanInNotch: boolean;
  /** Show the Claude plan percentage in the compact island next to the agent dots. */
  showPlanInCompactIsland: boolean;
  /** Coucou's status line relay is installed in Claude Code's settings. */
  planRelayInstalled: boolean;
  /** Show the Codex plan pill in the island's header. */
  showCodexPlanInNotch: boolean;
  /** Who the chat talks to (see core/providers.ts); picked in the chat view. */
  chatProvider: ProviderId;
  /** The model picked for each provider other than Anthropic, by provider id. */
  chatModels: Record<string, string>;
  /** Settings → Chat → Your AI subscriptions: each provider's switch (cli_relay.rs). */
  chatSubscriptions: Record<string, boolean>;
  /** Model server addresses once connected; empty means not connected. */
  ollamaUrl: string;
  lmstudioUrl: string;
  customUrl: string;
  /** Global shortcuts the user changed, by action id (see core/shortcuts.ts). */
  shortcuts: Bindings;
  /**
   * Mochi's outfit: "auto" (dresses for the season), "none" or an outfit id.
   * Same raw values as the Mac's "mochiOutfit"; read it through parseOutfit.
   */
  mochiOutfit: string;
  /**
   * A colour of the user's own for a pill's Mochi, by pill ID ("#RRGGBB").
   * Empty means the catalog's colours; read it through core/pill-colors.ts.
   * Same key and values as the Mac's "pillColors".
   */
  pillColors: Record<string, string>;
  /**
   * Interface language: "" follows the system (when Coucou has its language,
   * else English), or one of src/i18n's ten codes ("fr", "pt-BR", "zh-Hans"…).
   */
  language: string;
  /**
   * The phone link for Coucou for Android is on. Rust owns it (only the switch in
   * Settings → Android phone turns it on): whatever the page sends back is ignored.
   */
  phoneLink?: boolean;
  /** The phone may chat through this computer's API keys. Rust owns it too. */
  phoneChat?: boolean;
  /** The phone may see session details (steps, last line, folder name, colour). Rust owns it too. */
  phoneDetails?: boolean;
  /** Which models the phone may use, "provider/model". Rust owns it too. */
  phoneChatModels?: string[];
  /** Automatically open files received via Coudrop in default app. */
  coudropAutoOpen?: boolean;
  /** Play sound effects on Coudrop send/receive complete. */
  coudropSound?: boolean;
  /** Show desktop notification when a file is received via Coudrop. */
  coudropNotify?: boolean;
  /** User-configured folder where files received via Coudrop are saved. Empty = default. */
  coudropDownloadDir?: string;
  /** User-chosen companion name (empty until configured; resolves to DEFAULT_COMPANION_NAME). */
  companionName?: string;
  /** True once first-run companion naming is completed/skipped or migrated from an existing install. */
  companionSetupCompleted?: boolean;
  /** AI provider for « OK Coucou »: "local", "claude", or "codex". */
  voiceProvider?: "local" | "claude" | "codex";
  /** Preferred local runtime for « OK Coucou »: "" (auto), "ollama", "lmstudio", or "custom". */
  voiceLocalRuntime?: "" | "ollama" | "lmstudio" | "custom";
  /** Selected model ID for « OK Coucou » when `voiceProvider` is "local". */
  voiceLocalModel?: string;
  /** Opt-in extended capabilities for « OK Coucou ». */
  voiceCapabilities?: {
    filesGit: boolean;
    webFetch: boolean;
    browser: boolean;
    desktopUia: boolean;
    officeCom: boolean;
  };
  /** User-granted workspace folder roots for scoped files/git/Codex access. */
  voiceWorkspaceRoots?: string[];
  /** Optional allowlisted domains for browser/fetch tools. */
  voiceBrowserAllowedDomains?: string[];
  /** Allow Local AI models to use web_fetch / browser tools. */
  voiceLocalAllowWeb?: boolean;
  /** Optional explicit Python binary path for MCP sidecars. */
  voiceSidecarPython?: string;
  /** Execution mode for « OK Coucou »: "ask", "action", or "autonomous". */
  voiceExecutionMode?: "ask" | "action" | "autonomous";
  /** Opt-in Full PC Access consent & category policy for OK Coucou. */
  fullPcAccess?: {
    enabled: boolean;
    durationMode: "session" | "timed_15m" | "timed_1h" | "permanent";
    expiresAtMs: number | null;
    categories: {
      drives: boolean;
      userFolders: boolean;
      projects: boolean;
      customDirs: boolean;
      removableMedia: boolean;
      apps: boolean;
      documents: boolean;
    };
    customRoots: string[];
    confirmExternalWrites: boolean;
    confirmDestructive: boolean;
    allowCodeOutsideWorkspace: boolean;
  };
  /** Mochi on the desktop. Rust owns it: whatever the page sends back is ignored. */
  desktopMochi?: {
    onDesktop: boolean;
    spot: { x: number; y: number; space: string } | null;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  soundEnabled: true,
  soundVolume: 0.12,
  autoCloseInterval: 15,
  openOnHover: false,
  alertsFromAllPills: false,
  clickOpensWindow: false,
  showClock: false,
  closedIsland: "mochi",
  visibility: "smart",
  notchStyle: "notch",
  notchScale: 1.0,
  showBattery: true,
  showBatteryPercentage: true,
  smartNotch: true,
  absenceInterval: 180,
  activeIntegrations: [
    "integration_resend", "integration_n8n", "integration_vercel", "integration_github",
  ],
  mainPill: DEFAULT_MAIN_PILL,
  screen: "primary",
  autostart: false,
  hooksInstalled: false,
  model: "claude-opus-5",
  showPlanInNotch: false,
  showPlanInCompactIsland: false,
  planRelayInstalled: false,
  showCodexPlanInNotch: false,
  chatProvider: "anthropic",
  chatModels: {},
  chatSubscriptions: {},
  ollamaUrl: "",
  lmstudioUrl: "",
  customUrl: "",
  shortcuts: {},
  mochiOutfit: DEFAULT_OUTFIT,
  pillColors: {},
  language: "",
  coudropAutoOpen: false,
  coudropSound: true,
  coudropNotify: true,
  coudropDownloadDir: "",
  companionName: "",
  companionSetupCompleted: false,
  voiceProvider: "local",
  voiceLocalRuntime: "",
  voiceLocalModel: "",
  voiceCapabilities: {
    filesGit: false,
    webFetch: false,
    browser: false,
    desktopUia: false,
    officeCom: false,
  },
  voiceWorkspaceRoots: [],
  voiceBrowserAllowedDomains: [],
  voiceLocalAllowWeb: false,
  voiceSidecarPython: "",
  voiceExecutionMode: "action",
  fullPcAccess: {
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
    allowCodeOutsideWorkspace: true,
  },
  showTabCoudrop: true,
};

type Listener = () => void;

/** Live diffs kept per pill (oldest dropped first) — same cap as macOS. */
export const MAX_DIFFS_PER_PILL = 50;
/** A pill's diffs are forgotten after an hour without a new one, as on macOS. */
export const DIFF_TTL_MS = 3_600_000;

class AppState {
  mode: IslandMode = "hidden";
  view: IslandViewName = "overview";

  tasks: AgentTask[] = [];
  focusId: string | null = null;

  stateOverride: BotStateName | null = null;

  /** Cursor in logical screen pixels, origin top-left (like AppState.mousePosition). */
  mouse = { x: 0, y: 0 };
  /** Cursor relative to the island's top-left corner. */
  mouseInIsland = { x: 0, y: 0 };

  isPinned = false;
  paused = false;

  uploadProgress = 0;
  uploadDuration = 2.4;
  fileDragOver = false;
  /** The session pill a dragged file is over on the drop card (Mac dropSessionTarget). */
  dropSessionTarget: string | null = null;

  promptContext: PromptContext | null = null;
  droppedFile: { name: string; path: string } | null = null;
  chatPicking = false;
  noteMessage: string | null = null;
  searchResult: SearchResult | null = null;
  chatHistory: ChatMessage[] = [];
  pendingApproval: ApprovalInfo | null = null;
  /** Requests waiting in line when another card is already up (Mac ApprovalQueue). */
  approvalQueue: ApprovalInfo[] = [];
  /** The pill that was in front when the card came up; it comes back after. */
  focusBeforeApproval: string | null = null;

  integrations: Record<string, IntegrationInfo> = {};

  /** Claude's 5 h / weekly limits, from the status line (null until the first call). */
  planUsage: PlanUsage | null = null;
  /** Codex's limits, from `codex app-server` (null until it has answered). */
  codexPlanUsage: CodexPlanUsage | null = null;
  /** A plan card is open in place of the overview's left card. */
  showingPlanDetail = false;
  /** Which one: the Codex card rather than Claude's. */
  planDetailIsCodex = false;
  /** Per-pill file diffs, in order of reception. Steps carry their ids. */
  sessionDiffs = new Map<string, FileDiff[]>();
  private sessionDiffTimers = new Map<string, number>();
  /** Never reset, so an id can never point at a newer diff than the one tapped. */
  private nextDiffId = 0;
  /** Ctrl+↑ / Ctrl+↓: the highlighted row of the card's list (AppState.cardSelection). */
  cardSelection: number | null = null;
  /** Rows in the list on screen, 0 when there is none (AppState.cardItemCount). */
  cardItemCount = 0;
  /**
   * Mochi is out of the island — on the desktop, flying, or being dragged
   * there — so the island's own Mochi is hidden (AppState.mochiOnDesktop).
   */
  mochiOnDesktop = false;

  /** Outfit shown on Mochi while the pointer rests on a wardrobe button. */
  wardrobePreview: Outfit | null = null;

  // ── Coudrop / Vayli Drop State ───────────────────────────────────────────
  coudropPhase:
    | "idle"
    | "initializing"
    | "firewall_notice"
    | "waiting_qr"
    | "qr_ready"
    | "connected"
    | "receiving"
    | "completed"
    | "expired"
    | "cancelled"
    | "error" = "idle";
  coudropRemainingSeconds = 600;
  coudropQrSvg: string | null = null;
  coudropConnected: boolean = false;
  coudropConnectedDevice: string | null = null;
  coudropReceivedFiles: Array<{ name: string; path: string; size: number }> = [];
  coudropHistoryCleared: boolean = false;
  coudropLastReceivedFile: { name: string; path: string; size: number } | null = null;
  coudropProgress: { name: string; progress: number; bytesRead: number; totalBytes: number } | null = null;

  lastActivity = performance.now();

  /** True when the active foreground application window is maximized / fullscreen. */
  foregroundMaximized = false;
  foregroundApp: string | null = null;
  /** Target monitor logical width from Rust BootInfo (used for banner wrapping bounds). */
  screenWidth = 1920;

  settings: Settings = { ...DEFAULT_SETTINGS };

  /** Which pills this build offers depends on it (Claude Desktop is Windows only). */
  os: HostOs = HOST_OS;

  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Marks the UI dirty; the island re-renders on the next frame. */
  notify() {
    for (const fn of this.listeners) fn();
  }

  get focusTask(): AgentTask | null {
    return this.tasks.find((t) => t.id === this.focusId) ?? this.tasks[0] ?? null;
  }

  get effectiveState(): BotStateName {
    return this.stateOverride ?? this.focusTask?.state ?? "idle";
  }

  /** Spotify plays on a declared pill: Mochi dances (Linux; never on Windows yet). */
  get spotifyPlaying(): boolean {
    return musicPlaying(Spotify.state, sanitizeDeclared(this.settings, this.os).activeIntegrations);
  }

  /** Yandex Music plays on a declared pill: Mochi dances (Windows only). */
  get yandexMusicPlaying(): boolean {
    return yandexMusicPlaying(YandexMusic.state, sanitizeDeclared(this.settings, this.os).activeIntegrations);
  }

  get otherTasks(): AgentTask[] {
    return this.tasks.filter((t) => t.id !== this.focusId);
  }

  setFocus(id: string) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    this.focusId = id;
    this.showingPlanDetail = false;
    t.pillBadge = null;
    this.notify();
  }

  /**
   * A permission card or a question comes up: its pill comes to the front, and
   * the pill that was there is remembered (HookServer.focusBeforeApproval).
   */
  beginApproval(info: ApprovalInfo) {
    this.pendingApproval = info;
    this.isPinned = true;
    if (this.focusBeforeApproval == null) this.focusBeforeApproval = this.focusId;
    this.setFocus(info.pillId);
  }

  /**
   * The card has its answer, or is withdrawn: the session carries on, and the
   * pill you were on comes back — unless you moved to another one meanwhile.
   */
  endApproval() {
    const req = this.pendingApproval;
    if (!req) return;
    this.pendingApproval = null;
    this.isPinned = false;
    this.updateTask(req.pillId, "working");
    this.setPillBadge(req.pillId, null);

    // If another request is waiting in line, promote it next
    const next = this.approvalQueue.shift();
    if (next) {
      this.beginApproval(next);
      this.updateTask(next.pillId, next.questions ? "question" : "approval");
      this.notify();
      return;
    }

    const previous = this.focusBeforeApproval;
    this.focusBeforeApproval = null;
    if (previous && this.focusId === req.pillId && this.tasks.some((t) => t.id === previous)) {
      this.focusId = previous;
    }
    this.notify();
  }

  updateTask(id: string, state: BotStateName) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    t.state = state;
    this.notify();
  }

  appendStep(id: string, step: string) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    const newest = t.stepSeq ?? t.steps.length - 1;
    t.steps.push(step);
    if (t.steps.length > 20) t.steps.shift();
    t.stepIndex = t.steps.length - 1;
    t.stepSeq = newest + 1;
    this.notify();
  }

  setPillBadge(id: string, badge: PillBadge | null) {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return;
    t.pillBadge = badge;
    this.notify();
  }

  /** Stores a diff for a pill and returns its id (for the ticker step). */
  appendSessionDiff(pillId: string, diff: FileDiff): number {
    const id = this.nextDiffId++;
    const list = this.sessionDiffs.get(pillId) ?? [];
    list.push({ ...diff, id });
    while (list.length > MAX_DIFFS_PER_PILL) list.shift();
    this.sessionDiffs.set(pillId, list);
    // One timer per pill, re-armed on every diff — nothing polls.
    const prev = this.sessionDiffTimers.get(pillId);
    if (prev != null) window.clearTimeout(prev);
    this.sessionDiffTimers.set(
      pillId,
      window.setTimeout(() => this.clearSessionDiffs(pillId), DIFF_TTL_MS),
    );
    return id;
  }

  findDiff(pillId: string, id: number): FileDiff | null {
    return this.sessionDiffs.get(pillId)?.find((d) => d.id === id) ?? null;
  }

  clearSessionDiffs(pillId: string) {
    const timer = this.sessionDiffTimers.get(pillId);
    if (timer != null) window.clearTimeout(timer);
    this.sessionDiffTimers.delete(pillId);
    this.sessionDiffs.delete(pillId);
  }

  /** The always-on workspace pill, once the setting has been checked. */
  get mainPillId(): string {
    return sanitizeDeclared(this.settings, this.os).mainPill;
  }

  /**
   * True for a pill that stays when its session ends: the main pill and the
   * declared ones go back to idle instead of going away.
   */
  isKept(id: string): boolean {
    const d = sanitizeDeclared(this.settings, this.os);
    return id === d.mainPill || d.activeIntegrations.includes(id);
  }

  /**
   * Loads the catalog pills: the main pill always, the declared ones, and none
   * of the others — a pill that is mid-session stays until its session ends.
   * Safe to call any number of times. AppState.loadIntegrationTasks on macOS.
   */
  loadIntegrationTasks() {
    const d = sanitizeDeclared(this.settings, this.os);
    this.settings.mainPill = d.mainPill;
    this.settings.activeIntegrations = d.activeIntegrations;
    for (const def of availablePills(this.os)) {
      const shouldLoad = def.id === d.mainPill || d.activeIntegrations.includes(def.id);
      const idx = this.tasks.findIndex((t) => t.id === def.id);
      if (shouldLoad && idx < 0) this.tasks.push(taskFor(def, this.settings.pillColors));
      const busy = idx >= 0 && (this.tasks[idx].state !== "idle" || this.tasks[idx].steps.length > 0);
      if (!shouldLoad && idx >= 0 && !busy) this.tasks.splice(idx, 1);
    }
    // A colour picked in Settings reaches the pills that are already up.
    for (const t of this.tasks) {
      const def = pillDefinition(t.id);
      if (def) t.color = pillColor(def.id, def.color, this.settings.pillColors);
    }
    this.tasks = orderPills(this.tasks, d.mainPill);
    if (!this.focusId || !this.tasks.some((t) => t.id === this.focusId)) this.focusId = d.mainPill;
    this.notify();
  }

  /**
   * A session is over. The main and declared pills are put back as they were;
   * any other pill goes away (AppState.removeTask on macOS).
   */
  removeTask(id: string) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return;
    if (this.isKept(id)) {
      const t = this.tasks[idx];
      t.state = "idle";
      t.steps = [];
      t.stepIndex = 0;
      delete t.stepSeq;
      t.pillBadge = null;
      t.finalLine = null;
      const def = pillDefinition(id);
      if (def) t.name = def.name;
      this.clearSessionDiffs(id);
      this.notify();
      return;
    }
    this.tasks.splice(idx, 1);
    this.clearSessionDiffs(id);
    if (this.focusId === id) this.focusId = this.tasks[0]?.id ?? this.mainPillId;
    this.notify();
  }

  /**
   * Creates the pill of a tagged agent on its first event; no-op if it exists.
   * Inserted right after the main pill so it is in the visible slice(0,4). A
   * catalog agent wears its catalog colour, as on macOS.
   */
  upsertExternalAgent(id: string, name: string, color: string) {
    if (this.tasks.some((t) => t.id === id)) return;
    const def = pillDefinition(id);
    this.insertAfterMain({
      id, name, color: def ? pillColor(def.id, def.color, this.settings.pillColors) : color,
      state: "idle", stepIndex: 0, steps: [],
      source: "agent", isIntegration: false,
    });
  }

  /**
   * The pill a Claude Code session belongs to (VS Code or Cursor). It is made
   * for the session when it is neither the main pill nor declared, as
   * upsertWorkspaceTask does on macOS.
   */
  upsertWorkspacePill(id: string, name: string, cwd: string): AgentTask | null {
    let t = this.tasks.find((x) => x.id === id);
    if (!t) {
      const def = pillDefinition(id);
      if (!def) return null;
      t = taskFor(def, this.settings.pillColors, name);
      this.insertAfterMain(t);
    }
    t.name = name;
    if (cwd) t.sessionCwd = cwd;
    return t;
  }

  private insertAfterMain(t: AgentTask) {
    const at = this.tasks.findIndex((x) => x.id === this.mainPillId) + 1;
    this.tasks.splice(at, 0, t);
    if (!this.focusId) this.focusId = t.id;
    this.notify();
  }

  /** Declares or undeclares a pill (max 4 next to the main one). */
  toggleIntegration(id: string) {
    const next = toggleDeclared(sanitizeDeclared(this.settings, this.os), id, this.os);
    if (!next) return;
    this.settings.activeIntegrations = next;
    if (!next.includes(id) && this.focusId === id) this.focusId = this.mainPillId;
    this.loadIntegrationTasks();
  }

  get companionName(): string {
    return resolveCompanionName(this.settings);
  }

  /**
   * What the island opens on. A card waiting for an answer comes first, so
   * reopening a folded island shows it again (Mac #117, #290).
   */
  defaultView(): IslandViewName {
    if (this.pendingApproval) return this.pendingApproval.questions ? "question" : "approval";
    return this.tasks.length === 0 ? "empty" : "overview";
  }
}

export const State = new AppState();

export function companionName(): string {
  return State.companionName;
}
