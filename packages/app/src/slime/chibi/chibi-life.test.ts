import { describe, expect, it } from "vitest";
import { ChibiLife } from "./chibi-life";

function life(random: () => number = () => 0): ChibiLife {
  return new ChibiLife({ avatar: "slime", random });
}

describe("ChibiLife", () => {
  it("blinks every 3.5 to 6 s", () => {
    const machine = life();
    machine.arm(0, "idle");
    // With random always 0 the first blink is at 3.5 s, the soonest.
    expect(machine.dueAt()).toBe(3500);
    expect(machine.poll(3499)).toBeNull();
    const blink = machine.poll(3500);
    expect(blink).not.toBeNull();
    expect(blink?.blink).toBe(true);
    // The next blink is again within the window.
    const next = machine.dueAt();
    expect(next).not.toBeNull();
    expect(next! >= 3500 + 3500).toBe(true);
    expect(next! <= 3500 + 6000).toBe(true);
  });

  it("spreads the blinks over the whole window", () => {
    const late = life(() => 1);
    late.arm(1000, "idle");
    // random 1 sends the blink to the latest moment: 1000 + 3500 + 2500.
    expect(late.dueAt()).toBe(7000);
  });

  it("plays a gesture alone every 14 to 30 s in idle, at work and in thought", () => {
    for (const mood of ["idle", "working", "thinking"] as const) {
      const machine = life();
      machine.arm(0, mood);
      // The blink comes first (3.5 s); the gesture waits for its own window.
      const blink = machine.poll(3500);
      expect(blink?.blink).toBe(true);
      expect(blink?.fidget).toBeUndefined();
      const fidget = machine.poll(14000);
      expect(fidget?.fidget?.clip).toBeTruthy();
      // Another one than the last, next time.
      const again = machine.poll(28000);
      expect(again?.fidget?.clip).toBeTruthy();
      expect(again?.fidget?.clip).not.toBe(fidget?.fidget?.clip);
    }
  });

  it("plays no lone gesture in the moods that do not last", () => {
    for (const mood of ["speaking", "needs_approval", "error", "standby", "listening"] as const) {
      const machine = life();
      machine.arm(0, "idle");
      machine.onMood(mood, 1000);
      // Past both windows nothing of a gesture comes; only the blinks go on.
      const late = machine.poll(60000);
      expect(late?.fidget).toBeUndefined();
    }
  });

  it("answers each change of mood with the reaction of its event", () => {
    const machine = life();
    machine.arm(0, "idle");
    expect(machine.onMood("working", 1000)?.clip).toBe("hop");
    expect(machine.onMood("idle", 2000)?.clip).toBe("cheer");
    expect(machine.onMood("thinking", 3000)).toBeNull();
    expect(machine.onMood("error", 4000)?.clip).toBe("shake");
    // The failure over, the figure goes back to rest with no cheer of its own.
    expect(machine.onMood("idle", 5000)).toBeNull();
    expect(machine.onMood("needs_approval", 6000)?.clip).toBe("startle");
    expect(machine.onMood("idle", 7000)).toBeNull();
    expect(machine.onMood("listening", 8000)?.clip).toBe("nod");
    expect(machine.onMood("idle", 9000)).toBeNull();
    expect(machine.onMood("standby", 10000)).toBeNull();
  });

  it("answers the events with the clips of a pack", () => {
    const pack = new ChibiLife({ avatar: "sprout", random: () => 0 });
    pack.arm(0, "idle");
    expect(pack.onMood("working", 1000)?.clip).toBe("hop");
    expect(pack.onMood("idle", 2000)?.clip).toBe("leap");
    expect(pack.onMood("error", 3000)?.clip).toBe("hurt");
    expect(pack.onMood("listening", 4000)?.clip).toBe("rest");
  });

  it("does nothing at all under Reduce Motion", () => {
    const machine = life();
    machine.arm(0, "idle");
    expect(machine.onMood("working", 1000, true)).toBeNull();
    expect(machine.poll(60000)).toBeNull();
  });

  it("waits its full window for the first lone gesture after a mood without fidget", () => {
    // Armed in a mood that does not last, the life has no gesture planned: coming back to a mood
    // that lasts arms it again, and the gesture waits 14 to 30 s, not the next blink.
    const machine = life();
    machine.arm(0, "speaking");
    machine.onMood("idle", 1000);
    machine.arm(1000, "idle");
    // The first blink is planned from the arming in speaking and may fire close by; the gesture
    // must wait for its own window from the arming in idle.
    const fidget = machine.poll(1000 + 6000);
    expect(fidget?.fidget).toBeUndefined();
    const late = machine.poll(1000 + 14000);
    expect(late?.fidget?.clip).toBeTruthy();
  });

  it("arms a fresh life on every pass: what is planned already stays planned", () => {
    const machine = life();
    machine.arm(0, "idle");
    const firstDue = machine.dueAt();
    // Arming again at the same mood moves nothing: the blink keeps its date.
    machine.arm(500, "idle");
    expect(machine.dueAt()).toBe(firstDue);
  });
});
