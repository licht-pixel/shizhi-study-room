import test from "node:test";
import assert from "node:assert/strict";
import { fixture, png } from "./helpers/document-v2.mjs";
import { relayEnvelope } from "./helpers/tutor.mjs";
import { parseRecognition } from "../server/question-recognition.mjs";

const valid = () => ({
  status: "ok",
  question: "已知每字节8位，3 Byte 是多少 bit？",
  keywords: ["字节", "Byte", "位"],
  uncertainties: [],
  diagram_notes: "",
});
async function setup(t, { reply, protocol = "responses" } = {}) {
  const calls = [];
  const f = await fixture(t, {
    relay: async (s, path, body) => {
      calls.push({ path, body });
      return relayEnvelope(
        protocol,
        reply ? await reply(calls.length) : valid(),
      );
    },
  });
  await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture-key",
    model: "fixture-vision",
    protocol,
  });
  const a = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "题目.png",
    base64: png().toString("base64"),
  });
  assert.equal(a.status, 201);
  const body = { attachment_ids: [a.data.id], image_consent: true };
  const recognize = (extra = {}, uid = "alice") =>
    f.request("/ai/recognize-question", "POST", { ...body, ...extra }, uid);
  return { ...f, calls, recognize, body };
}
test("识题解析严格结构，保留公式和不清晰标记，不接收answer字段", () => {
  const out = parseRecognition(
    JSON.stringify({
      ...valid(),
      question: "求 $-5$ 的【看不清】位补码。",
      keywords: [],
    }),
  );
  assert.equal(out.status, "needs_review");
  assert.equal(out.requires_confirmation, true);
  assert.ok(out.uncertainties.length);
  assert.ok(out.question.includes("$-5$"));
  for (const value of [
    {},
    [],
    { ...valid(), answer: "24" },
    { ...valid(), question: "" },
    { ...valid(), keywords: ["a".repeat(33)] },
    { ...valid(), status: "certain" },
    { ...valid(), status: "not_a_question" },
  ])
    assert.throws(() => parseRecognition(JSON.stringify(value)), {
      status: 502,
    });
  const none = parseRecognition(
    JSON.stringify({
      ...valid(),
      status: "not_a_question",
      question: "",
      keywords: [],
    }),
  );
  assert.equal(none.question, "");
  assert.ok(none.uncertainties.length);
});
for (const protocol of ["chat", "responses"])
  test(`${protocol}识题：真实图片传输结构、仅返回待确认草稿、不创建消息`, async (t) => {
    const f = await setup(t, { protocol });
    const r = await f.recognize();
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.requires_confirmation, true);
    assert.deepEqual(r.data.keywords, valid().keywords);
    const body = f.calls[0].body,
      parts = (body.messages || body.input)[1].content;
    assert.equal(
      parts[1].type,
      protocol === "chat" ? "image_url" : "input_image",
    );
    const url =
      protocol === "chat" ? parts[1].image_url.url : parts[1].image_url;
    assert.match(url, /^data:image\/png;base64,/);
    assert.equal(f.db.prepare("select count(*) n from messages").get().n, 0);
    assert.equal(
      f.db.prepare("select count(*) n from conversations").get().n,
      0,
    );
    assert.equal(f.db.prepare("select success from ai_usage").get().success, 1);
    const recent = await f.request("/ai/usage/recent");
    assert.equal(recent.status, 200);
    assert.equal(recent.data.length, 1);
    assert.equal(recent.data[0].stage, "recognition");
    assert.equal(recent.data[0].protocol, protocol);
    assert.doesNotMatch(JSON.stringify(r.data), /fixture-key|data:image/);
  });
test("未经图片同意、跨用户、空附件、重复、非图片、CSRF均在外发前拒绝", async (t) => {
  const f = await setup(t);
  for (const extra of [
    { image_consent: false },
    { image_consent: "true" },
    { attachment_ids: [] },
    { attachment_ids: [...f.body.attachment_ids, ...f.body.attachment_ids] },
  ])
    assert.equal((await f.recognize(extra)).status, 400);
  assert.equal((await f.recognize({}, "bob")).status, 404);
  const book = await f.request("/knowledge", "POST", {
    title: "合成教材",
    body: "一个字节由8位组成。",
  });
  const doc = await f.request("/chat-attachments", "POST", {
    kind: "document",
    doc_id: book.data.id,
  });
  assert.equal(
    (await f.recognize({ attachment_ids: [doc.data.id] })).status,
    400,
  );
  assert.equal(
    (
      await f.request("/ai/recognize-question", "POST", f.body, "alice", {
        "X-Study-CSRF": "0",
      })
    ).status,
    403,
  );
  assert.equal(f.calls.length, 0);
});
test("识题沿用附件所属对话和预算，不能绕过配额", async (t) => {
  const f = await setup(t);
  f.db
    .prepare("INSERT INTO conversations VALUES(?,?,?,?)")
    .run("other", "alice", "旧对话", "fixture");
  f.db
    .prepare("UPDATE chat_attachments SET conversation_id=? WHERE id=?")
    .run("other", f.body.attachment_ids[0]);
  assert.equal((await f.recognize()).status, 409);
  assert.equal((await f.recognize({ conversation_id: "other" })).status, 200);
  for (let i = 0; i < 100; i++)
    f.db
      .prepare("INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?)")
      .run("used-" + i, "alice", "fixture", 0, 0, 1, new Date().toISOString());
  assert.equal((await f.recognize({ conversation_id: "other" })).status, 429);
  assert.equal(f.calls.length, 1);
});
test("识题与聊天共享同对话锁；另一对话可并行，结束后释放", async (t) => {
  const began = Promise.withResolvers(), wait = Promise.withResolvers();
  const f = await setup(t, {
    reply: async (n) => {
      if (n === 1) {
        began.resolve();
        await wait.promise;
      }
      return valid();
    },
  });
  f.db.prepare("INSERT INTO conversations VALUES(?,?,?,?)")
    .run("shared", "alice", "已有对话", "fixture");
  f.db.prepare("UPDATE chat_attachments SET conversation_id=? WHERE id=?")
    .run("shared", f.body.attachment_ids[0]);
  const first = f.recognize({ conversation_id: "shared" });
  try {
    await began.promise;
    assert.equal((await f.recognize({ conversation_id: "shared" })).status, 409);
    assert.equal((await f.request("/ai/chat", "POST", {
      conversation_id: "shared", question: "同一对话",
    })).status, 409);
    assert.equal((await f.request("/ai/chat", "POST", {
      question: "另一新对话",
    })).status, 200);
  } finally {
    wait.resolve();
  }
  assert.equal((await first).status, 200);
  assert.equal((await f.recognize({ conversation_id: "shared" })).status, 200);
  assert.equal(f.calls.length, 3);
});
test("失败和无题不会创建对话；已派发失败计费、不自动重试、可手动重试", async (t) => {
  const f = await setup(t, {
    reply: (n) =>
      n === 1
        ? "not json"
        : { ...valid(), status: "not_a_question", question: "", keywords: [] },
  });
  const failed = await f.recognize();
  assert.equal(failed.status, 502);
  assert.equal(f.calls.length, 1);
  assert.equal(f.db.prepare("select success from ai_usage").get().success, 1); // upstream completed; recognition JSON validation failed
  const none = await f.recognize();
  assert.equal(none.status, 200);
  assert.equal(none.data.status, "not_a_question");
  assert.equal(f.db.prepare("select count(*) n from messages").get().n, 0);
  assert.equal(f.db.prepare("select count(*) n from ai_usage").get().n, 2);
});
test("识题→用户确认文本→限定本书检索→分步辅导，图片不隐式重复发送", async (t) => {
  const { tutorResult } = await import("./helpers/tutor.mjs");
  const f = await setup(t, {
    reply: (n) =>
      n === 1
        ? {
            ...valid(),
            question: "电压6V电阻3Ω求电流？",
            keywords: ["欧姆定律", "电流"],
          }
        : tutorResult(),
  });
  const a = await f.request("/knowledge", "POST", {
    title: "选定合成教材",
    body: "欧姆定律联系电压电流电阻，U=IR，电压6V电阻3Ω时电流2A。",
  });
  await f.request("/knowledge", "POST", {
    title: "另一教材",
    body: "欧姆定律电流电阻但不应命中。",
  });
  const recognized = await f.recognize();
  const search = await f.request("/knowledge/search", "POST", {
    question: recognized.data.keywords.join(" "),
    document_ids: [a.data.id],
    retrieval_mode: "single",
  });
  assert.equal(search.status, 200);
  assert.ok(search.data.sources.length);
  assert.ok(search.data.sources.every((s) => s.doc_id === a.data.id));
  const start = await f.request("/ai/tutor", "POST", {
    question: recognized.data.question,
    document_id: a.data.id,
    retrieval_query: recognized.data.keywords.join(" "),
  });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  assert.doesNotMatch(
    JSON.stringify(f.calls[1].body),
    /data:image|input_image|image_url/,
  );
});

