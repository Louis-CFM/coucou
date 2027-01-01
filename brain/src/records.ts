/**
 * The record pages (~/CoucouBrain/records/*.md): one per digested conversation, with its summary
 * and what was decided or learned. Memories point to records (`sources: ["rec_…"]`), records point to
 * the conversation (`sources: ["session:<id>"]`): this index joins the two.
 */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import type { BrainConfig } from "./config.js";
import { expandHome, toSlug } from "./utils.js";

export interface RecordPage {
  id: string;
  file: string;
  title: string;
  updated: string | null;
  /** Conversation ids (raw index) the record was written from */
  convIds: string[];
  /** "## Title" sections: their text (summary) or their list items */
  sections: { title: string; text: string; items: string[] }[];
}

const cache = new Map<string, { mtime: number; byId: Map<string, RecordPage>; byConv: Map<string, RecordPage> }>();

/** Markdown kept readable: [[links]] lose their brackets, **bold** its stars, trailing ids go. */
export function plain(s: string): string {
  return s
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[(?:proj_|rec_|people_)?([^\]]+)\]\]/g, (_, x: string) => x.replace(/[-_]/g, " "))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+\^[\w-]+$/, "")
    .trim();
}

export function parseSections(body: string): RecordPage["sections"] {
  const out: RecordPage["sections"] = [];
  for (const part of body.split(/\n(?=## )/)) {
    const m = /^## (.+)\n?([\s\S]*)$/.exec(part.trim());
    if (!m) continue;
    const lines = m[2]!.split("\n");
    const items = lines.filter(l => /^\s*[-*] /.test(l)).map(l => plain(l.replace(/^\s*[-*] /, ""))).filter(Boolean);
    const text = plain(lines.filter(l => !/^\s*[-*] /.test(l)).join("\n").trim());
    out.push({ title: plain(m[1]!), text, items });
  }
  return out;
}

function load(config: BrainConfig) {
  const dir = path.join(expandHome(config.brainPath), "records");
  let mtime = 0;
  try { mtime = fs.statSync(dir).mtimeMs; } catch { /* no records yet */ }
  const hit = cache.get(dir);
  if (hit && hit.mtime === mtime) return hit;
  const byId = new Map<string, RecordPage>(), byConv = new Map<string, RecordPage>();
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".md")); } catch { /* none */ }
  for (const f of files) {
    const file = path.join(dir, f);
    try {
      const { data, content } = matter(fs.readFileSync(file, "utf8"));
      const id = String(data.id ?? f.replace(/\.md$/, ""));
      const convIds = (Array.isArray(data.sources) ? data.sources : [])
        .map((x: unknown) => String(x)).filter((x: string) => /^(session|desktop|conv):/.test(x))
        .map((x: string) => x.slice(x.indexOf(":") + 1));
      const updated = data.updated ? String(data.updated instanceof Date ? data.updated.toISOString() : data.updated).slice(0, 10) : null;
      const page: RecordPage = { id, file, title: String(data.title ?? id), updated, convIds, sections: parseSections(content) };
      byId.set(id, page);
      for (const c of convIds) if (!byConv.has(c)) byConv.set(c, page);
    } catch { /* skip a broken page */ }
  }
  const entry = { mtime, byId, byConv };
  cache.set(dir, entry);
  return entry;
}

export function recordById(config: BrainConfig, id: string): RecordPage | null { return load(config).byId.get(id) ?? null; }
export function recordForConversation(config: BrainConfig, convId: string): RecordPage | null { return load(config).byConv.get(convId) ?? null; }

/** The conversation a memory comes from: its first source that is a record pointing to a conversation. */
export function conversationOfSources(config: BrainConfig, sources: string[]): string | null {
  for (const s of sources) {
    if (s.startsWith("rec_")) { const r = recordById(config, s); if (r?.convIds[0]) return r.convIds[0]; }
    else if (/^[0-9a-f-]{20,}$/i.test(s)) return s;   // already a conversation id
  }
  return null;
}

/** ~/CoucouBrain/projects/<slug>.md, when it exists. */
export function projectPagePath(config: BrainConfig, project: string): string | null {
  const p = path.join(expandHome(config.brainPath), "projects", `${toSlug(project)}.md`);
  return fs.existsSync(p) ? p : null;
}
