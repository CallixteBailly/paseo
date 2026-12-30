import { Buffer } from "buffer";
import { splitSpeechSentences } from "@getpaseo/protocol/slime/sentences";
import { toSpeechText } from "@getpaseo/protocol/slime/speech-text";
import { detectSpeechLanguage } from "@getpaseo/protocol/slime/speech-language";
import {
  SLIME_SPEECH_LIMITS,
  type SlimeSpeechAudioFormat,
  type SlimeSpeechState,
} from "@getpaseo/protocol/slime/speech";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";
import { IDLE_SPEECH_READING, type SlimeSpeechReading } from "./store";
import { noteSpokenReply } from "../speak";
import { speechLangOf } from "../slime-language";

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
  /** Says what this window does with its microphone, for the other windows to mirror. */
  sendSlimeVoiceState(voice: Exclude<SlimeVoiceState, "speaking" | "idle"> | null): void;
  onSlimeSpeechState(handler: (event: SlimeSpeechStateEventPayload) => void): () => void;
  onSlimeSpeechAudio(handler: (chunk: SlimeSpeechAudioChunkPayload) => void): () => void;
  onSlimeVoiceStateChanged(handler: (event: SlimeVoiceStateChangedPayload) => void): () => void;
}

/**
 * The narrow engine the reader drives: the PCM of one sentence in, its end out. The signal is
 * the only stop of a play: the engine is shared with the voice mode and the sounds of the
 * plugins, and a stop of the reader must never cut what plays elsewhere.
 */
export interface SlimeSpeechPlayer {
  /** Plays the PCM of one sentence; resolves once it has been heard whole. */
  play(input: { bytes: Uint8Array; sampleRate: number }, signal: AbortSignal): Promise<void>;
}

/** Who spoke: the agent a reply came from, or an order was sent to, as far as the reader knows it. */
export interface SlimeReplyOrigin {
  agentId: string;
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
  /** Whether an agent is the one the Slime thinks with: its replies are the Slime's own. */
  isSlimeAgent: (agentId: string) => boolean;
  /**
   * Whether the final replies of the other sessions are read too. Read again at each reply,
   * never captured at the mount: flipping the switch must not rebuild the reader.
   */
  readsOtherSessions: () => boolean;
  /** The replies of the agents, whole, and the orders of the owner, with who spoke. */
  subscribeReplies: (feed: {
    onReply: (text: string, from: SlimeReplyOrigin) => void;
    onUserMessage?: (from: SlimeReplyOrigin) => void;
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
   * Subscribes to the wire and to the feed of replies: called once, by the effect of the mount,
   * so a render that never commits leaves nothing listening.
   */
  start(): void;
  /**
   * Says whether this window holds the seat of the speaker: it listens then, and only the
   * speaker asks. Losing the seat drops the reading alone, and the daemon hands it to the next
   * of the audience.
   */
  setSeated(seated: boolean): void;
  /** Says whether the reading is wanted here: the setting on, and no voice mode. */
  setAsking(asking: boolean): void;
  /** Says whether a dictation holds the microphone: the reading stops while it lasts. */
  setDictating(dictating: boolean): void;
  /**
   * Says the voice of this window, as the state of the Slime derives it: the daemon repeats it
   * to the other windows, which mirror it while this one is silent.
   */
  setOwnVoice(voice: SlimeVoiceState): void;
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
  /** A reply of the Slime, or an explicit ask of the owner: the sessions' purge spares it. */
  own: boolean;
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

/**
 * Cuts a reply at the limits of the wire, on a sentence: a longer one would be refused whole by
 * the parse, and its message would be published as a sentence of the Slime. A first sentence
 * longer than the text limit alone is dropped with the rest: no ask of it would pass.
 */
function capForTheWire(sentences: readonly string[]): string[] {
  const kept: string[] = [];
  let chars = 0;
  for (const sentence of sentences) {
    if (kept.length >= SLIME_SPEECH_LIMITS.sentences) break;
    if (chars + sentence.length > SLIME_SPEECH_LIMITS.textChars) break;
    kept.push(sentence);
    chars += sentence.length;
  }
  return kept;
}

/**
 * The language a reading is asked in: the one its words tell, else the one of the app. The
 * Slime answers in the language of the order, which is not always the language of the
 * interface, and a voice of the wrong language mangles a reply.
 */
function readingLanguage(
  deps: SlimeSpeechReaderDeps,
  sentences: readonly string[],
): string | undefined {
  const told = detectSpeechLanguage(sentences.join(" "));
  return speechLangOf(told ?? undefined) ?? deps.lang() ?? undefined;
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
  /** The voice of this window, as the state of the Slime derives it, told to the daemon. */
  let ownVoice: SlimeVoiceState = "idle";
  /** The replies already read, so a reply is read once and nothing old is read again. */
  const readTexts = new Set<string>();
  /** The replies waiting to be asked, in the order they ended. */
  let queue: QueuedAsk[] = [];
  let current: Reading | null = null;
  /** One past the token of the reading asked for: the answer of an older ask is stale. */
  let epoch = 0;
  let askingRequest = false;
  let started = false;
  const unsubscribes: Array<() => void> = [];

  const publish = (reading: SlimeSpeechReading): void => {
    if (disposed) return;
    deps.publishReading(reading);
  };

  /** What this window tells the daemon about itself: speaking and idle say nothing of their own. */
  const tellVoice = (): void => {
    try {
      deps.client.sendSlimeVoiceState(
        ownVoice === "listening" || ownVoice === "thinking" || ownVoice === "standby"
          ? ownVoice
          : null,
      );
    } catch {
      // The wire is gone: the daemon learns nothing of this voice until it is back.
    }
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

  /** Stops the play of this reading alone, through its own signal: nothing else is touched. */
  const stopPlayback = (reading: Reading): void => {
    reading.abort?.abort();
    reading.abort = null;
    reading.playing = null;
    for (const cancel of reading.watchdogs.values()) cancel();
    reading.watchdogs.clear();
  };

  const forgetReading = (reading: Reading): void => {
    stopPlayback(reading);
    if (current === reading) {
      current = null;
      publish(IDLE_SPEECH_READING);
    }
  };

  /** Forgets the replies waiting, and answers the explicit asks waiting with them. */
  const forgetQueue = (): void => {
    const waiting = queue.splice(0);
    for (const entry of waiting) entry.waiter?.resolve({ speechId: null });
  };

  /**
   * Drops the replies of the other sessions waiting in the queue: the Slime is read before
   * them, even while nothing plays yet and no ask has left. A reply of the Slime already
   * waiting and an explicit ask of the owner stay.
   */
  const forgetSessionQueue = (): void => {
    queue = queue.filter((entry) => entry.own);
  };

  /**
   * Drops the reading this window holds, and nothing else: the seat is lost, and the daemon
   * hands the reading to the next client of the audience. No word goes to the wire.
   */
  const dropReading = (): void => {
    const reading = current;
    epoch += 1;
    forgetQueue();
    if (reading !== null) {
      current = null;
      publish(IDLE_SPEECH_READING);
      stopPlayback(reading);
    }
  };

  /** Stops the reading for everybody: a stop of the owner only (a new order, the quick view). */
  const stopAll = (): void => {
    const reading = current;
    dropReading();
    if (reading !== null) {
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
      if (speaker && reading.speech !== "") {
        // The reading is over and this window played it: the echo window opens from here, for
        // the microphone that heard it. A reading adopted from another window knows no text,
        // and its microphone heard it elsewhere.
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
    ask(next.sentences, next.waiter, next.waiter !== null, next.own);
  };

  const queueAtTheBack = (sentences: string[], waiter: AskWaiter | null, own: boolean): void => {
    queue.push({ sentences, waiter, own });
    while (queue.length > QUEUE_MAX) {
      queue.shift()?.waiter?.resolve({ speechId: null });
    }
  };

  /**
   * Asks the daemon for the seat again: the window sits in the audience, but the speaker that
   * sat may have gone away since the answer of the listen, and the daemon names its speaker in
   * the answer. The replies waiting are read when the seat lands.
   */
  const reclaimSeat = (): void => {
    if (claiming || disposed || !seated) return;
    claiming = true;
    void (async () => {
      let result: { speaker: boolean };
      try {
        result = await deps.client.slimeSpeechListen(true);
      } catch {
        claiming = false;
        speaker = false;
        for (const entry of queue) {
          entry.waiter?.resolve({ speechId: null });
          entry.waiter = null;
        }
        return;
      }
      claiming = false;
      if (disposed || !seated) return;
      // A state event may have named this window the speaker while the ask flew: an answer
      // older than it never takes the seat back.
      if (result.speaker || !speaker) speaker = result.speaker;
      if (result.speaker) {
        drainQueue();
        return;
      }
      // The seat went elsewhere: what waits to be read here waits for nothing.
      for (const entry of queue) {
        entry.waiter?.resolve({ speechId: null });
        entry.waiter = null;
      }
    })();
  };

  const ask = (
    sentences: string[],
    waiter: AskWaiter | null = null,
    explicit = false,
    own = false,
  ): void => {
    // An explicit ask of the owner goes ahead of the asking setting: it reads whatever the
    // setting says.
    if (disposed || (!asking && !explicit) || dictating) {
      // Nothing will be read of this one: the waiting ask is answered at once.
      waiter?.resolve({ speechId: null });
      return;
    }
    if (current !== null || askingRequest) {
      // An explicit ask is the owner's own: the purge of the sessions spares it as well.
      queueAtTheBack(sentences, waiter, explicit || own);
      return;
    }
    if (!speaker) {
      // The seat may have been handed to this window while it mirrored: ask for it again, and
      // let what is asked wait for the answer. A window that says it does not listen asks not.
      if (!seated) {
        waiter?.resolve({ speechId: null });
        return;
      }
      reclaimSeat();
      queueAtTheBack(sentences, waiter, explicit || own);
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
          language: readingLanguage(deps, sentences),
        });
      } catch (error: unknown) {
        askingRequest = false;
        if (disposed || askedAt !== epoch) {
          // The ask was left behind by the epoch, a preemption or a stop: whatever was queued
          // meanwhile is asked then, the way a stale success drains the queue. On dispose the
          // queue is gone already.
          waiter?.resolve({ speechId: null });
          drainQueue();
          return;
        }
        // A refusal of the daemon is its sentence, never a thrown error.
        publish({ ...IDLE_SPEECH_READING, error: errorMessageOf(error) });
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
        publish({ ...IDLE_SPEECH_READING, error: deps.noVoiceSentence() });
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
      if (disposed || current !== reading || dictating) return;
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

  /**
   * Takes over the reading the daemon hands over, when it names this window the speaker for a
   * reading it does not hold: the successor never asked, so it knows the speech id, the count of
   * the sentences and the index the reading is at, and the daemon sends the sentence that plays
   * again from its first chunk. The sentences of a reading asked by another window are unknown
   * here: no echo is noted for a reading this window did not ask.
   */
  const adoptReading = (event: SlimeSpeechStateEventPayload): void => {
    const held = current;
    if (held !== null) {
      // Another reading stands in the way: it is dropped without a word, the daemon ended it
      // or dropped it already.
      stopPlayback(held);
    }
    current = {
      speechId: event.speechId,
      speech: "",
      sentences: Array.from({ length: Math.max(event.sentenceCount, 0) }, () => ""),
      sampleRate: 24_000,
      nextSentence: Math.max(event.sentenceIndex, 0),
      playing: null,
      chunksSeen: new Set(),
      buffered: new Map(),
      ready: new Map(),
      abort: null,
      watchdogs: new Map(),
    };
  };

  const isTerminal = (state: SlimeSpeechState): boolean =>
    state === "ended" || state === "stopped" || state === "failed";

  const onSpeechState = (event: SlimeSpeechStateEventPayload): void => {
    if (disposed) return;
    // The daemon names its speaker in the state: a seat handed while this window mirrored
    // makes it the speaker here, whatever the answers of the listen said before.
    if (event.speaker) speaker = true;
    const reading = current;
    const ours = reading !== null && event.speechId === reading.speechId;
    if (isTerminal(event.state)) {
      if (ours) {
        // The mirror first, the refusal of a failure included, then the reading closes.
        publish({
          speechId: event.speechId,
          state: event.state,
          sentenceIndex: event.sentenceIndex,
          error: event.error ?? null,
        });
        finishReading(reading);
        return;
      }
      // A reading that ended elsewhere: this window goes back to idle, keeping the refusal
      // the event tells, instead of holding a dead reading in the store.
      if (current === null) {
        publish({ ...IDLE_SPEECH_READING, error: event.error ?? null });
      }
      return;
    }
    // The mirror: every Slime shows what is read, whoever plays it.
    publish({
      speechId: event.speechId,
      state: event.state,
      sentenceIndex: event.sentenceIndex,
      error: event.error ?? null,
    });
    if (!ours) {
      // A reading this window does not hold, named as its own to play: adopt it.
      if (event.speaker) adoptReading(event);
      return;
    }
    if (event.state === "playing" && event.speaker && speaker) {
      armAudioWatchdog(reading, event.sentenceIndex);
    }
  };

  const onSpeechAudio = (chunk: SlimeSpeechAudioChunkPayload): void => {
    if (disposed) return;
    const reading = current;
    if (reading === null || chunk.speechId !== reading.speechId) return;
    if (!speaker) return;
    const { sentenceIndex } = chunk;
    const firstChunk = !reading.chunksSeen.has(sentenceIndex);
    reading.chunksSeen.add(sentenceIndex);
    if (firstChunk) disarmAudioWatchdog(reading, sentenceIndex);
    reading.sampleRate = chunk.format.sampleRate;
    if (firstChunk && chunk.format.channels !== 1) {
      // The player reads the stream as mono: a stereo sentence would play as a mono nonsense,
      // so it is skipped and the reading goes on, the way a sentence without audio does.
      report(sentenceIndex, "skipped");
      if (reading.playing === sentenceIndex) stopPlayback(reading);
      advanceAfter(reading, sentenceIndex);
      return;
    }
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
  };

  const onVoiceChanged = (event: SlimeVoiceStateChangedPayload): void => {
    if (disposed) return;
    deps.publishOtherVoice(event.voice);
  };

  const replyFeed = {
    onReply: (text: string, from: SlimeReplyOrigin): void => {
      if (disposed || !asking) return;
      // The Slime reads its own replies first: the agent it thinks with is read whatever the
      // switch of the sessions says; the replies of the other sessions only behind it.
      const own = deps.isSlimeAgent(from.agentId);
      if (!own && !deps.readsOtherSessions()) return;
      const speech = toSpeechText(text);
      if (speech.trim() === "") return;
      if (readTexts.has(speech)) return;
      if (readTexts.size >= READ_MEMORY_MAX) {
        const oldest = readTexts.values().next().value;
        if (oldest !== undefined) readTexts.delete(oldest);
      }
      readTexts.add(speech);
      // Only the speaker asks the daemon to read; the others mirror the reading alone. The
      // reply is cut at the limits of the wire before it is asked, on a sentence.
      const sentences = capForTheWire(splitSpeechSentences(speech));
      if (sentences.length === 0) return;
      // A reply of the Slime itself wins over the sessions: what plays is stopped and the
      // queue forgotten, a reply of the Slime in flight yielding to this next one the same
      // way, and the replies of the other sessions that only wait for the seat are dropped
      // before anything was asked. The replies of the Slime already waiting stay.
      if (own) {
        if (current !== null || askingRequest) stopAll();
        forgetSessionQueue();
      }
      ask(sentences, null, false, own);
    },
    onUserMessage: () => {
      // A new order cancels what is being read, whoever it is sent to: an order is never spoken
      // over, and one sent to the Slime itself stops the reading of its own last reply.
      if (!disposed) stopAll();
    },
  };

  /** Subscribes to the wire and to the feed of replies: once, from the effect of the mount. */
  const subscribeAll = (): void => {
    if (started || disposed) return;
    started = true;
    unsubscribes.push(
      deps.client.onSlimeSpeechState(onSpeechState),
      deps.client.onSlimeSpeechAudio(onSpeechAudio),
      deps.client.onSlimeVoiceStateChanged(onVoiceChanged),
      deps.subscribeReplies(replyFeed),
    );
  };

  return {
    start() {
      subscribeAll();
    },
    setSeated(next) {
      if (disposed || next === seated) return;
      seated = next;
      if (seated) {
        speaker = false;
        reclaimSeat();
        return;
      }
      // The seat is lost: the reading is dropped here alone, and the daemon hands it to the
      // next client of the audience. A leaver never stops the reading, or it would cancel it
      // for everybody just before the hand-over.
      speaker = false;
      dropReading();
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
    setOwnVoice(next) {
      if (disposed || next === ownVoice) return;
      ownVoice = next;
      tellVoice();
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
        ask([...sentences], { resolve, reject }, true, true);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      // The window goes away: it leaves the audience, and the daemon hands whatever played to
      // the next client. A leaver never stops the reading, and nothing is published here, the
      // mirror of the window is going away with it.
      forgetQueue();
      const reading = current;
      if (reading !== null) {
        current = null;
        stopPlayback(reading);
      }
      if (seated || claiming) {
        void deps.client.slimeSpeechListen(false).catch(() => undefined);
      }
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.length = 0;
    },
  };
}
