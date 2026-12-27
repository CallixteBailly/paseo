import {
  ProjectSettingsSchema,
  type ProjectNote,
  type ProjectSettings,
} from "@getpaseo/protocol/projects/settings-schema";
import type { DaemonDatabase } from "../database/index.js";

interface SettingsRow {
  settings_json: string;
}

interface NoteRow {
  note_id: string;
  text: string;
  created_at: string;
}

function toNote(row: NoteRow): ProjectNote {
  return { id: row.note_id, text: row.text, createdAt: row.created_at };
}

/**
 * What the daemon keeps for a project besides its record: its configuration and the notes of its
 * memory. A row that cannot be read back throws: a configuration kept wrongly must be heard of,
 * never taken for none.
 */
export class ProjectStore {
  private readonly database: DaemonDatabase;

  constructor(database: DaemonDatabase) {
    this.database = database;
  }

  /** Null when nothing was kept for the project. */
  getSettings(projectId: string): ProjectSettings | null {
    return this.database.read((sql) => {
      const row = sql.get<SettingsRow>(
        "SELECT settings_json FROM project_settings WHERE project_id = ?",
        projectId,
      );
      return row ? ProjectSettingsSchema.parse(JSON.parse(row.settings_json)) : null;
    });
  }

  saveSettings(projectId: string, settings: ProjectSettings): void {
    const settingsJson = JSON.stringify(ProjectSettingsSchema.parse(settings));
    this.database.write((sql) => {
      sql.run(
        "INSERT INTO project_settings (project_id, settings_json) VALUES (?, ?) " +
          "ON CONFLICT(project_id) DO UPDATE SET settings_json = excluded.settings_json",
        projectId,
        settingsJson,
      );
    });
  }

  /** Oldest first: by the moment each was kept, then by the order it was kept in. */
  listNotes(projectId: string): ProjectNote[] {
    return this.database.read((sql) =>
      sql
        .all<NoteRow>(
          "SELECT note_id, text, created_at FROM project_notes " +
            "WHERE project_id = ? ORDER BY created_at, seq",
          projectId,
        )
        .map(toNote),
    );
  }

  insertNote(projectId: string, note: ProjectNote): void {
    this.database.write((sql) => {
      sql.run(
        "INSERT INTO project_notes (note_id, project_id, text, created_at) VALUES (?, ?, ?, ?)",
        note.id,
        projectId,
        note.text,
        note.createdAt,
      );
    });
  }

  countNotes(projectId: string): number {
    return this.database.read((sql) => {
      const row = sql.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM project_notes WHERE project_id = ?",
        projectId,
      );
      return row?.count ?? 0;
    });
  }

  /** False when no note of that project carried the id. */
  removeNote(projectId: string, noteId: string): boolean {
    return (
      this.database.write((sql) => {
        return sql.run(
          "DELETE FROM project_notes WHERE project_id = ? AND note_id = ?",
          projectId,
          noteId,
        ).changes;
      }) > 0
    );
  }

  clearNotes(projectId: string): number {
    return this.database.write((sql) => {
      return sql.run("DELETE FROM project_notes WHERE project_id = ?", projectId).changes;
    });
  }

  /** Called when a project is removed: nothing of it outlives it. */
  deleteProject(projectId: string): void {
    this.database.write((sql) => {
      sql.run("DELETE FROM project_notes WHERE project_id = ?", projectId);
      sql.run("DELETE FROM project_settings WHERE project_id = ?", projectId);
    });
  }
}
