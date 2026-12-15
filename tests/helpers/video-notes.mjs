import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { createApp } from "../../server/app.mjs";
import { hash } from "../../server/security.mjs";
export const srt =
  "1\n00:00:02,250 --> 00:00:06,500\n采样决定空间分辨率。\n\n2\n00:00:12,000 --> 00:00:17,750\n量化决定灰度级数。\n\n3\n00:00:35,000 --> 00:00:41,000\n位深为八位时有二百五十六个灰度级。\n";
export const sampleSegments = [
  { start: 2.25, end: 6.5, text: "采样决定空间分辨率。" },
  { start: 12, end: 17.75, text: "量化决定灰度级数。" },
  { start: 35, end: 41, text: "位深为八位时有二百五十六个灰度级。" },
];
export const modelSettings = {
  base_url: "https://example.com/v1",
  model: "video-test-fixture",
  protocol: "chat",
  api_key: "synthetic-not-real",
};
export function fakeAnswer(messages) {
  const input = JSON.parse(messages.at(-1).content),
    stage = messages[0].content.includes("阶段 video-notes")
      ? "notes"
      : "highlights";
  return stage === "notes"
    ? {
        summary: "合成测试：理解采样与量化的区别。",
        sections: input.segments.map((s) => ({
          heading: s.text.slice(0, 18),
          content: s.text,
          segment_ids: [s.id],
        })),
      }
    : {
        points: input.notes.sections.map((section) => ({
          title: section.heading,
          explanation: section.content,
          importance: "core",
          section_id: section.id,
          segment_ids: section.segment_ids,
          quote: input.segments.find((s) => s.id === section.segment_ids[0])
            .text,
          review_question: "请解释这一概念。",
          start: 9999,
          end: 99999,
        })),
      };
}
export async function videoFixture(t, opts = {}) {
  const root = resolve("artifacts/video-notes-20261012/tests");
  mkdirSync(root, { recursive: true });
  const dir = opts.dir || mkdtempSync(join(root, "api-")),
    state = { calls: [], transcriptions: 0, hook: null, transcribeHook: null };
  const transcriber = opts.transcriber || {
    status: async () => ({
      ready: true,
      missing: [],
      engine: "synthetic-test-transcriber",
    }),
    transcribe: async (input, hooks) => {
      state.transcriptions++;
      return (
        (await state.transcribeHook?.(input, hooks)) || {
          segments: sampleSegments,
          engine: "synthetic-test-transcriber",
        }
      );
    },
  };
  const sys = createApp({
    dbPath: join(dir, "study.db"),
    documentsDir: join(dir, "documents"),
    masterKey: opts.masterKey || randomBytes(32),
    origins: ["http://localhost:3200"],
    videoTranscriber: transcriber,
    distPath: opts.distPath,
    relayRequest: async (_settings, _path, body, options) => {
      const messages = body.messages,
        stage = messages[0].content.includes("阶段 video-notes")
          ? "notes"
          : "highlights",
        call = { stage, messages, signal: options.signal };
      state.calls.push(call);
      const output = (await state.hook?.(call)) ?? fakeAnswer(messages);
      return {
        choices: [
          {
            message: {
              content:
                typeof output === "string" ? output : JSON.stringify(output),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 80 },
      };
    },
  });
  for (const uid of ["alice", "bob"]) {
    sys.db
      .prepare("INSERT OR IGNORE INTO users VALUES(?,?,?,?,?,0,?)")
      .run(
        uid,
        uid + "@fixture.invalid",
        uid,
        "not-a-login",
        "user",
        "fixture",
      );
    sys.db
      .prepare("INSERT OR REPLACE INTO sessions VALUES(?,?,?)")
      .run(hash(uid), uid, Date.now() + 3600000);
  }
  const server = sys.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await Promise.all([
      sys.videos.stop(),
      sys.documents.stop(),
      sys.vectors.stop(),
    ]);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    sys.db.close();
  };
  t?.after(close);
  const request = async (
    path,
    method = "GET",
    body,
    uid = "alice",
    headers = {},
  ) => {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(base + "/api" + path, {
      method,
      headers: {
        Cookie: `study_session=${uid}`,
        "X-Study-CSRF": "1",
        "Content-Type": binary
          ? "application/octet-stream"
          : "application/json",
        Origin: "http://localhost:3200",
        ...headers,
      },
      body:
        body === undefined ? undefined : binary ? body : JSON.stringify(body),
    });
    return {
      status: response.status,
      headers: response.headers,
      data: response.headers.get("content-type")?.includes("application/json")
        ? await response.json()
        : Buffer.from(await response.arrayBuffer()),
    };
  };
  const enable = (uid) => request("/ai/settings", "PUT", modelSettings, uid);
  const create = async (extra = {}) => {
    const r = await request("/video-notes", "POST", {
      kind: "subtitles",
      title: "合成测试：采样与量化",
      subtitles: srt,
      ...extra,
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r));
    return r.data;
  };
  const until = async (id, status = "completed") => {
    for (let i = 0; i < 200; i++) {
      const r = await request(`/video-notes/${id}`);
      if (
        typeof status === "function" ? status(r.data) : r.data.status === status
      )
        return r.data;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("Task timeout");
  };
  return {
    ...sys,
    state,
    dir,
    base,
    server,
    request,
    enable,
    create,
    until,
    close,
  };
}
