import { randomUUID, timingSafeEqual } from "node:crypto";
import { transaction } from "../db.mjs";
import {
  HttpError,
  requireText,
  hash,
  passwordHash,
  passwordMatches,
  rateLimiter,
} from "../security.mjs";

export function registerAuthRoutes({
  app,
  db,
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
}) {
  app.get("/api/session", (req, res) =>
    res.json({
      initialized: initialized(),
      registrationOpen: options.registrationOpen,
      user: req.user ? publicUser(req.user) : null,
    }),
  );
  app.use(
    ["/api/login", "/api/register", "/api/setup"],
    rateLimiter(12, 15 * 60000),
  );
  async function createAccount(req, res, role) {
    const email = emailOf(req.body.email);
    const name = requireText(req.body.name, "昵称", 40);
    const password = passwordOf(req.body.password);
    if (req.body.consent !== true)
      throw new HttpError(400, "请确认数据记录说明");
    if (db.prepare("SELECT 1 FROM users WHERE email=?").get(email))
      throw new HttpError(409, "该邮箱已注册");
    const encoded = await passwordHash(password);
    const user = { id: randomUUID(), email, name, role, created_at: now() };
    transaction(db, () => {
      if (role === "admin" && initialized())
        throw new HttpError(409, "管理员已经初始化");
      db.prepare(
        "INSERT INTO users(id,email,name,password,role,created_at) VALUES(?,?,?,?,?,?)",
      ).run(user.id, email, name, encoded, role, user.created_at);
      event(user.id, role === "admin" ? "setup" : "register");
    });
    session(res, user);
    res.status(201).json({ user });
  }
  app.post("/api/setup", async (req, res) => {
    if (initialized()) throw new HttpError(409, "已完成初始化");
    const supplied = hash(
      typeof req.body.setupToken === "string" ? req.body.setupToken : "",
    );
    if (
      !options.setupToken ||
      !timingSafeEqual(
        Buffer.from(supplied),
        Buffer.from(hash(options.setupToken)),
      )
    )
      throw new HttpError(
        403,
        "初始化口令不正确，请在本机运行 npm run setup 查看",
      );
    await createAccount(req, res, "admin");
  });
  app.post("/api/register", async (req, res) => {
    if (!initialized() || !options.registrationOpen)
      throw new HttpError(403, "当前未开放注册");
    await createAccount(req, res, "user");
  });
  app.post("/api/login", async (req, res) => {
    const email = emailOf(req.body.email);
    const password = passwordOf(req.body.password);
    const u = db.prepare("SELECT * FROM users WHERE email=?").get(email);
    const fallback = `00000000000000000000000000000000:${"0".repeat(128)}`;
    const valid = await passwordMatches(password, u?.password || fallback);
    if (!valid || !u || u.disabled) {
      if (u) event(u.id, "login_failed");
      throw new HttpError(401, "邮箱或密码不正确，或账号已停用");
    }
    event(u.id, "login");
    session(res, u);
    res.json({ user: publicUser(u) });
  });
  app.post("/api/logout", auth, (req, res) => {
    db.prepare("DELETE FROM sessions WHERE hash=?").run(req.sessionHash);
    res.clearCookie("study_session", { path: "/" });
    res.json({ ok: true });
  });
  app.use("/api", auth);
  app.patch("/api/profile", async (req, res) => {
    const name = requireText(req.body.name, "昵称", 40);
    if (req.body.newPassword) {
      const valid = await passwordMatches(
        passwordOf(req.body.currentPassword),
        req.user.password,
      );
      if (!valid) throw new HttpError(400, "原密码不正确");
      const encoded = await passwordHash(passwordOf(req.body.newPassword));
      transaction(db, () => {
        db.prepare("UPDATE users SET name=?, password=? WHERE id=?").run(
          name,
          encoded,
          req.user.id,
        );
        db.prepare("DELETE FROM sessions WHERE user_id=?").run(req.user.id);
      });
      session(res, req.user);
      event(req.user.id, "password_changed");
    } else
      db.prepare("UPDATE users SET name=? WHERE id=?").run(name, req.user.id);
    res.json({ user: publicUser({ ...req.user, name }) });
  });
}
