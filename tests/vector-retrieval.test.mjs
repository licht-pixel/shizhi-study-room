import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createApp } from "../server/app.mjs";
import { hash, seal } from "../server/security.mjs";
import { retrieve } from "../server/retrieval.mjs";

async function fixture(t) {
  const key = randomBytes(32),
    cache = new Map(),
    stats = {
      embeds: [],
      puts: [],
      searches: [],
      removed: [],
      failEmbed: 0,
      failStore: false,
      searchHook: null,
    };
  const config = {
    enabled: true,
    modelId: "fixture-768",
    dimensions: 2,
    minSimilarity: 0.35,
  };
  const embedder = {
    async embed(text, kind) {
      stats.embeds.push({ text, kind });
      if (stats.failEmbed && stats.embeds.length === stats.failEmbed)
        throw new Error("EMBEDDING_FAILED");
      return [[1, 0]];
    },
    async stop() {},
  };
  const store = {
    async initialize() {},
    async cached(uid, doc) {
      return [...cache.values()]
        .filter((r) => r.user_id === uid && r.doc_id === doc)
        .map((r) => ({ chunk_id: r.id, content_hash: r.hash }));
    },
    async put(row) {
      stats.puts.push(row.id);
      cache.set(row.id, { ...row });
    },
    async finish() {
      if (stats.finishHook) await stats.finishHook();
    },
    async remove(uid, doc) {
      stats.removed.push([uid, doc]);
      for (const [id, r] of cache)
        if (r.user_id === uid && r.doc_id === doc) cache.delete(id);
    },
    async search(uid, ids) {
      stats.searches.push({ uid, ids });
      if (stats.searchHook) await stats.searchHook();
      if (stats.failStore) throw new Error("PG_UNAVAILABLE");
      return [...cache.values()]
        .filter((r) => ids.includes(r.doc_id) && r.user_id === uid)
        .map((r) => ({ chunk_id: r.id, distance: 0.12 }));
    },
    async close() {},
  };
  const system = createApp({
    dbPath: ":memory:",
    masterKey: key,
    origins: ["http://localhost:3200"],
    vectorConfig: config,
    vectorDependencies: { embedder, store },
    relayRequest: async (_settings, _endpoint, body) => {
      stats.aiBody = body;
      return {
        choices: [
          { message: { content: "依据负反馈原理，闭环能稳定增益。[1]" } },
        ],
      };
    },
  });
  for (const uid of ["alice", "bob"]) {
    system.db
      .prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)")
      .run(uid, uid + "@fixture.invalid", uid, "not-login", "user", "fixture");
    system.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(hash(uid), uid, Date.now() + 600000);
  }
  const doc = (
    id,
    uid = "alice",
    body = "负反馈将输出信号引回输入端，从而降低增益并提高稳定性。",
  ) => {
    system.db
      .prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)")
      .run(id, uid, id, body, "fixture");
    system.db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?,?)")
      .run(id + "-chunk", id, uid, 0, body);
    system.db
      .prepare("INSERT INTO chunk_locations VALUES(?,?,?)")
      .run(id + "-chunk", 201, null);
  };
  const server = system.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const req = async (path, body, uid = "alice") => {
    const r = await fetch(
      `http://127.0.0.1:${server.address().port}/api${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Cookie: `study_session=${uid}`,
          "Content-Type": "application/json",
          "X-Study-CSRF": "1",
          Origin: "http://localhost:3200",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    return { status: r.status, data: await r.json() };
  };
  t.after(async () => {
    await system.vectors.stop();
    await system.documents.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    system.db.close();
  });
  return { ...system, stats, cache, doc, req, key, config };
}
test("真实搜索API已调用向量服务，纯语义命中携带原PDF页码且不跨用户/资料", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  f.doc("book-b", "bob");
  await f.vectors.drain();
  await f.vectors.drain();
  const question = "稳态纠正机制？";
  assert.equal(retrieve(f.db, "alice", question).length, 0);
  const r = await f.req("/knowledge/search", {
    question,
    document_ids: ["book-a"],
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.retrieval.engine, "pgvector-bm25-rrf");
  assert.equal(r.data.sources.length, 1);
  assert.equal(r.data.sources[0].doc_id, "book-a");
  assert.equal(r.data.sources[0].page, 201);
  assert.deepEqual(r.data.sources[0].matched_by, ["semantic"]);
  assert.equal(
    (await f.req("/knowledge/search", { question, document_ids: ["book-b"] }))
      .status,
    404,
  );
  assert.ok(f.stats.searches.every((x) => x.uid === "alice"));
});
test("实际AI知识库路由使用相同混合检索与引用，不再暗走旧retrieve", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  await f.vectors.drain();
  f.db
    .prepare("INSERT INTO ai_settings VALUES(?,?,?,?,?)")
    .run(
      "alice",
      "https://example.test/v1",
      seal("fixture-key", f.key),
      "fixture-model",
      "chat",
    );
  const r = await f.req("/ai/chat", {
    question: "稳态纠正机制？",
    mode: "knowledge",
    document_ids: ["book-a"],
  });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(r.data.retrieval.engine, "pgvector-bm25-rrf");
  assert.match(JSON.stringify(f.stats.aiBody), /负反馈/);
  assert.match(JSON.stringify(f.stats.aiBody), /201/);
  assert.ok(r.data.sources.length);
});
test("分块内容哈希恢复：失败重试只补缺块，修改正文重新索引", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  f.db
    .prepare("INSERT INTO chunks VALUES(?,?,?,?,?)")
    .run(
      "extra",
      "book-a",
      "alice",
      1,
      "第二个独立片段说明频率补偿与稳定裕量。",
    );
  f.stats.failEmbed = 2;
  await f.vectors.drain();
  assert.equal(f.vectors.docStatus("book-a").status, "failed");
  assert.deepEqual(f.stats.puts, ["book-a-chunk"]);
  f.vectors.enqueue("alice", "book-a");
  await f.vectors.drain();
  assert.equal(f.vectors.docStatus("book-a").status, "ready");
  assert.deepEqual(f.stats.puts, ["book-a-chunk", "extra"]);
  f.db
    .prepare("UPDATE chunks SET content=? WHERE id=?")
    .run("已修订的负反馈放大电路正文。", "book-a-chunk");
  assert.equal(f.vectors.docStatus("book-a").status, "queued");
  await f.vectors.drain();
  assert.deepEqual(f.stats.puts, ["book-a-chunk", "extra", "book-a-chunk"]);
});
test("PostgreSQL故障明确降级，异步删除不泄漏旧关键词快照，删除传播到向量库", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  await f.vectors.drain();
  f.stats.failStore = true;
  let r = await f.req("/knowledge/search", { question: "负反馈" });
  assert.equal(r.data.retrieval.engine, "fts5-bm25");
  assert.equal(r.data.retrieval.degraded, true);
  const long = await f.req("/knowledge/search", {
    question:
      "我刚开始学习电路，现在读这本书有一点困惑，希望你按照我的理解程度一步一步带着我弄明白，负反馈如何提高稳定性呢？",
    document_ids: ["book-a"],
  });
  assert.equal(long.data.retrieval.engine, "fts5-bm25");
  assert.equal(long.data.retrieval.degraded, true);
  assert.equal(long.data.sources[0]?.doc_id, "book-a");
  assert.ok(r.data.sources.length);
  f.stats.searchHook = async () =>
    f.db.prepare("DELETE FROM knowledge WHERE id='book-a'").run();
  r = await f.req("/knowledge/search", { question: "负反馈" });
  assert.equal(r.data.sources.length, 0);
  await f.vectors.drain();
  assert.deepEqual(f.stats.removed, [["alice", "book-a"]]);
  assert.equal(f.cache.size, 0);
});
test("多书比较每本召回；未就绪资料明确降级；低相似度无命中", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  f.doc("book-c", "alice", "频率响应对幅频曲线、带宽和相位裕量的影响。");
  await f.vectors.drain();
  await f.vectors.drain();
  let r = await f.req("/knowledge/search", {
    question: "稳态纠正机制？",
    document_ids: ["book-a", "book-c"],
  });
  assert.deepEqual(
    new Set(r.data.sources.map((x) => x.doc_id)),
    new Set(["book-a", "book-c"]),
  );
  f.doc("new-book");
  r = await f.req("/knowledge/search", {
    question: "稳态纠正机制？",
    retrieval_mode: "library",
  });
  assert.equal(r.data.retrieval.degraded, true);
  f.config.minSimilarity = 0.99;
  r = await f.req("/knowledge/search", {
    question: "稳态纠正机制？",
    document_ids: ["book-a"],
  });
  assert.equal(r.data.sources.length, 0);
});
test("查询期间账号停用不返回资料，排队索引不处理停用账户", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  await f.vectors.drain();
  f.stats.searchHook = async () =>
    f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run();
  const r = await f.req("/knowledge/search", { question: "负反馈" });
  assert.equal(r.data.sources.length, 0);
  f.doc("disabled-book");
  const before = f.stats.embeds.length;
  await f.vectors.drain();
  assert.equal(f.stats.embeds.length, before);
});

test("PG提交期间停用账户不会卡在indexing，恢复账号后复用已保存向量", async (t) => {
  const f = await fixture(t);
  f.doc("book-a");
  f.stats.finishHook = async () =>
    f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run();
  await f.vectors.drain();
  assert.equal(f.vectors.docStatus("book-a").status, "queued");
  assert.deepEqual(f.stats.puts, ["book-a-chunk"]);
  const before = f.stats.embeds.length;
  await f.vectors.drain();
  assert.equal(f.stats.embeds.length, before);
  f.stats.finishHook = null;
  f.db.prepare("UPDATE users SET disabled=0 WHERE id='alice'").run();
  await f.vectors.drain();
  assert.equal(f.vectors.docStatus("book-a").status, "ready");
  assert.equal(f.stats.embeds.length, before);
  assert.deepEqual(f.stats.puts, ["book-a-chunk"]);
});
