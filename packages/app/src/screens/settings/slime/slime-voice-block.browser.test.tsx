import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { queryClient as appQueryClient } from "@/data/query-client";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  getHostRuntimeStore,
  type HostRuntimeController,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";
import {
  holdSlimeSpeechReader,
  resetSlimeVoiceMirror,
  slimeVoiceMirrorStore,
  type SlimeSpeechReader,
} from "@/slime/voice";
import { SlimeSettingsSection } from "./slime-section";
import { SlimeVoiceBlock } from "./slime-voice-block";
import { SLIME_VOICE_SAMPLE_SENTENCE } from "./slime-voice-settings";

void React;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const BASE_CONFIG = {
  mcp: { enabled: false, injectIntoAgents: false },
  browserTools: { enabled: false },
  providers: {},
  metadataGeneration: { providers: [] },
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  appendSystemPrompt: "",
  features: {
    dictation: { enabled: false, stt: { provider: "local" } },
    voiceMode: { enabled: false, stt: { provider: "local" }, tts: { provider: "local" } },
  },
};

/** The daemon's config a test answers with, changed by the patches the block sends. */
function fakeDaemon(input: { speakResults: Array<{ speechId: string | null } | Error> }) {
  const patches: Array<Record<string, unknown>> = [];
  const speaks: Array<{ sentences: string[]; language?: string }> = [];
  let config = structuredClone(BASE_CONFIG) as typeof BASE_CONFIG & {
    features: { slime?: { tts?: unknown } };
  };
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1/slime-voice-block-browser-test",
    clientId: "slime-voice-block-browser-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    getDaemonConfig: async () => ({ requestId: "cfg", config }),
    patchDaemonConfig: async (patch: { features?: Record<string, unknown> }) => {
      patches.push(patch.features ?? {});
      if (patch.features?.slime !== undefined) {
        config = structuredClone(config);
        config.features.slime =
          (patch.features.slime as { tts?: unknown }).tts === undefined
            ? config.features.slime
            : (patch.features.slime as { tts?: unknown });
      }
      return { requestId: "patch", config };
    },
    slimeSpeechSpeak: async (inputSpeak: { sentences: string[]; language?: string }) => {
      speaks.push(inputSpeak);
      const answer = input.speakResults.shift();
      if (answer instanceof Error) throw answer;
      return answer ?? { speechId: "speech-1", error: null };
    },
    slimeSpeechVoices: async () => ({
      requestId: "voices",
      provider: "macos",
      voices: [
        { id: "Amelie", label: "Amelie", languages: ["fr-FR"] },
        { id: "Samantha", label: "Samantha" },
      ],
      error: null,
    }),
  });
  return { client, patches, speaks, configOf: () => config };
}

function syncTestHosts(serverIds: readonly string[]): void {
  const store = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: HostProfile[]) => void;
    markHostRegistryLoaded: () => void;
  };
  store.setHostsAndSync(
    serverIds.map((serverId) => ({
      serverId,
      label: "Local",
      appearance: defaultHostAppearance(),
      lifecycle: {},
      connections: [],
      preferredConnectionId: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    })),
  );
  store.markHostRegistryLoaded();
}

function setHostRuntimeState(
  serverId: string,
  patch: Partial<Omit<HostRuntimeSnapshot, "serverId" | "clientGeneration">>,
): void {
  const controllers = (
    getHostRuntimeStore() as unknown as { controllers: Map<string, HostRuntimeController> }
  ).controllers;
  const controller = controllers.get(serverId);
  if (!controller) throw new Error(`Missing controller for ${serverId}`);
  (
    controller as unknown as {
      updateSnapshot: (
        next: Partial<Omit<HostRuntimeSnapshot, "serverId" | "clientGeneration">>,
      ) => void;
    }
  ).updateSnapshot(
    patch.connectionStatus === "online" && patch.lastOnlineAt === undefined
      ? { ...patch, lastOnlineAt: new Date().toISOString() }
      : patch,
  );
}

function seedHost(daemon: ReturnType<typeof fakeDaemon>, features: Record<string, boolean>): void {
  syncTestHosts(["srv"]);
  setHostRuntimeState("srv", { connectionStatus: "online", client: daemon.client });
  useSessionStore.setState({
    sessions: {
      srv: {
        serverId: "srv",
        client: null,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
        serverInfo: { features },
      },
    } as never,
  });
  appQueryClient.setQueryData(daemonConfigQueryKey("srv"), daemon.configOf());
}

/**
 * The reader the widget of this window would have mounted: its ask goes to the fake daemon, so
 * the "Hear it" button asks through it the way it asks through the mounted reader in the app.
 */
function holdFakeReader(daemon: ReturnType<typeof fakeDaemon>): void {
  const reader = {
    start: () => undefined,
    setSeated: () => undefined,
    setAsking: () => undefined,
    setDictating: () => undefined,
    setOwnVoice: () => undefined,
    stop: () => undefined,
    speak: async (sentences: readonly string[]) => {
      const result = await daemon.client.slimeSpeechSpeak({ sentences });
      return { speechId: result.speechId };
    },
    dispose: () => undefined,
  } as SlimeSpeechReader;
  holdSlimeSpeechReader(reader);
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "480px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
  appQueryClient.clear();
});

afterEach(() => {
  act(() => root.unmount());
  appQueryClient.clear();
  appQueryClient.removeQueries({ queryKey: daemonConfigQueryKey("srv") });
  holdSlimeSpeechReader(null);
  resetSlimeVoiceMirror();
  host.remove();
  vi.unstubAllGlobals();
  useSessionStore.setState({ sessions: {} });
  syncTestHosts([]);
});

function render(node: React.ReactElement): void {
  act(() => root.render(<QueryClientProvider client={appQueryClient}>{node}</QueryClientProvider>));
}

async function waitToSee(find: () => Element | null): Promise<Element> {
  let found: Element | null = null;
  await act(async () => {
    for (let spins = 0; spins < 200; spins += 1) {
      found = find();
      if (found !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  if (found === null) throw new Error("the block never drew what was waited for");
  return found;
}

describe("the block Voice of the Slime", () => {
  it("the provider chosen patches the site of the daemon", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    seedHost(daemon, { slimeSpeech: true });
    daemon.configOf().features.slime = { tts: { provider: "macos", voice: "Amelie", speed: 1 } };
    appQueryClient.setQueryData(daemonConfigQueryKey("srv"), daemon.configOf());
    render(<SlimeVoiceBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-voice-provider"]'));
    await act(async () => {
      await page.getByRole("button", { name: "Provider: macOS voice" }).click();
    });
    await act(async () => {
      await page.getByText("Qwen3-TTS", { exact: true }).click();
    });
    await expect
      .poll(() => daemon.patches.at(-1))
      .toEqual({ slime: { tts: expect.objectContaining({ provider: "qwen" }) } });
  });

  it("the voices of the daemon are listed, and one chosen is patched", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    daemon.configOf().features.slime = { tts: { provider: "macos", voice: "Amelie" } };
    seedHost(daemon, { slimeSpeech: true });
    render(<SlimeVoiceBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-voice-voice"]'));
    await act(async () => {
      await page.getByRole("button", { name: "Voice: Amelie" }).click();
    });
    await act(async () => {
      await page.getByText("Samantha", { exact: true }).click();
    });
    await expect
      .poll(() => daemon.patches.at(-1))
      .toEqual({ slime: { tts: { provider: "macos", voice: "Samantha", speed: null } } });
  });

  it("with a site of Qwen saved, the fields show its values", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    daemon.configOf().features.slime = {
      tts: {
        provider: "qwen",
        model: "Qwen3-TTS-Flash",
        speaker: "Chelsie",
        instruct: "A warm voice",
        speed: 1.5,
        pythonPath: "/usr/bin/python3",
      },
    };
    seedHost(daemon, { slimeSpeech: true });
    render(<SlimeVoiceBlock />);

    // The drafts are seeded after the rows mount: the fields of text are remounted with them,
    // so they hold the values of the daemon instead of the empty first drafts.
    const valueOf = (testId: string): string =>
      host.querySelector<HTMLInputElement>(`[data-testid="${testId}"] input`)?.value ?? "";
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        if (valueOf("slime-voice-model") === "Qwen3-TTS-Flash") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(valueOf("slime-voice-model")).toBe("Qwen3-TTS-Flash");
    expect(valueOf("slime-voice-qwen-speed")).toBe("1.5");
    expect(valueOf("slime-voice-python-path")).toBe("/usr/bin/python3");
    expect(valueOf("slime-voice-instruct")).toBe("A warm voice");
  });

  it("a relative path of the interpreter is refused by the form and saved never", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    daemon.configOf().features.slime = { tts: { provider: "macos", voice: "Amelie", speed: 1 } };
    seedHost(daemon, { slimeSpeech: true });
    render(<SlimeVoiceBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-voice-provider"]'));
    await act(async () => {
      await page.getByRole("button", { name: "Provider: macOS voice" }).click();
    });
    await act(async () => {
      await page.getByText("Qwen3-TTS", { exact: true }).click();
    });
    await expect.poll(() => daemon.patches.length).toBeGreaterThan(0);
    const patchesAtProvider = daemon.patches.length;

    const pythonPath = await waitToSee(() =>
      host.querySelector<HTMLInputElement>('[data-testid="slime-voice-python-path"] input'),
    );
    await act(async () => {
      await userEvent.fill(pythonPath, "python3");
    });
    // The form says the path is wrong, and nothing went to the daemon.
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        if (host.textContent?.includes("The path of the interpreter must be absolute.")) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(host.textContent).toContain("The path of the interpreter must be absolute.");
    expect(daemon.patches.length).toBe(patchesAtProvider);
  });

  it("the button asks the daemon to read one sentence, and a refusal is its sentence", async () => {
    const daemon = fakeDaemon({ speakResults: [{ speechId: null }] });
    daemon.configOf().features.slime = { tts: { provider: "macos", voice: "Amelie" } };
    seedHost(daemon, { slimeSpeech: true });
    holdFakeReader(daemon);
    render(<SlimeVoiceBlock />);

    const hear = await waitToSee(() =>
      host.querySelector<HTMLInputElement>('[data-testid="slime-voice-hear"]'),
    );
    await act(async () => {
      hear.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await expect.poll(() => daemon.speaks).toHaveLength(1);
    expect(daemon.speaks[0]!.sentences).toEqual([SLIME_VOICE_SAMPLE_SENTENCE]);
    // Nothing will be read: the block says so in its own sentence.
    await waitToSee(() => host.querySelector('[data-testid="slime-voice-refusal"]'));
    expect(host.querySelector('[data-testid="slime-voice-refusal"]')?.textContent).toContain(
      "The Slime has no voice on this daemon.",
    );
  });

  it("a refusal of the reading of the window is shown in its sentence", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    daemon.configOf().features.slime = { tts: { provider: "macos", voice: "Amelie" } };
    seedHost(daemon, { slimeSpeech: true });
    render(<SlimeVoiceBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-voice-provider"]'));
    // The reader of the window mirrors a refusal of the daemon: the block shows it.
    await act(async () => {
      slimeVoiceMirrorStore.setState({
        reading: {
          speechId: null,
          state: null,
          sentenceIndex: 0,
          error: "Nobody listens: ask to listen before the Slime reads",
        },
      });
    });
    await waitToSee(() => host.querySelector('[data-testid="slime-voice-reading-refusal"]'));
    expect(
      host.querySelector('[data-testid="slime-voice-reading-refusal"]')?.textContent,
    ).toContain("Nobody listens: ask to listen before the Slime reads");
  });

  it("against a daemon without a Slime voice the block asks for an update and stands down", async () => {
    const daemon = fakeDaemon({ speakResults: [] });
    seedHost(daemon, { speechSettings: true });
    render(<SlimeSettingsSection />);

    await waitToSee(() => host.querySelector('[data-testid="slime-voice-update-host"]'));
    // No provider row, no button: nothing to set against an old daemon.
    expect(host.querySelector('[data-testid="slime-voice-provider"]')).toBeNull();
    expect(host.querySelector('[data-testid="slime-voice-hear"]')).toBeNull();
    // The switch of the reading stands down: it cannot be turned on for nothing.
    const toggle = page.getByRole("switch", { name: "Read replies aloud" });
    expect((toggle.element() as HTMLInputElement).getAttribute("aria-disabled")).toBe("true");
  });
});
