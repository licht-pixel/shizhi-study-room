import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createApp } from "../../server/app.mjs";
import { hash } from "../../server/security.mjs";

// Synthetic vectors only. This fixture never reads production config, credentials or books.
export async function vectorFixture(t, options = {}) {
  const cache = new Map();
  const stats = {
    embeds: 0,
    inspections: [],
    failStore: false,
    inspectHook: null,
  };
  const config = {
    enabled: options.enabled !== false,
    modelId: "fixture-text-768",
    dimensions: 768,
  };
  const values = Array.from(
    { length: config.dimensions },
    (_, i) => ((i % 21) - 10) / 256,
  );
  const store = {
    async initialize() {},
    async cached(uid, id, model) {
      return [...cache.values()].filter(
        (r) => r.user_id === uid && r.doc_id === id && r.model_id === model,
      );
    },
    async put(row, vectors) {
      cache.set(row.id, {
        user_id: row.user_id,
        doc_id: row.doc_id,
        chunk_id: row.id,
        model_id: config.modelId,
        content_hash: row.hash,
        vectors: vectors.map((v) => [...v]),
      });
    },
    async finish() {},
    async remove() {},
    async inspect(uid, id, model, ids) {
      stats.inspections.push({ uid, id, model, ids });
      if (stats.inspectHook) await stats.inspectHook();
      if (stats.failStore) throw Error("SECRET_DB_CREDENTIALS_MUST_NOT_LEAK");
      return [...cache.values()]
        .filter(
          (r) =>
            r.user_id === uid &&
            r.doc_id === id &&
            r.model_id === model &&
            ids.includes(r.chunk_id),
        )
        .flatMap(({ vectors, ...row }) =>
          vectors.map((v, window_no) => ({
            ...row,
            window_no,
            embedding: JSON.stringify(v),
          })),
        );
    },
    async close() {},
  };
  const system = createApp({
    dbPath: ":memory:",
    masterKey: randomBytes(32),
    origins: ["http://localhost:3200"],
    documentsDir: resolve("artifacts/vector-inspection/fixture-documents"),
    distPath: options.distPath,
    vectorConfig: config,
    vectorDependencies: {
      store,
      embedder: {
        async embed() {
          stats.embeds++;
          return [[...values], values.map((v) => -v)];
        },
        async stop() {},
      },
    },
  });
  for (const uid of ["alice", "bob"]) {
    system.db
      .prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)")
      .run(
        uid,
        `${uid}@fixture.invalid`,
        "向量查看验收",
        "fixture-no-login",
        uid === "alice" ? "admin" : "user",
        new Date().toISOString(),
      );
    system.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(hash(uid), uid, Date.now() + 3600000);
  }
  function doc(
    id = "book-a",
    uid = "alice",
    count = 7,
    title = "合成教材 · 电路与信号（非真实教材向量）",
  ) {
    system.db
      .prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)")
      .run(
        id,
        uid,
        title,
        "合成正文，仅用于隔离功能验收。",
        new Date().toISOString(),
      );
    for (let i = 0; i < count; i++) {
      system.db
        .prepare("INSERT INTO chunks VALUES(?,?,?,?,?)")
        .run(
          `${id}-${i}`,
          id,
          uid,
          i,
          `片段 ${i + 1}：负反馈将输出信号引回输入端，帮助稳定增益。这个合成片段用于验证正文、页码和保存的向量之间的对应关系。`,
        );
      system.db
        .prepare("INSERT INTO chunk_locations VALUES(?,?,?)")
        .run(`${id}-${i}`, i === 0 ? 0 : 201 + i, null);
    }
  }
  const server = system.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, uid = "alice") {
    const res = await fetch(`${base}/api${path}`, {
      headers: { Cookie: `study_session=${uid}` },
    });
    return { status: res.status, data: await res.json() };
  }
  async function close() {
    await system.vectors.stop();
    await system.documents.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    system.db.close();
  }
  t?.after(close);
  return {
    ...system,
    config,
    values,
    cache,
    store,
    stats,
    doc,
    request,
    close,
    base,
  };
}
