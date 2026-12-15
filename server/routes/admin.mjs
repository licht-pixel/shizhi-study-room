import { transaction } from "../db.mjs";
import { HttpError } from "../security.mjs";

export function registerAdminRoutes({ app, db, event, admin, documents }) {
  app.get("/api/admin", admin, (req, res) => {
    const page = Math.max(
      0,
      Math.min(10000, Number.parseInt(req.query.page || "0", 10) || 0),
    );
    const users = db
      .prepare(
        `SELECT u.id,u.email,u.name,u.role,u.disabled,u.created_at,(SELECT count(*) FROM plans p WHERE p.user_id=u.id) AS plans,(SELECT count(*) FROM tasks t WHERE t.user_id=u.id AND t.status='done') AS completed_tasks,(SELECT count(*) FROM checkins c WHERE c.user_id=u.id) AS checkins,(SELECT COALESCE(sum(seconds),0) FROM focus f WHERE f.user_id=u.id) AS focus_seconds,(SELECT count(*) FROM ai_usage a WHERE a.user_id=u.id) AS ai_calls FROM users u ORDER BY u.rowid DESC LIMIT 50 OFFSET ?`,
      )
      .all(page * 50);
    res.json({
      users,
      page,
      total: db.prepare("SELECT count(*) AS n FROM users").get().n,
      events: db
        .prepare(
          "SELECT e.*,u.email FROM events e LEFT JOIN users u ON u.id=e.user_id ORDER BY e.rowid DESC LIMIT 100",
        )
        .all(),
      usage: db
        .prepare(
          "SELECT a.*,u.email FROM ai_usage a JOIN users u ON u.id=a.user_id ORDER BY a.rowid DESC LIMIT 100",
        )
        .all(),
      plans: db
        .prepare(
          "SELECT p.id,p.title,p.due_date,u.email FROM plans p JOIN users u ON u.id=p.user_id ORDER BY p.rowid DESC LIMIT 100",
        )
        .all(),
    });
  });
  app.patch("/api/admin/users/:id", admin, (req, res) => {
    if (req.params.id === req.user.id)
      throw new HttpError(400, "不能停用当前管理员");
    const user = db
      .prepare("SELECT * FROM users WHERE id=?")
      .get(req.params.id);
    if (!user) throw new HttpError(404, "用户不存在");
    if (typeof req.body.disabled !== "boolean")
      throw new HttpError(400, "状态格式无效");
    transaction(db, () => {
      db.prepare("UPDATE users SET disabled=? WHERE id=?").run(
        Number(req.body.disabled),
        user.id,
      );
      db.prepare("DELETE FROM sessions WHERE user_id=?").run(user.id);
      event(user.id, req.body.disabled ? "admin_disabled" : "admin_enabled");
    });
    if (req.body.disabled) documents.cancelForUser(user.id);
    res.json({ ok: true });
  });
}
