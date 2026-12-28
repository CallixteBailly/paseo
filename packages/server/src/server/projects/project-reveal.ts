import { dirname } from "node:path";

/**
 * The folder of a project shown in the file manager of the platform. The command is built from an
 * argument array and never from a string handed to a shell, and the runner is injected: a test
 * keeps the commands, the host runs them with `execFile`.
 */

export interface RevealFolderInput {
  /** The folder of the project, as its record keeps it. */
  path: string;
  /** Whether the folder still exists. */
  exists: boolean;
  platform: NodeJS.Platform | string;
  /** Runs the command with an argument array; rejects when the command failed. */
  run: (file: string, args: string[]) => Promise<void>;
}

/**
 * The command of the platform: darwin reveals the folder, Windows selects it, everything else opens
 * the folder that holds it.
 */
export function revealCommand(input: Pick<RevealFolderInput, "path" | "platform">): {
  file: string;
  args: string[];
} {
  if (input.platform === "darwin") return { file: "open", args: ["-R", input.path] };
  if (input.platform === "win32") return { file: "explorer.exe", args: ["/select," + input.path] };
  return { file: "xdg-open", args: [dirname(input.path)] };
}

/**
 * Shows the folder of the project. The caller answered `existed` false when the folder is gone:
 * nothing is shown and nothing runs. A command that fails throws, so the session answers its rpc
 * error; a started one is success.
 */
export async function revealFolder(input: RevealFolderInput): Promise<void> {
  if (!input.exists) {
    throw Object.assign(new Error(`The folder does not exist: ${input.path}`), {
      name: "ProjectFolderMissingError",
    });
  }
  const command = revealCommand(input);
  await input.run(command.file, command.args);
}
