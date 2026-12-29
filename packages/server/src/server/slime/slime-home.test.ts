import { describe, expect, test } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { ensureSlimeHome, slimeHomePaths } from "./slime-home.js";

describe("the home of the Slime", () => {
  test("one call creates the folder and its three files", async () => {
    const paseoHome = await createTempDir("slime-home-");
    const dir = await ensureSlimeHome(paseoHome);
    expect(dir).toBe(path.join(paseoHome, "slime"));

    const agentsMd = await readFile(path.join(dir, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("home of the Slime");
    expect(agentsMd).toContain("MEMORY.md");
    const claudeMd = await readFile(path.join(dir, "CLAUDE.md"), "utf8");
    expect(claudeMd).toBe("@AGENTS.md\n");
    const memoryMd = await readFile(path.join(dir, "MEMORY.md"), "utf8");
    expect(memoryMd).toContain("# Memory of the Slime");
    expect(memoryMd).toContain("## What the owner told me");
  });

  test("a file already there keeps its content, and a second call writes nothing", async () => {
    const paseoHome = await createTempDir("slime-home-");
    const paths = slimeHomePaths(paseoHome);
    await ensureSlimeHome(paseoHome);

    // The owner edits his files: neither the folder nor a later call may bring the originals back.
    const editedMemory = "# My own memory\n\nNothing to forget yet.\n";
    const editedAgents = "My own instructions.\n";
    await writeFile(paths.memoryMd, editedMemory, "utf8");
    await writeFile(paths.agentsMd, editedAgents, "utf8");

    const dirAgain = await ensureSlimeHome(paseoHome);
    expect(dirAgain).toBe(paths.dir);
    expect(await readFile(paths.memoryMd, "utf8")).toBe(editedMemory);
    expect(await readFile(paths.agentsMd, "utf8")).toBe(editedAgents);
    expect(await readFile(paths.claudeMd, "utf8")).toBe("@AGENTS.md\n");
  });

  test("a folder that vanished entirely comes back whole", async () => {
    const paseoHome = await createTempDir("slime-home-");
    await ensureSlimeHome(paseoHome);
    // The owner removed the whole folder: the next call builds it again from nothing.
    await removeTempDir(slimeHomePaths(paseoHome).dir);
    await ensureSlimeHome(paseoHome);
    const dir = slimeHomePaths(paseoHome).dir;
    expect(await readFile(path.join(dir, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    const memoryMd = await readFile(path.join(dir, "MEMORY.md"), "utf8");
    expect(memoryMd).toContain("## What the owner told me");
    expect(await readFile(path.join(dir, "AGENTS.md"), "utf8")).toContain("home of the Slime");
  });
});
