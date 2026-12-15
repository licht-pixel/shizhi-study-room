// Read-only release auditing: preserve every original row, separately account for live appends.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

const quote = value => `"${value.replaceAll('"', '""')}"`;
const CHAT_TABLES = ["ai_usage", "chat_attachments", "conversations", "messages", "message_attachments"];

export function comparePreservedRows(before, current, { tables, allowedAppendTables = [] }) {
  const allowed = new Set(allowedAppendTables);
  const summary = {}, additions = {};
  for (const table of tables) {
    const columns = before.prepare(`PRAGMA table_info(${quote(table)})`).all();
    assert.ok(columns.length, `Missing baseline table: ${table}`);
    const pk = columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
    const rowIdAlias = "__preservation_rowid__";
    assert.ok(!columns.some(c => c.name === rowIdAlias), "Reserved audit column collision");
    const identity = pk.length ? pk : [rowIdAlias];
    const sql = `SELECT ${pk.length ? "" : `rowid AS ${quote(rowIdAlias)}, `}* FROM ${quote(table)}`;
    const keyOf = row => JSON.stringify(identity.map(name => row[name]));
    const originals = new Map();
    for (const row of before.prepare(sql).iterate()) {
      const key = keyOf(row);
      assert.ok(!originals.has(key), `Ambiguous original row identity in ${table}`);
      originals.set(key, row);
    }
    const baselineCount = originals.size;
    let currentCount = 0, preserved = 0;
    const appended = [], seen = new Set();
    for (const row of current.prepare(sql).iterate()) {
      currentCount++;
      const key = keyOf(row);
      assert.ok(!seen.has(key), `Ambiguous current row identity in ${table}`);
      seen.add(key);
      if (originals.has(key)) {
        // Do not use assert.deepEqual here: its diagnostic would leak private row contents.
        assert.ok(isDeepStrictEqual(row, originals.get(key)), `Original row modified in ${table}`);
        originals.delete(key);
        preserved++;
      } else {
        assert.ok(allowed.has(table), `Unexpected appended row in ${table}`);
        appended.push(row);
      }
    }
    assert.equal(originals.size, 0, `Original rows missing from ${table}`);
    summary[table] = { baseline: baselineCount, current: currentCount, originalsCompared: preserved, appended: appended.length, missing: 0, modified: 0, identity: pk.length ? "primary-key" : "rowid" };
    additions[table] = appended;
  }
  return { tables: summary, additions };
}

export function validateLiveChatAdditions(before, current, additions, { releasedAt, snapshotAt }) {
  const lower = Date.parse(releasedAt), upper = Date.parse(snapshotAt);
  assert.ok(Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper, "Invalid live-activity audit window");
  const rows = table => additions[table] ?? [];
  for (const [table, added] of Object.entries(additions))
    assert.ok(!added.length || CHAT_TABLES.includes(table), `Unapproved activity table: ${table}`);
  const addedMessages = new Map(rows("messages").map(row => [row.id, row]));
  const originalUser = before.prepare("SELECT id FROM users WHERE id = ?");
  const liveUser = current.prepare("SELECT id FROM users WHERE id = ?");
  const conversation = current.prepare("SELECT id,user_id FROM conversations WHERE id = ?");
  const attachment = current.prepare("SELECT id,user_id,conversation_id FROM chat_attachments WHERE id = ?");
  const times = [];
  function user(id) {
    assert.ok(typeof id === "string" && id !== "isolated-image-chat-user", "Isolated fixture or missing user in live additions");
    assert.ok(originalUser.get(id) && liveUser.get(id), "Appended row does not belong to an original user");
  }
  function owner(conversationId) {
    const row = conversation.get(conversationId);
    assert.ok(row, "Missing conversation for appended row");
    user(row.user_id);
    return row.user_id;
  }
  function timestamp(row, table) {
    const time = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
    assert.ok(Number.isFinite(time) && time > lower && time <= upper, `Appended ${table} row outside post-deployment window`);
    times.push(time);
  }
  for (const table of CHAT_TABLES.filter(name => name !== "message_attachments")) {
    for (const row of rows(table)) {
      timestamp(row, table);
      if (table === "messages") owner(row.conversation_id);
      else user(row.user_id);
      if (table === "chat_attachments") {
        if (row.conversation_id !== null)
          assert.ok(owner(row.conversation_id) === row.user_id, "Appended attachment ownership mismatch");
        if (row.doc_id !== null) {
          const doc = current.prepare("SELECT user_id FROM knowledge WHERE id = ?").get(row.doc_id);
          assert.ok(doc && doc.user_id === row.user_id, "Appended attachment document ownership mismatch");
        }
      }
    }
  }
  for (const row of rows("message_attachments")) {
    const message = addedMessages.get(row.message_id);
    assert.ok(message, "New attachment binding must belong to a new message");
    const file = attachment.get(row.attachment_id);
    assert.ok(file, "Appended binding has no attachment");
    assert.ok(owner(message.conversation_id) === file.user_id, "Appended binding user ownership mismatch");
    assert.ok(message.conversation_id === file.conversation_id, "Appended binding conversation mismatch");
  }
  return {
    appendCounts: Object.fromEntries(CHAT_TABLES.map(table => [table, rows(table).length])),
    earliestCreatedAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
    latestCreatedAt: times.length ? new Date(Math.max(...times)).toISOString() : null,
    newRowsAfterDeployment: true,
    validUserOwnership: true,
    newBindingsBelongToNewMessages: true,
    isolatedFixtureExcluded: true,
  };
}

export function auditLiveChatPreservation({ baselinePath, currentPath, expectedBaseline, releasedAt, readState }) {
  const before = new DatabaseSync(baselinePath, { readOnly: true });
  let current;
  try {
    current = new DatabaseSync(currentPath, { readOnly: true });
    for (const db of [before, current]) db.exec("PRAGMA busy_timeout=5000; PRAGMA query_only=ON; BEGIN");
    const backupState = readState(before);
    assert.ok(isDeepStrictEqual(backupState, expectedBaseline), "Backup database no longer matches release baseline");
    // Both row comparison and state hashing use this same read transaction, never separate live samples.
    const currentState = readState(current);
    const snapshotAt = new Date().toISOString();
    const { tables: oldTables, ...oldMetadata } = backupState;
    const { tables: newTables, ...newMetadata } = currentState;
    assert.ok(isDeepStrictEqual(oldMetadata, newMetadata), "SQLite schema, integrity, migrations, or job state changed");
    assert.ok(isDeepStrictEqual(Object.keys(oldTables), Object.keys(newTables)), "SQLite protected table set changed");
    const compared = comparePreservedRows(before, current, { tables: Object.keys(oldTables), allowedAppendTables: CHAT_TABLES });
    for (const [table, counts] of Object.entries(compared.tables)) {
      assert.equal(counts.baseline, oldTables[table].count, "Baseline row count mismatch");
      assert.equal(counts.current, newTables[table].count, "Current row count mismatch");
    }
    const activity = validateLiveChatAdditions(before, current, compared.additions, { releasedAt, snapshotAt });
    return {
      sqlite: currentState,
      report: {
        access: "read-only snapshots; no database or configuration writes",
        releasedAt, snapshotAt, completedAt: new Date().toISOString(),
        backupMatchesReleaseBaseline: true,
        strictEquality: isDeepStrictEqual(backupState, currentState),
        allOriginalRowsPreserved: true,
        onlyAllowedAppendTables: true,
        originalRowsCompared: Object.values(compared.tables).reduce((n, table) => n + table.originalsCompared, 0),
        protectedTables: Object.keys(compared.tables).length,
        unchangedTables: Object.values(compared.tables).filter(table => !table.appended).length,
        tables: compared.tables, ...activity,
        privacy: "Only table counts and time bounds are reported; no row IDs, user content, attachment bytes, credentials, or keys",
        scope: "Point-in-time audit; later user activity is not frozen or overwritten",
      },
    };
  } finally {
    for (const db of [current, before]) {
      if (!db) continue;
      try { db.exec("ROLLBACK"); } catch { /* A failed open/begin has no active transaction. */ } finally { db.close(); }
    }
  }
}