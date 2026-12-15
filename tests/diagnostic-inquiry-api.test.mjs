import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { HttpError } from "../server/security.mjs";
import { diagnosticService, diagnosticInput, inquiryTurnFixture, inquiryInitialFixture, gate, until } from "./helpers/diagnostics-fixture.mjs";

const start = (s, fields = {}) => s.req("/diagnostic-inquiries", "POST", { ...diagnosticInput, request_id: randomUUID(), ...fields });
const answer = (s, row, fields = {}) => s.req(`/diagnostic-inquiries/${row.id}/turns`, "POST", { version: row.version, reply: "我把第二个字安排在200ns启动", request_id: randomUUID(), ...fields });
const events = s => s.db.prepare("SELECT * FROM student_evidence_events WHERE kind='diagnostic'").all();

test("HTTP建立、逐轮支持/撤回、提前结束、回执幂等及真实谨慎证据", async t => {
  const s = await diagnosticService(t), request_id = randomUUID();
  assert.equal((await s.req("/diagnostic-inquiries", "GET", undefined, "")).status, 401);
  const created = await start(s, { request_id }); assert.equal(created.status, 201, JSON.stringify(created.data));
  let row = created.data; assert.equal(row.version, 1); assert.equal(row.state.hypotheses.length, 2); assert.equal(events(s).length, 0);
  assert.deepEqual((await start(s, { request_id })).data, row); assert.equal(s.state.calls.length, 1);
  assert.equal((await start(s, { request_id, work: "不同原作答" })).status, 409);
  const id = randomUUID(), updated = await answer(s, row, { request_id: id }); assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.deepEqual((await answer(s, row, { request_id: id })).data, updated.data); assert.equal(s.state.calls.length, 2);
  assert.equal(events(s).length, 1); const event = events(s)[0], evidence = JSON.parse(event.data);
  assert.equal(event.source_id, row.id); assert.equal(event.question_id, null); assert.equal(event.revision, null);
  assert.equal(event.concept_key, "tag:低位交叉存储"); assert.equal(evidence.assessment_origin, "model");
  assert.equal(evidence.observed_assistance, "explanation"); assert.equal(evidence.phase, "reflection"); assert.equal(evidence.outcome, "uncertain");
  assert.equal(evidence.details.information, "sufficient"); assert.ok(evidence.details.uncertainty); assert.ok(evidence.details.next_step);
  row = updated.data;
  s.state.hook = ({ stage, input }) => {
    if (stage !== "inquiry-turn") return;
    const value = inquiryTurnFixture(input, { information: "contradictory" });
    value.updates.forEach((h, i) => { h.status = "uncertain"; h.evidence[0].effect = i ? "supports" : "refutes"; }); return value;
  };
  const revised = await answer(s, row, { reply: "我修正前面的说法，其实应在50ns启动" });
  assert.equal(revised.status, 200); assert.deepEqual(revised.data.state.hypotheses.map(h => h.status), ["uncertain", "uncertain"]);
  assert.equal(revised.data.state.question.kind, "clarify"); row = revised.data;
  s.state.hook = ({ input }) => inquiryTurnFixture(input, { information: "insufficient", finish: true });
  const finished = await answer(s, row, { reply: "仍不知道如何区分" }); assert.equal(finished.status, 200);
  assert.equal(finished.data.state.status, "completed"); assert.equal(finished.data.state.question, null); assert.ok(finished.data.state.summary.next_step);
  assert.equal(events(s).length, 3); assert.equal((await answer(s, finished.data)).status, 409);
});

test("403、超时与畸形模型保留创建/回答草稿，原请求可安全重试", async t => {
  const s = await diagnosticService(t), request_id = randomUUID();
  s.state.hook = () => { throw new HttpError(403, "模拟上游拒绝"); };
  assert.equal((await start(s, { request_id })).status, 403);
  const history = await s.req("/diagnostic-inquiries"); assert.equal(history.data.items.length, 1);
  let row = (await s.req(`/diagnostic-inquiries/${history.data.items[0].id}`)).data;
  assert.equal(row.state.status, "draft"); assert.equal(row.work, diagnosticInput.work); assert.equal(row.draft.request_id, request_id);
  s.state.hook = null; const recovered = await start(s, { request_id }); assert.equal(recovered.status, 201); assert.equal(recovered.data.id, row.id); row = recovered.data;
  for (const [hook, status] of [[() => "not json", 502], [() => { throw new DOMException("模拟超时", "TimeoutError"); }, 504], [() => { throw new HttpError(403, "模拟拒绝"); }, 403]]) {
    const turnId = randomUUID(); s.state.hook = hook;
    assert.equal((await answer(s, row, { request_id: turnId })).status, status);
    const kept = (await s.req(`/diagnostic-inquiries/${row.id}`)).data;
    assert.equal(kept.version, row.version); assert.equal(kept.state.trail.length, row.state.trail.length);
    assert.equal(kept.draft.request_id, turnId); assert.equal(kept.draft.reply, "我把第二个字安排在200ns启动");
    assert.equal(kept.busy, false); s.state.hook = null;
    const retry = await answer(s, row, { request_id: turnId }); assert.equal(retry.status, 200, JSON.stringify(retry.data)); row = retry.data;
  }
  assert.equal(row.state.round, 3); assert.equal(events(s).length, 3);
});

test("草稿乐观版本、失联提交回放、跨账号隔离与物理数据库重开恢复", async t => {
  const s = await diagnosticService(t); let row = (await start(s)).data;
  const draft = { version: row.version, draft_version: row.draft_version, reply: "尚未写完的推理" };
  const saved = await s.req(`/diagnostic-inquiries/${row.id}/draft`, "PUT", draft); assert.equal(saved.status, 200);
  assert.equal((await s.req(`/diagnostic-inquiries/${row.id}/draft`, "PUT", draft)).status, 409);
  assert.equal((await answer(s, row, { version: 0 })).status, 409);
  const reopened = new DatabaseSync(s.options.dbPath);
  try { const persisted = reopened.prepare("SELECT * FROM diagnostic_inquiries WHERE id=?").get(row.id); assert.equal(JSON.parse(persisted.draft).reply, draft.reply); assert.equal(persisted.version, row.version); }
  finally { reopened.close(); }
  const fresh = (await s.req(`/diagnostic-inquiries/${row.id}`)).data; assert.equal(fresh.draft.reply, draft.reply);
  const other = await s.req("/register", "POST", { name: "隔离账号", email: "inquiry-other@example.invalid", password: "test-password-only-123", consent: true });
  assert.equal((await s.req("/diagnostic-inquiries", "GET", undefined, other.cookie)).data.items.length, 0);
  for (const [path, method, body] of [[`/${row.id}`, "GET"], [`/${row.id}/draft`, "PUT", draft], [`/${row.id}/turns`, "POST", { version: 1, request_id: randomUUID(), reply: "200ns" }], [`/${row.id}`, "DELETE", {}]])
    assert.equal((await s.req(`/diagnostic-inquiries${path}`, method, body, other.cookie)).status, 404);
  const id = randomUUID(); row = (await answer(s, fresh, { request_id: id })).data;
  const receipt = await answer(s, fresh, { request_id: id }); assert.equal(receipt.data.version, row.version); assert.equal(events(s).length, 1);
  assert.equal((await s.req(`/diagnostic-inquiries/${row.id}`, "DELETE", {})).status, 200);
  assert.equal(events(s).length, 0); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM diagnostic_inquiry_requests").get().n, 0);
  assert.equal((await s.req(`/diagnostic-inquiries/${row.id}`)).status, 404);
});

test("真实HTTP并发同请求仅推进一次，处理中不能改草稿或删除", async t => {
  const s = await diagnosticService(t), wait = gate(); t.after(() => wait.release());
  s.state.hook = async () => { await wait.wait; };
  const request_id = randomUUID(), pending = start(s, { request_id }); await until(() => s.state.calls.length === 1);
  const row = (await s.req("/diagnostic-inquiries")).data.items[0];
  assert.equal((await start(s, { request_id })).status, 409);
  assert.equal((await s.req(`/diagnostic-inquiries/${row.id}`, "DELETE", {})).status, 409);
  wait.release(); const created = await pending; assert.equal(created.status, 201); assert.equal(s.state.calls.length, 1);
  const wait2 = gate(); t.after(() => wait2.release()); s.state.hook = async () => { await wait2.wait; };
  const id = randomUUID(), turn = answer(s, created.data, { request_id: id }); await until(() => s.state.calls.length === 2);
  assert.equal((await answer(s, created.data, { request_id: id })).status, 409);
  assert.equal((await s.req(`/diagnostic-inquiries/${row.id}/draft`, "PUT", { version: 1, draft_version: created.data.draft_version, reply: "覆盖" })).status, 409);
  wait2.release(); assert.equal((await turn).status, 200); assert.equal(events(s).length, 1);
});

test("教材归属、正文/片段/发布版本变化和生成期间来源竞态拒绝保存", async t => {
  const s = await diagnosticService(t);
  assert.equal((await start(s, { document_id: "not-owned" })).status, 404); assert.equal(s.state.calls.length, 0);
  for (const mutate of [s => s.db.prepare("UPDATE knowledge SET body=body||' changed'").run(),
    s => s.db.prepare("UPDATE chunks SET content=content||' changed'").run()]) {
    const book = await s.req("/knowledge", "POST", { title: "低位交叉存储", body: "低位交叉存储：4体交错读取4字，存取周期200ns，启动间隔50ns。需要核对末次传送与同体复用。" });
    s.state.hook = () => { mutate(s); return inquiryInitialFixture(); };
    const result = await start(s, { document_id: book.data.id }); assert.equal(result.status, 409, JSON.stringify(result.data));
  }
  s.state.hook = null;
  const book = await s.req("/knowledge", "POST", { title: "低位交叉存储时序", body: "低位交叉存储：4体读4字，存取周期200ns，启动间隔50ns，含末次传送共400ns。" });
  const row = (await start(s, { document_id: book.data.id })).data; assert.ok(row.sources.length);
  const publication = s.documents.editions.publication;
  s.documents.editions.publication = () => ({ id: "changed-publication" });
  t.after(() => { s.documents.editions.publication = publication; });
  const count = s.state.calls.length; assert.equal((await answer(s, row)).status, 409); assert.equal(s.state.calls.length, count);
});

test("空泛回答不误确诊，六轮保留未决，畸形请求/模型不推进", async t => {
  const s = await diagnosticService(t); let row = (await start(s)).data;
  assert.equal((await answer(s, row, { reply: "我懂了" })).status, 502); assert.equal(events(s).length, 0);
  s.state.hook = ({ input }) => inquiryTurnFixture(input, { information: "insufficient" });
  for (let i = 0; i < 6; i++) { const result = await answer(s, row, { reply: "不知道" }); assert.equal(result.status, 200); row = result.data; }
  assert.equal(row.state.round, 6); assert.equal(row.state.status, "completed"); assert.equal(row.state.stop_reason, "round_limit");
  assert.equal(row.state.hypotheses[0].status, "candidate"); assert.equal(events(s).length, 1); assert.equal(JSON.parse(events(s)[0].data).outcome, "uncertain");
  for (const body of [[], { ...diagnosticInput, request_id: "bad" }, { ...diagnosticInput, request_id: randomUUID(), question_id: "forged" }])
    assert.equal((await s.req("/diagnostic-inquiries", "POST", body)).status, 400);
  for (const query of ["limit=0", "limit=51", "before=-1", "limit=1&limit=2"]) assert.equal((await s.req(`/diagnostic-inquiries?${query}`)).status, 400);
});

test("鉴别历史分页无重复，生成期间版本冲突及证据失败整轮回滚", async t => {
  const s = await diagnosticService(t), row = (await start(s)).data;
  for (let i = 0; i < 24; i++) s.db.prepare(`INSERT INTO diagnostic_inquiries(id,user_id,question,work,document_id,input_hash,version,state,sources,pins,draft,draft_version,created_at,updated_at)
    SELECT ?,user_id,question,work,document_id,input_hash,version,state,sources,pins,draft,draft_version,created_at,updated_at FROM diagnostic_inquiries WHERE id=?`).run(randomUUID(), row.id);
  let cursor, items = [];
  do {
    const page = await s.req(`/diagnostic-inquiries?limit=7${cursor ? `&before=${cursor}` : ""}`);
    assert.equal(page.status, 200); items.push(...page.data.items); cursor = page.data.next_cursor;
  } while (cursor);
  assert.equal(items.length, 25); assert.equal(new Set(items.map(x => x.id)).size, 25);
  assert.ok(items.every(x => !Object.hasOwn(x, "work") && !Object.hasOwn(x, "sources") && !Object.hasOwn(x, "user_id")));
  s.state.hook = () => { s.db.prepare("UPDATE diagnostic_inquiries SET version=version+1 WHERE id=?").run(row.id); };
  assert.equal((await answer(s, row)).status, 409); assert.equal(events(s).length, 0);
  const latest = (await s.req(`/diagnostic-inquiries/${row.id}`)).data; assert.equal(latest.state.round, 0); s.state.hook = null;
  s.db.exec("CREATE TEMP TRIGGER reject_diagnostic_evidence BEFORE INSERT ON student_evidence_events BEGIN SELECT RAISE(ABORT, 'synthetic evidence failure'); END");
  const request_id = randomUUID(); assert.equal((await answer(s, latest, { request_id })).status, 500);
  const kept = (await s.req(`/diagnostic-inquiries/${row.id}`)).data;
  assert.equal(kept.version, latest.version); assert.equal(kept.state.round, 0); assert.equal(kept.draft.request_id, request_id);
  assert.equal(s.db.prepare("SELECT response FROM diagnostic_inquiry_requests WHERE request_id=?").get(request_id).response, null);
  s.db.exec("DROP TRIGGER reject_diagnostic_evidence");
  assert.equal((await answer(s, latest, { request_id })).status, 200); assert.equal(events(s).length, 1);
});

test("NDJSON成功与取消保留原状态，释放锁后同一请求可重试", async t => {
  const s = await diagnosticService(t), row = (await start(s)).data, c = new AbortController();
  s.state.hook = async ({ signal }) => { await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); };
  const body = { request_id: randomUUID(), version: row.version, reply: "我把第二个字安排在200ns启动" };
  const headers = { "Content-Type": "application/json", "X-Study-CSRF": "1", Accept: "application/x-ndjson", Cookie: s.state.cookie };
  const response = await fetch(`${s.url}/api/diagnostic-inquiries/${row.id}/turns`, { method: "POST", headers, signal: c.signal, body: JSON.stringify(body) });
  const reader = response.body.getReader(); assert.match(new TextDecoder().decode((await reader.read()).value), /progress/);
  await until(() => s.state.calls.length === 2); c.abort(); await reader.cancel().catch(() => {});
  await until(() => s.state.calls.at(-1).signal.aborted);
  await until(() => s.db.prepare("SELECT outcome FROM ai_call_details ORDER BY rowid DESC LIMIT 1").get()?.outcome !== "running");
  const kept = (await s.req(`/diagnostic-inquiries/${row.id}`)).data; assert.equal(kept.version, 1); assert.equal(kept.draft.request_id, body.request_id);
  s.state.hook = null;
  const retry = await fetch(`${s.url}/api/diagnostic-inquiries/${row.id}/turns`, { method: "POST", headers, body: JSON.stringify(body) });
  const stream = (await retry.text()).trim().split("\n").map(JSON.parse); assert.equal(stream.at(-1).type, "result");
  assert.equal(stream.at(-1).data.state.round, 1); assert.equal(events(s).length, 1);
});
