import { describe, it, expect } from "vitest";
import { layoutGalaxy, HOLE_CLEAR, DIVERS } from "../src/galaxy-layout.js";
import type { GraphData, GraphNode } from "../src/graph.js";

/** Invented data: 15 projects of very different sizes, conversations, elements, one person. */
function fake(): GraphData {
  const nodes: GraphNode[] = [{ id: "moi", kind: "moi", label: "Moi", date: null, projet: null, x: 0, y: 0, z: 0 }];
  const edges: { from: string; to: string }[] = [];
  const sizes = [120, 80, 40, 30, 20, 12, 9, 7, 6, 5, 4, 3, 2, 1, 1];
  sizes.forEach((n, p) => {
    const proj = `p${p}`;
    nodes.push({ id: `proj_${proj}`, kind: "projet", label: proj, date: null, projet: null, x: 0, y: 0, z: 0 });
    edges.push({ from: "moi", to: `proj_${proj}` });
    for (let i = 0; i < n; i++) {
      const c = `conv_${proj}_${i}`;
      nodes.push({ id: c, kind: "conv", label: `c${i}`, date: "2026-11-01", projet: proj, x: 0, y: 0, z: 0 });
      edges.push({ from: `proj_${proj}`, to: c });
      if (i % 2 === 0) { const e = `el_${proj}_${i}`; nodes.push({ id: e, kind: "decision", label: "d", date: "2026-11-01", projet: proj, x: 0, y: 0, z: 0 }); edges.push({ from: e, to: c }); edges.push({ from: `proj_${proj}`, to: e }); }
    }
  });
  nodes.push({ id: "people_x", kind: "personne", label: "X", date: null, projet: null, x: 0, y: 0, z: 0 });
  edges.push({ from: "moi", to: "people_x" }, { from: "people_x", to: "proj_p0" });
  return { nodes, edges };
}

describe("layoutGalaxy", () => {
  const out = layoutGalaxy(fake());
  const hubs = out.nodes.filter(n => n.kind === "projet");
  const byId = new Map(out.nodes.map(n => [n.id, n]));

  it("keeps at most 12 galaxies, small ones go to Divers", () => {
    expect(hubs.length).toBeLessThanOrEqual(12);
    expect(hubs.some(h => h.label === DIVERS)).toBe(true);
    expect(out.nodes.filter(n => n.kind === "conv" && n.projet === DIVERS).length).toBeGreaterThan(0);
  });
  it("is flat and keeps the ring around the black hole empty", () => {
    for (const n of out.nodes) {
      expect(n.z).toBe(0);
      if (n.kind !== "moi") expect(Math.hypot(n.x, n.y)).toBeGreaterThanOrEqual(HOLE_CLEAR - 0.5);
    }
  });
  it("fills one big round disc, bigger galaxies cover more ground", () => {
    const pts = out.nodes.filter(n => n.kind !== "moi" && n.kind !== "projet");
    const octants = new Set(pts.map(n => Math.floor((Math.atan2(n.y, n.x) + Math.PI) / (Math.PI / 4))));
    expect(octants.size).toBe(8);
    const spread = (name: string) => {
      const p = out.nodes.filter(n => n.projet === name && n.kind !== "projet");
      const mx = p.reduce((s, n) => s + n.x, 0) / p.length, my = p.reduce((s, n) => s + n.y, 0) / p.length;
      return Math.sqrt(p.reduce((s, n) => s + (n.x - mx) ** 2 + (n.y - my) ** 2, 0) / p.length);
    };
    expect(spread("p0")).toBeGreaterThan(spread("p5"));
  });
  it("galaxy cores are not on one ring around the black hole", () => {
    const d = hubs.map(h => Math.hypot(h.x, h.y));
    expect(Math.max(...d) - Math.min(...d)).toBeGreaterThan(100);
  });
  it("galaxy cores are far enough apart for their names", () => {
    const big = hubs.filter(h => out.nodes.filter(n => n.projet === h.label && n.kind !== "projet").length >= 20);
    for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
      expect(Math.hypot(big[i]!.x - big[j]!.x, big[i]!.y - big[j]!.y)).toBeGreaterThan(80);
    }
  });
  it("no hub starburst: a hub has at most 8 conversations + moi", () => {
    for (const h of hubs) expect(out.edges.filter(e => e.from === h.id || e.to === h.id).filter(e => (e.from === "moi" || e.to === "moi") === false).length).toBeLessThanOrEqual(8 + out.nodes.filter(n => n.projet === h.label && n.kind !== "conv" && n.kind !== "projet").length);
    expect(out.edges.some(e => (e.from === "moi" && e.to === "people_x") || (e.to === "moi" && e.from === "people_x"))).toBe(false);
  });
  it("conversations are linked to their nearest neighbours", () => {
    const deg = new Map<string, number>();
    for (const e of out.edges) for (const id of [e.from, e.to]) deg.set(id, (deg.get(id) ?? 0) + 1);
    const convs = out.nodes.filter(n => n.kind === "conv" && n.projet === "p0");
    expect(convs.every(c => (deg.get(c.id) ?? 0) >= 3)).toBe(true);
  });
  it("points are spread out (few collisions)", () => {
    const pts = out.nodes.filter(n => n.projet === "p0" && n.kind === "conv");
    let close = 0;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < 6) close++;
    expect(close).toBeLessThan(pts.length * 0.05);
  });
  it("is deterministic", () => {
    const again = layoutGalaxy(fake());
    expect(again.nodes.map(n => [n.id, n.x, n.y])).toEqual(out.nodes.map(n => [n.id, n.x, n.y]));
    expect(byId.get("moi")!.x).toBe(0);
  });
});
