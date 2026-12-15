import { StringDecoder } from "node:string_decoder";
import { HttpError } from "./security.mjs";

// Decode UTF-8 and SSE framing independently of socket chunks (including split CRLF).
export function createRelayStream(endpoint, { onDelta, onProgress } = {}) {
  const decoder = new StringDecoder("utf8");
  let buffer = "",
    text = "",
    done = false,
    result,
    finishReason,
    usage;
  const responses = endpoint === "responses";
  const invalid = () =>
    new HttpError(502, "中转站流式响应格式异常，未保存未完成的回答");
  function event(raw) {
    const data = raw
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data || done) return;
    if (data === "[DONE]") {
      done = true;
      return;
    }
    let value;
    try {
      value = JSON.parse(data);
    } catch {
      throw invalid();
    }
    if (!value || typeof value !== "object") throw invalid();
    if (value.type === "response.failed") {
      const error = new HttpError(
        502,
        "模型生成失败，未保存未完成的回答；请检查模型和接口状态",
      );
      error.modelFailure = {
        outcome: "failed",
        reason: "unknown",
        input: value.response?.usage?.input_tokens ?? null,
        output: value.response?.usage?.output_tokens ?? null,
      };
      throw error;
    }
    if (value.error || value.type === "error")
      throw new HttpError(
        502,
        "模型生成失败，未保存未完成的回答；请检查模型和接口状态",
      );
    let delta;
    if (responses) {
      if (["response.created", "response.in_progress"].includes(value.type))
        onProgress?.("模型已接收，正在处理图片或推理…");
      if (value.type === "response.output_text.delta") delta = value.delta;
      if (
        [
          "response.completed",
          "response.incomplete",
          "response.cancelled",
        ].includes(value.type)
      ) {
        if (!value.response || typeof value.response !== "object")
          throw invalid();
        result = value.response;
        done = true;
      }
    } else {
      const choice = value.choices?.find((item) => (item.index ?? 0) === 0);
      delta = choice?.delta?.content;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      if (value.usage) usage = value.usage;
    }
    // Never forward chain-of-thought, provider errors, request data or image bytes.
    if (typeof delta === "string" && delta) {
      text += delta;
      onDelta?.(delta);
    }
  }
  function consume() {
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) {
      const raw = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      event(raw);
    }
  }
  return {
    get complete() {
      return done;
    },
    push(bytes) {
      buffer += decoder.write(bytes);
      consume();
    },
    finish() {
      buffer += decoder.end();
      consume();
      if (buffer.trim()) event(buffer);
      if (responses) {
        if (!result)
          throw new HttpError(
            502,
            "模型响应中途断开，未保存未完成的回答，请重试",
          );
        return result;
      }
      if (!done || !finishReason)
        throw new HttpError(
          502,
          "模型响应中途断开，未保存未完成的回答，请重试",
        );
      return {
        choices: [{ message: { content: text }, finish_reason: finishReason }],
        usage,
      };
    },
  };
}
