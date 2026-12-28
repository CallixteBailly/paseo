import { basename } from "node:path";
import { areEquivalentPaths } from "../../utils/path.js";

/**
 * The projects a folder tree declares: a walk over the root that names every folder holding a
 * marker of a project. The walk reads the folder only: it never creates a project, never writes
 * one, and never bumps what the daemon keeps. Async fs only, and the fs is injected.
 */

/** A file or folder whose presence says "a project lives here". */
export const PROJECT_MARKERS = [
  ".git",
  "package.json",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
  "Gemfile",
  "composer.json",
  "mix.exs",
  "build.gradle",
  "pom.xml",
  "pubspec.yaml",
  "Package.swift",
  "deno.json",
  "bun.lock",
] as const;

/** Entries the walk visits, at the most: a folder that holds more is left where it stands. */
export const DETECT_ENTRIES_MAX = 400;

/** A directory read that streams its entries, so the walk can stop at the budget. */
export interface DetectFs {
  opendir(
    path: string,
    options?: { bufferSize?: number },
  ): Promise<
    AsyncIterable<{
      name: string;
      isDirectory(): boolean;
      isSymbolicLink?(): boolean;
      isFile(): boolean;
    }> & { close(): Promise<void> }
  >;
}

export interface DetectProjectsInput {
  rootPath: string;
  fs: DetectFs;
  /** The roots of the active projects of the daemon, for `known`. */
  knownRoots: readonly string[];
}

export interface DetectedFolder {
  path: string;
  name: string;
  markers: string[];
  known: boolean;
}

/** What a build, a dependency or a tool of development leaves in a folder: nothing of a project stands there. */
const SKIPPED_DIRECTORIES = new Set(["node_modules"]);

/** The markers of one folder, by its entries. */
function markersOf(
  entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>,
): string[] {
  const markers: string[] = [];
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      (entry.name === ".git" || entry.name === "build.gradle" || entry.name === "mix.exs")
    ) {
      markers.push(entry.name);
    } else if (entry.isFile()) {
      if (
        (PROJECT_MARKERS as readonly string[]).includes(entry.name) ||
        entry.name.endsWith(".sln")
      ) {
        markers.push(entry.name.endsWith(".sln") ? "*.sln" : entry.name);
      }
    }
  }
  return markers;
}

/**
 * The folders of the tree that declare a project, breadth first, the root itself first. The walk
 * never descends into `node_modules`, into a hidden folder (the tools' state and the internals of
 * `.git` stand there), or through a symbolic link. It visits four hundred entries at the most and
 * says `truncated` when it stopped early.
 */
export async function detectProjects(
  input: DetectProjectsInput,
): Promise<{ projects: DetectedFolder[]; truncated: boolean }> {
  const projects: DetectedFolder[] = [];
  let visited = 0;
  let truncated = false;
  const queue: Array<{ path: string; depth: number }> = [{ path: input.rootPath, depth: 0 }];
  while (queue.length > 0) {
    if (visited >= DETECT_ENTRIES_MAX) {
      truncated = true;
      break;
    }
    const current = queue.shift()!;
    // The folder is streamed, so a folder bigger than the budget stops the walk at the budget.
    let entries;
    try {
      entries = await input.fs.opendir(current.path);
    } catch {
      continue;
    }
    const collected: Array<{
      name: string;
      isDirectory(): boolean;
      isSymbolicLink?(): boolean;
      isFile(): boolean;
    }> = [];
    try {
      for await (const entry of entries) {
        visited += 1;
        if (visited > DETECT_ENTRIES_MAX) {
          truncated = true;
          break;
        }
        collected.push(entry);
      }
    } catch {
      // A folder that fails mid-walk keeps what was read.
    }
    await entries.close().catch(() => undefined);
    // The markers are read from what was collected, even when the budget stopped the read.
    const markers = markersOf(collected);
    if (markers.length > 0) {
      // basename, not a split of the path: a root with a trailing piece stays whole.
      projects.push({
        path: current.path,
        name: basename(current.path),
        markers,
        known: input.knownRoots.some((root) => areEquivalentPaths(root, current.path)),
      });
    }
    if (truncated) break;
    for (const entry of collected) {
      // A link leads outside the folder, or around: it is never followed.
      if (!entry.isDirectory() || (entry.isSymbolicLink?.() ?? false)) continue;
      if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      // Twelve folders down is deep enough for a project: deeper stays where it stands.
      if (current.depth >= 12) {
        truncated = true;
        continue;
      }
      queue.push({ path: `${current.path}/${entry.name}`, depth: current.depth + 1 });
    }
  }
  return { projects, truncated };
}
