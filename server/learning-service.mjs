import { randomUUID } from "node:crypto";
import { TEACHING_SCHEMA } from "./teaching-content.mjs";
import {
  MODEL_LED_FLOW,
  problemPlanMessages,
  parseProblemPlan,
} from "./answer-policy.mjs";
import { HttpError } from "./security.mjs";
import {
  solutionDraftMessages,
  parseSolutionDraft,
  solutionReviewMessages,
  parseSolutionReview,
} from "./solution-review.mjs";
import { assertLearningInputFits, fitLearningCandidates, fitLearningPrompt } from "./learning-context.mjs";
import { fitConversationHistory } from "./conversation-context.mjs";
import { teachingSnapshot } from "./teaching-skill.mjs";
import {
  learningHash,
  learningCandidates,
  analysisMessages,
  parseLearningAnalysis,
  publicLearning,
} from "./learning.mjs";

export function createLearningService({
  db,
  owned,
  documents,
  vectors,
  runModel,
  now,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS learning_contexts(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    state TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS learning_contexts_owner ON learning_contexts(user_id);
    INSERT OR IGNORE INTO migrations VALUES(10,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  function verify(uid, context, fresh = false) {
    for (const snapshot of context.snapshots) {
      const doc = owned("knowledge", snapshot.id, uid);
      if (
        fresh &&
        ((documents.editions.publication(doc.id)?.id || null) !==
          snapshot.edition_id ||
          learningHash(doc.body) !== snapshot.hash)
      )
        throw new HttpError(
          409,
          "教材在分析期间更新，本轮未保存，请重新提交。",
        );
      if (snapshot.edition_id) {
        const available = db
          .prepare(
            "SELECT e.id FROM document_editions e JOIN document_jobs j ON j.id=e.job_id WHERE e.id=? AND j.doc_id=? AND j.user_id=? AND e.status IN ('ready','legacy')",
          )
          .get(snapshot.edition_id, doc.id, uid);
        if (!available)
          throw new HttpError(409, "已固定的教材版本不可用，请重新分析题目。");
      } else if (learningHash(doc.body) !== snapshot.hash) {
        throw new HttpError(
          409,
          "未版本化的教材正文已变化，请重新分析，避免混用依据。",
        );
      }
    }
  }
  async function prepare({
    uid,
    question,
    sources,
    scope,
    settings,
    channel = {},
    plan,
    imageUrls = [],
    answerMode = "knowledge",
    finalOnly = false,
    history = [],
    traceId,
  }) {
    let candidates = learningCandidates(sources);
    const snapshots = [...new Set(candidates.map((s) => s.doc_id))].map(
      (id) => {
        const doc = owned("knowledge", id, uid);
        return {
          id,
          title: doc.title,
          hash: learningHash(doc.body),
          edition_id: documents.editions.publication(id)?.id || null,
        };
      },
    );
    if (!candidates.length)
      throw new HttpError(422, "没有可供分析的教材依据，本次未调用外部 AI。");
    const checkCandidates = (items) => {
      for (const s of items) {
        const snapshot = snapshots.find((d) => d.id === s.doc_id);
        if (!snapshot || (s.edition_id || null) !== snapshot.edition_id)
          throw new HttpError(409, "教材证据版本不一致，请重新检索。");
        const chunk = db
          .prepare(
            "SELECT content FROM chunks WHERE id=? AND doc_id=? AND user_id=?",
          )
          .get(s.chunk_id || "", s.doc_id, uid);
        if (!chunk || !chunk.content.includes(s.content))
          throw new HttpError(
            409,
            "教材检索片段已更新，请重新检索，避免把旧片段关联到新版本。",
          );
      }
    };
    checkCandidates(candidates);
    const context = {
      id: randomUUID(),
      schema_version: 1,
      teaching_schema: TEACHING_SCHEMA,
      ...(plan
        ? { flow: MODEL_LED_FLOW, answer_mode: answerMode, problem_plan: plan }
        : {}),
      question,
      snapshots,
      scope,
      model: settings.model,
      ...teachingSnapshot,
    };
    const call = async (items, final, gaps = [], queries = [], followUp = false) => {
      channel.signal?.throwIfAborted();
      verify(uid, context, true);
      channel.onProgress?.(
        final
          ? "正在核对补查证据与必要知识点…"
          : "正在分析题意、精筛原文与梳理前置知识…",
      );
      const packed = fitLearningCandidates(items, (submitted, candidateBudget) =>
        analysisMessages(question, submitted, { final, gaps, queries, plan, imageUrls, candidateBudget }),
        settings, 8192, followUp ? "analysis-refine" : "analysis");
      const fixedMessages = packed.messages;
      context.candidate_budget = packed.budget;
      const selected = fitConversationHistory(history, fixedMessages, settings, 8192);
      const answer = await runModel(
        uid, settings, [fixedMessages[0], ...selected, fixedMessages[1]],
        { signal: channel.signal, maxOutputTokens: 8192,
          stage: followUp ? "analysis-refine" : "analysis", traceId },
      );
      verify(uid, context, true);
      return parseLearningAnalysis(answer.text, packed.candidates, {
        final,
        requireTeaching: true,
      });
    };
    let analysis = await call(candidates, finalOnly);
    const queries = analysis.queries;
    if (queries.length) {
      channel.onProgress?.("正在同一教材版本内补查相关概念…");
      const fixedScope = {
        mode: snapshots.length === 1 ? "single" : "compare",
        documentIds: snapshots.map((s) => s.id),
      };
      const extra = [];
      // Bounded sequential searches: no autonomous tool loop or cross-library widening.
      for (const query of queries) {
        channel.signal?.throwIfAborted();
        verify(uid, context, true);
        const found = await vectors.search(uid, query, 6, fixedScope);
        verify(uid, context, true);
        const related = documents.editions.related(uid, found.sources);
        checkCandidates(related);
        extra.push(...related);
      }
      const selected = candidates.filter((s) =>
        analysis.evidence.some(
          (e) =>
            e.doc_id === s.doc_id &&
            e.chunk_id === s.chunk_id &&
            s.content.includes(e.content),
        ),
      );
      candidates = learningCandidates([...selected, ...extra, ...candidates]);
      analysis = await call(candidates, true, analysis.gaps, queries, true);
    }
    if (analysis.coverage === "insufficient" && answerMode !== "mixed")
      throw new HttpError(
        422,
        "精筛后教材依据仍不足：" +
          analysis.gaps.join("；") +
          "。请补充题目条件或资料，本轮未创建对话。",
      );
    if (
      answerMode !== "mixed" &&
      scope.mode === "compare" &&
      scope.documentIds.some(
        (id) => !analysis.evidence.some((s) => s.doc_id === id),
      )
    )
      throw new HttpError(
        422,
        "精筛后部分所选教材没有直接相关证据，本轮不生成跨书比较；请调整题目或范围。",
      );
    verify(uid, context, true);
    return {
      ...context,
      ...analysis,
      queries,
      candidate_count: candidates.length,
    };
  }
  async function prepareModelLed({
    uid,
    question,
    scope,
    settings,
    channel = {},
    imageUrls = [],
    answerMode = "knowledge",
    retrievalQuery,
    history = [],
    traceId,
  }) {
    channel.signal?.throwIfAborted();
    const snapshot = (id) => {
      const d = owned("knowledge", id, uid);
      return {
        id,
        title: d.title,
        hash: learningHash(d.body),
        edition_id: documents.editions.publication(id)?.id || null,
      };
    };
    // Freeze explicitly selected books before the planning call; auto locks its first hit book.
    let pins = scope.documentIds.map(snapshot);
    const verifyPins = () => verify(uid, { snapshots: pins }, true);
    channel.onProgress?.("正在理解题意、图形条件并规划所需知识…");
    const fixedPlan = problemPlanMessages(question, imageUrls, answerMode);
    assertLearningInputFits(settings, fixedPlan, 4096, "plan");
    const selected = fitConversationHistory(history, fixedPlan, settings, 4096);
    const response = await runModel(
      uid, settings, [fixedPlan[0], ...selected, fixedPlan[1]],
      { signal: channel.signal, maxOutputTokens: 4096, stage: "plan", traceId },
    );
    verifyPins();
    const plan = parseProblemPlan(response.text, answerMode);
    const queries = retrievalQuery
      ? [retrievalQuery, ...plan.queries].slice(0, 2)
      : plan.queries;
    const all = [];
    let retrieval = {
      mode: scope.mode,
      engine: "model-planned",
      selected_document_ids: [],
      missing_document_ids: [],
      reason: queries.length ? "" : "本题无需强行引用教材",
    };
    let fixedScope = scope;
    for (const query of [...new Set(queries)]) {
      channel.signal?.throwIfAborted();
      verifyPins();
      channel.onProgress?.("正在按题目所需概念检索教材…");
      const found = await vectors.search(uid, query, 12, fixedScope);
      verifyPins();
      retrieval = found.retrieval;
      const related = documents.editions.related(uid, found.sources);
      if (!pins.length && related.length) {
        pins = [...new Set(related.map((s) => s.doc_id))].map(snapshot);
        fixedScope = {
          mode: pins.length === 1 ? "single" : "compare",
          documentIds: pins.map((p) => p.id),
        };
      }
      all.push(...related);
    }
    verifyPins();
    const candidates = learningCandidates(all);
    let analysis;
    if (candidates.length) {
      analysis = await prepare({
        uid,
        question,
        sources: candidates,
        scope,
        settings,
        channel,
        plan,
        imageUrls,
        answerMode,
        finalOnly: true,
        history,
        traceId,
      });
      verifyPins();
    } else {
      analysis = {
        id: randomUUID(),
        schema_version: 1,
        teaching_schema: TEACHING_SCHEMA,
        flow: MODEL_LED_FLOW,
        answer_mode: answerMode,
        question,
        question_summary: plan.question_summary,
        conditions: plan.conditions,
        coverage: "insufficient",
        gaps: queries.length ? ["本次没有找到与题目相关的教材依据"] : [],
        evidence: [],
        concepts: [],
        queries: [],
        snapshots: pins,
        scope,
        model: settings.model,
        ...teachingSnapshot,
        problem_plan: plan,
        candidate_count: 0,
      };
    }
    analysis.snapshots = pins;
    verify(uid, analysis, true);
    if (
      analysis.coverage === "sufficient" &&
      analysis.evidence.length &&
      analysis.concepts.some((point) => point.kind !== "extension")
    ) {
      channel.signal?.throwIfAborted();
      channel.onProgress?.("正在形成可核对的解题步骤…");
      const draftResponse = await runModel(
        uid, settings, solutionDraftMessages(question, analysis),
        { signal: channel.signal, maxOutputTokens: 4096,
          stage: "solution-draft", traceId },
      );
      verify(uid, analysis, true);
      const draft = parseSolutionDraft(draftResponse.text);
      channel.signal?.throwIfAborted();
      channel.onProgress?.("正在逐步复核解题与知识点的具体用法…");
      const reviewResponse = await runModel(
        uid, settings, fitLearningPrompt(
          (detail) => solutionReviewMessages(question, analysis, draft, imageUrls, detail),
          settings, 8192, "solution-review"),
        { signal: channel.signal, maxOutputTokens: 8192,
          stage: "solution-review", traceId },
      );
      verify(uid, analysis, true);
      analysis.reviewed_solution = parseSolutionReview(reviewResponse.text, analysis);
    }
    return {
      analysis,
      sources: analysis.evidence,
      retrieval: {
        ...retrieval,
        selected_document_ids: analysis.snapshots.map((s) => s.id),
        missing_document_ids: scope.documentIds.filter(
          (id) => !analysis.evidence.some((s) => s.doc_id === id),
        ),
        planned_queries: queries,
        refinement: MODEL_LED_FLOW,
        candidate_count: analysis.candidate_count,
        ...(analysis.candidate_budget ? { candidate_budget: analysis.candidate_budget } : {}),
        refinement_performed: candidates.length > 0,
        evidence_count: analysis.evidence.length,
        coverage: analysis.coverage,
      },
    };
  }
  function save(uid, context, messageId) {
    verify(uid, context);
    db.prepare("INSERT INTO learning_contexts VALUES(?,?,?,?,?)").run(
      context.id,
      uid,
      messageId,
      JSON.stringify(context),
      now(),
    );
  }
  function get(uid, id) {
    if (typeof id !== "string" || id.length > 100)
      throw new HttpError(400, "题目分析标识无效");
    const row = db
      .prepare("SELECT state FROM learning_contexts WHERE id=? AND user_id=?")
      .get(id, uid);
    if (!row) throw new HttpError(404, "题目分析不存在或已删除");
    const context = JSON.parse(row.state);
    verify(uid, context);
    return context;
  }
  function historyState(uid, messageId) {
    const row = db
      .prepare(
        "SELECT state FROM learning_contexts WHERE message_id=? AND user_id=?",
      )
      .get(messageId, uid);
    return row ? publicLearning(JSON.parse(row.state)) : null;
  }
  return { prepare, prepareModelLed, verify, save, get, historyState };
}
