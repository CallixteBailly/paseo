import { describe, expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";

import { SlimeSpeechProviderUnavailableError } from "../../../slime/slime-provider.js";
import { parseSayVoices, pickSayVoiceId } from "./say-voices.js";
import {
  MacOsSayProvider,
  createProcessSayRunner,
  saySynthesisTimeoutMs,
  type SayCommandHandle,
  type SayCommandRunner,
  type SayCommandTimers,
} from "./runtime.js";

const SAY_LISTING = [
  "Albert              en_US    # Hello! My name is Albert.",
  "Thomas              fr_FR    # Thomas (French (France))",
  "Amelie              fr_CA    # Amelie (French (Canada))",
  "Zosia               pl_PL    # Hello! My name is Zosia.",
  "",
].join("\n");

/** A canonical WAV of mono signed 16 bits at the given rate, its data filled with zeros. */
function wavBytes(sampleRate: number, samples: number): Buffer {
  const data = Buffer.alloc(samples * 2, 0);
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
  return Buffer.concat([header, data]);
}

interface RecordedHandle extends SayCommandHandle {
  ended: boolean;
  killed: string | null;
  /** Finishes the command on demand: the WAV is written, then the stdout answers. */
  finish(reason?: Error): void;
}

function runnerThatAnswers(
  listing: string,
  wav: Buffer,
): SayCommandRunner & { commands: string[][]; handles: RecordedHandle[] } {
  const commands: string[][] = [];
  const handles: RecordedHandle[] = [];
  return {
    commands,
    handles,
    run(args) {
      commands.push(args);
      let settleCommand: ((value: string) => void) | null = null;
      let failCommand: ((error: Error) => void) | null = null;
      const done = new Promise<string>((resolve, reject) => {
        settleCommand = resolve;
        failCommand = reject;
      });
      const handle: RecordedHandle = {
        ended: false,
        killed: null,
        stdin: {
          end: () => {
            handle.ended = true;
          },
        },
        kill: (signal) => {
          handle.killed = String(signal ?? "SIGTERM");
          failCommand?.(new Error(`The say command was stopped (${handle.killed})`));
        },
        done,
        finish: (reason) => {
          const outputIndex = args.indexOf("-o");
          if (outputIndex < 0) {
            if (reason) failCommand?.(reason);
            else settleCommand?.(listing);
            return;
          }
          void (async () => {
            await writeFileAt(args[outputIndex + 1]!, wav);
            if (reason) failCommand?.(reason);
            else settleCommand?.(listing);
          })();
        },
      };
      handles.push(handle);
      // The command answers on its own, as the real one does; a test that holds it calls
      // finish() on the handle it wants to keep waiting.
      queueMicrotask(() => handle.finish());
      return handle;
    },
  };
}

class FakeTimers implements SayCommandTimers {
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

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function writeFileAt(filePath: string, content: Buffer): Promise<void> {
  const { writeFile, mkdir } = await import("node:fs/promises");
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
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

describe("parseSayVoices", () => {
  test("reads the name, the locale and the label of every voice", () => {
    const voices = parseSayVoices(SAY_LISTING);
    expect(voices).toHaveLength(4);
    expect(voices[0]).toEqual({ id: "Albert", label: "Albert", languages: ["en_US"] });
    expect(voices[1]).toEqual({ id: "Thomas", label: "French (France)", languages: ["fr_FR"] });
    expect(voices[3]).toEqual({ id: "Zosia", label: "Zosia", languages: ["pl_PL"] });
  });

  test("keeps nothing of an empty or shapeless line", () => {
    expect(parseSayVoices("")).toEqual([]);
    expect(parseSayVoices("not a voice line")).toEqual([]);
  });
});

describe("pickSayVoiceId", () => {
  const voices = parseSayVoices(SAY_LISTING);

  test("an exact locale wins", () => {
    expect(pickSayVoiceId(voices, "fr-FR")).toBe("Thomas");
    expect(pickSayVoiceId(voices, "fr_CA")).toBe("Amelie");
  });

  test("the language alone picks the first voice that speaks it", () => {
    expect(pickSayVoiceId(voices, "fr")).toBe("Thomas");
  });

  test("an unknown language and no language fall back to the first voice", () => {
    expect(pickSayVoiceId(voices, "xx-XX")).toBe("Albert");
    expect(pickSayVoiceId(voices, undefined)).toBe("Albert");
  });
});

describe("MacOsSayProvider", () => {
  test("lists the voices of the say command", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ runner }, loggerStub());
    const voices = await provider.listVoices();
    expect(voices.map((voice) => voice.id)).toEqual(["Albert", "Thomas", "Amelie", "Zosia"]);
    expect(runner.commands.at(-1)).toEqual(["-v", "?"]);
  });

  test("a system without say answers that it is not there", async () => {
    const provider = new MacOsSayProvider(
      {
        runner: {
          run(): never {
            throw new SlimeSpeechProviderUnavailableError("The say command is not on this system");
          },
        },
      },
      loggerStub(),
    );
    expect(await provider.isAvailable()).toBe(false);
    await expect(provider.synthesize("Bonjour.")).rejects.toThrow("not on this system");
    await expect(provider.listVoices()).rejects.toThrow("not on this system");
  });

  test("one sentence gives the PCM of the WAV the command wrote", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 32));
    const provider = new MacOsSayProvider({ voice: "Thomas", speed: 1.2, runner }, loggerStub());
    const synthesis = await provider.synthesize("Bonjour le monde.", { language: "fr-FR" });
    expect(synthesis.format).toEqual({ encoding: "pcm_s16le", sampleRate: 22_050, channels: 1 });
    const chunks: Buffer[] = [];
    for await (const piece of synthesis.stream) {
      chunks.push(piece as Buffer);
    }
    expect(chunks.reduce((total, piece) => total + piece.length, 0)).toBe(64);
    // The configured voice and the pace went to the command, with its fixed output shape.
    const args = runner.commands[0]!;
    expect(args.slice(0, 3)).toEqual(["-o", expect.any(String), "--file-format=WAVE"]);
    expect(args.join(" ")).toContain("--data-format=LEI16@22050");
    expect(args.join(" ")).toContain("-v Thomas");
    expect(args.join(" ")).toContain("-r 210");
    expect(args.at(-1)).toBe("Bonjour le monde.");
  });

  test("the temporary folder of the sentence is gone once the provider answered", async () => {
    const dirs: string[] = [];
    const runner: SayCommandRunner = {
      run(args) {
        const outputIndex = args.indexOf("-o");
        const output = args[outputIndex + 1]!;
        dirs.push(path.dirname(output));
        const done = writeFileAt(output, wavBytes(22_050, 4)).then(() => SAY_LISTING);
        return { stdin: { end: () => undefined }, kill: () => undefined, done };
      },
    };
    const provider = new MacOsSayProvider({ runner }, loggerStub());
    const synthesis = await provider.synthesize("Une phrase.");
    const chunks: Buffer[] = [];
    for await (const piece of synthesis.stream) {
      chunks.push(piece as Buffer);
    }
    expect(chunks).toHaveLength(1);
    await expect(access(dirs[0]!)).rejects.toThrow();
  });

  test("an empty sentence is refused without running the command", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ runner }, loggerStub());
    await expect(provider.synthesize("   ")).rejects.toThrow("empty");
    expect(runner.commands).toHaveLength(0);
  });

  test("dispose closes the provider", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ runner }, loggerStub());
    await provider.dispose();
    await expect(provider.synthesize("Bonjour.")).rejects.toThrow("closed");
  });

  test("the text goes after a double dash that closes the options", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ voice: "Thomas", runner }, loggerStub());
    await provider.synthesize("Bonjour.");
    const args = runner.commands.at(-1)!;
    const textIndex = args.indexOf("Bonjour.");
    expect(textIndex).toBeGreaterThan(0);
    expect(args[textIndex - 1]).toBe("--");
  });

  test("a sentence that starts with a dash stays text", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ voice: "Thomas", runner }, loggerStub());
    const dashed = "-f/etc/hosts is not a file the command reads, it is a bullet of a list";
    await provider.synthesize(dashed);
    const args = runner.commands.at(-1)!;
    expect(args.at(-2)).toBe("--");
    expect(args.at(-1)).toBe(dashed);
    expect(args.slice(0, -2)).not.toContain(dashed);
  });

  test("the input of the command is ended right after the spawn", async () => {
    const runner = runnerThatAnswers(SAY_LISTING, wavBytes(22_050, 10));
    const provider = new MacOsSayProvider({ voice: "Thomas", runner }, loggerStub());
    await provider.synthesize("Bonjour.");
    expect(runner.handles.at(-1)!.ended).toBe(true);
  });

  test("a command that goes on too long is killed and the sentence fails once", async () => {
    const timers = new FakeTimers();
    let lastHandle: RecordedHandle | null = null;
    const held: SayCommandRunner = {
      run() {
        let failCommand: ((error: Error) => void) | null = null;
        const done = new Promise<string>((_, reject) => {
          failCommand = reject;
        });
        const handle: RecordedHandle = {
          ended: false,
          killed: null,
          stdin: { end: () => undefined },
          kill: (signal) => {
            handle.killed = String(signal ?? "SIGTERM");
            failCommand?.(new Error(`The say command was stopped (${handle.killed})`));
          },
          done,
          finish: () => undefined,
        };
        lastHandle = handle;
        return handle;
      },
    };
    const provider = new MacOsSayProvider({ voice: "Thomas", runner: held, timers }, loggerStub());
    const expectation = expect(
      provider.synthesize("Une phrase qui ne finit jamais."),
    ).rejects.toThrow("did not finish the sentence in time");
    await settle();
    await timers.advance(saySynthesisTimeoutMs("Une phrase qui ne finit jamais.") + 1);
    await expectation;
    expect(lastHandle!.killed).toBe("SIGKILL");
    await provider.dispose();
  });

  test("dispose kills a synthesis under way", async () => {
    const timers = new FakeTimers();
    let lastHandle: RecordedHandle | null = null;
    const held: SayCommandRunner = {
      run() {
        let failCommand: ((error: Error) => void) | null = null;
        const done = new Promise<string>((_, reject) => {
          failCommand = reject;
        });
        const handle: RecordedHandle = {
          ended: false,
          killed: null,
          stdin: { end: () => undefined },
          kill: (signal) => {
            handle.killed = String(signal ?? "SIGTERM");
            failCommand?.(new Error(`The say command was stopped (${handle.killed})`));
          },
          done,
          finish: () => undefined,
        };
        lastHandle = handle;
        return handle;
      },
    };
    const provider = new MacOsSayProvider({ voice: "Thomas", runner: held, timers }, loggerStub());
    const expectation = expect(provider.synthesize("Bonjour.")).rejects.toThrow("was stopped");
    await settle();
    await provider.dispose();
    expect(lastHandle!.killed).toBe("SIGKILL");
    await expectation;
  });
});

describe("saySynthesisTimeoutMs", () => {
  test("the bound grows with the sentence and never passes its ceiling", () => {
    expect(saySynthesisTimeoutMs("Bonjour.")).toBe(30_000);
    expect(saySynthesisTimeoutMs("a".repeat(1_001))).toBe(60_000);
    expect(saySynthesisTimeoutMs("a".repeat(2_000))).toBe(60_000);
    expect(saySynthesisTimeoutMs("a".repeat(40_000))).toBe(300_000);
  });
});

describe("createProcessSayRunner", () => {
  test("a missing command answers that it could not start", async () => {
    const runner = createProcessSayRunner("/paseo-has-no-say-here");
    await expect(runner.run(["-v", "?"]).done).rejects.toThrow();
  });
});
