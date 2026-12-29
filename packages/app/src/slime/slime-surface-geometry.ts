/**
 * The geometry of the surface of the floating Slime, the twins of the desktop constants
 * (`SLIME_FIGURE_SIZE`, `SLIME_SURFACE_PAD`, `SLIME_STATUS_WIDTH`, `SLIME_STATUS_HEIGHT` and
 * `SLIME_BUBBLE_FOLD_WIDTH` of `slime-window-position.ts` in packages/desktop): the desktop
 * reserves the window from them, the surface places the bands from them. Change them together.
 */

/** The square the figure is drawn in, at the bottom of the window. */
export const SLIME_SURFACE_FIGURE_SIZE = 128;
/** The padding the surface keeps around every band. */
export const SLIME_SURFACE_PAD = 8;
/** The gap kept between the bands: figure to status, status to bubble. */
export const SLIME_SURFACE_GAP = 6;
/** The line of status: 220 by 32, above the figure. */
export const SLIME_SURFACE_STATUS_WIDTH = 220;
export const SLIME_SURFACE_STATUS_HEIGHT = 32;
/** The width the phrase bubble is folded at on the surface. */
export const SLIME_SURFACE_SPEECH_MAX_WIDTH = 150;
/** The height reserved for the bubble, the twin of `SLIME_BUBBLE_RESERVED_HEIGHT`. */
export const SLIME_SURFACE_BUBBLE_RESERVED_HEIGHT = 56;
/** The height the bubble stack needs over the figure: bubble, line of status and the gaps. */
export const SLIME_SURFACE_STACK_HEIGHT =
  SLIME_SURFACE_BUBBLE_RESERVED_HEIGHT + SLIME_SURFACE_GAP + SLIME_SURFACE_STATUS_HEIGHT;
