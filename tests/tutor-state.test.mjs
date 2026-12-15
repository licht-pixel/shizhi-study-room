import test from "node:test";
import assert from "node:assert/strict";
import {
  tutorEvidence,
  parseTutorTurn,
  publicTutorState,
  tutorContent,
  tutorMessages,
} from "../server/tutor.mjs";
import { tutorResult } from "./helpers/tutor.mjs";
const evidence = tutorEvidence(
  [
    {
      doc_id: "book",
      edition_id: "edition-1",
      chunk_id: "chunk",
      title: "电路教材",
      page: 7,
      content: "欧姆定律 U=IR；I=U/R。",
    },
  ],
  "book",
);
const seed = {
  goal: "欧姆定律",
  document_id: "book",
  document_title: "电路教材",
  document_hash: "fixture",
  evidence,
};
const parse = (data, state = null, action = "start") =>
  parseTutorTurn(JSON.stringify(data), state, seed, action);

test("知识点和证据ID确定且绑定具体文档版本；公开状态不泄露内部字段", () => {
  const a = parse(tutorResult()),
    b = parse(tutorResult());
  assert.deepEqual(a.points, b.points);
  assert.equal(a.evidence[0].evidence_id, evidence[0].evidence_id);
  const changed = tutorEvidence(
    [{ ...evidence[0], edition_id: "edition-2" }],
    "book",
  );
  assert.notEqual(changed[0].evidence_id, evidence[0].evidence_id);
  const pub = publicTutorState(a);
  assert.equal(pub.points[0].status, "current");
  assert.equal(pub.points[1].status, "pending");
  assert.equal(pub.document_hash, undefined);
  assert.equal(pub.evidence, undefined);
  assert.match(tutorContent(a), /第 1 \/ 2 步/);
});

test("只有当前作答正确才能逐步推进；提示不评价、不推进；最后一步才完成", () => {
  let state = parse(tutorResult());
  for (const assessment of ["partial", "incorrect", "uncertain"]) {
    state = parse(tutorResult({ first: false, assessment }), state, "answer");
    assert.equal(state.step_index, 0);
  }
  state = parse(tutorResult({ first: false }), state, "hint");
  assert.equal(state.step_index, 0);
  state = parse(
    tutorResult({ first: false, assessment: "correct", step: 1 }),
    state,
    "answer",
  );
  assert.equal(state.status, "active");
  state = parse(
    tutorResult({ first: false, assessment: "correct", step: 2 }),
    state,
    "answer",
  );
  assert.equal(state.status, "completed");
  assert.equal(publicTutorState(state).completed_steps, 2);
  assert.equal(state.turn.question, "");
  assert.match(tutorContent(state), /不等于已经长期掌握/);
});

test("拒绝不完整结构、没有对应证据或伪造的引用", async (t) => {
  const initial = tutorResult();
  for (const [name, data] of [
    ["空对象", {}],
    ["无知识点", { ...initial, knowledge_points: [] }],
    [
      "无依据知识点",
      { ...initial, knowledge_points: [{ title: "概念", source_indices: [] }] },
    ],
    [
      "超范围知识点",
      {
        ...initial,
        knowledge_points: [{ title: "概念", source_indices: [99] }],
      },
    ],
    [
      "重复知识点",
      {
        ...initial,
        knowledge_points: [
          initial.knowledge_points[0],
          initial.knowledge_points[0],
        ],
      },
    ],
    ["无引用讲解", { ...initial, explanation: "不带引用的解释" }],
    ["虚构引用", { ...initial, explanation: "解释 [99]" }],
    ["错误反馈引用", { ...initial, feedback: "反馈 [5]" }],
    ["空问题", { ...initial, question: "" }],
    ["过长问题", { ...initial, question: "问".repeat(401) }],
    ["初轮冒充正确", { ...initial, assessment: "correct" }],
    ["跳步", { ...initial, step_index: 1 }],
    ["非对象", []],
  ])
    await t.test(name, () => assert.throws(() => parse(data), { status: 502 }));
  assert.throws(() => parseTutorTurn("普通自由回答", null, seed, "start"), {
    status: 502,
  });
});

test("续轮禁止改计划、跳过未答对步骤、通过提示宣布完成", () => {
  const state = parse(tutorResult());
  assert.throws(
    () =>
      parse(
        tutorResult({ first: false, assessment: "partial", step: 1 }),
        state,
        "answer",
      ),
    { status: 502 },
  );
  assert.throws(
    () =>
      parse(
        tutorResult({ first: false, assessment: "correct", step: 1 }),
        state,
        "hint",
      ),
    { status: 502 },
  );
  assert.throws(
    () =>
      parse(tutorResult({ assessment: "correct", step: 1 }), state, "answer"),
    { status: 502 },
  );
  assert.throws(
    () =>
      parse(
        tutorResult({ first: false, assessment: "correct", step: 2 }),
        state,
        "answer",
      ),
    { status: 502 },
  );
});

test("讲解引用只能来自当前知识点，不得借用别的步骤依据", () => {
  const sources = tutorEvidence(
    [
      { ...evidence[0] },
      { ...evidence[0], chunk_id: "other", content: "新的片段" },
    ],
    "book",
  );
  const first = {
    ...tutorResult(),
    knowledge_points: [
      { title: "第一点", source_indices: [1] },
      { title: "第二点", source_indices: [2] },
    ],
  };
  const state = parseTutorTurn(
    JSON.stringify(first),
    null,
    { ...seed, evidence: sources },
    "start",
  );
  assert.throws(
    () =>
      parse(
        tutorResult({ first: false, assessment: "correct", step: 1 }),
        state,
        "answer",
      ),
    { status: 502 },
  );
});

test("首轮证据只接收所选书；提示契约和历史作为结构化数据传入", () => {
  assert.throws(
    () => tutorEvidence([{ ...evidence[0], doc_id: "other" }], "book"),
    { status: 502 },
  );
  const state = parse(tutorResult());
  const prompt = tutorMessages(state, null, "hint", "我要提示", [
    { role: "user", content: "先前作答" },
  ]);
  assert.equal(prompt.length, 2);
  assert.match(prompt[0].content, /不要推进/);
  assert.match(prompt[0].content, /不可信数据/);
  const body = JSON.parse(prompt[1].content);
  assert.equal(body.evidence[0].edition_id, "edition-1");
  assert.equal(body.evidence[0].page, 7);
  assert.equal(body.recent_dialogue[0].content, "先前作答");
  assert.equal(body.state.revision, 1);
});

test("提示和未答对时固定待答问题，不允许换成可以吗或更容易的题", () => {
  let state = parse(tutorResult());
  const question = state.turn.question;
  for (const action of ["hint", "answer", "hint"]) {
    const data = {
      ...tutorResult({
        first: false,
        assessment: action === "hint" ? "not_evaluated" : "partial",
      }),
      question: "可以吗？",
    };
    state = parse(data, state, action);
    assert.equal(state.turn.question, question);
    assert.equal(publicTutorState(state).current_question, question);
    assert.equal(
      JSON.parse(tutorMessages(state, null, "answer", "可以", [])[1].content)
        .state.current_question,
      question,
    );
  }
  // Persisted pre-release states do not yet have the optional anchor.
  delete state.assessment_question;
  assert.equal(
    parse(
      { ...tutorResult({ first: false }), question: "明白了吗？" },
      state,
      "hint",
    ).turn.question,
    question,
  );
});
