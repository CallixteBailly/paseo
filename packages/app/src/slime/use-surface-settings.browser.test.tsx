import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAppSettings } from "@/hooks/use-settings";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { useSurfaceSettingsSync } from "./use-surface-settings";

void React;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
});

afterEach(() => {
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function readAvatar(): string {
  const probe = container.querySelector('[data-testid="surface-settings-probe"]');
  return probe?.getAttribute("data-avatar") ?? "";
}

/** A probe of the surface: the sync is mounted like the widget mounts it, above the settings read. */
function SurfaceProbe({ active, refetchMs }: { active: boolean; refetchMs: number }) {
  useSurfaceSettingsSync(active, refetchMs);
  const { settings, isLoading } = useAppSettings();
  return (
    <div
      data-testid="surface-settings-probe"
      data-avatar={settings.slimeAvatar}
      data-loaded={isLoading ? "no" : "yes"}
    >
      {settings.slimeAvatar}
    </div>
  );
}

/** Waits for the settings the surface reads at its mount, so a save made later is a later one. */
async function waitUntilLoaded(): Promise<void> {
  await act(async () => {
    for (let spins = 0; spins < 100; spins += 1) {
      if (container.querySelector('[data-loaded="yes"]') !== null) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("the surface never read its settings");
  });
}

function mount(active: boolean, refetchMs: number): QueryClient {
  const queryClient = new QueryClient();
  act(() => {
    root = createRoot(container);
    root!.render(
      <QueryClientProvider client={queryClient}>
        <SurfaceProbe active={active} refetchMs={refetchMs} />
      </QueryClientProvider>,
    );
  });
  return queryClient;
}

async function waitUntil(avatar: string): Promise<boolean> {
  return act(async () => {
    for (let spins = 0; spins < 100; spins += 1) {
      if (readAvatar() === avatar) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  });
}

/** A save from another window: the storage changes, and the browser announces it to this one. */
async function saveElsewhere(updates: Record<string, unknown>): Promise<void> {
  const stored = await AsyncStorage.getItem(APP_SETTINGS_KEY);
  const blob = stored === null ? {} : JSON.parse(stored);
  await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ ...blob, ...updates }));
  await act(async () => {
    window.dispatchEvent(new StorageEvent("storage", { key: APP_SETTINGS_KEY }));
  });
}

describe("the settings sync of the surface", () => {
  it("a cache updated elsewhere is read again: the new avatar reaches the surface", async () => {
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "slime" }));
    mount(true, 60_000);
    await waitUntilLoaded();
    expect(readAvatar()).toBe("slime");

    // Another window saves a different avatar and the storage announces the change of the key.
    await saveElsewhere({ slimeAvatar: "cat" });
    expect(await waitUntil("cat")).toBe(true);
  });

  it("without a storage event, the slow rhythm reads the settings again", async () => {
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "slime" }));
    // A short rhythm for the test: the same interval the surface mounts, only faster.
    mount(true, 30);
    await waitUntilLoaded();
    expect(readAvatar()).toBe("slime");

    // No event is dispatched: only the interval can carry the change in.
    const stored = await AsyncStorage.getItem(APP_SETTINGS_KEY);
    await AsyncStorage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({ ...JSON.parse(stored ?? "{}"), slimeAvatar: "ghost" }),
    );
    expect(await waitUntil("ghost")).toBe(true);
  });

  it("an inactive sync hears nothing: the window keeps the avatar it read", async () => {
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "slime" }));
    mount(false, 30);
    await waitUntilLoaded();
    expect(readAvatar()).toBe("slime");

    await saveElsewhere({ slimeAvatar: "robot" });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(readAvatar()).toBe("slime");
  });
});
