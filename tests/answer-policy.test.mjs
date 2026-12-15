import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProblemPlan,
  parseMixedAnswer,
  problemPlanMessages,
} from "../server/answer-policy.mjs";
import { problemPlanResult, sourceAnswerResult } from "./helpers/learning.mjs";
const parse = (v, ...args) => parseProblemPlan(JSON.stringify(v), ...args);
const answer = (v, ...args) => parseMixedAnswer(JSON.stringify(v), ...args);

test("模型先理解题目：概念短查询有界，普通混合提问可不检索，知识库不可跳过", () => {
  assert.equal(parse(problemPlanResult()).queries[0], "欧姆定律");
  assert.deepEqual(
    parse(problemPlanResult({ queries: [] }), "mixed").queries,
    [],
  );
  assert.throws(() => parse(problemPlanResult({ queries: [] })), /规划为空/);
  assert.throws(
    () => parse(problemPlanResult({ queries: ["a", "b", "c"] })),
    /检索规划/,
  );
  assert.throws(
    () => parse(problemPlanResult({ conditions: ["x".repeat(161)] })),
    /条件/,
  );
  assert.throws(
    () => parse(problemPlanResult({ solution_outline: "" })),
    /候选方法/,
  );
  assert.throws(() => parseProblemPlan("not-json"), /JSON/);
  assert.deepEqual(
    parse(problemPlanResult({ queries: ["欧姆定律", "欧姆定律"] })).queries,
    ["欧姆定律"],
  );
  const msgs = problemPlanMessages(
    "图中只有一个数值",
    ["data:image/png;base64,fixture"],
    "mixed",
  );
  assert.equal(msgs[1].content[1].type, "image_url");
  assert.match(msgs[0].content, /连线.*节点/);
  assert.match(msgs[0].content, /不是最终答案/);
  assert.match(msgs[0].content, /不猜测/);
});

test("来源由服务端分类：教材、教材推导、模型补充分开，严格模式排除模型补充", () => {
  const parsed = answer(sourceAnswerResult({ mixed: true }), [{}]);
  assert.match(parsed.text, /\*\*教材依据\*\*[\s\S]*U=IR。[\s\S]*\[1\]/);
  assert.match(parsed.text, /\*\*基于教材的推导\*\*/);
  assert.match(parsed.text, /\*\*大模型补充（非教材原文）\*\*/);
  assert.deepEqual(parsed.sections.at(-1).source_indices, []);
  assert.throws(
    () =>
      answer(sourceAnswerResult({ mixed: true }), [{}], { allowModel: false }),
    /来源类别/,
  );
  assert.match(
    answer(sourceAnswerResult(), [{}], { allowModel: false }).text,
    /2 A/,
  );
  assert.match(
    answer(sourceAnswerResult({ noEvidence: true }), []).text,
    /大模型补充/,
  );
});

test("拒绝伪造来源、继承键、越界编号、偷写引用及空回答", async (t) => {
  for (const [name, value] of Object.entries({
    继承键: {
      sections: [{ origin: "toString", text: "x", source_indices: [1] }],
    },
    原型键: {
      sections: [{ origin: "__proto__", text: "x", source_indices: [1] }],
    },
    越界: { sections: [{ origin: "derived", text: "x", source_indices: [2] }] },
    小数: {
      sections: [{ origin: "knowledge", text: "x", source_indices: [0.5] }],
    },
    无依据的教材: {
      sections: [{ origin: "knowledge", text: "x", source_indices: [] }],
    },
    补充冒称教材: {
      sections: [{ origin: "model", text: "x", source_indices: [1] }],
    },
    偷写引用: {
      sections: [{ origin: "model", text: "模型知识 [1]", source_indices: [] }],
    },
    重复引用: {
      sections: [{ origin: "derived", text: "x", source_indices: [1, 1] }],
    },
    非法类别: {
      sections: [{ origin: "network", text: "x", source_indices: [1] }],
    },
    空正文: { sections: [{ origin: "model", text: " ", source_indices: [] }] },
    空回答: { sections: [] },
  }))
    await t.test(name, () =>
      assert.throws(() => answer(value, [{}]), /核对未通过/),
    );
  assert.throws(() => answer(sourceAnswerResult(), []), /来源编号/);
});

test("来源是具体材料而非标签：学习目标、外部材料未核验与伪造出处字段", async () => {
  const { mixedAnswerInstruction, knowledgeAnswerInstruction } = await import(
    "../server/answer-policy.mjs"
  );
  for (const prompt of [mixedAnswerInstruction, knowledgeAnswerInstruction]) {
    assert.match(prompt, /理解所选教材的知识点/);
    assert.match(prompt, /书名、版本、原页/);
    assert.match(prompt, /知识卡片复用同一concept_id、evidence_id/);
    assert.match(prompt, /未执行或记录外部材料检索/);
  }
  const parsed = answer(sourceAnswerResult({ mixed: true }), [{}]);
  assert.match(parsed.text, /材料来源：模型已有知识/);
  assert.match(parsed.text, /具体材料出处未核验/);
  const section = sourceAnswerResult({ mixed: true });
  section.sections.at(-1).source_url = "https://fabricated.invalid/paper";
  assert.throws(() => answer(section, [{}]), /未经核验的来源字段/);
  assert.throws(
    () =>
      answer({ ...sourceAnswerResult(), web_sources: ["fabricated"] }, [{}]),
    /来源分段/,
  );
});
