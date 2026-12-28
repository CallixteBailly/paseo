import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { PROJECT_FAMILY_REQUEST_TYPES } from "@getpaseo/protocol/projects/rpc-schemas";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { describe, expect, it } from "vitest";
import {
  PROJECT_REQUEST_TYPES,
  ProjectsSession,
  type ProjectsSessionService,
} from "./projects-session.js";

const AT = "2026-12-27T10:00:00.000Z";
const UNKNOWN = {
  reason: "unknown_project",
  detail: "No project carries that id.",
} as const;

const EMPTY_SCOPE = { sources: [], skills: [], excluded: [], notes: [], setBy: null };

function fakeService(overrides: Partial<ProjectsSessionService> = {}): ProjectsSessionService {
  return {
    overview: async () => [],
    journal: async () => null,
    inspect: async () => null,
    detect: async () => ({ projects: [], truncated: false }),
    reveal: async () => null,
    listenings: async () => ({ servers: {}, found: {}, helpersNote: null }),
    getSettings: async () => null,
    patchSettings: async () => ({ settings: null, refusal: UNKNOWN }),
    listNotes: async () => null,
    addNote: async () => ({ notes: [], refusal: UNKNOWN }),
    removeNote: async () => null,
    clearNotes: async () => null,
    previewOrder: async () => null,
    folderSkillScope: async () => null,
    configureSkills: async () => ({ scope: null, refusal: UNKNOWN }),
    ...overrides,
  };
}

function setup(service: ProjectsSessionService = fakeService()) {
  const emitted: SessionOutboundMessage[] = [];
  const session = new ProjectsSession({
    host: { emit: (msg) => emitted.push(msg) },
    service,
    logger: createTestLogger(),
  });
  return { session, emitted };
}

const REQUESTS: readonly SessionInboundMessage[] = [
  { type: "project.overview.get.request", requestId: "request-1" },
  { type: "project.journal.get.request", requestId: "request-1", projectId: "project-1" },
  { type: "project.inspect.get.request", requestId: "request-1", projectId: "project-1" },
  { type: "project.detect.request", requestId: "request-1", rootPath: "/tmp" },
  { type: "project.reveal.request", requestId: "request-1", projectId: "project-1" },
  { type: "project.listenings.get.request", requestId: "request-1" },
  { type: "project.settings.get.request", requestId: "request-1", projectId: "project-1" },
  {
    type: "project.settings.patch.request",
    requestId: "request-1",
    projectId: "project-1",
    patch: {},
  },
  { type: "project.notes.list.request", requestId: "request-1", projectId: "project-1" },
  {
    type: "project.notes.add.request",
    requestId: "request-1",
    projectId: "project-1",
    text: "One.",
  },
  {
    type: "project.notes.remove.request",
    requestId: "request-1",
    projectId: "project-1",
    noteId: "note-1",
  },
  { type: "project.notes.clear.request", requestId: "request-1", projectId: "project-1" },
  {
    type: "project.order.preview.request",
    requestId: "request-1",
    projectId: "project-1",
    order: "Fix it.",
  },
  {
    type: "project.skills.get_folder_scope.request",
    requestId: "request-1",
    projectId: "project-1",
  },
  {
    type: "project.skills.configure.request",
    requestId: "request-1",
    projectId: "project-1",
    scope: EMPTY_SCOPE,
  },
];

describe("ProjectsSession", () => {
  it("names every request the protocol gives its family", () => {
    expect([...PROJECT_REQUEST_TYPES].sort()).toEqual([...PROJECT_FAMILY_REQUEST_TYPES].sort());
  });

  it("leaves a message of another family to the next dispatcher", () => {
    const { session, emitted } = setup();
    expect(session.dispatch({ type: "schedule/list", requestId: "request-1" })).toBeUndefined();
    expect(emitted).toEqual([]);
  });

  it("answers a request of its family on a daemon built without its service", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const host = { emit: (msg: SessionOutboundMessage) => emitted.push(msg) };
    // A client is never left waiting: the error that names the part comes at once.
    const answered = ProjectsSession.answerWithoutService(host, {
      type: "project.settings.patch.request",
      requestId: "request-9",
      projectId: "project-1",
      patch: { instructions: "Run the tests first." },
    });
    expect(answered).toBeInstanceOf(Promise);
    await answered;
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "request-9",
          requestType: "project.settings.patch.request",
          error: expect.stringContaining("not available"),
          code: "project_request_failed",
        },
      },
    ]);
    // A message of another family is left to the next dispatcher: undefined, never a promise.
    const foreign = ProjectsSession.answerWithoutService(host, {
      type: "schedule/list",
      requestId: "request-1",
    });
    expect(foreign).toBeUndefined();
    expect(emitted).toHaveLength(1);
  });

  it("answers each request with the reply of its family, under its requestId", async () => {
    const { session, emitted } = setup();
    for (const request of REQUESTS) {
      emitted.length = 0;
      await session.dispatch(request);
      expect(emitted).toHaveLength(1);
      const reply = emitted[0];
      expect(reply?.type).toBe(request.type.replace(/\.request$/, ".response"));
      expect((reply as { payload: { requestId: string } }).payload.requestId).toBe("request-1");
    }
  });

  it("carries a result and a refusal as the service gives them", async () => {
    const settings = {
      instructions: "",
      businessLogic: "",
      dataSchema: "",
      defaultProvider: null,
      productionBranch: "main",
      links: [],
      skillScope: EMPTY_SCOPE,
      briefing: true,
      updatedAt: AT,
    };
    const { session, emitted } = setup(
      fakeService({
        patchSettings: async () => ({
          settings,
          refusal: { reason: "invalid_branch", detail: "Not a branch name." },
        }),
      }),
    );
    await session.dispatch({
      type: "project.settings.patch.request",
      requestId: "request-7",
      projectId: "project-1",
      patch: { productionBranch: "main" },
    });
    expect(emitted).toEqual([
      {
        type: "project.settings.patch.response",
        payload: {
          requestId: "request-7",
          settings,
          refused: "invalid_branch",
          error: "Not a branch name.",
        },
      },
    ]);
  });

  it("says an unknown project by its sentence, beside an empty result", async () => {
    const { session, emitted } = setup();
    await session.dispatch({
      type: "project.notes.list.request",
      requestId: "request-1",
      projectId: "project-1",
    });
    expect(emitted[0]?.type).toBe("project.notes.list.response");
    expect(emitted[0]).toMatchObject({
      payload: { notes: [], error: "No project carries that id." },
    });
  });

  it("tells a folder that is gone from one that could not be shown", async () => {
    const gone = setup(fakeService({ reveal: async () => ({ path: null, existed: false }) }));
    await gone.session.dispatch({
      type: "project.reveal.request",
      requestId: "request-1",
      projectId: "project-1",
    });
    expect(gone.emitted[0]).toMatchObject({
      payload: { path: null, existed: false, error: null },
    });

    const failed = setup(
      fakeService({
        reveal: async () => {
          throw new Error("The file browser could not be opened.");
        },
      }),
    );
    await failed.session.dispatch({
      type: "project.reveal.request",
      requestId: "request-2",
      projectId: "project-1",
    });
    expect(failed.emitted[0]).toMatchObject({
      type: "rpc_error",
      payload: { error: "The file browser could not be opened." },
    });
  });

  it("turns a failure of the service into an rpc error that names the request", async () => {
    const { session, emitted } = setup(
      fakeService({
        overview: async () => {
          throw new Error("The overview of the projects is not available yet.");
        },
      }),
    );
    await session.dispatch({ type: "project.overview.get.request", requestId: "request-9" });
    expect(emitted).toEqual([
      {
        type: "rpc_error",
        payload: {
          requestId: "request-9",
          requestType: "project.overview.get.request",
          error: "The overview of the projects is not available yet.",
          code: "project_request_failed",
        },
      },
    ]);
  });
});
