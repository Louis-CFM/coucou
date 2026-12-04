// Authoritative Smart Mode / Dynamic Island presentation geometry, viewport
// envelope synchronization, hover hit-envelope, and invariant diagnostics.

import { clamp } from "./anim";
import { PANEL_H, PANEL_W, type IslandMode } from "./layout";

export const ULTRA_COMPACT_NOTCH_W = 52;
export const ULTRA_COMPACT_NOTCH_H = 9;
export const ULTRA_COMPACT_NOTCH_R = 6;

export const MIN_ACTIVE_ISLAND_W = 68;
export const MIN_ACTIVE_ISLAND_H = 24;

export const HOVER_SIDE_MARGIN = 4;
export const HOVER_BOTTOM_MARGIN = 4;
export const HOVER_FEEDBACK_WINDOW_MS = 650;
export const HOVER_FEEDBACK_THRESHOLD = 5;

export type WindowEnvelopeState = "collapsed" | "expanding" | "expanded";

export type NotchDiagnosticCode =
  | "NOTCH_HOVER_GEOMETRY_INVALID"
  | "NOTCH_UNEXPECTED_RECTANGLE"
  | "NOTCH_SCALE_COLLAPSE"
  | "NOTCH_HOVER_FEEDBACK_LOOP"
  | "NOTCH_STALE_TRANSITION";

export interface PresentationGeometry {
  w: number;
  h: number;
  topOffset: number;
  topR: number;
  botR: number;
  tucked: boolean;
  idleHidden: boolean;
}

export interface GeometryInvariantResult {
  geometry: PresentationGeometry;
  diagnostics: NotchDiagnosticCode[];
}

export function computeBorderRadii(input: {
  isIsland: boolean;
  isTucked: boolean;
  mode: IslandMode;
  hh: number;
  topOffset?: number;
  topRadiusVal: number;
  radiusVal: number;
  activityActive?: boolean;
  activityRadius?: number;
}): { topR: number; botR: number } {
  const safeH = Number.isFinite(input.hh) ? Math.max(0, input.hh) : 0;
  const maxR = input.mode === "expanded" ? 28 : Math.max(4, Math.round(safeH / 2));
  const rawTop = Number.isFinite(input.topRadiusVal) ? input.topRadiusVal : 0;
  if (input.isTucked) {
    const botR = clamp(
      Number.isFinite(input.radiusVal) ? input.radiusVal : ULTRA_COMPACT_NOTCH_R,
      Math.min(ULTRA_COMPACT_NOTCH_R, Math.max(4, Math.floor(safeH))),
      Math.max(ULTRA_COMPACT_NOTCH_R, Math.round(safeH / 2)),
    );
    // Keep top corners softly rounded while gliding up toward topOffset = 0, then dock flush (0px).
    const topR = (input.topOffset ?? 0) > 1 ? clamp(rawTop, 0, Math.round(safeH / 2)) : 0;
    return { topR, botR };
  }
  if (input.activityActive && input.activityRadius && input.activityRadius > 0) {
    const r = Math.max(0, Math.min(input.activityRadius, Math.round(safeH / 2)));
    return {
      topR: input.isIsland ? Math.max(0, Math.min(r, rawTop)) : 0,
      botR: r,
    };
  }
  const rawBot = Number.isFinite(input.radiusVal) ? input.radiusVal : maxR;
  const topR = input.isIsland ? clamp(rawTop, 0, maxR) : 0;
  const minVisibleBotR = input.mode !== "hidden" ? Math.min(maxR, Math.max(6, Math.round(safeH * 0.35))) : 0;
  const botR = input.isIsland
    ? clamp(Math.max(rawBot, minVisibleBotR), 0, maxR)
    : clamp(rawBot, minVisibleBotR, Math.max(maxR, 14));
  return { topR, botR };
}

/**
 * Validates and clamps presentation geometry on every frame, reporting any
 * detected structural invariant violation via deterministic reason codes.
 */
export function validatePresentationGeometry(input: {
  mode: IslandMode;
  isIsland: boolean;
  isTucked: boolean;
  hasClosedShell: boolean;
  activityActive: boolean;
  idleHidden: boolean;
  w: number;
  h: number;
  topOffset: number;
  topR: number;
  botR: number;
  viewportW: number;
  viewportH: number;
  windowEnvelope: WindowEnvelopeState;
}): GeometryInvariantResult {
  const diagnostics: NotchDiagnosticCode[] = [];
  let { w, h, topOffset, topR, botR } = input;
  const { isTucked, isIsland, mode, idleHidden, viewportW, viewportH } = input;

  if (
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    !Number.isFinite(topOffset) ||
    !Number.isFinite(topR) ||
    !Number.isFinite(botR)
  ) {
    diagnostics.push("NOTCH_HOVER_GEOMETRY_INVALID");
    w = isTucked ? ULTRA_COMPACT_NOTCH_W : MIN_ACTIVE_ISLAND_W;
    h = isTucked ? ULTRA_COMPACT_NOTCH_H : MIN_ACTIVE_ISLAND_H;
    topOffset = isTucked || !isIsland ? 0 : 10;
    const repaired = computeBorderRadii({
      isIsland,
      isTucked,
      mode,
      hh: h,
      topRadiusVal: isIsland && !isTucked ? 999 : 0,
      radiusVal: isTucked ? ULTRA_COMPACT_NOTCH_R : 999,
    });
    topR = repaired.topR;
    botR = repaired.botR;
  }

  if (!idleHidden) {
    // 1. Scale collapse protection: visible states must maintain their ultra-compact structural floor.
    const minW = ULTRA_COMPACT_NOTCH_W;
    const minH = ULTRA_COMPACT_NOTCH_H;
    if (w < minW - 0.5 || h < minH - 0.5) {
      diagnostics.push("NOTCH_SCALE_COLLAPSE");
      w = Math.max(w, minW);
      h = Math.max(h, minH);
    }

    // 2. Viewport clipping prevention: NEVER allow active/hover geometry to overflow a
    //    smaller collapsed native viewport and slice off rounded corners or content.
    const safeVw = viewportW > 0 ? viewportW : PANEL_W;
    const safeVh = viewportH > 0 ? viewportH : PANEL_H;
    if (w > safeVw + 0.5 || topOffset + h > safeVh + 0.5) {
      diagnostics.push("NOTCH_UNEXPECTED_RECTANGLE");
      if (input.windowEnvelope === "expanding" || safeVw < PANEL_W - 8 || safeVh < PANEL_H - 8) {
        // Hold safely at the ultra-compact rounded indicator inside the small viewport until WM_SIZE completes.
        w = Math.min(safeVw, ULTRA_COMPACT_NOTCH_W);
        h = Math.min(safeVh, ULTRA_COMPACT_NOTCH_H);
        topOffset = 0;
        topR = 0;
        botR = Math.min(ULTRA_COMPACT_NOTCH_R, Math.max(4, Math.floor(h)));
      } else {
        w = Math.min(w, safeVw);
        topOffset = clamp(topOffset, 0, Math.max(0, safeVh - h));
      }
    }

    // 3. Rounded silhouette invariant: active/hover island or tucked indicator must never go sharp-cornered.
    if (botR < 3 || (isIsland && !isTucked && mode !== "hidden" && h >= 20 && topR < 4)) {
      if (isIsland && !isTucked && topR < 4 && h >= 20) {
        topR = Math.min(Math.round(h / 2), 999);
      }
      if (botR < 3) {
        diagnostics.push("NOTCH_UNEXPECTED_RECTANGLE");
        botR = isTucked ? ULTRA_COMPACT_NOTCH_R : Math.max(6, Math.round(h / 2));
      }
    }
  }

  return {
    geometry: {
      w,
      h,
      topOffset,
      topR,
      botR,
      tucked: isTucked,
      idleHidden,
    },
    diagnostics: [...new Set(diagnostics)],
  };
}

export function isPanelViewportExpanded(viewportW: number, viewportH: number): boolean {
  const vw = viewportW > 0 ? viewportW : PANEL_W;
  const vh = viewportH > 0 ? viewportH : PANEL_H;
  // Every collapsed native size (52x9 tucked, 240x6 strip, <=65px resting pill) sits below this envelope.
  return vw >= 340 && vh >= 120;
}

/**
 * Checks whether native WebView2 / browser viewport has expanded enough to render
 * the target island width/height without horizontal or vertical clipping.
 */
export function isViewportReadyForTarget(input: {
  viewportW: number;
  viewportH: number;
  targetW: number;
  targetH: number;
  targetTopOffset: number;
  isTauri: boolean;
}): boolean {
  const vw = input.viewportW > 0 ? input.viewportW : PANEL_W;
  const vh = input.viewportH > 0 ? input.viewportH : PANEL_H;
  if (vw < input.targetW - 0.5 || vh < input.targetTopOffset + input.targetH - 0.5) {
    return false;
  }
  if (input.isTauri && !isPanelViewportExpanded(vw, vh)) {
    return false;
  }
  return true;
}

/**
 * Computes Rust `set_island_rect` payload in authoritative window coordinates.
 * When `collapsed === false`, native HWND is already PANEL_W x PANEL_H even if
 * WebView2 `window.innerWidth` lags by 1-2 frames — never compute negative `x`
 * from a stale `52px` viewport!
 */
export function computePanelSpaceRect(input: {
  collapsed: boolean;
  idleHidden: boolean;
  isTauri?: boolean;
  viewportW: number;
  w: number;
  topOffset: number;
  h: number;
}): { x: number; y: number; w: number; h: number } {
  if (input.idleHidden) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }
  const vw = input.viewportW > 0 ? input.viewportW : PANEL_W;
  const usePanelRef = input.isTauri !== false && !input.collapsed && vw < PANEL_W - 8;
  const refW = usePanelRef ? PANEL_W : vw;
  const x = Math.max(0, (refW - input.w) / 2);
  return { x, y: input.topOffset, w: input.w, h: input.h };
}

/**
 * Precision hover envelope check:
 * - Tight 4px side and bottom margins avoid stealing clicks from browser tabs & bookmarks below.
 * - Includes the narrow 0..topOffset bridge directly above the floating Dynamic Island so a
 *   pointer resting on the top screen edge (where the compact indicator sat) never flickers out
 *   when the pill drops to `top = 10px`.
 */
export function isPointInHoverEnvelope(
  x: number,
  y: number,
  rect: { x: number; y: number; w: number; h: number },
  options?: { bridgeTopEdge?: boolean },
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || rect.w <= 0 || rect.h <= 0) {
    return false;
  }
  const inX = x >= rect.x - HOVER_SIDE_MARGIN && x <= rect.x + rect.w + HOVER_SIDE_MARGIN;
  if (!inX) return false;
  const topBound = options?.bridgeTopEdge !== false && rect.y <= 16 ? 0 : rect.y - HOVER_SIDE_MARGIN;
  return y >= topBound && y <= rect.y + rect.h + HOVER_BOTTOM_MARGIN;
}

/**
 * Tracks monotonic transition epochs and detects rapid hover oscillation feedback loops.
 */
export class PresentationTransitionTracker {
  epoch = 0;
  private hoverToggleTimestamps: number[] = [];

  bumpEpoch(): number {
    this.epoch += 1;
    return this.epoch;
  }

  isCurrent(capturedEpoch: number): boolean {
    return capturedEpoch === this.epoch;
  }

  recordHoverTransition(nowMs: number): boolean {
    this.hoverToggleTimestamps.push(nowMs);
    const cutoff = nowMs - HOVER_FEEDBACK_WINDOW_MS;
    while (this.hoverToggleTimestamps.length > 0 && this.hoverToggleTimestamps[0] < cutoff) {
      this.hoverToggleTimestamps.shift();
    }
    return this.hoverToggleTimestamps.length >= HOVER_FEEDBACK_THRESHOLD;
  }

  resetHoverHistory() {
    this.hoverToggleTimestamps.length = 0;
  }
}
