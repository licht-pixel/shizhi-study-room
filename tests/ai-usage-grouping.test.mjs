import test from "node:test";
import assert from "node:assert/strict";
import { groupRecentUsage } from "../src/components/ai-usage.js";

test("最近调用按 trace 分批，保留接口的新到旧顺序和每个阶段原记录", () => {
  const calls = [
    { trace_id: "new", stage: "answer", input_tokens: 11, output_tokens: 3 },
    { trace_id: "new", stage: "solution-review", input_tokens: 7, output_tokens: 2 },
    { trace_id: "old", stage: "answer", input_tokens: 5, output_tokens: 1 },
    { trace_id: "new", stage: "plan", input_tokens: 13, output_tokens: 4 },
  ];
  const groups = groupRecentUsage(calls);
  assert.deepEqual(groups.map((group) => group.traceId), ["new", "old"]);
  assert.deepEqual(groups[0].calls, [calls[0], calls[1], calls[3]]);
  assert.deepEqual(groups[1].calls, [calls[2]]);
  assert.deepEqual(groups.map(({ inputKnown, outputKnown }) => [inputKnown, outputKnown]),
    [[31, 9], [5, 1]]);
  assert.deepEqual(calls.map((call) => call.stage),
    ["answer", "solution-review", "answer", "plan"]);
});

test("缺失用量分别计为未知，真实零 token 不算未知", () => {
  const [batch] = groupRecentUsage([
    { trace_id: "one", input_tokens: 0, output_tokens: 0 },
    { trace_id: "one", input_tokens: null, output_tokens: 8 },
    { trace_id: "one", input_tokens: 19, output_tokens: undefined },
    { trace_id: "one", input_tokens: -1, output_tokens: "12" },
  ]);
  assert.equal(batch.inputKnown, 19);
  assert.equal(batch.outputKnown, 8);
  assert.equal(batch.inputUnknown, 2);
  assert.equal(batch.outputUnknown, 2);
});

test("30 笔窗口只累计可见记录，不能推断被截断批次的账单总量", () => {
  const visible = [
    ...Array.from({ length: 29 }, (_, index) => ({
      trace_id: `batch-${index}`, input_tokens: 1, output_tokens: 2,
    })),
    { trace_id: "partial-batch", input_tokens: 3, output_tokens: null },
  ];
  const groups = groupRecentUsage(visible);
  assert.equal(visible.length, 30);
  assert.equal(groups.length, 30);
  assert.deepEqual(groups.at(-1), {
    traceId: "partial-batch", calls: [visible.at(-1)],
    inputKnown: 3, outputKnown: 0, inputUnknown: 0, outputUnknown: 1,
  });
  assert.deepEqual(groupRecentUsage([]), []);
});
