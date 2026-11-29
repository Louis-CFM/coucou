// Mochi's outfits, drawn in code — port of design/outfits/mochi-outfits.js (the
// Canvas reference the Mac version was built from) and of the Mac's
// NotchBuddy/Sources/CoucouKit/MochiOutfitDrawing.swift, whose fixes win where
// the two differ (front arcs found by silhouette, simplified drawing below
// R = 16, the enter/leave transitions, bunny ears).
//
// Coordinates are BotEngine's body space: origin at the body centre, y down,
// R = W × 0.3, rx = 1.14 R, ry = 0.88 R. The head is a superellipsoid whose
// horizontal radius at height y (y up, −1…1) is (1 − |y|^2.7)^(1/2.7), so its
// silhouette matches Mochi's body at yaw = pitch = 0. Accessories are seen
// slightly from above and follow the head pitch only partly, so a hat never
// flips to a top-down view.

import { Ease } from "../core/anim";
import type { Outfit, OutfitSelection } from "./wardrobe";
import { SCRIPT_FONTS } from "../core/fonts";

const EXP = 2.7;
const VIEW_TILT = -0.3;
const ACC_PITCH = 0.4;
const EYE_W = 0.25;
const EYE_H = 0.27;
const EYE_SP = 0.37;
const EYE_P = -0.12;

/** Below this radius the small details (ribs, dots, gems) are left out. */
const SIMPLIFY_BELOW_R = 16;

type Ctx = CanvasRenderingContext2D;
type Vec3 = readonly [number, number, number];
interface P3 { x: number; y: number; z: number }
interface Pt { x: number; y: number }

/** Head geometry + the spring lag of the soft parts (−1…1, in head units). */
export interface Head {
  R: number;
  rx: number;
  ry: number;
  yaw: number;
  pitch: number;
  physDx: number;
  physDy: number;
}

export function makeHead(R: number, yaw = 0, pitch = 0, physDx = 0, physDy = 0): Head {
  return { R, rx: R * 1.14, ry: R * 0.88, yaw, pitch, physDx, physDy };
}

// ── 3D helpers ────────────────────────────────────────────────────────────────

/** Radius of the horizontal ring of the head at height y. */
function ringR(y: number): number {
  const a = Math.min(1, Math.abs(y));
  return Math.pow(1 - Math.pow(a, EXP), 1 / EXP);
}

/** Head-local point (x right, y up, z toward the viewer) → body space, with depth. */
function proj(H: Head, p: Vec3): P3 {
  const [x, y, z] = p;
  const cy = Math.cos(H.yaw);
  const sy = Math.sin(H.yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const pitch = VIEW_TILT + H.pitch * ACC_PITCH;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y * cp + z1 * sp;
  const z2 = -y * sp + z1 * cp;
  return { x: x1 * H.rx, y: -y2 * H.ry, z: z2 };
}

/** Point on the head surface at height y, longitude lon (0 = facing the viewer), scaled by s. */
function surf(y: number, lon: number, s = 1): Vec3 {
  const r = ringR(y) * s;
  return [r * Math.sin(lon), y, r * Math.cos(lon)];
}

/** The visible half of a projected closed ring, left → right, cut at its silhouette. */
function frontSilhouette(pts: P3[]): P3[] {
  const n = pts.length;
  if (n < 2) return pts;
  let minI = 0;
  let maxI = 0;
  for (let i = 1; i < n; i++) {
    if (pts[i].x < pts[minI].x) minI = i;
    if (pts[i].x > pts[maxI].x) maxI = i;
  }
  if (minI === maxI) return [pts[minI]];
  const walk = (step: number) => {
    const out: P3[] = [];
    let i = minI;
    for (;;) {
      out.push(pts[i]);
      if (i === maxI || out.length > n) break;
      i = (i + step + n) % n;
    }
    return out;
  };
  const a = walk(1);
  const b = walk(-1);
  const za = a.reduce((s, q) => s + q.z, 0) / a.length;
  const zb = b.reduce((s, q) => s + q.z, 0) / b.length;
  return za >= zb ? a : b;
}

function ring(H: Head, y: number, s: number, n = 120): P3[] {
  const pts: P3[] = [];
  for (let i = 0; i < n; i++) pts.push(proj(H, surf(y, -Math.PI + (i / n) * 2 * Math.PI, s)));
  return pts;
}

/** Front arc of the ring at height y, ordered left → right. */
function frontArc(H: Head, y: number, s: number): P3[] {
  return frontSilhouette(ring(H, y, s));
}

/** The part of the head above the front arc of ring y — what a cap covers. */
function capClip(H: Head, y: number, s: number, extraTop = 3): Path2D {
  const arc = frontArc(H, y, s);
  const p = new Path2D();
  if (arc.length === 0) return p;
  p.moveTo(arc[0].x - H.rx, arc[0].y);
  for (const q of arc) p.lineTo(q.x, q.y);
  const last = arc[arc.length - 1];
  p.lineTo(last.x + H.rx, last.y);
  p.lineTo(H.rx * 2, -H.ry * extraTop);
  p.lineTo(-H.rx * 2, -H.ry * extraTop);
  p.closePath();
  return p;
}

/** Everything but `p`, for an even-odd clip. */
function invert(p: Path2D, H: Head): Path2D {
  const q = new Path2D();
  q.rect(-H.rx * 4, -H.ry * 4, H.rx * 8, H.ry * 8);
  q.addPath(p);
  return q;
}

/** A big rectangle: fills whatever the current clip lets through. */
function fillAll(ctx: Ctx, H: Head) {
  ctx.fillRect(-H.rx * 4, -H.ry * 4, H.rx * 8, H.ry * 8);
}

/** Mochi's body outline, same superellipse as the engine. */
export function bodyOutline(rx: number, ry: number): Path2D {
  const p = new Path2D();
  const n = 96;
  const e = 2 / EXP;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const x = rx * Math.sign(ca) * Math.pow(Math.abs(ca), e);
    const y = ry * Math.sign(sa) * Math.pow(Math.abs(sa), e);
    if (i === 0) p.moveTo(x, y);
    else p.lineTo(x, y);
  }
  p.closePath();
  return p;
}

function lin(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, stops: [number, string][]) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}

function rad(ctx: Ctx, x: number, y: number, r0: number, r1: number, stops: [number, string][]) {
  const g = ctx.createRadialGradient(x, y, r0, x, y, Math.max(0.001, r1));
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}

function polyline(ctx: Ctx, pts: Pt[]) {
  ctx.beginPath();
  pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// ── Eyes ──────────────────────────────────────────────────────────────────────

export interface EyeFrame {
  sd: number;
  x: number;
  y: number;
  fx: number;
  fy: number;
  visible: boolean;
  w: number;
  h: number;
}

/** Where the engine draws the eyes — the glasses sit on these. */
export function eyeFrames(H: Head): EyeFrame[] {
  return [-1, 1].map((sd) => {
    const eyeYaw = sd * EYE_SP + H.yaw;
    const eyePitch = EYE_P + H.pitch;
    const cp = Math.cos(eyePitch);
    return {
      sd,
      visible: Math.cos(eyeYaw) * cp > 0.04,
      x: Math.sin(eyeYaw) * cp * H.rx,
      y: -Math.sin(eyePitch) * H.ry,
      fx: Math.max(0.18, Math.cos(eyeYaw)),
      fy: Math.max(0.18, cp),
      w: H.R * EYE_W,
      h: H.R * EYE_H,
    };
  });
}

// ── Soft bits ─────────────────────────────────────────────────────────────────

function pompom(ctx: Ctx, x: number, y: number, r: number, base = "#FFFFFF", shade = "#D5D9E2") {
  ctx.save();
  ctx.translate(x, y);
  const n = 11;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const br = r * (0.34 + 0.06 * Math.sin(i * 2.3));
    const bx = Math.cos(a) * r * 0.78;
    const by = Math.sin(a) * r * 0.78;
    ctx.fillStyle = rad(ctx, bx - br * 0.4, by - br * 0.5, 0, br * 1.3, [[0, base], [1, shade]]);
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = rad(ctx, -r * 0.3, -r * 0.35, 0, r * 1.05, [[0, base], [0.7, base], [1, shade]]);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Fuzzy band along a polyline (the Santa hat's trim). */
function fuzzyBand(ctx: Ctx, arc: Pt[], thick: number, base = "#FFFFFF", shade = "#DADDE4") {
  if (arc.length < 2) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  polyline(ctx, arc);
  ctx.strokeStyle = shade;
  ctx.lineWidth = thick;
  ctx.stroke();
  polyline(ctx, arc);
  ctx.strokeStyle = base;
  ctx.lineWidth = thick * 0.78;
  ctx.stroke();
  const step = Math.max(2, Math.floor(arc.length / 16));
  for (let i = 0; i < arc.length; i += step) {
    const q = arc[i];
    const r = thick * (0.32 + 0.1 * Math.sin(i * 1.7));
    ctx.fillStyle = rad(ctx, q.x - r * 0.3, q.y - thick * 0.35 - r * 0.3, 0, r * 1.2, [[0, base], [1, shade]]);
    ctx.beginPath();
    ctx.arc(q.x, q.y - thick * 0.32, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ── Beanie ────────────────────────────────────────────────────────────────────

function beanie(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.035;
  const yEdge = 0.42;
  const yCuff = 0.58;
  const head = bodyOutline(H.rx * s, H.ry * s);

  // shadow on the head under the cuff
  ctx.save();
  ctx.clip(body);
  ctx.clip(capClip(H, yEdge - 0.12, 1));
  ctx.fillStyle = "rgba(30,40,70,0.10)";
  fillAll(ctx, H);
  ctx.restore();

  // knit body
  ctx.save();
  ctx.clip(capClip(H, yCuff, s));
  ctx.fillStyle = lin(ctx, H.rx * 0.5, -H.ry * 1.1, -H.rx * 0.6, H.ry * 0.2, [[0, "#7DB6FF"], [1, "#2F6FE0"]]);
  ctx.fill(head);
  if (!simple) {
    ctx.clip(head);
    ctx.strokeStyle = "rgba(20,50,140,0.16)";
    ctx.lineWidth = H.R * 0.045;
    ctx.lineCap = "round";
    for (let k = -6; k <= 6; k++) {
      const lon = k * 0.24;
      const pts: P3[] = [];
      for (let i = 0; i <= 16; i++) {
        const q = proj(H, surf(yCuff + ((1.05 - yCuff) * i) / 16, lon, s));
        if (q.z > 0) pts.push(q);
      }
      if (pts.length < 2) continue;
      polyline(ctx, pts);
      ctx.stroke();
    }
  }
  ctx.restore();

  // cuff — the band between yEdge and yCuff
  const cuffHead = bodyOutline(H.rx * s * 1.04, H.ry * s * 1.04);
  ctx.save();
  ctx.clip(capClip(H, yEdge, s * 1.04));
  ctx.clip(invert(capClip(H, yCuff, s * 1.04), H), "evenodd");
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.6, 0, -H.ry * 0.2, [[0, "#3C7BEA"], [1, "#2257C4"]]);
  ctx.fill(cuffHead);
  ctx.clip(cuffHead);
  ctx.strokeStyle = "rgba(10,30,100,0.22)";
  ctx.lineWidth = H.R * 0.035;
  for (let k = -14; k <= 14; k++) {
    const lon = k * 0.115;
    const a = proj(H, surf(yEdge, lon, s * 1.04));
    const b = proj(H, surf(yCuff, lon, s * 1.04));
    if (a.z < 0) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();

  // top highlight
  ctx.save();
  ctx.clip(capClip(H, yCuff, s));
  ctx.clip(head);
  ctx.fillStyle = rad(ctx, H.rx * 0.3, -H.ry * 0.85, 0, H.R * 0.45, [[0, "rgba(255,255,255,0.35)"], [1, "rgba(255,255,255,0)"]]);
  ctx.fill(head);
  ctx.restore();

  // pompom on a short spring
  const top = proj(H, [0, 1.08 * s, 0]);
  pompom(ctx, top.x + H.physDx * H.rx * 0.25, top.y - H.R * 0.12 + H.physDy * H.ry * 0.15, H.R * 0.24);
}

// ── Santa hat ─────────────────────────────────────────────────────────────────

function santaHat(ctx: Ctx, H: Head, body: Path2D) {
  const s = 1.05;
  const yEdge = 0.52;
  const arc = frontArc(H, yEdge, s);
  if (arc.length === 0) return;
  const L = arc[0];
  const Rt = arc[arc.length - 1];
  const crown = proj(H, [0, 1.05, 0]);
  // the tip flops to the right and down, plus the spring lag
  const tip = { x: crown.x + H.rx * (0.95 + H.physDx * 0.35), y: crown.y + H.ry * (0.05 + H.physDy * 0.2) };
  const peak = { x: crown.x + H.rx * 0.25, y: crown.y - H.ry * 0.62 };
  const bag = new Path2D();
  bag.moveTo(L.x, L.y);
  bag.bezierCurveTo(L.x - H.rx * 0.05, L.y - H.ry * 0.7, peak.x - H.rx * 0.55, peak.y - H.ry * 0.05, peak.x, peak.y);
  bag.quadraticCurveTo(tip.x - H.rx * 0.05, peak.y - H.ry * 0.02, tip.x, tip.y);
  bag.quadraticCurveTo(tip.x - H.rx * 0.12, tip.y - H.ry * 0.22, peak.x + H.rx * 0.18, peak.y + H.ry * 0.32);
  bag.bezierCurveTo(Rt.x + H.rx * 0.05, peak.y + H.ry * 0.45, Rt.x + H.rx * 0.08, Rt.y - H.ry * 0.35, Rt.x, Rt.y);
  for (let i = arc.length - 1; i >= 0; i--) bag.lineTo(arc[i].x, arc[i].y);
  bag.closePath();

  ctx.save();
  ctx.clip(body);
  ctx.clip(capClip(H, yEdge - 0.14, 1));
  ctx.fillStyle = "rgba(120,10,10,0.10)";
  fillAll(ctx, H);
  ctx.restore();

  ctx.fillStyle = lin(ctx, -H.rx * 0.6, -H.ry * 1.6, H.rx * 0.7, -H.ry * 0.3, [[0, "#FF6B6B"], [0.55, "#E53935"], [1, "#B71C1C"]]);
  ctx.fill(bag);

  // folds following the flop
  ctx.save();
  ctx.clip(bag);
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(90,0,0,0.20)";
  for (const [a, b, w] of [[0.15, 0.55, 0.1], [0.45, 0.85, 0.08]]) {
    ctx.beginPath();
    ctx.moveTo(peak.x - H.rx * 0.1 + (Rt.x - L.x) * a * 0.3, peak.y + H.ry * 0.15);
    ctx.quadraticCurveTo(peak.x + H.rx * 0.35, peak.y + H.ry * (0.05 + a * 0.3), tip.x - H.rx * (0.45 - b * 0.3), tip.y - H.ry * 0.12);
    ctx.lineWidth = H.R * w;
    ctx.stroke();
  }
  ctx.fillStyle = rad(ctx, peak.x - H.rx * 0.25, peak.y + H.ry * 0.05, 0, H.R * 0.5, [[0, "rgba(255,255,255,0.32)"], [1, "rgba(255,255,255,0)"]]);
  ctx.fill(bag);
  ctx.restore();

  fuzzyBand(ctx, arc, H.R * 0.3);
  pompom(ctx, tip.x, tip.y + H.R * 0.04, H.R * 0.22);
}

// ── Party hat ─────────────────────────────────────────────────────────────────

function partyHat(ctx: Ctx, H: Head, simple: boolean) {
  const baseY = 0.82;
  const baseR = 0.42;
  const lean = -0.24 + H.physDx * 0.12;
  const c = proj(H, [0.16, baseY + 0.06, 0]);
  const rim: P3[] = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2;
    rim.push(proj(H, [0.16 + baseR * Math.sin(a), baseY + 0.06, baseR * Math.cos(a)]));
  }
  const left = rim.reduce((m, q) => (q.x < m.x ? q : m));
  const right = rim.reduce((m, q) => (q.x > m.x ? q : m));
  const h = H.ry * 1.6;
  const apex = { x: c.x + Math.sin(lean) * h, y: c.y - Math.cos(lean) * h };
  const front = frontSilhouette(rim);

  const cone = new Path2D();
  cone.moveTo(left.x, left.y);
  cone.quadraticCurveTo((left.x + apex.x) / 2 - H.rx * 0.06, (left.y + apex.y) / 2, apex.x - H.R * 0.05, apex.y + H.R * 0.06);
  cone.quadraticCurveTo(apex.x, apex.y - H.R * 0.03, apex.x + H.R * 0.05, apex.y + H.R * 0.06);
  cone.quadraticCurveTo((right.x + apex.x) / 2 + H.rx * 0.06, (right.y + apex.y) / 2, right.x, right.y);
  for (let i = front.length - 1; i >= 0; i--) cone.lineTo(front[i].x, front[i].y);
  cone.closePath();
  ctx.fillStyle = lin(ctx, left.x, apex.y, right.x, left.y, [[0, "#FF9BD0"], [0.5, "#F15BAE"], [1, "#C2187A"]]);
  ctx.fill(cone);

  ctx.save();
  ctx.clip(cone);
  if (!simple) {
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    const dots = [[0.25, -0.35], [0.3, 0.3], [0.55, -0.05], [0.72, 0.28], [0.8, -0.3], [0.45, 0.6], [0.48, -0.65]];
    for (const [t, u] of dots) {
      const bx = left.x + (right.x - left.x) * (0.5 + u * 0.5);
      const by = left.y + (right.y - left.y) * (0.5 + u * 0.5);
      const x = bx + (apex.x - bx) * (1 - t);
      const y = by + (apex.y - by) * (1 - t);
      const r = H.R * 0.075 * (0.6 + t * 0.5);
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.9, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = lin(ctx, left.x, 0, right.x, 0, [[0, "rgba(255,255,255,0.28)"], [0.35, "rgba(255,255,255,0)"], [1, "rgba(80,0,40,0.18)"]]);
  ctx.fill(cone);
  ctx.restore();

  if (front.length > 1) {
    polyline(ctx, front);
    ctx.strokeStyle = "#FFD84D";
    ctx.lineWidth = H.R * 0.07;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  pompom(ctx, apex.x, apex.y - H.R * 0.04, H.R * 0.16, "#FFE27A", "#F2B705");
}

// ── Crown ─────────────────────────────────────────────────────────────────────

const CROWN_YB = 0.46;

/** side −1: the back half, behind the head; +1: the front half. */
function crownPart(ctx: Ctx, H: Head, side: number, simple: boolean) {
  const s = 1.06;
  const yb = CROWN_YB;
  const yt = 0.66;
  const n = 8;
  const spikeH = 0.42;
  const N = 120;
  const seg: { b: P3; tt: P3; z: number }[] = [];
  for (let i = 0; i <= N; i++) {
    const lon = -Math.PI + (i / N) * 2 * Math.PI;
    const b = proj(H, surf(yb, lon, s));
    const phase = ((lon + Math.PI) / (2 * Math.PI)) * n;
    const f = phase - Math.floor(phase);
    const spike = Math.pow(Math.max(0, 1 - Math.abs(f - 0.5) * 2), 1.6);
    const sp = surf(yt, lon, s);
    const tt = proj(H, [sp[0] * (1 - 0.08 * spike), yt + spikeH * spike, sp[2] * (1 - 0.08 * spike)]);
    seg.push({ b, tt, z: b.z });
  }
  const keep = seg.filter((q) => (side > 0 ? q.z >= 0 : q.z < 0.02));
  if (keep.length < 2) return;
  keep.sort((a, b) => a.b.x - b.b.x);
  const shape = new Path2D();
  keep.forEach((q, i) => (i ? shape.lineTo(q.tt.x, q.tt.y) : shape.moveTo(q.tt.x, q.tt.y)));
  for (let i = keep.length - 1; i >= 0; i--) shape.lineTo(keep[i].b.x, keep[i].b.y);
  shape.closePath();

  const dark = side < 0;
  ctx.fillStyle = lin(ctx, 0, -H.ry * 1.05, 0, -H.ry * 0.45, dark
    ? [[0, "#C98A12"], [1, "#8A5A06"]]
    : [[0, "#FFE58A"], [0.5, "#FBBF24"], [1, "#D08A0B"]]);
  ctx.fill(shape);
  if (dark) return;

  ctx.save();
  ctx.clip(shape);
  ctx.fillStyle = lin(ctx, -H.rx, 0, H.rx, 0, [
    [0, "rgba(120,70,0,0.25)"], [0.45, "rgba(255,255,255,0)"],
    [0.62, "rgba(255,255,255,0.35)"], [1, "rgba(120,70,0,0.25)"],
  ]);
  ctx.fill(shape);
  ctx.restore();
  if (simple) return;

  const gems = ["#EF4444", "#3B82F6", "#22C55E", "#A855F7"];
  for (let k = 0; k < n; k++) {
    const lon = -Math.PI + ((k + 0.5) / n) * 2 * Math.PI;
    const sp = surf(yt, lon, s);
    const tipP = proj(H, [sp[0] * 0.92, yt + spikeH, sp[2] * 0.92]);
    const mid = proj(H, surf((yb + yt) / 2, lon, s * 1.01));
    if (mid.z <= 0.12) continue;
    const r = H.R * 0.055;
    ctx.beginPath();
    ctx.arc(tipP.x, tipP.y - r * 0.5, r, 0, Math.PI * 2);
    ctx.fillStyle = rad(ctx, tipP.x - r * 0.3, tipP.y - r, 0, r * 1.2, [[0, "#FFF6CC"], [1, "#E0A21A"]]);
    ctx.fill();
    const gr = H.R * 0.075;
    ctx.beginPath();
    ctx.ellipse(mid.x, mid.y, gr * Math.max(0.35, mid.z), gr, 0, 0, Math.PI * 2);
    ctx.fillStyle = gems[k % gems.length];
    ctx.fill();
    ctx.beginPath();
    ctx.arc(mid.x - gr * 0.25 * mid.z, mid.y - gr * 0.35, gr * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fill();
  }
}

function crownFront(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  // shadow of the band on the head
  ctx.save();
  ctx.clip(body);
  ctx.clip(capClip(H, CROWN_YB - 0.1, 1));
  ctx.clip(invert(capClip(H, CROWN_YB, 1), H), "evenodd");
  ctx.fillStyle = "rgba(80,50,0,0.12)";
  fillAll(ctx, H);
  ctx.restore();
  crownPart(ctx, H, 1, simple);
}

// ── Witch hat ─────────────────────────────────────────────────────────────────

function witchBrim(H: Head): P3[] {
  const y = 0.7;
  const rr = 1.42;
  const pts: P3[] = [];
  for (let i = 0; i <= 120; i++) {
    const a = -Math.PI + (i / 120) * 2 * Math.PI;
    const wob = 1 + 0.035 * Math.sin(a * 3 + 0.6);
    const droop = -0.1 * Math.pow(Math.abs(Math.sin(a)), 2); // the edges droop a little
    pts.push(proj(H, [rr * wob * Math.sin(a), y + droop, rr * wob * Math.cos(a)]));
  }
  return pts;
}

function closedPath(pts: Pt[]): Path2D {
  const p = new Path2D();
  pts.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
  p.closePath();
  return p;
}

/** The whole brim, behind the head; front() paints its front half again. */
function witchHatBack(ctx: Ctx, H: Head) {
  ctx.fillStyle = lin(ctx, 0, -H.ry, 0, -H.ry * 0.4, [[0, "#2A0A4F"], [1, "#3B0F6B"]]);
  ctx.fill(closedPath(witchBrim(H)));
}

function witchHatFront(ctx: Ctx, H: Head, body: Path2D) {
  const all = witchBrim(H);
  const brim = closedPath(all);
  const fr = all.filter((p) => p.z >= 0).sort((a, b) => a.x - b.x);

  ctx.save();
  ctx.clip(body);
  ctx.clip(capClip(H, 0.5, 1));
  ctx.fillStyle = "rgba(40,0,70,0.10)";
  fillAll(ctx, H);
  ctx.restore();

  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.9, 0, -H.ry * 0.3, [[0, "#5B21B6"], [1, "#3B0764"]]);
  ctx.fill(brim);
  if (fr.length > 1) {
    polyline(ctx, fr);
    ctx.strokeStyle = "rgba(190,150,255,0.35)";
    ctx.lineWidth = H.R * 0.035;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  // cone: base ring r = 0.62 at y = 0.74, tall apex, the tip bends over
  const baseR = 0.62;
  const by = 0.74;
  const bl = proj(H, [-baseR, by, 0]);
  const br = proj(H, [baseR, by, 0]);
  const c = proj(H, [0, by, 0]);
  const lean = 0.1 + H.physDx * 0.15;
  const top = { x: c.x + H.rx * 0.18 + Math.sin(lean) * H.ry * 0.3, y: c.y - H.ry * 1.25 };
  const tip = { x: top.x + H.rx * (0.45 + H.physDx * 0.25), y: top.y + H.ry * (0.22 + H.physDy * 0.1) };
  const capFront = frontArc(H, by, baseR / ringR(by)).filter((q) => q.x >= bl.x - 1 && q.x <= br.x + 1);
  const cone = new Path2D();
  cone.moveTo(bl.x, bl.y);
  cone.bezierCurveTo(bl.x + H.rx * 0.12, bl.y - H.ry * 0.5, top.x - H.rx * 0.28, top.y + H.ry * 0.25, top.x - H.rx * 0.02, top.y - H.ry * 0.02);
  cone.quadraticCurveTo(top.x + H.rx * 0.25, top.y - H.ry * 0.08, tip.x, tip.y);
  cone.quadraticCurveTo(top.x + H.rx * 0.22, top.y + H.ry * 0.08, top.x + H.rx * 0.14, top.y + H.ry * 0.22);
  cone.bezierCurveTo(br.x - H.rx * 0.18, c.y - H.ry * 0.45, br.x - H.rx * 0.02, br.y - H.ry * 0.2, br.x, br.y);
  for (let i = capFront.length - 1; i >= 0; i--) cone.lineTo(capFront[i].x, capFront[i].y);
  cone.closePath();
  ctx.fillStyle = lin(ctx, bl.x, top.y, br.x, bl.y, [[0, "#7C3AED"], [0.55, "#4C1D95"], [1, "#2E1065"]]);
  ctx.fill(cone);

  ctx.save();
  ctx.clip(cone);
  ctx.fillStyle = lin(ctx, bl.x, 0, br.x, 0, [[0, "rgba(255,255,255,0.22)"], [0.4, "rgba(255,255,255,0)"], [1, "rgba(0,0,0,0.15)"]]);
  ctx.fill(cone);
  // crease where the tip bends
  ctx.beginPath();
  ctx.moveTo(top.x - H.rx * 0.05, top.y + H.ry * 0.05);
  ctx.quadraticCurveTo(top.x + H.rx * 0.1, top.y + H.ry * 0.12, top.x + H.rx * 0.2, top.y + H.ry * 0.06);
  ctx.strokeStyle = "rgba(20,0,40,0.35)";
  ctx.lineWidth = H.R * 0.05;
  ctx.lineCap = "round";
  ctx.stroke();
  // orange band, just above the base
  const fc = proj(H, [0, by, baseR]);
  const lift = H.ry * 0.11;
  ctx.beginPath();
  ctx.moveTo(bl.x - 2, bl.y - lift);
  ctx.quadraticCurveTo(fc.x, 2 * (fc.y - lift) - (bl.y + br.y) / 2, br.x + 2, br.y - lift);
  ctx.strokeStyle = "#F97316";
  ctx.lineWidth = H.ry * 0.17;
  ctx.lineCap = "butt";
  ctx.stroke();
  ctx.restore();

  // buckle
  const bw = H.R * 0.2;
  const bh = H.R * 0.16;
  ctx.save();
  ctx.translate(fc.x, fc.y - H.ry * 0.11);
  roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh * 0.25);
  ctx.fillStyle = "#FCD34D";
  ctx.fill();
  roundRect(ctx, -bw / 2 + bw * 0.24, -bh / 2 + bh * 0.28, bw * 0.52, bh * 0.44, bh * 0.1);
  ctx.fillStyle = "#C2410C";
  ctx.fill();
  ctx.restore();
}

// ── Glasses (pinned to the real eye positions) ────────────────────────────────

function sunglasses(ctx: Ctx, H: Head, body: Path2D) {
  const eyes = eyeFrames(H);
  const w = H.R * 0.62;
  const h = H.R * 0.46;
  ctx.save();
  ctx.clip(body);
  ctx.strokeStyle = "#111317";
  ctx.lineCap = "round";
  const [l, r] = eyes;
  if (l.visible && r.visible) {
    ctx.beginPath();
    ctx.moveTo(l.x + (w / 2) * l.fx * 0.9, l.y - h * 0.18);
    ctx.quadraticCurveTo((l.x + r.x) / 2, (l.y + r.y) / 2 - h * 0.42, r.x - (w / 2) * r.fx * 0.9, r.y - h * 0.18);
    ctx.lineWidth = H.R * 0.07;
    ctx.stroke();
  }
  ctx.lineWidth = H.R * 0.06;
  for (const e of eyes) {
    if (!e.visible) continue;
    ctx.beginPath();
    ctx.moveTo(e.x + (e.sd * w) / 2 * e.fx, e.y - h * 0.2);
    ctx.lineTo(e.sd * H.rx * 1.05, e.y - h * 0.35);
    ctx.stroke();
  }
  for (const e of eyes) {
    if (!e.visible) continue;
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.scale(e.fx, e.fy);
    roundRect(ctx, -w / 2, -h / 2, w, h, h * 0.42);
    ctx.fillStyle = "rgba(17,19,23,0.82)";
    ctx.fill();
    ctx.lineWidth = H.R * 0.05;
    ctx.strokeStyle = "#0B0C0F";
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-w * 0.28, -h * 0.05);
    ctx.lineTo(-w * 0.05, -h * 0.3);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function roundGlasses(ctx: Ctx, H: Head, body: Path2D) {
  const eyes = eyeFrames(H);
  const d = H.R * 0.56;
  ctx.save();
  ctx.clip(body);
  ctx.strokeStyle = "#8A4B12";
  ctx.lineCap = "round";
  const [l, r] = eyes;
  if (l.visible && r.visible) {
    ctx.beginPath();
    ctx.moveTo(l.x + (d / 2) * l.fx, l.y - d * 0.08);
    ctx.quadraticCurveTo((l.x + r.x) / 2, (l.y + r.y) / 2 - d * 0.3, r.x - (d / 2) * r.fx, r.y - d * 0.08);
    ctx.lineWidth = H.R * 0.055;
    ctx.stroke();
  }
  ctx.lineWidth = H.R * 0.05;
  for (const e of eyes) {
    if (!e.visible) continue;
    ctx.beginPath();
    ctx.moveTo(e.x + (e.sd * d) / 2 * e.fx, e.y - d * 0.1);
    ctx.lineTo(e.sd * H.rx * 1.05, e.y - d * 0.25);
    ctx.stroke();
  }
  for (const e of eyes) {
    if (!e.visible) continue;
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.scale(e.fx, e.fy);
    ctx.beginPath();
    ctx.arc(0, 0, d / 2, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(190,225,255,0.18)";
    ctx.fill();
    ctx.lineWidth = H.R * 0.065;
    ctx.strokeStyle = "#9A5A1A";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, d / 2 - H.R * 0.03, Math.PI * 1.1, Math.PI * 1.45);
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = H.R * 0.03;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

// ── Scarf ─────────────────────────────────────────────────────────────────────

function scarf(ctx: Ctx, H: Head) {
  const s = 1.05;
  const y0 = -0.34;
  const y1 = -0.66;
  const top = frontArc(H, y0, s);
  const bot = frontArc(H, y1, s);
  if (top.length === 0 || bot.length === 0) return;
  const band = new Path2D();
  top.forEach((q, i) => (i ? band.lineTo(q.x, q.y) : band.moveTo(q.x, q.y)));
  for (let i = bot.length - 1; i >= 0; i--) band.lineTo(bot[i].x, bot[i].y);
  band.closePath();

  ctx.save();
  ctx.clip(bodyOutline(H.rx * s, H.ry * s));
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.2, 0, H.ry * 0.7, [[0, "#F87171"], [1, "#B91C1C"]]);
  ctx.fill(band);
  ctx.save();
  ctx.clip(band);
  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.lineCap = "round";
  for (const lon of [-1.0, -0.45, 0.1, 0.65, 1.2]) {
    const a = proj(H, surf(y0, lon, s));
    const b = proj(H, surf(y1, lon, s));
    if (a.z < 0) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y - 4);
    ctx.lineTo(b.x, b.y + 4);
    ctx.lineWidth = H.R * 0.09 * Math.max(0.3, a.z);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.5, 0, H.ry * 0.3, [[0, "rgba(255,255,255,0.18)"], [1, "rgba(0,0,0,0.1)"]]);
  ctx.fill(band);
  ctx.restore();

  // the hanging end, from the knot
  const k = proj(H, surf((y0 + y1) / 2, -0.55, s * 1.03));
  if (k.z <= 0) return;
  const sw = H.physDx * H.rx * 0.12;
  const end = new Path2D();
  end.moveTo(k.x - H.R * 0.16, k.y);
  end.quadraticCurveTo(k.x - H.R * 0.24 + sw, k.y + H.ry * 0.35, k.x - H.R * 0.2 + sw * 1.4, k.y + H.ry * 0.62);
  end.lineTo(k.x + H.R * 0.06 + sw * 1.4, k.y + H.ry * 0.6);
  end.quadraticCurveTo(k.x + H.R * 0.02 + sw, k.y + H.ry * 0.3, k.x + H.R * 0.12, k.y);
  end.closePath();
  ctx.fillStyle = lin(ctx, 0, k.y, 0, k.y + H.ry * 0.6, [[0, "#EF4444"], [1, "#B91C1C"]]);
  ctx.fill(end);
  ctx.save();
  ctx.clip(end);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  for (const t of [0.35, 0.7]) ctx.fillRect(k.x - H.R * 0.4 + sw, k.y + H.ry * 0.62 * t, H.R * 0.8, H.R * 0.07);
  ctx.restore();
  // fringe
  ctx.strokeStyle = "#DC2626";
  ctx.lineWidth = H.R * 0.035;
  ctx.lineCap = "round";
  for (let i = 0; i < 4; i++) {
    const fx = k.x - H.R * 0.17 + sw * 1.4 + i * H.R * 0.075;
    ctx.beginPath();
    ctx.moveTo(fx, k.y + H.ry * 0.6);
    ctx.lineTo(fx, k.y + H.ry * 0.72);
    ctx.stroke();
  }
  // knot
  ctx.beginPath();
  ctx.ellipse(k.x, k.y, H.R * 0.17, H.R * 0.14, 0.2, 0, Math.PI * 2);
  ctx.fillStyle = rad(ctx, k.x - H.R * 0.05, k.y - H.R * 0.05, 0, H.R * 0.2, [[0, "#F87171"], [1, "#B91C1C"]]);
  ctx.fill();
}

// ── Pumpkin (the body colours come from the engine) ───────────────────────────

export const PUMPKIN_BODY: readonly [string, string] = ["#FFA94D", "#E8590C"];

function pumpkin(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  if (!simple) {
    ctx.save();
    ctx.clip(body);
    ctx.lineCap = "round";
    for (const lon of [-1.15, -0.55, 0.0, 0.55, 1.15]) {
      const pts: P3[] = [];
      for (let i = 0; i <= 30; i++) {
        const q = proj(H, surf(-0.98 + (1.96 * i) / 30, lon, 1));
        if (q.z > 0) pts.push(q);
      }
      if (pts.length < 2) continue;
      const zz = pts[Math.floor(pts.length / 2)].z;
      polyline(ctx, pts);
      ctx.strokeStyle = `rgba(150,50,0,${0.22 * zz})`;
      ctx.lineWidth = H.R * 0.12;
      ctx.stroke();
      polyline(ctx, pts.map((q) => ({ x: q.x + H.R * 0.07, y: q.y })));
      ctx.strokeStyle = `rgba(255,220,170,${0.18 * zz})`;
      ctx.lineWidth = H.R * 0.04;
      ctx.stroke();
    }
    ctx.restore();
  }
  const t = proj(H, [0.02, 1.0, 0]);
  // stem
  ctx.beginPath();
  ctx.moveTo(t.x - H.R * 0.09, t.y + H.R * 0.04);
  ctx.quadraticCurveTo(t.x - H.R * 0.08, t.y - H.R * 0.22, t.x + H.R * 0.08, t.y - H.R * 0.3);
  ctx.lineTo(t.x + H.R * 0.13, t.y - H.R * 0.22);
  ctx.quadraticCurveTo(t.x + H.R * 0.04, t.y - H.R * 0.15, t.x + H.R * 0.08, t.y + H.R * 0.04);
  ctx.closePath();
  ctx.fillStyle = lin(ctx, t.x - H.R * 0.1, 0, t.x + H.R * 0.1, 0, [[0, "#65A30D"], [1, "#3F6212"]]);
  ctx.fill();
  // leaf
  ctx.save();
  ctx.translate(t.x - H.R * 0.06, t.y - H.R * 0.02);
  ctx.rotate(-0.5);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-H.R * 0.18, -H.R * 0.2, -H.R * 0.38, -H.R * 0.02);
  ctx.quadraticCurveTo(-H.R * 0.18, H.R * 0.1, 0, 0);
  ctx.fillStyle = lin(ctx, 0, -H.R * 0.15, -H.R * 0.3, 0, [[0, "#84CC16"], [1, "#4D7C0F"]]);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-H.R * 0.02, -H.R * 0.01);
  ctx.quadraticCurveTo(-H.R * 0.18, -H.R * 0.08, -H.R * 0.32, -H.R * 0.03);
  ctx.strokeStyle = "rgba(30,60,0,0.4)";
  ctx.lineWidth = H.R * 0.02;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
  if (simple) return;
  // curly tendril
  ctx.beginPath();
  ctx.moveTo(t.x + H.R * 0.1, t.y - H.R * 0.12);
  ctx.bezierCurveTo(t.x + H.R * 0.3, t.y - H.R * 0.25, t.x + H.R * 0.35, t.y - H.R * 0.02, t.x + H.R * 0.22, t.y - H.R * 0.06);
  ctx.strokeStyle = "#4D7C0F";
  ctx.lineWidth = H.R * 0.03;
  ctx.lineCap = "round";
  ctx.stroke();
}

// ── Bow (anchored in 3D, turns with the head) ─────────────────────────────────

function bow(ctx: Ctx, H: Head) {
  const a = proj(H, surf(0.86, 0.55, 1.02));
  if (a.z < -0.2) return;
  const s = H.R * 0.26;
  const sq = Math.max(0.45, Math.cos(0.55 + H.yaw));
  ctx.save();
  ctx.translate(a.x, a.y);
  ctx.rotate(0.35 + H.yaw * 0.3);
  ctx.scale(sq, 1);
  for (const sd of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(sd * s * 0.6, -s * 0.85, sd * s * 1.35, -s * 0.55, sd * s * 1.15, 0);
    ctx.bezierCurveTo(sd * s * 1.35, s * 0.55, sd * s * 0.6, s * 0.85, 0, 0);
    ctx.fillStyle = lin(ctx, 0, -s, 0, s, [[0, "#FF8CC6"], [1, "#DB2777"]]);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(sd * s * 0.25, -s * 0.05);
    ctx.quadraticCurveTo(sd * s * 0.7, -s * 0.15, sd * s * 0.95, -s * 0.05);
    ctx.strokeStyle = "rgba(140,10,70,0.35)";
    ctx.lineWidth = s * 0.08;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.ellipse(0, 0, s * 0.24, s * 0.3, 0, 0, Math.PI * 2);
  ctx.fillStyle = rad(ctx, -s * 0.06, -s * 0.1, 0, s * 0.35, [[0, "#FFB3D9"], [1, "#C2185B"]]);
  ctx.fill();
  ctx.restore();
}

// ── Bunny ears (always behind the head) ───────────────────────────────────────

function bunnyEars(ctx: Ctx, H: Head) {
  const R = H.R;
  const earH = R * 0.85;
  for (const sd of [-1, 1]) {
    const root = proj(H, [sd * 0.45, 0.92, 0]);
    const rootL = proj(H, [sd * 0.45 - 0.22, 0.92, 0]);
    const rootR = proj(H, [sd * 0.45 + 0.22, 0.92, 0]);
    const hw = Math.max(R * 0.04, Math.abs(rootR.x - rootL.x) / 2);
    ctx.save();
    ctx.translate(root.x, root.y - earH * 0.15);
    ctx.beginPath();
    ctx.ellipse(0, 0, hw, earH / 2, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#F9F0F0";
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.06)";
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(0, -earH / 2 + R * 0.1 + earH * 0.325, hw * 0.5, earH * 0.325, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(252,165,165,0.7)";
    ctx.fill();
    ctx.restore();
  }
}

// ── The agents' outfits (the ready-made Mochis) ───────────────────────────────
// One per ready-made Mochi: headlamp (Night Shift), hard hat (CI Fixer),
// monocle (PR Reviewer), knight helm (Deps & Security), deerstalker (Issue
// Triage), captain hat (Ship Log), headset (Prod Watch), aviator cap (Release
// Prep), straw hat (Memory Gardener).

/** The head above ring y, at scale s: a cap's dome. */
function dome(ctx: Ctx, H: Head, y: number, s: number, fill: string | CanvasGradient) {
  ctx.save();
  ctx.clip(capClip(H, y, s));
  ctx.fillStyle = fill;
  ctx.fill(bodyOutline(H.rx * s, H.ry * s));
  ctx.restore();
}

/** The band of the head between rings y0 < y1, at scale s. */
function band(ctx: Ctx, H: Head, y0: number, y1: number, s: number, fill: string | CanvasGradient) {
  ctx.save();
  ctx.clip(capClip(H, y0, s));
  ctx.clip(invert(capClip(H, y1, s), H), "evenodd");
  ctx.fillStyle = fill;
  ctx.fill(bodyOutline(H.rx * s, H.ry * s));
  ctx.restore();
}

/** Shadow a cap casts on the head just under its edge. */
function capShadow(ctx: Ctx, H: Head, body: Path2D, y: number, a = 0.12) {
  ctx.save();
  ctx.clip(body);
  ctx.clip(capClip(H, y - 0.12, 1));
  ctx.fillStyle = `rgba(30,30,50,${a})`;
  fillAll(ctx, H);
  ctx.restore();
}

/** A flat ring at height y from radius r0 to r1 (head units), longitudes −span…span. */
function brimPath(H: Head, y: number, r0: number, r1: number, span: number, droop = 0): Path2D {
  const n = 48;
  const p = new Path2D();
  for (let i = 0; i <= n; i++) {
    const a = -span + (i / n) * 2 * span;
    const d = droop * Math.pow(Math.abs(Math.sin(a)), 2);
    const q = proj(H, [r1 * Math.sin(a), y - d, r1 * Math.cos(a)]);
    i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y);
  }
  for (let i = n; i >= 0; i--) {
    const a = -span + (i / n) * 2 * span;
    const q = proj(H, [r0 * Math.sin(a), y, r0 * Math.cos(a)]);
    p.lineTo(q.x, q.y);
  }
  p.closePath();
  return p;
}

/** A gloss on the upper-right of a cap. */
function capGloss(ctx: Ctx, H: Head, y: number, s: number, a = 0.35) {
  ctx.save();
  ctx.clip(capClip(H, y, s));
  ctx.clip(bodyOutline(H.rx * s, H.ry * s));
  ctx.fillStyle = rad(ctx, H.rx * 0.32, -H.ry * 0.9, 0, H.R * 0.55, [[0, `rgba(255,255,255,${a})`], [1, "rgba(255,255,255,0)"]]);
  fillAll(ctx, H);
  ctx.restore();
}

// ── Headlamp — Night Shift ────────────────────────────────────────────────────

function headlamp(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.04;
  const y0 = 0.5;
  const y1 = 0.66;
  capShadow(ctx, H, body, y0 + 0.08, 0.1);
  band(ctx, H, y0, y1, s, lin(ctx, 0, -H.ry * 0.7, 0, -H.ry * 0.35, [[0, "#3A3F4B"], [1, "#22252D"]]));
  if (!simple) {
    // stitched edges of the strap
    ctx.save();
    ctx.setLineDash([H.R * 0.05, H.R * 0.05]);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = H.R * 0.02;
    for (const y of [y0 + 0.025, y1 - 0.025]) {
      polyline(ctx, frontArc(H, y, s * 1.002));
      ctx.stroke();
    }
    ctx.restore();
  }
  const c = proj(H, surf((y0 + y1) / 2, 0, s * 1.06));
  if (c.z < -0.05) return;
  const sq = Math.max(0.35, Math.cos(H.yaw));
  const w = H.R * 0.42;
  const h = H.R * 0.3;
  // the light it throws
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = rad(ctx, c.x, c.y, 0, H.R * 0.9, [[0, "rgba(255,226,140,0.55)"], [0.4, "rgba(255,210,110,0.18)"], [1, "rgba(255,200,90,0)"]]);
  ctx.beginPath();
  ctx.arc(c.x, c.y, H.R * 0.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(sq, 1);
  roundRect(ctx, -w / 2, -h / 2, w, h, h * 0.35);
  ctx.fillStyle = lin(ctx, 0, -h / 2, 0, h / 2, [[0, "#5A606C"], [1, "#2B2F37"]]);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, h * 0.36, 0, Math.PI * 2);
  ctx.fillStyle = rad(ctx, -h * 0.08, -h * 0.1, 0, h * 0.4, [[0, "#FFFBE6"], [0.6, "#FFE08A"], [1, "#F5B83D"]]);
  ctx.fill();
  ctx.lineWidth = H.R * 0.035;
  ctx.strokeStyle = "#BFC4CC";
  ctx.stroke();
  ctx.restore();
}

// ── Hard hat — CI Fixer ───────────────────────────────────────────────────────

function hardHat(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.09;
  const y = 0.44;
  capShadow(ctx, H, body, y + 0.04, 0.14);
  // the brim, all round, wider at the front
  const brimF = brimPath(H, y, 0.92, 1.3, 1.25, 0.06);
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.5, 0, -H.ry * 0.2, [[0, "#F7C21B"], [1, "#D99A06"]]);
  ctx.fill(brimF);
  ctx.save();
  ctx.clip(capClip(H, y, s, 4));
  ctx.fillStyle = lin(ctx, H.rx * 0.6, -H.ry * 1.25, -H.rx * 0.7, -H.ry * 0.2, [[0, "#FFE15A"], [0.55, "#FFC21A"], [1, "#E39A00"]]);
  ctx.beginPath();
  ctx.ellipse(0, -H.ry * 0.06, H.rx * s, H.ry * s * 1.1, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  if (!simple) {
    // the ridge down the middle
    const ridge: P3[] = [];
    for (let i = 0; i <= 20; i++) {
      const q = proj(H, surf(y + 0.06 + ((1.04 - y - 0.06) * i) / 20, 0, s * 1.01));
      if (q.z > -0.1) ridge.push(q);
    }
    if (ridge.length > 1) {
      polyline(ctx, ridge);
      ctx.strokeStyle = "rgba(255,245,200,0.85)";
      ctx.lineWidth = H.R * 0.11;
      ctx.lineCap = "round";
      ctx.stroke();
      polyline(ctx, ridge);
      ctx.strokeStyle = "rgba(170,110,0,0.35)";
      ctx.lineWidth = H.R * 0.03;
      ctx.stroke();
    }
    // a green cross sticker on the side
    const st = proj(H, surf(0.66, 0.62, s * 1.01));
    if (st.z > 0.15) {
      const k = H.R * 0.11;
      ctx.save();
      ctx.translate(st.x, st.y);
      ctx.scale(Math.max(0.4, st.z), 1);
      ctx.fillStyle = "#22C55E";
      ctx.beginPath();
      ctx.arc(0, 0, k * 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(-k * 0.65, -k * 0.2, k * 1.3, k * 0.4);
      ctx.fillRect(-k * 0.2, -k * 0.65, k * 0.4, k * 1.3);
      ctx.restore();
    }
  }
  capGloss(ctx, H, y, s, 0.4);
}

// ── Monocle — PR Reviewer ─────────────────────────────────────────────────────

function monocle(ctx: Ctx, H: Head, body: Path2D) {
  const e = eyeFrames(H)[1];
  if (!e.visible) return;
  const d = H.R * 0.62;
  // the chain, down to the side
  const sx = e.x + (d / 2) * e.fx * 0.7;
  const sy = e.y + d * 0.35;
  const ex = H.rx * 0.78;
  const ey = H.ry * 0.62;
  ctx.save();
  ctx.clip(body);
  ctx.setLineDash([H.R * 0.035, H.R * 0.03]);
  ctx.lineCap = "round";
  ctx.strokeStyle = "#E7B53C";
  ctx.lineWidth = H.R * 0.035;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.quadraticCurveTo(sx + H.rx * 0.05, ey + H.ry * 0.1, ex, ey);
  ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.scale(e.fx, e.fy);
  ctx.beginPath();
  ctx.arc(0, 0, d / 2, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(200,230,255,0.2)";
  ctx.fill();
  ctx.lineWidth = H.R * 0.075;
  ctx.strokeStyle = lin(ctx, -d / 2, -d / 2, d / 2, d / 2, [[0, "#FFE7A0"], [0.5, "#E0A52A"], [1, "#9C6A08"]]);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, d / 2 - H.R * 0.04, Math.PI * 1.1, Math.PI * 1.5);
  ctx.strokeStyle = "rgba(255,255,255,0.7)";
  ctx.lineWidth = H.R * 0.03;
  ctx.stroke();
  ctx.restore();
}

// ── Knight helm — Deps & Security ─────────────────────────────────────────────

function knightHelm(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.08;
  const y = 0.36;
  capShadow(ctx, H, body, y + 0.04, 0.16);
  // plume, behind the crest
  const top = proj(H, [0, 1.02 * s, -0.05]);
  ctx.save();
  ctx.translate(top.x, top.y);
  ctx.rotate(-0.35 + H.physDx * 0.25);
  const ph = H.R * 0.75;
  for (let k = 0; k < 5; k++) {
    const off = (k - 2) * H.R * 0.07;
    ctx.beginPath();
    ctx.moveTo(off * 0.3, 0);
    ctx.bezierCurveTo(off - H.R * 0.2, -ph * 0.5, off + H.R * 0.1, -ph * 0.95, off + H.R * 0.35, -ph);
    ctx.bezierCurveTo(off + H.R * 0.2, -ph * 0.6, off + H.R * 0.12, -ph * 0.3, off * 0.3 + H.R * 0.08, 0);
    ctx.closePath();
    ctx.fillStyle = k % 2 ? "#DC2626" : "#EF4444";
    ctx.fill();
  }
  ctx.restore();
  dome(ctx, H, y, s, lin(ctx, H.rx * 0.6, -H.ry * 1.2, -H.rx * 0.8, -H.ry * 0.1, [[0, "#F4F6FA"], [0.45, "#B9C0CC"], [1, "#6B7280"]]));
  // brow band with rivets
  band(ctx, H, y, y + 0.14, s * 1.02, lin(ctx, 0, -H.ry * 0.55, 0, -H.ry * 0.25, [[0, "#9AA3B2"], [1, "#5B6372"]]));
  if (!simple) {
    for (let k = -4; k <= 4; k++) {
      const q = proj(H, surf(y + 0.07, k * 0.32, s * 1.03));
      if (q.z < 0.1) continue;
      ctx.beginPath();
      ctx.arc(q.x, q.y, H.R * 0.035, 0, Math.PI * 2);
      ctx.fillStyle = "#E9EDF3";
      ctx.fill();
    }
  }
  // nose guard
  const n0 = proj(H, surf(y + 0.05, 0, s * 1.03));
  const n1 = proj(H, surf(0.02, 0, 1.02));
  if (n0.z > 0) {
    ctx.beginPath();
    ctx.moveTo(n0.x - H.R * 0.07, n0.y);
    ctx.lineTo(n0.x + H.R * 0.07, n0.y);
    ctx.lineTo(n1.x + H.R * 0.045, n1.y);
    ctx.quadraticCurveTo(n1.x, n1.y + H.R * 0.06, n1.x - H.R * 0.045, n1.y);
    ctx.closePath();
    ctx.fillStyle = lin(ctx, n0.x - H.R * 0.07, 0, n0.x + H.R * 0.07, 0, [[0, "#C7CDD7"], [1, "#7C8494"]]);
    ctx.fill();
  }
  capGloss(ctx, H, y, s, 0.55);
}

// ── Deerstalker — Issue Triage ────────────────────────────────────────────────

function deerstalker(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.07;
  const y = 0.46;
  capShadow(ctx, H, body, y + 0.04, 0.14);
  // the front peak
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.5, 0, -H.ry * 0.15, [[0, "#A47148"], [1, "#6F4A2B"]]);
  ctx.fill(brimPath(H, y, 0.9, 1.42, 0.62, -0.1));
  dome(ctx, H, y, s, lin(ctx, H.rx * 0.6, -H.ry * 1.2, -H.rx * 0.7, -H.ry * 0.2, [[0, "#C9996A"], [1, "#8B5E3C"]]));
  if (!simple) {
    // the check
    ctx.save();
    ctx.clip(capClip(H, y, s));
    ctx.clip(bodyOutline(H.rx * s, H.ry * s));
    ctx.lineWidth = H.R * 0.035;
    ctx.strokeStyle = "rgba(70,40,15,0.32)";
    for (let k = -4; k <= 4; k++) {
      const pts: P3[] = [];
      for (let i = 0; i <= 14; i++) {
        const q = proj(H, surf(y + ((0.92 - y) * i) / 14, k * 0.36, s));
        if (q.z > 0) pts.push(q);
      }
      if (pts.length > 1) { polyline(ctx, pts); ctx.stroke(); }
    }
    ctx.strokeStyle = "rgba(255,230,190,0.28)";
    for (const yy of [0.58, 0.72, 0.86]) {
      polyline(ctx, frontArc(H, yy, s));
      ctx.stroke();
    }
    ctx.restore();
  }
  // ear flaps tied up on top, and the little bow
  for (const sd of [-1, 1]) {
    const b = proj(H, [sd * 0.78 * s, 0.7 * s, 0.25]);
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(sd * 1.05);
    ctx.beginPath();
    ctx.moveTo(-H.R * 0.16, H.R * 0.04);
    ctx.quadraticCurveTo(0, -H.R * 0.42, H.R * 0.16, H.R * 0.04);
    ctx.closePath();
    ctx.fillStyle = lin(ctx, 0, -H.R * 0.4, 0, 0, [[0, "#B98557"], [1, "#7A5232"]]);
    ctx.fill();
    ctx.restore();
  }
  const t = proj(H, [0, 1.02 * s, 0.1]);
  ctx.fillStyle = "#5C3B1E";
  for (const sd of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(t.x + sd * H.R * 0.09, t.y, H.R * 0.09, H.R * 0.05, sd * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
  capGloss(ctx, H, y, s, 0.18);
}

// ── Captain hat — Ship Log ────────────────────────────────────────────────────

function captainHat(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.06;
  const y = 0.5;
  capShadow(ctx, H, body, y + 0.04, 0.16);
  // crown: the head above the band, then a wider flat top
  dome(ctx, H, y + 0.14, s * 1.02, lin(ctx, H.rx * 0.5, -H.ry * 1.2, -H.rx * 0.6, -H.ry * 0.4, [[0, "#FFFFFF"], [1, "#D7DCE5"]]));
  const topRing: P3[] = [];
  for (let i = 0; i <= 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    topRing.push(proj(H, [1.12 * Math.sin(a), 1.0, 1.12 * Math.cos(a)]));
  }
  const tl = topRing.reduce((m, q) => (q.x < m.x ? q : m));
  const tr = topRing.reduce((m, q) => (q.x > m.x ? q : m));
  const bandTop = frontArc(H, y + 0.16, s * 1.02);
  if (bandTop.length > 1) {
    const side = new Path2D();
    side.moveTo(tl.x, tl.y);
    side.lineTo(bandTop[0].x, bandTop[0].y);
    for (const q of bandTop) side.lineTo(q.x, q.y);
    side.lineTo(tr.x, tr.y);
    side.closePath();
    ctx.fillStyle = lin(ctx, tl.x, 0, tr.x, 0, [[0, "#E9ECF2"], [0.4, "#FFFFFF"], [1, "#C9CFDA"]]);
    ctx.fill(side);
  }
  ctx.fillStyle = lin(ctx, 0, -H.ry * 1.3, 0, -H.ry * 0.8, [[0, "#FFFFFF"], [1, "#E6E9EF"]]);
  ctx.fill(closedPath(topRing));
  ctx.strokeStyle = "rgba(120,130,150,0.35)";
  ctx.lineWidth = H.R * 0.025;
  ctx.stroke(closedPath(topRing));
  // band
  band(ctx, H, y, y + 0.16, s * 1.02, lin(ctx, 0, -H.ry * 0.6, 0, -H.ry * 0.3, [[0, "#1E2A4A"], [1, "#0F1830"]]));
  // visor
  ctx.fillStyle = lin(ctx, 0, -H.ry * 0.5, 0, -H.ry * 0.15, [[0, "#2A2F3A"], [1, "#0B0D12"]]);
  ctx.fill(brimPath(H, y, 0.88, 1.28, 0.95, -0.06));
  // gold cord and anchor
  const cl = proj(H, surf(y + 0.03, -0.75, s * 1.04));
  const cr = proj(H, surf(y + 0.03, 0.75, s * 1.04));
  const cc = proj(H, surf(y + 0.01, 0, s * 1.06));
  if (cc.z > 0) {
    ctx.beginPath();
    ctx.moveTo(cl.x, cl.y);
    ctx.quadraticCurveTo(cc.x, cc.y + H.R * 0.04, cr.x, cr.y);
    ctx.strokeStyle = "#F2C14E";
    ctx.lineWidth = H.R * 0.04;
    ctx.stroke();
    const a = proj(H, surf(y + 0.1, 0, s * 1.05));
    const k = H.R * 0.14;
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.scale(Math.max(0.4, Math.cos(H.yaw)), 1);
    ctx.strokeStyle = "#F2C14E";
    ctx.lineWidth = H.R * 0.035;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, -k * 0.75);
    ctx.lineTo(0, k * 0.7);
    ctx.moveTo(-k * 0.35, -k * 0.35);
    ctx.lineTo(k * 0.35, -k * 0.35);
    ctx.moveTo(-k * 0.55, k * 0.25);
    ctx.quadraticCurveTo(0, k * 0.95, k * 0.55, k * 0.25);
    ctx.stroke();
    if (!simple) {
      ctx.beginPath();
      ctx.arc(0, -k * 0.85, k * 0.14, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ── Headset — Prod Watch ──────────────────────────────────────────────────────

function headset(ctx: Ctx, H: Head, _body: Path2D, simple: boolean) {
  const s = 1.07;
  const yc = 0.08;
  // the band over the top, in the head's x–y plane
  const arc: P3[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = 0.12 + (i / 40) * (Math.PI - 0.24);
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const x = s * Math.sign(ct) * Math.pow(Math.abs(ct), 2 / EXP);
    const y = s * Math.pow(Math.abs(st), 2 / EXP);
    arc.push(proj(H, [x, Math.max(y, yc + 0.1), -0.05]));
  }
  polyline(ctx, arc);
  ctx.strokeStyle = "#16181D";
  ctx.lineWidth = H.R * 0.16;
  ctx.lineCap = "round";
  ctx.stroke();
  polyline(ctx, arc);
  ctx.strokeStyle = "#3A3F4A";
  ctx.lineWidth = H.R * 0.07;
  ctx.stroke();
  // ear cups
  for (const sd of [-1, 1]) {
    const c = proj(H, [sd * 1.03 * s, yc, 0]);
    const w = H.R * 0.26;
    const h = H.R * 0.48;
    roundRect(ctx, c.x - w / 2, c.y - h / 2, w, h, w * 0.48);
    ctx.fillStyle = lin(ctx, c.x - w / 2, 0, c.x + w / 2, 0, [[0, "#2B2F38"], [1, "#101216"]]);
    ctx.fill();
    roundRect(ctx, c.x - w * 0.32, c.y - h * 0.36, w * 0.64, h * 0.72, w * 0.3);
    ctx.fillStyle = "#3D434F";
    ctx.fill();
  }
  // mic boom from the right cup to the mouth
  const c = proj(H, [1.03 * s, yc - 0.12, 0]);
  const m = proj(H, surf(-0.42, 0.32, 1.06));
  ctx.beginPath();
  ctx.moveTo(c.x, c.y);
  ctx.quadraticCurveTo(c.x - H.rx * 0.05, m.y + H.ry * 0.05, m.x, m.y);
  ctx.strokeStyle = "#1C1F26";
  ctx.lineWidth = H.R * 0.05;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(m.x, m.y, H.R * 0.1, H.R * 0.085, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#262A33";
  ctx.fill();
  if (!simple) {
    // on-air light
    const l = proj(H, [1.03 * s * 1.0, yc + 0.18, 0.05]);
    ctx.beginPath();
    ctx.arc(l.x, l.y, H.R * 0.045, 0, Math.PI * 2);
    ctx.fillStyle = "#34D399";
    ctx.fill();
  }
}

// ── Aviator cap — Release Prep ────────────────────────────────────────────────

function aviator(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  const s = 1.06;
  const y = 0.42;
  capShadow(ctx, H, body, y + 0.06, 0.14);
  const leather = lin(ctx, H.rx * 0.6, -H.ry * 1.2, -H.rx * 0.7, H.ry * 0.3, [[0, "#B7764A"], [0.55, "#8A5130"], [1, "#5E331C"]]);
  // ear flaps down the sides
  for (const sd of [-1, 1]) {
    const pts: P3[] = [];
    const lon0 = sd * 0.95;
    const lon1 = sd * 1.55;
    for (let i = 0; i <= 10; i++) pts.push(proj(H, surf(y + 0.02, lon0 + ((lon1 - lon0) * i) / 10, s)));
    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      const lon = lon1 + (lon0 - lon1) * u;
      const yy = -0.2 - 0.12 * Math.sin(Math.PI * u);
      pts.push(proj(H, surf(yy, lon, s)));
    }
    if (pts.every((q) => q.z < -0.05)) continue;
    ctx.fillStyle = leather;
    ctx.fill(closedPath(pts));
  }
  dome(ctx, H, y, s, leather);
  if (!simple) {
    // seam down the middle
    const seam: P3[] = [];
    for (let i = 0; i <= 16; i++) {
      const q = proj(H, surf(y + ((1.04 - y) * i) / 16, 0, s * 1.005));
      if (q.z > 0) seam.push(q);
    }
    if (seam.length > 1) {
      ctx.save();
      ctx.setLineDash([H.R * 0.05, H.R * 0.04]);
      polyline(ctx, seam);
      ctx.strokeStyle = "rgba(255,225,190,0.5)";
      ctx.lineWidth = H.R * 0.025;
      ctx.stroke();
      ctx.restore();
    }
  }
  // goggles pushed up on the forehead
  const gy = y + 0.2;
  const strap = frontArc(H, gy, s * 1.02);
  polyline(ctx, strap);
  ctx.strokeStyle = "#4A2A17";
  ctx.lineWidth = H.R * 0.1;
  ctx.stroke();
  for (const sd of [-1, 1]) {
    const g = proj(H, surf(gy, sd * 0.36 + H.yaw * 0, s * 1.06));
    if (g.z < 0.05) continue;
    const r = H.R * 0.2;
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.scale(Math.max(0.35, g.z), 0.9);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = rad(ctx, -r * 0.3, -r * 0.3, 0, r, [[0, "#CFF4FF"], [0.6, "#5FB7D9"], [1, "#2C6E8F"]]);
    ctx.fill();
    ctx.lineWidth = H.R * 0.06;
    ctx.strokeStyle = lin(ctx, -r, -r, r, r, [[0, "#E8EDF2"], [1, "#7D8794"]]);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-r * 0.25, -r * 0.3, r * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fill();
    ctx.restore();
  }
}

// ── Straw hat — Memory Gardener ───────────────────────────────────────────────

const STRAW_Y = 0.6;
/** The brim's radius (head units): wide enough to shade, short enough to stay inside Mochi's space. */
const STRAW_R = 1.18;

function strawBrimPts(H: Head): P3[] {
  const pts: P3[] = [];
  for (let i = 0; i <= 120; i++) {
    const a = -Math.PI + (i / 120) * 2 * Math.PI;
    const wob = 1 + 0.025 * Math.sin(a * 5 + 0.4);
    pts.push(proj(H, [STRAW_R * wob * Math.sin(a), STRAW_Y - 0.04 * Math.pow(Math.abs(Math.sin(a)), 2), STRAW_R * wob * Math.cos(a)]));
  }
  return pts;
}

function gardenHatBack(ctx: Ctx, H: Head) {
  ctx.fillStyle = lin(ctx, 0, -H.ry, 0, -H.ry * 0.4, [[0, "#C79A45"], [1, "#B07F2E"]]);
  ctx.fill(closedPath(strawBrimPts(H)));
}

function gardenHatFront(ctx: Ctx, H: Head, body: Path2D, simple: boolean) {
  capShadow(ctx, H, body, STRAW_Y - 0.02, 0.12);
  const brim = closedPath(strawBrimPts(H));
  const straw = lin(ctx, 0, -H.ry * 1.0, 0, -H.ry * 0.3, [[0, "#F3D58A"], [1, "#D9AE5A"]]);
  ctx.fillStyle = straw;
  ctx.fill(brim);
  if (!simple) {
    ctx.save();
    ctx.clip(brim);
    ctx.strokeStyle = "rgba(150,105,30,0.28)";
    ctx.lineWidth = H.R * 0.025;
    for (const r of [1.0, 1.09]) {
      const ring2: P3[] = [];
      for (let i = 0; i <= 60; i++) {
        const a = -Math.PI + (i / 60) * 2 * Math.PI;
        ring2.push(proj(H, [r * Math.sin(a), STRAW_Y, r * Math.cos(a)]));
      }
      polyline(ctx, ring2);
      ctx.stroke();
    }
    ctx.restore();
  }
  // low crown
  const s = 0.98;
  const cr = new Path2D();
  const base = frontArc(H, STRAW_Y + 0.02, s);
  const topY = STRAW_Y + 0.42;
  if (base.length > 1) {
    cr.moveTo(base[0].x, base[0].y);
    const l = base[0];
    const r = base[base.length - 1];
    const tl = proj(H, [-0.72, topY, 0]);
    const tr = proj(H, [0.72, topY, 0]);
    const tt = proj(H, [0, topY + 0.14, 0]);
    cr.bezierCurveTo(l.x, l.y - H.ry * 0.25, tl.x, tl.y, tt.x - H.rx * 0.2, tt.y);
    cr.quadraticCurveTo(tt.x, tt.y - H.ry * 0.03, tt.x + H.rx * 0.2, tt.y);
    cr.bezierCurveTo(tr.x, tr.y, r.x, r.y - H.ry * 0.25, r.x, r.y);
    for (let i = base.length - 1; i >= 0; i--) cr.lineTo(base[i].x, base[i].y);
    cr.closePath();
    ctx.fillStyle = lin(ctx, l.x, tt.y, r.x, l.y, [[0, "#F7DE9A"], [0.6, "#E2B864"], [1, "#C99A45"]]);
    ctx.fill(cr);
    // green ribbon
    ctx.save();
    ctx.clip(cr);
    const rb = frontArc(H, STRAW_Y + 0.12, s);
    polyline(ctx, rb);
    ctx.strokeStyle = "#16A34A";
    ctx.lineWidth = H.ry * 0.16;
    ctx.stroke();
    ctx.restore();
    // sprout
    const stemB = { x: tt.x + H.rx * 0.04, y: tt.y + H.R * 0.02 };
    const stemT = { x: stemB.x + H.R * 0.08 + H.physDx * H.R * 0.1, y: stemB.y - H.R * 0.42 };
    ctx.beginPath();
    ctx.moveTo(stemB.x, stemB.y);
    ctx.quadraticCurveTo(stemB.x - H.R * 0.06, (stemB.y + stemT.y) / 2, stemT.x, stemT.y);
    ctx.strokeStyle = "#15803D";
    ctx.lineWidth = H.R * 0.05;
    ctx.lineCap = "round";
    ctx.stroke();
    for (const sd of [-1, 1]) {
      ctx.save();
      ctx.translate(stemT.x, stemT.y);
      ctx.rotate(sd * 0.9 - 0.15);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(H.R * 0.12, -H.R * 0.14, 0, -H.R * 0.3);
      ctx.quadraticCurveTo(-H.R * 0.12, -H.R * 0.14, 0, 0);
      ctx.fillStyle = lin(ctx, 0, -H.R * 0.3, 0, 0, [[0, "#86EFAC"], [1, "#22C55E"]]);
      ctx.fill();
      ctx.restore();
    }
  }
}

// ── Layers and transitions ────────────────────────────────────────────────────

let scratch: HTMLCanvasElement | null = null;

/**
 * Draws `fn` at `alpha` as one layer, so overlapping parts don't show through
 * each other while an outfit fades (SwiftUI's drawLayer on macOS).
 */
function withLayer(ctx: Ctx, alpha: number, fn: (c: Ctx) => void) {
  if (alpha >= 0.999) {
    ctx.save();
    fn(ctx);
    ctx.restore();
    return;
  }
  const W = ctx.canvas.width;
  const Hh = ctx.canvas.height;
  scratch ??= document.createElement("canvas");
  if (scratch.width < W || scratch.height < Hh) {
    scratch.width = Math.max(scratch.width, W);
    scratch.height = Math.max(scratch.height, Hh);
  }
  const s = scratch.getContext("2d");
  if (!s) return;
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.clearRect(0, 0, W, Hh);
  s.setTransform(ctx.getTransform());
  s.save();
  fn(s);
  s.restore();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha *= alpha;
  ctx.drawImage(scratch, 0, 0, W, Hh, 0, 0, W, Hh);
  ctx.restore();
}

/** Glasses, bow, scarf and pumpkin are on the face: behind the head once it has turned away. */
const ON_FACE: ReadonlySet<Outfit> = new Set(["sunglasses", "roundGlasses", "bow", "scarf", "pumpkin", "monocle"]);
const HATS: ReadonlySet<Outfit> = new Set([
  "beanie", "santaHat", "partyHat", "crown", "witchHat",
  "headlamp", "hardHat", "knightHelm", "deerstalker", "captainHat", "headset", "aviator", "gardenHat",
]);

export interface OutfitState {
  /** 0 = gone, 1 = fully on. Animated by the engine. */
  presence: number;
  /** Mochi's mailbox morph: outfits fade away as he turns into a box. */
  morph: number;
}

function faceTurnedAway(H: Head): boolean {
  return proj(H, [0, 0, 1]).z < 0;
}

function drawFace(ctx: Ctx, outfit: Outfit, H: Head, body: Path2D, simple: boolean) {
  switch (outfit) {
    case "sunglasses": sunglasses(ctx, H, body); break;
    case "roundGlasses": roundGlasses(ctx, H, body); break;
    case "scarf": scarf(ctx, H); break;
    case "pumpkin": pumpkin(ctx, H, body, simple); break;
    case "bow": bow(ctx, H); break;
    case "monocle": monocle(ctx, H, body); break;
    default: break;
  }
}

function layerAlpha(st: OutfitState): number {
  const morphFade = 1 - Math.min(1, Math.max(0, (st.morph - 0.3) / 0.2));
  return morphFade * Math.min(1, st.presence * 2.5);
}

/**
 * The parts behind Mochi's body. `ctx` is in body space (translated to the body
 * centre, tilted and squashed exactly like the body).
 */
export function drawOutfitBehind(ctx: Ctx, outfit: Outfit, H: Head, st: OutfitState) {
  if (outfit === "none") return;
  const alpha = layerAlpha(st);
  if (alpha <= 0.005) return;
  const simple = H.R < SIMPLIFY_BELOW_R;
  const body = bodyOutline(H.rx, H.ry);

  if (ON_FACE.has(outfit)) {
    if (faceTurnedAway(H)) withLayer(ctx, alpha, (l) => drawFace(l, outfit, H, body, simple));
    return;
  }
  const posP = Ease.back(st.presence);
  const hatScale = 0.85 + 0.15 * posP;
  ctx.save();
  ctx.translate(0, -(1 - posP) * H.ry);
  ctx.scale(hatScale, hatScale);
  withLayer(ctx, alpha, (l) => {
    if (outfit === "bunnyEars") bunnyEars(l, H);
    else if (outfit === "crown") crownPart(l, H, -1, simple);
    else if (outfit === "witchHat") witchHatBack(l, H);
    else if (outfit === "gardenHat") gardenHatBack(l, H);
  });
  ctx.restore();
}

/** The parts in front of Mochi, drawn after the body and the eyes. */
export function drawOutfitFront(ctx: Ctx, outfit: Outfit, H: Head, st: OutfitState) {
  if (outfit === "none" || outfit === "bunnyEars") return;
  if (ON_FACE.has(outfit) && faceTurnedAway(H)) return;
  const alpha = layerAlpha(st);
  if (alpha <= 0.005) return;
  const simple = H.R < SIMPLIFY_BELOW_R;
  const body = bodyOutline(H.rx, H.ry);
  const p = st.presence;
  const posP = Ease.back(p);

  ctx.save();
  if (HATS.has(outfit)) {
    // hats drop onto the head and settle
    const hatScale = 0.85 + 0.15 * posP;
    ctx.translate(0, -(1 - posP) * H.ry);
    ctx.scale(hatScale, hatScale);
  } else if (outfit === "sunglasses" || outfit === "roundGlasses" || outfit === "monocle") {
    ctx.translate(0, (1 - p) * 0.25 * H.ry);
  } else if (outfit === "scarf") {
    ctx.translate(0, (1 - p) * 0.3 * H.ry);
  } else if (outfit === "bow") {
    ctx.scale(Math.max(0.001, posP), Math.max(0.001, posP));
  }
  withLayer(ctx, alpha, (l) => {
    switch (outfit) {
      case "beanie": beanie(l, H, body, simple); break;
      case "santaHat": santaHat(l, H, body); break;
      case "partyHat": partyHat(l, H, simple); break;
      case "crown": crownFront(l, H, body, simple); break;
      case "witchHat": witchHatFront(l, H, body); break;
      case "headlamp": headlamp(l, H, body, simple); break;
      case "hardHat": hardHat(l, H, body, simple); break;
      case "knightHelm": knightHelm(l, H, body, simple); break;
      case "deerstalker": deerstalker(l, H, body, simple); break;
      case "captainHat": captainHat(l, H, body, simple); break;
      case "headset": headset(l, H, body, simple); break;
      case "aviator": aviator(l, H, body, simple); break;
      case "gardenHat": gardenHatFront(l, H, body, simple); break;
      default: drawFace(l, outfit, H, body, simple);
    }
  });
  ctx.restore();
}

// ── Wardrobe icons ────────────────────────────────────────────────────────────

const INK = "rgb(26,20,18)";

/** A little Mochi wearing `outfit`, centred in a `size`×`size` icon. */
function iconMochi(ctx: Ctx, size: number, outfit: Outfit) {
  const R = 10;
  const H = makeHead(R);
  const cx = size / 2;
  const cy = size / 2 + R * 0.62;
  const st: OutfitState = { presence: 1, morph: 0 };
  ctx.save();
  ctx.translate(cx, cy);
  drawOutfitBehind(ctx, outfit, H, st);
  const body = bodyOutline(H.rx, H.ry);
  const [top, bottom] = outfit === "pumpkin" ? PUMPKIN_BODY : ["rgb(237,237,239)", "rgb(196,197,202)"];
  ctx.fillStyle = lin(ctx, H.rx * 0.7, -H.ry * 0.85, -H.rx * 0.8, H.ry * 0.9, [[0, top], [1, bottom]]);
  ctx.fill(body);
  ctx.fillStyle = rad(ctx, 0, 0, R * 0.15, R * 1.25, [[0, "rgba(0,0,0,0)"], [0.6, "rgba(0,0,0,0)"], [1, "rgba(0,0,0,0.2)"]]);
  ctx.fill(body);
  ctx.fillStyle = rad(ctx, H.rx * 0.34, -H.ry * 0.46, 0, R * 0.42, [[0, "rgba(255,255,255,0.55)"], [1, "rgba(255,255,255,0)"]]);
  ctx.fill(body);
  ctx.save();
  ctx.clip(body);
  ctx.fillStyle = INK;
  for (const e of eyeFrames(H)) {
    if (!e.visible) continue;
    ctx.save();
    ctx.translate(e.x, e.y);
    ctx.scale(e.fx, e.fy);
    const hh = Math.max(e.h, e.w * 0.3);
    roundRect(ctx, -e.w / 2, -hh / 2, e.w, hh, Math.min(e.w / 2, hh / 2));
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
  drawOutfitFront(ctx, outfit, H, st);
  ctx.restore();
}

/**
 * One wardrobe button's picture — drawOutfitIcon on macOS. "auto" shows the
 * season's outfit with an AUTO tag, "none" a crossed-out circle.
 */
export function drawWardrobeIcon(ctx: Ctx, size: number, selection: OutfitSelection, seasonal: Outfit, autoLabel: string) {
  ctx.clearRect(0, 0, size, size);
  if (selection === "none") {
    const r = 6.5;
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.strokeStyle = "#454850";
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2);
    ctx.moveTo(-r * 0.56, r * 0.56);
    ctx.lineTo(r * 0.56, -r * 0.56);
    ctx.stroke();
    ctx.restore();
    return;
  }
  iconMochi(ctx, size, selection === "auto" ? seasonal : selection);
  if (selection !== "auto") return;
  const R = 10;
  const by = size / 2 + R * 0.62 + R * 0.88 * 0.72;
  const bw = 14;
  const bh = 6.5;
  ctx.save();
  ctx.translate(size / 2, by);
  roundRect(ctx, -bw / 2, -bh / 2, bw, bh, bh / 2);
  ctx.fillStyle = "rgba(0,0,0,0.6)";
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  // A longer translation of "AUTO" gets a smaller font rather than overflowing the badge.
  let fontPx = 4.2;
  ctx.font = `600 ${fontPx}px system-ui, "Segoe UI", ${SCRIPT_FONTS}, sans-serif`;
  while (ctx.measureText(autoLabel).width > bw - 2 && fontPx > 2.6) {
    fontPx -= 0.2;
    ctx.font = `600 ${fontPx}px system-ui, "Segoe UI", ${SCRIPT_FONTS}, sans-serif`;
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(autoLabel, 0, 0.2);
  ctx.restore();
}
