export async function api(path, method = "GET", body, { signal } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    signal,
    headers: { "Content-Type": "application/json", "X-Study-CSRF": "1" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 401 && !["/login", "/session"].includes(path))
    window.dispatchEvent(new Event("session-expired"));
  let data;
  try {
    data = await response.json();
  } catch (cause) {
    // Aborted reads must remain aborts; HTML/error bodies are not task data.
    if (cause.name === "AbortError") throw cause;
    throw Object.assign(new Error("服务器未返回有效数据，请检查服务是否运行"), {
      status: response.status,
      code: "INVALID_RESPONSE",
    });
  }
  if (!response.ok)
    throw Object.assign(new Error(data?.error || `请求失败 ${response.status}`), {
      status: response.status,
    });
  return data;
}
export const localDay = (date = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export const displayDate = (value) =>
  new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
export const duration = (seconds) =>
  `${Math.floor(seconds / 3600)
    .toString()
    .padStart(2, "0")}:${Math.floor((seconds / 60) % 60)
    .toString()
    .padStart(2, "0")}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;

// Streaming POST with a JSON fallback for older/JSON-only relay deployments.
export async function apiStream(
  path,
  body,
  { signal, onDelta, onProgress } = {},
) {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: {
      "Content-Type": "application/json",
      "X-Study-CSRF": "1",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify(body),
  });
  if (
    !response.ok ||
    !response.headers.get("content-type")?.includes("application/x-ndjson")
  ) {
    const data = await response
      .json()
      .catch(() => ({ error: "服务器未返回有效数据，请检查服务是否运行" }));
    if (!response.ok) {
      if (response.status === 401)
        window.dispatchEvent(new Event("session-expired"));
      throw new Error(data.error || `请求失败 ${response.status}`);
    }
    return data;
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    result,
    size = 0;
  function event(line) {
    if (!line.trim()) return;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error("回答连接格式异常，草稿已保留");
    }
    if (value.type === "error")
      throw new Error(value.error || "回答未完成，草稿已保留");
    if (value.type === "delta" && typeof value.text === "string")
      onDelta?.(value.text);
    if (value.type === "progress" && typeof value.message === "string")
      onProgress?.(value.message);
    if (value.type === "result") result = value.data;
  }
  try {
    while (true) {
      const { value, done } = await reader.read();
      size += value?.length || 0;
      if (size > 4 * 1024 * 1024) throw new Error("回答内容过大，草稿已保留");
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        event(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
      if (done) break;
    }
    if (buffer.trim()) event(buffer);
    if (!result)
      throw new Error("回答连接中断，未保存未完成的回答；草稿和附件已保留");
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
