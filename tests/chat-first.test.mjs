import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { fitComposerInput, isComposerSendKey } from "../src/components/composer-input.js";

test("聊天输入：仅 Ctrl/Command+Enter 发送，换行和中文候选确认不会误发送", () => {
  const key = { key: "Enter" };
  assert.equal(isComposerSendKey({ ...key, ctrlKey: true }), true);
  assert.equal(isComposerSendKey({ ...key, metaKey: true }), true);
  for (const extra of [{}, { shiftKey: true }, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { ctrlKey: true, isComposing: true }, { ctrlKey: true, nativeEvent: { isComposing: true } }, { ctrlKey: true, keyCode: 229 }, { ctrlKey: true, nativeEvent: { keyCode: 229 } }, { ctrlKey: true, key: "a" }]) {
    assert.ok(!isComposerSendKey({ ...key, ...extra }));
  }
});

test("聊天输入：短文42px、长文112px封顶、清空回落、后台隐藏不改尺寸", () => {
  const input = { clientWidth: 400, scrollHeight: 38, style: {} };
  fitComposerInput(input); assert.equal(input.style.height, "42px");
  input.scrollHeight = 90; fitComposerInput(input); assert.equal(input.style.height, "92px");
  input.scrollHeight = 1800; fitComposerInput(input); assert.equal(input.style.height, "112px");
  input.scrollHeight = 38; fitComposerInput(input); assert.equal(input.style.height, "42px");
  input.clientWidth = 0; input.style.height = "80px";
  fitComposerInput(input); assert.equal(input.style.height, "80px");
  assert.doesNotThrow(() => fitComposerInput(null));
});

test("对话优先：所有教学交互默认折叠重复题目、保留辅助操作和语义", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { TutorComposer } = await vite.ssrLoadModule("/src/components/tutor-guidance.jsx");
  const render = (state, extra = {}) => renderToStaticMarkup(React.createElement(TutorComposer, { compact: true, state, question: "未发出的草稿", setQuestion: () => {}, busy: false, onSend: () => {}, ...extra }));
  const base = { flow: "guided-learning-v3", status: "active", current_question: "请先辨认已知量", revision: 4 };
  await t.test("start/answer/追问/卡片/旧状态全部紧凑而非只追问时折叠", () => {
    for (const interaction of [undefined, "start", "answer", "follow_up", "clarification", "acknowledgement", "hint"]) {
      const html = render({ ...base, interaction });
      assert.match(html, /tutor-composer-compact/);
      assert.match(html, /<details class="reader-note" aria-label="当前待答问题">/);
      assert.match(html, /查看本步练习/);
      assert.match(html, /请先辨认已知量/);
      assert.match(html, /<details class="tutor-confusion-details">/);
      assert.match(html, /class="tutor-input-row"/);
      assert.match(html, /rows="1"/);
      assert.match(html, /未发出的草稿/);
      assert.match(html, /给一点提示/);
      assert.match(html, /这个知识点我不懂/);
      assert.equal((html.match(/type="submit"/g) || []).length, 1);
      assert.doesNotMatch(html, /回到本题 · 当前待答问题|<p class="fineprint">/);
    }
  });
  await t.test("busy 禁用所有发送与输入，切换时保留草稿", () => {
    const html = render(base, { busy: true, busyLabel: "切换中…" });
    assert.match(html, /切换中…/);
    assert.equal((html.match(/disabled=""/g) || []).length, 5);
    assert.match(html, /未发出的草稿/);
  });
  await t.test("空草稿禁用发送但可要提示/制卡；完成后不再作答", () => {
    const empty = render(base, { question: "" });
    assert.equal((empty.match(/disabled=""/g) || []).length, 1);
    const done = render({ ...base, status: "completed" });
    assert.match(done, /本轮练习已保存/);
    assert.doesNotMatch(done, /<textarea|type="submit"/);
  });
  await t.test("初次开题教材与识图授权流程仍保留", () => {
    const html = render(null);
    assert.match(html, /本轮教材/);
    assert.match(html, /教材关键词/);
    assert.match(html, /截图识题需单独同意并校对/);
    assert.doesNotMatch(html, /tutor-composer-compact/);
  });
});


test("电脑聊天视口高度沿后台常驻包装层传递，隐藏后不影响其他模块", async () => {
  const css = await readFile(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(css, /\.app-shell:has\(> \.main > \.ai-retained-workspace:not\(\[hidden\]\)\)\s*\{[^}]*height: 100dvh;[^}]*overflow: hidden;/);
  assert.match(css, /\.main:has\(> \.ai-retained-workspace:not\(\[hidden\]\)\)/);
  assert.match(css, /\.ai-retained-workspace:not\(\[hidden\]\)\s*\{[^}]*display: flex;[^}]*flex: 1;[^}]*min-height: 0;/);
  assert.match(css, /\.ai-retained-workspace\[hidden\]\s*\{[^}]*display: none !important;/);
  // Anchor the screen-reader label inside its message, not the document scroll area.
  assert.match(css, /\.learning-workspace \.message\.knowledge-card-event\s*\{[^}]*position: relative;/);
  assert.doesNotMatch(css, /:has\(> \.ai-page\)|:has\(> \.main > \.ai-page\)/);
});


test("电脑分栏窗口优先对话：资料按需切换且组件常驻，不中止请求或销毁草稿", async () => {
  const css = await readFile(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const ai = await readFile(new URL("../src/pages/AI.jsx", import.meta.url), "utf8");
  assert.match(css, /container-type: inline-size; container-name: learning;/);
  assert.match(css, /@container learning \(max-width: 900px\)/);
  assert.match(css, /\.chat-layout\.learning-workspace\s*\{ grid-template-columns: minmax\(0, 1fr\); gap: 0;/);
  assert.match(css, /\.learning-workspace > \.learning-reference-column\s*\{ display: none;/);
  assert.match(css, /\.learning-workspace\.references-open > \.learning-reference-column\s*\{ display: grid;/);
  assert.match(css, /\.learning-workspace\.references-open > \.chat-main\s*\{ display: none;/);
  assert.match(ai, /\[referenceOpen, setReferenceOpen\] = useState\(false\)/);
  assert.match(ai, /aria-controls="learning-reference-column" aria-expanded=\{referenceOpen\}/);
  assert.match(ai, /<aside id="learning-reference-column"[^>]*ref=\{referenceRef\} tabIndex=\{-1\}>/);
  assert.match(ai, /<KnowledgeCardsPanel[^>]*active=\{active\}/);
  assert.doesNotMatch(ai, /referenceOpen && \(|referenceOpen && <|key=\{referenceOpen\}/);
});

test("卡片短回执可直接打开独立卡片阅读和导出，不重复显示卡片正文", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { LearningMessageContent } = await vite.ssrLoadModule("/src/components/learning-panels.jsx");
  const message = { role: "assistant", content: "PRIVATE_FULL_CARD_BODY", tutor: { event: "knowledge_card", cards: [{ title: "符号与单位" }] } };
  const html = renderToStaticMarkup(React.createElement(LearningMessageContent, { message, onOpenCard: () => {} }));
  assert.match(html, /<button type="button" class="knowledge-card-open" aria-controls="learning-reference-column">阅读 \/ 导出<\/button>/);
  assert.match(html, /符号与单位/);
  assert.doesNotMatch(html, /PRIVATE_FULL_CARD_BODY/);
});
