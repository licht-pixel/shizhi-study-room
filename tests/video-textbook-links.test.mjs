import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDatabase } from "../server/db.mjs";
import { createAiConcurrency } from "../server/ai-concurrency.mjs";
import { HttpError } from "../server/security.mjs";
import { VIDEO_TEXTBOOK_LIMITS, parseVideoTextbookResponse, videoTextbookInput, videoTextbookReviewInput, createVideoTextbookLinkService } from "../server/video/textbook-links.mjs";

const segments = [
  { id: "s1", start: 2.25, end: 6.5, text: "采样决定空间分辨率。" },
  { id: "s2", start: 12, end: 17.75, text: "量化决定灰度级数。" },
];
const sources = [{ source_index: 1, chunk_id: "c1", doc_id: "book", title: "数字图像教材", edition_id: null, page_number: 3, content: "采样决定空间分辨率。量化决定灰度级数。" }];
const response = () => ({ candidates: [{ source_index: 1, video_quotes: [{ segment_id: "s1", quote: "采样决定空间分辨率。" }], textbook_quote: "采样决定空间分辨率。", relation: "supports", explanation: "两侧原文均涉及采样与空间分辨率的关系。" }], uncertainty: "仅核对本次提供的教材片段，未排除上下文条件差异。" });
const parse = value => parseVideoTextbookResponse(typeof value === "string" ? value : JSON.stringify(value), { sources, segments });
const status = code => error => error.status === code;
const generation = (extra = {}) => ({ request_id: randomUUID(), section_id: "section", document_id: "book", ai_consent: true, ...extra });
const reviewInput = (link, extra = {}) => ({ request_id: randomUUID(), version: link.version, candidate_id: link.candidates[0].id, review: "confirmed", ...extra });

function fixture(t) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE chunk_locations(chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,page_number INTEGER NOT NULL,block_id TEXT);
    CREATE TABLE document_pages(doc_id TEXT REFERENCES knowledge(id) ON DELETE CASCADE,page_number INTEGER,body TEXT,blocks TEXT DEFAULT '[]',PRIMARY KEY(doc_id,page_number));
    CREATE TABLE video_notes(id TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id) ON DELETE CASCADE,status TEXT,segments TEXT,result TEXT,title TEXT);`);
  for (const uid of ["alice", "bob"]) db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(uid, `${uid}@fixture.invalid`, uid, "not-a-password", "user", "fixture");
  const section = { id: "section", heading: "采样与量化", content: "比较空间分辨率与灰度级数。", segment_ids: ["s1", "s2"] };
  db.prepare("INSERT INTO video_notes VALUES(?,?,?,?,?,?)").run("video", "alice", "completed", JSON.stringify(segments), JSON.stringify({ sections: [section] }), "合成视频");
  for (const [id, uid] of [["book", "alice"], ["other", "alice"], ["secret", "bob"]]) {
    db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(id, uid, "数字图像教材", sources[0].content, "fixture");
    db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)").run(id === "book" ? "c1" : `${id}-c`, id, uid, 0, sources[0].content);
  }
  db.prepare("INSERT INTO chunk_locations VALUES(?,?,?)").run("c1", 3, null);
  db.prepare("INSERT INTO document_pages(doc_id,page_number,body) VALUES(?,?,?)").run("book", 3, sources[0].content);
  const state = { calls: 0, searches: 0, settings: 0, edition: null, answer: null, search: null, messages: null, options: null };
  const videos = { get(uid, id) {
    const row = db.prepare("SELECT * FROM video_notes WHERE user_id=? AND id=?").get(uid, id);
    if (!row) throw new HttpError(404, "not found");
    return { ...row, segments: JSON.parse(row.segments), result: JSON.parse(row.result) };
  } };
  const pendingAI = createAiConcurrency();
  const service = createVideoTextbookLinkService({ db, now: () => "2026-10-15T12:00:00.000Z", videos, pendingAI,
    documents: { editions: { publication: () => state.edition, related: (_uid, rows) => rows.map(row => ({ ...row, page_number: 99999, citation_url: "https://untrusted.invalid" })) } },
    vectors: { search: async (...args) => { state.searches++; state.searchArgs = args; return state.search ? state.search(...args) : { sources: [{ ...sources[0], page: 888, edition_id: "forged", citation_url: "https://untrusted.invalid" }] }; } },
    settingsFor: () => { state.settings++; return { model: "fixture-only" }; },
    runLearningModel: async (_uid, _settings, messages, options) => {
      state.calls++; state.messages = messages; state.options = options;
      const answer = state.answer ? await state.answer() : response();
      return { text: typeof answer === "string" ? answer : JSON.stringify(answer) };
    },
  });
  const counts = () => ({ links: db.prepare("SELECT count(*) n FROM video_textbook_links").get().n, requests: db.prepare("SELECT count(*) n FROM video_textbook_requests").get().n });
  const changeVideo = update => {
    const video = videos.get("alice", "video"); update(video);
    db.prepare("UPDATE video_notes SET status=?,segments=?,result=?,title=? WHERE id='video'").run(video.status, JSON.stringify(video.segments), JSON.stringify(video.result), video.title);
  };
  return { db, service, state, counts, changeVideo, pendingAI };
}

function gate() {
  let enter, finish;
  const entered = new Promise(resolve => { enter = resolve; });
  const waiting = new Promise(resolve => { finish = resolve; });
  return { entered, finish, hold: async () => { enter(); await waiting; return response(); } };
}

test("parser derives times and citation metadata only from verified snapshots", () => {
  const answer = response();
  answer.candidates[0].video_quotes = [{ segment_id: "s2", quote: "量化决定灰度级数。" }, ...answer.candidates[0].video_quotes];
  const parsed = parse(answer), candidate = parsed.candidates[0];
  assert.deepEqual(candidate.ranges, [{ start: 2.25, end: 6.5, segment_ids: ["s1"] }, { start: 12, end: 17.75, segment_ids: ["s2"] }]);
  assert.equal(candidate.review, "unreviewed");
  assert.deepEqual(candidate.citation, { doc_id: "book", title: "数字图像教材", edition_id: null, page_number: 3, chunk_id: "c1", quote: "采样决定空间分辨率。" });
  assert.equal(candidate.id, undefined);
});

test("parser accepts bounded no-match, all suggestion relations, and unpaged text", () => {
  assert.equal(parse({ candidates: [], uncertainty: "此检索范围内未找到直接依据。" }).candidates.length, 0);
  for (const relation of ["supports", "complements", "potential_conflict"]) {
    const answer = response(); answer.candidates[0].relation = relation;
    const unpaged = sources.map(({ page_number, ...source }) => source);
    const candidate = parseVideoTextbookResponse(JSON.stringify(answer), { sources: unpaged, segments }).candidates[0];
    assert.equal(candidate.relation, relation); assert.equal(Object.hasOwn(candidate.citation, "page_number"), false);
  }
});

test("parser rejects unknown fields, fake IDs, imprecise quotes, duplicated evidence and confidence", async t => {
  const cases = {
    "unknown top-level key": value => { value.confidence = 0.99; },
    "invented model timestamp": value => { value.candidates[0].start = 1; },
    "invented model page": value => { value.candidates[0].page_number = 999; },
    "invented model URL": value => { value.candidates[0].url = "https://untrusted.invalid"; },
    "unknown quote field": value => { value.candidates[0].video_quotes[0].end = 999; },
    "unknown source": value => { value.candidates[0].source_index = 2; },
    "negative source": value => { value.candidates[0].source_index = -1; },
    "string source": value => { value.candidates[0].source_index = "1"; },
    "outside section ID": value => { value.candidates[0].video_quotes[0].segment_id = "foreign"; },
    "false video quote": value => { value.candidates[0].video_quotes[0].quote = "量化决定灰度级数。"; },
    "false textbook quote": value => { value.candidates[0].textbook_quote = "教材没有这个说法"; },
    "normalized but inexact quote": value => { value.candidates[0].textbook_quote = "采样 决定空间分辨率。"; },
    "empty quote": value => { value.candidates[0].textbook_quote = " "; },
    "missing video evidence": value => { value.candidates[0].video_quotes = []; },
    "duplicate evidence": value => { value.candidates[0].video_quotes.push(value.candidates[0].video_quotes[0]); },
    "duplicate candidates": value => { value.candidates.push(structuredClone(value.candidates[0])); },
    "unsupported relation": value => { value.candidates[0].relation = "certified"; },
    "overlong explanation": value => { value.candidates[0].explanation = "x".repeat(VIDEO_TEXTBOOK_LIMITS.maxExplanationChars + 1); },
    "overlong uncertainty": value => { value.uncertainty = "x".repeat(VIDEO_TEXTBOOK_LIMITS.maxUncertaintyChars + 1); },
    "too many candidates": value => { value.candidates = Array(4).fill(value.candidates[0]); },
  };
  for (const [name, mutate] of Object.entries(cases)) await t.test(name, () => {
    const value = response(); mutate(value); assert.throws(() => parse(value), status(502));
  });
  for (const raw of ["not-json", "null", "[]", "```json\n{}\n```", "x".repeat(VIDEO_TEXTBOOK_LIMITS.maxModelChars + 1)]) assert.throws(() => parse(raw), status(502));
});

test("input requires explicit consent and only server-owned source selection", () => {
  assert.deepEqual(videoTextbookInput(generation({ request_id: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" })).request_id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  for (const patch of [{ ai_consent: false }, { ai_consent: "true" }, { request_id: "bad" }, { document_id: ["book"] }, { section_id: "" }, { candidates: [] }, { url: "https://untrusted.invalid" }]) assert.throws(() => videoTextbookInput(generation(patch)), status(400));
  const review = { request_id: randomUUID(), version: 1, candidate_id: "candidate", review: "confirmed" };
  assert.deepEqual(videoTextbookReviewInput(review), review);
  for (const patch of [{ version: 0 }, { version: 1.5 }, { review: "certified" }, { quote: "replace" }]) assert.throws(() => videoTextbookReviewInput({ ...review, ...patch }), status(400));
});

test("generation stores trusted snapshots, bounded model request, and owner-scoped replay", async t => {
  const f = fixture(t), input = generation(), link = await f.service.generate("alice", "video", input);
  assert.equal(link.status, "matched"); assert.equal(link.assessment_origin, "model"); assert.equal(link.version, 1);
  assert.equal(link.candidates[0].citation.page_number, 3); assert.equal(link.candidates[0].citation.edition_id, null);
  assert.equal(link.source_status, "current"); assert.match(link.candidates[0].explanation, /模型建议/);
  assert.deepEqual(f.counts(), { links: 1, requests: 1 });
  assert.deepEqual(f.state.searchArgs.slice(2), [6, { mode: "single", documentIds: ["book"] }]);
  const prompt = JSON.parse(f.state.messages.at(-1).content);
  assert.equal(prompt.sources[0].page_number, 3); assert.equal(prompt.sources[0].citation_url, undefined);
  assert.match(f.state.messages[0].content, /不可信材料/);
  assert.equal(f.state.options.stage, "video-textbook-links"); assert.equal(f.state.options.maxOutputTokens, 4000);
  const saved = JSON.parse(f.db.prepare("SELECT snapshot FROM video_textbook_links").get().snapshot);
  assert.deepEqual(saved.segments, segments); assert.equal(saved.chunks[0].content, sources[0].content);
  const replay = await f.service.generate("alice", "video", input);
  assert.equal(replay.id, link.id); assert.equal(replay.replayed, true); assert.equal(f.state.calls, 1);
  await assert.rejects(f.service.generate("alice", "video", { ...input, document_id: "other" }), status(409));
  await assert.rejects(f.service.generate("bob", "video", input), status(404));
  assert.equal(f.service.list("alice", "video").items.length, 1); assert.equal(f.state.calls, 1);
});

test("review is optimistic, idempotent, owner-scoped and never model assessed", async t => {
  const f = fixture(t), input = generation(), link = await f.service.generate("alice", "video", input);
  const body = reviewInput(link), reviewed = f.service.review("alice", "video", link.id, body);
  assert.equal(reviewed.version, 2); assert.equal(reviewed.candidates[0].review, "confirmed");
  assert.equal(f.service.review("alice", "video", link.id, body).replayed, true);
  assert.equal(f.state.calls, 1); assert.deepEqual(f.counts(), { links: 1, requests: 2 });
  assert.throws(() => f.service.review("alice", "video", link.id, { ...body, review: "rejected" }), status(409));
  assert.throws(() => f.service.review("alice", "video", link.id, { ...body, request_id: randomUUID() }), status(409));
  assert.throws(() => f.service.review("bob", "video", link.id, body), status(404));
  assert.throws(() => f.service.review("alice", "video", link.id, reviewInput(reviewed, { candidate_id: "unknown" })), status(404));
  assert.throws(() => f.service.review("alice", "video", link.id, reviewInput(reviewed, { request_id: input.request_id })), status(409));
  const undone = f.service.review("alice", "video", link.id, reviewInput(reviewed, { review: "unreviewed" }));
  assert.equal(undone.version, 3); assert.equal(undone.candidates[0].review, "unreviewed");
});

test("zero retrieval skips AI; explicit model no-match remains a scoped model observation", async t => {
  const f = fixture(t); f.state.search = () => ({ sources: [] });
  const link = await f.service.generate("alice", "video", generation());
  assert.equal(link.status, "no_match"); assert.equal(link.assessment_origin, "none"); assert.deepEqual(link.candidates, []);
  assert.match(link.uncertainty, /不表示整本教材/); assert.equal(f.state.calls, 0); assert.equal(f.state.settings, 0);
  f.state.search = null; f.state.answer = () => ({ candidates: [], uncertainty: "仅在本次范围内未找到双侧依据。" });
  const second = await f.service.generate("alice", "video", generation());
  assert.equal(second.status, "no_match"); assert.equal(second.assessment_origin, "model"); assert.equal(f.state.calls, 1);
  assert.deepEqual(f.service.list("alice", "video").items.map(row => row.id), [second.id, link.id]);
});

test("retrieval cannot inject cross-owner/document IDs or fabricated content", async t => {
  const f = fixture(t);
  for (const item of [{ ...sources[0], chunk_id: "secret-c", doc_id: "secret" }, { ...sources[0], chunk_id: "secret-c" }, { ...sources[0], chunk_id: "missing" }, { ...sources[0], content: "forged" }, { ...sources[0], doc_id: "other" }]) {
    f.state.search = () => ({ sources: [item] });
    await assert.rejects(f.service.generate("alice", "video", generation()), status(502));
  }
  assert.deepEqual(f.counts(), { links: 0, requests: 0 }); assert.equal(f.state.calls, 0); assert.equal(f.pendingAI.has("alice"), false);
});

test("missing pages, incorrect page text and stale unpaged chunks never become current citations", async t => {
  for (const corruption of ["missing page", "incorrect page", "invalid page", "stale unpaged chunk"]) await t.test(corruption, async t => {
    const f = fixture(t);
    if (corruption === "missing page") f.db.prepare("UPDATE chunk_locations SET page_number=999 WHERE chunk_id='c1'").run();
    if (corruption === "invalid page") f.db.prepare("UPDATE chunk_locations SET page_number=-1 WHERE chunk_id='c1'").run();
    if (corruption === "incorrect page") f.db.prepare("UPDATE document_pages SET body='不属于此页的内容' WHERE doc_id='book'").run();
    if (corruption === "stale unpaged chunk") {
      f.db.prepare("DELETE FROM chunk_locations WHERE chunk_id='c1'").run();
      f.db.prepare("UPDATE knowledge SET body='旧chunk已经不属于当前正文' WHERE id='book'").run();
    }
    await assert.rejects(f.service.generate("alice", "video", generation()), status(502));
    assert.equal(f.state.calls, 0); assert.deepEqual(f.counts(), { links: 0, requests: 0 });
  });
});

test("page edits and deletion invalidate saved history even when chunk text is unchanged", async t => {
  const f = fixture(t), link = await f.service.generate("alice", "video", generation());
  f.db.prepare("UPDATE document_pages SET body=body||' extra' WHERE doc_id='book'").run();
  assert.equal(f.service.list("alice", "video").items[0].source_status, "changed");
  assert.throws(() => f.service.review("alice", "video", link.id, reviewInput(link)), status(409));
  f.db.prepare("DELETE FROM document_pages WHERE doc_id='book'").run();
  assert.equal(f.service.list("alice", "video").items[0].source_status, "unavailable");
});

test("in-flight generation locks the video and releases for exact replay", async t => {
  const f = fixture(t), held = gate(), input = generation(); f.state.answer = held.hold;
  const running = f.service.generate("alice", "video", input); await held.entered;
  await assert.rejects(f.service.generate("alice", "video", input), status(409));
  await assert.rejects(f.service.generate("alice", "video", generation()), status(409));
  assert.equal(f.state.calls, 1); held.finish(); const link = await running;
  assert.equal(f.pendingAI.has("alice"), false); assert.equal((await f.service.generate("alice", "video", input)).id, link.id);
});

test("in-flight request IDs cannot be reused by review or a different video", async t => {
  const f = fixture(t), first = await f.service.generate("alice", "video", generation());
  const held = gate(), input = generation(); f.state.answer = held.hold;
  const running = f.service.generate("alice", "video", input); await held.entered;
  assert.throws(() => f.service.review("alice", "video", first.id, reviewInput(first, { request_id: input.request_id })), status(409));
  f.db.exec("INSERT INTO video_notes SELECT 'video-2',user_id,status,segments,result,title FROM video_notes WHERE id='video'");
  await assert.rejects(f.service.generate("alice", "video-2", input), status(409));
  assert.equal(f.state.calls, 2); held.finish(); await running;
  assert.deepEqual(f.counts(), { links: 2, requests: 2 });
});

test("abort and timeout discard even a model that ignores cancellation, preserving prior links", async t => {
  for (const timeout of [false, true]) await t.test(timeout ? "timeout" : "cancel", async t => {
    const f = fixture(t), first = await f.service.generate("alice", "video", generation());
    const held = gate(), controller = new AbortController(), input = generation(); f.state.answer = held.hold;
    const running = f.service.generate("alice", "video", input, { signal: controller.signal }); await held.entered;
    controller.abort(new DOMException("test boundary", timeout ? "TimeoutError" : "AbortError"));
    await assert.rejects(running, status(timeout ? 504 : 499));
    assert.deepEqual(f.counts(), { links: 1, requests: 1 }); assert.equal(f.pendingAI.has("alice"), false);
    held.finish(); f.state.answer = null;
    const retried = await f.service.generate("alice", "video", input);
    assert.notEqual(retried.id, first.id); assert.equal(f.counts().links, 2);
  });
});

test("atomic post-await revalidation prevents stale or unauthorized saves", async t => {
  const changes = {
    "account disabled": f => f.db.prepare("UPDATE users SET disabled=1 WHERE id='alice'").run(),
    "account deleted": f => f.db.prepare("DELETE FROM users WHERE id='alice'").run(),
    "video deleted": f => f.db.prepare("DELETE FROM video_notes WHERE id='video'").run(),
    "video no longer complete": f => f.changeVideo(video => { video.status = "cancelled"; }),
    "subtitle timing changed": f => f.changeVideo(video => { video.segments[0].start = 1; }),
    "subtitle text changed": f => f.changeVideo(video => { video.segments[0].text = "替换字幕"; }),
    "section content changed": f => f.changeVideo(video => { video.result.sections[0].content = "替换笔记"; }),
    "book body changed": f => f.db.prepare("UPDATE knowledge SET body=body||' changed' WHERE id='book'").run(),
    "book title changed": f => f.db.prepare("UPDATE knowledge SET title='新书名' WHERE id='book'").run(),
    "book deleted": f => f.db.prepare("DELETE FROM knowledge WHERE id='book'").run(),
    "edition changed": f => { f.state.edition = { id: "edition-2", status: "ready", schema_version: 2 }; },
    "chunk text changed": f => f.db.prepare("UPDATE chunks SET content=content||' changed' WHERE id='c1'").run(),
    "chunk deleted": f => f.db.prepare("DELETE FROM chunks WHERE id='c1'").run(),
    "chunk page changed": f => f.db.prepare("UPDATE chunk_locations SET page_number=9 WHERE chunk_id='c1'").run(),
    "page body changed": f => f.db.prepare("UPDATE document_pages SET body=body||' changed' WHERE doc_id='book'").run(),
    "page removed": f => f.db.prepare("DELETE FROM document_pages WHERE doc_id='book'").run(),
  };
  for (const [name, mutate] of Object.entries(changes)) await t.test(name, async t => {
    const f = fixture(t), held = gate(); f.state.answer = held.hold;
    const running = f.service.generate("alice", "video", generation()); await held.entered; mutate(f); held.finish();
    await assert.rejects(running, status(name.startsWith("account") ? 403 : 409));
    assert.deepEqual(f.counts(), { links: 0, requests: 0 }); assert.equal(f.pendingAI.has("alice"), false);
  });
});

test("source mutation during retrieval fails before model settings or billing", async t => {
  const f = fixture(t);
  f.state.search = () => { f.db.prepare("UPDATE knowledge SET title='changed' WHERE id='book'").run(); return { sources }; };
  await assert.rejects(f.service.generate("alice", "video", generation()), status(409));
  assert.equal(f.state.calls, 0); assert.equal(f.state.settings, 0);
});

test("stale history remains readable, returns original snapshots and refuses new reviews", async t => {
  const f = fixture(t), input = generation(), link = await f.service.generate("alice", "video", input);
  f.db.prepare("UPDATE knowledge SET title='改名' WHERE id='book'").run();
  const changed = f.service.list("alice", "video").items[0];
  assert.equal(changed.source_status, "changed"); assert.equal(changed.document_title, "数字图像教材");
  assert.throws(() => f.service.review("alice", "video", link.id, reviewInput(link)), status(409));
  f.db.prepare("DELETE FROM knowledge WHERE id='book'").run();
  const stale = f.service.list("alice", "video").items[0];
  assert.equal(stale.source_status, "unavailable"); assert.deepEqual(stale.candidates, link.candidates);
  const replay = await f.service.generate("alice", "video", input);
  assert.equal(replay.replayed, true); assert.equal(replay.source_status, "unavailable"); assert.equal(f.state.calls, 1);
  f.db.prepare("DELETE FROM video_notes WHERE id='video'").run();
  assert.deepEqual(f.counts(), { links: 0, requests: 0 });
});

test("malformed model and transaction failure roll back receipts and preserve prior history", async t => {
  const f = fixture(t), first = await f.service.generate("alice", "video", generation()), input = generation();
  f.state.answer = () => "{broken";
  await assert.rejects(f.service.generate("alice", "video", input), status(502));
  assert.deepEqual(f.counts(), { links: 1, requests: 1 });
  f.state.answer = null;
  f.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON video_textbook_requests BEGIN SELECT RAISE(ABORT,'fixture rejection'); END;");
  await assert.rejects(f.service.generate("alice", "video", input), /fixture rejection/);
  assert.deepEqual(f.counts(), { links: 1, requests: 1 }); assert.equal(f.pendingAI.has("alice"), false);
  assert.throws(() => f.service.review("alice", "video", first.id, reviewInput(first)), /fixture rejection/);
  assert.equal(f.service.list("alice", "video").items[0].version, 1);
  f.db.exec("DROP TRIGGER fail_receipt");
  assert.equal((await f.service.generate("alice", "video", input)).version, 1);
});

test("coverage and library quotas fail before model instead of truncating", async t => {
  const f = fixture(t);
  f.changeVideo(video => { video.segments[0].text = "x".repeat(VIDEO_TEXTBOOK_LIMITS.maxSubtitleChars + 1); });
  await assert.rejects(f.service.generate("alice", "video", generation()), status(413));
  assert.equal(f.state.searches, 0); assert.equal(f.state.calls, 0);
  f.changeVideo(video => { video.segments = structuredClone(segments); });
  const first = await f.service.generate("alice", "video", generation());
  const row = f.db.prepare("SELECT * FROM video_textbook_links WHERE id=?").get(first.id);
  for (let i = 1; i < VIDEO_TEXTBOOK_LIMITS.maxLinks; i++) f.db.prepare("INSERT INTO video_textbook_links VALUES(?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), row.user_id, row.video_id, row.version, row.section_id, row.document_id, row.snapshot, row.assessment, row.created_at, row.updated_at);
  await assert.rejects(f.service.generate("alice", "video", generation()), status(409));
  assert.equal(f.state.calls, 1); assert.equal(f.service.list("alice", "video").items.length, 200);
});
