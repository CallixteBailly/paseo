import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";

// The voice of the Slime, kept free of React: the three choices the form offers, the site it
// reads from the daemon's config, and the patches it sends back. Whatever else the schema of the
// protocol admits in `features.slime.tts`, the form offers these three only.

export type SlimeVoiceProvider = "auto" | "macos" | "qwen";

export const SLIME_VOICE_PROVIDERS: readonly SlimeVoiceProvider[] = ["auto", "macos", "qwen"];

/** One site of the Slime's voice, as the daemon's config holds it, narrowed to what is read. */
export type SlimeVoiceSite =
  | { provider: "macos"; voice?: string; speed?: number }
  | {
      provider: "qwen";
      model?: string;
      speaker?: string;
      instruct?: string;
      speed?: number;
      pythonPath?: string;
    }
  | { provider: "auto" }
  | { provider: "unknown"; id: string };

/** Reads the site of the Slime's voice out of the daemon's config, or nothing when there is none. */
export function slimeVoiceSiteOf(tts: unknown): SlimeVoiceSite | null {
  if (tts === null || tts === undefined) return null;
  if (typeof tts !== "object") return null;
  const provider = (tts as { provider?: unknown }).provider;
  if (provider === "macos") {
    return {
      provider: "macos",
      ...textOf(tts, "voice"),
      ...numberOr(tts, "speed"),
    };
  }
  if (provider === "qwen") {
    return {
      provider: "qwen",
      ...textOf(tts, "model"),
      ...textOf(tts, "speaker"),
      ...textOf(tts, "instruct"),
      ...numberOr(tts, "speed"),
      ...textOf(tts, "pythonPath"),
    };
  }
  if (typeof provider === "string" && provider.length > 0) {
    return { provider: "unknown", id: provider };
  }
  return { provider: "auto" };
}

function textOf(site: object, field: string): Record<string, string | undefined> {
  const value = (site as Record<string, unknown>)[field];
  return typeof value === "string" && value.length > 0 ? { [field]: value } : {};
}

function numberOr(site: object, field: string): Record<string, number | undefined> {
  const value = (site as Record<string, unknown>)[field];
  return typeof value === "number" && Number.isFinite(value) ? { [field]: value } : {};
}

export interface SlimeVoiceMacOsFields {
  voice: string | null;
  speed: string;
}

export interface SlimeVoiceQwenFields {
  model: string | null;
  speaker: string | null;
  instruct: string | null;
  speed: string;
  pythonPath: string | null;
}

export type SlimeVoicePatch =
  | { kind: "auto"; patch: NonNullable<SpeechSettingsPatch["slime"]> }
  | { kind: "macos"; patch: NonNullable<SpeechSettingsPatch["slime"]> }
  | { kind: "qwen"; patch: NonNullable<SpeechSettingsPatch["slime"]> };

/** The patch that puts the automatic voice back: no site at all. */
export function buildSlimeVoiceAutoPatch(): NonNullable<SpeechSettingsPatch["slime"]> {
  return { tts: null };
}

/** The patch for the voice of macOS: the system voice and its pace. */
export function buildSlimeVoiceMacOsPatch(fields: SlimeVoiceMacOsFields): {
  patch: NonNullable<SpeechSettingsPatch["slime"]>;
  error: SlimeVoiceFieldError | null;
} {
  const speed = parseSpeed(fields.speed);
  if (speed.error !== null) return { patch: { tts: null }, error: speed.error };
  return {
    patch: {
      tts: {
        provider: "macos",
        voice: fields.voice,
        speed: fields.speed.trim() === "" ? null : speed.value,
      },
    },
    error: null,
  };
}

/** The patch for Qwen3-TTS: its model, its speaker or its description, its pace and its interpreter. */
export function buildSlimeVoiceQwenPatch(fields: SlimeVoiceQwenFields): {
  patch: NonNullable<SpeechSettingsPatch["slime"]>;
  error: SlimeVoiceFieldError | null;
} {
  const speed = parseSpeed(fields.speed);
  if (speed.error !== null) return { patch: { tts: null }, error: speed.error };
  return {
    patch: {
      tts: {
        provider: "qwen",
        model: fields.model,
        speaker: fields.speaker,
        instruct: fields.instruct,
        speed: fields.speed.trim() === "" ? null : speed.value,
        pythonPath: fields.pythonPath,
      },
    },
    error: null,
  };
}

export type SlimeVoiceFieldError = "speed" | "pythonPath";

/** The pace a field holds, or the field that is wrong: a number between a tenth and ten. */
export function parseSpeed(raw: string): {
  value: number | null;
  error: SlimeVoiceFieldError | null;
} {
  const trimmed = raw.trim();
  if (trimmed === "") return { value: null, error: null };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0.1 || value > 10) {
    return { value: null, error: "speed" };
  }
  return { value, error: null };
}

/** The path of an interpreter the form accepts: it must be absolute, the daemon runs it. */
export function pythonPathIsAbsolute(path: string): boolean {
  return path.trim() === "" || path.trim().startsWith("/");
}

/** A voice of the provider the daemon named, kept selectable even when the list changed. */
export function buildSlimeVoiceOptions(
  voices: readonly SlimeSpeechVoice[],
  selected: string | null,
): Array<{ value: string; label: string }> {
  const options = voices.map((voice) => ({
    value: voice.id,
    label:
      voice.languages !== undefined && voice.languages.length > 0
        ? `${voice.label} (${voice.languages.join(", ")})`
        : voice.label,
  }));
  if (
    selected !== null &&
    selected !== "" &&
    !options.some((option) => option.value === selected)
  ) {
    options.push({ value: selected, label: selected });
  }
  return options;
}

/**
 * The sentence the button reads to let the owner hear the voice. Kept in English on purpose: it
 * is a sentence to hear a voice with, not a text of the interface, and it is not translated.
 */
export const SLIME_VOICE_SAMPLE_SENTENCE = "Hello, I am your Slime. Everything is running well.";
