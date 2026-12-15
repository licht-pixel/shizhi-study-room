import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";

test("独立学习面板：空态、恢复、切换及来源", async (t) => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { KnowledgeCardsPanel, KnowledgeSourcesPanel, LearningMessageContent } = await vite.ssrLoadModule("/src/components/learning-panels.jsx");
  const render = (component, props = {}) => renderToStaticMarkup(React.createElement(component, props));
  const state = { goal: "合成题目", points: [{ id: sampleCard.concept_id }], step_index: 0, cards: [sampleCard] };
  await t.test("卡片事件仅显示回执，聊天中不再重复七栏全文", () => {
    const body = "## 是什么\nLONG_CARD_DEFINITION\n## 换个说法\nLONG_CARD_EXPLANATION";
    const message = { role: "assistant", content: body, tutor: { ...state, event: "knowledge_card" } };
    const html = render(LearningMessageContent, { message });
    assert.match(html, /已整理到右侧知识卡片/);
    assert.match(html, /当前问题与学习进度不变/);
    assert.doesNotMatch(html, /LONG_CARD_DEFINITION|LONG_CARD_EXPLANATION|是什么|换个说法/);
    assert.equal(message.content, body, "保留历史原文，不改存储");
  });
  await t.test("普通师生对话不被卡片回执吞掉；旧事件无卡片也不泄漏全文", () => {
    for (const message of [
      { role: "assistant", content: "请先写出已知量", tutor: { ...state, event: "answer" } },
      { role: "user", content: "请先写出已知量", tutor: { event: "knowledge_card" } },
    ]) {
      assert.match(render(LearningMessageContent, { message }), /请先写出已知量/);
    }
    assert.doesNotMatch(render(LearningMessageContent, { message: { role: "assistant", content: "LONG_CARD", tutor: { event: "knowledge_card" } } }), /LONG_CARD/);
  });
  await t.test("常驻独立区域与空白模板，不生成假卡片或假来源", () => {
    const cards = render(KnowledgeCardsPanel);
    assert.match(cards, /aria-label="知识卡片"/);
    assert.match(cards, /0 张/);
    assert.match(cards, /下载空白模板/);
    assert.doesNotMatch(cards, /class="knowledge-card"/);
    const sources = render(KnowledgeSourcesPanel);
    assert.match(sources, /aria-label="知识来源"/);
    assert.match(sources, /暂未引用知识库内容/);
    assert.doesNotMatch(sources, /class="document-citation"/);
  });
  await t.test("恢复七栏卡片、单张和批量导出，不渲染私有解题字段", () => {
    const html = render(KnowledgeCardsPanel, { state });
    assert.match(html, /导出本张/);
    assert.match(html, /导出全部（1）/);
    assert.match(html, /1 张/);
    assert.match(html, /aria-label="卡片内容"/);
    assert.doesNotMatch(html, /SECRET_REVIEWED_SOLUTION|SECRET_TOKEN/);
    const old = render(KnowledgeCardsPanel, { state: { cards: [{ concept_id: "old", title: "旧卡片" }] } });
    assert.match(old, /旧卡片/);
  });
  await t.test("切换期间不显示上一会话卡片、内容或导出按钮", () => {
    const cards = render(KnowledgeCardsPanel, { state, loading: true });
    assert.match(cards, /aria-busy="true"/);
    assert.match(cards, /正在加载/);
    assert.doesNotMatch(cards, /class="knowledge-card"|导出全部|导出本张/);
    const sources = render(KnowledgeSourcesPanel, { state, loading: true });
    assert.match(sources, /正在加载/);
    assert.doesNotMatch(sources, /class="document-citation"/);
  });
  await t.test("总览来源保留卡片局部引用号、书名、页码与完整版本链接", () => {
    const html = render(KnowledgeSourcesPanel, { state });
    assert.match(html, /引用位置/);
    assert.match(html, /\[3\]/);
    assert.match(html, /第 7 页/);
    assert.match(html, /edition=edition-fixture-1/);
    assert.match(html, /查看引用原文/);
  });
});
