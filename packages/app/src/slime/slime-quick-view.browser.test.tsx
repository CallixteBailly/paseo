import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { queryClient as appQueryClient } from "@/data/query-client";
import { ProjectPickerButton, SlimeQuickView } from "./SlimeQuickView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const noop = () => {};

// A routine that waits for its owner: the quick view lists it with the word that opens its page.
const routine = {
  scheduleId: "sch_daily_check",
  title: "Daily check",
  outcome: "waiting",
  nextRunAt: null,
} as const;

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
  host.remove();
  vi.unstubAllGlobals();
});

function render(node: React.ReactElement): void {
  act(() => root.render(<QueryClientProvider client={appQueryClient}>{node}</QueryClientProvider>));
}

describe("the quick view of the Slime", () => {
  it("holds no button inside another: a task is one row that says what it opens", () => {
    render(<SlimeQuickView agents={[]} routines={[routine]} onClose={noop} />);

    expect(document.querySelectorAll("button button")).toHaveLength(0);
    const row = host.querySelector('[data-testid="slime-quick-view"] [role="button"]');
    expect(row?.textContent).toContain("Report");
    expect(row?.textContent).toContain("Daily check");
    expect(row?.querySelector("button")).toBeNull();
  });

  it("opens the menu of its project picker from the picker itself", async () => {
    render(
      <DropdownMenu>
        <ProjectPickerButton label="No project" />
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={noop}>demo</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    expect(document.querySelectorAll("button button")).toHaveLength(0);
    await page.getByTestId("slime-quick-view-project-picker").click();
    await expect.element(page.getByRole("menuitem", { name: "demo" })).toBeVisible();
  });
});
