import type {
  ProjectListRequestMessage,
  ProjectListResponseMessage,
  ProjectRemoveBlockedWorkspace,
  SessionOutboundMessage,
  WorkspaceProjectDescriptorPayload,
} from "@getpaseo/protocol/messages";
// The core module, not `daemon-client.js`: that one carries the strict codec, which lean entry
// points must not load.
import { ProjectRemoveBlockedError, type DaemonClientCore } from "../daemon-client-core.js";
import { requireHostFeature } from "../host-features/index.js";
import { toRequestOptions, type PaseoRequestOptions } from "../request-options/index.js";
import type {
  ProjectSettingsPatch,
  ProjectSkillScope,
} from "@getpaseo/protocol/projects/settings-schema";
import type {
  ProjectDetectResponsePayload,
  ProjectInspectGetResponsePayload,
  ProjectJournalGetResponsePayload,
  ProjectListeningsGetResponsePayload,
  ProjectNotesAddResponsePayload,
  ProjectNotesClearResponsePayload,
  ProjectNotesListResponsePayload,
  ProjectNotesRemoveResponsePayload,
  ProjectOrderPreviewResponsePayload,
  ProjectOverviewGetResponsePayload,
  ProjectRevealResponsePayload,
  ProjectSettingsGetResponsePayload,
  ProjectSettingsPatchResponsePayload,
  ProjectSkillsConfigureResponsePayload,
  ProjectSkillsGetFolderScopeResponsePayload,
} from "@getpaseo/protocol/projects/rpc-schemas";

export type PaseoProjectOverviewResult = ProjectOverviewGetResponsePayload;
export type PaseoProjectJournalResult = ProjectJournalGetResponsePayload;
export type PaseoProjectInspectionResult = ProjectInspectGetResponsePayload;
export type PaseoProjectDetectResult = ProjectDetectResponsePayload;
export type PaseoProjectRevealResult = ProjectRevealResponsePayload;
export type PaseoProjectListeningsResult = ProjectListeningsGetResponsePayload;
export type PaseoProjectSettingsResult = ProjectSettingsGetResponsePayload;
export type PaseoProjectSettingsPatchResult = ProjectSettingsPatchResponsePayload;
export type PaseoProjectNotesResult = ProjectNotesListResponsePayload;
export type PaseoProjectNoteAddResult = ProjectNotesAddResponsePayload;
export type PaseoProjectNoteRemoveResult = ProjectNotesRemoveResponsePayload;
export type PaseoProjectNotesClearResult = ProjectNotesClearResponsePayload;
export type PaseoProjectOrderPreviewResult = ProjectOrderPreviewResponsePayload;
export type PaseoProjectFolderSkillScopeResult = ProjectSkillsGetFolderScopeResponsePayload;
export type PaseoProjectSkillsConfigureResult = ProjectSkillsConfigureResponsePayload;

export type PaseoProject = WorkspaceProjectDescriptorPayload;
export type PaseoProjectListOptions = Omit<ProjectListRequestMessage, "type" | "requestId"> & {
  requestId?: string;
};
export type PaseoProjectListResult = ProjectListResponseMessage["payload"];
export type PaseoProjectUpdate = Extract<
  SessionOutboundMessage,
  { type: "project.update" }
>["payload"];
export type PaseoProjectUpdateHandler = (update: PaseoProjectUpdate) => void;

/** A workspace that stopped a project removal, and what archiving it would destroy or interrupt. */
export type PaseoProjectRemoveBlockedWorkspace = ProjectRemoveBlockedWorkspace;

export interface PaseoProjectRemoveOptions extends PaseoRequestOptions {
  /** Remove even when Paseo or a plugin warns. Plugin checks do not run. */
  force?: boolean;
}

export type PaseoProjectRemoveResult =
  | { readonly status: "removed"; readonly removedWorkspaceIds: string[] }
  | {
      /** The project was kept. */
      readonly status: "blocked";
      readonly blocked: PaseoProjectRemoveBlockedWorkspace[];
      /** Usually empty. A warning raised during the removal leaves some already archived. */
      readonly removedWorkspaceIds: string[];
    };

export interface PaseoProjectActions {
  list(options?: PaseoProjectListOptions): Promise<PaseoProjectListResult>;
  subscribe(handler: PaseoProjectUpdateHandler): () => void;
  /** Registers a directory on the host as a project. */
  add(cwd: string, options?: PaseoRequestOptions): Promise<PaseoProject>;
  /** `null` returns to the name Paseo derives. */
  rename(
    projectId: string,
    customName: string | null,
    options?: PaseoRequestOptions,
  ): Promise<{ customName: string | null }>;
  /**
   * Removes the project and archives its workspaces. Resolves to `blocked` when Paseo or a plugin
   * warns about a workspace. Waits without a deadline unless `timeoutMs` is set.
   */
  remove(projectId: string, options?: PaseoProjectRemoveOptions): Promise<PaseoProjectRemoveResult>;

  // The six below need the `projectManagement` feature of the host.
  /** The projects ranked by recent activity, with what runs and opens there. */
  overview(options?: PaseoRequestOptions): Promise<PaseoProjectOverviewResult>;
  /** What runs, what waits for the owner and what ended in the workspaces of a project. */
  journal(projectId: string, options?: PaseoRequestOptions): Promise<PaseoProjectJournalResult>;
  /** The workspaces, the agents and the skills of a project. */
  inspect(projectId: string, options?: PaseoRequestOptions): Promise<PaseoProjectInspectionResult>;
  /** The folders under a root that declare themselves a project. */
  detect(rootPath: string, options?: PaseoRequestOptions): Promise<PaseoProjectDetectResult>;
  /** Shows the folder of a project in the file browser of the host. */
  reveal(projectId: string, options?: PaseoRequestOptions): Promise<PaseoProjectRevealResult>;
  /** What listens from the folders of the projects, and what they declare. */
  listenings(options?: PaseoRequestOptions): Promise<PaseoProjectListeningsResult>;

  // The nine below need the `projectConfiguration` feature of the host.
  getSettings(
    projectId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectSettingsResult>;
  /** Only the fields present change; `null` clears the provider or the branch. */
  patchSettings(
    projectId: string,
    patch: ProjectSettingsPatch,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectSettingsPatchResult>;
  listNotes(projectId: string, options?: PaseoRequestOptions): Promise<PaseoProjectNotesResult>;
  addNote(
    projectId: string,
    text: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectNoteAddResult>;
  removeNote(
    projectId: string,
    noteId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectNoteRemoveResult>;
  clearNotes(
    projectId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectNotesClearResult>;
  /** What an order becomes in a project, without sending it. */
  previewOrder(
    projectId: string,
    order: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectOrderPreviewResult>;
  /** The skill scope the folder of a project gives; the scope kept is not changed. */
  getFolderSkillScope(
    projectId: string,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectFolderSkillScopeResult>;
  /** Sets the skill scope by hand; the folder never replaces it afterwards. */
  configureSkills(
    projectId: string,
    scope: ProjectSkillScope,
    options?: PaseoRequestOptions,
  ): Promise<PaseoProjectSkillsConfigureResult>;
}

/** @package */
export function createProjectActions(input: {
  client: DaemonClientCore;
  subscribeEvent: (
    event: "project.update",
    update: (message: SessionOutboundMessage) => void,
  ) => () => void;
}): PaseoProjectActions {
  const { client, subscribeEvent } = input;
  return {
    list: (options) => client.listProjects(options),
    subscribe: (handler) =>
      subscribeEvent("project.update", (message) => {
        if (message.type === "project.update") handler(message.payload);
      }),
    add: async (cwd, options) => {
      // COMPAT(projectAdd): added in v0.1.97, drop the gate when floor >= v0.1.97.
      requireHostFeature(client, "projectAdd", "Update the host to add projects.");
      const { requestId, timeout } = toRequestOptions(options);
      const { project } = await client.addProject(cwd, requestId, timeout);
      return project;
    },
    rename: async (projectId, customName, options) => {
      const { requestId, timeout } = toRequestOptions(options);
      return client.renameProject(projectId, customName, requestId, timeout);
    },
    remove: async (projectId, options) => {
      // COMPAT(projectRemove): added in v0.1.97, drop the gate when floor >= v0.1.97.
      requireHostFeature(client, "projectRemove", "Update the host to remove projects.");
      try {
        const { removedWorkspaceIds } = await client.removeProject(projectId, {
          ...toRequestOptions(options),
          force: options?.force,
        });
        return { status: "removed", removedWorkspaceIds };
      } catch (error) {
        // Warnings are an answer, as in `workspaces.archive()`. Plugins cannot name the class.
        if (error instanceof ProjectRemoveBlockedError) {
          const { blocked, removedWorkspaceIds } = error;
          return { status: "blocked", blocked, removedWorkspaceIds };
        }
        throw error;
      }
    },
    // Each is async so a host without the feature rejects the promise, never throws at the call.
    overview: async (options) => {
      requireManagement(client);
      return client.getProjectOverview(toRequestOptions(options));
    },
    journal: async (projectId, options) => {
      requireManagement(client);
      return client.getProjectJournal(projectId, toRequestOptions(options));
    },
    inspect: async (projectId, options) => {
      requireManagement(client);
      return client.getProjectInspection(projectId, toRequestOptions(options));
    },
    detect: async (rootPath, options) => {
      requireManagement(client);
      return client.detectProjects(rootPath, toRequestOptions(options));
    },
    reveal: async (projectId, options) => {
      requireManagement(client);
      return client.revealProject(projectId, toRequestOptions(options));
    },
    listenings: async (options) => {
      requireManagement(client);
      return client.getProjectListenings(toRequestOptions(options));
    },
    getSettings: async (projectId, options) => {
      requireConfiguration(client);
      return client.getProjectSettings(projectId, toRequestOptions(options));
    },
    patchSettings: async (projectId, patch, options) => {
      requireConfiguration(client);
      return client.patchProjectSettings(projectId, patch, toRequestOptions(options));
    },
    listNotes: async (projectId, options) => {
      requireConfiguration(client);
      return client.listProjectNotes(projectId, toRequestOptions(options));
    },
    addNote: async (projectId, text, options) => {
      requireConfiguration(client);
      return client.addProjectNote(projectId, text, toRequestOptions(options));
    },
    removeNote: async (projectId, noteId, options) => {
      requireConfiguration(client);
      return client.removeProjectNote(projectId, noteId, toRequestOptions(options));
    },
    clearNotes: async (projectId, options) => {
      requireConfiguration(client);
      return client.clearProjectNotes(projectId, toRequestOptions(options));
    },
    previewOrder: async (projectId, order, options) => {
      requireConfiguration(client);
      return client.previewProjectOrder(projectId, order, toRequestOptions(options));
    },
    getFolderSkillScope: async (projectId, options) => {
      requireConfiguration(client);
      return client.getProjectFolderSkillScope(projectId, toRequestOptions(options));
    },
    configureSkills: async (projectId, scope, options) => {
      requireConfiguration(client);
      return client.configureProjectSkills(projectId, scope, toRequestOptions(options));
    },
  };
}

function requireManagement(client: DaemonClientCore): void {
  // COMPAT(projectManagement): added in v0.23.0, remove gate after 2027-06-27.
  requireHostFeature(client, "projectManagement", "Update the host to see the projects.");
}

function requireConfiguration(client: DaemonClientCore): void {
  // COMPAT(projectConfiguration): added in v0.23.0, remove gate after 2027-06-27.
  requireHostFeature(client, "projectConfiguration", "Update the host to configure the projects.");
}
