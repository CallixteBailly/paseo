import { Circle, Ellipse, G, Path, Rect } from "react-native-svg";
import {
  AVATAR_MARK,
  type AvatarMark,
  type AvatarMarkFrame,
} from "@getpaseo/protocol/slime/chibis";
import { SLIME_PALETTE } from "@getpaseo/protocol/slime/chibis";

/**
 * The mark a figure wears over its sprite to say its state, on the upper right of its head: a
 * bubble of ivory closed by ink, with the sign it holds, or the three letters of sleep. The
 * geometry comes from the registry, counted from the anchor of the avatar, y up: the group is
 * turned over once, so the numbers below are the registry's own. Every move lasts 150 ms; under
 * Reduce Motion the frame given here is the still one.
 */

const n = (value: number): string => String(Math.round(value * 100) / 100);

export interface ChibiMarkProps {
  readonly mark: AvatarMark;
  readonly frame: AvatarMarkFrame;
  /** The centre of the mark, in the square of 128 points, y up. */
  readonly anchor: readonly [number, number];
  readonly testID?: string;
}

/** A point of the bubble at an angle in degrees, counted from its centre, y up. */
function onBubble(x: number, y: number, degrees: number): [number, number] {
  const radians = (degrees * Math.PI) / 180;
  return [
    x + AVATAR_MARK.bubble.rx * Math.cos(radians),
    y + AVATAR_MARK.bubble.ry * Math.sin(radians),
  ];
}

/** A Z of sleep, as three strokes: the top bar, the slant, the bottom bar. */
function letterZ(x: number, y: number, size: number): string {
  const half = (size * AVATAR_MARK.sleep.width) / 2;
  return (
    `M${n(x - half)} ${n(y + size / 2)}L${n(x + half)} ${n(y + size / 2)}` +
    `L${n(x - half)} ${n(y - size / 2)}L${n(x + half)} ${n(y - size / 2)}`
  );
}

export function ChibiMark({ mark, frame, anchor, testID }: ChibiMarkProps) {
  if (mark === "none" || !frame.shown) return null;
  const [x, bottom] = anchor;
  const y = bottom + frame.lift;
  const bubble = AVATAR_MARK.bubble;
  const edge = {
    fill: SLIME_PALETTE.ivory,
    stroke: SLIME_PALETTE.ink,
    strokeWidth: bubble.stroke,
    strokeLinejoin: "round" as const,
  };
  const stroke = {
    fill: "none",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  if (mark === "sleep") {
    return (
      <G transform="translate(0 128) scale(1 -1)" testID={testID}>
        {frame.letters.map(
          (letter) =>
            letter.alpha > 0.01 && (
              <G key={`sleep${letter.x}`} opacity={n(letter.alpha)}>
                {/* A halo of ivory under the letter: it reads on a sprite of any colour. */}
                <Path
                  d={letterZ(x + letter.x, bottom + letter.y, letter.size)}
                  {...stroke}
                  stroke={SLIME_PALETTE.ivory}
                  strokeWidth={n(letter.size * AVATAR_MARK.sleep.stroke + 2.4)}
                />
                <Path
                  d={letterZ(x + letter.x, bottom + letter.y, letter.size)}
                  {...stroke}
                  stroke={SLIME_PALETTE.ink}
                  strokeWidth={n(letter.size * AVATAR_MARK.sleep.stroke)}
                />
              </G>
            ),
        )}
      </G>
    );
  }

  // The bubble and the tail of a word are one outline: from one side of the tail, round the
  // bubble, to its tip. A thought is an open bubble with two circles trailing towards the head.
  const [fromX, fromY] = onBubble(x, y, AVATAR_MARK.tail.from);
  const [toX, toY] = onBubble(x, y, AVATAR_MARK.tail.to);
  const [tipX, tipY] = AVATAR_MARK.tail.tip;
  const { ask, error } = AVATAR_MARK;
  const [arcX, arcY, arcRadius] = ask.arc;

  return (
    <G transform="translate(0 128) scale(1 -1)" testID={testID}>
      {mark === "think" ? (
        <>
          <Ellipse cx={n(x)} cy={n(y)} rx={bubble.rx} ry={bubble.ry} {...edge} />
          {AVATAR_MARK.trail.map((seat) => (
            <Circle
              key={`trail${seat.x}`}
              cx={n(x + seat.x)}
              cy={n(y + seat.y)}
              r={seat.r}
              {...edge}
              strokeWidth={AVATAR_MARK.trailStroke}
            />
          ))}
        </>
      ) : (
        <Path
          d={`M${n(fromX)} ${n(fromY)}A${n(bubble.rx)} ${n(bubble.ry)} 0 1 1 ${n(toX)} ${n(toY)}L${n(x + tipX)} ${n(y + tipY)}Z`}
          {...edge}
        />
      )}
      {mark === "think" &&
        [0, 1, 2].map((position) => (
          <Circle
            key={`thinkDot${position}`}
            cx={n(x + (position - 1) * AVATAR_MARK.dots.span)}
            cy={n(y)}
            r={AVATAR_MARK.dots.radius}
            fill={SLIME_PALETTE.ink}
            opacity={n(frame.dots[position])}
          />
        ))}
      {mark === "speak" &&
        [0, 1, 2].map((position) => (
          <Rect
            key={`speakBar${position}`}
            x={n(x + (position - 1) * AVATAR_MARK.bars.span - AVATAR_MARK.bars.width / 2)}
            y={n(y - frame.bars[position] / 2)}
            width={AVATAR_MARK.bars.width}
            height={n(frame.bars[position])}
            rx={1.2}
            fill={SLIME_PALETTE.ink}
          />
        ))}
      {mark === "ask" && (
        <>
          {/* The hook: an arc over the top and down the right side, curling back to the stem. */}
          <Path
            d={`M${n(x + arcX + arcRadius * Math.cos((ask.from * Math.PI) / 180))} ${n(y + arcY + arcRadius * Math.sin((ask.from * Math.PI) / 180))}A${n(arcRadius)} ${n(arcRadius)} 0 1 0 ${n(x + arcX + arcRadius * Math.cos((ask.to * Math.PI) / 180))} ${n(y + arcY + arcRadius * Math.sin((ask.to * Math.PI) / 180))}L${n(x + ask.stem[0])} ${n(y + ask.stem[1])}`}
            {...stroke}
            stroke={SLIME_PALETTE.ink}
            strokeWidth={ask.stroke}
          />
          <Circle
            cx={n(x + ask.dot[0])}
            cy={n(y + ask.dot[1])}
            r={ask.radius}
            fill={SLIME_PALETTE.ink}
          />
        </>
      )}
      {mark === "error" && (
        <>
          <Path
            d={`M${n(x + error.stem[0][0])} ${n(y + error.stem[0][1])}L${n(x + error.stem[1][0])} ${n(y + error.stem[1][1])}`}
            {...stroke}
            stroke={SLIME_PALETTE.ink}
            strokeWidth={error.stroke}
          />
          <Circle
            cx={n(x + error.dot[0])}
            cy={n(y + error.dot[1])}
            r={error.radius}
            fill={SLIME_PALETTE.ink}
          />
        </>
      )}
    </G>
  );
}
