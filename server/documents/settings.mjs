import { HttpError, seal, unseal } from "../security.mjs";
export function createMineruSettings(db, key) {
  const row = (uid) =>
    db.prepare("SELECT * FROM document_settings WHERE user_id=?").get(uid);
  function unlocked(uid) {
    if (
      db
        .prepare(
          "SELECT 1 FROM document_jobs WHERE user_id=? AND lower(filename) LIKE '%.pdf' AND status IN ('queued','processing') LIMIT 1",
        )
        .get(uid)
    )
      throw new HttpError(
        409,
        "请先取消正在排队或解析的 PDF 任务，再修改 MinerU Token",
      );
  }
  return {
    public(uid) {
      const r = row(uid);
      return {
        provider: "mineru-cloud",
        model: "vlm",
        configured: !!r,
        updatedAt: r?.updated_at || null,
      };
    },
    require(uid) {
      if (!row(uid))
        throw new HttpError(
          412,
          "请先在知识库配置自己的 MinerU 云端 Token，再上传 PDF",
        );
    },
    token(uid) {
      const r = row(uid);
      if (!r) throw new Error("MINERU_TOKEN_REQUIRED");
      try {
        return unseal(r.api_token, key);
      } catch {
        throw new Error("MINERU_TOKEN_INVALID");
      }
    },
    save(uid, value) {
      unlocked(uid);
      const token =
        typeof value === "string"
          ? value.trim().replace(/^Bearer\s+/i, "")
          : "";
      if (
        token.length < 10 ||
        token.length > 4096 ||
        /[\s\x00-\x1f\x7f]/.test(token)
      )
        throw new HttpError(
          400,
          "请输入有效格式的 MinerU Token（10–4096 个字符，不含空格）",
        );
      db.prepare(
        "INSERT INTO document_settings VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET api_token=excluded.api_token,updated_at=excluded.updated_at",
      ).run(uid, seal(token, key), new Date().toISOString());
      return this.public(uid);
    },
    remove(uid) {
      unlocked(uid);
      db.prepare("DELETE FROM document_settings WHERE user_id=?").run(uid);
      return this.public(uid);
    },
  };
}
