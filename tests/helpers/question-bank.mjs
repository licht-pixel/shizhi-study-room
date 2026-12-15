import { randomUUID } from "node:crypto";
import { fixture, edition } from "./document-v2.mjs";
import { sampleCard } from "./knowledge-card-export.mjs";
export const objective = { type: "single", stem: "易失性存储器是？", options: ["RAM", "ROM"], answer: "A", explanation: "RAM断电丢失内容。", tags: ["存储器"] };
export const sourceText = "易失性存储器是？\nA. RAM\nB. ROM\n答案：A\nRAM断电丢失内容。";
export const extracted = { ...objective, source_quote: sourceText, answer_quote: "答案：A" };
export const settings = { base_url: "https://example.com/v1", protocol: "chat", model: "question-bank-fixture", api_key: "synthetic-not-a-real-key" };
export const jsonInput = (questions = [objective], extra = {}) => ({ request_id: randomUUID(), kind: "file", format: "json", name: "合成测试题库", filename: "questions.json", text: JSON.stringify({ questions }), ...extra });
export async function bankFixture(t, options = {}) {
  const state = { calls: [], hook: null };
  const f = await fixture(t, { parser: async ({ output }) => edition(output, sourceText), ...options, relay: async (_settings, path, body, request) => {
    const input = JSON.parse(body.messages.at(-1).content), stage = body.messages[0].content.includes("练习提示同伴") ? "hint" : body.messages[0].content.includes("文件提取器") ? "extract" : "compose";
    const call = { stage, input, signal: request.signal }; state.calls.push(call);
    const replacement = await state.hook?.(call);
    const output = replacement ?? (stage === "hint" ? { hint: "先想一想断电后的数据状态，再选择判断依据。" } : stage === "extract" ? { questions: [{ ...extracted, source_quote: input.text }], warnings: [] } : { questions: Array.from({ length: input.count }, (_, i) => ({ ...objective, stem: `${input.card.title} · 合成自拟练习 ${i + 1}？`, tags: ["存储器"] })), warnings: [] });
    return { choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 100 } };
  } });
  const enable = () => f.request("/ai/settings", "PUT", settings);
  const build = input => f.request("/question-banks/build", "POST", input);
  const approve = q => f.request(`/question-banks/${q.bank_id}/questions/${q.id}`, "PUT", { ...q, status: "approved" });
  async function card(extra = {}, uid = "alice") {
    const cid = randomUUID(), mid = randomUUID();
    f.db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(cid, uid, "卡片来源合成对话", new Date().toISOString());
    f.db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)").run(mid, cid, "assistant", "合成卡片", "[]", new Date().toISOString());
    f.db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(mid, JSON.stringify({ cards: [{
      ...sampleCard, title: "存储器", concept_id: "memory",
      definition: "RAM是易失性存储器，ROM通常具有非易失性。",
      plain_explanation: "断电后，RAM中的内容通常丢失；ROM中的内容通常保留。",
      key_points: ["区分易失性与非易失性。", "RAM和ROM都属于存储器。"],
      example: "合成示例：临时运算数据放在RAM，固定程序可存放在ROM。",
      problem_connection: "根据断电后的数据保留情况判断存储器类型。",
      common_mistake: "不要把RAM与ROM的断电保持特性记反。",
      quick_check: "哪一种存储器通常会在断电后丢失内容？",
      sources: [{ ...sampleCard.sources[0], title: "合成存储器资料", content: sourceText }],
      ...extra,
    }] }));
    const result = await f.request("/knowledge-cards", "GET", undefined, uid);
    return result.data.cards.find(x => x.conversation_id === cid);
  }
  return { ...f, state, enable, build, approve, card };
}
export async function until(fn) { for (let i = 0; i < 200; i++) { const result = await fn(); if (result) return result; await new Promise(r => setTimeout(r, 20)); } throw new Error("condition timeout"); }
