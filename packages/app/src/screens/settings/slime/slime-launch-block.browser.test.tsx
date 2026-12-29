import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { I18nextProvider } from "react-i18next";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import type { DesktopHostBridge } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";
import { SlimeLaunchBlock } from "./slime-launch-block";

void React;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROW = "slime-setting-dashboard-at-launch";

/** The settings of the desktop a test keeps, changed by the patches the row sends. */
function fakeShell(first: { slime: { dashboardAtLaunch: boolean } }) {
  let settings = {
    releaseChannel: "stable",
    updates: { mode: "automatic" },
    notifications: { playSound: true },
    daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false },
    slime: first.slime,
  };
  const patches: Array<Record<string, unknown>> = [];
  const host: DesktopHostBridge = {
    invoke: async (command, args) => {
      if (command === "get_desktop_settings") {
        return structuredClone(settings);
      }
      if (command === "patch_desktop_settings") {
        const patch = args ?? {};
        patches.push(patch);
        const slime = patch.slime as Partial<typeof settings.slime> | undefined;
        settings = { ...settings, slime: { ...settings.slime, ...slime } };
        return structuredClone(settings);
      }
      throw new Error(`the row sent an unexpected desktop command: ${command}`);
    },
  };
  return { host, patches };
}

let root: Root;
let host: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "480px";
  document.body.appendChild(host);
  queryClient = new QueryClient();
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  host.remove();
  delete window.paseoDesktop;
  vi.unstubAllGlobals();
});

function render(node: React.ReactElement): void {
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastProvider>{node}</ToastProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

/** The switch of the row: null while the row waits for the shell, or when the row is absent. */
function switchOf(): Element | null {
  return host.querySelector(`[data-testid="${ROW}"] [role="switch"]`);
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
  if (found === null) throw new Error("the row never drew what was waited for");
  return found;
}

describe("the block Launch of the Slime", () => {
  it("stands without a desktop shell: the web and a phone have no launch", async () => {
    render(<SlimeLaunchBlock />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(host.querySelector(`[data-testid="${ROW}"]`)).toBeNull();
  });

  it("shows the choice the shell kept", async () => {
    window.paseoDesktop = fakeShell({ slime: { dashboardAtLaunch: true } }).host;
    render(<SlimeLaunchBlock />);

    const control = await waitToSee(switchOf);
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Open the dashboard at launch");
  });

  it("sends a change through the settings of the desktop, under its key", async () => {
    const shell = fakeShell({ slime: { dashboardAtLaunch: false } });
    window.paseoDesktop = shell.host;
    render(<SlimeLaunchBlock />);

    const control = await waitToSee(switchOf);
    expect(control.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      await page.getByRole("switch", { name: "Open the dashboard at launch" }).click();
    });

    await expect
      .poll(() => shell.patches.at(-1))
      .toEqual({
        slime: { dashboardAtLaunch: true },
      });
    await expect.poll(() => switchOf()?.getAttribute("aria-checked")).toBe("true");
  });
});
