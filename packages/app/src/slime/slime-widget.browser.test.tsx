import { act, cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { i18n as testI18n } from "@/i18n/i18next";
import { APP_SETTINGS_QUERY_KEY, normalizeAppSettings } from "@/hooks/use-settings/storage";
import { SlimeWidget } from "./SlimeWidget";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
});

afterEach(() => {
  cleanup();
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderWidget(): void {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <SlimeWidget />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
  });
}

describe("the Slime widget", () => {
  it("the Slime is drawn and hides when its setting is off", async () => {
    renderWidget();
    // Drawn: the figure, the dots and the badge slot render in the page.
    await waitFor(() => {
      expect(container.querySelector('[data-testid="slime-avatar"]')).not.toBeNull();
    });
    expect(container.querySelector('[data-testid="slime-widget"]')).not.toBeNull();

    // The setting turned off: the widget draws nothing anymore.
    act(() => {
      queryClient.setQueryData(
        APP_SETTINGS_QUERY_KEY,
        normalizeAppSettings({ slimeVisible: false }),
      );
    });
    await waitFor(() => {
      expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    });
  });
});
