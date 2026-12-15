import { randomUUID } from "node:crypto";
import { HttpError, requireText, rateLimiter } from "./security.mjs";
import { imageType } from "./documents/edition.mjs";

export const IMAGE_LIMIT = 4 * 1024 ** 2;
export const ATTACHMENT_LIMIT = 5;
const OWNER_BYTES = 128 * 1024 ** 2;
const TTL = 24 * 3600000;
const fields = "id,kind,filename,mime,size,doc_id,conversation_id,created_at";

// Bytes stay outside message JSON and text-only relay history.
export function registerChatAttachments({ app, db, now, isBusy }) {
  db.exec(`CREATE TABLE IF NOT EXISTS chat_attachments(
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('image','document')), filename TEXT NOT NULL,
    mime TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB,
    doc_id TEXT REFERENCES knowledge(id) ON DELETE SET NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_attachments_owner ON chat_attachments(user_id);
  CREATE TABLE IF NOT EXISTS message_attachments(
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL REFERENCES chat_attachments(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, PRIMARY KEY(message_id,attachment_id)
  );
  INSERT OR IGNORE INTO migrations VALUES(8,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  function sweep(uid) {
    db.prepare(
      "DELETE FROM chat_attachments WHERE user_id=? AND conversation_id IS NULL AND created_at<?",
    ).run(uid, new Date(Date.now() - TTL).toISOString());
  }
  function get(uid, id, bytes = false) {
    if (typeof id !== "string" || id.length > 100)
      throw new HttpError(400, "附件编号无效");
    const row = db
      .prepare(
        `SELECT ${fields}${bytes ? ",bytes" : ""} FROM chat_attachments WHERE id=? AND user_id=?`,
      )
      .get(id, uid);
    if (!row) throw new HttpError(404, "附件不存在或已移除");
    if (!row.conversation_id && +new Date(row.created_at) < Date.now() - TTL)
      throw new HttpError(410, "未发送附件已过期，请重新上传");
    return row;
  }
  function publicItem(row) {
    return {
      id: row.id,
      kind: row.kind,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      doc_id: row.doc_id,
      ...(row.kind === "image"
        ? { url: `/api/chat-attachments/${row.id}/content` }
        : {}),
      available: row.kind === "image" || !!row.doc_id,
    };
  }
  function select(uid, ids = [], conversationId) {
    if (
      !Array.isArray(ids) ||
      ids.length > ATTACHMENT_LIMIT ||
      new Set(ids).size !== ids.length
    )
      throw new HttpError(400, "每轮最多 5 个附件，且不重复");
    const items = ids.map((id) => get(uid, id, true));
    if (items.filter((x) => x.kind === "image").length > 3)
      throw new HttpError(400, "每轮最多 3 张图片");
    for (const item of items) {
      if (item.conversation_id && item.conversation_id !== conversationId)
        throw new HttpError(
          409,
          "附件属于另一段对话，请在原对话中再次附加或重新上传",
        );
      if (
        item.kind === "document" &&
        (!item.doc_id ||
          !db
            .prepare("SELECT 1 FROM knowledge WHERE id=? AND user_id=?")
            .get(item.doc_id, uid))
      )
        throw new HttpError(410, "所附资料已删除，请重新选择资料");
    }
    return items;
  }
  app.post("/api/chat-attachments", rateLimiter(30, 60000), (req, res) => {
    const uid = req.user.id;
    sweep(uid);
    let filename,
      mime,
      bytes = null,
      doc = null;
    const kind = req.body.kind;
    if (kind === "image") {
      filename = requireText(req.body.filename, "附件名称", 200)
        .split(/[\\/]/)
        .pop();
      if (!filename) throw new HttpError(400, "附件名称无效");
      const text = req.body.base64;
      if (
        typeof text !== "string" ||
        !text.length ||
        text.length > Math.ceil(IMAGE_LIMIT / 3) * 4
      )
        throw new HttpError(413, "每张图片需为 1 字节至 4MiB");
      if (text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text))
        throw new HttpError(400, "图片编码无效");
      bytes = Buffer.from(text, "base64");
      if (bytes.length > IMAGE_LIMIT)
        throw new HttpError(413, "每张图片最多 4MiB");
      if (bytes.toString("base64") !== text)
        throw new HttpError(400, "图片编码无效");
      try {
        mime = imageType(bytes).mime;
      } catch {
        throw new HttpError(415, "图片内容无效，请使用 PNG、JPEG 或 WebP");
      }
      if (!["image/png", "image/jpeg", "image/webp"].includes(mime))
        throw new HttpError(
          415,
          "仅支持 PNG、JPEG、WebP 图片，不接收 SVG 或 GIF",
        );
    } else if (kind === "document") {
      const id = requireText(req.body.doc_id, "资料编号", 100);
      const row = db
        .prepare(
          "SELECT id,title,length(body) n FROM knowledge WHERE id=? AND user_id=?",
        )
        .get(id, uid);
      if (!row) throw new HttpError(404, "资料不存在或尚未解析完成");
      if (!row.n) throw new HttpError(409, "资料尚无可检索正文");
      doc = row.id;
      filename = row.title;
      mime = "application/x-study-document";
    } else throw new HttpError(400, "附件类型无效");
    const usage = db
      .prepare(
        "SELECT count(*) n,coalesce(sum(size),0) bytes FROM chat_attachments WHERE user_id=?",
      )
      .get(uid);
    if (usage.n >= 200 || usage.bytes + (bytes?.length || 0) > OWNER_BYTES)
      throw new HttpError(
        413,
        "对话附件存储已达上限（200 个或 128MiB），请删除不再需要的对话",
      );
    const id = randomUUID();
    db.prepare(
      "INSERT INTO chat_attachments(id,user_id,kind,filename,mime,size,bytes,doc_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(id, uid, kind, filename, mime, bytes?.length || 0, bytes, doc, now());
    res.status(201).json(publicItem(get(uid, id)));
  });
  app.get("/api/chat-attachments/:id/content", (req, res) => {
    const item = get(req.user.id, req.params.id, true);
    if (item.kind !== "image") throw new HttpError(404, "此附件不是图片");
    res
      .set({
        "Content-Type": item.mime,
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
      })
      .send(Buffer.from(item.bytes));
  });
  app.delete("/api/chat-attachments/:id", (req, res) => {
    if (isBusy(req.user.id, req.params.id))
      throw new HttpError(409, "请等待本轮回答完成再移除附件");
    const item = get(req.user.id, req.params.id);
    if (item.conversation_id)
      throw new HttpError(409, "已发送附件随对话保留；删除整段对话时一并清理");
    db.prepare("DELETE FROM chat_attachments WHERE id=? AND user_id=?").run(
      item.id,
      req.user.id,
    );
    res.json({ ok: true });
  });
  return {
    select,
    publicItem,
    history(messageId) {
      return db
        .prepare(
          `SELECT a.id,a.kind,a.filename,a.mime,a.size,a.doc_id FROM chat_attachments a JOIN message_attachments m ON m.attachment_id=a.id WHERE m.message_id=? ORDER BY m.ordinal`,
        )
        .all(messageId)
        .map(publicItem);
    },
    bind(uid, ids, previousConversation, conversationId, messageId) {
      // Recheck after asynchronous retrieval/relay, inside the message transaction.
      const items = select(uid, ids, previousConversation);
      for (const [index, item] of items.entries()) {
        db.prepare(
          "UPDATE chat_attachments SET conversation_id=? WHERE id=? AND user_id=?",
        ).run(conversationId, item.id, uid);
        db.prepare("INSERT INTO message_attachments VALUES(?,?,?)").run(
          messageId,
          item.id,
          index,
        );
      }
    },
  };
}
