export const GUIDED_FLOW = "guided-learning-v3";
export function learningRequest({
  mode,
  conversationId,
  tutor,
  question,
  request = {},
}) {
  const requested = request.mode || mode;
  const transfer = requested === "tutor" && !!request.analysis_id;
  const guided =
    tutor?.flow === GUIDED_FLOW ||
    (!conversationId &&
      !transfer &&
      ["chat", "knowledge", "mixed", "tutor"].includes(requested));
  const answerMode = guided
    ? tutor?.answer_mode || (requested === "tutor" ? "knowledge" : requested)
    : requested;
  return {
    endpoint: guided
      ? "/ai/learn"
      : requested === "tutor"
        ? "/ai/tutor"
        : "/ai/chat",
    body: {
      question: request.action === "hint" ? undefined : question,
      conversation_id: conversationId || undefined,
      ...request,
      mode: answerMode,
      learning_flow: guided ? GUIDED_FLOW : "model-led-v2",
    },
  };
}
// Card sources have local indices; progress links use the current tutor's global indices.
export function tutorSources(state, messages) {
  const sources = new Map(
    messages.flatMap((m) => m.sources || []).map((s) => [s.evidence_id, s]),
  );
  const current = new Map();
  for (const point of state?.points || [])
    point.evidence_ids.forEach((id, i) => {
      const source = sources.get(id);
      if (source)
        current.set(id, { ...source, index: point.source_indices[i] });
    });
  return [...current.values()];
}
