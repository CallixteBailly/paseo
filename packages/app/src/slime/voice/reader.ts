import { Buffer } from "buffer";
import { splitSpeechSentences } from "@getpaseo/protocol/slime/sentences";
import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import type { SlimeSpeechAudioFormat, SlimeSpeechState } from "@getpaseo/protocol/slime/speech";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";
import type { SlimeSpeechReading } from "./store";
import { noteSpokenReply } from "../speak";

/**
 * The reader of the Slime: it asks the daemon to read the final reply of a turn, plays the audio
 * of each sentence through an engine of the app, one sentence after the other, and reports the
 * playback so the daemon synthesizes the next sentence while one plays. Only the speaker asks;
 * every other copy of the Slime mirrors the states alone. No React lives here: a client, an
 * engine and a clock are injected, and the tests feed it fakes.
 */

/** How many replies a reader remembers having read, so its memory never grows without end. */
const READ_MEMORY_MAX = 200;
/** The replies waiting at once: beyond it the oldest is dropped, it would be read far too late. */
const QUEUE_MAX = 5;
/** A sentence said to play whose audio never comes is answered skipped after this long. */
const AUDIO_WATCHDOG_MS = 3_000;

/** What the reader needs of one event of a reading, as the daemon sends it to every Slime. */
export interface SlimeSpeechStateEventPayload {
  speechId: string;
  state: SlimeSpeechState;
  sentenceIndex: number;
  sentenceCount: number;
  speaker: boolean;
  error?: string | null;
}

/** The audio of one sentence, in chunks, to the speaker alone. */
export interface SlimeSpeechAudioChunkPayload {
  speechId: string;
  sentenceIndex: number;
  chunkIndex: number;
  isLastChunk: boolean;
  audio: string;
  format: SlimeSpeechAudioFormat;
}

/** The voice of another client of the daemon, repeated to the ones that show the Slime. */
export interface SlimeVoiceStateChangedPayload {
  clientId: string;
  voice: Exclude<SlimeVoiceState, "speaking" | "idle"> | null;
}

/**
 * What the reader needs of the daemon's client; the SDK's `DaemonClient` answers it as it is.
 * The methods refuse with a thrown error, the way `listLocalSpeechModels` does.
 */
export interface SlimeSpeechClient {
  slimeSpeechSpeak(input: {
    sentences: readonly string[];
    language?: string;
  }): Promise<{ speechId: string | null }>;
  slimeSpeechStop(speechId: string | null): Promise<unknown>;
  slimeSpeechListen(listening: boolean): Promise<{ speaker: boolean }>;
  sendSlimeSpeechPlayback(report: {
    speechId: string;
    sentenceIndex: number;
    state: "started" | "ended" | "skipped";
  }): void;
  onSlimeSpeechState(handler: (event: SlimeSpeechStateEventPayload) => void): () => void;
  onSlimeSpeechAudio(handler: (chunk: SlimeSpeechAudioChunkPayload) => void): () => void;
  onSlimeVoiceStateChanged(handler: (event: SlimeVoiceStateChangedPayload) => void): () => void;
}

/** The narrow engine the reader drives: the PCM of one sentence in, its end out. */
export interface SlimeSpeechPlayer {
  /** Plays the PCM of one sentence; resolves once it has been heard whole. */
  play(input: { bytes: Uint8Array; sampleRate: number }, signal: AbortSignal): Promise<void>;
  /** Stops what plays and empties what waits. */
  stop(): void;
}

export interface SlimeSpeechReaderDeps {
  client: SlimeSpeechClient;
  player: SlimeSpeechPlayer;
  /** The language of the app, as a BCP 47 tag, or null when it is unknown. */
  lang: () => string | null;
  /** The sentence shown when the daemon takes no reading and gives no reason of its own. */
  noVoiceSentence: () => string;
  /** Whether a dictation holds the microphone right now. */
  isDictating: () => boolean;
  /** The replies of the agents, whole, and the orders of the owner. */
  subscribeReplies: (feed: {
    onReply: (text: string) => void;
    onUserMessage?: () => void;
  }) => () => void;
  /** Publishes what a daemon reads, whoever plays it, for the mood and the quick view. */
  publishReading: (reading: SlimeSpeechReading) => void;
  /** Publishes the voice of another client, heard while this one is silent. */
  publishOtherVoice: (voice: SlimeVoiceStateChangedPayload["voice"]) => void;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

export interface SlimeSpeechReader {
  /**
   * Says whether this window holds the seat of the speaker: it listens then, and only the
   * speaker asks. Losing the seat stops the reading, as losing the asking does.
   */
  setSeated(seated: boolean): void;
  /** Says whether the reading is wanted here: the setting on, and no voice mode. */
  setAsking(asking: boolean): void;
  /** Says whether a dictation holds the microphone: the reading stops while it lasts. */
  setDictating(dictating: boolean): void;
  /** Stops the reading in progress and forgets what is queued. */
  stop(): void;
  /**
   * Asks the daemon to read these sentences now, as an explicit ask of the owner (the sample of
   * the settings): what plays gives way to it. Resolves with the speech id, or null when nothing
   * will be read here; a refusal of the daemon rejects with its error, the way the wire does.
   */
  speak(sentences: readonly string[]): Promise<{ speechId: string | null }>;
  /** Frees the wire subscriptions and stops everything. */
  dispose(): void;
}

/** What an explicit ask waits: the speech id taken, or null when nothing will be read. */
interface AskWaiter {
  resolve: (outcome: { speechId: string | null }) => void;
  reject: (error: unknown) => void;
}

/** A reply waiting its turn, or an explicit ask waiting the outcome of its ask. */
interface QueuedAsk {
  sentences: string[];
  waiter: AskWaiter | null;
}

interface Reading {
  speechId: string;
  /** The reply as it is read, for the echo: the microphone hears it whole. */
  speech: string;
  sentences: string[];
  sampleRate: number;
  /** The next sentence to play. */
  nextSentence: number;
  /** The sentence handed to the player, or null while none plays. */
  playing: number | null;
  /** The sentences any chunk of has arrived. */
  chunksSeen: Set<number>;
  /** The chunks of a sentence, until its last one joins them. */
  buffered: Map<number, Uint8Array[]>;
  /** The sentences complete and waiting their turn. */
  ready: Map<number, Uint8Array>;
  abort: AbortController | null;
  watchdogs: Map<number, () => void>;
}

const IDLE_READING: SlimeSpeechReading = {
  speechId: null,
  state: null,
  sentenceIndex: 0,
  error: null,
};

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}

function decodeAudioChunk(audio: string): Uint8Array {
  return new Uint8Array(Buffer.from(audio, "base64"));
}

function joinChunks(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const joined = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createSlimeSpeechReader(deps: SlimeSpeechReaderDeps): SlimeSpeechReader {
  const schedule = deps.schedule ?? defaultSchedule;
  const now = deps.now ?? Date.now;
  let disposed = false;
  /** This window says it listens; the answer names it speaker or not. */
  let seated = false;
  /** The daemon made this window the speaker: it plays the audio and asks the readings. */
  let speaker = false;
  /** The listen request is in flight; a seat is decided by the answer alone. */
  let claiming = false;
  let asking = false;
  let dictating = deps.isDictating();
  /** The replies already read, so a reply is read once and nothing old is read again. */
  const readTexts = new Set<string>();
  /** The replies waiting to be asked, in the order they ended. */
  let queue: QueuedAsk[] = [];
  let current: Reading | null = null;
  /** One past the token of the reading asked for: the answer of an older ask is stale. */
  let epoch = 0;
  let askingRequest = false;
  const unsubscribes: Array<() => void> = [];

  const publish = (reading: SlimeSpeechReading): void => {
    if (disposed) return;
    deps.publishReading(reading);
  };

  const report = (index: number, state: "started" | "ended" | "skipped"): void => {
    const reading = current;
    if (reading === null) return;
    try {
      deps.client.sendSlimeSpeechPlayback({
        speechId: reading.speechId,
        sentenceIndex: index,
        state,
      });
    } catch {
      // The wire is gone: the daemon's watchdog ends the reading on its own.
    }
  };

  const stopPlayback = (reading: Reading): void => {
    reading.abort?.abort();
    reading.abort = null;
    reading.playing = null;
    for (const cancel of reading.watchdogs.values()) cancel();
    reading.watchdogs.clear();
    deps.player.stop();
  };

  const forgetReading = (reading: Reading): void => {
    stopPlayback(reading);
    if (current === reading) {
      current = null;
      publish(IDLE_READING);
    }
  };

  /** Forgets the replies waiting, and answers the explicit asks waiting with them. */
  const forgetQueue = (): void => {
    const waiting = queue.splice(0);
    for (const entry of waiting) entry.waiter?.resolve({ speechId: null });
  };

  /** Stops the reading in progress and forgets what is queued; the seat and the asking stay. */
  const stopAll = (): void => {
    const reading = current;
    epoch += 1;
    forgetQueue();
    if (reading !== null) {
      current = null;
      publish(IDLE_READING);
      stopPlayback(reading);
      void deps.client.slimeSpeechStop(reading.speechId).catch(() => undefined);
    }
  };

  const playSentence = async (index: number): Promise<void> => {
    const reading = current;
    if (reading === null || disposed || !speaker || dictating) return;
    const bytes = reading.ready.get(index);
    if (bytes === undefined) return;
    reading.ready.delete(index);
    reading.playing = index;
    publish({ speechId: reading.speechId, state: "playing", sentenceIndex: index, error: null });
    report(index, "started");
    const abort = new AbortController();
    reading.abort = abort;
    try {
      await deps.player.play({ bytes, sampleRate: reading.sampleRate }, abort.signal);
    } catch {
      // The play of this sentence only: a sentence taken again plays through its own controller.
      if (reading.abort === abort) {
        reading.abort = null;
        reading.playing = null;
      }
      if (disposed || current !== reading) return;
      if (abort.signal.aborted) return;
      // The engine failed on its own: the daemon goes to the next sentence.
      report(index, "skipped");
      advanceAfter(reading, index);
      return;
    }
    if (reading.abort === abort) reading.abort = null;
    if (disposed || current !== reading) return;
    if (reading.playing === index) reading.playing = null;
    if (abort.signal.aborted) return;
    report(index, "ended");
    advanceAfter(reading, index);
  };

  const advanceAfter = (reading: Reading, index: number): void => {
    if (disposed || current !== reading) return;
    reading.nextSentence = Math.max(reading.nextSentence, index + 1);
    if (index + 1 >= reading.sentences.length) {
      if (speaker) {
        // The reading is over and this window played it: the echo window opens from here, for
        // the microphone that heard it.
        noteSpokenReply(reading.speech, now());
      }
      finishReading(reading);
      return;
    }
    if (reading.ready.has(index + 1)) {
      void playSentence(index + 1);
    }
  };

  const finishReading = (reading: Reading): void => {
    forgetReading(reading);
    drainQueue();
  };

  const drainQueue = (): void => {
    const next = queue.shift();
    if (next === undefined) return;
    ask(next.sentences, next.waiter, next.waiter !== null);
  };

  const queueAtTheBack = (sentences: string[], waiter: AskWaiter | null): void => {
    queue.push({ sentences, waiter });
    while (queue.length > QUEUE_MAX) {
      queue.shift()?.waiter?.resolve({ speechId: null });
    }
  };

  const ask = (sentences: string[], waiter: AskWaiter | null = null, explicit = false): void => {
    // An explicit ask of the owner goes ahead of the asking setting: it reads whatever the
    // setting says.
    if (disposed || !speaker || (!asking && !explicit) || dictating) {
      // Nothing will be read of this one: the waiting ask is answered at once.
      waiter?.resolve({ speechId: null });
      return;
    }
    if (current !== null || askingRequest) {
      queueAtTheBack(sentences, waiter);
      return;
    }
    sendAsk(sentences, waiter);
  };

  const sendAsk = (sentences: string[], waiter: AskWaiter | null): void => {
    askingRequest = true;
    const askedAt = epoch;
    void (async () => {
      let result: { speechId: string | null };
      try {
        result = await deps.client.slimeSpeechSpeak({
          sentences,
          language: deps.lang() ?? undefined,
        });
      } catch (error: unknown) {
        askingRequest = false;
        if (disposed || askedAt !== epoch) {
          waiter?.resolve({ speechId: null });
          return;
        }
        // A refusal of the daemon is its sentence, never a thrown error.
        publish({ ...IDLE_READING, error: errorMessageOf(error) });
        forgetQueue();
        waiter?.reject(error);
        return;
      }
      askingRequest = false;
      if (disposed || askedAt !== epoch) {
        // Stopped while asking: the daemon must not read what the owner took back.
        if (result.speechId !== null) {
          void deps.client.slimeSpeechStop(result.speechId).catch(() => undefined);
        }
        waiter?.resolve({ speechId: null });
        drainQueue();
        return;
      }
      if (result.speechId === null) {
        // No voice on this daemon, or it reads too much already: the sentence is its answer.
        publish({ ...IDLE_READING, error: deps.noVoiceSentence() });
        forgetQueue();
        waiter?.resolve({ speechId: null });
        return;
      }
      current = {
        speechId: result.speechId,
        speech: sentences.join(" "),
        sentences,
        sampleRate: 24_000,
        nextSentence: 0,
        playing: null,
        chunksSeen: new Set(),
        buffered: new Map(),
        ready: new Map(),
        abort: null,
        watchdogs: new Map(),
      };
      publish({
        speechId: result.speechId,
        state: "queued",
        sentenceIndex: 0,
        error: null,
      });
      waiter?.resolve({ speechId: result.speechId });
    })();
  };

  const armAudioWatchdog = (reading: Reading, index: number): void => {
    if (reading.chunksSeen.has(index) || reading.watchdogs.has(index)) return;
    const cancel = schedule(() => {
      reading.watchdogs.delete(index);
      if (disposed || current !== reading || !asking || dictating) return;
      if (reading.chunksSeen.has(index)) return;
      // A sentence said to play with no audio for three seconds: it is skipped, so the reading
      // never waits for a report that cannot come.
      report(index, "skipped");
      if (reading.playing === index) stopPlayback(reading);
      advanceAfter(reading, index);
    }, AUDIO_WATCHDOG_MS);
    reading.watchdogs.set(index, cancel);
  };

  const disarmAudioWatchdog = (reading: Reading, index: number): void => {
    const cancel = reading.watchdogs.get(index);
    if (cancel === undefined) return;
    cancel();
    reading.watchdogs.delete(index);
  };

  unsubscribes.push(
    deps.client.onSlimeSpeechState((event) => {
      if (disposed) return;
      // The mirror: every Slime shows what is read, whoever plays it.
      publish({
        speechId: event.speechId,
        state: event.state,
        sentenceIndex: event.sentenceIndex,
        error: event.error ?? null,
      });
      const reading = current;
      if (reading === null || event.speechId !== reading.speechId) return;
      if (event.state === "ended" || event.state === "stopped" || event.state === "failed") {
        finishReading(reading);
        return;
      }
      if (event.state === "playing" && event.speaker && speaker) {
        armAudioWatchdog(reading, event.sentenceIndex);
      }
    }),
  );

  unsubscribes.push(
    deps.client.onSlimeSpeechAudio((chunk) => {
      if (disposed) return;
      const reading = current;
      if (reading === null || chunk.speechId !== reading.speechId) return;
      if (!speaker) return;
      const { sentenceIndex } = chunk;
      const firstChunk = !reading.chunksSeen.has(sentenceIndex);
      reading.chunksSeen.add(sentenceIndex);
      if (firstChunk) disarmAudioWatchdog(reading, sentenceIndex);
      reading.sampleRate = chunk.format.sampleRate;
      if (chunk.chunkIndex === 0) {
        // A seat taken while the sentence plays: it starts over from its first chunk.
        const restart =
          reading.playing === sentenceIndex ||
          (reading.playing !== null && reading.playing > sentenceIndex);
        reading.buffered.set(sentenceIndex, []);
        reading.ready.delete(sentenceIndex);
        if (restart) {
          stopPlayback(reading);
          reading.nextSentence = Math.min(reading.nextSentence, sentenceIndex);
        } else if (sentenceIndex < reading.nextSentence) {
          reading.nextSentence = sentenceIndex;
        }
      }
      const parts = reading.buffered.get(sentenceIndex) ?? [];
      reading.buffered.set(sentenceIndex, parts);
      parts.push(decodeAudioChunk(chunk.audio));
      if (!chunk.isLastChunk) return;
      reading.buffered.delete(sentenceIndex);
      reading.ready.set(sentenceIndex, joinChunks(parts));
      if (sentenceIndex === reading.nextSentence && reading.playing === null && !dictating) {
        void playSentence(sentenceIndex);
      }
    }),
  );

  unsubscribes.push(
    deps.client.onSlimeVoiceStateChanged((event) => {
      if (disposed) return;
      deps.publishOtherVoice(event.voice);
    }),
  );

  unsubscribes.push(
    deps.subscribeReplies({
      onReply: (text) => {
        if (disposed || !asking) return;
        const speech = toSpeechText(text);
        if (speech.trim() === "") return;
        if (readTexts.has(speech)) return;
        if (readTexts.size >= READ_MEMORY_MAX) {
          const oldest = readTexts.values().next().value;
          if (oldest !== undefined) readTexts.delete(oldest);
        }
        readTexts.add(speech);
        // Only the speaker asks the daemon to read; the others mirror the reading alone.
        ask(splitSpeechSentences(speech));
      },
      onUserMessage: () => {
        // A new order cancels what is being read.
        if (!disposed) stopAll();
      },
    }),
  );

  return {
    setSeated(next) {
      if (disposed || next === seated) return;
      seated = next;
      if (seated) {
        claiming = true;
        void (async () => {
          try {
            const result = await deps.client.slimeSpeechListen(true);
            claiming = false;
            if (disposed || !seated) return;
            // The answer names the speaker: only that window plays and asks.
            speaker = result.speaker;
          } catch {
            claiming = false;
            speaker = false;
          }
        })();
        return;
      }
      speaker = false;
      stopAll();
      void deps.client.slimeSpeechListen(false).catch(() => undefined);
    },
    setAsking(next) {
      if (disposed || next === asking) return;
      asking = next;
      // The setting going off, or the voice mode coming on, stops a reading in flight.
      if (!asking) stopAll();
    },
    setDictating(next) {
      if (disposed || next === dictating) return;
      dictating = next;
      if (dictating) stopAll();
    },
    stop() {
      if (disposed) return;
      stopAll();
    },
    speak(sentences) {
      return new Promise<{ speechId: string | null }>((resolve, reject) => {
        // An explicit ask of the owner: what plays gives way to it, the way a new order does,
        // and the reading is owned here so its audio is played by this window. What only waits
        // keeps its place in line behind it.
        if (current !== null) stopAll();
        ask([...sentences], { resolve, reject }, true);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const reading = current;
      queue = [];
      if (reading !== null) {
        current = null;
        stopPlayback(reading);
        void deps.client.slimeSpeechStop(reading.speechId).catch(() => undefined);
      }
      if (seated || claiming) {
        void deps.client.slimeSpeechListen(false).catch(() => undefined);
      }
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.length = 0;
      publish(IDLE_READING);
    },
  };
}
