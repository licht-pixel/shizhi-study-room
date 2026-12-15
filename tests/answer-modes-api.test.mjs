import test from "node:test";
import assert from "node:assert/strict";
import {
  learningFixture,
  learningResult,
  learningReply,
  problemPlanResult,
  sourceAnswerResult,
  groundedTurn,
} from "./helpers/learning.mjs";
import { png } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";
const flow = "model-led-v2";
const ok = (r) => assert.equal(r.status, 200, JSON.stringify(r.data));
const qa = (f, extra = {}, ...args) =>
  f.qa({ learning_flow: flow, ...extra }, ...args);
const stages = (f) => f.calls.map((c) => c.stage);
const system = (c) => (c.body.messages || c.body.input)[0].content;
const noEvidence = (c) =>
  c.stage === "analysis"
    ? learningResult(c.input, {
        coverage: "insufficient",
        gaps: ["只有表面同词，与电流计算无关"],
        selections: [],
        concepts: [],
      })
    : learningReply(c);

for (const protocol of ["chat", "responses"]) {
  test(`${protocol} 自由发挥：普通提问只调用模型一次、完全不检索知识库`, async (t) => {
    const f = await learningFixture(t, { protocol });
    f.vectors.search = () => {
      throw Error("自由发挥发生了检索");
    };
    const r = await qa(f, {
      mode: "chat",
      question: "请解释这个概念",
      document_ids: undefined,
      retrieval_mode: undefined,
    });
    ok(r);
    assert.deepEqual(stages(f), ["answer"]);
    assert.equal(r.data.answer_mode, "chat");
    assert.equal(r.data.learning, null);
    assert.deepEqual(r.data.sources, []);
    assert.match(system(f.calls[0]), /不检索个人知识库/);
    assert.equal(f.count("ai_usage"), 1);
  });

  test(`${protocol} 先理解图题→按概念检索→原图精筛→标注出处回答，转辅导复用证据`, async (t) => {
    const f = await learningFixture(t, { protocol });
    const order = [];
    const search = f.vectors.search;
    f.vectors.search = async (...args) => {
      order.push({ before: stages(f), query: args[1], scope: args[3] });
      return search(...args);
    };
    const image = await f.request("/chat-attachments", "POST", {
      kind: "image",
      filename: "图题.png",
      base64: png().toString("base64"),
    });
    assert.equal(image.status, 201);
    const r = await qa(f, {
      question: "电流是多少？图中只写着 6，请结合电路图理解",
      attachment_ids: [image.data.id],
      imageConsent: true,
      visionConfirmed: true,
    });
    ok(r);
    assert.deepEqual(stages(f), ["plan", "analysis", "solution-draft", "solution-review", "answer"]);
    assert.equal(order.length, 1);
    assert.equal(order[0].query, "欧姆定律");
    assert.deepEqual(order[0].before, ["plan"]);
    for (const c of f.calls) {
      const parts = (c.body.messages || c.body.input).at(-1).content;
      if (["plan", "analysis", "solution-review"].includes(c.stage)) {
        assert.equal(parts.length, 2, `${c.stage} must inspect the original image`);
        assert.equal(
          parts[1].type,
          protocol === "chat" ? "image_url" : "input_image",
        );
        assert.match(
          protocol === "chat" ? parts[1].image_url.url : parts[1].image_url,
          /^data:image\/png;base64,/,
        );
      } else {
        assert.equal(typeof parts, "string", `${c.stage} must not resend the image`);
        assert.doesNotMatch(parts, /data:image\//);
      }
    }
    const finalPrompt = (f.calls.at(-1).body.messages || f.calls.at(-1).body.input).at(-1).content;
    assert.doesNotMatch(finalPrompt, /material_sources|card_seeds/);
    const recent = await f.request("/ai/usage/recent");
    ok(recent);
    assert.deepEqual(recent.data.map((row) => row.stage),
      ["answer", "solution-review", "solution-draft", "analysis", "plan"]);
    assert.equal(new Set(recent.data.map((row) => row.trace_id)).size, 1);
    assert.ok(recent.data.every((row) => row.protocol === protocol && row.outcome === "completed"));
    assert.ok(recent.data.every((row) => row.input_tokens === 10 && row.output_tokens === 20));
    assert.equal(r.data.answer_mode, "knowledge");
    assert.match(r.data.content, /教材依据/);
    assert.match(r.data.content, /基于教材的推导/);
    assert.doesNotMatch(r.data.content, /大模型补充/);
    assert.equal(r.data.learning.flow, flow);
    assert.equal(r.data.learning.can_tutor, true);
    assert.equal(r.data.learning.source_sections.length, 3);
    assert.equal(f.count("ai_usage"), 5);
    const history = await f.request("/conversations/" + r.data.conversation_id);
    assert.deepEqual(history.data.at(-1).learning, r.data.learning);
    const searches = order.length;
    const transfer = await f.request("/ai/tutor", "POST", {
      learning_flow: flow,
      analysis_id: r.data.learning.id,
      action: "start",
    });
    ok(transfer);
    assert.notEqual(transfer.data.conversation_id, r.data.conversation_id);
    assert.equal(transfer.data.tutor.solution_seen, true);
    assert.equal(
      transfer.data.tutor.document_title,
      "合成电路教材（隔离测试）",
    );
    assert.deepEqual(transfer.data.sources, r.data.sources);
    assert.equal(order.length, searches);
    assert.equal(f.count("ai_usage"), 6);
  });
}

test("混合模式：三种来源分段并持久化，不把模型补充当教材引用", async (t) => {
  const f = await learningFixture(t);
  const r = await qa(f, { mode: "mixed", learning_flow: undefined });
  ok(r);
  assert.deepEqual(stages(f), ["plan", "analysis", "solution-draft", "solution-review", "answer"]);
  assert.deepEqual(
    r.data.learning.source_sections.map((s) => s.origin),
    ["knowledge", "derived", "derived", "model"],
  );
  assert.match(r.data.content, /大模型补充（非教材原文）/);
  assert.doesNotMatch(
    r.data.content.split("**大模型补充（非教材原文）**")[1],
    /\[\d+\]/,
  );
  assert.equal(r.data.learning.can_tutor, true);
  assert.deepEqual(
    (await f.request("/conversations/" + r.data.conversation_id)).data.at(-1)
      .learning,
    r.data.learning,
  );
});

test("混合模式保存具体材料出处与教材卡片种子，模型补充不混入卡片依据", async (t) => {
  const f = await learningFixture(t);
  const r = await qa(f, { mode: "mixed" });
  ok(r);
  const learning = r.data.learning;
  assert.equal(learning.material_sources.length, r.data.sources.length);
  for (const material of learning.material_sources) {
    const source = r.data.sources.find((s) => s.evidence_id === material.id);
    assert.equal(material.title, source.title);
    assert.equal(material.doc_id, f.bookId);
    assert.equal(material.excerpt, source.content);
    assert.equal(
      material.page_number,
      source.page_number ?? source.page ?? null,
    );
    assert.equal(material.edition_id, source.edition_id || null);
  }
  assert.deepEqual(learning.source_trace, {
    model_name: "fixture-grounded",
    external_search_performed: false,
    external_materials: [],
    has_model_supplement: true,
    model_materials_verified: false,
  });
  assert.match(r.data.content, /未检索外部材料.*具体材料出处未核验/);
  assert.equal(learning.card_seeds.length, learning.concepts.length);
  for (const seed of learning.card_seeds) {
    const concept = learning.concepts.find((p) => p.id === seed.concept_id);
    assert.deepEqual(seed.evidence_ids, concept.evidence_ids);
    assert.deepEqual(seed.material_source_ids, concept.evidence_ids);
    assert.deepEqual(seed.prerequisite_ids, concept.prerequisite_ids);
    assert.equal(seed.status, "seed_only");
    assert.equal(seed.mastery, "not_assessed");
    assert.equal(seed.source_scope, "knowledge_only");
    assert.ok(
      seed.related_section_indices.every(
        (i) => learning.source_sections[i - 1].origin !== "model",
      ),
    );
  }
  assert.deepEqual(
    (await f.request("/conversations/" + r.data.conversation_id)).data.at(-1)
      .learning,
    learning,
  );
  assert.equal(
    f.count("ai_usage"),
    5,
    "provenance and card seeds require no extra model call beyond solution review",
  );
});

test("混合普通提问可以不查教材，两次调用，来源始终为模型补充", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "plan"
        ? problemPlanResult({ queries: [] })
        : learningReply(c),
  });
  f.vectors.search = () => {
    throw Error("规划无需查教材却检索了");
  };
  const r = await qa(f, { mode: "mixed", question: "帮我整理思路" });
  ok(r);
  assert.deepEqual(stages(f), ["plan", "answer"]);
  assert.deepEqual(r.data.sources, []);
  assert.deepEqual(r.data.learning.card_seeds, []);
  assert.deepEqual(r.data.learning.material_sources, []);
  assert.equal(r.data.learning.can_tutor, false);
  assert.deepEqual(
    r.data.learning.source_sections.map((s) => s.origin),
    ["model", "model"],
  );
  assert.match(r.data.content, /本轮未检索教材/);
  assert.deepEqual(r.data.learning.gaps, []);
});

for (const mode of ["knowledge", "mixed"])
  test(`${mode} 未命中：严格模式不解无依据题，混合模式保留明确标注的模型回答；历史保留模式`, async (t) => {
    const f = await learningFixture(t, {
      reply: (c) =>
        c.stage === "plan"
          ? problemPlanResult({
              queries: ["量子隧穿"],
              uncertainties: ["图中节点尚未确认"],
            })
          : learningReply(c),
    });
    const r = await qa(f, { mode });
    ok(r);
    assert.deepEqual(
      stages(f),
      mode === "mixed" ? ["plan", "answer"] : ["plan"],
    );
    assert.deepEqual(r.data.sources, []);
    assert.equal(r.data.learning.answer_mode, mode);
    assert.equal(r.data.learning.can_tutor, false);
    assert.match(r.data.content, /没有找到.*教材依据/);
    assert.equal(f.count("ai_usage"), mode === "mixed" ? 2 : 1);
    const h = await f.request("/conversations/" + r.data.conversation_id);
    assert.equal(h.data.at(-1).learning.answer_mode, mode);
    const transfer = await f.request("/ai/tutor", "POST", {
      learning_flow: flow,
      analysis_id: r.data.learning.id,
    });
    assert.equal(transfer.status, 400);
  });

for (const mode of ["knowledge", "mixed"])
  test(`${mode} 命中但精筛判无关：不把关键词碰巧匹配的片段当作依据`, async (t) => {
    const f = await learningFixture(t, { reply: noEvidence });
    const r = await qa(f, { mode });
    assert.equal(
      r.status,
      mode === "mixed" ? 200 : 422,
      JSON.stringify(r.data),
    );
    assert.deepEqual(
      stages(f),
      mode === "mixed" ? ["plan", "analysis", "answer"] : ["plan", "analysis"],
    );
    assert.equal(f.count("ai_usage"), f.calls.length);
    if (mode === "mixed") {
      assert.deepEqual(r.data.sources, []);
      assert.deepEqual(r.data.learning.concepts, []);
      assert.match(r.data.content, /未经教材核对/);
    } else assert.equal(f.count("messages"), 0);
  });

for (const mode of ["mixed", "knowledge"])
test(`${mode} 只覆盖部分教材：保留缺口，不越过教材辅导门槛`, async (t) => {
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "analysis"
        ? learningResult(c.input, {
            coverage: "partial",
            gaps: ["教材未覆盖图形的额外条件"],
          })
        : learningReply(c),
  });
  const r = await qa(f, { mode });
  ok(r);
  assert.equal(r.data.learning.coverage, "partial");
  assert.equal(r.data.learning.can_tutor, false);
  const rejected = await f.request("/ai/tutor", "POST", {
    learning_flow: flow,
    analysis_id: r.data.learning.id,
  });
  assert.equal(rejected.status, 400);
  assert.equal(f.calls.length, 3);
});

test("严格模式不接受模型补充分段：不保存、不流出未经校验正文", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "answer"
        ? sourceAnswerResult({ mixed: true })
        : learningReply(c),
  });
  const r = await qa(f, {}, "alice", { Accept: "application/x-ndjson" });
  const events = r.data.toString().trim().split("\n").map(JSON.parse);
  assert.equal(events.filter((e) => e.type === "error").length, 1);
  assert.equal(
    events.filter((e) => e.type === "delta" || e.type === "result").length,
    0,
  );
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("ai_usage"), 5);
});

test("混合流式：计划、精筛及来源JSON不泄漏，只输出验证后的Markdown", async (t) => {
  const f = await learningFixture(t);
  const r = await qa(f, { mode: "mixed" }, "alice", {
    Accept: "application/x-ndjson",
  });
  const events = r.data.toString().trim().split("\n").map(JSON.parse);
  assert.ok(
    events.some((e) => e.type === "progress" && /理解题意/.test(e.message)),
  );
  assert.equal(events.filter((e) => e.type === "result").length, 1);
  assert.equal(events.filter((e) => e.type === "delta").length, 1);
  assert.doesNotMatch(
    events
      .filter((e) => e.type === "delta")
      .map((e) => e.text)
      .join(""),
    /"sections"|solution_outline|"selections"/,
  );
  assert.equal(f.count("messages"), 2);
  assert.equal(f.count("learning_contexts"), 1);
});

test("自动范围先锁命中教材，后续概念查询不跨书扩大；至多两次检索", async (t) => {
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "plan"
        ? problemPlanResult({ queries: ["欧姆定律", "基尔霍夫"] })
        : learningReply(c),
  });
  await f.request("/knowledge", "POST", {
    title: "另一教材",
    body: "基尔霍夫定律 节点电流 支路",
  });
  const scopes = [];
  const search = f.vectors.search;
  f.vectors.search = async (...args) => {
    scopes.push(args[3]);
    return search(...args);
  };
  const r = await qa(f, { document_ids: undefined, retrieval_mode: "auto" });
  ok(r);
  assert.deepEqual(scopes, [
    { mode: "auto", documentIds: [] },
    { mode: "single", documentIds: [f.bookId] },
  ]);
  assert.ok(r.data.sources.every((s) => s.doc_id === f.bookId));
  assert.deepEqual(r.data.retrieval.planned_queries, ["欧姆定律", "基尔霍夫"]);
  assert.equal(f.calls.length, 5);
});

test("混合多教材允许明确缺少一本，严格模式拒绝冒称跨书比较", async (t) => {
  const f = await learningFixture(t);
  const other = await f.request("/knowledge", "POST", {
    title: "另一版",
    body: "欧姆定律 I=U/R 电压与电流的关系",
  });
  const extra = {
    document_ids: [f.bookId, other.data.id],
    retrieval_mode: "compare",
  };
  const mixed = await qa(f, { ...extra, mode: "mixed" });
  ok(mixed);
  assert.equal(mixed.data.sources.length, 1);
  assert.equal(mixed.data.retrieval.missing_document_ids.length, 1);
  assert.equal(mixed.data.learning.can_tutor, false);
  assert.equal((await qa(f, extra)).status, 422);
  assert.equal(f.count("conversations"), 1);
});

for (const stage of ["plan", "analysis", "solution-draft", "solution-review", "answer"])
  test(`${stage} 出错：实际调用入账、无半成品、请求锁释放后可重试`, async (t) => {
    let fail = true;
    const f = await learningFixture(t, {
      reply: (c) => {
        if (fail && c.stage === stage) throw new HttpError(502, "stub failure");
        return learningReply(c);
      },
    });
    const r = await qa(f, { mode: "mixed" });
    assert.equal(r.status, 502);
    const spent = ["plan", "analysis", "solution-draft", "solution-review", "answer"].indexOf(stage) + 1;
    assert.equal(f.count("ai_usage"), spent);
    assert.equal(f.count("messages"), 0);
    fail = false;
    ok(await qa(f, { mode: "mixed" }));
    assert.equal(f.count("ai_usage"), spent + 5);
  });

for (const stage of ["plan", "solution-draft", "solution-review", "answer"])
  test(`${stage} 教材在模型处理期间更新：不输出旧证据、不写会话`, async (t) => {
    const f = await learningFixture(t, {
      reply: (c, n, env) => {
        if (c.stage === stage)
          env.db
            .prepare(
              "UPDATE knowledge SET body=body||'新的正文' WHERE user_id='alice'",
            )
            .run();
        return learningReply(c);
      },
    });
    const r = await qa(f, { mode: "mixed" }, "alice", {
      Accept: "application/x-ndjson",
    });
    const events = r.data.toString().trim().split("\n").map(JSON.parse);
    assert.equal(events.filter((e) => e.type === "error").length, 1);
    assert.equal(
      events.filter((e) => ["delta", "result"].includes(e.type)).length,
      0,
    );
    assert.equal(f.count("messages"), 0);
  });

test("跨用户范围在模型调用前拒绝，精筛前发现旧片段也拒绝", async (t) => {
  const f = await learningFixture(t);
  const foreign = await qa(f, {}, "bob");
  assert.equal(foreign.status, 404);
  assert.equal(f.calls.length, 0);
  const search = f.vectors.search;
  f.vectors.search = async (...args) => {
    const r = await search(...args);
    f.db
      .prepare("UPDATE chunks SET content='已变更' WHERE doc_id=?")
      .run(f.bookId);
    return r;
  };
  assert.equal((await qa(f)).status, 409);
  assert.deepEqual(stages(f), ["plan"]);
  assert.equal(f.count("messages"), 0);
});

test("v2 预算在计划后耗尽：不发精筛/最终请求，不保存未完成回答", async (t) => {
  const f = await learningFixture(t);
  const limit = (await f.request("/ai/budget")).data.limit;
  const put = f.db.prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?)");
  for (let i = 0; i < limit - 1; i++)
    put.run("prior-" + i, "alice", "stub", 1, 1, 1, new Date().toISOString());
  assert.equal((await qa(f)).status, 429);
  assert.deepEqual(stages(f), ["plan"]);
  assert.equal(f.count("ai_usage"), limit);
  assert.equal(f.count("messages"), 0);
});

test("v2 畸形计划立即终止，不检索、不保存、不自动多轮重试", async (t) => {
  const f = await learningFixture(t, { reply: () => "这不是JSON" });
  f.vectors.search = () => {
    throw Error("畸形计划之后发生检索");
  };
  assert.equal((await qa(f)).status, 502);
  assert.equal(f.calls.length, 1);
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.count("messages"), 0);
});

test("v2 辅导直达仍逐步推进：懂了不算答对，只复用本题固定证据", async (t) => {
  let correct = false;
  const f = await learningFixture(t, {
    reply: (c) =>
      c.stage === "tutor" && c.input.state && correct
        ? groundedTurn(c.input, {
            assessment: "correct",
            step_index: c.input.state.step_index + 1,
            question: "请代入公式",
          })
        : learningReply(c),
  });
  let r = await f.start({ learning_flow: flow });
  ok(r);
  assert.deepEqual(stages(f), ["plan", "analysis", "solution-draft", "solution-review", "tutor"]);
  const source = r.data.sources;
  correct = true;
  r = await f.turn(r, { question: "懂了", learning_flow: flow });
  ok(r);
  assert.equal(r.data.tutor.step_index, 0);
  assert.deepEqual(r.data.sources, source);
  r = await f.turn(r, { question: "U=6 V、R=3 Ω", learning_flow: flow });
  ok(r);
  assert.equal(r.data.tutor.step_index, 1);
  assert.equal(f.calls.filter((c) => c.stage === "plan").length, 1);
});

test("v2 资料附件遵循显式模式，拒绝自由模式静默改成知识库", async (t) => {
  const f = await learningFixture(t);
  const a = await f.request("/chat-attachments", "POST", {
    kind: "document",
    doc_id: f.bookId,
  });
  assert.equal(a.status, 201);
  const extra = {
    attachment_ids: [a.data.id],
    document_ids: undefined,
    retrieval_mode: undefined,
  };
  assert.equal((await qa(f, { ...extra, mode: "chat" })).status, 400);
  assert.equal(f.calls.length, 0);
  const r = await qa(f, { ...extra, mode: "mixed" });
  ok(r);
  assert.equal(r.data.answer_mode, "mixed");
  assert.ok(r.data.sources.every((s) => s.doc_id === f.bookId));
});

test("v2 原图仍须双方确认，不确认不会发计划或检索请求", async (t) => {
  const f = await learningFixture(t);
  const a = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "题图.png",
    base64: png().toString("base64"),
  });
  assert.equal(
    (await qa(f, { mode: "mixed", attachment_ids: [a.data.id] })).status,
    412,
  );
  assert.equal(f.calls.length, 0);
});

test("v2 断开计划请求：共用取消信号，已发调用入账，无会话", async (t) => {
  let enter;
  const entered = new Promise((r) => (enter = r));
  const f = await learningFixture(t, {
    reply: async (c) => {
      enter();
      await new Promise((r) =>
        c.options.signal.addEventListener("abort", r, { once: true }),
      );
      return learningReply(c);
    },
  });
  const controller = new AbortController();
  const r = await fetch(f.base + "/api/ai/chat", {
    method: "POST",
    headers: {
      Cookie: "study_session=alice",
      "Content-Type": "application/json",
      "X-Study-CSRF": "1",
      Origin: "http://localhost:3200",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify({
      mode: "mixed",
      learning_flow: flow,
      question: "欧姆定律",
      document_ids: [f.bookId],
    }),
    signal: controller.signal,
  });
  const consume = r.text().catch(() => "aborted");
  await entered;
  controller.abort();
  await consume;
  for (let i = 0; i < 100 && !f.count("ai_usage"); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.count("ai_usage"), 1);
  assert.equal(f.count("messages"), 0);
  assert.deepEqual(stages(f), ["plan"]);
});
