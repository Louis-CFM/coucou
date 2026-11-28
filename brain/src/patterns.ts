/**
 * brain patterns — what you keep asking Claude to do, that could become a skill.
 *
 * Not topics, not projects: TASKS. Inside each project, the conversations are read (title + the
 * first thing you asked) and Claude spots the requests that come back again and again, e.g.
 * "Recreate a Reel in my brand from another Reel". Each pattern keeps the conversations it was
 * found in, so a real skill can be written from them later (`brain skill <id>`), reviewed, and
 * installed in ~/.claude/skills only when you click.
 *
 * Then one more call merges the same task found in several projects or batches ("Trier les mails
 * du matin" and "Trier la boîte mail du matin" are one pattern).
 *
 * Results are cached in ~/CoucouBrain/.state/patterns.json. A project is analysed again only when
 * its set of conversations changed, so the page loads instantly and costs nothing when idle.
 * The LLM is `claude -p` (the user's own Claude), called only on demand. Every prompt carries the
 * internal marker, so these runs never end up in the index as if you had typed them.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import { getAllConversations, getConversationMessages, getFirstRequests } from "./rawindex.js";
import { maskSecrets } from "./mask.js";
import { expandHome } from "./utils.js";
import { INTERNAL_MARKER } from "./digest.js";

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
  /** The same tasks merged across projects; valid while `hash` matches the per-project patterns */
  fusion?: { hash: string; patterns: SkillPattern[] };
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
    if (isProgrammatic(firsts.get(c.convId) ?? "")) continue;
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

/** Conversations a program started (brain, tests), not you: they would look like very regular "tasks". */
export function isProgrammatic(firstRequest: string): boolean {
  return firstRequest.includes("coucou-brain-internal")
    || firstRequest.startsWith("Génère 6 à 10 keywords de recherche")
    || /^Réponds UNIQUEMENT (avec|en) (du )?JSON/i.test(firstRequest);
}

export function projectHash(p: ProjectInput): string {
  return crypto.createHash("sha1").update(p.items.map(i => i.id).sort().join("\n")).digest("hex").slice(0, 16);
}

// ── Finding patterns ──────────────────────────────────────────────────────────

export function buildPatternPrompt(projet: string, items: ProjectInput["items"], language = "fr"): string {
  const lines = items.map((it, i) => `[${i}] ${it.date} | ${it.titre} | ${it.demande}`).join("\n");
  return `${INTERNAL_MARKER}
Voici des conversations d'un utilisateur avec Claude, dans son projet « ${projet} ».
Chaque ligne : [numéro] date | titre | ce qu'il a demandé au début.

${lines}

Trouve les TÂCHES qu'il redemande régulièrement à Claude : le même genre de demande, revenu dans au
moins ${MIN_CONVERSATIONS} conversations, qui pourrait devenir un skill Claude (une procédure qu'on décrit une
fois et qu'on rejoue en donnant juste l'entrée). Exemples de bons patterns : « Recréer un Reel dans ma DA
à partir d'un Reel existant », « Écrire la description X d'un Reel », « Préparer une release de l'app ».
Pas des sujets ni des noms de projets (« brain », « coucou »), pas des questions ponctuelles, pas de
simple discussion. Ignore les conversations lancées par un programme et pas par lui : prompts
automatiques qui demandent du JSON, extraction de résumés, tests d'outils (lire un fichier, lister un
dossier, lister les outils disponibles).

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
  mergeIfNeeded(config, cache, llm);
  writeCache(config, cache);
  return toResult(cache, 0);
}

// ── Merging the same task found in several places ─────────────────────────────

function rawPatterns(cache: PatternsCache): SkillPattern[] {
  return Object.values(cache.projets).flatMap(p => p.patterns);
}

function rawHash(cache: PatternsCache): string {
  return crypto.createHash("sha1").update(rawPatterns(cache).map(p => `${p.id}:${p.count}`).sort().join("\n")).digest("hex").slice(0, 16);
}

export function buildMergePrompt(list: SkillPattern[], language = "fr"): string {
  const lines = list.map((p, i) => `[${i}] ${p.nom} — ${p.description} (${p.projet}, ${p.count} fois)`).join("\n");
  return `${INTERNAL_MARKER}
Voici des tâches qu'un utilisateur demande régulièrement à Claude, trouvées projet par projet :

${lines}

Regroupe celles qui sont LA MÊME tâche (même entrée, même résultat attendu), même si elles viennent de
projets différents ou sont formulées autrement. Ne regroupe pas deux tâches seulement voisines. Retire
celles qui ne sont pas une tâche qu'il fait lui-même (programme, test d'outil, extraction automatique).

Réponds en JSON, langue : ${language} :
{"groupes":[{"nom":"verbe à l'infinitif, 60 caractères max","description":"une phrase","membres":[numéros]}]}
Chaque numéro gardé apparaît dans un seul groupe ; une tâche seule forme son propre groupe.`;
}

export function applyMerge(reply: string, list: SkillPattern[], previous: SkillPattern[] = [], now = Date.now()): SkillPattern[] | null {
  const data = extractJson<{ groupes?: { nom?: string; description?: string; membres?: number[] }[] }>(reply);
  if (!data?.groupes) return null;
  const prev = new Map(previous.map(p => [p.id, p]));
  const used = new Set<number>();
  const out: SkillPattern[] = [];
  for (const g of data.groupes) {
    const idx = [...new Set((g.membres ?? []).filter(n => Number.isInteger(n) && n >= 0 && n < list.length && !used.has(n)))];
    if (!idx.length) continue;
    idx.forEach(n => used.add(n));
    const members = idx.map(n => list[n]!);
    const convs = new Map<string, PatternConversation>();
    for (const m of members) for (const c of m.conversations) convs.set(c.id, c);
    const conversations = [...convs.values()].sort((a, b) => a.date.localeCompare(b.date));
    if (conversations.length < MIN_CONVERSATIONS) continue;
    const projets = [...new Set(members.sort((a, b) => b.count - a.count).map(m => m.projet))];
    const nom = (g.nom ?? members[0]!.nom).trim().slice(0, 80) || members[0]!.nom;
    const id = members.length === 1 ? members[0]!.id : slug(nom);
    const drafted = prev.get(id) ?? members.find(m => m.skillPath);
    const dates = conversations.map(c => c.date);
    out.push({
      id, nom,
      description: (g.description ?? members[0]!.description).trim().slice(0, 240),
      projet: projets.join(", "),
      conversations,
      count: conversations.length,
      freqJours: frequency(dates),
      histogram: histogram(dates, 10, now),
      ...(drafted?.skillPath ? { skillPath: drafted.skillPath, skillName: drafted.skillName, installe: drafted.installe } : {}),
    });
  }
  return out.sort((a, b) => b.count - a.count || a.nom.localeCompare(b.nom));
}

function mergeIfNeeded(config: BrainConfig, cache: PatternsCache, llm: Llm): void {
  const list = rawPatterns(cache);
  const hash = rawHash(cache);
  if (cache.fusion?.hash === hash) return;
  if (list.length < 2) { cache.fusion = { hash, patterns: list }; return; }
  try {
    const merged = applyMerge(llm(buildMergePrompt(list, config.language), config.chunkModel), list, cache.fusion?.patterns);
    cache.fusion = { hash, patterns: merged ?? list };
  } catch {
    cache.fusion = undefined;   // try again next time; the page shows the unmerged list meanwhile
  }
}

/** Cache only, no LLM: what the page shows on load. */
export function readPatterns(config: BrainConfig): PatternsResult {
  const cache = readCache(config);
  const stale = collectProjects(config).filter(p => cache.projets[p.projet]?.hash !== projectHash(p)).length;
  return toResult(cache, stale);
}

function toResult(cache: PatternsCache, stale: number): PatternsResult {
  const merged = cache.fusion && cache.fusion.hash === rawHash(cache) ? cache.fusion.patterns : null;
  const patterns = [...(merged ?? rawPatterns(cache))]
    .sort((a, b) => b.count - a.count || a.nom.localeCompare(b.nom));
  return { generatedAt: cache.generatedAt, stale, patterns };
}

function findInCache(cache: PatternsCache, id: string): SkillPattern | null {
  const merged = cache.fusion?.patterns.find(x => x.id === id);
  if (merged) return merged;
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
  return `${INTERNAL_MARKER}
Un utilisateur demande régulièrement la même tâche à Claude : « ${pattern.nom} » (${pattern.description}),
dans son projet « ${pattern.projet} », ${pattern.count} fois. Voici ses dernières conversations sur cette tâche,
de la plus récente à la plus ancienne :

${material}

Écris le skill Claude Code qui fait cette tâche comme il l'attend, pour qu'il n'ait plus qu'à donner l'entrée.
Tire tout de ces conversations : ce qu'il fournit à chaque fois, les étapes, ses préférences et ses
corrections (ce qu'il a redemandé, refusé ou fait refaire), le format du résultat. N'invente rien qu'on ne
voit pas dans les conversations. Pas de secret, pas de clé, pas de chemin personnel.
Ses habitudes changent : quand deux conversations se contredisent, la plus récente l'emporte, et tu
n'écris que la règle actuelle. N'écris aucun lien, URL, nom de domaine ou @ qui n'apparaît pas tel quel,
lettre pour lettre, dans ses messages (MOI) ; dans le doute, laisse-le de côté.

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
