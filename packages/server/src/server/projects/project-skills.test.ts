import { describe, expect, it } from "vitest";
import { readProjectSkills } from "./project-skills.js";
import { memoryProjectSkillsFs, skillMd } from "../../test-utils/project-skills-fs.js";

const ROOT = "/tmp/paseo-skills-root";
const HOME = "/home/user";

describe("readProjectSkills", () => {
  it("reads a skill and its description", async () => {
    const fs = memoryProjectSkillsFs(
      {
        [`${ROOT}/.agents/skills`]: ["billing/"],
        [`${ROOT}/.agents/skills/billing`]: ["SKILL.md"],
        [`${ROOT}/.claude/skills`]: ["review/"],
        [`${ROOT}/.claude/skills/review`]: ["SKILL.md"],
        [`${HOME}/.agents/skills`]: ["research/"],
        [`${HOME}/.agents/skills/research`]: ["SKILL.md"],
      },
      {
        [`${ROOT}/.agents/skills/billing/SKILL.md`]: skillMd("Everything about invoices."),
        [`${ROOT}/.claude/skills/review/SKILL.md`]: [
          "---",
          "name: review",
          "description: How a code review",
          "   is written in this project.",
          "---",
        ].join("\n"),
        [`${HOME}/.agents/skills/research/SKILL.md`]: skillMd("The research skill."),
      },
    );
    expect(await readProjectSkills({ root: ROOT, home: HOME, fs })).toEqual([
      {
        name: "billing",
        description: "Everything about invoices.",
        folder: ".agents/skills",
        path: `${ROOT}/.agents/skills/billing`,
      },
      {
        name: "review",
        description: "How a code review is written in this project.",
        folder: ".claude/skills",
        path: `${ROOT}/.claude/skills/review`,
      },
      {
        name: "research",
        description: "The research skill.",
        folder: "~/.agents/skills",
        path: `${HOME}/.agents/skills/research`,
      },
    ]);
  });

  it("a folder without skills is empty", async () => {
    const empty = await readProjectSkills({
      root: ROOT,
      home: HOME,
      fs: memoryProjectSkillsFs({}),
    });
    expect(empty).toEqual([]);
    // A skills folder whose children carry no SKILL.md keeps none, and never throws.
    const withoutFiles = await readProjectSkills({
      root: ROOT,
      home: HOME,
      fs: memoryProjectSkillsFs({
        [`${ROOT}/.agents/skills`]: ["not-a-skill/", "a-file.md"],
        [`${ROOT}/.agents/skills/not-a-skill`]: ["README.md"],
      }),
    });
    expect(withoutFiles).toEqual([]);
  });

  it("sixty at most", async () => {
    const names = Array.from({ length: 65 }, (_, index) => `skill-${index}`);
    const tree: Record<string, string[]> = {
      [`${ROOT}/.agents/skills`]: names.map((n) => `${n}/`),
    };
    const files: Record<string, string> = {};
    for (const name of names) {
      tree[`${ROOT}/.agents/skills/${name}`] = ["SKILL.md"];
      files[`${ROOT}/.agents/skills/${name}/SKILL.md`] = skillMd(`The ${name} skill.`);
    }
    const skills = await readProjectSkills({
      root: ROOT,
      home: HOME,
      fs: memoryProjectSkillsFs(tree, files),
    });
    expect(skills).toHaveLength(60);
    expect(skills[0]?.name).toBe("skill-0");
    expect(skills[59]?.name).toBe("skill-59");
  });
});
