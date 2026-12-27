import { describe, expect, it } from "vitest";
import { readProjectSkills, type ProjectSkillsFs } from "./project-skills.js";

const ROOT = "/tmp/paseo-skills-root";
const HOME = "/home/user";

/** An fs that keeps a folder tree in memory: names ending in "/" are folders. */
function memoryFs(
  tree: Record<string, string[]>,
  files: Record<string, string> = {},
): ProjectSkillsFs {
  return {
    async readdir(path) {
      const names = tree[path];
      if (!names) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return names.map((name) => {
        const directory = name.endsWith("/");
        return {
          name: name.replace(/\/$/, ""),
          isDirectory: () => directory,
          isFile: () => !directory,
        };
      });
    },
    async readFile(path) {
      const text = files[path];
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return text;
    },
  };
}

function skillMd(description: string | null): string {
  const lines = ["---", "name: whatever"];
  if (description !== null) lines.push(`description: ${description}`);
  lines.push("---", "", "# Body", "", "The body never matters here.");
  return `${lines.join("\n")}\n`;
}

describe("readProjectSkills", () => {
  it("reads a skill and its description", async () => {
    const fs = memoryFs(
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
        [`${HOME}/.agents/skills/research/SKILL.md`]: skillMd(null),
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
        description: null,
        folder: "~/.agents/skills",
        path: `${HOME}/.agents/skills/research`,
      },
    ]);
  });

  it("a folder without skills is empty", async () => {
    const empty = await readProjectSkills({ root: ROOT, home: HOME, fs: memoryFs({}) });
    expect(empty).toEqual([]);
    // A skills folder whose children carry no SKILL.md keeps none, and never throws.
    const withoutFiles = await readProjectSkills({
      root: ROOT,
      home: HOME,
      fs: memoryFs({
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
    const skills = await readProjectSkills({ root: ROOT, home: HOME, fs: memoryFs(tree, files) });
    expect(skills).toHaveLength(60);
    expect(skills[0]?.name).toBe("skill-0");
    expect(skills[59]?.name).toBe("skill-59");
  });
});
