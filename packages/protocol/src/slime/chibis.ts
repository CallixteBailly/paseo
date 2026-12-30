import type { SlimeMood } from "./types.js";

/**
 * The registry of the Slime's avatars, pure so every renderer reads the same facts: the palette,
 * the fifteen avatars (six drawn in code, five painted packs, four pixel art packs), the eight
 * states, the marks, the gestures, the clock of the blinks and of the gestures played when the
 * Slime is left alone, the reactions to a change of mood, and the tables that recolour a pack in
 * the tone of its mood.
 *
 * The numbers of the packs (frames, frames per second, cells, foot of the character, scale) are
 * facts about the images themselves: each sheet is read as a grid whose frames follow on rows of
 * eight, and the scales are the largest whole rates at which every frame of a sheet stays inside
 * the square of 128 points the figure lives in.
 */

/** The fixed palette of the Slime, the same on every theme. */
export const SLIME_PALETTE = {
  ink: "#1b1d21",
  ivory: "#f3f1ea",
  line: "#4a4943",
  yellow: "#f2b705",
  yellowText: "#f2d27a",
  green: "#4cc38a",
  red: "#f06a6f",
  grey: "#827f76",
} as const;
export type SlimePaletteKey = keyof typeof SLIME_PALETTE;

/** The palette key whose colour a mood wears as its body tone. */
export const SLIME_TONE: Readonly<Record<SlimeMood, SlimePaletteKey>> = {
  idle: "grey",
  standby: "grey",
  working: "yellow",
  speaking: "yellow",
  needs_approval: "yellow",
  thinking: "yellowText",
  error: "red",
  listening: "yellow",
};

/** The hex colour of the tone a mood wears. */
export function toneHexOf(mood: SlimeMood): string {
  return SLIME_PALETTE[SLIME_TONE[mood]];
}

/** The fifteen avatars: the Slime first, then the drawn ones, the painted packs, the pixel art packs. */
export const AVATAR_IDS = [
  "slime",
  "cat",
  "robot",
  "ghost",
  "bunny",
  "orb",
  "sprout",
  "mushroom",
  "king",
  "mech",
  "golem",
  "pix-goblin",
  "pix-mushroom",
  "pix-eye",
  "pix-skeleton",
] as const;
export type AvatarId = (typeof AVATAR_IDS)[number];

/** The six avatars drawn in code: the four figures and the orb, a voice in a closed curve. */
export const DRAWN_AVATAR_IDS = ["slime", "cat", "robot", "ghost", "bunny", "orb"] as const;
export type DrawnAvatarId = (typeof DRAWN_AVATAR_IDS)[number];
/** The nine avatars drawn from sprite sheets. */
export type PackAvatarId = Exclude<AvatarId, DrawnAvatarId>;

/** The avatar an id names; an unknown id falls back to the first, the Slime itself. */
export function avatarSpecOf(id: unknown): AvatarId {
  return (AVATAR_IDS as readonly unknown[]).includes(id) ? (id as AvatarId) : AVATAR_IDS[0];
}

/**
 * The ten gestures the drawn avatars play. Each starts from rest and comes back to it, so one can
 * follow or cut another. Their length in seconds.
 */
export const GESTURES = [
  "hop",
  "cheer",
  "shake",
  "startle",
  "nod",
  "wiggle",
  "peek",
  "stretch",
  "turn",
  "bounce",
] as const;
export type GestureId = (typeof GESTURES)[number];

/** How long a gesture lasts, in seconds; all between 0.56 and 1.04. */
export const GESTURE_SECONDS: Readonly<Record<GestureId, number>> = {
  hop: 0.84,
  cheer: 0.96,
  shake: 0.6,
  startle: 0.56,
  nod: 0.56,
  wiggle: 0.8,
  peek: 1.04,
  stretch: 0.96,
  turn: 0.8,
  bounce: 0.64,
};

/** The face a gesture asks for over the face of the mood. */
export type GestureFace = "mood" | "happy" | "wide" | "squint";
export const GESTURE_FACE: Readonly<Record<GestureId, GestureFace>> = {
  hop: "mood",
  cheer: "happy",
  shake: "squint",
  startle: "wide",
  nod: "mood",
  wiggle: "mood",
  peek: "mood",
  stretch: "mood",
  turn: "mood",
  bounce: "mood",
};

/** Where a body stands for one frame of a gesture. Up is positive for `dy`; the scales are taken
 * about the line the body stands on; `sway`, from -1 to 1, leans the parts that follow the body. */
export interface AvatarPose {
  readonly dx: number;
  readonly dy: number;
  readonly sx: number;
  readonly sy: number;
  readonly rotate: number;
  readonly sway: number;
  /** 0 for an open eye, 1 for a closed one. */
  readonly lid: number;
  /** -1 to 1: the eyes look left or right. */
  readonly look: number;
}

export const AVATAR_REST_POSE: AvatarPose = {
  dx: 0,
  dy: 0,
  sx: 1,
  sy: 1,
  rotate: 0,
  sway: 0,
  lid: 0,
  look: 0,
};

/** One key of a gesture: the moment as a share of its length, and the pose held there. */
export interface GestureKey {
  readonly t: number;
  readonly dx: number;
  readonly dy: number;
  readonly sx: number;
  readonly sy: number;
  readonly rotate: number;
  readonly sway: number;
  readonly lid: number;
  readonly look: number;
}

const key = (
  t: number,
  dx: number,
  dy: number,
  sx: number,
  sy: number,
  rotate: number,
  sway: number,
  lid: number,
  look: number,
): GestureKey => ({ t, dx, dy, sx, sy, rotate, sway, lid, look });

/** The keys of each gesture, by increasing time; the first and the last are at rest. */
export const GESTURE_KEYS: Readonly<Record<GestureId, readonly GestureKey[]>> = {
  hop: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.14, 0, 0, 1.12, 0.86, 0, -0.85, 0, 0),
    key(0.36, 0, 8, 0.92, 1.06, 0, 1, 0, 0),
    key(0.57, 0, 9, 1, 1.01, 0, 0.4, 0, 0),
    key(0.74, 0, 0, 1.16, 0.84, 0, -0.75, 0, 0),
    key(0.93, 0, 0, 0.96, 1.04, 0, 0.3, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  cheer: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.1, 0, 0, 1.1, 0.88, 0, -0.75, 0, 0),
    key(0.27, 0, 8, 0.93, 1.06, -6, 0.9, 0, 0),
    key(0.44, 0, 0, 1.12, 0.88, 0, -0.6, 0, 0),
    key(0.56, 0, 0, 0.96, 1.05, 0, 0.5, 0, 0),
    key(0.71, 0, 6, 0.96, 1.07, 6, 0.75, 0, 0),
    key(0.88, 0, 0, 1.1, 0.9, 0, -0.5, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  shake: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.12, -5, 0, 0.97, 1.03, -6, 0.6, 0, 0),
    key(0.28, 5, 0, 0.97, 1.03, 6, -0.6, 0, 0),
    key(0.44, -4, 0, 0.97, 1.03, -5, 0.5, 0, 0),
    key(0.6, 4, 0, 0.97, 1.03, 4, -0.5, 0, 0),
    key(0.76, -2, 0, 0.99, 1.01, -2, 0.25, 0, 0),
    key(0.88, 1, 0, 1, 1, 1, -0.1, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  startle: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.14, 0, 0, 1.14, 0.84, 0, -1, 0, 0),
    key(0.43, 0, 10, 0.9, 1.04, 0, 1, 0, 0),
    key(0.71, 0, 0, 1.18, 0.82, 0, -0.85, 0, 0),
    key(0.86, 0, 0, 0.96, 1.04, 0, 0.4, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  nod: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.18, 0, -2, 1.06, 0.94, 0, 0.5, 0, 0),
    key(0.36, 0, 1, 0.98, 1.02, 0, -0.35, 0, 0),
    key(0.54, 0, -2, 1.06, 0.94, 0, 0.5, 0, 0),
    key(0.75, 0, 0, 0.98, 1.02, 0, -0.25, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  wiggle: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.16, 0, 0, 1, 1, -9, -1, 0, 0),
    key(0.38, 0, 0, 1, 1, 9, 1, 0, 0),
    key(0.6, 0, 0, 1, 1, -7, -0.75, 0, 0),
    key(0.8, 0, 0, 1, 1, 5, 0.55, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  peek: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.12, -1, 0, 1, 1, -5, -0.5, 0, -1),
    key(0.42, -1, 0, 1, 1, -5, -0.5, 0, -1),
    key(0.56, 1, 0, 1, 1, 5, 0.5, 0, 1),
    key(0.9, 1, 0, 1, 1, 5, 0.5, 0, 1),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  stretch: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.16, 0, 0, 1.1, 0.9, 0, -0.75, 0.2, 0),
    key(0.31, 0, 2, 0.99, 1.02, 0, 0, 0.6, 0),
    key(0.46, 0, 3, 0.9, 1.12, 0, 0.85, 1, 0),
    key(0.66, 0, 3, 0.92, 1.1, 0, 0.6, 1, 0),
    key(0.84, 0, 0, 1.06, 0.95, 0, -0.35, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  turn: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.12, 0, 0, 0.86, 1.03, -5, -0.5, 0, 0),
    key(0.25, 0, 0, 0.72, 1.05, -10, -0.85, 0, 0),
    key(0.37, 0, 0, 0.38, 1.07, -5, -0.45, 0, 0),
    key(0.5, 0, 0, 0.06, 1.08, 0, 0, 0, 0),
    key(0.62, 0, 0, 0.38, 1.07, 5, 0.45, 0, 0),
    key(0.75, 0, 0, 0.72, 1.05, 10, 0.85, 0, 0),
    key(0.87, 0, 0, 0.86, 1.03, 5, 0.5, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
  bounce: [
    key(0, 0, 0, 1, 1, 0, 0, 0, 0),
    key(0.12, 0, 0, 1.08, 0.9, 0, -0.6, 0, 0),
    key(0.3, 0, 5, 0.96, 1.05, 0, 0.5, 0, 0),
    key(0.42, 0, 0, 1.08, 0.9, 0, -0.5, 0, 0),
    key(0.56, 0, 3, 0.98, 1.03, 0, 0.35, 0, 0),
    key(0.66, 0, 0, 1.06, 0.93, 0, -0.35, 0, 0),
    key(0.78, 0, 1.5, 1, 1.01, 0, 0.2, 0, 0),
    key(0.88, 0, 0, 1.03, 0.97, 0, -0.1, 0, 0),
    key(1, 0, 0, 1, 1, 0, 0, 0, 0),
  ],
};

/** True when a body seen edge-on hides its face. */
export function poseHidesFace(pose: AvatarPose): boolean {
  return pose.sx < 0.35;
}

/**
 * The motion curve of the figure, the cubic-bezier(0.2, 0, 0, 1) of CSS, read on y for the time x.
 * Clamped to [0, 1].
 */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // Forty halvings put the ends out of reach of the double: a pose at rest ends at rest.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 40; step += 1) {
    const u = (low + high) / 2;
    const at = 0.6 * u * (1 - u) * (1 - u) + u * u * u;
    if (at < x) low = u;
    else high = u;
  }
  const u = (low + high) / 2;
  return 3 * (1 - u) * u * u + u * u * u;
}

/**
 * The pose of a gesture `seconds` into it: between two keys every value follows the motion curve.
 * Before the start and after the end the body rests.
 */
export function gesturePose(gesture: string, seconds: number): AvatarPose {
  const keys = (GESTURES as readonly string[]).includes(gesture)
    ? GESTURE_KEYS[gesture as GestureId]
    : undefined;
  const length = (GESTURES as readonly string[]).includes(gesture)
    ? GESTURE_SECONDS[gesture as GestureId]
    : 0;
  if (!keys || seconds <= 0 || seconds >= length) return AVATAR_REST_POSE;
  const moment = seconds / length;
  let from = keys[0];
  let to = keys[keys.length - 1];
  for (let index = 1; index < keys.length; index += 1) {
    if (keys[index].t >= moment) {
      from = keys[index - 1];
      to = keys[index];
      break;
    }
  }
  const span = to.t - from.t;
  const place = span > 0.00001 ? ease((moment - from.t) / span) : 1;
  const between = (start: number, end: number): number => start + (end - start) * place;
  return {
    dx: between(from.dx, to.dx),
    dy: between(from.dy, to.dy),
    sx: between(from.sx, to.sx),
    sy: between(from.sy, to.sy),
    rotate: between(from.rotate, to.rotate),
    sway: between(from.sway, to.sway),
    lid: between(from.lid, to.lid),
    look: between(from.look, to.look),
  };
}

/** The part a sheet plays in the five states of a pack. */
export type SheetRole = "idle" | "move" | "act" | "pain" | "end";

/** One sheet of a pack. `kind` is the word after the dash of its file name. */
export interface AvatarSheet {
  readonly role: SheetRole;
  readonly kind: string;
  readonly frames: number;
  readonly fps: number;
  readonly perRow: number;
  readonly cell: readonly [number, number];
  /** The foot of the character inside its cell, in pixels, from the top left corner. */
  readonly foot: readonly [number, number];
  /** The scale of the sheet, in points of the square of 128 a pixel of the sheet takes. */
  readonly scale: number;
}

/** Who drew a pack. Both licences are CC0 1.0. */
export type AvatarCredit = "spritecanvas" | "luizmelo";

/** The sheets of a pack, its mark, its clips, and those it plays when left alone. */
export interface AvatarPack {
  /** The stem of the file of each sheet, `<file>-<kind>.png`. */
  readonly file: string;
  /** True for a pack drawn in pixel art: it is drawn without smoothing. */
  readonly crisp: boolean;
  readonly credit: AvatarCredit;
  /** The centre of the mark, in the square of 128 points, on the upper right of the head. */
  readonly mark: readonly [number, number];
  /** The five sheets, one per role. */
  readonly sheets: readonly AvatarSheet[];
  /** The clips, in the order the gallery lists them: five sheets, then the body gestures. */
  readonly clips: readonly string[];
  /** The clips it plays on its own when left alone. */
  readonly idle: readonly string[];
}

/** What an avatar is made of: its gestures, its clips, and its pack when it is drawn from images. */
export interface AvatarSpec {
  readonly id: AvatarId;
  /** True when the avatar is drawn in code, false when it comes from sheets. */
  readonly drawn: boolean;
  /** The gestures its body can play, for the drawn ones and over the sheets of a pack. */
  readonly gestures: readonly GestureId[];
  /** The clips it plays on its own when left alone. */
  readonly idle: readonly string[];
  readonly pack: AvatarPack | null;
}

const mkSheet = (
  role: SheetRole,
  kind: string,
  frames: number,
  fps: number,
  cell: readonly [number, number],
  foot: readonly [number, number],
  scale: number,
): AvatarSheet => ({ role, kind, frames, fps, cell, foot, scale, perRow: 8 });

const SLIME_CELL: readonly [number, number] = [178, 164];
const SLIME_FOOT: readonly [number, number] = [104, 153];
const WIDE_CELL: readonly [number, number] = [256, 256];
const WIDE_FOOT: readonly [number, number] = [128, 224];
const MUSHROOM_CELL: readonly [number, number] = [221, 156];
const MUSHROOM_FOOT: readonly [number, number] = [102, 143];
const GOLEM_CELL: readonly [number, number] = [288, 301];
const GOLEM_FOOT: readonly [number, number] = [149, 271];
const PIX_CELL: readonly [number, number] = [150, 150];

/** The clip of a pack that plays each role. */
const ROLE_CLIP: Readonly<Record<SheetRole, string>> = {
  idle: "rest",
  move: "hop",
  act: "leap",
  pain: "hurt",
  end: "sleep",
};

/** The role whose sheet a clip of a pack plays; null for a clip that is a body gesture. */
const CLIP_ROLE: Readonly<Record<string, SheetRole>> = {
  rest: "idle",
  hop: "move",
  leap: "act",
  hurt: "pain",
  sleep: "end",
};

/** The body gestures a pack plays over the sheet of its mood. */
const PACK_BODY_GESTURES: readonly GestureId[] = ["wiggle", "peek", "stretch", "turn", "bounce"];

function packAvatar(
  id: PackAvatarId,
  file: string,
  credit: AvatarCredit,
  crisp: boolean,
  mark: readonly [number, number],
  sheets: readonly AvatarSheet[],
): AvatarSpec {
  const restSheet = sheets.find((entry) => entry.role === "idle");
  // A clip that plays the very sheet of rest would change nothing, so the flying eye, whose rest
  // sheet is also its only move, is left without it in its idle list.
  const idle = sheets
    .filter((entry) => entry.kind !== restSheet?.kind)
    .map((entry) => ROLE_CLIP[entry.role])
    .concat([...PACK_BODY_GESTURES]);
  return {
    id,
    drawn: false,
    gestures: PACK_BODY_GESTURES,
    idle,
    pack: {
      file,
      credit,
      crisp,
      mark,
      sheets,
      clips: Object.values(ROLE_CLIP).concat([...PACK_BODY_GESTURES]),
      idle,
    },
  };
}

// The sheets of rest of the tall packs are drawn smaller than the cells would allow: the hearing
// ring of the widget turns at 46 points around (64, 72) and the first seat of the session dots
// sits at (40, 26), so a pack at rest must keep four points of air between its painted pixels and
// the ring and the dot. The scales of rest below are the largest on a hundredth that do, measured
// on the sheets themselves (see the test of the registry). The sheets of the moods that move keep
// their scales: a pack at work swings high and wide, and no scale keeps its air there.
const PACKS: readonly AvatarSpec[] = [
  packAvatar(
    "sprout",
    "slime",
    "spritecanvas",
    false,
    [88, 104],
    [
      mkSheet("idle", "idle", 35, 8, SLIME_CELL, SLIME_FOOT, 0.52),
      mkSheet("move", "walk", 12, 12, SLIME_CELL, SLIME_FOOT, 0.52),
      mkSheet("act", "attack", 21, 16, SLIME_CELL, SLIME_FOOT, 0.52),
      mkSheet("pain", "hurt", 8, 16, SLIME_CELL, SLIME_FOOT, 0.65),
      mkSheet("end", "death", 21, 14, SLIME_CELL, SLIME_FOOT, 0.65),
    ],
  ),
  packAvatar(
    "mushroom",
    "mushroom",
    "spritecanvas",
    false,
    [90, 106],
    [
      mkSheet("idle", "idle", 21, 5, MUSHROOM_CELL, MUSHROOM_FOOT, 0.45),
      mkSheet("move", "walk", 12, 12, MUSHROOM_CELL, MUSHROOM_FOOT, 0.55),
      mkSheet("act", "attack", 19, 16, MUSHROOM_CELL, MUSHROOM_FOOT, 0.55),
      mkSheet("pain", "hurt", 11, 18, MUSHROOM_CELL, MUSHROOM_FOOT, 0.55),
      // Its cap falls off: the sheet of its end is drawn smaller, and it wilts away.
      mkSheet("end", "death", 17, 16, MUSHROOM_CELL, MUSHROOM_FOOT, 0.42),
    ],
  ),
  packAvatar(
    "king",
    "slime-boss",
    "spritecanvas",
    false,
    [92, 106],
    [
      mkSheet("idle", "idle", 10, 8, WIDE_CELL, WIDE_FOOT, 0.27),
      mkSheet("move", "hop", 8, 12, WIDE_CELL, WIDE_FOOT, 0.32),
      mkSheet("act", "split", 8, 12, WIDE_CELL, WIDE_FOOT, 0.32),
      mkSheet("pain", "slam", 10, 14, WIDE_CELL, WIDE_FOOT, 0.32),
      mkSheet("end", "death", 10, 12, WIDE_CELL, WIDE_FOOT, 0.32),
    ],
  ),
  packAvatar(
    "mech",
    "mech-bot",
    "spritecanvas",
    false,
    [98, 107],
    [
      mkSheet("idle", "idle", 10, 8, WIDE_CELL, WIDE_FOOT, 0.28),
      mkSheet("move", "march", 8, 10, WIDE_CELL, WIDE_FOOT, 0.38),
      mkSheet("act", "laser", 10, 14, WIDE_CELL, WIDE_FOOT, 0.38),
      mkSheet("pain", "overheat", 8, 12, WIDE_CELL, WIDE_FOOT, 0.39),
      mkSheet("end", "shutdown", 10, 12, WIDE_CELL, WIDE_FOOT, 0.38),
    ],
  ),
  packAvatar(
    "golem",
    "golem",
    "spritecanvas",
    false,
    [92, 107],
    [
      mkSheet("idle", "idle", 21, 5, GOLEM_CELL, GOLEM_FOOT, 0.27),
      mkSheet("move", "walk", 20, 10, GOLEM_CELL, GOLEM_FOOT, 0.31),
      mkSheet("act", "attack", 28, 15, GOLEM_CELL, GOLEM_FOOT, 0.25),
      mkSheet("pain", "hurt", 8, 15, GOLEM_CELL, GOLEM_FOOT, 0.33),
      // Its fall spreads wide: drawn smaller, its rubble stays inside the square.
      mkSheet("end", "death", 24, 15, GOLEM_CELL, GOLEM_FOOT, 0.27),
    ],
  ),
  packAvatar(
    "pix-goblin",
    "goblin",
    "luizmelo",
    true,
    [91, 100],
    [
      mkSheet("idle", "idle", 4, 6, PIX_CELL, [75, 101], 1.5),
      mkSheet("move", "run", 8, 12, PIX_CELL, [75, 101], 1.5),
      // Its slash runs from one edge of the square to the other, and it falls wide: those sheets
      // are drawn at 1, or the window would cut them.
      mkSheet("act", "attack", 8, 12, PIX_CELL, [75, 101], 1),
      mkSheet("pain", "takehit", 4, 12, PIX_CELL, [75, 101], 1.5),
      mkSheet("end", "death", 4, 8, PIX_CELL, [75, 101], 1),
    ],
  ),
  packAvatar(
    "pix-mushroom",
    "mushroom",
    "luizmelo",
    true,
    [84, 102],
    [
      mkSheet("idle", "idle", 4, 6, PIX_CELL, [76, 101], 1.5),
      mkSheet("move", "run", 8, 12, PIX_CELL, [76, 101], 1.5),
      mkSheet("act", "attack", 8, 12, PIX_CELL, [76, 101], 1.5),
      // It is knocked down to the left: at 1.5 it would pass the square.
      mkSheet("pain", "takehit", 4, 12, PIX_CELL, [76, 101], 1),
      mkSheet("end", "death", 4, 8, PIX_CELL, [76, 101], 1.5),
    ],
  ),
  packAvatar(
    "pix-eye",
    "eye",
    "luizmelo",
    true,
    [99, 106],
    [
      // The flying eye has no walk: it flies at rest as at work, so the same sheet plays both
      // parts, at the one scale the ring and the dot allow.
      mkSheet("idle", "flight", 8, 10, PIX_CELL, [76.5, 101], 1.3),
      mkSheet("move", "flight", 8, 10, PIX_CELL, [76.5, 101], 1.3),
      mkSheet("act", "attack", 8, 12, PIX_CELL, [76.5, 101], 1.5),
      mkSheet("pain", "takehit", 4, 12, PIX_CELL, [76.5, 101], 1.5),
      mkSheet("end", "death", 4, 8, PIX_CELL, [76.5, 101], 1.5),
    ],
  ),
  packAvatar(
    "pix-skeleton",
    "skeleton",
    "luizmelo",
    true,
    [97, 80],
    [
      mkSheet("idle", "idle", 4, 6, PIX_CELL, [84, 101], 1.19),
      mkSheet("move", "walk", 4, 8, PIX_CELL, [84, 101], 1.19),
      // Its raised sword reaches the top of the square, its slash runs wide and it falls wide:
      // those sheets are drawn at 1.
      mkSheet("act", "attack", 8, 12, PIX_CELL, [84, 101], 1),
      mkSheet("pain", "takehit", 4, 12, PIX_CELL, [84, 101], 1),
      mkSheet("end", "death", 4, 8, PIX_CELL, [84, 101], 1),
    ],
  ),
];

/** The gestures of the drawn avatars, and those a pack's body plays over its sheets. */
const ALL_GESTURES: readonly GestureId[] = [...GESTURES];
/** The gestures an avatar plays on its own when left alone: those that are no full clip of its own. */
const DRAWN_IDLE_GESTURES: readonly GestureId[] = ["wiggle", "peek", "stretch", "turn", "bounce"];

function drawnAvatar(id: DrawnAvatarId): AvatarSpec {
  return { id, drawn: true, gestures: ALL_GESTURES, idle: DRAWN_IDLE_GESTURES, pack: null };
}

const DRAWN: readonly AvatarSpec[] = [
  drawnAvatar("slime"),
  drawnAvatar("cat"),
  drawnAvatar("robot"),
  drawnAvatar("ghost"),
  drawnAvatar("bunny"),
  drawnAvatar("orb"),
];

/** Every avatar, in the order the gallery lists them. */
export const AVATARS: readonly AvatarSpec[] = [...DRAWN, ...PACKS];

/** The spec of an avatar; the Slime's own when the id is unknown. */
export function avatarOf(id: unknown): AvatarSpec {
  return AVATARS.find((avatar) => avatar.id === avatarSpecOf(id)) ?? AVATARS[0];
}

/** The pack of an avatar, or null for one drawn in code. */
export function packOf(id: unknown): AvatarPack | null {
  return avatarOf(id).pack;
}

/** Where the foot of a character stands in the square of 128 points. */
export const AVATAR_SHEET_FOOT: readonly [number, number] = [64, 36];

/** The sheet of a pack that plays a role; the sheet of rest when the role is unknown. */
export function sheetOf(id: unknown, role: SheetRole): AvatarSheet {
  const pack = packOf(id);
  const found = pack?.sheets.find((entry) => entry.role === role) ?? pack?.sheets[0];
  if (found) return found;
  throw new Error(`avatar ${String(id)} has no sheets`);
}

/** The kind of the sheet a clip of a pack plays; empty for a clip that is a body gesture. */
export function packClipSheetKind(id: unknown, clip: string): string {
  const role = Object.hasOwn(CLIP_ROLE, clip) ? CLIP_ROLE[clip] : undefined;
  if (!role || packOf(id) === null) return "";
  return sheetOf(id, role).kind;
}

/** How long a clip lasts, in seconds: a sheet runs once through its frames, a gesture its length. */
export function clipSecondsOf(id: unknown, clip: string): number {
  const spec = avatarOf(id);
  const role = Object.hasOwn(CLIP_ROLE, clip) ? CLIP_ROLE[clip] : undefined;
  if (role !== undefined && packOf(id) !== null) {
    const entry = sheetOf(id, role);
    return entry.frames / entry.fps;
  }
  if ((GESTURES as readonly string[]).includes(clip) && spec.gestures.includes(clip as GestureId)) {
    return GESTURE_SECONDS[clip as GestureId];
  }
  return 0;
}

/** What a pack shows in a mood: the sheet that plays, how fast (a share of its rate), how long it
 * waits before it plays again when it plays once (0: it holds its last frame), and the mark. */
export interface AvatarState {
  readonly sheet: SheetRole;
  readonly rate: number;
  readonly replay: number;
  readonly mark: AvatarMark;
}

/** What is drawn over a sprite to say its state. A drawn avatar says most of it with its face. */
export type AvatarMark = "none" | "think" | "speak" | "ask" | "error" | "sleep";

/** The state each mood shows. The sheet of rest and the sheet of a move loop; the three others play once. */
export const AVATAR_STATES: Readonly<Record<SlimeMood, AvatarState>> = {
  idle: { sheet: "idle", rate: 1, replay: 0, mark: "none" },
  working: { sheet: "move", rate: 1, replay: 0, mark: "none" },
  thinking: { sheet: "idle", rate: 0.5, replay: 0, mark: "think" },
  speaking: { sheet: "idle", rate: 1, replay: 0, mark: "speak" },
  needs_approval: { sheet: "idle", rate: 1, replay: 0, mark: "ask" },
  error: { sheet: "pain", rate: 1, replay: 1.4, mark: "error" },
  standby: { sheet: "end", rate: 1, replay: 0, mark: "sleep" },
  listening: { sheet: "idle", rate: 1, replay: 0, mark: "none" },
};

/** The state a mood shows; that of rest for a mood the table does not know. */
export function stateOf(mood: SlimeMood): AvatarState {
  return AVATAR_STATES[mood] ?? AVATAR_STATES.idle;
}

/** The mark an avatar wears in a mood: the mark of the state, and sleep alone for the drawn ones. */
export function markOf(id: unknown, mood: SlimeMood): AvatarMark {
  const mark = stateOf(mood).mark;
  if (!avatarOf(id).drawn) return mark;
  return mark === "sleep" ? "sleep" : "none";
}

/** The centre the marks of an avatar are drawn around; the default place when it has no pack. */
export function markAnchorOf(id: unknown): readonly [number, number] {
  return packOf(id)?.mark ?? [88, 104];
}

/** The geometry of the marks, counted from their anchor in points, y up. */
export const AVATAR_MARK = {
  bubble: { rx: 12, ry: 7, stroke: 1.5 },
  /** The tail of a word: the angles, in degrees, where it leaves the bubble, and its tip. */
  tail: { from: 250, to: 195, tip: [-14, -11] },
  /** The two circles that trail from a thought towards the head. */
  trail: [
    { x: -10.5, y: -8, r: 2.3 },
    { x: -14.5, y: -12.5, r: 1.4 },
  ],
  trailStroke: 1.3,
  /** The three dots of a thought. */
  dots: { span: 5.5, radius: 1.8 },
  /** The three bars of a word: their span, width, least and most height. */
  bars: { span: 4.8, width: 2.4, least: 3, most: 9 },
  /** The question mark: an arc of the circle (x, y, radius) from 165 degrees to -75, its stem, its dot. */
  ask: {
    arc: [-0.3, 1.9, 2.7],
    from: 165,
    to: -75,
    stem: [-0.4, -2.3],
    dot: [-0.5, -4.9],
    radius: 1.15,
    stroke: 1.9,
  },
  /** The exclamation mark: a stem and a dot. */
  error: {
    stem: [
      [0, 3.6],
      [0, -1.8],
    ],
    dot: [0, -4.8],
    radius: 1.15,
    stroke: 1.9,
  },
  /** The letters of sleep: the centre of each one, the size of the first, and how each one grows. */
  sleep: {
    seats: [
      [-10, -8],
      [-1.5, -2],
      [7, 4],
    ],
    size: 3.2,
    grow: 1.2,
    width: 0.62,
    stroke: 0.36,
  },
} as const;

/** One move of a mark lasts this long, in seconds. */
export const AVATAR_MARK_MOVE = 0.15;

/** The zoom that carries a sheet from the size shown before it to its own, in seconds. */
export const AVATAR_ZOOM_SECONDS = 0.15;

/** The heights of the three bars of a word, as a share of their range: one line a step of 0.3 s. */
const SPEAK_STEPS: readonly (readonly number[])[] = [
  [0.9, 0.3, 0.6],
  [0.4, 0.8, 0.3],
  [0.7, 0.3, 0.9],
  [0.3, 0.6, 0.5],
  [0.8, 0.9, 0.2],
  [0.5, 0.2, 0.8],
  [1, 0.5, 0.4],
  [0.2, 0.7, 1],
];
const SPEAK_STEP = 0.3;
const THINK_LAP = 1.4;
const ASK_LAP = 1.4;
const SLEEP_LAP = 1.9;

/** What a mark shows at a moment, around its anchor. */
export interface AvatarMarkFrame {
  /** The ink of the three dots of a thought, 0 to 1. */
  readonly dots: readonly number[];
  /** The heights of the three bars of a word, in points. */
  readonly bars: readonly number[];
  /** How high the sign is lifted: the question hops. */
  readonly lift: number;
  /** Whether the sign is shown at all: the exclamation blinks. */
  readonly shown: boolean;
  /** The letters of sleep: the centre of each one, its size and its ink. */
  readonly letters: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly size: number;
    readonly alpha: number;
  }>;
}

const NOTHING: AvatarMarkFrame = { dots: [0, 0, 0], bars: [], lift: 0, shown: false, letters: [] };

/** A move of a mark `seconds` in: 0 before it starts, 1 once it is over. */
const moved = (seconds: number): number => ease(seconds / AVATAR_MARK_MOVE);

/** What a mark shows when nothing moves: every sign whole, for Reduce Motion. */
const STILL: Readonly<Record<AvatarMark, AvatarMarkFrame>> = {
  none: NOTHING,
  think: { ...NOTHING, dots: [1, 1, 1], shown: true },
  speak: {
    ...NOTHING,
    bars: [0.8, 0.4, 0.65].map(
      (share) => AVATAR_MARK.bars.least + (AVATAR_MARK.bars.most - AVATAR_MARK.bars.least) * share,
    ),
    shown: true,
  },
  ask: { ...NOTHING, shown: true },
  error: { ...NOTHING, shown: true },
  sleep: {
    ...NOTHING,
    shown: true,
    letters: AVATAR_MARK.sleep.seats.map((seat, index) => ({
      x: seat[0],
      y: seat[1],
      size: AVATAR_MARK.sleep.size + AVATAR_MARK.sleep.grow * index,
      alpha: 1,
    })),
  },
};

/**
 * What a mark draws `seconds` into the mood. Every move lasts AVATAR_MARK_MOVE and rests between
 * two: the dots light one after the other and go out together, the bars change height by steps,
 * the question hops once a lap, the exclamation blinks, the letters of sleep come one after the
 * other. A negative time is the mark at rest, whole.
 */
export function markFrameOf(mark: AvatarMark, seconds: number): AvatarMarkFrame {
  if (seconds < 0) return STILL[mark];
  const at = seconds;
  if (mark === "think") {
    const lap = at % THINK_LAP;
    return {
      ...NOTHING,
      shown: true,
      dots: [0, 1, 2].map((index) => {
        const lit = moved(lap - 0.2 * index) * (1 - moved(lap - 1));
        return 0.2 + 0.8 * lit;
      }),
    };
  }
  if (mark === "speak") {
    const { least, most } = AVATAR_MARK.bars;
    const bars = [0, 1, 2].map((index) => {
      const local = Math.max(0, at - 0.1 * index);
      const step = Math.floor(local / SPEAK_STEP);
      const from = SPEAK_STEPS[step % SPEAK_STEPS.length][index];
      const to = SPEAK_STEPS[(step + 1) % SPEAK_STEPS.length][index];
      return least + (most - least) * (from + (to - from) * moved(local % SPEAK_STEP));
    });
    return { ...NOTHING, bars, shown: true };
  }
  if (mark === "ask") {
    const lap = at % ASK_LAP;
    return {
      ...NOTHING,
      shown: true,
      lift: lap < AVATAR_MARK_MOVE ? 1.6 * Math.sin((Math.PI * lap) / AVATAR_MARK_MOVE) : 0,
    };
  }
  if (mark === "error") return { ...NOTHING, shown: Math.floor(at * 2) % 2 === 0 };
  if (mark === "sleep") {
    const { seats, size, grow } = AVATAR_MARK.sleep;
    const lap = at % SLEEP_LAP;
    return {
      ...NOTHING,
      shown: true,
      letters: seats.map((seat, index) => {
        const seen = moved(lap - 0.25 * index) * (1 - moved(lap - 1.5));
        return { x: seat[0], y: seat[1], size: size + grow * index, alpha: seen };
      }),
    };
  }
  return NOTHING;
}

/** The clock of a figure left to itself: a blink every 3.5 to 6 s, shut for 0.13 s; a gesture
 * when left alone every 14 to 30 s. The phrases keep the constants of phrases.ts. */
export const AVATAR_CLOCK = {
  blinkSeconds: 0.13,
  blinkSoonestMs: 3500,
  blinkSpreadMs: 2500,
  idleSoonestMs: 14000,
  idleSpreadMs: 16000,
} as const;

/** The moods in which a figure left alone plays a gesture: the three that last. */
export const AVATAR_FIDGET_MOODS: readonly SlimeMood[] = ["idle", "working", "thinking"];

/** What happens and makes the figure answer with a gesture. */
export type AvatarEvent = "work" | "done" | "failed" | "approval" | "listening";

/** The gesture that answers each event. */
export const AVATAR_REACTIONS: Readonly<Record<AvatarEvent, GestureId>> = {
  work: "hop",
  done: "cheer",
  failed: "shake",
  approval: "startle",
  listening: "nod",
};

/** The clip of an avatar that answers each event: the mapped sheet clip of a pack, the gesture of a drawn one. */
export function eventClipOf(id: unknown, event: AvatarEvent): string {
  const gesture = AVATAR_REACTIONS[event];
  const pack = packOf(id);
  if (pack === null) return gesture;
  if (event === "done") return "leap";
  if (event === "failed") return "hurt";
  if (event === "listening") return "rest";
  return "hop";
}

/**
 * What happened between two moods, as the states follow one another: a failure, then an approval
 * asked, then the end of a turn that went well, then work that begins, then an ear that opens.
 * Null when none of these happened.
 */
export function avatarReaction(from: SlimeMood, to: SlimeMood): AvatarEvent | null {
  if (to === "error") return "failed";
  if (to === "needs_approval") return "approval";
  if ((from === "working" || from === "thinking") && to === "idle") return "done";
  if (to === "working" && from !== "working") return "work";
  if (to === "listening" && from !== "listening") return "listening";
  return null;
}

/** The clips an avatar plays on its own in a mood. At rest every one of its idle clips; at work or
 * in thought, only those that are no sheet, so a pack keeps walking on the sheet of its mood. */
export function fidgetClips(id: unknown, mood: SlimeMood): string[] {
  if (!AVATAR_FIDGET_MOODS.includes(mood)) return [];
  const spec = avatarOf(id);
  if (mood === "idle") return [...spec.idle];
  return spec.idle.filter((clip) => packClipSheetKind(id, clip) === "");
}

/** The clip an avatar plays on its own, another one than the last when it has several. */
export function fidgetClip(
  id: unknown,
  mood: SlimeMood,
  last: string | null,
  pick: () => number = Math.random,
): string | null {
  const every = fidgetClips(id, mood);
  if (every.length === 0) return null;
  const choices = every.filter((clip) => clip !== last);
  const pool = choices.length > 0 ? choices : every;
  return pool[Math.min(pool.length - 1, Math.floor(pick() * pool.length))];
}

/** One clip an avatar can be asked to play, as the Animation menu of the companion lists it. */
export interface AvatarClip {
  /** The clip the command carries and the figure plays. */
  readonly clip: string;
  /** The key the strings of the app name the clip with, under `slime.surface.menu.clips`. */
  readonly key: string;
}

/**
 * The clips an avatar can be asked to play, in the order the menu lists them: the gestures of one
 * drawn in code; for a pack, the clips its sheets offer (the ones it plays on its own and the ones
 * its events ask for) followed by the gestures its body plays over those sheets. Declared once,
 * read by the menu of the companion; every clip here is one `clipSecondsOf` can time.
 */
export function avatarClipsOf(id: unknown): readonly AvatarClip[] {
  const spec = avatarOf(id);
  if (spec.drawn) {
    return spec.gestures.map((gesture) => ({ clip: gesture, key: gesture }));
  }
  return (spec.pack?.clips ?? []).map((clip) => ({ clip, key: clip }));
}

/** The scale of rest of an avatar drawn from images: that of its sheet of rest. */
export function restScaleOf(id: unknown): number {
  const pack = packOf(id);
  if (pack === null) return 1;
  return sheetOf(id, "idle").scale;
}

/** The scale of a sheet `elapsed` seconds after it began, reached over the zoom from `origin`, the
 * size shown just before it: the origin gives way to the size of the sheet, then the sheet holds. */
function scaleReached(own: number, origin: number, elapsed: number): number {
  const place = ease(Math.min(1, Math.max(0, elapsed) / AVATAR_ZOOM_SECONDS));
  return own + (origin - own) * (1 - place);
}

/** Where a frame of a sheet is drawn: the sheet at `scale`, the foot of the character on its place
 * of the square. */
export function sheetCellRect(
  sheet: AvatarSheet,
  scale?: number,
): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} {
  const at = scale ?? sheet.scale;
  const [cellWidth, cellHeight] = sheet.cell;
  const [footX, footY] = sheet.foot;
  return {
    x: AVATAR_SHEET_FOOT[0] - footX * at,
    y: AVATAR_SHEET_FOOT[1] - (cellHeight - footY) * at,
    width: cellWidth * at,
    height: cellHeight * at,
  };
}

/** The frame of a sheet to show `elapsed` seconds into a run: the frames pass at the rate of the
 * sheet; a run that loops starts again, one that plays once holds its last frame. */
export function sheetFrameOf(
  sheet: AvatarSheet,
  elapsed: number,
  rate: number,
  looping: boolean,
): number {
  if (elapsed < 0) return 0;
  const frame = Math.floor(elapsed * sheet.fps * rate);
  return looping ? frame % sheet.frames : Math.min(sheet.frames - 1, frame);
}

/** What an avatar drawn from images shows in a mood at a moment: its sheet, its frame, and its
 * scale, reached over the zoom from `from`, the size shown just before the mood began. */
export function stateFrameOf(
  id: unknown,
  mood: SlimeMood,
  sinceMs: number,
  nowMs: number,
  fromScale?: number,
): { readonly sheet: AvatarSheet; readonly frame: number; readonly scale: number } {
  const state = stateOf(mood);
  const entry = sheetOf(id, state.sheet);
  const elapsed = Math.max(0, (nowMs - sinceMs) / 1000);
  const played = entry.frames / (entry.fps * state.rate);
  const looping = state.sheet === "idle" || state.sheet === "move";
  let frame: number;
  if (looping) {
    frame = Math.floor(elapsed * entry.fps * state.rate) % entry.frames;
  } else if (state.replay > 0) {
    const at = elapsed % (played + state.replay);
    frame = at < played ? Math.floor(at * entry.fps * state.rate) % entry.frames : entry.frames - 1;
  } else {
    frame = Math.min(entry.frames - 1, Math.floor(elapsed * entry.fps * state.rate));
  }
  // The zoom belongs to the first run alone: a sheet that plays again keeps the size it reached.
  const scale = scaleReached(entry.scale, fromScale ?? restScaleOf(id), elapsed);
  return { sheet: entry, frame, scale };
}

/** The light of a colour, on the values of sRGB, from 0 to 1: what a recolour reads in a pixel. */
export function luminanceOf(hex: string): number {
  const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) / 255;
}

const TINT_SAMPLES = 65;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;

/**
 * The three tables that recolour a sheet in the tone of a mood: the light of each pixel weighs the
 * ink, the tone and the ivory, so that a pixel of a given light takes the same blend of the three
 * stops on every renderer. The tables hold `TINT_SAMPLES` weights each, evenly spaced in light.
 * A tone without light goes from the ink to the ivory in one straight step.
 */
export function avatarTint(mood: SlimeMood): {
  readonly ink: number[];
  readonly tone: number[];
  readonly ivory: number[];
} {
  const tone = toneHexOf(mood);
  const mid = luminanceOf(tone);
  const ink: number[] = [];
  const toneTable: number[] = [];
  const ivory: number[] = [];
  for (let sample = 0; sample < TINT_SAMPLES; sample += 1) {
    const light = sample / (TINT_SAMPLES - 1);
    if (mid < 0.02) {
      ink.push(round4(1 - light));
      toneTable.push(0);
      ivory.push(round4(light));
    } else if (light <= mid) {
      ink.push(round4(1 - light / mid));
      toneTable.push(round4(light / mid));
      ivory.push(0);
    } else {
      ink.push(0);
      toneTable.push(round4(1 - (light - mid) / (1 - mid)));
      ivory.push(round4((light - mid) / (1 - mid)));
    }
  }
  return { ink, tone: toneTable, ivory };
}
