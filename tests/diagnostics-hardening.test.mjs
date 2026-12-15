import test from "node:test";
import assert from "node:assert/strict";
import { parseDiagnosis, parseRepair, parseAttempt } from "../server/routes/diagnostics.mjs";
import { bubbleFrames, parseBubbleInput, roundRobin, memorySchedule } from "../src/components/experiment-engine.js";
import { diagnosticService, diagnosisFixture, repairFixture, diagnosticInput, gate, until } from "./helpers/diagnostics-fixture.mjs";

const upstreamError = e => e.status === 502;
test("诊断格式：拒绝非对象、错类型、过长错步及超出引用范围的输出", () => {
  for (const text of ["null", "[]", "42", '"text"', "not json"]) {
    assert.throws(() => parseDiagnosis(text, diagnosticInput.work), upstreamError);
    assert.throws(() => parseRepair(text, []), upstreamError);
    assert.throws(() => parseAttempt(text), upstreamError);
  }
  for (const fields of [{ reason: null }, { concept: 12 }, { queries: [" "] }, { queries: [false] }, { queries: Array(4).fill("a") }, { first_error: "a".repeat(1201) }, { assessment: "correct" }, { clarification: {} }])
    assert.throws(() => parseDiagnosis(JSON.stringify({ ...diagnosisFixture, ...fields }), diagnosticInput.work), upstreamError);
  for (const fields of [{ experiment: "javascript" }, { evidence_indices: [1] }, { evidence_indices: ["1"] }, { hint: "" }, { practice: {} }])
    assert.throws(() => parseRepair(JSON.stringify({ ...repairFixture, ...fields }), []), upstreamError);
  assert.deepEqual(parseDiagnosis(JSON.stringify({ ...diagnosisFixture, queries: [" 存储 ", "存储"] }), diagnosticInput.work).queries, ["存储"]);
  assert.equal(parseDiagnosis("```json\n" + JSON.stringify({ ...diagnosisFixture, assessment: "uncertain", first_error: "" }) + "\n```", "不懂").assessment, "uncertain");
  assert.throws(() => parseAttempt('{"assessment":"correct","feedback":null}'), upstreamError);
});

test("实验参数：拒绝非法与过大的输入，不静默替换成示例", () => {
  for (const s of ["", "1", "2,a", "2,0", "2,101", "1,2,3,4,5,6,7,8,9", "0x10,2", "1.5,2"]) assert.throws(() => parseBubbleInput(s));
  assert.deepEqual(parseBubbleInput("8，3 6,2,5"), [8, 3, 6, 2, 5]);
  for (const a of [null, [], [1], [1, NaN], [2, Infinity], [0, 3]]) assert.throws(() => bubbleFrames(a));
  for (const a of [null, [], [NaN], [1.5], [0]]) assert.throws(() => roundRobin(a, 5));
  for (const q of [0, -1, NaN, Infinity, .1]) assert.throws(() => roundRobin([20, 15, 25], q));
  assert.throws(() => roundRobin([1000, 1000], 1), /步数/);
  for (const args of [[0, 4, 200, 50], [8, 0, 200, 50], [8, 4, -1, 50], [8, 4, 200, NaN], [8, 4.5, 200, 50], [8, 1000000, 200, 50], [8, 4, 200, 50, "yes"]]) assert.throws(() => memorySchedule(...args));
});

test("实验不变量：数值守恒、周转时序、同体复用和总线不重叠", () => {
  for (let q = 1; q <= 10; q++) {
    const x = roundRobin([20, 15, 25], q); assert.equal(x.total, 60);
    for (let p = 0; p < 3; p++) { const s = x.segments.filter(s => s.p === p); assert.equal(s.reduce((n, s) => n + s.end - s.start, 0), [20, 15, 25][p]); assert.equal(x.completion[p], s.at(-1).end); }
  }
  for (let banks = 1; banks <= 8; banks++) for (const T of [100, 200, 400]) for (const r of [10, 50, 100, 500]) {
    const x = memorySchedule(8, banks, T, r);
    for (let i = 0; i < 8; i++) {
      const s = x.segments[i]; assert.equal(s.end - s.transfer, r); assert.ok(s.transfer >= s.ready);
      if (i) assert.ok(s.transfer >= x.segments[i - 1].end);
      if (i >= banks) assert.ok(s.start >= x.segments[i - banks].start + T);
    }
    assert.equal(x.total, x.segments.at(-1).end);
  }
});

test("历史分页超过50条，补练分页、详情隔离与级联删除", async t => {
  const s = await diagnosticService(t), ids = s.seed(53); s.seed(1, 43);
  let cursor, rows = [];
  do { const r = await s.req(`/diagnostics?view=summary&limit=20${cursor ? `&before=${cursor}` : ""}`); assert.equal(r.status, 200); rows.push(...r.data.items); cursor = r.data.next_cursor; } while (cursor);
  assert.equal(rows.length, 54); assert.equal(new Set(rows.map(x => x.id)).size, 54); assert.ok(rows.every(x => !x.sources && !x.work && !x.attempts));
  const full = await s.req(`/diagnostics/${rows[0].id}`); assert.equal(full.data.attempt_count, 43); assert.equal(full.data.attempts.length, 20); assert.ok(!full.data.user_id);
  let attempts = [...full.data.attempts]; cursor = full.data.next_attempts_cursor;
  while (cursor) { const r = await s.req(`/diagnostics/${rows[0].id}/attempts?before=${cursor}`); attempts.push(...r.data.items); cursor = r.data.next_cursor; }
  assert.equal(attempts.length, 43); assert.equal(new Set(attempts.map(x => x.id)).size, 43);
  for (const query of ["limit=0", "limit=51", "limit=NaN", "before=-1", "before=999999999999999999999999", "limit=1&limit=2"]) assert.equal((await s.req(`/diagnostics?view=summary&${query}`)).status, 400);
  const other = await s.req("/register", "POST", { name: "另一账号", email: "other@example.invalid", password: "test-password-only-123", consent: true });
  for (const path of [`/diagnostics/${ids[0]}`, `/diagnostics/${ids[0]}/attempts`]) assert.equal((await s.req(path, "GET", undefined, other.cookie)).status, 404);
  assert.equal((await s.req(`/diagnostics/${rows[0].id}`, "DELETE", {})).status, 200);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM diagnostic_attempts").get().n, 0);
});

test("模型异常返回502且不保存，记录实际请求次数和中文阶段", async t => {
  const s = await diagnosticService(t);
  s.state.hook = ({ stage }) => stage === "diagnosis" ? "null" : undefined;
  assert.equal((await s.req("/diagnostics", "POST", diagnosticInput)).status, 502); assert.equal(s.state.calls.length, 1);
  s.state.hook = ({ stage }) => stage === "repair" ? { ...repairFixture, evidence_indices: [99] } : undefined;
  assert.equal((await s.req("/diagnostics", "POST", diagnosticInput)).status, 502); assert.equal(s.state.calls.length, 3);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM learning_diagnostics").get().n, 0);
  const usage = await s.req("/ai/usage/recent"); assert.equal(usage.data.length, 3); assert.equal(new Set(usage.data.map(x => x.trace_id)).size, 2);
  const id = s.seed()[0]; s.state.hook = ({ stage }) => stage === "attempt" ? { assessment: "correct", feedback: [] } : undefined;
  assert.equal((await s.req(`/diagnostics/${id}/attempts`, "POST", { answer: "400ns" })).status, 502);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM diagnostic_attempts").get().n, 0);
});

test("配额耗尽阻止第二次模型请求，半成品不入库", async t => {
  const s = await diagnosticService(t, { aiDailyRequestLimit: 1 });
  const result = await s.req("/diagnostics", "POST", diagnosticInput); assert.equal(result.status, 429); assert.equal(s.state.calls.length, 1);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM learning_diagnostics").get().n, 0);
  assert.equal((await s.req("/ai/budget")).data.remaining, 0);
});

test("教材归属与生成期间片段变化校验", async t => {
  const s = await diagnosticService(t);
  assert.equal((await s.req("/diagnostics", "POST", { ...diagnosticInput, document_id: "not-owned" })).status, 404); assert.equal(s.state.calls.length, 0);
  const book = await s.req("/knowledge", "POST", { title: "存储时序", body: "低位交叉存储多个存储体交错启动。存取周期与总线不同，同一体须等待存取周期，首字存取结束再传输。" });
  s.state.hook = ({ stage }) => { if (stage === "repair") s.db.prepare("UPDATE chunks SET content=? WHERE doc_id=?").run("教材内容已修改", book.data.id); };
  const result = await s.req("/diagnostics", "POST", { ...diagnosticInput, document_id: book.data.id });
  assert.equal(result.status, 409, JSON.stringify(result.data)); assert.equal(s.state.calls.length, 2);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM learning_diagnostics").get().n, 0);
});

test("补练并发锁阻止重复请求及处理中删除，完成后可删除", async t => {
  const s = await diagnosticService(t), id = s.seed()[0], wait = gate();
  s.state.hook = async ({ stage }) => { if (stage === "attempt") await wait.wait; };
  const pending = s.req(`/diagnostics/${id}/attempts`, "POST", { answer: "400ns" });
  await until(() => s.state.calls.length === 1);
  assert.equal((await s.req(`/diagnostics/${id}`, "DELETE", {})).status, 409);
  assert.equal((await s.req(`/diagnostics/${id}/attempts`, "POST", { answer: "400ns" })).status, 409);
  wait.release(); assert.equal((await pending).status, 201); assert.equal(s.state.calls.length, 1);
  assert.equal((await s.req(`/diagnostics/${id}`, "DELETE", {})).status, 200);
});

test("断开诊断流传递取消信号，不保存半成品并释放锁", async t => {
  const s = await diagnosticService(t), c = new AbortController();
  s.state.hook = async ({ signal }) => { await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })); };
  const response = await fetch(s.url + "/api/diagnostics", { method: "POST", signal: c.signal, headers: { "Content-Type": "application/json", "X-Study-CSRF": "1", Accept: "application/x-ndjson", Cookie: s.state.cookie }, body: JSON.stringify(diagnosticInput) });
  const reader = response.body.getReader(); const first = await reader.read(); assert.match(new TextDecoder().decode(first.value), /progress/);
  await until(() => s.state.calls.length === 1); c.abort(); await reader.cancel().catch(() => {});
  await until(() => s.state.calls[0].signal.aborted);
  await until(() => s.db.prepare("SELECT outcome FROM ai_call_details").get()?.outcome !== "running");
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM learning_diagnostics").get().n, 0);
  s.state.hook = null;
  let retry;
  for (let i = 0; i < 3; i++) { retry = await s.req("/diagnostics", "POST", diagnosticInput); if (retry.status !== 409) break; await new Promise(r => setTimeout(r, 20)); }
  assert.equal(retry.status, 201, JSON.stringify(retry.data)); assert.equal(s.state.calls.length, 3);
});

test("NDJSON 成功流携带进度与完整结果，补练可返回JSON", async t => {
  const s = await diagnosticService(t);
  const response = await fetch(s.url + "/api/diagnostics", { method: "POST", headers: { "Content-Type": "application/json", "X-Study-CSRF": "1", Accept: "application/x-ndjson", Cookie: s.state.cookie }, body: JSON.stringify(diagnosticInput) });
  assert.match(response.headers.get("content-type"), /ndjson/);
  const events = (await response.text()).trim().split("\n").map(JSON.parse);
  assert.equal(events.filter(x => x.type === "progress").length, 3);
  const result = events.at(-1); assert.equal(result.type, "result"); assert.equal(result.data.question, diagnosticInput.question); assert.equal(result.data.report.document_id, null);
  assert.equal((await s.req(`/diagnostics/${result.data.id}/attempts`, "POST", { answer: "400ns" })).status, 201);
});
