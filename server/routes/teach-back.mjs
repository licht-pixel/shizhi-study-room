import { randomUUID } from "node:crypto";
import { transaction } from "../db.mjs";
import { HttpError } from "../security.mjs";
import { createAnswerChannel } from "../ai-channel.mjs";
import { ensureStudentEvidenceSchema, recordStudentEvidence } from "../student-evidence.mjs";
import { TEACH_BACK_LIMITS, ensureTeachBackSchema, createTeachBackSources, teachBackHash, teachBackStartInput, teachBackTurnInput, teachBackMessages, parseTeachBackPeer, parseTeachBackSummary, publicTeachBackSession, teachBackMarkdown, reflectionConceptKey } from "../teach-back.mjs";

export function registerTeachBackRoutes({ app, db, now, owned, documents, vectors, settingsFor, runLearningModel, pendingAI }) {
  ensureTeachBackSchema(db); ensureStudentEvidenceSchema(db);
  const sources = createTeachBackSources({ db, documents, vectors });
  const get = (uid, id) => owned("teach_back_sessions", id, uid);
  const view = row => publicTeachBackSession(db, row, sources);
  const replay = (uid, input, sessionId = null) => {
    const old = db.prepare("SELECT * FROM teach_back_requests WHERE user_id=? AND request_id=?").get(uid, input.request_id);
    if (!old) return null;
    if (old.input_hash !== teachBackHash({ sessionId, input })) throw new HttpError(409, "此请求 ID 已用于其他内容，请保留草稿并使用新请求。");
    return { ...view(get(uid, old.session_id)), replayed: true };
  };
  app.get("/api/teach-back", (req, res) => {
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    if (!Number.isSafeInteger(before) || before < 1) throw new HttpError(400, "历史游标无效。");
    const rows = db.prepare("SELECT rowid AS cursor,id,topic,status,version,updated_at FROM teach_back_sessions WHERE user_id=? AND rowid<? ORDER BY rowid DESC LIMIT 21").all(req.user.id, before);
    res.json({ items: rows.slice(0, 20), next_cursor: rows.length > 20 ? String(rows[19].cursor) : null });
  });
  app.get("/api/teach-back/:id", (req, res) => res.json(view(get(req.user.id, req.params.id))));
  app.get("/api/teach-back/:id/export", (req, res) => res.type("text/markdown").set("Content-Disposition", 'attachment; filename="teach-back.md"').send(teachBackMarkdown(view(get(req.user.id, req.params.id)))));

  async function submit(req, res, start) {
    const uid = req.user.id, sessionId = start ? null : req.params.id;
    const input = start ? teachBackStartInput(req.body) : teachBackTurnInput(req.body);
    if (!start) get(uid, sessionId);
    const previous = replay(uid, input, sessionId);
    if (previous) return res.json(previous);
    const row = start ? null : get(uid, sessionId);
    if (row && (row.version !== input.version || row.status !== "active")) throw new HttpError(409, "会话已更新或结束，请重新载入；草稿保留。");
    const turns = row ? view(row).turns : [];
    const action = start ? "start" : input.action, text = start ? input.explanation : input.text;
    if (action !== "finish" && turns.length >= TEACH_BACK_LIMITS.rounds) throw new HttpError(409, "已完成六轮，请结束并生成定性复盘。");
    const settings = settingsFor(uid), lock = pendingAI.acquire(uid, `teach-back:${sessionId || input.request_id}`);
    const channel = createAnswerChannel(req, res), signal = AbortSignal.any([channel.signal, AbortSignal.timeout(TEACH_BACK_LIMITS.timeoutMs)]);
    try {
      const source = row ? JSON.parse(row.source) : await sources.resolve(uid, input, signal);
      sources.verify(uid, source);
      const answer = await runLearningModel(uid, settings, teachBackMessages(source, turns, action, text), { signal, stage: "teach-back", maxOutputTokens: action === "finish" ? 4000 : 1800 });
      signal.throwIfAborted();
      const texts = [...turns.map(t => t.student_text), ...(action === "finish" ? [] : [text])];
      const summary = action === "finish" ? parseTeachBackSummary(answer.text, { source, texts }) : null;
      const peer = summary ? null : parseTeachBackPeer(answer.text, { source, texts, action, round: turns.length + 1 });
      const id = row?.id || randomUUID(), version = (row?.version || 0) + 1, stamp = now(), help = !!row?.help_used || action === "explain";
      transaction(db, () => {
        signal.throwIfAborted(); sources.verify(uid, source);
        if (row) {
          const current = get(uid, id);
          if (current.version !== input.version || current.status !== "active") throw new HttpError(409, "会话已在其他页面更新，当前草稿保留。");
          db.prepare("UPDATE teach_back_sessions SET version=?,status=?,help_used=?,summary=?,updated_at=? WHERE id=?")
            .run(version, summary ? "finished" : "active", Number(help), summary ? JSON.stringify(summary) : null, stamp, id);
        } else {
          if (db.prepare("SELECT count(*) n FROM teach_back_sessions WHERE user_id=?").get(uid).n >= TEACH_BACK_LIMITS.sessions) throw new HttpError(409, "最多保存 200 次讲解，请先回顾已有记录。");
          db.prepare("INSERT INTO teach_back_sessions VALUES(?,?,?,?,?,?,?,?,?,?)").run(id, uid, version, "active", source.topic, JSON.stringify(source), 0, null, stamp, stamp);
        }
        if (peer) db.prepare("INSERT INTO teach_back_turns VALUES(?,?,?,?,?,?,?)").run(randomUUID(), id, turns.length + 1, action, text, JSON.stringify(peer), stamp);
        db.prepare("INSERT INTO teach_back_requests VALUES(?,?,?,?,?)").run(uid, input.request_id, teachBackHash({ sessionId, input }), id, version);
        recordStudentEvidence(db, { id: `tb_${teachBackHash(uid + input.request_id)}`, userId: uid, kind: "teach_back", sourceId: id, conceptKey: reflectionConceptKey(source), createdAt: stamp,
          evidence: { phase: "reflection", outcome: summary?.assessment === "self_review" ? "self_review" : "uncertain", assessment_origin: "model", reported_assistance: "unknown", observed_assistance: help ? "explanation" : "none",
            details: { reopen_url: `/teach-back?session=${encodeURIComponent(id)}`, session_id: id, topic: source.topic, source_kind: source.kind, basis: source.basis, source_status: "current", summary: summary?.recap || peer.observation, uncertainty: "模型定性观察；未记录的站外帮助未知，不证明掌握或独立迁移。", action, version } } });
      });
      if (!res.headersSent) res.status(start ? 201 : 200);
      channel.result(view(get(uid, id)));
    } catch (error) {
      channel.fail(error.name === "TimeoutError" ? new HttpError(504, "同伴回复超时，本轮未保存；草稿和原请求可重试。") : error);
    } finally { channel.dispose(); pendingAI.release(uid, lock); }
  }
  app.post("/api/teach-back", (req, res) => submit(req, res, true));
  app.post("/api/teach-back/:id/turns", (req, res) => submit(req, res, false));
}
