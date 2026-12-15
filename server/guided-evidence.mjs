import { HttpError } from "./security.mjs";
import { learningHash, learningCandidates } from "./learning.mjs";
import { fitLearningCandidates } from "./learning-context.mjs";
import {
  guidedEvidenceMessages,
  parseGuidedEvidence,
} from "./guided-learning.mjs";

export function createGuidedEvidence({
  db,
  owned,
  documents,
  vectors,
  learning,
  runLearningModel,
}) {
  const snapshot = (uid, id) => {
    const doc = owned("knowledge", id, uid);
    return {
      id,
      title: doc.title,
      hash: learningHash(doc.body),
      edition_id: documents.editions.publication(id)?.id || null,
    };
  };
  const freeze = (uid, scope) =>
    scope.documentIds.map((id) => snapshot(uid, id));
  const verify = (uid, snapshots, fresh = false) =>
    learning.verify(uid, { snapshots }, fresh);
  async function retrieve({
    uid,
    analysis,
    concepts = analysis.concepts,
    settings,
    channel,
    traceId,
  }) {
    let snapshots = analysis.snapshots.map((pin) => ({ ...pin }));
    let scope =
      snapshots.length && analysis.scope.mode !== "library"
        ? {
            mode: snapshots.length === 1 ? "single" : "compare",
            documentIds: snapshots.map((p) => p.id),
          }
        : analysis.scope;
    const all = [];
    let retrieval = { engine: "guided-knowledge", mode: scope.mode };
    const verifyAll = () => verify(uid, snapshots, true);
    verifyAll();
    // One bounded lookup per reviewed concept. A short student reply never becomes a search query.
    for (const point of concepts) {
      channel.signal.throwIfAborted();
      channel.onProgress(`正在检索知识点「${point.title}」的知识库原文…`);
      const query = [point.title, analysis.retrieval_hint]
        .filter(Boolean)
        .join(" ");
      const found = await vectors.search(uid, query, 6, scope);
      verifyAll();
      const related = documents.editions.related(uid, found.sources);
      for (const source of related) {
        if (
          scope.documentIds.length &&
          !scope.documentIds.includes(source.doc_id)
        )
          continue;
        // Auto selects just one book; only an explicitly broad scope may combine books.
        if (
          scope.mode === "auto" &&
          snapshots.length &&
          source.doc_id !== snapshots[0].id
        )
          continue;
        let pin = snapshots.find((p) => p.id === source.doc_id);
        if (!pin) {
          pin = snapshot(uid, source.doc_id);
          snapshots.push(pin);
        }
        if ((source.edition_id || null) !== pin.edition_id)
          throw new HttpError(
            409,
            "知识库版本在检索期间变化，请重新开始本题。",
          );
        const chunk = db
          .prepare(
            "SELECT content FROM chunks WHERE id=? AND doc_id=? AND user_id=?",
          )
          .get(source.chunk_id || source.id || "", source.doc_id, uid);
        if (
          !chunk ||
          typeof source.content !== "string" ||
          !chunk.content.includes(source.content)
        )
          throw new HttpError(
            409,
            "知识库原文已变化，本轮未保存卡片或教学进度。",
          );
        all.push({
          ...source,
          title: pin.title,
          chunk_id: source.chunk_id || source.id,
        });
      }
      if (snapshots.length && analysis.scope.mode !== "library")
        scope = {
          mode: snapshots.length === 1 ? "single" : "compare",
          documentIds: snapshots.map((p) => p.id),
        };
      retrieval = { ...found.retrieval, mode: scope.mode };
    }
    verifyAll();
    const candidates = learningCandidates(all);
    let grounded = {
      evidence: [],
      concepts: concepts.map((p) => ({
        ...p,
        source_indices: [],
        evidence_ids: [],
        origin: "model",
      })),
    };
    let budget;
    if (candidates.length) {
      channel.onProgress("正在核对检索原文是否真正支持当前知识点…");
      const packed = fitLearningCandidates(
        candidates,
        (items) => guidedEvidenceMessages(analysis.question, concepts, items),
        settings,
        4096,
        "guided-evidence",
      );
      budget = packed.budget;
      const answer = await runLearningModel(uid, settings, packed.messages, {
        signal: channel.signal,
        maxOutputTokens: 4096,
        stage: "guided-evidence",
        traceId,
      });
      verifyAll();
      grounded = parseGuidedEvidence(answer.text, concepts, packed.candidates);
    }
    return {
      ...grounded,
      snapshots,
      retrieval: {
        ...retrieval,
        selected_document_ids: snapshots.map((p) => p.id),
        candidate_count: candidates.length,
        ...(budget ? { candidate_budget: budget } : {}),
        evidence_count: grounded.evidence.length,
        reason: grounded.evidence.length
          ? "已检索并核对知识点对应原文；只使用固定范围与版本"
          : "本次未找到支持当前知识点的知识库原文",
      },
    };
  }
  return { freeze, verify, retrieve };
}
