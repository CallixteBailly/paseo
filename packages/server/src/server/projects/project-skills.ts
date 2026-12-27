import { homedir } from "node:os";
import { join } from "node:path";
import { ProjectInspectionSkillSchema } from "@getpaseo/protocol/projects/types";
import type { z } from "zod";

/**
 * The skills a folder declares: the folders of a project (`<root>/.agents/skills`,
 * `<root>/.claude/skills`) and the ones of its user (`~/.agents/skills`). A folder that holds a
 * `SKILL.md` is a skill. Async fs only, and the fs is injected: a test keeps the tree in memory.
 */

/** A skill read in the folder of a project or in the folder of the user. */
export type ProjectInspectionSkill = z.infer<typeof ProjectInspectionSkillSchema>;

/** The fs `readProjectSkills` works through; `fs/promises` satisfies it as it is. */
export interface ProjectSkillsFs {
  readdir(
    path: string,
    options: { withFileTypes: true },
  ): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
}

export interface ReadProjectSkillsInput {
  /** The root of the project whose folder is read. */
  root: string;
  /** The home of the user, where `~/.agents/skills` stands. */
  home: string;
  fs: ProjectSkillsFs;
}

/** Skills a folder of skills may give, at the most. */
export const PROJECT_SKILLS_MAX = 60;

/** The name of the file that marks a folder of skills as one. */
const SKILL_FILE = "SKILL.md";

/** The folders the skills are read from, and the name the inspection gives each one. */
const SKILL_FOLDERS = [".agents/skills", ".claude/skills", "~/.agents/skills"] as const;

/**
 * The front matter of a SKILL.md, read the way an agent reads it: a field and its indented
 * continuation lines, folded into one line. Null when the file opens with no front matter.
 */
function frontMatter(text: string): Map<string, string> {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return new Map();
  const fields = new Map<string, string>();
  let current: string | null = null;
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") break;
    const field = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (field) {
      current = field[1] ?? null;
      if (current) fields.set(current, (field[2] ?? "").trim());
      continue;
    }
    // A description written over several indented lines is read as one sentence.
    if (current && /^\s+\S/.test(line)) {
      fields.set(current, `${fields.get(current) ?? ""} ${line.trim()}`.trim());
    } else if (!line.trim()) {
      continue;
    } else {
      current = null;
    }
  }
  return fields;
}

/** A skill as the folder declares it, or null when the folder holds no SKILL.md that opens. */
async function readSkillFolder(
  folder: string,
  path: string,
  fs: ProjectSkillsFs,
): Promise<ProjectInspectionSkill | null> {
  let entries;
  try {
    entries = await fs.readdir(path, { withFileTypes: true });
  } catch {
    return null;
  }
  if (!entries.some((entry) => entry.isFile() && entry.name === SKILL_FILE)) {
    return null;
  }
  const skillFile = join(path, SKILL_FILE);
  let description: string | null = null;
  try {
    const fields = frontMatter(await fs.readFile(skillFile, "utf8"));
    const given = fields.get("description")?.replace(/\s+/g, " ").trim() ?? "";
    description = given || null;
  } catch {
    // A SKILL.md that cannot be read names a skill without a description.
  }
  return { name: path.split("/").at(-1) ?? "", description, folder, path };
}

/**
 * The skills of a project and of its user, in the order the folders are read and, within a folder,
 * the order the folder lists them. A folder that is not there gives nothing and never throws.
 */
export async function readProjectSkills(
  input: ReadProjectSkillsInput,
): Promise<ProjectInspectionSkill[]> {
  const roots: readonly string[] = [
    join(input.root, ".agents/skills"),
    join(input.root, ".claude/skills"),
    join(input.home, ".agents/skills"),
  ];
  const skills: ProjectInspectionSkill[] = [];
  for (const [index, root] of roots.entries()) {
    let entries;
    try {
      entries = await input.fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (skills.length >= PROJECT_SKILLS_MAX) return skills;
      if (!entry.isDirectory()) continue;
      const folder = SKILL_FOLDERS[index] ?? ".agents/skills";
      const skill = await readSkillFolder(folder, join(root, entry.name), input.fs);
      if (skill) skills.push(skill);
    }
  }
  return skills;
}

/** The home of the user, as the service reads the skills of `~/.agents/skills`. */
export function defaultHome(): string {
  return homedir();
}
