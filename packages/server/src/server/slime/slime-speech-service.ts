import type pino from "pino";
import type { Readable } from "node:stream";
import type { SlimeSpeechState, SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";
import { SLIME_SPEECH_LIMITS } from "@getpaseo/protocol/slime/speech";

import type { SlimeSpeechProviderChoice } from "../speech/speech-settings.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisFormat,
} from "./slime-provider.js";
import { SlimeSpeechProviderUnavailableError } from "./slime-provider.js";

/**
 * The voice of the Slime, one service per daemon. It holds a queue of readings, synthesizes
 * their sentences one by one, sends the audio of each sentence in chunks to the one client
 * that plays it, tells every client that listens where the reading stands, and repeats the
 * state of the voice of one client to the others.
 */

export const SLIME_SPEECH_WATCHDOG_MS = 15_000;
export const SLIME_SPEECH_MAX_READINGS = 5;

export interface SlimeSpeechTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What a client of the Slime can be sent: the state of a reading, the audio, the voice of another. */
export type SlimeClientMessage =
  | {
      type: "slime_speech_state";
      payload: {
        speechId: string;
        state: SlimeSpeechState;
        sentenceIndex: number;
        sentenceCount: number;
        speaker: boolean;
        error?: string;
      };
    }
  | {
      type: "slime_speech_audio";
      payload: {
        speechId: string;
        sentenceIndex: number;
        chunkIndex: number;
        isLastChunk: boolean;
        audio: string;
        format: SlimeSpeechSynthesisFormat;
      };
    }
  | {
      type: "slime_voice_state_changed";
      payload: { clientId: string; voice: SlimeVoiceStateValue | null };
    };

export interface SlimeSpeechClient {
  /** An opaque id of the client, announced to the other clients beside its voice. */
  readonly clientId: string;
  send(message: SlimeClientMessage): void;
}

/** The states of a voice a client reports; `speaking` and `idle` are never sent on the wire. */
export type SlimeVoiceStateValue = "listening" | "thinking" | "standby";

export interface SlimeSpeakOutcome {
  speechId: string | null;
  error: string | null;
}

export interface SlimeStopOutcome {
  stopped: string[];
}

export interface SlimeVoicesOutcome {
  provider: string;
  voices: SlimeSpeechVoice[];
  error: string | null;
}

interface Reading {
  id: string;
  sentences: string[];
  language?: string;
  state: SlimeSpeechState;
  /** The sentence the audience is on, or will be on next. */
  sentenceIndex: number;
  /** True once a stop or a drop asked this reading to go. */
  cancelled: boolean;
  /** The synthesis of the sentence that plays next, asked early while one plays. */
  inFlight: { index: number; cancelled: boolean } | null;
  /** A synthesis already done, waiting for the sentence before it to end. */
  ready: { index: number; synthesis: SlimeSpeechSynthesis } | null;
  watchdog: unknown;
}

interface VoiceEntry {
  client: SlimeSpeechClient;
  voice: SlimeVoiceStateValue | null;
}

export interface SlimeSpeechServiceOptions {
  logger: pino.Logger;
  timers?: SlimeSpeechTimers;
  /** Builds the provider of a choice; null or a throw means this daemon has no such voice. */
  createProvider: (choice: SlimeSpeechProviderChoice) => SlimeSpeechProvider | null;
  watchdogMs?: number;
  maxReadings?: number;
}

export class SlimeSpeechService {
  private readonly logger: pino.Logger;
  private readonly timers: SlimeSpeechTimers;
  private readonly createProvider: SlimeSpeechServiceOptions["createProvider"];
  private readonly watchdogMs: number;
  private readonly maxReadings: number;

  private audience = new Map<string, VoiceEntry>();
  private speakerClientId: string | null = null;
  private queued: Reading[] = [];
  private current: Reading | null = null;
  private provider: SlimeSpeechProvider | null = null;
  private providerChoice: SlimeSpeechProviderChoice | null = null;
  private nextReadingId = 0;
  private nextClientId = 0;
  private stopped = false;

  constructor(options: SlimeSpeechServiceOptions) {
    this.logger = options.logger.child({ module: "slime-speech" });
    this.timers = options.timers ?? {
      setTimeout: (handler, timeoutMs) => setTimeout(handler, timeoutMs),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
    this.createProvider = options.createProvider;
    this.watchdogMs = options.watchdogMs ?? SLIME_SPEECH_WATCHDOG_MS;
    this.maxReadings = options.maxReadings ?? SLIME_SPEECH_MAX_READINGS;
  }

  /** A handle the session adapter keeps; it goes away with the connection. */
  public createClient(send: (message: SlimeClientMessage) => void): SlimeSpeechClient {
    const clientId = `slime-client-${(this.nextClientId += 1)}`;
    return { clientId, send };
  }

  /** The settings changed: the provider is rebuilt on the next request that needs one. */
  public reconfigure(choice: SlimeSpeechProviderChoice): void {
    if (
      this.providerChoice &&
      choiceFingerprint(this.providerChoice) === choiceFingerprint(choice)
    ) {
      return;
    }
    const previous = this.provider;
    this.provider = null;
    this.providerChoice = choice;
    if (previous) {
      void previous.dispose().catch((error) => {
        this.logger.warn({ err: error }, "The voice of the Slime failed to let go");
      });
    }
  }

  /** A client asks to listen: the first is the speaker until it goes or stops. */
  public listen(client: SlimeSpeechClient, listening: boolean): { speaker: boolean } {
    if (listening) {
      if (!this.audience.has(client.clientId)) {
        this.audience.set(client.clientId, { client, voice: null });
      }
      if (!this.speakerClientId) {
        this.speakerClientId = client.clientId;
        this.logger.info({ clientId: client.clientId }, "A client became the speaker of the Slime");
      }
      return { speaker: this.speakerClientId === client.clientId };
    }
    this.removeClient(client, { announceSilent: false });
    return { speaker: false };
  }

  /** A client goes away: it leaves the audience and its voice is announced silent. */
  public clientClosed(client: SlimeSpeechClient): void {
    this.removeClient(client, { announceSilent: true });
  }

  /** A reading is asked. Without a listener there is nothing to say; without a voice either. */
  public speak(sentences: string[], language?: string): SlimeSpeakOutcome {
    if (this.stopped) {
      return { speechId: null, error: "The voice of the Slime is shutting down" };
    }
    if (this.audience.size === 0) {
      return { speechId: null, error: "Nobody listens: ask to listen before the Slime reads" };
    }
    const provider = this.requireProvider();
    if (provider instanceof Error) {
      return { speechId: null, error: provider.message };
    }
    const reading: Reading = {
      id: `slime-speech-${(this.nextReadingId += 1)}`,
      sentences: [...sentences],
      ...(language !== undefined ? { language } : {}),
      state: "queued",
      sentenceIndex: 0,
      cancelled: false,
      inFlight: null,
      ready: null,
      watchdog: null,
    };
    this.queued.push(reading);
    this.emitState(reading);
    // Five readings at most, the reading that plays counts in it: the oldest waiting leaves.
    while (this.queued.length + (this.current ? 1 : 0) > this.maxReadings) {
      const dropped = this.queued.shift()!;
      this.logger.info({ speechId: dropped.id }, "A reading was dropped: the queue was full");
      this.finishReading(dropped, "stopped", "Dropped: too many readings wait");
    }
    this.pump();
    return { speechId: reading.id, error: null };
  }

  /** A stop by id, or of every reading. A synthesis under way is cancelled too. */
  public stop(speechId: string | null): SlimeStopOutcome {
    const targets: Reading[] = [];
    if (this.current && (speechId === null || this.current.id === speechId)) {
      targets.push(this.current);
    }
    for (const reading of this.queued) {
      if (speechId === null || reading.id === speechId) {
        targets.push(reading);
      }
    }
    for (const reading of targets) {
      this.cancelReading(reading, "stopped", null);
    }
    // A cancelled reading that was playing leaves the queue free for the next one.
    this.pump();
    return { stopped: targets.map((reading) => reading.id) };
  }

  /** The voices of the provider of the Slime; "none" when this daemon has no voice for it. */
  public async voices(): Promise<SlimeVoicesOutcome> {
    try {
      const provider = this.requireProvider();
      if (provider instanceof Error) {
        return { provider: "none", voices: [], error: provider.message };
      }
      return { provider: provider.id, voices: await provider.listVoices(), error: null };
    } catch (error) {
      return {
        provider: "none",
        voices: [],
        error: describeError(error),
      };
    }
  }

  /** The speaker tells what it plays; the next sentence is asked while one plays. */
  public playback(
    client: SlimeSpeechClient,
    message: { speechId: string; sentenceIndex: number; state: "started" | "ended" | "skipped" },
  ): void {
    const reading = this.findReading(message.speechId);
    if (!reading || reading.cancelled) {
      return;
    }
    if (this.speakerClientId !== client.clientId) {
      return;
    }
    if (reading.state !== "playing" && reading.state !== "synthesizing") {
      return;
    }
    this.cancelWatchdog(reading);
    if (message.sentenceIndex !== reading.sentenceIndex) {
      return;
    }
    if (message.state === "started") {
      this.prefetchNext(reading);
      return;
    }
    // ended or skipped: the sentence is behind the audience.
    if (reading.sentenceIndex + 1 >= reading.sentences.length) {
      this.finishReading(reading, "ended", null);
      this.pump();
      return;
    }
    reading.sentenceIndex += 1;
    const ready = reading.ready;
    if (ready && ready.index === reading.sentenceIndex) {
      reading.ready = null;
      void this.emitSynthesis(reading, ready.index, ready.synthesis);
      return;
    }
    if (!reading.inFlight) {
      this.startSentence(reading);
    }
  }

  /** The voice of one client, repeated to the other clients that listen. */
  public voiceState(client: SlimeSpeechClient, voice: SlimeVoiceStateValue | null): void {
    const entry = this.audience.get(client.clientId);
    if (!entry) {
      return;
    }
    entry.voice = voice;
    for (const other of this.audience.values()) {
      if (other.client.clientId === client.clientId) {
        continue;
      }
      other.client.send({
        type: "slime_voice_state_changed",
        payload: { clientId: client.clientId, voice },
      });
    }
  }

  /** The daemon stops: every reading goes and the provider is let go. */
  public async stopAll(): Promise<void> {
    this.stopped = true;
    const readings = [...this.queued];
    if (this.current) {
      readings.push(this.current);
    }
    for (const reading of readings) {
      this.cancelReading(reading, "stopped", "The daemon shuts down");
    }
    const provider = this.provider;
    this.provider = null;
    this.providerChoice = null;
    if (provider) {
      await provider.dispose().catch((error) => {
        this.logger.warn({ err: error }, "The voice of the Slime failed to let go");
      });
    }
  }

  // ------------------------------------------------------------------
  // The queue and its readings
  // ------------------------------------------------------------------

  private pump(): void {
    if (this.current || this.stopped) {
      return;
    }
    const reading = this.queued.shift();
    if (!reading) {
      return;
    }
    if (reading.cancelled) {
      this.pump();
      return;
    }
    this.current = reading;
    this.startSentence(reading);
  }

  private startSentence(reading: Reading, prefetch = false): void {
    const provider = this.provider;
    if (!provider) {
      this.finishReading(reading, "failed", "The voice of the Slime went away");
      this.pump();
      return;
    }
    // A prefetch makes the sentence that follows the one the audience hears.
    const index = prefetch ? reading.sentenceIndex + 1 : reading.sentenceIndex;
    const sentence = reading.sentences[index];
    if (sentence === undefined) {
      if (!prefetch) {
        this.finishReading(reading, "ended", null);
        this.pump();
      }
      return;
    }
    reading.inFlight = { index, cancelled: false };
    if (!prefetch) {
      // A prefetch leaves the state alone: the audience still hears the sentence before.
      reading.state = "synthesizing";
      this.emitState(reading);
    }
    provider
      .synthesize(
        sentence,
        reading.language !== undefined ? { language: reading.language } : undefined,
      )
      .then((synthesis) => {
        if (!reading.inFlight || reading.inFlight.index !== index) {
          // A stale answer: a newer sentence already owns the reading.
          void destroyQuietly(synthesis.stream);
          return undefined;
        }
        const cancelled = reading.inFlight.cancelled;
        reading.inFlight = null;
        if (cancelled || reading.cancelled) {
          void destroyQuietly(synthesis.stream);
          return undefined;
        }
        if (this.current !== reading) {
          void destroyQuietly(synthesis.stream);
          return undefined;
        }
        if (index === reading.sentenceIndex) {
          void this.emitSynthesis(reading, index, synthesis);
          return undefined;
        }
        // Asked early, while the sentence before it plays.
        reading.ready = { index, synthesis };
        return undefined;
      })
      .catch((error) => {
        if (reading.inFlight && reading.inFlight.index === index) {
          reading.inFlight = null;
        }
        if (reading.cancelled || this.current !== reading) {
          return undefined;
        }
        const unavailable = error instanceof SlimeSpeechProviderUnavailableError;
        const message = unavailable
          ? error.message
          : `The voice failed to make the audio: ${describeError(error)}`;
        this.finishReading(reading, "failed", message);
        this.pump();
        return undefined;
      });
  }

  private prefetchNext(reading: Reading): void {
    if (reading.sentenceIndex + 1 >= reading.sentences.length) {
      return;
    }
    if (reading.inFlight || reading.ready) {
      return;
    }
    this.startSentence(reading, true);
  }

  /** Sends the audio of one sentence in chunks to the speaker alone, then tells it plays. */
  private async emitSynthesis(
    reading: Reading,
    index: number,
    synthesis: SlimeSpeechSynthesis,
  ): Promise<void> {
    if (this.current !== reading || reading.cancelled || index !== reading.sentenceIndex) {
      void destroyQuietly(synthesis.stream);
      return;
    }
    const speaker = this.speakerHandle();
    try {
      const pcm = await readStream(synthesis.stream);
      if (this.current !== reading || reading.cancelled) {
        return;
      }
      const chunkBytes = SLIME_SPEECH_LIMITS.audioChunkBytes;
      let chunkIndex = 0;
      for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
        const chunk = pcm.subarray(offset, Math.min(pcm.length, offset + chunkBytes));
        if (chunk.length === 0) {
          break;
        }
        const isLastChunk = offset + chunkBytes >= pcm.length;
        if (speaker) {
          speaker.send({
            type: "slime_speech_audio",
            payload: {
              speechId: reading.id,
              sentenceIndex: index,
              chunkIndex,
              isLastChunk,
              audio: chunk.toString("base64"),
              format: synthesis.format,
            },
          });
        }
        chunkIndex += 1;
        if (isLastChunk) {
          break;
        }
      }
      reading.state = "playing";
      this.emitState(reading);
      this.armWatchdog(reading);
    } catch (error) {
      if (this.current === reading && !reading.cancelled) {
        this.finishReading(
          reading,
          "failed",
          `The audio could not be sent: ${describeError(error)}`,
        );
        this.pump();
      }
    }
  }

  private armWatchdog(reading: Reading): void {
    if (reading.watchdog !== null) {
      return;
    }
    reading.watchdog = this.timers.setTimeout(() => {
      reading.watchdog = null;
      if (this.current !== reading || reading.cancelled) {
        return;
      }
      this.logger.info({ speechId: reading.id }, "The speaker never confirmed the playback");
      this.finishReading(reading, "stopped", "The speaker never confirmed the playback");
      this.pump();
    }, this.watchdogMs);
  }

  private cancelWatchdog(reading: Reading): void {
    if (reading.watchdog !== null) {
      this.timers.clearTimeout(reading.watchdog);
      reading.watchdog = null;
    }
  }

  private cancelReading(reading: Reading, state: SlimeSpeechState, error: string | null): void {
    reading.cancelled = true;
    if (reading.inFlight) {
      reading.inFlight.cancelled = true;
    }
    if (reading.ready) {
      void destroyQuietly(reading.ready.synthesis.stream);
      reading.ready = null;
    }
    this.cancelWatchdog(reading);
    if (this.current === reading) {
      this.current = null;
    }
    const queueIndex = this.queued.indexOf(reading);
    if (queueIndex >= 0) {
      this.queued.splice(queueIndex, 1);
    }
    this.emitState(reading, state, ...(error ? [error] : []));
  }

  private finishReading(reading: Reading, state: SlimeSpeechState, error: string | null): void {
    if (reading.inFlight) {
      reading.inFlight.cancelled = true;
    }
    if (reading.ready) {
      void destroyQuietly(reading.ready.synthesis.stream);
      reading.ready = null;
    }
    this.cancelWatchdog(reading);
    if (this.current === reading) {
      this.current = null;
    }
    const queueIndex = this.queued.indexOf(reading);
    if (queueIndex >= 0) {
      this.queued.splice(queueIndex, 1);
    }
    this.emitState(reading, state, ...(error ? [error] : []));
  }

  private findReading(speechId: string): Reading | null {
    if (this.current?.id === speechId) {
      return this.current;
    }
    return this.queued.find((reading) => reading.id === speechId) ?? null;
  }

  // ------------------------------------------------------------------
  // The audience and the speaker
  // ------------------------------------------------------------------

  private removeClient(client: SlimeSpeechClient, options: { announceSilent: boolean }): void {
    const entry = this.audience.get(client.clientId);
    if (!entry) {
      return;
    }
    this.audience.delete(client.clientId);
    if (options.announceSilent) {
      for (const other of this.audience.values()) {
        other.client.send({
          type: "slime_voice_state_changed",
          payload: { clientId: client.clientId, voice: null },
        });
      }
    }
    if (this.speakerClientId === client.clientId) {
      const next = this.audience.keys().next();
      this.speakerClientId = next.done ? null : next.value;
      if (this.speakerClientId) {
        this.logger.info(
          { clientId: this.speakerClientId },
          "The next listener became the speaker of the Slime",
        );
      }
    }
  }

  private speakerHandle(): SlimeSpeechClient | null {
    if (!this.speakerClientId) {
      return null;
    }
    return this.audience.get(this.speakerClientId)?.client ?? null;
  }

  private emitState(
    reading: Reading,
    stateOverride?: SlimeSpeechState,
    ...errorParts: string[]
  ): void {
    const state = stateOverride ?? reading.state;
    const error = errorParts.find((part) => typeof part === "string" && part.length > 0);
    const speakerClientId = this.speakerClientId;
    for (const entry of this.audience.values()) {
      entry.client.send({
        type: "slime_speech_state",
        payload: {
          speechId: reading.id,
          state,
          sentenceIndex: reading.sentenceIndex,
          sentenceCount: reading.sentences.length,
          speaker: entry.client.clientId === speakerClientId,
          ...(error !== undefined ? { error } : {}),
        },
      });
    }
  }

  // ------------------------------------------------------------------
  // The provider
  // ------------------------------------------------------------------

  private requireProvider(): SlimeSpeechProvider | Error {
    if (this.provider) {
      return this.provider;
    }
    if (!this.providerChoice) {
      return new SlimeSpeechProviderUnavailableError("No settings reached the voice of the Slime");
    }
    try {
      const provider = this.createProvider(this.providerChoice);
      if (!provider) {
        return new SlimeSpeechProviderUnavailableError(
          "This daemon has no voice for the Slime: configure one in its settings",
        );
      }
      this.provider = provider;
      this.logger.info({ provider: provider.id }, "The voice of the Slime is ready");
      return provider;
    } catch (error) {
      return new SlimeSpeechProviderUnavailableError(describeError(error));
    }
  }
}

function choiceFingerprint(choice: SlimeSpeechProviderChoice): string {
  return JSON.stringify({ site: choice.site, source: choice.source });
}

async function readStream(stream: Readable): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for await (const piece of stream) {
    pieces.push(typeof piece === "string" ? Buffer.from(piece) : Buffer.from(piece));
  }
  return Buffer.concat(pieces);
}

async function destroyQuietly(stream: Readable): Promise<void> {
  try {
    stream.destroy();
  } catch {
    // A stream already gone cannot be destroyed twice.
  }
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // One sentence of error, never a stack.
  return message.split("\n")[0]!.slice(0, 500);
}
