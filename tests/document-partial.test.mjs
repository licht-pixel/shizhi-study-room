import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createApp } from "../server/app.mjs";
import { hash } from "../server/security.mjs";

test("分段结果失败后可持久预览/导出、原页码正确、隔离所有权，重试不重复成果", async (t) => {
  mkdirSync(resolve("artifacts/repair-tests"), { recursive: true });
  const dir = mkdtempSync(resolve("artifacts/repair-tests/partial-"));
  const pages = [1, 2].map((n) => ({
    page_number: n,
    text: `第${n}页已经完成并保存的解析正文。`,
    blocks: [
      {
        id: `p${n}-b1`,
        type: "text",
        text: `第${n}页已经完成并保存的解析正文。`,
      },
    ],
  }));
  let fail = true;
  const opts = {
    dbPath: join(dir, "study.db"),
    documentsDir: join(dir, "documents"),
    masterKey: randomBytes(32),
    origins: ["http://localhost:3200"],
    documentParser: async ({ onPart, onProgress }) => {
      onPart({
        schema_version: 2,
        assets: [],
        part: { file: "part-1.pdf", start: 1, end: 2 },
        pages,
        total: 3,
      });
      onProgress({ done: 2, total: 3, stage: "cloud_parsing" });
      if (fail) throw new Error("CLOUD_FAILED");
      return {
        schema_version: 2,
        assets: [],
        parser: "fixture",
        pages: [
          ...pages,
          {
            page_number: 3,
            text: "最后一页已经解析完成的足够正文。",
            blocks: [
              {
                id: "p3-b1",
                type: "text",
                text: "最后一页已经解析完成的足够正文。",
              },
            ],
          },
        ],
      };
    },
  };
  let sys = createApp(opts),
    server = sys.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  let base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    await sys.documents.stop();
    await sys.vectors.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    sys.db.close();
  };
  t.after(close);
  for (const uid of ["alice", "bob"]) {
    sys.db
      .prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)")
      .run(uid, uid + "@test.invalid", uid, "not-login", "user", "fixture");
    sys.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(hash(uid), uid, Date.now() + 600000);
    sys.documents.settings.save(uid, "fixture-token");
  }
  const request = async (path, method = "GET", body, uid = "alice") => {
    const bin = Buffer.isBuffer(body);
    const r = await fetch(base + "/api" + path, {
      method,
      headers: {
        Cookie: `study_session=${uid}`,
        "Content-Type": bin ? "application/octet-stream" : "application/json",
        "X-Study-CSRF": "1",
        Origin: "http://localhost:3200",
      },
      body: body === undefined ? undefined : bin ? body : JSON.stringify(body),
    });
    return {
      status: r.status,
      data: r.headers.get("content-type").includes("application/json")
        ? await r.json()
        : await r.text(),
    };
  };
  const bytes = Buffer.from("%PDF-unique-partial-result-fixture");
  const { data: j } = await request("/document-jobs", "POST", {
    filename: "阶段成果.pdf",
    size: bytes.length,
    fingerprint: createHash("sha256").update(bytes).digest("hex"),
    cloudConsent: true,
  });
  assert.ok(j.id);
  await request(`/document-jobs/${j.id}/content?offset=0`, "PUT", bytes);
  await request(`/document-jobs/${j.id}/complete`, "POST", {});
  await sys.documents.drain();
  let job = (await request(`/document-jobs/${j.id}`)).data;
  assert.equal(job.status, "failed");
  assert.equal(job.saved_pages, 2);
  assert.deepEqual(job.saved_ranges, [{ start: 1, end: 2 }]);
  assert.equal(job.doc_id, null);
  assert.equal(
    (await request(`/document-jobs/${j.id}/pages/1`)).data.incomplete,
    true,
  );
  assert.match(
    (await request(`/document-jobs/${j.id}/partial.txt`)).data,
    /阶段成果.*非完整教材/,
  );
  for (const path of ["pages/1", "partial.txt"])
    assert.equal(
      (await request(`/document-jobs/${j.id}/${path}`, "GET", undefined, "bob"))
        .status,
      404,
    );
  assert.equal((await request(`/document-jobs/${j.id}/pages/3`)).status, 404);
  await close();
  sys = createApp(opts);
  server = sys.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await request(`/document-jobs/${j.id}`)).data.saved_pages, 2);
  fail = false;
  assert.equal(
    (await request(`/document-jobs/${j.id}/retry`, "POST", {})).status,
    200,
  );
  await sys.documents.drain();
  job = (await request(`/document-jobs/${j.id}`)).data;
  assert.equal(job.status, "ready");
  assert.equal(job.saved_pages, 3);
  assert.equal(
    sys.db.prepare("SELECT count(*) n FROM document_job_pages").get().n,
    0,
  );
  assert.equal(
    (await request(`/document-jobs/${j.id}/pages/1`)).data.incomplete,
    false,
  );
});
