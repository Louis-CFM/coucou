/**
 * Galaxy layout — places the memory graph exactly like the reference prototype
 * (design/prototype/memory-galaxy.html, blocks marked "PORT").
 *
 * Hierarchy, like a tree in space:
 *   moi (the black hole, at 0,0) → galaxies = projects (one "projet" hub each)
 *   → stars = conversations → dust around them = remembered elements.
 *
 * Everything is FLAT: positions are in the (x, y) plane, z = 0.
 * - an empty ring around the black hole (HOLE_CLEAR);
 * - each project owns a sector whose angle ∝ its number of points; every sector reaches the
 *   same radius (density ≈ 22² units per point everywhere), so the galaxy is a round disc
 *   and big projects simply take a wider slice;
 * - soft edges: radial gaussian jitter σ 18 and angular jitter (σ 0.35 × the slice, at most
 *   0.12 rad), no empty spokes between projects;
 * - collision relaxation (min distance 10, 26 around a hub), 24 passes, spatial grid;
 * - more than 12 projects: the 11 biggest with ≥ 5 points stay, the rest join "Divers".
 *
 * Links rebuilt here: conversation → its 3 nearest conversations of the same galaxy;
 * hub → its 8 most connected conversations; element → its conversation (kept);
 * moi → hubs (kept, drawn as faint tree lines). Project → every conversation / element
 * and moi → people links are dropped (they drew starbursts).
 */
import type { GraphData, GraphEdge, GraphNode } from "./graph.js";

export const HOLE_CLEAR = 175;
const DENS = 22 * 22;
const MAX_GROUPS = 12;
const MIN_GROUP = 5;
export const DIVERS = "Divers";

function stableHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
/** Deterministic random stream per id (mulberry32). */
function rng(id: string): () => number {
  let a = stableHash(id) || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

interface Group { name: string; hub: string; members: string[]; a0: number; a1: number; rOut: number }

export function layoutGalaxy(data: GraphData): GraphData {
  const byId = new Map<string, GraphNode>();
  for (const n of data.nodes) byId.set(n.id, n);
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, new Set()); if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b); adj.get(b)!.add(a);
  };
  for (const e of data.edges) if (byId.has(e.from) && byId.has(e.to)) link(e.from, e.to);

  // ── 1. group of every node ────────────────────────────────────────────────
  const groupOf = new Map<string, string>();
  for (const n of data.nodes) {
    if (n.kind === "moi") continue;
    if (n.kind === "projet") groupOf.set(n.id, n.label);
    else if (n.projet) groupOf.set(n.id, n.projet);
  }
  for (const n of data.nodes) {            // people: the project they are linked to, else their neighbours' most common
    if (n.kind !== "personne" || groupOf.has(n.id)) continue;
    const counts = new Map<string, number>();
    for (const j of adj.get(n.id) ?? []) {
      const m = byId.get(j); if (!m || m.kind === "moi") continue;
      const g = m.kind === "projet" ? m.label : groupOf.get(j); if (!g) continue;
      counts.set(g, (counts.get(g) ?? 0) + (m.kind === "projet" ? 100 : 1));
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    groupOf.set(n.id, best ? best[0] : DIVERS);
  }

  // ── 2. keep the biggest galaxies, the rest → "Divers" ─────────────────────
  const size = new Map<string, number>();
  for (const [id, g] of groupOf) if (byId.get(id)!.kind !== "projet") size.set(g, (size.get(g) ?? 0) + 1);
  const names = [...new Set(groupOf.values())].sort((a, b) => (size.get(b) ?? 0) - (size.get(a) ?? 0) || a.localeCompare(b));
  let kept = new Set(names);
  if (names.length > MAX_GROUPS) kept = new Set(names.filter(n => n !== DIVERS && (size.get(n) ?? 0) >= MIN_GROUP).slice(0, MAX_GROUPS - 1));
  const nodes: GraphNode[] = [];
  const hubOf = new Map<string, string>();
  for (const n of data.nodes) {
    if (n.kind === "projet") {
      if (!kept.has(n.label)) continue;      // a small project's hub disappears; its points move to "Divers"
      hubOf.set(n.label, n.id);
    }
    nodes.push({ ...n, x: 0, y: 0, z: 0 });
  }
  for (const n of nodes) {
    if (n.kind === "moi") continue;
    const g = groupOf.get(n.id) ?? DIVERS;
    const name = kept.has(g) ? g : DIVERS;
    n.projet = name;
  }
  if (nodes.some(n => n.kind !== "moi" && n.kind !== "projet" && n.projet === DIVERS) && !hubOf.has(DIVERS)) {
    const hub: GraphNode = { id: "proj___divers", kind: "projet", label: DIVERS, date: null, projet: DIVERS, x: 0, y: 0, z: 0 };
    nodes.push(hub); hubOf.set(DIVERS, hub.id);
  }
  const nById = new Map(nodes.map(n => [n.id, n]));

  // ── 3. sectors ─────────────────────────────────────────────────────────────
  const groups: Group[] = [...hubOf.entries()].map(([name, hub]) => ({ name, hub, members: [], a0: 0, a1: 0, rOut: 0 }));
  const gIndex = new Map(groups.map((g, i) => [g.name, i]));
  for (const n of nodes) if (n.kind !== "moi" && n.kind !== "projet") groups[gIndex.get(n.projet!)!].members.push(n.id);
  groups.sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name));
  const total = groups.reduce((s, g) => s + Math.max(1, g.members.length), 0);
  const rOut = Math.sqrt(HOLE_CLEAR ** 2 + total * DENS / Math.PI);
  let acc = -Math.PI / 2;
  for (const g of groups) {
    const span = 2 * Math.PI * Math.max(1, g.members.length) / total;
    g.a0 = acc; g.a1 = acc + span; acc = g.a1;
    g.rOut = rOut;
  }

  // ── 4. positions ───────────────────────────────────────────────────────────
  const parentConv = new Map<string, string>();   // element → its conversation
  for (const n of nodes) {
    if (n.kind === "conv" || n.kind === "moi" || n.kind === "projet" || n.kind === "personne") continue;
    const c = [...(adj.get(n.id) ?? [])].find(j => nById.get(j)?.kind === "conv");
    if (c) parentConv.set(n.id, c);
  }
  for (const g of groups) {
    const hub = nById.get(g.hub)!, am = (g.a0 + g.a1) / 2, rm = HOLE_CLEAR + (g.rOut - HOLE_CLEAR) * 0.48;
    hub.x = Math.cos(am) * rm; hub.y = Math.sin(am) * rm;
    for (const id of g.members) {
      const n = nById.get(id)!; if (n.kind !== "conv") continue;
      const r = rng(id);
      const rho = Math.sqrt(HOLE_CLEAR ** 2 + r() * (g.rOut ** 2 - HOLE_CLEAR ** 2)) + gauss(r) * 18;
      const th = g.a0 + r() * (g.a1 - g.a0) + gauss(r) * Math.min(0.12, (g.a1 - g.a0) * 0.35);
      n.x = Math.cos(th) * rho; n.y = Math.sin(th) * rho;
    }
    for (const id of g.members) {
      const n = nById.get(id)!; if (n.kind === "conv") continue;
      const r = rng(id + "#");
      const anchor = parentConv.has(id) ? nById.get(parentConv.get(id)!)! : hub;
      const s = n.kind === "personne" || !parentConv.has(id) ? 40 : 9;
      n.x = anchor.x + gauss(r) * s; n.y = anchor.y + gauss(r) * s;
    }
    relax(g, nById);
  }

  // ── 5. links ───────────────────────────────────────────────────────────────
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const add = (a: string, b: string) => {
    if (a === b || !nById.has(a) || !nById.has(b)) return;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`; if (seen.has(k)) return; seen.add(k); edges.push({ from: a, to: b });
  };
  for (const e of data.edges) {
    const a = nById.get(e.from), b = nById.get(e.to); if (!a || !b) continue;
    const kinds = new Set([a.kind, b.kind]);
    if (kinds.has("moi")) { if (kinds.has("projet")) add(e.from, e.to); continue; }   // only moi → hubs
    if (kinds.has("projet")) continue;                                                  // hub links rebuilt below
    add(e.from, e.to);                                                                  // element → conv, keyword links, people → conv
  }
  for (const g of groups) {
    add("moi", g.hub);
    const convs = g.members.filter(id => nById.get(id)!.kind === "conv");
    for (const id of convs) {                                       // 3 nearest conversations of the same galaxy
      const a = nById.get(id)!;
      convs.filter(j => j !== id).map(j => { const b = nById.get(j)!; return [j, (b.x - a.x) ** 2 + (b.y - a.y) ** 2] as const; })
        .sort((p, q) => p[1] - q[1]).slice(0, 3).forEach(([j]) => add(id, j));
    }
    for (const id of g.members) {                                   // elements without a conversation hang on the hub
      const n = nById.get(id)!; if (n.kind !== "conv" && n.kind !== "personne" && !parentConv.has(id)) add(id, g.hub);
    }
  }
  const degree = new Map<string, number>();
  for (const e of edges) { degree.set(e.from, (degree.get(e.from) ?? 0) + 1); degree.set(e.to, (degree.get(e.to) ?? 0) + 1); }
  for (const g of groups) {                                         // hub → its 8 most connected conversations
    g.members.filter(id => nById.get(id)!.kind === "conv")
      .sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b)).slice(0, 8).forEach(c => add(g.hub, c));
  }
  for (const n of nodes) { n.x = Math.round(n.x * 10) / 10; n.y = Math.round(n.y * 10) / 10; n.z = 0; }
  return { nodes, edges };
}

/** Collision relaxation inside one galaxy (spatial grid, 24 passes); hubs do not move. */
function relax(g: Group, nById: Map<string, GraphNode>): void {
  const ids = [g.hub, ...g.members];
  const pts = ids.map(id => nById.get(id)!);
  const CELL = 26;
  for (let it = 0; it < 24; it++) {
    const grid = new Map<string, number[]>();
    pts.forEach((p, i) => { const k = `${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push(i); });
    pts.forEach((a, i) => {
      const cx = Math.floor(a.x / CELL), cy = Math.floor(a.y / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j <= i) continue;
          const b = pts[j];
          const md = a.kind === "projet" || b.kind === "projet" ? 26 : 10;
          let ddx = b.x - a.x, ddy = b.y - a.y; const d = Math.hypot(ddx, ddy) || 0.01;
          if (d >= md) continue;
          const k = (md - d) / d * 0.5, wa = a.kind === "projet" ? 0 : 1, wb = b.kind === "projet" ? 0 : 1;
          ddx *= k; ddy *= k;
          a.x -= ddx * wa * (2 - wb); a.y -= ddy * wa * (2 - wb); b.x += ddx * wb * (2 - wa); b.y += ddy * wb * (2 - wa);
        }
      }
    });
    for (const p of pts) { const d = Math.hypot(p.x, p.y); if (d < HOLE_CLEAR && d > 0) { p.x *= HOLE_CLEAR / d; p.y *= HOLE_CLEAR / d; } }
  }
}
