// Thin wrapper over the Tauri commands/events. Every call is a no-op when the
// page is opened in a plain browser, so the island can be iterated on with
// `npm run dev` alone.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { DEFAULT_SETTINGS, type Settings } from "./state";
import type { RecapHistory, RecapPrefs } from "../recap/summary";
import type { SpotifyState } from "./spotify";
import type { YandexMusicState } from "./yandex-music";
import type { UpdateStatus } from "./update";
import type { WaIslandView, WaSettingsView, WaTestResult } from "./whatsapp";

export const IS_TAURI =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!IS_TAURI) return null;
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.error(`[coucou] ${cmd} failed`, err);
    return null;
  }
}

export interface BootInfo {
  settings: Settings;
  /** Logical screen rect of the monitor the island lives on. */
  screen: { x: number; y: number; width: number; height: number; scale: number };
  version: string;
  hookPath: string;
  /** False where the OS has no global cursor (Wayland): see Island.followPageCursor. */
  cursorPoll: boolean;
  /** GNOME's top panel height, logical px (0 elsewhere): see Island.setTopPanel. */
  topPanel?: number;
  battery: BatteryStatusDto;
}

/** The phone link (src-tauri/src/phone_link): how it is, never its secrets. */
export interface PhoneLinkStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  host: string;
  name: string;
  clients: number;
  error: string | null;
  /** The relay connection ("Away from home Wi-Fi"). */
  relayState: PhoneRelayState;
}

export type PhoneRelayState = "off" | "connecting" | "waiting" | "linked" | "accessRefused" | "unreachable" | "roomTaken" | "tooMany";

/** The relay switch and address. The access key is write-only: only whether one is stored comes back. */
export interface PhoneRelayStatus {
  enabled: boolean;
  url: string;
  hasAccess: boolean;
  state: PhoneRelayState;
  /** The relay settings are shown: for testers (COUCOU_RELAY_SETTINGS=1), or when a relay is already on. */
  shown: boolean;
}

export interface VayliDropDevice {
  connected: boolean;
  name: string;
  canDrop: boolean;
}

/** Coudrop local P2P session info */
export interface CoudropSessionInfo {
  active: boolean;
  token: string;
  port: number;
  host: string;
  url: string;
  qrSvg: string;
  computerName: string;
  remainingSeconds: number;
  connectedDevice: string | null;
}

export interface CoudropReceivedFile {
  name: string;
  path: string;
  size: number;
}

export interface CoudropProgress {
  transferId?: string;
  name: string;
  bytesRead: number;
  totalBytes: number;
  progress: number;
  speedBytesPerSec?: number;
  timeRemainingSeconds?: number;
  direction?: "send" | "receive";
  isPaused?: boolean;
}

export interface ActiveTransferInfo {
  id: string;
  direction: "send" | "receive";
  name: string;
  totalBytes: number;
  bytesTransferred: number;
  progress: number;
  speedBytesPerSec: number;
  timeRemainingSeconds?: number;
  isPaused: boolean;
  status: string;
}

export interface CoudropBatchFileEntry {
  transferId: string;
  batchId: string;
  index: number;
  total: number;
  name: string;
  path: string;
  size: number;
  mimeType: string;
  status: "queued" | "transferring" | "initializing" | "connecting" | "paused" | "resuming" | "verifying" | "completed" | "failed" | "cancelled";
  bytesTransferred: number;
  error?: string | null;
  sha256?: string | null;
}

export interface CoudropBatchSummary {
  batchId: string;
  direction: "send" | "receive";
  totalFiles: number;
  queuedFiles: number;
  transferringFiles: number;
  completedFiles: number;
  failedFiles: number;
  cancelledFiles: number;
  totalBytes: number;
  transferredBytes: number;
  status: "active" | "completed" | "partial_failure" | "failed" | "cancelled";
  files: CoudropBatchFileEntry[];
}

export interface FileShelfItemInfo {
  path: string;
  name: string;
  size: number;
  exists: boolean;
  extension: string;
}

export interface ClipboardItem {
  id: string;
  kind: "text" | "image" | "link";
  content: string;
  preview: string;
  imagePath?: string;
  imageWidth?: number;
  imageHeight?: number;
  wordCount?: number;
  charCount?: number;
  pinned: boolean;
  createdAt: number;
  lastCopiedAt: number;
  hash: string;
  sourceApp?: string;
}

export interface ClipboardHistory {
  items: ClipboardItem[];
}

export interface ImageDataResult {
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  format: string;
}

/** Session details for the phone: the switch (off by default). */
export interface PhoneDetailsStatus {
  enabled: boolean;
}

/** Starting a Claude Code session from the phone: the switch (off by default). */
export interface PhoneLaunchStatus {
  enabled: boolean;
}

/** Chat from the phone: the switch and the models the phone may use ("provider/model"). */
export interface PhoneChatStatus {
  enabled: boolean;
  models: string[];
}

/** What the settings window shows to pair a phone. Only the settings window may ask. */
export interface PhoneLinkPairing {
  link: string;
  qrSvg: string;
  host: string;
  port: number;
  name: string;
  /** The relay's host when this link also carries the relay fields. */
  relay: string | null;
}

/** One session as the phone sees it; Rust stamps `updatedAt`. */
export interface PhoneLinkSession {
  pillId: string;
  agent: string;
  state: string;
  statusText: string;
  stepIndex: number;
  stepCount: number;
  /** Details, for a phone that has the capability (the user's switch). */
  steps?: string[];
  finalLine?: string;
  /** A folder name, never a path. */
  project?: string;
  color?: string;
  /** The files this session changed, for a phone that has `diffs` (Rust cuts them to a name and a count). */
  files?: PhoneLinkFile[];
}

export interface PhoneLinkFile {
  id: number;
  /** A file name; Rust keeps only its last segment. */
  name: string;
  added: number;
  removed: number;
  tooLarge?: boolean;
  isNew?: boolean;
}

/** One file's diff for the phone that asked: lines as [kind, text], kind "+", "-", " " or "@" (a hunk's first line). */
export interface PhoneLinkDiff {
  pillId: string;
  fileId: number;
  name: string;
  added: number;
  removed: number;
  tooLarge: boolean;
  gone: boolean;
  lines: [string, string][];
}

/** One plan window for the phone: used percentage (as the island has it) and when it resets (epoch ms). */
export interface PhoneLinkWindow {
  usedPct: number;
  resetsAt: number;
}

export interface PhoneLinkPlan {
  fiveHour?: PhoneLinkWindow;
  sevenDay?: PhoneLinkWindow;
  resetCredits?: number;
  planType?: string;
  updatedAt: number;
}

export interface PhoneLinkUsage {
  claude: PhoneLinkPlan | null;
  codex: PhoneLinkPlan | null;
}

/**
 * Last week's recap as the phone gets it: counts, the week's Monday and the busiest agent's name (cap `recap`). The project is a folder name that
 * Rust sends only to a phone that also may see session details. A week with no session is not sent: all zero clears the phone's card.
 */
export interface PhoneLinkRecap {
  /** The Monday that starts the week, YYYY-MM-DD (local). */
  week: string;
  minutes: number;
  sessions: number;
  files: number;
  linesAdded: number;
  linesRemoved: number;
  commands: number;
  allowed: number;
  denied: number;
  topAgent?: string;
  topProject?: string;
}

/** What one service pill says, for a phone whose user allowed it (Rust cuts every text to size). */
export interface PhoneLinkService {
  id: string;
  title: string;
  headline: string;
  reason?: string;
  items: { label: string; detail: string }[];
}

export interface PhoneLinkRoomFrame {
  id: string;
  value: string;
  label: string;
  dot?: "green" | "red";
}

export interface PhoneLinkRoomSnapshot {
  minutes: number;
  allowed: number;
  denied: number;
  streak: number;
  weather: string;
  deploysToday: string;
  connectedTools: string[];
  frames: PhoneLinkRoomFrame[];
}

export interface PhoneServicesStatus {
  /** The services allowed for the phone. */
  services: string[];
}

export interface PhoneUsageStatus {
  enabled: boolean;
}

export interface PhoneRecapStatus {
  enabled: boolean;
}

export interface PhoneDiffsStatus {
  enabled: boolean;
}

export interface PhoneLinkApproval {
  requestId: string;
  sessionId: string;
  pillId: string;
  tool: string;
  command: string;
}

/** The question Claude Code is waiting on, for a phone that may answer it (phone_link/hub.rs). */
export interface PhoneLinkQuestion {
  requestId: string;
  sessionId: string;
  pillId: string;
  questions: { question: string; options: { label: string; description: string }[]; multiSelect: boolean }[];
}

export interface PhoneAnswersStatus {
  enabled: boolean;
}

export const Bridge = {
  boot: async (): Promise<BootInfo | null> => {
    if (!IS_TAURI) {
      let storedSettings: Settings = { ...DEFAULT_SETTINGS };
      try {
        const raw = localStorage.getItem("coucou_settings");
        if (raw) storedSettings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      } catch {}
      return {
        settings: storedSettings,
        screen: { x: 0, y: 0, width: window.innerWidth || 1920, height: window.innerHeight || 1080, scale: window.devicePixelRatio || 1 },
        version: "0.7.0",
        hookPath: "",
        cursorPoll: false,
        battery: {
          hasBattery: true,
          level: 0.8,
          percent: 80,
          charging: true,
          acConnected: true,
          timeRemainingSeconds: undefined,
        },
      };
    }
    return call<BootInfo>("boot");
  },
  /** The system's languages as the webview sees them, for Rust's own texts (i18n.rs). */
  setSystemLanguages: (languages: string[]) => call<void>("set_system_languages", { languages }),

  saveSettings: async (settings: Settings): Promise<void | null> => {
    if (!IS_TAURI) {
      try {
        localStorage.setItem("coucou_settings", JSON.stringify(settings));
      } catch {}
      return null;
    }
    return call<void>("save_settings", { settings });
  },

  /** Shrink the window down to the invisible wake strip (hidden) or back to full. */
  /** Folds the window to `width`×`height` (the closed island) or grows it back to the panel. */
  setCollapsed: (collapsed: boolean, width?: number, height?: number) =>
    call<void>("set_collapsed", { collapsed, width: width ?? null, height: height ?? null }),

  /**
   * Pushes the island shape in window coordinates. Rust flips click-through from
   * its own cursor poll, so the flag is never a frame behind a click.
   */
  setIslandRect: (x: number, y: number, width: number, height: number) =>
    call<void>("set_island_rect", { x, y, width, height }),

  /** Notifies native host that renderer DOM, intro, and first transparent frame are painted. */
  islandReady: () => call<void>("island_ready"),

  /** Give the window keyboard focus (chat field) and take it away again. */
  focusWindow: (focused: boolean) => call<void>("focus_window", { focused }),
  /** A keyboard shortcut opened the island: it keeps the keyboard until it folds. */
  grabKeyboard: () => call<void>("grab_keyboard"),

  reposition: () => call<void>("reposition"),
  fitZoom: (dpr: number) => call<boolean>("fit_zoom", { dpr }),

  /** Displays the island can be pinned to: `key` is what `settings.screen` stores. */
  listMonitors: () => call<{ key: string; label: string }[]>("list_monitors"),

  openUrl: (url: string) => call<void>("open_url", { url }),
  /** Opens a GitLab link only when it belongs to the configured instance. */
  openGitLabUrl: (url: string) => call<void>("open_gitlab_url", { url }),
  /** Opens the configured Gitea instance without exposing its URL to the page. */
  openGitea: () => call<void>("open_gitea"),
  /** Opens a Gitea link only if it belongs to the configured instance. */
  openGiteaUrl: (url: string) => call<void>("open_gitea_url", { url }),

  /** Which of these sounds have a file of the user's own in the sounds folder. */
  customSounds: (names: readonly string[]) => call<string[]>("custom_sounds", { names }),
  /** The user's file for one sound, as raw bytes. */
  customSound: (name: string) => call<ArrayBuffer>("custom_sound", { name }),
  revealSoundsFolder: () => call<void>("reveal_sounds_folder"),
  /** Tells the island to read the sounds folder again ("sounds-changed"). */
  reloadSounds: () => call<void>("reload_sounds"),

  /** Whole-screen screenshot, copied to clipboard (#7578fa6). */
  quickScreenshot: () => call<void>("quick_screenshot"),

  /** "Open terminal" → opens the folder in VS Code when `code` is on PATH. */
  openInVSCode: (path: string | null) => call<boolean>("open_in_vscode", { path }),

  /**
   * "Open terminal": the window the session runs in when Rust found it
   * (Windows; Linux on X11 and KDE Plasma), else the folder in VS Code.
   */
  openSession: (sessionId: string | null, path: string | null) =>
    call<boolean>("open_session", { sessionId, path }),

  /** The Claude desktop app, for the Claude Desktop pill (Windows only). */
  openClaudeDesktop: () => call<boolean>("open_claude_desktop"),

  /**
   * A new Claude Code session: the user's terminal in `folder`, running
   * Claude Code with the prompt (src-tauri/src/launch.rs). False when it couldn't.
   */
  launchSession: (folder: string, prompt: string) => call<boolean>("launch_session", { folder, prompt }),

  /** The system's folder picker, `start` open in it; null when cancelled. */
  pickFolder: (start: string | null) => call<string | null>("pick_folder", { start }),

  /**
   * A file dropped on a session: its window comes forward and the paths are
   * pasted into it. "pasted", "copied" (on the clipboard only) or "failed".
   */
  dropIntoSession: (sessionId: string, path: string | null, paths: string[]) =>
    call<"pasted" | "copied" | "failed">("drop_into_session", { sessionId, path, paths }),

  /** The diff card's ↗: an existing file, in VS Code; never launched by its type. */
  openFileInVSCode: (path: string) => call<boolean>("open_file_in_vscode", { path }),

  quit: () => call<void>("quit_app"),

  openSettingsWindow: (page?: string) => {
    if (!IS_TAURI) {
      const url = `/settings.html${page ? `#${page}` : ""}`;
      try {
        const w = window.open(url, "_blank");
        if (!w || w.closed || typeof w.closed === "undefined") {
          window.location.href = url;
        }
      } catch {
        window.location.href = url;
      }
      return Promise.resolve(null);
    }
    return call<void>("open_settings_window", { page: page ?? null });
  },

  targetHubPage: () => call<string>("target_hub_page"),

  /** Writes to %LOCALAPPDATA%\Coucou\coucou.log, next to the Rust lines. */
  log: (message: string) => call<void>("log_line", { message }),

  // ── Claude Code hooks ─────────────────────────────────────────────────────
  hooksStatus: () => call<HookStatus>("hooks_status"),
  /** Pill ID → whether that agent's hooks reach Coucou (read-only, Mac #183). */
  agentHooksStatus: () => call<Record<string, boolean>>("agent_hooks_status"),
  /** Diff to show before anything is written. `install: false` previews removal. */
  hooksPreview: (install: boolean) => callOrThrow<HookPreview>("hooks_preview", { install }),
  /**
   * Writes ~/.claude/settings.json — only ever after an explicit click, and only
   * when the file still matches the preview the user looked at.
   */
  hooksApply: (install: boolean, fingerprint: string) =>
    callOrThrow<string>("hooks_apply", { install, fingerprint }),

  // ── Other agents (Gemini CLI, Codex, Cursor…) ─────────────────────────────
  agentHooksList: () => call<AgentHookStatus[]>("agent_hooks_list"),
  /** Diff to show before anything is written. `install: false` previews removal. */
  agentHooksPreview: (agent: string, install: boolean) =>
    callOrThrow<AgentHookPlan>("agent_hooks_preview", { agent, install }),
  /**
   * Writes the agent's config — only ever after an explicit click, and only when
   * it still matches the preview the user looked at. Returns the backups taken.
   */
  agentHooksApply: (agent: string, install: boolean, fingerprint: string) =>
    callOrThrow<string>("agent_hooks_apply", { agent, install, fingerprint }),
  /** Settings → Agents → Antigravity → Approve commands from the notch, and whether its hooks can wait. */
  agyApprovalsStatus: () => call<AgyApprovalsStatus>("agy_approvals_status"),
  /** Off by default; only from the switch in Settings. */
  agyApprovalsSetEnabled: (enabled: boolean) =>
    callOrThrow<AgyApprovalsStatus>("agy_approvals_set_enabled", { enabled }),
  // ── Plan usage: the status line relay, installed apart from the hooks ──────
  /** Diff of the status line change. `install: false` previews taking the relay out. */
  statusLinePreview: (install: boolean) => callOrThrow<HookPreview>("status_line_preview", { install }),
  /** Same rules as hooksApply: an explicit click, and only for the diff that was shown. */
  statusLineApply: (install: boolean, fingerprint: string) =>
    callOrThrow<string>("status_line_apply", { install, fingerprint }),
  /**
   * Asks the Codex CLI (`codex app-server`) for its plan limits, as Codex's
   * /status does. The raw `account/rateLimits/read` result, or null when Codex
   * is missing, not signed in or slow (15 s).
   */
  codexPlanUsage: () => call<unknown>("codex_plan_usage"),

  approvalDecision: (requestId: string, decision: "allow" | "deny") =>
    call<void>("approval_decision", { requestId, decision }),
  /** "The card is up" — until this lands the relay only waits a moment. */
  approvalAck: (requestId: string) => call<void>("approval_ack", { requestId }),
  /** Answers a question Claude Code asked: question text → chosen label. */
  approvalAnswer: (requestId: string, answers: Record<string, string | string[]>) =>
    call<void>("approval_answer", { requestId, answers }),

  /** "Nobody can act on this" — Claude Code asks in the terminal right away. */
  approvalDecline: (requestId: string) => call<void>("approval_decline", { requestId }),

  // ── Phone link (Coucou for Android) ───────────────────────────────────────
  phoneLinkStatus: () => call<PhoneLinkStatus>("phone_link_status"),
  /** Only ever from the switch in Settings. Throws with the reason if it cannot start. */
  phoneLinkSetEnabled: (enabled: boolean) => callOrThrow<PhoneLinkStatus>("phone_link_set_enabled", { enabled }),
  phoneLinkPairing: () => callOrThrow<PhoneLinkPairing>("phone_link_pairing"),
  /** A new code: the phone that had the old one is disconnected. */
  phoneLinkNewPairing: () => callOrThrow<PhoneLinkPairing>("phone_link_new_pairing"),
  phoneDetailsStatus: () => call<PhoneDetailsStatus>("phone_details_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneDetailsSetEnabled: (enabled: boolean) => callOrThrow<PhoneDetailsStatus>("phone_details_set_enabled", { enabled }),
  phoneAnswersStatus: () => call<PhoneAnswersStatus>("phone_answers_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneAnswersSetEnabled: (enabled: boolean) => callOrThrow<PhoneAnswersStatus>("phone_answers_set_enabled", { enabled }),
  phoneDiffsStatus: () => call<PhoneDiffsStatus>("phone_diffs_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneDiffsSetEnabled: (enabled: boolean) => callOrThrow<PhoneDiffsStatus>("phone_diffs_set_enabled", { enabled }),
  /** The answer to a phone's request for a file's diff (the "phone-link-getdiff" event); `conn` says which phone. */
  phoneLinkSendDiff: (conn: number, diff: PhoneLinkDiff) => call<void>("phone_link_send_diff", { conn, diff }),
  phoneServicesStatus: () => call<PhoneServicesStatus>("phone_services_status"),
  /** None by default; only from the ticks in Settings. Phones are reconnected so they learn about it. */
  phoneServicesSet: (services: string[]) => callOrThrow<PhoneServicesStatus>("phone_services_set", { services }),
  phoneLinkPublishServices: (services: PhoneLinkService[]) => call<void>("phone_link_publish_services", { services }),
  phoneRelayStatus: () => call<PhoneRelayStatus>("phone_relay_status"),
  /** Off by default; needs a valid wss:// address and a stored access key. */
  phoneRelaySet: (enabled: boolean, url: string) => callOrThrow<PhoneRelayStatus>("phone_relay_set", { enabled, url }),
  /** Write-only: stored in the OS keystore, never sent back. An empty value clears it. */
  phoneRelaySetAccess: (access: string) => callOrThrow<PhoneRelayStatus>("phone_relay_set_access", { access }),
  phoneUsageStatus: () => call<PhoneUsageStatus>("phone_usage_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneUsageSetEnabled: (enabled: boolean) => callOrThrow<PhoneUsageStatus>("phone_usage_set_enabled", { enabled }),
  phoneLinkPublishUsage: (usage: PhoneLinkUsage) => call<void>("phone_link_publish_usage", { usage }),
  phoneRecapStatus: () => call<PhoneRecapStatus>("phone_recap_status"),
  phoneRecapSetEnabled: (enabled: boolean) => callOrThrow<PhoneRecapStatus>("phone_recap_set_enabled", { enabled }),
  phoneLinkPublishRecap: (recap: PhoneLinkRecap | null) => call<void>("phone_link_publish_recap", { recap: recap ?? {} }),
  phoneLaunchStatus: () => call<PhoneLaunchStatus>("phone_launch_status"),
  /** "Let the phone start Claude Code sessions" (settings window only). */
  phoneLaunchSetEnabled: (enabled: boolean) => callOrThrow<PhoneLaunchStatus>("phone_launch_set_enabled", { enabled }),
  /** The island's projects, as paths: Rust tells a phone their folder names only, and keeps the paths. */
  phoneLinkPublishProjects: (projects: string[]) => call<void>("phone_link_publish_projects", { projects }),
  phoneChatStatus: () => call<PhoneChatStatus>("phone_chat_status"),
  /** Off by default; only from the switch in Settings. Phones are reconnected so they learn about it. */
  phoneChatSetEnabled: (enabled: boolean) => callOrThrow<PhoneChatStatus>("phone_chat_set_enabled", { enabled }),
  phoneChatSetModels: (models: string[]) => callOrThrow<PhoneChatStatus>("phone_chat_set_models", { models }),
  phoneLinkPublish: (sessions: PhoneLinkSession[], approval: PhoneLinkApproval | null) =>
    call<void>("phone_link_publish", { sessions, approval }),
  phoneLinkPublishQuestion: (question: PhoneLinkQuestion | null) => call<void>("phone_link_publish_question", { question }),
  /** What Mochi wears ("auto", an outfit, or "skin:<id>"), for phones that asked for it. */
  phoneLinkPublishPrefs: (outfit: string) => call<void>("phone_link_publish_prefs", { outfit }),
  phoneLinkPublishRoom: (room: PhoneLinkRoomSnapshot) => call<void>("phone_link_publish_room", { room }),

  // ── Coudrop / Vayli Drop (Zero-QR Local File Transfer) ────────────────────
  coudropGetDevice: () => call<VayliDropDevice>("coudrop_get_device"),
  coudropSendFiles: (paths: string[]) => callOrThrow<void>("coudrop_send_files", { paths }),
  coudropCancelSend: () => call<void>("coudrop_cancel_send"),
  coudropCancelBatch: (batchId?: string) => call<void>("coudrop_cancel_batch", { batchId: batchId ?? null }),
  coudropGetActiveBatch: () => call<CoudropBatchSummary | null>("coudrop_get_active_batch"),
  coudropPauseTransfer: (transferId?: string) => call<void>("coudrop_pause_transfer", { transferId: transferId ?? null }),
  coudropResumeTransfer: (transferId?: string) => call<void>("coudrop_resume_transfer", { transferId: transferId ?? null }),
  coudropCancelTransfer: (transferId?: string) => call<void>("coudrop_cancel_transfer", { transferId: transferId ?? null }),
  coudropGetActiveTransfer: () => call<ActiveTransferInfo | null>("coudrop_get_active_transfer"),
  coudropGetHistory: () => call<CoudropReceivedFile[]>("coudrop_get_history"),
  coudropStartReceive: () => callOrThrow<CoudropSessionInfo>("coudrop_start_receive"),
  coudropCancel: () => call<void>("coudrop_cancel"),
  coudropStatus: () => call<CoudropSessionInfo | null>("coudrop_status"),
  coudropOpenFolder: () => call<void>("coudrop_open_folder"),
  coudropPickDownloadDir: () => call<string | null>("coudrop_pick_download_dir"),
  coudropSetDownloadDir: (path: string) => call<void>("coudrop_set_download_dir", { path }),
  coudropGetDownloadDir: () => call<string>("coudrop_get_download_dir"),
  coudropPickFiles: () => call<string[]>("coudrop_pick_files"),
  coudropOpenFile: (path: string) => call<void>("coudrop_open_file", { path }),
  coudropStageSendFiles: (paths: string[]) => call<string[]>("coudrop_stage_send_files", { paths }),

  // ── Coucou Clipboard ───────────────────────────────────────────────────────
  clipboardGetHistory: () => call<ClipboardHistory>("clipboard_get_history"),
  clipboardCopyItem: (id: string) => call<{ ok: boolean }>("clipboard_copy_item", { id }),
  clipboardPinItem: (id: string, pinned: boolean) => call<boolean>("clipboard_pin_item", { id, pinned }),
  clipboardDeleteItem: (id: string) => call<boolean>("clipboard_delete_item", { id }),
  clipboardClearHistory: () => call<void>("clipboard_clear_history"),
  clipboardSetMonitoring: (enabled: boolean) => call<void>("clipboard_set_monitoring", { enabled }),
  clipboardIsMonitoring: () => call<boolean>("clipboard_is_monitoring"),
  clipboardGetImageData: (id: string) => call<ImageDataResult | null>("clipboard_get_image_data", { id }),

  // ── File Shelf (Desk) ──────────────────────────────────────────────────────
  fileshelfPickFiles: () => call<string[]>("fileshelf_pick_files"),
  fileshelfOpenFile: (path: string) => call<void>("fileshelf_open_file", { path }),
  fileshelfRevealFile: (path: string) => call<void>("fileshelf_reveal_file", { path }),
  fileshelfGetFileInfo: (paths: string[]) => call<FileShelfItemInfo[]>("fileshelf_get_file_info", { paths }),

  // ── Chat, files, secrets ──────────────────────────────────────────────────
  /** One chat turn. The API key and any file bytes never leave Rust. */
  chatSend: (query: string, context: ChatContext | null, mail = false) =>
    callOrThrow<{ text: string }>("chat_send", { query, context, mail }),
  chatReset: () => call<void>("chat_reset"),
  /**
   * The models a provider offers, for the picker in the chat view. Rust asks
   * the provider only when it has a key (or a server address).
   */
  chatModels: (provider: string) => callOrThrow<ModelInfo[]>("chat_models", { provider }),
  claudeApiModels: () => callOrThrow<ModelInfo[]>("claude_api_models"),
  /** Settings → Local models → Connect: does the server answer, and with which models? */
  /** The custom server's key, bound to the address it is entered for. */
  localSetKey: (url: string, key: string) => call<void>("local_set_key", { url, key }),

  localConnect: (provider: "ollama" | "lmstudio" | "custom", url: string) =>
    callOrThrow<LocalServer>("local_connect", { provider, url }),
  /** Copies a dropped file into the inbox. */
  ingestFile: (path: string) => callOrThrow<DroppedFile>("ingest_file", { path }),
  /** Only ever tells you whether a key exists — never its value. */
  secretPresent: (key: string) => call<boolean>("secret_present", { key }),
  /** The user's own skin files (<config>/skins/*.json), as text. */
  userSkins: () => call<string[]>("user_skins"),
  /** Opens the user's skins folder in the file manager. */
  openSkinsFolder: () => call<void>("open_skins_folder"),
  /** Whether Claude can answer: the API key, or else the user's own Claude Code. */
  claudeReady: () => call<boolean>("claude_ready"),
  /** Settings → Chat → Your AI subscriptions: each switch and whether its tool is installed. */
  subscriptionStatus: () => call<SubscriptionStatus[]>("subscription_status"),
  /** Moves a switch; returns the rows as they are now. */
  subscriptionSet: (provider: string, on: boolean) =>
    call<SubscriptionStatus[]>("subscription_set", { provider, on }),
  /** Whether a provider can answer with this key: Claude Code stands in for a missing Anthropic one. */
  keyReady: (key: string) =>
    key === "anthropic-api-key" ? call<boolean>("claude_ready") : call<boolean>("secret_present", { key }),
  secretSet: (key: string, value: string) => callOrThrow<void>("secret_set", { key, value }),
  secretClear: (key: string) => callOrThrow<void>("secret_clear", { key }),

  // ── Integrations ──────────────────────────────────────────────────────────
  refreshIntegration: (id: string) => call<void>("refresh_integration", { id }),
  /** The GitHub card is on screen: refetch that part if it is stale. */
  githubRefresh: (section: "pulse" | "activity") => call<void>("github_refresh", { section }),
  /** Opens the configured n8n instance in the browser. */
  openN8n: () => call<void>("open_n8n"),

  /** Tray → Pause. Stops the integration pollers, not just the island. */
  setPaused: (paused: boolean) => call<void>("set_paused", { paused }),

  // ── Global shortcuts ──────────────────────────────────────────────────────
  /** How each global shortcut went when Rust last registered them. */
  shortcutsStatus: () => call<ShortcutsReport>("shortcuts_status"),
  /** Lets go of every global shortcut while Settings records a new one. */
  shortcutsSuspend: (suspended: boolean) => call<void>("shortcuts_suspend", { suspended }),

  // ── Weekly recap ──────────────────────────────────────────────────────────
  /** Turns and decisions from `since` (Unix seconds) on, plus the recap prefs. */
  recapHistory: (since: number) => call<RecapHistory>("recap_history", { since: Math.floor(since) }),
  recapPrefs: () => call<RecapPrefs>("recap_prefs"),
  recapSetEnabled: (enabled: boolean) => call<void>("recap_set_enabled", { enabled }),
  recapSetHideProjects: (hide: boolean) => call<void>("recap_set_hide_projects", { hide }),
  /** `week` is the Monday (YYYY-MM-DD) the recap opened on its own for. */
  recapMarkShown: (week: string) => call<void>("recap_mark_shown", { week }),
  recapClear: () => call<void>("recap_clear"),
  /** Writes the PNG (a data URL) into Pictures or Downloads; returns its path. */
  recapSavePng: (data: string, week: string) => callOrThrow<string>("recap_save_png", { data, week }),
  /** Opens the folder of the image saved last. */
  recapRevealSaved: () => call<void>("recap_reveal_saved"),

  // ── Mochi on the desktop (src-tauri/src/desktop.rs) ───────────────────────
  desktopInfo: () => call<DesktopInfo>("desktop_mochi_info"),
  /** Dragged out of the island: (x, y) is the pointer in island-window coordinates. */
  desktopPickUp: (x: number, y: number) => call<boolean>("desktop_mochi_pick_up", { x, y }),
  /** Linux: the pointer moved during that drag (Windows carries him from Rust). */
  desktopCarry: (x: number, y: number) => call<void>("desktop_mochi_carry", { x, y }),
  desktopCarryEnd: (x: number, y: number) => call<void>("desktop_mochi_carry_end", { x, y }),
  /** A drag started on the desktop Mochi; resolves to his top-left corner. */
  desktopDragBegin: () => call<[number, number] | null>("desktop_mochi_drag_begin"),
  /** X11: top-left corner, physical pixels. */
  desktopDragMove: (x: number, y: number) => call<void>("desktop_mochi_drag_move", { x, y }),
  desktopDragEnd: (x: number, y: number) => call<void>("desktop_mochi_drag_end", { x, y }),
  /** From the island to his spot. False: no spot on any connected display.
   *  `anywhere`: the first-visit corner then, rather than staying home. */
  desktopFlyOut: (anywhere = false) => call<boolean>("desktop_mochi_fly_out", { anywhere }),
  /** To the island, then hidden. `forget`: he lives in the island again. */
  desktopFlyHome: (forget: boolean) => call<boolean>("desktop_mochi_fly_home", { forget }),
  /** Asleep, the cursor poll stops. */
  desktopSetAsleep: (asleep: boolean) => call<void>("desktop_mochi_set_asleep", { asleep }),

  // ── Spotify (src-tauri/src/spotify.rs) ────────────────────────────────────
  /** Reads the player again (the card came on screen) and reports it. */
  spotifyRefresh: () => call<SpotifyState | null>("spotify_refresh"),
  /** True when Spotify took it. `value`: seconds for seek, 0/1 for shuffle and repeat, 0…100 for volume. */
  spotifyControl: (action: SpotifyAction, value?: number) =>
    call<boolean>("spotify_control", { action, value: value ?? null }),
  /** Brings Spotify forward or starts it; without it, its download page. */
  spotifyOpen: () => call<boolean>("spotify_open"),
  /** Whether there is a Spotify to launch (Settings). */
  spotifyInstalled: () => call<boolean>("spotify_installed"),

  // ── Yandex Music (src-tauri/src/yandex_music.rs) ──────────────────────────
  /** Reads the player again (the card came on screen) and reports it. */
  yandexMusicRefresh: () => call<YandexMusicState | null>("yandex_music_refresh"),
  /** True when Yandex Music took it. `value`: seconds for seek, 0…100 for volume. */
  yandexMusicControl: (action: YandexMusicAction, value?: number) =>
    call<boolean>("yandex_music_control", { action, value: value ?? null }),
  /** Brings Yandex Music forward or starts it; without it, its download page. */
  yandexMusicOpen: () => call<boolean>("yandex_music_open"),
  /** Whether there is a Yandex Music to launch (Settings). */
  yandexMusicInstalled: () => call<boolean>("yandex_music_installed"),

  // ── WhatsApp (src-tauri/src/whatsapp) ─────────────────────────────────────
  /** Answers an incoming WhatsApp call, bringing the call window to foreground. */
  whatsappAcceptCall: (callId: string) => call<boolean>("whatsapp_accept_call", { callId }),
  /** Declines an incoming WhatsApp call, dismissing the toast and/or rejecting. */
  whatsappDeclineCall: (callId: string) => call<boolean>("whatsapp_decline_call", { callId }),
  /** The island's copy, asked once at start (then the "whatsapp" event). Island only. */
  whatsappIsland: () => call<WaIslandView>("whatsapp_island"),
  /** A conversation opened in the card: its latest messages, the receipt if Settings says so. */
  whatsappOpen: (chat: string) => call<void>("whatsapp_open", { chat }),
  whatsappClose: (chat: string) => call<void>("whatsapp_close", { chat }),
  /** The card's ↗: WhatsApp Desktop at the open conversation, or WhatsApp Web without it. */
  whatsappOpenApp: () => call<boolean>("whatsapp_open_app"),
  /** Enter or the send button only. True once the gateway took it. */
  whatsappSend: (chat: string, text: string) => call<boolean>("whatsapp_send", { chat, text }),
  /** A chat id, or (Settings) a phone number. */
  whatsappIgnore: (chat: string) => call<void>("whatsapp_ignore", { chat }),
  whatsappUnignore: (chat: string) => call<void>("whatsapp_unignore", { chat }),
  /** Settings only, from here down. */
  whatsappSettings: () => call<WaSettingsView>("whatsapp_settings"),
  whatsappSetOptions: (enabled: boolean, muteGroups: boolean, markReadOnOpen: boolean) =>
    callOrThrow<void>("whatsapp_set_options", { enabled, muteGroups, markReadOnOpen }),
  /** `credential`: null keeps the stored one, "" removes it. */
  whatsappSaveGateway: (g: {
    gateway: "gowa" | "openwa"; url: string; credential: string | null; port: number; autoStart: boolean; gowaPath: string;
  }) => callOrThrow<void>("whatsapp_save_gateway", g),
  whatsappTest: () => call<WaTestResult>("whatsapp_test"),
  /** "Install WhatsApp" / "Update": GOWA from its GitHub releases, on this click only. */
  whatsappInstall: () => call<void>("whatsapp_install"),

  // ── New versions (src-tauri/src/update.rs) ────────────────────────────────
  updateStatus: () => call<UpdateStatus>("update_status"),
  /** The island's question or Settings' toggle: may Coucou look at GitHub on its own? */
  updateSetConsent: (allowed: boolean) => call<void>("update_set_consent", { allowed }),
  /** "Check now": one look at GitHub, the toggle on or off. */
  updateCheck: () => call<UpdateStatus>("update_check"),
  /** The island opened the card Rust offered ("ask" or "announce"). */
  updateShown: (kind: "ask" | "announce") => call<void>("update_shown", { kind }),
  /** Settings → Install X: opens the island's update card. */
  updateShow: () => call<void>("update_show"),
  updateLater: () => call<void>("update_later"),
  /** Blue Mochi in the tray while a new version waits (tray.rs). */
  trayUpdateHint: (on: boolean) => call<void>("tray_update_hint", { on }),
  updateDismiss: () => call<void>("update_dismiss"),
  /** "Update now" (Windows): download, check the SHA-256, run the installer, quit. */
  updateInstall: () => call<void>("update_install"),
  /** The release's page on github.com. */
  updateOpenPage: () => call<void>("update_open_page"),

  // ── Smart Notch (src-tauri/src/smart_notch.rs) ───────────────────────────
  /** Foreground window state (Smart Notch): whether the active foreground app is maximized or on desktop. */
  getForegroundWindowState: () =>
    call<{ isMaximized: boolean; isDesktop: boolean; app: string | null }>("get_foreground_window_state"),

  // ── Power & Battery Status (src-tauri/src/power.rs) ────────────────────────
  /** Hardware battery & power status from Windows Win32 API. */
  getBatteryStatus: () => call<BatteryStatusDto>("get_battery_status"),
  /** Force-refresh hardware battery & power status from Windows Win32 API. */
  refreshBatteryStatus: () => call<BatteryStatusDto>("refresh_battery_status"),

  // ── Windows User Identity (src-tauri/src/identity.rs) ─────────────────────
  /** Authoritative Windows system user identity (Flow Dictation & Mochi Companion). */
  getUserIdentity: () => call<UserIdentityDto>("get_user_identity"),

  // ── Companion AI Orchestration (src-tauri/src/companion_ai.rs) ───────────
  companionAiGenerate: (requestId: string, contextVersion: number, payload: unknown) =>
    call<any>("companion_ai_generate", { requestId, contextVersion, payload }),
  companionAiCancel: (requestId: string) =>
    call<boolean>("companion_ai_cancel", { requestId }),
  companionProbeHealth: (provider: string, endpoint?: string) =>
    call<any>("companion_probe_health", { provider, endpoint }),

  logClientError: (source: string, detail: string) =>
    call<void>("log_client_error", { source, detail }),
};

export interface UserIdentityDto {
  windowsDisplayName?: string | null;
  windowsAccountName?: string | null;
  detectedGreetingName?: string | null;
  deviceName?: string | null;
  isResolved: boolean;
  authoritativeGreetingName?: string | null;
  identityVersion?: string | null;
  isCustomPreferred?: boolean;
}

export interface BatteryStatusDto {
  hasBattery: boolean;
  level: number;
  percent: number;
  charging: boolean;
  acConnected: boolean;
  timeRemainingSeconds?: number;
}

export type SpotifyAction = "playPause" | "next" | "previous" | "seek" | "shuffle" | "repeat" | "volume";
export type YandexMusicAction = "playPause" | "next" | "previous" | "seek" | "volume";

export type ShortcutStatus =
  | "active" | "off" | "inUse" | "duplicate" | "invalid"
  | "typesCharacter" | "unsupported" | "notPorted"
  /** Wayland: handed to the desktop's portal, no answer yet / left out by it. */
  | "pending" | "refused";

export interface ShortcutsReport {
  /** `trigger`: on Wayland, the keys the desktop says run it, in its words. */
  actions: { id: string; status: ShortcutStatus; typed?: string; trigger?: string }[];
  /** "wayland" or "no-display" when no key grab can be made. */
  blocked: string | null;
  /** `<executable> --shortcut`: append an action id for a desktop shortcut. */
  command: string;
  /** Wayland: the shortcuts went to the desktop's GlobalShortcuts portal. */
  portal?: "pending" | "active" | null;
}

/** How the desktop Mochi's window works here (platform::DesktopMode). */
export type DesktopMode = "poll" | "window" | "layer" | "off";

export interface DesktopInfo {
  mode: DesktopMode;
  /** He was on the desktop when the app last quit. */
  onDesktop: boolean;
}

/** An event for one window only (island ⇄ desktop Mochi). Never throws. */
export async function emitToWindow(label: string, event: string, payload?: unknown) {
  if (!IS_TAURI) return;
  try {
    await emitTo(label, event, payload);
  } catch (err) {
    console.error(`[coucou] emit ${event} failed`, err);
  }
}

export interface IntegrationUpdate {
  id: string;
  data: Record<string, unknown>;
  error: string | null;
  event: { success: boolean; label: string; detail: string | null } | null;
}

export type ChatContext =
  | { kind: "file"; name: string; path: string }
  | { kind: "window"; appName: string; title: string; url?: string };

export interface ModelInfo {
  id: string;
  label: string;
}

/** One row of Settings → Chat → Your AI subscriptions (cli_relay.rs `Status`). */
export interface SubscriptionStatus {
  provider: string;
  /** The terminal tool that answers, or would once installed. */
  tool: string;
  installed: boolean;
  on: boolean;
  /** What to type once in a terminal to sign in. */
  signIn: string;
  installUrl: string;
  subscriptionOnly: boolean;
}

export interface LocalServer {
  /** The address as it is stored. */
  url: string;
  models: string[];
  /** The address is this machine. */
  loopback: boolean;
}

export interface DroppedFile {
  name: string;
  path: string;
  size: number;
}

export interface HookStatus {
  installed: boolean;
  /** Coucou's status line relay (plan usage) is the status line in settings.json. */
  planRelayInstalled: boolean;
  settingsPath: string;
  hookPath: string;
  hookReady: boolean;
  relayError?: string | null;
}

/** One agent other than Claude Code, as agents.rs reports it. */
export interface AgyApprovalsStatus {
  enabled: boolean;
  /** Coucou's PreToolUse hook can wait for a click (120 s); older hooks (10 s) must be installed again. */
  hooksReady: boolean;
}

export interface AgentHookStatus {
  /** The `--agent` name; its pill is `agent_<id>`. */
  id: string;
  name: string;
  installed: boolean;
  /** The file (or files, one per line) Coucou writes. */
  path: string;
  hookReady: boolean;
  /** The island can allow or deny this agent's permission requests. */
  approvals: boolean;
  /** What to do once it is written. */
  note: string;
}

export interface AgentHookPlan {
  diff: string;
  /** Where each existing file is copied first, one per line; "" when none. */
  backup: string;
  path: string;
  fingerprint: string;
}

export interface HookPreview {
  diff: string;
  backup: string;
  settingsPath: string;
  /** Hand back to hooksApply so only the reviewed diff is ever written. */
  fingerprint: string;
}

/** Same as `call`, but surfaces the error so the UI can show what went wrong. */
async function callOrThrow<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!IS_TAURI) throw new Error("not running inside Coucou");
  return invoke<T>(cmd, args);
}

export type BridgeEvent =
  | { name: "cursor"; payload: { x: number; y: number } }
  | { name: "tray"; payload: string }
  | { name: "hook"; payload: Record<string, unknown> }
  | { name: "screen-changed"; payload: null };

export interface DragDropPayload {
  type: "enter" | "over" | "drop" | "leave";
  paths?: string[];
  /** Where the pointer is, in physical pixels of the webview (Tauri's own drag events, Linux). */
  position?: { x: number; y: number };
}

interface WebView2Bridge {
  postMessageWithAdditionalObjects(message: unknown, objects: ArrayLike<unknown>): void;
}

/**
 * Files dragged onto the island. Only reaches us when the window takes the mouse.
 *
 * On Windows WebView2 takes the drop itself, as in Edge — Tauri's drop handling
 * never sees drags from the classic Explorer folder view (see
 * src-tauri/src/webview_drop.rs). Enter/over/leave come straight from the page;
 * the drop hands the File objects to Rust, which answers with their real paths
 * as a `file-drag` event. Elsewhere (Linux) Tauri's own drag events still do it.
 */
export async function onDragDrop(handler: (e: DragDropPayload) => void) {
  if (!IS_TAURI) return () => {};
  const webview = (window as unknown as { chrome?: { webview?: WebView2Bridge } }).chrome?.webview;
  if (!webview) {
    return getCurrentWebview().onDragDropEvent((event) => {
      handler(event.payload as DragDropPayload);
    });
  }
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
  // dragenter/dragleave fire for every element crossed; only the outermost pair counts.
  let depth = 0;

  const onEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (depth++ === 0) handler({ type: "enter" });
  };
  const onOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    // Without this WebView2 refuses the drop — or navigates to the file.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    handler({ type: "over" });
  };
  const onLeave = (e: DragEvent) => {
    if (!hasFiles(e) || depth === 0) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) handler({ type: "leave" });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depth = 0;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) {
      handler({ type: "drop", paths: [] });
      return;
    }
    try {
      webview.postMessageWithAdditionalObjects("coucou-file-drop", files);
    } catch (err) {
      console.error("[bridge] Failed to post dropped files to WebView2:", err);
      const paths = Array.from(files)
        .map((f) => (f as unknown as { path?: string }).path || f.name)
        .filter(Boolean);
      handler({ type: "drop", paths });
    }
  };

  window.addEventListener("dragenter", onEnter, true);
  window.addEventListener("dragover", onOver, true);
  window.addEventListener("dragleave", onLeave, true);
  window.addEventListener("drop", onDrop, true);
  const unlisten = await listen<DragDropPayload>("file-drag", (e) => handler(e.payload));
  return () => {
    window.removeEventListener("dragenter", onEnter, true);
    window.removeEventListener("dragover", onOver, true);
    window.removeEventListener("dragleave", onLeave, true);
    window.removeEventListener("drop", onDrop, true);
    unlisten();
  };
}

export async function onEvent<T>(name: string, handler: (payload: T) => void) {
  if (!IS_TAURI) return () => {};
  return listen<T>(name, (e) => handler(e.payload));
}
