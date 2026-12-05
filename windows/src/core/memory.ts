// Memory: what the Coucou window's Memory pages read from coucou-brain, through
// the Rust side (src-tauri/src/memory.rs), and the pure logic they share.
// Port of the models and BrainRunner calls of FlowHubMemory.swift,
// FlowHubMemoryUsage.swift and MemoryGalaxy.swift.

import { invoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./bridge";
import { N_ } from "../i18n/i18n";

// ── What brain answers ────────────────────────────────────────────────────────

/** `brain search --json` and `brain suggest --json` rows. */
export interface SearchResult {
  id: string;
  titre: string;
  /** "claude" (Claude.ai export) or "code" (Claude Code). */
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
}

export interface Suggestions {
  recent: SearchResult[];
  searches: string[];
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
  elements?: { kind: string; texte: string; statut?: string | null }[] | null;
}

export interface BrainStatus {
  depth: string;
  rawIndex: { messages: number; conversations: number; sessions: number } | null;
  pause: string | null;
  dailyLimit: number;
  concurrency: number;
}

export interface GraphNode {
  id: string;
  kind: string;
  label: string;
  date?: string | null;
  projet?: string | null;
  x?: number | null;
  y?: number | null;
  z?: number | null;
}

export interface Graph {
  nodes: GraphNode[];
  edges: { from: string; to: string }[];
}

export interface NodePage {
  id: string;
  kind: string;
  title: string;
  date?: string | null;
  link?: string | null;
  messages?: number | null;
  firstRequest?: string | null;
  text?: string | null;
  reason?: string | null;
  summary?: string | null;
  sections: { title: string; items: string[] }[];
  sources: { id: string; title: string; date: string }[];
  projects: string[];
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
  last?: string | null;
}

export interface UsageReport {
  since?: string | null;
  memories: number;
  used: number;
  uses30: number;
  picks30: number;
  sessions30: number;
  days: { date: string; n: number }[];
  top: Record<string, UsageItem[]>;
  useful: UsageItem[];
  unused: UsageItem[];
  unusedCount: number;
  archived: UsageItem[];
  archivedCount: number;
  projects: { name: string; n: number }[];
}

export interface Pattern {
  id: string;
  nom: string;
  description: string;
  projet: string;
  conversations: { id: string; titre: string; date: string }[];
  sources?: string[] | null;
  count: number;
  freqJours?: number | null;
  histogram: number[];
  skillPath?: string | null;
  skillName?: string | null;
  installe?: boolean | null;
}

export interface PatternsResponse {
  generatedAt?: string | null;
  stale: number;
  due?: boolean | null;
  running?: boolean | null;
  error?: string | null;
  patterns: Pattern[];
}

export interface SkillResult {
  name?: string | null;
  path?: string | null;
  markdown?: string | null;
  backup?: string | null;
  error?: string | null;
}

/** What Memory → Sources shows: where brain is, and what is switched on. */
export interface MemoryInfo {
  installed: boolean;
  cli: string;
  node: string;
  folder: string;
  hooks: boolean;
  mcp: boolean;
  /** null on Linux: no scheduled task to offer. */
  schedule: boolean | null;
}

export interface SettingsPlan {
  diff: string;
  backup: string;
  path: string;
  fingerprint: string;
}

// ── Calling brain ─────────────────────────────────────────────────────────────

/** Errors come back as the text brain (or the Rust side) gave. */
export class MemoryError extends Error {}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!IS_TAURI) throw new MemoryError("Coucou only");
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw new MemoryError(String(err));
  }
}

/** brain's output, parsed. A lone `{"error": …}` reply becomes a MemoryError. */
export function parseReply<T>(out: string): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new MemoryError(out.trim().slice(0, 300) || "brain");
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const keys = Object.keys(parsed);
    const error = (parsed as { error?: unknown }).error;
    if (keys.length === 1 && typeof error === "string") throw new MemoryError(error);
  }
  return parsed as T;
}

/** `brain index`: it writes progress for people, not JSON. Resolves once it is done. */
export async function brainIndex(): Promise<void> {
  await call<string>("memory_run", { args: ["index"] });
}

/** `brain <args>`, parsed. */
export async function brain<T>(args: string[]): Promise<T> {
  return parseReply<T>(await call<string>("memory_run", { args }));
}

export const Memory = {
  info: () => call<MemoryInfo | null>("memory_info").catch(() => null),
  hooksPreview: (install: boolean) => call<SettingsPlan>("memory_hooks_preview", { install }),
  hooksApply: (install: boolean, fingerprint: string) => call<string>("memory_hooks_apply", { install, fingerprint }),
  mcpPreview: (install: boolean) => call<string>("memory_mcp_preview", { install }),
  mcpApply: (install: boolean) => call<void>("memory_mcp_apply", { install }),
  scheduleSet: (on: boolean) => call<void>("memory_schedule_set", { on }),
  openFolder: () => call<void>("memory_open_folder").catch(() => undefined),
  /** Windows' Open dialog, then `brain import`: brain's output, null when cancelled. */
  importExport: () => call<string | null>("memory_import"),
};

// ── Pure logic the pages share ────────────────────────────────────────────────

/** A message the user wrote: brain names the roles "human" and "claude". */
export function isMine(role: string): boolean {
  return role === "human" || role === "user";
}

export type SourceFilter = "all" | "claude" | "code";

/**
 * The arguments of one page of search. A query brain's option parser would
 * read as an option ("-x", "--help") loses its leading dashes.
 */
export function searchArgs(query: string, filter: SourceFilter, offset: number, limit = 20): string[] | null {
  const q = query.trim().replace(/^-+/, "").trim();
  if (!q) return null;
  const args = ["search", q, "--json", "--limit", String(limit), "--offset", String(offset)];
  if (filter !== "all") args.push("--source", filter);
  return args;
}

/**
 * `text` cut where the query's words are (two letters or more, any case), so
 * the page can light them up: [piece, matches][].
 */
export function highlight(text: string, query: string): [string, boolean][] {
  if (!text) return [];
  const terms = [...new Set(query.toLowerCase().split(/\s+/).filter((w) => w.length >= 2))];
  if (!terms.length) return [[text, false]];
  const lower = text.toLowerCase();
  // toLowerCase can change the length (İ): mark on the original only when it doesn't
  if (lower.length !== text.length) return [[text, false]];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    let at = lower.indexOf(term);
    while (at >= 0) {
      for (let i = at; i < at + term.length; i++) marks[i] = true;
      at = lower.indexOf(term, at + term.length);
    }
  }
  const out: [string, boolean][] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || marks[i] !== marks[start]) {
      out.push([text.slice(start, i), marks[start]]);
      start = i;
    }
  }
  return out;
}

/** The colour of a kind of memory, as on the Mac (French kinds, as brain writes them). */
export function kindColor(kind: string): string {
  switch (kind) {
    case "décision": return "#A78BFA";
    case "leçon": return "#34D399";
    case "fait": return "#F7B32B";
    case "préf":
    case "préférence": return "#F472B6";
    case "tâche": return "#3B9EFF";
    default: return "#8E939C";
  }
}

/** The English name of a kind (the page translates it). */
export function kindName(kind: string): string {
  switch (kind) {
    case "décision": return N_("Decision");
    case "leçon": return N_("Lesson");
    case "fait": return N_("Fact");
    case "préf":
    case "préférence": return N_("Preference");
    case "tâche": return N_("Task");
    default: return N_("Memory");
  }
}

export type UsageList = "useful" | "used" | "never" | "archived";
export type UsagePeriod = "week" | "month" | "year" | "all";

/** The rows of the Usage list. */
export function usageItems(report: UsageReport, list: UsageList, period: UsagePeriod): UsageItem[] {
  switch (list) {
    case "useful": return report.useful;
    case "used": return report.top[period] ?? [];
    case "never": return report.unused;
    case "archived": return report.archived;
  }
}

/** The Usage page has something to show: an agent used a memory, or some are archived. */
export function usageHasData(report: UsageReport | null): boolean {
  return !!report && (report.used > 0 || report.archivedCount > 0);
}

/** "2026-11-30" → a short date in the page's language. */
export function shortDate(iso: string, lang = "en"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  try {
    return d.toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  } catch {
    return iso.slice(0, 10);
  }
}

// ── The graph, laid flat ──────────────────────────────────────────────────────

export interface Projected {
  node: GraphNode;
  x: number;
  y: number;
  /** 0 (far) … 1 (near): size and brightness. */
  depth: number;
}

/**
 * brain places every node in space (x, y, z). The page turns it by `yaw` and
 * `pitch` (radians) and lays it flat in a `width` × `height` box, `zoom`
 * times. Nodes without a position sit at the centre. Far ones first, so the
 * near ones draw on top.
 */
export function project(nodes: GraphNode[], width: number, height: number, yaw: number, pitch: number, zoom = 1): Projected[] {
  let radius = 1;
  for (const n of nodes) radius = Math.max(radius, Math.hypot(n.x ?? 0, n.y ?? 0, n.z ?? 0));
  const scale = ((Math.min(width, height) / 2 - 24) / radius) * zoom;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const out = nodes.map((node) => {
    const x0 = node.x ?? 0, y0 = node.y ?? 0, z0 = node.z ?? 0;
    const x1 = x0 * cy + z0 * sy;
    const z1 = -x0 * sy + z0 * cy;
    const y2 = y0 * cp - z1 * sp;
    const z2 = y0 * sp + z1 * cp;
    return { node, x: width / 2 + x1 * scale, y: height / 2 + y2 * scale, depth: (z2 / radius + 1) / 2 };
  });
  return out.sort((a, b) => a.depth - b.depth);
}

/** The node under the pointer: the nearest one within `reach` pixels. */
export function hit(points: Projected[], x: number, y: number, reach = 10): Projected | null {
  let best: Projected | null = null;
  let bestDist = reach;
  for (const p of points) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

/** The colour of a node of the graph. */
export function nodeColor(kind: string): string {
  switch (kind) {
    case "moi": return "#F5F6F8";
    case "projet": return "#22D3EE";
    case "conv": return "#3B9EFF";
    case "personne": return "#FB923C";
    case "decision": return kindColor("décision");
    case "lecon": return kindColor("leçon");
    case "pref": return kindColor("préférence");
    default: return kindColor(kind);
  }
}
