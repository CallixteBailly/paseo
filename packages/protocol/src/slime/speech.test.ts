import { describe, expect, it } from "vitest";
import {
  SlimeSpeechTtsSettingsPatchSchema,
  SlimeSpeechTtsSettingsSchema,
  SpeechSettingsPatchSchema,
  SpeechSettingsSchema,
  SpeechTtsSettingsSchema,
} from "../speech/rpc-schemas.js";
import {
  SLIME_SPEECH_LIMITS,
  SlimeSpeechAudioEventSchema,
  SlimeSpeechPlaybackMessageSchema,
  SlimeSpeechSpeakRequestSchema,
  SlimeSpeechStateEventSchema,
  SlimeVoiceStateEventSchema,
  SlimeVoiceStateMessageSchema,
  SlimeSpeechVoicesResponseSchema,
} from "./speech.js";

function speakRequest(sentences: string[], language?: string) {
  return {
    type: "slime.speech.speak.request" as const,
    requestId: "req-1",
    payload: language === undefined ? { sentences } : { sentences, language },
  };
}

describe("the request that asks the daemon to read", () => {
  it("accepts sentences and a language", () => {
    const parsed = SlimeSpeechSpeakRequestSchema.parse(
      speakRequest(["First.", "Second one."], "fr-FR"),
    );
    expect(parsed.payload.sentences).toEqual(["First.", "Second one."]);
    expect(parsed.payload.language).toBe("fr-FR");
  });

  it("refuses an empty list, an empty sentence and a blank one", () => {
    expect(SlimeSpeechSpeakRequestSchema.safeParse(speakRequest([])).success).toBe(false);
    expect(SlimeSpeechSpeakRequestSchema.safeParse(speakRequest([""])).success).toBe(false);
    expect(SlimeSpeechSpeakRequestSchema.safeParse(speakRequest(["   "])).success).toBe(false);
  });

  it("refuses a sentence longer than the limit of the wire", () => {
    const parsed = SlimeSpeechSpeakRequestSchema.safeParse(
      speakRequest(["a".repeat(SLIME_SPEECH_LIMITS.sentenceChars + 1)]),
    );
    expect(parsed.success).toBe(false);
  });

  it("refuses a text longer than the limit of the wire, whoever its sentences are cut", () => {
    const sentence = `${"a".repeat(99)}.`;
    const count = Math.floor(SLIME_SPEECH_LIMITS.textChars / sentence.length) + 1;
    const parsed = SlimeSpeechSpeakRequestSchema.safeParse(
      speakRequest(Array.from({ length: count }, () => sentence)),
    );
    expect(parsed.success).toBe(false);
  });

  it("refuses a language that is not a tag", () => {
    expect(SlimeSpeechSpeakRequestSchema.safeParse(speakRequest(["One."], "f")).success).toBe(
      false,
    );
  });
});

describe("the events of a reading", () => {
  const state = {
    type: "slime_speech_state" as const,
    payload: {
      speechId: "speech-1",
      state: "playing" as const,
      sentenceIndex: 1,
      sentenceCount: 3,
      speaker: true,
    },
  };

  it("accepts a state and its error", () => {
    expect(SlimeSpeechStateEventSchema.parse(state).payload.state).toBe("playing");
    expect(
      SlimeSpeechStateEventSchema.parse({
        ...state,
        payload: { ...state.payload, error: "No voice" },
      }).payload.error,
    ).toBe("No voice");
  });

  it("refuses a state the Slime does not know and a count of zero", () => {
    expect(
      SlimeSpeechStateEventSchema.safeParse({
        ...state,
        payload: { ...state.payload, state: "shouting" },
      }).success,
    ).toBe(false);
    expect(
      SlimeSpeechStateEventSchema.safeParse({
        ...state,
        payload: { ...state.payload, sentenceCount: 0 },
      }).success,
    ).toBe(false);
  });

  it("accepts a chunk of audio with its format", () => {
    const parsed = SlimeSpeechAudioEventSchema.parse({
      type: "slime_speech_audio",
      payload: {
        speechId: "speech-1",
        sentenceIndex: 0,
        chunkIndex: 0,
        isLastChunk: false,
        audio: "AAAA",
        format: { encoding: "pcm_s16le", sampleRate: 24_000, channels: 1 },
      },
    });
    expect(parsed.payload.format.sampleRate).toBe(24_000);
  });

  it("refuses another encoding, an empty chunk and a chunk over the limit", () => {
    const chunk = {
      type: "slime_speech_audio" as const,
      payload: {
        speechId: "speech-1",
        sentenceIndex: 0,
        chunkIndex: 0,
        isLastChunk: true,
        audio: "AAAA",
        format: { encoding: "pcm_s16le", sampleRate: 24_000, channels: 1 },
      },
    };
    expect(
      SlimeSpeechAudioEventSchema.safeParse({
        ...chunk,
        payload: { ...chunk.payload, format: { ...chunk.payload.format, encoding: "mp3" } },
      }).success,
    ).toBe(false);
    expect(
      SlimeSpeechAudioEventSchema.safeParse({ ...chunk, payload: { ...chunk.payload, audio: "" } })
        .success,
    ).toBe(false);
    const tooLong = "A".repeat(SLIME_SPEECH_LIMITS.audioChunkBytes * 2);
    expect(
      SlimeSpeechAudioEventSchema.safeParse({
        ...chunk,
        payload: { ...chunk.payload, audio: tooLong },
      }).success,
    ).toBe(false);
  });

  it("refuses a playback report whose state is unknown", () => {
    const report = {
      type: "slime_speech_playback",
      payload: { speechId: "speech-1", sentenceIndex: 0, state: "started" },
    };
    expect(SlimeSpeechPlaybackMessageSchema.safeParse(report).success).toBe(true);
    expect(
      SlimeSpeechPlaybackMessageSchema.safeParse({
        ...report,
        payload: { ...report.payload, state: "paused" },
      }).success,
    ).toBe(false);
  });
});

describe("the state of a voice", () => {
  it("accepts listening, thinking and standby, and silence", () => {
    for (const voice of ["listening", "thinking", "standby", null]) {
      expect(
        SlimeVoiceStateMessageSchema.safeParse({
          type: "slime_voice_state",
          payload: { voice },
        }).success,
      ).toBe(true);
    }
  });

  it("refuses speaking and idle: a reading tells the one, silence tells the other", () => {
    for (const voice of ["speaking", "idle"]) {
      expect(
        SlimeVoiceStateMessageSchema.safeParse({
          type: "slime_voice_state",
          payload: { voice },
        }).success,
      ).toBe(false);
    }
  });

  it("repeats the voice with the client it comes from", () => {
    const parsed = SlimeVoiceStateEventSchema.parse({
      type: "slime_voice_state_changed",
      payload: { clientId: "client-7", voice: "listening" },
    });
    expect(parsed.payload.clientId).toBe("client-7");
  });
});

describe("the voices of a provider", () => {
  it("accepts a list and the provider that answers", () => {
    const parsed = SlimeSpeechVoicesResponseSchema.parse({
      type: "slime.speech.voices.response",
      payload: {
        requestId: "req-1",
        provider: "macos",
        voices: [{ id: "Thomas", label: "Thomas", languages: ["fr-FR"] }],
        error: null,
      },
    });
    expect(parsed.payload.voices[0]?.id).toBe("Thomas");
  });

  it("refuses an empty id", () => {
    expect(
      SlimeSpeechVoicesResponseSchema.safeParse({
        type: "slime.speech.voices.response",
        payload: {
          requestId: "req-1",
          provider: "none",
          voices: [{ id: "", label: "x" }],
          error: null,
        },
      }).success,
    ).toBe(false);
  });
});

describe("the settings of the voice of the Slime", () => {
  it("hold a site of their own under the features of the daemon", () => {
    const parsed = SpeechSettingsSchema.parse({
      dictation: { enabled: true, stt: { provider: "local" } },
      voiceMode: { enabled: false, stt: { provider: "local" }, tts: { provider: "local" } },
      slime: { tts: { provider: "macos", voice: "Thomas" } },
    });
    expect(parsed.slime?.tts).toEqual({ provider: "macos", voice: "Thomas" });
  });

  it("read the voice of macOS and Qwen3-TTS with their fields", () => {
    expect(
      SpeechTtsSettingsSchema.safeParse({ provider: "macos", voice: "Thomas", speed: 180 }).success,
    ).toBe(true);
    expect(
      SpeechTtsSettingsSchema.safeParse({
        provider: "qwen",
        model: "custom",
        speaker: "ono_anna",
        instruct: "Calm.",
        speed: 1.1,
        pythonPath: "/opt/venv/bin/python",
      }).success,
    ).toBe(true);
  });

  it("accept the two providers of the site of the Slime alone", () => {
    expect(
      SlimeSpeechTtsSettingsSchema.safeParse({ provider: "macos", voice: "Thomas" }).success,
    ).toBe(true);
    expect(
      SlimeSpeechTtsSettingsSchema.safeParse({ provider: "qwen", speaker: "Serena" }).success,
    ).toBe(true);
    // The site of the Slime never goes through the providers of the voice mode.
    expect(
      SlimeSpeechTtsSettingsSchema.safeParse({ provider: "openai", voice: "alloy" }).success,
    ).toBe(false);
    expect(SlimeSpeechTtsSettingsSchema.safeParse({ provider: "local" }).success).toBe(false);
    // A site of voice mode keeps its wider union, with the two voices of the system in it.
    expect(SpeechTtsSettingsSchema.safeParse({ provider: "macos" }).success).toBe(true);
    expect(SpeechTtsSettingsSchema.safeParse({ provider: "qwen" }).success).toBe(true);
    expect(SpeechTtsSettingsSchema.safeParse({ provider: "openai" }).success).toBe(true);
    expect(SpeechTtsSettingsSchema.safeParse({ provider: "local" }).success).toBe(true);
  });

  it("refuse a whole site of the Slime that names another provider", () => {
    expect(
      SpeechSettingsSchema.safeParse({
        dictation: { enabled: true, stt: { provider: "local" } },
        voiceMode: { enabled: false, stt: { provider: "local" }, tts: { provider: "local" } },
        slime: { tts: { provider: "openai", voice: "alloy" } },
      }).success,
    ).toBe(false);
    expect(
      SpeechSettingsSchema.safeParse({
        dictation: { enabled: true, stt: { provider: "local" } },
        voiceMode: { enabled: false, stt: { provider: "local" }, tts: { provider: "local" } },
        slime: { tts: { provider: "local" } },
      }).success,
    ).toBe(false);
  });

  it("patch the site with null to clear a field", () => {
    const parsed = SpeechSettingsPatchSchema.parse({
      slime: { tts: { provider: "qwen", speaker: "ono_anna", instruct: null } },
    });
    expect(parsed.slime?.tts).toEqual({ provider: "qwen", speaker: "ono_anna", instruct: null });
  });

  it("accept a patch whose site is null, and refuse one that names another provider", () => {
    const dropped = SpeechSettingsPatchSchema.parse({ slime: { tts: null } });
    expect(dropped.slime?.tts).toBeNull();
    expect(
      SpeechSettingsPatchSchema.safeParse({
        slime: { tts: { provider: "openai", voice: "alloy" } },
      }).success,
    ).toBe(false);
    expect(
      SpeechSettingsPatchSchema.safeParse({ slime: { tts: { provider: "local" } } }).success,
    ).toBe(false);
    // A patch without a provider edits the site it has.
    expect(SlimeSpeechTtsSettingsPatchSchema.safeParse({ speed: 1.2 }).success).toBe(true);
    expect(SlimeSpeechTtsSettingsPatchSchema.safeParse({ voice: "Thomas" }).success).toBe(true);
    expect(SlimeSpeechTtsSettingsPatchSchema.safeParse({ pythonPath: null }).success).toBe(true);
  });

  it("stay optional for an older daemon", () => {
    expect(
      SpeechSettingsSchema.safeParse({
        dictation: { enabled: true, stt: { provider: "local" } },
        voiceMode: { enabled: false, stt: { provider: "local" }, tts: { provider: "local" } },
      }).success,
    ).toBe(true);
  });
});
