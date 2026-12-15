import { createHash } from "node:crypto";

const text = (value) => typeof value === "string" ? value : "";
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const fields = ["concept_id", "title", "definition", "plain_explanation", "example", "problem_connection", "common_mistake", "quick_check", "created_at"];
const sourceFields = ["evidence_id", "doc_id", "chunk_id", "title", "content", "edition_id", "selection_reason", "evidence_role"];

// Explicit public projection: never expose internal solutions, model prompts or settings.
export function libraryCard(value) {
  if (!object(value) || !text(value.title).trim()) return null;
  const card = Object.fromEntries(fields.map(key => [key, text(value[key])]));
  card.key_points = Array.isArray(value.key_points) ? value.key_points.filter(x => typeof x === "string") : [];
  card.sources = (Array.isArray(value.sources) ? value.sources : []).filter(object).map(source => {
    const result = Object.fromEntries(sourceFields.map(key => [key, text(source[key])]));
    for (const key of ["index", "page", "page_number", "chunk"])
      if (Number.isSafeInteger(source[key]) && source[key] >= 0) result[key] = source[key];
    return result;
  });
  return card;
}

export function readKnowledgeCardLibrary(db, uid) {
  const cards = new Map();
  let unreadable = 0;
  // Read all retained conversations, not the 100-row recent-history endpoint.
  // Only project cards + the public goal from the stored state. JSON iteration
  // and normalization are local; this endpoint never invokes an AI provider.
  const history = db.prepare(
    "SELECT c.id AS conversation_id,c.title AS conversation_title,m.id AS message_id,m.created_at," +
    "CASE WHEN json_valid(t.state) THEN json_extract(t.state,'$.cards') END AS cards," +
    "CASE WHEN json_valid(t.state) THEN json_extract(t.state,'$.goal') END AS goal," +
    "json_valid(t.state) AS valid FROM tutor_turns t JOIN messages m ON m.id=t.message_id " +
    "JOIN conversations c ON c.id=m.conversation_id WHERE c.user_id=? ORDER BY m.rowid"
  ).iterate(uid);
  const sessions = db.prepare(
    "SELECT c.id AS conversation_id,c.title AS conversation_title,NULL AS message_id,s.updated_at AS created_at," +
    "CASE WHEN json_valid(s.state) THEN json_extract(s.state,'$.cards') END AS cards," +
    "CASE WHEN json_valid(s.state) THEN json_extract(s.state,'$.goal') END AS goal," +
    "json_valid(s.state) AS valid FROM tutor_sessions s JOIN conversations c ON c.id=s.conversation_id " +
    "WHERE s.user_id=? AND c.user_id=? ORDER BY c.rowid"
  ).iterate(uid, uid);
  for (const rows of [history, sessions]) for (const row of rows) {
    if (!row.valid) { unreadable++; continue; }
    if (row.cards == null) continue;
    let stored;
    try { stored = JSON.parse(row.cards); } catch { unreadable++; continue; }
    if (!Array.isArray(stored)) { unreadable++; continue; }
    for (const value of stored) {
      const card = libraryCard(value);
      if (!card) { unreadable++; continue; }
      // Repeated snapshots are one card. Regenerations (including same-name
      // concepts from another conversation) remain distinct and retrievable.
      const id = createHash("sha256").update(JSON.stringify([row.conversation_id, card])).digest("hex");
      if (cards.has(id)) continue;
      cards.set(id, {
        id, conversation_id: row.conversation_id, conversation_title: row.conversation_title,
        message_id: row.message_id, goal: text(row.goal),
        created_at: card.created_at || row.created_at, card,
      });
    }
  }
  const items = [...cards.values()].sort((a, b) =>
    (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0) || a.id.localeCompare(b.id));
  return { cards: items, total: items.length, conversation_count: new Set(items.map(x => x.conversation_id)).size, unreadable_count: unreadable };
}

export function registerKnowledgeCardLibrary({ app, db }) {
  app.get("/api/knowledge-cards", (req, res) => {
    res.set("Cache-Control", "no-store").json(readKnowledgeCardLibrary(db, req.user.id));
  });
}
