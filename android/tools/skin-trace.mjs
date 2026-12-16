#!/usr/bin/env node
// Runs the PC's skin drawing (windows/src/mochi/skins.ts) against a recording context on every skin shipped in
// windows/src/mochi/skin-files, in several head poses and fade states, and prints every drawing call as JSON. The Kotlin port
// (mochi/skin/SkinDraw.kt) is replayed on the same cases and compared number by number (SkinParityTest).
//
//   node --import windows/tests/setup.mjs android/tools/skin-trace.mjs > skin-trace.json
//
// The output is { skins: [ids the PC reads], cases: [...] }: the Kotlin test must read the same skins and replay exactly these cases.
import { Rec, RecPath, newMain, styleOf } from "./trace-lib.mjs";
import { BUNDLED_SKINS } from "../../windows/src/mochi/skin-files/index.ts";
import { drawSkin, drawSkinIcon, parseSkin } from "../../windows/src/mochi/skins.ts";

// What skins.ts needs beyond the shared recorder: globalAlpha (applied to the colours when a shape is drawn, as the Kotlin Ctx2D does),
// a path-less clip(), rect(), and roundRect() written as the same four arcs as the Kotlin one (a native roundRect is the same outline).
class SkinRec extends Rec {
  paint(style) {
    const k = this.globalAlpha;
    if (k >= 1) return style;
    const scale = (c) => [c[0], c[1], c[2], c[3] * k];
    if (style[0] === "solid") return ["solid", ...scale(style.slice(1))];
    const stops = style[style.length - 1].map((s) => [s[0], ...scale(s.slice(1))]);
    return [...style.slice(0, -1), stops];
  }
  fill(p) {
    const op = ["fill", (p ?? this.cur).segs.slice(), this.paint(styleOf(this.fillStyle))];
    this.log.push(op);
  }
  stroke(p) {
    this.log.push(["stroke", (p ?? this.cur).segs.slice(), this.paint(styleOf(this.strokeStyle)), this.lineWidth, this.lineCap, this.lineJoin]);
  }
  clip(p, rule) { this.log.push(["clip", (p ?? this.cur).segs.slice(), rule === "evenodd"]); }
  rect(...a) { this.cur.rect(...a); }
  roundRect(x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, Math.min(w / 2, h / 2)));
    this.cur = new RecPath();
    this.moveTo(x + rr, y);
    this.arcTo(x + w, y, x + w, y + h, rr);
    this.arcTo(x + w, y + h, x, y + h, rr);
    this.arcTo(x, y + h, x, y, rr);
    this.arcTo(x, y, x + w, y, rr);
    this.closePath();
  }
}

const skins = [];
for (const raw of BUNDLED_SKINS) {
  const skin = parseSkin(raw);
  if (skin) skins.push(skin);
}
skins.sort((a, b) => (a.id < b.id ? -1 : 1));

// makeHead as outfits.ts builds it: R, rx = 1.14 R, ry = 0.88 R, then the pose.
const head = (R, yaw, pitch) => ({ R, rx: R * 1.14, ry: R * 0.88, yaw, pitch });
const HEADS = [head(40, 0, 0), head(60, 0.4, -0.2), head(12, 0, 0), head(50, 2.2, 0.1), head(45, -0.7, 0.3)];
const STATES = [
  { presence: 1, morph: 0 },
  { presence: 0.6, morph: 0 },
  { presence: 0.3, morph: 0 },
  { presence: 1, morph: 0.4 },
  { presence: 1, morph: 0.6 },
];

const cases = [];
for (const skin of skins) {
  HEADS.forEach((h, hi) => {
    STATES.forEach((state, si) => {
      if (si > 0 && hi > 0) return; // the fades are checked on the first pose, the poses on the full state
      for (const layer of ["behind", "body", "front"]) cases.push({ kind: layer, id: skin.id, head: h, state });
    });
  });
  cases.push({ kind: "icon", id: skin.id, size: 40 });
}

const byId = new Map(skins.map((s) => [s.id, s]));
function run(c) {
  const { main, log } = newMain();
  const ctx = new SkinRec(log);
  ctx.canvas = main.canvas;
  const skin = byId.get(c.id);
  if (c.kind === "icon") drawSkinIcon(ctx, c.size, skin);
  else drawSkin(ctx, skin, c.head, c.state, c.kind);
  return log;
}

process.stdout.write(JSON.stringify({ skins: skins.map((s) => s.id), cases: cases.map((c) => ({ ...c, ops: run(c) })) }));
