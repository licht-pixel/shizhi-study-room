import { libraryUsage } from "../library-limits.mjs";
import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { HttpError, rateLimiter } from "../security.mjs";
export function registerDocumentRoutes({ app, db, documents, owned, vectors }) {
  const pdfRoot = dirname(
    fileURLToPath(import.meta.resolve("pdfjs-dist/package.json")),
  );
  app.get("/api/pdf-resources/:kind/:file", (req, res) => {
    if (
      !["cmaps", "standard_fonts", "wasm"].includes(req.params.kind) ||
      !/^[a-zA-Z0-9_.-]+$/.test(req.params.file) ||
      req.params.file.startsWith(".")
    )
      throw new HttpError(404, "资源不存在");
    res.sendFile(join(pdfRoot, req.params.kind, req.params.file));
  });
  app.get("/api/mineru-settings", (req, res) =>
    res.json(documents.settings.public(req.user.id)),
  );
  app.put("/api/mineru-settings", rateLimiter(20, 60000), (req, res) =>
    res.json(documents.settings.save(req.user.id, req.body.token)),
  );
  app.delete("/api/mineru-settings", (req, res) =>
    res.json(documents.settings.remove(req.user.id)),
  );
  app.get("/api/document-capabilities", (req, res) => {
    const quota = db
      .prepare(
        "SELECT count(*) AS documents,COALESCE(sum(length(body)),0) AS characters FROM knowledge WHERE user_id=?",
      )
      .get(req.user.id);
    res.json({
      ...documents.limits,
      ...documents.settings.public(req.user.id),
      parser: "MinerU 云端 API · VLM",
      localOcr: false,
      documentSchema: 2,
      structuredAssets: true,
      cloudMaxPages: 200,
      cloudMaxBytes: 200000000,
      defaultSplitPolicy: "auto",
      cloudConcurrency: 2,
      concurrency: 1,
      retrieval: vectors.enabled ? "pgvector-bm25-rrf" : "fts5-bm25",
      usage: libraryUsage(db, req.user.id),
      maxCompareDocuments: 5,
      defaultRetrievalMode: "single",
      remainingCharacters: Math.max(
        0,
        documents.limits.maxCharacters - quota.characters,
      ),
      documentLimits: { pdf: 200, txt: 8, md: 8, docx: 5 },
    });
  });
  app.get("/api/document-jobs", (req, res) =>
    res.json(documents.list(req.user.id)),
  );
  app.post("/api/document-jobs", rateLimiter(20, 60000), (req, res) =>
    res.status(201).json(documents.create(req.user.id, req.body)),
  );
  app.get("/api/document-jobs/:id", (req, res) =>
    res.json(documents.get(req.user.id, req.params.id)),
  );
  app.get("/api/document-jobs/:id/pages/:page", (req, res) => {
    if (!/^\d+$/.test(req.params.page)) throw new HttpError(400, "页码无效");
    res.json(
      documents.partialPage(
        req.user.id,
        req.params.id,
        Number(req.params.page),
      ),
    );
  });
  app.get("/api/document-jobs/:id/partial.txt", (req, res) => {
    const result = documents.partialText(req.user.id, req.params.id);
    res
      .attachment(result.filename)
      .type("text/plain; charset=utf-8")
      .send(result.text);
  });
  app.post("/api/document-jobs/:id/match", (req, res) =>
    res.json(documents.match(req.user.id, req.params.id, req.body.fingerprint)),
  );
  app.put(
    "/api/document-jobs/:id/content",
    (req, _res, next) => {
      documents.get(req.user.id, req.params.id);
      next();
    },
    express.raw({
      type: "application/octet-stream",
      limit: documents.limits.chunkBytes,
    }),
    (req, res) => {
      const raw = req.query.offset;
      if (typeof raw !== "string" || !/^\d+$/.test(raw))
        throw new HttpError(400, "缺少合法分片位置");
      res.json(
        documents.upload(req.user.id, req.params.id, Number(raw), req.body),
      );
    },
  );
  for (const method of ["complete", "cancel", "retry", "rebuild"])
    app.post(`/api/document-jobs/:id/${method}`, (req, res) =>
      res.json(documents[method](req.user.id, req.params.id, req.body)),
    );
  app.delete("/api/document-jobs/:id", async (req, res) => {
    await documents.remove(req.user.id, req.params.id);
    res.json({ ok: true });
  });
  app.get("/api/knowledge/:id/original", (req, res) => {
    const f = documents.original(req.user.id, req.params.id);
    res.set({
      "Content-Type": "application/octet-stream",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    });
    res.download(f.path, f.filename);
  });
  app.get("/api/knowledge/:id/original.pdf", (req, res) => {
    const f = documents.original(req.user.id, req.params.id);
    if (!/\.pdf$/i.test(f.filename)) throw new HttpError(400, "此文件不是 PDF");
    res.set({
      "Content-Type": "application/pdf",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    });
    res.sendFile(f.path);
  });
  app.get("/api/document-editions/:edition/assets/:asset", (req, res) => {
    const a = documents.editions.asset(
      req.user.id,
      req.params.edition,
      req.params.asset,
    );
    res.set({
      "Content-Type": a.mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.sendFile(a.path);
  });
  app.get("/api/knowledge/:id/pages/:page", (req, res) => {
    if (!/^\d+$/.test(req.params.page)) throw new HttpError(400, "页码无效");
    if (
      req.query.edition !== undefined &&
      typeof req.query.edition !== "string"
    )
      throw new HttpError(400, "版本无效");
    res.json(
      documents.editions.page(
        req.user.id,
        req.params.id,
        Number(req.params.page),
        req.query.edition,
      ),
    );
  });
}
