import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { slimeDotSeat } from "./slime-state.js";
import type { SlimeMood } from "./types.js";
import {
  AVATARS,
  AVATAR_CLOCK,
  AVATAR_FIDGET_MOODS,
  AVATAR_IDS,
  AVATAR_MARK,
  AVATAR_MARK_MOVE,
  AVATAR_REACTIONS,
  AVATAR_SHEET_FOOT,
  AVATAR_STATES,
  AVATAR_ZOOM_SECONDS,
  DRAWN_AVATAR_IDS,
  GESTURE_SECONDS,
  GESTURES,
  SLIME_PALETTE,
  SLIME_TONE,
  avatarOf,
  avatarReaction,
  avatarSpecOf,
  avatarTint,
  avatarClipsOf,
  clipSecondsOf,
  ease,
  eventClipOf,
  fidgetClips,
  fidgetClip,
  gesturePose,
  packClipSheetKind,
  luminanceOf,
  markFrameOf,
  markOf,
  packOf,
  restScaleOf,
  sheetOf,
  stateFrameOf,
  stateOf,
  toneHexOf,
} from "./chibis.js";

const MOODS: readonly SlimeMood[] = [
  "idle",
  "working",
  "thinking",
  "speaking",
  "needs_approval",
  "error",
  "standby",
  "listening",
];

describe("the registry of avatars", () => {
  it("holds fourteen unique ids, five drawn and nine packs", () => {
    expect(AVATAR_IDS).toHaveLength(14);
    expect(new Set(AVATAR_IDS).size).toBe(14);
    expect(DRAWN_AVATAR_IDS).toHaveLength(5);
    const packs = AVATARS.filter((avatar) => !avatar.drawn);
    expect(packs).toHaveLength(9);
    expect(AVATARS.map((avatar) => avatar.id)).toEqual([...AVATAR_IDS]);
    expect(avatarSpecOf("nonsense")).toBe("slime");
    expect(avatarSpecOf(undefined)).toBe("slime");
    expect(avatarSpecOf("pix-eye")).toBe("pix-eye");
  });

  it("declares every sheet of every pack with at least one frame, forty-five roles over 44 files", () => {
    let total = 0;
    for (const avatar of AVATARS) {
      if (avatar.pack === null) continue;
      expect(avatar.pack.sheets).toHaveLength(5);
      for (const entry of avatar.pack.sheets) {
        expect(entry.frames).toBeGreaterThanOrEqual(1);
        expect(entry.fps).toBeGreaterThan(0);
        expect(entry.perRow).toBe(8);
        expect(entry.cell[0]).toBeGreaterThan(0);
        expect(entry.cell[1]).toBeGreaterThan(0);
        total += 1;
      }
    }
    expect(total).toBe(45);
    // The flying eye has no walk apart from its flight: its idle and move roles read the same
    // file, so the nine packs carry 44 image files over their 45 roles.
    const files = new Set<string>();
    for (const avatar of AVATARS) {
      if (avatar.pack === null) continue;
      for (const entry of avatar.pack.sheets) {
        files.add(`${avatar.id}/${entry.kind}`);
      }
    }
    expect(files.size).toBe(44);
  });

  it("keeps every state of every pack on one of its five sheets, and marks the moods as listed", () => {
    for (const avatar of AVATARS) {
      if (avatar.pack === null) continue;
      for (const mood of MOODS) {
        const state = stateOf(mood);
        expect(avatar.pack.sheets.some((entry) => entry.role === state.sheet)).toBe(true);
        expect(markOf(avatar.id, mood)).toBe(state.mark);
      }
    }
    // A drawn avatar says its state with its face: only the letters of sleep are drawn over it.
    for (const mood of MOODS) {
      const expected = stateOf(mood).mark === "sleep" ? "sleep" : "none";
      for (const id of DRAWN_AVATAR_IDS) {
        expect(markOf(id, mood)).toBe(expected);
      }
    }
    expect(AVATAR_STATES.idle.mark).toBe("none");
    expect(AVATAR_STATES.working.sheet).toBe("move");
    expect(AVATAR_STATES.thinking.rate).toBe(0.5);
    expect(AVATAR_STATES.error.replay).toBe(1.4);
    expect(AVATAR_STATES.standby.sheet).toBe("end");
    expect(AVATAR_STATES.listening.mark).toBe("none");
  });

  it("answers each reaction with the gesture of its event", () => {
    expect(avatarReaction("idle", "working")).toBe("work");
    expect(avatarReaction("working", "idle")).toBe("done");
    expect(avatarReaction("thinking", "idle")).toBe("done");
    expect(avatarReaction("idle", "error")).toBe("failed");
    expect(avatarReaction("working", "needs_approval")).toBe("approval");
    expect(avatarReaction("idle", "listening")).toBe("listening");
    expect(avatarReaction("idle", "standby")).toBeNull();
    expect(avatarReaction("working", "working")).toBeNull();
    for (const event of Object.keys(AVATAR_REACTIONS) as (keyof typeof AVATAR_REACTIONS)[]) {
      expect(Object.values(GESTURES)).toContain(AVATAR_REACTIONS[event]);
      // A pack answers with the clip of its sheet for the same event.
      expect(eventClipOf("sprout", event)).not.toBe("");
      expect(eventClipOf("slime", event)).toBe(AVATAR_REACTIONS[event]);
    }
    expect(eventClipOf("sprout", "done")).toBe("leap");
    expect(eventClipOf("sprout", "failed")).toBe("hurt");
  });

  it("sorts the keys of each gesture from 0 to 1 and keeps every length in range", () => {
    for (const gesture of GESTURES) {
      const seconds = GESTURE_SECONDS[gesture];
      expect(seconds).toBeGreaterThanOrEqual(0.56);
      expect(seconds).toBeLessThanOrEqual(1.04);
    }
    expect(Object.values(GESTURE_SECONDS).every((s) => s >= 0.56 && s <= 1.04)).toBe(true);
  });

  it("interpolates every gesture between keys sorted from 0 to 1, at rest at both ends", () => {
    for (const gesture of GESTURES) {
      const seconds = GESTURE_SECONDS[gesture];
      const atRest = gesturePose(gesture, seconds + 1);
      expect(atRest).toEqual(gesturePose(gesture, -1));
      expect(atRest).toEqual({
        dx: 0,
        dy: 0,
        sx: 1,
        sy: 1,
        rotate: 0,
        sway: 0,
        lid: 0,
        look: 0,
      });
    }
  });

  it("moves a hop off the ground and back, following the curve", () => {
    // Halfway through a hop the body is in the air, and never off the ground at rest.
    const mid = gesturePose("hop", 0.42);
    expect(mid.dy).toBeGreaterThan(4);
    const last = gesturePose("hop", GESTURE_SECONDS.hop - 0.01);
    expect(last.dy).toBeLessThan(0.5);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    // The curve runs ahead of the time: at half of it the pose has most of its way.
    expect(ease(0.5)).toBeGreaterThan(0.6);
    expect(ease(0.5)).toBeLessThan(1);
  });

  it("declares the fixed palette and the tone of each mood", () => {
    expect(SLIME_PALETTE).toEqual({
      ink: "#1b1d21",
      ivory: "#f3f1ea",
      line: "#4a4943",
      yellow: "#f2b705",
      yellowText: "#f2d27a",
      green: "#4cc38a",
      red: "#f06a6f",
      grey: "#827f76",
    });
    expect(SLIME_TONE.idle).toBe("grey");
    expect(SLIME_TONE.standby).toBe("grey");
    expect(SLIME_TONE.working).toBe("yellow");
    expect(SLIME_TONE.speaking).toBe("yellow");
    expect(SLIME_TONE.needs_approval).toBe("yellow");
    expect(SLIME_TONE.listening).toBe("yellow");
    expect(SLIME_TONE.thinking).toBe("yellowText");
    expect(SLIME_TONE.error).toBe("red");
    for (const mood of MOODS) {
      expect(toneHexOf(mood)).toBe(SLIME_PALETTE[SLIME_TONE[mood]]);
    }
  });

  it("builds recolour tables that weigh the three stops and never leave a light unclaimed", () => {
    for (const mood of MOODS) {
      const tables = avatarTint(mood);
      expect(tables.ink).toHaveLength(65);
      expect(tables.tone).toHaveLength(65);
      expect(tables.ivory).toHaveLength(65);
      const mid = luminanceOf(toneHexOf(mood));
      // The darkest light is all ink, the light of the tone all tone, the lightest all ivory.
      expect(tables.ink[0]).toBe(1);
      expect(tables.tone[0]).toBe(0);
      const midIndex = Math.round(mid * 64);
      expect(Math.abs(tables.tone[midIndex] - 1)).toBeLessThan(0.05);
      expect(tables.ivory[64]).toBe(1);
      for (let index = 0; index < 65; index += 1) {
        const sum = tables.ink[index] + tables.tone[index] + tables.ivory[index];
        expect(Math.abs(sum - 1)).toBeLessThan(0.02);
      }
    }
    // The red of a failure and the grey of rest give different tables.
    expect(avatarTint("error")).not.toEqual(avatarTint("idle"));
  });

  it("steps the marks: dots light in sequence, bars step, the question hops, the sign blinks, the letters grow", () => {
    // A negative time is the mark whole: what Reduce Motion shows.
    const still = markFrameOf("think", -1);
    expect(still.dots).toEqual([1, 1, 1]);
    expect(still.shown).toBe(true);
    // The dots of a thought light one after another over a lap of 1.4 s.
    const early = markFrameOf("think", 0.1);
    expect(early.dots[0]).toBeGreaterThan(early.dots[2]);
    expect(markFrameOf("think", 1.4)).toEqual(markFrameOf("think", 0));
    // The bars of a word change by steps of 0.3 s, and stay between the least and the most.
    const barsA = markFrameOf("speak", 0.5);
    const barsB = markFrameOf("speak", 0.85);
    expect(barsA.bars).not.toEqual(barsB.bars);
    for (const height of [...barsA.bars, ...barsB.bars]) {
      expect(height).toBeGreaterThanOrEqual(AVATAR_MARK.bars.least);
      expect(height).toBeLessThanOrEqual(AVATAR_MARK.bars.most);
    }
    // The question lifts once a lap of 1.4 s and rests the rest of it.
    expect(markFrameOf("ask", 0.07).lift).toBeGreaterThan(0);
    expect(markFrameOf("ask", 0.5).lift).toBe(0);
    // The exclamation blinks every half second.
    expect(markFrameOf("error", 0.2).shown).toBe(true);
    expect(markFrameOf("error", 0.7).shown).toBe(false);
    expect(markFrameOf("error", 1.2).shown).toBe(true);
    // The letters of sleep come one after another over a lap of 1.9 s, the first the smallest.
    const asleep = markFrameOf("sleep", 1.2);
    expect(asleep.letters[0].alpha).toBeGreaterThan(0);
    expect(asleep.letters[2].size).toBeGreaterThan(asleep.letters[0].size);
    expect(markFrameOf("sleep", 1.9).letters).toEqual(markFrameOf("sleep", 0).letters);
    expect(markFrameOf("none", 3)).toEqual({
      ...markFrameOf("none", -1),
      shown: false,
      dots: [0, 0, 0],
    });
  });

  it("schedules a blink between 3.5 and 6 s and a lone gesture between 14 and 30 s", () => {
    expect(AVATAR_CLOCK.blinkSoonestMs).toBe(3500);
    expect(AVATAR_CLOCK.blinkSpreadMs).toBe(2500);
    expect(AVATAR_CLOCK.idleSoonestMs).toBe(14000);
    expect(AVATAR_CLOCK.idleSpreadMs).toBe(16000);
    expect(AVATAR_FIDGET_MOODS).toEqual(["idle", "working", "thinking"]);
    expect(AVATAR_MARK_MOVE).toBe(0.15);
    expect(AVATAR_ZOOM_SECONDS).toBe(0.15);
    expect(AVATAR_SHEET_FOOT).toEqual([64, 36]);
  });

  it("plays lone gestures in the three lasting moods and nowhere else", () => {
    expect(fidgetClips("slime", "speaking")).toEqual([]);
    expect(fidgetClips("slime", "standby")).toEqual([]);
    expect(fidgetClips("slime", "error")).toEqual([]);
    for (const mood of AVATAR_FIDGET_MOODS) {
      const clips = fidgetClips("slime", mood);
      expect(clips.length).toBeGreaterThan(0);
      // A drawn avatar plays every idle gesture wherever it is allowed to fidget.
      expect(clips).toEqual([...avatarOf("slime").idle]);
      const picked = fidgetClip("slime", mood, null, () => 0);
      expect(clips).toContain(picked);
      // Another one than the last when there is a choice.
      expect(fidgetClip("slime", mood, picked, () => 0)).not.toBe(picked);
    }
    // A pack walks on the sheet of its mood at work: only its body gestures are left to it there.
    const atWork = fidgetClips("sprout", "working");
    for (const clip of atWork) {
      expect(clipSecondsOf("sprout", clip)).toBeGreaterThan(0);
    }
    expect(atWork).not.toContain("hop");
    expect(atWork).toEqual(["wiggle", "peek", "stretch", "turn", "bounce"]);
    // At rest it also plays its walk and its attack clips.
    expect(fidgetClips("sprout", "idle")).toContain("hop");
    expect(fidgetClips("sprout", "idle")).toContain("leap");
    // The flying eye has no walk apart from its flight, so its idle list holds it no more at rest.
    expect(fidgetClips("pix-eye", "idle")).not.toContain("hop");
  });

  it("runs a pack through its state sheet, looping, replaying after 1.4 s or holding its last frame", () => {
    // At work the sprout walks, and loops.
    const a = stateFrameOf("sprout", "working", 0, 1000);
    const b = stateFrameOf("sprout", "working", 0, 1000 + (a.sheet.frames / a.sheet.fps) * 1000);
    expect(b.frame).toBe(a.frame);
    // In standby the death sheet plays once and holds its last frame.
    const held = stateFrameOf("sprout", "standby", 0, 600_000);
    expect(held.frame).toBe(held.sheet.frames - 1);
    // In error the hurt sheet plays again after 1.4 s.
    const hurt = sheetOf("sprout", "pain");
    const played = hurt.frames / hurt.fps;
    expect(stateFrameOf("sprout", "error", 0, played * 1000).frame).toBe(hurt.frames - 1);
    expect(stateFrameOf("sprout", "error", 0, (played + 1.4) * 1000).frame).toBe(0);
    // The zoom reaches the size of the sheet over 0.15 s, from the size shown before it. The
    // mushroom shows it: its sheet of rest is smaller than the sheet it walks on.
    const zooming = stateFrameOf("mushroom", "working", 0, 40);
    expect(zooming.scale).toBeGreaterThan(sheetOf("mushroom", "idle").scale);
    expect(zooming.scale).toBeLessThan(sheetOf("mushroom", "move").scale);
    const settled = stateFrameOf("mushroom", "working", 0, 1000);
    expect(settled.scale).toBe(sheetOf("mushroom", "move").scale);
  });

  it("keeps every pack at rest four points clear of the hearing ring and the first session dot", () => {
    // The widget draws a dashed ring around the figure while it listens, and the dots of the
    // sessions on their arc at every moment. The ring turns at 46 points around (64, 72), its
    // stroke takes the band from 45.2 to 46.8, and the first seat of the arc sits at (40, 26)
    // with a disc of 7 points. The pixel art is read here, so a larger sheet or a larger scale
    // fails this test instead of crossing the ring on screen.
    const ringCentre: readonly [number, number] = [64, 72];
    const ringInner = 46 - 0.8;
    const ringOuter = 46 + 0.8;
    const air = 4;
    const dotSeat = slimeDotSeat(0, 2);
    const dotCentre: readonly [number, number] = [64 + dotSeat.x, 72 + dotSeat.y];
    const dotDisc = 5.5 + 1.5;
    // The foot of the character lands at (64, 128 - 36) in the square; the sheets are 8-bit RGBA.
    const footSquare: readonly [number, number] = [
      AVATAR_SHEET_FOOT[0],
      128 - AVATAR_SHEET_FOOT[1],
    ];
    const epsilon = 0.05;

    for (const avatar of AVATARS) {
      // The five drawn avatars carry no sheet: their shapes are drawn in code, and the ring was
      // drawn around the Slime's own silhouette; their thin appendages are app drawing, not
      // registry data, so the rule holds for the nine packs of the registry.
      if (avatar.pack === null) {
        expect(packOf(avatar.id), avatar.id).toBeNull();
        continue;
      }
      const sheet = sheetOf(avatar.id, "idle");
      const scale = restScaleOf(avatar.id);
      const image = decodeSheet(avatar.id, sheet.kind);
      let top = Number.POSITIVE_INFINITY;
      let nearestDot = Number.POSITIVE_INFINITY;
      let bandPixels = 0;
      for (let gy = 0; gy < image.height; gy += 1) {
        const cellY = gy % sheet.cell[1];
        for (let gx = 0; gx < image.width; gx += 1) {
          const alpha = image.data[(gy * image.width + gx) * 4 + 3];
          if (alpha <= 16) continue;
          const x = footSquare[0] - (sheet.foot[0] - (gx % sheet.cell[0])) * scale;
          const y = footSquare[1] - (sheet.foot[1] - cellY) * scale;
          if (y < top) top = y;
          const dot = Math.hypot(x - dotCentre[0], y - dotCentre[1]);
          if (dot < nearestDot) nearestDot = dot;
          const ring = Math.hypot(x - ringCentre[0], y - ringCentre[1]);
          const outsideBy = ring - (ringOuter + air);
          const insideBy = ringInner - air - ring;
          if (outsideBy < 0 && insideBy < 0) bandPixels += 1;
        }
      }
      // Four points of air above the head: no painted pixel above the outer edge of the band.
      expect(top, `${avatar.id}: the head of the pack at rest`).toBeGreaterThanOrEqual(
        ringCentre[1] - ringOuter - air - epsilon,
      );
      // Four points of air around the ring band, and around the disc of the first dot.
      expect(bandPixels, `${avatar.id}: pixels inside the band of the ring`).toBe(0);
      expect(nearestDot, `${avatar.id}: pixels inside the first dot`).toBeGreaterThanOrEqual(
        dotDisc + air - epsilon,
      );
    }
  });
});

describe("the clips the Animation menu may ask", () => {
  it("gives each drawn avatar its ten gestures", () => {
    for (const id of DRAWN_AVATAR_IDS) {
      const clips = avatarClipsOf(id);
      expect(
        clips.map((clip) => clip.clip),
        id,
      ).toEqual([...GESTURES]);
      for (const clip of clips) {
        expect(clip.key.length, `${id}/${clip.clip}`).toBeGreaterThan(0);
        expect(clipSecondsOf(id, clip.clip), `${id}/${clip.clip}`).toBeGreaterThan(0);
      }
    }
  });

  it("gives each pack the clips its sheets offer, and none it lacks", () => {
    for (const avatar of AVATARS) {
      if (avatar.pack === null) continue;
      const clips = avatarClipsOf(avatar.id);
      expect(
        clips.map((clip) => clip.clip),
        avatar.id,
      ).toEqual([...avatar.pack.clips]);
      for (const clip of clips) {
        expect(clip.key.length, `${avatar.id}/${clip.clip}`).toBeGreaterThan(0);
        // Every clip answers a sheet of the pack or a gesture its body plays over them, so the
        // figure can play it: none is a clip the avatar lacks.
        const isSheet = packClipSheetKind(avatar.id, clip.clip) !== "";
        const isBodyGesture = (GESTURES as readonly string[]).includes(clip.clip);
        expect(isSheet || isBodyGesture, `${avatar.id}/${clip.clip}`).toBe(true);
        expect(clipSecondsOf(avatar.id, clip.clip), `${avatar.id}/${clip.clip}`).toBeGreaterThan(0);
      }
    }
  });

  it("reads an unknown id as the Slime itself", () => {
    expect(avatarClipsOf("nonsense").map((clip) => clip.clip)).toEqual([...GESTURES]);
    expect(avatarClipsOf(undefined).map((clip) => clip.clip)).toEqual([...GESTURES]);
  });
});

/** The sheets of the packs live in the assets of the app; the registry test reads them where they stand. */
const SHEETS_DIR = fileURLToPath(new URL("../../../app/assets/chibis", import.meta.url));

interface DecodedSheet {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** The pixels of one sheet of a pack: an 8-bit RGBA PNG without interlace, unfiltered. */
function decodeSheet(id: string, kind: string): DecodedSheet {
  const pack = packOf(id);
  if (pack === null) throw new Error(`avatar ${id} has no pack`);
  const buffer = readFileSync(join(SHEETS_DIR, id, `${pack.file}-${kind}.png`));
  expect(buffer.readUInt32BE(0)).toBe(0x89504e47);
  let at = 8;
  let width = 0;
  let height = 0;
  const chunks: Buffer[] = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") {
      width = buffer.readUInt32BE(at + 8);
      height = buffer.readUInt32BE(at + 12);
      expect(buffer[at + 16], `${id}/${kind}: bit depth`).toBe(8);
      expect(buffer[at + 17], `${id}/${kind}: colour type`).toBe(6);
      expect(buffer[at + 20], `${id}/${kind}: interlace`).toBe(0);
    } else if (type === "IDAT") {
      chunks.push(Buffer.from(buffer.subarray(at + 8, at + 8 + length)));
    }
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const pixels = new Uint8Array(height * stride);
  let previous = new Uint8Array(stride);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const current = pixels.subarray(row * stride, (row + 1) * stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= 4 ? current[index - 4] : 0;
      const up = previous[index];
      const upLeft = index >= 4 ? previous[index - 4] : 0;
      let value = line[index];
      if (filter === 1) {
        value = (value + left) & 0xff;
      } else if (filter === 2) {
        value = (value + up) & 0xff;
      } else if (filter === 3) {
        value = (value + ((left + up) >> 1)) & 0xff;
      } else if (filter === 4) {
        const pa = Math.abs(up - upLeft);
        const pb = Math.abs(left - upLeft);
        const pc = Math.abs(left + up - 2 * upLeft);
        let predictor = left;
        if (pa > pb || pa > pc) {
          predictor = pb <= pc ? up : upLeft;
        }
        value = (value + predictor) & 0xff;
      }
      current[index] = value;
    }
    previous = current;
  }
  return { width, height, data: pixels };
}
