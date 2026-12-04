// The closed island: what stays at the top of the screen once the island is
// folded all the way, where a Mac has its notch. A PC has no notch to hide
// behind, so instead of vanishing (which left nothing to find it by) the
// island keeps a small black shape there, with one thing in it: Mochi (what a
// Mac shows on a screen without a notch), the time, the date and the time, the
// Claude plan's usage, what plays, Coucoudoro focus timer, or nothing at all.
// "hidden" keeps the old behaviour: nothing shows, the top edge wakes it.
// No DOM here: the island draws what this returns.

import { dominantPct, planColor, type PlanUsage } from "./plan";
import { CoucoudoroController } from "./coucoudoro";

import {
  ULTRA_COMPACT_NOTCH_H,
  ULTRA_COMPACT_NOTCH_R,
  ULTRA_COMPACT_NOTCH_W,
} from "./island-presentation";

export type ClosedIsland = "mochi" | "time" | "datetime" | "claude" | "music" | "coucoudoro" | "empty" | "hidden";

export const CLOSED_ISLANDS: readonly ClosedIsland[] = ["mochi", "time", "datetime", "claude", "music", "coucoudoro", "empty", "hidden"];

/** A value this build doesn't know (written by a newer one) reads as the default. */
export function closedIsland(value: unknown): ClosedIsland {
  return CLOSED_ISLANDS.includes(value as ClosedIsland) ? (value as ClosedIsland) : "mochi";
}

/** Resting height for classic docked notch mode. */
export const CLOSED_NOTCH_H = 28;
/** Resting height for floating Dynamic Island pill mode (matching Apple hardware specifications). */
export const CLOSED_ISLAND_H = 35;
/** Compact Smart Mode pill/notch dimensions over maximized windows (never collapses to a sliver). */
export const SMART_COMPACT_NOTCH_W = 104;
export const SMART_COMPACT_NOTCH_H = 26;
export const SMART_COMPACT_ISLAND_W = 116;
export const SMART_COMPACT_ISLAND_H = 30;
/** Ultra-compact Smart/Minimal tucked notch indicator dimensions (non-intrusive over browser tabs/titlebars). */
export const MINIMAL_TUCK_W = ULTRA_COMPACT_NOTCH_W;
export const MINIMAL_TUCK_H = ULTRA_COMPACT_NOTCH_H;
export const MINIMAL_TUCK_R = ULTRA_COMPACT_NOTCH_R;
/** Default baseline resting height */
export const CLOSED_H = CLOSED_ISLAND_H;

/**
 * Resolves the authoritative collapsed Win32 window bounds so topOffset + height + bottom shadow
 * clearance can never clip an active notch or Dynamic Island horizontally or vertically.
 */
/**
 * Authoritative Smart Mode / Minimal tucking predicate:
 * - "minimal": tucked chevron pull-tab whenever idle & unhovered
 * - "smart": full resting island on desktop/restored windows; tucked chevron
 *            pull-tab when foreground is maximized/fullscreen & idle/unhovered
 * - "always" / "hidden": never smart-tucked
 */
export function resolveSmartTuckedState(input: {
  visibility?: string | null;
  smartNotchEnabled: boolean;
  foregroundMaximized: boolean;
  mouseInside: boolean;
  pinned: boolean;
  mode: "hidden" | "compact" | "expanded";
  activityActive?: boolean;
  uploadActive?: boolean;
  onboardingActive?: boolean;
  hasWelcome: boolean;
  hasNotification: boolean;
}): boolean {
  if (
    input.mouseInside ||
    input.pinned ||
    input.mode === "expanded" ||
    input.activityActive ||
    input.uploadActive ||
    input.onboardingActive ||
    input.hasWelcome ||
    input.hasNotification
  ) {
    return false;
  }
  const vis = input.visibility ?? (input.smartNotchEnabled ? "smart" : "always");
  if (vis === "minimal") return true;
  if (vis === "smart") return input.foregroundMaximized;
  return false;
}

/**
 * Prevents the visible Dynamic Island / Notch from ever collapsing vertically
 * into a thin horizontal line across mode/style/smart transitions.
 * Returns zero-height idleHidden=true ONLY in deliberate hidden resting state.
 */
export function guardVisibleIslandGeometry(input: {
  mode: "hidden" | "compact" | "expanded";
  hasClosedShell: boolean;
  isSmartTucked: boolean;
  activityActive: boolean;
  w: number;
  h: number;
}): { w: number; h: number; idleHidden: boolean } {
  const safeW = Number.isFinite(input.w) ? input.w : 0;
  const safeH = Number.isFinite(input.h) ? input.h : 0;
  const shouldStayVisible =
    input.mode !== "hidden" || input.hasClosedShell || input.isSmartTucked || input.activityActive;
  if (!shouldStayVisible) {
    return {
      w: safeW > 0 ? safeW : CLOSED_MIN_W,
      h: Math.max(0, safeH),
      idleHidden: safeH < 4,
    };
  }
  return {
    w: Math.max(MINIMAL_TUCK_W, safeW),
    h: Math.max(MINIMAL_TUCK_H, safeH),
    idleHidden: false,
  };
}

export function computeSafeCollapsedWindowSize(input: {
  contentW: number;
  contentH: number;
  shadowPadX: number;
  topOffset: number;
  shadowPadBottom: number;
}): { w: number; h: number } {
  const safeW = Math.max(1, Math.ceil(input.contentW + Math.max(0, input.shadowPadX) * 2));
  const safeH = Math.max(
    1,
    Math.ceil(Math.max(0, input.topOffset) + input.contentH + Math.max(0, input.shadowPadBottom)),
  );
  return { w: safeW, h: safeH };
}
export const CLOSED_MIN_W = 100;
/** Balanced Dynamic Island resting width (Mochi on left + clean clock on right). */
export const CLOSED_BALANCED_W = 160;
/** Mochi in it, as on that Mac: centred, a little smaller than the island is tall. */
export const CLOSED_BOT_D = 20;
/** Widest: a generous limit so full dates/times or song titles have ample space without running across the screen. */
export const CLOSED_MAX_W = 420;
/** Room on each side of the text, generous to clear the curved corners. */
export const CLOSED_PAD = 22;

export interface ClosedContent {
  text: string;
  /** A coloured dot before the text (the plan's gauge colour, focus phase, or app branding). */
  dot: string | null;
  /** An optional application icon (SVG string or markup) rendered inline before the text. */
  icon?: string | null;
  /** A note before the text (what plays). */
  note: boolean;
  /** True when displaying an active notification in the small notch. */
  isNotification?: boolean;
  /** True when Mochi is displayed on the left of the closed notch (Welcome Back banner). */
  bot?: boolean;
  /** True when displaying a personal welcome companion message. */
  isWelcome?: boolean;
}

export interface ClosedInputs {
  now: Date;
  /** The interface's language, for the date and the time. */
  locale?: string;
  planUsage: PlanUsage | null;
  /** The song playing, if one plays on a declared music pill. */
  music: { title: string; artist: string } | null;
  /** Active notification (WhatsApp, social apps, system toast) to display in the small notch. */
  notification?: { text: string; dot: string | null; icon?: string | null } | null;
  /** Active personal welcome-back message with Mochi on the left. */
  welcome?: { text: string; bot: boolean } | null;
}

export function closedTime(now: Date, locale?: string): string {
  return now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

function time(now: Date, locale?: string): string {
  return closedTime(now, locale);
}

/**
 * What the closed island shows, or null when it shows nothing (the empty
 * shape, or no island at all). The Claude usage, music and Coucoudoro fall back to
 * the time while there is nothing to show, so the island is never blank by
 * surprise.
 */
export function closedContent(style: ClosedIsland, input: ClosedInputs): ClosedContent | null {
  if (style === "hidden") return null;

  // Active welcome message with Mochi on left takes top priority when user returns
  if (input.welcome && input.welcome.text) {
    return {
      text: input.welcome.text,
      dot: null,
      note: false,
      bot: input.welcome.bot !== false,
      isWelcome: true,
    };
  }

  // Active notification takes top priority in the small notch (Dynamic Island morph)
  if (input.notification && input.notification.text) {
    const res: ClosedContent = {
      text: input.notification.text,
      dot: input.notification.dot,
      note: false,
      isNotification: true,
    };
    if (input.notification.icon !== undefined) {
      res.icon = input.notification.icon;
    }
    return res;
  }

  const plain = (text: string): ClosedContent => ({ text, dot: null, note: false });
  switch (style) {
    case "empty":
    case "mochi":
      return null;
    case "time":
      return plain(time(input.now, input.locale));
    case "datetime": {
      const date = input.now.toLocaleDateString(input.locale, { weekday: "short", day: "numeric", month: "short" });
      return plain(`${date}  ${time(input.now, input.locale)}`);
    }
    case "claude": {
      const pct = dominantPct(input.planUsage, input.now.getTime());
      if (pct == null) return plain(time(input.now, input.locale));
      return { text: `Claude ${Math.round(pct)}%`, dot: planColor(pct), note: false };
    }
    case "music": {
      const m = input.music;
      if (!m || !m.title) return plain(time(input.now, input.locale));
      return { text: m.artist ? `${m.title} · ${m.artist}` : m.title, dot: null, note: true };
    }
    case "coucoudoro": {
      const ctrl = CoucoudoroController.shared;
      const snap = ctrl.snapshot;
      if (snap.phase === "idle") return plain(time(input.now, input.locale));
      const dot = snap.paused ? "#F59E0B" : (snap.phase === "rest" ? "#10B981" : "#0EA5E9");
      return { text: ctrl.clock(), dot, note: false };
    }
  }
}

/** The closed island's width for a text `textWidth` px wide (0 for none), with generous clearance. */
export function closedWidth(textWidth: number, extras = 0): number {
  if (!(textWidth > 0)) return CLOSED_MIN_W;
  const w = Math.ceil(textWidth + extras + CLOSED_PAD * 2);
  return Math.max(CLOSED_MIN_W, Math.min(CLOSED_MAX_W, w));
}

/** Maximum single-line width for dynamic banners (welcome / notification) inside the panel. */
export const CLOSED_BANNER_MAX_W = 580;
/** Maximum height for wrapped multi-line banners in the closed/compact island. */
export const CLOSED_BANNER_MAX_H = 220;
/** Rounded capsule corner radius when a closed banner expands across multiple lines. */
export const CLOSED_MULTILINE_CORNER = 22;

export interface ClosedBoundsInput {
  isIsland: boolean;
  scale: number;
  panelW: number;
  panelH: number;
  screenW?: number;
  shadowPadX: number;
  topOffset: number;
  shadowPadBottom: number;
  hasText: boolean;
  allowBannerExpansion: boolean;
}

export interface ClosedBounds {
  minW: number;
  maxW: number;
  singleLineH: number;
  maxH: number;
}

export interface ClosedBoxInput {
  hasText: boolean;
  restingW: number;
  measuredSingleW: number;
  measuredSingleH?: number;
  measuredWrappedH?: number;
  forceMultiline?: boolean;
  scale: number;
  scaleSingleLine?: boolean;
  bounds: ClosedBounds;
}

export interface ClosedBoxSize {
  w: number;
  h: number;
  multiline: boolean;
}

/**
 * Computes permitted horizontal and vertical bounds in CSS pixels for the closed/banner island,
 * keeping shadow clearance inside the native window and visible monitor bounds.
 */
export function computeClosedBounds(input: ClosedBoundsInput): ClosedBounds {
  const safeScale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;
  const panelAvailableW = Math.max(120, Math.floor(input.panelW - input.shadowPadX * 2));
  const screenAvailableW =
    input.screenW && Number.isFinite(input.screenW) && input.screenW > 0
      ? Math.max(120, Math.floor(input.screenW - 24 - input.shadowPadX * 2))
      : panelAvailableW;
  const availableW = Math.min(panelAvailableW, screenAvailableW);

  const baseH = input.isIsland ? CLOSED_ISLAND_H : CLOSED_NOTCH_H;
  const minReadableH = input.hasText ? (input.isIsland ? 30 : 26) : 18;
  const singleLineH = Math.max(minReadableH, Math.round(baseH * safeScale));

  const designMaxW = input.allowBannerExpansion ? CLOSED_BANNER_MAX_W : CLOSED_MAX_W;
  const scaledCapW = Math.round(designMaxW * Math.max(1, safeScale));
  const maxW = Math.min(availableW, Math.max(140, scaledCapW));

  const minBaseW = input.allowBannerExpansion
    ? (input.isIsland ? 140 : 130)
    : input.hasText
      ? (input.isIsland ? 130 : 120)
      : (input.isIsland ? 88 : 80);
  const minW = Math.min(maxW, Math.round(minBaseW * safeScale));

  const panelAvailableH = Math.max(
    singleLineH,
    Math.floor(input.panelH - input.topOffset - input.shadowPadBottom),
  );
  const maxH = Math.max(singleLineH, Math.min(CLOSED_BANNER_MAX_H, panelAvailableH));

  return { minW, maxW, singleLineH, maxH };
}

/**
 * Resolves the authoritative final CSS width/height of the closed or banner notch
 * from measured intrinsic dimensions, scaling, and wrap boundaries.
 */
export function computeClosedBoxSize(input: ClosedBoxInput): ClosedBoxSize {
  const { bounds } = input;
  const safeScale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;

  if (!input.hasText) {
    const resting = Math.round(input.restingW * safeScale);
    return {
      w: Math.max(1, Math.min(bounds.maxW, resting)),
      h: bounds.singleLineH,
      multiline: false,
    };
  }

  const singleW = Number.isFinite(input.measuredSingleW) ? Math.ceil(input.measuredSingleW) : 0;
  const preferredSingleW = input.scaleSingleLine ? Math.max(singleW, Math.round(singleW * safeScale)) : singleW;

  if (!input.forceMultiline && preferredSingleW <= bounds.maxW) {
    const w = Math.max(bounds.minW, Math.min(bounds.maxW, preferredSingleW));
    const singleH =
      input.measuredSingleH && Number.isFinite(input.measuredSingleH)
        ? Math.ceil(input.measuredSingleH)
        : bounds.singleLineH;
    const h = Math.max(bounds.singleLineH, Math.min(bounds.maxH, singleH));
    return { w, h, multiline: false };
  }

  const wrappedH =
    input.measuredWrappedH && Number.isFinite(input.measuredWrappedH)
      ? Math.ceil(input.measuredWrappedH)
      : bounds.singleLineH;
  const h = Math.max(bounds.singleLineH, Math.min(bounds.maxH, wrappedH));
  return {
    w: bounds.maxW,
    h,
    multiline: h > bounds.singleLineH + 2 || Boolean(input.forceMultiline),
  };
}
