import { createHash } from "node:crypto";
import { HttpError } from "./security.mjs";

export const BANK_LIMITS = Object.freeze({
  text: 120000,
  questions: 200,
  cards: 20,
  banks: 100,
  chunk: 6000, // Leave room for schema/instructions within the default 8K input budget.
  parts: 24,
  aiPartsPerRun: 2, // Keep paid extraction inside a bounded foreground request.
  sources: 40,
  payloadBytes: 2 * 1024 * 1024,
  jsonBytes: 3 * 1024 * 1024,
});
export const digest = (value) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
export const compact = (value) =>
  String(value || "")
    .normalize("NFKC")
    .replace(/\s+/gu, "")
    .toLowerCase();
const object = (x) => x && typeof x === "object" && !Array.isArray(x);
export function bankText(value, name, max, optional = false) {
  if (optional && value == null) return "";
  if (
    typeof value !== "string" ||
    value.length > max ||
    (!optional && !value.trim())
  )
    throw new HttpError(
      400,
      `${name}应为${optional ? "不超过" : "1–"}${max}字的文本`,
    );
  return value.trim();
}
export function normalizeQuestion(input) {
  if (!object(input)) throw new HttpError(400, "题目必须是对象");
  const type = input.type || "short_answer";
  if (!["single", "multiple", "true_false", "short_answer"].includes(type))
    throw new HttpError(
      400,
      "题型应为 single / multiple / true_false / short_answer",
    );
  const stem = bankText(input.stem, "题干", 4000);
  const options = input.options ?? [];
  if (!Array.isArray(options) || options.length > 10)
    throw new HttpError(400, "选项应为不超过10项的数组");
  const choices = options.map((x) => bankText(x, "选项", 1000));
  if (
    ["single", "multiple"].includes(type) &&
    (choices.length < 2 ||
      new Set(choices.map(compact)).size !== choices.length)
  )
    throw new HttpError(400, "选择题至少需要两个不同选项");
  if (!["single", "multiple"].includes(type) && choices.length)
    throw new HttpError(400, "判断/简答题不应携带选项");
  let answer = bankText(input.answer, "答案", 4000, true);
  if (answer && ["single", "multiple"].includes(type)) {
    answer = answer.toUpperCase().replace(/[\s,，、]/g, "");
    if (
      !/^[A-J]+$/.test(answer) ||
      [...answer].some((x) => x.charCodeAt(0) - 65 >= choices.length) ||
      new Set(answer).size !== answer.length ||
      (type === "single" && answer.length !== 1)
    )
      throw new HttpError(400, "选择题答案应为有效选项字母；多选如 AC");
    answer = [...answer].sort().join("");
  }
  if (type === "true_false" && answer) {
    answer =
      { 正确: "true", 对: "true", 错误: "false", 错: "false" }[answer] ||
      answer.toLowerCase();
    if (!["true", "false"].includes(answer))
      throw new HttpError(400, "判断题答案为 true / false");
  }
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 12)
    throw new HttpError(400, "知识点标签应为不超过12项的数组");
  return {
    type,
    stem,
    options: choices,
    answer,
    explanation: bankText(input.explanation, "解析", 6000, true),
    tags: [...new Set(tags.map((x) => bankText(x, "标签", 80)))],
  };
}
export function questionFingerprint(q) {
  return digest([q.type, compact(q.stem), q.options.map(compact).sort()]);
}
function answerIdentity(q) {
  return ["single", "multiple"].includes(q.type)
    ? [...q.answer]
        .map((x) => compact(q.options[x.charCodeAt(0) - 65]))
        .sort()
        .join("|")
    : compact(q.answer);
}
export function deduplicateQuestions(items) {
  const map = new Map();
  let duplicates = 0;
  for (const item of items) {
    const key = questionFingerprint(item),
      prior = map.get(key);
    if (!prior) {
      const copy = structuredClone(item);
      copy.sources = [
        ...new Map((copy.sources || []).map((s) => [digest(s), s])).values(),
      ];
      map.set(key, copy);
      continue;
    }
    duplicates++;
    prior.sources = [
      ...new Map(
        [...(prior.sources || []), ...(item.sources || [])].map((s) => [
          digest(s),
          s,
        ]),
      ).values(),
    ];
    if (
      answerIdentity(prior) !== answerIdentity(item) ||
      prior.conflicts?.length ||
      item.conflicts?.length
    ) {
      const variants = (q) =>
        q.conflicts?.length
          ? q.conflicts
          : [
              {
                answer: q.answer,
                options: q.options,
                explanation: q.explanation,
              },
            ];
      prior.conflicts = [
        ...new Map(
          [...variants(prior), ...variants(item)].map((c) => [digest(c), c]),
        ).values(),
      ];
      prior.answer = "";
      prior.status = "draft";
    }
    prior.tags = [...new Set([...prior.tags, ...item.tags])].slice(0, 12);
  }
  const questions = [...map.values()];
  return {
    questions,
    duplicates,
    conflicts: questions.filter((q) => q.conflicts?.length).length,
  };
}
export function assertBankPayload(bank) {
  if (
    bank.questions.some((q) => (q.sources || []).length > BANK_LIMITS.sources)
  )
    throw new HttpError(
      400,
      "单题来源过多（最多40条），请缩小来源题库范围；本次未保存",
    );
  // Includes UTF-8, identifiers and provenance. The exported file can safely be
  // wrapped as text in the existing 8 MiB JSON request and 4 MiB result stream.
  if (
    Buffer.byteLength(JSON.stringify(bank), "utf8") > BANK_LIMITS.payloadBytes
  )
    throw new HttpError(
      400,
      "题库及来源快照超过2MiB，请减少题数或来源范围；本次未保存",
    );
}
export function parseQuestionJson(text) {
  let input;
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new HttpError(400, "JSON 格式错误，请使用题库导出模板");
  }
  const questions = Array.isArray(input) ? input : input?.questions;
  if (
    !Array.isArray(questions) ||
    !questions.length ||
    questions.length > BANK_LIMITS.questions
  )
    throw new HttpError(400, "JSON 需要 questions 数组，含1–200道题");
  return questions.map((q, i) => ({
    ...normalizeQuestion(q),
    sources: [{ kind: "file", item: i + 1 }],
    status: "draft",
  }));
}
// Independently implemented against the public Aiken format (not Moodle PHP source).
export function parseAiken(text) {
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const result = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const option = /^([A-J])[.)]\s+(.+)$/.exec(line),
      answer = /^ANSWER:\s*([A-J])$/.exec(line);
    if (!current) {
      if (option || answer)
        throw new HttpError(400, `Aiken 第${i + 1}行缺少题干`);
      current = { stem: line, options: [], line: i + 1 };
      continue;
    }
    if (option) {
      if (option[1].charCodeAt(0) - 65 !== current.options.length)
        throw new HttpError(400, `Aiken 第${i + 1}行选项须从A连续排列`);
      current.options.push(option[2]);
    } else if (answer) {
      result.push({
        ...normalizeQuestion({ ...current, type: "single", answer: answer[1] }),
        status: "draft",
        sources: [{ kind: "file", line_start: current.line, line_end: i + 1 }],
      });
      current = null;
    } else
      throw new HttpError(
        400,
        `Aiken 第${i + 1}行格式不符：题干单行，选项用 A.，答案用 ANSWER: A`,
      );
  }
  if (current)
    throw new HttpError(
      400,
      `Aiken 第${current.line}行题目缺少 ANSWER，不会跳过残缺题`,
    );
  if (!result.length || result.length > BANK_LIMITS.questions)
    throw new HttpError(400, "Aiken 文件应包含1–200道题");
  return result;
}
export function splitQuestionSource(text) {
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.length > BANK_LIMITS.text
  )
    throw new HttpError(
      400,
      "本次提取需1–120000字；长文请限定原文页码，避免静默截断",
    );
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + BANK_LIMITS.chunk, text.length);
    if (end < text.length) {
      const split = text.lastIndexOf("\n\n", end - 2);
      if (split > start + BANK_LIMITS.chunk / 2) end = split + 2;
    }
    parts.push({ text: text.slice(start, end), start, end });
    if (end === text.length) break;
    start = Math.max(start + 1, end - 600); // Boundary overlap; exact duplicates are merged.
  }
  if (parts.length > BANK_LIMITS.parts)
    throw new HttpError(400, "文档分段过多，请缩小页码范围");
  return parts;
}
// Convert a per-call deadline into a useful error instead of reporting user cancellation.
export async function withBankModelDeadline(run, signal, label, timeoutMs = 300000) {
  signal.throwIfAborted();
  const deadline = AbortSignal.timeout(timeoutMs);
  try {
    return await run(AbortSignal.any([signal, deadline]));
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted();
    if (deadline.aborted)
      throw new HttpError(504, `${label}超过${Math.ceil(timeoutMs / 1000)}秒未完成；请缩小原文页码范围，或检查当前 AI 模型是否可用`);
    throw error;
  }
}

export function parseModelQuestions(text, { source, count } = {}) {
  let value;
  try {
    value = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, ""),
    );
  } catch {
    throw new HttpError(502, "题目模型返回的 JSON 不完整，本次未建库，请重试");
  }
  if (
    !object(value) ||
    !Array.isArray(value.questions) ||
    value.questions.length > 40 ||
    (count != null && value.questions.length !== count)
  )
    throw new HttpError(502, "题目模型返回数量或结构异常，本次未建库");
  const warnings = value.warnings ?? [];
  if (
    !Array.isArray(warnings) ||
    warnings.length > 20 ||
    warnings.some((x) => typeof x !== "string" || x.length > 500)
  )
    throw new HttpError(502, "题目模型返回警告格式异常");
  const questions = value.questions.map((input) => {
    let q;
    try {
      q = normalizeQuestion(input);
    } catch (e) {
      throw new HttpError(502, `模型题目不合规范：${e.message}`);
    }
    if (source != null) {
      const quote = input.source_quote,
        answerQuote = input.answer_quote || "";
      if (
        typeof quote !== "string" ||
        quote.length > 8000 ||
        !quote.trim() ||
        !source.includes(quote) ||
        !compact(quote).includes(compact(q.stem)) ||
        q.options.some((o) => !compact(quote).includes(compact(o)))
      )
        throw new HttpError(
          502,
          "模型题目未忠实引用原文，请缩小提取范围后重试",
        );
      if (q.explanation && !compact(source).includes(compact(q.explanation)))
        throw new HttpError(502, "解析未忠实引用原文，请核对原文件后重试");
      if (
        typeof answerQuote !== "string" ||
        answerQuote.length > 4000 ||
        (q.answer && (!answerQuote.trim() || !source.includes(answerQuote)))
      )
        throw new HttpError(
          502,
          "原题答案没有原文依据，请重新提取；不自动编造标准答案",
        );
      return {
        ...q,
        source_quote: quote,
        answer_quote: answerQuote,
        status: "draft",
      };
    }
    if (!q.answer) throw new HttpError(502, "卡片生成题缺少参考答案，请重试");
    return { ...q, status: "draft" };
  });
  return { questions, warnings };
}
export function matchesCard(q, entry) {
  const ids = new Set(
    (q.sources || []).filter((x) => x.kind === "card").map((x) => x.card_id),
  );
  const tags = q.tags.map(compact),
    terms = [entry.card.title, entry.card.concept_id]
      .map(compact)
      .filter((x) => x.length >= 2);
  return (
    ids.has(entry.id) ||
    terms.some((term) => tags.includes(term) || compact(q.stem).includes(term))
  );
}
export function gradeQuestion(q, value) {
  if (!q.answer) throw new HttpError(409, "此题还没有确认答案");
  const answer = bankText(value, "作答", 4000);
  if (q.type === "short_answer")
    return {
      answer,
      outcome: "self_review",
      feedback: "简答题请对照参考答案自行核对，不计为自动判分。",
    };
  const normalized = normalizeQuestion({ ...q, answer }).answer;
  return {
    answer: normalized,
    outcome: normalized === q.answer ? "correct" : "incorrect",
    feedback:
      normalized === q.answer
        ? "本次作答正确，不代表长期掌握。"
        : "与已审核答案不一致，请对照解析复习。",
  };
}
export const QUESTION_SCHEMA =
  '{questions:[{type:"single|multiple|true_false|short_answer",stem:"题干",options:["选项正文，不含A.前缀"],answer:"选择题大写字母如A或AC；判断true/false；简答参考答案；原文无答案留空",explanation:"解析",tags:["知识点"],source_quote:"含完整题干及选项的连续原文，仅提取时必填",answer_quote:"答案在原文中的连续引文，无答案留空"}],warnings:["漏题或跨段、缺图等需审核的问题"]}';
