/**
 * brain suggest — what the Memory › Search page shows before anything is typed:
 * the last conversations (to reopen in one click) and a few searches worth trying, taken from the
 * words that come back most in the titles of the recent conversations ("Reel", "Botan"…).
 * Index only, no LLM, instant.
 */
import type { BrainConfig } from "./config.js";
import { getFirstRequests, readAllConversations } from "./rawindex.js";
import { maskSecrets } from "./mask.js";
import { isProgrammatic } from "./patterns.js";

export interface SuggestedConversation {
  id: string; titre: string; source: "claude" | "code"; date: string;
  extrait: string; lien: string; projet: string; nbMentions: number;
}

export interface Suggestions {
  recent: SuggestedConversation[];
  searches: string[];
}

const STOP = new Set(`
avec pour dans sans plus moins mais donc alors comme quand quoi cette cette ces cet sont être avoir faire fait
tout tous toute toutes très bien leur leurs nous vous elle elles ils lui même entre depuis vers chez sous
une des les aux du de la le un et ou en au sur par pas que qui ne se sa son ses mes tes nos vos
création créer crée refaire recréer ajouter analyse analyser vérifier corriger demande question aide aider
nouveau nouvelle nouvel version page fichier projet problème erreur
with from into about over than then that this these those your their what when where which while
create make made build add fix update check help using use new how why
`.split(/\s+/).filter(Boolean).map(w => w.normalize("NFD").replace(/[̀-ͯ]/g, "")));

function key(w: string): string {
  const k = w.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  return k.length > 4 && k.endsWith("s") ? k.slice(0, -1) : k;   // "Reels" and "Reel" are one word
}

/** Recent conversations and searches worth trying. */
export function suggestions(config: BrainConfig, opts: { recent?: number; searches?: number; days?: number; now?: number } = {}): Suggestions {
  const now = opts.now ?? Date.now();
  const firsts = getFirstRequests(config, 240);
  const convs = readAllConversations(config)
    .filter(c => !isProgrammatic(firsts.get(c.convId) ?? ""))
    .sort((a, b) => (b.convDate ?? "").localeCompare(a.convDate ?? ""));

  const recent = convs.slice(0, opts.recent ?? 8).map(c => ({
    id: c.convId,
    titre: c.convTitle ?? "",
    source: c.source === "desktop" ? "claude" as const : "code" as const,
    date: (c.convDate ?? "").slice(0, 10),
    extrait: maskSecrets((firsts.get(c.convId) ?? "").replace(/\s+/g, " ").trim()).text.slice(0, 160),
    lien: c.convLink ?? "",
    projet: c.project ?? "",
    nbMentions: 0,
  }));

  // the words of the last weeks' titles, counted once per conversation
  const since = now - (opts.days ?? 60) * 86_400_000;
  const pool = convs.filter(c => new Date(c.convDate ?? 0).getTime() >= since);
  const counts = new Map<string, { n: number; forms: Map<string, number> }>();
  for (const c of (pool.length >= 10 ? pool : convs)) {
    const seen = new Set<string>();
    for (const m of (c.convTitle ?? "").matchAll(/[\p{L}][\p{L}\p{N}'’-]*/gu)) {
      const form = m[0].replace(/['’-]+$/, "");
      const k = key(form);
      if (k.length < 4 || STOP.has(k) || seen.has(k)) continue;
      seen.add(k);
      const e = counts.get(k) ?? { n: 0, forms: new Map() };
      e.n++; e.forms.set(form, (e.forms.get(form) ?? 0) + 1);
      counts.set(k, e);
    }
  }
  const searches = [...counts.values()]
    .filter(e => e.n >= 2)
    .sort((a, b) => b.n - a.n)
    .slice(0, opts.searches ?? 8)
    // the spelling used most often ("Reel" rather than "reel")
    .map(e => [...e.forms.entries()].sort((a, b) => b[1] - a[1])[0]![0]);

  return { recent, searches };
}
