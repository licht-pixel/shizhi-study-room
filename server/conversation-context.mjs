import { HttpError } from "./security.mjs";

// An estimate, not a provider tokenizer. Image token cost depends on model,
// resolution and detail; 2048 is a planning allowance, not a guarantee.
export function estimatedTokens(value) {
  if (Array.isArray(value))
    return value.reduce((sum, part) => sum + estimatedTokens(part), 0);
  if (value && typeof value === "object") {
    if (value.type === "image_url" || value.type === "input_image") return 2048;
    if ("role" in value && "content" in value) return estimatedTokens(value.content) + 12;
    return estimatedTokens(JSON.stringify(value));
  }
  const text = String(value ?? "");
  const nonAscii = [...text].filter((char) => char.codePointAt(0) > 127).length;
  return nonAscii + Math.ceil((text.length - nonAscii) / 3);
}

export function contextInputLimit(settings, maxOutputTokens = 8192) {
  // With an unknown provider window we make no 100K claim and plan only 8K.
  if (!settings.context_window_tokens) return 8000;
  const window = settings.context_window_tokens;
  const headroom = Math.max(2048, Math.ceil(window * 0.05));
  return Math.min(100000, window - maxOutputTokens - headroom);
}

export function assertModelInputFits(settings, messages, maxOutputTokens = 8192) {
  if (estimatedTokens(messages) > contextInputLimit(settings, maxOutputTokens))
    throw new HttpError(
      413,
      "本轮题目、教材证据和对话历史的估算输入已超过模型预算；请缩小资料或在设置中填写该模型实际支持的上下文窗口。",
    );
}

// Keep the most recent contiguous suffix of THIS conversation. The caller may
// supply a renderer when history is embedded inside a structured JSON prompt.
export function fitConversationHistory(
  history, fixedMessages, settings, maxOutputTokens = 8192,
  renderMessages = (selected) => [fixedMessages[0], ...selected, ...fixedMessages.slice(1)],
) {
  assertModelInputFits(settings, fixedMessages, maxOutputTokens);
  let remaining = contextInputLimit(settings, maxOutputTokens) - estimatedTokens(fixedMessages);
  const selected = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    const cost = estimatedTokens(message);
    if (cost > remaining) break; // no cherry-picking older messages
    remaining -= cost;
    selected.unshift({ role: message.role, content: message.content });
  }
  // Never start a truncated conversation with an orphan assistant response.
  while (selected[0]?.role === "assistant") selected.shift();
  // Rendering can add JSON escaping, role wrappers or format-specific tokens.
  while (selected.length && estimatedTokens(renderMessages(selected)) > contextInputLimit(settings, maxOutputTokens)) {
    selected.shift();
    while (selected[0]?.role === "assistant") selected.shift();
  }
  assertModelInputFits(settings, renderMessages(selected), maxOutputTokens);
  return selected;
}

export function conversationHistory(db, conversationId) {
  return conversationId
    ? db.prepare("SELECT role,content FROM messages WHERE conversation_id=? ORDER BY rowid")
        .all(conversationId)
    : [];
}
