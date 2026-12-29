import { describe, expect, it } from "vitest";
import { SLIME_HELD_STEP_MS, SlimePhraseLife, slimeWakeInMs } from "./slime-life";

function life(random: () => number = () => 0): SlimePhraseLife {
  return new SlimePhraseLife({ lang: "en", random });
}

describe("SlimePhraseLife", () => {
  it("a phrase at each change of mood, ten seconds apart at least", () => {
    const machine = life();
    // The first change of mood speaks at once.
    machine.onMood("working", 1_000);
    const first = machine.at(1_000);
    expect(first?.text).toBe("It is running.");
    // A change of mood right after follows the previous phrase: it is said ten seconds after it.
    machine.onMood("idle", 2_000);
    expect(machine.dueAt()).toBe(11_000);
    // The first phrase is still being shown while its window runs.
    expect(machine.at(2_000)?.text).toBe("It is running.");
    const late = machine.at(11_000);
    expect(late?.text).toBe("Right, done.");
    expect(late?.until).toBe(13_260);
    expect(machine.at(12_000)?.text).toBe("Right, done.");
  });

  it("a phrase every 26 to 56 seconds otherwise", () => {
    const machine = life(() => 0);
    machine.onMood("idle", 0);
    machine.at(0);
    // No change of mood: the next phrase of the same mood waits for the ambient window.
    const due = machine.dueAt();
    expect(due).not.toBeNull();
    expect(due! >= 26_000).toBe(true);
    expect(due! <= 56_000).toBe(true);
    // Before the window nothing comes.
    expect(machine.at(due! - 1)?.text).toBeUndefined();
    // At the window an idle phrase comes, then the window opens again.
    const ambient = machine.at(due!);
    expect(ambient?.text).toBe("All quiet around here.");
    const nextDue = machine.dueAt()!;
    expect(nextDue >= due! + 26_000).toBe(true);
    expect(nextDue <= due! + 56_000).toBe(true);
  });

  it("a phrase stays from 2.2 to 5 seconds", () => {
    // A short phrase stays 2.2 s: 1.6 s plus 55 ms a character, floored.
    const short = life();
    short.onMood("thinking", 0);
    const said = short.at(0);
    expect(said?.text).toBe("Hmm.");
    expect(said?.until).toBe(2_200);
    expect(short.at(2_100)?.text).toBe("Hmm.");
    expect(short.at(2_200)).toBeNull();
    // The longest phrase of the language never stays more than 5 s, never less than 2.2.
    const long = new SlimePhraseLife({ lang: "fr", random: () => 0 });
    long.onMood("error", 0);
    const saidLong = long.at(0);
    expect(saidLong).not.toBeNull();
    expect(saidLong!.until - saidLong!.shownAt).toBeLessThanOrEqual(5_000);
    expect(saidLong!.until - saidLong!.shownAt).toBeGreaterThanOrEqual(2_200);
  });

  it("one phrase in four at standby, and none while the assistant speaks", () => {
    const machine = life();
    machine.onMood("standby", 0);
    // The change of mood speaks at once, then the ambient windows keep quiet three times out of four.
    expect(machine.at(0)?.text).not.toBeNull();
    let said = 0;
    for (let index = 0; index < 4; index += 1) {
      const at = machine.dueAt();
      expect(at).not.toBeNull();
      if (machine.at(at!) !== null) said += 1;
    }
    expect(said).toBe(1);
    // While the assistant speaks, the Slime keeps quiet altogether.
    const speaker = life();
    speaker.onMood("speaking", 0);
    speaker.at(0);
    expect(speaker.dueAt()).not.toBeNull();
    expect(speaker.at(speaker.dueAt()!)).toBeNull();
    expect(speaker.dueAt()).not.toBeNull();
  });

  it("says nothing while the quick view is open, and the waiting phrase comes when it closes", () => {
    let gates: { quickView?: boolean } = { quickView: true };
    const machine = life();
    machine.setGates(() => gates);
    machine.onMood("working", 0);
    machine.at(0);
    machine.onMood("idle", 1000);
    // The phrase that answers the mood waits behind the gate.
    expect(machine.at(11_000)).toBeNull();
    expect(machine.dueAt()).not.toBeNull();
    // The gate opens: the waiting phrase is said at the next ask.
    gates = { quickView: false };
    const said = machine.at(11_100);
    expect(said?.text).not.toBeUndefined();
  });

  it("says nothing while a reply is read", () => {
    let gates: { replyReading?: boolean } = {};
    const machine = life();
    machine.setGates(() => gates);
    machine.onMood("idle", 0);
    // The phrase of the mood comes first, then the reading begins.
    machine.at(0);
    gates = { replyReading: true };
    const due = machine.dueAt()!;
    // The ambient window passes unsaid, and the next one is planned.
    expect(machine.at(due)).toBeNull();
    expect(machine.dueAt()! > due).toBe(true);
    // The gate opens: a phrase comes at the next window.
    gates = {};
    expect(machine.at(machine.dueAt()!)).not.toBeNull();
  });

  it("keeps only the phrases of events while the pointer rests on the figure", () => {
    let gates: { pointerRests?: boolean } = { pointerRests: true };
    const machine = life();
    machine.setGates(() => gates);
    machine.onMood("idle", 0);
    machine.at(0);
    // The ambient window passes unsaid.
    expect(machine.at(machine.dueAt()!)).toBeNull();
    // But a change of mood still answers: the phrase of the event comes.
    machine.onMood("working", 20_000);
    expect(machine.at(30_000)?.text).toBe("Making progress.");
  });

  it("wakes a second at a time while a gate holds, never a frame", () => {
    // The widget reads its step from slimeWakeInMs. A phrase that waits behind a gate keeps its
    // moment passing: the step is a second long, so no short poll runs while the gate holds.
    expect(slimeWakeInMs(11_000, null, true, 12_000)).toBe(SLIME_HELD_STEP_MS);
    // The shown phrase leaves before the moment due: the nearer one is waited for.
    expect(slimeWakeInMs(13_000, 12_200, false, 12_000)).toBe(200);
    expect(slimeWakeInMs(null, 12_200, false, 12_000)).toBe(200);
    // Nothing late and no gate: the wake is at the moment due.
    expect(slimeWakeInMs(12_000, null, false, 12_000)).toBe(0);
    // Nothing scheduled at all: no wake.
    expect(slimeWakeInMs(null, null, false, 12_000)).toBeNull();
    // A gate holds, but nothing is late yet: the moment due is kept.
    expect(slimeWakeInMs(13_000, null, true, 12_000)).toBe(1_000);
    // The widget clamps the wait to its own minimum; the held step stays above it.
    expect(SLIME_HELD_STEP_MS).toBeGreaterThan(16);
  });
});
