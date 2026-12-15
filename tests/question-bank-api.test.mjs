import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bankFixture, objective, sourceText, extracted, jsonInput, until } from "./helpers/question-bank.mjs";

const good = r => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const compose = (card, banks = [], extra = {}) => ({ request_id: randomUUID(), name: "卡片整合题库", kind: "cards", card_ids: [card.id], bank_ids: banks, per_card: 2, fill_gaps: false, ...extra });

test("文件导入→审核→客观判分→导出再导入；不调用AI、不泄露练习答案", async t => {
  const f = await bankFixture(t);
  const input = jsonInput([objective, { type: "short_answer", stem: "解释RAM", options: [], answer: "易失性存储器" }]);
  const bank = good(await f.build(input)); assert.equal(bank.questions.length, 2); assert.equal(bank.questions[0].status, "draft");
  assert.equal(good(await f.request(`/question-banks/${bank.id}/practice`)).questions.length, 0);
  for (const q of bank.questions) good(await f.approve(q));
  const practice = good(await f.request(`/question-banks/${bank.id}/practice`));
  assert.equal(practice.questions.length, 2); for (const q of practice.questions) for (const key of ["answer", "explanation", "sources", "conflicts"]) assert.equal(Object.hasOwn(q, key), false, key);
  const q = practice.questions[0], url = `/question-banks/${bank.id}/questions/${q.id}/attempts`, attempt = { request_id: randomUUID(), revision: q.revision, answer: "A" };
  const first = await f.request(url, "POST", attempt); assert.equal(first.status, 201); assert.equal(first.data.outcome, "correct");
  assert.equal((await f.request(url, "POST", attempt)).status, 200); assert.equal((await f.request(url, "POST", { ...attempt, answer: "B" })).status, 409);
  assert.equal((await f.request(`/question-banks/${bank.id}/attempts`)).data.length, 1);
  const brief = practice.questions[1]; assert.equal((await f.request(`/question-banks/${bank.id}/questions/${brief.id}/attempts`, "POST", { request_id: randomUUID(), revision: brief.revision, answer: "不知道" })).data.outcome, "self_review");
  const exported = good(await f.request(`/question-banks/${bank.id}/export`));
  const roundtrip = good(await f.build(jsonInput([], { text: JSON.stringify(exported) })));
  assert.equal(roundtrip.questions.length, 2); assert.ok(roundtrip.questions.every(q => q.status === "draft")); assert.equal(roundtrip.questions[0].stem, objective.stem);
  assert.equal(f.state.calls.length, 0); assert.equal(f.db.prepare("SELECT count(*) n FROM ai_usage").get().n, 0);
});

test("Aiken直接导入、解析资料导入与畸形文件原子失败", async t => {
  const f = await bankFixture(t);
  const text = "合成单选题？\nA. 正确选项\nB. 错误选项\nANSWER: A";
  const input = jsonInput([], { format: "aiken", filename: "sample.aiken", text });
  assert.equal(good(await f.build(input)).questions[0].answer, "A");
  const doc = await f.request("/knowledge", "POST", { title: "Aiken合成资料", body: text }); assert.equal(doc.status, 201);
  const fromDoc = good(await f.build({ ...input, request_id: randomUUID(), text: undefined, document_id: doc.data.id })); assert.equal(fromDoc.questions.length, 1);
  const bad = await f.build({ ...input, request_id: randomUUID(), text: text.replace("ANSWER: A", "") }); assert.equal(bad.status, 400);
  assert.equal((await f.request("/question-banks")).data.banks.length, 2);
  assert.equal((await f.request("/question-bank-runs")).data[0].status, "failed");
});

test("所有题库/题目/任务/来源均按用户隔离，CSRF及登录仍强制", async t => {
  const f = await bankFixture(t), bank = good(await f.build(jsonInput())), q = bank.questions[0];
  for (const suffix of ["", "/export", "/practice", "/attempts"]) assert.equal((await f.request(`/question-banks/${bank.id}${suffix}`, "GET", undefined, "bob")).status, 404);
  assert.equal((await f.request(`/question-banks/${bank.id}`, "DELETE", undefined, "bob")).status, 404);
  assert.equal((await f.request(`/question-banks/${bank.id}/questions/${q.id}`, "PUT", { ...q, status: "approved" }, "bob")).status, 404);
  assert.equal((await f.request(`/question-banks/${bank.id}/questions/${q.id}/attempts`, "POST", { revision: 1, answer: "A" }, "bob")).status, 404);
  assert.deepEqual((await f.request("/question-bank-runs", "GET", undefined, "bob")).data, []);
  assert.equal((await f.request("/question-banks", "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request("/question-banks/build", "POST", jsonInput(), "alice", { "X-Study-CSRF": "" })).status, 403);
  const card = await f.card({}, "bob"); assert.equal((await f.build(compose(card))).status, 404);
  const ownCard = await f.card(); assert.equal((await f.request("/question-banks/build", "POST", compose(ownCard, [bank.id]), "bob")).status, 404);
});

test("审核revision锁、无答案审核拒绝、旧练习版本不接受", async t => {
  const f = await bankFixture(t), bank = good(await f.build(jsonInput([{ ...objective, answer: "" }]))), q = bank.questions[0];
  assert.equal((await f.approve(q)).status, 400);
  const saved = good(await f.approve({ ...q, answer: "A" })); assert.equal(saved.revision, 2);
  assert.equal((await f.approve({ ...q, answer: "B" })).status, 409);
  assert.equal((await f.request(`/question-banks/${bank.id}/questions/${q.id}/attempts`, "POST", { revision: 1, answer: "A", request_id: randomUUID() })).status, 409);
  assert.equal((await f.request(`/question-banks/not-this-bank/questions/${q.id}`, "PUT", { ...saved, status: "approved" })).status, 404);
});

test("创建幂等：同一请求重试不重复库，改内容/换账号拒绝；删除级联不删原文件", async t => {
  const f = await bankFixture(t), input = jsonInput(), bank = good(await f.build(input));
  assert.equal(good(await f.build(input)).id, bank.id);
  assert.equal((await f.build({ ...input, name: "改名" })).status, 409);
  assert.equal((await f.request("/question-banks/build", "POST", input, "bob")).status, 409);
  good(await f.approve(bank.questions[0]));
  assert.equal((await f.request(`/question-banks/${bank.id}`, "DELETE")).status, 200);
  assert.equal(f.db.prepare("SELECT count(*) n FROM bank_questions").get().n, 0);
  assert.equal((await f.request("/question-bank-runs")).data[0].bank_id, null);
  assert.equal((await f.build(input)).status, 409);
});

test("普通文件AI提取、引文追溯、缺答案以及用量统计", async t => {
  const f = await bankFixture(t); good(await f.enable());
  const input = jsonInput([], { format: "ai", filename: "questions.txt", text: sourceText });
  const bank = good(await f.build(input)); assert.equal(bank.meta.model_calls, 1); assert.equal(bank.questions[0].sources[0].quote, sourceText);
  assert.equal(f.db.prepare("SELECT stage FROM ai_call_details").get().stage, "bank-extract");
  f.state.hook = () => ({ questions: [{ ...extracted, answer: "", answer_quote: "" }] });
  const missing = good(await f.build({ ...input, request_id: randomUUID() })); assert.equal(missing.questions[0].answer, ""); assert.equal((await f.approve(missing.questions[0])).status, 400);
});

test("AI畸形/无引文/重复生成与无设置均不保存题库，可同ID重试", async t => {
  const f = await bankFixture(t), input = jsonInput([], { format: "ai", filename: "q.txt", text: sourceText });
  assert.notEqual((await f.build(input)).status, 200); good(await f.enable());
  for (const output of ['{"questions":[', { questions: [{ ...extracted, stem: "不在原文里" }] }, { questions: [{ ...extracted, explanation: "虚构解析" }] }]) { f.state.hook = () => output; assert.equal((await f.build(input)).status, 502); }
  assert.equal((await f.request("/question-banks")).data.banks.length, 0);
  f.state.hook = null; good(await f.build(input));
  const card = await f.card(); f.state.hook = () => ({ questions: [objective, objective] });
  assert.equal((await f.build(compose(card, [], { fill_gaps: true }))).status, 502);
  assert.equal((await f.request("/question-banks")).data.banks.length, 1);
});

test("PDF复用解析任务/版本/页码，选定范围以外的题不导入", async t => {
  const f = await bankFixture(t); good(await f.enable());
  const upload = await f.upload(); await f.documents.drain(); const job = await until(async () => { const r = await f.request(`/document-jobs/${upload.id}`); return ["ready", "failed"].includes(r.data.status) ? r.data : null; });
  assert.equal(job.status, "ready", job.error); assert.ok(job.doc_id);
  const input = { request_id: randomUUID(), name: "PDF题库", kind: "file", format: "ai", document_id: job.doc_id, page_from: 1, page_to: 1 };
  const bank = good(await f.build(input)); assert.equal(bank.meta.source.page_to, 1); assert.ok(bank.meta.source.edition_id); assert.doesNotMatch(f.state.calls[0].input.text, /第二页内容/);
  assert.equal((await f.build({ ...input, request_id: randomUUID(), page_to: 3 })).status, 400);
  assert.equal((await f.request("/question-banks/build", "POST", { ...input, request_id: randomUUID() }, "bob")).status, 404);
});

test("卡片组库先去重再分配配额；多库复制保留原题，缺题按开关补全", async t => {
  const f = await bankFixture(t), card = await f.card();
  const a = good(await f.build(jsonInput())), b = good(await f.build(jsonInput()));
  good(await f.approve(a.questions[0])); good(await f.approve(b.questions[0]));
  const noModel = good(await f.build(compose(card, [a.id, b.id]))); assert.equal(noModel.questions.length, 1); assert.equal(noModel.meta.cards[0].unfilled, 1); assert.equal(f.state.calls.length, 0);
  good(await f.enable()); const fill = good(await f.build(compose(card, [a.id, b.id], { fill_gaps: true })));
  assert.equal(fill.questions.length, 2); assert.equal(fill.meta.reused, 1); assert.equal(fill.meta.generated, 1); assert.equal(fill.meta.cards[0].covered, 2);
  assert.equal(f.state.calls[0].input.count, 1); assert.ok(fill.questions.every(q => q.status === "draft"));
  assert.ok(fill.questions[0].sources.some(s => s.kind === "card" && s.snapshot)); assert.equal(good(await f.request(`/question-banks/${a.id}`)).questions[0].status, "approved");
  assert.doesNotMatch(JSON.stringify(fill), /SECRET_/);
  assert.equal(f.db.prepare("SELECT stage FROM ai_call_details").get().stage, "bank-compose");
});

test("来源冲突先保留各答案版本，草稿保存不清掉冲突，审核后才解决", async t => {
  const f = await bankFixture(t), card = await f.card();
  const a = good(await f.build(jsonInput())), b = good(await f.build(jsonInput([{ ...objective, answer: "B" }])));
  good(await f.approve(a.questions[0])); good(await f.approve(b.questions[0]));
  const merged = good(await f.build(compose(card, [a.id, b.id], { per_card: 1 })));
  const q = merged.questions[0]; assert.equal(q.answer, ""); assert.equal(q.conflicts.length, 2); assert.equal(merged.meta.conflicts, 1);
  const draft = good(await f.request(`/question-banks/${merged.id}/questions/${q.id}`, "PUT", { ...q, answer: "A", status: "draft" })); assert.equal(draft.conflicts.length, 2);
  assert.deepEqual(good(await f.approve(draft)).conflicts, []);
});

test("卡片组库长标题标签仍可编辑，反复组库不累积历史银行跳转链", async t => {
  const f = await bankFixture(t), card = await f.card({ title: "存储器".repeat(35) }); good(await f.enable());
  let bank = good(await f.build(compose(card, [], { per_card: 1, fill_gaps: true })));
  assert.ok(bank.questions[0].tags[0].length <= 80);
  for (let i = 0; i < 5; i++) { good(await f.approve(bank.questions[0])); bank = good(await f.build(compose(card, [bank.id], { per_card: 1 }))); }
  assert.equal(bank.questions[0].sources.filter(s => s.kind === "bank").length, 1);
  assert.equal(bank.questions[0].sources.filter(s => s.kind === "card").length, 1);
});

test("源资料改版、删除卡片、禁用账号时模型返回也不会落库", async t => {
  for (const mode of ["document", "card", "disabled"]) await t.test(mode, async st => {
    const f = await bankFixture(st); good(await f.enable());
    let input;
    if (mode === "document") { const doc = await f.request("/knowledge", "POST", { title: "试题资料", body: sourceText }); input = { ...jsonInput([], { format: "ai" }), document_id: doc.data.id }; f.state.hook = () => { f.db.prepare("UPDATE knowledge SET body=? WHERE id=?").run("已改版", doc.data.id); }; }
    if (mode === "card") { const card = await f.card(); input = compose(card, [], { fill_gaps: true }); f.state.hook = () => { f.db.prepare("DELETE FROM conversations WHERE id=?").run(card.conversation_id); }; }
    if (mode === "disabled") { input = jsonInput([], { format: "ai", filename: "q.txt", text: sourceText }); f.state.hook = () => { f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run(); }; }
    const r = await f.build(input); assert.equal(r.status, mode === "disabled" ? 401 : 409, JSON.stringify(r.data)); assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, 0);
  });
});

test("来源已审核题目在生成期间修改，整合任务失败而不是混用版本", async t => {
  const f = await bankFixture(t), card = await f.card(), bank = good(await f.build(jsonInput())); good(await f.approve(bank.questions[0])); good(await f.enable());
  f.state.hook = () => { f.db.prepare("UPDATE bank_questions SET revision=revision+1 WHERE bank_id=?").run(bank.id); };
  assert.equal((await f.build(compose(card, [bank.id], { fill_gaps: true }))).status, 409); assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, 1);
});

test("流式任务取消传播到模型、不保存半成品；并发同ID可观测", async t => {
  const f = await bankFixture(t); good(await f.enable());
  let entered = false, aborted = false;
  f.state.hook = async ({ signal }) => { entered = true; await new Promise((resolve, reject) => { const abort = () => { aborted = true; reject(signal.reason); }; signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort(); }); };
  const input = jsonInput([], { format: "ai", filename: "q.txt", text: sourceText }), controller = new AbortController();
  const response = await fetch(f.base + "/api/question-banks/build", { method: "POST", signal: controller.signal, headers: { Cookie: "study_session=alice", Origin: "http://localhost:3200", "X-Study-CSRF": "1", "Content-Type": "application/json", Accept: "application/x-ndjson" }, body: JSON.stringify(input) });
  const consume = response.text().catch(() => "aborted"); await until(() => entered);
  assert.equal((await f.build(input)).status, 409); controller.abort(); await consume; await until(() => aborted);
  await until(() => f.db.prepare("SELECT status FROM question_bank_runs WHERE id=?").get(input.request_id).status === "cancelled");
  assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, 0);
  f.state.hook = null; good(await f.build(input));
});

test("超额题库/超大来源包拒绝而不保存部分结果", async t => {
  const f = await bankFixture(t);
  const huge = Array.from({ length: 200 }, (_, i) => ({ ...objective, stem: `题${i}` + "长".repeat(3900), answer: "A", explanation: "解析".repeat(2900) }));
  const r = await f.build(jsonInput(huge)); assert.equal(r.status, 400); assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, 0);
  const insert = f.db.prepare("INSERT INTO question_banks VALUES(?,?,?,?,?,?)"); for (let i = 0; i < 100; i++) insert.run(randomUUID(), "alice", "额度样例", "file", "{}", new Date().toISOString());
  assert.equal((await f.build(jsonInput())).status, 400);
});


test("DOCX真解析管线→原题提取→来源文档版本，不走PDF替身解析", async t => {
  const { zipSync, strToU8 } = await import("fflate");
  const f = await bankFixture(t, { parser: () => { throw new Error("DOCX不应调用PDF解析器"); } });
  good(await f.enable());
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + sourceText.split("\n").map(line => '<w:p><w:r><w:t>' + line + '</w:t></w:r></w:p>').join("") + '</w:body></w:document>';
  const bytes = Buffer.from(zipSync({ "word/document.xml": strToU8(xml) }));
  const upload = await f.upload(bytes, "合成题目.docx");
  await f.documents.drain();
  const job = good(await f.request('/document-jobs/' + upload.id));
  assert.equal(job.status, "ready", job.error);
  const bank = good(await f.build(jsonInput([], { format: "ai", document_id: job.doc_id })));
  assert.equal(bank.questions[0].stem, objective.stem);
  assert.equal(bank.questions[0].sources[0].page_from, null);
  assert.equal(bank.questions[0].sources[0].document_id, job.doc_id);
  assert.equal(bank.questions[0].sources[0].edition_id, job.active_edition.edition_id);
});

test("两段原题提取，跨段去重并保留不同分段引文", async t => {
  const { splitQuestionSource } = await import("../server/question-bank.mjs");
  const f = await bankFixture(t); good(await f.enable());
  // Put a complete question inside the 600-character overlap, then a second copy later.
  const overlapSource = '文'.repeat(5500) + "\n" + sourceText + "\n" + '普通说明。'.repeat(120) + "\n" + sourceText;
  assert.equal(splitQuestionSource(overlapSource).length, 2);
  f.state.hook = ({ input }) => ({ questions: input.text.includes(sourceText) ? [extracted] : [], warnings: [] });
  const bank = good(await f.build(jsonInput([], { format: "ai", text: overlapSource, filename: "长试题.md" })));
  assert.equal(f.state.calls.length, splitQuestionSource(overlapSource).length);
  assert.equal(bank.meta.processed_characters, overlapSource.length);
  assert.equal(bank.questions.length, 1);
  assert.ok(bank.meta.duplicates > 0);
  assert.ok(bank.questions[0].sources.length > 1);
});

test("超过两段在请求模型前拒绝，且不写部分题库", async t => {
  const f = await bankFixture(t); good(await f.enable());
  const text = '说明。'.repeat(4500) + '\n' + sourceText;
  const response = await f.build(jsonInput([], { format: 'ai', text, filename: '长试卷.md' }));
  assert.equal(response.status, 400);
  assert.match(response.data.error, /单次最多 2 段.*原文页码范围.*纯文本/);
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ai_usage').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM question_banks').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM bank_questions').get().n, 0);
  assert.equal(f.db.prepare('SELECT status FROM question_bank_runs').get().status, 'failed');
});

test("入库快照上限在JSON输入允许范围内仍原子失败", async t => {
  const f = await bankFixture(t);
  const questions = Array.from({ length: 200 }, (_, i) => ({ ...objective, stem: '第' + i + '题：' + '长题干'.repeat(200), explanation: '资料说明'.repeat(1100) }));
  const input = jsonInput(questions);
  assert.ok(Buffer.byteLength(input.text) < 3 * 1024 * 1024);
  const response = await f.build(input);
  assert.equal(response.status, 400); assert.match(response.data.error, /2MiB/);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM question_banks').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM bank_questions').get().n, 0);
});

test("终态任务保留200条；不会清理其他账号", async t => {
  const f = await bankFixture(t), stamp = new Date().toISOString();
  const insert = f.db.prepare("INSERT INTO question_bank_runs VALUES(?,?,?,'failed','',NULL,'',?,?)");
  for (let i = 0; i < 204; i++) insert.run(randomUUID(), "alice", "synthetic", stamp, stamp);
  insert.run(randomUUID(), "bob", "synthetic", stamp, stamp);
  const bank = good(await f.build(jsonInput()));
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM question_bank_runs WHERE user_id='alice'").get().n, 200);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM question_bank_runs WHERE user_id='bob'").get().n, 1);
  assert.equal(good(await f.request('/question-bank-runs'))[0].bank_id, bank.id);
});


test("启动恢复只标记中断任务；同一请求重试建库一次，不改已完成记录", async t => {
  const { registerQuestionBankRoutes } = await import("../server/routes/question-banks.mjs");
  const { digest } = await import("../server/question-bank.mjs");
  const f = await bankFixture(t), finishedInput = jsonInput();
  const finished = good(await f.build(finishedInput));
  const input = jsonInput([], { text: JSON.stringify({ questions: [objective] }), name: "中断重试库" });
  const stamp = "2026-10-12T00:00:00.000Z";
  f.db.prepare("INSERT INTO question_bank_runs VALUES(?,?,?,'running','提取中',NULL,'',?,?)").run(input.request_id, "alice", digest(input), stamp, stamp);
  const before = f.db.prepare("SELECT * FROM question_bank_runs WHERE id=?").get(finishedInput.request_id);
  registerQuestionBankRoutes({ app: { get() {}, put() {}, post() {}, delete() {} }, db: f.db, now: () => "2026-10-12T00:01:00.000Z" });
  const interrupted = f.db.prepare("SELECT * FROM question_bank_runs WHERE id=?").get(input.request_id);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.bank_id, null);
  assert.match(interrupted.error, /服务已重启/);
  assert.deepEqual(f.db.prepare("SELECT * FROM question_bank_runs WHERE id=?").get(finishedInput.request_id), before);
  const recovered = good(await f.build(input));
  assert.equal(good(await f.build(input)).id, recovered.id);
  assert.equal(good(await f.build(finishedInput)).id, finished.id);
  assert.equal(good(await f.request("/question-banks")).banks.length, 2);
  assert.equal(f.state.calls.length, 0);
});


test("两张不同卡片一次生成一个新库，每卡配额和来源快照独立，源库不变", async t => {
  const f = await bankFixture(t);
  const memory = await f.card(), rom = await f.card({ title: "ROM只读存储器", concept_id: "rom" });
  const source = good(await f.build(jsonInput()));
  good(await f.approve(source.questions[0]));
  const before = good(await f.request(`/question-banks/${source.id}`));
  good(await f.enable());
  const result = good(await f.build(compose(memory, [source.id], { name: "多卡综合题库", card_ids: [memory.id, rom.id], fill_gaps: true })));
  assert.equal(result.name, "多卡综合题库");
  assert.equal(result.questions.length, 4);
  assert.equal(result.meta.cards.length, 2);
  assert.deepEqual(result.meta.cards.map(c => [c.id, c.reused, c.generated, c.covered]), [[memory.id, 1, 1, 2], [rom.id, 0, 2, 2]]);
  assert.deepEqual(f.state.calls.map(c => [c.input.card.title, c.input.count]), [["存储器", 1], ["ROM只读存储器", 2]]);
  for (const card of [memory, rom]) {
    const linked = result.questions.filter(q => q.sources.some(s => s.kind === "card" && s.card_id === card.id && s.snapshot.title === card.card.title));
    assert.equal(linked.length, 2);
    assert.ok(linked.every(q => q.status === "draft" && q.bank_id === result.id));
  }
  assert.deepEqual(good(await f.request(`/question-banks/${source.id}`)), before);
  assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, 2, "两张卡片只新增一个题库");
});

test("多卡复用同一道题合并来源而非重复出题；空选、超限、已移除卡片不落库", async t => {
  const f = await bankFixture(t), a = await f.card(), b = await f.card({ title: "ROM", concept_id: "rom" });
  const source = good(await f.build(jsonInput([{ ...objective, tags: ["存储器", "ROM"] }])));
  good(await f.approve(source.questions[0]));
  const result = good(await f.build(compose(a, [source.id], { card_ids: [a.id, b.id], per_card: 1 })));
  assert.equal(result.questions.length, 1);
  assert.deepEqual(result.questions[0].sources.filter(s => s.kind === "card").map(s => s.card_id).sort(), [a.id, b.id].sort());
  assert.deepEqual(result.meta.cards.map(c => c.covered), [1, 1]);
  assert.equal(f.state.calls.length, 0);
  const count = f.db.prepare("SELECT count(*) n FROM question_banks").get().n;
  assert.equal((await f.build(compose(a, [], { card_ids: [] }))).status, 400);
  assert.equal((await f.build(compose(a, [], { card_ids: Array.from({ length: 21 }, (_, i) => `card${i}`) }))).status, 400);
  f.db.prepare("DELETE FROM conversations WHERE id=?").run(b.conversation_id);
  assert.equal((await f.build(compose(a, [], { card_ids: [a.id, b.id], fill_gaps: true }))).status, 404);
  assert.equal(f.db.prepare("SELECT count(*) n FROM question_banks").get().n, count);
});
