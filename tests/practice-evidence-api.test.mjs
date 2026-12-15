import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { bankFixture, jsonInput, until } from "./helpers/question-bank.mjs";
const ok = r => { assert.ok(r.status >= 200 && r.status < 300, JSON.stringify(r.data)); return r.data; };
async function setup(t) {
  const f = await bankFixture(t), bank = ok(await f.build(jsonInput())), q = ok(await f.approve(bank.questions[0]));
  const collection = `/question-banks/${bank.id}/questions/${q.id}/practice-sessions`;
  const begin = () => f.request(collection, "POST", { request_id: randomUUID(), revision: q.revision });
  const write = (s, action, body = {}, uid = "alice") => f.request(`/practice-sessions/${s.id}/${action}`, "POST", { request_id: randomUUID(), session_revision: s.session_revision, ...body }, uid);
  return { ...f, bank, q, collection, begin, write };
}
const answer = { answer: "A", confidence: "confident", assistance: "independent" };

test("安全入口、草稿暂停恢复、强制自报、幂等提交和同题再测", async t => {
  const f = await setup(t);
  const before = ok(await f.request(f.collection));
  assert.equal(before.session, null);
  for (const key of ["answer", "explanation", "sources", "conflicts"]) assert.equal(Object.hasOwn(before.question, key), false);
  let s = ok(await f.begin());
  assert.equal(s.answer_previously_exposed, true, "建库审核已发送过答案，不能伪称新题独立");
  const draft = { ...answer, answer: "B" };
  s = ok(await f.write(s, "draft", draft));
  const paused = ok(await f.write(s, "abandon", draft));
  assert.equal(paused.status, "abandoned");
  assert.deepEqual(ok(await f.request(`/practice-sessions/${s.id}`)).draft, draft);
  s = ok(await f.write(paused, "resume"));
  assert.equal((await f.write(s, "submit", { answer: "A" })).status, 400);
  const body = { request_id: randomUUID(), session_revision: s.session_revision, ...answer };
  const first = await f.request(`/practice-sessions/${s.id}/submit`, "POST", body);
  assert.equal(first.status, 201); assert.equal(first.data.evidence.assessment_origin, "deterministic");
  assert.equal(first.data.evidence.reported_assistance, "independent");
  assert.equal(first.data.learning.assistance, "answer");
  assert.deepEqual(ok(await f.request(`/practice-sessions/${s.id}/submit`, "POST", body)), first.data);
  assert.equal((await f.request(`/practice-sessions/${s.id}/submit`, "POST", { ...body, answer: "B" })).status, 409);
  assert.equal(f.db.prepare("SELECT count(*) n FROM student_evidence_events WHERE kind='practice'").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM bank_attempts").get().n, 1);
  const next = ok(await f.begin()); assert.equal(next.phase, "same_question_retest"); assert.ok(next.same_question_delay_seconds >= 0);
  assert.equal(f.state.calls.length, 0);
});

test("答案级读取覆盖审核、导出、历史和完成会话重放且协助不能降级", async t => {
  const f = await setup(t); let s = ok(await f.begin());
  const result = ok(await f.write(s, "submit", answer));
  for (const url of [`/question-banks/${f.bank.id}`, `/question-banks/${f.bank.id}/export`, `/question-banks/${f.bank.id}/attempts`, `/practice-sessions/${s.id}`]) {
    let active = ok(await f.begin());
    assert.equal(active.observed_assistance, "none");
    ok(await f.request(url));
    let current = ok(await f.request(`/practice-sessions/${active.id}`));
    assert.equal(current.observed_assistance, "answer", url);
    assert.equal((await f.write(active, "draft", answer)).status, 409);
    current = ok(await f.write(current, "submit", answer));
    assert.equal(current.evidence.observed_assistance, "answer");
  }
  assert.ok(result.reference_answer);
});

test("提示需显式同意、限三级、并发不重复调用，失败可读取草稿后重试", async t => {
  const f = await setup(t); ok(await f.enable()); let s = ok(await f.begin());
  s = ok(await f.write(s, "draft", answer));
  assert.equal((await f.write(s, "assistance", { kind: "hint", level: 1 })).status, 400);
  assert.equal(f.state.calls.length, 0);
  let release; f.state.hook = () => new Promise(r => { release = r; });
  const input = { request_id: randomUUID(), session_revision: s.session_revision, kind: "hint", level: 1, ai_consent: true };
  const pending = f.request(`/practice-sessions/${s.id}/assistance`, "POST", input);
  await until(() => release);
  assert.equal((await f.request(`/practice-sessions/${s.id}/assistance`, "POST", input)).status, 409);
  const restored = ok(await f.request(`/practice-sessions/${s.id}`)); assert.ok(restored.pending_action);
  assert.equal((await f.write(restored, "submit", answer)).status, 409);
  release({ hint: "先检查题目中的条件" }); s = ok(await pending);
  assert.equal(s.hints.length, 1); assert.equal(s.observed_assistance, "hint");
  assert.equal(f.state.calls.length, 1);
  assert.equal(ok(await f.request(`/practice-sessions/${s.id}/assistance`, "POST", input)).hints.length, 1);
  f.state.hook = () => "bad json";
  assert.equal((await f.write(s, "assistance", { kind: "hint", level: 2, ai_consent: true })).status, 502);
  s = ok(await f.request(`/practice-sessions/${s.id}`)); assert.equal(s.pending_action, null); assert.equal(s.draft.answer, "A");
  f.state.hook = () => ({ hint: "先写出判断步骤" });
  for (const level of [2, 3]) s = ok(await f.write(s, "assistance", { kind: "hint", level, ai_consent: true }));
  assert.equal((await f.write(s, "assistance", { kind: "hint", level: 4, ai_consent: true })).status, 409);
  for (const call of f.state.calls) assert.doesNotMatch(JSON.stringify(call.input), /"answer"|"explanation"|"sources"|"draft"/);
  s = ok(await f.write(s, "assistance", { kind: "explanation" })); assert.equal(s.observed_assistance, "answer");
});

test("旧版本答案读取仍升级当前会话；提交故障原子回滚后原ID可重试", async t => {
  const f = await setup(t); const first = ok(await f.begin());
  ok(await f.write(first, "submit", answer));
  const revised = ok(await f.approve({ ...f.q, stem: "更新后的同一概念题" }));
  let current = ok(await f.request(f.collection, "POST", { request_id: randomUUID(), revision: revised.revision }));
  assert.equal(current.observed_assistance, "none");
  ok(await f.request(`/question-banks/${f.bank.id}/attempts`));
  current = ok(await f.request(`/practice-sessions/${current.id}`));
  assert.equal(current.observed_assistance, "answer");
  const input = { request_id: randomUUID(), session_revision: current.session_revision, ...answer };
  f.db.exec("CREATE TEMP TRIGGER fail_practice BEFORE INSERT ON bank_attempts BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END");
  assert.equal((await f.request(`/practice-sessions/${current.id}/submit`, "POST", input)).status, 500);
  assert.equal(f.db.prepare("SELECT count(*) n FROM student_evidence_events").get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM practice_actions WHERE id=?").get(input.request_id).n, 0);
  assert.equal(ok(await f.request(`/practice-sessions/${current.id}`)).status, "active");
  f.db.exec("DROP TRIGGER fail_practice");
  assert.equal((await f.request(`/practice-sessions/${current.id}/submit`, "POST", input)).status, 201);
});

test("没有AI设置不隐式调用；账号在模型返回前失效不提交提示", async t => {
  const f = await setup(t); let s = ok(await f.begin());
  assert.notEqual((await f.write(s, "assistance", { kind: "hint", level: 1, ai_consent: true })).status, 200);
  assert.equal(f.state.calls.length, 0);
  assert.equal(ok(await f.request(`/practice-sessions/${s.id}`)).pending_action, null);
  ok(await f.enable());
  f.state.hook = () => { f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run(); return { hint: "检查条件" }; };
  assert.equal((await f.write(s, "assistance", { kind: "hint", level: 1, ai_consent: true })).status, 401);
  assert.equal(JSON.parse(f.db.prepare("SELECT data FROM practice_sessions WHERE id=?").get(s.id).data).hints.length, 0);
});

test("归属、版本、CSRF及账号失效拒绝；模型返回时修订不落提示", async t => {
  const f = await setup(t); let s = ok(await f.begin());
  assert.equal((await f.request(`/practice-sessions/${s.id}`, "GET", undefined, "bob")).status, 404);
  assert.equal((await f.write(s, "draft", answer, "bob")).status, 404);
  assert.equal((await f.request(f.collection, "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request(`/practice-sessions/${s.id}/draft`, "POST", { request_id: randomUUID(), session_revision: s.session_revision, ...answer }, "alice", { "X-Study-CSRF": "" })).status, 403);
  ok(await f.enable());
  f.state.hook = () => { f.db.prepare("UPDATE bank_questions SET revision=revision+1 WHERE id=?").run(f.q.id); return { hint: "检查条件" }; };
  assert.equal((await f.write(s, "assistance", { kind: "hint", level: 1, ai_consent: true })).status, 409);
  assert.equal((await f.request(`/practice-sessions/${s.id}`)).status, 409);
  assert.equal(JSON.parse(f.db.prepare("SELECT data FROM practice_sessions WHERE id=?").get(s.id).data).hints.length, 0);
});
