import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { filterBankQuestions, mayLeaveReview, bankNameForFile } from "../src/components/question-bank-utils.js";
import { objective } from "./helpers/question-bank.mjs";

test("题库筛选不改原数据，未保存编辑保护不提前清除状态", () => {
  const items = [{ ...objective, status: "draft" }, { ...objective, stem: "ROM", status: "approved" }];
  assert.equal(filterBankQuestions(items, "ram", "draft").length, 0);
  assert.equal(filterBankQuestions(items, "存储器", "draft").length, 1);
  assert.equal(filterBankQuestions(items, "rom", "approved").length, 1);
  const state = { dirty: true, saving: false }; let calls = 0;
  assert.equal(mayLeaveReview(state, { confirm: () => false }), false);
  assert.equal(mayLeaveReview(state, { confirm: () => true }), true);
  assert.equal(state.dirty, true, "异步练习/删除失败时仍保护编辑器");
  assert.equal(mayLeaveReview({ ...state, saving: true }, { notify: () => calls++ }), false);
  assert.equal(calls, 1);
});

test("题库常驻隔离、查询入口、异步响应与编辑保护接线", () => {
  const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
  const app = read("../src/App.jsx"), page = read("../src/pages/QuestionBanks.jsx"), shell = read("../src/components/question-bank-workspace.jsx");
  for (const [name, prefix] of [["AIWorkspace", "ai"], ["QuestionBankWorkspace", "question-banks"], ["DiagnosticsWorkspace", "diagnostics"]]) {
    assert.ok(app.includes("<" + name + " key={`" + prefix + ":${user.id}`}"), name + " 必须使用模块+账户的唯一key，避免常驻页面重复挂载");
  }
  assert.match(app, /path === "\/question-banks" \? null/);
  assert.match(shell, /hidden=\{!active\}/); assert.match(shell, /inert=/);
  assert.match(page, /controller.current\?\.abort\(\)/);
  assert.match(page, /beforeunload/); assert.match(page, /readCardBankEntry\(entrySearch\)/);
  assert.match(page, /ticket !== detailTicket.current/);
  assert.match(page, /if \(leaveReview\(\)\) \{/); assert.match(page, /setPractice\(result.questions\)/);
  assert.match(page, /next\?\.id !== question\?\.id/);
  assert.doesNotMatch(page, /localStorage|sessionStorage/);
  assert.match(read("../src/pages/KnowledgeCards.jsx"), /go\(cardBankHref\(ids\)\)/);
});

test("电脑端题库首屏、审核冲突与无答案练习静态渲染", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { Context } = await vite.ssrLoadModule("/src/state/AppContext.jsx");
  const { QuestionBanks, QuestionReview, QuestionPractice } = await vite.ssrLoadModule("/src/pages/QuestionBanks.jsx");
  const { QuestionBankWorkspace } = await vite.ssrLoadModule("/src/components/question-bank-workspace.jsx");
  const render = (Component, props = {}) => renderToStaticMarkup(React.createElement(Context.Provider, { value: { go() {}, notify() {} } }, React.createElement(Component, props)));
  const hidden = render(QuestionBankWorkspace, { active: false }); assert.match(hidden, /hidden=""/); assert.doesNotMatch(hidden, /textarea/);
  const page = render(QuestionBanks);
  for (const text of ["我的题库", "文件", "知识卡片", "审核"]) assert.ok(page.includes(text), text);
  const question = { ...objective, id: "q", bank_id: "b", revision: 1, status: "draft", origin: "file", conflicts: [{ answer: "A", options: objective.options }, { answer: "B", options: objective.options }], sources: [{ kind: "file", title: "合成题.txt", quote: "<script>alert(1)</script>" }] };
  const review = render(QuestionReview, { question }); assert.match(review, /答案冲突/); assert.match(review, /确认题目与答案/); assert.doesNotMatch(review, /<script>/);
  const practice = render(QuestionPractice, { bankId: "b", questions: [question] }); assert.match(practice, /提交作答/); assert.doesNotMatch(practice, /参考答案|RAM断电丢失内容|答案冲突/);
});

test("选文件保留自定义题库名，仅空白或上次默认名随文件更新", () => {
  assert.equal(bankNameForFile("自定义专题", undefined, "memory.txt"), "自定义专题");
  assert.equal(bankNameForFile("", undefined, "memory.txt"), "memory · 题库");
  assert.equal(bankNameForFile("  ", undefined, "练习.v2.docx"), "练习.v2 · 题库");
  assert.equal(bankNameForFile("memory · 题库", "memory.txt", "chapter2.aiken"), "chapter2 · 题库");
  assert.equal(bankNameForFile("自定义专题", "memory.txt", "chapter2.json"), "自定义专题");
  assert.equal(bankNameForFile("自定义专题", "memory.txt", null), "自定义专题");
  const page = readFileSync(new URL("../src/pages/QuestionBanks.jsx", import.meta.url), "utf8");
  assert.ok(page.includes("bankNameForFile(current, file?.name, value.name)"));
});
