import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Image,
  View,
  type ImageSourcePropType,
  type ImageStyle,
  type ViewStyle,
} from "react-native";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  FeColorMatrix,
  FeComposite,
  FeComponentTransfer,
  FeFlood,
  FeFuncA,
  Filter,
  G,
  Line,
  Path,
  Rect,
} from "react-native-svg";
import {
  avatarTint,
  clipSecondsOf,
  markAnchorOf,
  markFrameOf,
  packOf,
  toneHexOf,
  AVATAR_ZOOM_SECONDS,
  type AvatarId,
  type AvatarSheet,
  type PackAvatarId,
} from "@getpaseo/protocol/slime/chibis";
import { SLIME_PALETTE } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { isWeb } from "@/constants/platform";
import { mixHex } from "../slime-look";
import { sheetSourceOf } from "./packs";
import {
  CHIBI_FRAME_MS,
  CHIBI_SQUARE,
  chibiFrameOf,
  packPlacement,
  wallClock,
  type ChibiClock,
  type ChibiFrame,
} from "./chibi-frame";
import { ChibiMark } from "./ChibiMark";

/**
 * The figure of the Slime: the avatar the owner chose, alive in the mood it is in. The six drawn
 * avatars are drawn in code from the shapes of the registry, the orb among them, a voice in a closed
 * curve; the nine packs show the frame of the sheet their state plays, recoloured in the tone of the
 * mood on web, through a filter that reads the light of each pixel and weighs the ink, the tone and
 * the ivory. On native the sheet is drawn untinted, in its own colours: the tint the platform
 * offers paints every opaque pixel in one colour and loses the outline, the eyes and the shading,
 * so the mood is carried by the dots, the badge and the mark instead. A gesture in flight stands
 * the body in its pose; the clock is injected, so a test drives the figure itself.
 */

export interface ChibiFigureProps {
  avatar: AvatarId;
  mood: SlimeMood;
  /** The width of the square the figure lives in; the height is the same. */
  size?: number;
  /** The clock the figure reads; the wall clock by default. */
  clock?: ChibiClock;
  /** The gesture in flight, and when it began, on the same clock as the figure reads. */
  gesture?: { readonly clip: string; readonly startedAt: number } | null;
  /** When the blink in flight began; the drawn avatars blink, the packs do not. */
  blinkAt?: number | null;
  reduceMotion?: boolean;
  /**
   * The voice the orb wears: the level heard or spoken, 0 to 1, and whether the motion is reduced.
   * The other avatars read none of it.
   */
  voice?: { readonly level: number; readonly still: boolean } | null;
  testID?: string;
}

/** The voice an outline wears for one frame: the level, the phase of the mouths as its clock, the mood. */
export interface FigureVoice {
  readonly level: number;
  readonly phase: number;
  readonly mood: SlimeMood;
  /** True under Reduce Motion: the outline swells whole, and no wave travels. */
  readonly still: boolean;
}

/** A measure rounded to its hundredth, so the markup stays short. */
const n = (value: number): string => String(Math.round(value * 100) / 100);

/** What a figure is painted with for a mood: its tone, two steps darker, and the fixed ink and ivory. */
interface FigurePaint {
  readonly tone: string;
  readonly shade: string;
  readonly deep: string;
  readonly ink: string;
  readonly ivory: string;
}

function paintOf(mood: SlimeMood): FigurePaint {
  const tone = toneHexOf(mood);
  return {
    tone,
    shade: mixHex(tone, "#000000", 0.14),
    deep: mixHex(tone, "#000000", 0.26),
    ink: SLIME_PALETTE.ink,
    ivory: SLIME_PALETTE.ivory,
  };
}

/** One part of a body, named so a frame never re-keys its drawing. */
interface FigurePart {
  readonly id: string;
  readonly d: string;
  /** A turn about the root the part leans on, for the parts that follow the sway. */
  readonly transform?: string;
  /** True when the part is filled with the deeper tone (the screen of the robot). */
  readonly deep?: boolean;
  /** True when the part is a line of the tone over ink (the tail of the cat). */
  readonly stroked?: boolean;
}

/** Where a body stands for one frame, in the coordinates of the square, y down. */
interface FigureShape {
  readonly baseY: number;
  readonly body: string;
  /** What stands behind the body: the tail of the cat, the cups of the robot. */
  readonly behind: readonly FigurePart[];
  /** What stands on the body, leaning with the sway: the ears, the antenna ball. */
  readonly crown: readonly FigurePart[];
  /** What is painted inside the crown. */
  readonly insets: readonly FigurePart[];
  /** Lines of ink: the whiskers, the stem of the antenna. */
  readonly lines: string | null;
  /** What is drawn over the body: the feet, the screen of the robot. */
  readonly over: readonly FigurePart[];
  readonly screenFace: boolean;
}

/** The droplet the body of the Slime is, round at its foot and drawn to a tip at its top. The foot
 * is wide and the curve swells out at once, as the body of its model does: at the first numbers it
 * stood a fifth narrower, a teardrop on a narrow foot (measured on the real surface). */
function droplet(cx: number, ground: number, rx: number, ry: number): { d: string; baseY: number } {
  const top = ground - ry * 2.1;
  const baseY = ground;
  return {
    baseY,
    d:
      `M${n(cx - rx * 0.7)} ${n(baseY - 2)}` +
      `C${n(cx - rx * 1.05)} ${n(baseY - 8)} ${n(cx - rx * 0.95)} ${n(top + 6)} ${n(cx)} ${n(top)}` +
      `C${n(cx + rx * 0.95)} ${n(top + 6)} ${n(cx + rx * 1.05)} ${n(baseY - 8)} ${n(cx + rx * 0.7)} ${n(baseY - 2)}` +
      `C${n(cx + rx * 0.3)} ${n(baseY)} ${n(cx - rx * 0.3)} ${n(baseY)} ${n(cx - rx * 0.7)} ${n(baseY - 2)}Z`,
  };
}

/** An ellipse as a path of two arcs. */
function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  return `M${n(cx - rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(cx + rx)} ${n(cy)}A${n(rx)} ${n(ry)} 0 1 1 ${n(cx - rx)} ${n(cy)}Z`;
}

/** A rounded rectangle, by its corner radius. */
function roundRect(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height / 2);
  return (
    `M${n(x + r)} ${n(y)}H${n(x + width - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + width)} ${n(y + r)}` +
    `V${n(y + height - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + width - r)} ${n(y + height)}` +
    `H${n(x + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + height - r)}V${n(y + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}Z`
  );
}

/** An ear with a rounded tip, from its outer corner on the head to its inner one. */
function ear(
  outer: readonly [number, number],
  tip: readonly [number, number],
  inner: readonly [number, number],
): string {
  return `M${n(outer[0])} ${n(outer[1])}Q${n(tip[0])} ${n(tip[1])} ${n(inner[0])} ${n(inner[1])}Z`;
}

const GROUND = 94;

/** The points the orb is closed from, around its centre; one cubic of the curve each. */
export const ORB_POINTS = 36;
/** The centre of the orb: the face sits in it, the eyes above and the mouth under. */
const ORB_CENTRE: readonly [number, number] = [64, 66];
const ORB_RADIUS = 30;

/** The wave an outline wears in a mood: its height in points, its lobes, and how fast they travel,
 * as a multiple of the phase of the mouths. */
interface OutlineWave {
  readonly amplitude: number;
  readonly lobes: number;
  readonly speed: number;
}

/** The wave of the orb in a mood. A voice heard swells it and lifts five soft lobes with the
 * level; speaking waves on its own, thinking in a slow low one, an error shakes, and rest is a
 * circle. Four lobes of seven points read as a flower on a render: the lobes stay low and many. */
function orbWaveOf(mood: SlimeMood, level: number, still: boolean): OutlineWave {
  if (still) return { amplitude: 0, lobes: 0, speed: 0 };
  switch (mood) {
    case "listening":
      return { amplitude: 4 * level, lobes: 5, speed: 2.1 };
    case "speaking":
      return { amplitude: 3, lobes: 5, speed: 1.9 };
    case "thinking":
      return { amplitude: 2, lobes: 2, speed: 0.35 };
    case "error":
      return { amplitude: 2, lobes: 7, speed: 3 };
    case "needs_approval":
    case "working":
      return { amplitude: 1.5, lobes: 3, speed: 0.8 };
    default:
      return { amplitude: 0, lobes: 0, speed: 0 };
  }
}

/**
 * The outline of the orb for one frame, pure so a test reads its radii: `breathe` widens it as the
 * other bodies, it is smaller in standby, and a voice swells it, under five lobes or whole under
 * Reduce Motion. Its farthest point stays inside the hearing ring.
 */
export function orbOutlineOf(
  voice: FigureVoice | null,
  breathe: number,
): ReadonlyArray<readonly [number, number]> {
  const mood = voice?.mood ?? "idle";
  const level = Math.min(1, Math.max(0, voice?.level ?? 0));
  const phase = voice?.phase ?? 0;
  const still = voice?.still ?? true;
  const wave = orbWaveOf(mood, level, still);
  const swell = mood === "listening" ? (still ? 3.6 : 2.5) * level : 0;
  const rest = ORB_RADIUS * (mood === "standby" ? 0.86 : 1) + breathe * 0.4 + swell;
  // Speaking carries a second, slower wave under the first, as a voice does.
  const under = mood === "speaking" && !still ? 1.5 : 0;
  const points: Array<readonly [number, number]> = [];
  for (let index = 0; index < ORB_POINTS; index += 1) {
    const angle = (index / ORB_POINTS) * Math.PI * 2;
    const radius =
      rest +
      wave.amplitude * Math.sin(wave.lobes * angle + phase * wave.speed) +
      under * Math.sin(3 * angle - phase * 1.3);
    points.push([
      ORB_CENTRE[0] + Math.cos(angle) * radius,
      ORB_CENTRE[1] + Math.sin(angle) * radius,
    ]);
  }
  return points;
}

/** A closed curve through points, a cubic between each two that follows the Catmull-Rom spline:
 * the curve passes through every point and bends nowhere else. */
function closedCurve(points: ReadonlyArray<readonly [number, number]>): string {
  const count = points.length;
  let d = `M${n(points[0]![0])} ${n(points[0]![1])}`;
  for (let index = 0; index < count; index += 1) {
    const before = points[(index - 1 + count) % count]!;
    const from = points[index % count]!;
    const to = points[(index + 1) % count]!;
    const after = points[(index + 2) % count]!;
    d +=
      `C${n(from[0] + (to[0] - before[0]) / 6)} ${n(from[1] + (to[1] - before[1]) / 6)}` +
      ` ${n(to[0] - (after[0] - from[0]) / 6)} ${n(to[1] - (after[1] - from[1]) / 6)}` +
      ` ${n(to[0])} ${n(to[1])}`;
  }
  return `${d}Z`;
}

/** The shapes of the six drawn avatars, for one frame. `breathe` widens the body, `sway` leans
 * the parts that follow it, from -1 to 1. The orb alone reads `voice`, for its outline. */
export function figureShapeOf(
  id: AvatarId,
  breathe: number,
  sway: number,
  voice: FigureVoice | null = null,
): FigureShape {
  const cx = 64;
  if (id === "orb") {
    return {
      baseY: GROUND,
      body: closedCurve(orbOutlineOf(voice, breathe)),
      behind: [],
      crown: [],
      insets: [],
      lines: null,
      over: [],
      screenFace: false,
    };
  }
  if (id === "cat") {
    const body = droplet(cx, GROUND, 34 + breathe * 0.45, 27 - breathe * 0.25);
    const ears = ([-1, 1] as const).map((side) => {
      const rootX = cx + side * 14;
      const lean = sway * 9 * side;
      return {
        id: side === -1 ? "earLeft" : "earRight",
        d: ear([rootX - side * 6, 44], [rootX - side * 3, 26], [rootX + side * 5, 46]),
        transform: `rotate(${n(lean)} ${n(rootX)} 46)`,
      };
    });
    const innerEars = ([-1, 1] as const).map((side) => {
      const rootX = cx + side * 14;
      const lean = sway * 9 * side;
      return {
        id: side === -1 ? "earLeftInner" : "earRightInner",
        d: ear([rootX - side * 3.6, 44], [rootX - side * 2.6, 31], [rootX + side * 2.6, 46]),
        transform: `rotate(${n(lean)} ${n(rootX)} 46)`,
      };
    });
    const tail =
      `M${n(cx + 18)} ${n(GROUND - 2)}` +
      `Q${n(cx + 42 + sway * 3)} ${n(GROUND - 14)} ${n(cx + 36 + sway * 4)} ${n(GROUND - 2 + sway * 5)}`;
    const whiskers = ([-1, 1] as const)
      .map(
        (side) =>
          `M${n(cx + side * 24)} ${n(58)}L${n(cx + side * 38)} ${n(55)}M${n(cx + side * 24)} ${n(62)}L${n(cx + side * 38)} ${n(63)}`,
      )
      .join("");
    return {
      baseY: body.baseY,
      body: body.d,
      behind: [{ id: "tail", d: tail, stroked: true }],
      crown: ears,
      insets: innerEars,
      lines: whiskers,
      over: [
        { id: "footLeft", d: ellipse(cx - 13, GROUND - 2, 7.5, 3.5) },
        { id: "footRight", d: ellipse(cx + 13, GROUND - 2, 7.5, 3.5) },
      ],
      screenFace: false,
    };
  }
  if (id === "bunny") {
    const body = droplet(cx, GROUND, 31 + breathe * 0.4, 26 - breathe * 0.25);
    const ears = ([-1, 1] as const).map((side) => ({
      id: side === -1 ? "earLeft" : "earRight",
      d: roundRect(-4.5, -34, 9, 34, 4.5),
      transform: `translate(${n(cx + side * 7)} ${n(38)}) rotate(${n(side * (-8 + sway * 14))})`,
    }));
    const insets = ([-1, 1] as const).map((side) => ({
      id: side === -1 ? "earLeftInner" : "earRightInner",
      d: roundRect(-2, -26, 4, 26, 2),
      transform: `translate(${n(cx + side * 7)} ${n(38)}) rotate(${n(side * (-8 + sway * 14))})`,
    }));
    return {
      baseY: body.baseY,
      body: body.d,
      behind: [],
      crown: ears,
      insets,
      lines: null,
      over: [
        { id: "footLeft", d: ellipse(cx - 11, GROUND - 2, 7, 3.5) },
        { id: "footRight", d: ellipse(cx + 11, GROUND - 2, 7, 3.5) },
      ],
      screenFace: false,
    };
  }
  if (id === "robot") {
    const width = 56 + breathe * 0.8;
    const height = 52 - breathe * 0.4;
    const x = cx - width / 2;
    const y = GROUND - height;
    const lean = sway * 4;
    return {
      baseY: GROUND,
      body: roundRect(x, y, width, height, 14),
      behind: [
        { id: "cupLeft", d: roundRect(x - 8, 62, 8, 20, 3.5) },
        { id: "cupRight", d: roundRect(x + width, 62, 8, 20, 3.5) },
      ],
      crown: [{ id: "antenna", d: ellipse(cx + lean - 4.5, 22, 4.5, 4.5) }],
      insets: [],
      lines: `M${n(cx)} ${n(y + height - 2)}L${n(cx + lean)} ${n(26)}`,
      over: [{ id: "screen", d: roundRect(cx - 20, 56, 40, 26, 8), deep: true }],
      screenFace: true,
    };
  }
  if (id === "ghost") {
    const rx = 30 + breathe * 0.45;
    const shoulder = 62;
    const top = 31 - breathe * 0.25;
    const hemY = 88;
    const k = 0.5523;
    let d =
      `M${n(cx - rx)} ${n(hemY)}L${n(cx - rx)} ${n(shoulder)}` +
      `C${n(cx - rx)} ${n(shoulder - (shoulder - top) * k)} ${n(cx - rx * k)} ${n(top)} ${n(cx)} ${n(top)}` +
      `C${n(cx + rx * k)} ${n(top)} ${n(cx + rx)} ${n(shoulder - (shoulder - top) * k)} ${n(cx + rx)} ${n(shoulder)}` +
      `L${n(cx + rx)} ${n(hemY)}`;
    const step = rx / 2;
    for (let index = 0; index < 4; index += 1) {
      const from = cx + rx - step * index;
      const depth = 5 + sway * 2.5 * (index % 2 === 0 ? 1 : -1);
      d += `Q${n(from - step / 2)} ${n(hemY + depth)} ${n(from - step)} ${n(hemY)}`;
    }
    return {
      baseY: GROUND,
      body: `${d}Z`,
      behind: [],
      crown: [],
      insets: [],
      lines: null,
      over: [],
      screenFace: false,
    };
  }
  const body = droplet(cx, GROUND, 36 + breathe * 0.45, 29 - breathe * 0.25);
  return {
    baseY: body.baseY,
    body: body.d,
    behind: [],
    crown: [],
    insets: [],
    lines: null,
    over: [],
    screenFace: false,
  };
}

/** How tall an open eye stands for a face and a mood, in points. */
function eyeHeightOf(face: ChibiFrame["face"], mood: SlimeMood): number {
  if (face === "wide") return 5.3;
  if (mood === "working") return 3.2;
  return 4.2;
}

/** The mouth of a mood, or of a gesture, under the eyes. */
function Mouth({
  shape,
  paint,
  mood,
  face,
  look,
  phase,
}: {
  shape: FigureShape;
  paint: FigurePaint;
  mood: SlimeMood;
  face: ChibiFrame["face"];
  look: number;
  phase: number;
}) {
  const cx = 64;
  const mouthX = cx + look * 3.5;
  const mouthY = 74;
  // On the screen of the robot the face is drawn in ivory; elsewhere in ink.
  const ink = shape.screenFace ? paint.ivory : paint.ink;
  const line = {
    fill: "none" as const,
    stroke: ink,
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  let mouth: ReactNode;
  if (face === "happy") {
    mouth = (
      <Path
        d={`M${n(mouthX - 6.5)} ${n(mouthY - 2.5)}A6.5 6.5 0 0 0 ${n(mouthX + 6.5)} ${n(mouthY - 2.5)}Z`}
        fill={ink}
      />
    );
  } else if (face === "wide") {
    mouth = <Ellipse cx={n(mouthX)} cy={n(mouthY)} rx={4.6} ry={4.6} {...line} />;
  } else if (face === "squint") {
    mouth = <Ellipse cx={n(mouthX)} cy={n(mouthY)} rx={4} ry={2.2} fill={ink} />;
  } else if (face === "mood" && mood === "listening") {
    // The ear is open: the mouth is a little open too.
    mouth = <Ellipse cx={n(mouthX)} cy={n(mouthY)} rx={3.7} ry={2.5} fill={ink} />;
  } else if (face === "mood" && mood === "speaking") {
    // Three bars of an equaliser.
    mouth = (
      <G>
        {[-1, 0, 1].map((bar) => {
          const height = 4 + Math.abs(Math.sin(phase * 1.9 + bar * 1.1)) * 7.5;
          return (
            <Rect
              key={bar}
              x={n(mouthX + bar * 5.2 - 1.3)}
              y={n(mouthY - height / 2)}
              width={2.6}
              height={n(height)}
              fill={ink}
            />
          );
        })}
      </G>
    );
  } else if (face === "mood" && mood === "thinking") {
    // Three dots bobbing for a mouth.
    mouth = (
      <G>
        {[-1, 0, 1].map((step) => {
          const lift = Math.sin(phase * 1.6 - step * 0.9) * 2;
          return (
            <Circle key={step} cx={n(mouthX + step * 6)} cy={n(mouthY + lift)} r={1.8} fill={ink} />
          );
        })}
      </G>
    );
  } else if (face === "mood" && mood === "working") {
    // A focused line, and under it the dots that say the work moves on. The screen counts y
    // downwards, so "under" is a greater y; above the head they read as a thought.
    const lap = (((phase % 6) + 6) % 6) / 6;
    const active = Math.floor(lap * 3) % 3;
    mouth = (
      <G>
        <Line x1={n(mouthX - 5.5)} y1={n(mouthY)} x2={n(mouthX + 5.5)} y2={n(mouthY)} {...line} />
        {[0, 1, 2].map((step) => (
          <Circle
            key={step}
            cx={n(mouthX - 7 + step * 6)}
            cy={n(mouthY + 11.3)}
            r={1.4}
            fill={ink}
            fillOpacity={step === active ? 0.9 : 0.28}
          />
        ))}
      </G>
    );
  } else if (face === "mood" && mood === "needs_approval") {
    mouth = <Ellipse cx={n(mouthX)} cy={n(mouthY)} rx={3.5} ry={3.5} {...line} />;
  } else if (face === "mood" && mood === "error") {
    mouth = (
      <Path
        d={`M${n(mouthX - 6)} ${n(mouthY + 2)}Q${n(mouthX)} ${n(mouthY - 3)} ${n(mouthX + 6)} ${n(mouthY + 2)}`}
        {...line}
      />
    );
  } else {
    // At rest: a soft line of a smile. The screen counts y downwards, so the control point of the
    // curve stands below the ends; above them it drew a frown at rest (seen on the real surface).
    mouth = (
      <Path
        d={`M${n(mouthX - 6)} ${n(mouthY)}Q${n(mouthX)} ${n(mouthY + 5)} ${n(mouthX + 6)} ${n(mouthY)}`}
        {...line}
      />
    );
  }

  return <G>{mouth}</G>;
}

/** The face of a mood, or of a gesture, over the body. */
function Face({
  shape,
  paint,
  mood,
  face,
  lid,
  blink,
  look,
  phase,
}: {
  shape: FigureShape;
  paint: FigurePaint;
  mood: SlimeMood;
  face: ChibiFrame["face"];
  lid: number;
  blink: number;
  look: number;
  phase: number;
}) {
  const cx = 64;
  const eyeY = 60;
  const turn = look * 3.5;
  const eyes = [cx - 11 + turn, cx + 11 + turn];
  // On the screen of the robot the face is drawn in ivory; elsewhere in ink.
  const ink = shape.screenFace ? paint.ivory : paint.ink;
  const line = {
    fill: "none" as const,
    stroke: ink,
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  const wide = face === "wide";
  const eyeRx = wide ? 4.3 : 3.4;
  // The eye is shut by the blink or by the gesture, whichever closes it more.
  const open = 1 - Math.max(0, Math.min(1, Math.max(blink, lid)));
  const eyeRy = eyeHeightOf(face, mood) * open;
  const halfLid = face === "mood" && mood === "standby";
  const drawnEyes = ([-1, 1] as const).map((side) => {
    const eyeX = side === -1 ? eyes[0] : eyes[1];
    // An eye the shape of a rainbow: the happy face of a cheer, shut.
    if (face === "happy") {
      return (
        <Path
          key={`eye${side}`}
          d={`M${n(eyeX + 4.2)} ${n(eyeY + 2)}A4.2 4.2 0 0 0 ${n(eyeX - 4.2)} ${n(eyeY + 2)}`}
          {...line}
        />
      );
    }
    // An eye squeezed shut: a chevron turned outwards, its point away from the nose.
    if (face === "squint") {
      return (
        <Path
          key={`eye${side}`}
          d={`M${n(eyeX - side * 4)} ${n(eyeY - 3.5)}L${n(eyeX + side * 2.6)} ${n(eyeY)}L${n(eyeX - side * 4)} ${n(eyeY + 3.5)}`}
          {...line}
        />
      );
    }
    if (open <= 0.16) {
      return (
        <Line
          key={`eye${side}`}
          x1={n(eyeX - 4)}
          y1={n(eyeY)}
          x2={n(eyeX + 4)}
          y2={n(eyeY)}
          {...line}
        />
      );
    }
    // In standby the upper half of the eye alone: the lid is down.
    if (halfLid) {
      return (
        <Path
          key={`eye${side}`}
          d={`M${n(eyeX - eyeRx)} ${n(eyeY)}A${n(eyeRx)} ${n(eyeRx * 1.24)} 0 0 1 ${n(eyeX + eyeRx)} ${n(eyeY)}Z`}
          fill={ink}
        />
      );
    }
    // On the screen of the robot the eyes are bars of light.
    if (shape.screenFace) {
      return (
        <Rect
          key={`eye${side}`}
          x={n(eyeX - eyeRx)}
          y={n(eyeY - eyeRy)}
          width={n(eyeRx * 2)}
          height={n(eyeRy * 2)}
          rx={2.6}
          fill={ink}
        />
      );
    }
    return (
      <G key={`eye${side}`}>
        <Ellipse cx={n(eyeX)} cy={n(eyeY)} rx={eyeRx} ry={n(eyeRy)} fill={ink} />
        {/* A spark of ivory in the upper part of an eye wide open, as its model wears: without
            it the eyes are two flat ovals. */}
        {open > 0.5 ? (
          <Circle cx={n(eyeX - 0.5)} cy={n(eyeY - 2.1)} r={1.1} fill={paint.ivory} />
        ) : null}
      </G>
    );
  });

  return (
    <G>
      {drawnEyes}
      {face === "mood" && mood === "needs_approval" ? (
        // Brows raised at their inner ends, a plea: the owner must decide. On a screen that counts
        // y downwards the inner end is the higher one; the other way round read as anger.
        <G>
          <Line
            x1={n(eyes[0] - 4.5)}
            y1={52}
            x2={n(eyes[0] + 3.5)}
            y2={50}
            stroke={ink}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Line
            x1={n(eyes[1] + 4.5)}
            y1={52}
            x2={n(eyes[1] - 3.5)}
            y2={50}
            stroke={ink}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </G>
      ) : null}
      {face === "mood" && mood === "error" ? (
        // Worried brows, raised at their inner ends: a failure.
        <G>
          <Line
            x1={n(eyes[0] - 4.5)}
            y1={53}
            x2={n(eyes[0] + 4)}
            y2={51}
            stroke={ink}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Line
            x1={n(eyes[1] + 4.5)}
            y1={53}
            x2={n(eyes[1] - 4)}
            y2={51}
            stroke={ink}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </G>
      ) : null}
      <Mouth shape={shape} paint={paint} mood={mood} face={face} look={look} phase={phase} />
    </G>
  );
}

/** The body of a drawn avatar, stood in its pose: moved, then turned and scaled about its foot. */
function DrawnFigure({
  frame,
  shape,
  paint,
  mood,
}: {
  frame: ChibiFrame;
  shape: FigureShape;
  paint: FigurePaint;
  mood: SlimeMood;
}) {
  const { pose } = frame;
  const cx = 64;
  const baseY = shape.baseY;
  // Up is positive for dy, so the move reads backwards on the screen.
  const stand =
    `translate(${n(cx + pose.dx)} ${n(baseY - pose.dy)}) rotate(${n(-pose.rotate)})` +
    ` scale(${n(Math.max(0.02, pose.sx))} ${n(pose.sy)}) translate(${n(-cx)} ${n(-baseY)})`;
  const outlined = {
    fill: "none",
    stroke: paint.ink,
    strokeWidth: 2,
    strokeLinejoin: "round" as const,
  };
  const hidden = pose.sx < 0.35;
  return (
    <G transform={stand}>
      {shape.behind.map((part) =>
        part.stroked ? (
          <G key={part.id}>
            <Path
              d={part.d}
              fill="none"
              stroke={paint.ink}
              strokeWidth={8.5}
              strokeLinecap="round"
            />
            <Path
              d={part.d}
              fill="none"
              stroke={paint.tone}
              strokeWidth={4.5}
              strokeLinecap="round"
            />
          </G>
        ) : (
          <Path
            key={part.id}
            d={part.d}
            fill={paint.shade}
            stroke={paint.ink}
            strokeWidth={2}
            strokeLinejoin="round"
          />
        ),
      )}
      {shape.lines !== null && shape.screenFace ? (
        <Path
          d={shape.lines}
          fill="none"
          stroke={paint.ink}
          strokeWidth={2.5}
          strokeLinecap="round"
        />
      ) : null}
      {shape.crown.map((part) => (
        <Path key={`fill${part.id}`} d={part.d} transform={part.transform} fill={paint.tone} />
      ))}
      {shape.insets.map((part) => (
        <Path key={part.id} d={part.d} transform={part.transform} fill={paint.shade} />
      ))}
      {shape.crown.map((part) => (
        <Path key={`line${part.id}`} d={part.d} transform={part.transform} {...outlined} />
      ))}
      <Path
        d={shape.body}
        fill={paint.tone}
        stroke={paint.ink}
        strokeWidth={2}
        strokeLinejoin="round"
      />
      {/* One highlight of ivory, where the light falls. */}
      <Ellipse
        cx={0}
        cy={0}
        rx={7.5}
        ry={3}
        fill={paint.ivory}
        fillOpacity={0.26}
        transform={`translate(${n(51)} ${n(78)}) rotate(20)`}
      />
      {shape.over.map((part) =>
        part.deep ? (
          <Path key={part.id} d={part.d} fill={paint.deep} />
        ) : (
          <Path key={part.id} d={part.d} fill={paint.tone} stroke={paint.ink} strokeWidth={1.6} />
        ),
      )}
      {shape.lines !== null && !shape.screenFace ? (
        <Path
          d={shape.lines}
          fill="none"
          stroke={paint.ink}
          strokeWidth={1.3}
          strokeLinecap="round"
        />
      ) : null}
      {!hidden ? (
        <Face
          shape={shape}
          paint={paint}
          mood={mood}
          face={frame.face}
          lid={frame.pose.lid}
          blink={frame.blink}
          look={frame.pose.look}
          phase={frame.phase}
        />
      ) : null}
    </G>
  );
}

/** The filter reads its colours in sRGB: the tables of the registry are built on sRGB values, and
 * a renderer that linearises before the lookup would recolour darker than they say. The prop is
 * not in the types of react-native-svg, so the attribute rides on a spread. */
const SRGB_INTERPOLATION = { colorInterpolationFilters: "sRGB" } as const;

/** The recolour of a pack on web: the three weights that read the light of each pixel and lay the
 * ink, the tone and the ivory over it, and a last composite that keeps the alpha of the source, so
 * a transparent pixel of the sheet stays transparent. The filter is declared once by the figure
 * that uses it. */
function TintFilter({ id, mood }: { id: string; mood: SlimeMood }) {
  const tables = useMemo(() => avatarTint(mood), [mood]);
  return (
    <Defs>
      <Filter id={id} {...SRGB_INTERPOLATION}>
        <FeColorMatrix in="SourceGraphic" type="luminanceToAlpha" result="light" />
        <FeComponentTransfer in="light" result="inkWeight">
          <FeFuncA type="table" tableValues={tables.ink.join(" ")} />
        </FeComponentTransfer>
        <FeFlood floodColor={SLIME_PALETTE.ink} result="inkColour" />
        <FeComposite in="inkColour" in2="inkWeight" operator="in" result="inkLayer" />
        <FeComponentTransfer in="light" result="toneWeight">
          <FeFuncA type="table" tableValues={tables.tone.join(" ")} />
        </FeComponentTransfer>
        <FeFlood floodColor={toneHexOf(mood)} result="toneColour" />
        <FeComposite in="toneColour" in2="toneWeight" operator="in" result="toneLayer" />
        <FeComponentTransfer in="light" result="ivoryWeight">
          <FeFuncA type="table" tableValues={tables.ivory.join(" ")} />
        </FeComponentTransfer>
        <FeFlood floodColor={SLIME_PALETTE.ivory} result="ivoryColour" />
        <FeComposite in="ivoryColour" in2="ivoryWeight" operator="in" result="ivoryLayer" />
        <FeComposite
          in="inkLayer"
          in2="toneLayer"
          operator="arithmetic"
          k1={0}
          k2={1}
          k3={1}
          k4={0}
          result="lower"
        />
        <FeComposite
          in="lower"
          in2="ivoryLayer"
          operator="arithmetic"
          k1={0}
          k2={1}
          k3={1}
          k4={0}
          result="tinted"
        />
        {/* The tinted result keeps only what the sheet drew: its alpha is the mask, so the
           transparent pixels the sheets store stay transparent whatever their colour is. */}
        <FeComposite in="tinted" in2="SourceGraphic" operator="in" />
      </Filter>
    </Defs>
  );
}

/** The square the figure lives in, at the size it is shown at. */
const squareStyle = (size: number): ViewStyle => ({ width: size, height: size });

/** The svg of the recolour filter takes no room on the page. */
const HIDDEN_SVG_STYLE = { position: "absolute" } as ViewStyle;

/** The svg of the mark stands over the sprite of a pack. */
const OVERLAY_SVG_STYLE = { position: "absolute", top: 0, left: 0 } as ViewStyle;

/** The clipped box of one frame of a sheet, in the coordinates of the page. */
const sheetBoxStyle = (left: number, top: number, width: number, height: number): ViewStyle => ({
  position: "absolute",
  left,
  top,
  width,
  height,
  overflow: "hidden",
});

/** Where the whole sheet stands under the clip, and how it is drawn. */
const sheetPlacementStyle = (
  left: number,
  top: number,
  width: number,
  height: number,
  imageRendering: string | undefined,
  filter: string | undefined,
): ImageStyle =>
  ({
    position: "absolute",
    left,
    top,
    width,
    height,
    imageRendering,
    filter,
  }) as ImageStyle;

/** The frame of a sheet a pack shows: a clipped view with the sheet translated under it, the foot
 * of the character anchored where the registry says. On native the sheet keeps its own colours
 * (see the header): the recolour is a web-only filter. */
function PackFigure({
  avatarId,
  frame,
  size,
  filterId,
}: {
  avatarId: AvatarId;
  frame: ChibiFrame;
  size: number;
  filterId: string;
}) {
  const pack = packOf(avatarId);
  const shown = frame.pack;
  if (pack === null || shown === undefined || shown === null) return null;
  const sheet: AvatarSheet = shown.sheet;
  // The box is the cell of the sheet at its scale, and the sheet is drawn under the clip at that
  // same scale (seen wrong on the real surface before the placement was made pure).
  const place = packPlacement(sheet, shown.frame, shown.scale, size);
  const boxStyle = sheetBoxStyle(place.box.x, place.box.y, place.box.width, place.box.height);
  const sheetStyle = sheetPlacementStyle(
    place.sheet.x,
    place.sheet.y,
    place.sheet.width,
    place.sheet.height,
    // A pack in pixel art is drawn without smoothing, so that its pixels stay square.
    isWeb && pack.crisp ? "pixelated" : "auto",
    isWeb ? `url(#${filterId})` : undefined,
  );
  // The test id of the frame, as react-native-web reads data attributes.
  const dataProps = { dataSet: { chibiFrame: `${sheet.kind}:${shown.frame}` } } as object;
  return (
    <View style={boxStyle} {...dataProps}>
      <Image
        source={sheetSourceOf(avatarId as PackAvatarId, sheet.kind) as ImageSourcePropType}
        style={sheetStyle}
      />
    </View>
  );
}

/** The drawing of one frame: a drawn avatar in svg, or a pack in views with its mark over it. */
function FigureBody({
  avatar,
  mood,
  frame,
  size,
  filterId,
  voice,
}: {
  avatar: AvatarId;
  mood: SlimeMood;
  frame: ChibiFrame;
  size: number;
  filterId: string;
  voice: { readonly level: number; readonly still: boolean } | null;
}) {
  const paint = paintOf(mood);
  const shape =
    packOf(avatar) === null
      ? figureShapeOf(
          avatar,
          frame.breathe,
          frame.pose.sway,
          // The orb alone reads the voice, on the clock of the mouths.
          avatar === "orb" && voice !== null
            ? { level: voice.level, still: voice.still, mood, phase: frame.phase }
            : null,
        )
      : null;
  const mark = (
    <ChibiMark
      mark={frame.mark}
      frame={markFrameOf(frame.mark, frame.markAt)}
      anchor={markAnchorOf(avatar)}
      testID={`slime-mark-${frame.mark}`}
    />
  );
  if (shape !== null) {
    return (
      <Svg viewBox={`0 0 ${CHIBI_SQUARE} ${CHIBI_SQUARE}`} width={size} height={size}>
        <DrawnFigure frame={frame} shape={shape} paint={paint} mood={mood} />
        {mark}
      </Svg>
    );
  }
  return (
    <View style={squareStyle(size)}>
      {isWeb ? (
        <Svg width={0} height={0} style={HIDDEN_SVG_STYLE}>
          <TintFilter id={filterId} mood={mood} />
        </Svg>
      ) : null}
      <PackFigure avatarId={avatar} frame={frame} size={size} filterId={filterId} />
      <Svg
        viewBox={`0 0 ${CHIBI_SQUARE} ${CHIBI_SQUARE}`}
        width={size}
        height={size}
        style={OVERLAY_SVG_STYLE as never}
      >
        {mark}
      </Svg>
    </View>
  );
}

/** Whether something moves at this moment and the figure must read its clock again: a pack always
 * loops, a drawn one breathes at work, moves its mouth, wears the letters of sleep, blinks or
 * plays a gesture, and the orb waves while it listens, asks or fails. Never under Reduce Motion. */
function figureAnimates(
  avatar: AvatarId,
  mood: SlimeMood,
  now: number,
  gesture: ChibiFigureProps["gesture"] | undefined,
  blinkAt: number | null,
  reduceMotion: boolean,
): boolean {
  if (reduceMotion) return false;
  const busy = mood === "working" || mood === "thinking" || mood === "speaking";
  const loops = packOf(avatar) !== null || mood === "standby";
  const waves =
    avatar === "orb" && (mood === "listening" || mood === "needs_approval" || mood === "error");
  const gestureRunning =
    gesture != null && (now - gesture.startedAt) / 1000 < clipSecondsOf(avatar, gesture.clip);
  const blinkRunning = blinkAt !== null && now - blinkAt < 130;
  return loops || busy || waves || gestureRunning || blinkRunning;
}

/** What the figure draws, from the props it was given and the moment its clock tells. */
export function ChibiFigure({
  avatar,
  mood,
  size = 56,
  clock = wallClock,
  gesture = null,
  blinkAt = null,
  reduceMotion = false,
  voice = null,
  testID,
}: ChibiFigureProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const filterId = `chibi-tint-${uid}`;
  // The moment the mood began, and the scale shown just before the current sheet took its place:
  // a sheet takes its size from the one shown before it, over 150 ms.
  const start = useRef<{ mood: SlimeMood; at: number; from: number | undefined }>({
    mood,
    at: clock.now(),
    from: undefined,
  });
  const scaleShown = useRef<number | undefined>(undefined);
  if (start.current.mood !== mood) {
    start.current = { mood, at: clock.now(), from: scaleShown.current };
  }
  const [now, setNow] = useState(() => clock.now());
  const animating = figureAnimates(avatar, mood, now, gesture, blinkAt, reduceMotion);

  useEffect(() => {
    if (!animating) return;
    const timer = setInterval(() => {
      setNow(clock.now());
    }, CHIBI_FRAME_MS);
    return () => clearInterval(timer);
  }, [animating, clock]);

  const gestureRunning =
    gesture !== null &&
    !reduceMotion &&
    (now - gesture.startedAt) / 1000 < clipSecondsOf(avatar, gesture.clip) + AVATAR_ZOOM_SECONDS;
  const frame = chibiFrameOf({
    avatar,
    mood,
    now,
    moodSince: start.current.at,
    // The gesture stays named through the zoom back to the sheet of the mood, so the frame can
    // carry the sheet from the size the clip stood at over the same 150 ms.
    gesture: gestureRunning ? gesture : null,
    blinkAt,
    reduceMotion,
    fromScale: start.current.from,
  });
  scaleShown.current = frame.pack?.scale;

  return (
    <View testID={testID} style={squareStyle(size)}>
      <FigureBody
        avatar={avatar}
        mood={mood}
        frame={frame}
        size={size}
        filterId={filterId}
        voice={voice}
      />
    </View>
  );
}
