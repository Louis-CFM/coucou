// Settings → General → Position: the screen edge the island lives on, in its
// middle (Rust places the window there, island::Edge). The island sits against
// that edge of its window, opens away from it, and rounds only the corners that
// face the screen. On the left and right edges it stands in the middle of their
// height (standsUp). Same names and shapes as upstream #1183.

import { HOST_OS, type HostOs } from "./pills";

export type IslandEdge = "top" | "bottom" | "left" | "right";

const EDGES: readonly IslandEdge[] = ["top", "bottom", "left", "right"];

/** The left and right edges. */
export function isSideEdge(edge: IslandEdge): boolean {
  return edge === "left" || edge === "right";
}

/**
 * On the left or right edge the closed and compact island stand up, along the
 * edge: their width and height swap, Mochi goes to the top and their text runs
 * down. The open island stays a card, as on the other edges.
 */
export function standsUp(edge: IslandEdge, mode: "hidden" | "compact" | "expanded"): boolean {
  return isSideEdge(edge) && mode !== "expanded";
}

/**
 * On the left or right edge the open overview is a column: the same header,
 * the same left card (322 × 108, as at the top), and the pills' card under it
 * instead of beside it. The other views stay a card (sideCardWidth).
 */
export function sideColumn(edge: IslandEdge, mode: "hidden" | "compact" | "expanded", view: string): boolean {
  return isSideEdge(edge) && mode === "expanded" && view === "overview";
}

/** The column's width: the left card (322) and the island's padding (10 on each side). */
export const SIDE_COLUMN_W = 342;

/**
 * The column's height for a view `content` px tall: the island's padding
 * (8 above, 10 below) and the 34 px header around it, never past the window.
 */
export function sideColumnHeight(content: number, viewH: number): number {
  return Math.min(viewH, Math.max(0, Math.round(content)) + 8 + 34 + 10);
}

/** The card's width of the header's tabs (chat, drop a file, new Claude Code session) on the left or right edge. */
export const SIDE_CARD_W = 480;

/**
 * On the left or right edge, the views narrower than at the top: the tabs'
 * views, where everything still fits in SIDE_CARD_W, and the launch greeting,
 * as wide as the overview's column.
 */
const SIDE_WIDTHS: Readonly<Record<string, number>> = {
  prompt: SIDE_CARD_W,
  upload: SIDE_CARD_W,
  launch: SIDE_CARD_W,
  greeting: SIDE_COLUMN_W,
};

/**
 * The open island's width `w` on this edge: on the left or right edge some
 * views are narrower (SIDE_WIDTHS), so the card does not reach far into the
 * screen. The other views keep their width.
 */
export function sideCardWidth(
  edge: IslandEdge,
  mode: "hidden" | "compact" | "expanded",
  view: string,
  w: number,
): number {
  const narrow = SIDE_WIDTHS[view];
  return isSideEdge(edge) && mode === "expanded" && narrow != null ? Math.min(w, narrow) : w;
}

/**
 * The empty chat on the left or right edge: no taller than the other cards
 * (160), Mochi beside the model's row and the input instead of over an empty
 * space. It takes the chat's usual height once there is a message, a file's
 * chip or the model picker to show.
 */
export const SIDE_CHAT_BARE_H = 160;

export function sideChatHeight(
  edge: IslandEdge,
  mode: "hidden" | "compact" | "expanded",
  view: string,
  h: number,
  bare: boolean,
): number {
  return isSideEdge(edge) && mode === "expanded" && view === "prompt" && bare ? Math.min(h, SIDE_CHAT_BARE_H) : h;
}

/**
 * Anything unknown is the top, where the island always was. Linux keeps the
 * top: its layer surface is anchored there (platform/linux.rs).
 */
export function islandEdge(value: unknown, os: HostOs = HOST_OS): IslandEdge {
  if (os !== "windows") return "top";
  return EDGES.find((e) => e === value) ?? "top";
}

export interface PlacedIsland {
  x: number;
  y: number;
  /** CSS border-radius: top-left, top-right, bottom-right, bottom-left. */
  radius: string;
}

/** The island of `w` × `h` with corners of `r`, in a window of `viewW` × `viewH`. */
export function placeIsland(
  edge: IslandEdge,
  viewW: number,
  viewH: number,
  w: number,
  h: number,
  r: number,
): PlacedIsland {
  const x = (viewW - w) / 2;
  const y = (viewH - h) / 2;
  switch (edge) {
    case "bottom":
      return { x, y: Math.max(0, viewH - h), radius: `${r}px ${r}px 0 0` };
    case "left":
      return { x: 0, y, radius: `0 ${r}px ${r}px 0` };
    case "right":
      return { x: Math.max(0, viewW - w), y, radius: `${r}px 0 0 ${r}px` };
    default:
      return { x, y: 0, radius: `0 0 ${r}px ${r}px` };
  }
}
