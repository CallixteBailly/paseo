import type { ProjectSkillsFs } from "../server/projects/project-skills.js";

/**
 * Test doubles for the skills of a folder: an fs that keeps a tree in memory, and the head of a
 * SKILL.md. Names ending in "/" in the tree are folders.
 */
export function memoryProjectSkillsFs(
  tree: Record<string, string[]>,
  files: Record<string, string> = {},
): ProjectSkillsFs {
  return {
    async readdir(folder) {
      const names = tree[folder];
      if (!names) throw Object.assign(new Error(`ENOENT: ${folder}`), { code: "ENOENT" });
      return names.map((name) => {
        const directory = name.endsWith("/");
        return {
          name: name.replace(/\/$/, ""),
          isDirectory: () => directory,
          isFile: () => !directory,
        };
      });
    },
    async readFile(file) {
      const text = files[file];
      if (text === undefined) throw Object.assign(new Error(`ENOENT: ${file}`), { code: "ENOENT" });
      return text;
    },
  };
}

/** The head of a SKILL.md that carries a description in its front matter. */
export function skillMd(description: string): string {
  return ["---", "name: whatever", `description: ${description}`, "---"].join("\n");
}
