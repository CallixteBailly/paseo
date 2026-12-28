import { LiveShortcutTracker, type FinalDecision } from "@getpaseo/protocol/slime/live-shortcuts";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";

/**
 * The runner of the spoken shortcuts: it feeds the partials of the dictation (whichever target
 * dictates) to a `LiveShortcutTracker` and runs what the tracker decides, on a timer it owns. The
 * phrases already run never reach the final order: `onFinal` strips them, and the remainder is
 * handed back instead of going to a composer or an agent.
 *
 * Pure wiring on injected ports: the partial source, the clock and the scheduler are given, so a
 * test drives the time by hand.
 */

export interface LiveShortcutsRunnerDeps {
  /** Whether the shortcuts run at all (the setting `slimeSpokenShortcuts`). */
  isEnabled: () => boolean;
  now: () => number;
  /** Schedules a callback after `delayMs`; returns its canceller. */
  schedule: (callback: () => void, delayMs: number) => () => void;
  /** Subscribes to the partial and the final transcript of the dictation in flight. */
  subscribeTranscripts: (listener: TranscriptListener) => () => void;
  /** Runs a shortcut of the table. */
  onCommand: (kind: LocalCommandKind) => void;
  /** Receives what is left of a final order after the phrases already run came off it. */
  onRemainder?: (text: string) => void;
}

export interface TranscriptListener {
  onPartial: (text: string) => void;
  /** The dictation committed: `text` is the whole order as spoken. */
  onFinal: (text: string) => void;
}

export class LiveShortcutsRunner {
  private readonly deps: LiveShortcutsRunnerDeps;
  private readonly tracker = new LiveShortcutTracker();
  private cancelTimer: (() => void) | null = null;
  private readonly unsubscribe: () => void;

  constructor(deps: LiveShortcutsRunnerDeps) {
    this.deps = deps;
    this.unsubscribe = deps.subscribeTranscripts({
      onPartial: (text) => this.onPartial(text),
      onFinal: (text) => this.onFinal(text),
    });
  }

  private onPartial(text: string): void {
    if (!this.deps.isEnabled()) return;
    const decision = this.tracker.onPartial(text, this.deps.now());
    this.plan(decision.dueAt);
  }

  private onFinal(text: string): void {
    if (!this.deps.isEnabled()) {
      this.tracker.reset();
      return;
    }
    this.cancelTimer?.();
    this.cancelTimer = null;
    const decision: FinalDecision = this.tracker.onFinal(text, this.deps.now());
    if (decision.run) {
      this.deps.onCommand(decision.run.kind);
    }
    // The phrases already run never reach a composer or an agent: only the remainder goes on.
    this.deps.onRemainder?.(decision.remainder);
  }

  /** Asks the tracker what a due date decided, when the timer fires. */
  tick(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (!this.deps.isEnabled()) return;
    const decision = this.tracker.onTick(this.deps.now());
    if (decision.run) {
      this.deps.onCommand(decision.run.kind);
    }
  }

  private plan(dueAt: number | undefined): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    if (dueAt === undefined) return;
    const delay = Math.max(0, dueAt - this.deps.now());
    this.cancelTimer = this.deps.schedule(() => this.tick(), delay);
  }

  /** Forgets the request in flight: a new dictation is a new request. */
  reset(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.tracker.reset();
  }

  dispose(): void {
    this.reset();
    this.unsubscribe();
  }
}
