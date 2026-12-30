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
 * state of the voice of one client to the others. A reading that nobody confirms, a synthesis
 * that never ends, and a speaker that goes away mid-sentence are all bounded: the reading is
 * ended, and its audio is handed over whole to the successor of the speaker.
 */

export const SLIME_SPEECH_WATCHDOG_MS = 15_000;
/** The watchdog of the playback is never shorter than this, whatever the audio measures. */
export const SLIME_SPEECH_WATCHDOG_MIN_MS = 30_000;
/** The bound of one synthesis at the service. The worker takes 120 s; the service takes longer. */
export const SLIME_SPEECH_SYNTHESIS_TIMEOUT_MS = 180_000;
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
  /** True once the voice of the system took the place of the voice of the site for this reading. */
  fellBack: boolean;
  /** The synthesis of the sentence that plays next, asked early while one plays. */
  inFlight: {
    index: number;
    cancelled: boolean;
    /** Closed when the sentence is no longer wanted: the provider stops its work. */
    controller: AbortController;
    timer: unknown;
  } | null;
  /** A synthesis already done, waiting for the sentence before it to end. */
  ready: { index: number; synthesis: SlimeSpeechSynthesis } | null;
  watchdog: unknown;
  /** The bound the watchdog of the playback takes for the sentence that plays now. */
  watchdogBoundMs: number;
  /** The PCM of the sentence that plays, kept until its end report so a successor gets it whole. */
  sentenceAudio: { index: number; pcm: Buffer; format: SlimeSpeechSynthesisFormat } | null;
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
  synthesisTimeoutMs?: number;
  maxReadings?: number;
}

export class SlimeSpeechService {
  private readonly logger: pino.Logger;
  private readonly timers: SlimeSpeechTimers;
  private readonly createProvider: SlimeSpeechServiceOptions["createProvider"];
  private readonly watchdogMs: number;
  private readonly synthesisTimeoutMs: number;
  private readonly maxReadings: number;

  private audience = new Map<string, VoiceEntry>();
  private speakerClientId: string | null = null;
  private queued: Reading[] = [];
  private current: Reading | null = null;
  private provider: SlimeSpeechProvider | null = null;
  private providerChoice: SlimeSpeechProviderChoice | null = null;
  /** The voice of the system of this daemon, made once; it needs no engine. */
  private systemProvider: SlimeSpeechProvider | null = null;
  private systemProviderTried = false;
  /** True while the voice of the system stands in for the voice of the site. */
  private standingIn = false;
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
    this.synthesisTimeoutMs = options.synthesisTimeoutMs ?? SLIME_SPEECH_SYNTHESIS_TIMEOUT_MS;
    this.maxReadings = options.maxReadings ?? SLIME_SPEECH_MAX_READINGS;
  }

  /** A handle the session adapter keeps; it goes away with the connection. */
  public createClient(send: (message: SlimeClientMessage) => void): SlimeSpeechClient {
    const clientId = `slime-client-${(this.nextClientId += 1)}`;
    return { clientId, send };
  }

  /**
   * The daemon serves again: a service that was stopped once, injected and reused by a daemon
   * that starts again, takes requests once more.
   */
  public start(): void {
    this.stopped = false;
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
    this.standingIn = false;
    if (previous) {
      this.letGo(previous);
    }
  }

  /** A client asks to listen: the first is the speaker until it goes or stops. */
  public listen(client: SlimeSpeechClient, listening: boolean): { speaker: boolean } {
    if (listening) {
      const isNew = !this.audience.has(client.clientId);
      if (isNew) {
        this.audience.set(client.clientId, { client, voice: null });
      }
      let becameSpeaker = false;
      if (!this.speakerClientId) {
        this.speakerClientId = client.clientId;
        becameSpeaker = true;
        this.logger.info({ clientId: client.clientId }, "A client became the speaker of the Slime");
      }
      if (isNew) {
        // The newcomer learns where the readings stand: the one that plays, and how many wait.
        const playing = this.current;
        if (playing && !playing.cancelled) {
          if (becameSpeaker) {
            this.handOverToSpeaker(playing);
          } else {
            this.sendStateTo(client, playing);
          }
        }
        for (const waiting of this.queued) {
          if (!waiting.cancelled) {
            this.sendStateTo(client, waiting);
          }
        }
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
    // Several copies of the app, or several tabs, hear the same reply and each asks it: a reading
    // that says the same sentences in the same language as one that plays or waits is not asked
    // twice, the id of that one is given back.
    const twin = this.readingOfSameText(sentences, language);
    if (twin !== null) {
      this.logger.debug({ speechId: twin.id }, "A reading already says these words: asked once");
      return { speechId: twin.id, error: null };
    }
    // The voice of the system stood in for the voice of the site: nothing plays now, so the
    // voice of the site is tried again for this reading.
    if (this.standingIn && !this.current) {
      this.provider = null;
      this.standingIn = false;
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
      fellBack: false,
      inFlight: null,
      ready: null,
      watchdog: null,
      watchdogBoundMs: this.playbackBoundMs(null),
      sentenceAudio: null,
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

  /** The reading that plays or waits and says the same sentences in the same language, or null.
   * A reading that was stopped or dropped does not count: the same words can be asked again. */
  private readingOfSameText(
    sentences: readonly string[],
    language: string | undefined,
  ): Reading | null {
    const live = [...this.queued, ...(this.current ? [this.current] : [])].filter(
      (reading) => !reading.cancelled,
    );
    return (
      live.find(
        (reading) =>
          reading.language === language &&
          reading.sentences.length === sentences.length &&
          reading.sentences.every((sentence, index) => sentence === sentences[index]),
      ) ?? null
    );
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
    // Every report of the speaker proves it alive: the bound of the playback is armed again.
    this.armWatchdog(reading);
    if (message.sentenceIndex !== reading.sentenceIndex) {
      return;
    }
    if (message.state === "started") {
      this.prefetchNext(reading);
      return;
    }
    // ended or skipped: the sentence is behind the audience, its audio has no use anymore.
    if (reading.sentenceAudio && reading.sentenceAudio.index === reading.sentenceIndex) {
      reading.sentenceAudio = null;
    }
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
      this.letGo(provider);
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
    const controller = new AbortController();
    const timer = this.timers.setTimeout(() => {
      this.onSynthesisTimeout(reading, index);
    }, this.synthesisTimeoutMs);
    reading.inFlight = { index, cancelled: false, controller, timer };
    if (!prefetch) {
      // A prefetch leaves the state alone: the audience still hears the sentence before.
      reading.state = "synthesizing";
      this.emitState(reading);
    }
    provider
      .synthesize(sentence, {
        ...(reading.language !== undefined ? { language: reading.language } : {}),
        signal: controller.signal,
      })
      .then((synthesis) => {
        if (!reading.inFlight || reading.inFlight.index !== index) {
          // A stale answer: a newer sentence already owns the reading.
          void destroyQuietly(synthesis.stream);
          return undefined;
        }
        this.clearSynthesisTimer(reading);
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
          this.clearSynthesisTimer(reading);
          reading.inFlight = null;
        }
        if (reading.cancelled || this.current !== reading) {
          return undefined;
        }
        const unavailable = error instanceof SlimeSpeechProviderUnavailableError;
        const message = unavailable
          ? error.message
          : `The voice failed to make the audio: ${describeError(error)}`;
        if (this.fallBackToSystem(reading, index, message)) {
          return undefined;
        }
        this.finishReading(reading, "failed", message);
        this.pump();
        return undefined;
      });
  }

  /**
   * A synthesis that never comes back is dropped: the sentence the audience waits for fails
   * the reading with one sentence, a prefetch is dropped alone, and the provider is told to
   * stop the work it still does.
   */
  private onSynthesisTimeout(reading: Reading, index: number): void {
    const inFlight = reading.inFlight;
    if (!inFlight || inFlight.index !== index || reading.cancelled) {
      return;
    }
    inFlight.cancelled = true;
    inFlight.controller.abort();
    reading.inFlight = null;
    if (this.current === reading && reading.state !== "playing") {
      if (this.fallBackToSystem(reading, index, "The voice took too long for its first sentence")) {
        return;
      }
      this.logger.warn({ speechId: reading.id }, "A synthesis went past the bound of the service");
      this.finishReading(
        reading,
        "failed",
        "The voice took too long for one sentence and was stopped",
      );
      this.pump();
    }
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
      // The audio stays until the report of its end: a speaker that is replaced mid-sentence
      // hands the whole audio over to its successor.
      reading.sentenceAudio = { index, pcm, format: synthesis.format };
      reading.watchdogBoundMs = this.playbackBoundMs(pcm, synthesis.format);
      this.sendAudioChunks(speaker, reading, index, pcm, synthesis.format);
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

  /** Sends the chunks of one sentence from its first chunk to the speaker of the moment. */
  private sendAudioChunks(
    speaker: SlimeSpeechClient | null,
    reading: Reading,
    index: number,
    pcm: Buffer,
    format: SlimeSpeechSynthesisFormat,
  ): void {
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
            format,
          },
        });
      }
      chunkIndex += 1;
      if (isLastChunk) {
        break;
      }
    }
  }

  /** The bound of the playback for one sentence: sized by its audio, never under thirty seconds. */
  private playbackBoundMs(pcm: Buffer | null, format?: SlimeSpeechSynthesisFormat): number {
    let sizedMs = 0;
    if (pcm && format) {
      const bytesPerFrame = 2 * Math.max(1, format.channels);
      const durationMs = (pcm.length / (format.sampleRate * bytesPerFrame)) * 1000;
      sizedMs = Math.ceil(durationMs * 1.5);
    }
    return Math.max(this.watchdogMs, sizedMs, SLIME_SPEECH_WATCHDOG_MIN_MS);
  }

  /** A successor of the speaker receives where the reading stands, and the audio it missed. */
  private handOverToSpeaker(reading: Reading): void {
    if (this.current !== reading || reading.cancelled) {
      return;
    }
    const speaker = this.speakerHandle();
    if (!speaker) {
      return;
    }
    const audio = reading.sentenceAudio;
    if (audio && audio.index === reading.sentenceIndex && reading.state === "playing") {
      this.sendStateTo(speaker, reading);
      this.sendAudioChunks(speaker, reading, audio.index, audio.pcm, audio.format);
      this.armWatchdog(reading);
      return;
    }
    this.emitState(reading);
  }

  private armWatchdog(reading: Reading): void {
    this.cancelWatchdog(reading);
    reading.watchdog = this.timers.setTimeout(() => {
      reading.watchdog = null;
      if (this.current !== reading || reading.cancelled) {
        return;
      }
      this.logger.info({ speechId: reading.id }, "The speaker never confirmed the playback");
      this.finishReading(reading, "stopped", "The speaker never confirmed the playback");
      this.pump();
    }, reading.watchdogBoundMs);
  }

  private cancelWatchdog(reading: Reading): void {
    if (reading.watchdog !== null) {
      this.timers.clearTimeout(reading.watchdog);
      reading.watchdog = null;
    }
  }

  private clearSynthesisTimer(reading: Reading): void {
    const inFlight = reading.inFlight;
    if (inFlight && inFlight.timer !== null) {
      this.timers.clearTimeout(inFlight.timer);
      inFlight.timer = null;
    }
  }

  private cancelReading(reading: Reading, state: SlimeSpeechState, error: string | null): void {
    reading.cancelled = true;
    if (reading.inFlight) {
      reading.inFlight.cancelled = true;
      reading.inFlight.controller.abort();
    }
    this.clearSynthesisTimer(reading);
    if (reading.ready) {
      void destroyQuietly(reading.ready.synthesis.stream);
      reading.ready = null;
    }
    reading.sentenceAudio = null;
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
    reading.cancelled = true;
    if (reading.inFlight) {
      reading.inFlight.cancelled = true;
      reading.inFlight.controller.abort();
    }
    this.clearSynthesisTimer(reading);
    if (reading.ready) {
      void destroyQuietly(reading.ready.synthesis.stream);
      reading.ready = null;
    }
    reading.sentenceAudio = null;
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
    if (this.audience.size === 0) {
      // The room is empty: nothing is synthesized for nobody, every reading goes.
      this.speakerClientId = null;
      const readings = [...this.queued];
      if (this.current) {
        readings.push(this.current);
      }
      for (const reading of readings) {
        if (!reading.cancelled) {
          this.cancelReading(reading, "stopped", null);
        }
      }
      return;
    }
    if (this.speakerClientId === client.clientId) {
      const next = this.audience.keys().next();
      this.speakerClientId = next.done ? null : next.value;
      if (this.speakerClientId) {
        this.logger.info(
          { clientId: this.speakerClientId },
          "The next listener became the speaker of the Slime",
        );
        const playing = this.current;
        if (playing && !playing.cancelled) {
          this.handOverToSpeaker(playing);
        }
      }
    }
  }

  private speakerHandle(): SlimeSpeechClient | null {
    if (!this.speakerClientId) {
      return null;
    }
    return this.audience.get(this.speakerClientId)?.client ?? null;
  }

  private sendStateTo(client: SlimeSpeechClient, reading: Reading): void {
    const speakerClientId = this.speakerClientId;
    client.send({
      type: "slime_speech_state",
      payload: {
        speechId: reading.id,
        state: reading.state,
        sentenceIndex: reading.sentenceIndex,
        sentenceCount: reading.sentences.length,
        speaker: client.clientId === speakerClientId,
      },
    });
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
        return this.standInOrRefuse(
          new SlimeSpeechProviderUnavailableError(
            "This daemon has no voice for the Slime: configure one in its settings",
          ),
        );
      }
      this.provider = provider;
      this.logger.info({ provider: provider.id }, "The voice of the Slime is ready");
      return provider;
    } catch (error) {
      return this.standInOrRefuse(new SlimeSpeechProviderUnavailableError(describeError(error)));
    }
  }

  /**
   * The voice of the system stood in once in this daemon: from then on it reads in the place
   * of a voice of the site that cannot be made, and the refusal goes to the log alone.
   */
  private standInOrRefuse(
    refusal: SlimeSpeechProviderUnavailableError,
  ): SlimeSpeechProvider | Error {
    if (!this.systemProvider) {
      return refusal;
    }
    this.standingIn = true;
    this.provider = this.systemProvider;
    this.logger.warn(
      { reason: refusal.message },
      "The voice of the site cannot be made; the voice of the system reads in its place",
    );
    return this.systemProvider;
  }

  /**
   * The voice of the system of this daemon: the voice the settings resolve to without a site,
   * made once and kept. Null when the voice in use is already that one (the same voice, or the
   * voice of the system by name), when the daemon has none, or when it cannot be made.
   */
  private systemVoice(): SlimeSpeechProvider | null {
    if (this.systemProvider) {
      return this.systemProvider;
    }
    const inUse = this.provider;
    if (
      this.systemProviderTried ||
      this.providerChoice?.source === "system" ||
      inUse?.id === "macos"
    ) {
      return null;
    }
    this.systemProviderTried = true;
    try {
      const provider = this.createProvider({ site: null, source: "system" });
      if (!provider || provider === inUse || provider.id === inUse?.id) {
        return null;
      }
      this.systemProvider = provider;
      return provider;
    } catch {
      // A daemon without a voice of its own refuses as before.
      return null;
    }
  }

  /**
   * The voice of the site failed before the audience heard a word of a reading: the voice of
   * the system reads that reply whole, from its first sentence; the voice that failed is let
   * go and tried again at the next reading. False when a sentence was already heard, when the
   * reading already fell back, or when there is no other voice to stand in.
   */
  private fallBackToSystem(reading: Reading, index: number, reason: string): boolean {
    if (reading.fellBack || reading.sentenceIndex !== 0 || index !== 0) {
      return false;
    }
    const system = this.systemVoice();
    if (!system) {
      return false;
    }
    const failed = this.provider;
    reading.fellBack = true;
    this.standingIn = true;
    this.provider = system;
    if (failed && failed !== system) {
      this.letGo(failed);
    }
    this.logger.warn(
      { speechId: reading.id, reason },
      "The voice of the site failed on its first sentence; the voice of the system reads the reply",
    );
    // The reading starts again from its first sentence, ahead of what waits.
    reading.inFlight = null;
    reading.ready = null;
    reading.state = "queued";
    this.current = null;
    this.queued.unshift(reading);
    this.emitState(reading);
    this.pump();
    return true;
  }

  /** A provider leaves; the system voice, kept for a later stand-in, is only forgotten. */
  private letGo(provider: SlimeSpeechProvider): void {
    if (provider === this.systemProvider) {
      this.systemProvider = null;
      this.systemProviderTried = false;
    }
    void provider.dispose().catch((error) => {
      this.logger.warn({ err: error }, "The voice of the Slime failed to let go");
    });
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
