import { describe, expect, test } from "vitest";
import { EventEmitter } from "node:events";
import type pino from "pino";

import {
  QwenWorkerProcess,
  QWEN_WORKER_REQUEST_TIMEOUT_MS,
  QWEN_WORKER_STDERR_LOG_INTERVAL_MS,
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
    events: [] as Array<"write" | "end">,
    ended: false,
    errorListeners: [] as Array<(error: Error) => void>,
    write(chunk: string) {
      this.lines.push(chunk);
      this.events.push("write");
      return true;
    },
    end() {
      this.ended = true;
      this.events.push("end");
    },
    on(event: "error", listener: (error: Error) => void) {
      this.errorListeners.push(listener);
      return this;
    },
  };
  public readonly stdout = new EventEmitter();
  public readonly stderr = new EventEmitter();
  public spawnArgs: string[] | null = null;
  public spawnEnv: Record<string, string> | null = null;
  public killed: string | null = null;

  kill(signal?: string | number): unknown {
    this.killed = String(signal ?? "SIGTERM");
    this.emit("exit", null, String(signal ?? "SIGTERM"));
    return true;
  }

  speak(line: string): void {
    this.stdout.emit("data", Buffer.from(`${line}\n`, "utf8"));
  }

  /** The input of the child breaks, as it does when the process is already gone. */
  breakInput(error: Error): void {
    for (const listener of this.stdin.errorListeners) {
      listener(error);
    }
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

/** A logger that keeps the messages of its debug level, and nothing else. */
function recordingLogger(): { logger: pino.Logger; debugMessages: string[] } {
  const debugMessages: string[] = [];
  const logger = {
    child: () => logger,
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: (_bindings: unknown, message?: string) => {
      debugMessages.push(message ?? "");
    },
  };
  return { logger: logger as unknown as pino.Logger, debugMessages };
}

function buildHarness(params?: {
  helloTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxQueue?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  logger?: pino.Logger;
  spawn?: (child: FakeChild) => void;
}): Harness {
  const timers = new FakeTimers();
  const children: FakeChild[] = [];
  const process = new QwenWorkerProcess({
    pythonPath: "/somewhere/python3",
    workerPath: "/somewhere/qwen_worker.py",
    logger: params?.logger ?? loggerStub(),
    spawnFn: (command, args, options) => {
      const child = new FakeChild();
      child.spawnArgs = args;
      child.spawnEnv = { ...options.env };
      children.push(child);
      params?.spawn?.(child);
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

  test("the quit is written before the input is ended", async () => {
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
    await expectation;
    const events = harness.child.stdin.events;
    const quitIndex = events.lastIndexOf("write");
    const endIndex = events.indexOf("end");
    expect(quitIndex).toBeGreaterThanOrEqual(0);
    expect(endIndex).toBeGreaterThan(quitIndex);
    expect(harness.child.stdin.lines.join("\n")).toContain('"op":"quit"');
  });

  test("a spawn that fails answers at once with the real message, and the next request tries again", async () => {
    let alreadyFailed = false;
    const harness = buildHarness({
      spawn: (child) => {
        // The spawn of a wrong interpreter reports its error one tick later, once.
        if (alreadyFailed) return;
        alreadyFailed = true;
        queueMicrotask(() => {
          child.emit("error", new Error("spawn /somewhere/python3 ENOENT"));
        });
      },
    });
    const pending = harness.process.request({ op: "ping" });
    await expect(pending).rejects.toThrow("spawn /somewhere/python3 ENOENT");
    const next = harness.process.request({ op: "ping" });
    await settle();
    expect(harness.children).toHaveLength(2);
    harness.child.speak(readyLine());
    await settle();
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests()[0]!.id, ok: true, result: {} }),
    );
    await expect(next).resolves.toEqual({});
  });

  test("a broken input never takes the daemon down with the worker", async () => {
    const harness = buildHarness();
    const pending = harness.process.request({ op: "synthesize", outPath: "/tmp/x.wav" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    // The listener on the input of the child releases the waiter with the real message.
    const expectation = expect(pending).rejects.toThrow(
      "The Qwen worker could not start: write EPIPE",
    );
    harness.child.breakInput(new Error("write EPIPE"));
    await expectation;
    // The next request starts the worker again and works.
    const next = harness.process.request({ op: "ping" });
    await settle();
    expect(harness.children).toHaveLength(2);
    harness.child.speak(readyLine());
    await settle();
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests()[0]!.id, ok: true, result: {} }),
    );
    await expect(next).resolves.toEqual({});
  });

  test("the interpreter runs isolated and the child gets a small environment", async () => {
    const harness = buildHarness();
    harness.process.request({ op: "ping" }).catch(() => undefined);
    await settle();
    expect(harness.child.spawnArgs).toEqual(["-I", "/somewhere/qwen_worker.py"]);
    const env = harness.child.spawnEnv!;
    const allowed = new Set([
      "PATH",
      "HOME",
      "LANG",
      "LC_ALL",
      "TMPDIR",
      "HF_HOME",
      "HF_HUB_CACHE",
      "HF_HUB_OFFLINE",
      "PYTHONDONTWRITEBYTECODE",
    ]);
    for (const key of Object.keys(env)) {
      expect(allowed.has(key)).toBe(true);
    }
    expect(env.HF_HUB_OFFLINE).toBe("1");
    expect(env.PYTHONDONTWRITEBYTECODE).toBe("1");
    // Nothing of the daemon leaked into the child.
    expect(env.PASEO_NODE_ENV).toBeUndefined();
    expect(env.HF_HOME).toBeUndefined();
  });

  test("the caches of Hugging Face the host set reach the worker alone", async () => {
    const timers = new FakeTimers();
    const children: FakeChild[] = [];
    const previousHome = process.env.HF_HOME;
    const previousCache = process.env.HF_HUB_CACHE;
    const previousNodeEnv = process.env.PASEO_NODE_ENV;
    process.env.HF_HOME = "/models/hf";
    process.env.HF_HUB_CACHE = "/models/hf/hub";
    process.env.PASEO_NODE_ENV = "test";
    try {
      const instance = new QwenWorkerProcess({
        pythonPath: "/somewhere/python3",
        workerPath: "/somewhere/qwen_worker.py",
        logger: loggerStub(),
        spawnFn: (_command, _args, options) => {
          const child = new FakeChild();
          child.spawnEnv = { ...options.env };
          children.push(child);
          return child;
        },
        timers,
        now: () => timers.time,
      });
      instance.request({ op: "ping" }).catch(() => undefined);
      await settle();
      const env = children[0]!.spawnEnv!;
      expect(env.HF_HOME).toBe("/models/hf");
      expect(env.HF_HUB_CACHE).toBe("/models/hf/hub");
      expect(env.PASEO_NODE_ENV).toBeUndefined();
    } finally {
      if (previousHome === undefined) delete process.env.HF_HOME;
      else process.env.HF_HOME = previousHome;
      if (previousCache === undefined) delete process.env.HF_HUB_CACHE;
      else process.env.HF_HUB_CACHE = previousCache;
      if (previousNodeEnv === undefined) delete process.env.PASEO_NODE_ENV;
      else process.env.PASEO_NODE_ENV = previousNodeEnv;
    }
  });

  test("a line longer than the cap fails the request and leaves the daemon standing", async () => {
    const harness = buildHarness();
    const pending = harness.process.request({ op: "synthesize", outPath: "/tmp/x.wav" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const expectation = expect(pending).rejects.toThrow("longer than its cap");
    harness.child.stdout.emit("data", Buffer.alloc(1024 * 1024 + 42, 120));
    await expectation;
    expect(harness.child.killed).toBeNull();
    // The worker can still be asked for a new request, the daemon is alive.
    const next = harness.process.request({ op: "ping" });
    await settle();
    harness.child.speak(
      JSON.stringify({ id: harness.child.writtenRequests().at(-1)!.id, ok: true, result: {} }),
    );
    await expect(next).resolves.toEqual({});
  });

  test("a cancelled request is released at once and the worker is told to drop it", async () => {
    const harness = buildHarness();
    const handle = harness.process.open({ op: "synthesize", outPath: "/tmp/x.wav" });
    await settle();
    harness.child.speak(readyLine());
    await settle();
    const expectation = expect(handle.answer).rejects.toThrow("cancelled");
    handle.cancel();
    await expectation;
    const cancelOps = harness.child.writtenRequests().filter((request) => request.op === "cancel");
    expect(cancelOps).toHaveLength(1);
    const target = harness.child.writtenRequests().find((request) => request.op === "synthesize");
    expect(cancelOps[0]!.target).toBe(target!.id);
    // An answer that comes too late for a cancelled request is dropped without a sound.
    harness.child.speak(JSON.stringify({ id: target!.id, ok: true, result: { samples: 1 } }));
    await settle();
  });

  test("a worker that floods its stderr gets one line into the log every five seconds at most", async () => {
    const { logger, debugMessages } = recordingLogger();
    const harness = buildHarness({ logger });
    const logged = (): number =>
      debugMessages.filter((message) => message === "Qwen worker stderr").length;
    const complain = (text: string): void => {
      harness.child.stderr.emit("data", Buffer.from(`${text}\n`, "utf8"));
    };
    const pending = harness.process.request({ op: "ping" });
    await settle();
    // Ten pieces in the same instant: the first is logged, the nine others are dropped.
    for (let piece = 0; piece < 10; piece += 1) {
      complain(`warning ${piece}`);
    }
    expect(logged()).toBe(1);
    expect(debugMessages).toHaveLength(1);
    // A piece of nothing but white space is never worth a line.
    complain("   ");
    expect(logged()).toBe(1);
    // Four seconds on, the log is still held; one second later the next line passes.
    harness.timers.time += QWEN_WORKER_STDERR_LOG_INTERVAL_MS - 1_000;
    complain("still here");
    expect(logged()).toBe(1);
    harness.timers.time += 1_000;
    complain("later");
    expect(logged()).toBe(2);
    // The request of the test is answered, so the worker is left clean.
    harness.child.speak(readyLine());
    await settle();
    harness.child.speak(
      JSON.stringify({
        id: harness.child.writtenRequests()[0]!.id,
        ok: true,
        result: { pong: true },
      }),
    );
    await expect(pending).resolves.toEqual({ pong: true });
  });
});
