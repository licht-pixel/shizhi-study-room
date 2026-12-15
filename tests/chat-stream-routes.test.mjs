import test from "node:test";
import assert from "node:assert/strict";
import { fixture, png } from "./helpers/document-v2.mjs";
import { HttpError } from "../server/security.mjs";
const headers = {
  Cookie: "study_session=alice",
  "Content-Type": "application/json",
  "X-Study-CSRF": "1",
  Origin: "http://localhost:3200",
  Accept: "application/x-ndjson",
};
const setup = async (f) => {
  await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture",
    model: "fixture-vision",
    protocol: "responses",
  });
};
const events = (text) =>
  text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((x) => JSON.parse(x));
const answer = (text) => ({
  status: "completed",
  output_text: text,
  usage: { input_tokens: 6, output_tokens: 4 },
});
const count = (f) => f.db.prepare("SELECT count(*) n FROM messages").get().n;
function deferred() {
  let resolve;
  return {
    promise: new Promise((r) => (resolve = r)),
    resolve: (...v) => resolve(...v),
  };
}

test("聊天增量可先到达，但终态成功前不持久化；完整回答和用量只保存一次", async (t) => {
  const unblock = deferred(),
    entered = deferred();
  const f = await fixture(t, {
    relay: async (_s, _e, body, options) => {
      assert.equal(body.stream, true);
      options.onDelta("先到的内容");
      entered.resolve();
      await unblock.promise;
      return answer("先到的内容，完整答案。");
    },
  });
  await setup(f);
  const response = await fetch(f.base + "/api/ai/chat", {
    method: "POST",
    headers,
    body: JSON.stringify({ question: "如何理解电流", mode: "chat" }),
  });
  const reader = response.body.getReader();
  let text = "";
  await entered.promise;
  while (!text.includes("delta")) {
    const p = await reader.read();
    text += new TextDecoder().decode(p.value);
  }
  assert.equal(count(f), 0);
  assert.match(text, /先到的内容/);
  unblock.resolve();
  while (true) {
    const p = await reader.read();
    if (p.done) break;
    text += new TextDecoder().decode(p.value);
  }
  reader.releaseLock();
  const result = events(text).find((e) => e.type === "result").data;
  assert.equal(result.content, "先到的内容，完整答案。");
  assert.equal(count(f), 2);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_usage WHERE success=1").get().n,
    1,
  );
});
test("流中途失败不绑定附件/不保存对话，草稿附件可原样重试", async (t) => {
  let calls = 0;
  const f = await fixture(t, {
    relay: async (_s, _e, _b, options) => {
      calls++;
      options.onDelta("partial");
      if (calls === 1) throw new HttpError(504, "测试无数据超时，草稿保留");
      return answer("完成");
    },
  });
  await setup(f);
  const upload = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "fixture.png",
    base64: png().toString("base64"),
  });
  assert.equal(upload.status, 201);
  const body = {
    question: "图片是什么",
    mode: "chat",
    attachment_ids: [upload.data.id],
    imageConsent: true,
    visionConfirmed: true,
  };
  const fail = await f.request("/ai/chat", "POST", body, "alice", {
    Accept: headers.Accept,
  });
  assert.equal(count(f), 0);
  assert.equal(events(fail.data.toString()).at(-1).type, "error");
  assert.equal((await f.request(upload.data.url.slice(4))).status, 200);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM ai_usage WHERE success=0").get().n,
    1,
  );
  const ok = await f.request("/ai/chat", "POST", body, "alice", {
    Accept: headers.Accept,
  });
  assert.equal(events(ok.data.toString()).at(-1).type, "result");
  assert.equal(count(f), 2);
  assert.equal(calls, 2);
});
test("用户断开流时取消上游、释放互斥锁且不保存部分对话", async (t) => {
  const entered = deferred(),
    aborted = deferred();
  let calls = 0;
  const f = await fixture(t, {
    relay: async (_s, _e, _b, options) => {
      calls++;
      if (calls > 1) return answer("重试成功");
      entered.resolve();
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => {
            aborted.resolve();
            reject(new HttpError(499, "已停止"));
          },
          { once: true },
        );
      });
    },
  });
  await setup(f);
  const controller = new AbortController();
  const response = await fetch(f.base + "/api/ai/chat", {
    method: "POST",
    headers,
    signal: controller.signal,
    body: JSON.stringify({ question: "hello", mode: "chat" }),
  });
  await entered.promise;
  controller.abort();
  await aborted.promise;
  await new Promise((r) => setImmediate(r));
  await response.body.cancel().catch(() => {});
  assert.equal(count(f), 0);
  const retry = await f.request("/ai/chat", "POST", {
    question: "重试",
    mode: "chat",
  });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.content, "重试成功");
});
test("识图流只转发进度，不把原始识题JSON当作答案；识图后可按原图继续回答", async (t) => {
  const recognized = {
    status: "ok",
    question: "电压12V，串联电阻2欧姆与4欧姆，求电流。",
    keywords: ["欧姆定律", "串联电路"],
    uncertainties: [],
    diagram_notes: "两电阻串联。",
  };
  const f = await fixture(t, {
    relay: async (_s, _e, _b, options) => {
      options.onProgress?.("正在识图");
      options.onDelta?.("RAW_JSON_SHOULD_NOT_LEAK");
      return answer(JSON.stringify(recognized));
    },
  });
  await setup(f);
  const upload = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "fixture.png",
    base64: png().toString("base64"),
  });
  const result = await f.request(
    "/ai/recognize-question",
    "POST",
    { attachment_ids: [upload.data.id], image_consent: true },
    "alice",
    { Accept: headers.Accept },
  );
  const list = events(result.data.toString());
  assert.ok(list.some((e) => e.type === "progress"));
  assert.ok(list.every((e) => e.type !== "delta"));
  assert.equal(list.at(-1).data.requires_confirmation, true);
  assert.equal(list.at(-1).data.question, recognized.question);
  assert.equal(count(f), 0);
  assert.equal((await f.request(upload.data.url.slice(4))).status, 200);
});
