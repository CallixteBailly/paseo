import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

import dns from "node:dns";
import { opendir, readFile, readdir, realpath, stat } from "node:fs/promises";
import { open as openFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { homedir } from "node:os";
import { join } from "node:path";
import { getCurrentBranch } from "../../utils/checkout-git.js";
import { buildJournal } from "./project-journal.js";
import { buildInspection } from "./project-inspection.js";
import { detectProjects } from "./project-detection.js";
import { revealFolder } from "./project-reveal.js";
import { buildOverview } from "./project-overview.js";
import { LSOF_BOUND_MS, listListeningServers, parseParents } from "./project-servers.js";
import {
  FOUND_ASK_BOUND_MS,
  pinnedDispatcherFor,
  readFoundAddresses,
} from "./project-found-addresses.js";
import type {
  DetectedProject,
  ProjectFoundAddress,
  ProjectInspection,
  ProjectJournal,
  ProjectLink,
  ProjectListItem,
  ProjectListenings,
  ProjectOrderPreview,
} from "@getpaseo/protocol/projects/types";
import { PROJECT_LINK_LABEL_MAX, PROJECT_LINKS_MAX } from "@getpaseo/protocol/projects/types";
import {
  PROJECT_SETTINGS_LIMITS,
  ProjectSkillScopeSchema,
  emptyProjectSettings,
  type ProjectNote,
  type ProjectSettings,
  type ProjectSettingsPatch,
  type ProjectSettingsRefusal,
  type ProjectSkillScope,
} from "@getpaseo/protocol/projects/settings-schema";
import {
  addressGivesAwayKey,
  givesAwayKey,
  givesAwaySecret,
  isSafeNote,
  isValidBranchName,
  isWebAddress,
} from "@getpaseo/protocol/projects/guards";
import { isValidAgentProvider } from "@getpaseo/protocol/provider-manifest";
import type pino from "pino";
import { isRefusableRecord } from "./project-found-addresses.js";
import { areEquivalentPaths, isPathInsideRoot } from "../../utils/path.js";
import type {
  ProjectRegistry,
  PersistedProjectRecord,
  WorkspaceRegistry,
} from "../workspace-registry.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { ScheduleService } from "../schedule/service.js";
import type {
  ProjectFolderSkillScope,
  ProjectNotesAddResult,
  ProjectNotesRemoveResult,
  ProjectRevealed,
  ProjectRefusal,
  ProjectSettingsPatchResult,
  ProjectSkillsConfigureResult,
  ProjectsSessionService,
} from "../session/projects/projects-session.js";
import { briefOf, buildOrder } from "./project-briefing.js";
import {
  readProjectSkills,
  type ProjectInspectionSkill,
  type ProjectSkillsFs,
} from "./project-skills.js";
import { frameworksOfPackageJson, scopeFromFrameworks } from "./scope-from-folder.js";
import { PROJECT_INSPECTION_MAX } from "./project-inspection.js";
import type { ProjectStore } from "./project-store.js";

export interface ProjectServiceOptions {
  /** Keeps the configuration and the notes of every project. */
  store: ProjectStore;
  projectRegistry: ProjectRegistry;
  /** Where the workspaces stand: the project of a folder is resolved through it. */
  workspaceRegistry: WorkspaceRegistry;
  logger: pino.Logger;
  /** The routines bound to a project are the reports on its card. */
  scheduleService: ScheduleService;
  /** The agents of its workspaces answer the overview, the journal and the inspection. */
  agentStorage: AgentStorage;
  /** The moment of a change, in ISO; the clock of the host unless a test gives its own. */
  now?: () => string;
  /** The fs the skills of a folder are read through; the host fs unless a test gives its own. */
  skillsFs?: ProjectSkillsFs;
  /** The home of the user, where `~/.agents/skills` stands. */
  home?: string;
  /** HEADs an address within the bound; the host fetch unless a test gives its own. */
  fetchImpl?: typeof fetch;
  /** Resolves a host to its records; the system resolver unless a test gives its own. */
  resolveHost?: (hostname: string) => Promise<string[]>;
  /** Runs a command with an argument array within a bound; exec unless a test gives its own. */
  runCommand?: (file: string, args: string[], boundMs: number) => Promise<{ stdout: string }>;
  /** The parent of each process; `ps` unless a test gives its own. */
  readParents?: () => Promise<ReadonlyMap<number, number>>;
  /** The platform the reveal command is built for; the host unless a test gives its own. */
  platform?: NodeJS.Platform;
  /** Reads at `limit` characters at the most; a bounded host read unless a test gives its own. */
  readManifest?: (path: string, limit: number) => Promise<string>;
  /** How long the resolution of a host may take, at the most; five seconds, bounded for tests. */
  resolveBoundMs?: number;
  /** Builds the agent that pins the validated records; the real undici agent unless a test gives its own. */
  agentFactory?: (records: readonly string[]) => { close(): Promise<void> };
}

/** A bounded host read of a manifest: the whole file is never read. */
async function openFileBounded(path: string, limit: number): Promise<string> {
  const handle = await openFile(path, "r");
  if (!handle) return "";
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** One bounded read of a command, with an argument array and no shell. */
const execFileBoundedStdout = async (
  file: string,
  args: string[],
  boundMs: number,
): Promise<{ stdout: string }> => {
  const answer = await promisify(execFile)(file, args, {
    timeout: boundMs,
    encoding: "utf8",
    windowsHide: true,
  });
  return { stdout: answer.stdout };
};

function refuse(reason: ProjectSettingsRefusal, detail: string): ProjectRefusal {
  return { reason, detail };
}

const UNKNOWN_PROJECT: ProjectRefusal = {
  reason: "unknown_project",
  detail: "No project carries that id.",
};

/** Names a skill folder, a skill or an exclusion: never empty, never twice. */
function areDistinctNames(values: readonly string[]): boolean {
  return values.every((value) => value.trim().length > 0) && new Set(values).size === values.length;
}

function reviewScope(scope: ProjectSkillScope): ProjectRefusal | null {
  if (
    !areDistinctNames(scope.sources) ||
    !areDistinctNames(scope.skills) ||
    !areDistinctNames(scope.excluded)
  ) {
    return refuse("invalid_scope", "A source, a skill or an exclusion is empty or named twice.");
  }
  if (!ProjectSkillScopeSchema.safeParse(scope).success) {
    return refuse("invalid_scope", "The skill scope does not fit its limits.");
  }
  for (const { skill, note } of scope.notes) {
    if (skill.trim().length === 0 || !isSafeNote(note)) {
      return refuse(
        "note_refused",
        "A note of a skill gives away a key or is an order in disguise.",
      );
    }
  }
  return null;
}

function reviewLinks(links: readonly ProjectLink[]): ProjectRefusal | null {
  if (links.length > PROJECT_LINKS_MAX) {
    return refuse("invalid_links", `A project keeps ${PROJECT_LINKS_MAX} addresses at the most.`);
  }
  const ids = new Set<string>();
  for (const link of links) {
    const label = link.label.trim();
    if (!isWebAddress(link.url) || label.length === 0 || label.length > PROJECT_LINK_LABEL_MAX) {
      return refuse(
        "invalid_links",
        "An address is not a web address, or its name is empty or too long.",
      );
    }
    if (addressGivesAwayKey(link.url)) {
      return refuse("invalid_links", "An address carries a key.");
    }
    if (ids.has(link.id)) {
      return refuse("invalid_links", "Two addresses carry the same id.");
    }
    ids.add(link.id);
  }
  return null;
}

/** An address kept without an id, or with the id of one kept before it, gets an id of its own. */
function withOwnIds(links: readonly ProjectLink[]): ProjectLink[] {
  const seen = new Set<string>();
  const result: ProjectLink[] = [];
  for (const link of links) {
    const own = link.id.trim().length > 0 && !seen.has(link.id);
    const kept = own ? link : { ...link, id: randomUUID() };
    seen.add(kept.id);
    result.push(kept);
  }
  return result;
}

/**
 * The projects as their owner sees them: what runs there, where they open, what they tell their
 * agents. Each method is the body of one request of `ProjectsSession`.
 */
export class ProjectService implements ProjectsSessionService {
  private readonly store: ProjectStore;
  private readonly projectRegistry: ProjectRegistry;
  private readonly workspaceRegistry: WorkspaceRegistry;
  private readonly scheduleService: ScheduleService;
  private readonly agentStorage: AgentStorage;
  private readonly logger: pino.Logger;
  private readonly now: () => string;
  private readonly skillsFs: ProjectSkillsFs;
  private readonly home: string;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveHostImpl: (hostname: string) => Promise<string[]>;
  private readonly runCommand: (
    file: string,
    args: string[],
    boundMs: number,
  ) => Promise<{ stdout: string }>;
  private readonly readParents: () => Promise<ReadonlyMap<number, number>>;
  private readonly platform: NodeJS.Platform;
  private readonly readManifest: (path: string, limit: number) => Promise<string>;
  /** How long the resolution of a host may take, at the most. */
  private readonly resolveBoundMs: number;
  private readonly agentFactory: (records: readonly string[]) => { close(): Promise<void> };
  /** One answer per project, keyed by id and root, kept one minute; the promise stays in flight. */
  private foundEntries: Map<
    string,
    { root: string; untilMs: number; promise: Promise<ProjectFoundAddress[]> }
  > = new Map();
  /** The servers of the machine, one read kept one minute; the promise stays in flight. */
  private serversEntry: {
    untilMs: number;
    promise: Promise<{ servers: ProjectListenings["servers"]; helpersNote: string | null }>;
  } | null = null;

  constructor(options: ProjectServiceOptions) {
    this.store = options.store;
    this.projectRegistry = options.projectRegistry;
    this.workspaceRegistry = options.workspaceRegistry;
    this.scheduleService = options.scheduleService;
    this.agentStorage = options.agentStorage;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
    this.skillsFs = options.skillsFs ?? { readdir, readFile };
    this.home = options.home ?? homedir();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.resolveHostImpl =
      options.resolveHost ??
      (async (hostname) => {
        try {
          return (await dns.promises.lookup(hostname, { all: true, verbatim: true })).map(
            (record) => record.address,
          );
        } catch {
          return [];
        }
      });
    this.runCommand = options.runCommand ?? execFileBoundedStdout;
    this.readParents =
      options.readParents ??
      (async () => {
        const answer = await execFileBoundedStdout("ps", ["-axo", "pid=,ppid="], LSOF_BOUND_MS);
        return parseParents(answer.stdout);
      });
    this.platform = options.platform ?? process.platform;
    this.readManifest = options.readManifest ?? openFileBounded;
    // The bound of the resolution: the same five seconds the HEAD is given, unless a test bounds
    // it shorter to watch the answer arrive without the fetch.
    this.resolveBoundMs = options.resolveBoundMs ?? FOUND_ASK_BOUND_MS;
    this.agentFactory = options.agentFactory ?? ((records) => pinnedDispatcherFor(records));
  }

  /** The records of a host, bounded at five seconds; the race's timer is cleared when it settles. */
  private async boundedResolve(hostname: string): Promise<string[]> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.resolveHostImpl(hostname),
        new Promise<string[]>((resolve) => {
          timer = setTimeout(() => resolve([]), this.resolveBoundMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether a folder exists: one stat, never a whole listing. */
  private async folderExists(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  }

  /** The branch a folder is on, or null: a folder that is not a repository answers null. */
  private async branchOf(rootPath: string): Promise<string | null> {
    try {
      return await getCurrentBranch(rootPath);
    } catch {
      return null;
    }
  }

  /**
   * The listenings of every project: the servers that listen and the addresses the folders
   * declare, per project, kept one minute, the promise left in flight so two callers share one
   * computation. A failure of either is a warning, never a broken overview: a project without
   * servers and without addresses is a valid answer.
   */
  private async listeningsOnce(): Promise<ProjectListenings> {
    const nowMs = new Date(this.now()).getTime();
    const projects = (await this.projectRegistry.list()).filter((project) => !project.archivedAt);
    const serversAnswer = await this.ensureServers(nowMs);
    const found: ProjectListenings["found"] = {};
    const activeIds = new Set(projects.map((project) => project.projectId));
    // The projects are read four at a time: a resolver that hangs costs one bound per wave.
    let next = 0;
    const readers = Array.from({ length: Math.min(4, projects.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= projects.length) return;
        const project = projects[index]!;
        found[project.projectId] = await this.ensureFound(
          project.projectId,
          project.rootPath,
          nowMs,
        );
      }
    });
    await Promise.all(readers);
    // A project that went away takes its cache entry with it.
    for (const projectId of this.foundEntries.keys()) {
      if (!activeIds.has(projectId)) this.foundEntries.delete(projectId);
    }
    return { servers: serversAnswer.servers, found, helpersNote: serversAnswer.helpersNote };
  }

  /** The servers of the machine, one read kept one minute; the promise stays shared. */
  private ensureServers(nowMs: number): Promise<{
    servers: ProjectListenings["servers"];
    helpersNote: string | null;
  }> {
    const entry = this.serversEntry;
    if (entry && nowMs < entry.untilMs) return entry.promise;
    const promise = this.readServers().catch((error) => {
      this.logger.warn({ err: error }, "The listening servers of the projects could not be read");
      this.serversEntry = null;
      return { servers: {} as ProjectListenings["servers"], helpersNote: null };
    });
    this.serversEntry = { untilMs: nowMs + 60_000, promise };
    return promise;
  }

  /** The addresses of one folder, keyed by id and root, dropped when the folder went away. */
  private ensureFound(
    projectId: string,
    root: string,
    nowMs: number,
  ): Promise<ProjectFoundAddress[]> {
    const entry = this.foundEntries.get(projectId);
    if (entry && entry.root === root && nowMs < entry.untilMs) return entry.promise;
    this.foundEntries.delete(projectId);
    const promise = this.readFound(root).catch((error) => {
      this.logger.warn({ err: error, projectId }, "The addresses of the project could not be read");
      if (this.foundEntries.get(projectId)?.promise === promise)
        this.foundEntries.delete(projectId);
      return [] as ProjectFoundAddress[];
    });
    this.foundEntries.set(projectId, { root, untilMs: nowMs + 60_000, promise });
    return promise;
  }

  /** One folder read: its addresses, six at the most, one HEAD for the whole folder. */
  private async readFound(root: string): Promise<ProjectFoundAddress[]> {
    return readFoundAddresses({
      root,
      fs: {
        readdir: (folder, options) => this.skillsFs.readdir(folder, options),
        readFile: (file, limit) => this.readManifest(file, limit),
      },
      ask: async (url) => {
        try {
          const parsed = new URL(url);
          // The records are resolved once here; the dispatcher pins the ask to exactly these, so
          // a second resolution inside undici can never land on a private address (RE16).
          // The resolution is bounded at five seconds like the HEAD: a slow resolver holds the
          // ask no longer than the request itself would.
          const records = await this.boundedResolve(parsed.hostname);
          const usable = records.filter((record) => !isRefusableRecord(record));
          if (usable.length === 0) return false;
          const dispatcher = this.agentFactory(usable);
          try {
            // `dispatcher` is undici's own extension of RequestInit; the cast keeps the global
            // fetch type while the request is pinned to the validated address.
            const response = await this.fetchImpl(url, {
              method: "HEAD",
              redirect: "manual",
              dispatcher,
              signal: AbortSignal.timeout(FOUND_ASK_BOUND_MS),
              headers: { "user-agent": "paseo" },
            } as RequestInit);
            return response.status >= 200 && response.status < 300;
          } finally {
            await dispatcher.close().catch(() => undefined);
          }
        } catch {
          return false;
        }
      },
      resolveHost: (hostname) => this.boundedResolve(hostname),
    });
  }

  /** How many projects hold a destination cache entry; for the tests. */
  projectCount(): number {
    return this.foundEntries.size;
  }

  /** The servers of the machine, from lsof in two steps within the bound. */
  private readServers(): Promise<{
    servers: ProjectListenings["servers"];
    helpersNote: string | null;
  }> {
    return listListeningServers({
      projectsOf: async () =>
        (await this.projectRegistry.list())
          .filter((project) => !project.archivedAt)
          .map((project) => ({ projectId: project.projectId, rootPath: project.rootPath })),
      run: (file, args, boundMs) => this.runCommand(file, args, boundMs),
      parents: () => this.readParents(),
      daemonPid: process.pid,
      realpathOf: async (path) => {
        try {
          return await realpath(path);
        } catch {
          return null;
        }
      },
    });
  }

  /**
   * Dresses an order with what its project tells its agents; the order itself when the folder is
   * of no project or when the project keeps nothing to tell. A send never fails on the dressing:
   * any error keeps the order as typed.
   */
  /**
   * Dresses an order with what its project tells its agents; the order itself when the folder is
   * of no project or when the project keeps nothing to tell. A send never fails on the dressing:
   * any error keeps the order as typed.
   */
  async dressOrder(cwd: string, order: string): Promise<string> {
    try {
      const built = await this.builtOrderAt(cwd, order);
      return built?.prompt ?? order;
    } catch (error) {
      // An order sent without its brief must leave a trace at the default level.
      this.logger.warn({ err: error, cwd }, "Dressing an order failed; sending it as typed");
      return order;
    }
  }

  /**
   * The brief alone, without the order: what a send keeps apart from the text of the timeline.
   * Null when the folder is of no project or when it dresses nothing. Never throws into a send.
   */
  async orderBrief(cwd: string, order: string): Promise<string | null> {
    try {
      const built = await this.builtOrderAt(cwd, order);
      return built ? briefOf(built) : null;
    } catch (error) {
      // An order sent without its brief must leave a trace at the default level.
      this.logger.warn(
        { err: error, cwd },
        "Reading the brief of a project failed; sending the order as typed",
      );
      return null;
    }
  }

  /** The project a folder belongs to: its own workspace, else the nearest active root above it. */
  private async projectForCwd(cwd: string): Promise<PersistedProjectRecord | null> {
    const atFolder = await this.workspaceRegistry.listByDirectories([cwd]);
    const owned = atFolder.find(
      (workspace) =>
        workspace.archivedAt === null &&
        workspace.projectId !== null &&
        areEquivalentPaths(workspace.cwd, cwd),
    );
    if (owned?.projectId) {
      const project = await this.projectRegistry.get(owned.projectId);
      if (project && project.archivedAt === null) return project;
    }
    const projects = await this.projectRegistry.list();
    const above = projects
      .filter((project) => project.archivedAt === null && isPathInsideRoot(project.rootPath, cwd))
      .sort((left, right) => right.rootPath.length - left.rootPath.length);
    return above[0] ?? null;
  }

  /** The order dressed at a folder, or null when no project there dresses it. */
  private async builtOrderAt(cwd: string, order: string): Promise<ProjectOrderPreview | null> {
    const project = await this.projectForCwd(cwd);
    if (!project) return null;
    return this.builtOrderFor(project.projectId, order);
  }

  /** The order dressed for a project known by its id. */
  private async builtOrderFor(projectId: string, order: string): Promise<ProjectOrderPreview> {
    const settings = this.kept(projectId);
    const notes = this.store.listNotes(projectId);
    const skills = await this.skillsOfScope(projectId, settings.skillScope);
    return buildOrder({ order, settings, notes, skills });
  }

  /**
   * The skills a scope keeps, read from the folder of the project and from the home of the user.
   * A scope not yet set is deduced from the frameworks the folder names, in memory only: what the
   * folder gives is never written on what the project keeps. A scope that names no source and no
   * skill is open: it keeps every skill but the excluded ones. A scope set by hand or by the
   * folder is never replaced.
   */
  private async skillsOfScope(
    projectId: string,
    scope: ProjectSkillScope,
  ): Promise<ProjectInspectionSkill[]> {
    const project = await this.projectRegistry.get(projectId);
    if (!project) return [];
    const all = await this.readSkills(project.rootPath);
    const effective =
      scope.setBy === null
        ? scopeFromFrameworks(
            frameworksOfPackageJson(await this.readPackageJson(project.rootPath)),
            all,
          )
        : scope;
    const excluded = new Set(effective.excluded);
    const open = effective.sources.length === 0 && effective.skills.length === 0;
    return all.filter((skill) => {
      if (excluded.has(skill.name)) return false;
      if (open) return true;
      if (effective.skills.includes(skill.name)) return true;
      // A folder-deduced scope keeps only the skills its frameworks named; its sources say where
      // they were read from. A scope set by hand keeps whole folders as well.
      if (scope.setBy === null) return false;
      return effective.sources.some(
        (source) =>
          source === skill.folder ||
          areEquivalentPaths(source, skill.path) ||
          isPathInsideRoot(source, skill.path),
      );
    });
  }

  private readSkills(root: string): Promise<ProjectInspectionSkill[]> {
    return readProjectSkills({ root, home: this.home, fs: this.skillsFs });
  }

  /** The manifest of a folder, or null when there is none that reads. */
  private async readPackageJson(root: string): Promise<unknown> {
    try {
      return JSON.parse(await this.skillsFs.readFile(join(root, "package.json"), "utf8"));
    } catch {
      return null;
    }
  }

  /** Forgets what was kept for a project; called when the project is removed. */
  forgetProject(projectId: string): void {
    this.store.deleteProject(projectId);
  }

  private async exists(projectId: string): Promise<boolean> {
    return (await this.projectRegistry.get(projectId)) !== null;
  }

  /** What a configuration would give away or get wrong; null when it can be kept. */
  private review(settings: ProjectSettings): ProjectRefusal | null {
    const limits = PROJECT_SETTINGS_LIMITS;
    if (
      settings.instructions.length > limits.instructionsChars ||
      settings.businessLogic.length > limits.knowledgeChars ||
      settings.dataSchema.length > limits.knowledgeChars
    ) {
      return refuse("too_long", "A text of the configuration is longer than its limit.");
    }
    if (givesAwaySecret(settings.instructions)) {
      return refuse(
        "instructions_give_away_secret",
        "The instructions give away a key or a password.",
      );
    }
    if (givesAwayKey(settings.businessLogic) || givesAwayKey(settings.dataSchema)) {
      return refuse(
        "knowledge_give_away_key",
        "The business logic or the schema of the data gives away a key.",
      );
    }
    if (settings.defaultProvider !== null && !isValidAgentProvider(settings.defaultProvider)) {
      return refuse("unknown_provider", `No provider is named ${settings.defaultProvider}.`);
    }
    if (settings.productionBranch !== null && !isValidBranchName(settings.productionBranch)) {
      return refuse("invalid_branch", "That is not a name git accepts for a branch.");
    }
    return reviewLinks(settings.links) ?? reviewScope(settings.skillScope);
  }

  private kept(projectId: string): ProjectSettings {
    return this.store.getSettings(projectId) ?? emptyProjectSettings(this.now());
  }

  async getSettings(projectId: string): Promise<ProjectSettings | null> {
    if (!(await this.exists(projectId))) return null;
    return this.kept(projectId);
  }

  async patchSettings(
    projectId: string,
    patch: ProjectSettingsPatch,
  ): Promise<ProjectSettingsPatchResult> {
    if (!(await this.exists(projectId))) return { settings: null, refusal: UNKNOWN_PROJECT };
    const current = this.kept(projectId);
    const next: ProjectSettings = {
      instructions: patch.instructions ?? current.instructions,
      businessLogic: patch.businessLogic ?? current.businessLogic,
      dataSchema: patch.dataSchema ?? current.dataSchema,
      // Present and null clears; absent keeps.
      defaultProvider:
        patch.defaultProvider === undefined ? current.defaultProvider : patch.defaultProvider,
      productionBranch:
        patch.productionBranch === undefined ? current.productionBranch : patch.productionBranch,
      // An address kept without an id, or twice, gets one of its own.
      links: withOwnIds(patch.links ?? current.links),
      skillScope: patch.skillScope ?? current.skillScope,
      briefing: patch.briefing ?? current.briefing,
      updatedAt: this.now(),
    };
    const refusal = this.review(next);
    if (refusal) {
      this.logger.debug(
        { projectId, reason: refusal.reason },
        "Project configuration change refused",
      );
      return { settings: current, refusal };
    }
    this.store.saveSettings(projectId, next);
    return { settings: next, refusal: null };
  }

  async listNotes(projectId: string): Promise<ProjectNote[] | null> {
    if (!(await this.exists(projectId))) return null;
    return this.store.listNotes(projectId);
  }

  async addNote(projectId: string, text: string): Promise<ProjectNotesAddResult> {
    if (!(await this.exists(projectId))) return { notes: [], refusal: UNKNOWN_PROJECT };
    const notes = this.store.listNotes(projectId);
    const trimmed = text.trim();
    if (trimmed.length === 0 || !isSafeNote(trimmed)) {
      return {
        notes,
        refusal: refuse("note_refused", "The note gives away a key or is an order in disguise."),
      };
    }
    if (trimmed.length > PROJECT_SETTINGS_LIMITS.noteChars) {
      return {
        notes,
        refusal: refuse(
          "note_refused",
          `A note is ${PROJECT_SETTINGS_LIMITS.noteChars} characters long at the most.`,
        ),
      };
    }
    if (notes.length >= PROJECT_SETTINGS_LIMITS.notesMax) {
      return {
        notes,
        refusal: refuse(
          "too_many_notes",
          `A project keeps ${PROJECT_SETTINGS_LIMITS.notesMax} notes at the most.`,
        ),
      };
    }
    this.store.insertNote(projectId, { id: randomUUID(), text: trimmed, createdAt: this.now() });
    return { notes: this.store.listNotes(projectId), refusal: null };
  }

  async removeNote(projectId: string, noteId: string): Promise<ProjectNotesRemoveResult | null> {
    if (!(await this.exists(projectId))) return null;
    const removed = this.store.removeNote(projectId, noteId);
    return { notes: this.store.listNotes(projectId), removed };
  }

  async clearNotes(projectId: string): Promise<ProjectNote[] | null> {
    if (!(await this.exists(projectId))) return null;
    this.store.clearNotes(projectId);
    return [];
  }

  async configureSkills(
    projectId: string,
    scope: ProjectSkillScope,
  ): Promise<ProjectSkillsConfigureResult> {
    if (!(await this.exists(projectId))) return { scope: null, refusal: UNKNOWN_PROJECT };
    const current = this.kept(projectId);
    // A scope set by hand is the owner's: the folder never replaces it afterwards.
    const nextScope: ProjectSkillScope = { ...scope, setBy: "owner" };
    const refusal = reviewScope(nextScope);
    if (refusal) return { scope: current.skillScope, refusal };
    this.store.saveSettings(projectId, {
      ...current,
      skillScope: nextScope,
      updatedAt: this.now(),
    });
    return { scope: nextScope, refusal: null };
  }

  /**
   * One line per active project, ranked by the latest activity, with what runs there and where it
   * opens. A failure in the destinations never breaks the ranking.
   */
  async overview(): Promise<ProjectListItem[]> {
    const projects = (await this.projectRegistry.list()).filter((project) => !project.archivedAt);
    const workspaces = await this.workspaceRegistry.listAll();
    const schedules = await this.scheduleService.list();
    const listening = await this.listeningsOnce();
    return buildOverview({
      projects: projects.map((project) => ({
        projectId: project.projectId,
        rootPath: project.rootPath,
        displayName: project.displayName,
        kind: project.kind,
        updatedAt: project.updatedAt,
      })),
      workspaces: workspaces.map((workspace) => ({
        workspaceId: workspace.workspaceId,
        projectId: workspace.projectId,
        archivedAt: workspace.archivedAt,
      })),
      agentsOf: async (workspaceIds) =>
        await this.agentStorage.listByWorkspaces(workspaceIds, { includeArchived: true }),
      agentCwd: (() => {
        const cwdByAgent = new Map<string, string | null>();
        return async (agentId: string) => {
          const cached = cwdByAgent.get(agentId);
          if (cached !== undefined) return cached;
          const cwd = (await this.agentStorage.get(agentId))?.cwd ?? null;
          cwdByAgent.set(agentId, cwd);
          return cwd;
        };
      })(),
      schedules: schedules.map((schedule) => ({
        id: schedule.id,
        name: schedule.name,
        lastRunAt: schedule.lastRunAt,
        target: schedule.target,
      })),
      branchOf: (rootPath) => this.branchOf(rootPath),
      folderExists: (rootPath) => this.folderExists(rootPath),
      settingsOf: (projectId) => this.kept(projectId),
      serversOf: (projectId) => listening.servers[projectId] ?? [],
      foundOf: (projectId) => listening.found[projectId] ?? [],
      now: this.now(),
    });
  }

  /** The journal of a project: what runs, what waits for the owner, and what ended. */
  async journal(projectId: string): Promise<ProjectJournal | null> {
    const project = await this.projectRegistry.get(projectId);
    if (!project) return null;
    const workspaces = (await this.workspaceRegistry.listAll()).filter(
      (workspace) => !workspace.archivedAt && workspace.projectId === projectId,
    );
    const agents = await this.agentStorage.listByWorkspaces(
      workspaces.map((workspace) => workspace.workspaceId),
      { includeArchived: false },
    );
    return buildJournal({
      projectId,
      agents,
      workspaceNames: new Map(
        workspaces.map((workspace) => [workspace.workspaceId, workspace.displayName]),
      ),
      now: this.now(),
    });
  }

  /** The summary, the workspaces, the agents and the skills of a project, each capped. */
  async inspect(projectId: string): Promise<ProjectInspection | null> {
    const project = await this.projectRegistry.get(projectId);
    if (!project) return null;
    const workspaces = (await this.workspaceRegistry.listAll()).filter(
      (workspace) => workspace.projectId === projectId,
    );
    // Fifty workspaces and fifty agents at the most: cut before what is expensive is asked.
    const kept = workspaces.slice(0, PROJECT_INSPECTION_MAX);
    const agents = await this.agentStorage.listByWorkspaces(
      kept.map((workspace) => workspace.workspaceId),
      { includeArchived: true },
    );
    const skills = await this.readSkills(project.rootPath);
    const frameworks = frameworksOfPackageJson(await this.readPackageJson(project.rootPath));
    return buildInspection({
      projectId: project.projectId,
      rootPath: project.rootPath,
      displayName: project.displayName,
      kind: project.kind,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      now: this.now(),
      folderExists: await this.folderExists(project.rootPath),
      workspaces: kept.map((workspace) => ({
        workspaceId: workspace.workspaceId,
        displayName: workspace.displayName,
        cwd: workspace.cwd,
        branch: workspace.branch,
        archivedAt: workspace.archivedAt,
      })),
      agents: agents.slice(0, PROJECT_INSPECTION_MAX),
      skills,
      frameworks,
      truncated:
        workspaces.length > PROJECT_INSPECTION_MAX || agents.length > PROJECT_INSPECTION_MAX,
    });
  }

  /**
   * The folders of a tree that declare a project, the walk read-only: nothing is created and
   * nothing kept is touched.
   */
  async detect(rootPath: string): Promise<{ projects: DetectedProject[]; truncated: boolean }> {
    const knownRoots = (await this.projectRegistry.list())
      .filter((project) => !project.archivedAt)
      .map((project) => project.rootPath);
    const { projects, truncated } = await detectProjects({
      rootPath,
      fs: {
        opendir: async (path) => {
          const dir = await opendir(path);
          // The detection closes through the injected shape; the Dir already has close().
          return dir;
        },
      },
      knownRoots,
    });
    return { projects, truncated };
  }

  /**
   * The folder of a project shown in the file manager. `existed` false when the folder is gone;
   * a command that fails throws, so the session answers its rpc error.
   */
  async reveal(projectId: string): Promise<ProjectRevealed | null> {
    const project = await this.projectRegistry.get(projectId);
    if (!project) return null;
    if (!(await this.folderExists(project.rootPath))) {
      return { path: null, existed: false };
    }
    await revealFolder({
      path: project.rootPath,
      exists: true,
      platform: this.platform,
      // The answer is the start of the command: a file manager that stays open never blocks the
      // rpc, and the five second bound of lsof is not applied here. `spawn` never goes through a
      // shell, so Node's own quoting protects a path with spaces or commas on Windows.
      run: (file, args) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(file, args, { stdio: "ignore", windowsHide: true });
          child.once("error", reject);
          child.once("spawn", () => {
            child.removeAllListeners("error");
            resolve();
          });
        }),
    });
    return { path: project.rootPath, existed: true };
  }

  /** The servers that listen and the addresses the folders declare, kept one minute. */
  async listenings(): Promise<ProjectListenings> {
    return this.listeningsOnce();
  }

  /** What an order becomes for a project: the prompt its agent reads and the blocks it was built from. */
  async previewOrder(projectId: string, order: string): Promise<ProjectOrderPreview | null> {
    if (!(await this.exists(projectId))) return null;
    return this.builtOrderFor(projectId, order);
  }

  /** The scope the folder of a project gives, read again at every call and never kept. */
  async folderSkillScope(projectId: string): Promise<ProjectFolderSkillScope | null> {
    const project = await this.projectRegistry.get(projectId);
    if (!project) return null;
    const skills = await this.readSkills(project.rootPath);
    const frameworks = frameworksOfPackageJson(await this.readPackageJson(project.rootPath));
    return { scope: scopeFromFrameworks(frameworks, skills), frameworks };
  }
}
