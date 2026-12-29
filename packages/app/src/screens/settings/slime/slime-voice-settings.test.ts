import { describe, expect, it } from "vitest";
import {
  SLIME_VOICE_PROVIDERS,
  SLIME_VOICE_SAMPLE_SENTENCE,
  buildSlimeVoiceAutoPatch,
  buildSlimeVoiceMacOsPatch,
  buildSlimeVoiceOptions,
  buildSlimeVoiceQwenPatch,
  parseSpeed,
  pythonPathIsAbsolute,
  slimeVoiceSiteOf,
} from "./slime-voice-settings";

describe("the settings of the voice of the Slime", () => {
  it("the form offers the three choices only", () => {
    expect(SLIME_VOICE_PROVIDERS).toEqual(["auto", "macos", "qwen"]);
  });

  it("a site is read from the config, or none: the automatic voice", () => {
    expect(slimeVoiceSiteOf(null)).toBeNull();
    expect(slimeVoiceSiteOf(undefined)).toBeNull();
    expect(slimeVoiceSiteOf({})).toEqual({ provider: "auto" });
    expect(slimeVoiceSiteOf({ provider: "macos", voice: "Amelie", speed: 1.2 })).toEqual({
      provider: "macos",
      voice: "Amelie",
      speed: 1.2,
    });
    expect(
      slimeVoiceSiteOf({
        provider: "qwen",
        model: "Qwen3-TTS-Flash",
        speaker: "Chelsie",
        instruct: "A warm voice",
        speed: 1,
        pythonPath: "/usr/bin/python3",
      }),
    ).toEqual({
      provider: "qwen",
      model: "Qwen3-TTS-Flash",
      speaker: "Chelsie",
      instruct: "A warm voice",
      speed: 1,
      pythonPath: "/usr/bin/python3",
    });
    // A provider the form does not know stays readable, and says its name.
    expect(slimeVoiceSiteOf({ provider: "espeak" })).toEqual({
      provider: "unknown",
      id: "espeak",
    });
  });

  it("the automatic voice sends no site at all", () => {
    expect(buildSlimeVoiceAutoPatch()).toEqual({ tts: null });
  });

  it("the voice of macOS is patched with its voice and its pace", () => {
    const patched = buildSlimeVoiceMacOsPatch({ voice: "Amelie", speed: "1.5" });
    expect(patched.error).toBeNull();
    expect(patched.patch).toEqual({ tts: { provider: "macos", voice: "Amelie", speed: 1.5 } });
    // An empty pace is no pace at all, not an error.
    const cleared = buildSlimeVoiceMacOsPatch({ voice: null, speed: "  " });
    expect(cleared.error).toBeNull();
    expect(cleared.patch).toEqual({ tts: { provider: "macos", voice: null, speed: null } });
  });

  it("Qwen3-TTS is patched with its model, its speaker, its description, its pace and its interpreter", () => {
    const patched = buildSlimeVoiceQwenPatch({
      model: "Qwen3-TTS-Flash",
      speaker: "Chelsie",
      instruct: "A warm voice",
      speed: "1",
      pythonPath: "/opt/homebrew/bin/python3",
    });
    expect(patched.error).toBeNull();
    expect(patched.patch).toEqual({
      tts: {
        provider: "qwen",
        model: "Qwen3-TTS-Flash",
        speaker: "Chelsie",
        instruct: "A warm voice",
        speed: 1,
        pythonPath: "/opt/homebrew/bin/python3",
      },
    });
    // Empty fields go out as null: the daemon forgets them.
    const cleared = buildSlimeVoiceQwenPatch({
      model: null,
      speaker: null,
      instruct: null,
      speed: "",
      pythonPath: null,
    });
    expect(cleared.error).toBeNull();
    expect(cleared.patch).toEqual({
      tts: {
        provider: "qwen",
        model: null,
        speaker: null,
        instruct: null,
        speed: null,
        pythonPath: null,
      },
    });
  });

  it("a pace that is not a number between a tenth and ten is refused", () => {
    expect(parseSpeed("1")).toEqual({ value: 1, error: null });
    expect(parseSpeed("")).toEqual({ value: null, error: null });
    expect(parseSpeed("0.05").error).toBe("speed");
    expect(parseSpeed("11").error).toBe("speed");
    expect(parseSpeed("fast").error).toBe("speed");
    const refused = buildSlimeVoiceMacOsPatch({ voice: "Amelie", speed: "fast" });
    expect(refused.error).toBe("speed");
  });

  it("the path of the interpreter must be absolute", () => {
    expect(pythonPathIsAbsolute("")).toBe(true);
    expect(pythonPathIsAbsolute("/usr/bin/python3")).toBe(true);
    expect(pythonPathIsAbsolute("python3")).toBe(false);
    expect(pythonPathIsAbsolute("./venv/bin/python")).toBe(false);
  });

  it("the voices of the daemon are listed, and the one saved stays selectable", () => {
    const options = buildSlimeVoiceOptions(
      [
        { id: "Amelie", label: "Amelie", languages: ["fr-FR"] },
        { id: "Samantha", label: "Samantha" },
      ],
      "Amelie",
    );
    expect(options).toEqual([
      { value: "Amelie", label: "Amelie (fr-FR)" },
      { value: "Samantha", label: "Samantha" },
    ]);
    // A voice the list no longer names keeps its place, so the setting survives an update.
    const kept = buildSlimeVoiceOptions([], "Eddy (English (U.S.))");
    expect(kept).toEqual([{ value: "Eddy (English (U.S.))", label: "Eddy (English (U.S.))" }]);
  });

  it("the button reads one sentence, in the language of the app", () => {
    expect(SLIME_VOICE_SAMPLE_SENTENCE.length).toBeGreaterThan(0);
    expect(SLIME_VOICE_SAMPLE_SENTENCE).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});
