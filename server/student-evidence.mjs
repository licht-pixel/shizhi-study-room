import { createHash } from "node:crypto";
import { HttpError } from "./security.mjs";

const kinds = new Set(["practice", "diagnostic", "teach_back", "focus_exit"]);
const confidenceValues = new Set(["confident", "unsure", "guess", "unknown"]);
const reportedValues = new Set(["independent", "hint", "explanation", "answer", "unknown"]);
const observedValues = new Set(["none", "hint", "explanation", "answer", "unknown"]);
const outcomeValues = new Set(["correct", "incorrect", "partial", "self_review", "uncertain", "skipped"]);
const originValues = new Set(["deterministic", "model", "self_report", "none"]);
const phaseValues = new Set(["initial", "same_question_retest", "transfer", "reflection"]);
const rank = { independent: 0, none: 0, unknown: 0, hint: 1, explanation: 2, answer: 3 };
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, label, max = 120) => {
  if (typeof value !== "string" || !value.trim() || value.length > max || value !== value.trim())
    throw new HttpError(400, `${label}格式无效`);
  return value;
};
const choice = (value, values, fallback, label) => {
  const result = value === undefined ? fallback : value;
  if (!values.has(result)) throw new HttpError(400, `${label}格式无效`);
  return result;
};
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
};
const digest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

// Observed means activity inside this application, not surveillance of outside help.
// Prior answer exposure is stored separately: a delayed same-question recall is not transfer proof.
export function effectiveStudentAssistance(reported = "unknown", observed = "unknown") {
  choice(reported, reportedValues, "unknown", "自报协助");
  choice(observed, observedValues, "unknown", "站内协助");
  if (rank[reported] || rank[observed]) return rank[observed] > rank[reported] ? observed : reported;
  return reported === "independent" && observed === "none" ? "independent" : "unknown";
}

export function ensureStudentEvidenceSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS student_evidence_events (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, source_id TEXT NOT NULL, question_id TEXT, revision INTEGER,
    concept_key TEXT NOT NULL DEFAULT '', data TEXT NOT NULL, input_hash TEXT NOT NULL,
    created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS student_evidence_owner ON student_evidence_events(user_id,created_at);
    CREATE INDEX IF NOT EXISTS student_evidence_question ON student_evidence_events(user_id,question_id,revision);
    CREATE INDEX IF NOT EXISTS student_evidence_source ON student_evidence_events(user_id,kind,source_id);`);
}

function publicEvent(row) {
  return { id: row.id, kind: row.kind, source_id: row.source_id, question_id: row.question_id,
    revision: row.revision, concept_key: row.concept_key, evidence: JSON.parse(row.data), created_at: row.created_at };
}

// Internal API only: each owning route must verify source ownership and calculate its result.
// Call inside the same SQLite transaction that commits the owning activity.
export function recordStudentEvidence(db, input) {
  if (!object(input) || !object(input.evidence)) throw new HttpError(400, "学习证据格式无效");
  const id = text(input.id, "证据请求ID", 80), userId = text(input.userId, "用户ID", 80);
  if (!/^[a-zA-Z0-9_-]{16,80}$/.test(id)) throw new HttpError(400, "证据请求ID格式无效");
  const kind = choice(input.kind, kinds, null, "证据来源"), sourceId = text(input.sourceId, "来源ID");
  const questionId = input.questionId == null ? null : text(input.questionId, "题目ID", 80);
  const revision = input.revision == null ? null : input.revision;
  if ((questionId && (!Number.isSafeInteger(revision) || revision < 1)) || (!questionId && revision !== null))
    throw new HttpError(400, "题目证据需绑定有效版本");
  const conceptKey = input.conceptKey === undefined || input.conceptKey === "" ? "" : text(input.conceptKey, "概念标识", 180);
  const value = input.evidence;
  const reported = choice(value.reported_assistance, reportedValues, "unknown", "自报协助");
  const observed = choice(value.observed_assistance, observedValues, "unknown", "站内协助");
  const elapsed = value.elapsed_seconds === undefined ? null : value.elapsed_seconds;
  if (elapsed !== null && (!Number.isSafeInteger(elapsed) || elapsed < 0 || elapsed > 14400))
    throw new HttpError(400, "作答时长格式无效");
  if (value.answer_previously_exposed !== undefined && typeof value.answer_previously_exposed !== "boolean")
    throw new HttpError(400, "历史答案曝光格式无效");
  const details = value.details === undefined ? {} : value.details;
  if (!object(details)) throw new HttpError(400, "证据详情必须为对象");
  let detailText;
  try { detailText = JSON.stringify(details); } catch { throw new HttpError(400, "证据详情格式无效"); }
  if (detailText.length > 16000) throw new HttpError(400, "证据详情过长");
  const evidence = {
    confidence: choice(value.confidence, confidenceValues, "unknown", "作答信心"),
    reported_assistance: reported, observed_assistance: observed,
    effective_assistance: effectiveStudentAssistance(reported, observed),
    outcome: choice(value.outcome, outcomeValues, "uncertain", "学习结果"),
    assessment_origin: choice(value.assessment_origin, originValues, "none", "评估来源"),
    phase: choice(value.phase, phaseValues, "initial", "学习阶段"),
    answer_previously_exposed: value.answer_previously_exposed ?? false,
    elapsed_seconds: elapsed, details: JSON.parse(detailText),
  };
  const createdAt = input.createdAt ?? new Date().toISOString();
  if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) throw new HttpError(400, "证据时间格式无效");
  const inputHash = digest({ id, userId, kind, sourceId, questionId, revision, conceptKey, evidence });
  const prior = db.prepare("SELECT * FROM student_evidence_events WHERE id=?").get(id);
  if (prior) {
    if (prior.user_id !== userId || prior.input_hash !== inputHash) throw new HttpError(409, "证据请求ID已用于其他内容");
    return { ...publicEvent(prior), replayed: true };
  }
  db.prepare("INSERT INTO student_evidence_events(id,user_id,kind,source_id,question_id,revision,concept_key,data,input_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(id, userId, kind, sourceId, questionId, revision, conceptKey, JSON.stringify(evidence), inputHash, createdAt);
  return { id, kind, source_id: sourceId, question_id: questionId, revision, concept_key: conceptKey, evidence, created_at: createdAt, replayed: false };
}

export function readStudentEvidence(db, userId, { kind, sourceId, questionId, before, limit = 100 } = {}) {
  text(userId, "用户ID", 80);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, "证据分页数量应为1–200");
  const cursor = before === undefined || before === null ? Number.MAX_SAFE_INTEGER : Number(before);
  if (!Number.isSafeInteger(cursor) || cursor < 1) throw new HttpError(400, "证据游标无效");
  const filters = ["user_id=?", "rowid<?"], values = [userId, cursor];
  for (const [column, value] of [["kind", kind], ["source_id", sourceId], ["question_id", questionId]]) {
    if (value === undefined) continue;
    if (column === "kind") choice(value, kinds, null, "证据来源"); else text(value, "证据筛选", 120);
    filters.push(`${column}=?`); values.push(value);
  }
  const rows = db.prepare(`SELECT rowid AS cursor,* FROM student_evidence_events WHERE ${filters.join(" AND ")} ORDER BY rowid DESC LIMIT ?`).all(...values, limit + 1);
  return { items: rows.slice(0, limit).map(publicEvent), next_cursor: rows.length > limit ? String(rows[limit - 1].cursor) : null };
}
