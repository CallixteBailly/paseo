import { LiveShortcutTracker } from "@getpaseo/protocol/slime/live-shortcuts";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";

/**
 * The runner of the spoken shortcuts: it feeds the partials of the dictation (whichever target
 * dictates) to a `LiveShortcutTracker` and runs what the tracker decides, on a timer it owns. The
 * final of a dictation goes through `applyFinal`, which runs what the whole order decides and
 * answers with what is left of it: the phrases already run never reach a composer or an agent.
 * Every dictation is a request of its own: the tracker is reset after a final and when a new
 * dictation begins, so a phrase runs once per dictation and never stays spent for the session.
 *
 * Pure wiring on injected ports: the partial source, the clock and the scheduler are given, so a
 * test drives the time by hand.
 */

export interface LiveShortcutsRunnerDeps {
  /**
   * Whether this window may execute a command at all: the setting `slimeSpokenShortcuts` and,
   * on the desktop, whether it carries the voice. The dictation is followed and the phrases
   * spent whatever it answers: it gates the execution only.
   */
  isEnabled: () => boolean;
  now: () => number;
  /** Schedules a callback after `delayMs`; returns its canceller. */
  schedule: (callback: () => void, delayMs: number) => () => void;
  /** Subscribes to the partials of the dictation, with the id of the dictation in flight. */
  subscribePartials: (listener: (text: string, dictationId: string) => void) => () => void;
  /** Runs a shortcut of the table. */
  onCommand: (kind: LocalCommandKind) => void;
}

/**
 * The runner this window listens with, held for the surfaces that must run a final of their own
 * through the same table and the same spent phrases: the talk applies it to its own final in its
 * own filter, whatever the order the filters registered in. Null while the setting is off.
 */
interface MountedShortcuts {
  runner: LiveShortcutsRunner;
  /** True when the text echoes a reply that was read aloud in this window recently. */
  isEcho: (text: string) => boolean;
}
let mountedShortcuts: MountedShortcuts | null = null;

/** @internal Called by the mount of the wiring of the spoken shortcuts, not by the surfaces. */
export function holdShortcutsRunner(mounted: MountedShortcuts | null): void {
  mountedShortcuts = mounted;
}

/** The shortcuts this window listens with, or null when none are mounted. */
export function mountedShortcutsRunner(): MountedShortcuts | null {
  return mountedShortcuts;
}

export class LiveShortcutsRunner {
  private readonly deps: LiveShortcutsRunnerDeps;
  private readonly tracker = new LiveShortcutTracker();
  private cancelTimer: (() => void) | null = null;
  private lastDictationId: string | null = null;
  private readonly unsubscribe: () => void;

  constructor(deps: LiveShortcutsRunnerDeps) {
    this.deps = deps;
    this.unsubscribe = deps.subscribePartials((text, dictationId) =>
      this.onPartial(text, dictationId),
    );
  }

  private onPartial(text: string, dictationId: string): void {
    // A new dictation is a new request: what ran in the last one never carries over.
    if (dictationId !== this.lastDictationId) {
      this.lastDictationId = dictationId;
      this.tracker.reset();
    }
    // The dictation is followed whatever this window may run: a phrase it decides is spent for
    // the whole application, and the filter needs it to strip a final in a window that does not
    // execute. Only the execution asks isEnabled.
    const decision = this.tracker.onPartial(text, this.deps.now());
    this.plan(decision.dueAt);
  }

  /**
   * The final of a dictation: runs what the whole order decides at once, when this window may
   * run a command, and answers with what is left of it after the phrases already run came off,
   * the text to deliver to the composer. The phrases come off whatever this window may run: a
   * decided phrase belongs to no composer, even where it was not executed.
   */
  applyFinal(text: string): string {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const decision = this.tracker.onFinal(text, this.deps.now());
    if (decision.run && this.deps.isEnabled()) {
      this.deps.onCommand(decision.run.kind);
    }
    this.reset();
    return decision.remainder;
  }

  /** Asks the tracker what a due date decided, when the timer fires. */
  tick(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const decision = this.tracker.onTick(this.deps.now());
    // A due phrase is spent whatever this window may run, so the final never carries it twice;
    // only the execution asks isEnabled.
    if (decision.run && this.deps.isEnabled()) {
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

  /** Forgets the dictation in flight, with the phrases already run: a new request starts clean. */
  reset(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.lastDictationId = null;
    this.tracker.reset();
  }

  dispose(): void {
    this.reset();
    this.unsubscribe();
  }
}
