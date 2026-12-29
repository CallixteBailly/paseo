import { describe, expect, it } from "vitest";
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
  clipSecondsOf,
  ease,
  eventClipOf,
  fidgetClips,
  fidgetClip,
  gesturePose,
  luminanceOf,
  markFrameOf,
  markOf,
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
    // The zoom reaches the size of the sheet over 0.15 s, from the size shown before it.
    const zooming = stateFrameOf("sprout", "working", 0, 40);
    expect(zooming.scale).toBeGreaterThan(a.sheet.scale);
    expect(zooming.scale).toBeLessThan(sheetOf("sprout", "idle").scale);
    const settled = stateFrameOf("sprout", "working", 0, 1000);
    expect(settled.scale).toBe(a.sheet.scale);
  });
});
