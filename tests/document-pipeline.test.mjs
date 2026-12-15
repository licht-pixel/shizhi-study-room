import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createApp } from "../server/app.mjs";
import { createBackup } from "../scripts/backup.mjs";
import { DatabaseSync } from "node:sqlite";
import { hash } from "../server/security.mjs";
const root = resolve("artifacts/upgrade-20261003/test-runs");
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, "documents-"));
const options = {
  dbPath: join(dir, "study.db"),
  documentsDir: join(dir, "documents"),
  masterKey: randomBytes(32),
  origins: ["http://localhost:3200"],
  setupToken: "isolated-tests-only",
};
let shouldFail = false,
  block = false,
  invalid = false,
  parserCalls = 0;
const parser = async ({ signal, onProgress }) => {
  parserCalls++;
  onProgress({ done: 1, total: 2 });
  if (block)
    await new Promise((resolveWait, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  if (shouldFail) throw new Error("CLOUD_FAILED");
  return {
    schema_version: 2,
    assets: [],
    parser: "test-fixture/not-real-ocr",
    pages: [
      {
        page_number: 1,
        text: "第一章：光合作用需要阳光、水分和二氧化碳。植物释放氧气。",
        blocks: [
          {
            id: "p1-b1",
            type: "text",
            text: "第一章：光合作用需要阳光、水分和二氧化碳。植物释放氧气。",
            bbox: [0, 0, 20, 20],
          },
        ],
      },
      {
        page_number: invalid ? 3 : 2,
        text: "第二章：银河星团由许多恒星组成。银河星团测量采用望远镜观测。",
        blocks: [
          {
            id: "p2-b1",
            type: "text",
            text: "第二章：银河星团由许多恒星组成。银河星团测量采用望远镜观测。",
          },
        ],
      },
    ],
  };
};
let system = createApp({ ...options, documentParser: parser });
let server = system.app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
let base = `http://127.0.0.1:${server.address().port}`;
for (const uid of ["alice", "bob"]) {
  system.db
    .prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)")
    .run(
      uid,
      `${uid}@fixture.test`,
      uid,
      "non-login-fixture",
      "user",
      new Date().toISOString(),
    );
  system.db
    .prepare("INSERT INTO sessions VALUES(?,?,?)")
    .run(hash(uid), uid, Date.now() + 600000);
}
for (const uid of ["alice", "bob"])
  system.documents.settings.save(uid, "fixture-mineru-token-not-real");
const sha = (data) => createHash("sha256").update(data).digest("hex");
async function request(path, method = "GET", body, uid = "alice", extra = {}) {
  const binary = Buffer.isBuffer(body);
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "Content-Type": binary ? "application/octet-stream" : "application/json",
      "X-Study-CSRF": "1",
      Origin: "http://localhost:3200",
      ...(uid ? { Cookie: `study_session=${uid}` } : {}),
      ...extra,
    },
    ...(body === undefined
      ? {}
      : { body: binary ? body : JSON.stringify(body) }),
  });
  return {
    status: r.status,
    headers: r.headers,
    data: r.headers.get("content-type")?.includes("application/json")
      ? await r.json()
      : Buffer.from(await r.arrayBuffer()),
  };
}
async function createFile(
  data = Buffer.from("%PDF-fixture bytes for controlled adapter tests"),
  filename = "研究讲义.pdf",
) {
  const r = await request("/document-jobs", "POST", {
    filename,
    size: data.length,
    fingerprint: sha(data),
    cloudConsent: true,
    splitPolicy: "auto",
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { job: r.data, bytes: data };
}
async function submit(data, filename) {
  const f = await createFile(data, filename);
  assert.equal(
    (
      await request(
        `/document-jobs/${f.job.id}/content?offset=0`,
        "PUT",
        f.bytes,
      )
    ).status,
    200,
  );
  assert.equal(
    (await request(`/document-jobs/${f.job.id}/complete`, "POST", {})).status,
    200,
  );
  return f;
}
async function close() {
  await system.documents.stop();
  await new Promise((r) => server.close(r));
  system.db.close();
}

test("持久文档流水线（隔离适配器；不冒充实际 OCR）", async (t) => {
  let f, doc;
  await t.test("创建、CSRF、鉴权、文件名及类型/大小边界", async () => {
    assert.equal(
      (await request("/document-jobs", "GET", undefined, "")).status,
      401,
    );
    assert.equal(
      (
        await request("/document-jobs", "POST", {}, "alice", {
          "X-Study-CSRF": "0",
        })
      ).status,
      403,
    );
    for (const filename of ["../a.pdf", "x.exe", "x\\a.pdf"])
      assert.equal(
        (
          await request("/document-jobs", "POST", {
            filename,
            size: 20,
            fingerprint: "a".repeat(64),
          })
        ).status,
        400,
      );
    assert.equal(
      (
        await request("/document-jobs", "POST", {
          filename: "a.pdf",
          size: 201 * 1024 * 1024,
          fingerprint: "a".repeat(64),
        })
      ).status,
      400,
    );
    f = await createFile();
    assert.equal(f.job.user_id, undefined);
    assert.equal(f.job.fingerprint, undefined);
  });
  await t.test("断点分片、重复重传幂等与字节冲突", async () => {
    const id = f.job.id,
      half = f.bytes.subarray(0, 15);
    assert.equal(
      (
        await request(
          `/document-jobs/${id}/content?offset=0`,
          "PUT",
          half,
          "alice",
          { "X-Study-CSRF": "" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          `/document-jobs/${id}/content?offset=0`,
          "PUT",
          half,
          "alice",
          { Origin: "https://bad.invalid" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await request(
          `/document-jobs/${id}/content?offset=0`,
          "PUT",
          half,
          "bob",
        )
      ).status,
      404,
    );
    assert.equal(
      (await request(`/document-jobs/${id}/content?offset=0`, "PUT", half)).data
        .received,
      15,
    );
    assert.equal(
      (await request(`/document-jobs/${id}/content?offset=0`, "PUT", half)).data
        .received,
      15,
    );
    assert.equal(
      (
        await request(
          `/document-jobs/${id}/content?offset=0`,
          "PUT",
          Buffer.alloc(15),
        )
      ).status,
      409,
    );
    assert.equal(
      (await request(`/document-jobs/${id}/content?offset=16`, "PUT", half))
        .status,
      409,
    );
    assert.equal(
      (await request(`/document-jobs/${id}/complete`, "POST", {})).status,
      409,
    );
    assert.equal(
      (
        await request(`/document-jobs/${id}/match`, "POST", {
          fingerprint: "b".repeat(64),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await request(`/document-jobs/${id}/match`, "POST", {
          fingerprint: sha(f.bytes),
        })
      ).status,
      200,
    );
  });
  await t.test("进程重建后上传进度保留，续传后原子入库", async () => {
    await close();
    system = createApp({ ...options, documentParser: parser });
    server = system.app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${server.address().port}`;
    assert.equal(
      (await request(`/document-jobs/${f.job.id}`)).data.received,
      15,
    );
    assert.equal(
      (
        await request(
          `/document-jobs/${f.job.id}/content?offset=15`,
          "PUT",
          f.bytes.subarray(15),
        )
      ).status,
      200,
    );
    await request(`/document-jobs/${f.job.id}/complete`, "POST", {});
    await request(`/document-jobs/${f.job.id}/complete`, "POST", {});
    await system.documents.drain();
    const job = (await request(`/document-jobs/${f.job.id}`)).data;
    assert.equal(job.status, "ready");
    assert.equal(job.pages_done, 2);
    doc = job.doc_id;
    assert.equal((await request("/knowledge")).data.length, 1);
    assert.equal(parserCalls, 1);
  });
  await t.test(
    "引用定位第 2 页，页面/原文件/搜索/任务均按所属账号隔离",
    async () => {
      const hits = (
        await request("/knowledge/search", "POST", { question: "银河星团" })
      ).data.sources;
      assert.equal(hits[0].page, 2);
      assert.match(hits[0].citation_url, /page=2/);
      assert.match(
        (await request(`/knowledge/${doc}/pages/2`)).data.body,
        /银河星团/,
      );
      const original = await request(`/knowledge/${doc}/original`);
      assert.deepEqual(original.data, f.bytes);
      assert.match(original.headers.get("content-disposition"), /^attachment/);
      for (const path of [
        `/knowledge/${doc}`,
        `/knowledge/${doc}/pages/2`,
        `/knowledge/${doc}/original`,
        `/document-jobs/${f.job.id}`,
      ])
        assert.equal(
          (await request(path, "GET", undefined, "bob")).status,
          404,
        );
      assert.deepEqual(
        (
          await request(
            "/knowledge/search",
            "POST",
            { question: "银河星团" },
            "bob",
          )
        ).data.sources,
        [],
      );
      assert.equal(
        (await request(`/document-jobs/${f.job.id}/cancel`, "POST", {}, "bob"))
          .status,
        404,
      );
      assert.equal(
        (await request(`/document-jobs/${f.job.id}/retry`, "POST", {}, "bob"))
          .status,
        404,
      );
      assert.equal(
        (
          await request(
            `/document-jobs/${f.job.id}`,
            "DELETE",
            undefined,
            "bob",
          )
        ).status,
        404,
      );
    },
  );
  await t.test(
    "真实 UTF-8 文件入口不依赖 MinerU，纯文字不虚构页码",
    async () => {
      const txt = await submit(
        Buffer.from("量子学习实验记录：认真阅读原文，反复核对研究结论。"),
        "中文笔记.txt",
      );
      await system.documents.drain();
      const done = (await request(`/document-jobs/${txt.job.id}`)).data;
      assert.equal(done.status, "ready");
      const hit = (
        await request("/knowledge/search", "POST", { question: "量子学习" })
      ).data.sources[0];
      assert.equal(hit.page, null);
    },
  );
  await t.test("解析失败无半成品，重试仅生成一份资料", async () => {
    shouldFail = true;
    const file = await submit();
    await system.documents.drain();
    let j = (await request(`/document-jobs/${file.job.id}`)).data;
    assert.equal(j.status, "failed");
    assert.equal(j.doc_id, null);
    assert.equal(j.error_code, "CLOUD_FAILED");
    shouldFail = false;
    await request(`/document-jobs/${j.id}/retry`, "POST", {});
    await system.documents.drain();
    j = (await request(`/document-jobs/${j.id}`)).data;
    assert.equal(j.status, "ready");
    assert.equal(j.attempts, 2);
    assert.equal(
      (await request(`/document-jobs/${j.id}/retry`, "POST", {})).status,
      409,
    );
  });
  await t.test("处理中取消真正中止适配器，后台结果不得继续入库", async () => {
    block = true;
    const file = await submit();
    const processing = system.documents.drain();
    for (let i = 0; i < 100; i++) {
      if ((await request(`/document-jobs/${file.job.id}`)).data.pages_done > 0)
        break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await request(`/document-jobs/${file.job.id}/cancel`, "POST", {});
    await processing;
    block = false;
    const j = (await request(`/document-jobs/${file.job.id}`)).data;
    assert.equal(j.status, "cancelled");
    assert.equal(j.doc_id, null);
    await request(`/document-jobs/${j.id}/retry`, "POST", {});
    await system.documents.drain();
    assert.equal(
      (await request(`/document-jobs/${j.id}`)).data.status,
      "ready",
    );
  });
  await t.test("整文件 SHA-256 校验防止错传文件拼接", async () => {
    const file = await createFile();
    const bad = Buffer.alloc(file.bytes.length, 33);
    await request(`/document-jobs/${file.job.id}/content?offset=0`, "PUT", bad);
    await request(`/document-jobs/${file.job.id}/complete`, "POST", {});
    await system.documents.drain();
    assert.equal(
      (await request(`/document-jobs/${file.job.id}`)).data.error_code,
      "CHECKSUM_MISMATCH",
    );
  });
  await t.test("同库第二个运行器不会接管仍存活的任务", async () => {
    const other = createApp({ ...options, documentParser: parser });
    assert.throws(
      () => other.documents.start(),
      /DOCUMENT_RUNNER_ALREADY_ACTIVE/,
    );
    other.db.close();
  });
  await t.test("拒绝缺页或乱序的 PDF 解析结果", async () => {
    invalid = true;
    const file = await submit();
    await system.documents.drain();
    invalid = false;
    const job = (await request(`/document-jobs/${file.job.id}`)).data;
    assert.equal(job.status, "failed");
    assert.equal(job.error_code, "INVALID_PARSER_RESULT");
    assert.equal(job.doc_id, null);
    await request(`/document-jobs/${file.job.id}`, "DELETE");
  });
  await t.test("备份含原文件与已确认上传前缀，哈希和快照均可还原", async () => {
    const file = await createFile(
      Buffer.from("pending upload survives backup"),
      "backup.txt",
    );
    await request(
      `/document-jobs/${file.job.id}/content?offset=0`,
      "PUT",
      file.bytes.subarray(0, 10),
    );
    // This test stores files in the standard production layout for backup discovery.
    const output = await createBackup({
      dataDir: dir,
      outputRoot: join(dir, "backups"),
    });
    const manifest = JSON.parse(
      readFileSync(join(output, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.complete, true);
    for (const item of manifest.files)
      assert.equal(sha(readFileSync(join(output, item.path))), item.sha256);
    const saved = new DatabaseSync(join(output, "study.db"), {
      readOnly: true,
    });
    assert.equal(
      saved
        .prepare("SELECT received FROM document_jobs WHERE id=?")
        .get(file.job.id).received,
      10,
    );
    assert.equal(
      saved
        .prepare("SELECT count(*) n FROM document_pages WHERE doc_id=?")
        .get(doc).n,
      2,
    );
    saved.close();
    assert.deepEqual(
      readFileSync(join(output, "documents", file.job.id, "source.txt")),
      file.bytes.subarray(0, 10),
    );
    await request(`/document-jobs/${file.job.id}`, "DELETE");
  });
  await t.test("删除资料同时释放原件、检查点和检索片段", async () => {
    assert.equal((await request(`/knowledge/${doc}`, "DELETE")).status, 200);
    assert.equal((await request(`/knowledge/${doc}/original`)).status, 404);
    assert.equal((await request(`/document-jobs/${f.job.id}`)).status, 404);
    assert.equal(existsSync(join(options.documentsDir, f.job.id)), false);
    assert.equal(
      system.db.prepare("SELECT count(*) n FROM chunks WHERE doc_id=?").get(doc)
        .n,
      0,
    );
  });
  await t.test("大分片和全局内容类型约束不被新入口放宽", async () => {
    const file = await createFile(Buffer.alloc(2 * 1024 * 1024), "large.txt");
    assert.equal(
      (
        await request(
          `/document-jobs/${file.job.id}/content?offset=0`,
          "PUT",
          Buffer.alloc(1024 * 1024 + 1),
        )
      ).status,
      413,
    );
    assert.equal(
      (await request("/profile", "PATCH", Buffer.from("x"))).status,
      415,
    );
    await request(`/document-jobs/${file.job.id}`, "DELETE");
  });
  await t.test("异常中断的 processing 任务可从数据库恢复", async () => {
    const file = await submit();
    system.db
      .prepare(
        "UPDATE document_jobs SET status='processing',pages_done=1,pages_total=2 WHERE id=?",
      )
      .run(file.job.id);
    system.documents.start();
    await system.documents.drain();
    assert.equal(
      (await request(`/document-jobs/${file.job.id}`)).data.status,
      "ready",
    );
    await system.documents.stop();
  });
  await t.test("停用账号同时撤销会话并取消待处理任务", async () => {
    const file = await submit();
    system.db.prepare("UPDATE users SET role='admin' WHERE id='bob'").run();
    assert.equal(
      (await request("/admin/users/alice", "PATCH", { disabled: true }, "bob"))
        .status,
      200,
    );
    assert.equal(
      system.db
        .prepare("SELECT status FROM document_jobs WHERE id=?")
        .get(file.job.id).status,
      "cancelled",
    );
    assert.equal((await request("/document-jobs")).status, 401);
  });
  await close();
});
