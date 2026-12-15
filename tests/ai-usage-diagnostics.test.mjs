import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";

test("最近调用：按用户隔离、记录未完成用量，且不返回题目或上游正文", async (t) => {
  let calls = 0;
  const f = await fixture(t, {
    relay: async (_settings, endpoint, body) => {
      calls++;
      assert.equal(body.stream, true);
      if (endpoint === "responses") return {
        status: "incomplete",
        output_text: "secret-partial-answer",
        incomplete_details: { reason: "max_output_tokens", message: "secret-provider-error" },
        usage: { input_tokens: 212, output_tokens: 8192 },
      };
      return {
        choices: [{ message: { content: "成功回答" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 4 },
      };
    },
  });
  for (const [uid, protocol] of [["alice", "responses"], ["bob", "chat"]]) {
    const settings = await f.request("/ai/settings", "PUT", {
      base_url: "https://fixture.invalid/v1", api_key: `secret-${uid}`,
      model: "fixture-model", protocol,
    }, uid);
    assert.equal(settings.status, 200);
  }
  const failed = await f.request("/ai/chat", "POST", {
    mode: "chat", question: "private-question-alice",
  });
  assert.equal(failed.status, 502);
  assert.match(JSON.stringify(failed.data), /输出达到上限/);
  assert.doesNotMatch(JSON.stringify(failed.data), /secret-provider-error|secret-partial-answer/);
  assert.equal(f.db.prepare("SELECT count(*) n FROM messages").get().n, 0);
  let recent = await f.request("/ai/usage/recent");
  assert.equal(recent.status, 200);
  assert.equal(recent.data.length, 1);
  assert.equal(recent.data[0].stage, "answer");
  assert.equal(recent.data[0].protocol, "responses");
  assert.equal(recent.data[0].outcome, "incomplete");
  assert.equal(recent.data[0].reason, "max_output_tokens");
  assert.equal(recent.data[0].input_tokens, 212);
  assert.equal(recent.data[0].output_tokens, 8192);
  assert.equal(f.db.prepare("SELECT success FROM ai_usage WHERE user_id='alice'").get().success, 0);
  assert.deepEqual((await f.request("/ai/usage/recent", "GET", undefined, "bob")).data, []);
  const ok = await f.request("/ai/chat", "POST", {
    mode: "chat", question: "private-question-bob",
  }, "bob");
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(calls, 2);
  // Diagnostics polling must never trigger extra provider calls or reserve budget.
  for (let index = 0; index < 3; index++) {
    assert.equal((await f.request("/ai/budget", "GET", undefined, "bob")).status, 200);
    assert.equal((await f.request("/ai/usage/recent", "GET", undefined, "bob")).status, 200);
  }
  assert.equal(calls, 2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM ai_usage").get().n, 2);
  const bob = (await f.request("/ai/usage/recent", "GET", undefined, "bob")).data;
  assert.equal(bob.length, 1);
  assert.equal(bob[0].outcome, "completed");
  assert.equal(bob[0].protocol, "chat");
  assert.equal(bob[0].input_tokens, 8);
  assert.equal(bob[0].output_tokens, 4);
  assert.notEqual(bob[0].trace_id, recent.data[0].trace_id);
  recent = await f.request("/ai/usage/recent");
  assert.equal(recent.data.length, 1);
  for (const data of [recent.data, bob]) {
    assert.doesNotMatch(JSON.stringify(data),
      /private-question|secret-|api_key|image_url|output_text|messages/);
    assert.deepEqual(Object.keys(data[0]).sort(), [
      "created_at", "input_tokens", "outcome", "output_tokens",
      "protocol", "reason", "stage", "trace_id",
    ]);
  }
  assert.equal((await f.request("/ai/usage/recent", "GET", undefined, "unknown")).status, 401);
});

test("中转站未给 usage 时展示 null，而不是误记为零", async (t) => {
  const f = await fixture(t, { relay: async () => {
    throw new HttpError(502, "中转站未返回可用响应");
  } });
  assert.equal((await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1", api_key: "private-key",
    model: "fixture-model", protocol: "responses",
  })).status, 200);
  const result = await f.request("/ai/chat", "POST", {
    mode: "chat", question: "Hello",
  });
  assert.equal(result.status, 502);
  const rows = (await f.request("/ai/usage/recent")).data;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome, "failed");
  assert.equal(rows[0].input_tokens, null);
  assert.equal(rows[0].output_tokens, null);
  assert.equal(rows[0].reason, null);
  assert.equal(f.db.prepare("SELECT success FROM ai_usage").get().success, 0);
});