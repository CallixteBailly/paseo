import {
  AVATAR_CLOCK,
  AVATAR_REST_POSE,
  AVATAR_ZOOM_SECONDS,
  GESTURE_FACE,
  GESTURE_KEYS,
  GESTURE_SECONDS,
  GESTURES,
  clipSecondsOf,
  ease,
  gesturePose,
  markOf,
  packClipSheetKind,
  packOf,
  sheetCellRect,
  sheetFrameOf,
  sheetOf,
  stateFrameOf,
  stateOf,
  type AvatarId,
  type AvatarMark,
  type AvatarPose,
  type AvatarSheet,
  type GestureFace,
  type GestureId,
} from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";

/**
 * What a figure shows at one moment, pure so a test and a renderer read the same frame: the pose,
 * the face, the phase of the mouths, the breath, the blink, the sheet a pack plays with its frame
 * and its scale, and the mark with how long its mood has lasted. Everything is a function of the
 * moment, on a clock the caller injects.
 */

/** The square of points the figure lives in. */
export const CHIBI_SQUARE = 128;

/** Thirty frames a second at the most while something moves. */
export const CHIBI_FRAME_MS = 1000 / 30;

/** The phase of the mouths moves 4.2 a second. */
const PHASE_PER_SECOND = 4.2;

/** The clock a figure reads. The wall clock is the default; a test injects its own. */
export interface ChibiClock {
  now(): number;
}

export const wallClock: ChibiClock = { now: () => Date.now() };

/** What a figure shows for one moment. */
export interface ChibiFrame {
  /** Where the body stands: the pose of a gesture in flight, or rest. */
  readonly pose: AvatarPose;
  /** The face a gesture asks for, or the face of the mood. */
  readonly face: GestureFace;
  /** The phase of the mouths that move, in the unit of the square. */
  readonly phase: number;
  /** How much wider the body is at this frame: it breathes while it works. Drawn avatars only. */
  readonly breathe: number;
  /** How far the eyes are shut, 0 to 1. Drawn avatars only. */
  readonly blink: number;
  /** The sheet a pack plays, its frame, and its scale; null for one drawn in code. */
  readonly pack: {
    readonly sheet: AvatarSheet;
    readonly frame: number;
    readonly scale: number;
  } | null;
  /** What is drawn over the figure to say its state. */
  readonly mark: AvatarMark;
  /** How many seconds into the mood the figure is; -1 when the mark must be still. */
  readonly markAt: number;
}

/** One moment of a figure's life. */
export interface ChibiMoment {
  readonly avatar: AvatarId;
  readonly mood: SlimeMood;
  /** The moment, on the clock the caller injected. */
  readonly now: number;
  /** When this mood began, on the same clock. */
  readonly moodSince: number;
  /** The gesture in flight, or one that has just ended and whose sheet is zooming back, and when
   * it began. */
  readonly gesture: { readonly clip: string; readonly startedAt: number } | null;
  /** When the blink in flight began, if any. */
  readonly blinkAt: number | null;
  readonly reduceMotion: boolean;
  /** The scale shown just before the current sheet took its place. */
  readonly fromScale?: number;
}

/** Whether a clip of a pack is the first run of the sheet its mood plays anyway. */
export function clipLeadsState(id: AvatarId, clip: string, mood: SlimeMood): boolean {
  const kind = packClipSheetKind(id, clip);
  return kind !== "" && kind === sheetOf(id, stateOf(mood).sheet).kind;
}

/** The scale a sheet reaches `elapsed` seconds in, from `from`, the scale shown before it. */
export function zoomScaleOf(own: number, from: number | undefined, elapsed: number): number {
  const origin = from ?? own;
  const place = ease(Math.min(1, Math.max(0, elapsed) / AVATAR_ZOOM_SECONDS));
  return own + (origin - own) * (1 - place);
}

/** A rectangle, in the points of the page. */
export interface ChibiRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where a frame of a sheet stands in a figure of `size` points: the clipped box is the cell of
 * the sheet at its scale, and the whole sheet is drawn under the clip at that same scale, so one
 * cell of the sheet fills the box exactly whatever the scale is. A sheet drawn at the scale of its
 * pixels alone let a pack shrunk to fit the square overflow its box, and drew a pack enlarged to
 * fill it too small. */
export function packPlacement(
  sheet: AvatarSheet,
  frame: number,
  scale: number,
  size: number,
): { readonly box: ChibiRect; readonly sheet: ChibiRect } {
  const k = size / CHIBI_SQUARE;
  const cell = sheetCellRect(sheet, scale);
  // The frame is counted from the top left of the sheet.
  const columns = Math.min(sheet.frames, sheet.perRow);
  const rows = Math.ceil(sheet.frames / sheet.perRow);
  const column = frame % sheet.perRow;
  const row = Math.floor(frame / sheet.perRow);
  const [sourceWidth, sourceHeight] = sheet.cell;
  return {
    box: {
      x: cell.x * k,
      y: (CHIBI_SQUARE - cell.y - cell.height) * k,
      width: cell.width * k,
      height: cell.height * k,
    },
    sheet: {
      x: -(column * sourceWidth * scale) * k,
      y: -(row * sourceHeight * scale) * k,
      width: sourceWidth * scale * columns * k,
      height: sourceHeight * scale * rows * k,
    },
  };
}

/** The pose of a gesture `seconds` into it; rest outside of it. */
function gesturePoseOf(gesture: string, seconds: number): AvatarPose {
  if (
    !(gesture in GESTURE_KEYS) ||
    seconds <= 0 ||
    seconds >= GESTURE_SECONDS[gesture as GestureId]
  ) {
    return AVATAR_REST_POSE;
  }
  return gesturePose(gesture, seconds);
}

/** The face a gesture asks for. */
function gestureFaceOf(clip: string): GestureFace {
  return (GESTURES as readonly string[]).includes(clip) ? GESTURE_FACE[clip as GestureId] : "mood";
}

/** The role whose sheet a kind of sheet plays; the sheet of rest for an unknown kind. */
function sheetRoleOfKind(avatar: AvatarId, kind: string): "idle" | "move" | "act" | "pain" | "end" {
  const sheet = packOf(avatar)?.sheets.find((entry) => entry.kind === kind);
  return sheet?.role ?? "idle";
}

/** How far the eyes are shut `now`, for a blink that began at `blinkAt`. */
export function blinkAmount(blinkAt: number, now: number): number {
  const into = (now - blinkAt) / (AVATAR_CLOCK.blinkSeconds * 1000);
  if (into < 0 || into >= 1) return 0;
  return Math.sin(into * Math.PI);
}

/** What a pack shows in its mood at a moment; null for one drawn in code. */
function packFrame(
  avatar: AvatarId,
  mood: SlimeMood,
  moodSince: number,
  now: number,
  fromScale: number | undefined,
  still: boolean,
): ChibiFrame["pack"] {
  if (packOf(avatar) === null) return null;
  if (still) {
    // Reduce Motion rests the pack on the first frame of its sheet; in standby, the last of its end.
    const sheet =
      mood === "standby" ? sheetOf(avatar, "end") : sheetOf(avatar, stateOf(mood).sheet);
    const frame = mood === "standby" ? sheet.frames - 1 : 0;
    return { sheet, frame, scale: sheet.scale };
  }
  const state = stateFrameOf(avatar, mood, moodSince, now, fromScale);
  return { sheet: state.sheet, frame: state.frame, scale: state.scale };
}

/** What a figure shows at a moment. */
export function chibiFrameOf(moment: ChibiMoment): ChibiFrame {
  const { avatar, mood, now, moodSince, gesture, blinkAt, reduceMotion } = moment;
  const phase = ((now % 1_000_000) / 1000) * PHASE_PER_SECOND;
  const busy = mood === "working" || mood === "thinking" || mood === "speaking";
  const mark = markOf(avatar, mood);
  const markAt = reduceMotion ? -1 : Math.max(0, (now - moodSince) / 1000);

  if (gesture !== null && !reduceMotion) {
    const seconds = clipSecondsOf(avatar, gesture.clip);
    const elapsed = Math.max(0, (now - gesture.startedAt) / 1000);
    if (elapsed < seconds) {
      const sheetKind = packClipSheetKind(avatar, gesture.clip);
      if (sheetKind !== "") {
        // A pack plays the sheet of its clip once, zooming from the size shown before it.
        const sheet = sheetOf(avatar, sheetRoleOfKind(avatar, sheetKind));
        const frame = sheetFrameOf(sheet, elapsed, 1, false);
        const scale = zoomScaleOf(sheet.scale, moment.fromScale, elapsed);
        return {
          pose: AVATAR_REST_POSE,
          face: "mood",
          phase,
          breathe: 0,
          blink: 0,
          pack: { sheet, frame, scale },
          mark,
          markAt,
        };
      }
      // A body gesture plays over the sheet of the mood, which keeps looping underneath.
      const pose = gesturePoseOf(gesture.clip, elapsed);
      const pack = packFrame(avatar, mood, moodSince, now, moment.fromScale, false);
      return {
        pose,
        face: gestureFaceOf(gesture.clip),
        phase,
        breathe: 0,
        blink: 0,
        pack,
        mark,
        markAt,
      };
    }
    // The clip is over: the sheet of the mood comes back, zooming from the size the clip stood at
    // over the same 150 ms the zoom in took, instead of popping. A body gesture has no sheet of
    // its own, so the sheet of the mood was never replaced and there is nothing to zoom.
    const sinceEnd = elapsed - seconds;
    if (sinceEnd < AVATAR_ZOOM_SECONDS) {
      const sheetKind = packClipSheetKind(avatar, gesture.clip);
      if (sheetKind !== "") {
        const state = stateFrameOf(avatar, mood, moodSince, now, moment.fromScale);
        const clipSheet = sheetOf(avatar, sheetRoleOfKind(avatar, sheetKind));
        return {
          pose: AVATAR_REST_POSE,
          face: "mood",
          phase,
          breathe: 0,
          blink: 0,
          pack: {
            sheet: state.sheet,
            frame: state.frame,
            scale: zoomScaleOf(state.sheet.scale, clipSheet.scale, sinceEnd),
          },
          mark,
          markAt,
        };
      }
    }
  }

  if (reduceMotion) {
    const pack = packFrame(avatar, mood, moodSince, now, moment.fromScale, true);
    return {
      pose: AVATAR_REST_POSE,
      face: "mood",
      phase: 0,
      breathe: 0,
      blink: 0,
      pack,
      mark,
      markAt: -1,
    };
  }

  const pack = packFrame(avatar, mood, moodSince, now, moment.fromScale, false);
  const blink = blinkAt !== null ? blinkAmount(blinkAt, now) : 0;
  const breathe = pack === null && busy ? Math.sin(phase) * 1.6 : 0;
  return { pose: AVATAR_REST_POSE, face: "mood", phase, breathe, blink, pack, mark, markAt };
}
