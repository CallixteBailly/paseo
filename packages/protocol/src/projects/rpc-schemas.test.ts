import { describe, expect, it } from "vitest";
import * as rpc from "./rpc-schemas.js";
import { ProjectSettingsSchema, emptyProjectSettings } from "./settings-schema.js";

// What the tests read of a wire schema: the one type it accepts.
interface TypedSchema {
  shape: { type: { values: Set<string> } };
}
const schemas = rpc as unknown as Record<string, TypedSchema>;

function typeOf(name: string): string {
  const schema = schemas[name];
  if (!schema) throw new Error(`No schema named ${name}`);
  const [value] = schema.shape.type.values;
  if (value === undefined) throw new Error(`No type on ${name}`);
  return value;
}

const AT = "2026-12-27T10:00:00.000Z";

const PROJECT = {
  projectId: "project-1",
  rootPath: "/Users/me/Projects/one",
  displayName: "one",
  kind: "git",
  branch: "main",
  folderExists: true,
  workspaceCount: 2,
  agentCount: 3,
  runningCount: 1,
  waitingCount: 1,
  failedCount: 0,
  lastActivityAt: AT,
  links: [{ id: "link-1", label: "Production", url: "https://one.example.com" }],
  found: [{ url: "https://one.vercel.app", label: "vercel", source: "vercel.json" }],
  servers: [{ port: 5173, address: "localhost:5173", process: "node", startedByPaseo: false }],
  routineReports: [
    { scheduleId: "schedule-1", title: "Daily report", lastRunAt: AT, outcome: "done" },
  ],
};

describe("project RPC families", () => {
  it("names every request and its response after the same family", () => {
    const names = Object.keys(rpc).filter((key) => key.endsWith("RequestSchema"));
    expect(names).toHaveLength(15);
    for (const name of names) {
      const requestType = typeOf(name);
      expect(requestType).toMatch(/^project\.[a-z_]+(\.[a-z_]+)?\.request$/);
      expect(typeOf(name.replace(/RequestSchema$/, "ResponseSchema"))).toBe(
        requestType.replace(/\.request$/, ".response"),
      );
    }
  });

  it("carries the parameters of a request at its top level, and a reply under payload", () => {
    expect(
      rpc.ProjectSettingsPatchRequestSchema.parse({
        type: "project.settings.patch.request",
        requestId: "request-1",
        projectId: "project-1",
        patch: { productionBranch: "main", defaultProvider: null },
      }),
    ).toEqual({
      type: "project.settings.patch.request",
      requestId: "request-1",
      projectId: "project-1",
      patch: { productionBranch: "main", defaultProvider: null },
    });
    expect(
      rpc.ProjectNotesListResponseSchema.parse({
        type: "project.notes.list.response",
        payload: { requestId: "request-1", notes: [], error: null },
      }).payload,
    ).toEqual({ requestId: "request-1", notes: [], error: null });
  });

  it("keeps every request open to a field a newer peer adds", () => {
    expect(
      rpc.ProjectJournalGetRequestSchema.safeParse({
        type: "project.journal.get.request",
        requestId: "request-1",
        projectId: "project-1",
        aFieldOfTheFuture: true,
      }).success,
    ).toBe(true);
  });

  it("refuses a request without its requestId or without what it asks for", () => {
    expect(
      rpc.ProjectJournalGetRequestSchema.safeParse({
        type: "project.journal.get.request",
        projectId: "project-1",
      }).success,
    ).toBe(false);
    expect(
      rpc.ProjectSettingsPatchRequestSchema.safeParse({
        type: "project.settings.patch.request",
        requestId: "request-1",
        projectId: "project-1",
      }).success,
    ).toBe(false);
  });
});

describe("project RPC round trips", () => {
  it("ranks the overview under payload, by recent activity", () => {
    const reply = rpc.ProjectOverviewGetResponseSchema.parse({
      type: "project.overview.get.response",
      payload: { requestId: "request-1", projects: [PROJECT], error: null },
    });
    expect(reply.payload.projects).toEqual([PROJECT]);
  });

  it("keeps the address of a project to http and https", () => {
    expect(
      rpc.ProjectOverviewGetResponseSchema.safeParse({
        type: "project.overview.get.response",
        payload: {
          requestId: "request-1",
          projects: [
            { ...PROJECT, links: [{ id: "link-1", label: "Bad", url: "javascript:alert(1)" }] },
          ],
          error: null,
        },
      }).success,
    ).toBe(false);
  });

  it("splits the journal of a project in what runs, what waits and what ended", () => {
    const entry = {
      agentId: "agent-1",
      title: "Fix the flaky test",
      provider: "claude",
      status: "running",
      workspaceId: "workspace-1",
      workspaceName: "one",
      lastActivityAt: AT,
    };
    const reply = rpc.ProjectJournalGetResponseSchema.parse({
      type: "project.journal.get.response",
      payload: {
        requestId: "request-1",
        journal: {
          projectId: "project-1",
          running: [entry],
          waiting: [],
          done: [],
          moreDone: false,
        },
        error: null,
      },
    });
    expect(reply.payload.journal?.running).toEqual([entry]);
  });

  it("answers a refused patch with the reason and the configuration before", () => {
    const before = emptyProjectSettings(AT);
    const reply = rpc.ProjectSettingsPatchResponseSchema.parse({
      type: "project.settings.patch.response",
      payload: {
        requestId: "request-1",
        settings: before,
        refused: "invalid_branch",
        error: "Not a branch name.",
      },
    });
    expect(reply.payload.refused).toBe("invalid_branch");
    expect(reply.payload.settings?.productionBranch).toBeNull();
    expect(ProjectSettingsSchema.parse(emptyProjectSettings(AT))).toEqual(before);
  });

  it("carries the notes and the reason a note was not kept", () => {
    const notes = [
      { id: "note-1", text: "The reports go in docs/reports.", createdAt: AT },
      { id: "note-2", text: "The flaky test is the one that reads the clock.", createdAt: AT },
    ];
    const reply = rpc.ProjectNotesAddResponseSchema.parse({
      type: "project.notes.add.response",
      payload: { requestId: "request-1", notes, refused: "note_refused", error: null },
    });
    expect(reply.payload.notes).toHaveLength(2);
    expect(reply.payload.refused).toBe("note_refused");
  });

  it("refuses a note longer than its limit on the wire", () => {
    expect(
      rpc.ProjectNotesAddResponseSchema.safeParse({
        type: "project.notes.add.response",
        payload: {
          requestId: "request-1",
          notes: [{ id: "note-1", text: "a".repeat(201), createdAt: AT }],
          refused: null,
          error: null,
        },
      }).success,
    ).toBe(false);
  });

  it("shows what an order becomes in a project", () => {
    const preview = {
      prompt: "You work in one.\n\nThe reports go in docs/reports.\n\nFix the flaky test.",
      blocks: [
        { kind: "instructions", text: "You work in one." },
        { kind: "notes", text: "The reports go in docs/reports." },
      ],
    };
    const reply = rpc.ProjectOrderPreviewResponseSchema.parse({
      type: "project.order.preview.response",
      payload: { requestId: "request-1", preview, error: null },
    });
    expect(reply.payload.preview).toEqual(preview);
  });

  it("gives the skill scope of the folder, and takes the one set by hand", () => {
    const scope = {
      sources: ["/Users/me/Projects/one/.agents/skills"],
      skills: ["find-skills"],
      excluded: [],
      notes: [{ skill: "find-skills", note: "Run it before a search." }],
      setBy: "folder",
    };
    const ofFolder = rpc.ProjectSkillsGetFolderScopeResponseSchema.parse({
      type: "project.skills.get_folder_scope.response",
      payload: { requestId: "request-1", scope, frameworks: ["next"], error: null },
    });
    expect(ofFolder.payload.scope?.setBy).toBe("folder");
    expect(ofFolder.payload.frameworks).toEqual(["next"]);

    const byHand = rpc.ProjectSkillsConfigureRequestSchema.parse({
      type: "project.skills.configure.request",
      requestId: "request-1",
      projectId: "project-1",
      scope: { ...scope, setBy: "owner" },
    });
    expect(byHand.scope.setBy).toBe("owner");
  });

  it("tells of a folder that is gone", () => {
    const reply = rpc.ProjectRevealResponseSchema.parse({
      type: "project.reveal.response",
      payload: { requestId: "request-1", path: null, existed: false, error: "The folder is gone." },
    });
    expect(reply.payload.existed).toBe(false);
    expect(reply.payload.path).toBeNull();
  });

  it("names the folders a scan found and says when it stopped early", () => {
    const request = rpc.ProjectDetectRequestSchema.parse({
      type: "project.detect.request",
      requestId: "request-1",
      rootPath: "/Users/me/Projects",
    });
    expect(request.rootPath).toBe("/Users/me/Projects");
    const reply = rpc.ProjectDetectResponseSchema.parse({
      type: "project.detect.response",
      payload: {
        requestId: "request-1",
        projects: [
          {
            path: "/Users/me/Projects/one",
            name: "one",
            markers: ["package.json", ".git"],
            known: true,
          },
        ],
        truncated: true,
        error: null,
      },
    });
    expect(reply.payload.truncated).toBe(true);
  });
});
