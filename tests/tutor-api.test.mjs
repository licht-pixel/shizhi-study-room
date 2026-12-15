import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tutorFixture, tutorResult } from "./helpers/tutor.mjs";
import { edition } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";

const count = (f, table) =>
  f.db.prepare("SELECT count(*) n FROM " + table).get().n;
const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
};
const fixedReply = (input) =>
  tutorResult({
    first: !input.state,
    step:
      (input.state?.step_index || 0) +
      (input.action === "answer" && input.learner_input === "正确作答" ? 1 : 0),
    assessment:
      !input.state || input.action === "hint"
        ? "not_evaluated"
        : input.learner_input === "正确作答"
          ? "correct"
          : "partial",
  });

for (const protocol of ["chat", "responses"])
  test(
    protocol + "：教材辅导逐步推进、提示不跳步、证据固定、历史与磁盘状态可恢复",
    async (t) => {
      const f = await tutorFixture(t, { protocol, reply: fixedReply });
      let retrievals = 0;
      const search = f.vectors.search;
      f.vectors.search = (...args) => {
        retrievals++;
        return search(...args);
      };
      const a = ok(await f.start());
      assert.equal(a.data.tutor.step_index, 0);
      assert.equal(a.data.tutor.revision, 1);
      assert.equal(
        f.calls[0].endpoint,
        protocol === "chat" ? "chat/completions" : "responses",
      );
      const b = ok(await f.turn(a, { question: "U=6V" }));
      assert.equal(b.data.tutor.step_index, 0);
      assert.equal(b.data.tutor.assessment, "partial");
      const c = ok(
        await f.turn(b, { action: "hint", question: "不得发送这份草稿" }),
      );
      assert.equal(c.data.tutor.step_index, 0);
      assert.equal(c.data.tutor.assessment, "not_evaluated");
      assert.doesNotMatch(JSON.stringify(f.calls.at(-1)), /不得发送这份草稿/);
      const d = ok(await f.turn(c, { question: "正确作答" }));
      assert.equal(d.data.tutor.step_index, 1);
      const e = ok(await f.turn(d, { question: "正确作答" }));
      assert.equal(e.data.tutor.status, "completed");
      assert.equal(e.data.tutor.completed_steps, 2);
      assert.equal(e.data.tutor.current_question, "");
      assert.equal(e.data.tutor.revision, 5);
      assert.equal(retrievals, 1);
      for (const r of [b, c, d, e]) {
        assert.deepEqual(r.data.sources, a.data.sources);
        assert.equal(r.data.retrieval.engine, "pinned-tutor-evidence");
        assert.deepEqual(
          r.data.tutor.points.map((p) => p.id),
          a.data.tutor.points.map((p) => p.id),
        );
      }
      const history = ok(
        await f.request("/conversations/" + a.data.conversation_id),
      ).data;
      assert.equal(history.length, 10);
      assert.deepEqual(
        history.filter((m) => m.tutor).map((m) => m.tutor.revision),
        [1, 2, 3, 4, 5],
      );
      assert.deepEqual(history.at(-1).tutor, e.data.tutor);
      assert.ok(
        history.filter((m) => m.role === "user").every((m) => m.tutor === null),
      );
      const disk = new DatabaseSync(join(f.dir, "study.db"), {
        readOnly: true,
      });
      try {
        const saved = disk.prepare("SELECT * FROM tutor_sessions").get();
        assert.equal(saved.revision, 5);
        assert.equal(JSON.parse(saved.state).status, "completed");
        assert.equal(
          disk.prepare("SELECT count(*) n FROM tutor_turns").get().n,
          5,
        );
        assert.ok(
          disk.prepare("SELECT 1 FROM migrations WHERE version=9").get(),
        );
      } finally {
        disk.close();
      }
      const exportData = ok(await f.request("/export")).data;
      assert.equal(exportData.tutor_sessions[0].state.revision, 5);
      assert.equal(exportData.tutor_turns.length, 5);
      assert.equal((await f.turn(e)).status, 409);
      assert.equal(f.calls.length, 5);
      assert.equal((await f.request("/ai/budget")).data.used, 5);
    },
  );

test("无检索命中不调用模型、不留空会话；显式教材关键词帮助长题干命中", async (t) => {
  const f = await tutorFixture(t);
  const no = await f.start({ question: "xyz-not-a-textbook-term-938756" });
  assert.equal(no.status, 422);
  assert.equal(f.calls.length, 0);
  assert.equal(count(f, "conversations"), 0);
  assert.equal(count(f, "ai_usage"), 0);
  const yes = ok(
    await f.start({
      question: "希望理解这一道很长的题目",
      retrieval_query: "欧姆定律",
    }),
  );
  assert.equal(yes.data.tutor.goal, "希望理解这一道很长的题目");
  assert.equal(f.calls.length, 1);
});

test("账号隔离、导出范围和会话删除级联不会影响另一个人的记录", async (t) => {
  const f = await tutorFixture(t);
  const a = ok(await f.start());
  assert.equal((await f.start({}, "bob")).status, 404);
  assert.equal((await f.turn(a, {}, "bob")).status, 404);
  assert.equal(
    (
      await f.request(
        "/conversations/" + a.data.conversation_id,
        "GET",
        undefined,
        "bob",
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await f.request(
        "/conversations/" + a.data.conversation_id,
        "DELETE",
        {},
        "bob",
      )
    ).status,
    404,
  );
  const b = ok(await f.request("/export", "GET", undefined, "bob")).data;
  assert.deepEqual(b.tutor_sessions, []);
  assert.deepEqual(b.tutor_turns, []);
  assert.deepEqual(b.messages, []);
  const exported = ok(await f.request("/export")).data;
  assert.equal(exported.tutor_sessions.length, 1);
  assert.equal(exported.tutor_turns.length, 1);
  ok(await f.request("/conversations/" + a.data.conversation_id, "DELETE", {}));
  for (const table of ["messages", "tutor_sessions", "tutor_turns"])
    assert.equal(count(f, table), 0);
  assert.equal(f.calls.length, 1);
});

test("过期进度和替换教材被拦截；普通对话与辅导对话不互相覆盖", async (t) => {
  const f = await tutorFixture(t);
  const a = ok(await f.start());
  for (const extra of [
    { revision: 0 },
    { revision: undefined },
    { revision: "1" },
  ])
    assert.equal((await f.turn(a, extra)).status, 409);
  for (const extra of [
    { document_id: "other" },
    { document_ids: [f.bookId] },
    { retrieval_mode: "all" },
    { retrieval_query: "新词" },
    { attachment_ids: ["image"] },
    { action: "finish" },
  ])
    assert.equal((await f.turn(a, extra)).status, 400);
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        conversation_id: a.data.conversation_id,
        question: "继续",
      })
    ).status,
    409,
  );
  f.db
    .prepare("INSERT INTO conversations VALUES(?,?,?,?)")
    .run("ordinary", "alice", "普通会话", new Date().toISOString());
  assert.equal(
    (await f.start({ conversation_id: "ordinary", revision: 1 })).status,
    409,
  );
  assert.equal(f.calls.length, 1);
  const b = ok(
    await f.turn(a, {
      state: { step_index: 100, status: "completed" },
      sources: [{ content: "client replacement" }],
    }),
  );
  assert.equal(b.data.tutor.step_index, 0);
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1)), /client replacement/);
});

test("未版本化教材正文变化与教材删除会停止续教，但保留历史练习", async (t) => {
  const f = await tutorFixture(t);
  const a = ok(await f.start());
  f.db
    .prepare("UPDATE knowledge SET body=? WHERE id=?")
    .run("不同教材正文", f.bookId);
  assert.equal((await f.turn(a)).status, 409);
  ok(await f.request("/knowledge/" + f.bookId, "DELETE", {}));
  assert.equal((await f.turn(a)).status, 404);
  const history = ok(
    await f.request("/conversations/" + a.data.conversation_id),
  ).data;
  assert.equal(history.length, 2);
  assert.match(history.at(-1).sources[0].content, /欧姆定律/);
  assert.equal(f.calls.length, 1);
});

test("已发布教材固定到旧版本；重建不改变后续证据或历史页码", async (t) => {
  let pass = 0;
  const f = await tutorFixture(t, {
    parser: async ({ output }) =>
      edition(
        output,
        pass ? "新版正文 欧姆定律 U=IR" : "旧版正文 欧姆定律 U=IR",
      ),
  });
  const upload = await f.upload();
  await f.documents.drain();
  const job = ok(await f.request("/document-jobs/" + upload.id)).data;
  assert.equal(job.status, "ready");
  const a = ok(await f.start({ document_id: job.doc_id }));
  const old = job.active_edition.edition_id;
  assert.ok(a.data.sources.every((s) => s.edition_id === old));
  assert.match(a.data.sources[0].citation_url, /edition=/);
  pass = 1;
  ok(
    await f.request("/document-jobs/" + upload.id + "/rebuild", "POST", {
      cloudConsent: true,
    }),
  );
  await f.documents.drain();
  assert.notEqual(f.documents.editions.publication(job.doc_id).id, old);
  const b = ok(await f.turn(a));
  assert.deepEqual(b.data.sources, a.data.sources);
  const page = ok(
    await f.request("/knowledge/" + job.doc_id + "/pages/1?edition=" + old),
  ).data;
  assert.match(page.body, /旧版正文/);
  f.db
    .prepare("UPDATE document_editions SET status='failed' WHERE id=?")
    .run(old);
  assert.equal((await f.turn(b)).status, 409);
  assert.equal(f.calls.length, 2);
});

test("检索期间即使相同文本重新发布也不会把旧检索挂到新版本", async (t) => {
  const f = await tutorFixture(t);
  const upload = await f.upload();
  await f.documents.drain();
  const job = ok(await f.request("/document-jobs/" + upload.id)).data;
  const original = f.vectors.search;
  f.vectors.search = async (...args) => {
    const found = await original(...args);
    ok(
      await f.request("/document-jobs/" + upload.id + "/rebuild", "POST", {
        cloudConsent: true,
      }),
    );
    await f.documents.drain();
    return found;
  };
  assert.equal((await f.start({ document_id: job.doc_id })).status, 409);
  assert.equal(f.calls.length, 0);
  assert.equal(count(f, "tutor_sessions"), 0);
});

for (const failure of ["schema", "upstream"])
  test(
    failure + "：模型失败不保存消息或推进；失败计预算且允许同一作答重试",
    async (t) => {
      let fail = false;
      const f = await tutorFixture(t, {
        reply: (input) => {
          if (fail) {
            if (failure === "upstream")
              throw new HttpError(502, "fixture model failed");
            return { assessment: "correct", step_index: 99 };
          }
          return fixedReply(input);
        },
      });
      const a = ok(await f.start());
      fail = true;
      assert.equal((await f.turn(a, { question: "正确作答" })).status, 502);
      assert.equal(count(f, "messages"), 2);
      assert.equal(count(f, "tutor_turns"), 1);
      assert.equal(
        f.db.prepare("SELECT revision FROM tutor_sessions").get().revision,
        1,
      );
      assert.equal((await f.request("/ai/budget")).data.used, 2);
      // Upstream generated text successfully; the subsequent tutor-schema check failed.
      assert.equal(
        f.db.prepare("SELECT success FROM ai_usage ORDER BY rowid DESC").get()
          .success,
        failure === "upstream" ? 0 : 1,
      );
      fail = false;
      const b = ok(await f.turn(a, { question: "正确作答" }));
      assert.equal(b.data.tutor.revision, 2);
      assert.equal(b.data.tutor.step_index, 1);
      assert.equal(f.calls.length, 3);
    },
  );

test("初轮结构错误不残留会话，且不会自动重试模型", async (t) => {
  const f = await tutorFixture(t, { reply: () => "不是 JSON" });
  assert.equal((await f.start()).status, 502);
  for (const table of [
    "conversations",
    "messages",
    "tutor_sessions",
    "tutor_turns",
  ])
    assert.equal(count(f, table), 0);
  assert.equal(f.calls.length, 1);
  assert.equal(count(f, "ai_usage"), 1);
});

test("同一辅导对话互斥，另一辅导对话可并行；完成后可重试", async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const f = await tutorFixture(t, {
    reply: async (input, n) => {
      if (n === 2) {
        entered.resolve();
        await release.promise;
      }
      return fixedReply(input);
    },
  });
  const a = ok(await f.start());
  const pending = f.turn(a);
  try {
    await entered.promise;
    assert.equal((await f.turn(a)).status, 409);
    const independent = ok(await f.start());
    assert.notEqual(independent.data.conversation_id, a.data.conversation_id);
    assert.equal(
      (
        await f.request(
          "/conversations/" + a.data.conversation_id,
          "DELETE",
          {},
        )
      ).status,
      409,
    );
    assert.equal(count(f, "messages"), 4);
  } finally {
    release.resolve();
  }
  const b = ok(await pending);
  assert.equal(f.calls.length, 3);
  assert.equal((await f.turn(a)).status, 409);
  ok(await f.turn(b));
});

test("模型返回前教材被删除时原子回滚，不留下失联的新会话", async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const f = await tutorFixture(t, {
    reply: async (input) => {
      entered.resolve();
      await release.promise;
      return fixedReply(input);
    },
  });
  const pending = f.start();
  try {
    await entered.promise;
    ok(await f.request("/knowledge/" + f.bookId, "DELETE", {}));
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status, 404);
  assert.equal(count(f, "conversations"), 0);
  assert.equal(count(f, "messages"), 0);
  assert.equal(count(f, "tutor_sessions"), 0);
  assert.equal(count(f, "ai_usage"), 1);
});

test("每日 AI 预算同时覆盖辅导请求，额度用尽不调用模型", async (t) => {
  const f = await tutorFixture(t);
  const limit = (await f.request("/ai/budget")).data.limit;
  const put = f.db.prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?)");
  for (let i = 0; i < limit; i++)
    put.run("used-" + i, "alice", "fixture", 1, 1, 1, new Date().toISOString());
  assert.equal((await f.start()).status, 429);
  assert.equal(f.calls.length, 0);
  assert.equal(count(f, "conversations"), 0);
});
