import React, { act } from "react";
import type { Root } from "react-dom/client";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createRegistriesRoot } from "@/core-actions/testing";
import { ScheduleRow } from "./schedule-row";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// A routine that has never run: no last run, so no outcome on its row.
const schedule: ScheduleSummary = {
  id: "sch_daily_check",
  name: "Daily check",
  prompt: "Summarise the night.",
  cadence: { type: "every", everyMs: 3_600_000 },
  target: { type: "agent", agentId: "9d2f4c1e-3b5a-4c6d-8e7f-1a2b3c4d5e6f" },
  status: "active",
  createdAt: "2026-12-28T10:00:00.000Z",
  updatedAt: "2026-12-28T10:00:00.000Z",
  nextRunAt: "2026-12-28T11:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};

const noop = () => {};
const PAGE_COMMAND = "Open the page of the routine";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "880px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function renderRow(onOpenPage?: () => void): void {
  act(() =>
    root.render(
      <ScheduleRow
        serverId="srv_local"
        schedule={schedule}
        outcome={null}
        onOpenPage={onOpenPage}
        targetLabel="A project"
        provider={null}
        state="active"
        singleHost
        isFirst
        onEdit={noop}
        onPause={noop}
        onResume={noop}
        onRunNow={noop}
        onDelete={noop}
      />,
    ),
  );
}

async function openKebab(): Promise<void> {
  await page.getByTestId(`schedule-kebab-${schedule.id}`).click();
  await expect.poll(() => document.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(0);
}

describe("the page command of a routine row", () => {
  it("is offered for a routine that has never run, and opens its page once", async () => {
    let opened = 0;
    renderRow(() => {
      opened += 1;
    });

    await openKebab();
    const command = page.getByRole("menuitem", { name: PAGE_COMMAND });
    await expect.element(command).toBeVisible();

    await command.click();
    await expect.poll(() => opened).toBe(1);
  });

  it("stays out of the menu of a host that does not carry the routines", async () => {
    renderRow();

    await openKebab();
    expect(
      document.querySelectorAll(`[data-testid="schedule-menu-page-${schedule.id}"]`),
    ).toHaveLength(0);
  });
});
