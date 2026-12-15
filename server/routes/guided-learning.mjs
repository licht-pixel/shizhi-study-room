import { randomUUID } from "node:crypto";
import { assertDialogueWithholdsAnswer } from "../guided-dialogue.mjs";
import { HttpError, requireText, rateLimiter } from "../security.mjs";
import { transaction } from "../db.mjs";
import { createAnswerChannel } from "../ai-channel.mjs";
import { retrievalScope } from "../retrieval.mjs";
import { conversationHistory } from "../conversation-context.mjs";
import { assertLearningInputFits } from "../learning-context.mjs";
import { createGuidedEvidence } from "../guided-evidence.mjs";
import {
  GUIDED_FLOW,
  guidedSolveMessages,
  parseGuidedSolve,
  guidedReviewMessages,
  parseGuidedReview,
  guidedConfusionOnly,
} from "../guided-learning.mjs";
import {
  fitTutorMessages,
  parseTutorTurn,
  publicTutorState,
  tutorContent,
} from "../tutor.mjs";
import {
  knowledgeCardMessages,
  parseKnowledgeCard,
  knowledgeCardContent,
} from "../knowledge-card.mjs";

import { isCardFollowUp } from "../dialogue-policy.mjs";

export function registerGuidedLearningRoutes({
  app,
  db,
  now,
  owned,
  vectors,
  documents,
  attachments,
  pendingAI,
  settingsFor,
  learning,
  runLearningModel,
  tutor,
}) {
  const evidenceService = createGuidedEvidence({
    db,
    owned,
    documents,
    vectors,
    learning,
    runLearningModel,
  });
  app.post("/api/ai/learn", rateLimiter(20, 60000), async (req, res) => {
    const uid = req.user.id;
    if (req.body.learning_flow !== GUIDED_FLOW)
      throw new HttpError(400, "分步学习版本无效，请刷新页面。");
    const conversationId = req.body.conversation_id;
    let previous;
    if (conversationId) {
      owned("conversations", conversationId, uid);
      previous = tutor.get(uid, conversationId);
      if (previous?.learning?.flow !== GUIDED_FLOW)
        throw new HttpError(
          409,
          "这段历史对话使用旧流程，请新建对话使用统一分步学习。",
        );
      if (req.body.revision !== previous.revision)
        throw new HttpError(
          409,
          "学习进度已更新，请重新打开对话后作答。本次未调用 AI。",
        );
      if (previous.status === "completed")
        throw new HttpError(409, "本题练习已完成，请新建对话开始下一题。");
      if (
        [
          "document_id",
          "document_ids",
          "retrieval_mode",
          "retrieval_query",
          "analysis_id",
        ].some((field) => req.body[field] !== undefined)
      )
        throw new HttpError(
          400,
          "继续本题沿用已固定的知识库范围，请新建对话更换范围。",
        );
    } else if (
      req.body.revision !== undefined ||
      req.body.analysis_id !== undefined
    ) {
      throw new HttpError(
        400,
        "新题目从内部解题开始，不接收旧进度或题目分析。",
      );
    }
    const mode = req.body.mode || previous?.learning.answer_mode || "chat";
    if (
      !["chat", "knowledge", "mixed"].includes(mode) ||
      (previous && mode !== previous.learning.answer_mode)
    )
      throw new HttpError(
        400,
        "本题的回答依据模式已固定，切换模式请新建对话。",
      );
    const attachmentIds = req.body.attachment_ids ?? [];
    const attached = attachments.select(uid, attachmentIds, conversationId);
    if (previous && attached.length)
      throw new HttpError(
        400,
        "当前步骤只接收作答或困惑，换题或添加材料请新建对话。",
      );
    const images = attached.filter((item) => item.kind === "image");
    if (
      images.length &&
      (req.body.imageConsent !== true || req.body.visionConfirmed !== true)
    )
      throw new HttpError(
        412,
        "请确认模型支持图片，并同意将本轮图片发送到已配置的 AI 接口。",
      );
    const requestedAction = req.body.action || (previous ? "answer" : "start");
    const action =
      previous &&
      requestedAction === "answer" &&
      guidedConfusionOnly(req.body.question) &&
      !isCardFollowUp(previous, req.body.question)
        ? "clarify"
        : requestedAction;
    if (
      !(previous ? ["answer", "hint", "clarify"] : ["start"]).includes(action)
    )
      throw new HttpError(400, "分步学习动作无效。");
    const question =
      action === "hint"
        ? "请给我当前步骤的一点提示，暂不推进。"
        : action === "clarify"
          ? requireText(req.body.question || "这一步我不懂", "不懂的地方", 6000)
          : requireText(
              req.body.question ||
                (images.length
                  ? "请识别图片中的题目；看不清的条件先指出，确认后逐步引导我解题。"
                  : ""),
              previous ? "你的消息" : "题目",
              6000,
            );
    let scope;
    if (!previous) {
      const docIds = [
        ...new Set(
          attached
            .filter((item) => item.kind === "document")
            .map((item) => item.doc_id),
        ),
      ];
      if (
        docIds.length &&
        ["document_id", "document_ids", "retrieval_mode"].some(
          (field) => req.body[field] !== undefined,
        )
      )
        throw new HttpError(
          400,
          "使用资料附件时，知识卡片只检索所附资料，请勿同时指定另一范围。",
        );
      if (
        req.body.document_id !== undefined &&
        (req.body.document_ids !== undefined ||
          req.body.retrieval_mode !== undefined)
      )
        throw new HttpError(400, "教材范围请勿重复指定。");
      scope = retrievalScope(
        db,
        uid,
        docIds.length
          ? { document_ids: docIds }
          : req.body.document_id !== undefined
            ? { document_ids: [req.body.document_id] }
            : req.body,
      );
      if (req.body.retrieval_query !== undefined)
        requireText(req.body.retrieval_query, "教材关键词", 300, 0);
    }
    const lock = pendingAI.acquire(uid, conversationId, attachmentIds);
    const traceId = randomUUID();
    let channel;
    try {
      channel = createAnswerChannel(req, res);
      const settings = settingsFor(uid);
      if (!settings.model) throw new HttpError(400, "请选择并保存模型。");
      const call = async (messages, stage, maxOutputTokens = 8192) => {
        channel.signal.throwIfAborted();
        assertLearningInputFits(settings, messages, maxOutputTokens, stage);
        return runLearningModel(uid, settings, messages, {
          signal: channel.signal,
          maxOutputTokens,
          stage,
          traceId,
        });
      };
      let seed, retrieval, next, card;
      if (!previous) {
        const snapshots = evidenceService.freeze(uid, scope);
        const imageUrls = images.map(
          (item) =>
            `data:${item.mime};base64,${Buffer.from(item.bytes).toString("base64")}`,
        );
        channel.onProgress("正在内部完成题目解答，暂不展示答案…");
        const solved = await call(
          guidedSolveMessages(question, imageUrls),
          "guided-solve",
          4096,
        );
        evidenceService.verify(uid, snapshots, true);
        const draft = parseGuidedSolve(solved.text);
        channel.onProgress("正在独立复核解答，并回顾每一步涉及的知识点…");
        const reviewed = await call(
          guidedReviewMessages(question, draft, imageUrls),
          "guided-review",
        );
        evidenceService.verify(uid, snapshots, true);
        let analysis = parseGuidedReview(
          reviewed.text,
          question,
          mode,
          scope,
          snapshots,
          settings.model,
        );
        analysis.retrieval_hint = req.body.retrieval_query?.trim() || "";
        if (mode !== "chat") {
          const grounded = await evidenceService.retrieve({
            uid,
            analysis,
            settings,
            channel,
            traceId,
          });
          const missing = grounded.concepts.filter(
            (p) => !p.source_indices.length,
          );
          if (mode === "knowledge" && missing.length)
            throw new HttpError(
              422,
              `知识库缺少这些知识点的依据：${missing.map((p) => p.title).join("、")}。请补充资料后重试；本轮未创建辅导。`,
            );
          analysis = {
            ...analysis,
            concepts: grounded.concepts,
            evidence: grounded.evidence,
            snapshots: grounded.snapshots,
            coverage: missing.length ? "partial" : "sufficient",
            gaps: missing.map(
              (p) => `${p.title}：暂未检索到教材依据，教学补充来自模型`,
            ),
          };
          retrieval = grounded.retrieval;
        }
        seed = {
          goal: question,
          learning: analysis,
          evidence: analysis.evidence,
          solution_seen: false,
          document_id: analysis.snapshots[0]?.id || null,
          document_title:
            analysis.snapshots.map((p) => p.title).join("、") ||
            "分步学习 · 自由发挥",
          document_hash: analysis.snapshots[0]?.hash || null,
        };
      } else {
        evidenceService.verify(uid, previous.learning.snapshots);
      }
      if (action === "clarify") {
        const point = previous.points[previous.step_index];
        const grounded = await evidenceService.retrieve({
          uid,
          analysis: previous.learning,
          concepts: [point],
          settings,
          channel,
          traceId,
        });
        const supported = grounded.concepts[0];
        if (!supported.source_indices.length)
          throw new HttpError(
            422,
            `知识库中暂未找到「${point.title}」的对应内容，未生成无依据的知识卡片。请补充资料后重试；当前待答问题和进度保持不变。`,
          );
        channel.onProgress(
          "正在根据检索原文和你的困惑，整理易懂的七栏知识卡片…",
        );
        const cardAnswer = await call(
          knowledgeCardMessages(
            previous,
            supported,
            question,
            grounded.evidence,
          ),
          "knowledge-card",
          4096,
        );
        evidenceService.verify(uid, grounded.snapshots, true);
        card = parseKnowledgeCard(
          cardAnswer.text,
          supported,
          grounded.evidence,
          now(),
        );
        if (previous.learning.dialogue_schema === 1)
          assertDialogueWithholdsAnswer({
            goal: previous.goal, review: previous.learning.reviewed_solution,
            output: card.problem_connection, acceptedAnswers: previous.accepted_answers || [],
          });
        // Card citations are local to its own sources; tutor citations stay stable across steps.
        const evidence = [...previous.evidence];
        for (const source of grounded.evidence)
          if (!evidence.some((s) => s.evidence_id === source.evidence_id))
            evidence.push({ ...source, index: evidence.length + 1 });
        // A card enriches the current point; it must not invalidate citations in
        // the frozen assessment question or the previous, already-valid lesson.
        const evidenceIds = [
          ...new Set([...supported.evidence_ids, ...point.evidence_ids]),
        ];
        const currentPoint = {
          ...point,
          origin: "knowledge",
          evidence_ids: evidenceIds,
          source_indices: evidenceIds.map(
            (id) => evidence.find((s) => s.evidence_id === id).index,
          ),
        };
        const points = previous.points.map((p) =>
          p.id === point.id ? currentPoint : p,
        );
        const concepts = previous.learning.concepts.map((p) =>
          p.id === point.id ? { ...p, ...currentPoint } : p,
        );
        const missing = concepts.filter((p) => !p.source_indices.length);
        next = {
          ...previous,
          revision: previous.revision + 1,
          points,
          evidence,
          cards: [
            ...(previous.cards || []).filter((c) => c.concept_id !== point.id),
            card,
          ],
          learning: {
            ...previous.learning,
            evidence,
            snapshots: grounded.snapshots,
            concepts,
            coverage: missing.length ? "partial" : "sufficient",
            gaps: missing.map(
              (p) => `${p.title}：暂未检索到教材依据，教学补充来自模型`,
            ),
          },
        };
        retrieval = grounded.retrieval;
      } else {
        channel.onProgress(
          previous
            ? "teach 正在理解你的消息，准备回应或作答反馈…"
            : "teach 正在根据解题步骤设计引导，只提出第一步问题…",
        );
        const messages = fitTutorMessages(previous, seed, action, question,
          conversationHistory(db, conversationId), settings);
        const answer = await call(messages, "tutor");
        evidenceService.verify(
          uid,
          (previous || seed).learning.snapshots,
          !previous,
        );
        next = parseTutorTurn(answer.text, previous, seed, action, question);
      }
      channel.signal.throwIfAborted();
      const state = {
        ...publicTutorState(next),
        ...(card ? { event: "knowledge_card" } : {}),
      };
      const content = card ? knowledgeCardContent(card) : tutorContent(next);
      const sources = card ? card.sources : next.evidence;
      const id = conversationId || randomUUID();
      transaction(db, () => {
        channel.signal.throwIfAborted();
        evidenceService.verify(
          uid,
          next.learning.snapshots,
          !!card || !previous,
        );
        if (previous) {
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
            throw new HttpError(409, "学习进度已更新，本轮未覆盖已有记录。");
        } else {
          db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(
            id,
            uid,
            question.slice(0, 50),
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
        const userId = randomUUID();
        put.run(userId, id, "user", question, "[]", now());
        attachments.bind(uid, attachmentIds, conversationId, id, userId);
        const assistantId = randomUUID();
        put.run(
          assistantId,
          id,
          "assistant",
          content,
          JSON.stringify(sources),
          now(),
        );
        db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(
          assistantId,
          JSON.stringify(state),
        );
      });
      channel.result({
        conversation_id: id,
        question,
        content,
        answer_mode: mode,
        sources,
        tutor: state,
        ...(card ? { card } : {}),
        retrieval: retrieval || null,
        attachments: attached.map(attachments.publicItem),
      });
    } catch (error) {
      if (channel) channel.fail(error);
      else throw error;
    } finally {
      channel?.dispose();
      pendingAI.release(uid, lock);
    }
  });
}
