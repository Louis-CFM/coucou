// Smart hide (src/island/smarthide.ts): the island folds away while Rust says
// a full-screen app or a browser is in front, only when the switch is on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { emit, sent } from "./tauri.mjs";
import { State } from "../src/core/state.ts";
import { SmartHide } from "../src/island/smarthide.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

test("smart hide is off by default and follows Rust's word once switched on", async () => {
  assert.equal(State.settings.smartHide, false);
  SmartHide.start();
  await tick();
  assert.equal(sent("smart_hide_status").length, 1);

  let changes = 0;
  SmartHide.subscribe(() => changes++);
  emit("smart-hide", true);
  // Switched off: Rust's word alone never hides the island.
  assert.equal(SmartHide.active, false);

  State.settings.smartHide = true;
  assert.equal(SmartHide.active, true);
  emit("smart-hide", true); // no change, no listener call
  emit("smart-hide", false);
  assert.equal(SmartHide.active, false);
  assert.equal(changes, 2);
  State.settings.smartHide = false;
});
