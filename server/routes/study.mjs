import { randomUUID } from "node:crypto";
import { transaction } from "../db.mjs";
import { HttpError, requireText, dateOnly, studyDay } from "../security.mjs";
import { ensureFocusExitSchema, ensureFocusExitTicket } from "../focus-exit.mjs";

export function registerStudyRoutes({ app, db, now, publicUser, owned }) {
  ensureFocusExitSchema(db);
  app.get("/api/workspace", (req, res) => {
    const id = req.user.id;
    const all = (table) =>
      db
        .prepare(`SELECT * FROM ${table} WHERE user_id=? ORDER BY rowid DESC`)
        .all(id);
    res.json({
      plans: all("plans"),
      tasks: all("tasks"),
      notes: all("notes"),
      checkins: all("checkins"),
      focus: all("focus"),
      today: studyDay(),
    });
  });
  app.post("/api/plans", (req, res) => {
    const id = randomUUID();
    db.prepare("INSERT INTO plans VALUES(?,?,?,?,?,?)").run(
      id,
      req.user.id,
      requireText(req.body.title, "目标", 120),
      requireText(req.body.description || "", "描述", 3000, 0),
      dateOnly(req.body.due_date),
      now(),
    );
    res.status(201).json({ id });
  });
  app.patch("/api/plans/:id", (req, res) => {
    const old = owned("plans", req.params.id, req.user.id);
    db.prepare(
      "UPDATE plans SET title=?,description=?,due_date=? WHERE id=?",
    ).run(
      requireText(req.body.title ?? old.title, "目标", 120),
      requireText(req.body.description ?? old.description, "描述", 3000, 0),
      dateOnly(req.body.due_date ?? old.due_date),
      old.id,
    );
    res.json({ ok: true });
  });
  app.delete("/api/plans/:id", (req, res) => {
    const old = owned("plans", req.params.id, req.user.id);
    db.prepare("DELETE FROM plans WHERE id=?").run(old.id);
    res.json({ ok: true });
  });
  app.post("/api/tasks", (req, res) => {
    const id = randomUUID();
    const plan = req.body.plan_id || null;
    if (plan) owned("plans", plan, req.user.id);
    db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?)").run(
      id,
      req.user.id,
      plan,
      requireText(req.body.title, "任务", 200),
      "todo",
      dateOnly(req.body.due_date),
      now(),
    );
    res.status(201).json({ id });
  });
  app.patch("/api/tasks/:id", (req, res) => {
    const old = owned("tasks", req.params.id, req.user.id);
    const status = req.body.status ?? old.status;
    if (!["todo", "doing", "done"].includes(status))
      throw new HttpError(400, "任务状态无效");
    const plan =
      req.body.plan_id === undefined ? old.plan_id : req.body.plan_id || null;
    if (plan) owned("plans", plan, req.user.id);
    db.prepare(
      "UPDATE tasks SET title=?,status=?,plan_id=?,due_date=? WHERE id=?",
    ).run(
      requireText(req.body.title ?? old.title, "任务", 200),
      status,
      plan,
      dateOnly(req.body.due_date ?? old.due_date),
      old.id,
    );
    res.json({ ok: true });
  });
  app.delete("/api/tasks/:id", (req, res) => {
    owned("tasks", req.params.id, req.user.id);
    db.prepare("DELETE FROM tasks WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });
  app.post("/api/notes", (req, res) => {
    const id = randomUUID();
    db.prepare("INSERT INTO notes VALUES(?,?,?,?,?)").run(
      id,
      req.user.id,
      requireText(req.body.title, "笔记标题", 120),
      requireText(req.body.body || "", "笔记", 100000, 0),
      now(),
    );
    res.status(201).json({ id });
  });
  app.patch("/api/notes/:id", (req, res) => {
    owned("notes", req.params.id, req.user.id);
    db.prepare("UPDATE notes SET title=?,body=?,updated_at=? WHERE id=?").run(
      requireText(req.body.title, "笔记标题", 120),
      requireText(req.body.body || "", "笔记", 100000, 0),
      now(),
      req.params.id,
    );
    res.json({ ok: true });
  });
  app.delete("/api/notes/:id", (req, res) => {
    owned("notes", req.params.id, req.user.id);
    db.prepare("DELETE FROM notes WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  });
  app.post("/api/checkins", (req, res) => {
    const day = studyDay();
    if (
      db
        .prepare("SELECT 1 FROM checkins WHERE user_id=? AND day=?")
        .get(req.user.id, day)
    )
      throw new HttpError(409, "今天已打卡");
    db.prepare("INSERT INTO checkins VALUES(?,?,?,?,?)").run(
      randomUUID(),
      req.user.id,
      day,
      requireText(req.body.text || "", "打卡感想", 1000, 0),
      now(),
    );
    res.status(201).json({ ok: true });
  });
  app.post("/api/focus/start", (req, res) => {
    if (
      db
        .prepare("SELECT 1 FROM focus WHERE user_id=? AND ended_at IS NULL")
        .get(req.user.id)
    )
      throw new HttpError(409, "已有进行中的专注");
    const id = randomUUID();
    db.prepare("INSERT INTO focus VALUES(?,?,?,?,?,?,?)").run(
      id,
      req.user.id,
      requireText(req.body.label || "自由专注", "专注主题", 120),
      Date.now(),
      null,
      0,
      studyDay(),
    );
    res.status(201).json({ id });
  });
  app.post("/api/focus/stop", (req, res) => {
    if (req.body.focus_id !== undefined && (typeof req.body.focus_id !== "string" || !req.body.focus_id)) throw new HttpError(400, "专注 ID 无效。");
    // A retry addresses the ended session, never a newly started timer.
    const active = req.body.focus_id ? owned("focus", req.body.focus_id, req.user.id) : db
      .prepare("SELECT * FROM focus WHERE user_id=? AND ended_at IS NULL")
      .get(req.user.id);
    if (!active) throw new HttpError(409, "当前没有进行中的专注");
    const end = active.ended_at ?? Date.now();
    const seconds = active.ended_at === null ? Math.min(4 * 3600, Math.max(0, Math.floor((end - active.started_at) / 1000))) : active.seconds;
    const ticket = transaction(db, () => {
      if (active.ended_at === null) db.prepare("UPDATE focus SET ended_at=?,seconds=? WHERE id=?").run(end, seconds, active.id);
      return ensureFocusExitTicket(db, { ...active, ended_at: end, seconds }, now());
    });
    res.json({ id: active.id, seconds, ended_at: end, ticket_id: ticket.id });
  });
  app.post("/api/plans/import", (req, res) => {
    const title = requireText(req.body.title, "目标", 120);
    const description = requireText(
      req.body.description || "",
      "描述",
      3000,
      0,
    );
    if (
      !Array.isArray(req.body.tasks) ||
      !req.body.tasks.length ||
      req.body.tasks.length > 12
    )
      throw new HttpError(400, "任务数量需为 1–12 条");
    const tasks = req.body.tasks.map((t) => requireText(t, "任务", 200));
    const id = randomUUID();
    transaction(db, () => {
      db.prepare("INSERT INTO plans VALUES(?,?,?,?,?,?)").run(
        id,
        req.user.id,
        title,
        description,
        "",
        now(),
      );
      for (const title of tasks)
        db.prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?)").run(
          randomUUID(),
          req.user.id,
          id,
          title,
          "todo",
          "",
          now(),
        );
    });
    res.status(201).json({ id });
  });
  app.get("/api/export", (req, res) => {
    const data = { version: 1, exported_at: now(), user: publicUser(req.user) };
    for (const table of [
      "plans",
      "tasks",
      "notes",
      "checkins",
      "focus",
      "knowledge",
      "conversations",
      "ai_usage",
    ])
      data[table] = db
        .prepare(`SELECT * FROM ${table} WHERE user_id=?`)
        .all(req.user.id);
    data.messages = db
      .prepare(
        "SELECT m.* FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=?",
      )
      .all(req.user.id);
    // Images are served separately through authenticated URLs; export only their metadata.
    data.chat_attachments = db
      .prepare(
        "SELECT id,conversation_id,kind,filename,mime,size,doc_id,created_at FROM chat_attachments WHERE user_id=?",
      )
      .all(req.user.id);
    data.message_attachments = db
      .prepare(
        "SELECT ma.* FROM message_attachments ma JOIN messages m ON m.id=ma.message_id JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=?",
      )
      .all(req.user.id);
    data.learning_contexts = db
      .prepare("SELECT * FROM learning_contexts WHERE user_id=?")
      .all(req.user.id)
      .map((x) => ({ ...x, state: JSON.parse(x.state) }));
    data.tutor_sessions = db
      .prepare("SELECT * FROM tutor_sessions WHERE user_id=?")
      .all(req.user.id)
      .map((x) => ({ ...x, state: JSON.parse(x.state) }));
    data.tutor_turns = db
      .prepare(
        "SELECT t.* FROM tutor_turns t JOIN messages m ON m.id=t.message_id JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=?",
      )
      .all(req.user.id)
      .map((x) => ({ ...x, state: JSON.parse(x.state) }));
    data.attachment_export_note =
      "图片字节未嵌入 JSON；请在对话中打开原图保存。文档原文件由知识库单独下载。";
    res
      .set("Content-Disposition", 'attachment; filename="study-export.json"')
      .json(data);
  });
}
