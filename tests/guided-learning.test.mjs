import test from "node:test";
import assert from "node:assert/strict";
import {
  GUIDED_FLOW,
  parseGuidedSolve,
  parseGuidedReview,
  parseGuidedEvidence,
  guidedConfusionOnly,
} from "../server/guided-learning.mjs";
import { publicLearning } from "../server/learning.mjs";
import {
  QUESTION,
  solveReply,
  reviewReply,
  evidenceReply,
} from "./helpers/guided-learning.mjs";
import {
  learningRequest,
  tutorSources,
} from "../src/components/guided-flow.js";
import { canSendAttachments } from "../src/components/chat-attachment-utils.js";
const review = (data = reviewReply()) =>
  parseGuidedReview(
    JSON.stringify(data),
    QUESTION,
    "chat",
    { mode: "auto", documentIds: [] },
    [],
    "fixture",
  );

test("v3 复核每步映射全部知识点，ID稳定；公开地图无内部解答和后续教学用法", () => {
  const result = review();
  assert.equal(result.flow, GUIDED_FLOW);
  assert.equal(result.reviewed_solution.steps.length, 2);
  assert.equal(result.concepts[1].prerequisite_ids[0], result.concepts[0].id);
  assert.deepEqual(
    result.concepts.map((p) => p.id),
    review().concepts.map((p) => p.id),
  );
  for (const p of result.concepts) {
    assert.equal(p.origin, "model");
    assert.deepEqual(p.evidence_ids, []);
    assert.ok(
      result.reviewed_solution.steps.some((s) => s.concept_ids.includes(p.id)),
    );
  }
  const visible = JSON.stringify(publicLearning(result));
  assert.doesNotMatch(
    visible,
    /reviewed_solution|conclusion|knowledge_use|purpose|"work"|I=2 A/,
  );
  assert.equal(publicLearning(result).can_tutor, false);
});
test("缺条件退出；复核拒绝丢失映射、重复名称、错误依赖及非结构化输出", () => {
  assert.equal(parseGuidedSolve(JSON.stringify(solveReply())).steps.length, 2);
  assert.throws(
    () =>
      parseGuidedSolve(
        JSON.stringify({ status: "needs_input", issues: ["需要电阻值"] }),
      ),
    { status: 422 },
  );
  assert.throws(() => review({ status: "needs_input", issues: ["图看不清"] }), {
    status: 422,
  });
  const invalid = ["null", "[]", "not JSON"];
  for (const s of invalid)
    assert.throws(() => parseGuidedSolve(s), { status: 502 });
  for (const change of [
    (r) => (r.steps[1].concept_keys = []),
    (r) => (r.steps[1].concept_keys = ["other"]),
    (r) => (r.concepts[0].requires = ["c2"]),
    (r) => (r.concepts[1].requires = ["c1", "c1"]),
    (r) => (r.concepts[1].title = r.concepts[0].title),
    (r) => (r.steps[1].concept_keys = ["c1"]),
    (r) => (r.steps[1].knowledge_use = "用于计算"),
    (r) => (r.steps[0] = null),
  ]) {
    const r = reviewReply();
    change(r);
    assert.throws(() => review(r), { status: 502 });
  }
});
test("知识库证据须连续原文且与固定知识点映射，未覆盖点不能获得教材身份", () => {
  const points = review().concepts;
  const candidates = [
    {
      index: 1,
      doc_id: "book",
      content: "电压的单位是伏特 V，电阻单位是欧姆 Ω。",
    },
  ];
  const input = {
    candidates,
    concepts: points.map((p) => ({ concept_id: p.id })),
  };
  const result = parseGuidedEvidence(
    JSON.stringify(evidenceReply(input)),
    points,
    candidates,
  );
  assert.equal(result.concepts[0].id, points[0].id);
  assert.equal(result.concepts[0].origin, "knowledge");
  for (const change of [
    (r) => (r.selections[0].quote = "伪造的教材原文"),
    (r) => (r.support[0].source_indices = [2]),
    (r) => r.support.pop(),
    (r) => (r.support[1].concept_id = points[0].id),
  ]) {
    const r = evidenceReply(input);
    change(r);
    assert.throws(
      () => parseGuidedEvidence(JSON.stringify(r), points, candidates),
      { status: 502 },
    );
  }
  const none = parseGuidedEvidence(
    JSON.stringify({
      selections: [],
      support: points.map((p) => ({ concept_id: p.id, source_indices: [] })),
    }),
    points,
    candidates,
  );
  assert.ok(none.concepts.every((p) => p.origin === "model"));
});
test("自然语言不懂走卡片，带数值或实际作答的内容仍交给 teach 核对", () => {
  for (const s of [
    "欧姆定律这个公式我不懂，为什么要求电流就要除以电阻？",
    "欧姆定律我不懂，请讲一下",
    "我还是不懂",
    "我不太懂",
    "我不会用欧姆定律",
    "我不懂欧姆定律",
    "不懂",
    "我不懂",
    "这个公式我不懂",
    "我不懂这个知识点",
    "我不理解为什么这样算",
    "这一步没看懂，请解释一下",
    "我不理解为什么要这样计算，能解释一下吗",
  ])
    assert.equal(guidedConfusionOnly(s), true, s);
  for (const s of [
    "懂了",
    "电压是6 V，但电阻我不懂",
    "I=2 A，我不懂单位",
    "电压单位是伏特，我不懂电阻",
    "请直接告诉我答案",
  ])
    assert.equal(guidedConfusionOnly(s), false, s);
});
test("前端新模式统一 learn，续答固定模式，旧会话与显式转辅导保持原路由", () => {
  for (const mode of ["chat", "knowledge", "mixed", "tutor"]) {
    const r = learningRequest({ mode, question: QUESTION });
    assert.equal(r.endpoint, "/ai/learn");
    assert.equal(r.body.learning_flow, GUIDED_FLOW);
    assert.equal(r.body.mode, mode === "tutor" ? "knowledge" : mode);
  }
  for (const mode of ["chat", "knowledge", "mixed", "plan"])
    assert.equal(
      learningRequest({ mode, conversationId: "old" }).endpoint,
      "/ai/chat",
    );
  assert.equal(learningRequest({ mode: "plan" }).endpoint, "/ai/chat");
  assert.equal(
    learningRequest({ mode: "tutor", conversationId: "old" }).endpoint,
    "/ai/tutor",
  );
  const transfer = learningRequest({
    mode: "mixed",
    conversationId: "old",
    request: { mode: "tutor", analysis_id: "a", conversation_id: undefined },
  });
  assert.equal(transfer.endpoint, "/ai/tutor");
  assert.equal(transfer.body.conversation_id, undefined);
  const next = learningRequest({
    mode: "chat",
    conversationId: "new",
    tutor: { flow: GUIDED_FLOW, answer_mode: "mixed" },
    request: { action: "hint", revision: 2 },
  });
  assert.equal(next.endpoint, "/ai/learn");
  assert.equal(next.body.mode, "mixed");
  assert.equal(next.body.revision, 2);
  assert.equal(next.body.question, undefined);
});
test("自由模式新流程可带资料；卡片局部引用在进度栏还原全局编号", () => {
  const input = {
    entries: [{ kind: "document", status: "ready" }],
    mode: "chat",
    question: QUESTION,
  };
  assert.equal(canSendAttachments(input), false);
  assert.equal(canSendAttachments({ ...input, guided: true }), true);
  assert.equal(
    canSendAttachments({ ...input, guided: true, busy: true }),
    false,
  );
  const sources = tutorSources(
    { points: [{ evidence_ids: ["ev2"], source_indices: [3] }] },
    [{ sources: [{ evidence_id: "ev2", index: 1, doc_id: "b" }] }],
  );
  assert.equal(sources[0].index, 3);
});
