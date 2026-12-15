import { HttpError } from "./security.mjs";
import { contextInputLimit, estimatedTokens } from "./conversation-context.mjs";

const stageNames = {
  "bank-extract": "原题提取",
  "bank-compose": "知识卡片组库",
  "diagnose-error": "错因诊断",
  "repair-error": "针对性补救",
  "repair-check": "补练评价",
  "guided-solve": "内部解题",
  "guided-review": "复核与知识点映射",
  "guided-evidence": "知识点原文核对",
  tutor: "teach分步引导",
  "knowledge-card": "知识卡片",
  plan: "题意规划",
  analysis: "教材分析",
  "analysis-refine": "教材补查",
  "solution-draft": "解题草稿",
  "solution-review": "独立复核",
  answer: "正式回答",
};
export const learningStageName = (stage) => stageNames[stage] || "模型请求";

export function assertLearningInputFits(
  settings,
  messages,
  maxOutputTokens,
  stage,
) {
  const estimate = estimatedTokens(messages);
  const limit = contextInputLimit(settings, maxOutputTokens);
  if (estimate > limit)
    throw new HttpError(
      413,
      `${learningStageName(stage)}阶段：必要题干、图片或教材证据的估算输入 ${estimate} token 超过本轮输入预算 ${Math.max(0, limit)} token；本阶段未调用模型。请缩小本题资料范围，或在设置中填写已核实的模型上下文窗口。`,
    );
}

// Local-only packing, not additional model calls. Keep a ranked prefix and exact
// excerpts; never renumber an arbitrary subset or silently broaden book scope.
export function fitLearningCandidates(
  items,
  render,
  settings,
  maxOutputTokens = 8192,
  stage = "analysis",
) {
  for (let count = items.length; count >= 1; count--) {
    const candidates = items.slice(0, count);
    const budget = {
      retrieved_count: items.length,
      submitted_count: count,
      omitted_count: items.length - count,
    };
    const messages = render(candidates, budget);
    if (
      estimatedTokens(messages) <= contextInputLimit(settings, maxOutputTokens)
    )
      return { candidates, messages, budget };
    if (count === 1)
      assertLearningInputFits(settings, messages, maxOutputTokens, stage);
  }
  throw new HttpError(422, "没有可供分析的教材依据，本阶段未调用模型。");
}

export function conceptTeaching(point, detail = "full") {
  if (!point.teaching || detail === "sources") return {};
  return {
    teaching:
      detail === "rules"
        ? { rule: point.teaching.rule, conditions: point.teaching.conditions }
        : point.teaching,
  };
}

// Teaching prose duplicates the supplied sources. Under pressure, remove only
// that derived prose, never questions, images, evidence, gaps or reviewed steps.
// The complete teaching object remains in storage and in the public response.
export function fitLearningPrompt(
  render,
  settings,
  maxOutputTokens = 8192,
  stage = "answer",
) {
  for (const detail of ["full", "rules", "sources"]) {
    const messages = render(detail);
    if (detail !== "full")
      messages[0] = {
        ...messages[0],
        content:
          messages[0].content +
          "\n为控制输入预算，知识点讲解副本已精简；知识点标识、原文和题设仍完整保留。需要的定义、规则、条件与本题用法请核对所附原文，不把省略讲解视为缺少证据，不补造教材内容。",
      };
    if (
      estimatedTokens(messages) <= contextInputLimit(settings, maxOutputTokens)
    )
      return messages;
    if (detail === "sources")
      assertLearningInputFits(settings, messages, maxOutputTokens, stage);
  }
}

export function learningModelSources(sources) {
  return sources.map((source) => ({
    index: source.index,
    title: source.title,
    doc_id: source.doc_id,
    edition_id: source.edition_id || null,
    page: source.page_number ?? source.page ?? null,
    content: source.content,
  }));
}
