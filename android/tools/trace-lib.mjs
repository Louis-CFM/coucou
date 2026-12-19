// The recording canvas shared by the trace tools (outfit-trace.mjs, skin-trace.mjs): a stand-in for CanvasRenderingContext2D that writes
// down every drawing call as JSON, in the shape the Kotlin tests (RecGfx) write theirs, so the two can be compared number by number.
// ── CSS colours (the same forms the outfits use) ─────────────────────────────────
export function css(s) {
  const t = s.trim();
  if (t.startsWith("#")) {
    const h = t.slice(1);
    if (h.length === 3) return [...h].map((c) => parseInt(c + c, 16)).concat(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1);
  }
  const m = /^(rgba?)\((.*)\)$/.exec(t);
  if (!m) throw new Error(`colour ${s}`);
  const p = m[2].split(",").map((x) => Number(x.trim()));
  return m[1] === "rgb" ? [p[0], p[1], p[2], 1] : [p[0], p[1], p[2], p[3]];
}

// ── Recording Path2D and context ─────────────────────────────────────────────────
export class RecPath {
  constructor() { this.segs = []; }
  moveTo(...a) { this.segs.push(["M", ...a]); }
  lineTo(...a) { this.segs.push(["L", ...a]); }
  quadraticCurveTo(...a) { this.segs.push(["Q", ...a]); }
  bezierCurveTo(...a) { this.segs.push(["C", ...a]); }
  arcTo(...a) { this.segs.push(["AT", ...a]); }
  arc(...a) { this.segs.push(["A", ...a]); }
  ellipse(...a) { this.segs.push(["E", ...a]); }
  rect(...a) { this.segs.push(["R", ...a]); }
  closePath() { this.segs.push(["Z"]); }
  addPath(p) { this.segs.push(...p.segs); }
}
globalThis.Path2D = RecPath;

export function gradient(kind, args) {
  return { kind, args, stops: [], addColorStop(o, c) { this.stops.push([o, ...css(c)]); } };
}
export const styleOf = (s) => (typeof s === "string" ? ["solid", ...css(s)] : [s.kind, ...s.args, s.stops]);

export class Rec {
  constructor(log) {
    this.log = log;
    this.canvas = { width: 640, height: 480 };
    this.cur = new RecPath();
    this.stack = [];
    this.fillStyle = "#000000";
    this.strokeStyle = "#000000";
    this.lineWidth = 1;
    this.lineCap = "butt";
    this.lineJoin = "miter";
    this.globalAlpha = 1;
    this.lineDash = [];
    this.globalCompositeOperation = "source-over";
    this.skipRestore = false;
    this.scratchLog = null;
  }
  save() {
    this.stack.push([this.fillStyle, this.strokeStyle, this.lineWidth, this.lineCap, this.lineJoin, this.globalAlpha, this.lineDash, this.globalCompositeOperation]);
    this.log.push(["save"]);
  }
  restore() {
    const s = this.stack.pop();
    if (s) [this.fillStyle, this.strokeStyle, this.lineWidth, this.lineCap, this.lineJoin, this.globalAlpha, this.lineDash, this.globalCompositeOperation] = s;
    if (this.skipRestore) { this.skipRestore = false; return; }
    this.log.push(["restore"]);
  }
  translate(x, y) { this.log.push(["translate", x, y]); }
  scale(x, y) { this.log.push(["scale", x, y]); }
  rotate(a) { this.log.push(["rotate", a]); }
  setTransform() {}
  getTransform() { return {}; }
  clearRect() {}
  beginPath() { this.cur = new RecPath(); }
  moveTo(...a) { this.cur.moveTo(...a); }
  lineTo(...a) { this.cur.lineTo(...a); }
  quadraticCurveTo(...a) { this.cur.quadraticCurveTo(...a); }
  bezierCurveTo(...a) { this.cur.bezierCurveTo(...a); }
  arcTo(...a) { this.cur.arcTo(...a); }
  arc(...a) { this.cur.arc(...a); }
  ellipse(...a) { this.cur.ellipse(...a); }
  closePath() { this.cur.closePath(); }
  setLineDash(d) { this.lineDash = d.slice(); }
  // A dashed stroke and a "lighter" fill are written down as such (the plain ones keep their old shape).
  fill(p) {
    const op = ["fill", (p ?? this.cur).segs.slice(), styleOf(this.fillStyle)];
    if (this.globalCompositeOperation === "lighter") op[0] = "fillAdditive";
    this.log.push(op);
  }
  stroke(p) {
    const op = ["stroke", (p ?? this.cur).segs.slice(), styleOf(this.strokeStyle), this.lineWidth, this.lineCap, this.lineJoin];
    if (this.lineDash.length) { op[0] = "strokeDashed"; op.push(this.lineDash.slice()); }
    this.log.push(op);
  }
  clip(p, rule) { this.log.push(["clip", p.segs.slice(), rule === "evenodd"]); }
  fillRect(x, y, w, h) { this.log.push(["fill", [["R", x, y, w, h]], styleOf(this.fillStyle)]); }
  createLinearGradient(...a) { return gradient("lin", a); }
  createRadialGradient(x, y, r0, x2, y2, r1) { return gradient("rad", [x, y, r0, r1]); }
  drawImage() {
    // withLayer: save(); setTransform(); globalAlpha *= alpha; drawImage(scratch); restore().
    const last = this.log.pop();
    if (!last || last[0] !== "save") throw new Error("unexpected layer sequence");
    this.log.push(["layer", this.globalAlpha, this.scratchLog.splice(0)]);
    this.skipRestore = true;
  }
}

// outfits.ts keeps one scratch canvas for good, so there is one scratch recorder too.
export const scratchLog = [];
export const scratch = new Rec(scratchLog);
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => scratch }) };

export function newMain() {
  const log = [];
  scratchLog.length = 0;
  const main = new Rec(log);
  main.scratchLog = scratchLog;
  return { main, log };
}

