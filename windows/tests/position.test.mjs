// Where the island sits in its window for each screen edge (src/core/position.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { islandEdge, placeIsland } from "../src/core/position.ts";
import { DEFAULT_SETTINGS } from "../src/core/state.ts";

test("the island starts at the top, and anything unknown is the top", () => {
  assert.equal(DEFAULT_SETTINGS.islandPosition, "top");
  assert.equal(islandEdge(undefined, "windows"), "top");
  assert.equal(islandEdge("", "windows"), "top");
  assert.equal(islandEdge("left", "windows"), "top");
  assert.equal(islandEdge("bottom", "windows"), "bottom");
});

test("Linux keeps the island at the top: its layer surface is anchored there", () => {
  assert.equal(islandEdge("bottom", "linux"), "top");
});

test("the island hugs its edge, in the middle, rounded away from it", () => {
  assert.deepEqual(placeIsland("top", 720, 320, 200, 32, 10), { x: 260, y: 0, radius: "0 0 10px 10px" });
  assert.deepEqual(placeIsland("bottom", 720, 320, 200, 32, 10), { x: 260, y: 288, radius: "10px 10px 0 0" });
});

test("folded to its own size, the island fills the window on either edge", () => {
  for (const edge of ["top", "bottom"]) {
    const p = placeIsland(edge, 200, 32, 200, 32, 10);
    assert.equal(p.x, 0, edge);
    assert.equal(p.y, 0, edge);
  }
});

test("an island taller than its window never goes above it", () => {
  assert.equal(placeIsland("bottom", 720, 6, 200, 32, 10).y, 0);
});
