// Memory › Graph: your memory as a galaxy around a black hole (you). Port of MemoryGalaxy.swift,
// itself a line-for-line port of design/prototype/memory-galaxy.html: brain places every star
// (brain/src/galaxy-layout.ts, `brain graph --json`), this page draws them, turns the camera
// around the flat disc, and opens each star's page (`brain page <id> --json`).

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import { Brain } from "../../core/brain";
import type { HubContext } from "../shell";
import { animate } from "../hero";
import { icon } from "../ui";
import { loading, shortDate, withBrain } from "./brain-setup";

// ── Data ─────────────────────────────────────────────────────────────────────

interface GraphNode { id: string; kind: string; label: string; date?: string | null; projet?: string | null; x?: number | null; y?: number | null }
interface GraphResponse { nodes: GraphNode[]; edges: { from: string; to: string }[] }

interface NodePage {
  id: string; kind: string; title: string; date?: string | null; file?: string | null; link?: string | null;
  messages?: number | null; firstRequest?: string | null; text?: string | null; reason?: string | null; summary?: string | null;
  sections: { title: string; items: string[] }[]; sources: { id: string; title: string; date: string }[]; projects: string[];
}

type Kind = "projet" | "conv" | "decision" | "lecon" | "fait" | "pref" | "personne";
const ELEMENTS = new Set<Kind>(["decision", "lecon", "fait", "pref"]);
const KINDS: Kind[] = ["projet", "conv", "decision", "lecon", "fait", "pref", "personne"];

function kindTitle(k: Kind): string {
  switch (k) {
    case "projet": return t("Project");
    case "conv": return t("Conversation");
    case "decision": return t("Decision");
    case "lecon": return t("Lesson");
    case "fait": return t("Fact");
    case "pref": return t("Preference");
    case "personne": return t("Person");
  }
}

function kindPlural(k: Kind): string {
  switch (k) {
    case "conv": return t("Conversations");
    case "decision": return t("Decisions");
    case "lecon": return t("Lessons");
    case "fait": return t("Facts");
    case "pref": return t("Preferences");
    case "personne": return t("People");
    default: return kindTitle(k);
  }
}

const memoriesText = (n: number) => t("{0} memories", { 0: n.toLocaleString(document.documentElement.lang || undefined), count: n });

interface Star { id: string; kind: Kind; label: string; date: string | null; g: number; x: number; y: number; adj: number[]; age: number; parent: number; ph: number }
interface Group { name: string; count: number; hub: number; reach: number; slot?: number }

const HOLE_CLEAR = 120;
const LABEL_MIN = 50;
const NEAR = 320;
const NEAR_L = 200;
const BH_R = 40;
const BH_Q = 7.5;
const F = 1500;
const HOME_ZOOM = 1 / 1.5;
const MAX_AGE = 400;
/** brain packs a small memory (a few dozen points) in a thin ring just outside HOLE_CLEAR: below
 * this radius the app spreads it over the whole disc, out to SPARSE_R. */
const SPARSE_UNDER = 420;
const SPARSE_R = 560;

class Scene {
  nodes: Star[] = [];
  edges: [number, number][] = [];
  groups: Group[] = [];
  index = new Map<string, number>();
  nodeEdges: number[][] = [];
  edgeLong: boolean[] = [];
  rOut = 600;
  /** Points drawn bigger, and projects named sooner, when the memory is still small. */
  dot = 1;
  labelMin = LABEL_MIN;

  constructor(g: GraphResponse) {
    const gIdx = new Map<string, number>();
    for (const n of g.nodes) if (n.kind === "projet" && !gIdx.has(n.label)) {
      gIdx.set(n.label, this.groups.length);
      this.groups.push({ name: n.label, count: 0, hub: -1, reach: 0 });
    }
    if (!this.groups.length) this.groups.push({ name: "", count: 0, hub: -1, reach: 0 });
    const now = Date.now();
    for (const n of g.nodes) {
      if (n.kind === "moi" || this.index.has(n.id)) continue;
      const kind = (KINDS as string[]).includes(n.kind) ? (n.kind as Kind) : "fait";
      const x = n.x ?? 0, y = n.y ?? 0;
      let gi = kind === "projet" ? gIdx.get(n.label)! : (n.projet ? gIdx.get(n.projet) : undefined);
      if (gi === undefined) {
        // unknown project: the nearest galaxy, once the hubs are known (below)
        gi = -1;
      }
      const date = n.date ? n.date.slice(0, 10) : null;
      const age = date ? Math.max(0, (now - Date.parse(`${date}T00:00:00Z`)) / 864e5) : 0;
      this.index.set(n.id, this.nodes.length);
      this.nodes.push({ id: n.id, kind, label: n.label, date, g: gi, x, y, adj: [], age, parent: -1, ph: hash(n.id) % 6283 / 1000 });
    }
    this.nodes.forEach((n, i) => { if (n.kind === "projet" && n.g >= 0) this.groups[n.g].hub = i; });
    for (const n of this.nodes) {
      if (n.g >= 0) continue;
      let best = 0, bd = Infinity;
      this.groups.forEach((gr, gi) => {
        if (gr.hub < 0) return;
        const hub = this.nodes[gr.hub], d = Math.hypot(hub.x - n.x, hub.y - n.y);
        if (d < bd) { bd = d; best = gi; }
      });
      n.g = best;
    }
    const seen = new Set<number>();
    for (const e of g.edges) {
      const a = this.index.get(e.from), b = this.index.get(e.to);
      if (a === undefined || b === undefined || a === b) continue;
      const key = Math.min(a, b) * 1_000_003 + Math.max(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      this.edges.push([a, b]);
      this.nodes[a].adj.push(b);
      this.nodes[b].adj.push(a);
    }
    for (const n of this.nodes) if (ELEMENTS.has(n.kind)) {
      const c = n.adj.find((j) => this.nodes[j].kind === "conv");
      if (c !== undefined) n.parent = c;
    }
    this.spread();
    for (const n of this.nodes) if (n.kind !== "projet") {
      this.groups[n.g].count++;
      this.groups[n.g].reach = Math.max(this.groups[n.g].reach, Math.hypot(n.x, n.y));
    }
    const count = this.nodes.filter((n) => n.kind !== "projet").length;
    this.dot = Math.max(1, Math.min(2.6, Math.sqrt(400 / Math.max(1, count))));
    this.labelMin = count < 400 ? 3 : LABEL_MIN;
    this.rOut = Math.max(600, ...this.nodes.map((n) => Math.hypot(n.x, n.y)));
    this.edgeLong = this.edges.map(([a, b]) => Math.hypot(this.nodes[a].x - this.nodes[b].x, this.nodes[a].y - this.nodes[b].y) > 0.22 * this.rOut);
    this.nodeEdges = this.nodes.map(() => []);
    this.edges.forEach(([a, b], k) => { this.nodeEdges[a].push(k); this.nodeEdges[b].push(k); });
  }

  /**
   * A small memory fills the disc instead of hugging the black hole. Each point keeps its angle (so
   * each project keeps its territory); its distance becomes a mix of its rank outward and a stable
   * random draw, spread evenly in area from HOLE_CLEAR to SPARSE_R. Remembered elements stay
   * around their conversation, at their distance from it scaled up. Each project's core goes to
   * the middle of its points.
   */
  private spread() {
    const nodes = this.nodes;
    const rMax = Math.max(0, ...nodes.map((n) => Math.hypot(n.x, n.y)));
    if (!nodes.length || rMax >= SPARSE_UNDER) return;
    const old = nodes.map((n) => ({ x: n.x, y: n.y }));
    const free = nodes.map((_, i) => i).filter((i) => nodes[i].kind !== "projet" && nodes[i].parent < 0);
    const byR = [...free].sort((a, b) => Math.hypot(old[a].x, old[a].y) - Math.hypot(old[b].x, old[b].y));
    const lo = HOLE_CLEAR * HOLE_CLEAR, hi = SPARSE_R * SPARSE_R;
    byR.forEach((i, k) => {
      const n = nodes[i], o = old[i];
      const rank = byR.length > 1 ? k / (byR.length - 1) : 0.5;
      const u = 0.55 * rank + 0.45 * ((hash(n.id) % 1000) / 1000);
      const r = Math.sqrt(lo + (0.06 + 0.94 * u) * (hi - lo));
      const a = o.x || o.y ? Math.atan2(o.y, o.x) : (hash(n.id) % 6283) / 1000;
      n.x = Math.cos(a) * r; n.y = Math.sin(a) * r;
    });
    const grow = (SPARSE_R - HOLE_CLEAR) / Math.max(30, rMax - HOLE_CLEAR);
    nodes.forEach((n, i) => {
      if (n.kind === "projet" || n.parent < 0) return;
      const p = nodes[n.parent], dx = old[i].x - old[n.parent].x, dy = old[i].y - old[n.parent].y;
      const d = Math.hypot(dx, dy) || 1, to = Math.min(70, Math.max(14, d * Math.min(4, grow)));
      const a = dx || dy ? Math.atan2(dy, dx) : (hash(n.id) % 6283) / 1000;
      n.x = p.x + Math.cos(a) * to; n.y = p.y + Math.sin(a) * to;
    });
    this.groups.forEach((g, gi) => {
      if (g.hub < 0) return;
      let sx = 0, sy = 0, k = 0;
      for (const n of nodes) if (n.kind !== "projet" && n.g === gi) { sx += n.x; sy += n.y; k++; }
      if (!k) return;
      const hub = nodes[g.hub], r = Math.hypot(sx / k, sy / k), min = HOLE_CLEAR * 1.4;
      // the middle of a territory that wraps round the hole can fall into it: keep the core outside
      const a = r > 1 ? Math.atan2(sy, sx) : (hash(hub.id) % 6283) / 1000;
      hub.x = Math.cos(a) * Math.max(min, r); hub.y = Math.sin(a) * Math.max(min, r);
    });
  }
}

function hash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h;
}

// ── The black hole (a shader, as on the Mac: GalaxyBlackHole.metal) ─────────────

/** The black hole is traced at 320 pixels a side at most, and every 3rd frame: the Mac's Metal
 * shader at full size is more than a laptop's integrated GPU can do 60 times a second. */
const BH_SIDE = 320;
const BH_EVERY = 3;
/** A trace slower than this halves the side; under 96 pixels, the plain shadow. */
const BH_SLOW_MS = 20;

const BH_GLSL = `
precision highp float;
uniform vec2 uRes; uniform float uTime, uElev, uQ; uniform vec3 uLook, uTrail;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 1.7; a *= 0.5; } return v; }
float gas(float phi, float lr, float om, float lt, float seed) {
  float ph = phi - om * lt + 1.3 * lr;
  vec3 q = vec3(cos(ph) * 4.5, sin(ph) * 4.5, lr * 10.0 + seed);
  q += 0.9 * vec3(noise(q * 1.9 + 3.1), noise(q * 1.9 + 7.7), noise(q * 1.9 + 1.3));
  float fil = noise(vec3(cos(ph) * 1.6, sin(ph) * 1.6, lr * 46.0 + seed));
  return fbm(q) * (0.7 + 0.6 * fil);
}
vec4 disk(vec3 p, vec3 v, vec3 n, vec3 e1, vec3 e2) {
  float r = length(p);
  float edge = smoothstep(2.6, 3.2, r) * (1.0 - smoothstep(7.0, 16.0, r));
  if (edge <= 0.0) return vec4(0.0);
  float phi = atan(dot(p, e2), dot(p, e1)), lr = log(r);
  float om = 1.1 * pow(3.0 / r, 1.5);
  float T = 10.0, t1 = mod(uTime, T), t2 = mod(uTime + T * 0.5, T);
  float w = abs(t1 / T * 2.0 - 1.0);
  float d = mix(gas(phi, lr, om, t1, 0.0), gas(phi, lr, om, t2, 37.0), w);
  d = smoothstep(0.26, 0.86, d);
  float lanes = 0.62 + 0.38 * smoothstep(-0.4, 0.9, sin(lr * 24.0 + 2.2 * noise(vec3(phi * 0.8, lr * 6.0, 4.0))));
  d *= lanes;
  vec3 vg = normalize(cross(n, p));
  float beta = 0.6 * sqrt(3.0 / r), cosa = dot(vg, -v);
  float D = sqrt(1.0 - beta * beta) / (1.0 - beta * cosa);
  float I = pow(3.0 / r, 1.8) * edge * pow(D, 3.6) * sqrt(max(0.0, 1.0 - 1.0 / r));
  float k = smoothstep(3.0, 10.0, r);
  vec3 col = mix(vec3(1.0, 0.97, 0.92), vec3(1.0, 0.76, 0.40), smoothstep(0.0, 0.35, k));
  col = mix(col, vec3(0.95, 0.42, 0.13), smoothstep(0.3, 0.7, k));
  col = mix(col, vec3(0.55, 0.13, 0.05), smoothstep(0.65, 1.0, k));
  col = mix(col, vec3(0.86, 0.92, 1.0), clamp((D - 1.0) * 1.1, 0.0, 0.55));
  col = mix(col, vec3(0.75, 0.2, 0.07), clamp((1.0 - D) * 1.4, 0.0, 0.5));
  float mu = max(abs(dot(v, n)), 0.1);
  float rr = (r - 3.05) * 3.2, rim = exp(-rr * rr);
  float e = I * (0.1 + 2.2 * d + 1.6 * rim) / sqrt(mu);
  return vec4(col * e * 1.3, clamp(e * 1.3, 0.0, 1.0));
}
float sky(vec3 d, float pixA) {
  float S = 75.0;
  vec3 q = d * S, c = floor(q);
  if (hash(c + 3.7) > 0.2) return 0.0;
  vec3 sp = c + 0.15 + 0.7 * vec3(hash(c + 11.1), hash(c + 23.7), hash(c + 37.3));
  float dist = length(normalize(sp) - d) / pixA;
  float sigma = 0.7 + 0.2 * hash(c + 5.3);
  return (0.35 + 0.55 * hash(c + 9.1)) * exp(-0.5 * dist * dist / (sigma * sigma));
}
vec3 turn(vec3 d, vec3 L) {
  float cz = cos(L.z), sz = sin(L.z);
  d = vec3(d.x * cz - d.y * sz, d.x * sz + d.y * cz, d.z);
  float cy = cos(L.x), sy = sin(L.x);
  d = vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
  float cp = cos(L.y), sp = sin(L.y);
  return vec3(d.x, d.y * cp - d.z * sp, d.y * sp + d.z * cp);
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec2 uv = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec2 s = uv * uQ * 2.6;
  float b = length(s);
  float ce = cos(uElev), se = sin(uElev);
  vec3 n = vec3(0.0, ce, se), e1 = vec3(1.0, 0.0, 0.0), e2 = vec3(0.0, se, -ce);
  vec3 p = vec3(0.0, 0.0, 60.0), v = normalize(vec3(s, -60.0));
  vec3 h = cross(p, v); float h2 = dot(h, h);
  vec4 acc = vec4(0.0);
  bool captured = false;
  float side0 = dot(p, n);
  for (int i = 0; i < 220; i++) {
    float r = length(p);
    float dt = clamp(0.07 * r, 0.02, 1.5);
    v += -1.5 * h2 * p / pow(r, 5.0) * dt;
    vec3 pn = p + v * dt;
    float side1 = dot(pn, n);
    if (side0 * side1 < 0.0) {
      vec3 hp = mix(p, pn, side0 / (side0 - side1));
      vec4 c = disk(hp, normalize(v), n, e1, e2);
      acc.rgb += (1.0 - acc.a) * c.rgb; acc.a += (1.0 - acc.a) * c.a;
    }
    side0 = side1; p = pn;
    if (dot(p, p) < 1.0) { captured = true; break; }
    if (r > 32.0 && dot(p, v) > 0.0) break;
    if (acc.a > 0.995) break;
  }
  float lean = 1.0 - 0.45 * clamp(s.x * 0.3, -1.0, 1.0);
  float open = max(0.0, 1.0 - sin(uElev) * 2.2);
  float halo = b > 2.6 ? 0.3 * exp(-(b - 2.6) * 0.55) + 0.1 * exp(-(b - 2.6) * 0.2) : 0.0;
  float haze = 0.1 * exp(-abs(s.y) * 0.45) * exp(-b * 0.11) * (0.5 + 0.5 * open);
  float band = 0.42 * exp(-abs(s.y) * 1.15) * exp(-abs(s.x) * 0.13) * lean * open;
  float flare = 0.3 * exp(-abs(s.y) * 16.0) * exp(-abs(s.x) * 0.07) * lean * (0.4 + 0.6 * open);
  float rk = (b - 2.61) * 12.0, rk2 = (b - 2.72) * 30.0;
  float rk3 = (b - 2.63) * 3.5;
  float ring = 1.15 * exp(-rk * rk) + 0.4 * exp(-rk2 * rk2) + 0.3 * exp(-rk3 * rk3);
  float g = captured ? 0.0 : halo + band + ring + flare + haze;
  float Lr = 8.6, mask = 1.0 - smoothstep(Lr * 0.8, Lr, b), st = 0.0;
  if (!captured && mask > 0.0) {
    vec3 v0 = normalize(vec3(s, -60.0)), d0 = normalize(v0 + (normalize(v) - v0) * 0.75);
    float pixA = 2.6 / (uRes.x / (2.0 * uQ)) / 60.0;
    float tl = length(uTrail);
    vec3 tr = uTrail * min(1.0, 30.0 * pixA / max(tl, 1e-6));
    float nS = clamp(length(tr) / pixA * 0.8, 1.0, 24.0);
    for (int k = 0; k < 24; k++) {
      if (float(k) >= nS) break;
      float t = nS <= 1.0 ? 0.0 : float(k) / (nS - 1.0);
      st = max(st, sky(turn(d0, uLook - tr * t), pixA) * (1.0 - 0.8 * t));
    }
    st *= mask * smoothstep(2.7, 3.9, b);
  }
  vec3 rgb = acc.rgb + (1.0 - acc.a) * (vec3(1.0, 0.76, 0.48) * g + vec3(1.0, 0.98, 0.95) * st);
  float back = min(1.0, g) * 0.6 + min(1.0, st);
  float a = captured ? 1.0 : acc.a + (1.0 - acc.a) * back;
  rgb = aces(rgb * 1.5);
  float fade = 1.0 - smoothstep(uQ * 2.6 * 0.78, uQ * 2.6, b);
  if (captured) { gl_FragColor = vec4(rgb, 1.0); return; }
  gl_FragColor = vec4(rgb, a) * fade;
}`;

interface BlackHoleGL {
  c: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  /** The side it is traced at: halved while a trace takes too long, so a small GPU keeps up. */
  side: number;
  /** Traced on this frame number; the frames in between reuse the last picture. */
  frame: number;
  lost: boolean;
  u: Record<"res" | "time" | "elev" | "q" | "look" | "trail", WebGLUniformLocation | null>;
}

function initBlackHole(): BlackHoleGL | null {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl", { premultipliedAlpha: true, alpha: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  if (!gl) return null;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = shader(gl.VERTEX_SHADER, "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }");
  const fs = shader(gl.FRAGMENT_SHADER, BH_GLSL);
  if (!vs || !fs) return null;
  const pr = gl.createProgram()!;
  gl.attachShader(pr, vs);
  gl.attachShader(pr, fs);
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
  gl.useProgram(pr);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const at = (n: string) => gl.getUniformLocation(pr, n);
  const bh: BlackHoleGL = { c, gl, side: BH_SIDE, frame: -1, lost: false, u: { res: at("uRes"), time: at("uTime"), elev: at("uElev"), q: at("uQ"), look: at("uLook"), trail: at("uTrail") } };
  // The GPU gave up (a driver reset): the plain shadow from then on, the rest of the galaxy goes on.
  c.addEventListener("webglcontextlost", (e) => { e.preventDefault(); bh.lost = true; });
  return bh;
}

// ── The page ─────────────────────────────────────────────────────────────────

export async function memoryGraphPage(page: HTMLElement, ctx: HubContext) {
  if (!(await withBrain(page, () => ctx.navigate("memoryGraph")))) return;
  const box = h("div", { class: "galaxy" });
  const wait = h("div", { class: "galaxy-wait" }, loading(t("Loading your memory…")));
  box.append(wait);
  page.append(box);
  let data: GraphResponse;
  try {
    data = await Brain.json<GraphResponse>(["graph", "--json"]);
  } catch (err) {
    clear(wait);
    wait.append(h("div", { class: "hub-note brain-error", text: t("That didn't work: {0}", { 0: (err as Error).message }) }));
    return;
  }
  const scene = new Scene(data);
  wait.remove();
  if (scene.nodes.length <= 1) {
    box.append(h("div", { class: "galaxy-wait" },
      h("div", { class: "brain-title", text: t("Index missing") }),
      h("div", { class: "hub-note", text: t("Run brain index to build the search index.") })));
    return;
  }
  new Galaxy(box, scene);
}

class Galaxy {
  private readonly cv = h("canvas", { class: "galaxy-canvas" }) as HTMLCanvasElement;
  private readonly c2: CanvasRenderingContext2D;
  private W = 0;
  private H = 0;
  private DPR = 1;
  private readonly cam = { yaw: 0, pitch: 0, zoom: HOME_ZOOM, tx: 0, ty: 0 };
  private spin = 0;
  private fly: { t0: number; d: number; from: Galaxy["cam"]; to: Galaxy["cam"] } | null = null;
  private paused = false;
  private grow = 1;
  private sel = -1;
  private hover = -1;
  private inGroup = -1;
  private last = performance.now();
  private readonly P: Float32Array;
  private readonly U: Float32Array;
  private readonly WA: Float32Array;
  private readonly vis: Uint8Array;
  private readonly focus: Uint8Array;
  private readonly tmp = [0, 0, 0, 0];
  private HX = 0;
  private HY = 0;
  private HR = 1;
  private HW = 1;
  private readonly WARP = [0, 0, 1];
  private bh: BlackHoleGL | null | undefined;
  private frames = 0;
  /** Frames drawn to the end, for the check above. */
  private drawn = 0;
  private timed = 0;
  /** What broke the drawing, shown over the galaxy instead of a black screen. */
  private readonly broken = h("div", { class: "galaxy-broken" });
  private readonly bhLook = { l: [0, 0], t: 0, tr: [0, 0] };
  private readonly stars = Array.from({ length: 160 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 0.7 + 0.3, a: Math.random() * 0.3 + 0.1 }));
  private readonly field: { r: number; a: number; s: number; al: number }[];
  private readonly orbits: { r: number; sp: number; a0: number }[];
  private signals: { a: number; b: number; t: number; sp: number; hops: number }[];
  private labelRects: { gi: number; x: number; y: number; w: number; h: number }[] = [];
  private readonly filterKinds = new Set<Kind>();
  private query = "";
  private dragging = false;
  private down: { x: number; y: number; m: number; pan: boolean; t: number } | null = null;
  private readonly vel = { yaw: 0, pitch: 0 };
  // the interface over the galaxy
  private readonly tip = h("div", { class: "galaxy-tip" });
  private readonly brand: HTMLElement;
  private readonly back: HTMLElement;
  private readonly panel = h("aside", { class: "galaxy-panel" });
  private readonly pbody = h("div", { class: "galaxy-pbody" });
  private readonly chips = h("div", { class: "galaxy-chips" });
  private readonly qField: HTMLInputElement;
  private readonly dash = h("section", { class: "galaxy-dash" });
  private readonly controls: HTMLElement;
  private panelMode: "closed" | "list" | "detail" = "closed";
  private pageToken = 0;

  constructor(private readonly box: HTMLElement, private readonly s: Scene) {
    this.c2 = this.cv.getContext("2d")!;
    const n = s.nodes.length;
    this.P = new Float32Array(n * 3);
    this.U = new Float32Array(n * 2);
    this.WA = new Float32Array(n).fill(1);
    this.vis = new Uint8Array(n);
    this.focus = new Uint8Array(n);
    const R = s.rOut;
    this.field = [
      ...Array.from({ length: 1800 }, () => ({ r: Math.sqrt(Math.random()) * R * 1.08, a: Math.random() * 6.283, s: 0.5 + Math.random() * 0.6, al: 0.15 + Math.random() * 0.45 })),
      ...Array.from({ length: NEAR }, () => ({ r: BH_R * 3.3 * 0.75 - Math.log(1 - Math.random() * 0.999) * NEAR_L, a: Math.random() * 6.283, s: 0.5 + Math.random() * 0.6, al: 0.2 + Math.random() * 0.5 })),
    ];
    this.orbits = [0, 1, 2, 3, 4].map((k) => ({ r: R * (0.45 + k * 0.15), sp: (2 * Math.PI / (35000 + k * 8000)) * (k % 2 ? -1 : 1), a0: k * 1.3 }));
    this.signals = s.edges.length ? Array.from({ length: 50 }, () => this.newSignal()) : [];

    // chrome
    const count = s.nodes.filter((x) => x.kind !== "projet").length;
    this.brand = h("div", { class: "galaxy-brand" }, h("b", { text: t("Memory") }), h("span", { text: memoriesText(count) }));
    this.back = h("button", { class: "galaxy-pill galaxy-back", text: `← ${t("All of memory")}`, onclick: () => this.leaveGroup() });
    const home = h("button", { class: "galaxy-pill galaxy-home", text: t("Home"), onclick: () => this.toggleDash() });
    const list = h("button", { class: "galaxy-pill galaxy-list", text: t("Memories"), onclick: () => this.togglePanel() });
    const ctl = (name: string, title: string, fn: () => void) => {
      const b = h("button", { title, "aria-label": title, onclick: fn });
      b.append(icon(name));
      return b;
    };
    const pause = ctl("pause", t("⏸ Pause"), () => {
      this.paused = !this.paused;
      pause.title = this.paused ? t("▶ Resume") : t("⏸ Pause");
      pause.replaceChildren(icon(this.paused ? "play" : "pause"));
    });
    this.controls = h("div", { class: "galaxy-pill galaxy-controls" },
      ctl("minus", t("Zoom out"), () => this.zoomAt(this.W / 2, this.H / 2, 1 / 1.5)),
      ctl("plus", t("Zoom in"), () => this.zoomAt(this.W / 2, this.H / 2, 1.5)),
      ctl("repeat", t("Recenter"), () => this.leaveGroup()),
      ctl("sparkles", t("Replay growth"), () => { this.leaveGroup(); this.grow = 0; }),
      pause,
      ctl("expand", t("Full screen"), () => { if (document.fullscreenElement) void document.exitFullscreen(); else void this.box.requestFullscreen?.(); }));
    this.qField = h("input", { placeholder: t("Search a memory or a conversation") }) as HTMLInputElement;
    this.qField.addEventListener("input", () => { this.query = this.qField.value; this.panelMode = "list"; this.renderPanel(); });
    for (const k of KINDS.filter((x) => x !== "projet")) {
      const b = h("button", { text: kindPlural(k) });
      b.addEventListener("click", () => {
        if (this.filterKinds.has(k)) this.filterKinds.delete(k); else this.filterKinds.add(k);
        b.classList.toggle("on", this.filterKinds.has(k));
        this.panelMode = "list";
        this.renderPanel();
      });
      this.chips.append(b);
    }
    const searchIcon = icon("search");
    this.panel.append(
      h("header", {}, h("span", { text: t("Memories") }), h("button", { class: "galaxy-x", text: "×", onclick: () => this.closePanel() })),
      h("label", { class: "galaxy-search" }, searchIcon, this.qField),
      this.chips, this.pbody);
    this.box.append(this.cv, this.brand, this.back, home, list, this.tip, this.controls, this.panel, this.dash);
    this.wire();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(this.box);
    animate(this.cv, () => this.safeFrame());
    // A first picture without waiting for the window's loop, then a check: still nothing drawn
    // after 3 seconds, the page says what it sees instead of staying black.
    window.setTimeout(() => { if (this.cv.isConnected && this.drawn === 0) this.safeFrame(); }, 150);
    window.setTimeout(() => {
      if (!this.cv.isConnected || (this.drawn > 0 && this.W > 1 && this.H > 1)) return;
      const r = this.cv.getBoundingClientRect();
      this.say(`frames ${this.drawn}, canvas ${this.W}×${this.H}, box ${Math.round(r.width)}×${Math.round(r.height)}, stars ${s.nodes.length}, links ${s.edges.length}, webgl ${this.bh ? "on" : this.bh === null ? "off" : "?"}`);
    }, 3000);
  }

  private safeFrame() {
    try {
      this.frame(performance.now());
      this.drawn++;
    } catch (err) {
      // Say it rather than leave a black screen; and without the shader, in case it was the cause.
      console.error("[coucou] galaxy", err);
      this.bh = null;
      this.say(t("That didn't work: {0}", { 0: (err as Error)?.stack?.split("\n").slice(0, 3).join(" ← ") ?? String(err) }));
    }
  }

  private say(text: string) {
    if (!this.broken.isConnected) this.box.append(this.broken);
    this.broken.textContent = text;
  }

  // ── Camera ──

  private resize() {
    this.DPR = Math.min(2, window.devicePixelRatio || 1);
    const r = this.box.getBoundingClientRect();
    this.W = Math.max(1, Math.round(r.width * this.DPR));
    this.H = Math.max(1, Math.round(r.height * this.DPR));
    this.cv.width = this.W;
    this.cv.height = this.H;
  }

  private scale() { return this.cam.zoom * Math.min(this.W, this.H) / (2 * this.s.rOut * 0.95); }

  private spun(x: number, y: number): [number, number] {
    const c = Math.cos(this.spin), s = Math.sin(this.spin);
    return [x * c - y * s, x * s + y * c];
  }

  private project(x: number, y: number, z: number, out: number[]) {
    const r = this.spun(x, y), cam = this.cam;
    const px = r[0] - cam.tx, py = r[1] - cam.ty, pz = z;
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const x1 = px * cy + pz * sy, z1 = -px * sy + pz * cy;
    const y1 = py * cp - z1 * sp, z2 = py * sp + z1 * cp;
    const k = this.scale(), f = F / Math.max(150, F + z2);
    out[0] = this.W / 2 + x1 * k * f;
    out[1] = this.H / 2 + y1 * k * f;
    out[2] = f;
    out[3] = z2;
    return out;
  }

  private warp(x: number, y: number) {
    const W = this.WARP, dx = x - this.HX, dy = y - this.HY, d = Math.hypot(dx, dy);
    if (d >= this.HW || d < 1e-3) { W[0] = x; W[1] = y; W[2] = 1; return W; }
    const tt = 1 - d / this.HW, t2 = tt * tt, ang = 2.4 * t2, k = 1 - 0.6 * t2, c = Math.cos(ang), s = Math.sin(ang);
    W[0] = this.HX + (dx * c - dy * s) * k;
    W[1] = this.HY + (dx * s + dy * c) * k;
    W[2] = Math.min(1, Math.max(0, (d * k - this.HR * 1.02) / (this.HR * 0.6)));
    return W;
  }

  private clampPitch(p: number) { return Math.max(-1.35, Math.min(1.35, p)); }

  private diskOpen() {
    return Math.min(0.7, 0.05 + Math.max(Math.abs(Math.sin(this.cam.pitch)) * 0.7, Math.abs(Math.sin(this.cam.yaw)) * 0.42));
  }

  private newSignal(from?: number) {
    const { nodeEdges, edges } = this.s;
    let a: number, e: number;
    if (from !== undefined && nodeEdges[from].length) {
      e = nodeEdges[from][Math.floor(Math.random() * nodeEdges[from].length)];
      a = from;
    } else {
      e = Math.floor(Math.random() * edges.length);
      a = edges[e][Math.random() < 0.5 ? 0 : 1];
    }
    return { a, b: edges[e][0] === a ? edges[e][1] : edges[e][0], t: from === undefined ? Math.random() : 0, sp: 0.005 + Math.random() * 0.009, hops: 3 + Math.floor(Math.random() * 5) };
  }

  // ── Drawing ──

  private frame(now: number) {
    if (this.W <= 1 || this.H <= 1 || this.cv.width !== this.W) this.resize();
    const dt = Math.min(50, now - this.last);
    this.last = now;
    const { nodes, edges, groups, edgeLong } = this.s;
    const cam = this.cam, ctx = this.c2, DPR = this.DPR, W = this.W, H = this.H, P = this.P, U = this.U, vis = this.vis, tmp = this.tmp;
    if (!this.paused && this.inGroup < 0 && this.sel < 0) this.spin += dt * (2 * Math.PI / 240000);
    if (this.grow < 1) this.grow = Math.min(1, this.grow + dt / 5000);
    if (this.fly) {
      const k = Math.min(1, (now - this.fly.t0) / this.fly.d), e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      for (const key of ["tx", "ty", "zoom", "yaw", "pitch"] as const) cam[key] = this.fly.from[key] + (this.fly.to[key] - this.fly.from[key]) * e;
      if (k >= 1) this.fly = null;
    }
    if (!this.dragging && (Math.abs(this.vel.yaw) > 1e-5 || Math.abs(this.vel.pitch) > 1e-5)) {
      cam.yaw += this.vel.yaw * dt;
      cam.pitch = this.clampPitch(cam.pitch + this.vel.pitch * dt);
      this.vel.yaw *= 0.94;
      this.vel.pitch *= 0.94;
    }

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    for (const st of this.stars) {
      const x = ((st.x - cam.yaw * 0.05) % 1 + 1) % 1 * W, y = ((st.y + cam.pitch * 0.05) % 1 + 1) % 1 * H;
      ctx.fillStyle = `rgba(255,255,255,${st.a * 0.5})`;
      ctx.fillRect(x, y, st.r * DPR, st.r * DPR);
    }
    this.project(0, 0, 0, tmp);
    this.HX = tmp[0]; this.HY = tmp[1]; this.HR = BH_R * this.scale() * tmp[2]; this.HW = this.HR * 3.3;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const zs = Math.pow(cam.zoom, 0.3);
    for (const f of this.field) {
      this.project(Math.cos(f.a) * f.r, Math.sin(f.a) * f.r, 0, tmp);
      if (tmp[2] <= 0 || tmp[0] < -4 || tmp[1] < -4 || tmp[0] > W + 4 || tmp[1] > H + 4) continue;
      const sz = f.s * DPR * zs, dh = Math.hypot(tmp[0] - this.HX, tmp[1] - this.HY), fa = Math.min(1, Math.max(0, (dh - this.HW * 0.75) / (this.HW * 0.25)));
      if (fa <= 0) continue;
      ctx.fillStyle = `rgba(255,252,246,${f.al * fa})`;
      ctx.fillRect(tmp[0] - sz / 2, tmp[1] - sz / 2, sz, sz);
    }
    ctx.restore();

    const kinds = this.filterKinds;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      this.project(n.x + Math.sin(now * 0.00045 + n.ph) * 1.6, n.y + Math.cos(now * 0.0004 + n.ph * 1.3) * 1.6, 0, tmp);
      U[i * 2] = tmp[0]; U[i * 2 + 1] = tmp[1];
      this.warp(tmp[0], tmp[1]);
      P[i * 3] = this.WARP[0]; P[i * 3 + 1] = this.WARP[1]; P[i * 3 + 2] = tmp[2]; this.WA[i] = this.WARP[2];
      vis[i] = (kinds.size === 0 || kinds.has(n.kind) || n.kind === "projet")
        && (this.grow >= 1 || n.kind === "projet" || n.kind === "personne" || n.age >= MAX_AGE * (1 - this.grow)) && tmp[2] > 0 ? 1 : 0;
    }
    this.drawOrbits(now);
    const open = this.diskOpen();

    const base = Math.min(0.2, 0.11 + (cam.zoom - 1) * 0.025) * (this.sel >= 0 ? 0.3 : 1), bent: number[] = [];
    const segNear = (a: number, c: number) => {
      const ax = U[a * 2], ay = U[a * 2 + 1], dx = U[c * 2] - ax, dy = U[c * 2 + 1] - ay, L = dx * dx + dy * dy || 1;
      const tt = Math.max(0, Math.min(1, ((this.HX - ax) * dx + (this.HY - ay) * dy) / L));
      return Math.hypot(ax + dx * tt - this.HX, ay + dy * tt - this.HY) < this.HW;
    };
    ctx.lineWidth = 0.6 * DPR;
    for (let b = 0; b < 3; b++) {
      ctx.strokeStyle = `rgba(255,255,255,${base * (0.62 + 0.38 * Math.sin(now * 0.0011 + b * 2.1))})`;
      ctx.beginPath();
      for (let k = b; k < edges.length; k += 3) {
        const [a, c] = edges[k];
        if (edgeLong[k] || !vis[a] || !vis[c]) continue;
        if (segNear(a, c)) { bent.push(k); continue; }
        ctx.moveTo(P[a * 3], P[a * 3 + 1]);
        ctx.lineTo(P[c * 3], P[c * 3 + 1]);
      }
      ctx.stroke();
    }
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "butt";
    for (let k = 0; k < this.signals.length; k++) {
      const sg = this.signals[k];
      sg.t += sg.sp * dt / 16;
      if (sg.t >= 1) {
        this.signals[k] = sg.hops > 0 ? Object.assign(this.newSignal(sg.b), { hops: sg.hops - 1 }) : this.newSignal();
        if (this.sel >= 0 && Math.random() < 0.35) this.signals[k] = this.newSignal(this.sel);
        continue;
      }
      if (!vis[sg.a] || !vis[sg.b]) continue;
      const ax = U[sg.a * 2], ay = U[sg.a * 2 + 1], bx = U[sg.b * 2], by = U[sg.b * 2 + 1];
      const t0 = Math.max(0, sg.t - 0.16), amp = 0.4 * Math.sin(Math.PI * Math.min(1, sg.t * 1.2));
      ctx.lineWidth = 0.6 * DPR;
      this.warp(ax + (bx - ax) * t0, ay + (by - ay) * t0);
      let qx = this.WARP[0], qy = this.WARP[1];
      for (let j = 1; j <= 6; j++) {
        const tt = t0 + (sg.t - t0) * j / 6;
        this.warp(ax + (bx - ax) * tt, ay + (by - ay) * tt);
        ctx.strokeStyle = `rgba(255,255,255,${amp * j / 6 * this.WARP[2]})`;
        ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(this.WARP[0], this.WARP[1]); ctx.stroke();
        qx = this.WARP[0]; qy = this.WARP[1];
      }
    }
    ctx.restore();
    const lit = (i: number, a: number, w: number) => {
      ctx.strokeStyle = `rgba(255,255,255,${a})`;
      ctx.lineWidth = w * DPR;
      ctx.beginPath();
      for (const j of nodes[i].adj) if (vis[j]) { ctx.moveTo(P[i * 3], P[i * 3 + 1]); ctx.lineTo(P[j * 3], P[j * 3 + 1]); }
      ctx.stroke();
    };
    if (this.sel >= 0) lit(this.sel, 0.8, 1);
    if (this.hover >= 0 && this.hover !== this.sel) lit(this.hover, 0.4, 0.8);

    this.drawPoints(now);
    const bh = this.drawBlackHole(now, open);
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineWidth = 0.7 * DPR;
    for (const k of bent) {
      const [a, c] = edges[k], ax = U[a * 2], ay = U[a * 2 + 1], cx = U[c * 2], cy = U[c * 2 + 1];
      let px = P[a * 3], py = P[a * 3 + 1], pa = this.WA[a];
      for (let j = 1; j <= 32; j++) {
        const tt = j / 32;
        this.warp(ax + (cx - ax) * tt, ay + (cy - ay) * tt);
        const al = Math.min(pa, this.WARP[2]);
        if (al > 0.02) {
          ctx.strokeStyle = `rgba(255,255,255,${Math.min(0.5, base * 2.2) * al})`;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(this.WARP[0], this.WARP[1]); ctx.stroke();
        }
        px = this.WARP[0]; py = this.WARP[1]; pa = this.WARP[2];
      }
    }
    ctx.restore();

    // names: from afar only galaxies of 50 memories or more; up close, 18 titles at most
    this.labelRects = [];
    ctx.textAlign = "center";
    const font = "system-ui,'Segoe UI',sans-serif";
    const taken: [number, number, number, number][] = [];
    const free = (x: number, y: number, w: number, hh: number) => {
      for (const r of taken) if (x < r[0] + r[2] && x + w > r[0] && y < r[1] + r[3] && y + hh > r[1]) return false;
      taken.push([x, y, w, hh]);
      return true;
    };
    taken.push([bh.bx - bh.R * 4, bh.by - bh.R * 2.4, bh.R * 8, bh.R * 4.8]);
    if (this.inGroup < 0 || cam.zoom < 2.2) {
      [...groups.keys()].filter((gi) => groups[gi].count >= this.s.labelMin && groups[gi].hub >= 0)
        .sort((a, b) => groups[b].count - groups[a].count).forEach((gi) => {
          const g = groups[gi], i = g.hub;
          if (!vis[i]) return;
          const x = P[i * 3];
          let y = P[i * 3 + 1] + 13 * DPR;
          ctx.font = `600 ${10 * DPR}px ${font}`;
          const lw = Math.max(ctx.measureText(g.name).width, 50 * DPR) + 8 * DPR, lh = 24 * DPR, y0 = y;
          const prev = g.slot ?? 0;
          const ok = [prev, ...[0, 1, -2, 2, 3].filter((k) => k !== prev)].some((k) => {
            const yy = y0 + k * 16 * DPR;
            if (free(x - lw / 2, yy - 11 * DPR, lw, lh)) { y = yy; g.slot = k; return true; }
            return false;
          });
          if (!ok) return;
          ctx.globalAlpha = this.sel >= 0 ? 0.35 : (this.inGroup >= 0 && this.inGroup !== gi ? 0.4 : 1);
          ctx.fillStyle = "rgba(236,238,242,.92)";
          ctx.fillText(g.name, x, y);
          ctx.font = `${8 * DPR}px ${font}`;
          ctx.fillStyle = "rgba(200,204,210,.5)";
          ctx.fillText(memoriesText(g.count), x, y + 11 * DPR);
          this.labelRects.push({ gi, x: x - lw / 2, y: y - 11 * DPR, w: lw, h: lh });
          ctx.globalAlpha = 1;
        });
    }
    if (cam.zoom >= 2.2 || (this.inGroup >= 0 && cam.zoom >= 1.2)) {
      const cand: [number, number][] = [];
      for (let i = 0; i < nodes.length; i++) {
        if (!vis[i] || (nodes[i].kind !== "conv" && nodes[i].kind !== "personne")) continue;
        if (this.inGroup >= 0 && nodes[i].g !== this.inGroup) continue;
        const x = P[i * 3], y = P[i * 3 + 1];
        if (x < 0 || y < 0 || x > W || y > H) continue;
        cand.push([nodes[i].adj.length, i]);
      }
      cand.sort((a, b) => b[0] - a[0]);
      ctx.font = `500 ${9.5 * DPR}px ${font}`;
      let shown = 0;
      for (const [, i] of cand) {
        if (shown > 18) break;
        const x = P[i * 3], y = P[i * 3 + 1] - 9 * DPR, label = nodes[i].label, w = ctx.measureText(label).width + 8 * DPR;
        if (!free(x - w / 2, y - 12 * DPR, w, 15 * DPR)) continue;
        ctx.fillStyle = this.sel >= 0 && !this.focus[i] ? "rgba(220,224,230,.22)" : "rgba(220,224,230,.72)";
        ctx.fillText(label, x, y);
        shown++;
      }
    }
    if (this.sel >= 0) this.pillLabel(P[this.sel * 3], P[this.sel * 3 + 1] - 18 * DPR, nodes[this.sel].label);
  }

  private pillLabel(x: number, y: number, text: string) {
    const ctx = this.c2, DPR = this.DPR;
    ctx.font = `600 ${11.5 * DPR}px system-ui,'Segoe UI',sans-serif`;
    const w = ctx.measureText(text).width + 18 * DPR, hh = 22 * DPR;
    ctx.fillStyle = "rgba(20,21,25,.85)";
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = DPR;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - hh / 2, w, hh, hh / 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#F2F3F5";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + DPR);
    ctx.textBaseline = "alphabetic";
  }

  private drawOrbits(now: number) {
    const ctx = this.c2, DPR = this.DPR, tmp = this.tmp;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    for (const o of this.orbits) {
      const head = o.a0 + now * o.sp, dir = Math.sign(o.sp), len = 1.25, N = 48;
      const pts: [number, number][] = [];
      for (let k = 0; k <= N; k++) {
        const a = head - dir * len * (k / N);
        this.project(Math.cos(a) * o.r, Math.sin(a) * o.r, 0, tmp);
        pts.push([tmp[0], tmp[1]]);
      }
      for (let k = 0; k < N; k++) {
        ctx.strokeStyle = `rgba(255,255,255,${0.35 * (1 - k / N) ** 1.8})`;
        ctx.lineWidth = (1.3 - k / N * 0.7) * DPR;
        ctx.beginPath(); ctx.moveTo(pts[k][0], pts[k][1]); ctx.lineTo(pts[k + 1][0], pts[k + 1][1]); ctx.stroke();
      }
      const g = ctx.createRadialGradient(pts[0][0], pts[0][1], 0, pts[0][0], pts[0][1], 4 * DPR);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.3, "rgba(255,255,255,0.5)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(pts[0][0] - 4 * DPR, pts[0][1] - 4 * DPR, 8 * DPR, 8 * DPR);
    }
    ctx.restore();
  }

  private drawPoints(now: number) {
    const ctx = this.c2, DPR = this.DPR, { nodes, groups } = this.s, P = this.P;
    for (let i = 0; i < nodes.length; i++) {
      if (!this.vis[i]) continue;
      const n = nodes[i], x = P[i * 3], y = P[i * 3 + 1], f = P[i * 3 + 2];
      if (x < -40 || y < -40 || x > this.W + 40 || y > this.H + 40) continue;
      const deg = n.adj.length, zf = Math.pow(this.cam.zoom, 0.35) * Math.min(1.6, f);
      let a = (n.kind === "projet" ? 0.9 : n.kind === "conv" || n.kind === "personne" ? 0.4 + Math.min(0.3, deg * 0.03) : 0.32) * (0.9 + 0.1 * Math.sin(now * 0.002 + n.ph * 3));
      if (this.sel >= 0 && !this.focus[i]) a *= 0.15;
      else if (this.inGroup >= 0 && n.g !== this.inGroup) a *= 0.3;
      if (i === this.sel || i === this.hover) a = 1;
      a *= this.WA[i];
      if (n.kind === "projet" && groups[n.g].count >= this.s.labelMin) {
        const r = (1.0 + 0.09 * Math.sqrt(groups[n.g].count)) * DPR * zf * this.s.dot;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const g2 = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
        g2.addColorStop(0, `rgba(255,252,246,${0.25 * a})`);
        g2.addColorStop(1, "rgba(255,240,220,0)");
        ctx.fillStyle = g2;
        ctx.fillRect(x - r * 3, y - r * 3, r * 6, r * 6);
        ctx.fillStyle = `rgba(255,250,242,${a})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
        ctx.restore();
        continue;
      }
      const r = (n.kind === "conv" || n.kind === "personne" ? 0.8 + Math.min(0.8, deg * 0.08) : 0.7) * DPR * zf * this.s.dot;
      if (this.s.dot > 1.2) {
        // a small memory: each point gets a soft halo, so a few dozen stars still read as stars
        const g3 = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
        g3.addColorStop(0, `rgba(236,238,243,${0.22 * a})`);
        g3.addColorStop(1, "rgba(236,238,243,0)");
        ctx.fillStyle = g3;
        ctx.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
      }
      ctx.fillStyle = n.kind === "personne" ? `rgba(255,220,180,${a})` : `rgba(236,238,243,${a})`;
      ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
      if (i === this.sel) {
        ctx.strokeStyle = "rgba(255,255,255,.85)";
        ctx.lineWidth = 1.1 * DPR;
        ctx.beginPath(); ctx.arc(x, y, r + 5 * DPR, 0, 6.283); ctx.stroke();
      }
    }
  }

  private drawBlackHole(now: number, open: number) {
    const tmp = this.project(0, 0, 0, this.tmp);
    const bx = tmp[0], by = tmp[1], R = BH_R * this.scale() * tmp[2];
    const half = R * BH_Q;
    if (bx < -half || by < -half || bx > this.W + half || by > this.H + half) return { bx, by, R };
    if (this.bh === undefined) {
      try {
        this.bh = initBlackHole();
      } catch {
        this.bh = null;
      }
    }
    if (this.bh?.lost || (this.bh && this.bh.side < 96)) this.bh = null;
    const ctx = this.c2;
    if (!this.bh) {
      // no WebGL: a plain shadow and its ring of light
      const g = ctx.createRadialGradient(bx, by, R * 0.9, bx, by, R * 3);
      g.addColorStop(0, "rgba(255,196,120,0.55)");
      g.addColorStop(0.15, "rgba(255,150,70,0.18)");
      g.addColorStop(1, "rgba(255,140,60,0)");
      ctx.fillStyle = g;
      ctx.fillRect(bx - R * 3, by - R * 3, R * 6, R * 6);
      ctx.fillStyle = "#000";
      ctx.beginPath(); ctx.arc(bx, by, R, 0, 6.283); ctx.fill();
      return { bx, by, R };
    }
    const bhs = this.bh;
    const { c, gl, u } = bhs;
    this.frames++;
    if (bhs.frame >= 0 && this.frames - bhs.frame < BH_EVERY && !this.dragging) {
      ctx.drawImage(c, bx - half, by - half, half * 2, half * 2);
      return { bx, by, R };
    }
    bhs.frame = this.frames;
    const px = Math.max(2, Math.min(bhs.side, Math.ceil(half * 2)));
    if (c.width !== px) { c.width = px; c.height = px; }
    const t0 = performance.now();
    gl.viewport(0, 0, px, px);
    gl.uniform2f(u.res, px, px);
    gl.uniform1f(u.time, (now / 1000) % 3600);
    gl.uniform1f(u.elev, Math.asin(open));
    gl.uniform1f(u.q, BH_Q);
    const cam = this.cam, rOut = this.s.rOut;
    const L = [cam.yaw + cam.tx / rOut * 0.6, cam.pitch + cam.ty / rOut * 0.6];
    const look = this.bhLook;
    const dtL = Math.max(1, now - (look.t || now)) / 1000;
    if (look.t) for (let k = 0; k < 2; k++) look.tr[k] = look.tr[k] * 0.6 + ((L[k] - look.l[k]) / dtL * 0.08) * 0.4;
    look.l = L;
    look.t = now;
    gl.uniform3f(u.look, L[0], L[1], this.spin);
    gl.uniform3f(u.trail, look.tr[0], look.tr[1], 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // The first traces are timed (finish waits for the GPU): too slow, half the side.
    if (this.timed < 8) {
      gl.finish();
      this.timed++;
      if (performance.now() - t0 > BH_SLOW_MS) { bhs.side = Math.floor(bhs.side / 2); this.timed = 0; }
    }
    ctx.drawImage(c, bx - half, by - half, half * 2, half * 2);
    return { bx, by, R };
  }

  // ── Moving around ──

  private pick(mx: number, my: number) {
    let best = -1, bd = (11 * this.DPR) ** 2;
    const { nodes } = this.s, P = this.P;
    for (let i = 0; i < nodes.length; i++) {
      if (!this.vis[i]) continue;
      const d = (P[i * 3] - mx) ** 2 + (P[i * 3 + 1] - my) ** 2 - (nodes[i].kind === "projet" ? (8 * this.DPR) ** 2 : 0);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private groupAt(mx: number, my: number) {
    for (const r of this.labelRects) if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) return r.gi;
    return -1;
  }

  private local(e: MouseEvent): [number, number] {
    const r = this.cv.getBoundingClientRect();
    return [(e.clientX - r.left) * this.DPR, (e.clientY - r.top) * this.DPR];
  }

  private wire() {
    const cv = this.cv;
    cv.addEventListener("pointerdown", (e) => {
      this.down = { x: e.clientX, y: e.clientY, m: 0, pan: e.shiftKey || e.button === 2, t: performance.now() };
      this.vel.yaw = this.vel.pitch = 0;
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    cv.addEventListener("pointermove", (e) => {
      const [mx, my] = this.local(e);
      const down = this.down;
      if (down) {
        const dx = e.clientX - down.x, dy = e.clientY - down.y, now = performance.now(), dtm = Math.max(1, now - down.t);
        down.m += Math.abs(dx) + Math.abs(dy);
        down.x = e.clientX; down.y = e.clientY; down.t = now;
        if (down.m > 4) { this.dragging = true; cv.classList.add("drag"); this.fly = null; }
        if (!this.dragging) return;
        if (down.pan) this.panScreen(dx * this.DPR, dy * this.DPR);
        else {
          const ky = 0.0055, kp = 0.0045;
          this.cam.yaw += dx * ky;
          this.cam.pitch = this.clampPitch(this.cam.pitch - dy * kp);
          this.vel.yaw = dx * ky / dtm;
          this.vel.pitch = -dy * kp / dtm;
        }
        return;
      }
      const hit = this.pick(mx, my);
      this.hover = hit;
      if (hit >= 0 && hit !== this.sel) {
        const r = this.box.getBoundingClientRect();
        this.tip.style.display = "block";
        this.tip.style.left = `${e.clientX - r.left}px`;
        this.tip.style.top = `${e.clientY - r.top}px`;
        this.tip.textContent = `${this.s.nodes[hit].label} · ${kindTitle(this.s.nodes[hit].kind)}`;
        cv.style.cursor = "pointer";
      } else {
        this.tip.style.display = "none";
        cv.style.cursor = this.groupAt(mx, my) >= 0 ? "pointer" : "";
      }
    });
    cv.addEventListener("pointerup", (e) => {
      const wasDrag = this.dragging;
      this.dragging = false;
      cv.classList.remove("drag");
      this.down = null;
      if (wasDrag) return;
      const [mx, my] = this.local(e);
      this.tip.style.display = "none";
      const gi = this.groupAt(mx, my);
      if (gi >= 0 && this.sel < 0) { this.enterGroup(gi); return; }
      const i = this.pick(mx, my);
      if (i >= 0 && this.s.nodes[i].kind === "projet") { this.enterGroup(this.s.nodes[i].g); return; }
      this.select(i);
      if (i >= 0 && this.s.nodes[i].adj.length >= 6) this.flyTo(this.s.nodes[i].x, this.s.nodes[i].y, Math.max(this.cam.zoom, 3.2), 900);
    });
    cv.addEventListener("dblclick", (e) => {
      const [mx, my] = this.local(e);
      const i = this.pick(mx, my);
      if (i >= 0) this.flyTo(this.s.nodes[i].x, this.s.nodes[i].y, Math.max(this.cam.zoom, 5));
    });
    cv.addEventListener("pointerleave", () => { this.hover = -1; this.tip.style.display = "none"; });
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.fly = null;
      const [mx, my] = this.local(e);
      const mouseWheel = e.deltaMode === 1 || (Math.abs(e.deltaY) >= 50 && e.deltaX === 0 && Number.isInteger(e.deltaY));
      if (e.ctrlKey || mouseWheel) this.zoomAt(mx, my, Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)));
      else this.panScreen(-e.deltaX * this.DPR, -e.deltaY * this.DPR);
    }, { passive: false });
  }

  private panScreen(dx: number, dy: number) {
    const k = this.scale(), cy = Math.cos(this.cam.yaw), cp = Math.cos(this.cam.pitch);
    this.cam.tx -= dx / k / Math.max(0.25, Math.abs(cy)) * Math.sign(cy || 1);
    this.cam.ty -= dy / k / Math.max(0.25, Math.abs(cp)) * Math.sign(cp || 1);
  }

  private zoomAt(mx: number, my: number, f: number) {
    const k0 = this.scale(), cy = Math.cos(this.cam.yaw) || 1e-3, cp = Math.cos(this.cam.pitch) || 1e-3;
    const wx = (mx - this.W / 2) / k0 / cy + this.cam.tx, wy = (my - this.H / 2) / k0 / cp + this.cam.ty;
    this.cam.zoom = Math.max(0.35, Math.min(40, this.cam.zoom * f));
    const k1 = this.scale();
    this.cam.tx = wx - (mx - this.W / 2) / k1 / cy;
    this.cam.ty = wy - (my - this.H / 2) / k1 / cp;
  }

  private flyTo(x: number, y: number, zoom: number, d = 850) {
    const r = this.spun(x, y);
    this.fly = { t0: performance.now(), d, from: { ...this.cam }, to: { tx: r[0], ty: r[1], zoom, yaw: this.cam.yaw, pitch: this.cam.pitch } };
  }

  private enterGroup(gi: number) {
    this.inGroup = gi;
    const g = this.s.groups[gi], hub = this.s.nodes[g.hub];
    if (!hub) return;
    const r = this.spun(hub.x, hub.y);
    const zoom = Math.min(4.5, Math.max(1.8, (2 * this.s.rOut * 0.95) / (Math.max(60, g.reach - HOLE_CLEAR) * 2.4)));
    this.fly = { t0: performance.now(), d: 1000, from: { ...this.cam }, to: { tx: r[0], ty: r[1], zoom, yaw: this.cam.yaw * 0.3, pitch: -0.18 } };
    this.back.style.display = "block";
    this.brand.style.display = "none";
  }

  private leaveGroup() {
    this.inGroup = -1;
    this.select(-1);
    this.fly = { t0: performance.now(), d: 1000, from: { ...this.cam }, to: { tx: 0, ty: 0, zoom: HOME_ZOOM, yaw: 0, pitch: 0 } };
    this.back.style.display = "none";
    this.brand.style.display = "";
  }

  private select(i: number) {
    this.sel = i;
    this.focus.fill(0);
    if (i < 0) {
      if (this.panelMode === "detail") this.closePanel();
      return;
    }
    this.focus[i] = 1;
    for (const j of this.s.nodes[i].adj) this.focus[j] = 1;
    void this.showDetail(i);
  }

  private selectAndFly(i: number) {
    const n = this.s.nodes[i];
    this.flyTo(n.x, n.y, Math.max(this.cam.zoom, 5));
    this.select(i);
  }

  // ── The panel: the memories, and a memory's page ──

  private togglePanel() {
    if (this.panelMode === "closed") {
      this.panelMode = "list";
      this.panel.classList.add("open");
      this.renderPanel();
      this.qField.focus();
    } else this.closePanel();
  }

  private closePanel() {
    this.panelMode = "closed";
    this.panel.classList.remove("open");
    if (this.sel >= 0) { this.sel = -1; this.focus.fill(0); }
  }

  private meta(n: Star): string {
    return [kindTitle(n.kind), this.s.groups[n.g]?.name ?? "", shortDate(n.date)].filter(Boolean).join(" · ");
  }

  private renderPanel() {
    this.chips.style.display = "";
    clear(this.pbody);
    const q = this.query.trim().toLowerCase();
    const list = this.s.nodes.map((n, i) => [n, i] as const)
      .filter(([n]) => n.kind !== "projet" && (this.filterKinds.size === 0 || this.filterKinds.has(n.kind))
        && (!q || n.label.toLowerCase().includes(q) || (this.s.groups[n.g]?.name ?? "").toLowerCase().includes(q)))
      .sort((a, b) => a[0].age - b[0].age).slice(0, 80);
    if (!list.length) {
      this.pbody.append(h("p", { class: "hub-note", text: t("Nothing found") }));
      return;
    }
    for (const [n, i] of list) {
      this.pbody.append(h("button", { class: "galaxy-res", onclick: () => this.selectAndFly(i) },
        h("span", { text: n.label }), h("small", { text: this.meta(n) })));
    }
  }

  private async showDetail(i: number) {
    const n = this.s.nodes[i];
    this.panelMode = "detail";
    this.panel.classList.add("open");
    this.chips.style.display = "none";
    const token = ++this.pageToken;
    const draw = (page: NodePage | null) => {
      if (token !== this.pageToken) return;
      clear(this.pbody);
      const actions = h("div", { class: "galaxy-actions" });
      if (page?.file) actions.append(h("button", { class: "galaxy-open", text: `${t("Open file")} ↗`, onclick: () => void Bridge.openUrl(`file:///${page.file!.replace(/\\/g, "/").replace(/^\/+/, "")}`) }));
      if (n.kind === "conv") {
        const link = page?.link;
        const b = h("button", { class: "galaxy-open", text: link ? `${t("Open on Claude.ai")} ↗` : t("Resume session") });
        b.addEventListener("click", () => {
          if (link) void Bridge.openUrl(link);
          else { void navigator.clipboard.writeText(`claude --resume ${n.id.replace(/^conv_/, "")}`); b.textContent = t("Copied!"); }
        });
        actions.append(b);
      }
      const intro = h("p", {});
      if (n.kind === "conv") {
        if (page?.messages != null) intro.append(t("{0} conversation from {1}, {2} messages.", { 0: page.link ? "Claude.ai" : "Claude Code", 1: page.date ?? "", 2: page.messages }));
        if (page?.firstRequest) intro.append(` ${t("First request: “{0}”", { 0: page.firstRequest })}`);
      } else if (n.kind === "projet") {
        intro.append(`${memoriesText(this.s.groups[n.g].count)}.`);
        if (page?.text) intro.append(` ${page.text}`);
      } else {
        intro.append(page?.text || n.label);
        if (page?.reason) intro.append(` ${t("Why: {0}", { 0: page.reason })}`);
      }
      // linked pages: its conversations first, then the rest of its links
      const linked: number[] = [];
      for (const src of page?.sources ?? []) { const j = this.s.index.get(src.id); if (j !== undefined && !linked.includes(j)) linked.push(j); }
      const near = (n.kind === "projet" ? this.s.nodes.map((_, j) => j).filter((j) => this.s.nodes[j].g === n.g) : n.adj)
        .filter((j) => this.s.nodes[j].kind !== "projet")
        .sort((a, b) => (this.s.nodes[a].kind === "conv" ? 0 : 1) - (this.s.nodes[b].kind === "conv" ? 0 : 1) || this.s.nodes[a].age - this.s.nodes[b].age);
      for (const j of near) if (!linked.includes(j)) linked.push(j);
      if (n.kind !== "projet" && this.s.groups[n.g]?.hub >= 0) linked.push(this.s.groups[n.g].hub);
      const shown = linked.slice(0, 12);
      if (shown.length) {
        intro.append(` ${t("Linked pages:")} `);
        shown.forEach((j, k) => {
          intro.append(h("span", { class: "galaxy-link", text: this.s.nodes[j].label, onclick: () => this.selectAndFly(j) }));
          intro.append(k === shown.length - 1 ? (linked.length > shown.length ? " …" : ".") : ", ");
        });
      }
      this.pbody.append(h("span", { class: "galaxy-tag", text: kindTitle(n.kind).toUpperCase() }), h("h2", { text: page?.title ?? n.label }));
      const date = page?.date ?? n.date;
      if (date) this.pbody.append(h("div", { class: "hub-note", text: t("Updated {0}", { 0: shortDate(date) }) }));
      this.pbody.append(actions, h("div", { class: "galaxy-rule" }), intro);
      if (page?.summary) this.pbody.append(h("h4", { text: t("Summary") }), h("p", { text: page.summary }));
      for (const sec of page?.sections ?? []) {
        this.pbody.append(h("h4", { text: sec.title }), h("ul", {}, ...sec.items.map((it) => h("li", { text: it }))));
      }
      if (!page) this.pbody.append(loading(t("Loading…")));
      this.pbody.scrollTop = 0;
    };
    draw(null);
    let page: NodePage | null = null;
    try {
      const r = await Brain.json<NodePage & { error?: string }>(["page", n.id, "--json"]);
      if (!r.error) page = r;
    } catch { /* the star's own words */ }
    draw(page ?? { id: n.id, kind: n.kind, title: n.label, sections: [], sources: [], projects: [] });
  }

  // ── Home: the dashboard ──

  private toggleDash() {
    if (this.dash.classList.contains("open")) {
      this.dash.classList.remove("open");
      this.controls.style.visibility = "";
      return;
    }
    this.renderDash();
    this.dash.classList.add("open");
    this.controls.style.visibility = "hidden";
  }

  private renderDash() {
    const { nodes, edges, groups } = this.s;
    clear(this.dash);
    const convs = nodes.map((n, i) => [n, i] as const).filter(([n]) => n.kind === "conv");
    const els = nodes.map((n, i) => [n, i] as const).filter(([n]) => ELEMENTS.has(n.kind));
    const week = nodes.filter((n) => n.age < 7 && n.kind !== "projet").length;
    const hist = (ages: number[], buckets: number, span: number) => {
      const out = new Array<number>(buckets).fill(0);
      for (const a of ages) { const b = buckets - 1 - Math.floor(a / span); if (b >= 0) out[b]++; }
      return out;
    };
    const bars = (hs: number[], color: string) => {
      const m = Math.max(...hs, 1);
      return h("div", { class: "galaxy-bars" }, ...hs.map((v) => h("i", { style: `height:${Math.max(4, v / m * 100)}%;background:${color};opacity:${0.35 + 0.65 * v / m}` })));
    };
    const lang = document.documentElement.lang || undefined;
    const card = (n: number, title: string, color: string, hs: number[], badge: string) =>
      h("div", { class: "galaxy-card", style: `box-shadow:inset 3px 0 0 ${color}` },
        badge ? h("span", { class: "galaxy-badge", style: `color:${color};border-color:${color}55`, text: badge }) : null,
        h("div", { class: "n", text: n.toLocaleString(lang) }), h("div", { class: "l", text: title }), bars(hs, color));
    const go = (i: number) => { this.toggleDash(); this.selectAndFly(i); };
    const days = hist(nodes.filter((n) => n.kind !== "projet").map((n) => n.age), 30, 1);
    const byG = groups.map((g, gi) => [g, gi] as const).filter(([g]) => g.hub >= 0).sort((a, b) => b[0].count - a[0].count);
    const maxG = Math.max(1, byG[0]?.[0].count ?? 1);
    const top = [...convs].sort((a, b) => b[0].adj.length - a[0].adj.length).slice(0, 6);
    const maxTop = Math.max(1, top[0]?.[0].adj.length ?? 1);
    const recent = [...convs].sort((a, b) => a[0].age - b[0].age).slice(0, 4);
    const latest = [...els].sort((a, b) => a[0].age - b[0].age).slice(0, 4);
    const res = ([n, i]: readonly [Star, number]) => h("button", { class: "galaxy-res", onclick: () => go(i) }, h("span", { text: n.label }), h("small", { text: this.meta(n) }));
    const dq = h("input", { placeholder: t("Search all your conversations and memories…") }) as HTMLInputElement;
    dq.addEventListener("input", () => {
      this.toggleDash();
      this.query = dq.value;
      this.qField.value = dq.value;
      this.panelMode = "list";
      this.panel.classList.add("open");
      this.renderPanel();
      this.qField.focus();
    });
    this.dash.append(
      h("div", { class: "galaxy-dash-top" }, h("h3", { text: t("Home") }), h("span", { class: "spacer" }), h("button", { class: "galaxy-x", text: "×", onclick: () => this.toggleDash() })),
      h("label", { class: "galaxy-search" }, icon("search"), dq),
      h("div", { class: "galaxy-cards" },
        card(convs.length, t("Conversations"), "#FB923C", hist(convs.map(([n]) => n.age), 8, 50), t("+{0} this week", { 0: convs.filter(([n]) => n.age < 7).length })),
        card(els.length, t("Memories"), "#34D399", hist(els.map(([n]) => n.age), 8, 50), ""),
        card(edges.length, t("Links"), "#60A5FA", hist(convs.map(([n]) => n.age), 8, 50).map((v) => v * 3), ""),
        card(week, t("This week"), "#A78BFA", hist(nodes.filter((n) => n.age < 56).map((n) => n.age), 8, 7), "")),
      h("div", { class: "galaxy-row3" },
        h("div", { class: "galaxy-box" }, h("h5", { text: t("Activity, last 30 days") }),
          h("div", { class: "galaxy-chart" }, ...days.map((v) => h("i", { style: `height:${v / Math.max(...days, 1) * 100}%` })))),
        h("div", { class: "galaxy-box" }, h("h5", { text: t("Memories by project") }),
          ...byG.slice(0, 7).map(([g, gi]) => h("button", { class: "galaxy-hbar", onclick: () => { this.toggleDash(); this.enterGroup(gi); } },
            h("span", { text: g.name }), h("em", { text: String(g.count) }), h("i", { style: `width:${g.count / maxG * 100}%;background:#34D399` })))),
        h("div", { class: "galaxy-box" }, h("h5", { text: t("Most connected") }),
          ...top.map(([n, i]) => h("button", { class: "galaxy-hbar", onclick: () => go(i) },
            h("span", { text: n.label }), h("em", { text: String(n.adj.length) }), h("i", { style: `width:${n.adj.length / maxTop * 100}%;background:#60A5FA` }))))),
      h("div", { class: "galaxy-row2" },
        h("div", { class: "galaxy-box" }, h("div", { class: "galaxy-lab", text: t("Recent activity") }), ...recent.map(res)),
        h("div", { class: "galaxy-box" }, h("div", { class: "galaxy-lab", text: t("Latest memories retained") }), ...latest.map(res))));
  }
}
