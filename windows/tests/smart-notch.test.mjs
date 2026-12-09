// Smart Notch feature tests:
// Full on the desktop; tucked away over maximized apps.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MINIMAL_TUCK_H,
  MINIMAL_TUCK_R,
  MINIMAL_TUCK_W,
  computeSafeCollapsedWindowSize,
  guardVisibleIslandGeometry,
  resolveSmartTuckedState,
} from "../src/core/closed.ts";
import { DEFAULT_SETTINGS, State } from "../src/core/state.ts";

test("smartNotch is enabled by default in settings", () => {
  assert.equal(DEFAULT_SETTINGS.smartNotch, true);
  assert.equal(State.settings.smartNotch, true);
  assert.equal(State.foregroundMaximized, false);
});

test("resolveSmartTuckedState: Smart Mode shows full island on desktop and tucks over maximized apps", () => {
  // 1. Smart Mode over desktop / restored window: full island, NOT tucked
  assert.equal(
    resolveSmartTuckedState({
      visibility: "smart",
      smartNotchEnabled: true,
      foregroundMaximized: false,
      mouseInside: false,
      pinned: false,
      mode: "hidden",
      hasWelcome: false,
      hasNotification: false,
    }),
    false,
  );

  // 2. Smart Mode over maximized app: tucked chevron tab
  assert.equal(
    resolveSmartTuckedState({
      visibility: "smart",
      smartNotchEnabled: true,
      foregroundMaximized: true,
      mouseInside: false,
      pinned: false,
      mode: "hidden",
      hasWelcome: false,
      hasNotification: false,
    }),
    true,
  );

  // 3. Minimal Mode: tucked over both desktop and maximized unless hovered/active
  assert.equal(
    resolveSmartTuckedState({
      visibility: "minimal",
      smartNotchEnabled: false,
      foregroundMaximized: false,
      mouseInside: false,
      pinned: false,
      mode: "hidden",
      hasWelcome: false,
      hasNotification: false,
    }),
    true,
  );

  // 4. Hovered over tucked notch (mouseInside = true): unfolds immediately!
  assert.equal(
    resolveSmartTuckedState({
      visibility: "smart",
      smartNotchEnabled: true,
      foregroundMaximized: true,
      mouseInside: true,
      pinned: false,
      mode: "hidden",
      hasWelcome: false,
      hasNotification: false,
    }),
    false,
  );

  // 5. Always visible mode: stays full even over maximized apps
  assert.equal(
    resolveSmartTuckedState({
      visibility: "always",
      smartNotchEnabled: false,
      foregroundMaximized: true,
      mouseInside: false,
      pinned: false,
      mode: "hidden",
      hasWelcome: false,
      hasNotification: false,
    }),
    false,
  );

  // 6. Notification, welcome, expanded, or active call/transfer: unfolds over maximized apps
  for (const overrides of [
    { hasNotification: true },
    { hasWelcome: true },
    { mode: "expanded" },
    { activityActive: true },
    { uploadActive: true },
  ]) {
    assert.equal(
      resolveSmartTuckedState({
        visibility: "smart",
        smartNotchEnabled: true,
        foregroundMaximized: true,
        mouseInside: false,
        pinned: false,
        mode: "hidden",
        hasWelcome: false,
        hasNotification: false,
        ...overrides,
      }),
      false,
    );
  }
});

test("guardVisibleIslandGeometry: 140 transitions never collapse visible island into horizontal sliver", () => {
  assert.ok(
    MINIMAL_TUCK_H >= 8 && MINIMAL_TUCK_H <= 10 && MINIMAL_TUCK_W >= 44 && MINIMAL_TUCK_W <= 64 && MINIMAL_TUCK_R === 6,
    "Smart tucked indicator keeps ultra-compact 52x9 rounded dimensions (non-intrusive over browser tabs/titlebars)",
  );

  const win = computeSafeCollapsedWindowSize({
    contentW: MINIMAL_TUCK_W,
    contentH: MINIMAL_TUCK_H,
    shadowPadX: 0,
    topOffset: 0,
    shadowPadBottom: 0,
  });
  assert.equal(win.w, MINIMAL_TUCK_W);
  assert.equal(win.h, MINIMAL_TUCK_H);

  // Simulate 140 rapid transitions across Smart/Minimal/Always/Hidden, 0px mid-flight transients, NaN, and scale changes
  const modes = ["hidden", "compact", "expanded"];
  for (let i = 0; i < 140; i++) {
    const mode = modes[i % modes.length];
    const hasClosedShell = i % 5 !== 0;
    const isSmartTucked = mode !== "expanded" && i % 4 === 1;
    const activityActive = i % 7 === 0;
    const rawW = i % 9 === 0 ? 0 : (i % 11 === 0 ? Number.NaN : 16 + (i % 10) * 28);
    const rawH = i % 6 === 0 ? 0 : (i % 13 === 0 ? 2 : (i % 8) * 14);

    const out = guardVisibleIslandGeometry({
      mode,
      hasClosedShell,
      isSmartTucked,
      activityActive,
      w: rawW,
      h: rawH,
    });

    const visibleExpected = mode !== "hidden" || hasClosedShell || isSmartTucked || activityActive;
    if (visibleExpected) {
      assert.ok(out.h >= MINIMAL_TUCK_H, `step ${i} must never collapse below ${MINIMAL_TUCK_H}px, got ${out.h}`);
      assert.ok(out.w >= MINIMAL_TUCK_W, `step ${i} width >= ${MINIMAL_TUCK_W}px, got ${out.w}`);
      assert.equal(out.idleHidden, false);
    } else {
      assert.equal(out.idleHidden, rawH < 4 || Number.isNaN(rawH));
    }
  }
});
