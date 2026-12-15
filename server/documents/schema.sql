CREATE TABLE IF NOT EXISTS document_jobs(
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 filename TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), received INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL CHECK(status IN ('uploading','queued','processing','ready','failed','cancelled')),
 stage TEXT NOT NULL DEFAULT 'upload', pages_done INTEGER NOT NULL DEFAULT 0, pages_total INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, error TEXT, fingerprint TEXT NOT NULL,
 tier TEXT NOT NULL DEFAULT 'auto', doc_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS document_jobs_owner ON document_jobs(user_id,status);
CREATE TABLE IF NOT EXISTS document_files(
 doc_id TEXT PRIMARY KEY REFERENCES knowledge(id) ON DELETE CASCADE,
 job_id TEXT NOT NULL UNIQUE REFERENCES document_jobs(id) ON DELETE RESTRICT,
 filename TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, parser TEXT NOT NULL,
 page_count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS document_pages(
 doc_id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
 page_number INTEGER NOT NULL, body TEXT NOT NULL, blocks TEXT NOT NULL DEFAULT '[]',
 PRIMARY KEY(doc_id,page_number)
);
CREATE TABLE IF NOT EXISTS chunk_locations(
 chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
 page_number INTEGER NOT NULL, block_id TEXT
);
INSERT OR IGNORE INTO migrations VALUES(2,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- One runner per database on one host; stale PIDs are reclaimed transactionally.
CREATE TABLE IF NOT EXISTS document_runner_lock(
 id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, pid INTEGER NOT NULL, host TEXT NOT NULL
);
