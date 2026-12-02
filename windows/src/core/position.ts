// Settings → General → Position: the screen edge the island lives on, in its
// middle (Rust places the window there, island::Edge). The island sits against
// that edge of its window, opens away from it, and rounds only the corners that
// face the screen. Same names as upstream #1183, which adds the left and right
// edges.

import { HOST_OS, type HostOs } from "./pills";

export type IslandEdge = "top" | "bottom";

/**
 * Anything unknown is the top, where the island always was. Linux keeps the
 * top: its layer surface is anchored there (platform/linux.rs).
 */
export function islandEdge(value: unknown, os: HostOs = HOST_OS): IslandEdge {
  return value === "bottom" && os === "windows" ? "bottom" : "top";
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
  return edge === "bottom"
    ? { x, y: Math.max(0, viewH - h), radius: `${r}px ${r}px 0 0` }
    : { x, y: 0, radius: `0 0 ${r}px ${r}px` };
}
