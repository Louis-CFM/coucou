/**
 * Archived memories: taken out of the memory the agents read (hooks, MCP, Search, Graph), kept
 * aside in ~/CoucouBrain/.state/archived.json so they can come back with one click.
 *
 * Archiving never deletes: `brain restore` puts a memory back where it was. And an archived memory
 * stays out even if a later ingestion finds it again (same text → same id): saving a project's
 * state leaves out the archived ids.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import type { StoredElement } from "./elements.js";
import { expandHome } from "./utils.js";

export interface ArchivedEntry {
  id: string;
  /** The state file it came from: proj_<slug>, louis, lessons */
  state: string;
  element: StoredElement;
  at: string;
}

export function archivePath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "archived.json");
}

function stateDir(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "proj");
}

export function readArchive(config: BrainConfig): Record<string, ArchivedEntry> {
  try {
    const d = JSON.parse(fs.readFileSync(archivePath(config), "utf8")) as { entries?: Record<string, ArchivedEntry> };
    return d.entries ?? {};
  } catch {
    return {};
  }
}

function writeArchive(config: BrainConfig, entries: Record<string, ArchivedEntry>): void {
  const file = archivePath(config);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ entries }, null, 2), "utf8");
}

export function archivedIds(config: BrainConfig): Set<string> {
  return new Set(Object.keys(readArchive(config)));
}

/** Leave the archived memories out of a state about to be saved. */
export function withoutArchived<T extends { elements: StoredElement[] }>(state: T, config: BrainConfig): T {
  const gone = archivedIds(config);
  if (gone.size) state.elements = state.elements.filter(e => !gone.has(e.id));
  return state;
}

type StateFile = { id: string; elements: StoredElement[] };

function eachState(config: BrainConfig, fn: (file: string, state: StateFile) => boolean): void {
  const dir = stateDir(config);
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".json")); } catch { return; }
  for (const f of files) {
    const file = path.join(dir, f);
    let state: StateFile;
    try { state = JSON.parse(fs.readFileSync(file, "utf8")) as StateFile; } catch { continue; }
    if (!Array.isArray(state.elements)) continue;
    if (fn(file, state)) fs.writeFileSync(file, JSON.stringify(state, null, 2), "utf8");
  }
}

/** Take these memories out of the memory. Returns how many were found and archived. */
export function archiveMemories(config: BrainConfig, ids: string[], now = new Date()): number {
  const wanted = new Set(ids);
  const entries = readArchive(config);
  let n = 0;
  eachState(config, (_file, state) => {
    const keep: StoredElement[] = [];
    for (const e of state.elements) {
      if (wanted.has(e.id)) {
        entries[e.id] = { id: e.id, state: state.id, element: e, at: now.toISOString() };
        n++;
      } else keep.push(e);
    }
    if (keep.length === state.elements.length) return false;
    state.elements = keep;
    return true;
  });
  if (n) writeArchive(config, entries);
  return n;
}

/** Put archived memories back where they were. Returns how many came back. */
export function restoreMemories(config: BrainConfig, ids: string[]): number {
  const entries = readArchive(config);
  const back = ids.map(id => entries[id]).filter((e): e is ArchivedEntry => !!e);
  if (!back.length) return 0;
  const byState = new Map<string, ArchivedEntry[]>();
  for (const e of back) byState.set(e.state, [...(byState.get(e.state) ?? []), e]);
  const done = new Set<string>();
  eachState(config, (_file, state) => {
    const list = byState.get(state.id);
    if (!list) return false;
    const have = new Set(state.elements.map(e => e.id));
    for (const e of list) {
      if (!have.has(e.id)) state.elements.push(e.element);
      done.add(e.id);
    }
    return true;
  });
  // a state file gone since: write it back with just these memories
  for (const [id, list] of byState) {
    const missing = list.filter(e => !done.has(e.id));
    if (!missing.length) continue;
    fs.mkdirSync(stateDir(config), { recursive: true });
    const elements = missing.map(e => e.element), day = new Date().toISOString().slice(0, 10);
    const state = id.startsWith("proj_")
      ? { id, title: id.replace(/^proj_/, ""), goal: "", stack: "", remote: null, repoSources: [], recordSources: [],
          etatActuel: "", linkedProjects: [], linkedPeople: [], elements, created: day, updated: day }
      : { id, elements, updated: day };
    fs.writeFileSync(path.join(stateDir(config), `${id}.json`), JSON.stringify(state, null, 2), "utf8");
    for (const e of missing) done.add(e.id);
  }
  for (const id of done) delete entries[id];
  writeArchive(config, entries);
  return done.size;
}
