import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The folder of the Slime under the home of the daemon: where the agent of the Slime works, and
 * where its memory lives. The three files are written once and never overwritten after: they are
 * the owner's to edit, and the memory must survive everything the daemon does.
 */

export const SLIME_HOME_DIR_NAME = "slime";

export interface SlimeHomePaths {
  /** The folder the agent of the Slime works in. */
  dir: string;
  agentsMd: string;
  claudeMd: string;
  memoryMd: string;
}

export function slimeHomePaths(paseoHome: string): SlimeHomePaths {
  const dir = path.join(paseoHome, SLIME_HOME_DIR_NAME);
  return {
    dir,
    agentsMd: path.join(dir, "AGENTS.md"),
    claudeMd: path.join(dir, "CLAUDE.md"),
    memoryMd: path.join(dir, "MEMORY.md"),
  };
}

const AGENTS_MD_TEXT = `This folder is the home of the Slime, the assistant of the owner of this paseo daemon. The daemon creates it; after that the files in it belong to the Slime and to the owner, and nothing rewrites them.

At the start of every reply, the Slime reads MEMORY.md in this folder. Whatever it must not forget about the owner, their projects and their preferences goes there, in short lines.
`;

const CLAUDE_MD_TEXT = "@AGENTS.md\n";

const MEMORY_MD_TEXT = `# Memory of the Slime

## What the owner told me
`;

/** Writes the file only when nothing stands there yet: a file already present keeps its content. */
async function writeWhenAbsent(file: string, text: string): Promise<void> {
  try {
    // "wx" refuses to truncate a file that exists, whatever any read said before.
    await writeFile(file, text, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
}

/** Creates the folder and the three files when absent, and returns the folder. Never rewrites. */
export async function ensureSlimeHome(paseoHome: string): Promise<string> {
  const paths = slimeHomePaths(paseoHome);
  await mkdir(paths.dir, { recursive: true });
  await writeWhenAbsent(paths.agentsMd, AGENTS_MD_TEXT);
  await writeWhenAbsent(paths.claudeMd, CLAUDE_MD_TEXT);
  await writeWhenAbsent(paths.memoryMd, MEMORY_MD_TEXT);
  return paths.dir;
}
