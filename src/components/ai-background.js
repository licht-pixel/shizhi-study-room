// Pure status transitions; no global store, browser storage, prompt, or credentials.
// The owning workspace is keyed by the authenticated user and dies on logout.
export const initialBackgroundState = { task: { state: "idle" }, unread: false };

export function learningTaskSnapshot({ activity = "", progress = "", elapsed = 0, question = "", outcome = null } = {}) {
  const running = !!activity && !["load", "delete"].includes(activity);
  return {
    state: running ? "running" : activity ? "idle" : outcome || "idle",
    progress: running ? progress || "正在处理…" : "",
    elapsed,
    question: question.slice(0, 120),
  };
}

export function updateBackgroundState(previous, task, visible) {
  const settled = previous.task.state === "running" && ["completed", "error", "cancelled"].includes(task.state);
  return {
    task,
    unread: visible || ["running", "idle"].includes(task.state) ? false : previous.unread || settled,
  };
}

export function backgroundTaskLabel(state) {
  return {
    running: "AI 正在后台处理",
    completed: "AI 本轮处理已完成",
    error: "AI 本轮处理失败，草稿已保留",
    cancelled: "AI 本轮已停止，草稿已保留",
  }[state] || "";
}

// Entry links may select a mode only for a blank, idle workspace.
export function emptyWorkspaceEntryMode({ search = "", conversationId = "", messageCount = 0, activity = "" } = {}) {
  if (conversationId || messageCount || activity) return null;
  const mode = new URLSearchParams(search).get("mode");
  return ["chat", "knowledge", "mixed", "tutor", "plan"].includes(mode) ? mode : null;
}
