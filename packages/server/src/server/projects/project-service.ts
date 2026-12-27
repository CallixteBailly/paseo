import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  DetectedProject,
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
import type { ProjectStore } from "./project-store.js";

/** A part of the service that is not in service yet; the session says so to the app. */
export class ProjectPartUnavailableError extends Error {
  constructor(part: string) {
    super(`The ${part} of the projects is not available yet.`);
    this.name = "ProjectPartUnavailableError";
  }
}

export interface ProjectServiceOptions {
  /** Keeps the configuration and the notes of every project. */
  store: ProjectStore;
  projectRegistry: ProjectRegistry;
  /** Where the workspaces stand: the project of a folder is resolved through it. */
  workspaceRegistry: WorkspaceRegistry;
  logger: pino.Logger;
  // Read by the parts of the service that are not in service yet; bootstrap already passes them.
  /** The routines bound to a project are the reports on its card. */
  scheduleService?: ScheduleService;
  agentStorage?: AgentStorage;
  /** The moment of a change, in ISO; the clock of the host unless a test gives its own. */
  now?: () => string;
  /** The fs the skills of a folder are read through; the host fs unless a test gives its own. */
  skillsFs?: ProjectSkillsFs;
  /** The home of the user, where `~/.agents/skills` stands. */
  home?: string;
}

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
  private readonly logger: pino.Logger;
  private readonly now: () => string;
  private readonly skillsFs: ProjectSkillsFs;
  private readonly home: string;

  constructor(options: ProjectServiceOptions) {
    this.store = options.store;
    this.projectRegistry = options.projectRegistry;
    this.workspaceRegistry = options.workspaceRegistry;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
    this.skillsFs = options.skillsFs ?? { readdir, readFile };
    this.home = options.home ?? homedir();
  }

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
      return built ? briefOf(built, order) : null;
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

  async overview(): Promise<ProjectListItem[]> {
    throw new ProjectPartUnavailableError("overview");
  }

  async journal(_projectId: string): Promise<ProjectJournal | null> {
    throw new ProjectPartUnavailableError("journal");
  }

  async inspect(_projectId: string): Promise<ProjectInspection | null> {
    throw new ProjectPartUnavailableError("inspection");
  }

  async detect(_rootPath: string): Promise<{ projects: DetectedProject[]; truncated: boolean }> {
    throw new ProjectPartUnavailableError("detection");
  }

  async reveal(_projectId: string): Promise<ProjectRevealed | null> {
    throw new ProjectPartUnavailableError("folder opening");
  }

  async listenings(): Promise<ProjectListenings> {
    throw new ProjectPartUnavailableError("listening servers");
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
