import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { initialBackgroundState, learningTaskSnapshot, updateBackgroundState, backgroundTaskLabel, emptyWorkspaceEntryMode } from "../src/components/ai-background.js";

for (const activity of ["send", "recognize", "locate"]) {
  test("后台状态覆盖学习任务：" + activity, () => {
    const task = learningTaskSnapshot({ activity, progress: "正在复核…", elapsed: 25, question: "合成题", outcome: "error" });
    assert.equal(task.state, "running");
    assert.equal(task.progress, "正在复核…");
    assert.equal(task.elapsed, 25);
  });
}
test("历史读取、删除与空闲不冒充模型后台任务", () => {
  for (const activity of ["load", "delete", ""]) {
    assert.equal(learningTaskSnapshot({ activity }).state, "idle");
    assert.equal(learningTaskSnapshot({ activity }).progress, "");
  }
});
test("导航只影响未读标志，进度与同一任务保持", () => {
  const task = learningTaskSnapshot({ activity: "send", progress: "解题复核", elapsed: 12, question: "U=6 V" });
  let state = updateBackgroundState(initialBackgroundState, task, true);
  for (const visible of [false, true, false, true, false]) {
    state = updateBackgroundState(state, task, visible);
    assert.equal(state.task, task);
    assert.equal(state.unread, false);
  }
});
for (const outcome of ["completed", "error", "cancelled"]) {
  test("后台结束结果只提醒未查看的一轮：" + outcome, () => {
    let state = updateBackgroundState(initialBackgroundState, learningTaskSnapshot({ activity: "send" }), false);
    const task = learningTaskSnapshot({ outcome });
    state = updateBackgroundState(state, task, false);
    assert.equal(state.unread, true);
    assert.equal(state.task.state, outcome);
    state = updateBackgroundState(state, task, false);
    assert.equal(state.unread, true, "重复进度通知不得清掉未读");
    state = updateBackgroundState(state, task, true);
    assert.equal(state.unread, false);
    state = updateBackgroundState(state, task, false);
    assert.equal(state.unread, false, "已查看结果不得反复提醒");
    assert.ok(backgroundTaskLabel(outcome));
  });
}
test("前台完成不产生后台未读；新任务清理上轮结果", () => {
  let state = updateBackgroundState(initialBackgroundState, learningTaskSnapshot({ activity: "send" }), true);
  state = updateBackgroundState(state, learningTaskSnapshot({ outcome: "completed" }), true);
  assert.equal(state.unread, false);
  state = updateBackgroundState({ ...state, unread: true }, learningTaskSnapshot({ activity: "recognize" }), false);
  assert.equal(state.unread, false);
  assert.equal(state.task.state, "running");
});
test("摘要限制长度且不带附件、密钥或私有解题信息", () => {
  const task = learningTaskSnapshot({ question: "题".repeat(200), private_solution: "SECRET", token: "SECRET" });
  assert.equal(task.question.length, 120);
  assert.doesNotMatch(JSON.stringify(task), /SECRET/);
});
test("用户级常驻工作区不落入路由和加载的卸载分支", () => {
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.ok(app.includes('<AIWorkspace key={`ai:${user.id}`}'));
  assert.ok(!app.includes('"/ai": AI'));
  assert.ok(app.includes('path === "/ai" ? null : Page'));
  assert.ok(app.indexOf("<AIWorkspace") < app.indexOf(") : loading ? ("));
  const shell = readFileSync(new URL("../src/components/ai-workspace.jsx", import.meta.url), "utf8");
  assert.ok(shell.includes('hidden={!active}'));
  assert.ok(shell.includes('inert={active ? undefined : ""}'));
  assert.ok(shell.includes('(active || visited) && <AI'));
  assert.doesNotMatch(shell, /localStorage|sessionStorage|AbortController|\.abort\(/);
  const page = readFileSync(new URL("../src/pages/AI.jsx", import.meta.url), "utf8");
  assert.ok(page.includes('useEffect(() => () => controllerRef.current?.abort(), []);'));
  assert.ok(page.includes('if (!active || !tutor'));
  assert.ok(page.includes('[active, id, messages, tutor, activity, referenceOpen]'));

});
test("后台状态渲染及延迟挂载", async (t) => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { BackgroundAIStatus, AIWorkspace } = await vite.ssrLoadModule("/src/components/ai-workspace.jsx");
  const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
  const hidden = render(AIWorkspace, { active: false });
  assert.match(hidden, /hidden=""/);
  assert.match(hidden, /inert=""/);
  assert.doesNotMatch(hidden, /对话内容|AI 后台任务/);
  const running = render(BackgroundAIStatus, { task: learningTaskSnapshot({activity:"send",progress:"正在复核…",elapsed:17,question:"测试题"}) });
  assert.match(running, /AI 正在后台处理/);
  assert.match(running, /正在复核…|17 秒|返回 AI 学伴/);
  for (const outcome of ["completed", "error", "cancelled"]) {
    const html = render(BackgroundAIStatus, {task:learningTaskSnapshot({outcome})});
    assert.ok(html.includes(backgroundTaskLabel(outcome)));
    assert.doesNotMatch(html, /class="spin"/);
  }
});

test("跨模块入口模式仅适用于空闲新对话，保留进行中和既有会话", () => {
  for (const mode of ["chat", "knowledge", "mixed", "tutor", "plan"]) {
    assert.equal(emptyWorkspaceEntryMode({ search: "?mode=" + mode }), mode);
    for (const occupied of [{ conversationId: "saved" }, { messageCount: 2 }, { activity: "send" }, { activity: "recognize" }, { activity: "load" }]) {
      assert.equal(emptyWorkspaceEntryMode({ search: "?mode=" + mode, ...occupied }), null);
    }
  }
  assert.equal(emptyWorkspaceEntryMode({ search: "?mode=invalid" }), null);
  assert.equal(emptyWorkspaceEntryMode(), null);
});
