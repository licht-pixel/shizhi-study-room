import test from "node:test";
import assert from "node:assert/strict";
import { vectorFixture } from "./helpers/vector-inspection.mjs";

test("逐书向量API：完整768维、正文/原页、多个窗口、精确分页且不重新计算", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  f.doc("book-b", "bob");
  await f.vectors.drain();
  await f.vectors.drain();
  const before = f.stats.embeds;
  let r = await f.request("/knowledge/book-a/vectors");
  assert.equal(r.status, 200);
  assert.equal(r.data.dimensions, 768);
  assert.equal(r.data.model_id, "fixture-text-768");
  assert.equal(r.data.status, "ready");
  assert.equal(r.data.total_chunks, 7);
  assert.equal(r.data.total_pages, 2);
  assert.equal(r.data.vectors_on_page, 10);
  assert.equal(r.data.items[0].page, null);
  assert.equal(r.data.items[1].page, 202);
  assert.match(r.data.items[0].content, /片段 1/);
  assert.deepEqual(r.data.items[0].vectors[0].values, f.values);
  assert.deepEqual(
    r.data.items[0].vectors[1].values,
    f.values.map((v) => (v === 0 ? 0 : -v)),
  );
  assert.equal(r.data.items[0].vectors[1].window_no, 1);
  r = await f.request("/knowledge/book-a/vectors?page=2&limit=5");
  assert.deepEqual(
    r.data.items.map((x) => x.ordinal),
    [5, 6],
  );
  assert.equal(r.data.vectors_on_page, 4);
  r = await f.request("/knowledge/book-a/vectors?page=9999&limit=5");
  assert.equal(r.data.page, 2);
  assert.equal(f.stats.embeds, before);
  assert.ok(
    f.stats.inspections.every(
      (s) =>
        s.uid === "alice" &&
        s.id === "book-a" &&
        s.model === f.config.modelId &&
        s.ids.length <= 5,
    ),
  );
  const books = (await f.request("/knowledge")).data;
  assert.equal(books.length, 1);
  assert.equal(books[0].vector.configured_model_id, f.config.modelId);
  assert.equal(books[0].vector.dimensions, 768);
});

test("逐书向量API：未登录、跨用户、缺失书籍均拒绝，不访问PG", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  f.doc("private-book", "bob");
  assert.equal(
    (await f.request("/knowledge/book-a/vectors", "missing-session")).status,
    401,
  );
  assert.equal(
    (await f.request("/knowledge/private-book/vectors")).status,
    404,
  );
  assert.equal((await f.request("/knowledge/not-here/vectors")).status, 404);
  assert.equal(f.stats.inspections.length, 0);
});

test("逐书向量API：禁用/未就绪/失败/空书准确展示，不填充虚构向量", async (t) => {
  const f = await vectorFixture(t, { enabled: false });
  f.doc();
  let r = await f.request("/knowledge/book-a/vectors");
  assert.equal(r.data.status, "disabled");
  assert.equal(r.data.model_id, null);
  assert.equal(r.data.vectors_on_page, 0);
  assert.ok(
    r.data.items.every((c) => c.state === "disabled" && c.vectors.length === 0),
  );
  assert.equal(f.stats.inspections.length, 0);
  const e = await vectorFixture(t);
  e.doc();
  r = await e.request("/knowledge/book-a/vectors");
  assert.equal(r.data.status, "queued");
  assert.ok(r.data.items.every((c) => c.state === "pending"));
  assert.equal(e.stats.embeds, 0);
  await e.vectors.drain();
  e.db
    .prepare("UPDATE vector_jobs SET status='failed' WHERE doc_id='book-a'")
    .run();
  r = await e.request("/knowledge/book-a/vectors");
  assert.equal(r.data.status, "failed");
  assert.equal(r.data.vectors_on_page, 10);
  e.doc("empty", "alice", 0);
  r = await e.request("/knowledge/empty/vectors");
  assert.equal(r.data.total_chunks, 0);
  assert.deepEqual(r.data.items, []);
});

test("逐书向量API：只显示当前正文哈希及当前模型，拒绝其他书或用户的行", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  await f.vectors.drain();
  f.db
    .prepare(
      "UPDATE chunks SET content='修订后的正文，与历史向量不匹配' WHERE id='book-a-0'",
    )
    .run();
  f.cache.get("book-a-1").model_id = "obsolete-model";
  const inspect = f.store.inspect;
  f.store.inspect = async (...args) => [
    ...(await inspect(...args)),
    {
      user_id: "bob",
      doc_id: "book-a",
      chunk_id: "book-a-2",
      model_id: f.config.modelId,
      content_hash: f.cache.get("book-a-2").content_hash,
      window_no: 3,
      embedding: "[123]",
    },
    {
      user_id: "alice",
      doc_id: "other-book",
      chunk_id: "book-a-2",
      model_id: f.config.modelId,
      content_hash: f.cache.get("book-a-2").content_hash,
      window_no: 4,
      embedding: "[123]",
    },
  ];
  const r = await f.request("/knowledge/book-a/vectors");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items[0].vectors, []);
  assert.deepEqual(r.data.items[1].vectors, []);
  assert.equal(r.data.items[2].vectors.length, 2);
  assert.equal(r.data.vectors_on_page, 6);
});

test("逐书向量API：分页参数有界、数组/非整数/过大值拒绝", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  for (const query of [
    "page=0",
    "page=-1",
    "page=1.5",
    "page=abc",
    "page=1&page=2",
    "page=9007199254740992",
    "limit=0",
    "limit=21",
    "limit=1e2",
    "limit=",
  ])
    assert.equal(
      (await f.request(`/knowledge/book-a/vectors?${query}`)).status,
      400,
      query,
    );
  assert.equal(f.stats.inspections.length, 0);
  assert.equal(
    (await f.request("/knowledge/book-a/vectors?limit=20")).data.items.length,
    7,
  );
});

test("逐书向量API：数据库故障不伪装零条向量，也不泄露连接细节", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  f.stats.failStore = true;
  const r = await f.request("/knowledge/book-a/vectors");
  assert.equal(r.status, 503);
  assert.match(r.data.error, /读取失败/);
  assert.ok(!JSON.stringify(r.data).includes("SECRET"));
  assert.equal(r.data.items, undefined);
  assert.equal((await f.request("/knowledge")).status, 200);
});

test("逐书向量API：读取期间删书或停用用户不会返回旧正文/向量", async (t) => {
  for (const sql of [
    "DELETE FROM knowledge WHERE id='book-a'",
    "UPDATE users SET disabled=1 WHERE id='alice'",
  ]) {
    const f = await vectorFixture(t);
    f.doc();
    await f.vectors.drain();
    f.stats.inspectHook = () => f.db.prepare(sql).run();
    const r = await f.request("/knowledge/book-a/vectors");
    assert.equal(r.status, 404);
    assert.equal(r.data.items, undefined);
  }
});

test("逐书向量API：异步读取期间正文版本/任务变更提示刷新，不混用旧快照", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  await f.vectors.drain();
  f.stats.inspectHook = () =>
    f.db
      .prepare(
        "UPDATE chunks SET content='发布了新版本正文' WHERE id='book-a-0'",
      )
      .run();
  const r = await f.request("/knowledge/book-a/vectors");
  assert.equal(r.status, 409);
  assert.match(r.data.error, /刷新/);
  assert.equal(r.data.items, undefined);
});

test("逐书向量API：损坏、维数不一致和全零的向量不作为有效数值展示", async (t) => {
  const f = await vectorFixture(t);
  f.doc();
  await f.vectors.drain();
  for (const values of [[1, 2], Array(768).fill(0), Array(768).fill(null)]) {
    f.cache.get("book-a-0").vectors = [values];
    const r = await f.request("/knowledge/book-a/vectors");
    assert.equal(r.status, 503);
    assert.match(r.data.error, /格式异常/);
  }
});
