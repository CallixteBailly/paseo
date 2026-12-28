import { execFile } from "node:child_process";
import type { StoredSchedule } from "@getpaseo/protocol/schedule/types";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";

/**
 * Whether the machine is awake for good. A laptop closed on its battery sleeps and only wakes for
 * some seconds every few minutes; the daemon runs in those short wakes, a timer fires there, and
 * a scheduled run that starts then loses its network at once and its agent at the next sleep. So
 * the daemon keeps a heartbeat: a gap between two beats means the machine slept, and an occurrence
 * that waited longer than its hour of grace is recorded missed instead of running late.
 */

/** How often the heartbeat beats. */
export const AWAKE_BEAT_MS = 15_000;
/** A gap between two beats longer than this: the machine slept in between. */
export const AWAKE_GAP_MS = 45_000;
/** The machine must have stayed awake this long, without a break, after a wake, before a run starts. */
export const AWAKE_STEADY_MS = 120_000;
/** How long an answer of the hardware stands: two questions in a row do not ask it twice. */
const POWER_ANSWER_TTL_MS = 60_000;
/** How long a question to the hardware may take. */
const POWER_QUESTION_MS = 3_000;

/** What the hardware says of the machine. */
export interface PowerState {
  lidClosed: boolean;
  onBattery: boolean;
}

/** Asks the machine. Null when it cannot be asked: another system, or a question that failed. */
export type PowerProbe = () => Promise<PowerState | null>;

export interface MachineAwakeOptions {
  /** The clock of the machine, in milliseconds. */
  now?: () => number;
  /** Starts the heartbeat; returns the way to stop it. Injected by tests. */
  scheduler?: (beat: () => void, milliseconds: number) => () => void;
  /** Asks the machine about its lid and its battery. Defaults to the macOS questions. */
  probe?: PowerProbe;
  /** The platform of the machine; the lid and the battery are asked on darwin only. */
  platform?: NodeJS.Platform;
}

async function askCommand(file: string, args: string[]): Promise<string | null> {
  return await new Promise((resolve) => {
    execFile(file, args, { timeout: POWER_QUESTION_MS }, (error, stdout) => {
      if (error || typeof stdout !== "string") {
        resolve(null);
        return;
      }
      resolve(stdout);
    });
  });
}

/** Whether the lid of a Mac is closed. Null when the question failed. */
async function readLid(): Promise<string | null> {
  return await askCommand("/usr/sbin/ioreg", ["-r", "-k", "AppleClamshellState", "-d", "4"]);
}

/** Whether a Mac draws from its battery. Null when the question failed. */
async function readBattery(): Promise<string | null> {
  return await askCommand("/usr/bin/pmset", ["-g", "batt"]);
}

/**
 * Asks a Mac whether its lid is closed and whether it runs on its battery. Null on another system
 * or when both questions failed: nothing then holds a scheduled run but the steadiness of the wake.
 */
export const readMacPower: PowerProbe = async () => {
  const [lid, battery] = await Promise.all([readLid(), readBattery()]);
  if (lid === null && battery === null) {
    return null;
  }
  return {
    lidClosed: lid !== null && lid.includes('"AppleClamshellState" = Yes'),
    onBattery: battery !== null && battery.includes("Battery Power"),
  };
};

/** What a due occurrence does now. */
export type AwakeVerdict = "run" | "hold" | "miss";

/** The answer of the gate: the verdict, and when the machine was last seen awake. */
export interface AwakeGate {
  verdict: AwakeVerdict;
  wokeAt: string | null;
}

export class MachineAwakeWatch {
  private readonly now: () => number;
  private readonly probe: PowerProbe | null;
  private readonly platform: NodeJS.Platform;
  private readonly stopHeartbeat: (() => void) | null;
  private stopped = false;
  private lastBeat: number | null = null;
  private wokeAt: number | null = null;
  private asking: Promise<PowerState | null> | null = null;
  private askedAt: number | null = null;
  private answer: PowerState | null = null;

  constructor(options: MachineAwakeOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.platform = options.platform ?? process.platform;
    this.probe = options.probe ?? (this.platform === "darwin" ? readMacPower : null);
    const beat = (): void => {
      this.beat();
    };
    if (options.scheduler) {
      this.stopHeartbeat = options.scheduler(beat, AWAKE_BEAT_MS) ?? null;
    } else {
      const timer = setInterval(beat, AWAKE_BEAT_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.stopHeartbeat = () => {
        clearInterval(timer);
      };
    }
  }

  /** One beat of the heartbeat. A beat that comes late, after a sleep, is the wake. */
  beat(): void {
    this.noteBeat(this.now());
  }

  /** Records a beat, and the wake it reveals when it comes after a gap. */
  private noteBeat(at: number): void {
    if (this.lastBeat !== null && at - this.lastBeat > AWAKE_GAP_MS) {
      this.wokeAt = at;
    }
    this.lastBeat = at;
  }

  /** The clock the watch reads, for tests and callers that place a wake in time. */
  nowMs(): number {
    return this.now();
  }

  /** When the machine last woke, as the heartbeat saw it. Null when no wake was seen. */
  lastWakeAt(): number | null {
    return this.wokeAt;
  }

  /**
   * Whether the machine has stayed awake long enough to run: true once two minutes passed after
   * the last wake, and true when no wake was seen at all.
   */
  isSteady(at: number = this.now()): boolean {
    if (this.wokeAt === null) {
      return true;
    }
    return at - this.wokeAt >= AWAKE_STEADY_MS;
  }

  /** The last answer of the hardware, asked again when it is old, and only on darwin. */
  private async ask(at: number): Promise<PowerState | null> {
    if (this.probe === null) {
      return null;
    }
    if (this.askedAt !== null && at - this.askedAt < POWER_ANSWER_TTL_MS) {
      return this.answer;
    }
    if (this.asking) {
      return this.asking;
    }
    const request = this.probe();
    this.asking = request
      .catch(() => null)
      .then((answer) => {
        this.answer = answer;
        this.askedAt = at;
        this.asking = null;
        return answer;
      });
    return this.asking;
  }

  /**
   * What a due occurrence does now: held while the machine is not steady or its lid is closed on
   * battery; missed when the wake that revealed the due time came over the hour of grace past it;
   * run otherwise. A machine that starts with a stale next run and no wake seen keeps paseo's
   * catch-up. The gate reads the clock before anything else, so it registers the wake itself when
   * its beat would come late: the tick must not answer off a stale beat only because it ran
   * before the heartbeat's timer.
   */
  async gate(
    schedule: Pick<StoredSchedule, "nextRunAt">,
    at: number = this.now(),
  ): Promise<AwakeGate> {
    this.noteBeat(at);
    const power = await this.ask(at);
    const wokeAt = this.wokeAt === null ? null : new Date(this.wokeAt).toISOString();
    if (power !== null && power.lidClosed && power.onBattery) {
      return { verdict: "hold", wokeAt };
    }
    if (this.wokeAt !== null) {
      if (!this.isSteady(at)) {
        return { verdict: "hold", wokeAt };
      }
      const due = schedule.nextRunAt === null ? null : Date.parse(schedule.nextRunAt);
      if (
        due !== null &&
        Number.isFinite(due) &&
        this.wokeAt >= due &&
        this.wokeAt - due > ROUTINE_LIMITS.graceMs
      ) {
        return { verdict: "miss", wokeAt };
      }
    }
    return { verdict: "run", wokeAt };
  }

  /** Stops the heartbeat. Stopping twice is the same as stopping once. */
  stop(): void {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    this.stopHeartbeat?.();
  }
}
