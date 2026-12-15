import {
  LIBRARY_LIMITS,
  libraryUsage,
  quotaMessage,
} from "../library-limits.mjs";
import { retrievalScope } from "../retrieval.mjs";
import { transaction } from "../db.mjs";
import { HttpError, requireText, rateLimiter } from "../security.mjs";
import { addDocument, extractFile } from "../knowledge.mjs";

export function registerKnowledgeRoutes({
  app,
  db,
  owned,
  documents,
  vectors,
}) {
  app.get("/api/knowledge", (req, res) =>
    res.json(
      db
        .prepare(
          "SELECT k.id,k.title,k.created_at,(SELECT page_count FROM document_files f WHERE f.doc_id=k.id) AS pages,(SELECT parser FROM document_files f WHERE f.doc_id=k.id) AS parser,length(k.body) AS characters,(SELECT count(*) FROM chunks c WHERE c.doc_id=k.id) AS chunks FROM knowledge k WHERE user_id=? ORDER BY k.rowid DESC",
        )
        .all(req.user.id)
        .map((d) => ({
          ...d,
          ...documents.editions.info(d.id),
          vector: vectors.docStatus(d.id),
        })),
    ),
  );
  app.get(
    "/api/knowledge/:id/vectors",
    rateLimiter(120, 60000),
    async (req, res) => {
      res.json(await vectors.inspect(req.user.id, req.params.id, req.query));
    },
  );
  app.get("/api/knowledge/:id", (req, res) => {
    const doc = owned("knowledge", req.params.id, req.user.id);
    const file = db
      .prepare(
        "SELECT filename,page_count,parser FROM document_files WHERE doc_id=?",
      )
      .get(doc.id);
    const active = documents.editions.publication(doc.id);
    res.json({
      ...doc,
      ...documents.editions.info(doc.id),
      warnings:
        active?.schema_version === 2
          ? documents.editions.manifest(active).warnings || []
          : [],
      file: file || null,
    });
  });
  app.post("/api/knowledge", rateLimiter(15, 60000), async (req, res) => {
    const uid = req.user.id;
    const title = requireText(req.body.title, "文件标题", 200);
    let body = req.body.body;
    if (req.body.base64 && /\.(pdf|docx)$/i.test(title))
      throw new HttpError(
        400,
        "PDF / DOCX 请使用文件上传，保留完整原文、公式与图片",
      );
    if (req.body.base64) body = await extractFile(title, req.body.base64);
    body = requireText(
      body,
      "文档正文（PDF 请使用 MinerU 云端上传）",
      250000,
      10,
    );
    const id = transaction(db, () => {
      const usage = libraryUsage(db, uid);
      if (
        usage.documents + usage.pendingDocuments >=
          LIBRARY_LIMITS.maxDocuments ||
        usage.characters + body.length > LIBRARY_LIMITS.maxCharacters
      )
        throw new HttpError(400, quotaMessage);
      return addDocument(db, uid, title, body);
    });
    res.status(201).json({ id });
  });
  app.delete("/api/knowledge/:id", async (req, res) => {
    owned("knowledge", req.params.id, req.user.id);
    const file = db
      .prepare("SELECT job_id FROM document_files WHERE doc_id=?")
      .get(req.params.id);
    if (file) await documents.remove(req.user.id, file.job_id);
    else db.prepare("DELETE FROM knowledge WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });
  app.get("/api/retrieval/status", (req, res) =>
    res.json(vectors.status(req.user.id)),
  );
  app.post("/api/knowledge/:id/reindex", rateLimiter(10, 60000), (req, res) =>
    res.json(vectors.enqueue(req.user.id, req.params.id)),
  );
  app.post(
    "/api/knowledge/search",
    rateLimiter(30, 60000),
    async (req, res) => {
      const scope = retrievalScope(db, req.user.id, req.body);
      const result = await vectors.search(
        req.user.id,
        requireText(req.body.question, "检索词", 1000),
        6,
        scope,
      );
      res.json({
        ...result,
        sources: documents.editions.related(req.user.id, result.sources),
      });
    },
  );
}
