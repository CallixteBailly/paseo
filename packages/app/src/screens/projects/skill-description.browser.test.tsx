import React, { act } from "react";
import type { Root } from "react-dom/client";
import type { ProjectInspection } from "@getpaseo/protocol/projects/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRegistriesRoot } from "@/core-actions/testing";
import type { InspectionListView } from "@/projects/project-inspection-model";
import { InspectionSkills } from "./project-page-screen";
import { SKILL_DESCRIPTION_LINES, SkillDescription } from "./skill-description";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DESCRIPTION = "inspection-skill-description";

// Long enough to take more than two lines at the width the test gives it.
const LONG =
  "Review a pull request line by line, explain what each change does, list what the tests miss and what a reviewer should read twice before approving, then answer in the language of the request.";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "520px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function descriptions(): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>(`[data-testid="${DESCRIPTION}"]`));
}

/** The list of skills the Inspection tab is given: one skill, with this description. */
function skillsView(description: string): InspectionListView<ProjectInspection["skills"][number]> {
  return {
    shown: [
      {
        name: "general-video",
        description,
        folder: ".agents/skills",
        path: "/demo/.agents/skills/general-video/SKILL.md",
      },
    ],
    moreCount: 0,
  };
}

describe("the description of a skill on the Inspection tab", () => {
  it("is cut at two lines, and a short one keeps its single line", () => {
    act(() =>
      root.render(
        <>
          <SkillDescription description="Lint" />
          <SkillDescription description={LONG} />
        </>,
      ),
    );
    const [short, long] = descriptions().map((element) => element.getBoundingClientRect().height);
    const clamp = (
      getComputedStyle(descriptions()[1]!) as CSSStyleDeclaration & { webkitLineClamp: string }
    ).webkitLineClamp;

    expect(clamp).toBe(String(SKILL_DESCRIPTION_LINES));
    expect(long).toBeGreaterThan(short!);
    expect(long!).toBeLessThanOrEqual(short! * SKILL_DESCRIPTION_LINES + 1);
  });

  it("is what the Inspection tab draws under the name of a skill", () => {
    act(() => root.render(<InspectionSkills view={skillsView(LONG)} />));

    const drawn = document.querySelectorAll(`[data-testid="${DESCRIPTION}"]`);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.textContent).toBe(LONG);
  });
});
