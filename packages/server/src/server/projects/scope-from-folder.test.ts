import type { ProjectInspectionSkill } from "@getpaseo/protocol/projects/types";
import { describe, expect, it } from "vitest";
import { frameworksOfPackageJson, scopeFromFrameworks } from "./scope-from-folder.js";

const ROOT = "/tmp/paseo-scope-root";
const HOME = "/home/user";

function skill(name: string, folder: string): ProjectInspectionSkill {
  const base = folder === "~/.agents/skills" ? HOME : ROOT;
  return { name, description: `The ${name} skill.`, folder, path: `${base}/${folder}/${name}` };
}

describe("frameworksOfPackageJson", () => {
  it("names the frameworks of a package.json", () => {
    expect(
      frameworksOfPackageJson({
        dependencies: { react: "19.0.0", next: "15.0.0", "react-dom": "19.0.0" },
        devDependencies: { "@remix-run/dev": "2.0.0", preact: "10.0.0" },
      }),
    ).toEqual(["react", "next", "remix", "preact"]);
    expect(
      frameworksOfPackageJson({
        dependencies: { expo: "52.0.0" },
        devDependencies: { "react-native": "0.76.0" },
      }),
    ).toEqual(["react-native", "expo"]);
    expect(frameworksOfPackageJson({ devDependencies: { prisma: "7.1.0" } })).toEqual(["prisma"]);
    // Prisma before its seventh major names no framework.
    expect(frameworksOfPackageJson({ devDependencies: { prisma: "^6.2.0" } })).toEqual([]);
    expect(frameworksOfPackageJson({ dependencies: { lodash: "4.0.0" } })).toEqual([]);
    expect(frameworksOfPackageJson("not an object")).toEqual([]);
  });
});

describe("scopeFromFrameworks", () => {
  it("a framework names sources and a source names skills", () => {
    const skills = [
      skill("react-hooks", ".agents/skills"),
      skill("unrelated", ".agents/skills"),
      skill("prisma-guide", ".claude/skills"),
      skill("react-testing", "~/.agents/skills"),
    ];
    const scope = scopeFromFrameworks(["react", "prisma"], skills);
    expect(scope).toEqual({
      sources: [".agents/skills", ".claude/skills", "~/.agents/skills"],
      skills: ["react-hooks", "prisma-guide", "react-testing"],
      excluded: [],
      notes: [],
      setBy: "folder",
    });
  });

  it("no framework is an empty scope", () => {
    const scope = scopeFromFrameworks([], [skill("react-hooks", ".agents/skills")]);
    expect(scope).toEqual({
      sources: [],
      skills: [],
      excluded: [],
      notes: [],
      setBy: "folder",
    });
  });
});
