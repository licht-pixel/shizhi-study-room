import { randomUUID } from "node:crypto";
import { transaction } from "../db.mjs";
import { HttpError, requireText, studyDay } from "../security.mjs";
import { canonicalHash, normalizeRevisionInput, previewStudyRevision, readStudyInsights } from "../study-insights.mjs";

export function registerStudyInsightRoutes({ app, db, now }) {
  db.exec(`CREATE INDEX IF NOT EXISTS bank_attempts_evidence ON bank_attempts(user_id,question_id,revision);
    CREATE TABLE IF NOT EXISTS study_revision_imports (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, body_hash TEXT NOT NULL,
      plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
      task_count INTEGER NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(user_id,request_id));`);

  app.get("/api/study-insights", (req, res) => {
    res.set("Cache-Control", "no-store").json(readStudyInsights(db, req.user.id, studyDay(new Date(now()))));
  });
  app.post("/api/study-insights/preview", (req, res) => {
    const preview = previewStudyRevision(db, req.user.id, req.body, studyDay(new Date(now())));
    res.set("Cache-Control", "no-store").json(preview);
  });
  app.post("/api/study-insights/plan", (req, res) => {
    const input = normalizeRevisionInput(req.body);
    const { request_id, preview_hash } = req.body;
    if (typeof request_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request_id))
      throw new HttpError(400, "请求ID应为UUID");
    if (typeof preview_hash !== "string" || !/^[0-9a-f]{64}$/.test(preview_hash))
      throw new HttpError(400, "请先生成有效复习预览");
    const title = requireText(req.body.title === undefined ? "考前复习" : req.body.title, "目标", 120);
    const bodyHash = canonicalHash({ ...input, title, preview_hash });
    const uid = req.user.id;
    // Reserve nothing on validation failure; the import, tasks and replay receipt commit together.
    const result = transaction(db, () => {
      const prior = db.prepare("SELECT * FROM study_revision_imports WHERE user_id=? AND request_id=?").get(uid, request_id);
      if (prior) {
        if (prior.body_hash !== bodyHash) throw new HttpError(409, "请求ID已用于其他复习内容");
        if (!prior.plan_id) throw new HttpError(409, "这次导入的复习目标已删除，请重新预览并使用新请求ID");
        return { plan_id: prior.plan_id, task_count: prior.task_count, replayed: true };
      }
      const stamp = now();
      const preview = previewStudyRevision(db, uid, input, studyDay(new Date(stamp)));
      if (preview.preview_hash !== preview_hash)
        throw new HttpError(409, "复习证据、题目或日期已变化，请重新预览后确认");
      const planId = randomUUID();
      const description = [
        `依据当前题目版本的作答证据安排，每项10分钟，每日不超过${input.daily_minutes}分钟。`,
        ...preview.warnings,
      ].join("\n");
      db.prepare("INSERT INTO plans VALUES(?,?,?,?,?,?)").run(planId, uid, title, description, input.exam_date, stamp);
      const insertTask = db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?)");
      for (const task of preview.tasks)
        insertTask.run(randomUUID(), uid, planId, task.title, "todo", task.due_date, stamp);
      db.prepare("INSERT INTO study_revision_imports VALUES(?,?,?,?,?,?)")
        .run(uid, request_id, bodyHash, planId, preview.tasks.length, stamp);
      return { plan_id: planId, task_count: preview.tasks.length, replayed: false };
    });
    res.set("Cache-Control", "no-store").status(result.replayed ? 200 : 201).json(result);
  });
}
