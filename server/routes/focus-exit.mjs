import { transaction } from "../db.mjs";
import { HttpError } from "../security.mjs";
import { createAnswerChannel } from "../ai-channel.mjs";
import { ensureStudentEvidenceSchema } from "../student-evidence.mjs";
import { createTeachBackSources, teachBackStartInput, teachBackHash } from "../teach-back.mjs";
import { ensureFocusExitSchema, ensureFocusExitTicket, publicFocusExitTicket, focusExitActionInput, focusExitMessages, parseFocusExitPrompts, recordFocusExitEvidence } from "../focus-exit.mjs";

export function registerFocusExitRoutes({ app, db, now, owned, documents, vectors, settingsFor, runLearningModel, pendingAI }) {
  ensureFocusExitSchema(db); ensureStudentEvidenceSchema(db);
  const sources = createTeachBackSources({ db, documents, vectors });
  const get = (uid, id) => owned("focus_exit_tickets", id, uid);
  const view = row => publicFocusExitTicket(db, row, sources);
  const replay = (uid, id, input) => {
    const old = db.prepare("SELECT * FROM focus_exit_requests WHERE user_id=? AND request_id=?").get(uid, input.request_id);
    if (!old) return null;
    if (old.input_hash !== teachBackHash({ id, input }) || old.ticket_id !== id) throw new HttpError(409, "此请求 ID 已用于其他内容。");
    return { ...view(get(uid, id)), replayed: true };
  };
  const receipt = (uid, id, input) => db.prepare("INSERT INTO focus_exit_requests VALUES(?,?,?,?)").run(uid, input.request_id, teachBackHash({ id, input }), id);
  const editable = (row, version) => { if (row.version !== version || ["answered", "skipped"].includes(row.status)) throw new HttpError(409, "出门条已更新或结束，请重新载入，草稿保留。"); };
  app.get("/api/focus-exit", (req, res) => {
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isSafeInteger(before) || before < 1) throw new HttpError(400, "历史游标无效。");
    const rows = db.prepare("SELECT rowid AS cursor,id,focus_id,topic,status,version,updated_at FROM focus_exit_tickets WHERE user_id=? AND rowid<? ORDER BY rowid DESC LIMIT 21").all(req.user.id, before);
    res.json({ items: rows.slice(0, 20), next_cursor: rows.length > 20 ? String(rows[19].cursor) : null });
  });
  app.post("/api/focus-exit", (req, res) => {
    if (!req.body || typeof req.body.focus_id !== "string" || Object.keys(req.body).some(k => k !== "focus_id")) throw new HttpError(400, "请选择一条已结束的专注。");
    const focus = owned("focus", req.body.focus_id, req.user.id);
    const ticket = transaction(db, () => ensureFocusExitTicket(db, focus, now()));
    res.json(view(ticket));
  });
  app.get("/api/focus-exit/:id", (req, res) => res.json(view(get(req.user.id, req.params.id))));
  app.post("/api/focus-exit/:id/actions", (req, res) => {
    const uid = req.user.id, row = get(uid, req.params.id), input = focusExitActionInput(req.body);
    const previous = replay(uid, row.id, input); if (previous) return res.json(previous);
    transaction(db, () => {
      const current = get(uid, row.id); editable(current, input.version);
      const stamp = now(), status = input.action === "answer" ? "answered" : input.action === "skip" ? "skipped" : "deferred";
      // A changed source may still be reflected on as a labelled historical snapshot.
      const sourceStatus = view(current).source_status;
      db.prepare("UPDATE focus_exit_tickets SET version=version+1,status=?,answer=?,confidence=?,assistance=?,reflection=?,updated_at=? WHERE id=?")
        .run(status, input.answer, input.confidence, input.assistance, input.reflection, stamp, row.id);
      receipt(uid, row.id, input); recordFocusExitEvidence(db, current, input, stamp, sourceStatus);
    });
    res.json(view(get(uid, row.id)));
  });
  app.post("/api/focus-exit/:id/prompts", async (req, res) => {
    const uid = req.user.id, row = get(uid, req.params.id), { version, ...body } = req.body || {};
    if (!Number.isSafeInteger(version) || version < 1) throw new HttpError(400, "出门条版本无效。");
    // Reuse the same server-owned source resolver; no client source text is trusted.
    const parsed = teachBackStartInput({ ...body, explanation: "专注结束后的回忆提示" });
    if (Object.hasOwn(body, "explanation")) throw new HttpError(400, "生成提示不接收客户端讲解。");
    const input = { ...parsed, version, action: "prompts" }, previous = replay(uid, row.id, input);
    if (previous) return res.json(previous);
    editable(row, version);
    if (JSON.parse(row.prompts).origin === "model_generated") throw new HttpError(409, "此出门条已生成过提示，请完成或跳过本次回忆。");
    if (row.answer.trim() || row.reflection.trim()) throw new HttpError(409, "已保存回忆草稿，不再替换提示或来源；可继续原出门条。");
    const settings = settingsFor(uid), lock = pendingAI.acquire(uid, `focus-exit:${row.id}`), channel = createAnswerChannel(req, res);
    const signal = AbortSignal.any([channel.signal, AbortSignal.timeout(90000)]);
    try {
      const source = await sources.resolve(uid, parsed, signal);
      const response = await runLearningModel(uid, settings, focusExitMessages(source), { signal, stage: "focus-exit", maxOutputTokens: 1200 });
      signal.throwIfAborted(); const prompts = parseFocusExitPrompts(response.text, source);
      transaction(db, () => {
        signal.throwIfAborted(); sources.verify(uid, source); editable(get(uid, row.id), version);
        db.prepare("UPDATE focus_exit_tickets SET version=version+1,status='pending',topic=?,source=?,prompts=?,updated_at=? WHERE id=?")
          .run(source.topic, JSON.stringify(source), JSON.stringify(prompts), now(), row.id);
        receipt(uid, row.id, input);
      });
      channel.result(view(get(uid, row.id)));
    } catch (error) { channel.fail(error.name === "TimeoutError" ? new HttpError(504, "生成回忆问题超时；计时已结束，原出门条和草稿仍保留。") : error); }
    finally { channel.dispose(); pendingAI.release(uid, lock); }
  });
}
