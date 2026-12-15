import test from "node:test";
import assert from "node:assert/strict";
import { backup } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createApp } from "../server/app.mjs";
import { openDatabase } from "../server/db.mjs";

// Generated test data stays inside the project and is removed one file at a time.
test("磁盘持久化、在线备份恢复以及带首尾空格的密码回归", async (t) => {
  mkdirSync(resolve("artifacts"), { recursive: true });
  const dir = mkdtempSync(resolve("artifacts/persistence-"));
  const masterKey = randomBytes(32);
  const options = {
    dbPath: join(dir, "study.db"),
    masterKey,
    setupToken: "local-test-token",
    origins: ["http://localhost:3200"],
    registrationOpen: true,
  };
  let running;
  async function start() {
    const state = createApp(options);
    const server = state.app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    running = {
      ...state,
      server,
      url: `http://127.0.0.1:${server.address().port}`,
    };
  }
  async function stop() {
    if (!running) return;
    const current = running;
    running = null;
    current.server.closeAllConnections();
    await new Promise((r) => current.server.close(r));
    current.db.close();
  }
  t.after(async () => {
    await stop();
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file));
    rmdirSync(dir);
  });
  async function send(path, body, cookie, method = "POST") {
    const r = await fetch(running.url + "/api" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Study-CSRF": "1",
        Origin: options.origins[0],
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: r.status,
      data: await r.json(),
      cookie: r.headers.get("set-cookie")?.split(";")[0],
    };
  }
  await start();
  const password = "  test-password-with-spaces-2026  ";
  const account = {
    name: "Persistence QA",
    email: "disk@example.test",
    password,
    consent: true,
    setupToken: options.setupToken,
  };
  const created = await send("/setup", account);
  assert.equal(created.status, 201);
  const plan = await send("/plans", { title: "持久化目标" }, created.cookie);
  assert.equal(plan.status, 201);
  const task = await send(
    "/tasks",
    { title: "编辑前", plan_id: plan.data.id },
    created.cookie,
  );
  assert.equal(task.status, 201);
  assert.equal(
    (
      await send(
        "/tasks/" + task.data.id,
        { title: "编辑后", due_date: "2026-10-20", plan_id: plan.data.id },
        created.cookie,
        "PATCH",
      )
    ).status,
    200,
  );
  await backup(running.db, join(dir, "snapshot.db"));
  await stop();
  await start();
  const login = await send("/login", { email: account.email, password });
  assert.equal(login.status, 200);
  assert.equal(
    (await send("/login", { email: account.email, password: password.trim() }))
      .status,
    401,
  );
  const workspace = await send("/workspace", undefined, login.cookie, "GET");
  assert.equal(workspace.data.plans[0].title, "持久化目标");
  assert.equal(workspace.data.tasks[0].title, "编辑后");
  assert.equal(workspace.data.tasks[0].due_date, "2026-10-20");
  const restored = openDatabase(join(dir, "snapshot.db"));
  try {
    assert.equal(
      restored.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    assert.equal(
      restored.prepare("SELECT title FROM tasks").get().title,
      "编辑后",
    );
  } finally {
    restored.close();
  }
});
