import { HttpError } from "./security.mjs";
import { termsOf, queryPlan } from "./search-text.mjs";

export function retrievalScope(db, uid, body = {}) {
  const ids = body.document_ids ?? [];
  if (
    !Array.isArray(ids) ||
    ids.length > 5 ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 100)
  )
    throw new HttpError(400, "请选择最多 5 份有效资料");
  if (new Set(ids).size !== ids.length)
    throw new HttpError(400, "资料选择重复");
  const mode =
    body.retrieval_mode ??
    (ids.length > 1 ? "compare" : ids.length ? "single" : "auto");
  if (!["auto", "single", "compare", "library"].includes(mode))
    throw new HttpError(400, "检索范围无效");
  if (mode === "single" && ids.length !== 1)
    throw new HttpError(400, "请先选择一本资料，检索不会自动扩大到全库");
  if (mode === "compare" && (ids.length < 2 || ids.length > 5))
    throw new HttpError(400, "多书对照需要选择 2–5 份资料");
  if (["auto", "library"].includes(mode) && ids.length)
    throw new HttpError(400, "检索范围与资料选择不一致");
  for (const id of ids) {
    if (
      !db
        .prepare("SELECT 1 FROM knowledge WHERE id=? AND user_id=?")
        .get(id, uid)
    )
      throw new HttpError(404, "所选资料不存在或已删除");
  }
  return { mode, documentIds: ids };
}

export function deduplicate(rows, limit) {
  const selected = [];
  for (const row of rows) {
    const words = new Set(termsOf(row.content));
    const duplicate = selected.some((other) => {
      if (other.doc_id !== row.doc_id) return false;
      if (other.content.trim() === row.content.trim()) return true;
      const tokens = new Set(termsOf(other.content));
      const overlap = [...words].filter((t) => tokens.has(t)).length;
      return overlap / Math.max(1, new Set([...words, ...tokens]).size) > 0.9;
    });
    if (!duplicate) selected.push(row);
    if (selected.length >= limit) break;
  }
  return selected;
}

// Indexed lexical search, NOT semantic embeddings or a neural reranker.
// Authorization and selected-document filtering are in SQL BEFORE its LIMIT.
export function retrieve(
  db,
  uid,
  query,
  limit = 6,
  scope = { mode: "auto", documentIds: [] },
) {
  const { terms, focus } = queryPlan(query);
  if (!terms.length) return [];
  limit = Math.max(1, Math.min(10, Number.isInteger(limit) ? limit : 6));
  const match = `{title_tokens body_tokens} : (${focus.map((t) => `"${t.replaceAll('"', '""')}"`).join(" OR ")})`;
  const candidates = (docId, excluded = []) => {
    const clause = docId
      ? " AND c.doc_id=?"
      : excluded.length
        ? ` AND c.doc_id NOT IN (${excluded.map(() => "?").join(",")})`
        : "";
    const rows = db
      .prepare(
        `SELECT c.id,c.doc_id,c.ordinal,c.content,k.title,l.page_number,l.block_id,
        bm25(chunk_search,0,0,0,1.3,1) AS rank
      FROM chunk_search JOIN chunks c ON c.rowid=chunk_search.rowid
      JOIN knowledge k ON k.id=c.doc_id LEFT JOIN chunk_locations l ON l.chunk_id=c.id
      WHERE chunk_search MATCH ? AND c.user_id=? AND k.user_id=?${clause}
      ORDER BY rank,c.id LIMIT 120`,
      )
      .all(match, uid, uid, ...(docId ? [docId] : excluded));
    return rows
      .map((row) => {
        const body = new Set(termsOf(row.content));
        const hits = focus.filter((t) => body.has(t)).length;
        const coverage = hits / focus.length;
        const context = terms.filter((t) => body.has(t)).length / terms.length;
        return { ...row, coverage, hits, relevance: coverage + context * 0.15 };
      })
      .filter(
        (row) => row.hits >= Math.min(2, focus.length) && row.coverage >= 0.25,
      )
      .sort(
        (a, b) =>
          b.relevance - a.relevance ||
          a.rank - b.rank ||
          a.id.localeCompare(b.id),
      );
  };
  let selected = [];
  if (scope.mode === "single")
    selected = deduplicate(candidates(scope.documentIds[0]), limit);
  else if (scope.mode === "compare") {
    // Query each book independently: a long book cannot crowd out another book.
    const groups = scope.documentIds.map((id) =>
      deduplicate(candidates(id), 2),
    );
    for (let slot = 0; slot < 2; slot++)
      for (const group of groups) if (group[slot]) selected.push(group[slot]);
    // At least one eligible source per selected book; at most ten total.
    selected = selected.slice(0, Math.max(limit, scope.documentIds.length));
  } else {
    const excluded = [];
    const rounds = scope.mode === "library" ? 3 : 1;
    for (let round = 0; round < rounds; round++) {
      const best = candidates(null, excluded)[0];
      if (!best) break;
      excluded.push(best.doc_id);
      selected.push(
        ...deduplicate(
          candidates(best.doc_id),
          scope.mode === "library" ? 2 : limit,
        ),
      );
    }
    selected = selected.slice(0, limit);
  }
  return selected.map((x, i) => ({
    index: i + 1,
    chunk_id: x.id,
    doc_id: x.doc_id,
    title: x.title,
    chunk: x.ordinal + 1,
    content: x.content,
    page: x.page_number > 0 ? x.page_number : null,
    block_id: x.block_id || null,
    citation_url: `/knowledge?doc=${encodeURIComponent(x.doc_id)}${x.page_number > 0 ? `&page=${x.page_number}` : ""}`,
  }));
}
export function retrievalSummary(scope, sources) {
  const matched = [...new Set(sources.map((x) => x.doc_id))];
  return {
    engine: "fts5-bm25",
    mode: scope.mode,
    selected_document_ids: scope.documentIds,
    matched_document_ids: matched,
    missing_document_ids: scope.documentIds.filter(
      (id) => !matched.includes(id),
    ),
  };
}
