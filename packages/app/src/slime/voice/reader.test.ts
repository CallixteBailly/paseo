import { Buffer } from "buffer";
import { describe, expect, it } from "vitest";
import { forgetSpokenReplies, recentSpokenReplies } from "../speak";
import {
  createSlimeSpeechReader,
  type SlimeReplyOrigin,
  type SlimeSpeechAudioChunkPayload,
  type SlimeSpeechReaderDeps,
  type SlimeSpeechStateEventPayload,
  type SlimeVoiceStateChangedPayload,
} from "./reader";
import type { SlimeSpeechReading } from "./store";

/**
 * The reader against fakes: a client that answers by hand, an engine whose plays end when the
 * test says so, and a clock that only moves when it is fired. No sound anywhere.
 */

const REPLY = "## Done\n\nThe tests **pass**. The build is green.\n\n- one\n- two";
const SPEECH_SENTENCES = ["Done The tests pass.", "The build is green.", "one two"];
/** A reply of exactly two sentences, whose audio the test feeds chunk by chunk. */
const PLAIN_REPLY = "The tests **pass**. The build is green.";
const PLAIN_SENTENCES = ["The tests pass.", "The build is green."];
/** The agent the Slime thinks with in these tests; any other agent is a session of the dashboard. */
const SLIME_AGENT = "slime-agent";
const SLIME_ORIGIN: SlimeReplyOrigin = { agentId: SLIME_AGENT };
const OTHER_AGENT_ORIGIN: SlimeReplyOrigin = { agentId: "session-agent" };

class FakeSpeechClient {
  speaks: Array<{ sentences: string[]; language?: string }> = [];
  stops: Array<string | null> = [];
  listens: boolean[] = [];
  reports: Array<{
    speechId: string;
    sentenceIndex: number;
    state: "started" | "ended" | "skipped";
  }> = [];
  voiceStates: Array<SlimeVoiceStateChangedPayload["voice"]> = [];
  /** Every state event the fake put on the wire, so a test proves what the daemon sent. */
  sentStates: SlimeSpeechStateEventPayload[] = [];
  private stateHandlers = new Set<(event: SlimeSpeechStateEventPayload) => void>();
  private audioHandlers = new Set<(chunk: SlimeSpeechAudioChunkPayload) => void>();
  private voiceHandlers = new Set<(event: SlimeVoiceStateChangedPayload) => void>();
  private speakAnswers: Array<{ speechId: string | null } | Error> = [];
  private listenAnswers: Array<{ speaker: boolean } | Error> = [];

  slimeSpeechSpeak(input: {
    sentences: readonly string[];
    language?: string;
  }): Promise<{ speechId: string | null }> {
    this.speaks.push({ sentences: [...input.sentences], language: input.language });
    const answer = this.speakAnswers.shift() ?? { speechId: `speech-${this.speaks.length}` };
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  slimeSpeechStop(speechId: string | null): Promise<unknown> {
    this.stops.push(speechId);
    // The daemon tells every client, this one included, that the reading it stopped is over.
    if (speechId !== null) {
      this.emitState({
        speechId,
        state: "stopped",
        sentenceIndex: 0,
        sentenceCount: 0,
        speaker: true,
      });
    }
    return Promise.resolve({ stopped: [speechId] });
  }

  slimeSpeechListen(listening: boolean): Promise<{ speaker: boolean }> {
    this.listens.push(listening);
    const answer = this.listenAnswers.shift() ?? { speaker: true };
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  sendSlimeSpeechPlayback(report: {
    speechId: string;
    sentenceIndex: number;
    state: "started" | "ended" | "skipped";
  }): void {
    this.reports.push(report);
  }

  sendSlimeVoiceState(voice: SlimeVoiceStateChangedPayload["voice"]): void {
    this.voiceStates.push(voice);
  }

  onSlimeSpeechState(handler: (event: SlimeSpeechStateEventPayload) => void): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  onSlimeSpeechAudio(handler: (chunk: SlimeSpeechAudioChunkPayload) => void): () => void {
    this.audioHandlers.add(handler);
    return () => this.audioHandlers.delete(handler);
  }

  onSlimeVoiceStateChanged(handler: (event: SlimeVoiceStateChangedPayload) => void): () => void {
    this.voiceHandlers.add(handler);
    return () => this.voiceHandlers.delete(handler);
  }

  /** Queues the answer of the next speak: a speech id, null, or a refusal. */
  answerSpeak(answer: { speechId: string | null } | Error): void {
    this.speakAnswers.push(answer);
  }

  /** Queues the answer of the next listen: the daemon names its speaker, or refuses. */
  answerListen(answer: { speaker: boolean } | Error): void {
    this.listenAnswers.push(answer);
  }

  emitState(event: SlimeSpeechStateEventPayload): void {
    this.sentStates.push(event);
    for (const handler of this.stateHandlers) handler(event);
  }

  emitAudio(chunk: SlimeSpeechAudioChunkPayload): void {
    for (const handler of this.audioHandlers) handler(chunk);
  }

  emitVoice(voice: SlimeVoiceStateChangedPayload["voice"], clientId = "slime-client-2"): void {
    for (const handler of this.voiceHandlers) handler({ clientId, voice });
  }
}

class FakePlayer {
  plays: Array<{ bytes: Uint8Array; sampleRate: number }> = [];
  /** The plays settled by their signal, the way the engine stops what the reader aborts. */
  aborted = 0;
  private pending: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];

  play(input: { bytes: Uint8Array; sampleRate: number }, signal: AbortSignal): Promise<void> {
    this.plays.push(input);
    return new Promise((resolve, reject) => {
      const pending = { resolve, reject };
      this.pending.push(pending);
      const onAbort = (): void => {
        const at = this.pending.indexOf(pending);
        if (at >= 0) this.pending.splice(at, 1);
        this.aborted += 1;
        reject(new Error("Playback stopped"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** Ends the oldest play still waiting, as the engine does when a sentence has been heard. */
  finish(): void {
    const pending = this.pending.shift();
    if (pending !== undefined) pending.resolve();
  }

  /** Fails the oldest play still waiting, as the engine does when it breaks on its own. */
  fail(): void {
    const pending = this.pending.shift();
    if (pending !== undefined) pending.reject(new Error("The engine failed"));
  }
}

function makeClock(): {
  timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }>;
  schedule: (callback: () => void, delayMs: number) => () => void;
} {
  const timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
  return {
    timers,
    schedule: (callback, delayMs) => {
      const timer = { callback, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
}

/** The feed of the replies, derived from the dependency the reader declares. */
type ReplyFeed = Parameters<SlimeSpeechReaderDeps["subscribeReplies"]>[0];

interface ReaderHarness {
  client: FakeSpeechClient;
  player: FakePlayer;
  clock: ReturnType<typeof makeClock>;
  published: SlimeSpeechReading[];
  otherVoices: Array<SlimeVoiceStateChangedPayload["voice"]>;
  feeds: ReplyFeed[];
  reader: ReturnType<typeof createSlimeSpeechReader>;
  /** Flips the switch of the other sessions, the way the settings row does. */
  setReadsOtherSessions(reads: boolean): void;
}

/** One reader against a fresh client, a fresh player and a clock that only moves when fired. */
function setup(
  input: { asks?: boolean; readsOtherSessions?: boolean; lang?: string } = {},
): ReaderHarness {
  const client = new FakeSpeechClient();
  const player = new FakePlayer();
  const clock = makeClock();
  const published: SlimeSpeechReading[] = [];
  const otherVoices: Array<SlimeVoiceStateChangedPayload["voice"]> = [];
  const feeds: ReplyFeed[] = [];
  let readsOtherSessions = input.readsOtherSessions ?? false;
  const deps: SlimeSpeechReaderDeps = {
    client,
    player,
    // The language of the app, French unless a test says otherwise.
    lang: () => input.lang ?? "fr-FR",
    noVoiceSentence: () => "The Slime has no voice on this daemon.",
    isDictating: () => false,
    isSlimeAgent: (agentId) => agentId === SLIME_AGENT,
    readsOtherSessions: () => readsOtherSessions,
    subscribeReplies: (feed) => {
      feeds.push(feed);
      return () => undefined;
    },
    publishReading: (reading) => published.push(reading),
    publishOtherVoice: (voice) => otherVoices.push(voice),
    now: () => 0,
    schedule: clock.schedule,
  };
  const reader = createSlimeSpeechReader(deps);
  // The subscriptions start, the way the effect of the mount starts them.
  reader.start();
  reader.setAsking(input.asks ?? true);
  return {
    client,
    player,
    clock,
    published,
    otherVoices,
    feeds,
    reader,
    setReadsOtherSessions: (reads) => {
      readsOtherSessions = reads;
    },
  };
}

/** A second reader on the same fake daemon, with its own player, mirror and reply feed. */
function setupReaderOn(harness: Pick<ReaderHarness, "client" | "clock">): {
  player: FakePlayer;
  published: SlimeSpeechReading[];
  feeds: ReplyFeed[];
  reader: ReturnType<typeof createSlimeSpeechReader>;
} {
  const player = new FakePlayer();
  const published: SlimeSpeechReading[] = [];
  const feeds: ReplyFeed[] = [];
  const deps: SlimeSpeechReaderDeps = {
    client: harness.client,
    player,
    lang: () => "fr-FR",
    noVoiceSentence: () => "The Slime has no voice on this daemon.",
    isDictating: () => false,
    isSlimeAgent: (agentId) => agentId === SLIME_AGENT,
    readsOtherSessions: () => false,
    subscribeReplies: (feed) => {
      feeds.push(feed);
      return () => undefined;
    },
    publishReading: (reading) => published.push(reading),
    publishOtherVoice: () => undefined,
    now: () => 0,
    schedule: harness.clock.schedule,
  };
  const reader = createSlimeSpeechReader(deps);
  reader.start();
  reader.setAsking(true);
  return { player, published, feeds, reader };
}

const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
};

function pcmChunk(
  speechId: string,
  sentenceIndex: number,
  chunkIndex: number,
  isLastChunk: boolean,
  bytes: Uint8Array,
): SlimeSpeechAudioChunkPayload {
  return {
    speechId,
    sentenceIndex,
    chunkIndex,
    isLastChunk,
    audio: Buffer.from(bytes).toString("base64"),
    format: { encoding: "pcm_s16le", sampleRate: 24_000, channels: 1 },
  };
}

describe("the reader of the Slime", () => {
  it("a window that shows the Slime and reads says that it listens, and the speaker asks", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    expect(client.listens).toEqual([true]);

    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    // The daemon named this window the speaker: the reply is asked, cleaned and cut. It is
    // written in English, so it is asked in English though the app is in French.
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(SPEECH_SENTENCES);
    expect(client.speaks[0]!.language).toBe("en-US");
  });

  it("asks a reply in the language it is written in, the language of the app only when its words tell nothing", async () => {
    forgetSpokenReplies();
    const french = setup({ lang: "en-US" });
    french.reader.setSeated(true);
    await flush();
    french.feeds[0]!.onReply(
      "## Voilà\n\nC'est **fait** : le fichier est créé.\n\n- un\n- deux",
      SLIME_ORIGIN,
    );
    await flush();
    expect(french.client.speaks).toHaveLength(1);
    expect(french.client.speaks[0]!.sentences.join(" ")).toContain("le fichier est créé");
    // An interface in English does not hand a French reply to an English voice.
    expect(french.client.speaks[0]!.language).toBe("fr-FR");

    // A reply whose words tell nothing follows the app.
    forgetSpokenReplies();
    const mute = setup({ lang: "en-US" });
    mute.reader.setSeated(true);
    await flush();
    mute.feeds[0]!.onReply("OK.", SLIME_ORIGIN);
    await flush();
    expect(mute.client.speaks[0]!.sentences).toEqual(["OK."]);
    expect(mute.client.speaks[0]!.language).toBe("en-US");
  });

  it("a window that is not the speaker mirrors alone, and asks the seat again when a reply comes", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader, published, otherVoices } = setup();
    client.answerListen({ speaker: false });
    reader.setSeated(true);
    await flush();

    // The seat is asked again; the daemon keeps it elsewhere, so nothing is asked.
    client.answerListen({ speaker: false });
    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    expect(client.listens).toEqual([true, true]);
    expect(client.speaks).toHaveLength(0);

    // The mirror still tells what is read, whoever plays it.
    client.emitState({
      speechId: "speech-9",
      state: "playing",
      sentenceIndex: 1,
      sentenceCount: 3,
      speaker: false,
    });
    expect(published.at(-1)).toEqual({
      speechId: "speech-9",
      state: "playing",
      sentenceIndex: 1,
      error: null,
    });
    client.emitVoice("listening");
    expect(otherVoices.at(-1)).toBe("listening");
  });

  it("a mirror whose reply is held reads it when the seat lands later", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    client.answerListen({ speaker: false });
    reader.setSeated(true);
    await flush();
    client.answerListen({ speaker: false });
    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    expect(client.listens).toEqual([true, true]);
    expect(client.speaks).toHaveLength(0);

    // The daemon hands the seat at the next ask: what was held is read then.
    feeds[0]!.onReply("Another reply, after the seat came back.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(SPEECH_SENTENCES);
  });

  it("a reply is read whole, one sentence after the other, each step reported", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    const speechId = "speech-1";
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(PLAIN_SENTENCES);
    expect(published.at(-1)).toMatchObject({ speechId, state: "queued", sentenceIndex: 0 });

    // The audio of the first sentence comes in two chunks; it is played at once.
    const first = Buffer.from("The tests pass.", "utf8");
    client.emitAudio(pcmChunk(speechId, 0, 0, false, first.subarray(0, 4)));
    client.emitAudio(pcmChunk(speechId, 0, 1, true, first.subarray(4)));
    await flush();
    expect(player.plays).toHaveLength(1);
    expect(player.plays[0]!.sampleRate).toBe(24_000);
    expect(Array.from(player.plays[0]!.bytes)).toEqual(Array.from(first));
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "started:0",
    ]);

    // The audio of the second sentence arrives while the first plays, and waits its turn.
    client.emitAudio(pcmChunk(speechId, 1, 0, true, Buffer.from("The build is green.", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);

    // The first sentence ends: the second starts at once, and its end closes the reading.
    player.finish();
    await flush();
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "started:0",
      "ended:0",
      "started:1",
    ]);
    expect(player.plays).toHaveLength(2);
    player.finish();
    await flush();
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "started:0",
      "ended:0",
      "started:1",
      "ended:1",
    ]);
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
    // The echo memory holds the reply, whole, now that it has been heard.
    expect(recentSpokenReplies().map((reply) => reply.text)).toEqual([PLAIN_SENTENCES.join(" ")]);
  });

  it("a reply is read once; a reading in flight holds the next reply in a queue", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup({ readsOtherSessions: true });
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    // A reply that does not preempt (the Slime alone cuts in) waits in the queue instead of
    // cutting the reading.
    feeds[0]!.onReply("Another reply to read.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
  });

  it("a stop in the middle stops the player, tells the daemon and forgets the queue", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader, published } = setup({ readsOtherSessions: true });
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("The first reply, still being read.", OTHER_AGENT_ORIGIN);
    await flush();
    feeds[0]!.onReply("The second reply, waiting.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);

    reader.stop();
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
    // The play of the reading was aborted through its own signal, and nothing else was touched.
    expect(player.aborted).toBeGreaterThan(0);
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
    // The reply that waited is never asked.
    expect(client.speaks).toHaveLength(1);
  });

  it("a failure told by the daemon is its sentence and closes the reading", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply that will fail.", SLIME_ORIGIN);
    await flush();
    client.emitState({
      speechId: "speech-1",
      state: "failed",
      sentenceIndex: 0,
      sentenceCount: 1,
      speaker: true,
      error: "The provider is missing.",
    });
    // The failure is mirrored, and the reading closes at once.
    expect(published.at(-2)).toEqual({
      speechId: "speech-1",
      state: "failed",
      sentenceIndex: 0,
      error: "The provider is missing.",
    });
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
    // The reading is over: a new reply asks again.
    feeds[0]!.onReply("A reply after the failure.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(2);
  });

  it("a refusal of the ask is a sentence, never a thrown error", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    client.answerSpeak(new Error("This client may not give orders."));
    feeds[0]!.onReply("A reply nobody may ask.", SLIME_ORIGIN);
    await flush();
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: "This client may not give orders.",
    });
    // A daemon with a voice but nothing to give answers null: the sentence is the reader's own.
    client.answerSpeak({ speechId: null });
    feeds[0]!.onReply("Still nothing to read.", SLIME_ORIGIN);
    await flush();
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: "The Slime has no voice on this daemon.",
    });
  });

  it("nothing is asked while the asking is off: the voice mode or the setting", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup({ asks: false });
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply while the voice mode reads its own.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(0);
    // The asking comes back: the next reply is asked.
    reader.setAsking(true);
    feeds[0]!.onReply("A reply once the asking is back.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    // The asking drops mid-reading: the reading stops.
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    reader.setAsking(false);
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
  });

  it("nothing is read from a window that does not carry the voice", async () => {
    forgetSpokenReplies();
    const { client, feeds } = setup();
    // Never seated: no listen, no ask.
    feeds[0]!.onReply("A reply a silent mirror never asks.", SLIME_ORIGIN);
    await flush();
    expect(client.listens).toHaveLength(0);
    expect(client.speaks).toHaveLength(0);
  });

  it("a dictation stops the reading while the microphone is held", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply cut by a dictation.", SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);
    reader.setDictating(true);
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
    expect(player.aborted).toBeGreaterThan(0);
  });

  it("a new order of the owner stops the reading", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply cut by a new order.", SLIME_ORIGIN);
    await flush();
    feeds[0]!.onUserMessage?.(SLIME_ORIGIN);
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
  });

  it("a sentence said to play whose audio never comes is skipped after three seconds", async () => {
    forgetSpokenReplies();
    const { client, clock, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply with audio that never comes.", SLIME_ORIGIN);
    await flush();
    // The daemon says the sentence plays for this speaker; no chunk ever arrives.
    client.emitState({
      speechId: "speech-1",
      state: "playing",
      sentenceIndex: 0,
      sentenceCount: 1,
      speaker: true,
    });
    const watchdog = clock.timers.at(-1)!;
    expect(watchdog.delayMs).toBe(3_000);
    watchdog.callback();
    await flush();
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "skipped:0",
    ]);
    // The reading ends where it stands.
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
  });

  it("the first chunk of a sentence disarms the three seconds", async () => {
    forgetSpokenReplies();
    const { client, clock, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply that arrives in time.", SLIME_ORIGIN);
    await flush();
    client.emitState({
      speechId: "speech-1",
      state: "playing",
      sentenceIndex: 0,
      sentenceCount: 1,
      speaker: true,
    });
    const watchdog = clock.timers.at(-1)!;
    client.emitAudio(pcmChunk("speech-1", 0, 0, false, Buffer.from("abc", "utf8")));
    expect(watchdog.cancelled).toBe(true);
  });

  it("the audio of a sentence taken again is played from its first chunk", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply whose seat is taken mid-sentence.", SLIME_ORIGIN);
    await flush();
    const bytes = Buffer.from("abc", "utf8");
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, bytes));
    await flush();
    expect(player.plays).toHaveLength(1);

    // Another window held the seat: the daemon sends the sentence again from its first chunk.
    const abortedBefore = player.aborted;
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, bytes));
    await flush();
    expect(player.aborted).toBeGreaterThan(abortedBefore);
    expect(player.plays).toHaveLength(2);
    expect(client.reports.filter((report) => report.state === "started")).toHaveLength(2);
  });

  it("the voice of another client is mirrored while this one is silent", async () => {
    const { client, otherVoices } = setup();
    client.emitVoice("thinking");
    client.emitVoice(null);
    expect(otherVoices).toEqual(["thinking", null]);
  });

  it("a reply past the limits of the wire is cut on a sentence before it is asked", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    // More sentences than the wire admits: the tail is cut on a sentence, not refused whole.
    const many = Array.from({ length: 210 }, (_, at) => `Sentence number ${at}.`).join(" ");
    feeds[0]!.onReply(many, SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toHaveLength(200);

    // More characters than the wire admits: the tail is cut as well. A new reader, since the
    // reading of the first reply still holds the queue of this one. Each sentence fits the
    // limit of a sentence (the splitter cuts them), so ten of them fit the text, eleven do not.
    const second = setup();
    second.reader.setSeated(true);
    await flush();
    const long = Array.from({ length: 20 }, () => `${"a".repeat(1_900)} b.`);
    second.feeds[0]!.onReply(long.join(" "), SLIME_ORIGIN);
    await flush();
    expect(second.client.speaks).toHaveLength(1);
    expect(second.client.speaks[0]!.sentences).toHaveLength(10);
  });

  it("a sentence in stereo is skipped, and the reading goes on", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    // The daemon sent a sentence in two channels: it would play as a mono nonsense.
    client.emitAudio({
      ...pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")),
      format: { encoding: "pcm_s16le", sampleRate: 24_000, channels: 2 },
    });
    client.emitAudio(pcmChunk("speech-1", 1, 0, true, Buffer.from("def", "utf8")));
    await flush();
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "skipped:0",
      "started:1",
    ]);
    expect(player.plays).toHaveLength(1);
    expect(Array.from(player.plays[0]!.bytes)).toEqual(Array.from(Buffer.from("def", "utf8")));
  });

  it("the voice of this window is told to the daemon, speaking and idle say nothing", async () => {
    const { client, reader } = setup();
    reader.setOwnVoice("listening");
    expect(client.voiceStates).toEqual(["listening"]);
    reader.setOwnVoice("listening");
    expect(client.voiceStates).toEqual(["listening"]);
    reader.setOwnVoice("speaking");
    reader.setOwnVoice("idle");
    expect(client.voiceStates).toEqual(["listening", null, null]);
  });

  it("a reading that ended elsewhere leaves the store idle, keeping a refusal told", async () => {
    forgetSpokenReplies();
    const { client, reader, published } = setup();
    client.answerListen({ speaker: false });
    reader.setSeated(true);
    await flush();
    client.emitState({
      speechId: "speech-9",
      state: "playing",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: false,
    });
    client.emitState({
      speechId: "speech-9",
      state: "ended",
      sentenceIndex: 1,
      sentenceCount: 2,
      speaker: false,
    });
    // No dead reading stays in the store: the mirror went back to idle.
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });

    client.emitState({
      speechId: "speech-9",
      state: "playing",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: false,
    });
    client.emitState({
      speechId: "speech-9",
      state: "failed",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: false,
      error: "The provider is missing.",
    });
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: "The provider is missing.",
    });
  });

  it("a reading stopped by the daemon closes here as well", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);
    client.emitState({
      speechId: "speech-1",
      state: "stopped",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: true,
    });
    await flush();
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
    expect(client.speaks).toHaveLength(1);
  });

  it("an engine that fails on its own skips the sentence and the reading goes on", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    client.emitAudio(pcmChunk("speech-1", 1, 0, true, Buffer.from("def", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);
    player.fail();
    await flush();
    expect(client.reports.map((report) => `${report.state}:${report.sentenceIndex}`)).toEqual([
      "started:0",
      "skipped:0",
      "started:1",
    ]);
    expect(player.plays).toHaveLength(2);
  });

  it("a seat lost in the middle of a reading is dropped alone: no stop is sent", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);

    reader.setSeated(false);
    await flush();
    expect(client.listens).toEqual([true, false]);
    // The reading must survive this window: the daemon hands it to the next of the audience.
    expect(client.stops).toEqual([]);
    expect(published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
  });

  it("dispose leaves the audience: listen(false), no stop, and the wire heard no more", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader, published } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);

    reader.dispose();
    await flush();
    expect(client.listens).toEqual([true, false]);
    expect(client.stops).toEqual([]);
    const publishedAt = published.length;
    const playsAt = player.plays.length;

    // Whatever the daemon sends afterwards reaches nothing here.
    client.emitAudio(pcmChunk("speech-1", 1, 0, true, Buffer.from("def", "utf8")));
    client.emitState({
      speechId: "speech-1",
      state: "ended",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: true,
    });
    client.emitVoice("thinking");
    await flush();
    expect(player.plays).toHaveLength(playsAt);
    expect(published).toHaveLength(publishedAt);
  });

  it("when the speaker goes away, the successor is named, adopts the reading and plays its sentence", async () => {
    forgetSpokenReplies();
    const first = setup();
    const second = setupReaderOn(first);
    const { client, feeds, reader } = first;
    reader.setSeated(true);
    await flush();
    client.answerListen({ speaker: false });
    second.reader.setSeated(true);
    await flush();

    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    const speechId = "speech-1";
    expect(client.speaks).toHaveLength(1);
    const bytes = Buffer.from("The tests pass.", "utf8");
    client.emitAudio(pcmChunk(speechId, 0, 0, false, bytes.subarray(0, 4)));
    await flush();

    // The speaker goes away mid sentence: listen(false), and no stop, the reading must survive.
    reader.setSeated(false);
    await flush();
    expect(client.listens).toEqual([true, true, false]);
    expect(client.stops).toEqual([]);
    expect(first.published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });

    // The window is gone: only the successor hears the wire now.
    reader.dispose();

    // The daemon names the successor and hands the reading over: state first, then the
    // sentence again from its first chunk.
    client.emitState({
      speechId,
      state: "playing",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: true,
    });
    client.emitAudio(pcmChunk(speechId, 0, 0, false, bytes.subarray(0, 4)));
    client.emitAudio(pcmChunk(speechId, 0, 1, true, bytes.subarray(4)));
    await flush();
    expect(second.player.plays).toHaveLength(1);
    expect(Array.from(second.player.plays[0]!.bytes)).toEqual(Array.from(bytes));
    expect(
      client.reports.some((report) => report.speechId === speechId && report.state === "started"),
    ).toBe(true);

    // The second sentence follows, and the reading closes on the reports of the successor.
    client.emitAudio(pcmChunk(speechId, 1, 0, true, Buffer.from("The build is green.", "utf8")));
    await flush();
    second.player.finish();
    await flush();
    second.player.finish();
    await flush();
    expect(second.published.at(-1)).toEqual({
      speechId: null,
      state: null,
      sentenceIndex: 0,
      error: null,
    });
    // The successor asked no reply: the echo memory holds nothing of a reading it adopted.
    expect(recentSpokenReplies()).toEqual([]);
  });

  it("an explicit ask reads at once, tells its outcome, and gives way to nothing", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(client.speaks).toHaveLength(1);

    const outcome = reader.speak(["The sample sentence."]);
    await flush();
    // The reading in flight gave way: the owner asked to hear the voice now.
    expect(client.stops).toEqual(["speech-1"]);
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[1]!.sentences).toEqual(["The sample sentence."]);
    await expect(outcome).resolves.toEqual({ speechId: "speech-2" });
  });

  it("an explicit ask waits its turn while an ask of the wire is in flight", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply(PLAIN_REPLY, SLIME_ORIGIN);
    const outcome = reader.speak(["The sample sentence."]);
    await flush();
    // The ask of the reply is in flight: the sample waits behind it.
    expect(client.speaks).toHaveLength(1);
    // The reply plays out; the sample follows it, and its outcome arrives then.
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    client.emitAudio(pcmChunk("speech-1", 1, 0, true, Buffer.from("def", "utf8")));
    await flush();
    player.finish();
    await flush();
    player.finish();
    await flush();
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[1]!.sentences).toEqual(["The sample sentence."]);
    await expect(outcome).resolves.toEqual({ speechId: "speech-2" });
  });

  it("an explicit ask that the daemon refuses rejects with its sentence", async () => {
    forgetSpokenReplies();
    const { client, reader } = setup();
    reader.setSeated(true);
    await flush();
    client.answerSpeak(new Error("Nobody listens: ask to listen before the Slime reads"));
    await expect(reader.speak(["The sample sentence."])).rejects.toThrow(
      "Nobody listens: ask to listen before the Slime reads",
    );
    expect(client.stops).toEqual([]);
  });

  it("an explicit ask of a window the seat will not come to answers null", async () => {
    forgetSpokenReplies();
    const { client, reader } = setup();
    client.answerListen({ speaker: false });
    reader.setSeated(true);
    await flush();
    // The seat is asked again for the sample; the daemon keeps it elsewhere.
    client.answerListen({ speaker: false });
    await expect(reader.speak(["The sample sentence."])).resolves.toEqual({ speechId: null });
    expect(client.listens).toEqual([true, true]);
    expect(client.speaks).toHaveLength(0);
  });

  it("a reply of the Slime's own agent is read whatever the switch of the sessions says", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader, setReadsOtherSessions } = setup();
    reader.setSeated(true);
    await flush();
    // The switch of the other sessions is off: the replies of the Slime are read all the same.
    feeds[0]!.onReply(REPLY, SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(SPEECH_SENTENCES);

    // The switch comes on: the replies of the Slime do not change their way of being read.
    setReadsOtherSessions(true);
    feeds[0]!.onReply("Another reply of the Slime itself.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[1]!.sentences).toEqual(["Another reply of the Slime itself."]);
  });

  it("a reply of another agent is not read with the switch off, and is read once it is on", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader, setReadsOtherSessions } = setup();
    reader.setSeated(true);
    await flush();
    // Dropped in silence: not asked, and not counted in the memory of what was read.
    feeds[0]!.onReply("A reply of another session.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(0);

    // The switch is on: the same text arriving again is read, so the dropped one was never kept.
    setReadsOtherSessions(true);
    feeds[0]!.onReply("A reply of another session.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(["A reply of another session."]);

    // The switch goes off again: the next reply of another agent is dropped in silence.
    setReadsOtherSessions(false);
    feeds[0]!.onReply("Another reply of another session.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
  });

  it("a reply of the Slime that comes while another reply plays stops it and is read from its first sentence", async () => {
    forgetSpokenReplies();
    const { client, player, published, feeds, reader } = setup({ readsOtherSessions: true });
    reader.setSeated(true);
    await flush();
    // A reply of another session is read, and a second one waits behind it in the queue.
    feeds[0]!.onReply(PLAIN_REPLY, OTHER_AGENT_ORIGIN);
    await flush();
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    expect(player.plays).toHaveLength(1);
    feeds[0]!.onReply("A third reply, waiting behind.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);

    // The reply of the Slime itself arrives: what plays gives way, what waits is forgotten.
    feeds[0]!.onReply("The Slime speaks now. It goes on.", SLIME_ORIGIN);
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
    expect(player.aborted).toBeGreaterThan(0);
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[1]!.sentences).toEqual(["The Slime speaks now.", "It goes on."]);
    // The daemon tells every client the reading it stopped is over; the mirror of this one
    // went back to idle when the drop happened, so the proof of the wire is on the fake.
    expect(
      client.sentStates.some((event) => event.speechId === "speech-1" && event.state === "stopped"),
    ).toBe(true);

    // The daemon tells every client what it queued next; the mirror of this one shows it.
    client.emitState({
      speechId: "speech-2",
      state: "queued",
      sentenceIndex: 0,
      sentenceCount: 2,
      speaker: true,
    });
    expect(published.at(-1)).toEqual({
      speechId: "speech-2",
      state: "queued",
      sentenceIndex: 0,
      error: null,
    });

    // The reading of the Slime plays out: the reply that waited is never asked.
    client.emitAudio(pcmChunk("speech-2", 0, 0, true, Buffer.from("abc", "utf8")));
    client.emitAudio(pcmChunk("speech-2", 1, 0, true, Buffer.from("def", "utf8")));
    await flush();
    player.finish();
    await flush();
    player.finish();
    await flush();
    expect(client.speaks).toHaveLength(2);
  });

  it("a reply of the Slime is read whole: forty sentences, none dropped by a cap", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    // Far under the limits of the wire, so every sentence of the reply must go, in order. The
    // numbers start at ten: a period after a single digit reads as an initial, and the splitter
    // would hold the sentence open.
    const sentences = Array.from({ length: 40 }, (_, at) => `Sentence number ${at + 10}.`);
    feeds[0]!.onReply(sentences.join(" "), SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(sentences);
  });

  it("an order sent to another agent stops the reading of the Slime's last reply as well", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup();
    reader.setSeated(true);
    await flush();
    feeds[0]!.onReply("A reply of the Slime, still being read.", SLIME_ORIGIN);
    await flush();
    // The order goes to a session of the dashboard: the reading stops all the same, an order is
    // never spoken over.
    feeds[0]!.onUserMessage?.(OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.stops).toEqual(["speech-1"]);
  });

  it("a refusal of an ask the Slime preempted still drains the reply it queued", async () => {
    forgetSpokenReplies();
    const { client, published, feeds, reader } = setup({ readsOtherSessions: true });
    reader.setSeated(true);
    await flush();
    // The reply of another session is asked, and the daemon will refuse it.
    client.answerSpeak(new Error("This client may not give orders."));
    feeds[0]!.onReply("A session reply that will be refused.", OTHER_AGENT_ORIGIN);
    // The reply of the Slime arrives the same tick: the ask of the session is in flight, so
    // the preemption queues the Slime behind the pending answer.
    feeds[0]!.onReply("The Slime answers for itself.", SLIME_ORIGIN);
    await flush();
    // The refusal comes back stale: the queue drains in spite of it, and the Slime is asked.
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[0]!.sentences).toEqual(["A session reply that will be refused."]);
    expect(client.speaks[1]!.sentences).toEqual(["The Slime answers for itself."]);
    // A refusal of an ask left behind is never shown as a sentence of the Slime.
    expect(published.some((reading) => reading.error !== null)).toBe(false);
  });

  it("a reply of the Slime preempts an ask in flight, and the late success is stopped", async () => {
    forgetSpokenReplies();
    const { client, feeds, reader } = setup({ readsOtherSessions: true });
    reader.setSeated(true);
    await flush();
    // A reply of another session is asked; its success is still in flight.
    client.answerSpeak({ speechId: "speech-late" });
    feeds[0]!.onReply("A session reply asked first.", OTHER_AGENT_ORIGIN);
    // The reply of the Slime arrives the same tick and queues behind the pending answer.
    feeds[0]!.onReply("The Slime takes the floor.", SLIME_ORIGIN);
    await flush();
    // The late success is stale: its speech is stopped on the daemon, and the reply of the
    // Slime is asked after it, not before.
    expect(client.stops).toEqual(["speech-late"]);
    expect(client.speaks).toHaveLength(2);
    expect(client.speaks[0]!.sentences).toEqual(["A session reply asked first."]);
    expect(client.speaks[1]!.sentences).toEqual(["The Slime takes the floor."]);
  });

  it("a reply of the Slime drops the replies of the sessions that wait for the seat", async () => {
    forgetSpokenReplies();
    const { client, player, feeds, reader } = setup({ readsOtherSessions: true });
    // The seat is kept elsewhere for now: the replies wait, nothing plays, nothing is asked.
    client.answerListen({ speaker: false });
    reader.setSeated(true);
    await flush();
    client.answerListen({ speaker: false });
    feeds[0]!.onReply("A first session reply, waiting.", OTHER_AGENT_ORIGIN);
    await flush();
    client.answerListen({ speaker: false });
    feeds[0]!.onReply("A second session reply, waiting.", OTHER_AGENT_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(0);

    // The reply of the Slime arrives while the seat is still pending: the sessions waiting
    // give way, and the seat is asked for the Slime alone.
    client.answerListen({ speaker: true });
    feeds[0]!.onReply("The Slime cuts ahead of both.", SLIME_ORIGIN);
    await flush();
    expect(client.speaks).toHaveLength(1);
    expect(client.speaks[0]!.sentences).toEqual(["The Slime cuts ahead of both."]);

    // The reply of the Slime plays out: the session replies are never asked, not even then.
    client.emitAudio(pcmChunk("speech-1", 0, 0, true, Buffer.from("abc", "utf8")));
    await flush();
    player.finish();
    await flush();
    expect(client.speaks).toHaveLength(1);
  });
});
