import test from "node:test";
import assert from "node:assert/strict";
import { generateAnswer } from "../server/ai.mjs";
const messages = [{ role: "user", content: "test" }];
for (const model of [
  "gpt-5.5",
  "gpt-5-mini",
  "o3",
  "o4-mini",
  "custom-model",
]) {
  test(`Chat token 参数兼容 ${model}`, async () => {
    await generateAnswer(
      { protocol: "chat", model },
      messages,
      async (_, endpoint, body) => {
        assert.equal(endpoint, "chat/completions");
        const modern = model !== "custom-model";
        assert.equal(body.max_completion_tokens, modern ? 8192 : undefined);
        assert.equal(body.max_tokens, modern ? undefined : 2200);
        return { choices: [{ message: { content: "OK" } }] };
      },
    );
  });
}
for (const status of [
  "incomplete",
  "failed",
  "cancelled",
  "in_progress",
  "queued",
]) {
  test(`Responses ${status} 即使包含部分文本也不视为成功`, async () => {
    await assert.rejects(
      generateAnswer(
        { protocol: "responses", model: "sample" },
        messages,
        async () => ({
          status,
          output_text: "partial",
          error: { message: "secret-key" },
        }),
      ),
      (e) => {
        assert.equal(e.status, 502);
        assert.doesNotMatch(e.message, /secret-key/);
        return true;
      },
    );
  });
}
test("Responses 完成结果提取文本与用量，不发送Chat专用字段", async () => {
  const answer = await generateAnswer(
    { protocol: "responses", model: "custom" },
    messages,
    async (_, endpoint, body) => {
      assert.equal(endpoint, "responses");
      assert.equal(body.store, false);
      assert.equal(body.max_output_tokens, 2200);
      assert.equal(body.max_tokens, undefined);
      assert.equal(body.max_completion_tokens, undefined);
      return {
        status: "completed",
        output: [{ content: [{ type: "output_text", text: "OK" }] }],
        usage: { input_tokens: 5, output_tokens: 2 },
      };
    },
  );
  assert.deepEqual(answer, { text: "OK", input: 5, output: 2 });
});

for (const [reason, expected] of [
  ["max_output_tokens", /输出达到上限/],
  ["content_filter", /内容过滤/],
  ["provider-secret", /原因未识别或未返回/],
]) {
  test(`Responses 未完成 ${reason}：保留已有用量但不泄漏上游详情`, async () => {
    await assert.rejects(
      generateAnswer({ protocol: "responses", model: "sample" }, messages,
        async () => ({
          status: "incomplete", output_text: "partial",
          incomplete_details: { reason, message: "secret-key" },
          usage: { input_tokens: 42, output_tokens: 8192 },
        })),
      (error) => {
        assert.equal(error.status, 502);
        assert.match(error.message, expected);
        assert.doesNotMatch(error.message, /secret-key|provider-secret|partial/);
        assert.deepEqual(error.modelFailure, {
          outcome: "incomplete",
          reason: ["max_output_tokens", "content_filter"].includes(reason)
            ? reason : "unknown",
          input: 42, output: 8192,
        });
        return true;
      },
    );
  });
}
test("Chat 截断/过滤保留已返回的 usage，不把部分文本当成功", async () => {
  for (const [finish, reason] of [
    ["length", "max_output_tokens"],
    ["content_filter", "content_filter"],
  ]) {
    await assert.rejects(
      generateAnswer({ protocol: "chat", model: "sample" }, messages,
        async () => ({
          choices: [{ message: { content: "partial secret" }, finish_reason: finish }],
          usage: { prompt_tokens: 18, completion_tokens: 23 },
        })),
      (error) => {
        assert.equal(error.modelFailure.reason, reason);
        assert.equal(error.modelFailure.input, 18);
        assert.equal(error.modelFailure.output, 23);
        assert.doesNotMatch(error.message, /partial secret/);
        return true;
      },
    );
  }
});