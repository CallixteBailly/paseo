import { describe, expect, it } from "vitest";
import { DETECT_ENTRIES_MAX, detectProjects, type DetectFs } from "./project-detection.js";

const ROOT = "/tmp/paseo-detect-root";

/** An fs that keeps a folder tree in memory: names ending in "/" are folders, "!" marks links. */
function memoryFs(tree: Record<string, string[]>): DetectFs {
  return {
    async readdir(path) {
      const names = tree[path];
      if (!names) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return names.map((name) => {
        const link = name.startsWith("!");
        const directory = name.endsWith("/") && !link;
        const clean = name.replace(/^[!]/, "").replace(/\/$/, "");
        return {
          name: clean,
          isDirectory: () => directory,
          isFile: () => !directory && !link,
          isSymbolicLink: () => link,
        };
      });
    },
  };
}

describe("detectProjects", () => {
  it("a marker names a project, node_modules and the internals of .git are skipped", async () => {
    const { projects } = await detectProjects({
      rootPath: ROOT,
      fs: memoryFs({
        [ROOT]: [".git/", "package.json", "app/", "!outside/", "node_modules/"],
        [`${ROOT}/app`]: ["package.json", "src/"],
        [`${ROOT}/app/src`]: ["main.ts"],
        [`${ROOT}/node_modules`]: ["left-pad/", "package.json"],
      }),
      knownRoots: [],
    });
    expect(projects.map((project) => project.path)).toEqual([ROOT, `${ROOT}/app`]);
    expect(projects[0]?.markers).toEqual([".git", "package.json"]);
    expect(projects[1]?.name).toBe("app");
    expect(projects.every((project) => project.known)).toBe(false);
  });

  it("known when a project has that root", async () => {
    const { projects } = await detectProjects({
      rootPath: ROOT,
      fs: memoryFs({ [ROOT]: ["package.json"] }),
      knownRoots: [`${ROOT}/`],
    });
    expect(projects).toHaveLength(1);
    expect(projects[0]?.known).toBe(true);
  });

  it("four hundred entries at most, and a folder that is not there is empty", async () => {
    const tree: Record<string, string[]> = { [ROOT]: ["package.json"] };
    const children = Array.from({ length: DETECT_ENTRIES_MAX }, (_, index) => `deep-${index}/`);
    tree[ROOT] = [...tree[ROOT], ...children];
    for (let index = 0; index < DETECT_ENTRIES_MAX; index++) {
      tree[`${ROOT}/deep-${index}`] = ["README.md"];
    }
    const { projects, truncated } = await detectProjects({
      rootPath: ROOT,
      fs: memoryFs(tree),
      knownRoots: [],
    });
    expect(truncated).toBe(true);
    expect(projects).toHaveLength(1);
    expect(
      await detectProjects({ rootPath: `${ROOT}/gone`, fs: memoryFs(tree), knownRoots: [] }),
    ).toEqual({
      projects: [],
      truncated: false,
    });
  });
});
