import test from "node:test";
import assert from "node:assert/strict";
import {
  guidedFixture,
  guidedReply,
  guidedTurn,
  evidenceReply,
  reviewReply,
  cardReply,
  QUESTION,
  ok,
  stages,
  frozen,
} from "./helpers/guided-learning.mjs";
import { GUIDED_FLOW } from "../server/guided-learning.mjs";
import { HttpError } from "../server/security.mjs";
import { png } from "./helpers/document-v2.mjs";
import {
  contextInputLimit,
  estimatedTokens,
} from "../server/conversation-context.mjs";
const callsFor = (f, task) => f.calls.filter((c) => c.input.task === task);

for (const protocol of ["chat", "responses"]) {
  test(`${protocol}：自由发挥先解题复核再 teach，不展示内部整题解答；求助查库做卡且不推进`, async (t) => {
    const f = await guidedFixture(t, { protocol });
    let searches = [];
    const search = f.vectors.search;
    f.vectors.search = async (...args) => {
      searches.push(args);
      return search(...args);
    };
    const a = ok(await f.start());
    assert.deepEqual(stages(f), ["guided-solve", "guided-review", "tutor"]);
    assert.equal(searches.length, 0);
    assert.equal(a.data.answer_mode, "chat");
    assert.equal(a.data.tutor.flow, GUIDED_FLOW);
    assert.equal(a.data.tutor.step_index, 0);
    assert.equal(a.data.tutor.solution_seen, false);
    assert.ok(a.data.tutor.points.every((p) => p.origin === "model"));
    assert.deepEqual(a.data.sources, []);
    assert.doesNotMatch(
      JSON.stringify(a.data),
      /reviewed_solution|conclusion|"work"|knowledge_use|I=2 A/,
    );
    const internal = JSON.parse(
      f.db.prepare("SELECT state FROM tutor_sessions").get().state,
    );
    assert.ok(internal.learning.reviewed_solution.conclusion);
    assert.equal(
      internal.learning.reviewed_solution.steps[0].concept_ids[0],
      a.data.tutor.points[0].id,
    );
    const firstState = frozen(a);
    const b = ok(await f.turn(a, { question: "这个公式我不懂" }));
    assert.deepEqual(stages(f), [
      "guided-solve",
      "guided-review",
      "tutor",
      "guided-evidence",
      "card",
    ]);
    assert.equal(searches.length, 1);
    assert.equal(searches[0][1], a.data.tutor.points[0].title);
    assert.deepEqual(frozen(b), firstState);
    assert.equal(b.data.tutor.revision, 2);
    assert.equal(b.data.tutor.event, "knowledge_card");
    assert.equal(b.data.card.concept_id, a.data.tutor.points[0].id);
    assert.equal(b.data.tutor.points[0].origin, "knowledge");
    assert.equal(b.data.card.sources[0].doc_id, f.bookId);
    assert.ok(b.data.card.key_points.length >= 2);
    for (const key of [
      "definition",
      "plain_explanation",
      "example",
      "problem_connection",
      "common_mistake",
      "quick_check",
    ])
      assert.ok(b.data.card[key]);
    assert.ok(
      b.data.tutor.learning.gaps.every(
        (g) => !g.includes(a.data.tutor.points[0].title),
      ),
    );
    assert.equal(b.data.card.mastery, "not_assessed");
    assert.equal(b.data.tutor.cards.length, 1);
    const history = ok(
      await f.request(`/conversations/${a.data.conversation_id}`),
    );
    assert.equal(history.data.length, 4);
    assert.equal(history.data.at(-1).tutor.cards.length, 1);
    assert.doesNotMatch(
      JSON.stringify(history.data),
      /reviewed_solution|conclusion|"work"|knowledge_use/,
    );
    const rows = f.db
      .prepare("SELECT stage,trace_id FROM ai_call_details ORDER BY rowid")
      .all();
    assert.deepEqual(
      rows.map((r) => r.stage),
      [
        "guided-solve",
        "guided-review",
        "tutor",
        "guided-evidence",
        "knowledge-card",
      ],
    );
    assert.equal(new Set(rows.slice(0, 3).map((r) => r.trace_id)).size, 1);
    assert.equal(rows[3].trace_id, rows[4].trace_id);
    assert.notEqual(rows[0].trace_id, rows[3].trace_id);
    for (const c of f.calls) {
      const max =
        c.body.max_output_tokens ??
        c.body.max_completion_tokens ??
        c.body.max_tokens;
      assert.ok(
        estimatedTokens(c.body.messages || c.body.input) <=
          contextInputLimit({}, max),
      );
    }
    // After a card, the teacher uses actual retrieved sources rather than fabricating a reference.
    const answer = ok(await f.turn(b, { question: "U=6 V，R=3 Ω" }));
    assert.equal(answer.data.tutor.step_index, 1);
    assert.equal(answer.data.tutor.points[0].id, a.data.tutor.points[0].id);
    assert.equal(answer.data.tutor.cards.length, 1);
  });
}
for (const mode of ["knowledge", "mixed"])
  test(`${mode}：首轮解答、复核知识点、原文核对、teach 的顺序固定`, async (t) => {
    const f = await guidedFixture(t);
    const r = ok(await f.start({ mode, document_ids: [f.bookId] }));
    assert.deepEqual(stages(f), [
      "guided-solve",
      "guided-review",
      "guided-evidence",
      "tutor",
    ]);
    assert.equal(r.data.answer_mode, mode);
    assert.equal(r.data.tutor.learning.coverage, "sufficient");
    assert.ok(r.data.tutor.points.every((p) => p.origin === "knowledge"));
    assert.doesNotMatch(
      JSON.stringify(r.data),
      /I=2 A|reviewed_solution|conclusion/,
    );
  });
test("teach 只在实际答对时推进一步，提示、部分作答、错误、自称懂了都不推进", async (t) => {
  const f = await guidedFixture(t, {
    reply: (c) => {
      if (
        c.stage === "tutor" &&
        c.input.state &&
        c.input.learner_input === "懂了"
      )
        return guidedTurn(c.input, { assessment: "correct", step_index: 1 });
      if (c.stage === "tutor" && c.input.learner_input === "只说电压")
        return guidedTurn(c.input, { assessment: "partial" });
      if (c.stage === "tutor" && c.input.learner_input === "单位欧姆是电压")
        return guidedTurn(c.input, { assessment: "incorrect" });
      return guidedReply(c);
    },
  });
  let r = ok(await f.start());
  const q = r.data.tutor.current_question;
  for (const extra of [
    { action: "hint" },
    { question: "只说电压" },
    { question: "单位欧姆是电压" },
    { question: "懂了" },
  ]) {
    r = ok(await f.turn(r, extra));
    assert.equal(r.data.tutor.step_index, 0);
    assert.equal(r.data.tutor.current_question, q);
  }
  assert.equal(r.data.tutor.assessment, "not_evaluated");
  r = ok(await f.turn(r, { question: "U=6 V，R=3 Ω" }));
  assert.equal(r.data.tutor.step_index, 1);
  r = ok(await f.turn(r, { question: "I=2 A" }));
  assert.equal(r.data.tutor.step_index, 2);
  assert.equal(r.data.tutor.status, "completed");
  assert.equal(r.data.tutor.current_question, "");
  const before = f.calls.length;
  assert.equal((await f.turn(r)).status, 409);
  assert.equal(f.calls.length, before);
});
test("知识卡片用自身连续引用编号，辅导的全局编号和知识点ID保持稳定", async (t) => {
  const f = await guidedFixture(t, {
    reply: (c) => {
      const r = guidedReply(c);
      if (c.input.task === "guided-evidence" && c.input.concepts.length === 1)
        r.selections[0].quote =
          "电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。";
      return r;
    },
  });
  const a = ok(await f.start({ mode: "mixed", document_ids: [f.bookId] }));
  const b = ok(
    await f.turn(a, { action: "clarify", question: "符号的含义是什么" }),
  );
  assert.deepEqual(frozen(b), frozen(a));
  assert.equal(b.data.card.sources[0].index, 1);
  assert.deepEqual(b.data.tutor.points[0].source_indices, [2, 1]);
  assert.deepEqual(b.data.tutor.points[1].source_indices, [1]);
  assert.equal(b.data.tutor.points[0].id, a.data.tutor.points[0].id);
  const retry = ok(
    await f.turn(b, { action: "clarify", question: "再解释一下" }),
  );
  assert.equal(retry.data.tutor.cards.length, 1);
  assert.deepEqual(retry.data.tutor.points[0].source_indices, [2, 1]);
  const c = ok(await f.turn(retry, { action: "hint" }));
  assert.match(c.data.content, /\[2\]/);
  assert.deepEqual(
    c.data.sources.map((s) => s.index),
    [1, 2],
  );
});
for (const mode of ["knowledge", "mixed"])
  test(`${mode}：无可用原文不伪造来源；仅知识库停下，混合模式标注模型引导`, async (t) => {
    const f = await guidedFixture(t);
    f.vectors.search = async () => ({
      sources: [],
      retrieval: { engine: "isolated-empty" },
    });
    const r = await f.start({ mode });
    if (mode === "knowledge") {
      assert.equal(r.status, 422);
      assert.equal(f.count("messages"), 0);
      assert.equal(f.count("tutor_sessions"), 0);
    } else {
      ok(r);
      assert.deepEqual(r.data.sources, []);
      assert.equal(r.data.tutor.learning.coverage, "partial");
      assert.equal(r.data.tutor.learning.gaps.length, 2);
    }
    assert.equal(callsFor(f, "guided-evidence").length, 0);
  });
test("有关键词候选但精筛判不相关时不制作卡片，也不改变待答问题或记录", async (t) => {
  const f = await guidedFixture(t, {
    reply: (c) =>
      c.input.task === "guided-evidence"
        ? {
            selections: [],
            support: c.input.concepts.map((p) => ({
              concept_id: p.concept_id,
              source_indices: [],
            })),
          }
        : guidedReply(c),
  });
  const a = ok(await f.start());
  const before = f.db.prepare("SELECT state FROM tutor_sessions").get().state;
  const r = await f.turn(a, { question: "我不懂" });
  assert.equal(r.status, 422);
  assert.match(r.data.error, /未生成无依据/);
  assert.equal(f.calls.at(-1).input.task, "guided-evidence");
  assert.equal(f.count("messages"), 2);
  assert.equal(
    f.db.prepare("SELECT state FROM tutor_sessions").get().state,
    before,
  );
  f.vectors.search = async () => ({ sources: [], retrieval: {} });
  const n = f.calls.length;
  assert.equal((await f.turn(a, { action: "clarify" })).status, 422);
  assert.equal(f.calls.length, n);
});
test("卡片后覆盖缺口同步更新，自由模式的知识点身份可由模型转为有原文依据", async (t) => {
  const f = await guidedFixture(t);
  const a = ok(await f.start());
  const b = ok(await f.turn(a, { question: "我不懂" }));
  assert.equal(b.data.tutor.learning.coverage, "partial");
  assert.equal(b.data.tutor.learning.gaps.length, 1);
  const c = ok(await f.turn(b, { question: "U=6 V，R=3 Ω" }));
  const d = ok(await f.turn(c, { action: "clarify" }));
  assert.equal(d.data.tutor.learning.coverage, "sufficient");
  assert.deepEqual(d.data.tutor.learning.gaps, []);
  assert.equal(d.data.tutor.cards.length, 2);
  assert.equal(d.data.tutor.step_index, 1);
});
test("首轮缺条件、非法映射及上游失败不创建半成品会话，释放锁后可直接重试", async (t) => {
  let failure = "solve";
  const f = await guidedFixture(t, {
    reply: (c) => {
      if (failure === "solve" && c.input.task === "guided-solve")
        return { status: "needs_input", issues: ["请给出电阻数值"] };
      if (failure === "review" && c.input.task === "guided-review") {
        const r = reviewReply();
        r.steps[1].concept_keys = ["不存在"];
        return r;
      }
      if (failure === "upstream" && c.stage === "tutor")
        throw new HttpError(503, "隔离测试上游暂不可用");
      return guidedReply(c);
    },
  });
  for (const [phase, status] of [
    ["solve", 422],
    ["review", 502],
    ["upstream", 503],
  ]) {
    failure = phase;
    assert.equal((await f.start()).status, status);
    assert.equal(f.count("messages"), 0);
    assert.equal(f.count("conversations"), 0);
    assert.equal(f.count("tutor_sessions"), 0);
  }
  failure = "";
  ok(await f.start());
  assert.equal(f.count("messages"), 2);
});
test("卡片输出无引用被拒绝，原会话逐字保留；重试成功后仍只存一张卡", async (t) => {
  let bad = true;
  const f = await guidedFixture(t, {
    reply: (c) =>
      c.stage === "card" && bad
        ? { ...cardReply(), definition: "电压是物理量，但这句没有引用。" }
        : guidedReply(c),
  });
  const a = ok(await f.start());
  const before = f.db.prepare("SELECT state FROM tutor_sessions").get().state;
  assert.equal((await f.turn(a, { question: "我不懂" })).status, 502);
  assert.equal(
    f.db.prepare("SELECT state FROM tutor_sessions").get().state,
    before,
  );
  assert.equal(f.count("messages"), 2);
  bad = false;
  const b = ok(await f.turn(a, { question: "我不懂" }));
  assert.equal(b.data.tutor.cards.length, 1);
  assert.equal(f.count("messages"), 4);
});
test("越权、旧版本、改模式、改检索范围、教材变化在模型调用前拒绝", async (t) => {
  const f = await guidedFixture(t);
  const a = ok(await f.start({ document_ids: [f.bookId] }));
  const n = f.calls.length;
  for (const [data, uid, status] of [
    [{}, "bob", 404],
    [{ revision: 0 }, "alice", 409],
    [{ mode: "mixed" }, "alice", 400],
    [{ document_ids: [f.bookId] }, "alice", 400],
    [{ retrieval_query: "欧姆定律" }, "alice", 400],
  ])
    assert.equal(
      (await f.turn(a, { action: "clarify", ...data }, uid)).status,
      status,
    );
  assert.equal(f.calls.length, n);
  f.db
    .prepare("UPDATE knowledge SET body=body || ? WHERE id=?")
    .run("正文在测试期间更改", f.bookId);
  assert.equal((await f.turn(a, { action: "clarify" })).status, 409);
  assert.equal(f.calls.length, n);
  assert.equal(f.count("messages"), 2);
});
test("教材在检索或生成期间变更，不保存混合版本的卡片", async (t) => {
  const f = await guidedFixture(t, {
    reply: (c, n, base) => {
      const r = guidedReply(c);
      if (c.stage === "card")
        base.db
          .prepare("UPDATE knowledge SET body=body || ? WHERE id=?")
          .run(
            "生成时发生变化",
            base.db
              .prepare("SELECT id FROM knowledge WHERE user_id='alice' LIMIT 1")
              .get().id,
          );
      return r;
    },
  });
  const a = ok(await f.start());
  assert.equal((await f.turn(a, { question: "我不懂" })).status, 409);
  assert.equal(f.count("messages"), 2);
  assert.equal(
    JSON.parse(f.db.prepare("SELECT state FROM tutor_sessions").get().state)
      .revision,
    1,
  );
});
test("自由发挥的资料附件限定求助范围，不触发首轮查库；外书候选被滤除", async (t) => {
  const f = await guidedFixture(t);
  const foreign = await f.request("/knowledge", "POST", {
    title: "外书",
    body: "另一份欧姆定律 U=IR 合成材料",
  });
  const attachment = await f.request("/chat-attachments", "POST", {
    kind: "document",
    doc_id: f.bookId,
  });
  assert.equal(attachment.status, 201);
  const raw = f.vectors.search;
  let scopes = [];
  f.vectors.search = async (...args) => {
    scopes.push(args[3]);
    const found = await raw(...args);
    return {
      ...found,
      sources: [
        {
          doc_id: foreign.data.id,
          chunk_id: "wrong",
          content: "外书不应被选入",
        },
        ...found.sources,
      ],
    };
  };
  assert.equal(
    (
      await f.start({
        attachment_ids: [attachment.data.id],
        document_ids: [f.bookId],
      })
    ).status,
    400,
  );
  const a = ok(await f.start({ attachment_ids: [attachment.data.id] }));
  assert.equal(scopes.length, 0);
  assert.equal(a.data.answer_mode, "chat");
  const b = ok(await f.turn(a, { question: "我不懂" }));
  assert.ok(
    scopes.every((s) => s.mode === "single" && s.documentIds[0] === f.bookId),
  );
  assert.ok(b.data.card.sources.every((s) => s.doc_id === f.bookId));
  const stored = f.db
    .prepare(
      "SELECT a.conversation_id,m.message_id FROM chat_attachments a JOIN message_attachments m ON m.attachment_id=a.id WHERE a.id=?",
    )
    .get(attachment.data.id);
  assert.equal(stored.conversation_id, a.data.conversation_id);
  assert.ok(stored.message_id);
});
test("auto 仅锁一本资料，显式 library 的多个知识点可分别检索多本，compare 不缩小范围", async (t) => {
  for (const mode of ["auto", "library", "compare"])
    await t.test(mode, async (t) => {
      const f = await guidedFixture(t);
      const other = await f.request("/knowledge", "POST", {
        title: "另一本电路教材",
        body: "欧姆定律 U=IR，电压单位为 V，电阻单位为 Ω。",
      });
      const scopes = [];
      const raw = f.vectors.search;
      let query = 0;
      f.vectors.search = async (uid, q, limit, scope) => {
        scopes.push(scope);
        query++;
        if (mode === "auto" && query === 1)
          return raw(uid, q, limit, {
            mode: "single",
            documentIds: [f.bookId],
          });
        return raw(uid, q, limit, scope);
      };
      const a = ok(
        await f.start({
          mode: "mixed",
          retrieval_mode: mode,
          ...(mode === "compare"
            ? { document_ids: [f.bookId, other.data.id] }
            : {}),
        }),
      );
      assert.equal(scopes.length, 2);
      if (mode === "auto") {
        assert.equal(scopes[1].mode, "single");
        assert.deepEqual(scopes[1].documentIds, [f.bookId]);
      }
      if (mode === "library")
        assert.ok(scopes.every((s) => s.mode === "library"));
      if (mode === "compare")
        assert.ok(
          scopes.every(
            (s) => s.mode === "compare" && s.documentIds.length === 2,
          ),
        );
      assert.equal(a.data.tutor.step_index, 0);
    });
});
test("补充教材关键词仅参与知识点检索，不把学生短作答作为后续查询", async (t) => {
  const f = await guidedFixture(t);
  const raw = f.vectors.search;
  const queries = [];
  f.vectors.search = async (uid, q, ...rest) => {
    queries.push(q);
    return raw(uid, q, ...rest);
  };
  const a = ok(
    await f.start({
      mode: "mixed",
      document_ids: [f.bookId],
      retrieval_query: "欧姆定律",
    }),
  );
  assert.ok(queries.every((q) => q.endsWith(" 欧姆定律")));
  const n = queries.length;
  ok(await f.turn(a, { question: "我的计算思路" }));
  assert.equal(queries.length, n);
});
test("旧 chat/tutor 不接收 v3 会话，v3 也不覆写旧辅导；旧协议仍能续答", async (t) => {
  const f = await guidedFixture(t);
  const a = ok(await f.start());
  assert.equal(
    (
      await f.request("/ai/chat", "POST", {
        conversation_id: a.data.conversation_id,
        question: "直接答案",
        mode: "chat",
      })
    ).status,
    409,
  );
  assert.equal((await f.legacyTurn(a)).status, 409);
  const legacy = ok(await f.legacyStart({ learning_flow: "model-led-v2" }));
  assert.equal((await f.turn(legacy)).status, 409);
  ok(await f.legacyTurn(legacy, { question: "我的思路" }));
  const n = f.calls.length;
  assert.equal((await f.start({ learning_flow: "model-led-v2" })).status, 400);
  assert.equal(f.calls.length, n);
});
for (const protocol of ["chat", "responses"])
  test(`${protocol}：图片须同意且只传内部解题和复核，输出流不含内部正文`, async (t) => {
    const f = await guidedFixture(t, { protocol });
    const upload = await f.request("/chat-attachments", "POST", {
      kind: "image",
      filename: "合成题图.png",
      base64: png().toString("base64"),
    });
    assert.equal(upload.status, 201);
    const input = { attachment_ids: [upload.data.id] };
    assert.equal((await f.start(input)).status, 412);
    assert.equal(f.calls.length, 0);
    const r = ok(
      await f.start(
        { ...input, imageConsent: true, visionConfirmed: true },
        "alice",
        { Accept: "application/x-ndjson" },
      ),
    );
    const events = r.data
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(events.some((e) => e.type === "progress"));
    assert.ok(events.some((e) => e.type === "result"));
    assert.ok(!events.some((e) => e.type === "delta"));
    assert.doesNotMatch(
      r.data.toString("utf8"),
      /reviewed_solution|conclusion|I=2 A/,
    );
    const images = (c) =>
      JSON.stringify(c.body).includes("data:image/png;base64,");
    assert.equal(images(f.calls[0]), true);
    assert.equal(images(f.calls[1]), true);
    assert.equal(images(f.calls[2]), false);
    const saved = events.find((e) => e.type === "result").data;
    assert.equal(
      f.db
        .prepare("SELECT conversation_id FROM chat_attachments WHERE id=?")
        .get(upload.data.id).conversation_id,
      saved.conversation_id,
    );
  });
test("同会话并发请求只保留一轮，旧revision被拒绝且不多调用模型", async (t) => {
  let release, enter;
  const entered = new Promise((r) => (enter = r));
  const wait = new Promise((r) => (release = r));
  let hold = false;
  const f = await guidedFixture(t, {
    reply: async (c) => {
      if (hold && c.stage === "tutor") {
        enter();
        await wait;
      }
      return guidedReply(c);
    },
  });
  const a = ok(await f.start());
  hold = true;
  const first = f.turn(a, { action: "hint" });
  await entered;
  const second = await f.turn(a, { action: "hint" });
  assert.equal(second.status, 409);
  release();
  const b = ok(await first);
  assert.equal(b.data.tutor.revision, 2);
  assert.equal(f.count("messages"), 4);
  const n = f.calls.length;
  assert.equal((await f.turn(a, { action: "hint" })).status, 409);
  assert.equal(f.calls.length, n);
});
test("取消内部阶段不创建会话，所有调用共用取消信号且锁释放后可重试", async (t) => {
  let enter;
  const entered = new Promise((r) => (enter = r));
  let hold = true;
  const f = await guidedFixture(t, {
    reply: async (c) => {
      if (hold) {
        enter();
        await new Promise((r) =>
          c.options.signal.addEventListener("abort", r, { once: true }),
        );
        c.options.signal.throwIfAborted();
      }
      return guidedReply(c);
    },
  });
  const controller = new AbortController();
  const r = await fetch(f.base + "/api/ai/learn", {
    method: "POST",
    headers: {
      Cookie: "study_session=alice",
      "Content-Type": "application/json",
      "X-Study-CSRF": "1",
      Origin: "http://localhost:3200",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify({
      mode: "chat",
      learning_flow: GUIDED_FLOW,
      question: QUESTION,
    }),
    signal: controller.signal,
  });
  const consumed = r.text().catch(() => "aborted");
  await entered;
  controller.abort();
  await consumed;
  for (
    let i = 0;
    i < 100 &&
    f.db.prepare("SELECT outcome FROM ai_call_details LIMIT 1").get()
      ?.outcome === "started";
    i++
  )
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("tutor_sessions"), 0);
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.calls[0].options.signal.aborted, true);
  hold = false;
  ok(await f.start());
});

for (const mode of ["chat", "mixed"])
  test(`${mode}：卡片后自称懂了不推进，原提问与讲解引用仍有效`, async (t) => {
    const f = await guidedFixture(t, {
      reply: (c) => {
        if (
          c.stage === "tutor" &&
          c.input.state &&
          c.input.learner_input === "懂了"
        )
          return guidedTurn(c.input, { assessment: "correct", step_index: 1 });
        const r = guidedReply(c);
        if (c.input.task === "guided-evidence" && c.input.concepts.length === 1)
          r.selections[0].quote =
            "电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。";
        if (c.stage === "tutor" && !c.input.state && mode === "mixed")
          r.question += "[1]";
        return r;
      },
    });
    const a = ok(
      await f.start({
        mode,
        ...(mode === "mixed" ? { document_ids: [f.bookId] } : {}),
      }),
    );
    const b = ok(
      await f.turn(a, { action: "clarify", question: "这个符号我不懂" }),
    );
    assert.deepEqual(frozen(b), frozen(a));
    const c = ok(await f.turn(b, { question: "懂了" }));
    assert.equal(c.data.tutor.step_index, 0);
    assert.equal(c.data.tutor.assessment, "not_evaluated");
    assert.equal(c.data.tutor.current_question, a.data.tutor.current_question);
    assert.deepEqual(c.data.tutor.current_lesson, a.data.tutor.current_lesson);
    const hint = ok(await f.turn(c, { action: "hint" }));
    assert.equal(
      hint.data.tutor.current_question,
      a.data.tutor.current_question,
    );
    assert.equal(hint.data.tutor.step_index, 0);
    assert.match(hint.data.content, /\[\d+\]/);
    const d = ok(await f.turn(hint, { question: "U=6 V，R=3 Ω" }));
    assert.equal(d.data.tutor.step_index, 1);
    assert.equal(d.data.tutor.cards.length, 1);
  });
