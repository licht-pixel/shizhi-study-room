import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { createAiConcurrency } from "../server/ai-concurrency.mjs";
import {
  estimatedTokens,
  contextInputLimit,
  fitConversationHistory,
  assertModelInputFits,
} from "../server/conversation-context.mjs";
import { hash, seal } from "../server/security.mjs";
import { fixture } from "./helpers/document-v2.mjs";
import { learningFixture } from "./helpers/learning.mjs";
import { tutorFixture } from "./helpers/tutor.mjs";

const configured = { context_window_tokens: 128000 };
const fixed = [
  { role: "system", content: "Answer the current question using relevant earlier turns." },
  { role: "user", content: "Current question" },
];
const envelope = (text = "fixture answer") => ({
  choices: [{ message: { content: text } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});
function seedPair(db, uid, conversationId, user, assistant) {
  db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(
    conversationId, uid, "Fixture conversation", new Date().toISOString(),
  );
  appendPair(db, conversationId, user, assistant);
}
function appendPair(db, conversationId, user, assistant) {
  const insert = db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)");
  for (const [role, content] of [["user", user], ["assistant", assistant]]) {
    insert.run(crypto.randomUUID(), conversationId, role, content, "[]", new Date().toISOString());
  }
}

// This is an estimated input budget, not a claim about effective recall or
// exact provider tokenization (especially for images).
test("100K 单轮总输入上限：只选本对话最近的连续历史，截断后从 user 开始", () => {
  assert.equal(contextInputLimit(configured), 100000);
  const history = Array.from({ length: 7 }, (_, i) => [
    { role: "user", content: `user-${i}:` + "a".repeat(24000) },
    { role: "assistant", content: `assistant-${i}:` + "b".repeat(24000) },
  ]).flat();
  const selected = fitConversationHistory(history, fixed, configured);
  assert.equal(selected.length, 12);
  assert.equal(selected[0].role, "user");
  assert.match(selected[0].content, /^user-1:/);
  assert.match(selected.at(-1).content, /^assistant-6:/);
  assert.ok(estimatedTokens([fixed[0], ...selected, fixed[1]]) <= 100000);
  assert.equal(history.length, 14); // rolling input never deletes stored history
});

test("未知窗口降级为 8K；已核对窗口给输出及误差留空间；固定内容超限时报 413", () => {
  assert.equal(contextInputLimit({}), 8000);
  assert.equal(contextInputLimit({ context_window_tokens: 32000 }), 21760);
  const history = [
    { role: "user", content: "u:" + "a".repeat(12000) },
    { role: "assistant", content: "a:" + "b".repeat(12000) },
  ];
  assert.deepEqual(fitConversationHistory(history, fixed, {}), []);
  assert.equal(fitConversationHistory(history, fixed, configured).length, 2);
  assert.throws(
    () => assertModelInputFits({}, [{ role: "user", content: "x".repeat(30000) }]),
    (error) => error.status === 413,
  );
});

test("辅导 JSON 转义后复核，必要时整对滚动退出，不留孤立 assistant", () => {
  const settings = { context_window_tokens: 16384 }; // input allowance: 6144
  const dialogue = [
    { role: "user", content: '"'.repeat(9500) },
    { role: "assistant", content: "OK" },
  ];
  assert.equal(fitConversationHistory(dialogue, fixed, settings).length, 2);
  const render = (selected) => [
    fixed[0],
    { role: "user", content: JSON.stringify({ recent_dialogue: selected }) },
  ];
  assert.deepEqual(fitConversationHistory(dialogue, fixed, settings, 8192, render), []);
  assertModelInputFits(settings, render([]));
});

test("每用户最多三个在途请求：同对话互斥、不同对话并行，释放后可继续", () => {
  const gate = createAiConcurrency(3);
  const first = gate.acquire("alice", "a");
  const second = gate.acquire("alice", "b");
  const third = gate.acquire("alice", "c");
  assert.throws(() => gate.acquire("alice", "a"), (e) => e.status === 409);
  assert.throws(() => gate.acquire("alice", "d"), (e) => e.status === 429);
  const bob = gate.acquire("bob", "a");
  gate.release("alice", second);
  const fourth = gate.acquire("alice", "d");
  gate.release("alice", first);
  gate.release("alice", third);
  gate.release("alice", fourth);
  gate.release("bob", bob);
  assert.equal(gate.has("alice", "a"), false);
});

test("窗口配置按当前模型生效；追问只发当前用户当前对话的历史", async (t) => {
  const seen = [];
  const f = await fixture(t, {
    relay: async (_settings, _endpoint, body) => {
      seen.push(body.messages || body.input);
      return envelope();
    },
  });
  const save = (model, window) => f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1", api_key: "fixture-key", model,
    protocol: "chat", ...(window === undefined ? {} : { context_window_tokens: window }),
  });
  assert.equal((await save("model-a", 128000)).status, 200);
  assert.equal((await f.request("/ai/settings")).data.context_input_target_tokens, 100000);
  assert.equal((await save("model-b")).status, 200);
  assert.equal((await f.request("/ai/settings")).data.context_input_target_tokens, 8000);
  assert.equal((await save("model-a")).status, 200);
  assert.equal((await f.request("/ai/settings")).data.context_input_target_tokens, 8000);
  assert.equal((await save("model-a", 128000)).status, 200);
  seedPair(f.db, "alice", "alice-a", "alice-a-private-history", "alice-a-reply");
  seedPair(f.db, "alice", "alice-b", "alice-b-private-history", "alice-b-reply");
  seedPair(f.db, "bob", "bob-a", "bob-a-private-history", "bob-a-reply");
  const result = await f.request("/ai/chat", "POST", {
    conversation_id: "alice-a", mode: "chat", question: "Follow up",
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const sent = JSON.stringify(seen[0]);
  assert.match(sent, /alice-a-private-history/);
  assert.match(sent, /alice-a-reply/);
  assert.doesNotMatch(sent, /alice-b-private-history|bob-a-private-history/);
  assert.equal(seen[0][1].role, "user");
  assert.equal((await f.request("/ai/chat", "POST", {
    conversation_id: "alice-a", question: "Cross-user read",
  }, "bob")).status, 404);
  assert.equal(seen.length, 1);
});

test("教材题意规划、证据分析和最终回答都能看到本对话追问历史", async (t) => {
  const f = await learningFixture(t);
  seedPair(f.db, "alice", "learning-history", "previous-learner-turn-unique", "previous-answer-unique");
  const result = await f.qa({
    conversation_id: "learning-history", learning_flow: "model-led-v2",
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  for (const stage of ["plan", "analysis", "answer"]) {
    const call = f.calls.find((x) => x.stage === stage);
    assert.ok(call, `missing ${stage} call`);
    const sent = JSON.stringify(call.body.messages || call.body.input);
    assert.match(sent, /previous-learner-turn-unique/);
    assert.match(sent, /previous-answer-unique/);
  }
});

test("辅导最终 JSON 的实际估算输入受预算限制，过长历史滚动退出", async (t) => {
  const f = await tutorFixture(t);
  const started = await f.start();
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const config = await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1", model: "fixture-tutor",
    protocol: "chat", context_window_tokens: 32000,
  });
  assert.equal(config.status, 200);
  appendPair(f.db, started.data.conversation_id, '"'.repeat(20000), '"'.repeat(20000));
  const turn = await f.turn(started, { question: "我的作答" });
  assert.equal(turn.status, 200, JSON.stringify(turn.data));
  const sent = f.calls.at(-1).body.messages;
  assert.ok(estimatedTokens(sent) <= 21760);
  assert.deepEqual(JSON.parse(sent.at(-1).content).recent_dialogue, []);
});

test("并发额度预留：另一对话在首个上游请求完成前就被额度阻止", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  const key = randomBytes(32);
  const { app, db, documents, vectors } = createApp({
    dbPath: ":memory:", masterKey: key, setupToken: "fixture-context-budget",
    origins: [], aiDailyRequestLimit: 1,
    relayRequest: async () => {
      calls++;
      entered.resolve();
      await release.promise;
      return envelope();
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    release.resolve();
    await documents.stop(); await vectors.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r)); db.close();
  });
  db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(
    "u", "u@fixture.test", "u", "not-login", "user", new Date().toISOString(),
  );
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(hash("u"), "u", Date.now() + 600000);
  db.prepare("INSERT INTO ai_settings VALUES(?,?,?,?,?)").run(
    "u", "https://fixture.invalid/v1", seal("fixture-key", key), "fixture-model", "chat",
  );
  const endpoint = `http://127.0.0.1:${server.address().port}/api/ai/chat`;
  const send = async (question) => {
    const r = await fetch(endpoint, {
      method: "POST",
      headers: { Cookie: "study_session=u", "Content-Type": "application/json", "X-Study-CSRF": "1" },
      body: JSON.stringify({ question, mode: "chat" }),
    });
    return { status: r.status, data: await r.json() };
  };
  const first = send("first conversation");
  try {
    await entered.promise;
    const second = await send("second conversation");
    assert.equal(second.status, 429);
    assert.equal(calls, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM ai_usage WHERE user_id='u'").get().n, 1);
  } finally {
    release.resolve();
  }
  assert.equal((await first).status, 200);
});
