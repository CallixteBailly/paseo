import type { z } from "zod";
import { describe, expect, it } from "vitest";
import { OWNER_WIRE_LIMITS } from "../owner-wire-limits.js";
import * as rpc from "./rpc-schemas.js";
import {
  PROJECT_SETTINGS_LIMITS,
  ProjectSettingsPatchSchema,
  ProjectSettingsSchema,
  emptyProjectSettings,
} from "./settings-schema.js";
import { PROJECT_LINKS_MAX, PROJECT_LINK_LABEL_MAX } from "./types.js";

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

  it("carries every request schema of the module in the family tuple", () => {
    // A request schema added without a line in the tuple would pass the type tie of the session
    // and fall through every dispatcher at runtime; the tuple must hold them all.
    const fromSchemas = Object.keys(rpc)
      .filter((key) => key.endsWith("RequestSchema"))
      .map((name) => typeOf(name))
      .sort();
    expect([...rpc.PROJECT_FAMILY_REQUEST_TYPES].sort()).toEqual(fromSchemas);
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

describe("what the wire accepts of a write", () => {
  const address = (index: number) => ({
    id: index === 0 ? "" : `link-${index}`,
    label: "Production",
    url: "https://one.example.com",
  });
  const emptyScope = { sources: [], skills: [], excluded: [], notes: [], setBy: null };

  it("refuses an empty identifier on every request that names one", () => {
    const frames: Array<[z.ZodType, Record<string, unknown>]> = [
      [
        rpc.ProjectJournalGetRequestSchema,
        { type: "project.journal.get.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectInspectGetRequestSchema,
        { type: "project.inspect.get.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectRevealRequestSchema,
        { type: "project.reveal.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectSettingsGetRequestSchema,
        { type: "project.settings.get.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectSettingsPatchRequestSchema,
        {
          type: "project.settings.patch.request",
          requestId: "request-1",
          projectId: "",
          patch: {},
        },
      ],
      [
        rpc.ProjectNotesListRequestSchema,
        { type: "project.notes.list.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectNotesAddRequestSchema,
        {
          type: "project.notes.add.request",
          requestId: "request-1",
          projectId: "",
          text: "A lesson.",
        },
      ],
      [
        rpc.ProjectNotesRemoveRequestSchema,
        {
          type: "project.notes.remove.request",
          requestId: "request-1",
          projectId: "project-1",
          noteId: "",
        },
      ],
      [
        rpc.ProjectNotesClearRequestSchema,
        { type: "project.notes.clear.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectOrderPreviewRequestSchema,
        {
          type: "project.order.preview.request",
          requestId: "request-1",
          projectId: "",
          order: "Add a test.",
        },
      ],
      [
        rpc.ProjectSkillsGetFolderScopeRequestSchema,
        { type: "project.skills.get_folder_scope.request", requestId: "request-1", projectId: "" },
      ],
      [
        rpc.ProjectSkillsConfigureRequestSchema,
        {
          type: "project.skills.configure.request",
          requestId: "request-1",
          projectId: "",
          scope: emptyScope,
        },
      ],
    ];
    for (const [schema, frame] of frames) {
      expect(schema.safeParse(frame).success).toBe(false);
    }
  });

  it("lets what the daemon refuses in words reach the daemon", () => {
    // Longer than a project keeps, yet a write the daemon answers: refused, with its reason.
    const longLabel = "n".repeat(PROJECT_LINK_LABEL_MAX + 1);
    expect(
      ProjectSettingsPatchSchema.safeParse({
        links: [{ id: "", label: longLabel, url: "https://one.example.com" }],
      }).success,
    ).toBe(true);
    const nineLinks = Array.from({ length: PROJECT_LINKS_MAX + 1 }, (_, index) => address(index));
    expect(ProjectSettingsPatchSchema.safeParse({ links: nineLinks }).success).toBe(true);
    expect(
      ProjectSettingsPatchSchema.safeParse({
        instructions: "i".repeat(PROJECT_SETTINGS_LIMITS.instructionsChars + 1),
      }).success,
    ).toBe(true);
    const seventeenSources = Array.from(
      { length: PROJECT_SETTINGS_LIMITS.sourcesMax + 1 },
      (_, i) => `/skills/${i}`,
    );
    expect(
      rpc.ProjectSkillsConfigureRequestSchema.safeParse({
        type: "project.skills.configure.request",
        requestId: "request-1",
        projectId: "project-1",
        scope: { ...emptyScope, sources: seventeenSources, setBy: "owner" },
      }).success,
    ).toBe(true);
    expect(
      rpc.ProjectNotesAddRequestSchema.safeParse({
        type: "project.notes.add.request",
        requestId: "request-1",
        projectId: "project-1",
        text: "n".repeat(PROJECT_SETTINGS_LIMITS.noteChars + 1),
      }).success,
    ).toBe(true);
  });

  it("stops on the wire what no project would ever hold", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => address(index));
    const tooLong = OWNER_WIRE_LIMITS.textChars + 1;
    expect(
      ProjectSettingsPatchSchema.safeParse({ instructions: "i".repeat(tooLong) }).success,
    ).toBe(false);
    expect(
      ProjectSettingsPatchSchema.safeParse({
        links: many(OWNER_WIRE_LIMITS.linksMax + 1),
      }).success,
    ).toBe(false);
    expect(
      ProjectSettingsPatchSchema.safeParse({
        links: [
          {
            id: "",
            label: "Production",
            url: `https://one.example.com/${"a".repeat(OWNER_WIRE_LIMITS.urlChars)}`,
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      ProjectSettingsPatchSchema.safeParse({
        defaultProvider: "p".repeat(OWNER_WIRE_LIMITS.nameChars + 1),
      }).success,
    ).toBe(false);
    const longId = "p".repeat(OWNER_WIRE_LIMITS.idChars + 1);
    expect(
      rpc.ProjectJournalGetRequestSchema.safeParse({
        type: "project.journal.get.request",
        requestId: "request-1",
        projectId: longId,
      }).success,
    ).toBe(false);
    expect(
      rpc.ProjectDetectRequestSchema.safeParse({
        type: "project.detect.request",
        requestId: "request-1",
        rootPath: `/${"a".repeat(OWNER_WIRE_LIMITS.pathChars)}`,
      }).success,
    ).toBe(false);
    expect(
      rpc.ProjectNotesAddRequestSchema.safeParse({
        type: "project.notes.add.request",
        requestId: "request-1",
        projectId: "project-1",
        text: "n".repeat(OWNER_WIRE_LIMITS.noteChars + 1),
      }).success,
    ).toBe(false);
    expect(
      rpc.ProjectOrderPreviewRequestSchema.safeParse({
        type: "project.order.preview.request",
        requestId: "request-1",
        projectId: "project-1",
        order: "o".repeat(tooLong),
      }).success,
    ).toBe(false);
  });

  it("keeps the limits of the wire above what a project keeps, in both directions", () => {
    // Above, or a refusal of the daemon could never be reached; not equal, or nothing would tell them apart.
    expect(OWNER_WIRE_LIMITS.textChars).toBeGreaterThan(PROJECT_SETTINGS_LIMITS.knowledgeChars);
    expect(OWNER_WIRE_LIMITS.noteChars).toBeGreaterThan(PROJECT_SETTINGS_LIMITS.noteChars);
    expect(OWNER_WIRE_LIMITS.noteChars).toBeGreaterThan(PROJECT_SETTINGS_LIMITS.skillNoteChars);
    expect(OWNER_WIRE_LIMITS.linksMax).toBeGreaterThan(PROJECT_LINKS_MAX);
    expect(OWNER_WIRE_LIMITS.nameChars).toBeGreaterThan(PROJECT_LINK_LABEL_MAX);
    expect(OWNER_WIRE_LIMITS.listMax).toBeGreaterThan(PROJECT_SETTINGS_LIMITS.excludedMax);
  });
});
