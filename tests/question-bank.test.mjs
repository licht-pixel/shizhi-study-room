import test from "node:test";
import assert from "node:assert/strict";
import { BANK_LIMITS, normalizeQuestion, questionFingerprint, deduplicateQuestions, parseAiken, parseQuestionJson, splitQuestionSource, withBankModelDeadline, parseModelQuestions, matchesCard, gradeQuestion, assertBankPayload } from "../server/question-bank.mjs";
const base = { type: "single", stem: "易失性存储器是？", options: ["RAM", "ROM"], answer: "A", explanation: "", tags: ["存储器"] };
const q = extra => ({ ...normalizeQuestion({ ...base, ...extra }), sources: [], status: "draft" });

test("题目规范化：四种题型、空答案、标签与输入校验", () => {
  assert.equal(q({ type: "multiple", answer: "b，a" }).answer, "AB");
  assert.equal(q({ type: "true_false", options: [], answer: "正确" }).answer, "true");
  assert.equal(q({ type: "short_answer", options: [], answer: "参考答案" }).answer, "参考答案");
  assert.equal(q({ answer: "" }).answer, "");
  for (const extra of [{ type: "unknown" }, { stem: "" }, { options: ["RAM"] }, { options: ["RAM", "ＲＡＭ"] }, { answer: "C" }, { answer: "AA" }, { answer: "AB" }, { tags: ["x".repeat(81)] }, { type: "true_false", options: [], answer: "maybe" }, { type: "short_answer", options: ["a"], answer: "x" }]) assert.throws(() => q(extra));
});
test("Aiken 独立解析支持BOM/CRLF/A)；残缺格式不静默跳过", () => {
  const source = "\ufeff易失性存储器是？\r\nA) RAM\r\nB) ROM\r\nANSWER: A\r\n\r\n操作系统是？\r\nA. 软件\r\nB. 硬件\r\nANSWER: A";
  const result = parseAiken(source);
  assert.equal(result.length, 2); assert.equal(result[0].sources[0].line_end, 4); assert.equal(result[1].sources[0].line_start, 6);
  for (const text of ["", "A. RAM", "问题\nA. a\nB. b", "问题\nB. b\nANSWER: B", "问题\n下一行题干\nA. a\nB. b\nANSWER: A", "问题\nA. a\nB. b\nANSWER: C"]) assert.throws(() => parseAiken(text));
});
test("JSON 导入只接受字段白名单，重置审核及来源，支持导出结构", () => {
  const text = JSON.stringify({ questions: [{ ...base, status: "approved", origin: "trusted", user_id: "bob", sources: [{ kind: "card", card_id: "fake" }] }] });
  const result = parseQuestionJson(text)[0];
  assert.equal(result.status, "draft"); assert.equal(result.user_id, undefined); assert.equal(result.origin, undefined); assert.deepEqual(result.sources, [{ kind: "file", item: 1 }]);
  assert.equal(parseQuestionJson(JSON.stringify([base])).length, 1);
  for (const text of ["{bad", "{}", "[]", JSON.stringify(Array(201).fill(base))]) assert.throws(() => parseQuestionJson(text));
});
test("题目指纹忽略格式空格/选项顺序，但不混淆题型", () => {
  assert.equal(questionFingerprint(q()), questionFingerprint(q({ options: ["ROM", "ＲＡＭ"], answer: "B", stem: "易失性 存储器是？" })));
  assert.notEqual(questionFingerprint(q()), questionFingerprint(q({ type: "multiple" })));
});
test("去重按选项正文核对答案，保留来源且标记真正的冲突", () => {
  const a = { ...q(), sources: [{ kind: "file", title: "甲" }] }, b = { ...q({ options: ["ROM", "RAM"], answer: "B" }), sources: [{ kind: "file", title: "乙" }] };
  const same = deduplicateQuestions([a, b]); assert.equal(same.questions.length, 1); assert.equal(same.duplicates, 1); assert.equal(same.conflicts, 0); assert.equal(same.questions[0].sources.length, 2);
  const conflict = deduplicateQuestions([a, q({ answer: "B" }), b]);
  assert.equal(conflict.conflicts, 1); assert.equal(conflict.questions[0].answer, ""); assert.equal(conflict.questions[0].conflicts.length, 3); assert.equal(deduplicateQuestions(conflict.questions).conflicts, 1);
  assert.equal(a.answer, "A", "不修改原对象");
});
test("提取分块覆盖全部内容、重叠、不截断长文", () => {
  const text = Array.from({ length: 12000 }, (_, i) => `${i}题\n\n`).join("");
  const parts = splitQuestionSource(text); assert.ok(parts.length > 1); assert.equal(parts[0].start, 0); assert.equal(parts.at(-1).end, text.length);
  for (let i = 0; i < parts.length; i++) { assert.equal(parts[i].text, text.slice(parts[i].start, parts[i].end)); assert.ok(parts[i].text.length <= BANK_LIMITS.chunk); if (i) assert.ok(parts[i].start < parts[i - 1].end); }
  assert.throws(() => splitQuestionSource("x".repeat(120001))); assert.throws(() => splitQuestionSource("  "));
});
test("模型单段超时与用户主动取消分别报告", async () => {
  const waitForAbort = signal => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  await assert.rejects(
    withBankModelDeadline(waitForAbort, new AbortController().signal, "第1段", 20),
    error => error.status === 504 && /第1段超过1秒/.test(error.message),
  );
  const own = new AbortController();
  const cancelled = withBankModelDeadline(waitForAbort, own.signal, "第1段", 1000);
  own.abort(new Error("主动取消"));
  await assert.rejects(cancelled, /主动取消/);
});

test("AI原题必须有题干/选项/答案/解析的原文引文；缺答案保持待审核", () => {
  const source = "易失性存储器是？\nA. RAM\nB. ROM\n答案：A\nRAM断电丢失内容。";
  const model = { ...base, explanation: "RAM断电丢失内容。", source_quote: source, answer_quote: "答案：A" };
  const parse = extra => parseModelQuestions(JSON.stringify({ questions: [{ ...model, ...extra }], warnings: [] }), { source });
  assert.equal(parse().questions[0].answer, "A"); assert.equal(parse({ answer: "", answer_quote: "" }).questions[0].answer, "");
  for (const extra of [{ stem: "幻觉题干" }, { options: ["不存在", "ROM"] }, { source_quote: "捏造引用" }, { answer_quote: "无来源" }, { answer_quote: "" }, { explanation: "原文未提及的知识" }]) assert.throws(() => parse(extra));
  assert.throws(() => parseModelQuestions("{}")); assert.throws(() => parseModelQuestions('{"questions":['));
});
test("卡片生成严格校验数量和参考答案，警告格式受限", () => {
  assert.equal(parseModelQuestions('```json\n' + JSON.stringify({ questions: [base] }) + '\n```', { count: 1 }).questions.length, 1);
  assert.throws(() => parseModelQuestions(JSON.stringify({ questions: [base] }), { count: 2 }));
  assert.throws(() => parseModelQuestions(JSON.stringify({ questions: [{ ...base, answer: "" }] }), { count: 1 }));
  assert.throws(() => parseModelQuestions(JSON.stringify({ questions: [base], warnings: [123] })));
});
test("卡片关联与客观题判分可复现，简答不伪称自动判对", () => {
  const entry = { id: "card-id", card: { title: "存储器", concept_id: "memory" } };
  assert.equal(matchesCard(q(), entry), true); assert.equal(matchesCard(q({ stem: "abc", tags: [] }), entry), false);
  assert.equal(matchesCard({ ...q({ stem: "abc", tags: [] }), sources: [{ kind: "card", card_id: "card-id" }] }, entry), true);
  assert.equal(gradeQuestion(q(), "a").outcome, "correct"); assert.equal(gradeQuestion(q(), "B").outcome, "incorrect");
  assert.equal(gradeQuestion(q({ type: "multiple", answer: "AB" }), "BA").outcome, "correct");
  assert.equal(gradeQuestion(q({ type: "short_answer", options: [] }), "A").outcome, "self_review"); assert.throws(() => gradeQuestion(q(), "Z"));
});
test("字节/来源上限在保存前拒绝，不截断数据；导出包可包入8MiB请求", () => {
  assert.throws(() => assertBankPayload({ questions: [{ sources: Array(41).fill({}) }] }));
  assert.throws(() => assertBankPayload({ questions: [], text: "文".repeat(BANK_LIMITS.payloadBytes / 3 + 1) }));
  const bank = { questions: [q()], text: '\\"'.repeat(300000) }; assertBankPayload(bank);
  assert.ok(Buffer.byteLength(JSON.stringify({ text: JSON.stringify(bank) })) < 8 * 1024 * 1024);
});
