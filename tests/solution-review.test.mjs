import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSolutionDraft,
  parseSolutionReview,
  solutionDraftMessages,
  solutionReviewMessages,
} from "../server/solution-review.mjs";
import {
  learningFixture,
  learningReply,
  learningResult,
  solutionDraftResult,
  solutionReviewResult,
} from "./helpers/learning.mjs";

const analysis = {
  conditions: ["U=6 V", "R=3 Ω"],
  question_summary: "求电流",
  evidence: [{ index: 1, title: "本版教材", edition_id: "ed-1", content: "欧姆定律 U=IR。" }],
  concepts: [
    { id: "kp-units", title: "物理量及单位", kind: "prerequisite", source_indices: [1] },
    { id: "kp-ohm", title: "欧姆定律", kind: "core", source_indices: [1] },
  ],
};
const raw = (value) => JSON.stringify(value);

test("解题草稿与独立复核保留题图、固定原文和逐步知识用法，不要求隐藏思维链", () => {
  const image = "data:image/png;base64,iVBORw0KGgo=";
  const draftMessages = solutionDraftMessages("求电流", analysis, [image]);
  assert.match(draftMessages[0].content, /可核对的解答步骤/);
  assert.match(draftMessages[0].content, /不要输出隐藏思维链/);
  assert.equal(draftMessages[1].content.length, 2);
  assert.equal(draftMessages[1].content[1].image_url.url, image);
  const draft = parseSolutionDraft(raw(solutionDraftResult()));
  assert.equal(draft.steps.length, 2);
  const reviewMessages = solutionReviewMessages("求电流", analysis, draft, [image]);
  assert.equal(reviewMessages[1].content.length, 2);
  const input = JSON.parse(reviewMessages[1].content[0].text);
  assert.deepEqual(input.concepts.map((point) => point.id), analysis.concepts.map((point) => point.id));
  assert.equal(input.evidence[0].edition_id, "ed-1");
  const reviewed = parseSolutionReview(raw(solutionReviewResult(input)), analysis);
  assert.deepEqual(reviewed.steps.map((step) => step.concept_ids[0]), ["kp-units", "kp-ohm"]);
  assert.match(reviewed.steps[1].knowledge_use, /U=IR/);
});

test("复核拒绝仅列知识名、无效映射、遗漏知识点和缺关键条件", () => {
  const original = solutionReviewResult({ concepts: analysis.concepts });
  const variants = [
    { ...original, steps: [{ ...original.steps[0], knowledge_use: "欧姆定律" }, original.steps[1]] },
    { ...original, steps: [{ ...original.steps[0], concept_ids: ["not-a-point"] }, original.steps[1]] },
    { ...original, steps: original.steps.map((step) => ({ ...step, concept_ids: ["kp-units"] })) },
  ];
  for (const variant of variants)
    assert.throws(() => parseSolutionReview(raw(variant), analysis), { status: 502 });
  assert.throws(() => parseSolutionReview(raw({
    ...original, status: "needs_input", issues: ["题干缺少电阻数值"],
  }), analysis), { status: 422 });
  assert.throws(() => parseSolutionDraft(raw({ ...solutionDraftResult(), steps: [] })), { status: 502 });
});

for (const fault of ["invalid-map", "missing-condition"]) {
  test(`${fault}：失败不保存半成品，修正后复核内容仅用于教师且不传整题结论`, async (t) => {
    let broken = true;
    const f = await learningFixture(t, {
      reply: (call) => {
        if (broken && call.stage === "solution-review") {
          const review = solutionReviewResult(call.input);
          return fault === "invalid-map"
            ? { ...review, steps: review.steps.map((step) => ({ ...step, concept_ids: ["fake"] })) }
            : { ...review, status: "needs_input", issues: ["关键条件需要补充"] };
        }
        return learningReply(call);
      },
    });
    const failed = await f.start({ learning_flow: "model-led-v2" });
    assert.equal(failed.status, fault === "invalid-map" ? 502 : 422);
    assert.deepEqual(f.calls.map((call) => call.stage), ["plan", "analysis", "solution-draft", "solution-review"]);
    assert.equal(f.count("learning_contexts"), 0);
    assert.equal(f.count("tutor_sessions"), 0);
    assert.equal(f.count("messages"), 0);
    assert.equal(f.count("tutor_turns"), 0);
    broken = false;
    const good = await f.start({ learning_flow: "model-led-v2" });
    assert.equal(good.status, 200, JSON.stringify(good.data));
    assert.doesNotMatch(JSON.stringify(good.data), /reviewed_solution|private_solution_check/);
    assert.doesNotMatch(JSON.stringify(good.data.tutor), /reviewed_solution|private_solution_check/);
    const stored = JSON.parse(f.db.prepare("SELECT state FROM tutor_sessions WHERE conversation_id=?").get(good.data.conversation_id).state).learning;
    assert.equal(stored.reviewed_solution.review_status, "ready");
    const teacher = f.calls.at(-1);
    assert.equal(teacher.stage, "tutor");
    assert.equal(teacher.input.private_solution_check.conclusion, undefined);
    assert.equal(teacher.input.private_solution_check.current.concept_id, stored.concepts[0].id);
    assert.match(teacher.input.private_solution_check.current.steps[0].knowledge_use, /单位/);
    assert.equal(teacher.input.private_solution_check.next_if_correct.concept_id, stored.concepts[1].id);
    assert.equal(teacher.input.learning_analysis.reviewed_solution, undefined);
  });
}

test("部分教材依据不能绕过解题复核直接创建辅导，补齐后可重试", async (t) => {
  let partial = true;
  const f = await learningFixture(t, {
    reply: (call) => partial && call.stage === "analysis"
      ? learningResult(call.input, { coverage: "partial", gaps: ["缺少公式适用条件"] })
      : learningReply(call),
  });
  const failed = await f.start({ learning_flow: "model-led-v2" });
  assert.equal(failed.status, 422, JSON.stringify(failed.data));
  assert.deepEqual(f.calls.map((call) => call.stage), ["plan", "analysis"]);
  for (const table of ["learning_contexts", "tutor_sessions", "messages", "tutor_turns", "conversations"])
    assert.equal(f.count(table), 0, table);
  partial = false;
  const good = await f.start({ learning_flow: "model-led-v2" });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.deepEqual(f.calls.slice(2).map((call) => call.stage), ["plan", "analysis", "solution-draft", "solution-review", "tutor"]);
});
