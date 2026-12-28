import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { join, resolve } from "node:path";
import type { RoutineLinkCheck, RoutineProposal } from "@getpaseo/protocol/routines/types";
import { isPathInsideRoot } from "../../utils/path.js";
import { writeJsonFileAtomic, writeFileAtomic } from "../atomic-file.js";

/**
 * The files of a routine: `routines/<scheduleId>/index.html` (the page), `runs/<runId>.html` (the
 * page of one run), and `proposals.json` beside them; what the checks of the links read lives in
 * `routines/links.json`, kept thirty days. Every write is atomic and asynchronous, and an id that
 * could leave the folder is refused.
 */

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const LINKS_FILE = "links.json";
/** How long a check of the links stays in links.json. */
export const LINK_HISTORY_MS = 30 * 24 * 60 * 60 * 1000;

export interface RoutineLinkRecord extends RoutineLinkCheck {
  /** When the record goes out of links.json. */
  expiresAt: string;
}

function assertId(id: string, label: string): string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new Error(`Invalid routine ${label}: ${JSON.stringify(id)}`);
  }
  return id;
}

export class RoutineStore {
  private readonly resolvedRoutinesRoot: string;

  constructor(paseoHome: string) {
    this.resolvedRoutinesRoot = resolve(paseoHome, "routines");
  }

  private dirOf(scheduleId: string): string {
    const id = assertId(scheduleId, "schedule id");
    const dir = join(this.resolvedRoutinesRoot, id);
    const resolved = resolve(dir);
    if (!isPathInsideRoot(this.resolvedRoutinesRoot, resolved)) {
      throw new Error(`Invalid routine schedule id: ${JSON.stringify(scheduleId)}`);
    }
    return dir;
  }

  private pathOf(scheduleId: string, relative: string): string {
    const dir = this.dirOf(scheduleId);
    const filePath = resolve(dir, relative);
    if (!isPathInsideRoot(dir, filePath)) {
      throw new Error(`Invalid routine path: ${JSON.stringify(relative)}`);
    }
    return filePath;
  }

  indexPath(scheduleId: string): string {
    return this.pathOf(scheduleId, "index.html");
  }

  runPagePath(scheduleId: string, runId: string): string {
    assertId(runId, "run id");
    return this.pathOf(scheduleId, join("runs", `${runId}.html`));
  }

  proposalsPath(scheduleId: string): string {
    return this.pathOf(scheduleId, "proposals.json");
  }

  private linksPath(): string {
    const filePath = resolve(this.resolvedRoutinesRoot, LINKS_FILE);
    if (!isPathInsideRoot(this.resolvedRoutinesRoot, filePath)) {
      throw new Error("Invalid links path");
    }
    return filePath;
  }

  /** Two checks finishing together must not lose one: the writes of links.json are serialised. */
  private linksWrite: Promise<unknown> = Promise.resolve();

  /**
   * A read, a merge and a write of links.json in one serialised section: the record that lands
   * carries the checks of the others, and an expired record leaves on the way.
   */
  async updateLinks(
    mutator: (
      records: Record<string, RoutineLinkRecord>,
    ) => Record<string, RoutineLinkRecord> | Promise<Record<string, RoutineLinkRecord>>,
  ): Promise<void> {
    // Already inside the serialised section: the write must not queue again (writeLinks
    // chains on linksWrite, which this section holds), or the two wait for each other.
    const write = this.linksWrite.then(async () => {
      const current = await this.readLinks();
      await mkdir(this.resolvedRoutinesRoot, { recursive: true });
      await writeJsonFileAtomic(this.linksPath(), await mutator(current));
      return undefined;
    });
    this.linksWrite = write.catch(() => undefined);
    await write;
  }

  async readProposals(scheduleId: string): Promise<RoutineProposal[]> {
    let content: string;
    try {
      content = await readFile(this.proposalsPath(scheduleId), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(content);
      return Array.isArray(parsed) ? (parsed as RoutineProposal[]) : [];
    } catch {
      return [];
    }
  }

  async writeProposals(scheduleId: string, proposals: RoutineProposal[]): Promise<void> {
    const dir = this.dirOf(scheduleId);
    await mkdir(dir, { recursive: true });
    await writeJsonFileAtomic(this.proposalsPath(scheduleId), proposals);
  }

  /**
   * A read-modify-write of proposals.json, serialised per task: a merge and a decision finishing
   * together must not lose one.
   */
  async updateProposals(
    scheduleId: string,
    mutator: (proposals: RoutineProposal[]) => RoutineProposal[] | Promise<RoutineProposal[]>,
  ): Promise<RoutineProposal[]> {
    const write = this.proposalsWrite.then(async () => {
      const current = await this.readProposals(scheduleId);
      const next = await mutator(current);
      await this.writeProposals(scheduleId, next);
      return next;
    });
    this.proposalsWrite = write.catch(() => undefined);
    return await write;
  }

  /** Two merges or decisions finishing together must not lose one. */
  private proposalsWrite: Promise<unknown> = Promise.resolve();

  async readLinks(): Promise<Record<string, RoutineLinkRecord>> {
    let content: string;
    try {
      content = await readFile(this.linksPath(), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {};
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return {};
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    // A record past its thirty days leaves the file: the reads prune it.
    const now = Date.now();
    const records: Record<string, RoutineLinkRecord> = {};
    for (const [scheduleId, record] of Object.entries(
      parsed as Record<string, RoutineLinkRecord>,
    )) {
      if (record && new Date(record.expiresAt).getTime() > now) {
        records[scheduleId] = record;
      }
    }
    return records;
  }

  async writeLinks(records: Record<string, RoutineLinkRecord>): Promise<void> {
    const write = this.linksWrite.then(async () => {
      await mkdir(this.resolvedRoutinesRoot, { recursive: true });
      await writeJsonFileAtomic(this.linksPath(), records);
      return undefined;
    });
    this.linksWrite = write.catch(() => undefined);
    await write;
  }

  async pageWritten(scheduleId: string): Promise<boolean> {
    try {
      await readFile(this.indexPath(scheduleId));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  async readRunPage(scheduleId: string, runId: string): Promise<string | null> {
    try {
      return await readFile(this.runPagePath(scheduleId, runId), "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async writePage(scheduleId: string, html: string): Promise<void> {
    const dir = this.dirOf(scheduleId);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(this.indexPath(scheduleId), html);
  }

  async writeRunPage(scheduleId: string, runId: string, html: string): Promise<void> {
    const dir = this.dirOf(scheduleId);
    await mkdir(join(dir, "runs"), { recursive: true });
    await writeFileAtomic(this.runPagePath(scheduleId, runId), html);
  }

  /**
   * Deletes the pages of the runs that are not kept: the pages of the last thirty runs, as the
   * reports are kept on the runs themselves.
   */
  async pruneRunPages(scheduleId: string, keepRunIds: readonly string[]): Promise<void> {
    const dir = this.dirOf(scheduleId);
    const runsDir = join(dir, "runs");
    let entries: Dirent[];
    try {
      entries = await readdir(runsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
    const keep = new Set(keepRunIds);
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".html")) {
        continue;
      }
      const runId = entry.name.slice(0, -".html".length);
      if (!keep.has(runId)) {
        await rm(join(runsDir, entry.name), { force: true });
      }
    }
  }
}
