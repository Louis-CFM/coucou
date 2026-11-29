/**
 * Which memories the agents actually use.
 *
 * Every time a memory reaches an agent, one line is added to ~/CoucouBrain/.state/usage.jsonl:
 *   - "session": the SessionStart hook put it in the context of a new Claude Code session
 *   - "prompt":  the UserPromptSubmit hook found it relevant to what you just asked
 *   - "mcp":     the agent went looking for it itself (brain_search, brain_rules, brain_get…)
 *
 * `brain usage --json` turns that log into what Memory › Usage shows: the memories used the most,
 * the most useful ones (they come back in many sessions, agents ask for them), the ones that never
 * served. Local only, nothing leaves the Mac. Before this log existed, the prompt hook already wrote
 * the ids it injected in hooks.log: they are read too, so the page isn't empty on day one.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import type { StoredElement } from "./elements.js";
import { expandHome } from "./utils.js";
import { readArchive } from "./archive.js";

export type UsageVia = "session" | "prompt" | "mcp";

export interface UsageEvent {
  t: string;               // ISO time
  via: UsageVia;
  ids: string[];
  session?: string;
  project?: string;
  tool?: string;           // MCP tool name
}

export interface UsageItem {
  id: string;
  kind: string;
  text: string;
  project: string;
  date: string;
  uses: number;
  sessions: number;
  picks: number;           // times an agent searched for it (brain_search, brain_get)
  last: string | null;
}

export type UsagePeriod = "week" | "month" | "year" | "all";

export interface UsageReport {
  since: string | null;    // first event known
  memories: number;        // memories in brain
  used: number;            // memories that served at least once
  uses30: number;          // uses over the last 30 days
  picks30: number;         // of which agents asked for themselves
  sessions30: number;      // sessions that got at least one memory
  byVia: Record<UsageVia, number>;
  days: { date: string; n: number }[];   // last 30 days, oldest first
  /** Used the most, over the last week, month, year, or ever (uses counted in that period) */
  top: Record<UsagePeriod, UsageItem[]>;
  useful: UsageItem[];     // came back in the most sessions, agent picks count double
  unused: UsageItem[];     // never served (oldest first), memories younger than 14 days left out
  unusedCount: number;
  archived: (UsageItem & { at: string })[];   // taken out of the memory, newest first
  archivedCount: number;
  projects: { name: string; n: number }[];
}

const MAX_BYTES = 4 * 1024 * 1024;
const KEEP_DAYS = 365;

export function usagePath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "usage.jsonl");
}

/** Add one line to the log. Never throws: memory must never break an agent. */
export function recordUsage(config: BrainConfig, ev: Omit<UsageEvent, "t"> & { t?: string }): void {
  const ids = [...new Set(ev.ids.filter(Boolean))];
  if (ids.length === 0) return;
  try {
    const file = usagePath(config);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line: UsageEvent = { t: ev.t ?? new Date().toISOString(), via: ev.via, ids };
    if (ev.session) line.session = ev.session;
    if (ev.project) line.project = ev.project;
    if (ev.tool) line.tool = ev.tool;
    fs.appendFileSync(file, JSON.stringify(line) + "\n", "utf8");
    if (fs.statSync(file).size > MAX_BYTES) compact(file);
  } catch { /* best effort */ }
}

/** Keep the last year only, once the file gets big. */
function compact(file: string): void {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  const kept = fs.readFileSync(file, "utf8").split("\n").filter(l => {
    const m = l.match(/"t":"([^"]+)"/);
    return m && m[1] >= cutoff;
  });
  fs.writeFileSync(file, kept.join("\n") + "\n", "utf8");
}

function parseLog(raw: string): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const l of raw.split("\n")) {
    if (!l.trim()) continue;
    try {
      const e = JSON.parse(l) as UsageEvent;
      if (e && e.t && Array.isArray(e.ids)) out.push(e);
    } catch { /* skip */ }
  }
  return out;
}

/** The prompt hook's lines in hooks.log, from before usage.jsonl existed. */
export function parseHooksLog(raw: string, before: string | null): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const l of raw.split("\n")) {
    const m = l.match(/^(\S+) \[prompt\] INFO injected \| (\{.*\})$/);
    if (!m) continue;
    const t = m[1].endsWith("Z") ? m[1] : `${m[1]}Z`;
    if (before && t >= before) continue;
    try {
      const d = JSON.parse(m[2]) as { ids?: string[]; session?: string; project?: string };
      if (d.ids?.length) out.push({ t, via: "prompt", ids: d.ids, session: d.session, project: d.project });
    } catch { /* skip */ }
  }
  return out;
}

export function readUsage(config: BrainConfig): UsageEvent[] {
  const base = expandHome(config.brainPath);
  let events: UsageEvent[] = [];
  try { events = parseLog(fs.readFileSync(usagePath(config), "utf8")); } catch { /* none yet */ }
  const first = events.reduce<string | null>((a, e) => (a === null || e.t < a ? e.t : a), null);
  try {
    const hooks = fs.readFileSync(path.join(base, ".state", "logs", "hooks.log"), "utf8");
    events = parseHooksLog(hooks, first).concat(events);
  } catch { /* no log */ }
  return events.sort((a, b) => a.t.localeCompare(b.t));
}

function allElements(config: BrainConfig): { el: StoredElement; project: string }[] {
  const dir = path.join(expandHome(config.brainPath), ".state", "proj");
  const out: { el: StoredElement; project: string }[] = [];
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".json")); } catch { return out; }
  for (const f of files) {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { id: string; elements?: StoredElement[] };
      for (const el of state.elements ?? []) out.push({ el, project: state.id.replace(/^proj_/, "") });
    } catch { /* skip */ }
  }
  return out;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

export function usageReport(config: BrainConfig, opts: { now?: number; events?: UsageEvent[] } = {}): UsageReport {
  const now = opts.now ?? Date.now();
  const events = opts.events ?? readUsage(config);
  const elements = allElements(config).filter(x => !(x.el.kind === "mesure" && x.el.financial));
  const known = new Map(elements.map(x => [x.el.id, x]));

  // brain_rules hands over a whole list: only a search or a get is the agent picking a memory
  const isPick = (e: UsageEvent) => e.via === "mcp" && e.tool !== "brain_rules";
  type Acc = { uses: number; sessions: Set<string>; picks: number; last: string | null; times: string[] };
  const acc = new Map<string, Acc>();
  const since30 = new Date(now - 30 * 86_400_000).toISOString();
  const days = new Map<string, number>();
  for (let i = 29; i >= 0; i--) days.set(dayKey(new Date(now - i * 86_400_000)), 0);
  const byVia: Record<UsageVia, number> = { session: 0, prompt: 0, mcp: 0 };
  const sessions30 = new Set<string>();
  const projects = new Map<string, number>();
  let uses30 = 0, picks30 = 0;

  for (const e of events) {
    const ids = e.ids.filter(id => known.has(id));
    if (ids.length === 0) continue;
    const recent = e.t >= since30;
    for (const id of ids) {
      const a = acc.get(id) ?? { uses: 0, sessions: new Set<string>(), picks: 0, last: null, times: [] };
      a.uses++;
      a.times.push(e.t);
      if (e.session) a.sessions.add(e.session);
      if (isPick(e)) a.picks++;
      if (!a.last || e.t > a.last) a.last = e.t;
      acc.set(id, a);
      if (recent) {
        uses30++;
        byVia[e.via] = (byVia[e.via] ?? 0) + 1;
        if (isPick(e)) picks30++;
        const p = known.get(id)!.project;
        projects.set(p, (projects.get(p) ?? 0) + 1);
      }
    }
    if (recent) {
      if (e.session) sessions30.add(e.session);
      const k = e.t.slice(0, 10);
      if (days.has(k)) days.set(k, days.get(k)! + ids.length);
    }
  }

  const item = (id: string): UsageItem => {
    const x = known.get(id)!, a = acc.get(id);
    return {
      id, kind: x.el.kind, text: x.el.texte, project: x.project, date: x.el.date ?? "",
      uses: a?.uses ?? 0, sessions: a?.sessions.size ?? 0, picks: a?.picks ?? 0, last: a?.last ?? null,
    };
  };
  const usedIds = [...acc.keys()];
  const LIST = 20;
  const topSince = (since: string | null) => usedIds
    .map(id => ({ ...item(id), uses: since ? acc.get(id)!.times.filter(t => t >= since).length : acc.get(id)!.uses }))
    .filter(u => u.uses > 0)
    .sort((a, b) => b.uses - a.uses || (b.last ?? "").localeCompare(a.last ?? ""))
    .slice(0, LIST);
  const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
  const top: Record<UsagePeriod, UsageItem[]> = {
    week: topSince(ago(7)), month: topSince(ago(30)), year: topSince(ago(365)), all: topSince(null),
  };
  const score = (u: UsageItem) => u.sessions + 2 * u.picks;
  const useful = usedIds.map(item)
    .filter(u => u.sessions >= 2 || u.picks >= 1)
    .sort((a, b) => score(b) - score(a) || b.uses - a.uses)
    .slice(0, LIST);
  const young = new Date(now - 14 * 86_400_000).toISOString().slice(0, 10);
  const never = elements
    .filter(x => !acc.has(x.el.id) && (x.el.date ?? "") < young)
    .sort((a, b) => (a.el.date ?? "").localeCompare(b.el.date ?? ""));

  const archive = Object.values(readArchive(config)).sort((a, b) => b.at.localeCompare(a.at));
  const archived = archive.slice(0, 300).map(x => ({
    id: x.id, kind: x.element.kind, text: x.element.texte, project: x.state.replace(/^proj_/, ""),
    date: x.element.date ?? "", uses: acc.get(x.id)?.uses ?? 0, sessions: acc.get(x.id)?.sessions.size ?? 0,
    picks: acc.get(x.id)?.picks ?? 0, last: acc.get(x.id)?.last ?? null, at: x.at,
  }));

  return {
    since: events.length ? events[0].t : null,
    memories: elements.length,
    used: acc.size,
    uses30, picks30,
    sessions30: sessions30.size,
    byVia,
    days: [...days].map(([date, n]) => ({ date, n })),
    top, useful,
    unused: never.slice(0, 400).map(x => item(x.el.id)),
    unusedCount: never.length,
    archived,
    archivedCount: archive.length,
    projects: [...projects].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 6),
  };
}
