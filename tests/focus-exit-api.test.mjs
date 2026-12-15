import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server/app.mjs";
import { hash, HttpError } from "../server/security.mjs";
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "focus-exit-")), state = { calls: 0, hook: null };
  const sys = createApp({ dbPath: join(dir, "test.db"), documentsDir: join(dir, "docs"), masterKey: randomBytes(32), origins: [], relayRequest: async (_settings, _path, body) => {
    state.calls++; const input = JSON.parse(body.messages.at(-1).content);
    const output = await state.hook?.(input) ?? { items: [{ question: "RAM断电后有什么变化？", origin: "model", reference_indices: [] }] };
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
    return { status: res.status, data: await res.json() };
  };
  const enable = () => request("/ai/settings", "PUT", { base_url: "https://example.com/v1", protocol: "chat", model: "mock", api_key: "synthetic-test-key" });
  return { ...sys, request, state, enable };
}
const ok = r => { assert.ok([200, 201].includes(r.status), JSON.stringify(r)); return r.data; };
const action = (ticket, extra = {}) => ({ request_id: randomUUID(), version: ticket.version, action: "answer", answer: "我能回忆断电条件", confidence: "unsure", assistance: "unknown", reflection: "明天用例子核对", ...extra });
async function ended(f) { const active = ok(await f.request("/focus/start", "POST", { label: "RAM 条件" })); return ok(await f.request("/focus/stop", "POST", { focus_id: active.id })); }
test("无模型设置可启停并创建唯一票据；重放旧停止不影响新计时且时长不变", async t => {
  const f = await fixture(t), active = ok(await f.request("/focus/start", "POST", { label: "专注主题" }));
  f.db.prepare("UPDATE focus SET started_at=? WHERE id=?").run(Date.now() - 72000000, active.id);
  const stopped = ok(await f.request("/focus/stop", "POST", { focus_id: active.id }));
  assert.equal(stopped.seconds, 14400); assert.ok(stopped.ticket_id); assert.equal(f.state.calls, 0);
  const before = f.db.prepare("SELECT * FROM focus WHERE id=?").get(active.id);
  const next = ok(await f.request("/focus/start", "POST", {}));
  assert.deepEqual(ok(await f.request("/focus/stop", "POST", { focus_id: active.id })), stopped);
  assert.equal(f.db.prepare("SELECT ended_at FROM focus WHERE id=?").get(next.id).ended_at, null);
  assert.deepEqual(f.db.prepare("SELECT * FROM focus WHERE id=?").get(active.id), before);
  assert.equal(ok(await f.request("/focus-exit", "POST", { focus_id: active.id })).id, stopped.ticket_id);
  assert.equal(f.db.prepare("SELECT count(*) n FROM focus_exit_tickets").get().n, 1);
  assert.equal((await f.request("/focus-exit", "POST", { focus_id: next.id })).status, 409);
  assert.equal(ok(await f.request(`/focus-exit/${stopped.ticket_id}`)).prompts.origin, "template");
});
test("草稿稍后/恢复/回答自报协助原子保存，重复请求不重复证据，越权与CSRF拒绝", async t => {
  const f = await fixture(t), stop = await ended(f); let ticket = ok(await f.request(`/focus-exit/${stop.ticket_id}`));
  const defer = action(ticket, { action: "defer", answer: "服务端可恢复草稿" });
  ticket = ok(await f.request(`/focus-exit/${ticket.id}/actions`, "POST", defer));
  assert.equal(ticket.status, "deferred"); assert.equal(ticket.answer, defer.answer);
  assert.equal(ok(await f.request(`/focus-exit/${ticket.id}/actions`, "POST", defer)).version, 2);
  const answer = action(ticket, { assistance: "explanation" });
  ticket = ok(await f.request(`/focus-exit/${ticket.id}/actions`, "POST", answer));
  assert.equal(ticket.status, "answered"); assert.equal(ticket.assistance, "explanation");
  assert.deepEqual(ok(await f.request(`/focus-exit/${ticket.id}`)), ticket);
  assert.equal((await f.request(`/focus-exit/${ticket.id}/actions`, "POST", { ...answer, answer: "改内容" })).status, 409);
  assert.equal((await f.request(`/focus-exit/${ticket.id}/actions`, "POST", action(ticket))).status, 409);
  for (const path of [`/focus-exit/${ticket.id}`, `/focus-exit/${ticket.id}/actions`, `/focus-exit/${ticket.id}/prompts`]) assert.equal((await f.request(path, path.endsWith(ticket.id) ? "GET" : "POST", path.endsWith(ticket.id) ? undefined : answer, "bob")).status, 404);
  assert.equal((await f.request("/focus-exit", "POST", { focus_id: stop.id }, "bob")).status, 404);
  assert.equal((await f.request("/focus/stop", "POST", { focus_id: stop.id }, "bob")).status, 404);
  assert.equal((await f.request("/focus-exit", "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request(`/focus-exit/${ticket.id}/actions`, "POST", answer, "alice", { "X-Study-CSRF": "" })).status, 403);
  const events = f.db.prepare("SELECT * FROM student_evidence_events WHERE kind='focus_exit'").all();
  assert.equal(events.length, 2); assert.ok(events.every(e => e.source_id === ticket.id && e.concept_key === "tag:ram 条件"));
  const evidence = JSON.parse(events.at(-1).data); assert.equal(evidence.outcome, "self_review"); assert.equal(evidence.assessment_origin, "self_report"); assert.equal(evidence.effective_assistance, "explanation"); assert.equal(evidence.details.focus_session_id, stop.id);
  assert.equal(evidence.details.reopen_url, `/focus?ticket=${ticket.id}`); assert.equal(f.state.calls, 0);
});
test("生成故障不改票据或计时，原请求恢复、最多生成一次、跳过不是错误判分", async t => {
  const f = await fixture(t), stop = await ended(f), url = `/focus-exit/${stop.ticket_id}`; await f.enable();
  const before = ok(await f.request(url)), input = { request_id: randomUUID(), version: 1, topic: "RAM", unguided: true };
  f.state.hook = () => { throw new HttpError(503, "mock unavailable"); };
  assert.equal((await f.request(`${url}/prompts`, "POST", input)).status, 503); assert.deepEqual(ok(await f.request(url)), before);
  f.state.hook = () => "not-json"; assert.equal((await f.request(`${url}/prompts`, "POST", input)).status, 502);
  f.state.hook = null; let ticket = ok(await f.request(`${url}/prompts`, "POST", input));
  assert.equal(ticket.prompts.origin, "model_generated"); assert.equal(ticket.source.basis, "model_supplement");
  const calls = f.state.calls; assert.equal(ok(await f.request(`${url}/prompts`, "POST", input)).id, ticket.id); assert.equal(f.state.calls, calls);
  assert.equal((await f.request(`${url}/prompts`, "POST", { ...input, version: ticket.version, request_id: randomUUID() })).status, 409);
  const skip = action(ticket, { action: "skip", answer: "", reflection: "" });
  ticket = ok(await f.request(`${url}/actions`, "POST", skip)); assert.equal(ticket.status, "skipped");
  const e = JSON.parse(f.db.prepare("SELECT data FROM student_evidence_events WHERE source_id=?").get(ticket.id).data);
  assert.equal(e.outcome, "skipped"); assert.equal(e.assessment_origin, "none");
  assert.equal(ticket.focus.ended_at, stop.ended_at); assert.equal(ticket.focus.seconds, stop.seconds);
});
test("教材回忆核验来源与所有权，版本变化后只以历史快照保存自报回忆", async t => {
  const f = await fixture(t), stop = await ended(f), url = `/focus-exit/${stop.ticket_id}`; await f.enable();
  const book = randomUUID(), chunk = randomUUID(), text = "RAM断电丢失数据。";
  f.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(book, "alice", "合成教材", text, "test");
  f.db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)").run(chunk, book, "alice", 0, text);
  f.vectors.search = async () => ({ sources: [{ doc_id: book, chunk_id: chunk, content: text }] });
  f.documents.editions.related = (_uid, rows) => rows;
  f.state.hook = () => ({ items: [{ question: "断电后会发生什么？", origin: "reference", reference_indices: [1] }] });
  const input = { request_id: randomUUID(), version: 1, document_id: book, topic: "RAM" };
  let ticket = ok(await f.request(`${url}/prompts`, "POST", input));
  assert.equal(ticket.source.basis, "retrieved_references"); assert.equal(ticket.prompts.items[0].origin, "reference");
  f.db.prepare("UPDATE knowledge SET body=? WHERE id=?").run("新版本", book);
  ticket = ok(await f.request(url)); assert.equal(ticket.source_status, "unavailable");
  ticket = ok(await f.request(`${url}/actions`, "POST", action(ticket)));
  assert.equal(ticket.status, "answered"); const evidence = JSON.parse(f.db.prepare("SELECT data FROM student_evidence_events WHERE source_id=?").get(ticket.id).data);
  assert.equal(evidence.details.source_status, "unavailable"); assert.equal(evidence.assessment_origin, "self_report");
  const next = await ended(f), foreign = randomUUID();
  f.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(foreign, "bob", "别人的教材", text, "test");
  assert.equal((await f.request(`/focus-exit/${next.ticket_id}/prompts`, "POST", { ...input, request_id: randomUUID(), document_id: foreign })).status, 409);
  assert.equal((await f.request("/focus-exit/not-an-id")).status, 404);
});
test("票据事务失败回滚、历史专注不被修改、已存草稿不允许替换问题", async t => {
  const f = await fixture(t), stop = await ended(f), url = `/focus-exit/${stop.ticket_id}`, ticket = ok(await f.request(url)), input = action(ticket);
  f.db.exec("CREATE TEMP TRIGGER reject_focus_evidence BEFORE INSERT ON student_evidence_events BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await f.request(`${url}/actions`, "POST", input)).status, 500); assert.deepEqual(ok(await f.request(url)), ticket);
  f.db.exec("DROP TRIGGER reject_focus_evidence"); assert.equal(ok(await f.request(`${url}/actions`, "POST", input)).status, "answered");
  const next = await ended(f), deferred = ok(await f.request(`/focus-exit/${next.ticket_id}/actions`, "POST", action({ version: 1 }, { action: "defer" })));
  await f.enable(); assert.equal((await f.request(`/focus-exit/${next.ticket_id}/prompts`, "POST", { request_id: randomUUID(), version: deferred.version, topic: "RAM", unguided: true })).status, 409);
  const legacy = randomUUID(); f.db.prepare("INSERT INTO focus VALUES(?,?,?,?,?,?,?)").run(legacy, "alice", "历史专注", 10, 20, 7, "2026-01-01");
  const before = f.db.prepare("SELECT * FROM focus WHERE id=?").get(legacy); const row = ok(await f.request("/focus-exit", "POST", { focus_id: legacy }));
  assert.equal(row.focus.seconds, 7); assert.deepEqual(f.db.prepare("SELECT * FROM focus WHERE id=?").get(legacy), before);
});
