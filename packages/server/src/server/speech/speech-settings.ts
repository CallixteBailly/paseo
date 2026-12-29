import {
  classifyOpenAiBaseUrl,
  hasOpenAiBaseUrlOriginChanged,
} from "@getpaseo/protocol/speech/openai-endpoint";
import type { SpeechSettings, SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";

import {
  PersistedConfigSchema,
  SpeechSttConfigSchema,
  SpeechTtsConfigSchema,
  type PersistedConfig,
  type SpeechTtsConfig,
} from "../persisted-config.js";
import { resolveRequestedSpeechProviders, resolveSpeechConfig } from "./speech-config-resolver.js";
import type { SpeechService } from "./speech-runtime.js";
import { LocalSttModelIdSchema, LocalTtsModelIdSchema } from "./providers/local/models.js";
import { resolveOpenAiEndpoint } from "./providers/openai/config.js";

interface SpeechRead {
  features: SpeechSettings;
  envOverrides: Record<string, string>;
}

// The voice of the Slime, resolved in the order of the owner: its own site when it has one,
// then the voice of the system on macOS, then the site of voice mode when a hand set it,
// then the local voice.
export interface SlimeSpeechProviderChoice {
  site: SpeechTtsConfig | null;
  source: "slime" | "system" | "voiceMode" | "local";
}

export function resolveSlimeSpeechProviderChoice(params: {
  persisted: PersistedConfig;
  platform?: NodeJS.Platform;
}): SlimeSpeechProviderChoice {
  const platform = params.platform ?? process.platform;
  const slimeSite = params.persisted.features?.slime?.tts;
  if (slimeSite) {
    return { site: slimeSite, source: "slime" };
  }
  if (platform === "darwin") {
    return { site: null, source: "system" };
  }
  const voiceModeSite = params.persisted.features?.voiceMode?.tts;
  if (voiceModeSite) {
    return { site: voiceModeSite, source: "voiceMode" };
  }
  return { site: null, source: "local" };
}

// Owns the per-site wire boundary: credential redaction, env provenance and patch
// semantics. The store never assembles or merges provider objects itself.
export interface SpeechSettingsOwner {
  read(persisted: PersistedConfig): SpeechRead;
  merge(persisted: PersistedConfig, patch: SpeechSettingsPatch): PersistedConfig;
  apply(persisted: PersistedConfig): void;
}

export function createSpeechSettingsOwner(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  speechService: Pick<SpeechService, "reconfigure">;
  // Present when the daemon carries the voice of the Slime; settings changes reach it here.
  slimeSpeech?: { reconfigure: (choice: SlimeSpeechProviderChoice) => void };
}): SpeechSettingsOwner {
  const { paseoHome, env, speechService, slimeSpeech } = params;
  return {
    read: (persisted) => readSpeechSettings(persisted, env),
    merge: (persisted, patch) => mergeSpeechSettingsPatch(persisted, patch, env),
    apply: (persisted) => {
      const resolved = resolveSpeechConfig({ paseoHome, env, persisted });
      speechService.reconfigure({ openaiConfig: resolved.openai, speechConfig: resolved.speech });
      if (slimeSpeech) {
        slimeSpeech.reconfigure(
          resolveSlimeSpeechProviderChoice({ persisted, platform: process.platform }),
        );
      }
    },
  };
}

export function readSpeechSettings(persisted: PersistedConfig, env: NodeJS.ProcessEnv): SpeechRead {
  const dictation = persisted.features?.dictation;
  const voiceMode = persisted.features?.voiceMode;
  const slime = persisted.features?.slime;
  const providers = resolveRequestedSpeechProviders({ persisted, env });
  const envOverrides: Record<string, string> = {};
  const recordOverride = (path: string, names: string[], fallback?: unknown) => {
    if (fallback !== undefined) return;
    const name = names.find((candidate) => env[candidate]?.trim());
    if (name) envOverrides[path] = name;
  };
  recordOverride("features.dictation.enabled", ["PASEO_DICTATION_ENABLED"]);
  recordOverride("features.voiceMode.enabled", ["PASEO_VOICE_MODE_ENABLED"]);
  recordOverride("features.voiceMode.turnDetection.provider", [
    "PASEO_VOICE_TURN_DETECTION_PROVIDER",
  ]);

  function readSite(
    site: Record<string, unknown> | undefined,
    provider: string,
    path: string,
    kind: "stt" | "tts",
    providerEnv: string,
    localModelEnv: string,
  ) {
    recordOverride(`${path}.provider`, [providerEnv]);
    const configured = site?.provider === provider ? site : undefined;
    const { apiKey, ...fields } = configured ?? {};
    const openaiModelEnv = kind === "stt" ? "STT_MODEL" : "TTS_MODEL";
    recordOverride(`${path}.model`, [provider === "openai" ? openaiModelEnv : localModelEnv]);
    if (kind === "stt") {
      const languageVars =
        path === "features.dictation.stt"
          ? ["PASEO_DICTATION_LANGUAGE"]
          : ["PASEO_VOICE_LANGUAGE", "PASEO_DICTATION_LANGUAGE"];
      recordOverride(`${path}.language`, languageVars);
    }
    let hasCustomBaseUrl: boolean | undefined;
    if (provider === "openai") {
      const endpoint = resolveOpenAiEndpoint(
        kind,
        {
          apiKey: typeof configured?.apiKey === "string" ? configured.apiKey : undefined,
          baseUrl: typeof configured?.baseUrl === "string" ? configured.baseUrl : undefined,
        },
        env,
      );
      if (endpoint.apiKeyEnv) {
        envOverrides[`${path}.apiKey`] = endpoint.apiKeyEnv;
      }
      if (endpoint.baseUrlEnv) {
        envOverrides[`${path}.baseUrl`] = endpoint.baseUrlEnv;
      }
      hasCustomBaseUrl = classifyOpenAiBaseUrl(endpoint.baseUrl) === "custom_compatible";
      if (kind === "stt") {
        recordOverride(`${path}.confidenceThreshold`, ["STT_CONFIDENCE_THRESHOLD"]);
      } else {
        recordOverride(`${path}.voice`, ["TTS_VOICE"]);
      }
    } else if (kind === "tts") {
      recordOverride(`${path}.speakerId`, ["PASEO_VOICE_LOCAL_TTS_SPEAKER_ID"]);
      recordOverride(`${path}.speed`, ["PASEO_VOICE_LOCAL_TTS_SPEED"]);
    }
    return {
      ...fields,
      provider,
      ...(provider === "openai"
        ? { hasApiKey: typeof apiKey === "string" && apiKey.trim().length > 0 }
        : {}),
      ...(hasCustomBaseUrl !== undefined ? { hasCustomBaseUrl } : {}),
    };
  }

  return {
    features: {
      dictation: {
        enabled: providers.dictationStt.enabled !== false,
        stt: readSite(
          dictation?.stt,
          providers.dictationStt.provider,
          "features.dictation.stt",
          "stt",
          "PASEO_DICTATION_STT_PROVIDER",
          "PASEO_DICTATION_LOCAL_STT_MODEL",
        ),
      },
      voiceMode: {
        enabled: providers.voiceStt.enabled !== false,
        ...(voiceMode?.llm ? { llm: voiceMode.llm } : {}),
        ...(voiceMode?.turnDetection
          ? {
              turnDetection: {
                ...voiceMode.turnDetection,
                provider: providers.voiceTurnDetection.provider,
              },
            }
          : {}),
        stt: readSite(
          voiceMode?.stt,
          providers.voiceStt.provider,
          "features.voiceMode.stt",
          "stt",
          "PASEO_VOICE_STT_PROVIDER",
          "PASEO_VOICE_LOCAL_STT_MODEL",
        ),
        tts: readSite(
          voiceMode?.tts,
          providers.voiceTts.provider,
          "features.voiceMode.tts",
          "tts",
          "PASEO_VOICE_TTS_PROVIDER",
          "PASEO_VOICE_LOCAL_TTS_MODEL",
        ),
      },
      // COMPAT(slimeVoice): added in v0.23.0. The site of the Slime is read as it is saved:
      // no env override and no default provider applies to it. Absent, the view omits it,
      // as older clients expect.
      ...(slime?.tts
        ? {
            slime: {
              tts: readSite(slime.tts, slime.tts.provider, "features.slime.tts", "tts", "", ""),
            },
          }
        : {}),
    },
    envOverrides,
  };
}

function mergeFields(current: Record<string, unknown> | undefined, patch: Record<string, unknown>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) delete next[key];
    else next[key] = typeof value === "string" ? value.trim() : value;
  }
  return next;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function clearApiKeyOnHostChange(
  current: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
  patch: Record<string, unknown>,
  kind: "stt" | "tts",
  env: NodeJS.ProcessEnv,
): void {
  if (
    next.provider !== "openai" ||
    patch.baseUrl === undefined ||
    patch.apiKey !== undefined ||
    !optionalText(current?.apiKey)?.trim()
  ) {
    return;
  }
  const beforeEndpoint = resolveOpenAiEndpoint(
    kind,
    { apiKey: optionalText(current?.apiKey), baseUrl: optionalText(current?.baseUrl) },
    env,
  );
  const afterEndpoint = resolveOpenAiEndpoint(
    kind,
    { apiKey: optionalText(next.apiKey), baseUrl: optionalText(next.baseUrl) },
    env,
  );
  if (hasOpenAiBaseUrlOriginChanged(beforeEndpoint.baseUrl, afterEndpoint.baseUrl)) {
    delete next.apiKey;
  }
}

function mergeSite(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  kind: "stt" | "tts",
  env: NodeJS.ProcessEnv,
) {
  const providerChanged =
    patch.provider !== undefined && patch.provider !== (current?.provider ?? "local");
  const next = mergeFields(providerChanged ? undefined : current, patch);
  next.provider ??= "local";
  if (!providerChanged) {
    clearApiKeyOnHostChange(current, next, patch, kind, env);
  }
  const site = (kind === "stt" ? SpeechSttConfigSchema : SpeechTtsConfigSchema).parse(next);
  if (site.provider === "local" && site.model !== undefined) {
    const schema = kind === "stt" ? LocalSttModelIdSchema : LocalTtsModelIdSchema;
    if (!schema.safeParse(site.model).success) {
      throw new Error(
        `Unknown local ${kind === "stt" ? "speech-to-text" : "voice"} model: ${site.model}`,
      );
    }
  }
  return site;
}

export function mergeSpeechSettingsPatch(
  persisted: PersistedConfig,
  patch: SpeechSettingsPatch,
  env: NodeJS.ProcessEnv = {},
): PersistedConfig {
  const features = { ...persisted.features };
  if (patch.dictation) {
    const { stt, ...rest } = patch.dictation;
    const next = mergeFields(features.dictation, rest);
    if (stt) next.stt = mergeSite(features.dictation?.stt, stt, "stt", env);
    features.dictation = PersistedConfigSchema.shape.features.unwrap().shape.dictation.parse(next);
  }
  if (patch.voiceMode) {
    const { stt, tts, llm, turnDetection, ...rest } = patch.voiceMode;
    const next = mergeFields(features.voiceMode, rest);
    if (stt) next.stt = mergeSite(features.voiceMode?.stt, stt, "stt", env);
    if (tts) next.tts = mergeSite(features.voiceMode?.tts, tts, "tts", env);
    if (llm) next.llm = mergeFields(features.voiceMode?.llm, llm);
    if (turnDetection)
      next.turnDetection = mergeFields(features.voiceMode?.turnDetection, turnDetection);
    features.voiceMode = PersistedConfigSchema.shape.features.unwrap().shape.voiceMode.parse(next);
  }
  if (patch.slime) {
    const { tts, ...rest } = patch.slime;
    const next = mergeFields(features.slime, rest);
    // The same mergeSite as the other sites: a provider or a model nobody knows is refused.
    if (tts) next.tts = mergeSite(features.slime?.tts, tts, "tts", env);
    features.slime = PersistedConfigSchema.shape.features.unwrap().shape.slime.parse(next);
  }
  return { ...persisted, features };
}
