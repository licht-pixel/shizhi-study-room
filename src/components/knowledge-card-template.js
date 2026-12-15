export const KNOWLEDGE_CARD_TEMPLATE_VERSION = "review-card-v1";
export const KNOWLEDGE_CARD_SECTIONS = Object.freeze([
  { key: "definition", label: "是什么", hint: "用一句话说明定义、公式和适用条件。" },
  { key: "plain_explanation", label: "换个说法", hint: "用自己的话、熟悉的事物解释，不只抄术语。" },
  { key: "key_points", label: "抓住这几点", hint: "列出 2–4 条关键条件、符号、单位或判断步骤。" },
  { key: "example", label: "自拟小例子", hint: "换一组条件，写清判断或计算过程及结果。" },
  { key: "problem_connection", label: "怎么用在本题", hint: "写出本题何处用到它，不替代待答问题的作答。" },
  { key: "common_mistake", label: "容易混淆", hint: "记录一个常见错误，以及辨别或避免它的办法。" },
  { key: "quick_check", label: "自己试试", hint: "写一个不看讲解就能尝试回答的小问题。" },
]);

const text = (value) => typeof value === "string" ? value.replace(/\u0000/g, "").trim() : "";
const line = (value) => text(value).replace(/\s+/g, " ");
const missing = "（未记录，可自行补充）";

// Export only already-public card fields. Never serialize the conversation,
// tutor state, internal solution, model configuration or authenticated URLs.
export function exportableKnowledgeCard(card = {}) {
  const sources = Array.isArray(card.sources) ? card.sources : [];
  const result = {
    title: text(card.title) || "未命名知识点",
    created_at: line(card.created_at),
    ...(text(card.original_goal) ? { original_goal: text(card.original_goal) } : {}),
    ...(text(card.conversation_title) ? { conversation_title: line(card.conversation_title) } : {}),
    sources: sources.filter((source) => source && typeof source === "object").map((source) => {
      const page = source.page_number ?? source.page;
      return {
        index: Number.isSafeInteger(source.index) && source.index > 0 ? source.index : null,
        title: text(source.title) || "未命名教材",
        edition_id: line(source.edition_id) || "未记录",
        page: Number.isSafeInteger(page) && page > 0 ? page : null,
        content: text(source.content) || "（未记录原文）",
      };
    }),
  };
  for (const { key } of KNOWLEDGE_CARD_SECTIONS) {
    result[key] = key === "key_points"
      ? (Array.isArray(card[key]) ? card[key].map(text).filter(Boolean) : [])
      : text(card[key]);
  }
  return result;
}

export function knowledgeCardFilename(cards, format = "html", date = new Date()) {
  const label = cards.length === 1 ? text(cards[0].title) || "未命名知识点" : `本次知识卡片-${cards.length}张`;
  // A fixed prefix avoids Windows reserved basenames; trim controls and path separators.
  const safe = Array.from(label.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/\s+/g, " ").replace(/[. ]+$/g, "")).slice(0, 55).join("");
  const stamp = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return `知识复习卡-${safe || "未命名"}-${stamp}.${format === "markdown" ? "md" : "html"}`;
}

function reviewRecord() {
  return [
    "## 我的复述与复习记录",
    "",
    "- 不看讲解，用自己的话复述：________________",
    "- 我仍容易混淆的地方：________________",
    "- 下次想再试的一道题：________________",
    "",
    "| 复习日期 | 看讲解前：能说清 / 有遗漏 / 需重学 | 本次发现的问题 | 下次复习日期 |",
    "| --- | --- | --- | --- |",
    "|  |  |  |  |",
    "|  |  |  |  |",
    "|  |  |  |  |",
  ].join("\n");
}

export function knowledgeCardsMarkdown(cards, { goal = "" } = {}) {
  const normalized = cards.map(exportableKnowledgeCard);
  if (!normalized.length) throw new Error("还没有可导出的知识卡片。先在对话中针对知识点求助。");
  return [
    "# 知识点复习卡",
    "",
    `模板：${KNOWLEDGE_CARD_TEMPLATE_VERSION} · 共 ${normalized.length} 张`,
    "",
    "> 先回答回忆问题，再核对讲解，最后记录自己的复述。导出和复习不改变辅导进度，也不代表已经掌握。",
    "> 本文件含卡片已引用的教材摘录，不含整本教材；分享前请检查其中的个人题目和资料内容。",
    ...(text(goal) ? ["", "## 原题 / 学习目标", "", text(goal)] : []),
    ...normalized.flatMap((card, index) => [
      "", "---", "", `# ${index + 1}. ${line(card.title)}`,
      ...(card.created_at ? ["", `生成时间：${card.created_at}`] : []),
      ...(card.conversation_title ? ["", `来源对话：${card.conversation_title}`] : []),
      ...(card.original_goal ? ["", "## 本卡原题 / 学习目标", "", card.original_goal] : []),
      "", "## 正面 · 先回忆", "", card.quick_check || "请用自己的话说清这个知识点，并举一个例子。",
      "", "我的回答：________________",
      "", "## 背面 · 再核对讲解",
      ...KNOWLEDGE_CARD_SECTIONS.flatMap(({ key, label }) => [
        "", `### ${label}`, "",
        key === "key_points" ? (card[key].map((point) => `- ${point}`).join("\n") || missing) : card[key] || missing,
      ]),
      "", "## 教材原文与版本", "",
      ...(card.sources.length ? card.sources.flatMap((source) => [
        `### ${source.index ? `[${source.index}] ` : ""}${line(source.title)}`,
        "", `版本：${source.edition_id} · ${source.page ? `原文第 ${source.page} 页` : "未分页 / 页码未记录"}`,
        "", source.content.split("\n").map((part) => `> ${part}`).join("\n"), "",
      ]) : ["未记录教材来源。不要把此卡当作已有教材依据。"]),
      "", reviewRecord(),
    ]),
    "",
  ].join("\n");
}

export function knowledgeCardBlankTemplate() {
  return [
    "# 知识点复习卡 · 空白模板", "", `模板：${KNOWLEDGE_CARD_TEMPLATE_VERSION}`,
    "", "- 知识点名称：", "- 原题 / 学习目标：", "- 整理日期：",
    "", "## 正面 · 先回忆", "", "不看讲解，我要尝试回答的问题：", "", "我的回答：",
    "", "## 背面 · 再核对讲解",
    ...KNOWLEDGE_CARD_SECTIONS.flatMap(({ label, hint }) => ["", `### ${label}`, "", `> ${hint}`, "", "（在这里填写）"]),
    "", "## 教材原文与版本", "", "- [1] 书名 / 资料名：", "- 版本：", "- 原文页码：", "- 对应原文摘录：",
    "", "> 每一处引用编号须对应实际原文；没有查到的内容请明确标记，不编造出处。",
    "", reviewRecord(), "", "> 建议：先回忆 → 查漏补缺 → 隔一段时间再尝试。复习记录由自己填写，不自动判定掌握。", "",
  ].join("\n");
}

export function downloadKnowledgeCardFile(contents, filename, type) {
  const blob = new Blob(["\uFEFF", contents], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    // Keep the URL alive long enough for browsers that start downloads asynchronously.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
