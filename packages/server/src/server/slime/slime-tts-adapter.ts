import { Readable } from "node:stream";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

import type { TextToSpeechProvider } from "../speech/speech-provider.js";
import { decodePcm16AudioInput } from "../speech/audio.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisOptions,
} from "./slime-provider.js";
import { SlimeSpeechProviderUnavailableError } from "./slime-provider.js";

/**
 * The voice of voice mode, read for the Slime: an OpenAI-compatible server or the local model
 * already behind the speech service, wrapped in the shape the Slime asks for. Its audio leaves
 * as WAV or as a format string; it is decoded to signed PCM, 16 bits, little endian.
 */
export class AdaptedTextToSpeechProvider implements SlimeSpeechProvider {
  public readonly id: string;
  private readonly resolve: () => TextToSpeechProvider | null;
  private disposed = false;

  constructor(id: string, resolve: () => TextToSpeechProvider | null) {
    this.id = id;
    this.resolve = resolve;
  }

  public async synthesize(
    text: string,
    _options?: SlimeSpeechSynthesisOptions,
  ): Promise<SlimeSpeechSynthesis> {
    if (this.disposed) {
      throw new Error("The provider is closed");
    }
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("Cannot read an empty sentence");
    }
    const provider = this.resolve();
    if (!provider) {
      throw new SlimeSpeechProviderUnavailableError(
        "The text-to-speech service of this daemon is not ready",
      );
    }
    const { stream, format } = await provider.synthesizeSpeech(trimmed);
    const pieces: Buffer[] = [];
    for await (const piece of stream) {
      pieces.push(typeof piece === "string" ? Buffer.from(piece) : Buffer.from(piece));
    }
    const buffer = Buffer.concat(pieces);
    const { sampleRate, pcm16 } = decodePcm16AudioInput(buffer, format, 24_000);
    if (pcm16.length === 0) {
      throw new Error("The text-to-speech service produced no audio");
    }
    return {
      stream: Readable.from([pcm16]),
      format: { encoding: "pcm_s16le", sampleRate, channels: 1 },
    };
  }

  public async listVoices(): Promise<SlimeSpeechVoice[]> {
    // The wrapped providers expose no voice list of their own; the Slime shows none.
    return [];
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
  }
}
