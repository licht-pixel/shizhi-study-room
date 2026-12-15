import { LIBRARY_LIMITS, quotaMessage } from "../library-limits.mjs";
import { hostname } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  readSync,
  fsyncSync,
  statSync,
  existsSync,
  rmSync,
  readFileSync,
  createReadStream,
} from "node:fs";
import { join, resolve, extname, sep } from "node:path";
import { transaction } from "../db.mjs";
import { HttpError } from "../security.mjs";
import { chunksOf } from "../knowledge.mjs";
import { parsePdf } from "./parser.mjs";
import { migrateDocuments } from "./migrate.mjs";
import { createMineruSettings } from "./settings.mjs";
import { cleanDocumentText } from "./text.mjs";
import { createEditionStore } from "./editions.mjs";
import { validateEdition } from "./edition.mjs";
import { parseDocx, parsePlainText } from "./docx.mjs";
import { CLOUD_MESSAGES } from "./cloud-errors.mjs";

export const LIMITS = Object.freeze({
  chunkBytes: 1024 * 1024,
  maxFileBytes: 200 * 1024 * 1024,
  ...LIBRARY_LIMITS,
  maxPages: 1000,
  maxActive: 3,
});
const activeStates = "('uploading','queued','processing')";
const clock = () => new Date().toISOString();
const fail = (status, message) => {
  throw new HttpError(status, message);
};

// Durable transitional repository. A single application instance owns this SQLite queue.
// The parser contract is process-independent so the repository/runner can move to PG/Celery.
export function createDocumentService(db, options = {}) {
  migrateDocuments(db);
  const settings = createMineruSettings(db, options.masterKey);
  const isPdfJob = (j) => extname(j.filename).toLowerCase() === ".pdf";
  function cloudOptions(uid, body, job = {}) {
    const split = body.splitPolicy ?? job.split_policy ?? "auto";
    if (!["auto", "single"].includes(split)) fail(400, "拆分方式不支持");
    const consent =
      body.cloudConsent === true ||
      (body.cloudConsent === undefined && job.cloud_consent === 1);
    if (!consent) fail(412, CLOUD_MESSAGES.CLOUD_CONFIRM_REQUIRED);
    settings.require(uid);
    return { split, consent: 1 };
  }
  const root = resolve(options.root || "data/documents");
  const parser = options.parser || parsePdf;
  const editions = createEditionStore(db, root);
  const publicJob = (j) => {
    const { user_id, fingerprint, ...result } = j;
    const ranges = db
      .prepare(
        "SELECT start_page AS start,end_page AS end FROM document_job_parts WHERE job_id=? ORDER BY start_page",
      )
      .all(j.id);
    const saved =
      j.status === "ready"
        ? j.pages_total
        : db
            .prepare("SELECT count(*) n FROM document_job_pages WHERE job_id=?")
            .get(j.id).n;
    return {
      ...result,
      active_edition: j.doc_id ? editions.info(j.doc_id) : null,
      candidate_edition_id: editions.current(j.id)?.id ?? null,
      rebuilding: !!j.doc_id && j.status !== "ready",
      saved_pages: saved,
      saved_ranges:
        j.status === "ready" ? [{ start: 1, end: j.pages_total }] : ranges,
    };
  };
  function partialPage(uid, id, page) {
    const j = lookup(id, uid);
    if (!Number.isSafeInteger(page) || page < 0 || page > LIMITS.maxPages)
      fail(400, "页码无效");
    const row =
      j.status === "ready"
        ? db
            .prepare(
              "SELECT page_number,body,blocks FROM document_pages WHERE doc_id=? AND page_number=?",
            )
            .get(j.doc_id, page)
        : db
            .prepare(
              "SELECT page_number,body,blocks FROM document_job_pages WHERE job_id=? AND page_number=?",
            )
            .get(id, page);
    if (!row) fail(404, "该页尚未保存，请查看已完成页段");
    return {
      ...row,
      blocks: editions.decorate(
        JSON.parse(row.blocks),
        j.status === "ready"
          ? editions.publication(j.doc_id)
          : editions.current(j.id),
      ),
      schema_version:
        j.status === "ready"
          ? editions.info(j.doc_id).schema_version
          : (editions.current(j.id)?.schema_version ?? 1),
      edition_id:
        (j.status === "ready"
          ? editions.publication(j.doc_id)
          : editions.current(j.id)
        )?.id ?? null,
      incomplete: j.status !== "ready",
    };
  }
  function partialText(uid, id) {
    const j = lookup(id, uid);
    const rows =
      j.status === "ready"
        ? db
            .prepare(
              "SELECT page_number,body FROM document_pages WHERE doc_id=? ORDER BY page_number",
            )
            .all(j.doc_id)
        : db
            .prepare(
              "SELECT page_number,body FROM document_job_pages WHERE job_id=? ORDER BY page_number",
            )
            .all(id);
    if (!rows.length) fail(404, "暂无已保存成果");
    return {
      filename: j.filename + ".partial.txt",
      text: [
        j.filename,
        j.status === "ready"
          ? "完整解析正文"
          : "【阶段成果，非完整教材；缺失页面未收录，尚未进入正式知识库】",
        ...rows.map(
          (p) => `\n--- 原 PDF 第 ${p.page_number} 页 ---\n${p.body}`,
        ),
      ].join("\n"),
    };
  }
  function savePart(id, e, { part, pages, total, assets, schema_version }) {
    if (
      !part ||
      !Number.isSafeInteger(part.start) ||
      !Number.isSafeInteger(part.end) ||
      part.start < 1 ||
      part.end > LIMITS.maxPages ||
      !Array.isArray(pages) ||
      pages.length !== part.end - part.start + 1 ||
      !pages.every(
        (p, i) =>
          p.page_number === part.start + i &&
          typeof p.text === "string" &&
          Array.isArray(p.blocks),
      )
    )
      throw new Error("INVALID_PARSER_RESULT");
    validateEdition({ schema_version, pages, assets }, editions.path(e), {
      startPage: part.start,
      maxCharacters: LIMITS.maxDocumentCharacters,
    });
    transaction(db, () => {
      editions.registerAssets(e, assets);
      const insert = db.prepare(
        "INSERT OR REPLACE INTO document_job_pages VALUES(?,?,?,?)",
      );
      for (const p of pages)
        insert.run(
          id,
          p.page_number,
          cleanDocumentText(p.text),
          JSON.stringify(p.blocks),
        );
      const chars = db
        .prepare(
          "SELECT COALESCE(sum(length(body)),0) n FROM document_job_pages WHERE job_id=?",
        )
        .get(id).n;
      if (chars > LIMITS.maxDocumentCharacters)
        throw new Error("CHARACTER_LIMIT");
      db.prepare(
        "INSERT OR REPLACE INTO document_job_parts VALUES(?,?,?,?,?)",
      ).run(id, part.file, part.start, part.end, clock());
      db.prepare(
        "UPDATE document_jobs SET pages_total=?,updated_at=? WHERE id=?",
      ).run(total, clock(), id);
    });
  }
  let stopped = true,
    timer = null,
    running = null,
    aborter = null,
    ownsRunner = false;
  const runnerId = randomUUID();
  function acquireRunner() {
    if (ownsRunner) return;
    transaction(db, () => {
      const previous = db
        .prepare("SELECT * FROM document_runner_lock WHERE id=1")
        .get();
      if (previous) {
        let alive = previous.host !== hostname(); // Shared network filesystems are not supported.
        if (!alive) {
          try {
            process.kill(previous.pid, 0);
            alive = true;
          } catch (e) {
            alive = e.code !== "ESRCH";
          }
        }
        if (alive) throw new Error("DOCUMENT_RUNNER_ALREADY_ACTIVE");
      }
      db.prepare(
        "INSERT OR REPLACE INTO document_runner_lock VALUES(1,?,?,?)",
      ).run(runnerId, process.pid, hostname());
    });
    ownsRunner = true;
  }
  function releaseRunner() {
    if (ownsRunner)
      db.prepare("DELETE FROM document_runner_lock WHERE id=1 AND owner=?").run(
        runnerId,
      );
    ownsRunner = false;
  }
  const dir = (id) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) fail(404, "任务不存在");
    const path = resolve(root, id);
    if (!path.startsWith(root + sep)) fail(404, "任务不存在");
    return path;
  };
  const input = (j) =>
    join(dir(j.id), "source" + extname(j.filename).toLowerCase());
  const lookup = (id, uid) =>
    db
      .prepare("SELECT * FROM document_jobs WHERE id=? AND user_id=?")
      .get(id, uid) || fail(404, "任务不存在");
  const room = (uid, bytes = 0, exclude = "") => {
    const q = db
      .prepare(
        `SELECT count(*) AS n,COALESCE(sum(size),0) AS bytes,sum(CASE WHEN status IN ${activeStates} THEN 1 ELSE 0 END) AS active FROM document_jobs WHERE user_id=? AND id<>?`,
      )
      .get(uid, exclude);
    const docs = db
      .prepare("SELECT count(*) AS n FROM knowledge WHERE user_id=?")
      .get(uid).n;
    const pending = db
      .prepare(
        "SELECT count(*) AS n FROM document_jobs WHERE user_id=? AND doc_id IS NULL AND id<>?",
      )
      .get(uid, exclude).n;
    const characters = db
      .prepare(
        "SELECT COALESCE(sum(length(body)),0) AS n FROM knowledge WHERE user_id=?",
      )
      .get(uid).n;
    const replacing =
      exclude &&
      db.prepare("SELECT doc_id FROM document_jobs WHERE id=?").get(exclude)
        ?.doc_id;
    if (!replacing && characters >= LIMITS.maxCharacters)
      fail(400, `${quotaMessage}，字符额度已用完`);
    if (!replacing && docs + pending >= LIMITS.maxDocuments)
      fail(400, `${quotaMessage}，请先清理旧任务`);
    if (q.active >= LIMITS.maxActive) fail(429, "每人最多同时进行 3 个任务");
    if (q.bytes + bytes > LIMITS.storageBytes)
      fail(
        400,
        `原文件存储额度为 ${LIMITS.storageBytes / 1024 ** 3}GiB，请先清理资料或任务`,
      );
  };
  function create(uid, body) {
    const name = typeof body.filename === "string" ? body.filename.trim() : "";
    if (!name || name.length > 200 || /[\\/\x00-\x1f]/.test(name))
      fail(400, "文件名不合法");
    const ext = extname(name).toLowerCase();
    const max =
      ext === ".pdf"
        ? LIMITS.maxFileBytes
        : ext === ".docx"
          ? 5 * 1024 * 1024
          : 8 * 1024 * 1024;
    if (![".txt", ".md", ".pdf", ".docx"].includes(ext))
      fail(400, "支持 PDF、TXT、Markdown、DOCX");
    if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > max)
      fail(400, `此类文件上限为 ${max / 1024 / 1024}MiB`);
    if (
      typeof body.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(body.fingerprint)
    )
      fail(400, "缺少文件指纹，请重新选择文件");
    const tier = body.tier || "auto";
    if (!["auto", "ocr"].includes(tier)) fail(400, "解析方式不支持");
    const cloud =
      ext === ".pdf" ? cloudOptions(uid, body) : { split: "auto", consent: 0 };
    const id = randomUUID(),
      t = clock();
    transaction(db, () => {
      room(uid, body.size);
      db.prepare(
        "INSERT INTO document_jobs(id,user_id,filename,size,status,fingerprint,tier,created_at,updated_at,split_policy,cloud_consent) VALUES(?,?,?,?,'uploading',?,?,?,?,?,?)",
      ).run(
        id,
        uid,
        name,
        body.size,
        body.fingerprint,
        tier,
        t,
        t,
        cloud.split,
        cloud.consent,
      );
      mkdirSync(dir(id), { recursive: true });
      closeSync(openSync(input({ id, filename: name }), "wx", 0o600));
    });
    return publicJob(lookup(id, uid));
  }
  function upload(uid, id, offset, buffer) {
    return transaction(db, () => {
      const j = lookup(id, uid);
      if (j.status !== "uploading") fail(409, "任务已结束上传");
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Buffer.isBuffer(buffer) ||
        !buffer.length ||
        buffer.length > LIMITS.chunkBytes ||
        offset + buffer.length > j.size
      )
        fail(400, "分片范围不正确");
      if (offset > j.received) fail(409, "上传位置不一致，请重新获取进度");
      const fd = openSync(input(j), "r+");
      try {
        if (offset < j.received) {
          if (offset + buffer.length > j.received)
            fail(409, "分片重叠，请重新获取进度");
          const old = Buffer.alloc(buffer.length);
          if (
            readSync(fd, old, 0, old.length, offset) !== old.length ||
            !old.equals(buffer)
          )
            fail(409, "同一分片的内容不一致");
          return publicJob(j); // retry of an acknowledged chunk is idempotent
        }
        let written = 0;
        while (written < buffer.length)
          written += writeSync(
            fd,
            buffer,
            written,
            buffer.length - written,
            offset + written,
          );
        fsyncSync(fd); // disk bytes precede durable acknowledgement, never the reverse
      } finally {
        closeSync(fd);
      }
      db.prepare(
        "UPDATE document_jobs SET received=?,updated_at=? WHERE id=?",
      ).run(offset + buffer.length, clock(), id);
      return publicJob(lookup(id, uid));
    });
  }
  function complete(uid, id, body = {}) {
    const j = lookup(id, uid);
    if (["queued", "processing", "ready"].includes(j.status))
      return publicJob(j);
    if (
      j.status !== "uploading" ||
      j.received !== j.size ||
      statSync(input(j)).size !== j.size
    )
      fail(409, "文件尚未完整上传");
    const cloud = isPdfJob(j)
      ? cloudOptions(uid, body, j)
      : { split: j.split_policy, consent: 0 };
    db.prepare(
      "UPDATE document_jobs SET status='queued',stage='queued',updated_at=?,split_policy=?,cloud_consent=? WHERE id=?",
    ).run(clock(), cloud.split, cloud.consent, id);
    kick();
    return publicJob(lookup(id, uid));
  }
  function cancel(uid, id) {
    const j = lookup(id, uid);
    if (j.status === "ready") fail(409, "任务已完成，请删除资料");
    db.prepare(
      "UPDATE document_jobs SET status='cancelled',stage='cancelled',updated_at=? WHERE id=?",
    ).run(clock(), id);
    if (aborter?.id === id) aborter.controller.abort();
    return publicJob(lookup(id, uid));
  }
  function retryTier(j, body) {
    const tier = body.tier ?? j.tier;
    if (!["auto", "ocr"].includes(tier)) fail(400, "解析方式不支持");
    if (!isPdfJob(j) && tier !== j.tier)
      fail(400, "OCR 重试仅用于 PDF 或合成的图片 PDF");
    if (body.fresh !== undefined && typeof body.fresh !== "boolean")
      fail(400, "重试参数无效");
    if (
      isPdfJob(j) &&
      (tier !== j.tier || body.fresh === true) &&
      body.cloudConsent !== true
    )
      fail(412, CLOUD_MESSAGES.CLOUD_CONFIRM_REQUIRED);
    return tier;
  }
  function retry(uid, id, body = {}) {
    const j = lookup(id, uid);
    if (!["failed", "cancelled"].includes(j.status))
      fail(409, "此状态不需要重试");
    if (aborter?.id === id) fail(409, "正在结束上一次解析，请稍后重试");
    const tier = retryTier(j, body);
    const cloud = isPdfJob(j)
      ? cloudOptions(uid, body, j)
      : { split: j.split_policy, consent: 0 };
    room(uid, j.size, id);
    const status = j.received === j.size ? "queued" : "uploading";
    transaction(db, () => {
      if (tier !== j.tier || body.fresh === true) {
        editions.begin(j, true);
        db.prepare(
          "UPDATE document_jobs SET pages_done=0,pages_total=0 WHERE id=?",
        ).run(id);
      }
      db.prepare(
        "UPDATE document_jobs SET status=?,stage=?,error=NULL,error_code=NULL,updated_at=?,split_policy=?,cloud_consent=?,tier=? WHERE id=?",
      ).run(status, status, clock(), cloud.split, cloud.consent, tier, id);
    });
    kick();
    return publicJob(lookup(id, uid));
  }
  function rebuild(uid, id, body = {}) {
    const j = lookup(id, uid);
    if (!j.doc_id || ["uploading", "queued", "processing"].includes(j.status))
      fail(409, "请等待当前任务结束后再完整重解析");
    if (aborter?.id === id) fail(409, "正在结束当前解析，请稍后重试");
    if (
      j.received !== j.size ||
      !existsSync(input(j)) ||
      statSync(input(j)).size !== j.size
    )
      fail(409, "保留的原文件不完整，请重新上传原文件");
    const tier = retryTier(j, body);
    // Rebuild is a new cloud operation, requiring fresh, explicit consent.
    const cloud = isPdfJob(j)
      ? cloudOptions(
          uid,
          { ...body, cloudConsent: body.cloudConsent === true },
          j,
        )
      : { split: j.split_policy, consent: 0 };
    room(uid, j.size, id);
    transaction(db, () => {
      editions.preserveLegacy(j);
      editions.begin(j, true);
      db.prepare(
        "UPDATE document_jobs SET status='queued',stage='queued',pages_done=0,pages_total=0,error=NULL,error_code=NULL,updated_at=?,split_policy=?,cloud_consent=?,tier=? WHERE id=?",
      ).run(clock(), cloud.split, cloud.consent, tier, id);
    });
    kick();
    return publicJob(lookup(id, uid));
  }
  async function remove(uid, id) {
    const j = lookup(id, uid);
    if (aborter?.id === id) {
      cancel(uid, id);
      await running;
    }
    // If deletion fails on disk retain the DB record so cleanup can be retried.
    rmSync(dir(id), { recursive: true, force: true });
    transaction(db, () => {
      if (j.doc_id)
        db.prepare("DELETE FROM knowledge WHERE id=? AND user_id=?").run(
          j.doc_id,
          uid,
        );
      db.prepare("DELETE FROM document_jobs WHERE id=? AND user_id=?").run(
        id,
        uid,
      );
    });
  }
  async function processOne() {
    const j = transaction(db, () => {
      const next = db
        .prepare(
          "SELECT j.* FROM document_jobs j JOIN users u ON u.id=j.user_id WHERE j.status='queued' AND u.disabled=0 ORDER BY j.created_at,j.rowid LIMIT 1",
        )
        .get();
      if (!next) return null;
      db.prepare(
        "UPDATE document_jobs SET status='processing',stage='checking',attempts=attempts+1,updated_at=? WHERE id=?",
      ).run(clock(), next.id);
      return next;
    });
    if (!j) return;
    const controller = new AbortController();
    aborter = { id: j.id, controller };
    const signal = controller.signal;
    const onProgress = (p) => {
      if (signal.aborted) return;
      if (
        !Number.isSafeInteger(p.done) ||
        !Number.isSafeInteger(p.total) ||
        p.done < 0 ||
        p.done > p.total ||
        p.total > LIMITS.maxPages
      )
        return;
      const stage = [
        "preparing",
        "cloud_upload",
        "cloud_queue",
        "cloud_parsing",
        "cloud_download",
        "indexing",
      ].includes(p.stage)
        ? p.stage
        : "cloud_parsing";
      db.prepare(
        "UPDATE document_jobs SET stage=?,pages_done=?,pages_total=?,updated_at=? WHERE id=? AND status='processing'",
      ).run(stage, p.done, p.total, clock(), j.id);
    };
    let edition;
    try {
      edition = transaction(db, () => editions.begin(j));
      const h = createHash("sha256");
      for await (const bytes of createReadStream(input(j), { signal }))
        h.update(bytes);
      const sha256 = h.digest("hex");
      signal.throwIfAborted();
      if (sha256 !== j.fingerprint) throw new Error("CHECKSUM_MISMATCH");
      let result;
      if (extname(j.filename).toLowerCase() === ".pdf") {
        if (!j.cloud_consent) throw new Error("CLOUD_CONFIRM_REQUIRED");
        const token = settings.token(j.user_id);
        result = await parser({
          token,
          cloudConsent: j.cloud_consent === 1,
          splitPolicy: j.split_policy,
          input: input(j),
          output: editions.path(edition),
          sha256,
          tier: j.tier,
          signal,
          onProgress,
          onPart: (part) => {
            signal.throwIfAborted();
            savePart(j.id, edition, part);
          },
          maxPages: LIMITS.maxPages,
          maxCharacters: LIMITS.maxDocumentCharacters,
        });
      } else {
        const bytes = readFileSync(input(j));
        result =
          extname(j.filename).toLowerCase() === ".docx"
            ? await parseDocx(bytes, editions.path(edition))
            : parsePlainText(
                new TextDecoder("utf-8", { fatal: true }).decode(bytes),
              );
      }
      signal.throwIfAborted();
      if (
        !result ||
        typeof result.parser !== "string" ||
        !result.parser.length ||
        result.parser.length > 120 ||
        !Array.isArray(result.pages) ||
        !result.pages.length ||
        result.pages.length > LIMITS.maxPages
      )
        throw new Error("INVALID_PARSER_RESULT");
      const isPdf = extname(j.filename).toLowerCase() === ".pdf";
      if (!isPdf && result.pages.length !== 1)
        throw new Error("INVALID_PARSER_RESULT");
      let characters = 0;
      for (const [index, p] of result.pages.entries()) {
        if (
          !p ||
          p.page_number !== (isPdf ? index + 1 : 0) ||
          typeof p.text !== "string" ||
          (p.blocks !== undefined && !Array.isArray(p.blocks))
        )
          throw new Error("INVALID_PARSER_RESULT");
        p.text = cleanDocumentText(p.text);
        characters += p.text.length;
        if (characters > LIMITS.maxDocumentCharacters)
          throw new Error("CHARACTER_LIMIT");
      }
      const body = result.pages
        .map((p) => p.text.trim())
        .filter(Boolean)
        .join("\n\n");
      if (body.length > LIMITS.maxDocumentCharacters)
        throw new Error("CHARACTER_LIMIT");
      if (body.length < 10 && !result.assets?.length)
        throw new Error("NO_TEXT");
      const manifestHash = editions.seal(edition, j, result);
      transaction(db, () => {
        if (lookup(j.id, j.user_id).status !== "processing") return;
        if (
          db.prepare("SELECT disabled FROM users WHERE id=?").get(j.user_id)
            ?.disabled !== 0
        ) {
          db.prepare(
            "UPDATE document_jobs SET status='cancelled',stage='cancelled',updated_at=? WHERE id=?",
          ).run(clock(), j.id);
          return;
        }
        const quota = db
          .prepare(
            "SELECT count(*) AS n,COALESCE(sum(length(body)),0) AS size FROM knowledge WHERE user_id=? AND id<>?",
          )
          .get(j.user_id, j.doc_id || "");
        if (
          quota.n >= LIMITS.maxDocuments ||
          quota.size + body.length > LIMITS.maxCharacters
        )
          throw new Error("LIBRARY_QUOTA");
        const id = j.doc_id || randomUUID();
        if (j.doc_id) {
          editions.preserveLegacy(j);
          db.prepare(
            "UPDATE knowledge SET body=? WHERE id=? AND user_id=?",
          ).run(body, id, j.user_id);
          db.prepare("DELETE FROM document_pages WHERE doc_id=?").run(id);
          db.prepare("DELETE FROM chunks WHERE doc_id=?").run(id);
          db.prepare("DELETE FROM document_files WHERE doc_id=?").run(id);
        } else
          db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(
            id,
            j.user_id,
            j.filename,
            body,
            clock(),
          );
        editions.registerAssets(edition, result.assets);
        db.prepare(
          "UPDATE document_editions SET status='ready',manifest_sha256=?,published_at=? WHERE id=?",
        ).run(manifestHash, clock(), edition.id);
        db.prepare(
          "INSERT INTO document_publications VALUES(?,?) ON CONFLICT(doc_id) DO UPDATE SET edition_id=excluded.edition_id",
        ).run(id, edition.id);
        db.prepare("INSERT INTO document_files VALUES(?,?,?,?,?,?,?)").run(
          id,
          j.id,
          j.filename,
          j.size,
          sha256,
          result.parser,
          result.pages.filter((p) => p.page_number > 0).length,
        );
        // Full publication remains atomic; previews never masquerade as a complete book.
        db.prepare("DELETE FROM document_job_pages WHERE job_id=?").run(j.id);
        db.prepare("DELETE FROM document_job_parts WHERE job_id=?").run(j.id);
        let ordinal = 0;
        for (const p of result.pages) {
          const blocks = Array.isArray(p.blocks) ? p.blocks : [];
          db.prepare("INSERT INTO document_pages VALUES(?,?,?,?)").run(
            id,
            p.page_number,
            p.text,
            JSON.stringify(blocks),
          );
          for (const content of chunksOf(p.text)) {
            if (!content.trim()) continue;
            const chunk = randomUUID();
            db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)").run(
              chunk,
              id,
              j.user_id,
              ordinal++,
              content,
            );
            db.prepare("INSERT INTO chunk_locations VALUES(?,?,?)").run(
              chunk,
              p.page_number,
              null,
            );
          }
        }
        db.prepare(
          "UPDATE document_jobs SET status='ready',stage='ready',doc_id=?,pages_done=?,pages_total=?,error=NULL,error_code=NULL,updated_at=? WHERE id=?",
        ).run(
          id,
          isPdf ? result.pages.length : 0,
          isPdf ? result.pages.length : 0,
          clock(),
          j.id,
        );
      });
    } catch (error) {
      if (edition)
        db.prepare(
          "UPDATE document_editions SET status='failed' WHERE id=? AND status='building'",
        ).run(edition.id);
      const messages = {
        MISSING_IMAGE_ASSET:
          "完整结果中缺少图片资产；未发布不完整图文版本，旧版和已完成分段保留。",
        INVALID_IMAGE_ASSET:
          "图片资产完整性校验失败；请重试此版本，已保存的完整成果包仍保留。",
        UNSUPPORTED_IMAGE_FORMAT:
          "文档含暂未支持的图片格式（支持 PNG/JPEG/GIF/WebP）；请将原文转为 PDF 后完整解析。",
        UNSUPPORTED_WORD_MATH:
          "Word 含暂未支持的公式结构；请将原文转为 PDF 后交给 MinerU 完整解析。",
        EXTERNAL_IMAGE_REFERENCE:
          "Word 引用了文件外部图片；请先将图片嵌入原文，或导出包含图片的 PDF。",
        CHECKSUM_MISMATCH: "文件完整性校验失败，请删除任务后重新上传。",
        ...CLOUD_MESSAGES,
        PAGE_LIMIT: "PDF 页数超过 1000 页，请拆分。",
        CHARACTER_LIMIT: `有效正文超过本站单文件 ${LIMITS.maxDocumentCharacters / 10000} 万字符上限；自动拆分不扩充知识库额度。`,
        LIBRARY_QUOTA: `知识库额度不足：${quotaMessage}。`,
        NO_TEXT: "云端结果未识别到足够正文，请检查文件内容后重试。",
        INVALID_PARSER_RESULT:
          "解析结果格式校验未通过；已完成分段仍可查看与导出。",
        UNSUPPORTED_PARSER_BLOCK:
          "云端返回了尚未支持的内容块；原始结果已保留，已完成分段仍可查看。",
      };
      const code =
        error.code && messages[error.code]
          ? error.code
          : messages[error.message]
            ? error.message
            : "PARSE_FAILED";
      if (!signal.aborted)
        db.prepare(
          "UPDATE document_jobs SET status='failed',stage='failed',error_code=?,error=?,updated_at=? WHERE id=? AND status='processing'",
        ).run(
          code,
          messages[code] || "文件解析失败，请检查文件完整性后重试。",
          clock(),
          j.id,
        );
    } finally {
      aborter = null;
    }
  }
  function kick() {
    if (stopped || running) return;
    running = processOne()
      .catch(() => {
        // Database/runner failures are operational errors; never log source text or credentials.
        console.error("DOCUMENT_RUNNER_FAILURE");
      })
      .finally(() => {
        running = null;
      });
  }
  return {
    root,
    settings,
    editions,
    rebuild,
    limits: LIMITS,
    create,
    upload,
    complete,
    cancel,
    retry,
    remove,
    input,
    partialPage,
    partialText,
    cancelForUser(uid) {
      for (const job of db
        .prepare(
          `SELECT id FROM document_jobs WHERE user_id=? AND status IN ${activeStates}`,
        )
        .all(uid))
        cancel(uid, job.id);
    },
    get: (uid, id) => publicJob(lookup(id, uid)),
    list: (uid) =>
      db
        .prepare(
          "SELECT * FROM document_jobs WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100",
        )
        .all(uid)
        .map(publicJob),
    match: (uid, id, fingerprint) => {
      const j = lookup(id, uid);
      if (j.fingerprint !== fingerprint) fail(409, "所选文件与原任务不一致");
      return publicJob(j);
    },
    original: (uid, doc) => {
      const j = db
        .prepare(
          "SELECT j.* FROM document_jobs j JOIN knowledge k ON k.id=j.doc_id WHERE j.doc_id=? AND j.user_id=? AND k.user_id=?",
        )
        .get(doc, uid, uid);
      if (!j || !existsSync(input(j))) fail(404, "原文件不存在");
      return { path: input(j), filename: j.filename };
    },
    async drain() {
      acquireRunner();
      if (running) await running;
      else {
        running = processOne().finally(() => {
          running = null;
        });
        await running;
      }
    },
    start() {
      if (!stopped) return;
      acquireRunner();
      stopped = false;
      db.prepare(
        "UPDATE document_jobs SET status='queued',stage='recovered',updated_at=? WHERE status='processing'",
      ).run(clock());
      db.prepare(
        "UPDATE document_jobs SET status='failed',stage='failed',error_code='CLOUD_CONFIRM_REQUIRED',error=?,updated_at=? WHERE status='queued' AND lower(filename) LIKE '%.pdf' AND cloud_consent=0",
      ).run(CLOUD_MESSAGES.CLOUD_CONFIRM_REQUIRED, clock());
      timer = setInterval(kick, 1000);
      timer.unref();
      kick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      const active = aborter;
      if (active) active.controller.abort();
      try {
        if (running) await running;
        if (active)
          db.prepare(
            "UPDATE document_jobs SET status='queued',stage='recovered',updated_at=? WHERE id=? AND status='processing'",
          ).run(clock(), active.id);
      } finally {
        releaseRunner();
      }
    },
  };
}
