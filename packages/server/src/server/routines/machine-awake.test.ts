import { describe, expect, test } from "vitest";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import { AWAKE_GAP_MS, AWAKE_STEADY_MS, MachineAwakeWatch } from "./machine-awake.js";

const MINUTE_MS = 60_000;

/** A clock the test drives, and the beats the scheduler recorded. */
function createDrivenWatch(options: {
  probe?: () => Promise<{ lidClosed: boolean; onBattery: boolean } | null>;
}) {
  const clock = { ms: 0 };
  const beats: Array<() => void> = [];
  const watch = new MachineAwakeWatch({
    now: () => clock.ms,
    scheduler: (beat: () => void): (() => void) => {
      beats.push(beat);
      return () => {};
    },
    probe: options.probe,
    platform: "linux",
  });
  const advance = (ms: number): void => {
    clock.ms += ms;
  };
  const beat = (): void => {
    beats[beats.length - 1]?.();
  };
  return { watch, advance, beat };
}

const OPEN_LID_ON_CHARGER = async () => ({ lidClosed: false, onBattery: false });

describe("machine awake watch", () => {
  test("a gap over forty-five seconds is a wake", () => {
    const driven = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });

    // A machine whose beats come on time never wakes.
    driven.beat();
    driven.advance(15_000);
    driven.beat();
    driven.advance(15_000);
    driven.beat();
    expect(driven.watch.lastWakeAt()).toBeNull();

    // A beat that comes late, after a sleep, is the moment the machine woke.
    driven.advance(AWAKE_GAP_MS + 5_000);
    driven.beat();
    expect(driven.watch.lastWakeAt()).toBe(driven.watch.nowMs());
  });

  test("a run is held until the machine has stayed awake two minutes after a wake", async () => {
    const driven = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });
    const schedule = { nextRunAt: new Date(0).toISOString() };

    driven.beat();
    driven.advance(MINUTE_MS);
    driven.beat();
    // The machine sleeps over the due time and wakes twelve minutes late: within the grace.
    driven.advance(11 * MINUTE_MS);
    driven.beat();

    await expect(driven.watch.gate(schedule)).resolves.toBe("hold");
    driven.advance(AWAKE_STEADY_MS - 1);
    await expect(driven.watch.gate(schedule)).resolves.toBe("hold");
    driven.advance(1);
    await expect(driven.watch.gate(schedule)).resolves.toBe("run");
  });

  test("no wake, no hold", async () => {
    const driven = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });
    const schedule = { nextRunAt: new Date(0).toISOString() };

    // The daemon starts with a stale next run and no wake seen: the catch-up of paseo keeps.
    await expect(driven.watch.gate(schedule)).resolves.toBe("run");

    driven.beat();
    driven.advance(15_000);
    driven.beat();
    driven.advance(15_000);
    driven.beat();
    await expect(driven.watch.gate(schedule)).resolves.toBe("run");
  });

  test("a closed lid on battery holds every run", async () => {
    let power: { lidClosed: boolean; onBattery: boolean } = {
      lidClosed: true,
      onBattery: true,
    };
    const driven = createDrivenWatch({
      probe: async () => power,
    });
    const schedule = { nextRunAt: new Date(0).toISOString() };
    driven.beat();
    driven.advance(15_000);
    driven.beat();

    await expect(driven.watch.gate(schedule)).resolves.toBe("hold");

    // The same closed lid on its charger does not hold: the answer is asked again after a minute.
    power = { lidClosed: true, onBattery: false };
    driven.advance(MINUTE_MS + 1_000);
    await expect(driven.watch.gate(schedule)).resolves.toBe("run");
  });

  test("an occurrence woken more than an hour late is missed, one woken within the hour runs", async () => {
    expect(ROUTINE_LIMITS.graceMs).toBe(60 * MINUTE_MS);
    const dueAt = new Date(0).toISOString();

    const late = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });
    late.beat();
    // The machine sleeps and wakes seventy minutes after the due time: over the grace.
    late.advance(70 * MINUTE_MS);
    late.beat();
    await expect(late.watch.gate({ nextRunAt: dueAt })).resolves.toBe("hold");
    late.advance(AWAKE_STEADY_MS);
    await expect(late.watch.gate({ nextRunAt: dueAt })).resolves.toBe("miss");

    // A wake inside the hour of grace runs the occurrence once the machine is steady.
    const within = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });
    within.beat();
    within.advance(30 * MINUTE_MS);
    within.beat();
    await expect(within.watch.gate({ nextRunAt: dueAt })).resolves.toBe("hold");
    within.advance(AWAKE_STEADY_MS);
    await expect(within.watch.gate({ nextRunAt: dueAt })).resolves.toBe("run");

    // A wake that came before the due time never misses it.
    const before = createDrivenWatch({ probe: OPEN_LID_ON_CHARGER });
    before.beat();
    before.advance(10 * MINUTE_MS);
    before.beat();
    before.advance(AWAKE_STEADY_MS);
    await expect(before.watch.gate({ nextRunAt: dueAt })).resolves.toBe("run");
  });
});
