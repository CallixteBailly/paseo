import type { Readable } from "node:stream";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

/**
 * The voice the Slime reads with. One sentence at a time: a synthesis gives a stream of signed
 * PCM, 16 bits, little endian, and the shape of that audio, so the service can chunk it on the
 * wire. Every provider answers the voices it can read with, and lets go of what it holds.
 */
export interface SlimeSpeechSynthesisFormat {
  encoding: "pcm_s16le";
  sampleRate: number;
  channels: number;
}

export interface SlimeSpeechSynthesis {
  stream: Readable;
  format: SlimeSpeechSynthesisFormat;
}

export interface SlimeSpeechSynthesisOptions {
  /** The language of the text, as a BCP 47 tag ("fr-FR"); a provider with several voices picks one by it. */
  language?: string;
  /**
   * Closed by the service when the sentence is no longer wanted (the reading was stopped or
   * went past its bound): the provider stops the work it can stop.
   */
  signal?: AbortSignal;
}

export interface SlimeSpeechProvider {
  /** The provider the settings named ("macos", "qwen", "openai", "local"). */
  readonly id: string;
  synthesize(text: string, options?: SlimeSpeechSynthesisOptions): Promise<SlimeSpeechSynthesis>;
  listVoices(): Promise<SlimeSpeechVoice[]>;
  dispose(): Promise<void>;
}

/** A provider this daemon cannot run (no interpreter, no command, no model). */
export class SlimeSpeechProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlimeSpeechProviderUnavailableError";
  }
}
