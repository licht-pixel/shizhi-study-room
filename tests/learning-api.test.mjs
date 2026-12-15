import test from "node:test";
import assert from "node:assert/strict";
import {
  learningFixture,
  learningResult,
  groundedTurn,
} from "./helpers/learning.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { edition } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";
const requireOK = (r) => assert.equal(r.status, 200, JSON.stringify(r.data));
const fallback = (c) =>
  c.stage === "analysis"
    ? learningResult(c.input)
    : c.stage === "tutor"
      ? groundedTurn(c.input)
      : "根据教材 [1]，I=U/R=2 A，这是结合本题条件的推导。";

for (const protocol of ["chat", "responses"])
  test(`${protocol}：精筛后回答→知识地图→另开辅导复用证据，预算逐次计数`, async (t) => {
    const f = await learningFixture(t, { protocol });
    const answer = await f.qa();
    requireOK(answer);
    assert.deepEqual(
      f.calls.map((c) => c.stage),
      ["analysis", "answer"],
    );
    assert.equal(f.count("ai_usage"), 2);
    assert.equal(f.count("learning_contexts"), 1);
    assert.equal(answer.data.learning.concepts.length, 2);
    assert.equal(answer.data.learning.skill.name, "textbook-teach");
    assert.equal(answer.data.sources[0].evidence_role, "direct");
    assert.equal(answer.data.retrieval.refinement, "grounded-v1");
    const history = await f.request(
      "/conversations/" + answer.data.conversation_id,
    );
    assert.deepEqual(history.data.at(-1).learning, answer.data.learning);
    assert.equal(history.data.at(-1).learning.teaching_instructions, undefined);
    const transfer = await f.request("/ai/tutor", "POST", {
      action: "start",
      learning_flow: "grounded-v1",
      analysis_id: answer.data.learning.id,
      question: answer.data.learning.question,
    });
    requireOK(transfer);
    assert.notEqual(transfer.data.conversation_id, answer.data.conversation_id);
    assert.equal(transfer.data.tutor.solution_seen, true);
    assert.equal(transfer.data.retrieval.engine, "pinned-learning-analysis");
    assert.deepEqual(transfer.data.sources, answer.data.sources);
    assert.deepEqual(
      transfer.data.tutor.points.map((p) => p.id),
      answer.data.learning.concepts.map((p) => p.id),
    );
    assert.equal(f.count("ai_usage"), 3);
    assert.equal(f.count("conversations"), 2);
    assert.deepEqual(
      f.calls.map((c) => c.stage),
      ["analysis", "answer", "tutor"],
    );
    assert.match(
      (f.calls.at(-1).body.messages || f.calls.at(-1).body.input)[0].content,
      /懂了/,
    );
    assert.equal(f.calls.at(-1).input.solution_seen, true);
    assert.equal(
      (await f.request("/conversations/" + answer.data.conversation_id)).data
        .length,
      2,
    );
  });

test("辅导直达：两次模型调用；懂了不推进，提示不换题，答对才进入下一步", async (t) => {
  let behavior = "normal";
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "tutor" && c.input.state && behavior === "correct"
        ? groundedTurn(c.input, {
            assessment: "correct",
            step_index: c.input.state.step_index + 1,
            question: "代入公式，电流是多少？",
          })
        : fallback(c),
  });
  let r = await f.start();
  requireOK(r);
  const firstQuestion = r.data.tutor.current_question;
  assert.deepEqual(
    f.calls.map((c) => c.stage),
    ["analysis", "tutor"],
  );
  assert.equal(r.data.tutor.solution_seen, false);
  behavior = "correct"; // Even an overly agreeable model cannot grade bare acknowledgement as correct.
  r = await f.turn(r, { question: "懂了" });
  requireOK(r);
  assert.equal(r.data.tutor.completed_steps, 0);
  assert.equal(r.data.tutor.assessment, "uncertain");
  assert.equal(r.data.tutor.current_question, firstQuestion);
  behavior = "normal";
  r = await f.turn(r, { action: "hint", question: undefined });
  requireOK(r);
  assert.equal(r.data.tutor.completed_steps, 0);
  assert.equal(r.data.tutor.current_question, firstQuestion);
  behavior = "correct";
  const oldRevision = r.data.tutor.revision;
  r = await f.turn(r, { question: "U=6 V，R=3 Ω" });
  requireOK(r);
  assert.equal(r.data.tutor.completed_steps, 1);
  const usage = f.count("ai_usage");
  const stale = await f.turn(r, { revision: oldRevision });
  assert.equal(stale.status, 409);
  assert.equal(f.count("ai_usage"), usage);
  const history = await f.request("/conversations/" + r.data.conversation_id);
  assert.equal(history.data.at(-1).tutor.completed_steps, 1);
  assert.equal(f.calls.filter((c) => c.stage === "analysis").length, 1);
});

test("补查最多两词、同书同版本，二次精筛后仅保留已选摘录", async (t) => {
  let n = 0;
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "analysis"
        ? learningResult(
            c.input,
            ++n === 1
              ? {
                  coverage: "partial",
                  gaps: ["核对单位"],
                  queries: ["电压单位", "欧姆定律"],
                }
              : {},
          )
        : fallback(c),
  });
  const search = f.vectors.search;
  const searches = [];
  f.vectors.search = (...args) => {
    searches.push(args);
    return search(...args);
  };
  const r = await f.qa();
  requireOK(r);
  assert.equal(f.calls.length, 3);
  assert.equal(searches.length, 3);
  for (const args of searches)
    assert.deepEqual(args[3], { mode: "single", documentIds: [f.bookId] });
  assert.deepEqual(f.calls[1].input.attempted_queries, [
    "电压单位",
    "欧姆定律",
  ]);
  assert.equal(f.count("ai_usage"), 3);
  assert.deepEqual(r.data.retrieval.supplemental_queries, [
    "电压单位",
    "欧姆定律",
  ]);
});

test("精筛判定无关：不生成答案或新会话，但已发请求计预算", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) =>
      learningResult(c.input, {
        coverage: "insufficient",
        gaps: ["材料没有相关定律"],
        selections: [],
        concepts: [],
      }),
  });
  const r = await f.qa();
  assert.equal(r.status, 422, JSON.stringify(r.data));
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("learning_contexts"), 0);
  assert.equal(f.count("conversations"), 0);
});

test("初次零命中：保留旧提示，不调用模型、不造知识地图", async (t) => {
  const f = await learningFixture(t);
  const r = await f.qa({ question: "xyzzynotfound" });
  requireOK(r);
  assert.equal(f.calls.length, 0);
  assert.equal(f.count("ai_usage"), 0);
  assert.equal(r.data.learning, null);
  assert.match(r.data.content, /没有匹配/);
  const tutor = await f.start({ question: "xyzzynotfound" });
  assert.equal(tutor.status, 422);
  assert.equal(f.calls.length, 0);
});

test("筛选逐字引文校验失败：停止后续生成、不残留记录", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) => {
      const v = learningResult(c.input);
      v.selections[0].quote = "大模型记忆中的内容";
      return v;
    },
  });
  const r = await f.start();
  assert.equal(r.status, 502);
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("tutor_sessions"), 0);
  assert.equal(f.count("ai_usage"), 1);
});

test("最终答案必须引用本轮证据，失败时保留已发调用数", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) => (c.stage === "answer" ? "借用不存在的来源 [9]" : fallback(c)),
  });
  const r = await f.qa();
  assert.equal(r.status, 502);
  assert.equal(f.count("ai_usage"), 2);
  assert.equal(f.count("conversations"), 0);
  assert.equal(f.count("learning_contexts"), 0);
});

test("预算在中间阶段耗尽：不多发下一次请求，不保存半成品", async (t) => {
  const f = await learningFixture(t);
  const limit = (await f.request("/ai/budget")).data.limit;
  const put = f.db.prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?)");
  for (let i = 0; i < limit - 1; i++)
    put.run(
      "prior-" + i,
      "alice",
      "fixture",
      1,
      1,
      1,
      new Date().toISOString(),
    );
  const r = await f.qa();
  assert.equal(r.status, 429);
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("ai_usage"), limit);
  assert.equal(f.count("learning_contexts"), 0);
  assert.equal(f.count("messages"), 0);
});

test("外部模型失败计请求、解除锁后可重试", async (t) => {
  let fail = true;
  const f = await learningFixture(t, {
    reply: (c) => {
      if (fail) throw new HttpError(502, "fixture failure");
      return fallback(c);
    },
  });
  assert.equal((await f.qa()).status, 502);
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.db.prepare("SELECT success FROM ai_usage").get().success, 0);
  fail = false;
  requireOK(await f.qa());
  assert.equal(f.count("ai_usage"), 3);
});

test("分析复用权限、题目不变、对话删除级联", async (t) => {
  const f = await learningFixture(t);
  const qa = await f.qa();
  requireOK(qa);
  const body = {
    learning_flow: "grounded-v1",
    analysis_id: qa.data.learning.id,
  };
  assert.equal((await f.request("/ai/tutor", "POST", body, "bob")).status, 404);
  assert.equal(
    (
      await f.request("/ai/tutor", "POST", {
        ...body,
        question: "改成另一个问题",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/ai/tutor", "POST", {
        ...body,
        retrieval_query: "别的题",
      })
    ).status,
    400,
  );
  assert.equal(f.calls.length, 2);
  await f.request("/conversations/" + qa.data.conversation_id, "DELETE");
  assert.equal(f.count("learning_contexts"), 0);
  assert.equal((await f.request("/ai/tutor", "POST", body)).status, 404);
});

test("教材分析期间变化：拒绝旧片段；模型返回后的写入是原子的", async (t) => {
  const f = await learningFixture(t, {
    reply: (c, n, env) => {
      if (n === 1)
        env.db
          .prepare(
            "UPDATE knowledge SET body=body||'正文已更新' WHERE user_id='alice'",
          )
          .run();
      return fallback(c);
    },
  });
  const r = await f.qa();
  assert.equal(r.status, 409);
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("ai_usage"), 1);
});

test("检索后片段已被替换，精筛前就拒绝", async (t) => {
  const f = await learningFixture(t);
  const search = f.vectors.search;
  f.vectors.search = async (...args) => {
    const r = await search(...args);
    f.db
      .prepare("UPDATE chunks SET content='updated' WHERE doc_id=?")
      .run(f.bookId);
    return r;
  };
  const r = await f.qa();
  assert.equal(r.status, 409);
  assert.equal(f.calls.length, 0);
});

test("跨书对照精筛丢掉一本则停止，不将单书结论冒称比较", async (t) => {
  const f = await learningFixture(t);
  const other = await f.request("/knowledge", "POST", {
    title: "另一版电路教材",
    body: "欧姆定律 I=U/R，用于电路计算。电压单位 V。",
  });
  const r = await f.qa({
    document_ids: [f.bookId, other.data.id],
    retrieval_mode: "compare",
  });
  assert.equal(r.status, 422);
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("conversations"), 0);
});

test("无新流程字段的旧客户端仍只调用一次；普通聊天不精筛", async (t) => {
  const f = await learningFixture(t);
  const old = await f.qa({ learning_flow: undefined });
  requireOK(old);
  assert.equal(old.data.learning, null);
  assert.equal(f.calls.length, 1);
  const chat = await f.qa({
    mode: "chat",
    document_ids: undefined,
    retrieval_mode: undefined,
  });
  requireOK(chat);
  assert.equal(chat.data.learning, null);
  assert.equal(f.calls.length, 2);
  assert.equal((await f.qa({ learning_flow: "future" })).status, 400);
});

for (const kind of ["qa", "start"])
  test(`${kind} 流式输出：进度可见，分析JSON不泄露，最终一次保存`, async (t) => {
    const f = await learningFixture(t);
    const r = await f[kind]({}, "alice", { Accept: "application/x-ndjson" });
    assert.equal(r.status, 200);
    const events = r.data.toString().trim().split("\n").map(JSON.parse);
    assert.ok(
      events.some((e) => e.type === "progress" && /精筛/.test(e.message)),
    );
    assert.equal(events.filter((e) => e.type === "result").length, 1);
    assert.equal(
      events.filter(
        (e) => e.type === "delta" && /selections|source_index/.test(e.text),
      ).length,
      0,
    );
    assert.equal(f.count("messages"), 2);
    assert.equal(f.count("ai_usage"), 2);
  });

test("多阶段请求只锁同一对话：另一新对话可并行，完成后释放", async (t) => {
  let unblock, entered;
  const ready = new Promise((r) => (entered = r));
  const pause = new Promise((r) => (unblock = r));
  const f = await learningFixture(t, {
    reply: async (c, n) => {
      if (n === 1) {
        entered();
        await pause;
      }
      return fallback(c);
    },
  });
  const pending = f.qa();
  await ready;
  const independent = await f.start();
  requireOK(independent);
  unblock();
  const first = await pending;
  requireOK(first);
  assert.notEqual(independent.data.conversation_id, first.data.conversation_id);
  requireOK(await f.qa());
});

test("断开连接：取消当前分析，计入已发请求，无最终回答/会话", async (t) => {
  let entered;
  const ready = new Promise((r) => (entered = r));
  const f = await learningFixture(t, {
    reply: async (c) => {
      entered();
      await new Promise((resolve) =>
        c.options.signal.addEventListener("abort", resolve, { once: true }),
      );
      return fallback(c);
    },
  });
  const controller = new AbortController();
  const response = await fetch(f.base + "/api/ai/chat", {
    method: "POST",
    headers: {
      Cookie: "study_session=alice",
      "Content-Type": "application/json",
      "X-Study-CSRF": "1",
      Origin: "http://localhost:3200",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify({
      mode: "knowledge",
      learning_flow: "grounded-v1",
      question: "欧姆定律",
      document_ids: [f.bookId],
    }),
    signal: controller.signal,
  });
  const consume = response.text().catch(() => "aborted");
  await ready;
  controller.abort();
  await consume;
  for (let i = 0; i < 100 && f.count("ai_usage") === 0; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.calls.length, 1);
});

test("题目分析落盘并随个人导出；另一个用户看不到分析或教学记录", async (t) => {
  const f = await learningFixture(t);
  const a = await f.qa();
  requireOK(a);
  const transfer = await f.request("/ai/tutor", "POST", {
    action: "start",
    learning_flow: "grounded-v1",
    analysis_id: a.data.learning.id,
    question: a.data.learning.question,
  });
  requireOK(transfer);
  const disk = new DatabaseSync(join(f.dir, "study.db"), { readOnly: true });
  try {
    const row = disk
      .prepare("SELECT state FROM learning_contexts WHERE id=?")
      .get(a.data.learning.id);
    const saved = JSON.parse(row.state);
    assert.equal(saved.question, a.data.learning.question);
    assert.deepEqual(saved.evidence, a.data.sources);
    assert.deepEqual(saved.concepts, a.data.learning.concepts);
    assert.match(saved.teaching_instructions, /懂了/);
  } finally {
    disk.close();
  }
  const own = await f.request("/export");
  requireOK(own);
  assert.equal(own.data.learning_contexts.length, 1);
  assert.equal(own.data.learning_contexts[0].state.id, a.data.learning.id);
  assert.equal(own.data.tutor_sessions[0].state.solution_seen, true);
  const other = await f.request("/export", "GET", undefined, "bob");
  requireOK(other);
  assert.deepEqual(other.data.learning_contexts, []);
  assert.deepEqual(other.data.tutor_sessions, []);
  assert.deepEqual(other.data.messages, []);
});

test("分析后教材重建：转辅导复用旧版证据；旧版失效时在模型调用前拦截", async (t) => {
  let rebuilt = false;
  const f = await learningFixture(t, {
    parser: async ({ output }) =>
      edition(
        output,
        rebuilt ? "新版正文 欧姆定律 U=IR" : "旧版正文 欧姆定律 U=IR",
      ),
  });
  const uploaded = await f.upload();
  await f.documents.drain();
  const job = await f.request("/document-jobs/" + uploaded.id);
  requireOK(job);
  const bookId = job.data.doc_id;
  const oldEdition = job.data.active_edition.edition_id;
  const a = await f.qa({ document_ids: [bookId] });
  requireOK(a);
  assert.ok(a.data.sources.every((s) => s.edition_id === oldEdition));
  rebuilt = true;
  requireOK(
    await f.request("/document-jobs/" + uploaded.id + "/rebuild", "POST", {
      cloudConsent: true,
    }),
  );
  await f.documents.drain();
  assert.notEqual(f.documents.editions.publication(bookId).id, oldEdition);
  const body = {
    action: "start",
    learning_flow: "grounded-v1",
    analysis_id: a.data.learning.id,
    question: a.data.learning.question,
  };
  const transfer = await f.request("/ai/tutor", "POST", body);
  requireOK(transfer);
  assert.deepEqual(transfer.data.sources, a.data.sources);
  assert.equal(f.calls.length, 3);
  const page = await f.request(
    "/knowledge/" + bookId + "/pages/1?edition=" + oldEdition,
  );
  requireOK(page);
  assert.match(page.data.body, /旧版正文/);
  f.db
    .prepare("UPDATE document_editions SET status='failed' WHERE id=?")
    .run(oldEdition);
  assert.equal((await f.request("/ai/tutor", "POST", body)).status, 409);
  assert.equal(f.calls.length, 3);
});
