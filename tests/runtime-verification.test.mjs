import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openDatabase } from "../server/db.mjs";
import { createApp } from "../server/app.mjs";
import { seal } from "../server/security.mjs";
import {
  LEGACY_TABLES,
  readDatabaseState,
  verifyRuntimeState,
  writeRuntimeReport,
} from "../scripts/verify-runtime-state.mjs";

const execFileAsync = promisify(execFile);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const privateMarkers = [
  "private-email@example.test",
  "PRIVATE-NOTE-BODY",
  "FIXTURE-NOT-A-REAL-AI-KEY",
  "PRIVATE-PASSWORD-HASH",
  "PRIVATE-SESSION-HASH",
  "PRIVATE-DEPLOYMENT-SECRET",
];
const migration = readFileSync(
  new URL("../server/documents/schema.sql", import.meta.url),
  "utf8",
).replace(/^\uFEFF/, "");

function fixture(t) {
  mkdirSync(resolve("artifacts"), { recursive: true });
  const dir = mkdtempSync(resolve("artifacts/runtime-verification-"));
  const db = openDatabase(join(dir, "study.db"));
  // Reconstruct the historical pre-FTS database for cutover verification.
  db.exec(
    "DROP TRIGGER chunk_search_insert; DROP TRIGGER chunk_search_delete; DROP TRIGGER chunk_search_update; DROP TRIGGER chunk_search_title; DROP TABLE chunk_search; DELETE FROM migrations WHERE version=4;",
  );
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
    db.close();
    // Generated fixture files stay in one known directory; delete individually, not recursively.
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file));
    rmdirSync(dir);
  });
  const key = randomBytes(32);
  const envPath = join(dir, ".env");
  const baselinePath = join(dir, "preservation-before.json");
  writeFileSync(join(dir, "master.key"), key.toString("hex"));
  writeFileSync(envPath, `DEPLOYMENT_SECRET=${privateMarkers[5]}\n`);
  db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?,?)").run(
    "fixture-user",
    privateMarkers[0],
    "QA Fixture",
    privateMarkers[3],
    "admin",
    0,
    "2026-10-03T00:00:00.000Z",
  );
  db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
    privateMarkers[4],
    "fixture-user",
    9999999999999,
  );
  db.prepare("INSERT INTO notes VALUES(?,?,?,?,?)").run(
    "fixture-note",
    "fixture-user",
    "私有标题",
    privateMarkers[1],
    "2026-10-03T00:00:00.000Z",
  );
  db.prepare("INSERT INTO ai_settings VALUES(?,?,?,?,?)").run(
    "fixture-user",
    "https://example.test/v1",
    seal(privateMarkers[2], key),
    "fixture-model",
    "responses",
  );
  const baseline = {
    phase: "before",
    verifiedAt: "2026-10-03T00:00:00.000Z",
    tables: Object.fromEntries(
      LEGACY_TABLES.map((name) => {
        const rows = db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all();
        return [
          name,
          { count: rows.length, sha256: sha(JSON.stringify(rows)) },
        ];
      }),
    ),
    decryptableAIKeys: 1,
    configurationSha256: sha(readFileSync(envPath)),
    integrity: "ok",
    foreignKeyErrors: 0,
    migrations: [1],
  };
  writeFileSync(baselinePath, JSON.stringify(baseline, null, 2));
  const f = {
    dir,
    db,
    key,
    envPath,
    baselinePath,
    baseline,
    options: { dataDir: dir, envPath, baselinePath },
    migrate: () => db.exec(migration),
    async serve({
      version = "0.2.0",
      healthStatus = 200,
      healthBody,
      healthType = "application/json",
      settingsStatus = 200,
      settingsBody = '<!doctype html><div id="root"></div>',
      handler,
    } = {}) {
      const requests = [];
      const server = createServer((req, res) => {
        requests.push({
          path: req.url,
          method: req.method,
          cookie: req.headers.cookie,
          authorization: req.headers.authorization,
        });
        if (handler?.(req, res)) return;
        if (req.url === "/api/health") {
          res.writeHead(healthStatus, { "Content-Type": healthType });
          res.end(
            healthBody ??
              JSON.stringify({
                ok: true,
                name: "shumei-study-room",
                version,
                secret: privateMarkers[2],
              }),
          );
        } else if (req.url === "/settings") {
          res.writeHead(settingsStatus, { "Content-Type": "text/html" });
          res.end(settingsBody);
        } else {
          res.writeHead(500);
          res.end();
        }
      });
      servers.push(server);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      f.options.baseUrl = `http://127.0.0.1:${server.address().port}`;
      return { server, requests, baseUrl: f.options.baseUrl };
    },
  };
  return f;
}
function noSecrets(value) {
  const text = JSON.stringify(value);
  for (const marker of privateMarkers)
    assert.ok(
      !text.includes(marker),
      "A private fixture field leaked into the report",
    );
}
function hasIssue(report, code) {
  assert.ok(
    report.issues.some((i) => i.code === code),
    code,
  );
}

test("只读摘要兼容既有 preservation-before，不运行迁移、不改写数据库或配置", (t) => {
  const f = fixture(t);
  const before = readFileSync(f.baselinePath);
  const state = readDatabaseState({ dataDir: f.dir });
  assert.deepEqual(state.legacyTables, f.baseline.tables);
  assert.deepEqual(state.migrations, [1]);
  assert.equal(state.missingDocumentTables.length, 5);
  assert.equal(state.decryptableAIKeys, 1);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE name='document_jobs'",
      )
      .get().n,
    0,
  );
  assert.deepEqual(readFileSync(f.baselinePath), before);
  assert.equal(sha(readFileSync(f.envPath)), f.baseline.configurationSha256);
  assert.equal(
    readFileSync(join(f.dir, "master.key"), "utf8"),
    f.key.toString("hex"),
  );
  noSecrets(state);
});

test("3200式旧版本只报告 pending_cutover/退出码2，并保存真实版本与未迁移状态", async (t) => {
  const f = fixture(t);
  const { requests } = await f.serve({ version: "0.1.0" });
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "pending_cutover");
  assert.equal(report.exitCode, 2);
  assert.equal(report.runtime.health.version, "0.1.0");
  assert.equal(report.checks.legacyDataPreserved, true);
  assert.equal(report.checks.migration2, false);
  const path = writeRuntimeReport(report, f.dir);
  assert.equal(
    JSON.parse(readFileSync(path, "utf8")).status,
    "pending_cutover",
  );
  assert.deepEqual(
    requests.map((r) => [r.method, r.path]),
    [
      ["GET", "/api/health"],
      ["GET", "/settings"],
    ],
  );
  assert.ok(requests.every((r) => !r.cookie && !r.authorization));
  assert.deepEqual(readDatabaseState({ dataDir: f.dir }).migrations, [1]);
  noSecrets(report);
});

test("新版本、迁移2、14表保留与Key可解密同时满足才通过", async (t) => {
  const f = fixture(t);
  f.migrate();
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "verified");
  assert.equal(report.exitCode, 0);
  assert.deepEqual(report.issues, []);
  assert.equal(report.preservation.comparedTables, 14);
  assert.deepEqual(report.preservation.changedTables, []);
  assert.deepEqual(report.database.migrations, [1, 2]);
  assert.equal(report.database.decryptableAIKeys, 1);
  assert.equal(report.authenticatedReadOnlyCheck, "not_performed");
  assert.equal(
    report.preservation.baselineSha256,
    sha(readFileSync(f.baselinePath)),
  );
  noSecrets(report);
});

test("真实createApp的健康/设置页与磁盘副本通过；不调用外部AI", async (t) => {
  const f = fixture(t);
  let aiCalls = 0;
  const app = createApp({
    dbPath: join(f.dir, "study.db"),
    documentsDir: join(f.dir, "unused-documents"),
    masterKey: f.key,
    setupToken: "fixture-only",
    origins: [],
    relayRequest: async () => {
      aiCalls++;
      throw new Error("unexpected external AI call");
    },
  });
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const report = await verifyRuntimeState({
      ...f.options,
      baseUrl: `http://127.0.0.1:${server.address().port}`,
    });
    assert.equal(report.status, "verified");
    assert.equal(aiCalls, 0);
    noSecrets(report);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    app.db.close();
  }
});

test("新健康版本不能掩盖数据库仍是迁移1", async (t) => {
  const f = fixture(t);
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  hasIssue(report, "MIGRATION_2");
  hasIssue(report, "DOCUMENT_SCHEMA");
});

test("同数量的正文修改按摘要被捕获，不输出正文或自动刷新基线", async (t) => {
  const f = fixture(t);
  const baselineBytes = readFileSync(f.baselinePath);
  f.migrate();
  f.db.prepare("UPDATE notes SET body=?").run("PRIVATE-NOTE-BODY changed");
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  hasIssue(report, "LEGACY_DATA_CHANGED");
  assert.deepEqual(report.preservation.changedTables, ["notes"]);
  assert.deepEqual(readFileSync(f.baselinePath), baselineBytes);
  noSecrets(report);
});

test("会话/事件也严格比较，登录后的变化不静默豁免", async (t) => {
  const f = fixture(t);
  f.migrate();
  f.db.prepare("UPDATE sessions SET expires_at=1").run();
  f.db
    .prepare("INSERT INTO events VALUES(?,?,?,?)")
    .run("event", "fixture-user", "login", "2026-10-03T01:00:00Z");
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  assert.deepEqual(report.preservation.changedTables, ["sessions", "events"]);
});

test("部署配置变化阻断通过且不回显.env", async (t) => {
  const f = fixture(t);
  f.migrate();
  writeFileSync(f.envPath, "PRIVATE-DEPLOYMENT-SECRET=changed\n");
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  hasIssue(report, "CONFIGURATION_CHANGED");
  noSecrets(report);
});

for (const [label, keyHex] of [
  ["格式非法", "PRIVATE-DEPLOYMENT-SECRET"],
  ["长度正确但不匹配", "00".repeat(32)],
]) {
  test(`主密钥${label}不泄露异常正文、不外调、不误报可解密`, async (t) => {
    const f = fixture(t);
    f.migrate();
    await f.serve();
    const report = await verifyRuntimeState({
      ...f.options,
      masterKeyHex: keyHex,
    });
    assert.equal(report.status, "failed");
    assert.equal(report.database.decryptableAIKeys, 0);
    hasIssue(report, "AI_KEY_DECRYPTION");
    noSecrets(report);
  });
}

test("缺失基线、错误基线均不写入或重建baseline", async (t) => {
  const f = fixture(t);
  f.migrate();
  await f.serve();
  const missing = join(f.dir, "missing.json");
  const report = await verifyRuntimeState({
    ...f.options,
    baselinePath: missing,
  });
  assert.equal(report.status, "failed");
  hasIssue(report, "BASELINE_INVALID");
  assert.equal(existsSync(missing), false);
  writeFileSync(f.baselinePath, JSON.stringify({ ...f.baseline, tables: {} }));
  const invalid = await verifyRuntimeState(f.options);
  hasIssue(invalid, "BASELINE_INVALID");
  assert.deepEqual(JSON.parse(readFileSync(f.baselinePath, "utf8")).tables, {});
});

test("document表缺失与外键错误不能被migration版本号掩盖", async (t) => {
  const f = fixture(t);
  f.migrate();
  f.db.exec("DROP TABLE document_pages; PRAGMA foreign_keys=OFF");
  f.db
    .prepare("INSERT INTO tasks VALUES(?,?,?,?,?,?,?)")
    .run(
      "orphan",
      "missing-owner",
      null,
      "PRIVATE-NOTE-BODY",
      "todo",
      "",
      "2026-10-03",
    );
  await f.serve();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  assert.equal(report.checks.migration2, true);
  hasIssue(report, "DOCUMENT_SCHEMA");
  hasIssue(report, "FOREIGN_KEYS");
  noSecrets(report);
});

for (const [label, response, code] of [
  [
    "非本站JSON",
    { healthBody: '{"ok":true,"name":"other-app","version":"0.2.0"}' },
    "HEALTH_INVALID",
  ],
  [
    "非JSON正文",
    { healthBody: "PRIVATE-DEPLOYMENT-SECRET", healthType: "text/html" },
    "HEALTH_READ_FAILED",
  ],
  ["上游失败码", { healthStatus: 503 }, "HEALTH_INVALID"],
  ["超长正文", { healthBody: "x".repeat(20 * 1024) }, "HEALTH_READ_FAILED"],
  ["设置页伪200", { settingsBody: "PRIVATE-NOTE-BODY" }, "SETTINGS_INVALID"],
]) {
  test(`HTTP ${label}不可生成成功报告`, async (t) => {
    const f = fixture(t);
    f.migrate();
    await f.serve(response);
    const report = await verifyRuntimeState(f.options);
    assert.equal(report.status, "failed");
    hasIssue(report, code);
    noSecrets(report);
  });
}

test("只接受回环根地址，拒绝带凭据/查询/跨源地址且不发请求", async (t) => {
  const f = fixture(t);
  for (const baseUrl of [
    "https://example.com",
    "http://user:PRIVATE-DEPLOYMENT-SECRET@127.0.0.1",
    "http://127.0.0.1/?token=PRIVATE-DEPLOYMENT-SECRET",
    "http://127.0.0.1/other",
    "file:///tmp/db",
  ]) {
    const report = await verifyRuntimeState({ ...f.options, baseUrl });
    assert.equal(report.status, "failed");
    hasIssue(report, "INVALID_TARGET");
    assert.equal(report.target.baseUrl, null);
    noSecrets(report);
  }
});

test("HTTP重定向不跟随，也不把另一实例成功页误认为目标服务", async (t) => {
  const f = fixture(t);
  f.migrate();
  const destination = await f.serve();
  await f.serve({
    handler(req, res) {
      res.writeHead(302, { Location: destination.baseUrl + req.url });
      res.end();
      return true;
    },
  });
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  hasIssue(report, "HEALTH_READ_FAILED");
  assert.equal(destination.requests.length, 0);
});

test("HTTP超时有限期结束；未监听也返回失败证据", async (t) => {
  const f = fixture(t);
  f.migrate();
  const { server } = await f.serve({
    handler() {
      return true;
    },
  });
  const timed = await verifyRuntimeState({ ...f.options, timeoutMs: 40 });
  hasIssue(timed, "HEALTH_READ_FAILED");
  hasIssue(timed, "SETTINGS_READ_FAILED");
  assert.equal(timed.status, "failed");
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  const absent = await verifyRuntimeState({ ...f.options, timeoutMs: 100 });
  assert.equal(absent.status, "failed");
  hasIssue(absent, "HEALTH_READ_FAILED");
});

test("源数据库缺失只报告失败，不创建空库或数据目录", async (t) => {
  const f = fixture(t);
  await f.serve();
  const dataDir = join(f.dir, "missing-data");
  const report = await verifyRuntimeState({ ...f.options, dataDir });
  hasIssue(report, "DATABASE_READ_FAILED");
  assert.equal(report.status, "failed");
  assert.equal(existsSync(dataDir), false);
});

test("失败报告替换旧通过结果，原子写入不遗留tmp或篡改baseline", async (t) => {
  const f = fixture(t);
  f.migrate();
  await f.serve();
  const baselineBytes = readFileSync(f.baselinePath);
  const good = await verifyRuntimeState(f.options);
  const path = writeRuntimeReport(good, f.dir);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).status, "verified");
  writeFileSync(f.envPath, "changed=true");
  const bad = await verifyRuntimeState(f.options);
  writeRuntimeReport(bad, f.dir);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).status, "failed");
  assert.deepEqual(readFileSync(f.baselinePath), baselineBytes);
  assert.ok(readdirSync(f.dir).every((p) => !p.endsWith(".tmp")));
});

test("CLI退出码pending=2/verified=0并写出真实报告；导入模块无副作用", async (t) => {
  const f = fixture(t);
  await f.serve({ version: "0.1.0" });
  const env = {
    ...process.env,
    DATA_DIR: f.dir,
    RUNTIME_ENV_FILE: f.envPath,
    RUNTIME_ARTIFACT_DIR: f.dir,
    RUNTIME_BASELINE: f.baselinePath,
    RUNTIME_BASE_URL: f.options.baseUrl,
    EXPECTED_VERSION: "0.2.0",
  };
  delete env.MASTER_KEY;
  let failure;
  try {
    await execFileAsync(
      process.execPath,
      ["scripts/verify-runtime-state.mjs"],
      { env, windowsHide: true },
    );
  } catch (error) {
    failure = error;
  }
  assert.equal(failure?.code, 2);
  const pending = JSON.parse(failure.stdout);
  assert.equal(pending.status, "pending_cutover");
  noSecrets(pending);
  f.migrate();
  await f.serve();
  const success = await execFileAsync(
    process.execPath,
    ["scripts/verify-runtime-state.mjs"],
    { env: { ...env, RUNTIME_BASE_URL: f.options.baseUrl }, windowsHide: true },
  );
  assert.equal(JSON.parse(success.stdout).status, "verified");
  assert.equal(
    JSON.parse(readFileSync(join(f.dir, "runtime-state.json"), "utf8")).status,
    "verified",
  );
});

test("跨表摘要采用同一WAL读快照，并发写入不产生新旧数据混合", (t) => {
  const f = fixture(t);
  const originalPrepare = DatabaseSync.prototype.prepare;
  let wrote = false;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    if (!wrote && sql === "SELECT * FROM notes ORDER BY rowid") {
      wrote = true;
      f.db.exec("BEGIN IMMEDIATE");
      try {
        originalPrepare
          .call(f.db, "UPDATE users SET name=?")
          .run("changed after snapshot");
        originalPrepare
          .call(f.db, "UPDATE notes SET body=?")
          .run("PRIVATE-NOTE-BODY concurrent");
        f.db.exec("COMMIT");
      } catch (error) {
        f.db.exec("ROLLBACK");
        throw error;
      }
    }
    return originalPrepare.call(this, sql, ...args);
  };
  try {
    const state = readDatabaseState({ dataDir: f.dir });
    assert.equal(wrote, true);
    assert.deepEqual(state.legacyTables, f.baseline.tables);
  } finally {
    DatabaseSync.prototype.prepare = originalPrepare;
  }
  const next = readDatabaseState({ dataDir: f.dir });
  assert.notEqual(
    next.legacyTables.users.sha256,
    f.baseline.tables.users.sha256,
  );
  assert.notEqual(
    next.legacyTables.notes.sha256,
    f.baseline.tables.notes.sha256,
  );
});

test("旧版本遇到数据变化应失败而不是仅提示等待切换", async (t) => {
  const f = fixture(t);
  await f.serve({ version: "0.1.0" });
  f.db.prepare("DELETE FROM notes").run();
  const report = await verifyRuntimeState(f.options);
  assert.equal(report.status, "failed");
  assert.equal(report.exitCode, 1);
  hasIssue(report, "LEGACY_DATA_CHANGED");
  hasIssue(report, "VERSION_MISMATCH");
});
