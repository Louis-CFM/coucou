#!/usr/bin/env node
// Runs the PC's outfit drawing (windows/src/mochi/outfits.ts) against a recording context and prints every
// drawing call as JSON. The Kotlin port (mochi/outfit/Outfits.kt) is replayed on the same cases and its calls
// are compared number by number (OutfitParityTest), so the phone draws what the PC draws.
//
//   node --import windows/tests/setup.mjs android/tools/outfit-trace.mjs > trace.json
//
// The case list is part of the output: the Kotlin test replays exactly those cases.
import { newMain } from "./trace-lib.mjs";
import { drawOutfitBehind, drawOutfitFront, drawWardrobeIcon, makeHead } from "../../windows/src/mochi/outfits.ts";


// ── The cases ────────────────────────────────────────────────────────────────────
export const OUTFITS = [
  "partyHat", "beanie", "crown", "sunglasses", "roundGlasses", "bow", "scarf", "witchHat", "pumpkin", "santaHat", "bunnyEars",
  "headlamp", "hardHat", "monocle", "knightHelm", "deerstalker", "captainHat", "headset", "aviator", "gardenHat",
];
const HEADS = [
  { R: 40, yaw: 0, pitch: 0, physDx: 0, physDy: 0 },
  { R: 60, yaw: 0.4, pitch: -0.2, physDx: 0.3, physDy: -0.2 },
  { R: 12, yaw: 0, pitch: 0, physDx: 0, physDy: 0 },
  { R: 50, yaw: 2.2, pitch: 0.1, physDx: 0, physDy: 0 },
  { R: 45, yaw: -0.7, pitch: 0.3, physDx: -0.4, physDy: 0.5 },
];
const STATES = [
  { presence: 1, morph: 0 },
  { presence: 0.6, morph: 0 },
  { presence: 0.3, morph: 0 },
  { presence: 1, morph: 0.4 },
  { presence: 1, morph: 0.6 },
];

const cases = [];
for (const outfit of OUTFITS) {
  HEADS.forEach((head, hi) => {
    STATES.forEach((state, si) => {
      if (si > 0 && hi > 1) return; // the transitions are checked on two heads
      for (const part of ["behind", "front"]) cases.push({ kind: part, outfit, head, state });
    });
  });
}
for (const outfit of OUTFITS) cases.push({ kind: "icon", outfit, size: 40 });

function run(c) {
  const { main, log } = newMain();
  if (c.kind === "icon") {
    drawWardrobeIcon(main, c.size, c.outfit, "none", "AUTO"); // a chosen outfit: the little Mochi, no label
  } else {
    const h = makeHead(c.head.R, c.head.yaw, c.head.pitch, c.head.physDx, c.head.physDy);
    (c.kind === "behind" ? drawOutfitBehind : drawOutfitFront)(main, c.outfit, h, c.state);
  }
  return log;
}

process.stdout.write(JSON.stringify(cases.map((c) => ({ ...c, ops: run(c) }))));
