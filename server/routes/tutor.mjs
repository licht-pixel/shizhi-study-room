import {
  confusionOnly,
  knowledgeCardMessages,
  parseKnowledgeCard,
  knowledgeCardContent,
} from "../knowledge-card.mjs";
import { MODEL_LED_FLOW } from "../answer-policy.mjs";
import { createAnswerChannel } from "../ai-channel.mjs";
import { LEARNING_FLOW } from "../learning.mjs";
import { randomUUID } from "node:crypto";
import { transaction } from "../db.mjs";
import { conversationHistory } from "../conversation-context.mjs";
import { HttpError, requireText, rateLimiter } from "../security.mjs";
import {
  tutorDocumentHash,
  tutorEvidence,
  fitTutorMessages,
  parseTutorTurn,
  publicTutorState,
  tutorContent,
} from "../tutor.mjs";

export function registerTutorRoutes({
  app,
  db,
  now,
  owned,
  vectors,
  documents,
  pendingAI,
  settingsFor,
  checkBudget,
  request,
  learning,
  runLearningModel,
}) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS tutor_sessions(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,revision INTEGER NOT NULL CHECK(revision>0),state TEXT NOT NULL,updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS tutor_sessions_owner ON tutor_sessions(user_id);" +
      "CREATE TABLE IF NOT EXISTS tutor_turns(message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,state TEXT NOT NULL);" +
      "INSERT OR IGNORE INTO migrations VALUES(9,strftime('%Y-%m-%dT%H:%M:%fZ','now'));",
  );
  const get = (uid, id) => {
    const row = db
      .prepare(
        "SELECT state FROM tutor_sessions WHERE conversation_id=? AND user_id=?",
      )
      .get(id, uid);
    return row ? JSON.parse(row.state) : null;
  };
  const historyState = (messageId) => {
    const row = db
      .prepare("SELECT state FROM tutor_turns WHERE message_id=?")
      .get(messageId);
    return row ? JSON.parse(row.state) : null;
  };
  function verifyDocument(uid, state) {
    const doc = owned("knowledge", state.document_id, uid);
    for (const s of state.evidence) {
      if (s.edition_id) {
        // Check both ownership and continued availability of the pinned version.
        const edition = db
          .prepare(
            "SELECT e.id FROM document_editions e JOIN document_jobs j ON j.id=e.job_id WHERE e.id=? AND j.doc_id=? AND j.user_id=? AND e.status IN ('ready','legacy')",
          )
          .get(s.edition_id, doc.id, uid);
        if (!edition)
          throw new HttpError(
            409,
            "本轮教材版本已不可用，请开始新的分步辅导。历史作答仍保留。",
          );
      } else if (tutorDocumentHash(doc.body) !== state.document_hash) {
        throw new HttpError(
          409,
          "此教材没有固定版本且正文已变化，请新建分步辅导重新检索，避免混用新旧依据。",
        );
      }
    }
    return doc;
  }
  async function clarify(uid, conversationId, previous, confusion, channel) {
    const point = previous.points[previous.step_index];
    const pinnedEdition = previous.evidence[0]?.edition_id || null;
    const publication = documents.editions.publication(previous.document_id)?.id || null;
    if (publication !== pinnedEdition)
      throw new HttpError(409, "教材已发布新版本；为避免混用不同版本，请从新题目开始生成知识卡片。原辅导记录仍可查看。");
    const pinned = previous.evidence.filter((s) => point.evidence_ids.includes(s.evidence_id));
    if (!pinned.length)
      throw new HttpError(409, "当前知识点的教材依据已丢失，请重新开始辅导。");
    channel.onProgress("正在同一本教材中检索当前知识点…");
    const found = await vectors.search(uid, point.title.slice(0, 100), 6, {
      mode: "single",
      documentIds: [previous.document_id],
    });
    channel.signal.throwIfAborted();
    verifyDocument(uid, previous);
    if ((documents.editions.publication(previous.document_id)?.id || null) !== pinnedEdition)
      throw new HttpError(409, "教材在检索期间更新，请重新开始辅导后再生成知识卡片。");
    const existingChunks = new Set(pinned.map((s) => s.chunk_id));
    const extra = documents.editions.related(uid, found.sources)
      .filter((s) => s.doc_id === previous.document_id && (s.edition_id || null) === pinnedEdition)
      .filter((s) => {
        const chunk = db.prepare(
          "SELECT content FROM chunks WHERE id=? AND doc_id=? AND user_id=?",
        ).get(s.chunk_id || s.id || "", previous.document_id, uid);
        if (!chunk || chunk.content !== s.content)
          throw new HttpError(409, "知识库片段在检索期间发生变化，请重新检索。");
        if (existingChunks.has(s.chunk_id || s.id)) return false;
        existingChunks.add(s.chunk_id || s.id);
        return true;
      })
      .map((s) => ({ ...s, content: s.content.slice(0, 1600) }));
    const sources = tutorEvidence([...pinned, ...extra].slice(0, 6), previous.document_id);
    if (!sources.some((source) => point.evidence_ids.includes(source.evidence_id)))
      throw new HttpError(409, "当前知识点的固定原文已变化，本轮未生成卡片。");
    const settings = settingsFor(uid);
    if (!settings.model) throw new HttpError(400, "请选择并保存模型");
    checkBudget(uid);
    channel.onProgress("正在把教材内容整理成易懂的知识卡片…");
    const answer = await runLearningModel(
      uid,
      settings,
      knowledgeCardMessages(previous, point, confusion, sources),
      { signal: channel.signal, maxOutputTokens: 4096, stage: "knowledge-card" },
    );
    channel.signal.throwIfAborted();
    verifyDocument(uid, previous);
    if ((documents.editions.publication(previous.document_id)?.id || null) !== pinnedEdition)
      throw new HttpError(409, "教材在生成期间更新，本轮未保存卡片。");
    const card = parseKnowledgeCard(answer.text, point, sources, now());
    const next = {
      ...previous,
      revision: previous.revision + 1,
      cards: [...(previous.cards || []).filter((c) => c.concept_id !== point.id), card],
    };
    // A card is a learning aid, not a new assessment. Mark only this turn's
    // public snapshot so old history renders correctly without changing state.
    const state = { ...publicTutorState(next), event: "knowledge_card" };
    const content = knowledgeCardContent(card);
    transaction(db, () => {
      verifyDocument(uid, next);
      const updated = db.prepare(
        "UPDATE tutor_sessions SET revision=?,state=?,updated_at=? WHERE conversation_id=? AND user_id=? AND revision=?",
      ).run(next.revision, JSON.stringify(next), now(), conversationId, uid, previous.revision);
      if (!updated.changes)
        throw new HttpError(409, "教学进度已更新，本轮卡片未覆盖已有记录。请重新打开对话。");
      const put = db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)");
      put.run(randomUUID(), conversationId, "user", confusion, "[]", now());
      const messageId = randomUUID();
      put.run(messageId, conversationId, "assistant", content, JSON.stringify(card.sources), now());
      db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(messageId, JSON.stringify(state));
    });
    channel.result({
      conversation_id: conversationId,
      question: confusion,
      content,
      sources: card.sources,
      tutor: state,
      card,
      retrieval: {
        mode: "single",
        engine: found.retrieval?.engine || "textbook-search",
        selected_document_ids: [previous.document_id],
        reason: extra.length
          ? "同一本教材补检索并固定原文；卡片引用已经核对"
          : "已检索当前知识点，沿用固定的同版本原文；没有混用其他片段",
      },
      attachments: [],
    });
  }
  app.post("/api/ai/tutor", rateLimiter(20, 60000), async (req, res) => {
    const uid = req.user.id;
    if (
      req.body.attachment_ids !== undefined &&
      (!Array.isArray(req.body.attachment_ids) ||
        req.body.attachment_ids.length)
    )
      throw new HttpError(
        400,
        "分步辅导使用已入库教材和文字题干；请先在知识库完成资料入库。",
      );
    if (
      req.body.learning_flow !== undefined &&
      ![LEARNING_FLOW, MODEL_LED_FLOW].includes(req.body.learning_flow)
    )
      throw new HttpError(400, "教材分析版本无效");
    const modelLed = req.body.learning_flow === MODEL_LED_FLOW;
    const enhanced = req.body.learning_flow === LEARNING_FLOW || modelLed;
    const conversationId = req.body.conversation_id;
    let previous;
    if (conversationId) {
      if (req.body.analysis_id !== undefined)
        throw new HttpError(400, "已有辅导不能替换题目分析");
      owned("conversations", conversationId, uid);
      previous = get(uid, conversationId);
      if (!previous)
        throw new HttpError(
          409,
          "请开始新的分步辅导，不在普通对话中覆盖教学状态。",
        );
      if (previous.learning?.flow === "guided-learning-v3")
        throw new HttpError(409, "此会话使用统一分步学习，请刷新页面后继续。");
      if (req.body.revision !== previous.revision)
        throw new HttpError(
          409,
          "教学进度已更新，请重新打开这段对话后作答；本次未调用 AI。",
        );
      if (previous.status === "completed")
        throw new HttpError(
          409,
          "本轮练习已完成，请新建分步辅导开始下一个目标。",
        );
      if (
        (req.body.document_id !== undefined &&
          req.body.document_id !== previous.document_id) ||
        req.body.document_ids !== undefined ||
        req.body.retrieval_mode !== undefined ||
        req.body.retrieval_query !== undefined
      )
        throw new HttpError(
          400,
          "继续辅导时沿用已固定教材与证据；换教材或检索范围请新建对话。",
        );
    } else if (
      req.body.revision !== undefined ||
      req.body.document_ids !== undefined ||
      req.body.retrieval_mode !== undefined
    ) {
      throw new HttpError(400, "请只选择一本教材开始分步辅导。");
    }
    const requestedAction = req.body.action || (previous ? "answer" : "start");
    const action =
      previous && requestedAction === "answer" && confusionOnly(req.body.question)
        ? "clarify"
        : requestedAction;
    if (!(previous ? ["answer", "hint", "clarify"] : ["start"]).includes(action))
      throw new HttpError(400, "辅导动作无效");
    const inherited =
      !previous && req.body.analysis_id !== undefined
        ? learning.get(uid, req.body.analysis_id)
        : null;
    if (
      inherited &&
      (inherited.snapshots.length !== 1 ||
        !inherited.evidence.length ||
        ((inherited.answer_mode === "mixed" || inherited.flow === MODEL_LED_FLOW) &&
          inherited.coverage !== "sufficient") ||
        (req.body.question && req.body.question !== inherited.question) ||
        (req.body.document_id &&
          req.body.document_id !== inherited.snapshots[0].id) ||
        req.body.retrieval_query !== undefined)
    )
      throw new HttpError(
        400,
        "请沿用这份单教材分析的题目与依据；更换题目请重新分析。",
      );
    const question =
      action === "hint"
        ? "请给我当前步骤的一点提示，暂不推进。"
        : action === "clarify"
          ? requireText(req.body.question || "这一步我不懂", "不懂的地方", 300)
        : inherited?.question ||
          requireText(
            req.body.question,
            previous ? "本步作答" : "学习目标或文字题干",
            6000,
          );
    let seed, retrieval;
    const seedFromAnalysis = (analysis, solutionSeen = false) => ({
      goal: analysis.question,
      document_id: analysis.snapshots[0].id,
      document_title: analysis.snapshots[0].title,
      document_hash: analysis.snapshots[0].hash,
      evidence: analysis.evidence,
      learning: analysis,
      solution_seen: solutionSeen,
    });
    const lock = pendingAI.acquire(uid, conversationId);
    let channel;
    let settings;
    try {
      channel = createAnswerChannel(req, res);
      if (previous) {
        verifyDocument(uid, previous);
        retrieval = {
          engine: "pinned-tutor-evidence",
          mode: "single",
          selected_document_ids: [previous.document_id],
          reason: "沿用本轮教材证据，不用短作答重新检索",
        };
      } else if (inherited) {
        seed = seedFromAnalysis(inherited, true);
        verifyDocument(uid, seed);
        retrieval = {
          engine: "pinned-learning-analysis",
          mode: "single",
          selected_document_ids: [seed.document_id],
          reason: "复用已筛选证据与知识点，不重新检索；已展示过解答",
        };
      } else {
        const documentId = requireText(req.body.document_id, "教材", 100);
        const doc = owned("knowledge", documentId, uid);
        const editionId = documents.editions.publication(doc.id)?.id || null;
        const query =
          req.body.retrieval_query === undefined ||
          req.body.retrieval_query === ""
            ? question
            : requireText(req.body.retrieval_query, "教材关键词", 300);
        let result;
        if (modelLed) {
          settings = settingsFor(uid);
          if (!settings.model) throw new HttpError(400, "请选择并保存模型");
          result = await learning.prepareModelLed({
            uid,
            question,
            scope: { mode: "single", documentIds: [doc.id] },
            settings,
            channel,
            retrievalQuery: req.body.retrieval_query ? query : undefined,
          });
          if (!result.analysis?.evidence.length)
            throw new HttpError(
              422,
              "这本教材没有与本题相关的依据，未生成教材辅导。请补充资料或调整范围。",
            );
          if (result.analysis.reviewed_solution?.review_status !== "ready")
            throw new HttpError(
              422,
              "教材依据尚不完整，未完成解题复核，本轮未创建辅导。请先补充条件或教材资料。",
            );
          seed = seedFromAnalysis(result.analysis);
        } else {
          result = await vectors.search(uid, query, enhanced ? 12 : 6, {
            mode: "single",
            documentIds: [doc.id],
          });
          if (!result.sources.length)
            throw new HttpError(
              422,
              "这本教材未检索到匹配依据；请填写书中的关键词或补充资料。本次未调用外部 AI。",
            );
          // Do not pin stale excerpts to a newer publication while search is in flight.
          const freshDoc = owned("knowledge", documentId, uid);
          if (
            tutorDocumentHash(freshDoc.body) !== tutorDocumentHash(doc.body) ||
            (documents.editions.publication(doc.id)?.id || null) !== editionId
          )
            throw new HttpError(409, "教材正在更新，请稍后重新开始辅导。");
          if (enhanced) {
            settings = settingsFor(uid);
            if (!settings.model) throw new HttpError(400, "请选择并保存模型");
            const analysis = await learning.prepare({
              uid,
              question,
              sources: documents.editions.related(uid, result.sources),
              scope: { mode: "single", documentIds: [doc.id] },
              settings,
              channel,
            });
            seed = seedFromAnalysis(analysis);
            result.retrieval = {
              ...result.retrieval,
              refinement: LEARNING_FLOW,
              candidate_count: analysis.candidate_count,
              evidence_count: analysis.evidence.length,
              supplemental_queries: analysis.queries,
              coverage: analysis.coverage,
            };
          } else
            seed = {
              goal: question,
              document_id: doc.id,
              document_title: doc.title,
              document_hash: tutorDocumentHash(doc.body),
              evidence: tutorEvidence(
                documents.editions.related(uid, result.sources),
                doc.id,
              ),
            };
        }
        if (
          editionId &&
          seed.evidence.some((source) => source.edition_id !== editionId)
        )
          throw new HttpError(
            409,
            "教材证据的版本关联不完整，请检查原文或重新入库。",
          );
        verifyDocument(uid, seed);
        retrieval = result.retrieval;
      }
      if (action === "clarify") {
        await clarify(uid, conversationId, previous, question, channel);
        return;
      }
      settings = settingsFor(uid);
      if (!settings.model) throw new HttpError(400, "请选择并保存模型");
      checkBudget(uid);
      const messages = fitTutorMessages(previous, seed, action, question,
        conversationHistory(db, conversationId), settings);
      channel.onProgress("正在根据教材准备本步反馈和问题…");
      const answer = await runLearningModel(uid, settings, messages, {
        maxOutputTokens: 8192, signal: channel.signal, stage: "tutor",
      });
      channel.signal.throwIfAborted();
      if (seed?.learning && !inherited)
        learning.verify(uid, seed.learning, true);
      const next = parseTutorTurn(
        answer.text,
        previous,
        seed,
        action,
        question,
      );
      const state = publicTutorState(next);
      const content = tutorContent(next);
      const id = conversationId || randomUUID();
      transaction(db, () => {
        verifyDocument(uid, next);
        if (conversationId) {
          owned("conversations", id, uid);
          const update = db
            .prepare(
              "UPDATE tutor_sessions SET revision=?,state=?,updated_at=? WHERE conversation_id=? AND user_id=? AND revision=?",
            )
            .run(
              next.revision,
              JSON.stringify(next),
              now(),
              id,
              uid,
              previous.revision,
            );
          if (!update.changes)
            throw new HttpError(
              409,
              "教学进度已更新，本轮未覆盖已有作答。请重新打开对话。",
            );
        } else {
          db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(
            id,
            uid,
            "分步 · " + question.slice(0, 42),
            now(),
          );
          db.prepare("INSERT INTO tutor_sessions VALUES(?,?,?,?,?)").run(
            id,
            uid,
            next.revision,
            JSON.stringify(next),
            now(),
          );
        }
        const put = db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)");
        put.run(randomUUID(), id, "user", question, "[]", now());
        const messageId = randomUUID();
        put.run(
          messageId,
          id,
          "assistant",
          content,
          JSON.stringify(next.evidence),
          now(),
        );
        db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(
          messageId,
          JSON.stringify(state),
        );

      });
      channel.result({
        conversation_id: id,
        content,
        question,
        sources: next.evidence,
        retrieval,
        tutor: state,
        attachments: [],
      });
    } catch (error) {
      if (channel) channel.fail(error);
      else throw error;
    } finally {
      channel?.dispose();
      pendingAI.release(uid, lock);
    }
  });
  return { get, historyState };
}
