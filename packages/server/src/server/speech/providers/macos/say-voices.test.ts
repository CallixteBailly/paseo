import { describe, expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";

import { SlimeSpeechProviderUnavailableError } from "../../../slime/slime-provider.js";
import { parseSayVoices, pickSayVoiceId } from "./say-voices.js";
import { MacOsSayProvider, createProcessSayRunner, type SayCommandRunner } from "./runtime.js";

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

function runnerThatAnswers(
  listing: string,
  wav: Buffer,
): SayCommandRunner & { commands: string[][] } {
  const commands: string[][] = [];
  return {
    commands,
    async run(args) {
      commands.push(args);
      const outputIndex = args.indexOf("-o");
      if (outputIndex >= 0) {
        await writeFileAt(args[outputIndex + 1]!, wav);
      }
      return listing;
    },
  };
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
          async run() {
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
      async run(args) {
        const outputIndex = args.indexOf("-o");
        dirs.push(path.dirname(args[outputIndex + 1]!));
        await writeFileAt(args[outputIndex + 1]!, wavBytes(22_050, 4));
        return SAY_LISTING;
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
});

describe("createProcessSayRunner", () => {
  test("a missing command answers that it could not start", async () => {
    const runner = createProcessSayRunner("/paseo-has-no-say-here");
    await expect(runner.run(["-v", "?"])).rejects.toThrow();
  });
});
