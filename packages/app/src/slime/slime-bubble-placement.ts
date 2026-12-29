/**
 * Where the phrase bubble of the floating Slime stands. It lives above the head of the figure,
 * over the line of status; when the window cannot give the stack its room above the square of
 * the figure (a display too short for the bands the window reserves), it turns under the figure
 * instead: never over the figure, never out of the window. Pure, so a test reads it.
 */

export type SlimeBubblePlacement = "above" | "below";

export function slimeBubblePlacementOf(input: {
  /** The room between the top of the window and the top of the square of the figure, in points. */
  roomAboveFigure: number;
  /** The height the stack needs: the bubble, the line of status and the gaps between them. */
  stackHeight: number;
}): SlimeBubblePlacement {
  return input.roomAboveFigure >= input.stackHeight ? "above" : "below";
}
