import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { resolveQwenWorkerPath } from "./runtime.js";

// The worker of Python is proven with the python3 of the machine, in a mode that imports no
// model: a hello, a request whose model is missing from the cache, its line of error, a quit
// and the exit code 0. Skipped when the machine has no python3 at all.

const execFileAsync = promisify(execFile);

async function findPython3(): Promise<string | null> {
  try {
    await execFileAsync("python3", ["--version"], { timeout: 10_000 });
    return "python3";
  } catch {
    return null;
  }
}

const python3 = await findPython3();

/** The environment of the worker, as the daemon builds it: small, and the cache is empty. */
function workerEnv(cacheDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (process.env.PATH) env.PATH = process.env.PATH;
  if (process.env.HOME) env.HOME = process.env.HOME;
  env.LANG = "C.UTF-8";
  env.LC_ALL = "C.UTF-8";
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  env.HF_HOME = cacheDir;
  env.HF_HUB_OFFLINE = "1";
  env.PYTHONDONTWRITEBYTECODE = "1";
  return env;
}

/** Reads the JSON lines of the worker, one promise per line, until the process closes. */
class WorkerLines {
  private buffer = "";
  private readonly pending: string[] = [];
  private closed = false;

  constructor(private readonly stdout: NodeJS.ReadableStream) {
    stdout.on("data", (piece: Buffer) => {
      this.buffer += piece.toString("utf8");
      for (;;) {
        const newline = this.buffer.indexOf("\n");
        if (newline < 0) break;
        const line = this.buffer.slice(0, newline).trim();
        this.buffer = this.buffer.slice(newline + 1);
        if (!line) continue;
        this.pending.push(line);
      }
    });
    stdout.on("end", () => {
      this.closed = true;
    });
  }

  /** The next line, or null once the worker closed its output or the deadline passed. */
  async next(timeoutMs = 20_000): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const line = this.pending.shift();
      if (line !== undefined) return line;
      if (this.closed) return null;
      if (Date.now() > deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

interface WorkerRun {
  child: ReturnType<typeof spawn>;
  lines: WorkerLines;
  home: string;
}

async function startWorker(): Promise<WorkerRun> {
  const home = await createTempDir("paseo-qwen-worker-test-", { cleanup: "manual" });
  const cache = path.join(home, "empty-hf-cache");
  const child = spawn("python3", ["-I", resolveQwenWorkerPath(import.meta.url)], {
    env: workerEnv(cache),
    stdio: ["pipe", "pipe", "pipe"],
  });
  return { child, lines: new WorkerLines(child.stdout!), home };
}

function parseLine(line: string | null): Record<string, unknown> | null {
  if (!line) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

describe("the worker of Python, proven live", () => {
  test.skipIf(python3 === null)(
    "it says hello, answers its error as a line, quits and leaves with the code zero",
    { timeout: 60_000 },
    async () => {
      const run = await startWorker();
      const child = run.child;
      const stderr: Buffer[] = [];
      child.stderr?.on("data", (piece: Buffer) => stderr.push(piece));
      try {
        // The hello comes first, with its versions.
        const hello = parseLine(await run.lines.next());
        expect(hello?.event).toBe("ready");
        expect(typeof (hello?.versions as Record<string, unknown> | undefined)?.python).toBe(
          "string",
        );

        // One request whose model cannot be in the cache: the answer is a line of error.
        child.stdin!.write(
          `${JSON.stringify({
            id: "r1",
            op: "synthesize",
            model: "custom",
            text: "Bonjour.",
            speaker: "Vivian",
            outPath: path.join(run.home, "sentence.wav"),
          })}\n`,
        );
        const answer = parseLine(await run.lines.next(30_000));
        expect(answer?.id).toBe("r1");
        expect(answer?.ok).toBe(false);
        const error = answer?.error as { code?: unknown; message?: unknown } | undefined;
        expect(typeof error?.code).toBe("string");
        expect(typeof error?.message).toBe("string");
        expect(String(error?.message)).not.toContain("\n");
        expect(String(error?.message).length).toBeGreaterThan(0);
        if (error?.code === "model_missing") {
          expect(error.message).toBe(
            "the model of the Qwen voice is not in the cache of this machine",
          );
          // The detail of the cache went to the standard error alone.
          expect(stderr.join("").length).toBeGreaterThan(0);
        }

        // A quit is answered, then the worker leaves with the code zero.
        child.stdin!.write(`${JSON.stringify({ id: "q", op: "quit" })}\n`);
        child.stdin!.end();
        const goodbye = parseLine(await run.lines.next());
        expect(goodbye?.id).toBe("q");
        expect(goodbye?.ok).toBe(true);
        const exitCode = await new Promise<number | null>((resolve) => {
          if (child.exitCode !== null) resolve(child.exitCode);
          else child.on("exit", (code) => resolve(code));
        });
        expect(exitCode).toBe(0);
      } finally {
        if (child.exitCode === null && !child.killed) {
          child.kill("SIGKILL");
        }
        await removeTempDir(run.home).catch(() => undefined);
      }
    },
  );
});
