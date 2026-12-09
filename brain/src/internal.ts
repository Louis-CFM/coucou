/**
 * brain's own Claude Code sessions (digests, Mochis, exports) run from temporary folders
 * (`brain-digest-XXXXXX`, …). They must never become memories. The marker in the prompt is the
 * first check; the folder name is the second, for the sessions where the marker sits past the
 * part of the file that is read.
 *
 * `forgetInternalSessions` cleans a memory that took some in: their record pages go, their
 * sessions are marked ignored, and the memories they alone brought are dropped (memories that
 * other conversations also brought only lose that source).
 */
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import type { StoredElement } from "./elements.js";
import { Manifest } from "./manifest.js";
import { expandHome, shortId } from "./utils.js";

export const BRAIN_TMP_RE = /brain-(?:digest|mochi|export)-[A-Za-z0-9]{6}(?=$|[/\\])/;

export function isBrainTempPath(p: string): boolean {
  return BRAIN_TMP_RE.test(p);
}

type StateFile = { id: string; elements: StoredElement[] };

export function forgetInternalSessions(config: BrainConfig): { sessions: number; records: number; memories: number } {
  const base = expandHome(config.brainPath);
  const manifest = new Manifest(config.brainPath);
  // A session digested more than once got a new record id each time (rec_<date>_<project>_<short>),
  // so its traces are found by the short id that ends them, whatever the project in between.
  const shorts = new Set<string>();
  let sessions = 0;
  try {
    for (const s of manifest.getAllSessions()) {
      if (!isBrainTempPath(s.project_path) && !isBrainTempPath(s.jsonl_path)) continue;
      shorts.add(shortId(s.id));
      if (s.status === "ignored") continue;
      manifest.markSessionIgnored(s.id, "brain's own session");
      sessions++;
    }
  } finally { manifest.close(); }
  if (!shorts.size) return { sessions, records: 0, memories: 0 };
  const fromThem = (src: string) => { const m = /_([0-9a-f]{8})$/i.exec(src); return !!m && shorts.has(m[1].toLowerCase()); };

  let records = 0;
  const rdir = path.join(base, "records");
  let rfiles: string[] = [];
  try { rfiles = fs.readdirSync(rdir); } catch { /* none */ }
  for (const f of rfiles) {
    const m = /_([0-9a-f]{8})\.md$/i.exec(f);
    if (m && shorts.has(m[1].toLowerCase())) { fs.rmSync(path.join(rdir, f), { force: true }); records++; }
  }

  let memories = 0;
  const dir = path.join(base, ".state", "proj");
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".json")); } catch { /* none */ }
  for (const f of files) {
    const file = path.join(dir, f);
    let state: StateFile;
    try { state = JSON.parse(fs.readFileSync(file, "utf8")) as StateFile; } catch { continue; }
    if (!Array.isArray(state.elements)) continue;
    let changed = false;
    const keep: StoredElement[] = [];
    for (const e of state.elements) {
      const all = e.sources ?? [];
      const sources = all.filter(s => !fromThem(s));
      if (sources.length === all.length) { keep.push(e); continue; }
      changed = true;
      if (sources.length) keep.push({ ...e, sources }); else memories++;
    }
    if (!changed) continue;
    const id = String(state.id ?? path.basename(f, ".json"));
    if (keep.length || !id.startsWith("proj_")) { fs.writeFileSync(file, JSON.stringify({ ...state, elements: keep }, null, 2), "utf8"); continue; }
    // A project these sessions alone made up: its state and its page go too.
    fs.rmSync(file, { force: true });
    fs.rmSync(path.join(base, "projects", `${id.replace(/^proj_/, "")}.md`), { force: true });
  }
  return { sessions, records, memories };
}
