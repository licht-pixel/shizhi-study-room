import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import {
  parseLearningAnalysis,
  publicLearning,
  learningMaterials,
  analysisMessages,
} from "../server/learning.mjs";
import {
  TEACHING_SCHEMA,
  teachingFields,
} from "../server/teaching-content.mjs";
import {
  parseTutorTurn,
  tutorContent,
  tutorMessages,
  publicTutorState,
} from "../server/tutor.mjs";
import {
  parseMixedAnswer,
  mixedAnswerInstruction,
  knowledgeAnswerInstruction,
} from "../server/answer-policy.mjs";
import {
  teachingInstructions,
  teachingSkill,
} from "../server/teaching-skill.mjs";
import {
  learningResult,
  sourceAnswerResult,
  groundedTurn,
  learningFixture,
  learningReply,
} from "./helpers/learning.mjs";

const candidates = [
  {
    index: 1,
    doc_id: "book",
    edition_id: "ed-1",
    chunk_id: "chunk-1",
    page: 3,
    title: "隔离合成教材",
    content:
      "欧姆定律 U=IR。电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。",
  },
];
const analysis = (v = learningResult({ candidates }), options) =>
  parseLearningAnalysis(JSON.stringify(v), candidates, options);
const answer = (v, opts = {}) =>
  parseMixedAnswer(JSON.stringify(v), candidates, {
    requireCompletion: true,
    ...opts,
  });
function seed() {
  const learning = {
    ...analysis(),
    id: "analysis",
    flow: "model-led-v2",
    answer_mode: "knowledge",
    question: "U=6 V，R=3 Ω，求电流。",
    snapshots: [{ id: "book" }],
    skill: teachingSkill,
    teaching_instructions: teachingInstructions,
  };
  return {
    learning,
    goal: learning.question,
    document_id: "book",
    document_title: "隔离合成教材",
    evidence: learning.evidence,
  };
}
const tutor = (v, previous, initial, action = "start", input = "") =>
  parseTutorTurn(JSON.stringify(v), previous, initial, action, input);

// Structural contract tests intentionally do not certify mathematical correctness.
test("具体知识点四项讲解绑定原证据；标题、用途、稳定标识及卡片种子兼容", () => {
  const value = learningResult({ candidates });
  const result = analysis(value);
  assert.equal(result.teaching_schema, TEACHING_SCHEMA);
  assert.deepEqual(result.concepts[1].teaching, value.concepts[1].teaching);
  assert.match(result.concepts[1].teaching.rule, /frac/);
  assert.match(result.concepts[1].teaching.conditions, /同一算式/);
  const old = structuredClone(value);
  old.concepts.forEach((c) => delete c.teaching);
  const legacy = analysis(old, { requireTeaching: false });
  assert.equal(legacy.teaching_schema, undefined);
  assert.deepEqual(
    result.concepts.map((p) => p.id),
    legacy.concepts.map((p) => p.id),
  );
  const context = seed().learning;
  assert.equal(publicLearning(context).teaching_schema, TEACHING_SCHEMA);
  assert.deepEqual(
    learningMaterials(context).card_seeds[1].teaching,
    context.concepts[1].teaching,
  );
  assert.equal(publicLearning(context).teaching_instructions, undefined);
});

test("新分析拒绝只有名称用途的提纲、缺项、空讲解、自造引用和无界内容", async (t) => {
  const bad = {
    only_outline: (v) => delete v.concepts[0].teaching,
    array: (v) => (v.concepts[0].teaching = []),
    unknown_field: (v) =>
      (v.concepts[0].teaching.source_url = "https://fake.invalid"),
    forged_inline_ref: (v) => (v.concepts[0].teaching.rule += "[99]"),
  };
  for (const [key, { max }] of Object.entries(teachingFields)) {
    bad[`missing_${key}`] = (v) => delete v.concepts[0].teaching[key];
    bad[`empty_${key}`] = (v) => (v.concepts[0].teaching[key] = " ");
    bad[`long_${key}`] = (v) =>
      (v.concepts[0].teaching[key] = "字".repeat(max + 1));
  }
  for (const [name, mutate] of Object.entries(bad))
    await t.test(name, () => {
      const value = learningResult({ candidates });
      mutate(value);
      assert.throws(() => analysis(value), /未通过/);
    });
});

test("解题回答必须有实际结论和可复核过程，先显示解答而非书目或知识点目录", async (t) => {
  const result = answer(sourceAnswerResult());
  assert.equal(result.answer_kind, "solution");
  assert.ok(result.text.startsWith("### 本题解答"));
  assert.match(result.text, /I=2 A/);
  assert.match(result.text, /### 解题过程[\s\S]*I=6\/3=2 A/);
  assert.ok(
    result.text.indexOf("### 解题过程") <
      result.text.indexOf("### 知识点具体讲解"),
  );
  assert.deepEqual(
    result.sections.map((s) => s.purpose),
    ["concept", "answer", "step"],
  );
  for (const purpose of ["answer", "step"])
    await t.test(`缺少${purpose}`, () => {
      const value = sourceAnswerResult();
      value.sections = value.sections.filter((s) => s.purpose !== purpose);
      assert.throws(() => answer(value), /缺少实际解答或具体过程/);
    });
  const namesOnly = {
    sections: [
      { origin: "knowledge", text: "涉及欧姆定律。", source_indices: [1] },
    ],
  };
  assert.throws(() => answer(namesOnly), /回答类型/);
  assert.match(
    parseMixedAnswer(JSON.stringify(namesOnly), candidates, {
      requireCompletion: false,
    }).text,
    /欧姆定律/,
  );
  assert.throws(
    () => answer({ ...sourceAnswerResult(), answer_kind: "toString" }),
    /回答类型/,
  );
  const missingPurpose = sourceAnswerResult();
  delete missingPurpose.sections[0].purpose;
  assert.throws(() => answer(missingPurpose), /段落用途/);
});

test("概念解释不强塞算术；真实缺口可明确澄清；严格模式与引用边界保留", () => {
  const value = {
    answer_kind: "explanation",
    sections: [
      {
        purpose: "answer",
        origin: "knowledge",
        text: "电阻用 R 表示，单位是 Ω。",
        source_indices: [1],
      },
      {
        purpose: "concept",
        origin: "knowledge",
        text: "U、I、R 分别对应电压、电流、电阻，关系为 U=IR。",
        source_indices: [1],
      },
    ],
  };
  assert.match(answer(value).text, /^### 问题解答/);
  assert.doesNotMatch(answer(value).text, /### 解题过程/);
  const gap = {
    answer_kind: "clarification",
    sections: [
      {
        purpose: "gap",
        origin: "derived",
        text: "依据 U=IR 还需电阻值才能计算电流；请补充 R 的数值和单位。",
        source_indices: [1],
      },
    ],
  };
  assert.match(answer(gap).text, /需要补充或核对/);
  assert.throws(
    () =>
      answer({
        ...gap,
        sections: [{ ...gap.sections[0], purpose: "concept" }],
      }),
    /缺少实际解答或具体过程/,
  );
  assert.throws(
    () => answer(sourceAnswerResult({ mixed: true }), { allowModel: false }),
    /来源类别/,
  );
  const forged = sourceAnswerResult();
  forged.sections[1].source_indices = [99];
  assert.throws(() => answer(forged), /来源编号/);
  const none = parseMixedAnswer(
    JSON.stringify(sourceAnswerResult({ noEvidence: true })),
    [],
    { requireCompletion: true },
  );
  assert.ok(none.sections.every((s) => s.origin === "model"));
  assert.match(none.text, /本项目未检索外部材料/);
});

test("教师契约讲具体内容，教学不是名称用途或提前填完学生的待答题", () => {
  const prompt = tutorMessages(null, seed(), "start", "求电流", [])[0].content;
  for (const field of Object.keys(teachingFields))
    assert.ok(prompt.includes(field));
  assert.match(prompt, /不替学生完成待作答结果/);
  assert.match(prompt, /一个可作答的小问题/);
  assert.match(prompt, /不新开问题/);
  assert.match(analysisMessages("题目", candidates)[0].content, /不能只说名称/);
  for (const p of [mixedAnswerInstruction, knowledgeAnswerInstruction]) {
    assert.match(p, /逐项回答每个子问/);
    assert.match(p, /不把知识点目录/);
    assert.match(p, /公式符号、适用条件和本题对应关系/);
  }
});

test("新辅导四段讲解持久化；不完整教学回滚，引用只取当前步骤", () => {
  const s = seed();
  const value = groundedTurn({ state: null });
  const first = tutor(value, null, s);
  assert.deepEqual(first.turn.lesson, value.lesson);
  assert.deepEqual(first.points[0].teaching, s.learning.concepts[0].teaching);
  const content = tutorContent(first);
  for (const { label } of Object.values(teachingFields))
    assert.ok(content.includes(label));
  assert.equal((content.match(/这一步请你试试/g) || []).length, 1);
  const missing = structuredClone(value);
  delete missing.lesson.application;
  assert.throws(() => tutor(missing, null, s), /结构或引用不完整/);
  const vague = { ...value, explanation: "先理解欧姆定律 [1]" };
  delete vague.lesson;
  assert.throws(() => tutor(vague, null, s), /结构或引用不完整/);
  const bad = structuredClone(value);
  bad.lesson.rule = "错误引用 [2]";
  assert.throws(() => tutor(bad, null, s), /结构或引用不完整/);
  const noRefs = structuredClone(value);
  for (const k of Object.keys(teachingFields))
    noRefs.lesson[k] = noRefs.lesson[k].replace(/\[\d+\]/g, "");
  assert.throws(() => tutor(noRefs, null, s), /结构或引用不完整/);
});

test("懂了不推进且保留原讲解；提示/答错不换题；答对只前进一步并最终结束", () => {
  let state = tutor(groundedTurn({ state: null }), null, seed());
  const first = state;
  state = tutor(
    groundedTurn({ state }, { assessment: "correct", step_index: 1 }),
    state,
    null,
    "answer",
    "懂了",
  );
  assert.equal(state.step_index, 0);
  assert.deepEqual(state.turn.lesson, first.turn.lesson);
  assert.equal(state.assessment, "uncertain");
  for (const [action, assessment] of [
    ["hint", "not_evaluated"],
    ["answer", "partial"],
    ["answer", "incorrect"],
  ]) {
    state = tutor(
      groundedTurn({ state }, { assessment, question: "更容易的题？" }),
      state,
      null,
      action,
      "U=6",
    );
    assert.equal(state.step_index, 0);
    assert.equal(state.turn.question, first.turn.question);
  }
  state = tutor(
    groundedTurn(
      { state },
      { assessment: "correct", step_index: 1, question: "列式并求电流？" },
    ),
    state,
    null,
    "answer",
    "U=6 V，R=3 Ω",
  );
  assert.equal(state.step_index, 1);
  assert.match(state.turn.lesson.rule, /frac/);
  assert.deepEqual(publicTutorState(state).current_lesson, state.turn.lesson);
  state = tutor(
    groundedTurn(
      { state },
      { assessment: "correct", step_index: 2, question: "" },
    ),
    state,
    null,
    "answer",
    "I=6/3=2 A",
  );
  assert.equal(state.status, "completed");
  assert.equal(state.turn.question, "");
  assert.equal(publicTutorState(state).current_lesson, undefined);
  assert.match(tutorContent(state), /本轮练习完成/);
});

test("历史学习会话继续旧格式、不补写讲解；新知识结构不要求数据库迁移", () => {
  const s = seed();
  delete s.learning.teaching_schema;
  s.learning.concepts.forEach((p) => delete p.teaching);
  s.learning.teaching_instructions = "历史冻结教师规范";
  const value = groundedTurn({ learning_analysis: { teaching_schema: 1 } });
  const first = tutor(value, null, s);
  assert.equal(first.turn.lesson, undefined);
  const prompt = tutorMessages(first, null, "hint", "", [])[0].content;
  assert.match(prompt, /历史冻结教师规范/);
  assert.match(prompt, /explanation（本轮简短讲解/);
  const resumed = tutor(
    groundedTurn({
      state: { ...publicTutorState(first), learning: { teaching_schema: 1 } },
    }),
    first,
    null,
    "hint",
  );
  assert.equal(resumed.step_index, 0);
  assert.equal(resumed.turn.lesson, undefined);
  assert.equal(publicLearning(s.learning).teaching_schema, undefined);
});

for (const protocol of ["chat", "responses"])
  test(`${protocol} 完整解答→分步讲解→历史恢复，调用数不增加`, async (t) => {
    const f = await learningFixture(t, { protocol });
    const r = await f.qa({ learning_flow: "model-led-v2" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(
      r.data.content,
      /^### 本题解答[\s\S]*### 解题过程[\s\S]*知识点具体讲解/,
    );
    assert.equal(r.data.learning.answer_kind, "solution");
    assert.equal(r.data.learning.teaching_schema, TEACHING_SCHEMA);
    assert.ok(
      r.data.learning.concepts.every(
        (p) => Object.keys(p.teaching).length === 4,
      ),
    );
    assert.equal(f.calls.length, 5);
    const transfer = await f.request("/ai/tutor", "POST", {
      learning_flow: "model-led-v2",
      analysis_id: r.data.learning.id,
      action: "start",
    });
    assert.equal(transfer.status, 200, JSON.stringify(transfer.data));
    assert.match(
      transfer.data.content,
      /这个知识点是什么[\s\S]*公式或规律怎么理解[\s\S]*什么时候可以用[\s\S]*本题这一步怎样用[\s\S]*这一步请你试试/,
    );
    assert.equal(transfer.data.tutor.step_index, 0);
    assert.equal(f.calls.length, 6);
    assert.equal(f.calls.filter((c) => c.stage === "analysis").length, 1);
    const history = await f.request(
      "/conversations/" + transfer.data.conversation_id,
    );
    assert.deepEqual(
      history.data.at(-1).tutor.current_lesson,
      transfer.data.tutor.current_lesson,
    );
    assert.deepEqual(
      history.data.at(-1).tutor.points,
      transfer.data.tutor.points,
    );
  });

test("API 不把知识点清单保存为完成解答，修正输出后可重试，没有隐藏补调", async (t) => {
  let onlyOutline = true;
  const f = await learningFixture(t, {
    reply: (c) => {
      const value = learningReply(c);
      if (c.stage === "answer" && onlyOutline)
        value.sections = value.sections.filter((s) => s.purpose === "concept");
      return value;
    },
  });
  const bad = await f.qa({ learning_flow: "model-led-v2" });
  assert.equal(bad.status, 502);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("learning_contexts"), 0);
  assert.equal(f.calls.length, 5);
  onlyOutline = false;
  const good = await f.qa({ learning_flow: "model-led-v2" });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(f.calls.length, 10);
  assert.equal(f.count("messages"), 2);
});

test("API 缺少本步具体讲解不保存、不改变进度；可以恢复重试", async (t) => {
  let incomplete = false;
  const f = await learningFixture(t, {
    reply: (c) => {
      const value = learningReply(c);
      if (c.stage === "tutor" && incomplete) delete value.lesson.rule;
      return value;
    },
  });
  const first = await f.start();
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const count = f.count("messages");
  incomplete = true;
  const bad = await f.turn(first, { question: "U=6 V，R=3 Ω" });
  assert.equal(bad.status, 502);
  assert.equal(f.count("messages"), count);
  const saved = await f.request("/conversations/" + first.data.conversation_id);
  assert.deepEqual(saved.data.at(-1).tutor, first.data.tutor);
  incomplete = false;
  const retry = await f.turn(first, { action: "hint", question: undefined });
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.tutor.revision, first.data.tutor.revision + 1);
  assert.equal(retry.data.tutor.step_index, 0);
});

test("页面显示知识具体内容与数学公式，教材来源收起；只展示当前步讲解，旧历史不伪造", async (t) => {
  const vite = await createServer({
    configFile: false,
    plugins: [react()],
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { LearningAnalysis } = await vite.ssrLoadModule(
    "/src/components/learning-analysis.jsx",
  );
  const { TutorProgress } = await vite.ssrLoadModule(
    "/src/components/tutor-guidance.jsx",
  );
  const { TeachingExplanation } = await vite.ssrLoadModule(
    "/src/components/teaching-explanation.jsx",
  );
  const render = (C, props) =>
    renderToStaticMarkup(React.createElement(C, props));
  const s = seed();
  const html = render(LearningAnalysis, {
    analysis: publicLearning(s.learning),
    sources: s.evidence,
  });
  for (const { label } of Object.values(teachingFields))
    assert.ok(html.includes(label));
  assert.match(html, /class="katex"/);
  assert.match(html, /两边除以电阻/);
  assert.match(html, /aria-label="\[1\] 《隔离合成教材》/);
  assert.ok(html.indexOf("本题知识地图") < html.indexOf("回答的材料来源"));
  assert.match(html, /<details[^>]*aria-label="回答的材料来源">/);
  const state = publicTutorState(tutor(groundedTurn({ state: null }), null, s));
  state.points[1].teaching.application = "FUTURE_STEP_MUST_NOT_BE_SHOWN";
  const progress = render(TutorProgress, { state, sources: s.evidence });
  assert.match(progress, /回看本步讲解/);
  assert.doesNotMatch(progress, /FUTURE_STEP_MUST_NOT_BE_SHOWN/);
  assert.equal(
    (progress.match(/class="teaching-explanation"/g) || []).length,
    1,
  );
  const legacy = publicLearning(s.learning);
  legacy.concepts = legacy.concepts.map(({ teaching, ...p }) => p);
  const old = render(LearningAnalysis, {
    analysis: legacy,
    sources: s.evidence,
  });
  assert.match(old, /未保存分项讲解/);
  assert.match(old, /欧姆定律 U=IR/);
  assert.doesNotMatch(old, /class="teaching-explanation"/);
  const untrusted = render(TeachingExplanation, {
    teaching: {
      ...s.learning.concepts[0].teaching,
      rule: "[外部链接](https://untrusted.invalid) ![外部图](https://untrusted.invalid/image) <script>alert(1)</script>",
    },
  });
  assert.doesNotMatch(untrusted, /<a |<img |<script>/);
});
