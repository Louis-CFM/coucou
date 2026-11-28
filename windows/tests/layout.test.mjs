// The island's window (src/core/layout.ts): what the page can work out about
// it without asking the compositor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PANEL_W, pointerAfterResize } from "../src/core/layout.ts";

test("a pointer at rest keeps its place on screen when the window grows around its top centre", () => {
  // On the middle of the closed island, 80 wide: the middle of the open panel.
  assert.deepEqual(pointerAfterResize({ x: 40, y: 12, w: 80 }, PANEL_W), { x: PANEL_W / 2, y: 12 });
  // 10 px from its left edge: 320 px further right in the panel, not 10 px from the panel's edge.
  assert.deepEqual(pointerAfterResize({ x: 10, y: 3, w: 80 }, PANEL_W), { x: 330, y: 3 });
});

test("and when it shrinks back, a pointer that was off the closed island is off it still", () => {
  assert.deepEqual(pointerAfterResize({ x: 360, y: 12, w: PANEL_W }, 80), { x: 40, y: 12 });
  const off = pointerAfterResize({ x: 100, y: 200, w: PANEL_W }, 80);
  assert.equal(off.x, -220);
  assert.equal(off.y, 200);
});

test("the same width moves nothing", () => {
  assert.deepEqual(pointerAfterResize({ x: 7, y: 9, w: 288 }, 288), { x: 7, y: 9 });
});
