import { HttpError, rateLimiter } from "../security.mjs";
import { transaction } from "../db.mjs";
import { digest, gradeQuestion } from "../question-bank.mjs";
import { parseLearningMetadata } from "../study-insights.mjs";
import { effectiveStudentAssistance, recordStudentEvidence } from "../student-evidence.mjs";
import { ensurePracticeEvidenceSchema, safePracticeQuestion, practiceConceptKey, practiceRequestId,
  practiceElapsed, priorPracticeExposure, recordPracticeExposure, strongestPracticeAssistance,
  practiceHintMessages, parsePracticeHint, hintObservedAssistance, PRACTICE_LIMITS } from "../practice-evidence.mjs";

export function registerPracticeEvidenceRoutes({ app, db, now, settingsFor, runLearningModel, pendingAI }) {
  ensurePracticeEvidenceSchema(db);
  db.prepare("UPDATE practice_actions SET status='failed',data=?,updated_at=? WHERE status='pending'")
    .run(JSON.stringify({ status: 409, error: "服务中断，提示未完成；本次请求不会自动重发，可另行申请提示" }), now());
  const json = (res, value, status = 200) => res.status(status).set("Cache-Control", "no-store").json(value);
  function questionFor(uid, bankId, questionId, revision) {
    const row = db.prepare(`SELECT q.* FROM bank_questions q JOIN question_banks b ON b.id=q.bank_id
      WHERE q.id=? AND q.bank_id=? AND q.user_id=? AND b.user_id=?`).get(questionId, bankId, uid, uid);
    if (!row) throw new HttpError(404, "题目不存在或不属于此题库");
    if (row.status !== "approved" || (revision !== undefined && row.revision !== revision))
      throw new HttpError(409, "题目已更新或尚未审核，请重新打开当前版本");
    return { ...JSON.parse(row.data), id: row.id, bank_id: row.bank_id, revision: row.revision, status: row.status, ordinal: row.ordinal };
  }
  function sessionFor(uid, id) {
    const session = db.prepare("SELECT * FROM practice_sessions WHERE id=? AND user_id=?").get(id, uid);
    if (!session) throw new HttpError(404, "练习会话不存在或不属于当前账号");
    questionFor(uid, session.bank_id, session.question_id, session.revision);
    return session;
  }
  const pendingFor = id => db.prepare("SELECT id,kind,created_at FROM practice_actions WHERE session_id=? AND status='pending' LIMIT 1").get(id);
  function project(session) {
    const data = JSON.parse(session.data), prior = JSON.parse(session.previous_exposure);
    // Restoring an answer-bearing result is still exposure for any later active attempt.
    if (data.result || data.reference_answer !== undefined || data.explanation !== undefined)
      recordPracticeExposure(db, session.user_id, session.question_id, session.revision, "session_restore", now());
    return { id: session.id, bank_id: session.bank_id, question_id: session.question_id, revision: session.revision,
      session_revision: session.version, status: session.status, started_at: session.started_at, updated_at: session.updated_at,
      elapsed_seconds: practiceElapsed(session, now()), phase: session.phase, observed_assistance: session.observed_assistance,
      answer_previously_exposed: prior.answer_previously_exposed, exposure_provenance: prior.records,
      same_question_delay_seconds: data.same_question_delay_seconds,
      question: safePracticeQuestion(questionFor(session.user_id, session.bank_id, session.question_id, session.revision)),
      draft: data.draft, hints: data.hints, pending_action: pendingFor(session.id) || null,
      ...(data.explanation !== undefined ? { explanation: data.explanation } : {}),
      ...(data.reference_answer !== undefined ? { reference_answer: data.reference_answer } : {}), result: data.result || null };
  }
  function actionInput(req, kind) {
    const body = req.body || {}, id = practiceRequestId(body.request_id);
    if (!Number.isSafeInteger(body.session_revision) || body.session_revision < 1) throw new HttpError(400, "练习会话版本无效");
    return { id, hash: digest({ ...body, kind }), kind };
  }
  function previousAction(session, action) {
    const prior = db.prepare("SELECT * FROM practice_actions WHERE id=?").get(action.id);
    if (!prior) return null;
    if (prior.user_id !== session.user_id || prior.session_id !== session.id || prior.input_hash !== action.hash)
      throw new HttpError(409, "请求ID已用于其他练习内容");
    if (prior.status === "pending") throw new HttpError(409, "提示正在生成，请读取会话状态；不要重复申请");
    if (prior.status === "failed") { const error = JSON.parse(prior.data); throw new HttpError(error.status, error.error); }
    return prior;
  }
  function assertWritable(session, body, status = "active") {
    if (pendingFor(session.id)) throw new HttpError(409, "提示请求尚未结束，请等待后再保存或提交");
    if (session.status !== status || session.version !== body.session_revision)
      throw new HttpError(409, "练习状态已变化，请重新读取会话后继续");
  }
  function saveAction(session, action, status = "completed", data = {}) {
    const stamp = now();
    db.prepare("INSERT INTO practice_actions VALUES(?,?,?,?,?,?,?,?,?)")
      .run(action.id, session.user_id, session.id, action.kind, action.hash, status, JSON.stringify(data), stamp, stamp);
  }
  function updateSession(session, data, { status = session.status, observed = session.observed_assistance, pause = false, resume = false } = {}) {
    const stamp = now();
    const updated = db.prepare(`UPDATE practice_sessions SET data=?,status=?,observed_assistance=?,version=version+1,
      active_seconds=?,active_since=?,updated_at=? WHERE id=? AND user_id=? AND version=?`)
      .run(JSON.stringify(data), status, strongestPracticeAssistance(session.observed_assistance, observed),
        pause ? practiceElapsed(session, stamp) : session.active_seconds, pause ? null : resume ? stamp : session.active_since,
        stamp, session.id, session.user_id, session.version);
    if (updated.changes !== 1) throw new HttpError(409, "练习状态已变化，请重新读取");
  }
  function draftInput(body) {
    const answer = body.answer ?? "";
    if (typeof answer !== "string" || answer.length > 4000) throw new HttpError(400, "作答草稿最多4000字");
    return { answer, ...parseLearningMetadata(body) };
  }
  const collection = "/api/question-banks/:id/questions/:question/practice-sessions";
  app.get(collection, (req, res) => {
    const q = questionFor(req.user.id, req.params.id, req.params.question);
    const row = db.prepare(`SELECT * FROM practice_sessions WHERE user_id=? AND question_id=? AND revision=?
      ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,rowid DESC LIMIT 1`).get(req.user.id, q.id, q.revision);
    json(res, transaction(db, () => ({ session: row ? project(row) : null, question: safePracticeQuestion(q) })));
  });
  app.post(collection, rateLimiter(60, 60000), (req, res) => {
    const uid = req.user.id, id = practiceRequestId(req.body.request_id);
    const q = questionFor(uid, req.params.id, req.params.question, req.body.revision);
    if (req.body.revision !== q.revision) throw new HttpError(409, "请指定当前已审核题目版本");
    const result = transaction(db, () => {
      const prior = db.prepare("SELECT * FROM practice_sessions WHERE id=?").get(id);
      if (prior) {
        if (prior.user_id !== uid || prior.question_id !== q.id || prior.revision !== q.revision)
          throw new HttpError(409, "开始请求ID已用于其他内容");
        return { session: project(prior), replayed: true };
      }
      const active = db.prepare("SELECT * FROM practice_sessions WHERE user_id=? AND question_id=? AND revision=? AND status='active'").get(uid, q.id, q.revision);
      if (active) return { session: project(active), replayed: true };
      const previous = priorPracticeExposure(db, uid, q.id, q.revision), stamp = now();
      const data = { draft: { answer: "", confidence: "unknown", assistance: "unknown" }, hints: [],
        same_question_delay_seconds: previous.last_attempt_at ? Math.max(0, Math.floor((Date.parse(stamp) - Date.parse(previous.last_attempt_at)) / 1000)) : null };
      db.prepare(`INSERT INTO practice_sessions(id,user_id,bank_id,question_id,revision,data,previous_exposure,phase,active_since,started_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, uid, q.bank_id, q.id, q.revision, JSON.stringify(data), JSON.stringify(previous),
          previous.last_attempt_at ? "same_question_retest" : "initial", stamp, stamp, stamp);
      return { session: project(sessionFor(uid, id)), replayed: false };
    });
    json(res, result.session, result.replayed ? 200 : 201);
  });
  app.get("/api/practice-sessions/:session", (req, res) => json(res, transaction(db, () => project(sessionFor(req.user.id, req.params.session)))));

  for (const kind of ["draft", "abandon", "resume"]) app.post(`/api/practice-sessions/:session/${kind}`, (req, res) => {
    const action = actionInput(req, kind);
    const value = transaction(db, () => {
      const session = sessionFor(req.user.id, req.params.session);
      if (previousAction(session, action)) return project(session);
      assertWritable(session, req.body, kind === "resume" ? "abandoned" : "active");
      const data = JSON.parse(session.data);
      if (kind !== "resume") data.draft = draftInput(req.body);
      if (kind === "resume" && db.prepare("SELECT 1 FROM practice_sessions WHERE user_id=? AND question_id=? AND revision=? AND status='active'").get(session.user_id, session.question_id, session.revision))
        throw new HttpError(409, "此题已有另一条进行中的练习，请先恢复那次会话");
      updateSession(session, data, { status: kind === "abandon" ? "abandoned" : "active", pause: kind === "abandon", resume: kind === "resume" });
      saveAction(session, action);
      return project(sessionFor(req.user.id, session.id));
    });
    json(res, value);
  });

  app.post("/api/practice-sessions/:session/assistance", rateLimiter(30, 60000), async (req, res) => {
    const kind = req.body.kind;
    if (!["hint", "explanation", "answer"].includes(kind)) throw new HttpError(400, "请选择提示、讲解或答案");
    const action = actionInput(req, `assistance:${kind}`);
    const initial = sessionFor(req.user.id, req.params.session);
    if (previousAction(initial, action)) return json(res, transaction(db, () => project(initial)));
    assertWritable(initial, req.body);
    const question = questionFor(initial.user_id, initial.bank_id, initial.question_id, initial.revision);
    const data = JSON.parse(initial.data);
    if (kind !== "hint") {
      if (kind === "explanation" && !question.explanation) throw new HttpError(409, "这道题没有已审核讲解，可继续作答或主动查看答案");
      const value = transaction(db, () => {
        const session = sessionFor(req.user.id, initial.id); assertWritable(session, req.body);
        if (kind === "answer") data.reference_answer = question.answer;
        else data.explanation = question.explanation;
        // Reviewed explanations may contain the solution; they are always answer-level help.
        updateSession(session, data, { observed: "answer" });
        recordPracticeExposure(db, session.user_id, question.id, question.revision, `practice_${kind}`, now());
        saveAction(session, action);
        return project(sessionFor(req.user.id, session.id));
      });
      return json(res, value);
    }
    if (req.body.ai_consent !== true) throw new HttpError(400, "申请 AI 提示前需主动同意发送题干与选项");
    if (req.body.level !== data.hints.length + 1 || req.body.level > PRACTICE_LIMITS.hints)
      throw new HttpError(409, "提示需按1—3级依次申请，已展示的提示不会再次生成");
    const settings = settingsFor(req.user.id), lock = pendingAI.acquire(req.user.id, `practice:${initial.id}`);
    try {
      transaction(db, () => {
        const current = sessionFor(req.user.id, initial.id); assertWritable(current, req.body);
        updateSession(current, data); saveAction(current, action, "pending");
      });
      const signal = AbortSignal.timeout(60000);
      const output = await runLearningModel(req.user.id, settings, practiceHintMessages(question, req.body.level, data.hints),
        { signal, totalTimeoutMs: 60000, idleTimeoutMs: 45000, maxOutputTokens: 700, maxAttempts: 1, stage: "practice-hint", traceId: action.id });
      signal.throwIfAborted();
      const hint = parsePracticeHint(output.text), observed = hintObservedAssistance(hint, question);
      const value = transaction(db, () => {
        if (db.prepare("SELECT disabled FROM users WHERE id=?").get(req.user.id)?.disabled !== 0) throw new HttpError(401, "账号状态已变化，请重新登录");
        const current = sessionFor(req.user.id, initial.id), currentData = JSON.parse(current.data);
        if (current.status !== "active") throw new HttpError(409, "练习状态已变化，未展示提示");
        currentData.hints.push({ level: req.body.level, text: hint, origin: "ai_supplement", observed_assistance: observed, created_at: now() });
        updateSession(current, currentData, { observed });
        if (observed === "answer") recordPracticeExposure(db, req.user.id, question.id, question.revision, "hint_answer_content", now());
        db.prepare("UPDATE practice_actions SET status='completed',data='{}',updated_at=? WHERE id=?").run(now(), action.id);
        return project(sessionFor(req.user.id, initial.id));
      });
      return json(res, value);
    } catch (error) {
      const status = [400, 401, 404, 409, 429, 502, 503, 504].includes(error.status) ? error.status : 502;
      const message = status === 502 ? "AI 提示未完成或格式异常；未展示虚构提示，草稿仍保留。请检查个人 AI 设置后另行申请，或继续作答" : error.message;
      db.prepare("UPDATE practice_actions SET status='failed',data=?,updated_at=? WHERE id=? AND status='pending'")
        .run(JSON.stringify({ status, error: message }), now(), action.id);
      throw new HttpError(status, message);
    } finally { pendingAI.release(req.user.id, lock); }
  });

  function submit(req, res, sessionId = req.params.session) {
    const action = actionInput(req, "submit");
    const value = transaction(db, () => {
      const session = sessionFor(req.user.id, sessionId);
      if (req.params.question && (req.params.question !== session.question_id || req.params.id !== session.bank_id || req.body.revision !== session.revision))
        throw new HttpError(409, "作答与练习会话的题目或版本不一致");
      if (previousAction(session, action)) return { result: project(session).result, replayed: true };
      assertWritable(session, req.body);
      const q = questionFor(session.user_id, session.bank_id, session.question_id, session.revision);
      const input = draftInput(req.body);
      if (input.confidence === "unknown" || input.assistance === "unknown")
        throw new HttpError(400, "提交前请主动选择把握与站外帮助情况");
      const graded = gradeQuestion(q, input.answer), data = JSON.parse(session.data);
      const prior = JSON.parse(session.previous_exposure), observed = session.observed_assistance;
      const effective = effectiveStudentAssistance(input.assistance, observed);
      const evidence = recordStudentEvidence(db, { id: action.id, userId: req.user.id, kind: "practice", sourceId: session.id,
        questionId: q.id, revision: q.revision, conceptKey: practiceConceptKey(q), createdAt: now(), evidence: {
          confidence: input.confidence, reported_assistance: input.assistance, observed_assistance: observed,
          outcome: graded.outcome, assessment_origin: q.type === "short_answer" ? "none" : "deterministic",
          phase: session.phase, answer_previously_exposed: prior.answer_previously_exposed, elapsed_seconds: practiceElapsed(session, now()),
          details: { bank_id: q.bank_id, attempt_id: action.id, exposure_provenance: prior.records,
            same_question_delay_seconds: data.same_question_delay_seconds, observed_scope: "in_app_only", duration_scope: "server_wall_time_capped_4h",
            uncertainty: q.type === "short_answer" ? "未自动评分；需自行核对" : "规则核对仅对应本题已审核答案，不证明长期掌握或迁移" } } });
      const learning = { confidence: input.confidence, assistance: prior.answer_previously_exposed ? "answer" : effective };
      const result = { id: action.id, ...graded, stem: q.stem, options: q.options, reference_answer: q.answer,
        explanation: q.explanation, learning, evidence: evidence.evidence, evidence_id: evidence.id, session_id: session.id };
      db.prepare("INSERT INTO bank_attempts VALUES(?,?,?,?,?,?,?,?,?)").run(action.id, q.id, q.bank_id, req.user.id, q.revision,
        graded.answer, graded.outcome, JSON.stringify({ ...result, type: q.type, learning_request: { confidence: input.confidence, assistance: input.assistance } }), now());
      data.result = result; data.draft = input;
      updateSession(session, data, { status: "completed", pause: true });
      recordPracticeExposure(db, req.user.id, q.id, q.revision, "attempt_result", now());
      saveAction(session, action);
      return { result, replayed: false };
    });
    return json(res, value.result, value.replayed ? 200 : 201);
  }
  app.post("/api/practice-sessions/:session/submit", rateLimiter(60, 60000), (req, res) => submit(req, res));
  return { submit };
}
