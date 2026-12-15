import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument } from "pdf-lib";
import { createApp } from "../../server/app.mjs";
import { hash } from "../../server/security.mjs";

export const videoSegments = [
  { id: "s1", start: 2.25, end: 6.5, text: "采样决定空间分辨率。" },
  { id: "s2", start: 12, end: 17.75, text: "提高采样频率可以保留更多空间细节。" },
  { id: "s3", start: 35, end: 41, text: "量化决定灰度级数。" },
];
export const textbookText = "采样决定空间分辨率。提高采样频率可以保留更多空间细节。采样不足会丢失图像细节。";
export const isolatedModel = { base_url: "https://model.invalid/v1", model: "synthetic-link-acceptance", protocol: "chat", api_key: "not-a-real-model-key" };
export const ok = (response, status = 200) => {
  assert.equal(response.status, status, JSON.stringify(response.data));
  return response.data;
};
export const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
export async function eventually(check, message = "isolated operation did not settle") {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await check();
    if (value) return value;
    await delay(10);
  }
  throw new Error(message);
}
export function modelAnswer(input) {
  return {
    candidates: [{
      source_index: input.sources[0].source_index,
      video_quotes: input.segments.map((segment) => ({ segment_id: segment.id, quote: segment.text })),
      textbook_quote: input.sources[0].content,
      relation: "supports",
      explanation: "合成模型建议：两侧摘录均提到采样与空间分辨率，需要人工核对。",
    }],
    uncertainty: "仅核验来源，不代表真实模型语义质量或学生掌握程度。",
  };
}

// Every path, key and service belongs to this disposable fixture, never the user's runtime.
export async function textbookLinksFixture(t, { distPath, enableModel = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "video-textbook-links-"));
  const state = { calls: [], hook: null, parserText: textbookText, transcriptions: 0 };
  const sessions = new Map();
  const users = Object.fromEntries(["alice", "bob", "admin"].map((name) => [name, randomUUID()]));
  let sys, server, closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (sys) await Promise.all([sys.videos.stop(), sys.documents.stop(), sys.vectors.stop()]);
    } finally {
      try {
        if (server?.listening) {
          server.closeAllConnections();
          await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
      } finally {
        try { sys?.db.close(); }
        finally { rmSync(dir, { recursive: true, force: true }); }
      }
    }
  };
  t?.after(close);
  try {
    const origins = ["http://localhost:3200"];
    sys = createApp({
      dbPath: join(dir, "study.db"), documentsDir: join(dir, "documents"), videoDir: join(dir, "videos"),
      distPath: distPath || join(dir, "no-static-build"), masterKey: randomBytes(32), origins,
      registrationOpen: true, vectorConfig: { enabled: false },
      videoTranscriber: {
        status: async () => ({ ready: false, missing: ["disabled in isolated fixture"] }),
        transcribe: async () => { state.transcriptions++; throw new Error("real transcription is forbidden"); },
      },
      documentParser: async () => ({
        schema_version: 2, parser: "synthetic-no-network", assets: [],
        pages: [{ page_number: 1, text: state.parserText, blocks: [{ id: "p1-b1", type: "text", text: state.parserText }] }],
      }),
      relayRequest: async (_settings, _path, body, options) => {
        assert.match(body.messages[0].content, /阶段 video-textbook-links/);
        const call = { input: JSON.parse(body.messages.at(-1).content), signal: options.signal };
        state.calls.push(call);
        const output = (await state.hook?.(call)) ?? modelAnswer(call.input);
        return { choices: [{ message: { content: typeof output === "string" ? output : JSON.stringify(output) }, finish_reason: "stop" }], usage: { prompt_tokens: 80, completion_tokens: 60 } };
      },
    });
    for (const [name, uid] of Object.entries(users)) {
      const token = randomBytes(32).toString("hex");
      sys.db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(uid, `${name}@fixture.invalid`, name, "not-a-login", name === "admin" ? "admin" : "user", new Date().toISOString());
      sys.db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(hash(token), uid, Date.now() + 3600000);
      sessions.set(name, token);
    }
    server = sys.app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    const base = `http://127.0.0.1:${server.address().port}`;
    origins.push(base);
    const request = async (path, method = "GET", body, who = "alice", headers = {}, options = {}) => {
      const binary = Buffer.isBuffer(body);
      const response = await fetch(base + "/api" + path, {
        ...options, method,
        headers: { Cookie: `study_session=${sessions.get(who) || "missing"}`, "X-Study-CSRF": "1", "Content-Type": binary ? "application/octet-stream" : "application/json", Origin: base, ...headers },
        ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
      });
      return { status: response.status, headers: response.headers, data: response.headers.get("content-type")?.includes("application/json") ? await response.json() : Buffer.from(await response.arrayBuffer()) };
    };
    if (enableModel) ok(await request("/ai/settings", "PUT", isolatedModel));
    function book(who = "alice", { text = textbookText, title = "合成教材：采样与空间分辨率", page = 1 } = {}) {
      const id = randomUUID(), chunk = randomUUID(), uid = users[who];
      sys.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(id, uid, title, text, new Date().toISOString());
      sys.db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)").run(chunk, id, uid, 0, text);
      if (page !== null) {
        sys.db.prepare("INSERT INTO document_pages VALUES(?,?,?,?)").run(id, page, text, "[]");
        sys.db.prepare("INSERT INTO chunk_locations VALUES(?,?,?)").run(chunk, page, null);
      }
      return { id, chunk, text, title, page };
    }
    async function video(who = "alice") {
      const job = ok(await request("/video-notes", "POST", {
        kind: "subtitles", title: "合成视频：采样与量化",
        subtitles: "1\n00:00:02,250 --> 00:00:06,500\n采样决定空间分辨率。",
      }, who), 201);
      const sections = [
        { id: "n1", heading: "采样与空间分辨率", content: "采样决定空间分辨率。提高采样频率可以保留更多空间细节。", segment_ids: ["s1", "s2"], ranges: [{ start: 2.25, end: 6.5, segment_ids: ["s1"] }, { start: 12, end: 17.75, segment_ids: ["s2"] }] },
        { id: "n2", heading: "量化与灰度级数", content: "量化决定灰度级数。", segment_ids: ["s3"], ranges: [{ start: 35, end: 41, segment_ids: ["s3"] }] },
      ];
      sys.db.prepare("UPDATE video_notes SET status='completed',progress=100,segments=?,result=? WHERE id=?").run(JSON.stringify(videoSegments), JSON.stringify({ summary: "合成测试：不代表真实 AI 笔记质量。", sections, points: [], model: isolatedModel.model, modelCalls: 0 }), job.id);
      return ok(await request(`/video-notes/${job.id}`, "GET", undefined, who));
    }
    async function publishedBook() {
      sys.documents.settings.save(users.alice, "synthetic-parser-no-network");
      const pdf = await PDFDocument.create();
      pdf.addPage([300, 400]).drawText("SYNTHETIC SAMPLING TEXTBOOK");
      const bytes = Buffer.from(await pdf.save());
      const job = ok(await request("/document-jobs", "POST", { filename: "合成采样教材.pdf", size: bytes.length, fingerprint: createHash("sha256").update(bytes).digest("hex"), cloudConsent: true }), 201);
      ok(await request(`/document-jobs/${job.id}/content?offset=0`, "PUT", bytes));
      ok(await request(`/document-jobs/${job.id}/complete`, "POST", {}));
      await sys.documents.drain();
      const done = ok(await request(`/document-jobs/${job.id}`));
      assert.equal(done.status, "ready", JSON.stringify(done));
      return { id: done.doc_id, job: job.id, edition: done.active_edition.edition_id, text: state.parserText };
    }
    const body = (video, book, extra = {}) => ({ request_id: randomUUID(), section_id: video.result.sections[0].id, document_id: book.id, ai_consent: true, ...extra });
    return { ...sys, dir, state, users, base, server, request, book, video, publishedBook, body, close };
  } catch (error) {
    await close();
    throw error;
  }
}
