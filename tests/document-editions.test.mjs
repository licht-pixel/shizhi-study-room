import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fixture, edition } from "./helpers/document-v2.mjs";
import { digest } from "../server/documents/edition.mjs";

test("图文版本：原文Range、无图注图片、公式、检索关联、账号与版本隔离", async (t) => {
  const f = await fixture(t),
    r = f.request,
    j = await f.upload();
  await f.documents.drain();
  const job = (await r(`/document-jobs/${j.id}`)).data;
  assert.equal(job.status, "ready");
  const doc = job.doc_id,
    ed = job.active_edition.edition_id;
  assert.ok(ed);
  const page = (await r(`/knowledge/${doc}/pages/1`)).data;
  assert.equal(page.schema_version, 2);
  assert.equal(page.blocks[1].text, "");
  assert.ok(page.blocks[1].asset_url);
  assert.equal(page.blocks[2].type, "equation");
  const img = await r(page.blocks[1].asset_url.slice(4));
  assert.equal(img.status, 200);
  assert.equal(digest(img.data), page.blocks[1].asset_id);
  const orig = await r(
    `/knowledge/${doc}/original.pdf`,
    "GET",
    undefined,
    "alice",
    { Range: "bytes=0-63" },
  );
  assert.equal(orig.status, 206);
  assert.equal(orig.data.length, 64);
  assert.deepEqual(orig.data, j.bytes.subarray(0, 64));
  assert.match(orig.headers.get("content-range"), /^bytes 0-63\//);
  for (const path of [
    page.blocks[1].asset_url.slice(4),
    `/knowledge/${doc}/pages/1?edition=${ed}`,
    `/knowledge/${doc}/original.pdf`,
  ])
    assert.equal((await r(path, "GET", undefined, "bob")).status, 404);
  assert.equal(
    (await r(`/knowledge/${doc}/pages/1?edition=not-an-edition`)).status,
    404,
  );
  const search = await r("/knowledge/search", "POST", {
    question: "欧姆定律",
    mode: "single",
    document_ids: [doc],
  });
  assert.equal(search.status, 200, JSON.stringify(search.data));
  assert.ok(search.data.sources.length);
  const source = search.data.sources.find((s) => s.page === 1);
  assert.ok(source?.figures.length);
  assert.equal(source.edition_id, ed);
  assert.match(source.citation_url, /edition=/);
  assert.equal(
    (await r("/pdf-resources/standard_fonts/LiberationSans-Regular.ttf"))
      .status,
    200,
  );
  const asset = page.blocks[1].asset_id;
  const file = join(
    f.documents.editions.path(f.documents.editions.publication(doc)),
    `assets/${asset}.png`,
  );
  writeFileSync(file, "corrupt");
  assert.equal((await r(page.blocks[1].asset_url.slice(4))).status, 409);
});

test("完整重解析：旧版在构建/失败时可读、阶段图文独立、成功原子切换且历史引用不漂移", async (t) => {
  let pass = 0,
    go,
    started,
    notify;
  const firstPart = new Promise((r) => (notify = r));
  const f = await fixture(t, {
      parser: async ({ output, onPart }) => {
        const v = edition(
          output,
          pass === 0
            ? "旧版完整正文 电路分析 保持可读"
            : "新版完整正文 电路分析 统一重建",
        );
        if (pass === 1) {
          onPart({
            part: { file: "part-1.pdf", start: 1, end: 1 },
            total: 2,
            pages: [v.pages[0]],
            assets: v.assets,
            schema_version: 2,
          });
          notify();
          await new Promise((r) => (go = r));
          throw Error("CLOUD_FAILED");
        }
        return v;
      },
    }),
    r = f.request,
    j = await f.upload();
  await f.documents.drain();
  let job = (await r(`/document-jobs/${j.id}`)).data;
  const doc = job.doc_id,
    old = job.active_edition.edition_id;
  const oldManifest = f.documents.editions.manifest(
    f.documents.editions.publication(doc),
  );
  assert.equal(
    (await r(`/document-jobs/${j.id}/rebuild`, "POST", {})).status,
    412,
  );
  pass = 1;
  const start = await r(`/document-jobs/${j.id}/rebuild`, "POST", {
    cloudConsent: true,
  });
  assert.equal(start.status, 200);
  const candidate = start.data.candidate_edition_id;
  assert.notEqual(candidate, old);
  assert.equal(start.data.active_edition.edition_id, old);
  const draining = f.documents.drain();
  await firstPart;
  assert.match((await r(`/knowledge/${doc}/pages/1`)).data.body, /旧版完整/);
  assert.equal((await r(`/knowledge/${doc}/original.pdf`)).status, 200);
  const partial = (await r(`/document-jobs/${j.id}/pages/1`)).data;
  assert.equal(partial.edition_id, candidate);
  assert.equal(partial.incomplete, true);
  assert.equal((await r(partial.blocks[1].asset_url.slice(4))).status, 200);
  assert.equal(
    (await r(`/knowledge/${doc}/pages/1?edition=${candidate}`)).status,
    404,
  );
  assert.equal(
    (await r(`/document-jobs/${j.id}/rebuild`, "POST", { cloudConsent: true }))
      .status,
    409,
  );
  go();
  await draining;
  job = (await r(`/document-jobs/${j.id}`)).data;
  assert.equal(job.status, "failed");
  assert.equal(job.saved_pages, 1);
  assert.equal(job.active_edition.edition_id, old);
  assert.match((await r(`/knowledge/${doc}`)).data.body, /旧版完整/);
  pass = 2;
  assert.equal(
    (await r(`/document-jobs/${j.id}/retry`, "POST", {})).status,
    200,
  );
  await f.documents.drain();
  job = (await r(`/document-jobs/${j.id}`)).data;
  assert.equal(job.status, "ready");
  assert.equal(job.doc_id, doc);
  assert.equal(job.active_edition.edition_id, candidate);
  assert.match((await r(`/knowledge/${doc}/pages/1`)).data.body, /新版完整/);
  assert.match(
    (await r(`/knowledge/${doc}/pages/1?edition=${old}`)).data.body,
    /旧版完整/,
  );
  assert.deepEqual(
    f.documents.editions.manifest(
      f.db.prepare("SELECT * FROM document_editions WHERE id=?").get(old),
    ),
    oldManifest,
  );
  assert.equal(f.db.prepare("SELECT count(*) n FROM knowledge").get().n, 1);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM document_job_pages").get().n,
    0,
  );
  assert.equal((await r(`/knowledge/${doc}`, "DELETE", {})).status, 200);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM document_editions").get().n,
    0,
  );
  assert.equal(existsSync(join(f.documents.root, j.id)), false);
});

test("真正旧版纯文本从原件完整重建，失败不会使旧页和旧检索消失", async (t) => {
  let bad = false;
  const f = await fixture(t, {
      parser: async ({ output }) => {
        const v = edition(
          output,
          bad ? "新版图文正文 电路分析" : "旧版正文 电路分析",
        );
        if (bad) v.pages[0].blocks[1].asset_id = "0".repeat(64);
        return v;
      },
    }),
    r = f.request,
    j = await f.upload();
  await f.documents.drain();
  let job = (await r(`/document-jobs/${j.id}`)).data;
  const doc = job.doc_id;
  // Recreate the database contract of an actual pre-v2 publication, without upgrading text rows.
  f.db.prepare("DELETE FROM document_publications WHERE doc_id=?").run(doc);
  f.db.prepare("DELETE FROM document_job_editions WHERE job_id=?").run(j.id);
  f.db.prepare("DELETE FROM document_editions WHERE job_id=?").run(j.id);
  f.db
    .prepare("UPDATE document_pages SET blocks=? WHERE doc_id=?")
    .run("[]", doc);
  assert.equal((await r(`/knowledge/${doc}`)).data.schema_version, 1);
  bad = true;
  const before = await r(`/document-jobs/${j.id}/rebuild`, "POST", {
    cloudConsent: true,
  });
  assert.equal(before.status, 200);
  const legacy = before.data.active_edition.edition_id;
  assert.equal(before.data.active_edition.schema_version, 1);
  await f.documents.drain();
  job = (await r(`/document-jobs/${j.id}`)).data;
  assert.equal(job.error_code, "MISSING_IMAGE_ASSET");
  assert.equal(job.active_edition.schema_version, 1);
  assert.match((await r(`/knowledge/${doc}/pages/1`)).data.body, /旧版正文/);
  assert.match(
    (await r(`/knowledge/${doc}/pages/1?edition=${legacy}`)).data.body,
    /旧版正文/,
  );
  bad = false;
  await r(`/document-jobs/${j.id}/retry`, "POST", {});
  await f.documents.drain();
  assert.equal((await r(`/knowledge/${doc}`)).data.schema_version, 2);
  assert.equal(
    (await r(`/knowledge/${doc}/pages/1?edition=${legacy}`)).data
      .schema_version,
    1,
  );
});

test("图片问答仅显式发送选中图片，Chat/Responses兼容，不落库Base64或任意客户端字段", async (t) => {
  const calls = [];
  const f = await fixture(t, {
      relay: async (settings, path, body) => {
        calls.push({ path, body });
        return path === "responses"
          ? {
              status: "completed",
              output_text: "依据图片 [1]。",
              usage: { input_tokens: 10, output_tokens: 5 },
            }
          : { choices: [{ message: { content: "依据图片 [1]。" } }] };
      },
    }),
    r = f.request,
    j = await f.upload();
  await f.documents.drain();
  const job = (await r(`/document-jobs/${j.id}`)).data,
    doc = job.doc_id,
    page = (await r(`/knowledge/${doc}/pages/1`)).data;
  const figure = {
    doc_id: doc,
    edition_id: page.edition_id,
    page_number: 1,
    asset_id: page.blocks[1].asset_id,
    untrusted: "do not store this",
  };
  const input = { mode: "figure", question: "这张电路图表示什么？", figure };
  for (const uid of ["alice", "bob"])
    assert.equal(
      (
        await r(
          "/ai/settings",
          "PUT",
          {
            base_url: "https://relay.example.test/v1",
            api_key: "not-real-fixture-api-key",
            model: "fixture-vision",
            protocol: "chat",
          },
          uid,
        )
      ).status,
      200,
    );
  assert.equal((await r("/ai/chat", "POST", input)).status, 412);
  assert.equal(calls.length, 0);
  assert.equal(
    (
      await r(
        "/ai/chat",
        "POST",
        { ...input, imageConsent: true, visionConfirmed: true },
        "bob",
      )
    ).status,
    404,
  );
  assert.equal(calls.length, 0);
  const res = await r("/ai/chat", "POST", {
    ...input,
    imageConsent: true,
    visionConfirmed: true,
  });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(calls.length, 1);
  const chat = calls.at(-1).body.messages.at(-1).content;
  assert.ok(
    chat.some(
      (p) =>
        p.type === "image_url" &&
        p.image_url.url.startsWith("data:image/png;base64,"),
    ),
  );
  assert.ok(chat.some((p) => p.type === "text" && p.text.includes("欧姆定律")));
  assert.match(res.data.sources[0].citation_url, /edition=/);
  const stored = JSON.stringify(f.db.prepare("SELECT * FROM messages").all());
  assert.ok(!stored.includes("base64"));
  assert.ok(!stored.includes("not-real-fixture-api-key"));
  assert.ok(!stored.includes("do not store this"));
  await r("/ai/settings", "PUT", {
    base_url: "https://relay.example.test/v1",
    model: "fixture-vision",
    protocol: "responses",
  });
  assert.equal(
    (
      await r("/ai/chat", "POST", {
        ...input,
        imageConsent: true,
        visionConfirmed: true,
      })
    ).status,
    200,
  );
  assert.equal(calls.at(-1).path, "responses");
  assert.ok(
    calls
      .at(-1)
      .body.input.at(-1)
      .content.some((p) => p.type === "input_image"),
  );
  const normal = await r("/ai/chat", "POST", {
    mode: "knowledge",
    question: "欧姆定律",
    mode_scope: "single",
    retrieval_mode: "single",
    document_ids: [doc],
  });
  assert.equal(normal.status, 200, JSON.stringify(normal.data));
  assert.ok(!JSON.stringify(calls.at(-1).body).includes("base64"));
});
