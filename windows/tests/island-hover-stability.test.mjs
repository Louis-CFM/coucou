// Smart Mode Dynamic Island Hover Stability, Ultra-Compact Notch,
// Viewport Envelope & Stress Regression Tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { Tracked } from "../src/core/anim.ts";
import {
  MINIMAL_TUCK_H,
  MINIMAL_TUCK_R,
  MINIMAL_TUCK_W,
  resolveSmartTuckedState,
} from "../src/core/closed.ts";
import {
  PresentationTransitionTracker,
  ULTRA_COMPACT_NOTCH_H,
  ULTRA_COMPACT_NOTCH_R,
  ULTRA_COMPACT_NOTCH_W,
  computeBorderRadii,
  computePanelSpaceRect,
  isPointInHoverEnvelope,
  isViewportReadyForTarget,
  validatePresentationGeometry,
} from "../src/core/island-presentation.ts";
import { PANEL_H, PANEL_W } from "../src/core/layout.ts";

test("ultra-compact collapsed Smart Mode indicator clears browser tabs and titlebar text", () => {
  assert.equal(MINIMAL_TUCK_W, ULTRA_COMPACT_NOTCH_W);
  assert.equal(MINIMAL_TUCK_H, ULTRA_COMPACT_NOTCH_H);
  assert.equal(MINIMAL_TUCK_R, ULTRA_COMPACT_NOTCH_R);
  assert.ok(MINIMAL_TUCK_W >= 40 && MINIMAL_TUCK_W <= 64, "width in 40-64px target band");
  assert.ok(MINIMAL_TUCK_H >= 7 && MINIMAL_TUCK_H <= 10, "height in 7-10px non-intrusive target band");
  assert.ok(
    MINIMAL_TUCK_W * MINIMAL_TUCK_H < 68 * 20 * 0.45,
    "footprint reduced by >55% vs previous 68x20 tab",
  );
});

test("viewport envelope guard prevents flat black rectangle clipping when WM_SIZE lags", () => {
  // Exact failure from bug report: hovered while WebView2 viewport is still collapsed 52x9
  const ready = isViewportReadyForTarget({
    viewportW: ULTRA_COMPACT_NOTCH_W,
    viewportH: ULTRA_COMPACT_NOTCH_H,
    targetW: 302,
    targetH: 37,
    targetTopOffset: 10,
    isTauri: true,
  });
  assert.equal(ready, false, "must hold expansion until WebView2 resizes to full panel");

  const res = validatePresentationGeometry({
    mode: "compact",
    isIsland: true,
    isTucked: false,
    hasClosedShell: true,
    activityActive: false,
    idleHidden: false,
    w: 229,
    h: 32,
    topOffset: 8,
    topR: 16,
    botR: 16,
    viewportW: ULTRA_COMPACT_NOTCH_W,
    viewportH: ULTRA_COMPACT_NOTCH_H,
    windowEnvelope: "expanding",
  });

  assert.ok(res.diagnostics.includes("NOTCH_UNEXPECTED_RECTANGLE"));
  assert.ok(res.geometry.w <= ULTRA_COMPACT_NOTCH_W, "must never clip left/right corners at 52px edge");
  assert.ok(res.geometry.topOffset + res.geometry.h <= ULTRA_COMPACT_NOTCH_H, "must never clip bottom");
  assert.equal(res.geometry.topOffset, 0);
  assert.ok(res.geometry.botR >= 5, "bottom border radius stays rounded");
});

test("computePanelSpaceRect eliminates negative X coordinate poisoning during async wake", () => {
  // While uncollapsing (collapsed=false), even if viewportW is still 52px,
  // panel coordinates for Rust PollGate must stay centered in 720px panel space.
  const rect = computePanelSpaceRect({
    collapsed: false,
    idleHidden: false,
    isTauri: true,
    viewportW: ULTRA_COMPACT_NOTCH_W,
    w: ULTRA_COMPACT_NOTCH_W,
    topOffset: 0,
    h: ULTRA_COMPACT_NOTCH_H,
  });
  assert.equal(rect.x, (PANEL_W - ULTRA_COMPACT_NOTCH_W) / 2);
  assert.ok(rect.x >= 0, "panel rect x must never be negative");

  // Once collapsed=true, rect stays centered inside the collapsed viewport
  const collapsedRect = computePanelSpaceRect({
    collapsed: true,
    idleHidden: false,
    isTauri: true,
    viewportW: ULTRA_COMPACT_NOTCH_W,
    w: ULTRA_COMPACT_NOTCH_W,
    topOffset: 0,
    h: ULTRA_COMPACT_NOTCH_H,
  });
  assert.equal(collapsedRect.x, 0);

  // Plain browser (non-Tauri) respects arbitrary desktop browser viewport width
  const browserRect = computePanelSpaceRect({
    collapsed: false,
    idleHidden: false,
    isTauri: false,
    viewportW: 1280,
    w: 302,
    topOffset: 10,
    h: 37,
  });
  assert.equal(browserRect.x, (1280 - 302) / 2);
});

test("precision hover envelope preserves top-edge bridge without stealing browser tabs below", () => {
  const pillRect = { x: 209, y: 10, w: 302, h: 37 };

  // Pointer resting inside top 0..9px gutter above the floating pill stays hovered (no open/close flicker)
  assert.equal(isPointInHoverEnvelope(360, 4, pillRect), true);
  assert.equal(isPointInHoverEnvelope(360, 0, pillRect), true);
  assert.equal(isPointInHoverEnvelope(360, 28, pillRect), true);

  // Pointer moving onto browser tabs / bookmark strip >4px below or beside pill exits immediately
  assert.equal(isPointInHoverEnvelope(360, 52, pillRect), false);
  assert.equal(isPointInHoverEnvelope(190, 20, pillRect), false);
  assert.equal(isPointInHoverEnvelope(520, 20, pillRect), false);
});

test("260 rapid Smart Mode hover/unhover/expand/collapse frame checks maintain valid rounded geometry", () => {
  const wTrack = new Tracked(ULTRA_COMPACT_NOTCH_W);
  const hTrack = new Tracked(ULTRA_COMPACT_NOTCH_H);
  const rTrack = new Tracked(ULTRA_COMPACT_NOTCH_R);
  const topTrack = new Tracked(0);
  const topRTrack = new Tracked(0);

  let mode = "hidden";
  let hovered = false;
  let now = 0;

  for (let i = 0; i < 260; i++) {
    // Rapidly alternate hover enter, open, interrupt mid-flight, exit, foreground flip
    if (i % 7 === 0) {
      hovered = true;
      mode = "compact";
    } else if (i % 11 === 0) {
      hovered = true;
      mode = "expanded";
    } else if (i % 5 === 0) {
      hovered = false;
      mode = i % 10 === 0 ? "compact" : "hidden";
    }

    const isTucked = resolveSmartTuckedState({
      visibility: "smart",
      smartNotchEnabled: true,
      foregroundMaximized: true,
      mouseInside: hovered,
      pinned: false,
      mode,
      hasWelcome: false,
      hasNotification: false,
    });

    const targetW = isTucked ? ULTRA_COMPACT_NOTCH_W : mode === "expanded" ? 640 : 302;
    const targetH = isTucked ? ULTRA_COMPACT_NOTCH_H : mode === "expanded" ? 160 : 37;
    const targetTop = isTucked ? 0 : 10;
    const targetTopR = isTucked ? 0 : mode === "expanded" ? 28 : 999;
    const targetR = isTucked ? ULTRA_COMPACT_NOTCH_R : mode === "expanded" ? 28 : 999;

    if (targetW < wTrack.value) {
      wTrack.curveTowards(targetW, 340, now);
      hTrack.curveTowards(targetH, 340, now);
      rTrack.curveTowards(targetR, 340, now);
      topTrack.curveTowards(targetTop, 340, now);
      topRTrack.curveTowards(targetTopR, 340, now);
    } else {
      wTrack.springTo(targetW);
      hTrack.springTo(targetH);
      rTrack.springTo(targetR);
      topTrack.springTo(targetTop);
      topRTrack.springTo(targetTopR);
    }

    // Step multiple intermediate animation frames per transition
    for (let f = 0; f < 4; f++) {
      now += 16;
      wTrack.step(0.016, now);
      hTrack.step(0.016, now);
      rTrack.step(0.016, now);
      topTrack.step(0.016, now);
      topRTrack.step(0.016, now);

      const radii = computeBorderRadii({
        isIsland: true,
        isTucked,
        mode,
        hh: hTrack.value,
        topOffset: topTrack.value,
        topRadiusVal: topRTrack.value,
        radiusVal: rTrack.value,
      });

      const res = validatePresentationGeometry({
        mode,
        isIsland: true,
        isTucked,
        hasClosedShell: true,
        activityActive: false,
        idleHidden: false,
        w: wTrack.value,
        h: hTrack.value,
        topOffset: topTrack.value,
        topR: radii.topR,
        botR: radii.botR,
        viewportW: PANEL_W,
        viewportH: PANEL_H,
        windowEnvelope: "expanded",
      });

      assert.equal(res.diagnostics.length, 0, `frame ${i}.${f} triggered invariant: ${res.diagnostics}`);
      assert.ok(res.geometry.w >= ULTRA_COMPACT_NOTCH_W, "width never below compact indicator");
      assert.ok(res.geometry.h >= ULTRA_COMPACT_NOTCH_H, "height never collapses to horizontal sliver");
      assert.ok(res.geometry.botR >= 5, "bottom silhouette always rounded");
      if (!isTucked && mode !== "hidden" && res.geometry.h >= 20) {
        assert.ok(res.geometry.topR >= 4, "Dynamic Island keeps rounded top silhouette");
      }
    }
  }
});

test("PresentationTransitionTracker rejects stale epochs and flags rapid hover oscillation loops", () => {
  const tracker = new PresentationTransitionTracker();
  const epoch1 = tracker.bumpEpoch();
  assert.equal(tracker.isCurrent(epoch1), true);
  const epoch2 = tracker.bumpEpoch();
  assert.equal(tracker.isCurrent(epoch1), false);
  assert.equal(tracker.isCurrent(epoch2), true);

  assert.equal(tracker.recordHoverTransition(100), false);
  assert.equal(tracker.recordHoverTransition(180), false);
  assert.equal(tracker.recordHoverTransition(260), false);
  assert.equal(tracker.recordHoverTransition(340), false);
  assert.equal(tracker.recordHoverTransition(420), true, "detects rapid hover feedback loop");
});
