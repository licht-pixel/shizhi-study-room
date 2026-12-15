import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  canGenerateTextbookLinks, canRetryTextbookLinks, createTextbookLinksSession,
  emptyTextbookLinksState, textbookLinkTime,
} from "../src/components/video-textbook-links.js";

const sections = [{ id: "section-a", heading: "采样与量化" }];
const books = [{ id: "book-a", title: "合成教材" }];
function link(overrides = {}) {
  return {
    id: "link-a", version: 1, video_id: "video-a", section_id: "section-a",
    heading: "采样与量化", document_id: "book-a", document_title: "合成教材",
    status: "matched", assessment_origin: "model", uncertainty: "结合完整上下文核对",
    source_status: "current", created_at: "2026-10-01T10:00:00.000Z",
    candidates: [{ id: "candidate-a", relation: "supports", explanation: "可能对应同一概念",
      review: "unreviewed", video_evidence: [{ segment_id: "segment-a", quote: "视频真实字幕", start: 62.125, end: 66 }],
      ranges: [{ start: 62.125, end: 66, segment_ids: ["segment-a"] }],
      citation: { doc_id: "book-a", title: "合成教材", edition_id: "edition-a", page_number: 0,
        chunk_id: "chunk-a", quote: "教材真实摘录", citation_url: "https://untrusted.invalid/" },
    }], ...overrides,
  };
}
const history = (items = [], videoId = "video-a") => ({ video_id: videoId, items });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function session(request, options = {}) {
  return createTextbookLinksSession({ videoId: "video-a", sections, request,
    uuid: () => "00000000-0000-4000-8000-000000000001", ...options });
}
function choose(current) {
  current.selectSection("section-a");
  current.selectDocument("book-a");
  current.setConsent(true);
}
let vite, ui;
before(async () => {
  vite = await createServer({ configFile: false, envFile: false, plugins: [react()],
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  ui = await vite.ssrLoadModule("/src/components/video-textbook-links.jsx");
});
after(async () => { await vite?.close(); });
function render(state, other = {}) {
  return renderToStaticMarkup(React.createElement(ui.VideoTextbookLinksView, { state,
    sections, onSeek() {}, ...other }));
}
function readyState(patch = {}) {
  return { ...emptyTextbookLinksState("video-a"), books, loadingBooks: false,
    loadingHistory: false, sectionId: "section-a", documentId: "book-a", ...patch };
}

test("教材对照独立接入已完成笔记，不替代播放器、草稿、完整正文与原时间跳转", () => {
  const page = readFileSync(new URL("../src/pages/VideoNotes.jsx", import.meta.url), "utf8");
  assert.match(page, /job.status === "completed" && job.result && job.id === selected &&/);
  assert.match(page, /<VideoTextbookLinks\s+videoId=\{job.id\}\s+sections=\{job.result.sections\}\s+onSeek=\{seek\}/);
  assert.ok(page.indexOf("<VideoTextbookLinks") > page.indexOf("<VideoPlayback"));
  for (const text of ["完整笔记", "AI 笔记草稿", "<Markup>{s.content}</Markup>", "{timeButtons(s.ranges, s.id)}"])
    assert.ok(page.includes(text), text);
  const component = readFileSync(new URL("../src/components/video-textbook-links.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(component, /localStorage|sessionStorage|setInterval|dangerouslySetInnerHTML/);
  assert.match(component, /onSeek\?\.\(evidence.start\)/);
});

test("初始只读 GET，不自动选择或调用模型，必须显式选段选书并同意", async () => {
  const calls = [];
  const current = session(async (path, method) => {
    calls.push({ path, method });
    return path === "/knowledge" ? books : history();
  });
  await current.start();
  assert.equal(current.getSnapshot().documentId, "");
  assert.equal(current.getSnapshot().sectionId, "");
  current.generate();
  current.selectSection("section-a"); current.selectDocument("book-a"); current.generate();
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.method === "GET"));
  assert.equal(canGenerateTextbookLinks(current.getSnapshot(), sections), false);
  current.setConsent(true);
  assert.equal(canGenerateTextbookLinks(current.getSnapshot(), sections), true);
  current.selectSection("section-a");
  assert.equal(current.getSnapshot().consent, false);
  current.dispose();
});

test("SSR 显示同意、加载、无教材、无段落及手动重试入口", () => {
  const initial = render(emptyTextbookLinksState("video-a"));
  assert.match(initial, /aria-label="视频与教材对照"/);
  assert.match(initial, /正在读取教材列表/);
  assert.match(initial, /正在恢复对照历史/);
  assert.match(initial, /<button[^>]*disabled=""[^>]*>生成对照建议/);
  const denied = render(readyState());
  assert.match(denied, /<button[^>]*disabled=""[^>]*>生成对照建议/);
  const allowed = render(readyState({ consent: true }));
  assert.doesNotMatch(allowed, /<button[^>]*disabled=""[^>]*>生成对照建议/);
  const empty = render(readyState({ books: [] }), { sections: [] });
  assert.match(empty, /知识库中暂无教材/);
  assert.match(empty, /暂无可对照的已完成笔记段落/);
  assert.match(empty, /还没有已保存的对照/);
  for (const text of ["不会自动选择", "可能产生模型费用", "不做自动同步", "未配置模型时仍可阅读历史"])
    assert.ok(denied.includes(text), text);
});

test("并列原文只使用服务端时间与教材坐标，未知页码不伪造，人工确认不等于客观正确", () => {
  const item = link();
  item.candidates.push({ ...item.candidates[0], id: "candidate-b", relation: "complements", review: "confirmed",
    citation: { ...item.candidates[0].citation, page_number: undefined, edition_id: null } });
  item.candidates.push({ ...item.candidates[0], id: "candidate-c", relation: "potential_conflict", review: "rejected" });
  const html = render(readyState({ items: [item] }));
  for (const text of ["视频真实字幕", "教材真实摘录", "第 0 页", "教材摘录 / 页码未知", "AI 建议对应", "AI 建议相关补充", "AI 提示疑似差异", "未人工核对", "人工已确认 · 不代表客观正确", "人工已排除", "恢复未核对"])
    assert.ok(html.includes(text), text);
  assert.match(html, /aria-label="跳转视频至 01:02.125"/);
  assert.match(html, /href="\/knowledge\?doc=book-a&amp;page=0&amp;edition=edition-a" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="\/knowledge\?doc=book-a"/);
  assert.doesNotMatch(html, /untrusted.invalid/);
  assert.equal(textbookLinkTime(3662.125), "1:01:02.125");
  item.candidates[0].citation.quote = '<script>alert("x")</script>';
  assert.doesNotMatch(render(readyState({ items: [item] })), /<script>/);
});

test("失效或删除来源保留快照但关闭跳转与全部核对，无匹配不冒充教材缺失", () => {
  for (const source_status of ["changed", "unavailable"]) {
    const html = render(readyState({ items: [link({ source_status })] }));
    assert.match(html, /以下仅为历史摘录/);
    assert.match(html, /视频真实字幕/);
    assert.match(html, /教材真实摘录/);
    assert.doesNotMatch(html, /href="\/knowledge/);
    assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="跳转视频至/);
    for (const label of ["人工确认", "排除此建议", "恢复未核对"])
      assert.match(html, new RegExp(`<button[^>]*disabled=""[^>]*>${label}`));
  }
  const html = render(readyState({ items: [link({ status: "no_match", assessment_origin: "none", candidates: [] })] }));
  assert.match(html, /本次未找到可验证的对应片段，不代表教材缺少相关内容/);
  assert.match(html, /检索结果 · 未调用模型/);
  assert.doesNotMatch(html, /模型建议 · 非事实判定/);
});

test("模型失败保留选择与结果，先 GET 恢复，再由用户显式复用固定请求重试", async () => {
  const writes = [], calls = [];
  const current = session(async (path, method, body) => {
    calls.push(method);
    if (path === "/knowledge") return books;
    if (method === "GET") return history([link()]);
    writes.push(body);
    if (writes.length === 1) throw new Error("模型暂不可用");
    return link({ replayed: true });
  });
  await current.start(); choose(current);
  await current.generate();
  assert.equal(writes.length, 1);
  assert.deepEqual(calls, ["GET", "GET", "POST", "GET"]);
  const failed = current.getSnapshot();
  assert.equal(failed.sectionId, "section-a");
  assert.equal(failed.documentId, "book-a");
  assert.equal(failed.items.length, 1);
  assert.equal(failed.busy, false);
  assert.ok(Object.isFrozen(failed.pending.body));
  assert.equal(canRetryTextbookLinks(failed), true);
  const html = render(failed);
  assert.match(html, /role="alert"/);
  assert.match(html, /模型暂不可用/);
  assert.match(html, /重试本次生成/);
  assert.match(html, /本次固定选择：采样与量化 \/ 合成教材/);
  current.selectDocument("another-book"); current.selectSection("another-section");
  assert.equal(current.getSnapshot().documentId, "book-a");
  await current.retry();
  assert.strictEqual(writes[0], writes[1]);
  assert.deepEqual(Object.keys(writes[0]).sort(), ["ai_consent", "document_id", "request_id", "section_id"]);
  assert.equal(current.getSnapshot().pending, null);
  assert.equal(current.getSnapshot().items.length, 1);
  current.dispose();
});

test("较早的历史 GET 不会覆盖已生成结果，也不会覆盖较新的历史读取", async () => {
  const oldRead = deferred(), newerRead = deferred();
  let reads = 0;
  const current = session(async (path, method) => {
    if (path === "/knowledge") return books;
    if (method === "POST") return link();
    reads++;
    if (reads === 1) return oldRead.promise;
    if (reads === 2) return newerRead.promise;
    return history([link({ version: 3 })]);
  });
  const starting = current.start();
  await Promise.resolve(); choose(current);
  await current.generate();
  oldRead.resolve(history()); await starting;
  assert.equal(current.getSnapshot().items[0].version, 1);
  const earlier = current.refreshHistory();
  await current.refreshHistory();
  newerRead.resolve(history([link({ version: 2 })])); await earlier;
  assert.equal(current.getSnapshot().items[0].version, 3);
  assert.equal(current.getSnapshot().loadingHistory, false);
  current.dispose();
});

test("切换视频中止并隔离旧写入，清除 busy，旧响应不能更新新视频", async () => {
  const oldWrite = deferred(), changes = [];
  let signal;
  const old = session(async (path, method, body, options) => {
    if (path === "/knowledge") return books;
    if (method === "GET") return history();
    signal = options.signal;
    return oldWrite.promise;
  }, { onChange: (value) => changes.push(value) });
  await old.start(); choose(old);
  const writing = old.generate();
  assert.equal(old.getSnapshot().busy, true);
  old.dispose();
  assert.equal(signal.aborted, true);
  assert.equal(old.getSnapshot().busy, false);
  const count = changes.length;
  const next = session(async (path) => path === "/knowledge" ? books : history([], "video-b"), { videoId: "video-b" });
  await next.start();
  oldWrite.resolve(link()); await writing;
  assert.equal(changes.length, count);
  assert.equal(next.getSnapshot().videoId, "video-b");
  assert.equal(next.getSnapshot().items.length, 0);
  assert.equal(next.getSnapshot().busy, false);
  next.dispose();
});

test("人工核对失败固定版本重试，版本变化或失效来源不能继续写入", async () => {
  const writes = [];
  let latest = link();
  const current = session(async (path, method, body) => {
    if (path === "/knowledge") return books;
    if (method === "GET") return history([latest]);
    writes.push(body);
    if (writes.length === 1) throw new Error("保存响应中断");
    latest = link({ version: 2, candidates: [{ ...link().candidates[0], review: "confirmed" }] });
    return latest;
  });
  await current.start();
  await current.review("link-a", "candidate-a", "confirmed");
  assert.equal(current.getSnapshot().pending.kind, "review");
  await current.retry();
  assert.strictEqual(writes[0], writes[1]);
  assert.equal(writes[0].version, 1);
  assert.equal(current.getSnapshot().items[0].candidates[0].review, "confirmed");
  latest = link({ source_status: "changed" });
  await current.refreshHistory();
  await current.review("link-a", "candidate-a", "rejected");
  assert.equal(writes.length, 2);
  current.dispose();
  let reads = 0;
  const conflict = session(async (path, method) => {
    if (path === "/knowledge") return books;
    if (method === "GET") return history([link({ version: ++reads })]);
    throw new Error("记录版本已变化");
  });
  await conflict.start();
  await conflict.review("link-a", "candidate-a", "confirmed");
  assert.equal(canRetryTextbookLinks(conflict.getSnapshot()), false);
  assert.match(render(conflict.getSnapshot()), /来源或记录版本已变化/);
  conflict.abandon();
  assert.equal(conflict.getSnapshot().pending, null);
  assert.equal(conflict.getSnapshot().consent, false);
  conflict.dispose();
});

test("只读恢复失败不会清空历史，错误与重试入口可达", async () => {
  let fail = false;
  const current = session(async (path) => {
    if (fail) throw new Error("连接不可用");
    return path === "/knowledge" ? books : history([link()]);
  });
  await current.start(); fail = true;
  await Promise.all([current.refreshHistory(), current.refreshBooks()]);
  assert.equal(current.getSnapshot().items.length, 1);
  assert.equal(current.getSnapshot().books.length, 1);
  const html = render(current.getSnapshot());
  for (const text of ["对照历史读取失败", "教材列表读取失败", "刷新对照历史", "刷新教材列表", "视频真实字幕"])
    assert.ok(html.includes(text), text);
  current.dispose();
});
