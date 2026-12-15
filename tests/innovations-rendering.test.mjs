import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("诊断工作区与AI工作区都在路由和加载分支外，切页只隐藏，退出账号才释放", () => {
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.ok(app.includes('<DiagnosticsWorkspace key={`diagnostics:${user.id}`}'));
  assert.ok(!app.includes('"/diagnostics": Diagnostics'));
  assert.ok(app.indexOf("<DiagnosticsWorkspace") < app.indexOf(") : loading ? ("));
  assert.match(app, /path === "\/diagnostics" \? null : path === "\/ai" \? null : Page/);
  const shell = readFileSync(new URL("../src/components/diagnostics-workspace.jsx", import.meta.url), "utf8");
  assert.ok(shell.includes('hidden={!active}'));
  assert.ok(shell.includes('inert={active ? undefined : ""}'));
  assert.ok(shell.includes('(active || visited) && <Diagnostics'));
  assert.doesNotMatch(shell, /localStorage|sessionStorage|AbortController|\.abort\(/);
  const page = readFileSync(new URL("../src/pages/Diagnostics.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /localStorage|sessionStorage/);
  assert.ok(page.includes('requests.current.clear(); job.current?.abort()'));
  assert.ok(page.includes('apiStream('));
  assert.ok(page.includes('onClick={e => navigateSource(e, citationHref(s))}'));
});

test("电脑端诊断与实验室首屏渲染：输入、空态、隐藏工作区、三种实验和预测不泄露答案", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { Context } = await vite.ssrLoadModule("/src/state/AppContext.jsx");
  const { DiagnosticsWorkspace } = await vite.ssrLoadModule("/src/components/diagnostics-workspace.jsx");
  const { ExperimentPanel, Experiments } = await vite.ssrLoadModule("/src/pages/Experiments.jsx");
  const render = (Component, props = {}, context = {}) => renderToStaticMarkup(React.createElement(Context.Provider, { value: { go() {}, setDiagnosticSeed() {}, ...context } }, React.createElement(Component, props)));
  const hidden = render(DiagnosticsWorkspace, { active: false });
  assert.match(hidden, /hidden=""/);
  assert.match(hidden, /inert=""/);
  assert.doesNotMatch(hidden, /textarea|诊断结果/);
  const diagnosis = render(DiagnosticsWorkspace, { active: true });
  for (const text of ["错因诊断", "诊断结果", "题目", "作答", "不是把题目所有知识点都列出来", "正在读取诊断记录"]) assert.ok(diagnosis.includes(text), text);
  assert.equal((diagnosis.match(/maxLength="5000"/g) || []).length, 2);
  for (const [kind, title] of [["sort", "冒泡排序"], ["round-robin", "时间片轮转"], ["memory", "低位交叉存储"]]) {
    const html = render(ExperimentPanel, { initialKind: kind });
    assert.ok(html.includes(`${title} · 参数实验`));
    assert.match(html, /先预测/);
    assert.match(html, /第 1 \/ \d+ 步 · 已暂停/);
    assert.doesNotMatch(html, /P1 \/ P2 \/ P3 周转时间：|连续存储：|交叉存储：/);
    assert.ok(html.includes('aria-pressed="true"'));
  }
  assert.ok(render(Experiments, { entrySearch: "?kind=memory" }).includes("低位交叉存储 · 参数实验"));
  assert.ok(render(Experiments, { entrySearch: "?kind=round-robin" }).includes("时间片轮转 · 参数实验"));
  assert.ok(render(Experiments, { entrySearch: "?kind=unknown" }).includes("冒泡排序 · 参数实验"));
});

test("实验切换与参数变更同批清理预测和播放状态，避免先绘制新实验答案", () => {
  const page = readFileSync(new URL("../src/pages/Experiments.jsx", import.meta.url), "utf8");
  assert.ok(page.includes('function changeParameter(setter, value) { reset(); setter(value); }'));
  assert.ok(page.includes('onClick={() => { reset(); setKind(id); onKindChange?.(id); }}'));
  for (const setter of ["setArray", "setQuantum", "setBanks", "setT", "setR"]) {
    assert.ok(page.includes(`changeParameter(${setter}, `), setter);
  }
  assert.ok(page.includes('useEffect(() => { reset(); setKind('));
  assert.doesNotMatch(page, /useEffect\(reset, /);
  assert.ok(page.includes('aria-label="数组（2—8 个 1—100 的整数）"'));
});
