import { randomUUID } from "node:crypto";
import { HttpError, requireText, rateLimiter } from "../security.mjs";
import { transaction } from "../db.mjs";
import { createAnswerChannel } from "../ai-channel.mjs";
import { recordStudentEvidence } from "../student-evidence.mjs";
import { ensureDiagnosticInquirySchema, emptyInquiry, inquiryHash, inquiryInput, inquiryRequestId, inquiryVersion,
  inquiryMessages, inquiryConceptKey, parseInitialInquiry, parseInquiryTurn } from "../diagnostic-inquiry.mjs";

const keyFor = id => `diagnostic-inquiry:${id}`;
function requestBody(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new HttpError(400, "诊断请求格式无效");
  return req.body;
}
function pageNumber(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max)
    throw new HttpError(400, "分页参数无效");
  return Number(value);
}
export function registerDiagnosticInquiryRoutes({ app, db, now, owned, vectors, documents, settingsFor, runLearningModel, pendingAI }) {
  ensureDiagnosticInquirySchema(db);
  const find = (uid, id) => {
    const row = db.prepare("SELECT * FROM diagnostic_inquiries WHERE id=? AND user_id=?").get(id, uid);
    if (!row) throw new HttpError(404, "鉴别记录不存在");
    return row;
  };
  const receipt = (uid, id) => db.prepare("SELECT * FROM diagnostic_inquiry_requests WHERE user_id=? AND request_id=?").get(uid, id);
  function publicRow(row) {
    return { id: row.id, question: row.question, work: row.work, document_id: row.document_id, version: row.version,
      state: JSON.parse(row.state), sources: JSON.parse(row.sources), draft: JSON.parse(row.draft), draft_version: row.draft_version,
      created_at: row.created_at, updated_at: row.updated_at, busy: pendingAI.has(row.user_id, keyFor(row.id)) };
  }
  function respond(req, res, value, status = 200) {
    res.status(status);
    const channel = createAnswerChannel(req, res);
    try { channel.result(value); } finally { channel.dispose(); }
  }
  function existing(uid, requestId, hash, sessionId, kind) {
    const previous = receipt(uid, requestId);
    if (previous && (previous.input_hash !== hash || previous.kind !== kind || sessionId && previous.session_id !== sessionId))
      throw new HttpError(409, "这个请求ID已用于不同内容，请保留原请求重试或创建新请求");
    return previous;
  }
  function snapshot(uid, id) {
    const doc = owned("knowledge", id, uid);
    return { doc_id: id, hash: inquiryHash([doc.title, doc.body]), edition_id: documents.editions.publication(id)?.id || null, chunks: [] };
  }
  function verifySources(uid, pins, signal) {
    signal?.throwIfAborted();
    for (const pin of pins) {
      const current = snapshot(uid, pin.doc_id);
      if (pin.hash !== current.hash || pin.edition_id !== current.edition_id)
        throw new HttpError(409, "教材内容或发布版本已变化，本轮未推进。请用当前教材新建鉴别");
      for (const item of pin.chunks) {
        const chunk = db.prepare("SELECT content FROM chunks WHERE id=? AND doc_id=? AND user_id=?").get(item.id, pin.doc_id, uid);
        if (!chunk || inquiryHash(chunk.content) !== item.hash) throw new HttpError(409, "教材片段已变化，本轮未推进；请重新开始鉴别");
      }
    }
  }
  async function retrieve(uid, row, signal) {
    const pins = JSON.parse(row.pins), sources = [], seen = new Set();
    verifySources(uid, pins, signal);
    const result = await vectors.search(uid, `${row.question}\n${row.work}`.slice(0, 1000), 4,
      { mode: row.document_id ? "single" : "library", documentIds: row.document_id ? [row.document_id] : [] });
    signal.throwIfAborted();
    for (const source of documents.editions.related(uid, result.sources)) {
      if (sources.length === 4) break;
      const id = source.chunk_id || source.id;
      if (seen.has(id)) continue;
      if (row.document_id && source.doc_id !== row.document_id) throw new HttpError(502, "检索返回了所选教材之外的片段");
      const doc = owned("knowledge", source.doc_id, uid);
      let pin = pins.find(p => p.doc_id === source.doc_id);
      if (!pin) { pin = snapshot(uid, source.doc_id); pins.push(pin); }
      const chunk = db.prepare("SELECT content FROM chunks WHERE id=? AND doc_id=? AND user_id=?").get(id, source.doc_id, uid);
      if (!chunk || typeof source.content !== "string" || !source.content.trim() || !chunk.content.includes(source.content) ||
          (source.edition_id || null) !== pin.edition_id) throw new HttpError(409, "检索原文或教材版本已变化，请重试");
      seen.add(id); pin.chunks.push({ id, hash: inquiryHash(chunk.content) });
      sources.push({ chunk_id: id, doc_id: doc.id, title: doc.title, edition_id: pin.edition_id,
        page_number: Number.isSafeInteger(source.page_number ?? source.page) ? (source.page_number ?? source.page) : null,
        content: source.content.slice(0, 1200) });
    }
    verifySources(uid, pins, signal);
    return { sources, pins };
  }
  function verifyInput(row, uid, signal) {
    signal.throwIfAborted();
    const current = find(uid, row.id);
    const input = { question: current.question, work: current.work, document_id: current.document_id };
    if (current.version !== row.version || current.input_hash !== row.input_hash || inquiryHash(input) !== row.input_hash || current.state !== row.state)
      throw new HttpError(409, "作答或鉴别版本已更新，本轮未推进。请打开最新记录后继续");
  }
  function saveReceipt(uid, requestId, sessionId, kind, hash, payload) {
    db.prepare("INSERT INTO diagnostic_inquiry_requests(user_id,request_id,session_id,kind,input_hash,payload,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(uid, requestId, sessionId, kind, hash, JSON.stringify(payload), now());
  }
  async function generate(req, res, row, requestId, reply = null) {
    const uid = req.user.id, initial = reply === null;
    const settings = settingsFor(uid), lock = pendingAI.acquire(uid, keyFor(row.id));
    let channel;
    try {
      channel = createAnswerChannel(req, res);
      const signal = AbortSignal.any([channel.signal, AbortSignal.timeout(90000)]);
      channel.onProgress(initial ? "正在检索教材并保留不同可能错因（1次模型请求）…" : "正在逐字核对本轮回答与各项假设（1次模型请求）…");
      verifyInput(row, uid, signal);
      const context = initial ? await retrieve(uid, row, signal) : { sources: JSON.parse(row.sources), pins: JSON.parse(row.pins) };
      verifySources(uid, context.pins, signal);
      const state = JSON.parse(row.state);
      const response = await runLearningModel(uid, settings, inquiryMessages({ input: row, state, sources: context.sources, reply: reply || "" }),
        { signal, stage: initial ? "diagnose-error" : "repair-check", traceId: requestId, maxOutputTokens: 4200 });
      signal.throwIfAborted();
      const next = initial ? parseInitialInquiry(response.text, { work: row.work, sources: context.sources })
        : parseInquiryTurn(response.text, { state, work: row.work, reply, sources: context.sources });
      const result = transaction(db, () => {
        verifyInput(row, uid, signal); verifySources(uid, context.pins, signal);
        const update = db.prepare(`UPDATE diagnostic_inquiries SET version=version+1,state=?,sources=?,pins=?,draft='{}',
          draft_version=draft_version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND input_hash=?`)
          .run(JSON.stringify(next), JSON.stringify(context.sources), JSON.stringify(context.pins), now(), row.id, uid, row.version, row.input_hash);
        if (update.changes !== 1) throw new HttpError(409, "鉴别版本冲突，本轮未推进");
        const meaningful = next.trail.at(-1)?.decisions.some(d => d.evidence.some(e => e.turn === next.round && e.effect !== "context"));
        if (!initial && (meaningful || next.status === "completed")) {
          recordStudentEvidence(db, { id: randomUUID(), userId: uid, kind: "diagnostic", sourceId: row.id,
            conceptKey: inquiryConceptKey(next.concept), createdAt: now(), evidence: {
              assessment_origin: "model", observed_assistance: next.summary.remediation ? "explanation" : "none", reported_assistance: "unknown", phase: "reflection",
              // Support for an explanation is not a correctness or mastery assessment.
              outcome: "uncertain",
              details: { hypotheses: next.hypotheses.map(h => ({ id: h.id, status: h.status })), round: next.round,
                conclusion: next.summary.conclusion, uncertainty: next.summary.uncertainty,
                information: next.trail.at(-1).information, next_step: next.summary.next_step },
            } });
        }
        const saved = { ...publicRow(find(uid, row.id)), busy: false };
        db.prepare("UPDATE diagnostic_inquiry_requests SET response=? WHERE user_id=? AND request_id=? AND response IS NULL")
          .run(JSON.stringify(saved), uid, requestId);
        return saved;
      });
      if (!res.headersSent) res.status(initial ? 201 : 200);
      channel.result(result);
    } catch (error) {
      const failure = error.name === "TimeoutError" ? new HttpError(504, "鉴别超时，已保留上次状态和本轮草稿，可重试") : error;
      if (channel) channel.fail(failure); else throw failure;
    } finally { channel?.dispose(); pendingAI.release(uid, lock); }
  }
  app.get("/api/diagnostic-inquiries", (req, res) => {
    const limit = pageNumber(req.query.limit, 20, 50), before = pageNumber(req.query.before, Number.MAX_SAFE_INTEGER);
    const rows = db.prepare("SELECT rowid AS cursor,* FROM diagnostic_inquiries WHERE user_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?")
      .all(req.user.id, before, limit + 1);
    res.json({ items: rows.slice(0, limit).map(row => { const state = JSON.parse(row.state);
      return { id: row.id, question: row.question, concept: state.concept, status: state.status, round: state.round, version: row.version,
        created_at: row.created_at, updated_at: row.updated_at, busy: pendingAI.has(req.user.id, keyFor(row.id)) }; }),
    next_cursor: rows.length > limit ? String(rows[limit - 1].cursor) : null });
  });
  app.get("/api/diagnostic-inquiries/:id", (req, res) => res.json(publicRow(find(req.user.id, req.params.id))));
  app.post("/api/diagnostic-inquiries", rateLimiter(20, 60000), async (req, res) => {
    const body = requestBody(req);
    const uid = req.user.id, requestId = inquiryRequestId(body.request_id), input = inquiryInput(body), hash = inquiryHash(input);
    let previous = existing(uid, requestId, hash, null, "start");
    if (previous?.response) return respond(req, res, JSON.parse(previous.response));
    let row;
    if (previous) row = find(uid, previous.session_id);
    else {
      const pins = input.document_id ? [snapshot(uid, input.document_id)] : [];
      const id = randomUUID(), stamp = now();
      transaction(db, () => {
        db.prepare(`INSERT INTO diagnostic_inquiries(id,user_id,question,work,document_id,input_hash,state,pins,draft,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, uid, input.question, input.work, input.document_id, hash,
          JSON.stringify(emptyInquiry()), JSON.stringify(pins), JSON.stringify({ request_id: requestId }), stamp, stamp);
        saveReceipt(uid, requestId, id, "start", hash, input);
      });
      row = find(uid, id);
    }
    if (row.version !== 0 || JSON.parse(row.state).status !== "draft") throw new HttpError(409, "这次鉴别已开始，请读取当前记录");
    await generate(req, res, row, requestId);
  });
  app.post("/api/diagnostic-inquiries/:id/turns", rateLimiter(30, 60000), async (req, res) => {
    const body = requestBody(req);
    const uid = req.user.id, row = find(uid, req.params.id), requestId = inquiryRequestId(body.request_id);
    const payload = { version: inquiryVersion(body.version), reply: requireText(body.reply, "本轮回答", 3000) };
    const hash = inquiryHash(payload), previous = existing(uid, requestId, hash, row.id, "turn");
    if (previous?.response) return respond(req, res, JSON.parse(previous.response));
    if (pendingAI.has(uid, keyFor(row.id))) throw new HttpError(409, "本次鉴别仍在处理，请等待或停止后重试");
    if (row.version !== payload.version || JSON.parse(row.state).status !== "active") throw new HttpError(409, "鉴别版本已变更或已经结束，请读取最新记录");
    transaction(db, () => {
      if (!previous) saveReceipt(uid, requestId, row.id, "turn", hash, payload);
      db.prepare("UPDATE diagnostic_inquiries SET draft=?,draft_version=draft_version+1 WHERE id=? AND user_id=? AND version=?")
        .run(JSON.stringify({ reply: payload.reply, request_id: requestId }), row.id, uid, payload.version);
    });
    await generate(req, res, row, requestId, payload.reply);
  });
  app.put("/api/diagnostic-inquiries/:id/draft", (req, res) => {
    const body = requestBody(req);
    const uid = req.user.id, row = find(uid, req.params.id), version = inquiryVersion(body.version), draftVersion = inquiryVersion(body.draft_version, "草稿版本");
    if (pendingAI.has(uid, keyFor(row.id))) throw new HttpError(409, "本轮正在处理，请停止后再保存草稿");
    if (version !== row.version || draftVersion !== row.draft_version || JSON.parse(row.state).status !== "active") throw new HttpError(409, "草稿或鉴别版本已变化，请先读取最新记录");
    if (typeof body.reply !== "string" || body.reply.length > 3000) throw new HttpError(400, "回答草稿格式无效");
    const previous = JSON.parse(row.draft), draft = { reply: body.reply, request_id: previous.reply === body.reply ? previous.request_id || null : null };
    const result = db.prepare("UPDATE diagnostic_inquiries SET draft=?,draft_version=draft_version+1,updated_at=? WHERE id=? AND user_id=? AND version=? AND draft_version=?")
      .run(JSON.stringify(draft), now(), row.id, uid, version, draftVersion);
    if (result.changes !== 1) throw new HttpError(409, "草稿版本冲突");
    res.json(publicRow(find(uid, row.id)));
  });
  app.delete("/api/diagnostic-inquiries/:id", (req, res) => {
    const uid = req.user.id, row = find(uid, req.params.id);
    if (pendingAI.has(uid, keyFor(row.id))) throw new HttpError(409, "本次鉴别仍在处理，请先停止或等待完成再删除");
    transaction(db, () => {
      db.prepare("DELETE FROM student_evidence_events WHERE user_id=? AND kind='diagnostic' AND source_id=?").run(uid, row.id);
      db.prepare("DELETE FROM diagnostic_inquiries WHERE id=? AND user_id=?").run(row.id, uid);
    });
    res.json({ ok: true });
  });
}
