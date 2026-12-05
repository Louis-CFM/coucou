// Flow dictation, the voice models and the Notetaker, as the Coucou window and
// the pill see them (src-tauri/src/flow, speech, notes).

import { invoke } from "@tauri-apps/api/core";

const IS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!IS_TAURI) return null;
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    console.error(`[coucou] ${cmd} failed`, err);
    return null;
  }
}

async function callOrThrow<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!IS_TAURI) throw new Error("not running inside Coucou");
  return invoke<T>(cmd, args);
}

export type FlowKey =
  | "right_ctrl" | "right_alt" | "right_shift" | "left_ctrl_super" | "left_ctrl" | "left_alt" | "left_shift"
  /** A shortcut of one's own: the keys in `keyCombo`. */
  | "custom";

/** A key as the pages write it: a FlowKey, "custom:AltLeft+ShiftLeft+KeyF" for
 *  a shortcut of one's own, "wayland" where the desktop holds it, "" unknown. */
export type FlowKeyId = FlowKey | `custom:${string}` | "wayland" | "";

/** The key of `prefs` as the pages write it. */
export function flowKeyId(prefs: { key: FlowKey; keyCombo?: string[] }): FlowKeyId {
  return prefs.key === "custom" ? `custom:${(prefs.keyCombo ?? []).join("+")}` : prefs.key;
}
export type Edge = "bottom" | "bottom-left" | "bottom-right" | "left" | "right";
export type Style = "verbatim" | "natural" | "polished";

export interface FlowPrefs {
  enabled: boolean;
  key: FlowKey;
  /** The keys of a shortcut of one's own (KeyboardEvent.code names), when `key` is "custom". */
  keyCombo: string[];
  edge: Edge;
  /** Hide the pill until a dictation, a call or a message needs it. */
  hidePill: boolean;
  mic: string;
  keepDays: number;
  cleanup: boolean;
  defaultStyle: Style;
  summaryEngine: "claude" | "off";
  openAtLaunch: boolean;
  /** « OK Coucou »: listen for it and answer with Claude. */
  voice: boolean;
  voiceOutput: VoiceOutput;
  voiceGender: "female" | "male";
  /** The other apps go quiet while Coucou listens to you (Windows). */
  muteOthers: boolean;
  /** One short press of the key starts hands-free dictation, instead of two. */
  oneTapHandsFree: boolean;
}

export type ModelState =
  | { state: "missing" }
  | { state: "downloading"; fraction: number }
  | { state: "ready" }
  | { state: "failed"; error: string };

export interface ModelsStatus {
  parakeet: ModelState;
  downloadMb: number;
}

export interface FlowStatus {
  prefs: FlowPrefs;
  models: ModelsStatus;
  /** "ok", or why the key can't be watched ("wayland", "no-display"). */
  keys: string;
  hasClaudeKey: boolean;
  mics: { name: string; default: boolean }[];
  platform: "windows" | "linux";
  autostarted: boolean;
  userName?: string | null;
  deviceName?: string | null;
}

export interface FlowEntry {
  id: string;
  date: number;
  text: string;
  heard?: string | null;
  app?: string | null;
  words: number;
  seconds: number;
}

export interface Totals {
  words: number;
  seconds: number;
  dictations: number;
  wordsPerMinute: number;
  minutesSaved: number;
}

export interface FlowStats {
  week: Totals;
  month: Totals;
  all: Totals;
  daily: [string, number][];
  apps: Record<string, number>;
  streak: number;
}

export interface Replacement {
  id: string;
  from: string;
  to: string;
}

export interface Snippet {
  id: string;
  trigger: string;
  text: string;
}

export interface AppStyle {
  id: string;
  name: string;
  style: Style;
}

export interface Speaker {
  id: string;
  name: string;
  color: number;
  isMe: boolean;
}

export interface NoteLine {
  id: string;
  speaker: string;
  start: number;
  end: number;
  text: string;
}

export interface Todo {
  id: string;
  text: string;
  owner?: string | null;
  due?: string | null;
  done: boolean;
}

export interface Note {
  id: string;
  title: string;
  titleEdited: boolean;
  start: number;
  end?: number | null;
  app?: string | null;
  status: "recording" | "processing" | "ready" | "failed";
  speakers: Speaker[];
  lines: NoteLine[];
  summary?: string | null;
  keyPoints: string[];
  todos: Todo[];
  error?: string | null;
  startLocal: string;
}

export interface NotesState {
  notes: Note[];
  recording: string | null;
  working: string[];
}

export interface Announcement {
  id: number;
  icon: string;
  tint: string;
  text: string;
  action?: string | null;
  actionId?: string | null;
}

export interface PillState {
  phase: "idle" | "listening" | "thinking" | "locked" | "copied" | "failed" | "pastedAgain";
  edge: Edge;
  /** "wayland" where the desktop holds the shortcut. */
  key: FlowKeyId;
  noteStartedAt: number | null;
  announcement: Announcement | null;
  enabled: boolean;
  /** « OK Coucou » is talking with you. */
  voice: VoiceView | null;
}

export interface VoiceView {
  phase: "listening" | "thinking" | "speaking";
  heard: string;
  answer: string;
}

export type VoiceOutput = "system" | "elevenlabs" | "off";

export type VoiceProviderId = "local" | "claude" | "codex";
export type VoiceToolSupport = "supported" | "unsupported" | "unknown";
export type VoiceReadinessState =
  | "ready"
  | "connecting"
  | "loading"
  | "unavailable"
  | "missing_auth"
  | "model_missing"
  | "unsupported";

export interface VoiceProviderCapabilities {
  streaming: boolean;
  toolCalling: VoiceToolSupport;
  builtInWebSearch: boolean;
  vision: boolean;
  thinkingControl: boolean;
}

export interface VoiceModelInfo {
  id: string;
  label: string;
  runtime: string;
  isCloudBacked: boolean;
  toolSupport: VoiceToolSupport;
  loaded?: boolean | null;
  thinkingCapable?: boolean | null;
  contextWindow?: number | null;
  parameterSize?: string | null;
  sizeBytes?: number | null;
  specialized?: boolean | null;
  edition?: string | null;
  baseModel?: string | null;
}

export interface VoiceReadiness {
  provider: VoiceProviderId;
  state: VoiceReadinessState;
  canActivate: boolean;
  summary: string;
  detail?: string | null;
  runtime?: string | null;
  runtimeName?: string | null;
  runtimeUrl?: string | null;
  model: string;
  loopback?: boolean | null;
  isCloudBacked: boolean;
  latencyMs?: number | null;
  capabilities: VoiceProviderCapabilities;
  models: VoiceModelInfo[];
}

export interface VoiceStatus {
  listening: boolean;
  wanted: boolean;
  speechReady: boolean;
  mic: string;
  hasClaudeKey: boolean;
  readiness: VoiceReadiness;
}

export interface VoiceCapabilityDiagnostics {
  pythonPath: string | null;
  pythonFound: boolean;
  nodePath?: string | null;
  nodeFound?: boolean;
  codexCliFound: boolean;
  browserSidecarScript: string | null;
  browserEngine?: string | null;
  desktopSidecarScript: string | null;
  nativeDesktopReady?: boolean;
  browserSidecarDepsReady?: boolean;
  desktopSidecarDepsReady?: boolean;
}

export const FlowBridge = {
  status: () => call<FlowStatus>("flow_status"),
  /** The Coucou window is on screen (shown, not minimised); `hub-visible` tells when it changes. */
  hubShown: () => call<boolean>("hub_shown"),
  setPrefs: (prefs: FlowPrefs) => call<void>("flow_set_prefs", { prefs }),
  history: () => call<FlowEntry[]>("flow_history"),
  deleteEntry: (id: string) => callOrThrow<void>("flow_delete", { id }),
  clear: (everything: boolean) => callOrThrow<void>("flow_clear", { everything }),
  stats: () => call<FlowStats>("flow_stats"),
  words: () => call<{ words: string[]; replacements: Replacement[] }>("flow_words"),
  setWords: (words: { words: string[]; replacements: Replacement[] }) => callOrThrow<void>("flow_set_words", { words }),
  snippets: () => call<Snippet[]>("flow_snippets"),
  setSnippets: (snippets: Snippet[]) => callOrThrow<void>("flow_set_snippets", { snippets }),
  styles: () => call<AppStyle[]>("flow_styles"),
  setStyles: (styles: AppStyle[]) => callOrThrow<void>("flow_set_styles", { styles }),
  runningApps: () => call<{ id: string; name: string }[]>("flow_running_apps"),
  copy: (text: string) => call<boolean>("flow_copy", { text }),
  pasteAgain: () => call<void>("flow_paste_again"),
  download: () => call<void>("flow_models_download"),
  removeModels: () => call<void>("flow_models_remove"),

  notes: () => call<NotesState>("notes_state"),
  startNote: () => callOrThrow<string>("notes_start"),
  stopNote: () => call<void>("notes_stop"),
  renameNote: (id: string, title: string) => call<void>("notes_rename", { id, title }),
  renameSpeaker: (id: string, speaker: string, name: string) => call<void>("notes_rename_speaker", { id, speaker, name }),
  toggleTodo: (id: string, todo: string) => call<void>("notes_toggle_todo", { id, todo }),
  deleteNote: (id: string) => call<void>("notes_delete", { id }),
  summarize: (id: string) => call<void>("notes_summarize", { id }),
  retryNote: (id: string) => call<void>("notes_retry", { id }),
  markdown: (id: string) => call<string>("notes_markdown", { id }),
  exportNote: (id: string) => callOrThrow<string | null>("notes_export", { id }),

  pillState: () => call<PillState>("pill_state"),
  pillHot: (rects: [number, number, number, number][]) => call<void>("pill_hot", { rects }),
  pillHover: (inside: boolean) => call<void>("pill_hover", { inside }),
  pillAction: (action: string, id?: number) => call<void>("pill_action", { action, id: id ?? null }),
  /** The pill has said what « OK Coucou » answered. */
  voiceDone: (id: number) => call<void>("voice_done", { id, text: null }),
  /** speech-dispatcher or espeak-ng, where the webview has no voice. */
  sayNative: (text: string, lang: string | null) => call<boolean>("voice_say_native", { text, lang }),
  voiceStatus: (live = true) => call<VoiceStatus>("voice_status", { live }),
  voiceTestConnection: () => call<VoiceStatus>("voice_test_connection"),
  voiceLocalModels: () => callOrThrow<VoiceModelInfo[]>("voice_local_models"),
  voiceCancel: () => call<void>("voice_cancel"),
  voiceEmergencyStop: () => call<void>("voice_emergency_stop"),
  voiceCapabilitiesDiagnostics: () => call<VoiceCapabilityDiagnostics>("voice_capabilities_diagnostics"),
  voiceRevokeFullPcAccess: () => call<{ revoked: boolean; enabled: boolean }>("voice_revoke_full_pc_access"),
  voiceFullPcAudit: () => call<Array<{ timestampMs: number; action: string; target: string; allowed: boolean; category: string; detail: string }>>("voice_full_pc_audit"),
};

/** One colour per person in a call: you first, then the others. */
export const SPEAKER_COLORS = ["#3B9EFF", "#34D399", "#A78BFA", "#F7B32B", "#F472B6", "#22D3EE"];

export function speakerColor(index: number): string {
  return SPEAKER_COLORS[Math.max(0, index) % SPEAKER_COLORS.length];
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  if (s >= 3600) return `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
  return `${Math.floor(s / 60)}:${two(s % 60)}`;
}
