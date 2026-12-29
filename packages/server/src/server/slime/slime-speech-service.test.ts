import { describe, expect, test } from "vitest";
import { Readable } from "node:stream";
import type pino from "pino";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";
import { SLIME_SPEECH_LIMITS } from "@getpaseo/protocol/slime/speech";

import type { SlimeSpeechProviderChoice } from "../speech/speech-settings.js";
import type {
  SlimeSpeechProvider,
  SlimeSpeechSynthesis,
  SlimeSpeechSynthesisOptions,
} from "./slime-provider.js";
import {
  SlimeSpeechService,
  type SlimeClientMessage,
  type SlimeSpeechClient,
  type SlimeSpeechTimers,
} from "./slime-speech-service.js";

const CHOICE_LOCAL: SlimeSpeechProviderChoice = { site: null, source: "local" };
const CHOICE_MACOS: SlimeSpeechProviderChoice = {
  site: { provider: "macos" },
  source: "slime",
};

function fakeLogger(): pino.Logger {
  const logger = {
    child: () => logger,
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  };
  return logger as unknown as pino.Logger;
}

interface TimerEntry {
  handler: () => void;
  dueAt: number;
  handle: object;
}

class FakeTimers implements SlimeSpeechTimers {
  public time = 0;
  private readonly entries: TimerEntry[] = [];
  private nextId = 0;

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const handle = { id: (this.nextId += 1) };
    this.entries.push({ handler, dueAt: this.time + timeoutMs, handle });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    const index = this.entries.findIndex((entry) => entry.handle === handle);
    if (index >= 0) {
      this.entries.splice(index, 1);
    }
  }

  /** Advances the clock and runs every handler that is due, in order. */
  async advance(ms: number): Promise<void> {
    this.time += ms;
    const due = this.entries
      .filter((entry) => entry.dueAt <= this.time)
      .sort((a, b) => a.dueAt - b.dueAt);
    for (const entry of due) {
      this.clearTimeout(entry.handle);
      entry.handler();
    }
    await settle();
  }
}

class Deferred<T> {
  public promise: Promise<T>;
  public settled = false;
  public resolve: (value: T) => void = () => {};
  public reject: (error: Error) => void = () => {};
  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = (value) => {
        this.settled = true;
        resolve(value);
      };
      this.reject = (error) => {
        this.settled = true;
        reject(error);
      };
    });
  }
}

interface SynthesisCall {
  text: string;
  options?: SlimeSpeechSynthesisOptions;
}

class FakeProvider implements SlimeSpeechProvider {
  public readonly id = "fake";
  public calls: SynthesisCall[] = [];
  public held: Array<Deferred<SlimeSpeechSynthesis>> = [];
  public failures = 0;
  public byteCount = 1024;
  public disposed = 0;
  public voices: SlimeSpeechVoice[] = [{ id: "one", label: "One", languages: ["fr_FR"] }];

  synthesize(text: string, options?: SlimeSpeechSynthesisOptions): Promise<SlimeSpeechSynthesis> {
    this.calls.push({ text, ...(options ? { options } : {}) });
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error("the fake voice broke"));
    }
    const deferred = new Deferred<SlimeSpeechSynthesis>();
    if (this.held.length > 0 || this.holdNext) {
      this.holdNext = false;
      this.held.push(deferred);
      return deferred.promise;
    }
    deferred.resolve(this.build());
    return deferred.promise;
  }

  private holdNext = false;

  /** The next synthesis stays unresolved until it is released. */
  hold(): void {
    this.holdNext = true;
  }

  releaseHeld(): void {
    const deferred = this.held.shift();
    deferred?.resolve(this.build());
  }

  build(): SlimeSpeechSynthesis {
    const bytes = this.byteCount;
    this.byteCount = 1024;
    return {
      stream: Readable.from([Buffer.alloc(bytes, 7)]),
      format: { encoding: "pcm_s16le", sampleRate: 22_050, channels: 1 },
    };
  }

  async listVoices(): Promise<SlimeSpeechVoice[]> {
    return this.voices;
  }

  async dispose(): Promise<void> {
    this.disposed += 1;
  }
}

interface Harness {
  service: SlimeSpeechService;
  provider: FakeProvider;
  timers: FakeTimers;
  clientA: SlimeSpeechClient;
  clientB: SlimeSpeechClient;
  logA: SlimeClientMessage[];
  logB: SlimeClientMessage[];
}

function buildHarness(params?: {
  provider?: FakeProvider;
  watchdogMs?: number;
  maxReadings?: number;
  choice?: SlimeSpeechProviderChoice;
  createProvider?: (choice: SlimeSpeechProviderChoice) => SlimeSpeechProvider | null;
}): Harness {
  const provider = params?.provider ?? new FakeProvider();
  const timers = new FakeTimers();
  const service = new SlimeSpeechService({
    logger: fakeLogger(),
    timers,
    createProvider: params?.createProvider ?? (() => provider),
    ...(params?.watchdogMs !== undefined ? { watchdogMs: params.watchdogMs } : {}),
    ...(params?.maxReadings !== undefined ? { maxReadings: params.maxReadings } : {}),
  });
  // The daemon seeds the choice from the saved settings at startup; tests do the same.
  service.reconfigure(params?.choice ?? CHOICE_LOCAL);
  const logA: SlimeClientMessage[] = [];
  const logB: SlimeClientMessage[] = [];
  const clientA = service.createClient((message) => logA.push(message));
  const clientB = service.createClient((message) => logB.push(message));
  return { service, provider, timers, clientA, clientB, logA, logB };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function statesOf(log: SlimeClientMessage[]) {
  return log
    .filter((message) => message.type === "slime_speech_state")
    .map((message) => message.payload);
}

function audioOf(log: SlimeClientMessage[]) {
  return log
    .filter((message) => message.type === "slime_speech_audio")
    .map((message) => message.payload);
}

describe("SlimeSpeechService", () => {
  test("a reading plays sentence by sentence, its audio in chunks, and ends", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.byteCount = SLIME_SPEECH_LIMITS.audioChunkBytes + 512;
    const outcome = service.speak(["one.", "two."]);
    expect(outcome.speechId).not.toBeNull();
    expect(outcome.error).toBeNull();
    const speechId = outcome.speechId!;

    await settle();
    expect(provider.calls.map((call) => call.text)).toEqual(["one."]);
    expect(statesOf(logA).map((state) => state.state)).toEqual([
      "queued",
      "synthesizing",
      "playing",
    ]);
    const chunks = audioOf(logA);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]!.chunkIndex).toBe(0);
    expect(chunks[0]!.isLastChunk).toBe(false);
    expect(chunks[1]!.chunkIndex).toBe(1);
    expect(chunks[1]!.isLastChunk).toBe(true);
    expect(chunks.every((chunk) => chunk.speechId === speechId)).toBe(true);
    expect(chunks.every((chunk) => chunk.format.sampleRate === 22_050)).toBe(true);

    // The next sentence is asked while the speaker plays the current one, and the state of
    // the reading stays at the sentence the audience hears.
    logA.length = 0;
    service.playback(clientA, { speechId, sentenceIndex: 0, state: "started" });
    expect(provider.calls.map((call) => call.text)).toEqual(["one.", "two."]);
    expect(statesOf(logA)).toHaveLength(0);

    service.playback(clientA, { speechId, sentenceIndex: 0, state: "ended" });
    await settle();
    expect(statesOf(logA).at(-1)).toMatchObject({ state: "playing", sentenceIndex: 1 });
    const nextChunks = audioOf(logA);
    expect(nextChunks.map((chunk) => chunk.sentenceIndex)).toEqual([1]);
    expect(nextChunks[0]!.isLastChunk).toBe(true);

    logA.length = 0;
    service.playback(clientA, { speechId, sentenceIndex: 1, state: "ended" });
    const finalStates = statesOf(logA);
    expect(finalStates).toHaveLength(1);
    expect(finalStates[0]).toMatchObject({ state: "ended", sentenceCount: 2 });
  });

  test("no chunk of the wire carries more audio than the limit allows", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.byteCount = SLIME_SPEECH_LIMITS.audioChunkBytes * 3 + 4242;
    service.speak(["long."]);
    await settle();
    const chunks = audioOf(logA);
    expect(chunks).toHaveLength(4);
    for (const chunk of chunks) {
      const decoded = Buffer.from(chunk.audio, "base64");
      expect(decoded.length).toBeLessThanOrEqual(SLIME_SPEECH_LIMITS.audioChunkBytes);
    }
    expect(chunks.at(-1)!.isLastChunk).toBe(true);
    expect(chunks.slice(0, -1).every((chunk) => chunk.isLastChunk === false)).toBe(true);
  });

  test("only the speaker receives the audio, every listener receives the state", async () => {
    const { service, provider, clientA, clientB, logA, logB } = buildHarness();
    service.listen(clientA, true);
    expect(service.listen(clientB, true)).toEqual({ speaker: false });
    provider.byteCount = 512;
    const outcome = service.speak(["hi."]);
    await settle();
    expect(outcome.speechId).not.toBeNull();
    expect(audioOf(logA)).toHaveLength(1);
    expect(audioOf(logB)).toHaveLength(0);
    expect(statesOf(logB).every((state) => state.speaker === false)).toBe(true);
    expect(statesOf(logA).every((state) => state.speaker === true)).toBe(true);
  });

  test("nobody listening gives no id and one sentence of error", () => {
    const { service, provider } = buildHarness();
    const outcome = service.speak(["hello."]);
    expect(outcome.speechId).toBeNull();
    expect(outcome.error).not.toBeNull();
    expect(provider.calls).toHaveLength(0);
  });

  test("the speaker goes away and the next listener takes its place", async () => {
    const { service, provider, clientA, clientB, logB } = buildHarness();
    service.listen(clientA, true);
    service.listen(clientB, true);
    provider.byteCount = 512;
    service.clientClosed(clientA);
    const outcome = service.speak(["for b."]);
    await settle();
    expect(outcome.speechId).not.toBeNull();
    expect(audioOf(logB)).toHaveLength(1);
    expect(statesOf(logB).every((state) => state.speaker === true)).toBe(true);
  });

  test("the queue holds five readings at most and drops the oldest waiting", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      provider.hold();
      ids.push(service.speak([`reading ${i}.`]).speechId!);
    }
    await settle();
    const stopped = statesOf(logA).find(
      (state) => state.state === "stopped" && state.error !== undefined,
    );
    expect(stopped).toMatchObject({ speechId: ids[1] });
    expect(stopped!.error).toContain("too many readings");
  });

  test("a stop in the middle of a synthesis cancels it", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.hold();
    const outcome = service.speak(["slow.", "after."]);
    const speechId = outcome.speechId!;
    await settle();
    expect(statesOf(logA).at(-1)!.state).toBe("synthesizing");

    expect(service.stop(speechId).stopped).toEqual([speechId]);
    expect(statesOf(logA).at(-1)!.state).toBe("stopped");

    // The synthesis ends later: no audio, no revival of the reading.
    provider.releaseHeld();
    await settle();
    expect(audioOf(logA)).toHaveLength(0);
    const statesOfReading = statesOf(logA).filter((state) => state.speechId === speechId);
    expect(statesOfReading.at(-1)!.state).toBe("stopped");
  });

  test("a stop by null ends every reading, the one that plays included", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.hold();
    const first = service.speak(["one."]).speechId!;
    provider.hold();
    const second = service.speak(["two."]).speechId!;
    expect(service.stop(null).stopped).toEqual([first, second]);
    const last = statesOf(logA).at(-1)!;
    expect(last.speechId).toBe(second);
    expect(last.state).toBe("stopped");
  });

  test("a provider that fails tells the state failed with one sentence of error", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.failures = 1;
    const outcome = service.speak(["will fail."]);
    expect(outcome.speechId).not.toBeNull();
    await settle();
    const failed = statesOf(logA).at(-1)!;
    expect(failed.state).toBe("failed");
    expect(failed.error).toContain("the fake voice broke");
    expect(failed.error).not.toContain("\n");
  });

  test("the watchdog lets a reading go when the speaker never confirms", async () => {
    const { service, provider, timers, clientA, logA } = buildHarness({ watchdogMs: 15_000 });
    service.listen(clientA, true);
    provider.byteCount = 512;
    const first = service.speak(["unheard."]).speechId!;
    await settle();
    expect(statesOf(logA).at(-1)!.state).toBe("playing");

    // The next reading waits behind the unheard one.
    provider.hold();
    const second = service.speak(["next."]).speechId!;
    expect(provider.calls).toHaveLength(1);

    logA.length = 0;
    await timers.advance(15_000);
    const stoppedState = statesOf(logA).find((state) => state.speechId === first)!;
    expect(stoppedState.state).toBe("stopped");
    expect(stoppedState.error).toContain("never confirmed");
    // The next reading takes the service.
    expect(provider.calls).toHaveLength(2);
    const synthesizing = statesOf(logA).find(
      (state) => state.speechId === second && state.state === "synthesizing",
    );
    expect(synthesizing).toBeDefined();
  });

  test("a playback report cancels the watchdog and the reading goes on", async () => {
    const { service, provider, timers, clientA, logA } = buildHarness({ watchdogMs: 15_000 });
    service.listen(clientA, true);
    provider.byteCount = 512;
    const speechId = service.speak(["heard."]).speechId!;
    await settle();
    service.playback(clientA, { speechId, sentenceIndex: 0, state: "started" });
    await timers.advance(30_000);
    const statesOfReading = statesOf(logA).filter((state) => state.speechId === speechId);
    expect(statesOfReading.at(-1)!.state).toBe("playing");
    // The reading is still there, waiting for the end of the playback.
    expect(service.stop(speechId).stopped).toEqual([speechId]);
  });

  test("the state of a voice is repeated to the other listeners alone", () => {
    const { service, clientA, clientB, logA, logB } = buildHarness();
    service.listen(clientA, true);
    service.listen(clientB, true);
    logA.length = 0;
    logB.length = 0;
    service.voiceState(clientB, "thinking");
    expect(logA).toEqual([
      {
        type: "slime_voice_state_changed",
        payload: { clientId: clientB.clientId, voice: "thinking" },
      },
    ]);
    expect(logB).toEqual([]);
  });

  test("a client that goes away is announced silent to the others", () => {
    const { service, clientA, clientB, logA } = buildHarness();
    service.listen(clientA, true);
    service.listen(clientB, true);
    logA.length = 0;
    service.clientClosed(clientB);
    expect(logA).toEqual([
      {
        type: "slime_voice_state_changed",
        payload: { clientId: clientB.clientId, voice: null },
      },
    ]);
  });

  test("a listener that stops listening loses the seat of the speaker", () => {
    const { service, clientA, clientB } = buildHarness();
    service.listen(clientA, true);
    service.listen(clientB, true);
    expect(service.listen(clientA, false)).toEqual({ speaker: false });
    expect(service.listen(clientB, false)).toEqual({ speaker: false });
    // Nobody listens now: a reading is refused.
    expect(service.speak(["alone."]).speechId).toBeNull();
  });

  test("the voices answer with those of the provider", async () => {
    const { service } = buildHarness();
    const outcome = await service.voices();
    expect(outcome.provider).toBe("fake");
    expect(outcome.voices).toEqual([{ id: "one", label: "One", languages: ["fr_FR"] }]);
    expect(outcome.error).toBeNull();
  });

  test("a provider nobody can build gives one sentence of error", async () => {
    const { service, clientA } = buildHarness({
      createProvider: () => {
        throw new Error("No interpreter is configured");
      },
    });
    const outcome = await service.voices();
    expect(outcome.provider).toBe("none");
    expect(outcome.voices).toEqual([]);
    expect(outcome.error).toContain("No interpreter is configured");
    service.listen(clientA, true);
    expect(service.speak(["anything."]).error).toContain("No interpreter is configured");
  });

  test("a change of settings replaces the provider at the next request", async () => {
    const first = new FakeProvider();
    const second = new FakeProvider();
    const created = [first, second];
    const { service, clientA, logA } = buildHarness({
      createProvider: () => created.shift() ?? second,
    });
    service.listen(clientA, true);
    service.reconfigure(CHOICE_LOCAL);
    first.byteCount = 512;
    const firstId = service.speak(["first voice."]).speechId!;
    await settle();
    expect(first.calls).toHaveLength(1);
    expect(first.disposed).toBe(0);
    // The first reading ends, so the service is free for the next one.
    service.playback(clientA, { speechId: firstId, sentenceIndex: 0, state: "ended" });

    service.reconfigure(CHOICE_MACOS);
    await settle();
    expect(first.disposed).toBe(1);
    service.speak(["second voice."]);
    await settle();
    expect(second.calls).toHaveLength(1);
    expect(statesOf(logA).at(-1)!.state).toBe("playing");
  });

  test("stopAll ends the readings and lets the provider go", async () => {
    const { service, provider, clientA, logA } = buildHarness();
    service.listen(clientA, true);
    provider.hold();
    service.speak(["one."]);
    await service.stopAll();
    expect(statesOf(logA).at(-1)!.state).toBe("stopped");
    expect(provider.disposed).toBe(1);
    expect(service.speak(["again."]).speechId).toBeNull();
  });
});
