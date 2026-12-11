// Where the island sits in its window for each screen edge (src/core/position.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { SIDE_CARD_W, SIDE_CHAT_BARE_H, SIDE_COLUMN_W, islandEdge, placeIsland, sideCardWidth, sideChatHeight, sideColumn, sideColumnHeight, standsUp } from "../src/core/position.ts";
import { DEFAULT_SETTINGS } from "../src/core/state.ts";

test("the island starts at the top, and anything unknown is the top", () => {
  assert.equal(DEFAULT_SETTINGS.islandPosition, "top");
  assert.equal(islandEdge(undefined, "windows"), "top");
  assert.equal(islandEdge("", "windows"), "top");
  assert.equal(islandEdge("middle", "windows"), "top");
  for (const edge of ["bottom", "left", "right"]) assert.equal(islandEdge(edge, "windows"), edge);
});

test("Linux keeps the island at the top: its layer surface is anchored there", () => {
  for (const edge of ["bottom", "left", "right"]) assert.equal(islandEdge(edge, "linux"), "top");
});

test("the island hugs its edge, in the middle, rounded away from it", () => {
  assert.deepEqual(placeIsland("top", 720, 320, 200, 32, 10), { x: 260, y: 0, radius: "0 0 10px 10px" });
  assert.deepEqual(placeIsland("bottom", 720, 320, 200, 32, 10), { x: 260, y: 288, radius: "10px 10px 0 0" });
});

test("on a side, the island is a tab against it, in the middle of its height", () => {
  assert.deepEqual(placeIsland("left", 720, 320, 200, 32, 10), { x: 0, y: 144, radius: "0 10px 10px 0" });
  assert.deepEqual(placeIsland("right", 720, 320, 200, 32, 10), { x: 520, y: 144, radius: "10px 0 0 10px" });
});

test("folded to its own size, the island fills the window on either edge", () => {
  for (const edge of ["top", "bottom", "left", "right"]) {
    const p = placeIsland(edge, 200, 32, 200, 32, 10);
    assert.equal(p.x, 0, edge);
    assert.equal(p.y, 0, edge);
  }
});

test("an island taller than its window never goes above it", () => {
  assert.equal(placeIsland("bottom", 720, 6, 200, 32, 10).y, 0);
});

test("on a side, the closed and compact island stand up, the open one stays a card", () => {
  for (const edge of ["left", "right"]) {
    assert.equal(standsUp(edge, "hidden"), true, edge);
    assert.equal(standsUp(edge, "compact"), true, edge);
    assert.equal(standsUp(edge, "expanded"), false, edge);
  }
  for (const edge of ["top", "bottom"]) {
    for (const mode of ["hidden", "compact", "expanded"]) assert.equal(standsUp(edge, mode), false, `${edge} ${mode}`);
  }
});

test("on a side, the open overview is a column, the other views stay wide cards", () => {
  assert.equal(sideColumn("right", "expanded", "overview"), true);
  assert.equal(sideColumn("left", "expanded", "overview"), true);
  assert.equal(sideColumn("right", "expanded", "approval"), false);
  assert.equal(sideColumn("right", "compact", "overview"), false);
  assert.equal(sideColumn("top", "expanded", "overview"), false);
  // The left card at the top is 322 wide, with 10 px of island on each side.
  assert.equal(SIDE_COLUMN_W, 342);
});

test("the column wraps its content with the header and padding, within the window", () => {
  // The 108 px card, 8 px apart, and two rows of pills in their card (84 px).
  assert.equal(sideColumnHeight(108 + 8 + 84, 320), 252);
  assert.equal(sideColumnHeight(400, 320), 320);
});

test("on a side the tabs' views are a narrower card, the others keep their width", () => {
  for (const edge of ["left", "right"]) {
    for (const view of ["prompt", "upload", "launch"]) {
      assert.equal(sideCardWidth(edge, "expanded", view, 640), SIDE_CARD_W);
    }
    for (const view of ["approval", "question", "mail", "uploading", "choose", "overview"]) {
      assert.equal(sideCardWidth(edge, "expanded", view, 640), 640);
    }
    assert.equal(sideCardWidth(edge, "compact", "prompt", 288), 288);
  }
  for (const edge of ["top", "bottom"]) {
    assert.equal(sideCardWidth(edge, "expanded", "prompt", 640), 640);
  }
  assert.ok(SIDE_CARD_W > SIDE_COLUMN_W && SIDE_CARD_W < 640);
});

test("on a side the launch greeting is as wide as the overview's column", () => {
  assert.equal(sideCardWidth("left", "expanded", "greeting", 640), SIDE_COLUMN_W);
  assert.equal(sideCardWidth("right", "expanded", "greeting", 640), SIDE_COLUMN_W);
  assert.equal(sideCardWidth("top", "expanded", "greeting", 640), 640);
});

test("on a side the empty chat is lower, and full height with something to show", () => {
  assert.equal(sideChatHeight("right", "expanded", "prompt", 240, true), SIDE_CHAT_BARE_H);
  assert.equal(sideChatHeight("left", "expanded", "prompt", 240, false), 240);
  assert.equal(sideChatHeight("top", "expanded", "prompt", 240, true), 240);
  assert.equal(sideChatHeight("bottom", "expanded", "prompt", 240, true), 240);
  assert.equal(sideChatHeight("right", "expanded", "launch", 160, true), 160);
});
