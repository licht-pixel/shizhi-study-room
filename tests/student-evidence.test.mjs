import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { ensureStudentEvidenceSchema, effectiveStudentAssistance, recordStudentEvidence, readStudentEvidence } from "../server/student-evidence.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('alice'),('bob');");
  ensureStudentEvidenceSchema(db);
  return db;
}
const entry = (extra = {}) => ({ id: randomUUID(), userId: "alice", kind: "practice", sourceId: "synthetic-session", questionId: "question-1", revision: 2,
  evidence: { confidence: "confident", reported_assistance: "independent", observed_assistance: "none", outcome: "correct", assessment_origin: "deterministic" }, ...extra });

test("assistance separates observed activity from unknown or historical exposure", () => {
  assert.equal(effectiveStudentAssistance("independent", "none"), "independent");
  assert.equal(effectiveStudentAssistance("independent", "unknown"), "unknown");
  assert.equal(effectiveStudentAssistance("unknown", "none"), "unknown");
  assert.equal(effectiveStudentAssistance("independent", "hint"), "hint");
  assert.equal(effectiveStudentAssistance("answer", "hint"), "answer");
  assert.equal(effectiveStudentAssistance("hint", "explanation"), "explanation");
  assert.throws(() => effectiveStudentAssistance("invalid", "none"), { status: 400 });
});

test("idempotent records preserve original result and distinguish altered inputs", t => {
  const db = fixture(t), input = entry();
  const first = recordStudentEvidence(db, input);
  const replay = recordStudentEvidence(db, { ...input, createdAt: "2026-10-15T01:00:00Z" });
  assert.equal(first.replayed, false);
  assert.deepEqual(replay, { ...first, replayed: true });
  assert.equal(db.prepare("SELECT count(*) n FROM student_evidence_events").get().n, 1);
  assert.throws(() => recordStudentEvidence(db, { ...input, evidence: { ...input.evidence, outcome: "incorrect" } }), { status: 409 });
  assert.throws(() => recordStudentEvidence(db, { ...input, userId: "bob" }), { status: 409 });
});

test("revision, evaluation origin and previous exposure remain explicit", t => {
  const db = fixture(t);
  const row = recordStudentEvidence(db, entry({ kind: "focus_exit", evidence: { reported_assistance: "independent", observed_assistance: "none", answer_previously_exposed: true,
    phase: "same_question_retest", outcome: "self_review", assessment_origin: "self_report", elapsed_seconds: 59, details: { focus_id: "synthetic-focus" } } }));
  assert.equal(row.revision, 2);
  assert.equal(row.evidence.effective_assistance, "independent");
  assert.equal(row.evidence.answer_previously_exposed, true);
  assert.equal(row.evidence.assessment_origin, "self_report");
  assert.equal(row.evidence.phase, "same_question_retest");
  assert.equal(row.evidence.confidence, "unknown");
  const read = readStudentEvidence(db, "alice").items[0];
  assert.equal(Object.hasOwn(read, "input_hash"), false);
  assert.equal(Object.hasOwn(read, "user_id"), false);
  assert.equal(Object.hasOwn(read.evidence, "mastered"), false);
});

test("owner-scoped cursor pagination does not mix equal timestamps or other users", t => {
  const db = fixture(t), ids = [];
  for (let i = 0; i < 3; i++) {
    const input = entry({ createdAt: "2026-10-15T01:00:00Z" }); ids.push(input.id); recordStudentEvidence(db, input);
  }
  recordStudentEvidence(db, entry({ userId: "bob" }));
  const page = readStudentEvidence(db, "alice", { limit: 2 });
  assert.deepEqual(page.items.map(row => row.id), [ids[2], ids[1]]);
  const tail = readStudentEvidence(db, "alice", { limit: 2, before: page.next_cursor });
  assert.deepEqual(tail.items.map(row => row.id), [ids[0]]);
  assert.equal(tail.next_cursor, null);
  assert.equal(readStudentEvidence(db, "alice", { kind: "teach_back" }).items.length, 0);
  assert.equal(readStudentEvidence(db, "alice", { questionId: "question-1" }).items.length, 3);
});

test("malformed evidence is rejected without inserting rows", t => {
  const db = fixture(t);
  const invalid = [
    entry({ id: "x" }), entry({ kind: "timer_only" }), entry({ revision: 0 }), entry({ questionId: null }),
    entry({ evidence: { outcome: "mastered" } }), entry({ evidence: { observed_assistance: "independent" } }),
    entry({ evidence: { answer_previously_exposed: "true" } }), entry({ evidence: { elapsed_seconds: -1 } }),
    entry({ evidence: { details: [] } }), entry({ evidence: { details: { text: "x".repeat(16001) } } }),
  ];
  for (const value of invalid) assert.throws(() => recordStudentEvidence(db, value), { status: 400 });
  assert.equal(db.prepare("SELECT count(*) n FROM student_evidence_events").get().n, 0);
  assert.throws(() => readStudentEvidence(db, "alice", { limit: 201 }), { status: 400 });
  assert.throws(() => readStudentEvidence(db, "alice", { before: "bad" }), { status: 400 });
});

test("owner deletion removes evidence and caller transaction rollback remains atomic", t => {
  const db = fixture(t);
  db.exec("BEGIN"); recordStudentEvidence(db, entry()); db.exec("ROLLBACK");
  assert.equal(readStudentEvidence(db, "alice").items.length, 0);
  recordStudentEvidence(db, entry());
  db.prepare("DELETE FROM users WHERE id=?").run("alice");
  assert.equal(db.prepare("SELECT count(*) n FROM student_evidence_events").get().n, 0);
});
