// Read-only polling: never restart an AI/OCR/ASR operation on a network retry.
export function pollVideoNotes({
  load,
  onData,
  onError,
  shouldContinue = () => true,
  interval = 1800,
  retryDelay = 2000,
  maxRetryDelay = 15000,
  requestTimeout = 20000,
}) {
  let stopped = false,
    timer,
    timeout,
    controller,
    failures = 0;
  const later = (delay) => {
    if (!stopped) timer = setTimeout(poll, delay);
  };
  async function poll() {
    controller = new AbortController();
    let timedOut = false,
      data;
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, requestTimeout);
    try {
      data = await load(controller.signal);
    } catch (error) {
      clearTimeout(timeout);
      if (stopped) return;
      const retrying =
        timedOut ||
        error.status === undefined ||
        error.status === 408 ||
        error.status === 429 ||
        error.status >= 500 ||
        (error.code === "INVALID_RESPONSE" &&
          error.status >= 200 &&
          error.status < 300);
      const retryInMs = retrying
        ? Math.min(maxRetryDelay, retryDelay * 2 ** Math.min(failures++, 10))
        : null;
      onError(
        timedOut ? new Error("读取超时，后台任务不会因此重新生成") : error,
        { retrying, retryInMs },
      );
      if (retrying) later(retryInMs);
      return;
    }
    clearTimeout(timeout);
    if (stopped) return;
    failures = 0;
    onData(data);
    if (shouldContinue(data)) later(interval);
  }
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(timeout);
    controller?.abort();
  };
}

export function videoReadError(scope, error, { retrying } = {}) {
  return error
    ? `${scope}：${error.message}${retrying ? "；正在自动重新连接，不会重复生成笔记。" : "；请重新连接或选择其他任务。"}`
    : "";
}
