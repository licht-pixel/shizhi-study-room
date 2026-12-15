import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";

test("知识复习卡 HTML 与前端导出入口", async (t) => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { knowledgeCardsHtml } = await vite.ssrLoadModule("/src/components/knowledge-card-export.jsx");
  const { KnowledgeCardExportActions, KnowledgeCardTemplate } = await vite.ssrLoadModule("/src/components/knowledge-card-actions.jsx");
  const { KnowledgeCardsPanel } = await vite.ssrLoadModule("/src/components/learning-panels.jsx");
  const render = (Component, props = {}) => renderToStaticMarkup(React.createElement(Component, props));
  await t.test("离线 HTML 内嵌样式/MathML、正面默认回忆、打印展开全文、不带网络资源", () => {
    const html = knowledgeCardsHtml([sampleCard], { goal: "识别 $U$ 和 $V$" });
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /lang="zh-CN"/);
    assert.match(html, /<math/);
    assert.match(html, /@media print/);
    assert.match(html, /\.answer \{ display: block !important; \}/);
    assert.match(html, /aria-controls="answer-0"/);
    assert.match(html, /\[3\] 合成电路教材/);
    assert.match(html, /原文第 7 页/);
    assert.match(html, /HTML 不自动保存/);
    assert.doesNotMatch(html, /<script|<link|<img|<iframe|checked=""|SECRET|\ssrc=|\shref=/i);
    assert.equal((html.match(/class="card"/g) || []).length, 1);
  });
  await t.test("恶意标题、原文、Markdown HTML 和远程图片/链接不产生可执行内容", () => {
    const bad = { ...sampleCard, title: '</title><script>alert("XSS")</script>', definition: '[点此](javascript:alert(1)) ![remote](https://evil.invalid/a.png) <iframe src="x"></iframe> $\\href{https://evil.invalid}{U}$', sources: [{ index: 8, title: '<img src=x onerror=alert(1)>', content: '</pre><script>alert(1)</script>' }] };
    const html = knowledgeCardsHtml([bad], { goal: '<img src="https://evil.invalid/pixel" />' });
    assert.doesNotMatch(html, /<(?:script|iframe|img|a)(?:\s|>)|<[^>]*\s(?:href|src|onerror)=/i);
    assert.match(html, /&lt;\/title&gt;/);
    assert.match(html, /\[图片：remote\]/);
    assert.doesNotMatch(html, /SECRET/);
  });
  await t.test("批量卡片折叠开关 ID 唯一、缺失旧字段可导出、空卡明确报错", () => {
    const html = knowledgeCardsHtml([sampleCard, { title: "旧卡" }]);
    assert.equal((html.match(/class="card"/g) || []).length, 2);
    assert.match(html, /id="reveal-0"/);
    assert.match(html, /id="reveal-1"/);
    assert.match(html, /未记录教材来源/);
    assert.throws(() => knowledgeCardsHtml([]), /还没有/);
  });
  await t.test("单张/全部导出、格式选择和无卡时模板入口均显示", () => {
    assert.match(render(KnowledgeCardExportActions, { cards: [sampleCard], single: true }), /导出本张/);
    const batch = render(KnowledgeCardExportActions, { cards: [sampleCard, sampleCard] });
    assert.match(batch, /导出全部（2）/);
    assert.match(batch, /Markdown/);
    assert.match(batch, /HTML \/ 可打印 PDF/);
    assert.match(render(KnowledgeCardExportActions, { cards: [] }), /disabled=""/);
    assert.match(render(KnowledgeCardTemplate), /下载空白模板/);
    const state = { document_title: "合成教材", goal: "识别符号", status: "active", completed_steps: 0, total_steps: 1, points: [], cards: [], flow: "guided-learning-v3", step_index: 0 };
    const empty = render(KnowledgeCardsPanel, { state });
    assert.match(empty, /还没有生成卡片/);
    assert.match(empty, /下载空白模板/);
    const prior = JSON.stringify(state);
    render(KnowledgeCardsPanel, { state: { ...state, cards: [sampleCard] } });
    assert.equal(JSON.stringify(state), prior);
  });
});
