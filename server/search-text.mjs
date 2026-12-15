// Chinese bigrams are indexed as separate FTS tokens; no model or cloud call.
export function termsOf(text) {
  const normalized = String(text).normalize("NFKC").toLowerCase();
  const words = normalized.match(/[a-z0-9_]{2,}/g) || [];
  for (const segment of normalized.match(/[\p{Script=Han}]+/gu) || []) {
    if (segment.length === 1) words.push(segment);
    else
      for (let i = 0; i < segment.length - 1; i++)
        words.push(segment.slice(i, i + 2));
  }
  return words;
}
export const indexText = (text) => termsOf(text).join(" ");
const weak = new Set(
  "的 是 了 在 与 和 及 中 为 有 什么 如何 怎么 为什么 请问 需要 可以 这个 那个 进行 以及 之间 应该 解释 说明 介绍 关于 问题 根据 教材 内容 分析 对比 比较 不同 区别 作用 the and for are how what why when where with this that from please explain compare difference between does do is an of to in it a".split(
    " ",
  ),
);
export function queryTerms(text) {
  const all = [...new Set(termsOf(topicalText(text)))].filter(
    (t) => !weak.has(t),
  );
  // Preserve a late subject rather than silently truncating it after an intro.
  return all.length <= 64 ? all : [...all.slice(0, 16), ...all.slice(-48)];
}

// Discourse is not evidence. Split conversational wrappers before producing
// Chinese bigrams, so e.g. “字节到底包含多少位呢” retains 字节 and 位.
// Remove whole conversational phrases, then isolated grammatical words only.
// A global /时|地|中/ replacement corrupts 时钟、地理、集中; ICU word
// boundaries avoid that while adjacent retained Han segments remain joined.
const discourse =
  /(?:为了准备[^，。？！?！;；]{0,16}考试|按照我的理解程度|我刚开始学习|我已经看过书了|现在读这本书|这本书|这个教材|有一点困惑|有点不明白|不太明白|不明白|循序渐进地?|一步一步地?|详细地?|耐心地?|帮助我|带着我|帮我|让我|弄明白|想明白|希望你|能不能|可不可以|请你|讲解一下|解释一下|理解一下|重点是|谢谢你?|讲得简单易懂|不要直接给(?:出)?答案)/g;
const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const filler = new Set(
  "我 你 的 地 得 了 呢 吗 呀 在 为 与 和 及 中 时 当 但是 还是 现在 已经 按照 能否 请 请问 一下 一个 到底 究竟 应该 怎样 怎么 如何 为什么 是什么 有什么 多少 包含 需要 进行 得到 时候 反复 做 并 很 紧张 辅导".split(
    " ",
  ),
);
export function topicalText(text) {
  const cleaned = String(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(discourse, " ");
  return [...segmenter.segment(cleaned)]
    .map(({ segment }) => (filler.has(segment) ? " " : segment))
    .join("");
}

export function queryPlan(text) {
  const terms = queryTerms(text);
  const clauses = String(text)
    .split(/[，。；？！,;?!\n]+/)
    .map(queryTerms)
    .filter((x) => x.length >= 2);
  // Keep earlier context as a weak signal, without letting a long introduction
  // drown out the actual subject near the end of a natural-language question.
  const focus =
    String(text).length > 45 && clauses.length > 1 ? clauses.at(-1) : terms;
  // A single Han character embedded in text is not indexed independently.
  // Do not let such a unit/verb (位、除) veto an otherwise exact concept match.
  const multi = focus.filter((t) => t.length > 1);
  return { terms, focus: multi.length ? multi : focus };
}
