import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { studyDay } from "../server/security.mjs";
import { recordStudentEvidence } from "../server/student-evidence.mjs";
import { transaction } from "../server/db.mjs";
import { readStudyInsights } from "../server/study-insights.mjs";
import { bankFixture, jsonInput, objective } from "./helpers/question-bank.mjs";

const good = response => { assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };
const addDays = (day, days) => new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);
const params = (bank, extra = {}) => ({ bank_ids: [bank.id], exam_date: addDays(studyDay(), 7), daily_minutes: 20, ...extra });
const attemptUrl = q => `/question-banks/${q.bank_id}/questions/${q.id}/attempts`;
const answerInput = (q, extra = {}) => ({ request_id: randomUUID(), revision: q.revision, answer: "A", confidence: "confident", assistance: "independent", ...extra });
async function approvedBank(f, count = 1, extra = {}) {
  const bank = good(await f.build(jsonInput(Array.from({ length: count }, (_, i) => ({ ...objective, stem: `合成知识点${i}？` })), extra)));
  bank.questions = await Promise.all(bank.questions.map(async q => good(await f.approve(q))));
  return bank;
}
function storedAttempt(f, q, { uid = "alice", answer = "A", outcome = "correct", learning, stamp = "2026-01-01T00:00:00.000Z", id = randomUUID() } = {}) {
  const snapshot = { stem: q.stem, options: q.options, reference_answer: q.answer, explanation: "PRIVATE_EXPLANATION", feedback: "PRIVATE_FEEDBACK", ...(learning ? { learning } : {}) };
  f.db.prepare("INSERT INTO bank_attempts VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, q.id, q.bank_id, uid, q.revision, answer, outcome, JSON.stringify(snapshot), stamp);
  return { id, snapshot };
}
function noModel(f) {
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ai_usage").get().n, 0);
}
const counts = f => ({
  plans: f.db.prepare("SELECT count(*) n FROM plans").get().n,
  tasks: f.db.prepare("SELECT count(*) n FROM tasks").get().n,
  imports: f.db.prepare("SELECT count(*) n FROM study_revision_imports").get().n,
});

test("作答元数据保持9列兼容，重放返回存储判分，变更元数据409，非法枚举400", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0];
  assert.equal(f.db.prepare("PRAGMA table_info(bank_attempts)").all().length, 9);
  const input = answerInput(q);
  const first = await f.request(attemptUrl(q), "POST", input);
  assert.equal(first.status, 201);
  assert.deepEqual(first.data.learning, { confidence: "confident", assistance: "answer" });
  const before = f.db.prepare("SELECT * FROM bank_attempts WHERE id=?").get(input.request_id);
  const snapshot = JSON.parse(before.snapshot); snapshot.feedback = "已存储的判分说明";
  f.db.prepare("UPDATE bank_attempts SET snapshot=? WHERE id=?").run(JSON.stringify(snapshot), input.request_id);
  const replay = good(await f.request(attemptUrl(q), "POST", input));
  assert.equal(replay.feedback, snapshot.feedback);
  assert.equal(replay.outcome, first.data.outcome);
  assert.deepEqual(replay.learning, first.data.learning);
  for (const patch of [{ confidence: "unsure" }, { assistance: "hint" }, { answer: "B" }, { revision: q.revision + 1 }])
    assert.equal((await f.request(attemptUrl(q), "POST", { ...input, ...patch })).status, 409);
  for (const patch of [{ confidence: null }, { assistance: null }, { confidence: "sure" }, { assistance: "AI" }, { confidence: 1 }, { assistance: [] }])
    assert.equal((await f.request(attemptUrl(q), "POST", answerInput(q, patch))).status, 400);
  const history = good(await f.request(`/question-banks/${bank.id}/attempts`));
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].learning, first.data.learning);
  assert.equal(history[0].snapshot.feedback, snapshot.feedback);
  assert.equal(f.db.prepare("SELECT count(*) n FROM bank_attempts").get().n, 1);
  noModel(f);
});

test("已暴露参考答案的同题后续作答不能算独立，重试保留原提交和有效协助", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0];
  const firstInput = answerInput(q, { answer: "B" });
  assert.equal((await f.request(attemptUrl(q), "POST", firstInput)).status, 201);
  assert.equal(good(await f.request("/study-insights")).items[0].category, "blind_spot");
  const nextInput = answerInput(q), next = await f.request(attemptUrl(q), "POST", nextInput);
  assert.equal(next.status, 201);
  assert.deepEqual(next.data.learning, { confidence: "confident", assistance: "answer" });
  assert.deepEqual(good(await f.request(attemptUrl(q), "POST", nextInput)), next.data);
  assert.equal((await f.request(attemptUrl(q), "POST", { ...nextInput, assistance: "answer" })).status, 409);
  const insights = good(await f.request("/study-insights"));
  assert.equal(insights.items[0].category, "assisted_correct");
  assert.deepEqual(insights.summary, { blind_spot: 0, needs_review: 0, assisted_correct: 1, independent_correct: 0, unverified: 0 });
  assert.equal(good(await f.request(attemptUrl(q), "POST", firstInput)).learning.assistance, "answer");
  const latest = await f.request(attemptUrl(q), "POST", answerInput(q, { assistance: "hint" }));
  assert.equal(latest.data.learning.assistance, "answer");
  noModel(f);
});

test("历史快照和未填写元数据始终未知，不回填历史；历史作答同样计入答案暴露", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f, 2), [legacy, fresh] = bank.questions;
  const old = storedAttempt(f, legacy);
  const original = f.db.prepare("SELECT * FROM bank_attempts WHERE id=?").get(old.id);
  const response = await f.request(attemptUrl(fresh), "POST", { request_id: randomUUID(), revision: fresh.revision, answer: "A" });
  assert.equal(response.status, 201);
  assert.deepEqual(response.data.learning, { confidence: "unknown", assistance: "answer" });
  const history = good(await f.request(`/question-banks/${bank.id}/attempts`));
  assert.deepEqual(history.find(row => row.id === old.id).learning, { confidence: "unknown", assistance: "unknown" });
  const replay = good(await f.request(attemptUrl(legacy), "POST", { request_id: old.id, revision: legacy.revision, answer: "A" }));
  assert.equal(replay.feedback, "PRIVATE_FEEDBACK");
  assert.deepEqual(replay.learning, { confidence: "unknown", assistance: "unknown" });
  assert.equal((await f.request(attemptUrl(legacy), "POST", answerInput(legacy, { request_id: old.id }))).status, 409);
  assert.equal(good(await f.request("/study-insights")).summary.unverified, 1);
  assert.equal(good(await f.request("/study-insights")).summary.assisted_correct, 1);
  assert.deepEqual(f.db.prepare("SELECT * FROM bank_attempts WHERE id=?").get(old.id), original);
  const after = await f.request(attemptUrl(legacy), "POST", answerInput(legacy));
  assert.equal(after.data.learning.assistance, "answer");
  good(await f.approve({ ...legacy, type: "true_false", options: [], answer: "false" }));
  assert.deepEqual(good(await f.request(attemptUrl(legacy), "POST", { request_id: old.id, revision: legacy.revision, answer: "A" })), replay);
  assert.deepEqual(f.db.prepare("SELECT * FROM bank_attempts WHERE id=?").get(old.id), original);
  noModel(f);
});

test("汇总仅用当前已审核revision最新证据，简答不自动掌握且无答案解析泄露", async t => {
  const f = await bankFixture(t);
  const questions = [
    ...Array.from({ length: 6 }, (_, i) => ({ ...objective, stem: `分类题${i}？`, explanation: "PRIVATE_EXPLANATION" })),
    { type: "short_answer", stem: "解释短答知识点", options: [], answer: "PRIVATE_ANSWER", explanation: "PRIVATE_EXPLANATION" },
    { ...objective, stem: "未审核草稿" },
  ];
  const bank = good(await f.build(jsonInput(questions)));
  const approved = [];
  for (const q of bank.questions.slice(0, 7)) approved.push(good(await f.approve(q)));
  const patches = [
    { answer: "B" }, { answer: "B", confidence: "unsure" }, { assistance: "hint" },
    {}, { confidence: "unknown", assistance: "unknown" }, null, { answer: "PRIVATE_ANSWER" },
  ];
  for (let i = 0; i < patches.length; i++) if (patches[i])
    assert.equal((await f.request(attemptUrl(approved[i]), "POST", answerInput(approved[i], patches[i]))).status, 201);
  let insights = good(await f.request("/study-insights"));
  assert.deepEqual(Object.keys(insights).sort(), ["activity_summary", "banks", "concepts", "event_count", "events", "events_limited", "items", "summary"]);
  assert.deepEqual(insights.summary, { blind_spot: 1, needs_review: 1, assisted_correct: 3, independent_correct: 0, unverified: 2 });
  assert.equal(insights.banks[0].approved_count, 7);
  assert.equal(insights.items.length, 7);
  for (const item of insights.items) {
    for (const key of ["question_id", "bank_id", "bank_name", "stem", "revision", "category", "confidence", "assistance", "outcome", "last_attempt_at", "reopen_url", "priority_reason", "attempt_count", "delay_days", "assessment_origin"]) assert.ok(Object.hasOwn(item, key), key);
    assert.match(item.reopen_url, /\/question-banks\?bank=.*&question=/);
  }
  assert.doesNotMatch(JSON.stringify(insights), /PRIVATE_|reference_answer|feedback|explanation/);
  assert.equal(insights.items.find(item => item.question_id === approved[6].id).outcome, "self_review");
  const oldInput = answerInput(approved[3]);
  const revised = good(await f.approve({ ...approved[3], stem: "已修订的新题干", answer: "B" }));
  insights = good(await f.request("/study-insights"));
  const invalidated = insights.items.find(item => item.question_id === revised.id);
  assert.equal(invalidated.category, "unverified"); assert.equal(invalidated.outcome, null); assert.equal(invalidated.last_attempt_at, null);
  assert.equal(invalidated.confidence, "unknown"); assert.equal(invalidated.assistance, "unknown");
  assert.equal((await f.request(attemptUrl(revised), "POST", oldInput)).status, 409);
  assert.equal((await f.request(attemptUrl(revised), "POST", answerInput(revised, { answer: "B" }))).data.learning.assistance, "answer");
  noModel(f);
});

test("同ID重放即使题目已改版仍返回原版快照，不重新判分或写新行", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0], input = answerInput(q);
  const first = await f.request(attemptUrl(q), "POST", input);
  good(await f.approve({ ...q, type: "true_false", stem: "改版为判断题", options: [], answer: "false" }));
  assert.deepEqual(good(await f.request(attemptUrl(q), "POST", input)), first.data);
  assert.equal(f.db.prepare("SELECT count(*) n FROM bank_attempts").get().n, 1);
});

test("按用户隔离、鉴权和CSRF仍生效；同时间戳按完成插入顺序选最新", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0];
  storedAttempt(f, q, { uid: "bob", outcome: "incorrect", learning: { confidence: "confident", assistance: "independent" } });
  assert.deepEqual(good(await f.request("/study-insights", "GET", undefined, "bob")), { summary: { blind_spot: 0, needs_review: 0, assisted_correct: 0, independent_correct: 0, unverified: 0 }, items: [], banks: [], activity_summary: { practice: 0, diagnostic: 0, teach_back: 0, focus_exit: 0 }, concepts: [], events: [], event_count: 0, events_limited: false });
  assert.equal(good(await f.request("/study-insights")).summary.unverified, 1);
  storedAttempt(f, q, { outcome: "incorrect", learning: { confidence: "confident", assistance: "independent" } });
  storedAttempt(f, q, { learning: { confidence: "unsure", assistance: "answer" } });
  assert.equal(good(await f.request("/study-insights")).items[0].category, "assisted_correct");
  const input = params(bank), preview = good(await f.request("/study-insights/preview", "POST", input));
  const commit = { ...input, preview_hash: preview.preview_hash, request_id: randomUUID() };
  assert.equal((await f.request("/study-insights/preview", "POST", input, "bob")).status, 404);
  assert.equal((await f.request("/study-insights/plan", "POST", commit, "bob")).status, 404);
  assert.equal((await f.request("/study-insights", "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request("/study-insights/preview", "POST", input, "alice", { "X-Study-CSRF": "" })).status, 403);
  assert.equal((await f.request("/study-insights/plan", "POST", commit, "alice", { "X-Study-CSRF": "" })).status, 403);
  assert.deepEqual(counts(f), { plans: 0, tasks: 0, imports: 0 });
  noModel(f);
});

test("汇总覆盖全量已审核题，不受20次历史窗口影响，过载预览不溢出容量", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f, 25);
  for (const q of bank.questions) storedAttempt(f, q, { learning: { confidence: "confident", assistance: "independent" } });
  assert.equal(good(await f.request(`/question-banks/${bank.id}/attempts`)).length, 20);
  const insights = good(await f.request("/study-insights"));
  assert.equal(insights.items.length, 25); assert.equal(insights.summary.independent_correct, 25);
  const input = params(bank, { exam_date: addDays(studyDay(), 1), daily_minutes: 19 });
  const first = good(await f.request("/study-insights/preview", "POST", input));
  assert.deepEqual(good(await f.request("/study-insights/preview", "POST", input)), first);
  assert.equal(first.tasks.length, 1); assert.equal(first.total_minutes, 10); assert.equal(first.unscheduled_count, 24);
  assert.equal(first.tasks[0].due_date, studyDay()); assert.equal(first.tasks[0].phase, "review");
  assert.match(first.warnings.join("\n"), /24道题尚未安排/);
  noModel(f);
});

test("预览和确认都校验输入：空库、重复库、日期及分钟拒绝且不写计划", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f);
  const draft = good(await f.build(jsonInput()));
  const input = params(bank), preview = good(await f.request("/study-insights/preview", "POST", input));
  const invalid = [
    { bank_ids: [] }, { bank_ids: [bank.id, bank.id] }, { bank_ids: Array.from({ length: 21 }, () => randomUUID()) },
    { bank_ids: [draft.id] }, { exam_date: studyDay() }, { exam_date: addDays(studyDay(), 91) },
    { exam_date: "2027-02-29" }, { exam_date: "2028-02-30" }, { daily_minutes: 9 }, { daily_minutes: 241 }, { daily_minutes: "20" },
  ];
  for (const patch of invalid) {
    assert.equal((await f.request("/study-insights/preview", "POST", { ...input, ...patch })).status, 400);
    assert.equal((await f.request("/study-insights/plan", "POST", { ...input, ...patch, preview_hash: preview.preview_hash, request_id: randomUUID() })).status, 400);
  }
  for (const patch of [{ request_id: "not-a-uuid" }, { preview_hash: "bad" }, { title: "" }, { title: "长".repeat(121) }])
    assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id: randomUUID(), ...patch })).status, 400);
  assert.deepEqual(counts(f), { plans: 0, tasks: 0, imports: 0 });
});

test("新证据、同类别新作答及题目改版使预览过期409，失败不占用请求ID", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0], input = params(bank);
  let preview = good(await f.request("/study-insights/preview", "POST", input));
  const request_id = randomUUID();
  assert.equal((await f.request(attemptUrl(q), "POST", answerInput(q, { assistance: "answer" }))).status, 201);
  assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id })).status, 409);
  preview = good(await f.request("/study-insights/preview", "POST", input));
  assert.equal((await f.request(attemptUrl(q), "POST", answerInput(q, { assistance: "answer" }))).status, 201);
  assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id })).status, 409);
  preview = good(await f.request("/study-insights/preview", "POST", input));
  good(await f.approve({ ...q, stem: "预览后更新题目" }));
  assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id })).status, 409);
  assert.deepEqual(counts(f), { plans: 0, tasks: 0, imports: 0 });
  preview = good(await f.request("/study-insights/preview", "POST", input));
  assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id })).status, 201);
  noModel(f);
});

test("确认原子追加现有plans/tasks；并发同请求只创建一次，重试不受后来证据影响", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f, 4), input = params(bank);
  const oldPlan = await f.request("/plans", "POST", { title: "保留已有目标", due_date: "" });
  const oldTask = await f.request("/tasks", "POST", { title: "保留已有任务", plan_id: oldPlan.data.id, due_date: "" });
  const beforePlan = f.db.prepare("SELECT * FROM plans WHERE id=?").get(oldPlan.data.id);
  const beforeTask = f.db.prepare("SELECT * FROM tasks WHERE id=?").get(oldTask.data.id);
  const preview = good(await f.request("/study-insights/preview", "POST", input));
  const body = { ...input, preview_hash: preview.preview_hash, request_id: randomUUID() };
  const results = await Promise.all([f.request("/study-insights/plan", "POST", body), f.request("/study-insights/plan", "POST", body)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 201]);
  const first = results.find(r => r.status === 201).data, replay = results.find(r => r.status === 200).data;
  assert.deepEqual(first, { plan_id: first.plan_id, task_count: preview.tasks.length, replayed: false });
  assert.deepEqual(replay, { ...first, replayed: true });
  const plan = f.db.prepare("SELECT * FROM plans WHERE id=?").get(first.plan_id);
  assert.equal(plan.title, "考前复习"); assert.equal(plan.due_date, input.exam_date);
  const tasks = f.db.prepare("SELECT * FROM tasks WHERE plan_id=? ORDER BY rowid").all(first.plan_id);
  assert.deepEqual(tasks.map(row => ({ title: row.title, due_date: row.due_date })), preview.tasks.map(task => ({ title: task.title, due_date: task.due_date })));
  assert.ok(tasks.every(task => task.user_id === "alice" && task.status === "todo" && task.title.length <= 200));
  assert.deepEqual(counts(f), { plans: 2, tasks: 1 + preview.tasks.length, imports: 1 });
  assert.deepEqual(f.db.prepare("SELECT * FROM plans WHERE id=?").get(oldPlan.data.id), beforePlan);
  assert.deepEqual(f.db.prepare("SELECT * FROM tasks WHERE id=?").get(oldTask.data.id), beforeTask);
  for (const patch of [{ daily_minutes: 30 }, { title: "另一个目标" }, { preview_hash: "a".repeat(64) }])
    assert.equal((await f.request("/study-insights/plan", "POST", { ...body, ...patch })).status, 409);
  assert.equal((await f.request(attemptUrl(bank.questions[0]), "POST", answerInput(bank.questions[0]))).status, 201);
  assert.deepEqual(good(await f.request("/study-insights/plan", "POST", body)), replay);
  assert.deepEqual(good(await f.request("/study-insights/plan", "POST", { ...body, title: "考前复习" })), replay);
  const bobBank = good(await f.request("/question-banks/build", "POST", jsonInput(), "bob"));
  const bobQuestion = bobBank.questions[0];
  good(await f.request(`/question-banks/${bobBank.id}/questions/${bobQuestion.id}`, "PUT", { ...bobQuestion, status: "approved" }, "bob"));
  const bobInput = params(bobBank), bobPreview = good(await f.request("/study-insights/preview", "POST", bobInput, "bob"));
  assert.equal((await f.request("/study-insights/plan", "POST", { ...bobInput, preview_hash: bobPreview.preview_hash, request_id: body.request_id, title: "自定复习" }, "bob")).status, 201);
  assert.equal(f.db.prepare("SELECT count(*) n FROM plans WHERE user_id='bob'").get().n, 1);
  noModel(f);
});

test("四类来源保守归集、固定深链接、原始作答去重与来源删除", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f), q = bank.questions[0];
  const start = await f.request(`/question-banks/${bank.id}/questions/${q.id}/practice-sessions`, "POST", { request_id: randomUUID(), revision: q.revision });
  assert.equal(start.status, 201);
  const session = start.data;
  const submitted = await f.request(`/practice-sessions/${session.id}/submit`, "POST", { request_id: randomUUID(), session_revision: session.session_revision, answer: "A", confidence: "confident", assistance: "independent" });
  assert.equal(submitted.status, 201);
  const stamp = new Date().toISOString(), diagnostic = randomUUID(), teach = randomUUID();
  f.db.prepare("INSERT INTO diagnostic_inquiries(id,user_id,question,work,input_hash,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(diagnostic, "alice", "合成问题", "合成思路", "synthetic", "{}", stamp, stamp);
  f.db.prepare("INSERT INTO teach_back_sessions(id,user_id,version,status,topic,source,created_at,updated_at) VALUES(?,?,1,'active',?,'{}',?,?)")
    .run(teach, "alice", "存储器", stamp, stamp);
  const focus = await f.request("/focus/start", "POST", { label: "存储器" }); assert.equal(focus.status, 201);
  const stopped = good(await f.request("/focus/stop", "POST", { focus_id: focus.data.id }));
  const emit = (kind, sourceId, origin, outcome, extra = {}) => transaction(f.db, () => recordStudentEvidence(f.db, {
    id: randomUUID(), userId: "alice", kind, sourceId, conceptKey: "tag:存储器", createdAt: stamp,
    evidence: { outcome, assessment_origin: origin, phase: "reflection", observed_assistance: kind === "focus_exit" ? "none" : "explanation",
      details: { reopen_url: "https://attacker.invalid/SECRET", summary: "合成活动摘要", uncertainty: "依据不足，仍需核对", ...extra } } }));
  emit("diagnostic", diagnostic, "model", "uncertain"); emit("teach_back", teach, "model", "self_review"); emit("focus_exit", stopped.ticket_id, "self_report", "self_review");
  let board = good(await f.request("/study-insights"));
  assert.deepEqual(board.activity_summary, { practice: 1, diagnostic: 1, teach_back: 1, focus_exit: 1 });
  assert.equal(board.event_count, 4, "practice immutable event与bank_attempts不重复计数");
  assert.equal(board.concepts.length, 1); assert.equal(board.concepts[0].deterministic_correct_count, 1); assert.equal(board.concepts[0].unresolved_count, 3);
  assert.ok([`/diagnostics?inquiry=${diagnostic}`, `/teach-back?session=${teach}`, `/focus?ticket=${stopped.ticket_id}`].includes(board.items[0].source_url));
  assert.equal(good(await f.request("/study-insights/preview", "POST", params(bank))).tasks[0].source_url, board.items[0].source_url);
  assert.equal(board.events.find(e => e.kind === "diagnostic").reopen_url, `/diagnostics?inquiry=${diagnostic}`);
  assert.equal(board.events.find(e => e.kind === "teach_back").reopen_url, `/teach-back?session=${teach}`);
  assert.equal(board.events.find(e => e.kind === "focus_exit").reopen_url, `/focus?ticket=${stopped.ticket_id}`);
  assert.equal(board.events.find(e => e.kind === "practice").reopen_url, `/question-banks?bank=${bank.id}&question=${q.id}&session=${session.id}`);
  assert.doesNotMatch(JSON.stringify(board), /attacker|SECRET|reference_answer|mastery|score/);
  const input = params(bank), preview = good(await f.request("/study-insights/preview", "POST", input));
  emit("diagnostic", diagnostic, "model", "uncertain");
  assert.equal((await f.request("/study-insights/plan", "POST", { ...input, preview_hash: preview.preview_hash, request_id: randomUUID() })).status, 409);
  f.db.prepare("DELETE FROM diagnostic_inquiries WHERE id=?").run(diagnostic);
  board = good(await f.request("/study-insights"));
  assert.equal(board.events.filter(e => e.kind === "diagnostic").length, 2);
  assert.ok(board.events.filter(e => e.kind === "diagnostic").every(e => !e.source_available && e.reopen_url === null));
  assert.equal(good(await f.request("/study-insights", "GET", undefined, "bob")).event_count, 0);
  noModel(f);
});

test("实际错误次数、延迟和同概念未核验记录会改变复习优先级", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f, 2), [one, two] = bank.questions;
  storedAttempt(f, one, { outcome: "incorrect", learning: { confidence: "unsure", assistance: "unknown" }, stamp: "2026-10-14T00:00:00Z" });
  storedAttempt(f, two, { outcome: "incorrect", learning: { confidence: "unsure", assistance: "unknown" }, stamp: "2026-10-01T00:00:00Z" });
  let board = readStudyInsights(f.db, "alice", "2026-10-15");
  assert.ok(board.items.find(q => q.question_id === two.id).priority_weight > board.items.find(q => q.question_id === one.id).priority_weight);
  const initial = board.items.find(q => q.question_id === one.id).priority_weight;
  storedAttempt(f, one, { outcome: "incorrect", learning: { confidence: "unsure", assistance: "unknown" }, stamp: "2026-10-14T00:00:00Z" });
  board = readStudyInsights(f.db, "alice", "2026-10-15");
  assert.equal(board.items.find(q => q.question_id === one.id).attempt_count, 2);
  assert.ok(board.items.find(q => q.question_id === one.id).priority_weight > initial);
  assert.match(board.items[0].priority_reason, /排程规则，不是能力分数/);
});

test("中途任务插入失败回滚计划、任务与幂等回执；同请求修复后可提交", async t => {
  const f = await bankFixture(t), bank = await approvedBank(f, 2), input = params(bank);
  const preview = good(await f.request("/study-insights/preview", "POST", input));
  const body = { ...input, preview_hash: preview.preview_hash, request_id: randomUUID() };
  f.db.exec(`CREATE TEMP TRIGGER reject_second_revision_task BEFORE INSERT ON tasks
    WHEN (SELECT count(*) FROM tasks WHERE plan_id=NEW.plan_id)>=1
    BEGIN SELECT RAISE(ABORT,'isolated transaction failure'); END;`);
  assert.equal((await f.request("/study-insights/plan", "POST", body)).status, 500);
  assert.deepEqual(counts(f), { plans: 0, tasks: 0, imports: 0 });
  f.db.exec("DROP TRIGGER reject_second_revision_task");
  const first = await f.request("/study-insights/plan", "POST", body);
  assert.equal(first.status, 201);
  assert.deepEqual(counts(f), { plans: 1, tasks: preview.tasks.length, imports: 1 });
  assert.equal((await f.request(`/plans/${first.data.plan_id}`, "DELETE")).status, 200);
  assert.equal((await f.request("/study-insights/plan", "POST", body)).status, 409);
  assert.equal(f.db.prepare("SELECT count(*) n FROM plans").get().n, 0);
});
