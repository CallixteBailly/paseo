/**
 * The hand of the Slime, as a pure machine: it is fed the
 * events of the pointer on the figure and answers what the window must do. A press that moves
 * more than 4 points is a drag (its moves are throttled); a release without moving is a click,
 * decided 180 points of time after the release unless a second press came; a second press
 * released without moving is a double click. The clock is injected, so a test drives it without
 * a browser window.
 */

/** How far a press must travel before it is a drag. */
export const SLIME_DRAG_THRESHOLD_PTS = 4;
/** How often the moves of a drag are reported, at most. */
export const SLIME_DRAG_THROTTLE_MS = 16;
/** How long after a release the machine waits for a second press before it says click. */
export const SLIME_CLICK_DECISION_MS = 180;

/** What the pointer did on the figure. Only the primary button starts a click or a drag. */
export type SlimePointerEvent =
  | { kind: "press"; x: number; y: number; button: number }
  | { kind: "move"; x: number; y: number }
  | { kind: "release"; x: number; y: number }
  | { kind: "leave" };

/** What the machine asks the window to do. */
export type SlimePointerAction =
  | { kind: "drag-start"; x: number; y: number }
  | { kind: "drag-move"; x: number; y: number }
  | { kind: "drag-end" }
  | { kind: "click" }
  | { kind: "double-click" };

/** The clock of the machine: the time now, and the way to wait. */
export interface SlimePointerClock {
  now(): number;
  /** Arms `fire` after `delayMs`; answers the way to take the wait back. */
  delay(delayMs: number, fire: () => void): () => void;
}

type SlimePointerState =
  | { name: "idle" }
  | { name: "pressed"; x: number; y: number }
  | { name: "released"; cancel: () => void }
  | { name: "pressedSecond"; x: number; y: number }
  | { name: "dragging" };

export class SlimePointerMachine {
  private state: SlimePointerState = { name: "idle" };
  private lastDragReportAt = 0;

  public constructor(
    private readonly clock: SlimePointerClock,
    private readonly onAction: (action: SlimePointerAction) => void,
  ) {}

  public handle(event: SlimePointerEvent): void {
    switch (event.kind) {
      case "press":
        this.onPress(event);
        return;
      case "move":
        this.onMove(event.x, event.y);
        return;
      case "release":
        this.onRelease(event.x, event.y);
        return;
      case "leave":
        this.onLeave();
        return;
    }
  }

  /**
   * Cancels the wait of a pending click decision: what the listeners call when they go away, so
   * no timer of a machine nobody reads fires later.
   */
  public dispose(): void {
    if (this.state.name === "released") {
      this.state.cancel();
    }
    this.state = { name: "idle" };
  }

  private onPress(event: Extract<SlimePointerEvent, { kind: "press" }>): void {
    if (event.button !== 0) {
      return;
    }
    if (this.state.name === "released") {
      // A second press before the click was decided: the click is off, and this press may
      // become the double click.
      this.state.cancel();
      this.state = { name: "pressedSecond", x: event.x, y: event.y };
      return;
    }
    if (this.state.name === "dragging") {
      return;
    }
    this.state = { name: "pressed", x: event.x, y: event.y };
  }

  private onMove(x: number, y: number): void {
    if (this.state.name === "dragging") {
      this.reportDragMove(x, y);
      return;
    }
    if (this.state.name !== "pressed" && this.state.name !== "pressedSecond") {
      return;
    }
    const origin = this.state;
    if (Math.hypot(x - origin.x, y - origin.y) > SLIME_DRAG_THRESHOLD_PTS) {
      this.state = { name: "dragging" };
      this.lastDragReportAt = this.clock.now();
      this.onAction({ kind: "drag-start", x: origin.x, y: origin.y });
      this.onAction({ kind: "drag-move", x, y });
    }
  }

  private onRelease(x: number, y: number): void {
    if (this.state.name === "dragging") {
      this.state = { name: "idle" };
      // The throttle dropped the last move before the release: the release itself carries the
      // final point, so the window ends exactly where the hand let go.
      this.onAction({ kind: "drag-move", x, y });
      this.onAction({ kind: "drag-end" });
      return;
    }
    if (this.state.name === "pressedSecond") {
      this.state = { name: "idle" };
      this.onAction({ kind: "double-click" });
      return;
    }
    if (this.state.name !== "pressed") {
      return;
    }
    // A release without moving: the click is decided after the window of the double press,
    // unless a second press comes in.
    const cancel = this.clock.delay(SLIME_CLICK_DECISION_MS, () => {
      if (this.state.name === "released") {
        this.state = { name: "idle" };
        this.onAction({ kind: "click" });
      }
    });
    this.state = { name: "released", cancel };
  }

  private onLeave(): void {
    if (this.state.name === "dragging") {
      this.state = { name: "idle" };
      this.onAction({ kind: "drag-end" });
      return;
    }
    if (this.state.name === "released") {
      // A release followed by a quick exit is still a press the owner made: the released state
      // runs to its decision, nothing is cancelled.
      return;
    }
    this.state = { name: "idle" };
  }

  private reportDragMove(x: number, y: number): void {
    const now = this.clock.now();
    if (now - this.lastDragReportAt < SLIME_DRAG_THROTTLE_MS) {
      return;
    }
    this.lastDragReportAt = now;
    this.onAction({ kind: "drag-move", x, y });
  }
}
