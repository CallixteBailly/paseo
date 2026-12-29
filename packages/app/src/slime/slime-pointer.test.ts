import { describe, expect, it } from "vitest";

import {
  SLIME_CLICK_DECISION_MS,
  SLIME_DRAG_THRESHOLD_PTS,
  SLIME_DRAG_THROTTLE_MS,
  SlimePointerMachine,
  type SlimePointerAction,
  type SlimePointerClock,
} from "./slime-pointer";

class FakeClock implements SlimePointerClock {
  public time = 0;
  private timers: Array<{ at: number; fire: () => void }> = [];

  public now(): number {
    return this.time;
  }

  public delay(delayMs: number, fire: () => void): () => void {
    const timer = { at: this.time + delayMs, fire };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((candidate) => candidate !== timer);
    };
  }

  public advance(ms: number): void {
    const target = this.time + ms;
    const due = this.timers.filter((timer) => timer.at <= target);
    this.timers = this.timers.filter((timer) => timer.at > target);
    this.time = target;
    for (const timer of due) {
      timer.fire();
    }
  }
}

function harness() {
  const clock = new FakeClock();
  const actions: SlimePointerAction[] = [];
  const machine = new SlimePointerMachine(clock, (action) => actions.push(action));
  const kinds = () => actions.map((action) => action.kind);
  return { clock, actions, machine, kinds };
}

const press = (x = 10, y = 10) => ({ kind: "press", x, y, button: 0 }) as const;
const rightPress = (x = 10, y = 10) => ({ kind: "press", x, y, button: 2 }) as const;
const move = (x: number, y: number) => ({ kind: "move", x, y }) as const;
const release = (x = 10, y = 10) => ({ kind: "release", x, y }) as const;
const leave = { kind: "leave" } as const;

describe("the pointer machine of the Slime", () => {
  it("decides a click 180 after the release, once", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press());
    machine.handle(release());
    expect(actions).toEqual([]);

    clock.advance(SLIME_CLICK_DECISION_MS - 1);
    expect(actions).toEqual([]);
    clock.advance(1);
    expect(actions).toEqual([{ kind: "click" }]);
    clock.advance(1000);
    expect(actions).toEqual([{ kind: "click" }]);
  });

  it("a second press before the decision makes the double click, and no click", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press());
    machine.handle(release());
    machine.handle(press(12, 10));
    machine.handle(release(12, 10));
    expect(actions).toEqual([{ kind: "double-click" }]);
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([{ kind: "double-click" }]);
  });

  it("a drag past the threshold cancels the clicks", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press(100, 100));
    machine.handle(move(100 + SLIME_DRAG_THRESHOLD_PTS + 1, 100));
    expect(actions[0]).toEqual({ kind: "drag-start", x: 100, y: 100 });
    expect(actions[1]).toEqual({ kind: "drag-move", x: 105, y: 100 });
    machine.handle(move(120, 110));
    machine.handle(release());
    expect(actions.at(-1)).toEqual({ kind: "drag-end" });
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions.filter((action) => action.kind === "click")).toEqual([]);

    // A drag that starts from a second press is a drag, not a double click.
    machine.handle(press(10, 10));
    machine.handle(release(10, 10));
    machine.handle(press(11, 10));
    machine.handle(move(20, 10));
    machine.handle(release());
    expect(actions.filter((action) => action.kind === "double-click")).toEqual([]);
    expect(actions.filter((action) => action.kind === "drag-end")).toHaveLength(2);
  });

  it("a press held long past the click window is still a click once released", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press());
    clock.advance(5000);
    machine.handle(release());
    clock.advance(SLIME_CLICK_DECISION_MS);
    expect(actions).toEqual([{ kind: "click" }]);
  });

  it("a quick exit after the release lets the click run to its decision", () => {
    const { clock, machine, actions } = harness();

    machine.handle(press());
    machine.handle(release());
    machine.handle(leave);
    clock.advance(SLIME_CLICK_DECISION_MS);
    expect(actions).toEqual([{ kind: "click" }]);

    // A second press followed by a quick exit still cancels the double click.
    machine.handle(press(12, 10));
    machine.handle(release(12, 10));
    machine.handle(press(14, 10));
    machine.handle(leave);
    machine.handle(release(14, 10));
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([{ kind: "click" }]);
  });

  it("a pointer that leaves mid press, mid second press and mid drag cancels them", () => {
    const { clock, machine, actions } = harness();

    machine.handle(press());
    machine.handle(leave);
    machine.handle(release());
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([]);

    machine.handle(press());
    machine.handle(release());
    machine.handle(press(12, 10));
    machine.handle(leave);
    machine.handle(release(12, 10));
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([]);

    machine.handle(press(0, 0));
    machine.handle(move(50, 50));
    machine.handle(leave);
    machine.handle(release());
    expect(actions).toEqual([
      { kind: "drag-start", x: 0, y: 0 },
      { kind: "drag-move", x: 50, y: 50 },
      { kind: "drag-end" },
    ]);
  });

  it("a release reports the final move at its own point, before the drag ends", () => {
    const { machine, actions } = harness();
    machine.handle(press(0, 0));
    machine.handle(move(10, 0));
    // A move the throttle drops: the release carries the point instead.
    machine.handle(move(20, 0));
    machine.handle(release(30, 5));
    expect(actions.slice(-2)).toEqual([{ kind: "drag-move", x: 30, y: 5 }, { kind: "drag-end" }]);
    expect(actions.filter((action) => action.kind === "drag-move")).toEqual([
      { kind: "drag-move", x: 10, y: 0 },
      { kind: "drag-move", x: 30, y: 5 },
    ]);
  });

  it("dispose cancels the wait of a pending decision", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press());
    machine.handle(release());
    machine.dispose();
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([]);
  });

  it("throttles the moves of a drag", () => {
    const { clock, machine, actions } = harness();
    machine.handle(press(0, 0));
    machine.handle(move(10, 0));
    const reported = actions.filter((action) => action.kind === "drag-move");
    expect(reported).toHaveLength(1);

    clock.advance(SLIME_DRAG_THROTTLE_MS - 1);
    machine.handle(move(20, 0));
    expect(actions.filter((action) => action.kind === "drag-move")).toHaveLength(1);

    clock.advance(1);
    machine.handle(move(30, 0));
    expect(actions.filter((action) => action.kind === "drag-move")).toHaveLength(2);
    expect(actions.at(-1)).toEqual({ kind: "drag-move", x: 30, y: 0 });
    machine.handle(release(40, 0));
    expect(actions.slice(-2)).toEqual([{ kind: "drag-move", x: 40, y: 0 }, { kind: "drag-end" }]);
  });

  it("only the primary button starts a click or a drag", () => {
    const { clock, machine, actions } = harness();
    machine.handle(rightPress());
    machine.handle(release());
    clock.advance(SLIME_CLICK_DECISION_MS * 2);
    expect(actions).toEqual([]);
    machine.handle(move(100, 100));
    expect(actions).toEqual([]);
  });
});
