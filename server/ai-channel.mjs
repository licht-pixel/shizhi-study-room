import { HttpError } from "./security.mjs";

// One same-origin POST; no new session endpoint or externally accessible stream.
export function createAnswerChannel(req, res) {
  const streaming = String(req.headers.accept || "").includes(
    "application/x-ndjson",
  );
  const controller = new AbortController();
  let ended = false,
    heartbeat;
  const write = (value) => {
    if (streaming && !ended && !res.destroyed)
      res.write(JSON.stringify(value) + "\n");
  };
  const close = () => {
    if (!ended) controller.abort(new HttpError(499, "请求已停止，草稿保留"));
    clearInterval(heartbeat);
  };
  res.once("close", close);
  if (streaming) {
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    heartbeat = setInterval(() => write({ type: "ping" }), 15000);
    heartbeat.unref();
  }
  return {
    signal: controller.signal,
    onDelta: (text) => write({ type: "delta", text }),
    onProgress: (message) => write({ type: "progress", message }),
    result(value) {
      controller.signal.throwIfAborted();
      write({ type: "result", data: value });
      ended = true;
      if (streaming) res.end();
      else res.json(value);
    },
    fail(error) {
      if (!streaming) throw error;
      write({
        type: "error",
        error:
          error.status && error.status !== 500
            ? error.message
            : "服务器处理失败，草稿已保留，请稍后重试",
      });
      ended = true;
      res.end();
    },
    dispose() {
      clearInterval(heartbeat);
      res.removeListener("close", close);
    },
  };
}
