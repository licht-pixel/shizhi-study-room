import { createVectorService } from "./vector/service.mjs";
import { createDocumentService } from "./documents/service.mjs";
import { registerDocumentRoutes } from "./documents/routes.mjs";
import { registerAuthRoutes } from "./routes/auth.mjs";
import { registerStudyRoutes } from "./routes/study.mjs";
import { registerAiRoutes } from "./routes/ai.mjs";
import { registerKnowledgeRoutes } from "./routes/knowledge.mjs";
import { registerAdminRoutes } from "./routes/admin.mjs";
import express from "express";
import { randomUUID, randomBytes } from "node:crypto";
import { resolve, join } from "node:path";
import { existsSync } from "node:fs";
import { openDatabase } from "./db.mjs";
import { ensureStudentEvidenceSchema } from "./student-evidence.mjs";
import { HttpError, requireText, hash, rateLimiter } from "./security.mjs";
import { relayRequest } from "./ai.mjs";

export function createApp(options) {
  const key = options.masterKey;
  if (!Buffer.isBuffer(key) || key.length !== 32)
    throw new Error("MASTER_KEY 必须是 32 字节");
  const db = openDatabase(options.dbPath);
  ensureStudentEvidenceSchema(db);
  const documents = createDocumentService(db, {
    root: options.documentsDir,
    parser: options.documentParser,
    masterKey: key,
  });
  const vectors = createVectorService(db, {
    config: options.vectorConfig,
    ...options.vectorDependencies,
  });
  const request = options.relayRequest || relayRequest;
  const app = express();
  app.disable("x-powered-by");
  if (options.trustProxy) app.set("trust proxy", "loopback");
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-src https://player.bilibili.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (options.secureCookies)
      res.set("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      if (req.get("X-Study-CSRF") !== "1")
        return res.status(403).json({ error: "请求校验失败，请刷新页面" });
      const origin = req.get("Origin");
      if (origin && !options.origins.includes(origin))
        return res.status(403).json({ error: "请求来源不在允许列表" });
      const binaryChunk =
        req.method === "PUT" &&
        /^\/(?:document-jobs|video-notes)\/[a-f0-9-]{36}\/content$/.test(req.path);
      if (
        req.get("content-type")?.split(";")[0].trim().toLowerCase() !==
        (binaryChunk ? "application/octet-stream" : "application/json")
      )
        return res.status(415).json({ error: "需要 JSON 请求" });
    }
    next();
  });
  app.use(express.json({ limit: "8mb" }));
  app.use("/api", rateLimiter(600, 60000));
  const now = () => new Date().toISOString();
  const event = (id, action) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,?)")
      .run(randomUUID(), id, action, now());
  const publicUser = (u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    created_at: u.created_at,
  });
  const initialized = () =>
    !!db.prepare("SELECT 1 FROM users WHERE role='admin'").get();
  const session = (res, user) => {
    const token = randomBytes(32).toString("base64url");
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(token),
      user.id,
      Date.now() + 7 * 86400000,
    );
    res.cookie("study_session", token, {
      httpOnly: true,
      secure: !!options.secureCookies,
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 86400000,
    });
  };
  app.use("/api", (req, _res, next) => {
    const token = /(?:^|;\s*)study_session=([^;]+)/.exec(
      req.headers.cookie || "",
    )?.[1];
    if (token) {
      const u = db
        .prepare(
          "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.disabled=0",
        )
        .get(hash(token), Date.now());
      if (u) req.user = u;
      req.sessionHash = hash(token);
    }
    next();
  });
  const auth = (req, _res, next) =>
    req.user ? next() : next(new HttpError(401, "请先登录"));
  const admin = (req, _res, next) =>
    req.user?.role === "admin"
      ? next()
      : next(new HttpError(403, "仅管理员可访问"));
  const emailOf = (value) => {
    const email = requireText(value, "邮箱", 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new HttpError(400, "邮箱格式不正确");
    return email;
  };
  const passwordOf = (value) => {
    if (typeof value !== "string" || value.length < 12 || value.length > 128)
      throw new HttpError(400, "密码需要 12–128 个字符");
    return value;
  };
  const owned = (table, id, user) => {
    const row = db
      .prepare(`SELECT * FROM ${table} WHERE id=? AND user_id=?`)
      .get(id, user);
    if (!row) throw new HttpError(404, "记录不存在");
    return row;
  };
  app.get("/api/health", (_req, res) =>
    res.json({
      ok: true,
      name: "shumei-study-room",
      version: "0.2.0",
      enhancements: "diagnostics-experiments-v2",
      diagnosticSchema: 2,
      questionBankSchema: 1,
      experimentSchema: 2,
      documentParser: "mineru-cloud",
      documentSchema: 2,
      videoNoteSchema: 1,
      tutorSchema: 1,
      guidedLearningFlow: "guided-learning-v3",
      dialogueSchema: 1,
      dialoguePolicy: "flexible-v1",
      learningSchema: 1,
      recognitionSchema: 1,
      lexicalQuerySchema: 2,
      localOcr: false,
      retrieval: vectors.enabled ? "pgvector-bm25-rrf" : "fts5-bm25",
    }),
  );
  const routeContext = {
    app,
    db,
    documents,
    vectors,
    key,
    request,
    options,
    now,
    event,
    publicUser,
    initialized,
    session,
    auth,
    admin,
    emailOf,
    passwordOf,
    owned,
  };
  registerAuthRoutes(routeContext);

  registerStudyRoutes(routeContext);

  const { videos } = registerAiRoutes(routeContext);

  registerDocumentRoutes(routeContext);

  registerKnowledgeRoutes(routeContext);

  registerAdminRoutes(routeContext);

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "接口不存在")));
  const dist = resolve(options.distPath || "dist");
  if (existsSync(join(dist, "index.html"))) {
    app.use(express.static(dist, { index: false, maxAge: "1h" }));
    app.get("/{*path}", (_req, res) => res.sendFile(join(dist, "index.html")));
  }
  app.use((error, _req, res, _next) => {
    const status =
      error.status || (error.type === "entity.too.large" ? 413 : 500);
    if (status === 500) console.error("[server]", error.code || error.name);
    res.status(status).json({
      error:
        status === 500
          ? "服务器处理失败，请稍后重试"
          : error.type === "entity.too.large"
            ? "上传内容过大"
            : error.message,
    });
  });
  return { app, db, documents, vectors, videos };
}
