import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "../security.mjs";
import {
  DOCUMENT_SCHEMA,
  digest,
  validateEdition,
  verifyAssets,
} from "./edition.mjs";
import { saveJson, loadJson } from "./cloud-cache.mjs";
const now = () => new Date().toISOString();
const fail = (status, message) => {
  throw new HttpError(status, message);
};
export function createEditionStore(db, root) {
  db.exec(`CREATE TABLE IF NOT EXISTS document_editions(
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES document_jobs(id) ON DELETE CASCADE,
    schema_version INTEGER NOT NULL, status TEXT NOT NULL, manifest_sha256 TEXT, created_at TEXT NOT NULL, published_at TEXT
  );
  CREATE TABLE IF NOT EXISTS document_job_editions(job_id TEXT PRIMARY KEY REFERENCES document_jobs(id) ON DELETE CASCADE, edition_id TEXT NOT NULL REFERENCES document_editions(id));
  CREATE TABLE IF NOT EXISTS document_publications(doc_id TEXT PRIMARY KEY REFERENCES knowledge(id) ON DELETE CASCADE, edition_id TEXT NOT NULL REFERENCES document_editions(id));
  CREATE TABLE IF NOT EXISTS document_assets(edition_id TEXT NOT NULL REFERENCES document_editions(id) ON DELETE CASCADE,id TEXT NOT NULL,file TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,PRIMARY KEY(edition_id,id));
  INSERT OR IGNORE INTO migrations VALUES(7,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  const path = (e) => join(root, e.job_id, "editions", e.id);
  const current = (job) =>
    db
      .prepare(
        "SELECT e.* FROM document_job_editions j JOIN document_editions e ON e.id=j.edition_id WHERE j.job_id=?",
      )
      .get(job);
  function begin(j, fresh = false) {
    const existing = current(j.id);
    if (
      !fresh &&
      existing &&
      ["building", "failed"].includes(existing.status)
    ) {
      db.prepare(
        "UPDATE document_editions SET status='building' WHERE id=?",
      ).run(existing.id);
      return { ...existing, status: "building" };
    }
    // A new edition never adopts text-only staging rows from an older pipeline.
    db.prepare("DELETE FROM document_job_pages WHERE job_id=?").run(j.id);
    db.prepare("DELETE FROM document_job_parts WHERE job_id=?").run(j.id);
    const e = {
      id: randomUUID(),
      job_id: j.id,
      schema_version: DOCUMENT_SCHEMA,
      status: "building",
      created_at: now(),
    };
    mkdirSync(path(e), { recursive: true });
    db.prepare(
      "INSERT INTO document_editions(id,job_id,schema_version,status,created_at) VALUES(?,?,?,?,?)",
    ).run(e.id, j.id, e.schema_version, e.status, e.created_at);
    db.prepare("INSERT OR REPLACE INTO document_job_editions VALUES(?,?)").run(
      j.id,
      e.id,
    );
    return e;
  }
  function ownedEdition(uid, id) {
    return (
      db
        .prepare(
          "SELECT e.* FROM document_editions e JOIN document_jobs j ON j.id=e.job_id JOIN users u ON u.id=j.user_id WHERE e.id=? AND j.user_id=? AND u.disabled=0",
        )
        .get(id, uid) || fail(404, "文档版本不存在")
    );
  }
  function manifest(e) {
    const file = join(path(e), "manifest.json");
    const value = loadJson(file, 128 * 1024 ** 2);
    if (
      !value ||
      (e.manifest_sha256 && digest(readFileSync(file)) !== e.manifest_sha256)
    )
      fail(409, "文档成果校验失败，请重新完整解析");
    return value;
  }
  function registerAssets(e, assets) {
    verifyAssets(path(e), assets);
    const put = db.prepare(
      "INSERT OR IGNORE INTO document_assets VALUES(?,?,?,?,?,?)",
    );
    for (const a of assets)
      put.run(e.id, a.id, a.file, a.mime, a.size, a.sha256);
  }
  function seal(e, j, result) {
    const statistics = validateEdition(result, path(e), {
      pdf: /\.pdf$/i.test(j.filename),
    });
    const value = {
      ...result,
      edition_id: e.id,
      source_sha256: j.fingerprint,
      filename: j.filename,
      statistics,
    };
    saveJson(join(path(e), "manifest.json"), value);
    return digest(readFileSync(join(path(e), "manifest.json")));
  }
  function preserveLegacy(j) {
    if (
      !j.doc_id ||
      db
        .prepare("SELECT 1 FROM document_publications WHERE doc_id=?")
        .get(j.doc_id)
    )
      return;
    const e = { id: randomUUID(), job_id: j.id };
    mkdirSync(path(e), { recursive: true });
    const doc = db.prepare("SELECT * FROM knowledge WHERE id=?").get(j.doc_id);
    const pages = db
      .prepare(
        "SELECT page_number,body,blocks FROM document_pages WHERE doc_id=? ORDER BY page_number",
      )
      .all(j.doc_id)
      .map((p) => ({
        page_number: p.page_number,
        text: p.body,
        blocks: JSON.parse(p.blocks),
      }));
    saveJson(join(path(e), "manifest.json"), {
      schema_version: 1,
      edition_id: e.id,
      source_sha256: j.fingerprint,
      filename: j.filename,
      parser: "legacy-text-only",
      pages,
      assets: [],
      body: doc.body,
    });
    const sha = digest(readFileSync(join(path(e), "manifest.json")));
    db.prepare(
      "INSERT INTO document_editions VALUES(?,?,1,'legacy',?,?,?)",
    ).run(e.id, j.id, sha, now(), now());
    db.prepare("INSERT INTO document_publications VALUES(?,?)").run(
      j.doc_id,
      e.id,
    );
  }
  const publication = (doc) =>
    db
      .prepare(
        "SELECT e.* FROM document_publications p JOIN document_editions e ON e.id=p.edition_id WHERE p.doc_id=?",
      )
      .get(doc);
  function info(doc) {
    const e = publication(doc),
      f = db
        .prepare("SELECT job_id FROM document_files WHERE doc_id=?")
        .get(doc);
    return {
      schema_version: e?.schema_version ?? 1,
      edition_id: e?.id ?? null,
      rebuild_needed: !!f && e?.schema_version !== DOCUMENT_SCHEMA,
      job_id: f?.job_id ?? null,
    };
  }
  function decorate(blocks, e) {
    return blocks.map((b) => ({
      ...b,
      ...(b.asset_id && e
        ? {
            asset_url: `/api/document-editions/${e.id}/assets/${b.asset_id}`,
            edition_id: e.id,
          }
        : {}),
    }));
  }
  function page(uid, doc, number, editionId) {
    if (
      !db
        .prepare("SELECT 1 FROM knowledge WHERE id=? AND user_id=?")
        .get(doc, uid)
    )
      fail(404, "资料不存在");
    const active = publication(doc);
    const e = editionId ? ownedEdition(uid, editionId) : active;
    if (
      editionId &&
      (e.job_id !==
        db.prepare("SELECT job_id FROM document_files WHERE doc_id=?").get(doc)
          ?.job_id ||
        !["ready", "legacy"].includes(e.status))
    )
      fail(404, "该文档版本不存在");
    let p;
    if (e && e.id !== active?.id) {
      const value = manifest(e),
        row = value.pages.find((p) => p.page_number === number);
      if (row) p = { page_number: number, body: row.text, blocks: row.blocks };
    } else {
      const row = db
        .prepare(
          "SELECT page_number,body,blocks FROM document_pages WHERE doc_id=? AND page_number=?",
        )
        .get(doc, number);
      if (row) p = { ...row, blocks: JSON.parse(row.blocks) };
    }
    if (!p) fail(404, "该页不存在");
    return {
      ...p,
      blocks: decorate(p.blocks, e),
      schema_version: e?.schema_version ?? 1,
      edition_id: e?.id ?? null,
    };
  }
  function asset(uid, editionId, id) {
    const e = ownedEdition(uid, editionId);
    const a = db
      .prepare(
        "SELECT id,file,mime,size,sha256 FROM document_assets WHERE edition_id=? AND id=?",
      )
      .get(editionId, id);
    if (!a) fail(404, "图片不存在");
    try {
      verifyAssets(path(e), [a]);
    } catch {
      fail(409, "图片校验失败，请重试解析");
    }
    return { ...a, path: join(path(e), a.file) };
  }
  function related(uid, sources) {
    return sources.map((source) => {
      if (!source.doc_id) return source;
      const number = source.page_number ?? source.page ?? 0;
      if (!Number.isInteger(number)) return source;
      try {
        const p = page(uid, source.doc_id, number);
        const figures = p.blocks
          .filter((b) => b.asset_id)
          .slice(0, 6)
          .map((b) => ({
            asset_id: b.asset_id,
            asset_url: b.asset_url,
            edition_id: b.edition_id,
            page_number: p.page_number,
            caption: b.text.slice(0, 1000),
          }));
        return {
          ...source,
          edition_id: p.edition_id,
          figures,
          ...(p.edition_id
            ? {
                citation_url: `/knowledge?doc=${encodeURIComponent(source.doc_id)}&page=${number}&edition=${encodeURIComponent(p.edition_id)}`,
              }
            : {}),
        };
      } catch {
        return { ...source, figures: [] };
      }
    });
  }
  function vision(uid, selection) {
    if (
      !selection ||
      typeof selection.doc_id !== "string" ||
      typeof selection.edition_id !== "string" ||
      typeof selection.asset_id !== "string" ||
      !Number.isSafeInteger(selection.page_number)
    )
      fail(400, "请选择文档中的一张图片");
    const p = page(
      uid,
      selection.doc_id,
      selection.page_number,
      selection.edition_id,
    );
    const index = p.blocks.findIndex((b) => b.asset_id === selection.asset_id);
    if (index < 0) fail(404, "图片不属于所选页面");
    const a = asset(uid, selection.edition_id, selection.asset_id);
    if (a.size > 8 * 1024 ** 2)
      fail(413, "图片超过看图问答的 8MiB 限制，请使用原文阅读");
    const title = db
      .prepare("SELECT title FROM knowledge WHERE id=? AND user_id=?")
      .get(selection.doc_id, uid).title;
    return {
      dataUrl: `data:${a.mime};base64,${readFileSync(a.path).toString("base64")}`,
      source: {
        doc_id: selection.doc_id,
        edition_id: selection.edition_id,
        asset_id: selection.asset_id,
        page_number: selection.page_number,
        page: selection.page_number || null,
        index: 1,
        citation_url: `/knowledge?doc=${encodeURIComponent(selection.doc_id)}&page=${selection.page_number}&edition=${encodeURIComponent(selection.edition_id)}`,
        title,
        content: p.blocks
          .slice(Math.max(0, index - 2), index + 3)
          .map((b) => b.text)
          .join("\n\n")
          .slice(0, 12000),
        asset_url: p.blocks[index].asset_url,
      },
    };
  }
  return {
    path,
    current,
    begin,
    registerAssets,
    seal,
    preserveLegacy,
    publication,
    info,
    decorate,
    page,
    asset,
    related,
    vision,
    manifest,
  };
}
