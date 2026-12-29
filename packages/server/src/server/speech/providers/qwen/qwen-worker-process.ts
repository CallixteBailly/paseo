import { spawn } from "node:child_process";
import type pino from "pino";

import { createQwenWorkerProcessEnv, type ExternalProcessEnv } from "../../../paseo-env.js";

/**
 * The process side of the Python worker of Qwen3-TTS. The worker is started at the first
 * request, says hello within sixty seconds, answers one request within one hundred twenty
 * seconds, holds at most eight requests in its queue, frees its model thirty minutes after
 * its last work, and is refused for a while after it crashed too often. Its interpreter runs
 * isolated, its protocol lines are bounded, and a spawn that fails fails every waiter at once.
 */

export const QWEN_WORKER_HELLO_TIMEOUT_MS = 60_000;
export const QWEN_WORKER_REQUEST_TIMEOUT_MS = 120_000;
export const QWEN_WORKER_MAX_QUEUE = 8;
export const QWEN_WORKER_IDLE_UNLOAD_MS = 30 * 60_000;
export const QWEN_WORKER_BREAKER_THRESHOLD = 3;
export const QWEN_WORKER_BREAKER_COOLDOWN_MS = 5 * 60_000;
export const QWEN_WORKER_QUIT_GRACE_MS = 2_000;
// One mebibyte: the audio goes to a file, so a protocol line is never this long. A longer
// one means the stream is corrupt, and nothing can be trusted of it.
export const QWEN_WORKER_MAX_LINE_BYTES = 1024 * 1024;
export const QWEN_WORKER_STDERR_LOG_INTERVAL_MS = 5_000;

export interface QwenWorkerSynthesisResult {
  samples: number;
  sampleRate: number;
  outPath: string;
  elapsedMs: number;
}

export interface QwenWorkerChild {
  stdin: {
    write(chunk: string): unknown;
    end(): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
  };
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(signal?: string | number): unknown;
}

export type QwenWorkerSpawn = (
  command: string,
  args: string[],
  options: { env: ExternalProcessEnv },
) => QwenWorkerChild;

export interface QwenWorkerTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

interface PendingRequest {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

export interface QwenWorkerProcessOptions {
  pythonPath: string;
  workerPath: string;
  logger: pino.Logger;
  spawnFn?: QwenWorkerSpawn;
  timers?: QwenWorkerTimers;
  now?: () => number;
  helloTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxQueue?: number;
  idleUnloadMs?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
}

export class QwenWorkerProcess {
  private readonly pythonPath: string;
  private readonly workerPath: string;
  private readonly logger: pino.Logger;
  private readonly spawnFn: QwenWorkerSpawn;
  private readonly timers: QwenWorkerTimers;
  private readonly now: () => number;
  private readonly helloTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxQueue: number;
  private readonly idleUnloadMs: number;
  private readonly breakerThreshold: number;
  private readonly breakerCooldownMs: number;

  private child: QwenWorkerChild | null = null;
  private ready = false;
  private starting = false;
  private buffer = "";
  private pending = new Map<string, PendingRequest>();
  /** The requests taken that are not on the wire yet, counted for the bound of the queue. */
  private queuedCount = 0;
  private nextRequestId = 0;
  private nextCancelId = 0;
  private lastStderrLogAt = Number.NEGATIVE_INFINITY;
  /** True when the failure of the start was already counted by the listener of error. */
  private spawnErrorCounted = false;
  private crashTimes: number[] = [];
  private breakerOpenedAt: number | null = null;
  private idleTimer: unknown = null;
  private helloTimer: unknown = null;
  private disposed = false;
  private readyWaiters: Array<(error?: Error) => void> = [];

  constructor(options: QwenWorkerProcessOptions) {
    this.pythonPath = options.pythonPath;
    this.workerPath = options.workerPath;
    this.logger = options.logger.child({ module: "slime", provider: "qwen", part: "worker" });
    this.spawnFn =
      options.spawnFn ?? ((command, args, childOptions) => spawn(command, args, childOptions));
    this.timers = options.timers ?? {
      setTimeout: (handler, timeoutMs) => setTimeout(handler, timeoutMs),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
    this.now = options.now ?? (() => Date.now());
    this.helloTimeoutMs = options.helloTimeoutMs ?? QWEN_WORKER_HELLO_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? QWEN_WORKER_REQUEST_TIMEOUT_MS;
    this.maxQueue = options.maxQueue ?? QWEN_WORKER_MAX_QUEUE;
    this.idleUnloadMs = options.idleUnloadMs ?? QWEN_WORKER_IDLE_UNLOAD_MS;
    this.breakerThreshold = options.breakerThreshold ?? QWEN_WORKER_BREAKER_THRESHOLD;
    this.breakerCooldownMs = options.breakerCooldownMs ?? QWEN_WORKER_BREAKER_COOLDOWN_MS;
  }

  /** True while the breaker holds the worker shut after repeated crashes. */
  public get isBroken(): boolean {
    return (
      this.breakerOpenedAt !== null && this.now() - this.breakerOpenedAt < this.breakerCooldownMs
    );
  }

  public get queueDepth(): number {
    return this.queuedCount + this.pending.size;
  }

  /**
   * Sends one request to the worker and waits for its answer. Starts the worker at the first
   * request; refuses work while the breaker holds or its queue is full.
   */
  public request<T extends Record<string, unknown> = Record<string, unknown>>(
    payload: Record<string, unknown>,
  ): Promise<T> {
    return this.open<T>(payload).answer;
  }

  /**
   * The same request, with a handle that can cancel it: the waiter is released at once and
   * the worker is told to drop the request when its turn comes, so a busy model never
   * synthesizes a sentence nobody waits for.
   */
  public open<T extends Record<string, unknown> = Record<string, unknown>>(
    payload: Record<string, unknown>,
  ): { answer: Promise<T>; cancel(): void } {
    const refused = this.refusal();
    if (refused) {
      return { answer: Promise.reject(refused), cancel: () => undefined };
    }
    const requestId = `q${(this.nextRequestId += 1)}`;
    this.queuedCount += 1;
    const answer = this.ensureStarted().then(
      () =>
        new Promise<T>((resolve, reject) => {
          const timer = this.timers.setTimeout(() => {
            this.onRequestTimeout(requestId);
          }, this.requestTimeoutMs);
          this.pending.set(requestId, {
            resolve: resolve as (result: Record<string, unknown>) => void,
            reject,
            timer,
          });
          this.queuedCount -= 1;
          try {
            this.writeLine({ id: requestId, ...payload });
          } catch (error) {
            // A write that throws leaves no entry behind: its timer goes with it.
            this.pending.delete(requestId);
            this.timers.clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }),
      (error) => {
        this.queuedCount -= 1;
        throw error;
      },
    );
    return {
      answer,
      cancel: () => {
        this.cancel(requestId);
      },
    };
  }

  /** The reason the worker takes no work right now, or null when it does. */
  private refusal(): Error | null {
    if (this.disposed) {
      return new Error("The Qwen worker is closed");
    }
    if (this.isBroken) {
      const waitedMs = this.now() - (this.breakerOpenedAt ?? 0);
      const remainingS = Math.max(1, Math.round((this.breakerCooldownMs - waitedMs) / 1000));
      return new Error(
        `The Qwen worker crashed too often and is refused for about ${remainingS} more seconds`,
      );
    }
    if (this.queuedCount >= this.maxQueue) {
      return new Error(`The Qwen worker already holds ${this.maxQueue} requests; try again later`);
    }
    return null;
  }

  /**
   * Cancels one request: its waiter is released and the worker is asked to drop the request
   * when its turn comes. False when nothing was waiting for that id.
   */
  public cancel(requestId: string): boolean {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return false;
    }
    this.pending.delete(requestId);
    this.timers.clearTimeout(pending.timer);
    pending.reject(new Error("The Qwen synthesis was cancelled"));
    try {
      this.writeLine({ id: `qc${(this.nextCancelId += 1)}`, op: "cancel", target: requestId });
    } catch {
      // A worker already gone cannot be told.
    }
    return true;
  }

  /** Lets the worker free its model; used when the process has been idle for a while. */
  public unload(): Promise<void> {
    return this.request({ op: "unload", model: null }).then(
      () => undefined,
      () => undefined,
    );
  }

  /** Ends the worker: a quit is asked first, then the process is killed. */
  public dispose(): Promise<void> {
    this.disposed = true;
    this.clearIdleTimer();
    const child = this.child;
    for (const [requestId, pending] of this.pending) {
      this.timers.clearTimeout(pending.timer);
      pending.reject(new Error("The Qwen worker is closed"));
      this.pending.delete(requestId);
    }
    if (!child) {
      return Promise.resolve();
    }
    this.ready = false;
    try {
      // The quit goes before the end: nothing is written on an input that was closed.
      child.stdin.write(JSON.stringify({ id: "q-quit", op: "quit" }) + "\n");
      child.stdin.end();
    } catch {
      // A worker already gone cannot be asked to leave.
    }
    return new Promise<void>((resolve) => {
      const forceKillTimer = this.timers.setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Nothing left to kill.
        }
      }, QWEN_WORKER_QUIT_GRACE_MS);
      child.on("exit", () => {
        this.timers.clearTimeout(forceKillTimer);
        this.child = null;
        resolve();
      });
    });
  }

  private ensureStarted(): Promise<void> {
    if (this.ready) {
      return Promise.resolve();
    }
    const promise = new Promise<void>((resolve, reject) => {
      this.readyWaiters.push((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    if (!this.starting) {
      this.starting = true;
      this.start();
    }
    return promise;
  }

  private start(): void {
    if (this.child) {
      return;
    }
    this.logger.info({ pythonPath: this.pythonPath }, "Starting the Qwen worker");
    // -I is the isolated mode of Python: no variable of the environment leaks in, no folder
    // of the user is put on the path, and nothing of the folder of the script either.
    let child: QwenWorkerChild;
    try {
      child = this.spawnFn(this.pythonPath, ["-I", this.workerPath], {
        env: createQwenWorkerProcessEnv(process.env),
      });
    } catch (error) {
      this.starting = false;
      this.noteCrash();
      this.flushWaiters(
        new Error(
          `The Qwen worker could not start: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }
    this.child = child;
    child.stdout.on("data", (piece: Buffer) => this.onStdout(piece));
    // One line at most every five seconds: a worker that floods its stderr cannot flood the
    // log of the daemon with it.
    child.stderr.on("data", (piece: Buffer) => {
      const text = piece.toString("utf8").trim();
      if (!text) return;
      const nowMs = this.now();
      if (nowMs - this.lastStderrLogAt < QWEN_WORKER_STDERR_LOG_INTERVAL_MS) {
        return;
      }
      this.lastStderrLogAt = nowMs;
      this.logger.debug({ out: text.slice(0, 2_000) }, "Qwen worker stderr");
    });
    // A stream whose pipe broke must never be left without a listener: an error event with
    // no listener would end the daemon itself.
    child.stdin.on("error", (error) => {
      this.onSpawnError(error);
    });
    child.on("error", (error) => {
      this.onSpawnError(error);
    });
    child.on("exit", (code, signal) => this.onExit(code, signal));
    this.helloTimer = this.timers.setTimeout(() => {
      this.helloTimer = null;
      if (!this.ready) {
        this.logger.error("The Qwen worker said no hello in time");
        this.starting = false;
        this.failAll("The Qwen worker said no hello in time");
        this.flushWaiters(new Error("The Qwen worker said no hello in time"));
        // Its exit counts one crash and cleans the process up.
        this.killChild();
      }
    }, this.helloTimeoutMs);
  }

  /**
   * A spawn that failed (a wrong pythonPath, a broken pipe): the waiters are released with
   * the real message at once, the timer of the hello goes, and the crash counts once.
   */
  private onSpawnError(error: Error): void {
    if (this.disposed) {
      return;
    }
    this.logger.warn({ err: error }, "The Qwen worker failed to start");
    if (this.helloTimer !== null) {
      this.timers.clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    this.child = null;
    this.ready = false;
    this.starting = false;
    const message = `The Qwen worker could not start: ${error.message}`;
    this.failAll(message);
    this.noteCrash();
    this.spawnErrorCounted = true;
    this.flushWaiters(new Error(message));
  }

  private onStdout(piece: Buffer): void {
    this.buffer += piece.toString("utf8");
    if (this.buffer.length > QWEN_WORKER_MAX_LINE_BYTES) {
      // The stream is corrupt past saving: nothing that waits can trust an answer of it.
      this.buffer = "";
      this.logger.error("The Qwen worker wrote a line longer than its cap");
      this.failAll("The Qwen worker wrote a line longer than its cap; its answer is dropped");
      return;
    }
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.logger.warn({ line: line.slice(0, 500) }, "The Qwen worker spoke no JSON");
      return;
    }
    if (typeof message !== "object" || message === null) {
      return;
    }
    const record = message as Record<string, unknown>;
    if (typeof record.event === "string") {
      this.onNotice(record);
      return;
    }
    const requestId = typeof record.id === "string" ? record.id : null;
    if (!requestId) return;
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    this.timers.clearTimeout(pending.timer);
    if (record.ok === true) {
      pending.resolve((record.result ?? {}) as Record<string, unknown>);
      this.scheduleIdleUnload();
    } else {
      const error = record.error as { code?: unknown; message?: unknown } | undefined;
      const messageText =
        error && typeof error.message === "string" ? error.message : "The request failed";
      const code = error && typeof error.code === "string" ? error.code : "error";
      pending.reject(new Error(`The Qwen worker refused the request (${code}): ${messageText}`));
    }
  }

  private onNotice(record: Record<string, unknown>): void {
    if (record.event === "ready") {
      this.ready = true;
      this.starting = false;
      if (this.helloTimer !== null) {
        this.timers.clearTimeout(this.helloTimer);
        this.helloTimer = null;
      }
      this.logger.info({ versions: record.versions }, "The Qwen worker said hello");
      this.flushWaiters();
      this.scheduleIdleUnload();
      return;
    }
    if (record.event === "error") {
      // The worker said itself that it cannot run (no package of the engine, no interpreter
      // feature): its own sentence goes to those who wait, and it leaves at once.
      const message =
        typeof record.message === "string" ? record.message : "The Qwen worker cannot start";
      const code = typeof record.code === "string" ? record.code : "error";
      this.logger.error({ code, message }, "The Qwen worker refused to start");
      this.starting = false;
      const error = new Error(`The Qwen worker refused to start (${code}): ${message}`);
      this.failAll(error.message);
      this.flushWaiters(error);
      this.killChild();
      return;
    }
    if (record.event === "log") {
      const level = record.level === "error" ? "error" : "debug";
      this.logger[level]({ message: record.message }, "The Qwen worker logged");
    }
  }

  private onRequestTimeout(requestId: string): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    this.timers.clearTimeout(pending.timer);
    pending.reject(new Error("The Qwen worker did not answer in time"));
    this.logger.error({ requestId }, "A Qwen worker request timed out");
    this.failAll("The Qwen worker did not answer in time");
    this.starting = false;
    this.flushWaiters(new Error("The Qwen worker did not answer in time"));
    // A worker that holds one request too long is of no use; its exit counts the crash once.
    this.killChild();
  }

  private onExit(code: number | null, signal: string | null): void {
    if (this.helloTimer !== null) {
      this.timers.clearTimeout(this.helloTimer);
      this.helloTimer = null;
    }
    this.clearIdleTimer();
    this.child = null;
    const wasReady = this.ready;
    this.ready = false;
    this.starting = false;
    this.failAll(
      wasReady
        ? `The Qwen worker exited (code ${code}, signal ${signal})`
        : "The Qwen worker exited before it said hello",
    );
    if (this.disposed) {
      this.flushWaiters(new Error("The Qwen worker is closed"));
      return;
    }
    if (this.spawnErrorCounted) {
      // The failure of the start was already released and counted by its own listener.
      this.spawnErrorCounted = false;
      return;
    }
    this.noteCrash();
    this.flushWaiters(new Error("The Qwen worker exited before it answered"));
  }

  private scheduleIdleUnload(): void {
    this.clearIdleTimer();
    this.idleTimer = this.timers.setTimeout(() => {
      this.idleTimer = null;
      if (this.ready && this.pending.size === 0 && !this.disposed) {
        this.logger.info("The Qwen worker has been idle; its model is unloaded");
        this.unload();
      }
    }, this.idleUnloadMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      this.timers.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private noteCrash(): void {
    const nowMs = this.now();
    this.crashTimes = this.crashTimes.filter((at) => nowMs - at < this.breakerCooldownMs);
    this.crashTimes.push(nowMs);
    if (this.crashTimes.length >= this.breakerThreshold) {
      this.breakerOpenedAt = nowMs;
      this.crashTimes = [];
      this.logger.error(
        { cooldownMs: this.breakerCooldownMs },
        "The Qwen worker crashed too often; the breaker holds it shut",
      );
    }
  }

  private failAll(message: string): void {
    for (const [requestId, pending] of this.pending) {
      this.timers.clearTimeout(pending.timer);
      pending.reject(new Error(message));
      this.pending.delete(requestId);
    }
  }

  private flushWaiters(error?: Error): void {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const waiter of waiters) {
      waiter(error);
    }
  }

  private killChild(): void {
    const child = this.child;
    if (!child) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // Nothing left to kill.
    }
  }

  private writeLine(payload: Record<string, unknown>): void {
    const child = this.child;
    if (!child) {
      throw new Error("The Qwen worker is not running");
    }
    try {
      child.stdin.write(JSON.stringify(payload) + "\n");
    } catch (error) {
      throw new Error(
        `The Qwen worker cannot be written to: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
}
