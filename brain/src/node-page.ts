/**
 * brain page <node id> — everything memory knows about one star of the galaxy, for its page in
 * Memory › Graph: title, date, the file to open, what was asked, the summary and the lists
 * (decisions, facts, lessons…) of the record, the conversations it comes from.
 * Node ids are the graph's: conv_<id>, proj_<name>, people_<name>, or a memory's id.
 * Files only, no LLM.
 */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import type { BrainConfig } from "./config.js";
import type { StoredElement } from "./elements.js";
import { expandHome } from "./utils.js";
import { getConversationMessages, readAllConversations } from "./rawindex.js";
import { maskSecrets } from "./mask.js";
import { conversationOfSources, parseSections, plain, projectPagePath, recordById, recordForConversation } from "./records.js";

export interface NodePage {
  id: string;
  kind: string;
  title: string;
  date: string | null;
  /** The Markdown page to open (record, project page) */
  file: string | null;
  /** claude.ai link of the conversation */
  link: string | null;
  messages: number | null;
  firstRequest: string | null;
  /** The memory itself, in full */
  text: string | null;
  reason: string | null;
  summary: string | null;
  sections: { title: string; items: string[] }[];
  /** Conversations it comes from (graph ids) */
  sources: { id: string; title: string; date: string }[];
  projects: string[];
}

function empty(id: string, kind: string, title: string): NodePage {
  return { id, kind, title, date: null, file: null, link: null, messages: null, firstRequest: null,
    text: null, reason: null, summary: null, sections: [], sources: [], projects: [] };
}

function allElements(config: BrainConfig): { el: StoredElement; project: string }[] {
  const dir = path.join(expandHome(config.brainPath), ".state", "proj");
  const out: { el: StoredElement; project: string }[] = [];
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith(".json")); } catch { return out; }
  for (const f of files) {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as { id: string; elements: StoredElement[] };
      for (const el of state.elements ?? []) out.push({ el, project: state.id.replace(/^proj_/, "") });
    } catch { /* skip */ }
  }
  return out;
}

const SUMMARY = /^(résumé|resume|summary|état actuel|etat actuel)$/i;

export function nodePage(config: BrainConfig, id: string): NodePage | null {
  const convs = new Map(readAllConversations(config).map(c => [c.convId, c]));
  const source = (convId: string) => {
    const c = convs.get(convId);
    return c ? { id: `conv_${convId}`, title: c.convTitle ?? "", date: (c.convDate ?? "").slice(0, 10) } : null;
  };
  const fromRecord = (page: NodePage, recId: string | null, conv: string | null) => {
    const rec = recId ? recordById(config, recId) : conv ? recordForConversation(config, conv) : null;
    if (!rec) return;
    page.file ??= rec.file;
    page.date = rec.updated ?? page.date;
    for (const s of rec.sections) {
      if (SUMMARY.test(s.title) && !page.summary) page.summary = s.text || s.items.join(" ");
      else if (s.items.length) page.sections.push({ title: s.title, items: s.items.slice(0, 12) });
    }
  };

  // a conversation
  if (id.startsWith("conv_")) {
    const convId = id.slice(5);
    const c = convs.get(convId);
    const d = getConversationMessages(config, convId);
    if (!c && !d) return null;
    const page = empty(id, "conv", c?.convTitle ?? d?.titre ?? convId);
    page.date = (c?.convDate ?? "").slice(0, 10) || null;
    page.link = c?.convLink || d?.lien || null;
    page.messages = d?.messages.length ?? null;
    const first = d?.messages.find(m => m.role === "human")?.text ?? "";
    page.firstRequest = first ? maskSecrets(first.replace(/\s+/g, " ").trim()).text.slice(0, 420) : null;
    page.projects = c?.project ? [c.project] : [];
    fromRecord(page, null, convId);
    return page;
  }

  // a project (galaxy centre)
  if (id.startsWith("proj_")) {
    const name = id.slice(5);
    const page = empty(id, "projet", name);
    page.projects = [name];
    const file = projectPagePath(config, name);
    if (file) {
      page.file = file;
      try {
        const { data, content } = matter(fs.readFileSync(file, "utf8"));
        if (data.updated) page.date = String(data.updated instanceof Date ? data.updated.toISOString() : data.updated).slice(0, 10);
        const intro = plain(content.split(/\n## /)[0]!.replace(/^#.*$/m, "").trim());
        if (intro) page.text = intro.slice(0, 600);
        for (const s of parseSections(content)) {
          if (SUMMARY.test(s.title) && !page.summary) page.summary = s.text || s.items.join(" ");
          else if (s.items.length || s.text) page.sections.push({ title: s.title, items: s.items.length ? s.items.slice(0, 12) : [s.text.slice(0, 400)] });
        }
      } catch { /* unreadable page */ }
    }
    return page;
  }

  // a memory (decision, fact, lesson, preference…) or a name it mentions
  const els = allElements(config);
  const own = els.find(e => e.el.id === id);
  const named = own ? [] : els.filter(e => e.el.nom && `people_${e.el.nom.toLowerCase().replace(/\s+/g, "_")}` === id);
  if (!own && !named.length) return null;
  const list = own ? [own] : named;
  const first = list[0]!.el;
  const page = empty(id, own ? first.kind : "personne", own ? plain(first.texte).slice(0, 90) : (first.nom ?? id));
  page.text = own ? plain(first.texte) : null;
  page.reason = own?.el.raison ? plain(own.el.raison) : null;
  page.date = list.map(e => e.el.date).sort().at(-1) ?? null;
  page.projects = [...new Set(list.flatMap(e => e.el.projets?.length ? e.el.projets : [e.project]))];
  if (!own) page.sections.push({ title: first.nom ?? "", items: list.map(e => plain(e.el.texte)).slice(0, 12) });
  const seen = new Set<string>();
  for (const e of list) {
    const conv = conversationOfSources(config, e.el.sources ?? []);
    const s = conv ? source(conv) : null;
    if (s && !seen.has(s.id)) { seen.add(s.id); page.sources.push(s); }
  }
  if (own) {
    const rec = (first.sources ?? []).find(x => x.startsWith("rec_")) ?? null;
    fromRecord(page, rec, null);
  }
  page.file ??= page.projects[0] ? projectPagePath(config, page.projects[0]) : null;
  return page;
}
