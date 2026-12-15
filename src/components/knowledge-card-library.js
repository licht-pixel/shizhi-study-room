export const KNOWLEDGE_CARDS_CHANGED = "study-knowledge-cards-changed";

export function filterKnowledgeCards(entries, query = "", conversationId = "") {
  const words = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return entries.filter(entry => {
    if (conversationId && entry.conversation_id !== conversationId) return false;
    const card = entry.card;
    const haystack = [card.title, card.definition, card.plain_explanation, card.example,
      card.problem_connection, card.common_mistake, card.quick_check, ...(card.key_points || []),
      entry.goal, entry.conversation_title, ...(card.sources || []).map(source => source.title)]
      .join(" ").toLocaleLowerCase();
    return words.every(word => haystack.includes(word));
  });
}

export function knowledgeCardConversationHref(conversationId) {
  return "/ai?conversation=" + encodeURIComponent(conversationId);
}

export function libraryExportCards(entries) {
  return entries.map(entry => ({ ...entry.card, original_goal: entry.goal, conversation_title: entry.conversation_title }));
}

// Opening a source is deliberate: a URL change alone must never erase a local
// composer (including attachment/tool drafts) or replace an in-flight request.
export function pendingCardConversation(search, currentId) {
  const target = new URLSearchParams(search).get("conversation") || "";
  return target && target !== currentId ? target : "";
}
