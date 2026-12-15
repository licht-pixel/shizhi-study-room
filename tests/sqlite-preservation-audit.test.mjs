import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { comparePreservedRows, validateLiveChatAdditions, auditLiveChatPreservation } from "../scripts/sqlite-preservation-audit.mjs";

const releaseWindow = { releasedAt: "2000-01-01T00:00:00.000Z", snapshotAt: "2000-01-03T00:00:00.000Z" };
const allowedAppendTables = ["ai_usage", "chat_attachments", "conversations", "messages", "message_attachments"];
const schema = `
  PRAGMA foreign_keys=ON;
  CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE knowledge (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id));
  CREATE TABLE conversations (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), title TEXT, created_at TEXT);
  CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT REFERENCES conversations(id), content TEXT, created_at TEXT);
  CREATE TABLE chat_attachments (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), conversation_id TEXT REFERENCES conversations(id), doc_id TEXT REFERENCES knowledge(id), bytes BLOB, created_at TEXT);
  CREATE TABLE message_attachments (message_id TEXT REFERENCES messages(id), attachment_id TEXT REFERENCES chat_attachments(id), ordinal INTEGER, PRIMARY KEY(message_id,attachment_id));
  CREATE TABLE ai_usage (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), created_at TEXT);
  CREATE TABLE notes (content TEXT);
  INSERT INTO users VALUES ('u0','Original user'),('u1','Other original user');
  INSERT INTO knowledge VALUES ('d0','u0');
  INSERT INTO conversations VALUES ('c0','u0','Original','1999-01-01T00:00:00.000Z');
  INSERT INTO messages VALUES ('m0','c0','PRIVATE_SENTINEL','1999-01-01T00:00:00.000Z');
  INSERT INTO chat_attachments VALUES ('a0','u0','c0',NULL,X'001122','1999-01-01T00:00:00.000Z');
  INSERT INTO message_attachments VALUES ('m0','a0',0);
  INSERT INTO ai_usage VALUES ('v0','u0','1999-01-01T00:00:00.000Z');
  INSERT INTO notes VALUES ('Original note');
`;
const append = `
  INSERT INTO conversations VALUES ('c1','u0','New','2000-01-02T00:00:00.000Z');
  INSERT INTO messages VALUES ('m1','c1','NEW_PRIVATE_SENTINEL','2000-01-02T00:00:00.000Z');
  INSERT INTO chat_attachments VALUES ('a1','u0','c1',NULL,X'334455','2000-01-02T00:00:00.000Z');
  INSERT INTO message_attachments VALUES ('m1','a1',0);
  INSERT INTO ai_usage VALUES ('v1','u0','2000-01-02T00:00:00.000Z');
`;
function fixture(t, files = false) {
  const dir = files ? mkdtempSync(join(resolve(import.meta.dirname,".."),"artifacts/image-chat-fix-20261005/audit-test-")) : null;
  const paths = [dir ? join(dir,"baseline.db") : ":memory:", dir ? join(dir,"current.db") : ":memory:"];
  const dbs = paths.map(path => new DatabaseSync(path));
  for (const db of dbs) { if (files) db.exec("PRAGMA journal_mode=WAL"); db.exec(schema); }
  t.after(() => { for (const db of dbs) db.close(); });
  const tables = dbs[0].prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name);
  const compare = () => comparePreservedRows(dbs[0],dbs[1],{tables,allowedAppendTables});
  const validate = () => validateLiveChatAdditions(dbs[0],dbs[1],compare().additions,releaseWindow);
  return { before:dbs[0], current:dbs[1], paths, compare, validate };
}
function readState(db) {
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length,0,"Foreign key error");
  const schemaRows = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name").all();
  const tables = {};
  for (const {name} of schemaRows.filter(row => row.type === "table")) {
    const rows = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
    tables[name] = {count:rows.length,sha256:createHash("sha256").update(JSON.stringify(rows)).digest("hex")};
  }
  return {integrity:"ok",foreignKeyErrors:0,schema:JSON.stringify(schemaRows),tables};
}
function audit(f, read = readState) {
  return auditLiveChatPreservation({baselinePath:f.paths[0],currentPath:f.paths[1],expectedBaseline:readState(f.before),releasedAt:releaseWindow.releasedAt,readState:read});
}

test("preservation audit: unchanged rows including composite PKs, rowids and blobs", t => {
  const f=fixture(t), result=f.compare();
  assert.equal(result.tables.message_attachments.identity,"primary-key");
  assert.equal(result.tables.notes.identity,"rowid");
  assert.equal(Object.values(result.tables).reduce((n,r)=>n+r.originalsCompared,0),9);
  assert.ok(Object.values(result.tables).every(r=>r.appended===0));
  assert.equal(f.validate().earliestCreatedAt,null);
});
test("preservation audit: accepts only valid post-deployment chat additions", t => {
  const f=fixture(t); f.current.exec(append);
  const result=f.validate();
  assert.deepEqual(result.appendCounts,Object.fromEntries(allowedAppendTables.map(table=>[table,1])));
  assert.equal(result.earliestCreatedAt,"2000-01-02T00:00:00.000Z");
  assert.ok(!JSON.stringify(result).includes("PRIVATE_SENTINEL"));
});
for (const [name,sql,pattern] of [
  ["original text edit","UPDATE messages SET content='CHANGED_SECRET' WHERE id='m0'",/Original row modified in messages/],
  ["original blob edit","UPDATE chat_attachments SET bytes=X'001133' WHERE id='a0'",/Original row modified in chat_attachments/],
  ["original composite-key row edit","UPDATE message_attachments SET ordinal=1 WHERE message_id='m0'",/Original row modified in message_attachments/],
  ["original row deletion","DELETE FROM notes",/Original rows missing from notes/],
  ["rowid replacement with same text","UPDATE notes SET rowid=2",/Unexpected appended row in notes/],
  ["non-chat append","INSERT INTO notes VALUES ('Unapproved')",/Unexpected appended row in notes/],
  ["deleted chat record replaced with an append","DELETE FROM ai_usage; INSERT INTO ai_usage VALUES ('other','u0','2000-01-02T00:00:00.000Z')",/Original rows missing from ai_usage/],
]) test(`preservation audit: rejects ${name} without disclosing content`,t=>{
  const f=fixture(t); f.current.exec(sql);
  assert.throws(f.compare,error=>pattern.test(error.message) && !/PRIVATE_SENTINEL|CHANGED_SECRET/.test(error.message));
});
for (const [name,sql,pattern] of [
  ["pre-deployment timestamp","UPDATE ai_usage SET created_at='1999-01-01T00:00:00.000Z' WHERE id='v1'",/outside post-deployment window/],
  ["equal release timestamp","UPDATE ai_usage SET created_at='2000-01-01T00:00:00.000Z' WHERE id='v1'",/outside post-deployment window/],
  ["future timestamp","UPDATE ai_usage SET created_at='2001-01-01T00:00:00.000Z' WHERE id='v1'",/outside post-deployment window/],
  ["invalid timestamp","UPDATE ai_usage SET created_at='not-a-date' WHERE id='v1'",/outside post-deployment window/],
  ["cross-user attachment","UPDATE chat_attachments SET user_id='u1' WHERE id='a1'",/ownership mismatch/],
  ["cross-user document attachment","INSERT INTO knowledge VALUES ('d1','u1'); UPDATE chat_attachments SET doc_id='d1' WHERE id='a1'",/Unexpected appended row in knowledge/],
  ["new binding on an old message","UPDATE message_attachments SET message_id='m0' WHERE message_id='m1'",/must belong to a new message/],
  ["cross-conversation attachment binding","UPDATE message_attachments SET attachment_id='a0' WHERE message_id='m1'",/conversation mismatch/],
]) test(`preservation audit: rejects ${name}`,t=>{
  const f=fixture(t); f.current.exec(append); f.current.exec(sql);
  assert.throws(f.validate,pattern);
});
test("preservation audit: excludes the isolated replay user",t=>{
  const f=fixture(t);
  for (const db of [f.before,f.current]) db.exec("INSERT INTO users VALUES ('isolated-image-chat-user','Fixture')");
  f.current.exec("INSERT INTO ai_usage VALUES ('v1','isolated-image-chat-user','2000-01-02T00:00:00.000Z')");
  assert.throws(f.validate,/Isolated fixture/);
});
test("preservation audit: appends must use an original user",t=>{
  const f=fixture(t); f.current.exec("PRAGMA foreign_keys=OFF; INSERT INTO ai_usage VALUES ('v1','missing','2000-01-02T00:00:00.000Z')");
  assert.throws(f.validate,/original user/);
});
test("preservation audit: foreign-key-valid document ownership is checked",t=>{
  const f=fixture(t);
  for (const db of [f.before,f.current]) db.exec("INSERT INTO knowledge VALUES ('d1','u1')");
  f.current.exec(append+"UPDATE chat_attachments SET doc_id='d1' WHERE id='a1'");
  assert.throws(f.validate,/document ownership mismatch/);
});
test("preservation audit: wrapper verifies a read-only point-in-time snapshot",t=>{
  const f=fixture(t,true); f.current.exec(append);
  const result=audit(f,db=>{
    assert.throws(()=>db.exec("INSERT INTO notes VALUES ('must not write')"),/readonly/i);
    return readState(db);
  });
  assert.equal(result.report.strictEquality,false);
  assert.equal(result.report.originalRowsCompared,9);
  assert.equal(result.report.unchangedTables,3);
  assert.equal(f.current.prepare("SELECT COUNT(*) n FROM notes").get().n,1);
  assert.ok(!JSON.stringify(result.report).includes("PRIVATE_SENTINEL"));
});
test("preservation audit: refuses a backup that no longer matches the baseline",t=>{
  const f=fixture(t,true), expectedBaseline=readState(f.before);
  f.before.exec("UPDATE notes SET content='CORRUPTED_BACKUP_SECRET'");
  assert.throws(()=>auditLiveChatPreservation({baselinePath:f.paths[0],currentPath:f.paths[1],expectedBaseline,releasedAt:releaseWindow.releasedAt,readState}),error=>/Backup database/.test(error.message) && !error.message.includes("CORRUPTED_BACKUP_SECRET"));
});
test("preservation audit: rejects schema changes",t=>{
  const f=fixture(t,true); f.current.exec("ALTER TABLE notes ADD COLUMN extra TEXT");
  assert.throws(()=>audit(f),/schema, integrity, migrations, or job state changed/);
});
test("preservation audit: rejects foreign key violations",t=>{
  const f=fixture(t,true); f.current.exec("PRAGMA foreign_keys=OFF; INSERT INTO ai_usage VALUES ('v1','missing','2000-01-02T00:00:00.000Z')");
  assert.throws(()=>audit(f),/Foreign key error/);
});
test("preservation audit: concurrent live appends cannot mix hash and row snapshots",t=>{
  const f=fixture(t,true); f.current.exec(append);
  let reads=0;
  const result=audit(f,db=>{
    const state=readState(db);
    if (++reads===2) f.current.exec("INSERT INTO ai_usage VALUES ('v2','u0','2000-01-02T00:00:01.000Z')");
    return state;
  });
  assert.equal(result.sqlite.tables.ai_usage.count,2);
  assert.equal(result.report.tables.ai_usage.current,2);
  assert.equal(result.report.appendCounts.ai_usage,1);
  assert.equal(f.current.prepare("SELECT COUNT(*) n FROM ai_usage").get().n,3);
  assert.equal(audit(f).report.appendCounts.ai_usage,2);
});