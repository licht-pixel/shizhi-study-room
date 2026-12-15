import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { createRelayStream } from "../server/ai-stream.mjs";
import { relayRequest, generateAnswer } from "../server/ai.mjs";
const sse = (value) =>
  `data: ${typeof value === "string" ? value : JSON.stringify(value)}\r\n\r\n`;
const completed = {
  status: "completed",
  output: [{ content: [{ type: "output_text", text: "电流 $I=2\\,A$" }] }],
  usage: { input_tokens: 12, output_tokens: 8 },
};

test("Responses SSE 逐字节 UTF8/CRLF、多行事件、终态用量，不泄露推理", () => {
  const deltas = [],
    progress = [];
  const stream = createRelayStream("responses", {
    onDelta: (x) => deltas.push(x),
    onProgress: (x) => progress.push(x),
  });
  const data =
    ": heartbeat\r\n\r\n" +
    sse({ type: "response.created" }) +
    sse({ type: "response.reasoning_text.delta", delta: "private reasoning" }) +
    'event: response.output_text.delta\r\ndata: {"type":"response.output_text.delta",\r\ndata: "delta":"电流 "}\r\n\r\n' +
    sse({ type: "response.output_text.delta", delta: "$I=2\\,A$" }) +
    sse({ type: "response.completed", response: completed });
  for (const byte of Buffer.from(data)) stream.push(Buffer.from([byte]));
  assert.equal(stream.complete, true);
  assert.deepEqual(stream.finish(), completed);
  assert.equal(deltas.join(""), "电流 $I=2\\,A$");
  assert.equal(progress.length, 1);
  assert.doesNotMatch(deltas.join(""), /private reasoning/);
});
test("Chat SSE 聚合首选项、忽略推理、保留 usage，要求完成标记", () => {
  const stream = createRelayStream("chat/completions");
  for (const value of [
    {
      choices: [
        { index: 0, delta: { reasoning_content: "hidden", content: "答" } },
        { index: 1, delta: { content: "wrong" } },
      ],
    },
    {
      choices: [{ index: 0, delta: { content: "案" }, finish_reason: "stop" }],
    },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    "[DONE]",
  ])
    stream.push(Buffer.from(sse(value)));
  assert.deepEqual(stream.finish(), {
    choices: [{ message: { content: "答案" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  });
});
test("中断/格式异常/上游失败均报错且不泄露上游正文", () => {
  for (const [endpoint, values] of [
    ["responses", [{ type: "response.output_text.delta", delta: "partial" }]],
    [
      "chat/completions",
      [{ choices: [{ delta: { content: "partial" }, finish_reason: "stop" }] }],
    ],
    ["responses", ["[DONE]"]],
    [
      "responses",
      [{ type: "response.failed", response: { error: { message: "secret" } } }],
    ],
    ["responses", ["{invalid secret"]],
  ]) {
    const stream = createRelayStream(endpoint);
    assert.throws(
      () => {
        for (const value of values) stream.push(Buffer.from(sse(value)));
        stream.finish();
      },
      (e) => e.status === 502 && !e.message.includes("secret"),
    );
  }
});
test("截断 Chat 和 Responses 即使有文本仍不保存，JSON兼容只派发一次内容", async () => {
  for (const protocol of ["chat", "responses"]) {
    await assert.rejects(
      generateAnswer({ protocol, model: "gpt-5-test" }, [], async () =>
        protocol === "chat"
          ? {
              choices: [
                { message: { content: "partial" }, finish_reason: "length" },
              ],
            }
          : { status: "incomplete", output_text: "partial" },
      ),
      /未保存/,
    );
    const deltas = [];
    const result = await generateAnswer(
      { protocol, model: "custom" },
      [],
      async (_s, _e, body) => {
        assert.equal(body.stream, true);
        return protocol === "chat"
          ? { choices: [{ message: { content: "OK" } }] }
          : { status: "completed", output_text: "OK" };
      },
      { onDelta: (x) => deltas.push(x) },
    );
    assert.equal(result.text, "OK");
    assert.deepEqual(deltas, ["OK"]);
  }
});
function mockedTransport(t) {
  let res,
    req,
    attempts = 0;
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));
  t.mock.method(https, "request", (_url, options, respond) => {
    attempts++;
    req = new EventEmitter();
    let closed = false;
    req.write = () => {};
    req.destroy = (error) => {
      if (closed) return;
      closed = true;
      if (error) req.emit("error", error);
      req.emit("close");
    };
    const abort = () => req.destroy(new Error("ABORT secret"));
    options.signal?.addEventListener("abort", abort, { once: true });
    req.once("close", () =>
      options.signal?.removeEventListener("abort", abort),
    );
    req.end = () =>
      queueMicrotask(() => {
        res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { "content-type": "text/event-stream" };
        respond(res);
        readyResolve();
      });
    return req;
  });
  return {
    ready,
    send(value) {
      res.emit("data", Buffer.from(sse(value)));
    },
    get attempts() {
      return attempts;
    },
  };
}
const settings = { base_url: "https://8.8.8.8/v1", key: "secret" };
test("持续有数据的响应可跨越旧90秒；终态事件立即结束而无需HTTP end", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const transport = mockedTransport(t);
  const pending = relayRequest(settings, "responses", { stream: true });
  await transport.ready;
  t.mock.timers.tick(91000);
  transport.send({ type: "response.in_progress" });
  t.mock.timers.tick(91000);
  transport.send({ type: "response.output_text.delta", delta: "电流" });
  transport.send({ type: "response.completed", response: completed });
  assert.deepEqual(await pending, completed);
  assert.equal(transport.attempts, 1);
});
for (const which of ["idle", "total", "abort"])
  test(`流式请求有界终止 ${which}，不自动重试`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const transport = mockedTransport(t);
    const controller = new AbortController();
    const pending = relayRequest(
      settings,
      "responses",
      { stream: true },
      { signal: controller.signal },
    );
    const rejected = assert.rejects(pending, (e) => {
      assert.doesNotMatch(e.message, /secret/);
      assert.equal(e.status, which === "abort" ? 499 : 504);
      return true;
    });
    await transport.ready;
    if (which === "idle") t.mock.timers.tick(120001);
    if (which === "total") {
      for (let i = 0; i < 5; i++) {
        t.mock.timers.tick(59000);
        transport.send({ type: "response.in_progress" });
      }
      t.mock.timers.tick(5001);
    }
    if (which === "abort") controller.abort();
    await rejected;
    assert.equal(transport.attempts, 1);
  });

test("题库模型允许更长静默期，但所有模型仍受五分钟总时限约束", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const transport = mockedTransport(t);
  const pending = relayRequest(settings, "responses", { stream: true }, { idleTimeoutMs: 240000, totalTimeoutMs: 900000 });
  const rejected = assert.rejects(pending, (error) => {
    assert.equal(error.status, 504);
    assert.match(error.message, /总时限（300 秒）/);
    return true;
  });
  await transport.ready;
  t.mock.timers.tick(120001); // The old idle timer must not abort the bank request.
  transport.send({ type: "response.in_progress" });
  t.mock.timers.tick(120001);
  transport.send({ type: "response.in_progress" });
  t.mock.timers.tick(60000);
  await rejected;
  assert.equal(transport.attempts, 1);
});

test("Responses SSE incomplete 保留终态原因与用量，failed 不透出上游正文", async () => {
  const incomplete = createRelayStream("responses");
  incomplete.push(Buffer.from(sse({
    type: "response.incomplete",
    response: {
      status: "incomplete", output_text: "partial",
      incomplete_details: { reason: "max_output_tokens", message: "secret" },
      usage: { input_tokens: 110, output_tokens: 2048 },
    },
  })));
  await assert.rejects(
    generateAnswer({ protocol: "responses", model: "sample" }, [],
      async () => incomplete.finish()),
    (error) => {
      assert.equal(error.modelFailure.reason, "max_output_tokens");
      assert.deepEqual([error.modelFailure.input, error.modelFailure.output], [110, 2048]);
      assert.doesNotMatch(error.message, /secret|partial/);
      return true;
    },
  );
  const failed = createRelayStream("responses");
  assert.throws(() => failed.push(Buffer.from(sse({
    type: "response.failed",
    response: { error: { message: "secret" }, usage: { input_tokens: 19, output_tokens: 3 } },
  }))), (error) => {
    assert.equal(error.modelFailure.outcome, "failed");
    assert.deepEqual([error.modelFailure.input, error.modelFailure.output], [19, 3]);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});