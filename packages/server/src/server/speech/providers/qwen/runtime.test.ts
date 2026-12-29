import { describe, expect, test } from "vitest";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";

import {
  assertQwenPythonPath,
  QwenTtsProvider,
  QWEN_CUSTOM_SPEAKERS,
  type QwenTtsProviderConfig,
} from "./runtime.js";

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

/** A canonical WAV of mono signed 16 bits, its data a rising saw of int16 samples. */
async function writeWav(filePath: string, sampleRate: number, samples: number): Promise<void> {
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE((index % 32767) as number, index * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, Buffer.concat([header, data]));
}

interface RequestRecord {
  payload: Record<string, unknown>;
}

function fakeWorker(params?: { request?: RequestRecord[] }) {
  const requests: RequestRecord[] = params?.request ?? [];
  const disposals: number[] = [];
  const cancels: string[] = [];
  let nextId = 0;
  return {
    requests,
    disposals,
    cancels,
    broken: false,
    request<T extends Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
      return this.open<T>(payload).answer;
    },
    open<T extends Record<string, unknown>>(
      payload: Record<string, unknown>,
    ): {
      answer: Promise<T>;
      cancel(): void;
    } {
      const requestId = `q${(nextId += 1)}`;
      const outPath = String(payload.outPath);
      let rejectAnswer: ((error: Error) => void) | null = null;
      const answer = (async () => {
        requests.push({ payload });
        await writeWav(outPath, 24_000, 240);
        return {
          samples: 240,
          sampleRate: 24_000,
          outPath,
          elapsedMs: 900,
        } as unknown as T;
      })();
      const gated = new Promise<T>((resolve, reject) => {
        rejectAnswer = reject;
        answer.then(resolve, reject);
      });
      return {
        answer: gated,
        cancel: () => {
          cancels.push(requestId);
          rejectAnswer?.(new Error("The Qwen synthesis was cancelled"));
        },
      };
    },
    cancel(requestId: string): boolean {
      cancels.push(requestId);
      return true;
    },
    async unload(): Promise<void> {},
    async dispose(): Promise<void> {
      disposals.push(1);
    },
    get isBroken(): boolean {
      return false;
    },
  };
}

function buildProvider(params?: {
  config?: Partial<QwenTtsProviderConfig>;
  requests?: RequestRecord[];
}): { provider: QwenTtsProvider; worker: ReturnType<typeof fakeWorker>; dir: string } {
  const worker = fakeWorker({ request: params?.requests });
  const config: QwenTtsProviderConfig = {
    pythonPath: "/somewhere/python3",
    createWorker: () => worker,
    ...params?.config,
  };
  return { provider: new QwenTtsProvider(config, loggerStub()), worker, dir: "" };
}

describe("QwenTtsProvider", () => {
  test("without a configured interpreter it does not exist at all", () => {
    expect(
      () => new QwenTtsProvider({ pythonPath: "  ", createWorker: fakeWorker }, loggerStub()),
    ).toThrow("No Python interpreter is configured");
  });

  test("the interpreter path is absolute and bounded, or it is refused", () => {
    expect(() => assertQwenPythonPath("/opt/venv/bin/python3")).not.toThrow();
    expect(() => assertQwenPythonPath("venv/bin/python3")).toThrow(
      "The pythonPath of the Qwen voice must be an absolute path of at most 4096 characters",
    );
    expect(() => assertQwenPythonPath("./python3")).toThrow(
      "The pythonPath of the Qwen voice must be an absolute path of at most 4096 characters",
    );
    expect(() => assertQwenPythonPath(`/${"a".repeat(4_096)}`)).toThrow(
      "The pythonPath of the Qwen voice must be an absolute path of at most 4096 characters",
    );
  });

  test("one sentence gives the PCM of the WAV the worker wrote", async () => {
    const requests: RequestRecord[] = [];
    const { provider, worker } = buildProvider({ requests });
    const synthesis = await provider.synthesize("Bonjour le monde.", { language: "fr-FR" });
    expect(synthesis.format).toEqual({ encoding: "pcm_s16le", sampleRate: 24_000, channels: 1 });
    const chunks: Buffer[] = [];
    for await (const piece of synthesis.stream) {
      chunks.push(piece as Buffer);
    }
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.length).toBe(480);
    // The request asked the custom model with the default speaker and the language of the text.
    expect(worker.requests).toHaveLength(1);
    const { payload } = worker.requests[0]!;
    expect(payload).toMatchObject({
      op: "synthesize",
      model: "custom",
      speaker: "Vivian",
      language: "fr-FR",
    });
    expect(String(payload.outPath)).toContain("paseo-slime-qwen");
    await provider.dispose();
  });

  test("the temporary folder is gone once the sentence was read", async () => {
    const { provider, worker } = buildProvider();
    const synthesis = await provider.synthesize("Une phrase.");
    const chunks: Buffer[] = [];
    for await (const piece of synthesis.stream) {
      chunks.push(piece as Buffer);
    }
    expect(chunks).toHaveLength(1);
    const outPath = String(worker.requests[0]!.payload.outPath);
    await expect(readFile(outPath)).rejects.toThrow();
    await provider.dispose();
  });

  test("an empty sentence is refused without the worker", async () => {
    const { provider, worker } = buildProvider();
    await expect(provider.synthesize("   ")).rejects.toThrow("empty");
    expect(worker.requests).toHaveLength(0);
  });

  test("the design model describes its voice by its instruction", async () => {
    const { provider, worker } = buildProvider({
      config: { model: "design", instruct: "A calm voice, low and slow" },
    });
    const synthesis = await provider.synthesize("Bonjour.");
    const { payload } = worker.requests[0]!;
    expect(payload).toMatchObject({
      model: "design",
      instruct: "A calm voice, low and slow",
    });
    expect(payload.speaker).toBeUndefined();
    const chunks: Buffer[] = [];
    for await (const piece of synthesis.stream) {
      chunks.push(piece as Buffer);
    }
    expect(chunks).toHaveLength(1);
    await provider.dispose();
  });

  test("the settings of the speaker and the pace go into the request", async () => {
    const { provider, worker } = buildProvider({
      config: { speaker: "Ryan", speed: 1.5 },
    });
    await provider.synthesize("Bonjour.");
    const { payload } = worker.requests[0]!;
    expect(payload).toMatchObject({ speaker: "Ryan", speed: 1.5 });
    await provider.dispose();
  });

  test("the voices are the nine presets of the custom model", async () => {
    const { provider } = buildProvider();
    const voices = await provider.listVoices();
    expect(voices.map((voice) => voice.id)).toEqual([...QWEN_CUSTOM_SPEAKERS]);
    await provider.dispose();
  });

  test("the design model exposes its one constructed voice", async () => {
    const { provider } = buildProvider({ config: { model: "design" } });
    const voices = await provider.listVoices();
    expect(voices).toHaveLength(1);
    expect(voices[0]!.id).toBe("design");
    await provider.dispose();
  });

  test("dispose lets the worker go and refuses further work", async () => {
    const { provider, worker } = buildProvider();
    await provider.dispose();
    expect(worker.disposals).toHaveLength(1);
    await expect(provider.synthesize("Bonjour.")).rejects.toThrow("closed");
  });

  test("a signal closed before the request drops the request of the worker", async () => {
    const { provider, worker } = buildProvider();
    const controller = new AbortController();
    controller.abort();
    await expect(provider.synthesize("Bonjour.", { signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(worker.cancels).toHaveLength(1);
    await provider.dispose();
  });

  test("a signal closed while the request runs cancels it", async () => {
    const { provider, worker } = buildProvider();
    const controller = new AbortController();
    const pending = provider.synthesize("Bonjour.", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(worker.cancels).toHaveLength(1);
    await provider.dispose();
  });
});
