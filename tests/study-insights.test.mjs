import test from "node:test";
import assert from "node:assert/strict";
import { studyDay } from "../server/security.mjs";
import {
  canonicalHash, createRevisionPreview, learningCategory, normalizeRevisionInput,
  parseLearningMetadata, readLearningMetadata,
} from "../server/study-insights.mjs";

const TODAY = "2026-10-15";
const addDays = (day, count) => new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);
const input = (extra = {}) => ({ bank_ids: ["bank-a"], exam_date: "2026-10-22", daily_minutes: 20, ...extra });
function evidence(categories = ["independent_correct", "unverified", "assisted_correct", "needs_review", "blind_spot"]) {
  const items = categories.map((category, i) => ({
    question_id: `question-${i}`, bank_id: "bank-a", bank_name: "合成题库", stem: `知识点${i}？`, revision: 2,
    category, confidence: "unknown", assistance: "unknown", outcome: null, last_attempt_at: null,
  }));
  return { banks: [{ id: "bank-a", name: "合成题库", approved_count: items.length }], items };
}
const badRequest = fn => assert.throws(fn, error => error.status === 400);

function assertCapacity(preview, dailyMinutes, today = TODAY) {
  const daily = new Map();
  for (const task of preview.tasks) {
    assert.ok(task.due_date >= today && task.due_date < preview.exam_date);
    assert.equal(task.minutes, 10);
    assert.ok(task.title.length <= 200);
    daily.set(task.due_date, (daily.get(task.due_date) || 0) + task.minutes);
  }
  for (const minutes of daily.values()) assert.ok(minutes <= dailyMinutes);
  assert.equal(preview.total_minutes, preview.tasks.length * 10);
}

test("学习元数据默认未知，非法值拒绝；旧快照不推断独立完成", () => {
  assert.deepEqual(parseLearningMetadata({}), { confidence: "unknown", assistance: "unknown" });
  assert.deepEqual(readLearningMetadata({}), { confidence: "unknown", assistance: "unknown" });
  assert.deepEqual(readLearningMetadata({ learning: { confidence: "invalid", assistance: null } }), { confidence: "unknown", assistance: "unknown" });
  for (const confidence of ["confident", "unsure", "guess", "unknown"])
    for (const assistance of ["independent", "hint", "explanation", "answer", "unknown"])
      assert.deepEqual(parseLearningMetadata({ confidence, assistance }), { confidence, assistance });
  for (const value of [null, "", "sure", 1, [], {}]) {
    badRequest(() => parseLearningMetadata({ confidence: value }));
    badRequest(() => parseLearningMetadata({ assistance: value }));
  }
});

test("证据分类区分自信错题、借助答对及自报独立；简答与未知不自动掌握", () => {
  assert.equal(learningCategory("incorrect", { confidence: "confident", assistance: "answer" }), "blind_spot");
  for (const confidence of ["unsure", "guess", "unknown"])
    assert.equal(learningCategory("incorrect", { confidence, assistance: "independent" }), "needs_review");
  assert.equal(learningCategory("correct", { confidence: "guess", assistance: "independent" }), "independent_correct");
  for (const assistance of ["hint", "explanation", "answer"])
    assert.equal(learningCategory("correct", { confidence: "confident", assistance }), "assisted_correct");
  assert.equal(learningCategory("correct", { confidence: "confident", assistance: "unknown" }), "unverified");
  assert.equal(learningCategory("self_review", { confidence: "confident", assistance: "independent" }), "unverified");
  assert.equal(learningCategory(null, { confidence: "unknown", assistance: "unknown" }), "unverified");
});

test("排程严格校验真实日期、北京时间边界、90天范围和输入容量", () => {
  const data = evidence();
  const beijingToday = studyDay(new Date("2026-10-15T16:00:00.000Z"));
  assert.equal(beijingToday, "2026-10-16");
  badRequest(() => createRevisionPreview(input({ exam_date: "2026-10-16" }), data, beijingToday));
  for (const exam_date of [TODAY, "2026-10-14", addDays(TODAY, 91), "2026-02-30", "2026-10-32", "2026-10-1", "2026/10/20", "", null])
    badRequest(() => createRevisionPreview(input({ exam_date }), data, TODAY));
  for (const daily_minutes of [9, 241, 10.5, "20", null])
    badRequest(() => createRevisionPreview(input({ daily_minutes }), data, TODAY));
  for (const bank_ids of [[], ["bank-a", "bank-a"], [""], [null], Array.from({ length: 21 }, (_, i) => `bank-${i}`)])
    badRequest(() => createRevisionPreview(input({ bank_ids }), data, TODAY));
  assert.throws(() => createRevisionPreview(input({ bank_ids: ["foreign"] }), data, TODAY), error => error.status === 404);
  badRequest(() => createRevisionPreview(input(), evidence([]), TODAY));
  assertCapacity(createRevisionPreview(input({ exam_date: addDays(TODAY, 90), daily_minutes: 240 }), data, TODAY), 240);
  assert.equal(createRevisionPreview(input({ exam_date: "2028-02-29" }), data, "2028-02-28").exam_date, "2028-02-29");
  badRequest(() => normalizeRevisionInput(null));
});

test("容量不足时按证据优先级安排首次复习；不为再测挤掉未复习题", () => {
  const data = evidence(["independent_correct", "unverified", "assisted_correct", "needs_review", "blind_spot", "blind_spot"]);
  const preview = createRevisionPreview(input({ exam_date: addDays(TODAY, 2), daily_minutes: 25 }), data, TODAY);
  assert.deepEqual(preview.tasks.map(task => task.question_id), ["question-4", "question-5", "question-3", "question-2"]);
  assert.ok(preview.tasks.every(task => task.phase === "review"));
  assert.equal(preview.unscheduled_count, 2);
  assert.match(preview.warnings.join("\n"), /2道题尚未安排/);
  assert.match(preview.warnings.join("\n"), /剩余5分钟/);
  assertCapacity(preview, 25);
  assert.deepEqual(Object.keys(preview).sort(), ["preview_hash", "exam_date", "daily_minutes", "tasks", "total_minutes", "unscheduled_count", "warnings"].sort());
  assert.deepEqual(Object.keys(preview.tasks[0]).sort(), ["question_id", "bank_id", "title", "due_date", "minutes", "reason", "phase", "reopen_url", "source_url", "concept_key"].sort());
});

test("先保留所有首次复习，再把原题再测放到至少3天后空位", () => {
  const preview = createRevisionPreview(input({ daily_minutes: 10 }), evidence(), TODAY);
  const reviews = preview.tasks.filter(task => task.phase === "review");
  const retests = preview.tasks.filter(task => task.phase === "retest");
  assert.equal(reviews.length, 5);
  assert.equal(retests.length, 2);
  assert.equal(preview.unscheduled_count, 0);
  assert.deepEqual(reviews.map(task => task.question_id), ["question-4", "question-3", "question-2", "question-1", "question-0"]);
  for (const retest of retests) {
    const review = reviews.find(task => task.question_id === retest.question_id);
    assert.ok((Date.parse(retest.due_date) - Date.parse(review.due_date)) / 86400000 >= 3);
    assert.match(retest.reason, /不是新题迁移证明/);
  }
  assert.match(preview.warnings.join("\n"), /3道已安排复习/);
  assertCapacity(preview, 10);
});

test("长题干任务保留原因和阶段且不超过200字符", () => {
  const data = evidence(["blind_spot"]);
  data.items[0].stem = "\n知识点🌱".repeat(800);
  const preview = createRevisionPreview(input(), data, TODAY);
  assertCapacity(preview, 20);
  for (const task of preview.tasks) {
    assert.match(task.title, /有把握却答错/);
    assert.match(task.title, /知识点/);
    assert.doesNotMatch(task.title, /\n|[\uD800-\uDBFF]$/u);
    assert.ok(task.title.startsWith(task.phase === "review" ? "复习" : "延迟再测"));
  }
});

test("预览哈希规范化输入顺序并绑定日期、当前版本、最新证据及排程", () => {
  const data = evidence();
  data.banks.push({ id: "bank-b", name: "其他题库", approved_count: 1 });
  data.items.push({ ...data.items[0], question_id: "other", bank_id: "bank-b" });
  const params = input({ bank_ids: ["bank-a", "bank-b"] });
  const proof = [{ question_id: "question-0", bank_id: "bank-a", attempt_id: "attempt-1" }];
  const first = createRevisionPreview(params, data, TODAY, proof);
  assert.deepEqual(createRevisionPreview({ daily_minutes: 20, exam_date: params.exam_date, bank_ids: ["bank-b", "bank-a"] }, { ...data, items: [...data.items].reverse(), banks: [...data.banks].reverse() }, TODAY, proof), first);
  assert.equal(canonicalHash({ a: 1, b: { c: 2, d: 3 } }), canonicalHash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(createRevisionPreview(params, data, addDays(TODAY, 1), proof).preview_hash, first.preview_hash);
  assert.notEqual(createRevisionPreview(params, data, TODAY, [{ ...proof[0], attempt_id: "attempt-2" }]).preview_hash, first.preview_hash);
  const revised = structuredClone(data); revised.items[0].revision++;
  assert.notEqual(createRevisionPreview(params, revised, TODAY, proof).preview_hash, first.preview_hash);
  const learned = structuredClone(data); learned.items[1].confidence = "confident";
  assert.notEqual(createRevisionPreview(params, learned, TODAY, proof).preview_hash, first.preview_hash);
  assert.notEqual(createRevisionPreview({ ...params, daily_minutes: 30 }, data, TODAY, proof).preview_hash, first.preview_hash);
});
