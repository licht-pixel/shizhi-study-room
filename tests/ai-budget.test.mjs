import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { hash, seal, HttpError } from "../server/security.mjs";

test("按用户持久化的 AI 日请求预算，不把额度误报为费用预算", async (t) => {
  const key = randomBytes(32);
  let calls = 0,
    fails = false;
  const { app, db, documents } = createApp({
    dbPath: ":memory:",
    masterKey: key,
    setupToken: "budget-fixture",
    origins: [],
    aiDailyRequestLimit: 1,
    relayRequest: async () => {
      calls++;
      if (fails) throw new HttpError(502, "fixture upstream error");
      return {
        choices: [{ message: { content: "fixture OK" } }],
        usage: { prompt_tokens: 2, completion_tokens: 2 },
      };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    await documents.stop();
    await new Promise((r) => server.close(r));
    db.close();
  });
  for (const user of ["a", "b", "c"]) {
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(
      user,
      user + "@fixture.test",
      user,
      "not-login",
      "user",
      new Date().toISOString(),
    );
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(user),
      user,
      Date.now() + 600000,
    );
    db.prepare("INSERT INTO ai_settings VALUES(?,?,?,?,?)").run(
      user,
      "https://fixture.invalid/v1",
      seal("dummy", key),
      "fixture",
      "chat",
    );
  }
  async function request(user, path, body) {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api${path}`,
      {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: `study_session=${user}`,
          "Content-Type": "application/json",
          "X-Study-CSRF": "1",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    return { status: response.status, data: await response.json() };
  }
  await t.test(
    "聊天与连通测试共享额度；拒绝的请求不触发外调也不扣两遍",
    async () => {
      assert.equal(
        (await request("a", "/ai/chat", { question: "fixture" })).status,
        200,
      );
      assert.equal((await request("a", "/ai/test", {})).status, 429);
      assert.equal(
        (await request("a", "/ai/chat", { question: "fixture" })).status,
        429,
      );
      assert.equal(calls, 1);
      assert.equal((await request("a", "/ai/budget")).data.used, 1);
    },
  );
  await t.test("上游失败也计入已派发的日请求数", async () => {
    fails = true;
    assert.equal(
      (await request("b", "/ai/chat", { question: "fixture" })).status,
      502,
    );
    assert.equal(
      (await request("b", "/ai/chat", { question: "fixture" })).status,
      429,
    );
    assert.equal(calls, 2);
    fails = false;
  });
  await t.test("无命中的知识库问答不调用 AI、不扣额度", async () => {
    assert.equal(
      (
        await request("c", "/ai/chat", {
          question: "absent",
          mode: "knowledge",
        })
      ).status,
      200,
    );
    assert.equal((await request("c", "/ai/budget")).data.used, 0);
    assert.equal(calls, 2);
  });
  await t.test("UTC 换日后仅统计当日请求且保留历史用量", async () => {
    db.prepare(
      "UPDATE ai_usage SET created_at='2000-01-01T00:00:00.000Z' WHERE user_id='a'",
    ).run();
    assert.equal((await request("a", "/ai/budget")).data.remaining, 1);
    assert.equal((await request("a", "/ai/test", {})).status, 200);
    assert.equal(
      db.prepare("SELECT count(*) n FROM ai_usage WHERE user_id='a'").get().n,
      2,
    );
  });
});
