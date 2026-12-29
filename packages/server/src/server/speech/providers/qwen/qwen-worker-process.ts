import { spawn } from "node:child_process";
import type pino from "pino";

import { createExternalProcessEnv, type ExternalProcessEnv } from "../../../paseo-env.js";

/**
 * The process side of the Python worker of Qwen3-TTS. The worker is started at the first
 * request, says hello within sixty seconds, answers one request within one hundred twenty
 * seconds, holds at most eight requests in its queue, frees its model thirty minutes after
 * its last work, and is refused for a while after it crashed too often.
 */

export const QWEN_WORKER_HELLO_TIMEOUT_MS = 60_000;
export const QWEN_WORKER_REQUEST_TIMEOUT_MS = 120_000;
export const QWEN_WORKER_MAX_QUEUE = 8;
export const QWEN_WORKER_IDLE_UNLOAD_MS = 30 * 60_000;
export const QWEN_WORKER_BREAKER_THRESHOLD = 3;
export const QWEN_WORKER_BREAKER_COOLDOWN_MS = 5 * 60_000;
export const QWEN_WORKER_QUIT_GRACE_MS = 2_000;

export interface QwenWorkerSynthesisResult {
  samples: number;
  sampleRate: number;
  outPath: string;
  elapsedMs: number;
}

export interface QwenWorkerChild {
  stdin: { write(chunk: string): unknown; end(): unknown };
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
    if (this.disposed) {
      return Promise.reject(new Error("The Qwen worker is closed"));
    }
    if (this.isBroken) {
      const waitedMs = this.now() - (this.breakerOpenedAt ?? 0);
      const remainingS = Math.max(1, Math.round((this.breakerCooldownMs - waitedMs) / 1000));
      return Promise.reject(
        new Error(
          `The Qwen worker crashed too often and is refused for about ${remainingS} more seconds`,
        ),
      );
    }
    if (this.queuedCount >= this.maxQueue) {
      return Promise.reject(
        new Error(`The Qwen worker already holds ${this.maxQueue} requests; try again later`),
      );
    }
    const requestId = `q${(this.nextRequestId += 1)}`;
    this.queuedCount += 1;
    const sent = this.ensureStarted().then(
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
          this.writeLine({ id: requestId, ...payload });
        }),
      (error) => {
        this.queuedCount -= 1;
        throw error;
      },
    );
    return sent;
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
      child.stdin.end();
      child.stdin.write(JSON.stringify({ id: "q-quit", op: "quit" }) + "\n");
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
    let child: QwenWorkerChild;
    try {
      child = this.spawnFn(this.pythonPath, [this.workerPath], {
        env: createExternalProcessEnv(process.env),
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
    child.stderr.on("data", (piece: Buffer) => {
      const text = piece.toString("utf8").trim();
      if (text) this.logger.debug({ out: text.slice(0, 2_000) }, "Qwen worker stderr");
    });
    child.on("error", (error) => {
      this.failAll(`The Qwen worker could not start: ${error.message}`);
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

  private onStdout(piece: Buffer): void {
    this.buffer += piece.toString("utf8");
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
