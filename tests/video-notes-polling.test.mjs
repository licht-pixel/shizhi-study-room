import test from "node:test";
import assert from "node:assert/strict";
import {
  pollVideoNotes,
  videoReadError,
} from "../src/components/video-notes-polling.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function advance(t, milliseconds) {
  t.mock.timers.tick(milliseconds);
  await flush();
}
function setup(t, load, overrides = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const data = [],
    errors = [],
    signals = [];
  const stop = pollVideoNotes({
    load: (signal) => {
      signals.push(signal);
      return load(signal);
    },
    onData: (value) => data.push(value),
    onError: (error, retry) => errors.push({ error, ...retry }),
    shouldContinue: (value) => value.status === "notes",
    interval: 100,
    retryDelay: 200,
    maxRetryDelay: 800,
    requestTimeout: 1000,
    ...overrides,
  });
  t.after(stop);
  return { data, errors, signals, stop };
}

test("读取失败后自动恢复同一任务，完成后停止，不触发生成请求", async (t) => {
  let calls = 0;
  const state = setup(t, async () => {
    calls++;
    if (calls === 1) return { status: "notes", sections: ["已有正文"] };
    if (calls === 2) throw new TypeError("network unavailable");
    return { status: "completed", sections: ["已有正文"] };
  });
  await flush();
  await advance(t, 100);
  assert.equal(state.errors.length, 1);
  assert.equal(state.errors[0].retrying, true);
  assert.equal(state.data[0].sections[0], "已有正文");
  await advance(t, 200);
  assert.equal(state.data.at(-1).status, "completed");
  await advance(t, 10000);
  assert.equal(calls, 3);
});

for (const status of [408, 429, 502, 503])
  test(`HTTP ${status} 按退避重读`, async (t) => {
    let calls = 0;
    const state = setup(t, async () => {
      if (++calls === 1)
        throw Object.assign(new Error("temporary"), { status });
      return { status: "completed" };
    });
    await flush();
    assert.equal(state.errors[0].retryInMs, 200);
    await advance(t, 199);
    assert.equal(calls, 1);
    await advance(t, 1);
    assert.equal(state.data.at(-1).status, "completed");
  });

for (const status of [400, 401, 403, 404, 410])
  test(`HTTP ${status} 保留错误但不无限重试`, async (t) => {
    const state = setup(t, async () => {
      throw Object.assign(new Error("permanent"), {
        status,
        code: "INVALID_RESPONSE",
      });
    });
    await flush();
    assert.equal(state.errors[0].retrying, false);
    assert.equal(state.errors[0].retryInMs, null);
    await advance(t, 10000);
    assert.equal(state.signals.length, 1);
  });

test("连续断线退避封顶，成功读取后重置重试间隔", async (t) => {
  let calls = 0;
  const state = setup(t, async () => {
    if (++calls === 5) return { status: "notes" };
    throw new TypeError("offline");
  });
  await flush();
  for (const delay of [200, 400, 800, 800]) await advance(t, delay);
  assert.deepEqual(
    state.errors.map((x) => x.retryInMs),
    [200, 400, 800, 800],
  );
  await advance(t, 100);
  assert.equal(state.errors.at(-1).retryInMs, 200);
});

test("挂起请求超时取消后才重连，不产生并行读取", async (t) => {
  let calls = 0;
  const state = setup(t, (signal) => {
    if (++calls > 1) return Promise.resolve({ status: "completed" });
    return new Promise((_, reject) =>
      signal.addEventListener(
        "abort",
        () => reject(new DOMException("aborted", "AbortError")),
        { once: true },
      ),
    );
  });
  await advance(t, 999);
  assert.equal(calls, 1);
  await advance(t, 1);
  assert.equal(state.signals[0].aborted, true);
  assert.match(state.errors[0].error.message, /读取超时/);
  await advance(t, 200);
  assert.equal(calls, 2);
  assert.equal(state.data.at(-1).status, "completed");
});

test("切换任务/卸载会取消读取，迟到响应不更新新页面", async (t) => {
  let finish;
  const state = setup(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  state.stop();
  assert.equal(state.signals[0].aborted, true);
  finish({ status: "notes", id: "old-job" });
  await flush();
  await advance(t, 10000);
  assert.equal(state.data.length, 0);
  assert.equal(state.errors.length, 0);
  assert.equal(state.signals.length, 1);
});

test("卸载后的 AbortError 不显示错误且不重连", async (t) => {
  const state = setup(
    t,
    (signal) =>
      new Promise((_, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        ),
      ),
  );
  state.stop();
  await flush();
  await advance(t, 10000);
  assert.equal(state.errors.length, 0);
  assert.equal(state.signals.length, 1);
});

test("200 无效响应会重读，不当作成功任务终止轮询", async (t) => {
  let calls = 0;
  const state = setup(t, async () => {
    if (++calls === 1)
      throw Object.assign(new Error("invalid response"), {
        status: 200,
        code: "INVALID_RESPONSE",
      });
    return { status: "completed" };
  });
  await flush();
  await advance(t, 200);
  assert.equal(state.data.at(-1).status, "completed");
});

test("错误提示区分读取来源并明确不会重新调用AI生成", () => {
  assert.equal(videoReadError("任务详情", null), "");
  assert.match(
    videoReadError("任务详情", new Error("offline"), { retrying: true }),
    /任务详情.*自动重新连接.*不会重复生成笔记/,
  );
  assert.doesNotMatch(
    videoReadError("环境检查", new Error("forbidden"), { retrying: false }),
    /自动重新连接/,
  );
});
