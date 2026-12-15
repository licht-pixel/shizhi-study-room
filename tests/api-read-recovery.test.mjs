import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../src/api.js";

test("API 读取错误保留 HTTP 状态，供只读重连区分断网与已删除任务", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ error: "任务不存在" }), { status: 404 }),
  );
  await assert.rejects(
    api("/video-notes/missing"),
    (error) => error.status === 404 && error.message === "任务不存在",
  );
});

test("200 HTML/损坏 JSON 不能冒充有效任务详情", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("<html>proxy error</html>", { status: 200 }),
  );
  await assert.rejects(
    api("/video-notes/job"),
    (error) => error.code === "INVALID_RESPONSE" && error.status === 200,
  );
});

test("有效 JSON 正常返回，请求仍为同源，传入取消信号不丢失", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/video-notes/job");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.signal, controller.signal);
    assert.equal(options.method, "GET");
    return Response.json({ id: "job", status: "completed" });
  });
  assert.deepEqual(
    await api("/video-notes/job", "GET", undefined, {
      signal: controller.signal,
    }),
    { id: "job", status: "completed" },
  );
});

test("401 即使返回无效正文也通知会话过期，登录和session探测例外", async (t) => {
  const original = globalThis.window;
  const events = [];
  globalThis.window = { dispatchEvent: (event) => events.push(event.type) };
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("unauthorized", { status: 401 }),
  );
  for (const path of ["/video-notes/job", "/login", "/session"])
    await assert.rejects(api(path), (error) => error.status === 401);
  assert.deepEqual(events, ["session-expired"]);
});

test("网络失败和主动取消原样抛出，不返回错误对象冒充数据", async (t) => {
  for (const error of [
    new TypeError("Failed to fetch"),
    new DOMException("cancelled", "AbortError"),
  ]) {
    t.mock.method(globalThis, "fetch", async () => {
      throw error;
    });
    await assert.rejects(api("/video-notes/job"), (actual) => actual === error);
  }
});
