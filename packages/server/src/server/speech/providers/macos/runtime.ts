import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type pino from "pino";
import { Readable } from "node:stream";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

import { parsePcm16MonoWav } from "../../audio.js";
import { createSayProcessEnv } from "../../../paseo-env.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisOptions,
} from "../../../slime/slime-provider.js";
import { SlimeSpeechProviderUnavailableError } from "../../../slime/slime-provider.js";
import { parseSayVoices, pickSayVoiceId } from "./say-voices.js";

// The output of the say command: signed 16 bits, little endian, one channel, 22 050 Hz.
export const MACOS_TTS_SAMPLE_RATE = 22_050;
// The default pace of the system voice, in words per minute; speed multiplies it.
const MACOS_TTS_BASE_RATE = 175;
const TEMP_DIR_PREFIX = "paseo-slime-say-";

// A synthesis of one sentence is bounded: half a minute of slack, plus half a minute for each
// thousand characters the sentence goes past, and never more than five minutes.
export const SAY_SYNTHESIS_TIMEOUT_BASE_MS = 30_000;
export const SAY_SYNTHESIS_TIMEOUT_PER_1000_CHARS_MS = 30_000;
export const SAY_SYNTHESIS_TIMEOUT_MAX_MS = 300_000;

/** The bound for one sentence: its length sizes it, so a long read is never cut short. */
export function saySynthesisTimeoutMs(text: string): number {
  const thousands = Math.floor(Math.max(0, text.length - 1) / 1_000);
  const perChars = thousands * SAY_SYNTHESIS_TIMEOUT_PER_1000_CHARS_MS;
  return Math.min(SAY_SYNTHESIS_TIMEOUT_MAX_MS, SAY_SYNTHESIS_TIMEOUT_BASE_MS + perChars);
}

export interface SayCommandTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** One run of the say command: the input it is given, its stopper, and the answer it will give. */
export interface SayCommandHandle {
  /** The standard input of the child; the provider ends it at once, right after the spawn. */
  stdin: { end(): void };
  /** Stops the command; a synthesis that went on too long is killed with it. */
  kill(signal?: NodeJS.Signals | number): void;
  /** The stdout of the command, or one sentence of failure (missing, failed, or stopped). */
  done: Promise<string>;
}

export interface SayCommandRunner {
  /** Spawns `say` with the arguments and returns its handle; nothing waits here. */
  run(args: string[]): SayCommandHandle;
}

/** The runner the daemon uses: the `say` command of the system, in a small environment. */
export function createProcessSayRunner(sayPath: string): SayCommandRunner {
  return {
    run(args) {
      const child = spawn(sayPath, args, {
        env: createSayProcessEnv(process.env),
      });
      const done = new Promise<string>((resolve, reject) => {
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on("data", (piece: Buffer) => stdout.push(piece));
        child.stderr.on("data", (piece: Buffer) => stderr.push(piece));
        let failure: Error | null = null;
        child.on("error", (error) => {
          failure = error;
        });
        child.on("close", (code, signal) => {
          if (failure) {
            const missing = (failure as NodeJS.ErrnoException).code === "ENOENT";
            reject(
              new SlimeSpeechProviderUnavailableError(
                missing
                  ? "The say command is not on this system"
                  : `The say command could not start: ${failure.message}`,
              ),
            );
            return;
          }
          if (code !== 0) {
            reject(
              new Error(
                `The say command failed (${code}): ${Buffer.concat(stderr).toString("utf8").trim()}`,
              ),
            );
            return;
          }
          if (signal) {
            // The provider stopped it: too slow, or the daemon let the voice go.
            reject(new Error(`The say command was stopped (${signal})`));
            return;
          }
          resolve(Buffer.concat(stdout).toString("utf8"));
        });
      });
      return {
        stdin: child.stdin,
        kill(signal) {
          try {
            child.kill(signal);
          } catch {
            // Nothing left to kill.
          }
        },
        done,
      };
    },
  };
}

export interface MacOsSayProviderConfig {
  /** One of the names `say -v '?'` lists; left out, the system default reads. */
  voice?: string;
  /** A multiplier on the pace of the voice. */
  speed?: number;
  /** Injected by tests; defaults to the `say` of the system. */
  sayPath?: string;
  runner?: SayCommandRunner;
  /** Injected by tests; defaults to the timers of the process. */
  timers?: SayCommandTimers;
}

export class MacOsSayProvider implements SlimeSpeechProvider {
  public readonly id = "macos" as const;
  private readonly voice: string | undefined;
  private readonly speed: number;
  private readonly runner: SayCommandRunner;
  private readonly timers: SayCommandTimers;
  private readonly logger: pino.Logger;
  private voicesPromise: Promise<SlimeSpeechVoice[]> | null = null;
  private readonly running = new Set<SayCommandHandle>();
  private disposed = false;

  constructor(config: MacOsSayProviderConfig, logger: pino.Logger) {
    this.voice = config.voice;
    this.speed = clampSpeed(config.speed);
    this.logger = logger.child({ module: "slime", provider: "macos" });
    this.runner = config.runner ?? createProcessSayRunner(config.sayPath ?? "/usr/bin/say");
    this.timers = config.timers ?? {
      setTimeout: (handler, timeoutMs) => setTimeout(handler, timeoutMs),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  /** True when the command answers; a system without `say` has no voice of the system. */
  public async isAvailable(): Promise<boolean> {
    try {
      await this.startCommand(["-v", "?"]).done;
      return true;
    } catch (error) {
      this.logger.debug({ err: error }, "The say command is unavailable");
      return false;
    }
  }

  public async synthesize(
    text: string,
    options?: SlimeSpeechSynthesisOptions,
  ): Promise<SlimeSpeechSynthesis> {
    if (this.disposed) {
      throw new Error("The provider of the voice of the system is closed");
    }
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("Cannot read an empty sentence");
    }
    // `say` writes its audio to a file of a temporary folder: the raw PCM of one sentence,
    // read back in chunks and removed at once. The asynchronous helpers of node:fs are the
    // form this repository allows in the daemon (its lint refuses the synchronous ones).
    const dir = await mkdtemp(path.join(tmpdir(), TEMP_DIR_PREFIX));
    const outputFile = path.join(dir, "sentence.wav");
    try {
      const voice = await this.resolveVoice(options?.language);
      const args = [
        "-o",
        outputFile,
        "--file-format=WAVE",
        `--data-format=LEI16@${MACOS_TTS_SAMPLE_RATE}`,
      ];
      if (voice) {
        args.push("-v", voice);
      }
      if (this.speed !== 1) {
        args.push("-r", String(Math.round(MACOS_TTS_BASE_RATE * this.speed)));
      }
      // The double dash closes the options: a sentence that starts with a dash is a bullet
      // of a list, it stays text and `say` never reads a file of the host with it.
      args.push("--", trimmed);
      const handle = this.startCommand(args);
      let timedOut = false;
      const timer = this.timers.setTimeout(() => {
        timedOut = true;
        handle.kill("SIGKILL");
      }, saySynthesisTimeoutMs(trimmed));
      try {
        await handle.done;
      } catch (error) {
        if (timedOut) {
          throw new Error("The say command did not finish the sentence in time and was stopped", {
            cause: error,
          });
        }
        throw error;
      } finally {
        this.timers.clearTimeout(timer);
      }
      const wav = await readFile(outputFile);
      const { sampleRate, pcm16 } = parsePcm16MonoWav(wav);
      if (sampleRate !== MACOS_TTS_SAMPLE_RATE) {
        throw new Error(`Unexpected sample rate from the say command: ${sampleRate}`);
      }
      if (pcm16.length === 0) {
        throw new Error("The say command produced no audio");
      }
      return {
        stream: Readable.from([pcm16]),
        format: { encoding: "pcm_s16le", sampleRate, channels: 1 },
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  public async listVoices(): Promise<SlimeSpeechVoice[]> {
    if (!this.voicesPromise) {
      this.voicesPromise = this.startCommand(["-v", "?"]).done.then(parseSayVoices);
      this.voicesPromise.catch(() => {
        this.voicesPromise = null;
      });
    }
    return this.voicesPromise;
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    this.voicesPromise = null;
    // A synthesis under way is stopped with the voice. The stops settle on a later tick, so
    // the set is not changed while it is walked.
    for (const handle of this.running) {
      handle.kill("SIGKILL");
    }
    this.running.clear();
  }

  /** Spawns one command, ends its input at once and keeps it until it settles. */
  private startCommand(args: string[]): SayCommandHandle {
    const handle = this.runner.run(args);
    // `say` reads no input here: ended at once, so it never waits on the daemon, and a
    // sentence piped in by accident is never read.
    try {
      handle.stdin.end();
    } catch {
      // A command already gone cannot be fed.
    }
    this.running.add(handle);
    handle.done.then(
      () => this.running.delete(handle),
      () => this.running.delete(handle),
    );
    return handle;
  }

  /**
   * The voice of one sentence: the one configured, else one that speaks the language of the
   * text, else none, and the system default reads.
   */
  private async resolveVoice(language: string | undefined): Promise<string | undefined> {
    if (this.voice) {
      return this.voice;
    }
    if (!language) {
      return undefined;
    }
    const voices = await this.listVoices();
    return pickSayVoiceId(voices, language);
  }
}

function clampSpeed(speed: number | undefined): number {
  if (speed === undefined || !Number.isFinite(speed)) return 1;
  return Math.min(5, Math.max(0.25, speed));
}
