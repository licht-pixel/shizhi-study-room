import test from "node:test";
import assert from "node:assert/strict";
import { createLongQuestionBankPreview } from "../scripts/preview-question-bank-long.mjs";
import { continueQuestionBankRun } from "../src/components/question-bank-long.js";

async function fixture(t) {
  const preview = await createLongQuestionBankPreview();
  t.after(() => preview.close());
  const request = async (path, method = "GET", body) => {
    const response = await fetch(preview.url + path, { method, headers: { "Content-Type": "application/json", "X-Study-CSRF": "1", "X-QA-Control": preview.token }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    return { status: response.status, data };
  };
  const good = async (...args) => { const result = await request(...args); assert.ok(result.status >= 200 && result.status < 300, JSON.stringify(result.data)); return result.data; };
  const path = key => `/api/question-bank-long-runs/${preview.scenarios.find(s => s.key === key).runId}`;
  const advance = (run) => good(`/api/question-bank-long-runs/${run.id}/advance`, "POST", { expected_part: run.completed_parts + 1, confirm_model: true });
  await good("/__qa/control", "POST", { delayMs: 0 });
  return { preview, request, good, path, advance };
}

test("隔离预览预置117页等4场景：预估零调用、无同意拒绝、不能写服务设置", async t => {
  const f = await fixture(t);
  const status = await f.good("/__qa/status");
  assert.equal(status.scenarios.length, 4);
  assert.equal(status.fixtureCalls, 0);
  assert.equal(status.realModelCalls, 0);
  const mixed = await f.good(f.path("mixed"));
  assert.ok(mixed.total_parts > 2);
  assert.equal(mixed.page_to, 117);
  const blank = await f.good(f.path("blank"));
  assert.equal(blank.status, "empty");
  assert.equal(blank.total_parts, 0);
  assert.equal((await f.request(f.path("mixed") + "/advance", "POST", { expected_part: 1, confirm_model: false })).status, 400);
  assert.equal((await f.request("/api/ai/settings", "PUT", { api_key: "should-not-be-saved" })).status, 403);
  assert.equal((await f.request("/api/video-notes", "POST", {})).status, 403);
  assert.equal((await f.good("/__qa/status")).fixtureCalls, 0);
  const unauthorized = await fetch(f.preview.url + "/__qa/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ failure: "bad-json" }) });
  assert.equal(unauthorized.status, 403);
});

test("隔离HTTP与真实前端推进器：异常暂停、读取不续跑、保存段不重付费、无题继续", async t => {
  const f = await fixture(t);
  let run = await f.advance(await f.good(f.path("mixed")));
  assert.equal(run.completed_parts, 1);
  assert.equal(run.skipped_parts, 1);
  await f.good("/__qa/control", "POST", { failure: "bad-json" });
  const failed = await f.request(f.path("mixed") + "/advance", "POST", { expected_part: 2, confirm_model: true });
  assert.ok(failed.status >= 400);
  run = await f.good(f.path("mixed"));
  assert.equal(run.status, "paused");
  assert.equal(run.completed_parts, 1);
  const afterFailure = (await f.good("/__qa/status")).fixtureCalls;
  for (let n = 0; n < 3; n++) await f.good(f.path("mixed"));
  assert.equal((await f.good("/__qa/status")).fixtureCalls, afterFailure);
  await f.good(f.path("mixed") + "/advance", "POST", { expected_part: 1, confirm_model: true });
  assert.equal((await f.good("/__qa/status")).fixtureCalls, afterFailure);
  run = await continueQuestionBankRun({ run, signal: new AbortController().signal, advance: (id, body) => f.good(`/api/question-bank-long-runs/${id}/advance`, "POST", body) });
  assert.equal(run.status, "completed");
  assert.ok(run.skipped_parts > 0);
  const bank = await f.good(`/api/question-banks/${run.bank_ids[0]}`);
  assert.equal(bank.questions.length, 1);
  assert.equal(bank.questions[0].sources[0].page_from, 81);
  assert.equal((await f.good("/__qa/status")).fixtureCalls, run.total_parts + 1);
});

test("隔离HTTP全无题正常结束；205题自动分卷且每卷可导出", async t => {
  const f = await fixture(t);
  const empty = await f.advance(await f.good(f.path("empty")));
  assert.equal(empty.status, "empty");
  assert.deepEqual(empty.bank_ids, []);
  const run = await continueQuestionBankRun({ run: await f.good(f.path("volumes")), signal: new AbortController().signal, advance: (id, body) => f.good(`/api/question-bank-long-runs/${id}/advance`, "POST", body) });
  assert.equal(run.status, "completed");
  assert.equal(run.bank_ids.length, 2);
  const banks = await Promise.all(run.bank_ids.map(id => f.good(`/api/question-banks/${id}`)));
  assert.equal(banks.reduce((n, bank) => n + bank.questions.length, 0), 205);
  for (const bank of banks) {
    assert.ok(bank.questions.length <= 200);
    assert.ok(bank.questions.every(q => q.status === "draft"));
    const exported = await fetch(f.preview.url + `/api/question-banks/${bank.id}/export`);
    assert.equal(exported.status, 200);
    assert.ok((await exported.arrayBuffer()).byteLength <= 2 * 1024 * 1024);
  }
});
