import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyInquiry, parseInitialInquiry, parseInquiryTurn } from "../server/diagnostic-inquiry.mjs";
import { diagnosticInput, inquiryInitialFixture, inquiryTurnFixture } from "./helpers/diagnostics-fixture.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const active = () => parseInitialInquiry(JSON.stringify(inquiryInitialFixture()), { work: diagnosticInput.work });
const row = state => ({ id: "session-rendering-fixture", ...diagnosticInput, state, sources: [], version: 1, draft: {}, draft_version: 1 });

test("电脑端鉴别首屏和链接入口可达，不替代旧诊断工作区", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { Context } = await vite.ssrLoadModule("/src/state/AppContext.jsx");
  const { DiagnosticsWorkspace } = await vite.ssrLoadModule("/src/components/diagnostics-workspace.jsx");
  const { DiagnosticInquiry, InquiryReport } = await vite.ssrLoadModule("/src/components/diagnostic-inquiry.jsx");
  const render = (Component, props = {}) => renderToStaticMarkup(React.createElement(Context.Provider, { value: { go() {}, setDiagnosticSeed() {} } }, React.createElement(Component, props)));
  const html = render(DiagnosticInquiry);
  for (const label of ["逐轮鉴别追问", "完整题目", "原始作答或具体困惑", "保留可能错因并开始追问", "可续接的鉴别记录", "最多6轮", "个人模型设置"]) assert.ok(html.includes(label), label);
  assert.equal((html.match(/maxLength="5000"/g) || []).length, 2);
  const entry = render(DiagnosticsWorkspace, { active: true, entrySearch: "?inquiry=session-rendering-fixture" });
  assert.match(entry, /逐轮鉴别结果/); assert.match(entry, /原诊断报告 · 两步补救/);
  assert.match(render(DiagnosticsWorkspace, { active: false }), /hidden=""/);
  assert.doesNotMatch(render(DiagnosticsWorkspace, { active: false }), /textarea/);
  const report = render(InquiryReport, { session: row(active()), reply: "保留的回答草稿" });
  for (const label of ["AI推测，不是客观确诊", "当前唯一追问", "为什么问这个", "原始作答", "4×200=800ns", "本次题目与原始作答（固定版本）", "保存回答草稿", "保留的回答草稿", "逐轮证据与排除理由", "模型补充、待核对"]) assert.ok(report.includes(label), label);
  assert.equal((report.match(/<form/g) || []).length, 1); assert.equal((report.match(/<textarea/g) || []).length, 1);
  const draft = render(InquiryReport, { session: { ...row(emptyInquiry()), busy: true } });
  assert.match(draft, /重试建立假设/); assert.match(draft, /<button[^>]*disabled=""[^>]*>重试建立假设/);
  assert.doesNotMatch(draft, /提交本轮回答/);
});

test("电脑端报告渲染支持、排除、恢复、谨慎小结与真实教材引用", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { InquiryReport } = await vite.ssrLoadModule("/src/components/diagnostic-inquiry.jsx");
  const render = session => renderToStaticMarkup(React.createElement(InquiryReport, { session }));
  let state = active();
  const reply = "我把第二个字安排在200ns启动";
  state = parseInquiryTurn(JSON.stringify(inquiryTurnFixture({ hypotheses: state.hypotheses, current_reply: { round: 1, reply } })), { state, work: diagnosticInput.work, reply });
  const first = render(row(state)); assert.match(first, /原话支持，仍待核对/); assert.match(first, /暂时排除，可被新证据恢复/); assert.match(first, /第1轮原话/); assert.match(first, /不是独立答对或长期掌握的证明/);
  const correction = "我修正前面的说法，其实应在50ns启动";
  const change = inquiryTurnFixture({ hypotheses: state.hypotheses, current_reply: { round: 2, reply: correction } }, { information: "contradictory", finish: true });
  change.updates.forEach((h, i) => { h.status = "uncertain"; h.evidence[0].effect = i ? "supports" : "refutes"; });
  state = parseInquiryTurn(JSON.stringify(change), { state, work: diagnosticInput.work, reply: correction });
  const final = render(row(state));
  for (const label of ["本次鉴别小结", "发现矛盾，需核对", "仍未确定", "针对性的下一步", "针对性补救 · AI讲解", correction, "第2轮原话"]) assert.ok(final.includes(label), label);
  assert.doesNotMatch(final, /textarea|当前唯一追问/);
  const source = { chunk_id: "chunk-fixture", doc_id: "doc-fixture", edition_id: "edition-fixture", page_number: 4, title: "合成教材", content: "逐个标记启动时间" };
  state.summary.source_indices = [1]; const cited = render({ ...row(state), sources: [source] });
  assert.match(cited, /href="\/knowledge\?/); assert.match(cited, /合成教材/); assert.match(cited, /逐个标记启动时间/);
  state.stop_reason = "round_limit"; assert.match(render(row(state)), /已达到6轮上限/);
  state.hypotheses[0].cause = '<script>alert("x")</script>';
  assert.doesNotMatch(render(row(state)), /<script>/);
});

test("恢复契约贯穿 App、持久工作区、模式与服务端草稿，不存入浏览器共享存储", () => {
  const app = read("../src/App.jsx"), shell = read("../src/components/diagnostics-workspace.jsx"), page = read("../src/pages/Diagnostics.jsx"), inquiry = read("../src/components/diagnostic-inquiry.jsx");
  assert.match(app, /<DiagnosticsWorkspace[^>]*entrySearch=/);
  assert.match(shell, /<Diagnostics[^>]*entrySearch=\{entrySearch\}/);
  assert.match(page, /new URLSearchParams\(entrySearch\)\.has\("inquiry"\)/);
  assert.match(page, /<DiagnosticInquiry[^>]*entrySearch=\{entrySearch\}/);
  assert.match(inquiry, /new URLSearchParams\(entrySearch\)\.get\("inquiry"\)/);
  assert.match(inquiry, /setReply\(result\.draft\.reply \|\| ""\)/);
  assert.match(inquiry, /draft_version: session\.draft_version/);
  assert.match(inquiry, /saved\.version === target\.version/);
  assert.match(inquiry, /draft_version: saved\.draft_version/);
  assert.match(inquiry, /resuming\.kind; target = resuming\.target/);
  assert.match(inquiry, /request_id: retry\.current\.request_id/);
  assert.match(inquiry, /onClick=\{\(\) => generate\("retry"\)\}/);
  assert.doesNotMatch(inquiry, /localStorage|sessionStorage|fingerprint\.includes/);
  assert.match(inquiry, /if \(!active \|\| !entrySearch\) \{ lastEntry\.current = ""; return; \}/);
  assert.match(inquiry, /setPendingOpen\(id\)/); assert.match(inquiry, /beforeunload/);
});
