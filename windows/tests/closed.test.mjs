// The closed island (src/core/closed.ts): what stays at the top of the screen
// once the island is folded, where a Mac has its notch.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLOSED_BALANCED_W,
  CLOSED_BANNER_MAX_H,
  CLOSED_BANNER_MAX_W,
  CLOSED_ISLAND_H,
  CLOSED_ISLANDS,
  CLOSED_MAX_W,
  CLOSED_MIN_W,
  CLOSED_NOTCH_H,
  CLOSED_PAD,
  computeClosedBounds,
  computeClosedBoxSize,
  closedContent,
  closedIsland,
  closedTime,
  closedWidth,
} from "../src/core/closed.ts";

const NOW = new Date(2026, 10, 2, 20, 28);
const input = (over = {}) => ({ now: NOW, locale: "en-GB", planUsage: null, music: null, ...over });

test("an unknown or missing choice reads as Mochi, the Mac's own look", () => {
  assert.equal(closedIsland(undefined), "mochi");
  assert.equal(closedIsland("sparkles"), "mochi");
  for (const style of CLOSED_ISLANDS) assert.equal(closedIsland(style), style);
});

test("Mochi, the empty island and no island show no line", () => {
  for (const style of ["mochi", "empty", "hidden"]) assert.equal(closedContent(style, input()), null);
});

test("the time, and the date with it", () => {
  assert.deepEqual(closedContent("time", input()), { text: "20:28", dot: null, note: false });
  const both = closedContent("datetime", input());
  assert.match(both.text, /2 Nov/);
  assert.match(both.text, /20:28$/);
});

test("Claude's usage with its colour, the time while there are no numbers yet", () => {
  assert.equal(closedContent("claude", input()).text, "20:28");
  const planUsage = {
    fiveHour: { usedPct: 48, resetsAt: NOW.getTime() + 3_600_000 },
    sevenDay: { usedPct: 20, resetsAt: NOW.getTime() + 86_400_000 },
    updatedAt: NOW.getTime(),
  };
  const shown = closedContent("claude", input({ planUsage }));
  assert.equal(shown.text, "Claude 48%");
  assert.equal(shown.dot, "#22C55E");
});

test("what plays, with its note; the time when nothing plays", () => {
  assert.equal(closedContent("music", input()).text, "20:28");
  const shown = closedContent("music", input({ music: { title: "Midnight City", artist: "M83" } }));
  assert.deepEqual(shown, { text: "Midnight City · M83", dot: null, note: true });
  assert.equal(closedContent("music", input({ music: { title: "Intro", artist: "" } })).text, "Intro");
});

test("Coucoudoro timer shows the countdown with phase dot", () => {
  const shown = closedContent("coucoudoro", input());
  assert.ok(shown.text);
});

test("active notification takes top priority in the small notch", () => {
  const notif = { text: "WhatsApp · 1 msg", dot: "#25D366" };
  for (const style of ["time", "datetime", "claude", "music", "coucoudoro", "mochi", "empty"]) {
    const shown = closedContent(style, input({ notification: notif }));
    assert.deepEqual(shown, {
      text: "WhatsApp · 1 msg",
      dot: "#25D366",
      note: false,
      isNotification: true,
    });
  }
});

test("welcome message with Mochi on left takes top priority in the small notch", () => {
  const welcome = { text: "Hey Alex, you're back! ✨", bot: true };
  for (const style of ["time", "datetime", "claude", "music", "coucoudoro", "mochi", "empty"]) {
    const shown = closedContent(style, input({ welcome }));
    assert.deepEqual(shown, {
      text: "Hey Alex, you're back! ✨",
      dot: null,
      note: false,
      bot: true,
      isWelcome: true,
    });
  }
});

test("the island is as wide as its line, within bounds", () => {
  assert.equal(closedWidth(0), CLOSED_MIN_W);
  assert.equal(closedWidth(Number.NaN), CLOSED_MIN_W);
  assert.equal(closedWidth(100), 100 + CLOSED_PAD * 2);
  assert.equal(closedWidth(100, 12), 112 + CLOSED_PAD * 2);
  assert.equal(closedWidth(5000), CLOSED_MAX_W);
});

test("balanced dynamic island resting constants and formatting", () => {
  assert.equal(CLOSED_BALANCED_W, 160);
  assert.equal(closedTime(NOW, "en-GB"), "20:28");
});

test("content-aware banner bounds stay inside panel shadows and narrow screens", () => {
  const islandBounds = computeClosedBounds({
    isIsland: true,
    scale: 1.05,
    panelW: 720,
    panelH: 320,
    screenW: 1920,
    shadowPadX: 24,
    topOffset: 10,
    shadowPadBottom: 20,
    hasText: true,
    allowBannerExpansion: true,
  });
  assert.equal(islandBounds.singleLineH, Math.round(CLOSED_ISLAND_H * 1.05));
  assert.equal(islandBounds.maxW, Math.round(CLOSED_BANNER_MAX_W * 1.05));
  assert.ok(islandBounds.maxW <= 720 - 48, "banner fits inside native panel shadow bounds");
  assert.equal(islandBounds.maxH, CLOSED_BANNER_MAX_H);

  const narrowScreenBounds = computeClosedBounds({
    isIsland: true,
    scale: 1.0,
    panelW: 720,
    panelH: 320,
    screenW: 480,
    shadowPadX: 24,
    topOffset: 10,
    shadowPadBottom: 20,
    hasText: true,
    allowBannerExpansion: true,
  });
  assert.equal(narrowScreenBounds.maxW, 480 - 24 - 48);
});

test("welcome banner dynamically sizes for short, medium, long, wrapped multiline, and returns to resting", () => {
  const bounds = computeClosedBounds({
    isIsland: true,
    scale: 1.05,
    panelW: 720,
    panelH: 320,
    screenW: 1920,
    shadowPadX: 24,
    topOffset: 10,
    shadowPadBottom: 20,
    hasText: true,
    allowBannerExpansion: true,
  });

  // Short welcome keeps compact pill size (>= minW, single-line height)
  const shortSize = computeClosedBoxSize({
    hasText: true,
    restingW: CLOSED_BALANCED_W,
    measuredSingleW: 110,
    scale: 1.05,
    bounds,
  });
  assert.equal(shortSize.w, bounds.minW);
  assert.equal(shortSize.h, bounds.singleLineH);
  assert.equal(shortSize.multiline, false);

  // Medium welcome expands proportionally on one line
  const mediumSize = computeClosedBoxSize({
    hasText: true,
    restingW: CLOSED_BALANCED_W,
    measuredSingleW: 318,
    scale: 1.05,
    bounds,
  });
  assert.equal(mediumSize.w, 318);
  assert.equal(mediumSize.h, bounds.singleLineH);
  assert.equal(mediumSize.multiline, false);

  // Long single-line welcome (e.g. >420px previously clipped) expands cleanly past old 420 cap without wrapping
  const longSingleSize = computeClosedBoxSize({
    hasText: true,
    restingW: CLOSED_BALANCED_W,
    measuredSingleW: 506,
    scale: 1.05,
    bounds,
  });
  assert.ok(longSingleSize.w > CLOSED_MAX_W && longSingleSize.w === 506);
  assert.equal(longSingleSize.h, bounds.singleLineH);
  assert.equal(longSingleSize.multiline, false);

  // Extra-long welcome exceeds maxW -> wraps and expands height cleanly
  const wrappedSize = computeClosedBoxSize({
    hasText: true,
    restingW: CLOSED_BALANCED_W,
    measuredSingleW: 820,
    measuredWrappedH: 72,
    scale: 1.05,
    bounds,
  });
  assert.equal(wrappedSize.w, bounds.maxW);
  assert.equal(wrappedSize.h, 72);
  assert.equal(wrappedSize.multiline, true);

  // When notchScale < 1, single-line banner never shrinks smaller than unscaled text width
  const smallScaleBounds = computeClosedBounds({
    isIsland: false,
    scale: 0.85,
    panelW: 720,
    panelH: 320,
    screenW: 1920,
    shadowPadX: 0,
    topOffset: 0,
    shadowPadBottom: 0,
    hasText: true,
    allowBannerExpansion: true,
  });
  const unclippedSmallScale = computeClosedBoxSize({
    hasText: true,
    restingW: CLOSED_BALANCED_W,
    measuredSingleW: 290,
    scale: 0.85,
    bounds: smallScaleBounds,
  });
  assert.equal(unclippedSmallScale.w, 290);
  assert.equal(unclippedSmallScale.h, Math.max(26, Math.round(CLOSED_NOTCH_H * 0.85)));

  // Dismissal with empty text smoothly returns to resting dimensions
  const restingMochi = computeClosedBoxSize({
    hasText: false,
    restingW: 220,
    measuredSingleW: 0,
    scale: 1.05,
    bounds,
  });
  assert.equal(restingMochi.w, Math.round(220 * 1.05));
  assert.equal(restingMochi.h, bounds.singleLineH);
  assert.equal(restingMochi.multiline, false);
});
