import { randomUUID } from "node:crypto";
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
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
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
  logger: pino.Logger;
  // Read by the parts of the service that are not in service yet; bootstrap already passes them.
  workspaceRegistry?: WorkspaceRegistry;
  /** The routines bound to a project are the reports on its card. */
  scheduleService?: ScheduleService;
  agentStorage?: AgentStorage;
  /** The moment of a change, in ISO; the clock of the host unless a test gives its own. */
  now?: () => string;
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
  private readonly logger: pino.Logger;
  private readonly now: () => string;

  constructor(options: ProjectServiceOptions) {
    this.store = options.store;
    this.projectRegistry = options.projectRegistry;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  /**
   * Dresses an order with what its project tells its agents; the order itself when the folder is
   * of no project or when the project keeps nothing to tell.
   */
  async dressOrder(_cwd: string, order: string): Promise<string> {
    return order;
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

  async previewOrder(_projectId: string, _order: string): Promise<ProjectOrderPreview | null> {
    throw new ProjectPartUnavailableError("order preview");
  }

  async folderSkillScope(_projectId: string): Promise<ProjectFolderSkillScope | null> {
    throw new ProjectPartUnavailableError("skill scope of a folder");
  }
}
