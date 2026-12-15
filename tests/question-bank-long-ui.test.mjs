import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  continueQuestionBankRun,
  longRunError,
} from "../src/components/question-bank-long.js";

const task = (extra) => ({
  id: "run",
  name: "混合页练习",
  status: "ready",
  page_from: 1,
  page_to: 117,
  total_parts: 3,
  completed_parts: 0,
  found_questions: 0,
  skipped_parts: 0,
  bank_ids: [],
  progress: "等待确认",
  error: "",
  ...extra,
});

test("前端按固定段号串行推进；无题段不阻塞，已保存段不重复提取", async () => {
  const calls = [],
    updates = [],
    controller = new AbortController();
  const result = await continueQuestionBankRun({
    run: task({ completed_parts: 1 }),
    signal: controller.signal,
    advance: async (id, body) => {
      calls.push({ id, ...body });
      return task({
        completed_parts: body.expected_part,
        skipped_parts: 1,
        status: body.expected_part === 3 ? "completed" : "ready",
      });
    },
    onUpdate: (run) => updates.push(run.completed_parts),
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(updates, [2, 3]);
  assert.deepEqual(
    calls.map((x) => x.expected_part),
    [2, 3],
  );
  assert.ok(calls.every((x) => x.confirm_model));
});

test("前端失败不自动重试；取消不会启动下一段", async () => {
  let calls = 0;
  const controller = new AbortController();
  await assert.rejects(
    continueQuestionBankRun({
      run: task(),
      signal: controller.signal,
      advance: async () => {
        calls++;
        throw new Error("模型超时");
      },
    }),
    /超时/,
  );
  assert.equal(calls, 1);
  const seen = [];
  await assert.rejects(
    continueQuestionBankRun({
      run: task(),
      signal: controller.signal,
      advance: async () => {
        calls++;
        controller.abort();
        return task({ completed_parts: 1 });
      },
      onUpdate: (run) => seen.push(run.completed_parts),
    }),
  );
  assert.equal(calls, 2);
  assert.deepEqual(seen, [1]);
});

test("完成/全空直接返回，合并重试不请求模型，无进展或并发时不循环", async () => {
  const signal = new AbortController().signal,
    calls = [];
  const advance = async (id, body) => {
    calls.push(body);
    return task({ status: "completed", completed_parts: 3 });
  };
  for (const status of ["completed", "empty"])
    await continueQuestionBankRun({ run: task({ status }), advance, signal });
  assert.equal(calls.length, 0);
  await continueQuestionBankRun({
    run: task({ status: "paused", completed_parts: 3 }),
    advance,
    signal,
  });
  assert.deepEqual(calls, [{ expected_part: 4, confirm_model: false }]);
  await assert.rejects(
    continueQuestionBankRun({
      run: task(),
      advance: async () => task(),
      signal,
    }),
    /未推进/,
  );
  await assert.rejects(
    continueQuestionBankRun({
      run: task({ status: "running" }),
      advance,
      signal,
    }),
    /仍在处理/,
  );
});

test("题库连接错误不再误报草稿保留，保留具体额度错误", () => {
  assert.doesNotMatch(
    longRunError(new Error("回答连接中断，草稿和附件已保留"), false),
    /草稿/,
  );
  assert.match(longRunError(new Error("失败"), true), /已完成段落保留/);
  assert.equal(longRunError(new Error("个人额度不足"), false), "个人额度不足");
});

test("电脑任务卡显示费用同意、跳过段和恢复入口，空结果不当成失败", async (t) => {
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => server.close());
  const { LongQuestionBankRuns } = await server.ssrLoadModule(
    "/src/components/question-bank-long.jsx",
  );
  const render = (run) =>
    renderToStaticMarkup(
      React.createElement(LongQuestionBankRuns, {
        runs: [run],
        banks: [],
        busy: false,
      }),
    );
  const ready = render(task({ completed_parts: 1, skipped_parts: 1 }));
  for (const text of [
    "已保存 1/3 段",
    "已跳过 1 个无题段",
    "剩余 2 段",
    "可能再次计费",
    "确认并继续提取",
  ])
    assert.ok(ready.includes(text), text);
  assert.match(ready, /disabled=""[^>]*>确认并继续提取/);
  const empty = render(task({ status: "empty", completed_parts: 3 }));
  assert.match(empty, /未识别到题目/);
  assert.doesNotMatch(empty, /确认并继续提取|确认并开始提取/);
  assert.match(
    render(task({ status: "paused", completed_parts: 3 })),
    /重试合并（不调用AI）/,
  );
  const page = readFileSync(
    new URL("../src/pages/QuestionBanks.jsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /needsImmediateModel = needsModel && !estimatesLongRun/);
  assert.match(page, /expected_part|continueQuestionBankRun/);
  const polling = page.slice(
    page.indexOf("const pollingLongIds"),
    page.indexOf("async function continueLongRun"),
  );
  assert.doesNotMatch(polling, /\/advance|apiStream/);
});
