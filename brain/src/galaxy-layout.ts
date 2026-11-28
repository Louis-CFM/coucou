/**
 * Galaxy layout — places the memory graph exactly like the reference prototype
 * (design/prototype/memory-galaxy.html, blocks marked "PORT").
 *
 * Hierarchy, like a tree in space:
 *   moi (the black hole, at 0,0) → galaxies = projects (one "projet" hub each)
 *   → stars = conversations → dust around them = remembered elements.
 *
 * Everything is FLAT: positions are in the (x, y) plane, z = 0.
 * - one big round disc: a field of evenly spread slots (density ≈ 32² units per point, a few
 *   loose clumps, soft edge) from HOLE_CLEAR around the black hole out to R;
 * - each project gets a seed at a random place in the disc (golden angle + jitter, radius 25 to
 *   85 % of R) and takes the slots nearest to it, bigger projects pull harder: territories of
 *   organic shapes, of a size ∝ their number of memories, no ring of cores, no empty spokes;
 * - inside a territory, conversations take spread-out slots, each remembered element the free
 *   slot nearest its conversation, the rest (people, loose elements) the remaining slots;
 * - the project's core sits at the centre of its territory;
 * - collision relaxation (min distance 10, 14 around a core), 24 passes, spatial grid;
 * - more than 12 projects: the 11 biggest with ≥ 5 points stay, the rest join "Divers".
 *
 * Links rebuilt here: conversation → its 3 nearest conversations of the same galaxy;
 * hub → its 5 nearest conversations; element → its conversation (kept), or its 2 nearest
 * neighbours when it has none;
 * moi → hubs (kept, drawn as faint tree lines). Project → every conversation / element
 * and moi → people links are dropped (they drew starbursts).
 */
import type { GraphData, GraphEdge, GraphNode } from "./graph.js";

export const HOLE_CLEAR = 120;
const DENS = 32 * 32;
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

interface Group { name: string; hub: string; members: string[]; sx: number; sy: number }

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
  const groups: Group[] = [...hubOf.entries()].map(([name, hub]) => ({ name, hub, members: [], sx: 0, sy: 0 }));
  const gIndex = new Map(groups.map((g, i) => [g.name, i]));
  for (const n of nodes) if (n.kind !== "moi" && n.kind !== "projet") groups[gIndex.get(n.projet!)!].members.push(n.id);
  groups.sort((a, b) => b.members.length - a.members.length || a.name.localeCompare(b.name));
  const total = groups.reduce((s, g) => s + g.members.length, 0);
  const R = Math.sqrt(HOLE_CLEAR ** 2 + Math.max(1, total) * DENS / Math.PI);
  const disc = (r: () => number) => Math.sqrt(HOLE_CLEAR ** 2 + r() * (R ** 2 - HOLE_CLEAR ** 2));

  // a. the field: `total` slots, 70 % evenly spread, 30 % in loose clumps, soft edge
  const rf = rng("galaxy-field");
  const clumps = Array.from({ length: Math.max(1, Math.round(total / 25)) }, () => { const rho = disc(rf), th = rf() * 2 * Math.PI; return [Math.cos(th) * rho, Math.sin(th) * rho]; });
  const slots: [number, number][] = [];
  for (let i = 0; i < total; i++) {
    if (rf() < 0.3) { const c = clumps[Math.floor(rf() * clumps.length)]; slots.push([c[0] + gauss(rf) * 30, c[1] + gauss(rf) * 30]); continue; }
    const rho = disc(rf) + gauss(rf) * R * 0.025, th = rf() * 2 * Math.PI;
    slots.push([Math.cos(th) * rho, Math.sin(th) * rho]);
  }

  // b. one seed per project, scattered: golden angle + jitter, 25 to 85 % of the radius
  groups.forEach((g, k) => {
    const r = rng("seed:" + g.name);
    const th = k * 2.39996 + (r() - 0.5) * 1.2, rho = HOLE_CLEAR + (R - HOLE_CLEAR) * (0.25 + 0.6 * r());
    g.sx = Math.cos(th) * rho; g.sy = Math.sin(th) * rho;
  });

  // c. territories: every project takes the slots nearest its seed (distance ÷ √size), until full
  const pairs: [number, number, number][] = [];
  slots.forEach(([x, y], i) => groups.forEach((g, gi) => { if (g.members.length) pairs.push([Math.hypot(x - g.sx, y - g.sy) / Math.sqrt(g.members.length), i, gi]); }));
  pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  const taken = new Array<boolean>(slots.length).fill(false), own: [number, number][][] = groups.map(() => []);
  for (const [, i, gi] of pairs) {
    if (taken[i] || own[gi].length >= groups[gi].members.length) continue;
    taken[i] = true; own[gi].push(slots[i]);
  }

  // ── 4. positions ───────────────────────────────────────────────────────────
  const parentConv = new Map<string, string>();   // element → its conversation
  for (const n of nodes) {
    if (n.kind === "conv" || n.kind === "moi" || n.kind === "projet" || n.kind === "personne") continue;
    const c = [...(adj.get(n.id) ?? [])].find(j => nById.get(j)?.kind === "conv");
    if (c) parentConv.set(n.id, c);
  }
  groups.forEach((g, gi) => {
    const free = own[gi].slice(), r = rng("place:" + g.name);
    const take = (k: number) => { const p = free[k]; free[k] = free[free.length - 1]; free.pop(); return p; };
    const put = (id: string, p: [number, number]) => { const n = nById.get(id)!; n.x = p[0]; n.y = p[1]; };
    const convs = g.members.filter(id => nById.get(id)!.kind === "conv").sort();
    for (const id of convs) put(id, take(Math.floor(r() * free.length)));        // conversations: spread out
    const rest = g.members.filter(id => nById.get(id)!.kind !== "conv").sort();
    for (const id of rest) {                                                       // elements: next to their conversation
      const pc = parentConv.get(id);
      if (!pc) continue;
      const c = nById.get(pc)!;
      let best = 0, bd = Infinity;
      free.forEach((p, k) => { const d = (p[0] - c.x) ** 2 + (p[1] - c.y) ** 2; if (d < bd) { bd = d; best = k; } });
      put(id, take(best));
    }
    for (const id of rest) if (!parentConv.has(id)) put(id, take(Math.floor(r() * free.length)));   // the rest
    const hub = nById.get(g.hub)!;
    const pts = g.members.map(id => nById.get(id)!);
    hub.x = pts.length ? pts.reduce((s, p) => s + p.x, 0) / pts.length : g.sx;
    hub.y = pts.length ? pts.reduce((s, p) => s + p.y, 0) / pts.length : g.sy;
    if (Math.hypot(hub.x, hub.y) < HOLE_CLEAR) { hub.x = g.sx; hub.y = g.sy; }
  });
  separateHubs(groups, nById, R);
  groups.forEach(g => relax(g, nById));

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
    for (const id of g.members) {                                   // elements without a conversation: their 2 nearest neighbours
      const n = nById.get(id)!; if (n.kind === "conv" || n.kind === "personne" || parentConv.has(id)) continue;
      g.members.filter(j => j !== id).map(j => { const b = nById.get(j)!; return [j, (b.x - n.x) ** 2 + (b.y - n.y) ** 2] as const; })
        .sort((p, q) => p[1] - q[1]).slice(0, 2).forEach(([j]) => add(id, j));
    }
  }
  for (const g of groups) {                                         // hub → its 5 nearest conversations
    const h = nById.get(g.hub)!;
    g.members.filter(id => nById.get(id)!.kind === "conv")
      .map(id => { const b = nById.get(id)!; return [id, (b.x - h.x) ** 2 + (b.y - h.y) ** 2] as const; })
      .sort((p, q) => p[1] - q[1] || (p[0] < q[0] ? -1 : 1)).slice(0, 5).forEach(([c]) => add(g.hub, c));
  }
  for (const n of nodes) { n.x = Math.round(n.x * 10) / 10; n.y = Math.round(n.y * 10) / 10; n.z = 0; }
  return { nodes, edges };
}

/**
 * Galaxy cores far enough apart that their names (written under them) never touch: two small
 * territories side by side can have their centres almost on top of each other. Biggest galaxies
 * first keep their centre; a core too close to one already placed moves to the point of its own
 * territory nearest its centre that is far enough from every placed core.
 */
export function separateHubs(groups: Group[], nById: Map<string, GraphNode>, R: number): void {
  const minD = Math.max(90, R * 0.2);
  const placed: GraphNode[] = [];
  for (const g of groups) {                                   // already sorted, biggest first
    const hub = nById.get(g.hub)!;
    const far = (x: number, y: number) => placed.every(p => Math.hypot(p.x - x, p.y - y) >= minD);
    if (!far(hub.x, hub.y)) {
      const cx = hub.x, cy = hub.y;
      const spots = g.members.map(id => nById.get(id)!)
        .filter(p => far(p.x, p.y) && Math.hypot(p.x, p.y) >= HOLE_CLEAR)
        .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
      if (spots[0]) { hub.x = spots[0].x + 6; hub.y = spots[0].y + 6; }   // relax then clears room around it
    }
    placed.push(hub);
  }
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
          const md = a.kind === "projet" || b.kind === "projet" ? 14 : 10;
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
