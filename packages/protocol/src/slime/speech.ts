import { z } from "zod";
import { SlimeVoiceStateSchema } from "./types.js";

/**
 * The voice of the Slime. The daemon synthesizes what it is asked to read and sends the audio to
 * one client, the speaker; the other clients that show the Slime receive its state alone, so that
 * every copy of the Slime shows the same thing and only one is heard.
 */

export const SLIME_SPEECH_LIMITS = Object.freeze({
  sentences: 200,
  sentenceChars: 2_000,
  textChars: 20_000,
  /** The PCM of one audio event, in bytes, before it is encoded in base 64. */
  audioChunkBytes: 32 * 1024,
});

const RequestIdSchema = z.string().min(1).max(200);
const SpeechIdSchema = z.string().min(1).max(200);
const ErrorSchema = z.string().max(2_000).nullable();
const SentenceIndexSchema = z.number().int().nonnegative();
const SentenceSchema = z.string().trim().min(1).max(SLIME_SPEECH_LIMITS.sentenceChars);

/** The audio the daemon sends: signed PCM of 16 bits, little endian. */
export const SlimeSpeechAudioFormatSchema = z.object({
  encoding: z.literal("pcm_s16le"),
  sampleRate: z.number().int().min(8_000).max(96_000),
  channels: z.number().int().min(1).max(2),
});
export type SlimeSpeechAudioFormat = z.infer<typeof SlimeSpeechAudioFormatSchema>;

export const SlimeSpeechSpeakRequestSchema = z.object({
  type: z.literal("slime.speech.speak.request"),
  requestId: RequestIdSchema,
  payload: z
    .object({
      // The text to read, cut in sentences and cleaned for the ear (`toSpeechText`): each one is
      // synthesized on its own, the next while one plays.
      sentences: z.array(SentenceSchema).min(1).max(SLIME_SPEECH_LIMITS.sentences),
      // The language of the text, as a tag of BCP 47 ("fr-FR"): the voice is chosen by it where
      // the provider has several.
      language: z.string().trim().min(2).max(35).optional(),
    })
    .refine(
      (payload) =>
        payload.sentences.reduce((total, sentence) => total + sentence.length, 0) <=
        SLIME_SPEECH_LIMITS.textChars,
      { message: `The text to read is longer than ${SLIME_SPEECH_LIMITS.textChars} characters` },
    ),
});
export type SlimeSpeechSpeakRequest = z.infer<typeof SlimeSpeechSpeakRequestSchema>;

export const SlimeSpeechSpeakResponseSchema = z.object({
  type: z.literal("slime.speech.speak.response"),
  payload: z.object({
    requestId: RequestIdSchema,
    // Null when nothing will be read: no voice is configured, or the daemon already reads too
    // much at once.
    speechId: SpeechIdSchema.nullable(),
    error: ErrorSchema,
  }),
});

export const SlimeSpeechStopRequestSchema = z.object({
  type: z.literal("slime.speech.stop.request"),
  requestId: RequestIdSchema,
  payload: z.object({
    // Null stops every reading of the daemon.
    speechId: SpeechIdSchema.nullable(),
  }),
});

export const SlimeSpeechStopResponseSchema = z.object({
  type: z.literal("slime.speech.stop.response"),
  payload: z.object({
    requestId: RequestIdSchema,
    // The readings that were stopped by this request, an empty list when there was none.
    stopped: z.array(SpeechIdSchema),
    error: ErrorSchema,
  }),
});

/**
 * A client that will play the audio says so; the first one to ask is the speaker until it says
 * otherwise or goes away, then the next one. One speaker at a time.
 */
export const SlimeSpeechListenRequestSchema = z.object({
  type: z.literal("slime.speech.listen.request"),
  requestId: RequestIdSchema,
  payload: z.object({ listening: z.boolean() }),
});

export const SlimeSpeechListenResponseSchema = z.object({
  type: z.literal("slime.speech.listen.response"),
  payload: z.object({
    requestId: RequestIdSchema,
    speaker: z.boolean(),
    error: ErrorSchema,
  }),
});

/** The voices of the provider the Slime reads with. */
export const SlimeSpeechVoicesRequestSchema = z.object({
  type: z.literal("slime.speech.voices.request"),
  requestId: RequestIdSchema,
});

export const SlimeSpeechVoiceSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  languages: z.array(z.string().min(2).max(35)).optional(),
});
export type SlimeSpeechVoice = z.infer<typeof SlimeSpeechVoiceSchema>;

export const SlimeSpeechVoicesResponseSchema = z.object({
  type: z.literal("slime.speech.voices.response"),
  payload: z.object({
    requestId: RequestIdSchema,
    // The provider that answers, or "none" when the Slime has no voice on this daemon.
    provider: z.string().min(1).max(64),
    voices: z.array(SlimeSpeechVoiceSchema),
    error: ErrorSchema,
  }),
});

/** The speaker tells what it plays: the daemon asks the next sentence while one plays. */
export const SlimeSpeechPlaybackMessageSchema = z.object({
  type: z.literal("slime_speech_playback"),
  payload: z.object({
    speechId: SpeechIdSchema,
    sentenceIndex: SentenceIndexSchema,
    state: z.enum(["started", "ended", "skipped"]),
  }),
});

/** A client that hears a microphone tells the state of its voice; the daemon repeats it to the others. */
export const SlimeVoiceStateMessageSchema = z.object({
  type: z.literal("slime_voice_state"),
  payload: z.object({
    // `speaking` is never sent: the state of a reading tells it.
    voice: SlimeVoiceStateSchema.exclude(["speaking", "idle"]).nullable(),
  }),
});

export const SlimeSpeechStateSchema = z.enum([
  "queued",
  "synthesizing",
  "playing",
  "ended",
  "stopped",
  "failed",
]);
export type SlimeSpeechState = z.infer<typeof SlimeSpeechStateSchema>;

/** Sent to every client that shows the Slime: what is read and where it is. */
export const SlimeSpeechStateEventSchema = z.object({
  type: z.literal("slime_speech_state"),
  payload: z.object({
    speechId: SpeechIdSchema,
    state: SlimeSpeechStateSchema,
    sentenceIndex: SentenceIndexSchema,
    sentenceCount: z.number().int().positive(),
    // True on the one client that receives the audio.
    speaker: z.boolean(),
    error: ErrorSchema.optional(),
  }),
});

/** The audio of one sentence, in chunks, to the speaker alone. */
export const SlimeSpeechAudioEventSchema = z.object({
  type: z.literal("slime_speech_audio"),
  payload: z.object({
    speechId: SpeechIdSchema,
    sentenceIndex: SentenceIndexSchema,
    chunkIndex: z.number().int().nonnegative(),
    isLastChunk: z.boolean(),
    // In base 64, at most `SLIME_SPEECH_LIMITS.audioChunkBytes` decoded.
    audio: z
      .string()
      .min(1)
      .max(Math.ceil((SLIME_SPEECH_LIMITS.audioChunkBytes * 4) / 3) + 4),
    format: SlimeSpeechAudioFormatSchema,
  }),
});

/** The voice of another client, repeated to the ones that show the Slime. */
export const SlimeVoiceStateEventSchema = z.object({
  type: z.literal("slime_voice_state_changed"),
  payload: z.object({
    // An opaque id of the client whose voice it is; every client receives its own.
    clientId: z.string().min(1).max(200),
    voice: SlimeVoiceStateSchema.exclude(["speaking", "idle"]).nullable(),
  }),
});
