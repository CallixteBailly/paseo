import { describe, expect, it } from "vitest";
import { revealCommand, revealFolder } from "./project-reveal.js";

describe("revealFolder", () => {
  it("reveal opens the folder by the command of the platform", async () => {
    const run = async (_file: string, _args: string[]): Promise<void> => void 0;
    expect(revealCommand({ path: "/tmp/p1", platform: "darwin" })).toEqual({
      file: "open",
      args: ["-R", "/tmp/p1"],
    });
    expect(revealCommand({ path: "C:\\dev\\p1", platform: "win32" })).toEqual({
      file: "explorer.exe",
      args: ["/select,C:\\dev\\p1"],
    });
    expect(revealCommand({ path: "/home/user/p1", platform: "linux" })).toEqual({
      file: "xdg-open",
      args: ["/home/user"],
    });
    // The runner receives an argument array, never a string for a shell.
    const runned: Array<[string, string[]]> = [];
    await revealFolder({
      path: "/tmp/p1",
      exists: true,
      platform: "darwin",
      run: async (file, args) => {
        runned.push([file, args]);
      },
    });
    expect(runned).toEqual([["open", ["-R", "/tmp/p1"]]]);
    await expect(
      revealFolder({ path: "/tmp/p1", exists: true, platform: "darwin", run }),
    ).resolves.toBeUndefined();
  });

  it("a folder that is gone is not shown", async () => {
    await expect(
      revealFolder({
        path: "/tmp/gone",
        exists: false,
        platform: "darwin",
        run: async () => {
          throw new Error("The file manager ran for a folder that is gone");
        },
      }),
    ).rejects.toThrow("The folder does not exist");
  });

  it("a command that fails throws", async () => {
    await expect(
      revealFolder({
        path: "/tmp/p1",
        exists: true,
        platform: "linux",
        run: async () => {
          throw new Error("xdg-open: not found");
        },
      }),
    ).rejects.toThrow("xdg-open: not found");
  });
});
