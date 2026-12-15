import { readFileSync } from "node:fs";
import { transaction } from "../db.mjs";
export function migrateDocuments(db) {
  db.exec(
    readFileSync(new URL("./schema.sql", import.meta.url), "utf8").replace(
      /^\uFEFF/,
      "",
    ),
  );
  db.exec(`CREATE TABLE IF NOT EXISTS document_job_pages(
    job_id TEXT NOT NULL REFERENCES document_jobs(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL, body TEXT NOT NULL, blocks TEXT NOT NULL,
    PRIMARY KEY(job_id,page_number)
  ); CREATE TABLE IF NOT EXISTS document_job_parts(
    job_id TEXT NOT NULL REFERENCES document_jobs(id) ON DELETE CASCADE,
    part_file TEXT NOT NULL, start_page INTEGER NOT NULL, end_page INTEGER NOT NULL,
    saved_at TEXT NOT NULL, PRIMARY KEY(job_id,part_file)
  ); INSERT OR IGNORE INTO migrations VALUES(6,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  transaction(db, () => {
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(document_jobs)")
        .all()
        .map((c) => c.name),
    );
    if (!columns.has("split_policy"))
      db.exec(
        "ALTER TABLE document_jobs ADD COLUMN split_policy TEXT NOT NULL DEFAULT 'auto' CHECK(split_policy IN ('auto','single'))",
      );
    // Legacy tasks must not silently send previously local-only files to a third party.
    if (!columns.has("cloud_consent"))
      db.exec(
        "ALTER TABLE document_jobs ADD COLUMN cloud_consent INTEGER NOT NULL DEFAULT 0 CHECK(cloud_consent IN (0,1))",
      );
    db.exec(`CREATE TABLE IF NOT EXISTS document_settings(
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      api_token TEXT NOT NULL, updated_at TEXT NOT NULL
    ); INSERT OR IGNORE INTO migrations VALUES(3,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  });
}
