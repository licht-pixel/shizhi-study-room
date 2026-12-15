import { createHash } from "node:crypto";
import { HttpError, dateOnly, studyDay } from "./security.mjs";
import { readStudentEvidence } from "./student-evidence.mjs";
import { practiceConceptKey } from "./practice-evidence.mjs";

const CONFIDENCE = ["confident", "unsure", "guess", "unknown"];
const ASSISTANCE = ["independent", "hint", "explanation", "answer", "unknown"];
const CATEGORIES = ["blind_spot", "needs_review", "assisted_correct", "unverified", "independent_correct"];
const LABELS = {
  blind_spot: "有把握却答错",
  needs_review: "错题回顾",
  assisted_correct: "撤去协助检查",
  unverified: "补充作答证据",
  independent_correct: "间隔巩固（自报独立）",
};
const REASONS = {
  blind_spot: "自报有把握但答错，先澄清误区。",
  needs_review: "本题作答错误，回看概念并重新解题。",
  assisted_correct: "借助提示、解析或已见答案后答对，需要撤去协助再检查。",
  unverified: "当前版本缺少可核验的客观作答证据，先复习并自测。",
  independent_correct: "自报独立且本次答对，仍需间隔复习，不代表长期掌握。",
};
const DAY_MS = 86400000;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function parseLearningMetadata(input) {
  const confidence = input.confidence === undefined ? "unknown" : input.confidence;
  const assistance = input.assistance === undefined ? "unknown" : input.assistance;
  if (!CONFIDENCE.includes(confidence)) throw new HttpError(400, "作答信心应为 confident / unsure / guess / unknown");
  if (!ASSISTANCE.includes(assistance)) throw new HttpError(400, "作答协助应为 independent / hint / explanation / answer / unknown");
  return { confidence, assistance };
}

// Historical snapshots without explicit learning evidence never imply independence.
export function readLearningMetadata(snapshot) {
  const learning = snapshot?.learning;
  return {
    confidence: CONFIDENCE.includes(learning?.confidence) ? learning.confidence : "unknown",
    assistance: ASSISTANCE.includes(learning?.assistance) ? learning.assistance : "unknown",
  };
}

export function learningCategory(outcome, { confidence, assistance }) {
  if (outcome === "incorrect") return confidence === "confident" ? "blind_spot" : "needs_review";
  if (outcome === "correct" && assistance === "independent") return "independent_correct";
  if (outcome === "correct" && ["hint", "explanation", "answer"].includes(assistance)) return "assisted_correct";
  return "unverified";
}

const practiceHref = (bankId, questionId, sessionId) => `/question-banks?bank=${encodeURIComponent(bankId)}&question=${encodeURIComponent(questionId)}${sessionId ? `&session=${encodeURIComponent(sessionId)}` : ""}`;
const hasTable = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

function activityEvidence(db, userId) {
  const sources = new Map();
  const sourceTables = { diagnostic: "diagnostic_inquiries", teach_back: "teach_back_sessions", focus_exit: "focus_exit_tickets" };
  for (const [kind, table] of Object.entries(sourceTables)) if (hasTable(db, table))
    for (const row of db.prepare(`SELECT id FROM ${table} WHERE user_id=?`).all(userId))
      sources.set(`${kind}:${row.id}`, kind === "diagnostic" ? `/diagnostics?inquiry=${encodeURIComponent(row.id)}`
        : kind === "teach_back" ? `/teach-back?session=${encodeURIComponent(row.id)}` : `/focus?ticket=${encodeURIComponent(row.id)}`);
  if (hasTable(db, "practice_sessions")) for (const row of db.prepare(`SELECT s.id,s.bank_id,s.question_id FROM practice_sessions s
    JOIN bank_questions q ON q.id=s.question_id AND q.bank_id=s.bank_id AND q.user_id=s.user_id AND q.revision=s.revision AND q.status='approved'
    JOIN question_banks b ON b.id=s.bank_id AND b.user_id=s.user_id WHERE s.user_id=?`).all(userId))
    sources.set(`practice:${row.id}`, practiceHref(row.bank_id, row.question_id, row.id));
  const events = [];
  if (hasTable(db, "student_evidence_events")) {
    let before;
    do { const page = readStudentEvidence(db, userId, { before, limit: 200 }); events.push(...page.items); before = page.next_cursor; } while (before);
  }
  const seenAttempts = new Set(events.filter(event => event.kind === "practice").flatMap(event => [event.id, event.evidence.details?.attempt_id].filter(Boolean)));
  // Legacy rows stay useful, but one submission is never counted again as a second event.
  const legacy = db.prepare(`SELECT a.*,q.revision current_revision,q.status,q.data question_data FROM bank_attempts a
    JOIN bank_questions q ON q.id=a.question_id AND q.bank_id=a.bank_id AND q.user_id=a.user_id
    JOIN question_banks b ON b.id=a.bank_id AND b.user_id=a.user_id WHERE a.user_id=? ORDER BY a.rowid DESC`).all(userId);
  for (const row of legacy) if (!seenAttempts.has(row.id)) {
    const snapshot = JSON.parse(row.snapshot), learning = readLearningMetadata(snapshot), question = JSON.parse(row.question_data);
    const sameVersion = row.revision === row.current_revision;
    events.push({ id: row.id, kind: "practice", source_id: row.id, question_id: row.question_id, revision: row.revision,
      concept_key: sameVersion ? practiceConceptKey({ ...question, id: row.question_id }) : `question:${row.question_id}`,
      created_at: row.created_at, legacy: true, evidence: { confidence: learning.confidence, reported_assistance: learning.assistance,
        observed_assistance: "unknown", effective_assistance: learning.assistance, outcome: row.outcome,
        assessment_origin: snapshot.type && snapshot.type !== "short_answer" ? "deterministic" : "none", phase: "unknown",
        answer_previously_exposed: learning.assistance === "answer", elapsed_seconds: null,
        details: { uncertainty: "历史作答未记录站内协助与阶段；不能据此证明独立或迁移" } },
      legacy_url: sameVersion && row.status === "approved" ? practiceHref(row.bank_id, row.question_id) : null });
  }
  return events.map(event => {
    const value = event.evidence, detail = value.details || {}, reopen = event.legacy ? event.legacy_url : sources.get(`${event.kind}:${event.source_id}`) || null;
    return { id: event.id, kind: event.kind, source_id: event.source_id, question_id: event.question_id, revision: event.revision,
      concept_key: /^(card|tag|question):.{1,176}$/u.test(event.concept_key) && event.concept_key.length <= 180 ? event.concept_key : "",
      created_at: event.created_at, legacy: !!event.legacy, reopen_url: reopen, source_available: !!reopen,
      confidence: value.confidence, reported_assistance: value.reported_assistance, observed_assistance: value.observed_assistance,
      effective_assistance: value.effective_assistance, outcome: value.outcome, assessment_origin: value.assessment_origin,
      phase: value.phase, answer_previously_exposed: value.answer_previously_exposed, elapsed_seconds: value.elapsed_seconds,
      same_question_delay_seconds: Number.isFinite(detail.same_question_delay_seconds) ? detail.same_question_delay_seconds : null,
      summary: typeof detail.summary === "string" ? detail.summary.slice(0, 400) : "",
      uncertainty: typeof detail.uncertainty === "string" ? detail.uncertainty.slice(0, 400) : "暂无充分证据确认独立、长期保持或迁移" };
  }).sort((a, b) => compare(b.created_at, a.created_at) || compare(b.id, a.id));
}

function conceptEvidence(events) {
  const groups = new Map();
  for (const event of events) {
    // Unknown concepts are kept separate rather than joined by a guessed topic.
    const key = event.concept_key || `unknown:${event.id}`;
    if (!groups.has(key)) groups.set(key, { concept_key: event.concept_key, label: event.concept_key?.split(":").slice(1).join(":") || "未关联概念",
      event_count: 0, kinds: [], origins: {}, unresolved_count: 0, deterministic_correct_count: 0, last_activity_at: event.created_at, sources: [] });
    const group = groups.get(key); group.event_count++;
    if (!group.kinds.includes(event.kind)) group.kinds.push(event.kind);
    group.origins[event.assessment_origin] = (group.origins[event.assessment_origin] || 0) + 1;
    if (event.assessment_origin === "deterministic" && event.outcome === "correct") group.deterministic_correct_count++;
    else group.unresolved_count++;
    if (event.reopen_url && !group.sources.some(source => source.reopen_url === event.reopen_url))
      group.sources.push({ kind: event.kind, reopen_url: event.reopen_url });
  }
  return [...groups.values()].map(group => ({ ...group, sources: group.sources.slice(0, 8),
    interpretation: "仅归集相同概念标识的活动；标签相同不保证同一能力，规则答对也不抵消未核验的解释或反思" }));
}

function readEvidence(db, userId, today = studyDay()) {
  const banks = db.prepare(`SELECT b.id,b.name,count(q.id) approved_count FROM question_banks b
    LEFT JOIN bank_questions q ON q.bank_id=b.id AND q.user_id=b.user_id AND q.status='approved'
    WHERE b.user_id=? GROUP BY b.id ORDER BY b.id`).all(userId).map(row => ({ ...row }));
  // The existing owner quota is 10000 questions: return all approved items, not the 20-attempt history window.
  // rowid orders completed inserts even when multiple attempts share the same timestamp.
  const rows = db.prepare(`SELECT q.id question_id,q.bank_id,b.name bank_name,q.revision,q.updated_at,q.fingerprint,
    q.data question_data,json_extract(q.data,'$.stem') stem,json_extract(q.data,'$.type') type,
    (SELECT count(*) FROM bank_attempts n WHERE n.user_id=q.user_id AND n.question_id=q.id AND n.revision=q.revision) attempt_count,
    (SELECT count(*) FROM bank_attempts n WHERE n.user_id=q.user_id AND n.question_id=q.id AND n.revision=q.revision AND n.outcome='incorrect') incorrect_count,
    a.id attempt_id,a.outcome,a.created_at last_attempt_at,
    json_extract(a.snapshot,'$.learning.confidence') confidence,json_extract(a.snapshot,'$.learning.assistance') assistance
    FROM bank_questions q JOIN question_banks b ON b.id=q.bank_id AND b.user_id=q.user_id
    LEFT JOIN bank_attempts a ON a.rowid=(SELECT prior.rowid FROM bank_attempts prior
      WHERE prior.user_id=q.user_id AND prior.question_id=q.id AND prior.bank_id=q.bank_id AND prior.revision=q.revision
      ORDER BY prior.rowid DESC LIMIT 1)
    WHERE q.user_id=? AND q.status='approved' ORDER BY q.bank_id,q.ordinal,q.id`).all(userId);
  const events = activityEvidence(db, userId), concepts = conceptEvidence(events);
  const conceptMap = new Map(concepts.filter(group => group.concept_key).map(group => [group.concept_key, group]));
  const eventMap = new Map(events.map(event => [event.id, event]));
  const questionBanks = new Map(rows.map(row => [row.question_id, row.bank_id]));
  const summary = { blind_spot: 0, needs_review: 0, assisted_correct: 0, independent_correct: 0, unverified: 0 };
  const items = rows.map(row => {
    const event = eventMap.get(row.attempt_id);
    const learning = event && !event.legacy ? { confidence: event.confidence,
      assistance: event.answer_previously_exposed ? "answer" : event.effective_assistance } : readLearningMetadata({ learning: row });
    const outcome = row.attempt_id ? (row.type === "short_answer" ? "self_review" : row.outcome) : null;
    const category = learningCategory(outcome, learning);
    summary[category]++;
    const conceptKey = practiceConceptKey({ ...JSON.parse(row.question_data), id: row.question_id });
    const concept = conceptMap.get(conceptKey);
    const delayDays = row.last_attempt_at ? Math.max(0, Math.floor((Date.parse(today) - Date.parse(row.last_attempt_at)) / DAY_MS)) : null;
    const priority = (5 - CATEGORIES.indexOf(category)) * 100 + Math.min(30, row.incorrect_count * 10)
      + Math.min(60, delayDays || 0) + (["unsure", "guess"].includes(learning.confidence) ? 10 : 0)
      + Math.min(20, (concept?.unresolved_count || 0) * 5);
    const reason = `${REASONS[category]} 当前版本${row.attempt_count}次作答、${row.incorrect_count}次错误；${delayDays === null ? "尚未作答" : `距最近作答约${delayDays}天`}。同概念另有${concept?.unresolved_count || 0}条待核验证据；优先级是排程规则，不是能力分数。`;
    return {
      question_id: row.question_id, bank_id: row.bank_id, bank_name: row.bank_name, stem: row.stem,
      revision: row.revision, category, ...learning, outcome, last_attempt_at: row.last_attempt_at,
      concept_key: conceptKey, attempt_count: row.attempt_count, incorrect_count: row.incorrect_count, delay_days: delayDays,
      priority_weight: priority, priority_reason: reason, reopen_url: practiceHref(row.bank_id, row.question_id),
      source_url: concept?.sources.find(source => source.kind !== "practice")?.reopen_url || null,
      assessment_origin: event?.assessment_origin || "none",
      observed_assistance: event?.observed_assistance || "unknown", phase: event?.phase || null,
      answer_previously_exposed: event?.answer_previously_exposed || false,
    };
  });
  // Include attempt identity as well as visible state, so equal-looking newer evidence also expires a preview.
  const proof = rows.map(row => ({
    question_id: row.question_id, bank_id: row.bank_id, revision: row.revision, updated_at: row.updated_at,
    fingerprint: row.fingerprint, attempt_id: row.attempt_id,
  }));
  const activitySummary = { practice: 0, diagnostic: 0, teach_back: 0, focus_exit: 0 };
  for (const event of events) activitySummary[event.kind]++;
  return { insights: { summary, items, banks, activity_summary: activitySummary, concepts, events: events.slice(0, 200),
    event_count: events.length, events_limited: events.length > 200 }, proof: [...proof, ...events.map(event => ({
      question_id: event.question_id || event.id, bank_id: questionBanks.get(event.question_id),
      event_id: event.id, concept_key: event.concept_key, available: event.source_available, created_at: event.created_at }))] };
}

export function readStudyInsights(db, userId, today = studyDay()) {
  return readEvidence(db, userId, today).insights;
}

export function canonicalHash(value) {
  const canonical = item => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") return Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])]));
    return item;
  };
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

// Structural validation is also used for idempotent retries after the original exam date.
export function normalizeRevisionInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "复习参数必须是对象");
  const { bank_ids, exam_date, daily_minutes } = input;
  if (!Array.isArray(bank_ids) || bank_ids.length < 1 || bank_ids.length > 20 ||
    bank_ids.some(id => typeof id !== "string" || !id || id.length > 80 || id.trim() !== id) ||
    new Set(bank_ids).size !== bank_ids.length) throw new HttpError(400, "请选择1–20个不重复的题库ID");
  if (typeof exam_date !== "string" || !exam_date) throw new HttpError(400, "考试日期应为 YYYY-MM-DD");
  dateOnly(exam_date);
  if (!Number.isInteger(daily_minutes) || daily_minutes < 10 || daily_minutes > 240)
    throw new HttpError(400, "每日复习时间应为10–240的整数分钟");
  return { bank_ids: [...bank_ids].sort(compare), exam_date, daily_minutes };
}

function taskTitle(item, phase) {
  const prefix = `${phase === "retest" ? "延迟再测" : "复习"}｜${LABELS[item.category]}｜`;
  const topic = item.stem.replace(/\s+/gu, " ").trim();
  return prefix + topic.slice(0, 200 - prefix.length).replace(/[\uD800-\uDBFF]$/u, "");
}

export function createRevisionPreview(input, insights, today = studyDay(), proof = []) {
  const normalized = normalizeRevisionInput(input);
  const { bank_ids, exam_date, daily_minutes } = normalized;
  const days = (Date.parse(exam_date) - Date.parse(today)) / DAY_MS;
  if (!Number.isInteger(days) || days < 1 || days > 90)
    throw new HttpError(400, "考试日期须晚于北京时间今天，且在未来90天内");
  const bankMap = new Map(insights.banks.map(bank => [bank.id, bank]));
  const banks = bank_ids.map(id => {
    const bank = bankMap.get(id);
    if (!bank) throw new HttpError(404, "题库不存在");
    if (!bank.approved_count) throw new HttpError(400, "所选题库必须各有至少一道已审核题目");
    return bank;
  });
  const selected = new Set(bank_ids);
  const items = insights.items.filter(item => selected.has(item.bank_id)).sort((a, b) =>
    (b.priority_weight || 0) - (a.priority_weight || 0) || CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || compare(a.bank_id, b.bank_id) || compare(a.question_id, b.question_id));
  const slotsPerDay = Math.floor(daily_minutes / 10);
  const capacity = days * slotsPerDay;
  const used = Array(days).fill(0);
  const tasks = [], reviews = [];
  const dueDate = day => new Date(Date.parse(today) + day * DAY_MS).toISOString().slice(0, 10);
  const addTask = (item, day, phase) => {
    used[day]++;
    tasks.push({
      question_id: item.question_id, bank_id: item.bank_id, title: taskTitle(item, phase), due_date: dueDate(day), minutes: 10,
      reason: phase === "review" ? item.priority_reason || REASONS[item.category] : "复习至少3天后再测；原题再测仅检查保持情况，不是新题迁移证明。", phase,
      reopen_url: item.reopen_url || practiceHref(item.bank_id, item.question_id), source_url: item.source_url || null,
      concept_key: item.concept_key || "",
    });
  };
  // Reserve every possible first review before using any spare capacity for retests.
  for (let i = 0; i < Math.min(items.length, capacity); i++) {
    const day = Math.floor(i / slotsPerDay);
    addTask(items[i], day, "review");
    reviews.push({ item: items[i], day });
  }
  let retests = 0;
  for (const review of reviews) {
    const interval = review.item.category === "independent_correct" && review.item.attempt_count > 1 && review.item.delay_days >= 3 ? 5 : 3;
    let day = review.day + interval;
    while (day < days && used[day] >= slotsPerDay) day++;
    if (day < days) { addTask(review.item, day, "retest"); retests++; }
  }
  tasks.sort((a, b) => compare(a.due_date, b.due_date));
  const unscheduled_count = items.length - reviews.length;
  const warnings = [
    "独立完成属于学生自报；本次答对不代表长期掌握，简答题仍需自行核对。",
    "计划只使用所选题库已有题目；同题延迟再测不是新题迁移能力证明。",
  ];
  if (daily_minutes % 10) warnings.push(`按10分钟完整时段安排，每日剩余${daily_minutes % 10}分钟不填入任务。`);
  if (unscheduled_count) warnings.push(`考前容量不足，${unscheduled_count}道题尚未安排首次复习；可增加每日时间或缩小题库范围。`);
  if (retests < reviews.length) warnings.push(`${reviews.length - retests}道已安排复习的题因容量或3天间隔不足未安排再测；首次复习优先。`);
  const schedule = { exam_date, daily_minutes, tasks, total_minutes: tasks.length * 10, unscheduled_count, warnings };
  const selectedConcepts = new Set(items.map(item => item.concept_key).filter(Boolean));
  const evidence = proof.filter(item => selected.has(item.bank_id) || selectedConcepts.has(item.concept_key)).sort((a, b) => compare(a.question_id, b.question_id));
  const preview_hash = canonicalHash({ version: 2, today, input: normalized, banks, items, evidence, schedule });
  return { preview_hash, ...schedule };
}

export function previewStudyRevision(db, userId, input, today = studyDay()) {
  const { insights, proof } = readEvidence(db, userId, today);
  return createRevisionPreview(input, insights, today, proof);
}
