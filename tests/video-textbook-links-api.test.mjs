import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { textbookLinksFixture, ok, deferred, eventually, modelAnswer, isolatedModel, videoSegments, textbookText } from "./helpers/video-textbook-links.mjs";

const path = (video) => `/video-notes/${video.id}/textbook-links`;
const reviewPath = (video, link) => `${path(video)}/${link.id}/review`;
const reviewBody = (link, extra = {}) => ({ request_id: randomUUID(), version: link.version, candidate_id: link.candidates[0].id, review: "confirmed", ...extra });
const counts = (f) => Object.fromEntries(["video_textbook_links", "video_textbook_requests", "student_evidence_events"].map((table) => [table, f.db.prepare(`SELECT count(*) n FROM ${table}`).get().n]));
async function setup(t, options) {
  const f = await textbookLinksFixture(t, options), video = await f.video(), book = f.book();
  return { f, video, book, input: f.body(video, book) };
}

test("真实 HTTP 注册、双侧精确来源、离散时段、页码和人工复核重载，不写掌握证据", async (t) => {
  const { f, video, book, input } = await setup(t);
  const before = JSON.stringify(video.result), result = ok(await f.request(path(video), "POST", input), 201);
  assert.equal(result.video_id, video.id);
  assert.equal(result.section_id, "n1");
  assert.equal(result.document_id, book.id);
  assert.equal(result.document_title, book.title);
  assert.equal(result.status, "matched");
  assert.equal(result.assessment_origin, "model");
  assert.equal(result.source_status, "current");
  assert.equal(result.version, 1);
  const [candidate] = result.candidates;
  assert.equal(candidate.review, "unreviewed");
  assert.deepEqual(candidate.video_evidence, videoSegments.slice(0, 2).map((s) => ({ segment_id: s.id, quote: s.text, start: s.start, end: s.end })));
  assert.deepEqual(candidate.ranges, [{ start: 2.25, end: 6.5, segment_ids: ["s1"] }, { start: 12, end: 17.75, segment_ids: ["s2"] }]);
  assert.deepEqual(candidate.citation, { doc_id: book.id, title: book.title, edition_id: null, page_number: 1, chunk_id: book.chunk, quote: book.text });
  assert.equal(ok(await f.request(`/knowledge/${book.id}/pages/1`)).body, candidate.citation.quote);
  assert.match(result.uncertainty, /人工|不代表/);
  assert.equal(candidate.href, undefined);
  assert.equal(candidate.citation.href, undefined);
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.state.transcriptions, 0);
  assert.deepEqual(f.state.calls[0].input.segments.map((s) => s.id), ["s1", "s2"]);
  assert.deepEqual(f.state.calls[0].input.sources.map((s) => s.doc_id), [book.id]);
  const reviewed = ok(await f.request(reviewPath(video, result), "PUT", reviewBody(result)));
  assert.equal(reviewed.version, 2);
  assert.equal(reviewed.candidates[0].review, "confirmed");
  const listing = await f.request(path(video));
  assert.match(listing.headers.get("cache-control"), /no-store/);
  assert.deepEqual(ok(listing), { video_id: video.id, items: [reviewed] });
  assert.equal(JSON.stringify(ok(await f.request(`/video-notes/${video.id}`)).result), before);
  assert.deepEqual(counts(f), { video_textbook_links: 1, video_textbook_requests: 2, student_evidence_events: 0 });
});

test("认证、CSRF、Origin、双侧所有权和完成状态在模型前拒绝", async (t) => {
  const { f, video, book, input } = await setup(t), foreign = f.book("bob"), otherVideo = await f.video("bob");
  for (const method of ["GET", "POST"])
    assert.equal((await f.request(path(video), method, method === "POST" ? input : undefined, "missing")).status, 401);
  for (const method of ["GET", "POST"])
    assert.equal((await f.request(path(video), method, method === "POST" ? input : undefined, "bob")).status, 404);
  for (const headers of [{ "X-Study-CSRF": "" }, { Origin: "https://untrusted.invalid" }])
    assert.equal((await f.request(path(video), "POST", input, "alice", headers)).status, 403);
  assert.equal((await f.request(path(video), "POST", { ...input, document_id: foreign.id })).status, 404);
  assert.equal((await f.request(path(otherVideo), "POST", input)).status, 404);
  for (const bad of [{ ai_consent: false }, { request_id: "not-uuid" }, { document_id: [book.id] }, { extra: "not-allowed" }])
    assert.equal((await f.request(path(video), "POST", { ...input, ...bad })).status, 400);
  assert.equal((await f.request(path(video), "POST", { ...input, section_id: "missing" })).status, 404);
  f.db.prepare("UPDATE video_notes SET status='failed' WHERE id=?").run(video.id);
  assert.equal((await f.request(path(video), "POST", input)).status, 409);
  assert.equal(f.state.calls.length, 0);
  assert.equal(counts(f).video_textbook_links, 0);
});

test("生成与人工复核请求幂等、载荷冲突、过期版本和跨视频候选隔离", async (t) => {
  const { f, video, input } = await setup(t), result = ok(await f.request(path(video), "POST", input), 201);
  const replay = ok(await f.request(path(video), "POST", input));
  assert.equal(replay.id, result.id); assert.equal(replay.replayed, true);
  assert.equal((await f.request(path(video), "POST", { ...input, section_id: "n2" })).status, 409);
  const body = reviewBody(result), url = reviewPath(video, result);
  const confirmed = ok(await f.request(url, "PUT", body));
  assert.equal(ok(await f.request(url, "PUT", body)).version, 2);
  assert.equal((await f.request(url, "PUT", { ...body, review: "rejected" })).status, 409);
  assert.equal((await f.request(url, "PUT", { ...body, request_id: randomUUID() })).status, 409);
  assert.equal((await f.request(url, "PUT", reviewBody(confirmed, { candidate_id: randomUUID() }))).status, 404);
  assert.equal((await f.request(url, "PUT", reviewBody(confirmed), "bob")).status, 404);
  assert.equal((await f.request(url, "PUT", reviewBody(confirmed), "alice", { "X-Study-CSRF": "" })).status, 403);
  const different = await f.video();
  assert.equal((await f.request(reviewPath(different, result), "PUT", reviewBody(confirmed))).status, 404);
  const rejected = ok(await f.request(url, "PUT", reviewBody(confirmed, { review: "rejected" })));
  const unreviewed = ok(await f.request(url, "PUT", reviewBody(rejected, { review: "unreviewed" })));
  assert.equal(unreviewed.candidates[0].review, "unreviewed");
  assert.equal(unreviewed.version, 4);
  assert.equal(f.state.calls.length, 1);
  assert.equal(counts(f).student_evidence_events, 0);
});

test("进行中重复请求409、同视频并发不重扣模型，完成后重放不重复行", async (t) => {
  const { f, video, input } = await setup(t), started = deferred(), release = deferred();
  f.state.hook = async () => { started.resolve(); await release.promise; };
  const first = f.request(path(video), "POST", input);
  try {
    await started.promise;
    assert.equal((await f.request(path(video), "POST", input)).status, 409);
    assert.equal((await f.request(path(video), "POST", { ...input, request_id: randomUUID() })).status, 409);
    assert.equal(f.state.calls.length, 1);
  } finally { release.resolve(); }
  const result = ok(await first, 201);
  assert.equal(ok(await f.request(path(video), "POST", input)).id, result.id);
  assert.equal(f.state.calls.length, 1);
  assert.equal(counts(f).video_textbook_links, 1);
});

for (const fault of ["malformed JSON", "fabricated textbook", "outside section", "model time", "model URL", "four candidates"]) {
  test(`模型边界 ${fault} 返回502且保留历史，同ID可修复重试`, async (t) => {
    const { f, video, input } = await setup(t);
    const earlier = ok(await f.request(path(video), "POST", input), 201), next = { ...input, request_id: randomUUID() };
    f.state.hook = ({ input: prompt }) => {
      const answer = modelAnswer(prompt), candidate = answer.candidates[0];
      if (fault === "malformed JSON") return "not JSON";
      if (fault === "fabricated textbook") candidate.textbook_quote = "这段话并不存在于教材";
      if (fault === "outside section") candidate.video_quotes = [{ segment_id: "s3", quote: videoSegments[2].text }];
      if (fault === "model time") candidate.video_quotes[0].start = 9999;
      if (fault === "model URL") candidate.href = "https://untrusted.invalid/";
      if (fault === "four candidates") answer.candidates = Array.from({ length: 4 }, () => ({ ...candidate }));
      return answer;
    };
    const failed = await f.request(path(video), "POST", next);
    assert.equal(failed.status, 502, JSON.stringify(failed.data));
    assert.match(failed.data.error, /引用|无效|保存/);
    assert.deepEqual(ok(await f.request(path(video))).items, [earlier]);
    assert.equal(counts(f).video_textbook_requests, 1);
    f.state.hook = null;
    assert.equal(ok(await f.request(path(video), "POST", next), 201).status, "matched");
    assert.equal(counts(f).video_textbook_links, 2);
  });
}

test("零检索不访问模型配置；空模型候选与无匹配的含义分开", async (t) => {
  const { f, video } = await setup(t, { enableModel: false });
  const unrelated = f.book("alice", { title: "合成烘焙教材", text: "面包烘焙使用面粉和酵母，发酵后放入烤箱。" });
  const noRetrieval = ok(await f.request(path(video), "POST", f.body(video, unrelated)), 201);
  assert.equal(noRetrieval.status, "no_match"); assert.equal(noRetrieval.assessment_origin, "none");
  assert.deepEqual(noRetrieval.candidates, []); assert.equal(f.state.calls.length, 0);
  const relevant = f.book();
  assert.equal((await f.request(path(video), "POST", f.body(video, relevant))).status, 400);
  ok(await f.request("/ai/settings", "PUT", isolatedModel));
  f.state.hook = () => ({ candidates: [], uncertainty: "摘录不足以给出建议，不能断定整本教材不相关。" });
  const noModelMatch = ok(await f.request(path(video), "POST", f.body(video, relevant)), 201);
  assert.equal(noModelMatch.status, "no_match"); assert.equal(noModelMatch.assessment_origin, "model");
  assert.deepEqual(noModelMatch.candidates, []); assert.equal(f.state.calls.length, 1);
});

for (const mutation of ["textbook", "chunk", "video", "delete textbook", "delete video", "disable user"]) {
  test(`生成中 ${mutation} 变化拒绝迟到结果且不留下关联/回执`, async (t) => {
    const { f, video, book, input } = await setup(t), started = deferred(), release = deferred();
    f.state.hook = async () => { started.resolve(); await release.promise; };
    const pending = f.request(path(video), "POST", input);
    try {
      await started.promise;
      if (mutation === "textbook") f.db.prepare("UPDATE knowledge SET body=? WHERE id=?").run("新教材版本", book.id);
      if (mutation === "chunk") f.db.prepare("UPDATE chunks SET content=? WHERE id=?").run("已修改的原文", book.chunk);
      if (mutation === "video") f.db.prepare("UPDATE video_notes SET segments=? WHERE id=?").run(JSON.stringify(videoSegments.map((s) => ({ ...s, start: s.start + 1 }))), video.id);
      if (mutation === "delete textbook") ok(await f.request(`/knowledge/${book.id}`, "DELETE", {}));
      if (mutation === "delete video") ok(await f.request(`/video-notes/${video.id}`, "DELETE", {}));
      if (mutation === "disable user") f.db.prepare("UPDATE users SET disabled=1 WHERE id=?").run(f.users.alice);
    } finally { release.resolve(); }
    const failed = await pending;
    assert.equal(failed.status, mutation === "disable user" ? 403 : 409, JSON.stringify(failed.data));
    assert.deepEqual(counts(f), { video_textbook_links: 0, video_textbook_requests: 0, student_evidence_events: 0 });
  });
}

test("来源变化后历史和幂等重放显示陈旧，禁止新确认；教材删除保留快照，视频删除级联清理", async (t) => {
  const { f, video, book, input } = await setup(t), result = ok(await f.request(path(video), "POST", input), 201);
  f.db.prepare("UPDATE chunks SET content=? WHERE id=?").run("新版采样说明。", book.chunk);
  let history = ok(await f.request(path(video))).items[0];
  assert.equal(history.source_status, "changed"); assert.deepEqual(history.candidates, result.candidates);
  const replay = ok(await f.request(path(video), "POST", input));
  assert.equal(replay.source_status, "changed"); assert.equal(replay.replayed, true);
  assert.equal((await f.request(reviewPath(video, result), "PUT", reviewBody(result))).status, 409);
  ok(await f.request(`/knowledge/${book.id}`, "DELETE", {}));
  history = ok(await f.request(path(video))).items[0];
  assert.equal(history.source_status, "unavailable"); assert.deepEqual(history.candidates, result.candidates);
  assert.equal(ok(await f.request(path(video), "POST", input)).source_status, "unavailable");
  assert.equal((await f.request(reviewPath(video, result), "PUT", reviewBody(result))).status, 409);
  assert.equal(f.state.calls.length, 1);
  ok(await f.request(`/video-notes/${video.id}`, "DELETE", {}));
  assert.equal((await f.request(path(video))).status, 404);
  assert.equal(counts(f).video_textbook_links, 0); assert.equal(counts(f).video_textbook_requests, 0);
});

test("PDF出版版本与实际页一致，重解析后旧证据仍可读但不能确认", async (t) => {
  const f = await textbookLinksFixture(t), video = await f.video(), book = await f.publishedBook();
  const input = f.body(video, book), result = ok(await f.request(path(video), "POST", input), 201);
  const citation = result.candidates[0].citation;
  assert.equal(citation.edition_id, book.edition); assert.equal(citation.page_number, 1);
  const page = ok(await f.request(`/knowledge/${book.id}/pages/1?edition=${book.edition}`));
  assert.ok(page.body.includes(citation.quote));
  f.state.parserText = textbookText + "这是重解析后的新版本。";
  ok(await f.request(`/document-jobs/${book.job}/rebuild`, "POST", { cloudConsent: true }));
  await f.documents.drain();
  assert.notEqual(ok(await f.request(`/document-jobs/${book.job}`)).active_edition.edition_id, book.edition);
  const stale = ok(await f.request(path(video))).items[0];
  assert.equal(stale.source_status === "changed" || stale.source_status === "unavailable", true);
  assert.deepEqual(stale.candidates, result.candidates);
  assert.equal((await f.request(reviewPath(video, result), "PUT", reviewBody(result))).status, 409);
  assert.ok(ok(await f.request(`/knowledge/${book.id}/pages/1?edition=${book.edition}`)).body.includes(citation.quote));
});

for (const corruption of ["other owner", "other selected book", "invented content", "future page"]) {
  test(`检索来源 ${corruption} 不得成为可信引用`, async (t) => {
    const { f, video, book, input } = await setup(t);
    if (corruption === "future page") {
      f.db.prepare("UPDATE chunk_locations SET page_number=999 WHERE chunk_id=?").run(book.chunk);
    } else {
      const source = corruption === "other owner" ? f.book("bob") : corruption === "other selected book" ? f.book() : book;
      f.vectors.search = async () => ({ sources: [{ chunk_id: source.chunk, doc_id: source.id, content: corruption === "invented content" ? "不存在的摘录" : source.text }] });
    }
    const rejected = await f.request(path(video), "POST", input);
    assert.equal(rejected.status, 502, JSON.stringify(rejected.data));
    assert.equal(counts(f).video_textbook_links, 0); assert.equal(f.state.calls.length, 0);
  });
}

for (const mutation of ["page edited", "page deleted"]) {
  test(`教材页 ${mutation} 使历史失效，生成中不得保存，幂等不掩盖来源状态`, async (t) => {
    const { f, video, book, input } = await setup(t);
    const old = ok(await f.request(path(video), "POST", input), 201);
    const started = deferred(), release = deferred();
    f.state.hook = async () => { started.resolve(); await release.promise; };
    const pending = f.request(path(video), "POST", { ...input, request_id: randomUUID() });
    try {
      await started.promise;
      if (mutation === "page edited") f.db.prepare("UPDATE document_pages SET body=? WHERE doc_id=?").run("修改后的页正文，不含旧引文。", book.id);
      else f.db.prepare("DELETE FROM document_pages WHERE doc_id=?").run(book.id);
    } finally { release.resolve(); }
    assert.equal((await pending).status, 409);
    const state = mutation === "page edited" ? "changed" : "unavailable";
    const history = ok(await f.request(path(video))).items;
    assert.equal(history.length, 1); assert.equal(history[0].source_status, state);
    assert.deepEqual(history[0].candidates, old.candidates);
    assert.equal(ok(await f.request(path(video), "POST", input)).source_status, state);
    assert.equal((await f.request(reviewPath(video, old), "PUT", reviewBody(old))).status, 409);
    assert.equal(counts(f).video_textbook_requests, 1);
  });
}

test("客户端取消会中断服务信号，忽略AbortSignal的迟到模型也不得保存，同ID可重新提交", async (t) => {
  const { f, video, input } = await setup(t), entered = deferred(), release = deferred();
  const controller = new AbortController();
  f.state.hook = async () => { entered.resolve(); await release.promise; };
  const pending = f.request(path(video), "POST", input, "alice", {}, { signal: controller.signal });
  try {
    await entered.promise;
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await eventually(() => f.state.calls[0].signal.aborted, "server did not observe client cancellation");
  } finally { release.resolve(); }
  await delay(50);
  assert.equal(counts(f).video_textbook_links, 0); assert.equal(counts(f).video_textbook_requests, 0);
  f.state.hook = null;
  assert.equal(ok(await f.request(path(video), "POST", input), 201).status, "matched");
});

test("关联与回执一并回滚，复核版本也不受失败提交污染", async (t) => {
  const { f, video, input } = await setup(t);
  f.db.exec("CREATE TEMP TRIGGER reject_link_receipt BEFORE INSERT ON video_textbook_requests BEGIN SELECT RAISE(ABORT,'synthetic transaction failure'); END");
  assert.equal((await f.request(path(video), "POST", input)).status, 500);
  assert.equal(counts(f).video_textbook_links, 0);
  f.db.exec("DROP TRIGGER reject_link_receipt");
  const link = ok(await f.request(path(video), "POST", input), 201), review = reviewBody(link);
  f.db.exec("CREATE TEMP TRIGGER reject_review_receipt BEFORE INSERT ON video_textbook_requests BEGIN SELECT RAISE(ABORT,'synthetic transaction failure'); END");
  assert.equal((await f.request(reviewPath(video, link), "PUT", review)).status, 500);
  assert.deepEqual(ok(await f.request(path(video))).items, [link]);
  f.db.exec("DROP TRIGGER reject_review_receipt");
  assert.equal(ok(await f.request(reviewPath(video, link), "PUT", review)).version, 2);
});

test("200条容量、超长字幕和段落在调用模型前拒绝，不破坏旧记录", async (t) => {
  const { f, video, input } = await setup(t), link = ok(await f.request(path(video), "POST", input), 201);
  const copy = f.db.prepare("INSERT INTO video_textbook_links SELECT ?,user_id,video_id,version,section_id,document_id,snapshot,assessment,created_at,updated_at FROM video_textbook_links WHERE id=?");
  for (let i = 1; i < 200; i++) copy.run(randomUUID(), link.id);
  assert.equal((await f.request(path(video), "POST", { ...input, request_id: randomUUID() })).status, 409);
  assert.equal(ok(await f.request(path(video))).items.length, 200);
  assert.equal(ok(await f.request(path(video), "POST", input)).id, link.id);
  const other = await f.video();
  f.db.prepare("UPDATE video_notes SET segments=? WHERE id=?").run(JSON.stringify(videoSegments.map((s, i) => i ? s : { ...s, text: "采样".repeat(9000) })), other.id);
  assert.equal((await f.request(path(other), "POST", { ...input, request_id: randomUUID() })).status, 413);
  const longResult = structuredClone(video.result); longResult.sections[0].content = "长段落".repeat(2100);
  f.db.prepare("UPDATE video_notes SET segments=?,result=? WHERE id=?").run(JSON.stringify(videoSegments), JSON.stringify(longResult), other.id);
  assert.equal((await f.request(path(other), "POST", { ...input, request_id: randomUUID() })).status, 413);
  assert.equal(f.state.calls.length, 1); assert.equal(counts(f).video_textbook_links, 200);
});

test("隔离夹具关闭所有服务并删除临时数据，不留下项目artifacts", async () => {
  const f = await textbookLinksFixture();
  await f.video(); f.book();
  assert.equal(existsSync(f.dir), true);
  await f.close();
  assert.equal(existsSync(f.dir), false);
});
