import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createApp } from "../server/app.mjs";
import { openDatabase } from "../server/db.mjs";
import { hash, unseal } from "../server/security.mjs";
import { migrateDocuments } from "../server/documents/migrate.mjs";
import { LIBRARY_LIMITS } from "../server/library-limits.mjs";
const root = resolve("artifacts/mineru-cloud-20261003/tests");
mkdirSync(root, { recursive: true });
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const token = "fixture-personal-token-not-a-real-credential";
async function fixture(t, { legacy = false } = {}) {
  const dir = mkdtempSync(join(root, "settings-")),
    dbPath = join(dir, "study.db"),
    key = randomBytes(32),
    docs = join(dir, "documents");
  const db = openDatabase(dbPath);
  db.exec(
    readFileSync(
      new URL("../server/documents/schema.sql", import.meta.url),
      "utf8",
    ),
  );
  for (const uid of ["alice", "bob"]) {
    db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(
      uid,
      `${uid}@invalid.test`,
      uid,
      "fixture-no-password",
      "user",
      new Date().toISOString(),
    );
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(uid),
      uid,
      Date.now() + 600000,
    );
  }
  const oldId = randomUUID(),
    bytes = Buffer.from("%PDF fixture original, never sent to the internet");
  if (legacy) {
    const d = join(docs, oldId, "parsed");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(docs, oldId, "source.pdf"), bytes);
    writeFileSync(join(d, "page-0001.json"), "legacy-checkpoint");
    db.prepare(
      "INSERT INTO document_jobs(id,user_id,filename,size,received,status,fingerprint,created_at,updated_at) VALUES(?,?,?,?,?,'queued',?,?,?)",
    ).run(
      oldId,
      "alice",
      "old.pdf",
      bytes.length,
      bytes.length,
      sha(bytes),
      "old-time",
      "old-time",
    );
  }
  db.close();
  let calls = 0,
    args;
  const s = createApp({
    dbPath,
    documentsDir: docs,
    masterKey: key,
    origins: ["http://localhost:3200"],
    documentParser: async (x) => {
      calls++;
      args = x;
      return {
        schema_version: 2,
        assets: [],
        parser: "fixture-cloud",
        pages: [
          {
            page_number: 1,
            text: `正文应保留并可按原页检索 ![示意](data:image/png;base64,${"A".repeat(2100000)}) 结论有效`,
            blocks: [
              {
                id: "p1-b1",
                type: "text",
                text: "正文应保留并可按原页检索 结论有效",
              },
            ],
          },
        ],
      };
    },
  });
  const server = s.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(async () => {
    await s.documents.stop();
    await new Promise((r) => server.close(r));
    s.db.close();
  });
  async function request(
    path,
    method = "GET",
    body,
    uid = "alice",
    headers = {},
  ) {
    const binary = Buffer.isBuffer(body);
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}/api${path}`,
      {
        method,
        headers: {
          "Content-Type": binary
            ? "application/octet-stream"
            : "application/json",
          "X-Study-CSRF": "1",
          Origin: "http://localhost:3200",
          ...(uid ? { Cookie: `study_session=${uid}` } : {}),
          ...headers,
        },
        ...(body === undefined
          ? {}
          : { body: binary ? body : JSON.stringify(body) }),
      },
    );
    return { status: res.status, data: await res.json() };
  }
  return {
    ...s,
    key,
    dir,
    docs,
    bytes,
    oldId,
    request,
    calls: () => calls,
    args: () => args,
  };
}
const input = (bytes) => ({
  filename: "sample.pdf",
  size: bytes.length,
  fingerprint: sha(bytes),
  cloudConsent: true,
  splitPolicy: "auto",
});

test("个人 MinerU 设置、加密、鉴权/CSRF、账号隔离和前置校验", async (t) => {
  const f = await fixture(t),
    r = f.request;
  assert.equal(
    (await r("/mineru-settings", "GET", undefined, null)).status,
    401,
  );
  assert.equal(
    (
      await r("/mineru-settings", "PUT", { token }, "alice", {
        "X-Study-CSRF": "",
      })
    ).status,
    403,
  );
  assert.equal((await r("/mineru-settings")).data.configured, false);
  assert.equal((await r("/document-jobs", "POST", input(f.bytes))).status, 412);
  assert.equal(f.calls(), 0);
  for (const bad of [
    "",
    "short",
    "x".repeat(4097),
    "a bbbbbbbbbb",
    "a\nbbbbbbbbbb",
  ])
    assert.equal(
      (await r("/mineru-settings", "PUT", { token: bad })).status,
      400,
    );
  const saved = await r("/mineru-settings", "PUT", {
    token: `Bearer ${token}`,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.configured, true);
  assert.ok(!JSON.stringify(saved).includes(token));
  const encrypted = f.db
    .prepare("SELECT api_token FROM document_settings WHERE user_id='alice'")
    .get().api_token;
  assert.notEqual(encrypted, token);
  assert.equal(unseal(encrypted, f.key), token);
  assert.equal(
    (await r("/mineru-settings", "GET", undefined, "bob")).data.configured,
    false,
  );
  assert.equal(
    (
      await r("/document-jobs", "POST", {
        ...input(f.bytes),
        cloudConsent: false,
      })
    ).status,
    412,
  );
  assert.equal(
    (
      await r("/document-jobs", "POST", {
        ...input(f.bytes),
        cloudConsent: "true",
      })
    ).status,
    412,
  );
  assert.equal(
    (
      await r("/document-jobs", "POST", {
        ...input(f.bytes),
        splitPolicy: "unsupported",
      })
    ).status,
    400,
  );
  const cap = (await r("/document-capabilities")).data;
  assert.equal(cap.localOcr, false);
  assert.equal(cap.provider, "mineru-cloud");
  assert.equal(cap.defaultSplitPolicy, "auto");
  assert.equal(cap.cloudMaxPages, 200);
  const created = await r("/document-jobs", "POST", input(f.bytes));
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(
    (await r(`/document-jobs/${id}`, "GET", undefined, "bob")).status,
    404,
  );
  assert.equal(
    (await r(`/document-jobs/${id}/content?offset=0`, "PUT", f.bytes)).status,
    200,
  );
  assert.equal(
    (await r(`/document-jobs/${id}/complete`, "POST", {})).status,
    200,
  );
  assert.equal(
    (await r("/mineru-settings", "PUT", { token: token + "-new" })).status,
    409,
  );
  assert.equal((await r("/mineru-settings", "DELETE", {})).status, 409);
  await f.documents.drain();
  const ready = (await r(`/document-jobs/${id}`)).data;
  assert.equal(ready.status, "ready");
  assert.equal(f.calls(), 1);
  assert.equal(f.args().token, token);
  assert.equal(f.args().cloudConsent, true);
  assert.equal(f.args().splitPolicy, "auto");
  const body = f.db
    .prepare("SELECT body FROM knowledge WHERE id=?")
    .get(ready.doc_id).body;
  assert.ok(body.length < 200);
  assert.ok(body.includes("结论有效"));
  assert.ok(!body.includes("base64"));
  assert.equal((await r("/mineru-settings", "DELETE", {})).status, 200);
  assert.equal((await r("/mineru-settings")).data.configured, false);
  assert.equal(
    (
      await r("/document-jobs", "POST", {
        ...input(Buffer.from("text content more than ten letters")),
        filename: "notes.txt",
        size: 33,
        cloudConsent: false,
      })
    ).status,
    201,
  );
});
test("V2→V3 追加迁移幂等，旧任务绝不静默上云，需显式确认", async (t) => {
  const f = await fixture(t, { legacy: true }),
    r = f.request;
  assert.deepEqual(
    f.db
      .prepare("SELECT version FROM migrations ORDER BY version")
      .all()
      .map((x) => x.version),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  );
  migrateDocuments(f.db);
  assert.equal(
    f.db.prepare("SELECT count(*) AS n FROM migrations").get().n,
    12,
  );
  f.documents.start();
  await new Promise((r) => setTimeout(r, 20));
  await f.documents.stop();
  const j = (await r(`/document-jobs/${f.oldId}`)).data;
  assert.equal(j.status, "failed");
  assert.equal(j.error_code, "CLOUD_CONFIRM_REQUIRED");
  assert.equal(f.calls(), 0);
  assert.equal(
    readFileSync(join(f.docs, f.oldId, "parsed/page-0001.json"), "utf8"),
    "legacy-checkpoint",
  );
  assert.equal(
    sha(readFileSync(join(f.docs, f.oldId, "source.pdf"))),
    sha(f.bytes),
  );
  await r("/mineru-settings", "PUT", { token });
  assert.equal(
    (await r(`/document-jobs/${f.oldId}/retry`, "POST", {})).status,
    412,
  );
  assert.equal(
    (
      await r(`/document-jobs/${f.oldId}/retry`, "POST", {
        cloudConsent: true,
        splitPolicy: "auto",
      })
    ).status,
    200,
  );
  await f.documents.drain();
  assert.equal(f.calls(), 1);
  assert.equal((await r(`/document-jobs/${f.oldId}`)).data.status, "ready");
  assert.equal(
    readFileSync(join(f.docs, f.oldId, "parsed/page-0001.json"), "utf8"),
    "legacy-checkpoint",
  );
});
test("额度前置校验阻止新任务；最终入库事务再次守住全账户总额", async (t) => {
  const f = await fixture(t),
    r = f.request;
  await r("/mineru-settings", "PUT", { token });
  f.db
    .prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)")
    .run(
      "full",
      "alice",
      "quota",
      "x".repeat(LIBRARY_LIMITS.maxCharacters),
      "fixture",
    );
  assert.equal((await r("/document-jobs", "POST", input(f.bytes))).status, 400);
  f.db.prepare("UPDATE knowledge SET body='small' WHERE id='full'").run();
  const j = (await r("/document-jobs", "POST", input(f.bytes))).data;
  await r(`/document-jobs/${j.id}/content?offset=0`, "PUT", f.bytes);
  await r(`/document-jobs/${j.id}/complete`, "POST", {});
  f.db
    .prepare("UPDATE knowledge SET body=? WHERE id='full'")
    .run("x".repeat(LIBRARY_LIMITS.maxCharacters - 1));
  await f.documents.drain();
  const failed = (await r(`/document-jobs/${j.id}`)).data;
  assert.equal(failed.error_code, "LIBRARY_QUOTA");
  assert.equal(f.db.prepare("SELECT count(*) n FROM knowledge").get().n, 1);
});


