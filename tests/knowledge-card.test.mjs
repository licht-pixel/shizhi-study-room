import test from "node:test";
import assert from "node:assert/strict";
import {
  confusionOnly,
  knowledgeCardMessages,
  parseKnowledgeCard,
  knowledgeCardContent,
} from "../server/knowledge-card.mjs";
import { tutorEvidence } from "../server/tutor.mjs";

const sources = tutorEvidence([
  { doc_id: "book", chunk_id: "one", edition_id: "v1", title: "教材", content: "电压 U 的单位是伏特 V。" },
  { doc_id: "book", chunk_id: "two", edition_id: "v1", title: "教材", content: "电阻 R 的单位是欧姆 Ω。" },
], "book");
const point = { id: "kp1", title: "辨认物理量与单位", evidence_ids: [sources[0].evidence_id] };
const raw = (changes = {}) => JSON.stringify({
  definition: "U 表示电压，用伏特 V 标记这个物理量的大小。[1]",
  plain_explanation: "把 V 看成电压的单位，[1]",
  key_points: ["先辨认题设的电压符号 U [1]", "再核对电压数值对应的单位 V [1]"],
  example: "自拟练习：先读出 U 是电压，再核对 6 V 的单位，得到电压为六伏。[1]",
  problem_connection: "本题先找出 U 的数值和单位，[1]",
  common_mistake: "不要把 R 当成电压。",
  quick_check: "题干的 U 用什么单位？",
  ...changes,
});

test("独立求助语进入卡片分支，包含作答内容的不被误判", () => {
  for (const text of ["不懂", "我不懂", "这一步没看懂。", "这个知识点不理解", "看不懂！"])
    assert.equal(confusionOnly(text), true, text);
  for (const text of ["不懂，但我算出 2 A", "U=6 V，我不会算", "不懂原理，所以我选 B", "懂了"])
    assert.equal(confusionOnly(text), false, text);
});

test("知识卡片逐字段引用已发送原文，固定知识点依据；不包含私有解题结论", () => {
  const card = parseKnowledgeCard(raw(), point, sources, "2026-10-05T00:00:00Z");
  assert.equal(card.concept_id, point.id);
  assert.deepEqual(card.source_ids, [sources[0].evidence_id]);
  assert.deepEqual(card.sources, [sources[0]]);
  assert.equal(card.mastery, "not_assessed");
  assert.match(knowledgeCardContent(card), /自己试试/);
  const prompt = knowledgeCardMessages({ goal: "求电流", assessment_question: "先写出已知量" }, point, "为什么是 V？", sources);
  assert.equal(JSON.parse(prompt[1].content).current_question, "先写出已知量");
  assert.deepEqual(JSON.parse(prompt[1].content).evidence.map((e) => e.index), [1, 2]);
  const guided = knowledgeCardMessages({ goal: "求电流", turn: { question: "认识单位" } }, { ...point, teaching: { rule: "U=IR" } }, "不懂", sources);
  assert.deepEqual(JSON.parse(guided[1].content).concept.teaching_objective, { rule: "U=IR" });
  assert.deepEqual(JSON.parse(guided[1].content).evidence, JSON.parse(prompt[1].content).evidence);
  assert.doesNotMatch(JSON.stringify(prompt), /private_solution_check|solution_outline/);
});

test("拒绝无效结构、越界引用、仅引补检索片段和超限字段", () => {
  for (const value of [
    "not json",
    raw({ definition: "无引用" }),
    raw({ definition: "错误 [3]" }),
    raw({ key_points: ["只有一点 [1]"] }),
    raw({ quick_check: "x".repeat(301) }),
    raw({ definition: "x".repeat(401) + " [1]" }),
    raw({ common_mistake: "不属于本教材的引用 [3]" }),
    raw({ quick_check: "不属于本教材的引用 [0]" }),
  ]) assert.throws(() => parseKnowledgeCard(value, point, sources, "now"), { status: 502 });
  const onlySupplement = raw({
    definition: "[2]", plain_explanation: "[2]", key_points: ["[2]", "[2]"],
    example: "[2]", problem_connection: "[2]",
  });
  assert.throws(() => parseKnowledgeCard(onlySupplement, point, sources, "now"), { status: 502 });
});

test("卡片拒绝仅名词、空泛用途、自拟例子无过程及空洞自检", () => {
  const bad = [
    { definition: `${point.title} [1]` },
    { plain_explanation: "这个知识点很重要，需要掌握。[1]" },
    { key_points: [`${point.title} [1]`, "再核对电压数值对应的单位 V [1]"] },
    { example: "自拟例子：欧姆定律。[1]" },
    { example: "自拟例子：U=6 V 就是电压。[1]" },
    { problem_connection: "本题使用知识点。[1]" },
    { common_mistake: "易错点" },
    { quick_check: "自己试试" },
  ];
  for (const change of bad)
    assert.throws(() => parseKnowledgeCard(raw(change), point, sources, "now"), { status: 502 });
});
test("可选字段带教材编号时也纳入引用来源", () => {
  const card = parseKnowledgeCard(
    raw({ common_mistake: "不要把电阻的欧姆 Ω 当成电压的伏特 V。[2]", quick_check: "电阻对应哪个单位，为什么不是 V？[2]" }),
    point, sources, "now",
  );
  assert.deepEqual(card.source_ids, sources.map((s) => s.evidence_id));
  assert.deepEqual(card.sources, sources);
});