import type { SchemaModule } from "../database/index.js";

// The configuration of a project lives in the daemon database, apart from `paseo.json`: the file
// is the agents' to edit, the configuration is told to them before each order. One statement per
// line of code: no statement here takes a value.
const SCHEMA_V1: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS project_settings (
  project_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS project_notes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_project_notes_project
  ON project_notes (project_id, seq)`,
];

export const projectSettingsSchema: SchemaModule = {
  name: "project_settings",
  migrations: [
    {
      up: (sql) => {
        for (const statement of SCHEMA_V1) sql.run(statement);
      },
    },
  ],
};
