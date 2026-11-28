/**
 * brain patterns — what you keep asking Claude to do, that could become a skill.
 *
 * Not topics, not projects: TASKS. Inside each project, the conversations are read (title + the
 * first thing you asked) and Claude spots the requests that come back again and again, e.g.
 * "Recreate a Reel in my brand from another Reel". Each pattern keeps the conversations it was
 * found in, so a real skill can be written from them later (`brain skill <id>`), reviewed, and
 * installed in ~/.claude/skills only when you click.
 *
 * Results are cached in ~/CoucouBrain/.state/patterns.json. A project is analysed again only when
 * its set of conversations changed, so the page loads instantly and costs nothing when idle.
 * The LLM is `claude -p` (the user's own Claude), called only on demand.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import { getAllConversations, getConversationMessages, getFirstRequests } from "./rawindex.js";
import { maskSecrets } from "./mask.js";
import { expandHome } from "./utils.js";

export type Llm = (prompt: string, model: string) => string;

export interface PatternConversation { id: string; titre: string; date: string }

export interface SkillPattern {
  /** Stable id: project + task name, slugged */
  id: string;
  /** The task, as a short infinitive phrase ("Recréer un Reel dans ma DA à partir d'un autre") */
  nom: string;
  /** One sentence: what you ask each time */
  description: string;
  projet: string;
  conversations: PatternConversation[];
  count: number;
  /** Average days between occurrences (null if one date) */
  freqJours: number | null;
  /** Count per week for the last 10 weeks (index 0 = oldest) */
  histogram: number[];
  /** Draft written by `brain skill` (absolute path), if any */
  skillPath?: string;
  /** Skill name (kebab-case) of the draft, if any */
  skillName?: string;
  /** Installed in ~/.claude/skills */
  installe?: boolean;
}

export interface PatternsCache {
  version: 1;
  generatedAt: string | null;
  /** Hash of each analysed project's conversation ids: a project is re-analysed when it changes */
  projets: Record<string, { hash: string; patterns: SkillPattern[] }>;
}

export interface PatternsResult {
  generatedAt: string | null;
  /** Projects whose conversations changed since the last analysis (the page offers to refresh) */
  stale: number;
  patterns: SkillPattern[];
}

/** Below this, a project has too little history to show a pattern. */
export const MIN_CONVERSATIONS = 3;
/** Conversations sent per LLM call (big projects are split). */
const BATCH = 90;

// ── Small helpers ─────────────────────────────────────────────────────────────

export function slug(s: string): string {
  return s
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "pattern";
}

function cachePath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "patterns.json");
}

export function readCache(config: BrainConfig): PatternsCache {
  try {
    const c = JSON.parse(fs.readFileSync(cachePath(config), "utf8")) as PatternsCache;
    if (c.version === 1 && c.projets) return c;
  } catch { /* no cache yet */ }
  return { version: 1, generatedAt: null, projets: {} };
}

function writeCache(config: BrainConfig, cache: PatternsCache): void {
  const p = cachePath(config);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(cache, null, 2));
}

export function histogram(dates: string[], weeks = 10, now = Date.now()): number[] {
  const h = new Array<number>(weeks).fill(0);
  const weekMs = 7 * 24 * 3600 * 1000;
  for (const d of dates) {
    const ms = new Date(d).getTime();
    if (isNaN(ms)) continue;
    const ago = Math.floor((now - ms) / weekMs);
    if (ago >= 0 && ago < weeks) h[weeks - 1 - ago]++;
  }
  return h;
}

function frequency(dates: string[]): number | null {
  const s = dates.map(d => new Date(d).getTime()).filter(n => !isNaN(n)).sort((a, b) => a - b);
  if (s.length < 2 || s[s.length - 1]! === s[0]!) return null;
  return Math.round((s[s.length - 1]! - s[0]!) / 86_400_000 / (s.length - 1) * 10) / 10;
}

/** The first {...} block of an LLM reply, parsed. */
export function extractJson<T>(reply: string): T | null {
  const a = reply.indexOf("{"), b = reply.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(reply.slice(a, b + 1)) as T; } catch { return null; }
}

// ── Input: projects and their conversations ──────────────────────────────────

export interface ProjectInput {
  projet: string;
  items: { id: string; titre: string; date: string; demande: string }[];
}

export function collectProjects(config: BrainConfig): ProjectInput[] {
  const firsts = getFirstRequests(config);
  const byProject = new Map<string, ProjectInput>();
  for (const c of getAllConversations(config)) {
    const projet = c.project || (c.source === "desktop" ? "claude.ai" : "sessions");
    const p = byProject.get(projet) ?? { projet, items: [] };
    p.items.push({
      id: c.convId,
      titre: maskSecrets(c.convTitle ?? "").text,
      date: (c.convDate ?? "").slice(0, 10),
      demande: maskSecrets(firsts.get(c.convId) ?? "").text,
    });
    byProject.set(projet, p);
  }
  return [...byProject.values()]
    .filter(p => p.items.length >= MIN_CONVERSATIONS)
    .map(p => ({ ...p, items: p.items.sort((a, b) => a.date.localeCompare(b.date)) }));
}

export function projectHash(p: ProjectInput): string {
  return crypto.createHash("sha1").update(p.items.map(i => i.id).sort().join("\n")).digest("hex").slice(0, 16);
}

// ── Finding patterns ──────────────────────────────────────────────────────────

export function buildPatternPrompt(projet: string, items: ProjectInput["items"], language = "fr"): string {
  const lines = items.map((it, i) => `[${i}] ${it.date} | ${it.titre} | ${it.demande}`).join("\n");
  return `Voici des conversations d'un utilisateur avec Claude, dans son projet « ${projet} ».
Chaque ligne : [numéro] date | titre | ce qu'il a demandé au début.

${lines}

Trouve les TÂCHES qu'il redemande régulièrement à Claude : le même genre de demande, revenu dans au
moins ${MIN_CONVERSATIONS} conversations, qui pourrait devenir un skill Claude (une procédure qu'on décrit une
fois et qu'on rejoue en donnant juste l'entrée). Exemples de bons patterns : « Recréer un Reel dans ma DA
à partir d'un Reel existant », « Écrire la description X d'un Reel », « Préparer une release de l'app ».
Pas des sujets ni des noms de projets (« brain », « coucou »), pas des questions ponctuelles, pas de
simple discussion.

Réponds en JSON, langue : ${language} :
{"patterns":[{"nom":"verbe à l'infinitif, 60 caractères max","description":"une phrase : ce qu'il demande à chaque fois","conversations":[numéros]}]}
5 patterns au plus, du plus fréquent au moins fréquent. Si rien ne se répète vraiment : {"patterns":[]}.`;
}

export function parsePatternReply(reply: string, projet: string, items: ProjectInput["items"], now = Date.now()): SkillPattern[] {
  const data = extractJson<{ patterns?: { nom?: string; description?: string; conversations?: number[] }[] }>(reply);
  const out: SkillPattern[] = [];
  for (const p of data?.patterns ?? []) {
    const nom = (p.nom ?? "").trim().slice(0, 80);
    if (!nom) continue;
    const idx = [...new Set((p.conversations ?? []).filter(n => Number.isInteger(n) && n >= 0 && n < items.length))];
    if (idx.length < MIN_CONVERSATIONS) continue;
    const convs = idx.map(i => items[i]!).sort((a, b) => a.date.localeCompare(b.date));
    const dates = convs.map(c => c.date);
    out.push({
      id: slug(`${projet}-${nom}`),
      nom,
      description: (p.description ?? "").trim().slice(0, 240),
      projet,
      conversations: convs.map(c => ({ id: c.id, titre: c.titre, date: c.date })),
      count: convs.length,
      freqJours: frequency(dates),
      histogram: histogram(dates, 10, now),
    });
  }
  return out;
}

/**
 * Analyse the projects whose conversations changed (all of them with `force`), keep the rest
 * from the cache. `onProgress` gets (done, total, project).
 */
export function findPatterns(
  config: BrainConfig,
  llm: Llm,
  opts: { force?: boolean; onProgress?: (done: number, total: number, projet: string) => void } = {},
): PatternsResult {
  const cache = readCache(config);
  const projects = collectProjects(config);
  const todo = projects.filter(p => opts.force || cache.projets[p.projet]?.hash !== projectHash(p));
  let done = 0;
  for (const p of todo) {
    opts.onProgress?.(done, todo.length, p.projet);
    const found: SkillPattern[] = [];
    for (let i = 0; i < p.items.length; i += BATCH) {
      const batch = p.items.slice(i, i + BATCH);
      if (batch.length < MIN_CONVERSATIONS) continue;
      try {
        found.push(...parsePatternReply(llm(buildPatternPrompt(p.projet, batch, config.language), config.chunkModel), p.projet, batch));
      } catch {
        // one failed batch must not lose the others
      }
    }
    // keep the skill drafts already made for patterns that are still there
    const previous = new Map((cache.projets[p.projet]?.patterns ?? []).map(x => [x.id, x]));
    const merged = new Map<string, SkillPattern>();
    for (const f of found) {
      const prev = previous.get(f.id);
      const same = merged.get(f.id);
      const pat = same ? { ...same, conversations: [...same.conversations, ...f.conversations] } : f;
      if (same) { pat.count = pat.conversations.length; pat.freqJours = frequency(pat.conversations.map(c => c.date)); pat.histogram = histogram(pat.conversations.map(c => c.date)); }
      merged.set(f.id, prev ? { ...pat, skillPath: prev.skillPath, skillName: prev.skillName, installe: prev.installe } : pat);
    }
    cache.projets[p.projet] = { hash: projectHash(p), patterns: [...merged.values()] };
    done++;
    writeCache(config, { ...cache, generatedAt: new Date().toISOString() });
  }
  if (todo.length) cache.generatedAt = new Date().toISOString();
  // projects that disappeared from the index
  const live = new Set(projects.map(p => p.projet));
  for (const k of Object.keys(cache.projets)) if (!live.has(k)) delete cache.projets[k];
  writeCache(config, cache);
  return toResult(cache, 0);
}

/** Cache only, no LLM: what the page shows on load. */
export function readPatterns(config: BrainConfig): PatternsResult {
  const cache = readCache(config);
  const stale = collectProjects(config).filter(p => cache.projets[p.projet]?.hash !== projectHash(p)).length;
  return toResult(cache, stale);
}

function toResult(cache: PatternsCache, stale: number): PatternsResult {
  const patterns = Object.values(cache.projets).flatMap(p => p.patterns)
    .sort((a, b) => b.count - a.count || a.nom.localeCompare(b.nom));
  return { generatedAt: cache.generatedAt, stale, patterns };
}

function findInCache(cache: PatternsCache, id: string): SkillPattern | null {
  for (const p of Object.values(cache.projets)) {
    const hit = p.patterns.find(x => x.id === id);
    if (hit) return hit;
  }
  return null;
}

// ── Writing the skill ─────────────────────────────────────────────────────────

/** Up to 6 most recent conversations of the pattern, condensed (your words in full, Claude's replies trimmed). */
export function skillMaterial(config: BrainConfig, pattern: SkillPattern, budget = 45_000): string {
  const recent = [...pattern.conversations].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const parts: string[] = [];
  let used = 0;
  for (const c of recent) {
    const d = getConversationMessages(config, c.id);
    if (!d) continue;
    const lines = [`### ${c.date} — ${c.titre}`];
    for (const m of d.messages) {
      const t = maskSecrets(m.text.replace(/\s+\n/g, "\n").trim()).text;
      lines.push(m.role === "human" ? `MOI : ${t.slice(0, 1500)}` : `CLAUDE : ${t.slice(0, 500)}`);
    }
    const block = lines.join("\n");
    if (used + block.length > budget) { parts.push(block.slice(0, Math.max(0, budget - used))); break; }
    parts.push(block); used += block.length;
  }
  return parts.join("\n\n");
}

export function buildSkillPrompt(pattern: SkillPattern, material: string, language = "fr"): string {
  return `Un utilisateur demande régulièrement la même tâche à Claude : « ${pattern.nom} » (${pattern.description}),
dans son projet « ${pattern.projet} », ${pattern.count} fois. Voici ses dernières conversations sur cette tâche :

${material}

Écris le skill Claude Code qui fait cette tâche comme il l'attend, pour qu'il n'ait plus qu'à donner l'entrée.
Tire tout de ces conversations : ce qu'il fournit à chaque fois, les étapes, ses préférences et ses
corrections (ce qu'il a redemandé, refusé ou fait refaire), le format du résultat. N'invente rien qu'on ne
voit pas dans les conversations. Pas de secret, pas de clé, pas de chemin personnel.

Format (Markdown), langue : ${language} :
---
name: nom-en-kebab-case
description: une phrase qui dit QUAND utiliser ce skill (200 caractères max)
---
# Titre
## Quand l'utiliser
## Ce qu'il faut me donner
## Étapes
## Mes préférences
## À éviter
## Exemple

Réponds en JSON : {"name":"nom-en-kebab-case","markdown":"le SKILL.md complet"}`;
}

export function parseSkillReply(reply: string): { name: string; markdown: string } | null {
  const data = extractJson<{ name?: string; markdown?: string }>(reply);
  const markdown = (data?.markdown ?? "").trim();
  if (!markdown.startsWith("---")) return null;
  const fromFront = /^name:\s*([^\n]+)$/m.exec(markdown)?.[1]?.trim();
  const name = slug(data?.name || fromFront || "skill");
  return { name, markdown: markdown + "\n" };
}

/** Write the skill draft for one pattern in ~/CoucouBrain/drafts/skills/<name>/SKILL.md. */
export function generateSkill(config: BrainConfig, id: string, llm: Llm): { id: string; name: string; path: string; markdown: string } {
  const cache = readCache(config);
  const pattern = findInCache(cache, id);
  if (!pattern) throw new Error(`pattern inconnu : ${id}`);
  const material = skillMaterial(config, pattern);
  if (!material) throw new Error("conversations introuvables dans l'index (lance « brain index »)");
  const skill = parseSkillReply(llm(buildSkillPrompt(pattern, material, config.language), config.mergeModel));
  if (!skill) throw new Error("réponse de Claude illisible, réessaie");
  const dir = path.join(expandHome(config.brainPath), "drafts", "skills", skill.name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "SKILL.md");
  fs.writeFileSync(file, skill.markdown);
  pattern.skillPath = file; pattern.skillName = skill.name; pattern.installe = false;
  writeCache(config, cache);
  return { id, name: skill.name, path: file, markdown: skill.markdown };
}

/**
 * Copy the reviewed draft to ~/.claude/skills/<name>/SKILL.md. An existing skill of the same name
 * is kept as SKILL.md.backup-<date> first. Called only after an explicit click in the app.
 */
export function installSkill(config: BrainConfig, id: string, skillsDir = path.join(expandHome("~/.claude"), "skills")): { path: string; backup: string | null } {
  const cache = readCache(config);
  const pattern = findInCache(cache, id);
  if (!pattern?.skillPath || !pattern.skillName || !fs.existsSync(pattern.skillPath)) throw new Error("pas de brouillon pour ce pattern");
  const dir = path.join(skillsDir, pattern.skillName);
  const dest = path.join(dir, "SKILL.md");
  fs.mkdirSync(dir, { recursive: true });
  let backup: string | null = null;
  if (fs.existsSync(dest)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    backup = `${dest}.backup-${stamp}`;
    fs.copyFileSync(dest, backup);
  }
  fs.copyFileSync(pattern.skillPath, dest);
  pattern.installe = true;
  writeCache(config, cache);
  return { path: dest, backup };
}
