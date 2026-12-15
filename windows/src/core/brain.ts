// coucou-brain from the Coucou window: Memory, the Mochis and the plans, as on the Mac.
// Rust (src-tauri/src/brain.rs) finds Node, installs brain with npm on the user's click,
// runs `brain <args>` with the keys from the keystore, and wakes it every 15 minutes.
// The shapes are the Mac's (FlowHubMemory.swift, MochisModels.swift, CloudPlans.swift).

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";

export interface BrainStatus {
  /** Node's version ("v22.11.0"), when Node is installed. */
  node: string | null;
  npm: boolean;
  /** brain's version, when it is installed. */
  brain: string | null;
  cli: string | null;
  /** The memory folder exists (brain has been set up once). */
  memory: boolean;
  mochiKey: boolean;
  cloudToken: boolean;
  /** Coucou wakes brain every 15 minutes (Memory › Sources). */
  wake: boolean;
}

export const NO_BRAIN: BrainStatus = { node: null, npm: false, brain: null, cli: null, memory: false, mochiKey: false, cloudToken: false, wake: true };

/** The Node.js brain needs (its better-sqlite3). */
export const NODE_MAJOR = 20;

export function nodeMajor(version: string | null): number {
  const m = /^v?(\d+)/.exec(version ?? "");
  return m ? Number(m[1]) : 0;
}

// ── Memory ───────────────────────────────────────────────────────────────────

export interface SearchResult {
  id: string;
  titre: string;
  /** "claude" (claude.ai), "code" (Claude Code), "codex", "gemini", "qwen", "chatgpt", "deepseek"… */
  source: string;
  date: string;
  extrait: string;
  lien: string;
  projet: string;
  nbMentions: number;
}

export interface SearchResponse {
  total: number;
  results: SearchResult[];
  error?: string;
}

export interface Suggestions {
  recent: SearchResult[];
  searches: string[];
  error?: string;
}

export interface ConversationDetail {
  id: string;
  titre: string;
  source: string;
  date: string;
  lien: string;
  projet: string;
  projets: string[];
  messages: { role: string; text: string }[];
  elements?: { kind: string; texte: string; statut?: string }[];
}

export interface Recurrences {
  groupes: { titre: string; count: number; freqJours: number | null; histogram: number[] }[];
  erreurs: { texte: string; statut: string; count: number; derniereDate: string }[];
  artifacts: { kind: string; count: number }[];
}

export interface UsageItem {
  id: string;
  kind: string;
  text: string;
  project: string;
  date: string;
  uses: number;
  sessions: number;
  picks: number;
  last: string | null;
}

export interface UsageReport {
  since: string | null;
  memories: number;
  used: number;
  uses30: number;
  picks30: number;
  sessions30: number;
  days: { date: string; n: number }[];
  top: Record<"week" | "month" | "year" | "all", UsageItem[]>;
  useful: UsageItem[];
  unused: UsageItem[];
  unusedCount: number;
  archivedCount: number;
}

export interface MemoryStatus {
  depth: string;
  rawIndex: { messages: number; conversations: number; sessions: number } | null;
  pause: string | null;
  /** The sessions Claude may sum up in a day, and how many it did today. */
  dailyLimit?: number;
  digestedToday?: number;
  /** The digest running now (`brain ingest`), or null. */
  digest?: { running: boolean; done: number; total: number; pid: number } | null;
}

/** An AI the memory can be plugged into (`brain connect --json`). */
export interface ConnectTarget {
  id: string;
  name: string;
  /** "export": no local MCP, its conversations come in with an export (ChatGPT, DeepSeek). */
  kind: string;
  file?: string;
  installed: boolean;
  connected: boolean;
  /** "comments" (the file has comments: by hand), "unreadable". */
  note?: string;
}

export interface ConnectPlan {
  id: string;
  file: string;
  before: string;
  after: string;
  same: boolean;
  error?: string;
}

export interface ConnectResult {
  file?: string;
  backup?: string | null;
  error?: string;
}

// ── Mochis ───────────────────────────────────────────────────────────────────

export type Proposal =
  | { type: "pr"; branch: string; base: string; title: string; body: string }
  | { type: "review"; pr: number; body: string }
  | { type: "issue-comment"; issue: number; body: string }
  | { type: "close"; prs: { number: number; title: string; comment: string }[]; body: string };

export interface MochiRun {
  t: string;
  trigger: string;
  item?: { type: string; number?: number; title: string; url?: string };
  proposal?: Proposal;
  status: "ok" | "error" | "skipped";
  ms: number;
  file?: string;
  output?: string;
  error?: string;
  usage?: { costUsd: number };
  cloud?: string;
  auto?: { state: "applied" | "failed"; url?: string; error?: string };
}

export interface Mochi {
  id: string;
  name: string;
  kind: "brief" | "mail" | "repo" | "watch";
  preset?: string;
  repo?: string;
  on: string;
  label: string;
  color: string;
  outfit: string;
  schedule: string;
  level: string;
  budget: number;
  enabled: boolean;
  cloud: boolean;
  team: string;
  lead: boolean;
  pausedUntil?: string;
  last: MochiRun | null;
  waiting: { t: string; proposal: Proposal; item?: MochiRun["item"] }[];
}

export interface MochiPreset {
  id: string;
  name: string;
  pitch: string;
  color: string;
  outfit: string;
  kind: string;
  on: string;
  schedule: string;
  needsRepo: boolean;
  /** The id of the Mochi made from it, when you have it. */
  added: string | null;
}

export interface ProposalState {
  state: "waiting" | "applied" | "discarded" | "failed";
  url?: string;
  error?: string;
}

// ── Cloud and plans ──────────────────────────────────────────────────────────

export interface CloudPlan {
  id: string;
  monthly: number;
  yearly?: number;
  credits: number | null;
  mochis: number;
  available: boolean;
  currency: string;
}

export interface CloudStatus {
  signedIn: boolean;
  login: string | null;
  url: string | null;
  installUrl: string | null;
  reachable: boolean;
  installations: string[];
  keyInCloud: boolean;
  error?: string;
  mochis: { id: string; name: string; color: string; outfit: string; repo: string | null; on: string; enabled: boolean; cloud: boolean; ready: boolean; level: string; reason?: string }[];
  month: { runs: number; costUsd: number; waiting: number };
  plan: { plan: string; status: string | null; renews_at: string | null; cancels: boolean; entitled: boolean; billing: boolean } | null;
  plans: CloudPlan[];
}

export interface DeviceCode {
  deviceCode?: string;
  userCode?: string;
  verificationUri?: string;
  interval?: number;
  expiresIn?: number;
  error?: string;
}

// ── Calls ────────────────────────────────────────────────────────────────────

/** brain said something that isn't JSON, or failed: its words, for the page. */
export class BrainError extends Error {}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!IS_TAURI) throw new BrainError("not in the app");
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw new BrainError(typeof err === "string" ? err : err instanceof Error ? err.message : String(err));
  }
}

/** The last JSON line of brain's output (some commands print a line or two before it). */
export function lastJson<T>(out: string): T {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith("{") && !line.startsWith("[")) continue;
    try {
      return JSON.parse(line) as T;
    } catch {
      /* a line that only looks like JSON */
    }
  }
  try {
    return JSON.parse(out) as T;
  } catch {
    throw new BrainError(lines.at(-1) ?? "brain gave no answer");
  }
}

export const Brain = {
  status: () => call<BrainStatus>("brain_status").catch(() => NO_BRAIN),
  /** npm install -g coucou-brain@latest (minutes the first time). */
  install: () => call<BrainStatus>("brain_install"),
  /** `brain <args>`, its output as text. */
  text: (args: string[], stdin?: string) => call<string>("brain_run", { args, stdin: stdin ?? null }),
  /** `brain <args>`, its JSON. */
  json: async <T>(args: string[], stdin?: string): Promise<T> => lastJson<T>(await Brain.text(args, stdin)),
  /** Keeps (or forgets, empty) the Mochis' Anthropic key or the Cloud token in the keystore. */
  setSecret: (which: "mochi" | "cloud", value: string) => call<void>("brain_set_secret", { which, value }),
  /** Coucou wakes brain every 15 minutes (Mochis, new conversations), or not. */
  setWake: (on: boolean) => call<void>("brain_set_wake", { on }),
  /** The Stop button: ends the digest running now. */
  stopDigest: () => call<number>("brain_stop_digest"),
  /** A Mochi's result (Markdown inside the memory folder). */
  read: (path: string) => call<string>("brain_read", { path }),
  /** Node.js is missing: winget, else its download page. */
  getNode: () => call<void>("brain_get_node"),
};

/** A source's name, as the search shows it. */
export function sourceName(source: string): string {
  switch (source) {
    case "claude":
    case "desktop":
      return "Claude.ai";
    case "code":
    case "session":
      return "Claude Code";
    case "codex":
      return "Codex";
    case "gemini":
      return "Gemini CLI";
    case "qwen":
      return "Qwen Code";
    case "chatgpt":
      return "ChatGPT";
    case "deepseek":
      return "DeepSeek";
    default:
      return source;
  }
}

export function sourceColor(source: string): string {
  switch (source) {
    case "claude":
    case "desktop":
      return "#E07950";
    case "code":
    case "session":
      return "#F5A524";
    case "codex":
      return "#F5F6F8";
    case "gemini":
      return "#3B9EFF";
    case "qwen":
      return "#A78BFA";
    case "chatgpt":
      return "#34D399";
    case "deepseek":
      return "#4D6BFE";
    default:
      return "#8E939C";
  }
}

/** A price in cents, as the Mac writes it ("€9", "€9.50"). */
export function money(cents: number, currency: string | null | undefined, lang?: string): string {
  const whole = cents % 100 === 0;
  try {
    return new Intl.NumberFormat(lang || undefined, {
      style: "currency",
      currency: (currency || "eur").toUpperCase(),
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(whole ? 0 : 2)} ${(currency || "eur").toUpperCase()}`;
  }
}
