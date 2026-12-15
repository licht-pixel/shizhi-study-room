import { contentHash, validateVectors } from "./embedder.mjs";
import { HttpError } from "../security.mjs";

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "string" ||
    !/^[1-9]\d*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > maximum
  )
    throw new HttpError(400, "页码须为正整数，每页片段数须为 1–20");
  return Number(value);
}

// Inspect only persisted vectors; never start an embedding job on a read request.
export function createVectorInspector(db, { config, store }) {
  const enabled = !!config?.enabled;
  function owned(uid, id) {
    const doc = db
      .prepare(
        `SELECT k.id,k.title,v.revision,v.status,v.indexed_chunks,v.model_id,
          v.updated_at,p.edition_id
        FROM knowledge k JOIN users u ON u.id=k.user_id
        LEFT JOIN vector_jobs v ON v.doc_id=k.id
        LEFT JOIN document_publications p ON p.doc_id=k.id
        WHERE k.id=? AND k.user_id=? AND u.disabled=0`,
      )
      .get(id, uid);
    if (!doc) throw new HttpError(404, "资料不存在");
    return doc;
  }
  return async function inspect(uid, id, options = {}) {
    const requestedPage = positiveInteger(options.page, 1);
    const limit = positiveInteger(options.limit, 5, 20);
    const doc = owned(uid, id);
    const total = db
      .prepare(
        "SELECT count(*) AS total FROM chunks WHERE doc_id=? AND user_id=?",
      )
      .get(id, uid).total;
    const pages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, pages);
    const chunks = db
      .prepare(
        `SELECT c.id,c.ordinal,c.content,l.page_number
        FROM chunks c LEFT JOIN chunk_locations l ON l.chunk_id=c.id
        WHERE c.doc_id=? AND c.user_id=? ORDER BY c.ordinal,c.id LIMIT ? OFFSET ?`,
      )
      .all(id, uid, limit, (page - 1) * limit);
    let rows = [];
    if (enabled && chunks.length) {
      try {
        rows = await store.inspect(
          uid,
          id,
          config.modelId,
          chunks.map((c) => c.id),
        );
      } catch {
        // Do not expose database connection details or mistake a read failure for zero vectors.
        owned(uid, id);
        throw new HttpError(
          503,
          "向量数据库暂时读取失败，正文仍保留，请稍后刷新重试",
        );
      }
    }
    // Publishing a new edition or deleting/disabling an account during the PG read
    // must not return the old text/embedding snapshot.
    const live = owned(uid, id);
    if (live.revision !== doc.revision || live.edition_id !== doc.edition_id)
      throw new HttpError(409, "资料或向量任务已更新，请刷新后查看");
    const items = chunks.map((chunk) => {
      const hash = contentHash(chunk.content);
      const matching = rows.filter(
        (row) =>
          row.user_id === uid &&
          row.doc_id === id &&
          row.model_id === config.modelId &&
          row.chunk_id === chunk.id &&
          row.content_hash === hash,
      );
      let vectors;
      try {
        vectors = matching
          .map((row) => {
            if (!Number.isSafeInteger(row.window_no) || row.window_no < 0)
              throw new Error("INVALID_WINDOW");
            const values = JSON.parse(row.embedding);
            validateVectors([values], config.dimensions);
            return { window_no: row.window_no, values };
          })
          .sort((a, b) => a.window_no - b.window_no);
      } catch {
        throw new HttpError(
          503,
          "已存向量的数据格式异常，请稍后重试或重建索引",
        );
      }
      return {
        chunk_id: chunk.id,
        ordinal: chunk.ordinal,
        page: chunk.page_number > 0 ? chunk.page_number : null,
        content: chunk.content,
        content_hash: hash,
        state: !enabled ? "disabled" : vectors.length ? "ready" : "pending",
        vectors,
      };
    });
    return {
      document: {
        id: live.id,
        title: live.title,
        edition_id: live.edition_id || null,
      },
      enabled,
      model_id: enabled ? config.modelId : null,
      dimensions: enabled ? config.dimensions : null,
      status: enabled ? live.status || "queued" : "disabled",
      indexed_chunks:
        enabled && live.model_id === config.modelId
          ? Math.min(live.indexed_chunks || 0, total)
          : 0,
      total_chunks: total,
      updated_at: live.updated_at || null,
      page,
      page_size: limit,
      total_pages: pages,
      vectors_on_page: items.reduce(
        (sum, item) => sum + item.vectors.length,
        0,
      ),
      items,
    };
  };
}
