import path from "node:path";
import { emptyProjectSettings } from "@getpaseo/protocol/projects/settings-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { projectSettingsSchema } from "./project-settings-table.js";
import { ProjectStore } from "./project-store.js";

const AT = "2026-12-27T10:00:00.000Z";

let directory: string;
let databasePath: string;
let database: DaemonDatabase;
let store: ProjectStore;

function open(): void {
  database = openDaemonDatabase({
    path: databasePath,
    modules: [projectSettingsSchema],
    logger: createTestLogger(),
  });
  store = new ProjectStore(database);
}

beforeEach(() => {
  // The folder goes away on its own when the test ends.
  directory = createTempDirSync("paseo-project-store-");
  databasePath = path.join(directory, "paseo.db");
  open();
});

afterEach(() => {
  database.close();
});

describe("ProjectStore settings", () => {
  it("keeps nothing for a project that never had a configuration", () => {
    expect(store.getSettings("project-1")).toBeNull();
    expect(store.listNotes("project-1")).toEqual([]);
  });

  it("saves a configuration and gives back the last one saved", () => {
    const first = { ...emptyProjectSettings(AT), productionBranch: "main" };
    const second = { ...emptyProjectSettings(AT), productionBranch: "release" };
    store.saveSettings("project-1", first);
    store.saveSettings("project-1", second);
    expect(store.getSettings("project-1")).toEqual(second);
    expect(store.getSettings("project-2")).toBeNull();
  });

  it("reads the configuration again once the database is closed and reopened", () => {
    const settings = { ...emptyProjectSettings(AT), instructions: "Run the tests first." };
    store.saveSettings("project-1", settings);
    store.insertNote("project-1", { id: "note-1", text: "A lesson.", createdAt: AT });
    database.close();
    open();
    expect(store.getSettings("project-1")).toEqual(settings);
    expect(store.listNotes("project-1")).toHaveLength(1);
  });

  it("refuses to save a configuration that does not fit its schema", () => {
    expect(() =>
      store.saveSettings("project-1", {
        ...emptyProjectSettings(AT),
        instructions: "a".repeat(4001),
      }),
    ).toThrow();
    expect(store.getSettings("project-1")).toBeNull();
  });

  it("throws on a configuration row it cannot read back, instead of taking it for none", () => {
    database.write((sql) => {
      sql.run(
        "INSERT INTO project_settings (project_id, settings_json) VALUES (?, ?)",
        "project-1",
        "{not json",
      );
    });
    expect(() => store.getSettings("project-1")).toThrow();
  });
});

describe("ProjectStore notes", () => {
  function note(id: string, text: string, createdAt: string) {
    return { id, text, createdAt };
  }

  it("lists the notes oldest first and removes one by its id", () => {
    const older = note("note-1", "The reports go in docs/reports.", AT);
    const newer = note("note-2", "The flaky test reads the clock.", "2026-12-27T11:00:00.000Z");
    store.insertNote("project-1", newer);
    store.insertNote("project-1", older);
    expect(store.listNotes("project-1")).toEqual([older, newer]);
    expect(store.removeNote("project-1", "note-1")).toBe(true);
    expect(store.removeNote("project-1", "note-1")).toBe(false);
    expect(store.listNotes("project-1")).toEqual([newer]);
  });

  it("leaves a note alone when another project asks for its removal", () => {
    store.insertNote("project-1", note("note-1", "Mine.", AT));
    expect(store.removeNote("project-2", "note-1")).toBe(false);
    expect(store.listNotes("project-1")).toHaveLength(1);
    expect(store.listNotes("project-2")).toEqual([]);
  });

  it("counts the notes and clears them", () => {
    store.insertNote("project-1", note("note-1", "One.", AT));
    store.insertNote("project-1", note("note-2", "Two.", AT));
    store.insertNote("project-2", note("note-3", "Elsewhere.", AT));
    expect(store.countNotes("project-1")).toBe(2);
    expect(store.clearNotes("project-1")).toBe(2);
    expect(store.countNotes("project-1")).toBe(0);
    expect(store.clearNotes("project-1")).toBe(0);
    expect(store.listNotes("project-2")).toHaveLength(1);
  });
});

describe("ProjectStore removal", () => {
  it("forgets a project whole and keeps its neighbours", () => {
    store.saveSettings("project-1", emptyProjectSettings(AT));
    store.insertNote("project-1", { id: "note-1", text: "One.", createdAt: AT });
    store.saveSettings("project-2", emptyProjectSettings(AT));
    store.insertNote("project-2", { id: "note-2", text: "Two.", createdAt: AT });
    store.deleteProject("project-1");
    expect(store.getSettings("project-1")).toBeNull();
    expect(store.listNotes("project-1")).toEqual([]);
    expect(store.getSettings("project-2")).toEqual(emptyProjectSettings(AT));
    expect(store.listNotes("project-2")).toHaveLength(1);
  });
});
