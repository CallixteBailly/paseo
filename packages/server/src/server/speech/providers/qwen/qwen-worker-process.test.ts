import { describe, expect, test } from "vitest";
import { EventEmitter } from "node:events";
import type pino from "pino";

import {
  QwenWorkerProcess,
  QWEN_WORKER_REQUEST_TIMEOUT_MS,
  type QwenWorkerChild,
} from "./qwen-worker-process.js";

class FakeTimers {
  public time = 0;
  private readonly entries: Array<{ handler: () => void; dueAt: number; handle: object }> = [];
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

class FakeChild extends EventEmitter implements QwenWorkerChild {
  public readonly stdin = {
    lines: [] as string[],
    ended: false,
    write(chunk: string) {
      this.lines.push(chunk);
      return true;
    },
    end() {
      this.ended = true;
    },
  };
  public readonly stdout = new EventEmitter();
  public readonly stderr = new EventEmitter();
  public killed: string | null = null;

  kill(signal?: string | number): unknown {
    this.killed = String(signal ?? "SIGTERM");
    this.emit("exit", null, String(signal ?? "SIGTERM"));
    return true;
  }

  speak(line: string): void {
    this.stdout.emit("data", Buffer.from(`${line}\n`, "utf8"));
  }

  writtenRequests(): Array<Record<string, unknown>> {
    return this.stdin.lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((request) => request.id !== "q-quit");
  }
}

interface Harness {
  process: QwenWorkerProcess;
  readonly child: FakeChild;
  readonly children: FakeChild[];
  timers: FakeTimers;
}

function loggerStub(): pino.Logger {
  const logger = {
    child: () => logger,
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  };
  return logger as unknown as pino.Logger;
}

function buildHarness(params?: {
  helloTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxQueue?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
}): Harness {
  const timers = new FakeTimers();
  const children: FakeChild[] = [];
  const process = new QwenWorkerProcess({
    pythonPath: "/somewhere/python3",
    workerPath: "/somewhere/qwen_worker.py",
    logger: loggerStub(),
    spawnFn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    timers,
    now: () => timers.time,
    ...(params?.helloTimeoutMs !== undefined ? { helloTimeoutMs: params.helloTimeoutMs } : {}),
    ...(params?.requestTimeoutMs !== undefined
      ? { requestTimeoutMs: params.requestTimeoutMs }
      : {}),
    ...(params?.maxQueue !== undefined ? { maxQueue: params.maxQueue } : {}),
    ...(params?.breakerThreshold !== undefined
      ? { breakerThreshold: params.breakerThreshold }
      : {}),
    ...(params?.breakerCooldownMs !== undefined
      ? { breakerCooldownMs: params.breakerCooldownMs }
      : {}),
  });
  const harness: Harness = {
    process,
    children,
    get child() {
      return children.at(-1)!;
    },
    timers,
  };
  return harness;
}

function readyLine(): string {
  return JSON.stringify({ event: "ready", versions: { python: "3.12" } });
}

function synthAnswer(id: string, outPath: string): string {
  return JSON.stringify({
    id,
    ok: true,
    result: { samples: 24_000, sampleRate: 24_000, outPath, elapsedMs: 900 },
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("QwenWorkerProcess", () => {
  test("it starts at the first request and answers what the worker said", async () => {
    const harness = buildHarness();
    const pending = harness.process.request({ op: "ping" });
    await settle();
    // The hello came first, then the answer.
    harness.child.speak(readyLine());
    await settle();
    const [pingRequest] = harness.child.writtenRequests();
    expect(pingRequest).toMatchObject({ op: "ping" });
    harness.child.speak(JSON.stringify({ id: pingRequest!.id, ok: true, result: { pong: true } }));
    await expect(pending).resolves.toEqual({ pong: true });
  });

  test("a worker that says no hello in time is killed and refuses the request", async () => {
    const harness = buildHarness();
    const { timers } = harness;
    const pending = harness.process.request({ op: "ping" });
    const expectation = expect(pending).rejects.toThrow("no hello");
    await settle();
    await timers.advance(60_000);
    await expectation;
    expect(harness.child.killed).toBe("SIGKILL");
  });

  test("a request without an answer in time is given up and the worker with it", async () => {
    const harness = buildHarness();
    const { timers } = harness;
    const pending = harness.process.request({ op: "synthesize", outPath: "/tmp/x.wav" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const expectation = expect(pending).rejects.toThrow("did not answer in time");
    await timers.advance(QWEN_WORKER_REQUEST_TIMEOUT_MS);
    await expectation;
    expect(harness.child.killed).toBe("SIGKILL");
  });

  test("an error answer rejects with the code and the message of the worker", async () => {
    const harness = buildHarness();
    const pending = harness.process.request({ op: "synthesize" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const [request] = harness.child.writtenRequests();
    harness.child.speak(
      JSON.stringify({
        id: request!.id,
        ok: false,
        error: { code: "unknown_model", message: "unknown model 'nope'" },
      }),
    );
    await expect(pending).rejects.toThrow("unknown_model");
  });

  test("the queue holds at most its bound of requests", async () => {
    const harness = buildHarness({ maxQueue: 2 });
    const first = harness.process.request({ op: "ping" });
    const second = harness.process.request({ op: "ping" });
    const thirdExpectation = expect(harness.process.request({ op: "ping" })).rejects.toThrow(
      "already holds",
    );
    await settle();
    harness.child.speak(readyLine());
    await settle();
    await thirdExpectation;
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests()[0]!.id, ok: true, result: {} }),
    );
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests()[1]!.id, ok: true, result: {} }),
    );
    await expect(first).resolves.toEqual({});
    await expect(second).resolves.toEqual({});
  });

  test("an idle worker is asked to unload its model", async () => {
    const harness = buildHarness();
    const { timers } = harness;
    const pending = harness.process.request({ op: "synthesize", outPath: "/tmp/x.wav" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const [request] = harness.child.writtenRequests();
    harness.child.speak(synthAnswer(request!.id as string, "/tmp/x.wav"));
    await expect(pending).resolves.toMatchObject({ sampleRate: 24_000 });
    await timers.advance(30 * 60_000);
    const unload = harness.child.writtenRequests().find((candidate) => candidate.op === "unload");
    expect(unload).toBeDefined();
  });

  test("a worker that exits lets its requests go and counts a crash", async () => {
    const harness = buildHarness();
    const children = harness.children;
    const pending = harness.process.request({ op: "ping" });
    const expectation = expect(pending).rejects.toThrow();
    await settle();
    harness.children[0]!.emit("exit", 1, null);
    await expectation;
    // A new request starts the worker again; it dies before its answer too.
    const next = harness.process.request({ op: "ping" });
    const nextExpectation = expect(next).rejects.toThrow();
    await settle();
    expect(children).toHaveLength(2);
    harness.children[1]!.emit("exit", 1, null);
    await nextExpectation;
  });

  test("the breaker refuses the worker after repeated crashes, then reopens", async () => {
    const harness = buildHarness({
      breakerThreshold: 3,
      breakerCooldownMs: 5 * 60_000,
    });
    const { timers } = harness;
    for (let crash = 0; crash < 3; crash += 1) {
      const pending = harness.process.request({ op: "ping" });
      const expectation = expect(pending).rejects.toThrow();
      await settle();
      harness.child.speak(readyLine());
      await settle();
      harness.child.emit("exit", 1, null);
      await expectation;
      await settle();
    }
    expect(harness.process.isBroken).toBe(true);
    await expect(harness.process.request({ op: "ping" })).rejects.toThrow("crashed too often");
    // The cooldown passes and the worker is tried again.
    await timers.advance(5 * 60_000 + 1);
    expect(harness.process.isBroken).toBe(false);
    const retry = harness.process.request({ op: "ping" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests().at(-1)!.id, ok: true, result: {} }),
    );
    await expect(retry).resolves.toEqual({});
  });

  test("dispose asks the worker to leave and rejects what still waits", async () => {
    const harness = buildHarness();
    const pending = harness.process.request({ op: "ping" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const expectation = expect(pending).rejects.toThrow("closed");
    const disposal = harness.process.dispose();
    await settle();
    harness.child.emit("exit", 0, null);
    await disposal;
    expect(harness.child.stdin.ended).toBe(true);
    await expectation;
  });
});
