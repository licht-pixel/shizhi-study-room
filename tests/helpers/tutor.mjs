import assert from "node:assert/strict";
import { fixture } from "./document-v2.mjs";

export function tutorResult({
  assessment = "not_evaluated",
  step = 0,
  first = true,
} = {}) {
  return {
    ...(first
      ? {
          knowledge_points: [
            { title: "明确已知量与单位", source_indices: [1] },
            { title: "用欧姆定律求电流", source_indices: [1] },
          ],
        }
      : {}),
    assessment,
    step_index: step,
    feedback: first
      ? ""
      : assessment === "correct"
        ? "这一小步的作答正确。"
        : assessment === "partial"
          ? "电压写对了，还需要写出电阻和单位。"
          : assessment === "incorrect"
            ? "先检查电压和电阻的对应关系。"
            : "先回看题设，暂时停在当前这一步。",
    explanation:
      step === 0
        ? "教材将电压 U、电阻 R 与电流 I 联系起来；先辨认已知量 [1]。"
        : "教材给出 U=IR，求电流可变形为 I=U/R [1]。",
    question:
      step === 0
        ? "题设 U=6 V、R=3 Ω，请写出已知量及其单位。"
        : step === 1
          ? "把 U=6 V、R=3 Ω 代入公式，电流等于多少？"
          : "",
  };
}
export function relayEnvelope(protocol, data) {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  return protocol === "responses"
    ? {
        status: "completed",
        output_text: text,
        usage: { input_tokens: 10, output_tokens: 20 },
      }
    : {
        choices: [{ message: { content: text } }],
        usage: { prompt_tokens: 10, completion_tokens: 20 },
      };
}
export async function tutorFixture(
  t,
  { protocol = "chat", reply, parser } = {},
) {
  const calls = [];
  const f = await fixture(t, {
    parser,
    relay: async (settings, endpoint, body) => {
      const input = JSON.parse((body.messages || body.input).at(-1).content);
      calls.push({ endpoint, body, input });
      const result = reply
        ? await reply(input, calls.length)
        : tutorResult({
            first: !input.state,
            step: input.state?.step_index || 0,
            assessment:
              input.state && input.action === "answer"
                ? "uncertain"
                : "not_evaluated",
          });
      return relayEnvelope(protocol, result);
    },
  });
  const settings = await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture-key",
    model: "fixture-tutor",
    protocol,
  });
  assert.equal(settings.status, 200);
  const book = await f.request("/knowledge", "POST", {
    title: "合成电路教材（隔离测试）",
    body: "欧姆定律 U=IR。电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。已知电压 U=6 V 与电阻 R=3 Ω 时，电流 I=U/R=2 A。以上仅为合成测试材料。",
  });
  assert.equal(book.status, 201);
  const start = (extra = {}, uid = "alice") =>
    f.request(
      "/ai/tutor",
      "POST",
      { question: "欧姆定律", document_id: book.data.id, ...extra },
      uid,
    );
  const turn = (response, extra = {}, uid = "alice") =>
    f.request(
      "/ai/tutor",
      "POST",
      {
        conversation_id: response.data.conversation_id,
        revision: response.data.tutor.revision,
        action: "answer",
        question: "我的作答",
        ...extra,
      },
      uid,
    );
  return { ...f, bookId: book.data.id, calls, start, turn };
}
