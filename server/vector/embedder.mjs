import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
export const contentHash = (text) =>
  createHash("sha256").update(text).digest("hex");
export function validateVectors(vectors, dimensions) {
  if (
    !Array.isArray(vectors) ||
    !vectors.length ||
    !vectors.every(
      (v) =>
        Array.isArray(v) &&
        v.length === dimensions &&
        v.every(Number.isFinite) &&
        v.reduce((a, x) => a + x * x, 0) > 0,
    )
  )
    throw new Error("INVALID_EMBEDDING");
  return vectors;
}
// One bounded CPU worker; questions jump ahead of background indexing between chunks.
export function createEmbedder(config) {
  let worker = null,
    ready = false,
    active = null,
    next = 0,
    stopped = false;
  const queue = [];
  function fail(code) {
    ready = false;
    const w = worker;
    worker = null;
    if (active) {
      clearTimeout(active.timer);
      active.reject(new Error(code));
      active = null;
    }
    for (const p of queue.splice(0)) p.reject(new Error(code));
    if (w) w.terminate().catch(() => {});
  }
  function dispatch() {
    if (!ready || active || !queue.length) return;
    active = queue.shift();
    active.timer = setTimeout(() => fail("EMBEDDING_TIMEOUT"), 120000);
    worker.postMessage({ id: active.id, text: active.text, kind: active.kind });
  }
  function start() {
    if (worker) return;
    worker = new Worker(new URL("./embedding-worker.mjs", import.meta.url), {
      workerData: config,
      execArgv: process.execArgv.filter((x) => !x.startsWith("--input-type")),
    });
    const w = worker;
    const boot = setTimeout(() => {
      if (worker === w && !ready) fail("EMBEDDING_START_TIMEOUT");
    }, 120000);
    w.on("message", (message) => {
      if (worker !== w) return;
      if (message.ready) {
        clearTimeout(boot);
        ready = true;
        dispatch();
        return;
      }
      if (!active || message.id !== active.id) return;
      const p = active;
      active = null;
      clearTimeout(p.timer);
      try {
        if (message.error) throw new Error(message.error);
        p.resolve(validateVectors(message.vectors, config.dimensions));
      } catch (e) {
        p.reject(e);
      }
      dispatch();
    });
    w.on("error", () => {
      clearTimeout(boot);
      if (worker === w) fail("EMBEDDING_UNAVAILABLE");
    });
    w.on("exit", () => {
      clearTimeout(boot);
      if (worker === w) fail("EMBEDDING_STOPPED");
    });
  }
  return {
    embed(text, kind = "document") {
      if (stopped) return Promise.reject(new Error("EMBEDDING_STOPPED"));
      if (typeof text !== "string" || !text.trim() || text.length > 12000)
        return Promise.reject(new Error("INVALID_EMBEDDING_INPUT"));
      if (queue.length >= 12)
        return Promise.reject(new Error("EMBEDDING_BUSY"));
      return new Promise((resolve, reject) => {
        const job = { id: ++next, text, kind, resolve, reject };
        if (kind === "query") queue.unshift(job);
        else queue.push(job);
        start();
        dispatch();
      });
    },
    async stop() {
      stopped = true;
      const w = worker;
      fail("EMBEDDING_STOPPED");
      if (w) await w.terminate();
    },
  };
}
