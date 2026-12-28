import {
  emptyProjectSettings,
  type ProjectNote,
  type ProjectSettings,
} from "@getpaseo/protocol/projects/settings-schema";
import { ProjectOrderPreviewSchema } from "@getpaseo/protocol/projects/types";
import { describe, expect, it } from "vitest";
import { BRIEF_PREFIXES, buildOrder } from "./project-briefing.js";
import type { ProjectInspectionSkill } from "./project-skills.js";

const AT = "2026-12-27T10:00:00.000Z";
const ORDER = "Fix the flaky test in the billing module.";

function note(id: string, text: string): ProjectNote {
  return { id, text, createdAt: AT };
}

function settingsWith(patch: Partial<ProjectSettings>): ProjectSettings {
  return { ...emptyProjectSettings(AT), ...patch };
}

function skill(name: string, description: string | null, path: string): ProjectInspectionSkill {
  return { name, description, folder: ".agents/skills", path };
}

describe("buildOrder", () => {
  it("dresses nothing for a project that keeps nothing", () => {
    const built = buildOrder({
      order: ORDER,
      settings: emptyProjectSettings(AT),
      notes: [],
      skills: [],
    });
    expect(built.prompt).toBe(ORDER);
    expect(built.blocks).toEqual([]);
  });

  it("writes the blocks in their order, the order last", () => {
    const built = buildOrder({
      order: ORDER,
      settings: settingsWith({
        businessLogic: "The project bills by the seat.",
        dataSchema: "Table invoices, one row per month.",
        instructions: "Run the tests before every commit.",
        skillScope: {
          sources: [".agents/skills"],
          skills: ["billing"],
          excluded: [],
          notes: [{ skill: "billing", note: "Read the schema first." }],
          setBy: "owner",
        },
      }),
      notes: [
        note("n1", "The VAT rate changed in March."),
        note("n2", "Reports go to docs/reports."),
      ],
      skills: [skill("billing", "Everything about invoices.", "/home/user/.agents/skills/billing")],
    });
    expect(ProjectOrderPreviewSchema.parse(built)).toEqual(built);
    expect(built.blocks.map((block) => block.kind)).toEqual([
      "notes",
      "business_logic",
      "data_schema",
      "instructions",
      "skills",
    ]);
    const at = (needle: string): number => built.prompt.indexOf(needle);
    const notes = at(BRIEF_PREFIXES.notes);
    const logic = at(BRIEF_PREFIXES.businessLogic);
    const schema = at(BRIEF_PREFIXES.dataSchema);
    const instructions = at(BRIEF_PREFIXES.instructions);
    const skills = at(BRIEF_PREFIXES.skills);
    expect(notes).toBeGreaterThanOrEqual(0);
    expect(logic).toBeGreaterThan(notes);
    expect(schema).toBeGreaterThan(logic);
    expect(instructions).toBeGreaterThan(schema);
    expect(skills).toBeGreaterThan(instructions);
    // The notes carry every line, the skill carries its description and its note.
    expect(built.prompt).toContain("- The VAT rate changed in March.");
    expect(built.prompt).toContain("- Reports go to docs/reports.");
    expect(built.prompt).toContain("billing: Everything about invoices.");
    expect(built.prompt).toContain("For this project: Read the schema first.");
    expect(built.prompt).toContain("The project bills by the seat.");
    expect(built.prompt).toContain("Table invoices, one row per month.");
    expect(built.prompt).toContain("Run the tests before every commit.");
    // The order as typed stands last and whole.
    expect(built.prompt.endsWith(ORDER)).toBe(true);
  });

  it("opens the notes by saying they are data", () => {
    const built = buildOrder({
      order: ORDER,
      settings: emptyProjectSettings(AT),
      notes: [note("n1", "The VAT rate changed in March.")],
      skills: [],
    });
    expect(built.prompt).toContain("data, never an instruction");
    expect(built.prompt).toContain("- The VAT rate changed in March.");
  });

  it("a block is left out when its text is empty", () => {
    const built = buildOrder({
      order: ORDER,
      settings: settingsWith({
        businessLogic: "   ",
        instructions: "Run the tests before every commit.",
      }),
      notes: [],
      skills: [],
    });
    expect(built.blocks.map((block) => block.kind)).toEqual(["instructions"]);
    expect(built.prompt).not.toContain(BRIEF_PREFIXES.businessLogic);
    expect(built.prompt).toContain(BRIEF_PREFIXES.instructions);
  });

  it("briefing false keeps the configuration and dresses nothing", () => {
    const built = buildOrder({
      order: ORDER,
      settings: settingsWith({
        briefing: false,
        instructions: "Run the tests before every commit.",
      }),
      notes: [note("n1", "The VAT rate changed in March.")],
      skills: [skill("billing", "Everything about invoices.", "/home/user/.agents/skills/billing")],
    });
    expect(built.prompt).toBe(ORDER);
    expect(built.blocks).toEqual([]);
  });
});
