import { indexText } from "./search-text.mjs";

// Append-only schema migration. The rebuildable index never replaces source data.
// Register on EVERY writable connection so insert/delete/cascade stays atomic.
export function migrateSearchIndex(db) {
  db.function("study_search_tokens", { deterministic: true }, indexText);
  if (db.prepare("SELECT 1 FROM migrations WHERE version=4").get()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS chunks_document ON chunks(doc_id, user_id);
      CREATE INDEX IF NOT EXISTS knowledge_owner ON knowledge(user_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunk_search USING fts5(
        chunk_id UNINDEXED, user_id UNINDEXED, doc_id UNINDEXED,
        title_tokens, body_tokens, tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER IF NOT EXISTS chunk_search_insert AFTER INSERT ON chunks BEGIN
        INSERT INTO chunk_search(rowid,chunk_id,user_id,doc_id,title_tokens,body_tokens)
        VALUES(new.rowid,new.id,new.user_id,new.doc_id,
          study_search_tokens((SELECT title FROM knowledge WHERE id=new.doc_id)),study_search_tokens(new.content));
      END;
      CREATE TRIGGER IF NOT EXISTS chunk_search_delete AFTER DELETE ON chunks BEGIN
        DELETE FROM chunk_search WHERE rowid=old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS chunk_search_update AFTER UPDATE ON chunks BEGIN
        DELETE FROM chunk_search WHERE rowid=old.rowid;
        INSERT INTO chunk_search(rowid,chunk_id,user_id,doc_id,title_tokens,body_tokens)
        VALUES(new.rowid,new.id,new.user_id,new.doc_id,
          study_search_tokens((SELECT title FROM knowledge WHERE id=new.doc_id)),study_search_tokens(new.content));
      END;
      CREATE TRIGGER IF NOT EXISTS chunk_search_title AFTER UPDATE OF title ON knowledge BEGIN
        UPDATE chunk_search SET title_tokens=study_search_tokens(new.title) WHERE doc_id=new.id;
      END;
      INSERT INTO chunk_search(rowid,chunk_id,user_id,doc_id,title_tokens,body_tokens)
      SELECT c.rowid,c.id,c.user_id,c.doc_id,study_search_tokens(k.title),study_search_tokens(c.content)
      FROM chunks c JOIN knowledge k ON k.id=c.doc_id;
      INSERT INTO migrations VALUES(4,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
