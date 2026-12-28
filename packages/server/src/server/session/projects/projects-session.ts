import type {
  DetectedProject,
  ProjectInspection,
  ProjectJournal,
  ProjectListItem,
  ProjectListenings,
  ProjectOrderPreview,
} from "@getpaseo/protocol/projects/types";
import type {
  ProjectNote,
  ProjectSettings,
  ProjectSettingsPatch,
  ProjectSettingsRefusal,
  ProjectSkillScope,
} from "@getpaseo/protocol/projects/settings-schema";
import type { ProjectFamilyRequestType } from "@getpaseo/protocol/projects/rpc-schemas";
import type pino from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";

/** A change the daemon refused: the reason the app knows, and the sentence that says why. */
export interface ProjectRefusal {
  reason: ProjectSettingsRefusal;
  detail: string;
}

export interface ProjectSettingsPatchResult {
  /** The configuration as it stands; null when the project is unknown. */
  settings: ProjectSettings | null;
  refusal: ProjectRefusal | null;
}

export interface ProjectNotesAddResult {
  /** The notes as they stand; unchanged when the note was refused. */
  notes: ProjectNote[];
  refusal: ProjectRefusal | null;
}

export interface ProjectNotesRemoveResult {
  notes: ProjectNote[];
  removed: boolean;
}

/** The skill scope the folder of a project gives, and the frameworks it was read from. */
export interface ProjectFolderSkillScope {
  scope: ProjectSkillScope;
  frameworks: string[];
}

export interface ProjectSkillsConfigureResult {
  /** The scope as it stands; null when the project is unknown. */
  scope: ProjectSkillScope | null;
  refusal: ProjectRefusal | null;
}

/** What showing the folder of a project did: `existed` false when the folder is gone. */
export interface ProjectRevealed {
  /** The folder that was shown; null when there was none to show. */
  path: string | null;
  existed: boolean;
}

/**
 * What the session asks of the projects. `ProjectService` stands behind it; a test passes a
 * literal. Every method that takes a `projectId` answers null when no project carries it.
 */
export interface ProjectsSessionService {
  overview(): Promise<ProjectListItem[]>;
  journal(projectId: string): Promise<ProjectJournal | null>;
  inspect(projectId: string): Promise<ProjectInspection | null>;
  detect(rootPath: string): Promise<{ projects: DetectedProject[]; truncated: boolean }>;
  /** Throws when the folder is there and could not be shown. */
  reveal(projectId: string): Promise<ProjectRevealed | null>;
  listenings(): Promise<ProjectListenings>;
  getSettings(projectId: string): Promise<ProjectSettings | null>;
  patchSettings(
    projectId: string,
    patch: ProjectSettingsPatch,
  ): Promise<ProjectSettingsPatchResult>;
  listNotes(projectId: string): Promise<ProjectNote[] | null>;
  addNote(projectId: string, text: string): Promise<ProjectNotesAddResult>;
  removeNote(projectId: string, noteId: string): Promise<ProjectNotesRemoveResult | null>;
  clearNotes(projectId: string): Promise<ProjectNote[] | null>;
  previewOrder(projectId: string, order: string): Promise<ProjectOrderPreview | null>;
  folderSkillScope(projectId: string): Promise<ProjectFolderSkillScope | null>;
  configureSkills(
    projectId: string,
    scope: ProjectSkillScope,
  ): Promise<ProjectSkillsConfigureResult>;
}

export interface ProjectsSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface ProjectsSessionOptions {
  host: ProjectsSessionHost;
  service: ProjectsSessionService;
  logger: pino.Logger;
}

export const PROJECT_REQUEST_TYPES = [
  "project.overview.get.request",
  "project.journal.get.request",
  "project.inspect.get.request",
  "project.detect.request",
  "project.reveal.request",
  "project.listenings.get.request",
  "project.settings.get.request",
  "project.settings.patch.request",
  "project.notes.list.request",
  "project.notes.add.request",
  "project.notes.remove.request",
  "project.notes.clear.request",
  "project.order.preview.request",
  "project.skills.get_folder_scope.request",
  "project.skills.configure.request",
] as const satisfies readonly ProjectFamilyRequestType[];

/** A request of the family that misses from the list; never while the list is whole. */
type MissingProjectRequest = Exclude<
  ProjectFamilyRequestType,
  (typeof PROJECT_REQUEST_TYPES)[number]
>;

/**
 * The list is whole: every request of the family is in it. Drop one line of the list and this
 * turns `false`, which no value of `true` satisfies, so the typecheck fails at the constant
 * below, not silently at dispatch.
 */
type ProjectListIsWhole = [MissingProjectRequest] extends [never] ? true : false;

/** Pins the completeness of the list above; never delete it. */
export const PROJECT_REQUEST_TYPES_ARE_WHOLE: ProjectListIsWhole = true;

/**
 * The list alone decides what the dispatcher answers, so a request of the family that misses
 * from it joins the type here, and `replyTo` then lacks its case: the typecheck fails.
 */
export type ProjectRequestType = (typeof PROJECT_REQUEST_TYPES)[number] | MissingProjectRequest;

export type ProjectRequest = Extract<SessionInboundMessage, { type: ProjectRequestType }>;

type RequestOf<TType extends ProjectRequestType> = Extract<ProjectRequest, { type: TType }>;

const UNKNOWN_PROJECT: ProjectRefusal = {
  reason: "unknown_project",
  detail: "No project carries that id.",
};

/** The fields a refusal writes in a reply; both null when nothing was refused. */
function refusalFields(refusal: ProjectRefusal | null): {
  refused: ProjectSettingsRefusal | null;
  error: string | null;
} {
  return { refused: refusal?.reason ?? null, error: refusal?.detail ?? null };
}

function isProjectRequest(msg: SessionInboundMessage): msg is ProjectRequest {
  return (PROJECT_REQUEST_TYPES as readonly string[]).includes(msg.type);
}

/** Answers the requests of the projects; anything else is left to the next dispatcher. */
export class ProjectsSession {
  private readonly host: ProjectsSessionHost;
  private readonly service: ProjectsSessionService;
  private readonly logger: pino.Logger;

  constructor(options: ProjectsSessionOptions) {
    this.host = options.host;
    this.service = options.service;
    this.logger = options.logger;
  }

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    if (!isProjectRequest(msg)) return undefined;
    return this.answer(msg);
  }

  /**
   * Answers a request of the projects on a daemon built without their service: a client is never
   * left waiting for a reply that cannot come. Any other message is left to the next dispatcher
   * (this returns undefined, never a promise, for it).
   */
  static answerWithoutService(
    host: ProjectsSessionHost,
    msg: SessionInboundMessage,
  ): Promise<void> | undefined {
    if (!isProjectRequest(msg)) return undefined;
    host.emit({
      type: "rpc_error",
      payload: {
        requestId: msg.requestId,
        requestType: msg.type,
        error: "The projects are not available on this daemon: it runs without their service.",
        code: "project_request_failed",
      },
    });
    return Promise.resolve();
  }

  private async answer(request: ProjectRequest): Promise<void> {
    try {
      this.host.emit(await this.replyTo(request));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.error({ err: error, requestType: request.type }, "Project request failed");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: request.requestId,
          requestType: request.type,
          error: detail,
          code: "project_request_failed",
        },
      });
    }
  }

  private replyTo(request: ProjectRequest): Promise<SessionOutboundMessage> {
    switch (request.type) {
      case "project.overview.get.request":
        return this.overviewReply(request);
      case "project.journal.get.request":
        return this.journalReply(request);
      case "project.inspect.get.request":
        return this.inspectReply(request);
      case "project.detect.request":
        return this.detectReply(request);
      case "project.reveal.request":
        return this.revealReply(request);
      case "project.listenings.get.request":
        return this.listeningsReply(request);
      case "project.settings.get.request":
        return this.settingsReply(request);
      case "project.settings.patch.request":
        return this.patchSettingsReply(request);
      case "project.notes.list.request":
        return this.notesReply(request);
      case "project.notes.add.request":
        return this.addNoteReply(request);
      case "project.notes.remove.request":
        return this.removeNoteReply(request);
      case "project.notes.clear.request":
        return this.clearNotesReply(request);
      case "project.order.preview.request":
        return this.orderPreviewReply(request);
      case "project.skills.get_folder_scope.request":
        return this.folderScopeReply(request);
      case "project.skills.configure.request":
        return this.configureSkillsReply(request);
    }
    // The list decides what arrives here: a request of the family that misses from it comes back
    // from the switch as itself, and a request is no reply, which fails the typecheck.
    return request satisfies never;
  }

  private async overviewReply(
    request: RequestOf<"project.overview.get.request">,
  ): Promise<SessionOutboundMessage> {
    return {
      type: "project.overview.get.response",
      payload: {
        requestId: request.requestId,
        projects: await this.service.overview(),
        error: null,
      },
    };
  }

  private async journalReply(
    request: RequestOf<"project.journal.get.request">,
  ): Promise<SessionOutboundMessage> {
    const journal = await this.service.journal(request.projectId);
    return {
      type: "project.journal.get.response",
      payload: { requestId: request.requestId, journal, error: knownOr(journal) },
    };
  }

  private async inspectReply(
    request: RequestOf<"project.inspect.get.request">,
  ): Promise<SessionOutboundMessage> {
    const inspection = await this.service.inspect(request.projectId);
    return {
      type: "project.inspect.get.response",
      payload: { requestId: request.requestId, inspection, error: knownOr(inspection) },
    };
  }

  private async detectReply(
    request: RequestOf<"project.detect.request">,
  ): Promise<SessionOutboundMessage> {
    const found = await this.service.detect(request.rootPath);
    return {
      type: "project.detect.response",
      payload: {
        requestId: request.requestId,
        projects: found.projects,
        truncated: found.truncated,
        error: null,
      },
    };
  }

  private async revealReply(
    request: RequestOf<"project.reveal.request">,
  ): Promise<SessionOutboundMessage> {
    const shown = await this.service.reveal(request.projectId);
    return {
      type: "project.reveal.response",
      payload: {
        requestId: request.requestId,
        path: shown?.path ?? null,
        existed: shown?.existed ?? false,
        error: knownOr(shown),
      },
    };
  }

  private async listeningsReply(
    request: RequestOf<"project.listenings.get.request">,
  ): Promise<SessionOutboundMessage> {
    return {
      type: "project.listenings.get.response",
      payload: {
        requestId: request.requestId,
        listenings: await this.service.listenings(),
        error: null,
      },
    };
  }

  private async settingsReply(
    request: RequestOf<"project.settings.get.request">,
  ): Promise<SessionOutboundMessage> {
    const settings = await this.service.getSettings(request.projectId);
    return {
      type: "project.settings.get.response",
      payload: { requestId: request.requestId, settings, error: knownOr(settings) },
    };
  }

  private async patchSettingsReply(
    request: RequestOf<"project.settings.patch.request">,
  ): Promise<SessionOutboundMessage> {
    const result = await this.service.patchSettings(request.projectId, request.patch);
    return {
      type: "project.settings.patch.response",
      payload: {
        requestId: request.requestId,
        settings: result.settings,
        ...refusalFields(result.refusal),
      },
    };
  }

  private async notesReply(
    request: RequestOf<"project.notes.list.request">,
  ): Promise<SessionOutboundMessage> {
    const notes = await this.service.listNotes(request.projectId);
    return {
      type: "project.notes.list.response",
      payload: { requestId: request.requestId, notes: notes ?? [], error: knownOr(notes) },
    };
  }

  private async addNoteReply(
    request: RequestOf<"project.notes.add.request">,
  ): Promise<SessionOutboundMessage> {
    const result = await this.service.addNote(request.projectId, request.text);
    return {
      type: "project.notes.add.response",
      payload: {
        requestId: request.requestId,
        notes: result.notes,
        ...refusalFields(result.refusal),
      },
    };
  }

  private async removeNoteReply(
    request: RequestOf<"project.notes.remove.request">,
  ): Promise<SessionOutboundMessage> {
    const result = await this.service.removeNote(request.projectId, request.noteId);
    return {
      type: "project.notes.remove.response",
      payload: {
        requestId: request.requestId,
        notes: result?.notes ?? [],
        removed: result?.removed ?? false,
        error: knownOr(result),
      },
    };
  }

  private async clearNotesReply(
    request: RequestOf<"project.notes.clear.request">,
  ): Promise<SessionOutboundMessage> {
    const notes = await this.service.clearNotes(request.projectId);
    return {
      type: "project.notes.clear.response",
      payload: { requestId: request.requestId, notes: notes ?? [], error: knownOr(notes) },
    };
  }

  private async orderPreviewReply(
    request: RequestOf<"project.order.preview.request">,
  ): Promise<SessionOutboundMessage> {
    const preview = await this.service.previewOrder(request.projectId, request.order);
    return {
      type: "project.order.preview.response",
      payload: { requestId: request.requestId, preview, error: knownOr(preview) },
    };
  }

  private async folderScopeReply(
    request: RequestOf<"project.skills.get_folder_scope.request">,
  ): Promise<SessionOutboundMessage> {
    const ofFolder = await this.service.folderSkillScope(request.projectId);
    return {
      type: "project.skills.get_folder_scope.response",
      payload: {
        requestId: request.requestId,
        scope: ofFolder?.scope ?? null,
        frameworks: ofFolder?.frameworks ?? [],
        error: knownOr(ofFolder),
      },
    };
  }

  private async configureSkillsReply(
    request: RequestOf<"project.skills.configure.request">,
  ): Promise<SessionOutboundMessage> {
    const result = await this.service.configureSkills(request.projectId, request.scope);
    return {
      type: "project.skills.configure.response",
      payload: {
        requestId: request.requestId,
        scope: result.scope,
        ...refusalFields(result.refusal),
      },
    };
  }
}

/** The sentence of an unknown project beside an empty result; null when the result is there. */
function knownOr(result: unknown): string | null {
  return result === null ? UNKNOWN_PROJECT.detail : null;
}
