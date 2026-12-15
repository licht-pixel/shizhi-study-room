import test from "node:test";
import assert from "node:assert/strict";
import { learningFixture, learningReply } from "./helpers/learning.mjs";
import { HttpError } from "../server/security.mjs";

const cardReply = (change = {}) => ({
  definition: "电压、电阻与电流分别用 U、R、I 表示，教材给出 U=IR。[1]",
  plain_explanation: "先把题中的符号和单位对应起来，再想它们怎样关联。[1]",
  key_points: ["U 的单位是伏特 V。[1]", "R 的单位是欧姆 Ω，I 的单位是安培 A。[1]"],
  example: "自拟练习：给出 U=12 V 和 R=4 Ω，先把 U 标为电压、R 标为电阻，再将数值与 V、Ω 对应，得到电压为十二伏、电阻为四欧姆。[1]",
  problem_connection: "本题先对应 U=6 V、R=3 Ω 与待求量 I；核对同一电阻及单位后，可由 U=IR 变形求电流。[1]",
  common_mistake: "不要将伏特当作电阻的单位。",
  quick_check: "本题的哪个符号代表电阻？它的单位是什么？",
  ...change,
});
const reply = (call) => call.stage === "card" ? cardReply() : learningReply(call);
const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
};
const initial = (f) => f.start({ learning_flow: "model-led-v2" });
const frozen = (r) => ({
  step_index: r.data.tutor.step_index,
  assessment: r.data.tutor.assessment,
  current_question: r.data.tutor.current_question,
  points: r.data.tutor.points,
  current_lesson: r.data.tutor.current_lesson,
});

for (const protocol of ["chat", "responses"])
  test(`${protocol}：不懂时同教材生成知识卡片，不评价作答、不推进、历史可恢复`, async (t) => {
    const f = await learningFixture(t, { protocol, reply });
    const a = ok(await initial(f));
    assert.deepEqual(f.calls.map((c) => c.stage), ["plan", "analysis", "solution-draft", "solution-review", "tutor"]);
    const state = frozen(a);
    let searchScope;
    const search = f.vectors.search;
    f.vectors.search = async (...args) => {
      searchScope = args[3];
      return search(...args);
    };
    const b = ok(await f.turn(a, { action: "clarify", question: "我看不懂符号与单位" }));
    assert.equal(b.data.tutor.event, "knowledge_card");
    assert.equal(b.data.tutor.revision, a.data.tutor.revision + 1);
    assert.deepEqual(frozen(b), state);
    assert.deepEqual(searchScope, { mode: "single", documentIds: [f.bookId] });
    assert.equal(b.data.card.concept_id, state.points[state.step_index].id);
    assert.equal(b.data.card.source_scope, "pinned_textbook_only");
    assert.equal(b.data.card.mastery, "not_assessed");
    assert.deepEqual(b.data.tutor.cards, [b.data.card]);
    assert.ok(b.data.card.source_ids.some((id) => state.points[state.step_index].evidence_ids.includes(id)));
    assert.ok(b.data.card.sources.every((s) => s.doc_id === f.bookId));
    assert.ok(b.data.card.sources.every((s) => s.edition_id === a.data.sources[0].edition_id));
    const prompt = f.calls.at(-1);
    assert.equal(prompt.stage, "card");
    assert.equal(prompt.input.current_question, state.current_question);
    assert.ok(prompt.input.evidence.every((s) => s.content && s.title));
    assert.doesNotMatch(JSON.stringify(prompt.input), /solution_outline|private_solution_check/);
    assert.equal(f.count("ai_usage"), 6);
    assert.equal((await f.request("/ai/budget")).data.used, 6);
    assert.equal(f.count("messages"), 4);
    assert.equal(f.count("tutor_turns"), 2);
    const history = ok(await f.request("/conversations/" + a.data.conversation_id)).data;
    assert.deepEqual(history.at(-1).tutor, b.data.tutor);
    assert.match(history.at(-1).content, /自己试试/);

    const c = ok(await f.turn(b, { question: "我不懂" }));
    assert.equal(f.calls.at(-1).stage, "card");
    assert.deepEqual(frozen(c), state);
    assert.equal(c.data.tutor.cards.length, 1);
    assert.equal(c.data.tutor.revision, b.data.tutor.revision + 1);
    const d = ok(await f.turn(c, { question: "我已经把 U 与 R 的单位列出来了" }));
    assert.equal(f.calls.at(-1).stage, "tutor");
    assert.equal(d.data.tutor.event, undefined);
    assert.equal(d.data.tutor.step_index, state.step_index);
    assert.deepEqual(d.data.tutor.cards, c.data.tutor.cards);
    assert.equal(d.data.tutor.revision, c.data.tutor.revision + 1);
  });

test("检索器误返回其他书的片段，卡片提示与引用仍只保留本书", async (t) => {
  const f = await learningFixture(t, { reply });
  const a = ok(await initial(f));
  const foreign = await f.request("/knowledge", "POST", {
    title: "另一册合成教材",
    body: "其他书里的例句：不应出现在当前卡片里。",
  });
  assert.equal(foreign.status, 201);
  const search = f.vectors.search;
  f.vectors.search = async (...args) => {
    const result = await search(...args);
    return {
      ...result,
      sources: [
        {
          doc_id: foreign.data.id,
          chunk_id: "other-book-chunk",
          title: "另一册合成教材",
          content: "其他书里的例句：不应出现在当前卡片里。",
          page: 0,
        },
        ...result.sources,
      ],
    };
  };
  const b = ok(await f.turn(a, { action: "clarify", question: "我不懂" }));
  const prompt = f.calls.at(-1);
  assert.equal(prompt.stage, "card");
  assert.ok(prompt.input.evidence.every((s) => s.title !== "另一册合成教材"));
  assert.ok(b.data.card.sources.every((s) => s.doc_id === f.bookId));
  assert.doesNotMatch(JSON.stringify(b.data.card), /其他书里的例句/);
});
test("越权、旧 revision、换书与版本更新均不调用卡片模型、不保存消息", async (t) => {
  const f = await learningFixture(t, { reply });
  const a = ok(await initial(f));
  const baseline = { calls: f.calls.length, messages: f.count("messages"), usage: f.count("ai_usage") };
  const attempt = (r, extra = {}, uid = "alice") => f.turn(r, { action: "clarify", question: "我不懂", ...extra }, uid);
  assert.equal((await attempt(a, {}, "bob")).status, 404);
  assert.equal((await attempt({ data: { ...a.data, tutor: { ...a.data.tutor, revision: 0 } } })).status, 409);
  assert.equal((await attempt(a, { document_id: "another-book" })).status, 400);
  const publication = f.documents.editions.publication;
  f.documents.editions.publication = () => ({ id: "newly-published-version" });
  try {
    assert.equal((await attempt(a)).status, 409);
  } finally {
    f.documents.editions.publication = publication;
  }
  assert.equal(f.calls.length, baseline.calls);
  assert.equal(f.count("messages"), baseline.messages);
  assert.equal(f.count("ai_usage"), baseline.usage);
  assert.deepEqual(ok(await f.request("/conversations/" + a.data.conversation_id)).data.at(-1).tutor, a.data.tutor);
});

for (const failure of ["bad-citation", "model-error"])
  test(`${failure}：生成失败不保存卡片，作答仍可重试`, async (t) => {
    let fail = true;
    const f = await learningFixture(t, {
      reply: (call) => {
        if (call.stage !== "card") return learningReply(call);
        if (!fail) return cardReply();
        if (failure === "model-error") throw new HttpError(502, "fixture model error");
        return cardReply({ definition: "虚构的编号 [999]" });
      },
    });
    const a = ok(await initial(f));
    const bad = await f.turn(a, { action: "clarify", question: "我不懂" });
    assert.equal(bad.status, 502);
    assert.equal(f.count("messages"), 2);
    assert.equal(f.count("tutor_turns"), 1);
    assert.equal(f.count("ai_usage"), 6);
    assert.equal((await f.request("/ai/budget")).data.used, 6);
    assert.deepEqual(ok(await f.request("/conversations/" + a.data.conversation_id)).data.at(-1).tutor, a.data.tutor);
    fail = false;
    const good = ok(await f.turn(a, { action: "clarify", question: "我不懂" }));
    assert.deepEqual(frozen(good), frozen(a));
    assert.equal(good.data.tutor.revision, a.data.tutor.revision + 1);
  });

test("检索后片段内容被修改，拒绝卡片且不调用模型", async (t) => {
  const f = await learningFixture(t, { reply });
  const a = ok(await initial(f));
  const source = a.data.sources[0];
  assert.ok(source.chunk_id);
  const original = f.vectors.search;
  f.vectors.search = async (...args) => {
    const result = await original(...args);
    f.db.prepare("UPDATE chunks SET content=? WHERE id=?").run("检索后的篡改内容", source.chunk_id);
    return { ...result, sources: [source] };
  };
  const bad = await f.turn(a, { action: "clarify", question: "我不懂" });
  assert.equal(bad.status, 409, JSON.stringify(bad.data));
  assert.equal(f.calls.length, 5);
  assert.equal(f.count("messages"), 2);
  assert.equal(f.count("tutor_turns"), 1);
});

test("模型生成期间并发进度变更时，卡片不得覆盖已保存状态", async (t) => {
  let clash = false, conversationId;
  const f = await learningFixture(t, {
    reply: (call) => {
      if (call.stage !== "card") return learningReply(call);
      if (clash) f.db.prepare("UPDATE tutor_sessions SET revision=revision+1 WHERE conversation_id=?")
        .run(conversationId);
      return cardReply();
    },
  });
  const a = ok(await initial(f));
  // Reproduce a competing writer between model completion and the compare-and-swap.
  conversationId = a.data.conversation_id;
  clash = true;
  const result = await f.turn(a, { action: "clarify", question: "我不懂" });
  assert.equal(result.status, 409);
  assert.equal(f.count("messages"), 2);
  assert.equal(f.count("tutor_turns"), 1);
});
