import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type pino from "pino";
import { Readable } from "node:stream";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

import { parsePcm16MonoWav } from "../../audio.js";
import { createExternalProcessEnv } from "../../../paseo-env.js";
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

export interface SayCommandRunner {
  /** Runs `say` with the arguments and resolves its full stdout; rejects when it is missing or fails. */
  run(args: string[]): Promise<string>;
}

/** The runner the daemon uses: the `say` command of the system, in a clean environment. */
export function createProcessSayRunner(sayPath: string): SayCommandRunner {
  return {
    run(args) {
      return new Promise<string>((resolve, reject) => {
        const child = spawn(sayPath, args, {
          env: createExternalProcessEnv(process.env),
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on("data", (piece: Buffer) => stdout.push(piece));
        child.stderr.on("data", (piece: Buffer) => stderr.push(piece));
        let failure: Error | null = null;
        child.on("error", (error) => {
          failure = error;
        });
        child.on("close", (code) => {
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
          resolve(Buffer.concat(stdout).toString("utf8"));
        });
      });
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
}

export class MacOsSayProvider implements SlimeSpeechProvider {
  public readonly id = "macos" as const;
  private readonly voice: string | undefined;
  private readonly speed: number;
  private readonly runner: SayCommandRunner;
  private readonly logger: pino.Logger;
  private voicesPromise: Promise<SlimeSpeechVoice[]> | null = null;
  private disposed = false;

  constructor(config: MacOsSayProviderConfig, logger: pino.Logger) {
    this.voice = config.voice;
    this.speed = clampSpeed(config.speed);
    this.logger = logger.child({ module: "slime", provider: "macos" });
    this.runner = config.runner ?? createProcessSayRunner(config.sayPath ?? "/usr/bin/say");
  }

  /** True when the command answers; a system without `say` has no voice of the system. */
  public async isAvailable(): Promise<boolean> {
    try {
      await this.runner.run(["-v", "?"]);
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
      args.push(trimmed);
      await this.runner.run(args);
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
      this.voicesPromise = this.runner.run(["-v", "?"]).then(parseSayVoices);
      this.voicesPromise.catch(() => {
        this.voicesPromise = null;
      });
    }
    return this.voicesPromise;
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    this.voicesPromise = null;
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
