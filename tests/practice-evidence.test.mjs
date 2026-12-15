import test from "node:test";
import assert from "node:assert/strict";
import { safePracticeQuestion, practiceConceptKey, practiceElapsed, practiceHintMessages, parsePracticeHint, hintObservedAssistance } from "../server/practice-evidence.mjs";
import { objective } from "./helpers/question-bank.mjs";

test("练习投影只允许题干选项，概念前缀和计时上限稳定", () => {
  const q = { ...objective, id: "q", sources: [{ kind: "card", card_id: "x".repeat(200), snapshot: "SECRET" }], conflicts: ["SECRET"] };
  assert.doesNotMatch(JSON.stringify(safePracticeQuestion(q)), /answer|explanation|sources|conflicts|SECRET/);
  assert.equal(practiceConceptKey(q).length, 180);
  assert.equal(practiceConceptKey({ id: "q", tags: ["  ＲＡＭ  Memory "] }), "tag:ram memory");
  assert.equal(practiceConceptKey({ id: "q" }), "question:q");
  assert.equal(practiceElapsed({ active_seconds: 10, active_since: null }, "2026-10-15T01:00:00Z"), 10);
  assert.equal(practiceElapsed({ active_seconds: 10, active_since: "2026-10-14T01:00:00Z" }, "2026-10-15T01:00:00Z"), 14400);
});

test("提示不发送答案或来源，坏格式拒绝，疑似答案按曝光保守记录", () => {
  const input = JSON.parse(practiceHintMessages({ ...objective, answer: "SECRET", explanation: "PRIVATE", sources: ["HIDDEN"] }, 1).at(-1).content);
  assert.doesNotMatch(JSON.stringify(input), /SECRET|PRIVATE|HIDDEN|answer|explanation/);
  assert.equal(parsePracticeHint('{"hint":"先检查依据"}'), "先检查依据");
  for (const value of ["bad", '{"hint":""}', '{"hint":"<b>hello</b>"}', '{"hint":"https://example.com"}', '{"hint":"ok","answer":"A"}'])
    assert.throws(() => parsePracticeHint(value), error => error.status === 502);
  assert.equal(hintObservedAssistance("请选择 A", objective), "answer");
  assert.equal(hintObservedAssistance("RAM 的性质", objective), "answer");
  assert.equal(hintObservedAssistance("先检查断电前后的变化", objective), "hint");
});
