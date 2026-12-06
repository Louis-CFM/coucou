// Settings → General → Position: the screen edge the island lives on, in its
// middle (Rust pins the window there, island::Edge). The island sits against
// that edge of its window, opens away from it, and rounds only the corners
// that face the screen.

export type IslandEdge = "top" | "bottom" | "left" | "right";

const EDGES: readonly IslandEdge[] = ["top", "bottom", "left", "right"];

/** Anything unknown is the top, where the island always was. */
export function islandEdge(value: unknown): IslandEdge {
  return EDGES.includes(value as IslandEdge) ? (value as IslandEdge) : "top";
}

/**
 * On the left or right edge the folded and closed island stand up: their width
 * and height swap, Mochi goes to the top and their text runs down the island.
 * The open island stays a card.
 */
export function standsUp(edge: IslandEdge, mode: "hidden" | "compact" | "expanded"): boolean {
  return isSideEdge(edge) && mode !== "expanded";
}

/** The left or right edge, where the open island is a tall column instead of a wide card. */
export function isSideEdge(edge: IslandEdge): boolean {
  return edge === "left" || edge === "right";
}

/** Views that keep the full card width on a side edge: drop canvases, and approval/question
 *  cards whose button rows wrap awkwardly in the narrow column. */
const WIDE_SIDE_VIEWS: ReadonlySet<string> = new Set([
  "upload", "uploading", "choose", "approval", "question",
]);

export function isWideOnSide(view: string): boolean {
  return WIDE_SIDE_VIEWS.has(view);
}

/** The open column on a side edge: its width, and the most of its window's height it takes. */
export const SIDE_W = 380;
export const SIDE_MAX_H = 680;

/** Its height: the header and what the view holds, never less than the view's card height. */
export function sideHeight(cardH: number, content: number): number {
  return Math.min(SIDE_MAX_H, Math.max(cardH, SIDE_HEADER_H + content + SIDE_FOOT_H));
}

/** The header row above the views, and the room under them. */
const SIDE_HEADER_H = 42;
const SIDE_FOOT_H = 12;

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
  const midX = (viewW - w) / 2;
  const midY = (viewH - h) / 2;
  switch (edge) {
    case "bottom": return { x: midX, y: viewH - h, radius: `${r}px ${r}px 0 0` };
    case "left": return { x: 0, y: midY, radius: `0 ${r}px ${r}px 0` };
    case "right": return { x: viewW - w, y: midY, radius: `${r}px 0 0 ${r}px` };
    case "top": return { x: midX, y: 0, radius: `0 0 ${r}px ${r}px` };
  }
}
