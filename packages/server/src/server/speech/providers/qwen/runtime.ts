import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pino from "pino";
import { Readable } from "node:stream";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

import { parsePcm16MonoWav } from "../../audio.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisOptions,
} from "../../../slime/slime-provider.js";
import { SlimeSpeechProviderUnavailableError } from "../../../slime/slime-provider.js";
import { QwenWorkerProcess } from "./qwen-worker-process.js";

// The repositories of the cache of Hugging Face, one per model of the settings.
export const QWEN_MODEL_CUSTOM = "mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit";
export const QWEN_MODEL_DESIGN = "mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-8bit";

/** The nine preset speakers of the custom model, as the model names them. */
export const QWEN_CUSTOM_SPEAKERS = [
  "Uncle_Fu",
  "Dylan",
  "Eric",
  "Ryan",
  "Aiden",
  "Ono_Anna",
  "Sohee",
  "Serena",
  "Vivian",
] as const;

/** The languages the models read, as their own names; anything else reads as "auto". */
export const QWEN_LANGUAGES = [
  "chinese",
  "english",
  "german",
  "italian",
  "portuguese",
  "spanish",
  "japanese",
  "korean",
  "french",
  "russian",
] as const;

const TEMP_DIR_PREFIX = "paseo-slime-qwen-";

export interface QwenTtsProviderConfig {
  /** "custom" reads with a preset speaker, "design" creates a voice from its description. */
  model?: "custom" | "design";
  /** One of the nine presets of the custom model. */
  speaker?: string;
  /** An instruction of style (custom) or the description of the voice (design). */
  instruct?: string;
  speed?: number;
  /** The interpreter that holds mlx-audio. Without it, the provider does not exist. */
  pythonPath?: string;
  /** The worker on the disk; defaults to the one shipped next to this file. */
  workerPath?: string;
  /** Injected by tests; defaults to a real QwenWorkerProcess. */
  createWorker?: () => Pick<
    QwenWorkerProcess,
    "request" | "open" | "cancel" | "unload" | "dispose" | "isBroken"
  >;
}

interface WorkerSynthesisResult extends Record<string, unknown> {
  samples: number;
  sampleRate: number;
  outPath: string;
  elapsedMs: number;
}

export function resolveQwenWorkerPath(moduleUrl: string): string {
  return fileURLToPath(new URL("./assets/qwen_worker.py", moduleUrl));
}

/** The longest interpreter path the settings accept, in characters. */
export const QWEN_PYTHON_PATH_MAX_CHARS = 4_096;

/**
 * The interpreter of the worker is an absolute path of a bounded length, or the site is
 * refused with one sentence: a relative path would depend on the folder the daemon runs in.
 */
export function assertQwenPythonPath(pythonPath: string): void {
  if (!path.isAbsolute(pythonPath) || pythonPath.length > QWEN_PYTHON_PATH_MAX_CHARS) {
    throw new Error(
      "The pythonPath of the Qwen voice must be an absolute path of at most 4096 characters",
    );
  }
}

export class QwenTtsProvider implements SlimeSpeechProvider {
  public readonly id = "qwen" as const;
  private readonly model: "custom" | "design";
  private readonly speaker: string | undefined;
  private readonly instruct: string | undefined;
  private readonly speed: number;
  private readonly logger: pino.Logger;
  private readonly worker: Pick<
    QwenWorkerProcess,
    "request" | "open" | "cancel" | "unload" | "dispose" | "isBroken"
  >;
  private disposed = false;

  constructor(config: QwenTtsProviderConfig, logger: pino.Logger) {
    if (!config.pythonPath || !config.pythonPath.trim()) {
      throw new SlimeSpeechProviderUnavailableError(
        "No Python interpreter is configured for the Qwen voice; set pythonPath in its settings, and nothing is downloaded or installed",
      );
    }
    this.model = config.model ?? "custom";
    this.speaker = config.speaker?.trim() || "Vivian";
    this.instruct = config.instruct?.trim() || undefined;
    this.speed = clampSpeed(config.speed);
    this.logger = logger.child({ module: "slime", provider: "qwen" });
    this.worker =
      config.createWorker?.() ??
      new QwenWorkerProcess({
        pythonPath: config.pythonPath,
        workerPath: config.workerPath ?? resolveQwenWorkerPath(import.meta.url),
        logger,
      });
  }

  public async synthesize(
    text: string,
    options?: SlimeSpeechSynthesisOptions,
  ): Promise<SlimeSpeechSynthesis> {
    if (this.disposed) {
      throw new Error("The provider of the Qwen voice is closed");
    }
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("Cannot read an empty sentence");
    }
    // One sentence, one file: the worker writes a WAV in a temporary folder, the daemon reads
    // its PCM back in chunks and removes the folder at once.
    const dir = await mkdtemp(path.join(tmpdir(), TEMP_DIR_PREFIX));
    const outPath = path.join(dir, "sentence.wav");
    try {
      const handle = this.worker.open<WorkerSynthesisResult>({
        op: "synthesize",
        model: this.model,
        text: trimmed,
        speaker: this.model === "custom" ? this.speaker : undefined,
        instruct: this.instruct,
        speed: this.speed,
        language: options?.language,
        outPath,
      });
      // A signal that closes drops the request of the worker: the waiter is released at once
      // and the worker skips the sentence when its turn comes.
      const signal = options?.signal;
      if (signal) {
        if (signal.aborted) {
          handle.cancel();
        } else {
          const onAbort = () => handle.cancel();
          signal.addEventListener("abort", onAbort, { once: true });
          void handle.answer.then(
            () => signal.removeEventListener("abort", onAbort),
            () => signal.removeEventListener("abort", onAbort),
          );
        }
      }
      const result = await handle.answer;
      const wav = await readFile(result.outPath);
      const { sampleRate, pcm16 } = parsePcm16MonoWav(wav);
      if (pcm16.length === 0) {
        throw new Error("The Qwen worker produced no audio");
      }
      this.logger.debug(
        { samples: result.samples, elapsedMs: result.elapsedMs, chars: trimmed.length },
        "The Qwen worker synthesized one sentence",
      );
      return {
        stream: Readable.from([pcm16]),
        format: { encoding: "pcm_s16le", sampleRate, channels: 1 },
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  public async listVoices(): Promise<SlimeSpeechVoice[]> {
    if (this.model === "design") {
      return [
        {
          id: "design",
          label: "A voice created from the instruction of the settings",
          languages: [...QWEN_LANGUAGES],
        },
      ];
    }
    return QWEN_CUSTOM_SPEAKERS.map((name) => ({
      id: name,
      label: name.replace(/_/g, " "),
      languages: [...QWEN_LANGUAGES],
    }));
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    await this.worker.dispose();
  }
}

function clampSpeed(speed: number | undefined): number {
  if (speed === undefined || !Number.isFinite(speed)) return 1;
  return Math.min(5, Math.max(0.25, speed));
}
