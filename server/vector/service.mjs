import { createEmbedder, contentHash } from "./embedder.mjs";
import { createVectorStore } from "./store.mjs";
import { createVectorInspector } from "./inspection.mjs";
import { retrieve, retrievalSummary, deduplicate } from "../retrieval.mjs";
import { HttpError } from "../security.mjs";
const clock = () => new Date().toISOString();
export function migrateVectors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS vector_jobs(
    doc_id TEXT PRIMARY KEY REFERENCES knowledge(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 1,model_id TEXT,status TEXT NOT NULL DEFAULT 'queued',
    indexed_chunks INTEGER NOT NULL DEFAULT 0,total_chunks INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,next_retry INTEGER NOT NULL DEFAULT 0,error TEXT,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS vector_deletions(user_id TEXT NOT NULL,doc_id TEXT NOT NULL,PRIMARY KEY(user_id,doc_id));
    CREATE TRIGGER IF NOT EXISTS vector_doc_delete BEFORE DELETE ON knowledge BEGIN
      INSERT OR IGNORE INTO vector_deletions VALUES(old.user_id,old.id); END;`);
  for (const [name, event, value] of [
    ["insert", "INSERT", "new"],
    ["update", "UPDATE", "new"],
    ["delete", "DELETE", "old"],
  ])
    db.exec(`
    CREATE TRIGGER IF NOT EXISTS vector_chunk_${name} AFTER ${event} ON chunks
    WHEN EXISTS(SELECT 1 FROM knowledge WHERE id=${value}.doc_id)
    BEGIN INSERT INTO vector_jobs(doc_id,user_id,updated_at) VALUES(${value}.doc_id,${value}.user_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    ON CONFLICT(doc_id) DO UPDATE SET revision=revision+1,status='queued',next_retry=0,attempts=0,error=NULL,updated_at=excluded.updated_at; END;`);
  db.exec(`INSERT OR IGNORE INTO vector_jobs(doc_id,user_id,updated_at) SELECT id,user_id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM knowledge;
    INSERT OR IGNORE INTO migrations VALUES(5,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
}
export function createVectorService(
  db,
  { config, embedder: providedEmbedder, store: providedStore } = {},
) {
  migrateVectors(db);
  const enabled = !!config?.enabled;
  const embedder = enabled ? providedEmbedder || createEmbedder(config) : null;
  const store = enabled ? providedStore || createVectorStore(config) : null;
  const inspect = createVectorInspector(db, { config, store });
  let stopped = true,
    timer = null,
    running = null,
    lastError = null,
    storeHealthy = false,
    nextHealth = 0;
  const queryCache = new Map();
  function docStatus(id) {
    const j = db
      .prepare(
        "SELECT status,indexed_chunks,total_chunks,error,model_id,updated_at FROM vector_jobs WHERE doc_id=?",
      )
      .get(id);
    return enabled
      ? {
          ...(j || { status: "queued", indexed_chunks: 0, total_chunks: 0 }),
          configured_model_id: config.modelId,
          dimensions: config.dimensions,
        }
      : { status: "disabled", indexed_chunks: 0, total_chunks: 0 };
  }
  function status(uid) {
    const jobs = db
      .prepare(
        "SELECT doc_id,status,indexed_chunks,total_chunks,error FROM vector_jobs WHERE user_id=?",
      )
      .all(uid);
    return {
      enabled,
      engine: enabled ? "pgvector-bm25-rrf" : "fts5-bm25",
      model: enabled ? config.modelId : null,
      embedding: enabled ? "local-text-only" : null,
      database: enabled ? (storeHealthy ? "ready" : "unavailable") : "disabled",
      error: lastError,
      jobs,
    };
  }
  function enqueue(uid, id) {
    if (!enabled) throw new HttpError(503, "尚未启用向量服务");
    const doc = db
      .prepare("SELECT 1 FROM knowledge WHERE id=? AND user_id=?")
      .get(id, uid);
    if (!doc) throw new HttpError(404, "资料不存在");
    db.prepare(
      "UPDATE vector_jobs SET status='queued',revision=revision+1,next_retry=0,attempts=0,error=NULL,updated_at=? WHERE doc_id=? AND user_id=?",
    ).run(clock(), id, uid);
    kick();
    return docStatus(id);
  }
  async function processOne() {
    if (!enabled) return;
    if (Date.now() >= nextHealth) {
      await store.initialize();
      storeHealthy = true;
      nextHealth = Date.now() + 15000;
    }
    for (const d of db
      .prepare("SELECT * FROM vector_deletions LIMIT 30")
      .all()) {
      await store.remove(d.user_id, d.doc_id);
      db.prepare(
        "DELETE FROM vector_deletions WHERE user_id=? AND doc_id=?",
      ).run(d.user_id, d.doc_id);
    }
    const j = db
      .prepare(
        "SELECT v.* FROM vector_jobs v JOIN users u ON u.id=v.user_id WHERE u.disabled=0 AND (v.status='queued' OR (v.status='failed' AND v.next_retry<=? AND v.attempts<5)) ORDER BY v.updated_at,v.doc_id LIMIT 1",
      )
      .get(Date.now());
    if (!j) {
      lastError = null;
      return;
    }
    db.prepare(
      "UPDATE vector_jobs SET status='indexing',attempts=attempts+1,model_id=?,error=NULL,updated_at=? WHERE doc_id=?",
    ).run(config.modelId, clock(), j.doc_id);
    try {
      const rows = db
        .prepare(
          "SELECT c.* FROM chunks c WHERE c.doc_id=? AND c.user_id=? ORDER BY ordinal",
        )
        .all(j.doc_id, j.user_id);
      const cached = new Map(
        (await store.cached(j.user_id, j.doc_id, config.modelId)).map((c) => [
          c.chunk_id,
          c.content_hash,
        ]),
      );
      let done = 0;
      db.prepare(
        "UPDATE vector_jobs SET indexed_chunks=0,total_chunks=? WHERE doc_id=?",
      ).run(rows.length, j.doc_id);
      for (const row of rows) {
        if (stopped) return;
        const live = db
          .prepare(
            "SELECT v.revision FROM vector_jobs v JOIN users u ON u.id=v.user_id WHERE v.doc_id=? AND u.disabled=0",
          )
          .get(j.doc_id);
        if (!live || live.revision !== j.revision) {
          db.prepare(
            "UPDATE vector_jobs SET status='queued' WHERE doc_id=? AND revision=? AND status='indexing'",
          ).run(j.doc_id, j.revision);
          return;
        }
        const hash = contentHash(row.content);
        if (cached.get(row.id) !== hash) {
          const vectors = await embedder.embed(row.content, "document");
          const current = db
            .prepare(
              "SELECT v.revision FROM vector_jobs v JOIN users u ON u.id=v.user_id WHERE v.doc_id=? AND u.disabled=0",
            )
            .get(j.doc_id);
          if (!current || current.revision !== j.revision || stopped) {
            db.prepare(
              "UPDATE vector_jobs SET status='queued' WHERE doc_id=? AND revision=? AND status='indexing'",
            ).run(j.doc_id, j.revision);
            return;
          }
          await store.put({ ...row, hash }, vectors);
        }
        db.prepare(
          "UPDATE vector_jobs SET indexed_chunks=?,updated_at=? WHERE doc_id=? AND revision=?",
        ).run(++done, clock(), j.doc_id, j.revision);
        // Let queries and cancellation run between durable chunk checkpoints.
        await new Promise((resolve) => setImmediate(resolve));
      }
      const latest = db
        .prepare(
          "SELECT v.revision FROM vector_jobs v JOIN users u ON u.id=v.user_id WHERE v.doc_id=? AND u.disabled=0",
        )
        .get(j.doc_id);
      if (!latest || latest.revision !== j.revision || stopped) {
        db.prepare(
          "UPDATE vector_jobs SET status='queued' WHERE doc_id=? AND revision=? AND status='indexing'",
        ).run(j.doc_id, j.revision);
        return;
      }
      await store.finish(
        j.user_id,
        j.doc_id,
        config.modelId,
        rows.map((r) => r.id),
      );
      const published = db
        .prepare(
          "UPDATE vector_jobs SET status='ready',error=NULL,attempts=0,updated_at=? WHERE doc_id=? AND revision=? AND EXISTS(SELECT 1 FROM users WHERE id=vector_jobs.user_id AND disabled=0)",
        )
        .run(clock(), j.doc_id, j.revision);
      // Account suspension during the asynchronous PG commit must not strand
      // a job in indexing; re-enabling the account can resume cached chunks.
      if (!published.changes)
        db.prepare(
          "UPDATE vector_jobs SET status='queued',updated_at=? WHERE doc_id=? AND revision=? AND status='indexing'",
        ).run(clock(), j.doc_id, j.revision);
      lastError = null;
    } catch (e) {
      const code = /EMBEDDING/.test(e.message)
        ? "文本向量模型未就绪，请检查模型文件后重试"
        : "向量索引写入失败，请检查 PostgreSQL 后重试";
      if (!/EMBEDDING/.test(e.message)) {
        storeHealthy = false;
        nextHealth = 0;
      }
      lastError = code;
      db.prepare(
        "UPDATE vector_jobs SET status='failed',error=?,next_retry=?,updated_at=? WHERE doc_id=? AND revision=?",
      ).run(
        code,
        Date.now() + Math.min(300000, 15000 * 2 ** j.attempts),
        clock(),
        j.doc_id,
        j.revision,
      );
    }
  }
  function kick() {
    if (stopped || running || !enabled) return;
    running = processOne()
      .catch(() => {
        storeHealthy = false;
        nextHealth = 0;
        lastError = "PostgreSQL 向量服务未连接；关键词检索仍可用";
      })
      .finally(() => {
        running = null;
      });
  }
  async function queryVector(text) {
    const key = contentHash(text);
    if (queryCache.has(key)) return queryCache.get(key);
    const vectors = await embedder.embed(text, "query");
    const mean = Array.from(
      { length: config.dimensions },
      (_, i) => vectors.reduce((n, v) => n + v[i], 0) / vectors.length,
    );
    const norm = Math.sqrt(mean.reduce((n, x) => n + x * x, 0));
    if (!norm) throw new Error("INVALID_EMBEDDING");
    const v = mean.map((x) => x / norm);
    if (queryCache.size >= 64)
      queryCache.delete(queryCache.keys().next().value);
    queryCache.set(key, v);
    return v;
  }
  async function search(
    uid,
    question,
    limit = 6,
    scope = { mode: "auto", documentIds: [] },
  ) {
    const fallback = (reason) => {
      const lexical = db
        .prepare("SELECT 1 FROM users WHERE id=? AND disabled=0")
        .get(uid)
        ? retrieve(db, uid, question, limit, scope)
        : [];
      return {
        sources: lexical,
        retrieval: {
          ...retrievalSummary(scope, lexical),
          degraded: enabled,
          reason,
          vector_model: enabled ? config.modelId : null,
        },
      };
    };
    if (!enabled) return fallback("向量服务未启用");
    const requested = scope.documentIds.length
      ? scope.documentIds
      : db
          .prepare("SELECT id FROM knowledge WHERE user_id=?")
          .all(uid)
          .map((x) => x.id);
    const ids = requested.filter((id) => {
      const row = db
        .prepare(
          "SELECT 1 FROM vector_jobs WHERE doc_id=? AND user_id=? AND status='ready' AND model_id=?",
        )
        .get(id, uid, config.modelId);
      return !!row;
    });
    if (!ids.length)
      return fallback("资料正在建立向量索引；本次使用关键词检索");
    try {
      const vector = await queryVector(question);
      const groups =
        scope.mode === "compare"
          ? scope.documentIds.map((id) => [id])
          : [requested];
      const fused = [];
      for (const group of groups) {
        const currentScope =
          scope.mode === "compare"
            ? { mode: "single", documentIds: group }
            : scope.mode === "auto"
              ? { mode: "library", documentIds: [] }
              : scope;
        const matches = await store.search(
          uid,
          group.filter((id) => ids.includes(id)),
          config.modelId,
          vector,
          40,
        );
        const rows = [];
        for (const match of matches) {
          if (1 - Number(match.distance) < config.minSimilarity) continue;
          // Re-authorize after asynchronous calls. Deleted/stale vectors never yield text.
          const row = db
            .prepare(
              `SELECT c.id AS chunk_id,c.doc_id,c.ordinal+1 AS chunk,c.content,k.title,l.page_number AS page,l.block_id
            FROM chunks c JOIN knowledge k ON k.id=c.doc_id JOIN vector_jobs v ON v.doc_id=c.doc_id
            LEFT JOIN chunk_locations l ON l.chunk_id=c.id
            WHERE c.id=? AND c.user_id=? AND k.user_id=? AND v.status='ready' AND v.model_id=?`,
            )
            .get(match.chunk_id, uid, uid, config.modelId);
          if (row && group.includes(row.doc_id))
            rows.push({
              ...row,
              page: row.page > 0 ? row.page : null,
              similarity: 1 - Number(match.distance),
              citation_url: `/knowledge?doc=${encodeURIComponent(row.doc_id)}${row.page > 0 ? `&page=${row.page}` : ""}`,
            });
        }
        const words = retrieve(db, uid, question, 10, currentScope);
        const scores = new Map();
        for (const [kind, list] of [
          ["lexical", words],
          ["semantic", rows],
        ])
          list.forEach((row, rank) => {
            const id = row.chunk_id || `${row.doc_id}:${row.chunk}`;
            const old = scores.get(id) || { ...row, score: 0, matched_by: [] };
            old.score += 1 / (60 + rank + 1);
            old.matched_by.push(kind);
            if (row.similarity !== undefined) old.similarity = row.similarity;
            scores.set(id, old);
          });
        const sorted = deduplicate(
          [...scores.values()].sort(
            (a, b) =>
              b.score - a.score ||
              (b.similarity || 0) - (a.similarity || 0) ||
              a.chunk - b.chunk,
          ),
          40,
        );
        fused.push(sorted);
      }
      let selected = [];
      if (scope.mode === "compare") {
        for (let slot = 0; slot < 2; slot++)
          for (const group of fused)
            if (group[slot]) selected.push(group[slot]);
        selected = selected.slice(0, Math.max(limit, scope.documentIds.length));
      } else if (scope.mode === "auto") {
        const doc = fused[0][0]?.doc_id;
        selected = fused[0].filter((x) => x.doc_id === doc).slice(0, limit);
      } else if (scope.mode === "library") {
        const docIds = [...new Set(fused[0].map((x) => x.doc_id))].slice(0, 3);
        for (let slot = 0; slot < 2; slot++)
          for (const doc of docIds) {
            const row = fused[0].filter((x) => x.doc_id === doc)[slot];
            if (row) selected.push(row);
          }
        selected = selected.slice(0, limit);
      } else selected = fused[0].slice(0, limit);
      const sources = selected
        .filter(
          (x) =>
            !!db
              .prepare(
                "SELECT 1 FROM chunks c JOIN users u ON u.id=c.user_id WHERE c.id=? AND c.doc_id=? AND c.user_id=? AND c.content=? AND u.disabled=0",
              )
              .get(x.chunk_id, x.doc_id, uid, x.content),
        )
        .map(({ score, ...x }, i) => ({
          ...x,
          index: i + 1,
        }));
      const partial = ids.length !== requested.length;
      storeHealthy = true;
      return {
        sources,
        retrieval: {
          ...retrievalSummary(scope, sources),
          engine: "pgvector-bm25-rrf",
          vector_model: config.modelId,
          degraded: partial,
          reason: partial
            ? "部分资料向量尚未就绪，这些资料暂用关键词检索"
            : null,
          vector_ready_documents: ids.length,
        },
      };
    } catch (e) {
      if (!/EMBEDDING/.test(e.message)) {
        storeHealthy = false;
        nextHealth = 0;
      }
      return fallback("向量检索暂不可用；本次已降级为关键词检索");
    }
  }
  return {
    enabled,
    status,
    docStatus,
    inspect,
    enqueue,
    search,
    start() {
      if (!stopped) return;
      stopped = false;
      if (!enabled) return;
      db.prepare(
        "UPDATE vector_jobs SET status='queued',next_retry=0,attempts=0 WHERE status='indexing' OR model_id IS NOT ?",
      ).run(config.modelId);
      timer = setInterval(kick, 1500);
      timer.unref();
      kick();
    },
    async drain() {
      if (!enabled) return;
      stopped = false;
      if (running) await running;
      else {
        running = processOne().finally(() => {
          running = null;
        });
        await running;
      }
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (running) await running;
      if (embedder) await embedder.stop();
      if (store) await store.close();
    },
  };
}
