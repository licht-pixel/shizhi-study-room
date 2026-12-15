import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("学习证据导航、真实题库入口、提交元数据与请求隔离接线", () => {
  const app = read("../src/App.jsx");
  const banks = read("../src/pages/QuestionBanks.jsx");
  const insights = read("../src/pages/StudyInsights.jsx");
  assert.match(app, /\["\/study-insights", "学习盲区与复习", Target\]/);
  assert.match(app, /"\/study-insights": StudyInsights/);
  for (const [name, prefix] of [["AIWorkspace", "ai"], ["QuestionBankWorkspace", "question-banks"], ["DiagnosticsWorkspace", "diagnostics"]]) {
    assert.ok(app.includes("<" + name + " key={`" + prefix + ":${user.id}`}"), "保留原有常驻工作区");
  }
  assert.match(banks, /new URLSearchParams\(entrySearch\)\.get\("bank"\)/);
  assert.match(banks, /handledBankEntry\.current === entrySearch/);
  assert.match(banks, /bank\?\.id === bankEntry/);
  assert.match(banks, /loading && openingBankId.current === bankEntry/);
  assert.match(banks, /setPendingBankEntry\(\(pending\) => pending === id \? "" : pending\)/);
  assert.match(banks, /shouldDeferCardEntry\(busy, reviewState\.current\) \|\| practice/);
  assert.match(banks, /ticket !== detailTicket\.current \|\| !mounted\.current/);
  assert.match(banks, /setFailedBankId\(id\)/);
  assert.match(banks, /重试打开题库/);
  const practice = read("../src/components/practice-assistance.jsx");
  assert.match(banks, /<PracticeWorkspace/);
  assert.match(practice, /JSON\.stringify\(\[session.id, session.session_revision, kind, body\]\)/);
  assert.match(practice, /session_revision: session.session_revision/);
  assert.match(practice, /disabled=\{!canAnswer\}/);
  assert.match(practice, /confidence: "unknown", assistance: "unknown"/);
  assert.match(practice, /if \(lock.current/);
  assert.match(insights, /<StudyInsightsWorkspace key=\{user\?\.id \|\| "guest"\}/);
  assert.match(insights, /api\("\/study-insights", "GET", undefined, \{ signal: controller.signal \}\)/);
  assert.match(insights, /current = false; controller.abort\(\)/);
  assert.match(insights, /previewTicket.current\+\+; previewRequest.current\?\.abort\(\)/);
  assert.match(insights, /ticket === previewTicket.current/);
  assert.match(insights, /api\("\/study-insights\/plan", "POST", submission.current\)/);
  assert.match(insights, /if \(error.status === 409\)/);
  assert.match(insights, /if \(acknowledged && alive.current\) await refreshWorkspace\(\)/);
  assert.ok(insights.indexOf("setSaved(result)") < insights.indexOf("if (acknowledged && alive.current) await refreshWorkspace()"));
  assert.doesNotMatch(banks + insights, /localStorage|sessionStorage/);
  assert.doesNotMatch(insights, /apiStream\(|"已掌握"|题目深链/);
});

test("电脑端证据、自报与排程静态渲染", async (t) => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { Context } = await vite.ssrLoadModule("/src/state/AppContext.jsx");
  const { QuestionPractice, AttemptEvidenceChoices, AttemptEvidenceFeedback } = await vite.ssrLoadModule("/src/pages/QuestionBanks.jsx");
  const { StudyInsights, EvidenceBoard, ActivityEvidenceBoard, ExamRevisionForm, RevisionSchedule, PlanSaveStatus, snapshotRevisionInputs, revisionPlanSubmission, bankDetailsHref, examDateBounds } = await vite.ssrLoadModule("/src/pages/StudyInsights.jsx");
  const render = (Component, props = {}) => renderToStaticMarkup(React.createElement(Context.Provider, { value: { user: { id: "test-user" }, go() {}, notify() {}, refresh: async () => {} } }, React.createElement(Component, props)));
  const bank = { id: "b1", name: "组成原理", approved_count: 4 };
  const unknown = { bank_id: "b1", bank_name: bank.name, question_id: "u1", revision: 2, category: "unverified", confidence: "unknown", assistance: "unknown", outcome: null, last_attempt_at: null, stem: "修订后的题目" };
  const independent = { ...unknown, question_id: "i1", category: "independent_correct", confidence: "confident", assistance: "independent", outcome: "correct", stem: "独立完成题", last_attempt_at: "2026-10-15T09:00:00Z" };
  const blind = { ...independent, question_id: "e1", category: "blind_spot", outcome: "incorrect", stem: "有把握但答错题" };
  const data = { summary: { blind_spot: 1, needs_review: 0, assisted_correct: 0, independent_correct: 1, unverified: 1 }, banks: [bank], items: [independent, unknown, blind] };
  const schedule = { preview_hash: "hash-one", exam_date: "2026-10-20", daily_minutes: 30, tasks: [
    { question_id: "q1", bank_id: "b1", title: "再次核对同题", due_date: "2026-10-17", minutes: 10, reason: "间隔后复测，不等同新题迁移", phase: "retest" },
    { question_id: "q1", bank_id: "b1", title: "先复习盲区", due_date: "2026-10-15", minutes: 10, reason: "有把握却答错，优先核对依据", phase: "review" },
    { question_id: "q2", bank_id: "b1", title: "核对协助后的理解", due_date: "2026-10-15", minutes: 10, reason: "离开提示再作答", phase: "review" },
  ], total_minutes: 30, unscheduled_count: 2, warnings: ["预算不足，部分复测尚未排入"] };

  await t.test("首屏是真实加载态，不填示例数据", () => {
    const page = render(StudyInsights);
    for (const text of ["学习盲区与复习", "正在读取当前版本的作答证据", "不是监控", "题目修订后", "重复同一道题", "考前复习", "不会自动创建任务"]) assert.ok(page.includes(text), text);
    assert.doesNotMatch(page, /已掌握|示例题库|先复习盲区/);
  });
  await t.test("提交前两组均无默认选项，必选且结果期间锁定", () => {
    const choices = render(AttemptEvidenceChoices);
    for (const text of ["有把握", "不确定", "猜的", "未借助提示", "看过提示", "接受过讲解", "看过答案", "自报记录", "不是监控"]) assert.ok(choices.includes(text), text);
    assert.equal((choices.match(/type="radio"/g) || []).length, 7);
    assert.equal((choices.match(/required=""/g) || []).length, 7);
    assert.doesNotMatch(choices, /checked=""/);
    assert.equal((render(AttemptEvidenceChoices, { disabled: true, confidence: "unsure", assistance: "hint" }).match(/<fieldset disabled=""/g) || []).length, 2);
    const practice = render(QuestionPractice, { bankId: bank.id, questions: [{ id: "q1", revision: 1, type: "single", stem: "哪项是易失性存储器", options: ["RAM", "ROM"], answer: "秘密参考答案", explanation: "秘密解析" }] });
    assert.match(practice, /type="submit"[^>]*disabled=""/);
    assert.doesNotMatch(practice, /秘密参考答案|秘密解析|checked=""/);
  });
  await t.test("学习证据区分未知、自报独立与服务端答案暴露", () => {
    const legacy = render(AttemptEvidenceFeedback, { result: { outcome: "correct" } });
    assert.match(legacy, /尚未核验/);
    assert.match(legacy, /未记录/);
    const own = render(AttemptEvidenceFeedback, { result: { outcome: "correct", learning: { confidence: "confident", assistance: "independent" } }, submittedAssistance: "independent" });
    assert.match(own, /本次自报独立答对/);
    assert.match(own, /不等于掌握/);
    assert.match(own, /href="\/study-insights"/);
    const escalated = render(AttemptEvidenceFeedback, { result: { outcome: "correct", learning: { confidence: "confident", assistance: "answer" } }, submittedAssistance: "independent" });
    assert.match(escalated, /借助帮助答对/);
    assert.match(escalated, /历史结果已经展示过答案/);
    assert.doesNotMatch(escalated, /本次自报独立答对/);
    assert.match(render(AttemptEvidenceFeedback, { result: { outcome: "self_review", learning: { confidence: "confident", assistance: "independent" } } }), /尚未核验/);
  });
  await t.test("空态、筛选空态、错误重试与未知证据都可读", () => {
    const empty = render(EvidenceBoard, { status: "ready", data: { summary: {}, banks: [], items: [] } });
    assert.match(empty, /还没有可用的作答证据/);
    assert.match(empty, /href="\/question-banks"/);
    const error = render(EvidenceBoard, { status: "error", error: "当前服务不可达" });
    assert.match(error, /role="alert"/);
    assert.match(error, /重新读取证据/);
    assert.match(error, /当前服务不可达/);
    const board = render(EvidenceBoard, { status: "ready", data });
    assert.match(board, /尚未核验/);
    assert.match(board, /当前版本尚无结果/);
    assert.match(board, /当前版本未作答/);
    assert.match(board, /本次自报独立答对/);
    assert.doesNotMatch(board, /已掌握/);
    assert.match(board, /href="\/question-banks\?bank=b1"/);
    assert.match(board, /打开所在题库/);
    assert.ok(board.indexOf(blind.stem) < board.indexOf(independent.stem));
    assert.ok(board.indexOf(unknown.stem) < board.indexOf(independent.stem));
    const filtered = render(EvidenceBoard, { status: "ready", data, category: "blind_spot" });
    assert.match(filtered, /有把握但答错题/);
    assert.doesNotMatch(filtered, /独立完成题/);
    assert.match(render(EvidenceBoard, { status: "ready", data, query: "没有的关键词" }), /没有符合筛选的题目/);
    const escaped = render(EvidenceBoard, { status: "ready", data: { ...data, items: [{ ...unknown, stem: "<script>alert(1)</script>", bank_id: "x&question=y" }] } });
    assert.doesNotMatch(escaped, /<script>/);
    assert.match(escaped, /bank=x%26question%3Dy/);
    assert.equal(bankDetailsHref("a/b?c"), "/question-banks?bank=a%2Fb%3Fc");
  });
  await t.test("四类活动明确区分判断来源、未核验与失效回访", () => {
    const html = render(ActivityEvidenceBoard, { data: { activity_summary: { practice: 1, diagnostic: 1, teach_back: 1, focus_exit: 1 }, concepts: [], events: [
      { id: "event1", kind: "diagnostic", assessment_origin: "model", outcome: "uncertain", phase: "reflection", observed_assistance: "none", summary: "<script>unsafe</script>", uncertainty: "依据不足", source_available: true, reopen_url: "/diagnostics?inquiry=owned", created_at: "2026-10-15T09:00:00Z" },
      { id: "event2", kind: "focus_exit", assessment_origin: "self_report", outcome: "self_review", phase: "reflection", source_available: false, created_at: "2026-10-15T09:00:00Z" },
    ] } });
    for (const text of ["错因追问", "反向讲解", "专注出门条", "模型判断", "学生自报", "暂无记录（不证明独立）", "依据不足", "来源已删除"]) assert.ok(html.includes(text), text);
    assert.match(html, /href="\/diagnostics\?inquiry=owned"/); assert.doesNotMatch(html, /<script>|已掌握|\d+%/);
  });
  await t.test("考试表单限制预算和范围，不默认选择题库", () => {
    const form = render(ExamRevisionForm, { banks: [bank, { id: "empty", name: "待审核题库", approved_count: 0 }], draft: { bank_ids: [], exam_date: "", daily_minutes: "30" } });
    assert.match(form, /type="checkbox"/);
    assert.doesNotMatch(form, /checked=""/);
    assert.match(form, /min="10" max="240" step="1"/);
    assert.match(form, /待审核题库/);
    assert.match(form, /暂不可排程/);
    assert.match(form, /1—20/);
    assert.match(form, /未来 90 天/);
    assert.deepEqual({ ...examDateBounds("2026-10-15") }, { min: "2026-10-16", max: "2027-01-13" });
    const locked = render(ExamRevisionForm, { banks: [bank], draft: { bank_ids: [bank.id], exam_date: "", daily_minutes: "30" }, disabled: true, uncertain: true });
    assert.match(locked, /<fieldset disabled=""/);
    assert.match(locked, /沿用同一请求重试/);
    const savedForm = render(ExamRevisionForm, { banks: [bank], draft: { bank_ids: [bank.id], exam_date: "2026-10-20", daily_minutes: "30" }, saved: true });
    assert.match(savedForm, /type="submit"[^>]*disabled=""/);
    assert.match(savedForm, /修改设置可开始新草稿/);
  });
  await t.test("预览按日期分组、给出优先原因与未排入提醒，空排程不伪造", () => {
    assert.match(render(RevisionSchedule), /日程先预览/);
    const html = render(RevisionSchedule, { preview: schedule });
    for (const text of ["3 项任务", "预计共 30 分钟", "每项按 10 分钟估算", "2 项未排入日程", "预算不足", "复测（同题）", "优先核对依据", "不代表新题迁移验证"]) assert.ok(html.includes(text), text);
    assert.ok(html.indexOf("2026-10-15 的复习任务") < html.indexOf("2026-10-17 的复习任务"));
    assert.equal((html.match(/2026-10-15 的复习任务/g) || []).length, 1);
    assert.match(html, /预计 20 分钟/);
    assert.match(render(RevisionSchedule, { preview: { ...schedule, tasks: [], total_minutes: 0 } }), /不会创建空计划/);
  });
  await t.test("不可变预览和稳定请求标识防止不明确网络重试重复导入", () => {
    const draft = { bank_ids: ["b2", "b1"], exam_date: "2026-10-20", daily_minutes: "30" };
    const inputs = snapshotRevisionInputs(draft);
    draft.bank_ids.push("b3");
    draft.daily_minutes = "90";
    assert.equal(inputs.bank_ids.join(","), "b1,b2");
    assert.equal(inputs.daily_minutes, 30);
    assert.ok(Object.isFrozen(inputs));
    assert.ok(Object.isFrozen(inputs.bank_ids));
    let calls = 0;
    const createId = () => `request-${++calls}`;
    const preview = { inputs, result: schedule };
    const first = revisionPlanSubmission(preview, null, createId);
    assert.equal(first.request_id, "request-1");
    assert.strictEqual(revisionPlanSubmission(preview, first, createId), first);
    const regenerated = revisionPlanSubmission({ inputs, result: { ...schedule, preview_hash: "hash-two" } }, first, createId);
    assert.equal(regenerated.request_id, first.request_id);
    assert.equal(regenerated.preview_hash, "hash-two");
    assert.equal(calls, 1);
    const newDraft = revisionPlanSubmission({ inputs: snapshotRevisionInputs(draft), result: schedule }, null, createId);
    assert.equal(newDraft.request_id, "request-2");
    assert.ok(Object.isFrozen(first));
  });
  await t.test("已保存与工作区刷新失败分开，模糊结果只重试同一请求", () => {
    const saved = render(PlanSaveStatus, { saved: { plan_id: "p1", task_count: 3, replayed: false }, refreshError: "连接中断" });
    for (const text of ["复习计划已保存", "3 项任务", "工作区刷新失败", "仅重新刷新工作区", "不要再次导入"]) assert.ok(saved.includes(text), text);
    assert.match(saved, /href="\/tasks"/);
    assert.match(saved, /href="\/plans"/);
    assert.doesNotMatch(saved, /确认并加入/);
    assert.match(render(PlanSaveStatus, { saved: { plan_id: "p1", task_count: 3, replayed: true } }), /无需重复创建/);
    assert.match(render(PlanSaveStatus, { error: "尚未确认是否已保存", uncertain: true }), /原预览、输入和请求标识已保留/);
  });
});
