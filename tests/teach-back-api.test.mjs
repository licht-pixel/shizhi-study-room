import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.mjs";
import { hash, HttpError } from "../server/security.mjs";
import { TEACH_BACK_RUBRIC } from "../server/teach-back.mjs";
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "teach-back-")), state = { calls: 0, hook: null };
  const sys = createApp({ dbPath: join(dir, "test.db"), documentsDir: join(dir, "docs"), masterKey: randomBytes(32), origins: [], relayRequest: async (_settings, _path, body) => {
    state.calls++; const input = JSON.parse(body.messages.at(-1).content);
    const quote = input.student_turns.find(t => t.text)?.text || "";
    const common = { quotes: [{ turn: 1, quote }], origin: "model", reference_indices: [] };
    const output = await state.hook?.(input) ?? (input.task === "teach-back-summary" ? { recap: "本次讲解有条件描述。", next_step: "补充一个例子。", rubric: Object.fromEntries(Object.keys(TEACH_BACK_RUBRIC).map(k => [k, { status: "observed", note: "仅本次表达。", ...common }])) } : { focus: "condition", observation: "提到了一个条件。", question: input.next_round >= 6 ? "" : "断电后内容如何变化？", explanation: input.action === "explain" ? "这是合成的针对性讲解。" : "", ...common });
    return { choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 50 } };
  } });
  for (const uid of ["alice", "bob"]) {
    sys.db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(uid, `${uid}@test.invalid`, uid, "not-login", "user", "test");
    sys.db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(hash(uid), uid, Date.now() + 60000);
  }
  const server = sys.app.listen(0, "127.0.0.1"); await new Promise(r => server.once("listening", r));
  t.after(async () => { await sys.documents.stop(); await sys.vectors.stop(); server.closeAllConnections(); await new Promise(r => server.close(r)); sys.db.close(); rmSync(dir, { recursive: true, force: true }); });
  const request = async (path, method = "GET", body, uid = "alice", headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { Cookie: `study_session=${uid}`, "Content-Type": "application/json", "X-Study-CSRF": "1", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, data: res.headers.get("content-type")?.includes("application/json") ? await res.json() : await res.text() };
  };
  assert.equal((await request("/ai/settings", "PUT", { base_url: "https://example.com/v1", protocol: "chat", model: "mock", api_key: "synthetic-test-key" })).status, 200);
  function book(uid = "alice") {
    const id = randomUUID(), chunk = randomUUID(), text = "RAM断电后丢失数据，ROM通常保留数据。";
    sys.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(id, uid, "合成教材", text, new Date().toISOString());
    sys.db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)").run(chunk, id, uid, 0, text);
    return { id, chunk, text };
  }
  async function card(book, uid = "alice") {
    const cid = randomUUID(), mid = randomUUID(), stamp = new Date().toISOString();
    sys.db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(cid, uid, "合成卡片", stamp);
    sys.db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)").run(mid, cid, "assistant", "卡片", "[]", stamp);
    sys.db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(mid, JSON.stringify({ cards: [{ title: "RAM", definition: "RAM断电丢失数据", sources: book ? [{ doc_id: book.id, chunk_id: book.chunk, content: book.text, index: 1 }] : [] }] }));
    const result = ok(await request("/knowledge-cards", "GET", undefined, uid));
    return { ...result.cards.find(c => c.conversation_id === cid), conversation: cid };
  }
  return { ...sys, request, state, book, card };
}
const start = () => ({ request_id: randomUUID(), topic: "RAM", unguided: true, explanation: "RAM断电后数据丢失。" });
const ok = r => { assert.ok([200, 201].includes(r.status), JSON.stringify(r)); return r.data; };
test("反向讲解路由保存初讲/补充/修订/讲解/复盘，重放、恢复、所有权及证据", async t => {
  const f = await fixture(t), input = start();
  let s = ok(await f.request("/teach-back", "POST", input));
  assert.equal(s.version, 1); assert.equal(s.turns[0].student_text, input.explanation);
  assert.equal(ok(await f.request("/teach-back", "POST", input)).id, s.id); assert.equal(f.state.calls, 1);
  assert.equal((await f.request("/teach-back", "POST", { ...input, topic: "ROM" })).status, 409);
  assert.equal((await f.request(`/teach-back/${s.id}`, "GET", undefined, "bob")).status, 404);
  assert.equal((await f.request(`/teach-back/${s.id}/export`, "GET", undefined, "bob")).status, 404);
  assert.equal((await f.request("/teach-back", "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request("/teach-back", "POST", start(), "alice", { "X-Study-CSRF": "" })).status, 403);
  for (const action of ["answer", "revise", "explain"]) {
    const body = { request_id: randomUUID(), version: s.version, action, text: action === "explain" ? "" : "保留关于断电的补充。" };
    s = ok(await f.request(`/teach-back/${s.id}/turns`, "POST", body));
    assert.equal(ok(await f.request(`/teach-back/${s.id}/turns`, "POST", body)).version, s.version);
  }
  assert.equal(s.help_used, true);
  const url = `/teach-back/${s.id}/turns`;
  assert.equal((await f.request(url, "POST", { request_id: randomUUID(), version: 1, action: "answer", text: "过期" })).status, 409);
  s = ok(await f.request(url, "POST", { request_id: randomUUID(), version: s.version, action: "finish" }));
  assert.equal(s.status, "finished"); assert.equal(s.summary.assessment_origin, "model"); assert.equal(s.turns.length, 4);
  assert.deepEqual(ok(await f.request(`/teach-back/${s.id}`)), s);
  const rows = f.db.prepare("SELECT * FROM student_evidence_events WHERE kind='teach_back'").all();
  assert.equal(rows.length, 5); assert.ok(rows.every(r => r.source_id === s.id && r.concept_key === "tag:ram"));
  const last = JSON.parse(rows.at(-1).data); assert.equal(last.observed_assistance, "explanation"); assert.equal(last.effective_assistance, "explanation"); assert.equal(last.outcome, "self_review");
  assert.equal(last.details.reopen_url, `/teach-back?session=${s.id}`); assert.equal(ok(await f.request("/teach-back")).items.length, 1);
  assert.match((await f.request(`/teach-back/${s.id}/export`)).data, /反向讲解记录/);
});
test("模型/格式故障不改当前轮，同请求修复可重试；来源变化保留只读快照", async t => {
  const f = await fixture(t), input = start(); f.state.hook = () => { throw new HttpError(503, "mock unavailable"); };
  assert.equal((await f.request("/teach-back", "POST", input)).status, 503);
  assert.equal(f.db.prepare("SELECT count(*) n FROM teach_back_sessions").get().n, 0);
  f.state.hook = null; const s = ok(await f.request("/teach-back", "POST", input));
  const turn = { request_id: randomUUID(), version: 1, action: "answer", text: "我的可恢复原话" };
  f.state.hook = () => "not-json";
  assert.equal((await f.request(`/teach-back/${s.id}/turns`, "POST", turn)).status, 502);
  assert.equal(ok(await f.request(`/teach-back/${s.id}`)).version, 1);
  f.state.hook = null; assert.equal(ok(await f.request(`/teach-back/${s.id}/turns`, "POST", turn)).version, 2);
  const source = JSON.parse(f.db.prepare("SELECT source FROM teach_back_sessions WHERE id=?").get(s.id).source);
  source.pins = [{ id: "deleted-book", hash: "old", edition_id: null }];
  f.db.prepare("UPDATE teach_back_sessions SET source=? WHERE id=?").run(JSON.stringify(source), s.id);
  assert.equal(ok(await f.request(`/teach-back/${s.id}`)).source_status, "unavailable");
  assert.equal((await f.request(`/teach-back/${s.id}/turns`, "POST", { ...turn, request_id: randomUUID(), version: 2 })).status, 409);
  assert.equal(ok(await f.request(`/teach-back/${s.id}/turns`, "POST", turn)).version, 2);
});
test("卡片和教材由服务器核验所有权与版本，生成中删除拒绝提交，历史仍可读", async t => {
  const f = await fixture(t), book = f.book(), card = await f.card(book);
  const cardInput = { request_id: randomUUID(), card_id: card.id, explanation: "RAM断电后丢失内容。" };
  const session = ok(await f.request("/teach-back", "POST", cardInput));
  assert.equal(session.source.basis, "card_references"); assert.equal(session.source.references[0].content, book.text);
  assert.equal(f.db.prepare("SELECT concept_key FROM student_evidence_events WHERE source_id=?").get(session.id).concept_key, `card:${card.id}`);
  const other = await f.card(null, "bob"); assert.equal((await f.request("/teach-back", "POST", { ...cardInput, request_id: randomUUID(), card_id: other.id })).status, 404);
  const foreignBook = f.book("bob"); assert.equal((await f.request("/teach-back", "POST", { request_id: randomUUID(), document_id: foreignBook.id, topic: "RAM", explanation: "RAM断电丢失" })).status, 409);
  f.vectors.search = async () => ({ sources: [{ doc_id: book.id, chunk_id: book.chunk, content: book.text }] });
  f.documents.editions.related = (_uid, rows) => rows;
  const textbook = ok(await f.request("/teach-back", "POST", { request_id: randomUUID(), document_id: book.id, topic: "RAM", explanation: "RAM断电丢失" }));
  assert.equal(textbook.source.basis, "retrieved_references");
  f.db.prepare("UPDATE chunks SET content=? WHERE id=?").run("新版内容", book.chunk);
  assert.equal(ok(await f.request(`/teach-back/${textbook.id}`)).source_status, "unavailable");
  assert.equal((await f.request(`/teach-back/${session.id}/turns`, "POST", { request_id: randomUUID(), version: 1, action: "answer", text: "进一步补充" })).status, 409);
  f.db.prepare("UPDATE chunks SET content=? WHERE id=?").run(book.text, book.chunk);
  f.state.hook = () => { f.db.prepare("DELETE FROM conversations WHERE id=?").run(card.conversation); };
  assert.equal((await f.request(`/teach-back/${session.id}/turns`, "POST", { request_id: randomUUID(), version: 1, action: "answer", text: "并发期间删除" })).status, 409);
  assert.equal(ok(await f.request(`/teach-back/${session.id}`)).turns.length, 1);
  assert.equal(ok(await f.request(`/teach-back/${session.id}`)).source_status, "unavailable");
});
test("同会话并发仅提交一轮，锁释放后失败请求可恢复", async t => {
  const f = await fixture(t), session = ok(await f.request("/teach-back", "POST", start()));
  let entered, release; const ready = new Promise(r => { entered = r; }), gate = new Promise(r => { release = r; });
  f.state.hook = async () => { entered(); await gate; };
  const body = { request_id: randomUUID(), version: 1, action: "answer", text: "并发补充" }, url = `/teach-back/${session.id}/turns`;
  const first = f.request(url, "POST", body); await ready;
  try { assert.equal((await f.request(url, "POST", body)).status, 409); } finally { release(); }
  assert.equal(ok(await first).version, 2); const calls = f.state.calls;
  assert.equal(ok(await f.request(url, "POST", body)).version, 2); assert.equal(f.state.calls, calls);
  assert.equal(f.db.prepare("SELECT count(*) n FROM teach_back_turns WHERE session_id=?").get(session.id).n, 2);
});
test("六轮上限和事务回滚，不重复会话或证据", async t => {
  const f = await fixture(t), input = start();
  f.db.exec("CREATE TEMP TRIGGER reject_evidence BEFORE INSERT ON student_evidence_events BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await f.request("/teach-back", "POST", input)).status, 500);
  assert.equal(f.db.prepare("SELECT count(*) n FROM teach_back_sessions").get().n, 0);
  f.db.exec("DROP TRIGGER reject_evidence"); let s = ok(await f.request("/teach-back", "POST", input));
  for (let i = 1; i < 6; i++) s = ok(await f.request(`/teach-back/${s.id}/turns`, "POST", { request_id: randomUUID(), version: s.version, action: "answer", text: "补充条件与例子" }));
  assert.equal(s.turns.length, 6); assert.equal(s.turns.at(-1).peer.question, "");
  assert.equal((await f.request(`/teach-back/${s.id}/turns`, "POST", { request_id: randomUUID(), version: s.version, action: "answer", text: "第七轮" })).status, 409);
  assert.equal(ok(await f.request(`/teach-back/${s.id}/turns`, "POST", { request_id: randomUUID(), version: s.version, action: "finish" })).status, "finished");
});
