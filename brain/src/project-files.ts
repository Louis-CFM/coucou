/**
 * What a project's own files say about the tasks done in it, and the skills that already exist.
 *
 * `brain patterns` reads conversations, but a project's files often say just as clearly what is
 * done again and again: a release checklist in CLAUDE.md, a script run by hand, a Makefile target.
 * For each project of the index, its folder is found (the `cwd` Claude Code recorded in the
 * session files) and a small snapshot is taken: a few known files, the names of the scripts, the
 * top of the folder. Nothing else is read, secrets are masked, and folders that don't look like a
 * project (no git, no README, no CLAUDE.md, no package.json) are left alone, so a session started
 * in ~ never sends the names of personal files.
 *
 * The skills the user already has (~/.claude/skills, ~/.claude/commands and each project's
 * .claude/) are listed too, so a task that already has its skill is not proposed again.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import { maskSecrets } from "./mask.js";
import { decodeClaudeProjectPath, expandHome, projectNameFromClaudePath, projectNameFromCwd } from "./utils.js";

export interface ProjectSnapshot {
  dir: string;
  /** What is sent to Claude, a few thousand characters at most */
  text: string;
  /** The files Claude may cite as evidence ("CLAUDE.md", "scripts/release.sh"…) */
  sources: string[];
  hash: string;
}

export interface ExistingSkill { name: string; description: string; where: string }

const MARKERS = [".git", "CLAUDE.md", "AGENTS.md", "README.md", "package.json", "Cargo.toml", "pyproject.toml", "Package.swift", "go.mod", "Makefile"];
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "DerivedData", "target", "venv", ".venv", "__pycache__", "Pods", ".build"]);
const SCRIPT_DIRS = ["scripts", "bin", "tools", ".github/workflows"];
const BUDGET = 6000;

function read(file: string, max: number): string | null {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 2_000_000) return null;
    const t = fs.readFileSync(file, "utf8");
    return maskSecrets(t.slice(0, max)).text.trim();
  } catch { return null; }
}

function list(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

/** A folder worth reading: a repo or a project, never the home folder or one of its parents. */
export function looksLikeProject(dir: string, home = os.homedir()): boolean {
  const d = path.resolve(dir);
  if (d === home || home.startsWith(d + path.sep) || d === path.parse(d).root) return false;
  return MARKERS.some(m => fs.existsSync(path.join(d, m)));
}

/** The working folder Claude Code recorded in the most recent session file of a ~/.claude/projects entry. */
function cwdOf(projDir: string): string | null {
  const files = list(projDir)
    .filter(e => e.isFile() && e.name.endsWith(".jsonl"))
    .map(e => { const p = path.join(projDir, e.name); try { return { p, t: fs.statSync(p).mtimeMs }; } catch { return null; } })
    .filter((x): x is { p: string; t: number } => !!x)
    .sort((a, b) => b.t - a.t);
  for (const f of files.slice(0, 3)) {
    let head = "";
    try {
      const fd = fs.openSync(f.p, "r");
      const buf = Buffer.alloc(64_000);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      head = buf.subarray(0, n).toString("utf8");
    } catch { continue; }
    const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(head);
    if (m) { try { return JSON.parse(`"${m[1]}"`) as string; } catch { /* next */ } }
  }
  return null;
}

/** Project name (as the index stores it) → its folder on disk, when it is a real project. */
export function projectDirs(config: BrainConfig): Map<string, string> {
  const out = new Map<string, string>();
  const base = expandHome(config.claudeProjectsPath);
  for (const e of list(base)) {
    if (!e.isDirectory()) continue;
    const cwd = cwdOf(path.join(base, e.name));
    const name = (cwd && projectNameFromCwd(cwd)) || projectNameFromClaudePath(e.name);
    if (out.has(name)) continue;
    const dir = cwd ?? decodeClaudeProjectPath(e.name);
    if (dir && fs.existsSync(dir) && looksLikeProject(dir)) out.set(name, dir);
  }
  for (const r of config.repoPaths ?? []) {
    const dir = expandHome(r);
    const name = path.basename(dir);
    if (!out.has(name) && fs.existsSync(dir) && looksLikeProject(dir)) out.set(name, dir);
  }
  return out;
}

function frontmatter(md: string): { name?: string; description?: string } {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  if (!m) return {};
  const get = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(m[1]!)?.[1]?.trim().replace(/^["']|["']$/g, "");
  return { name: get("name"), description: get("description") };
}

function skillsIn(claudeDir: string, where: string): ExistingSkill[] {
  const out: ExistingSkill[] = [];
  for (const e of list(path.join(claudeDir, "skills"))) {
    if (!e.isDirectory()) continue;
    const md = read(path.join(claudeDir, "skills", e.name, "SKILL.md"), 2000);
    if (md === null) continue;
    const fm = frontmatter(md);
    out.push({ name: fm.name || e.name, description: (fm.description ?? "").slice(0, 160), where });
  }
  for (const e of list(path.join(claudeDir, "commands"))) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    const md = read(path.join(claudeDir, "commands", e.name), 600) ?? "";
    const fm = frontmatter(md);
    const first = md.replace(/^---[\s\S]*?---/, "").trim().split("\n")[0] ?? "";
    out.push({ name: "/" + e.name.replace(/\.md$/, ""), description: (fm.description ?? first).slice(0, 160), where });
  }
  return out;
}

/** Skills and slash commands already there: the user's own, then each project's. */
export function existingSkills(dirs: Iterable<string>, claudeHome = expandHome("~/.claude")): ExistingSkill[] {
  const all = skillsIn(claudeHome, "~/.claude");
  for (const d of dirs) all.push(...skillsIn(path.join(d, ".claude"), path.basename(d)));
  return all;
}

const ROUTINE_HEADING = /rule|règle|workflow|release|process|checklist|step|étape|command|build|deploy|test|publish|routine|todo|how to|comment/i;

/**
 * The part of an instructions file that says what is done again and again: its sections about
 * rules, releases, builds, steps come first (they hold the routines), then the rest, up to `max`.
 */
export function routines(md: string, max: number): string {
  if (md.length <= max) return md;
  const sections = md.split(/\n(?=#{1,4} )/);
  const ranked = sections
    .map((s, i) => ({ s, i, hot: ROUTINE_HEADING.test(s.split("\n")[0] ?? "") }))
    .sort((a, b) => Number(b.hot) - Number(a.hot) || a.i - b.i);
  const kept: { s: string; i: number }[] = [];
  let used = 0;
  for (const r of ranked) {
    if (used >= max) break;
    const part = r.s.slice(0, max - used);
    kept.push({ s: part, i: r.i }); used += part.length + 1;
  }
  return kept.sort((a, b) => a.i - b.i).map(k => k.s).join("\n");
}

/** The snapshot of one project folder (see the top of this file). */
export function snapshotProject(dir: string): ProjectSnapshot {
  const parts: string[] = [];
  const sources: string[] = [];
  let used = 0;
  const add = (label: string, body: string, source = true) => {
    if (!body || used >= BUDGET) return;
    const block = `--- ${label}\n${body}`.slice(0, BUDGET - used);
    parts.push(block); used += block.length;
    if (source) sources.push(label);
  };

  for (const f of ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]) add(f, routines(read(path.join(dir, f), 40_000) ?? "", 2600));
  add("README.md", read(path.join(dir, "README.md"), 700) ?? "");

  const pkg = read(path.join(dir, "package.json"), 20_000);
  if (pkg) {
    try {
      const scripts = (JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts;
      if (scripts && Object.keys(scripts).length) {
        add("package.json", Object.entries(scripts).slice(0, 25).map(([k, v]) => `${k}: ${String(v).slice(0, 100)}`).join("\n"));
      }
    } catch { /* not JSON */ }
  }
  const mk = read(path.join(dir, "Makefile"), 20_000);
  if (mk) {
    const targets = [...mk.matchAll(/^([A-Za-z0-9_.-]+):(?!=)/gm)].map(m => m[1]!).filter(t => !t.startsWith(".")).slice(0, 30);
    if (targets.length) add("Makefile", "cibles : " + targets.join(", "));
  }
  for (const sd of SCRIPT_DIRS) {
    const names = list(path.join(dir, sd)).filter(e => e.isFile() && !e.name.startsWith(".")).map(e => e.name).slice(0, 30);
    if (!names.length) continue;
    add(`${sd}/`, names.join(", "), false);
    for (const n of names) sources.push(`${sd}/${n}`);
  }
  const top = list(dir)
    .filter(e => !SKIP.has(e.name) && (!e.name.startsWith(".") || e.name === ".github" || e.name === ".claude"))
    .map(e => e.isDirectory() ? e.name + "/" : e.name)
    .sort().slice(0, 40);
  if (top.length) add("dossier", top.join(", "), false);

  const text = parts.join("\n\n");
  return { dir, text, sources, hash: crypto.createHash("sha1").update(text).digest("hex").slice(0, 16) };
}
