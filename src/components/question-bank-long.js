// Each explicit continuation processes saved checkpoints sequentially. Never retry a
// failed request automatically: the provider may already have billed that attempt.
export const isLongRunFinished = (run) =>
  ["completed", "empty"].includes(run.status);
export async function continueQuestionBankRun({
  run,
  advance,
  signal,
  onUpdate = () => {},
}) {
  let current = run;
  while (!isLongRunFinished(current)) {
    signal.throwIfAborted();
    if (current.status === "running")
      throw new Error("当前段仍在处理，请等待进度刷新后再继续");
    const next = await advance(
      current.id,
      {
        expected_part: current.completed_parts + 1,
        confirm_model: current.completed_parts < current.total_parts,
      },
      signal,
    );
    onUpdate(next);
    signal.throwIfAborted();
    if (
      !isLongRunFinished(next) &&
      next.completed_parts <= current.completed_parts
    )
      throw new Error("任务未推进，请刷新进度后再继续；不会自动重复调用模型");
    if (["paused", "running"].includes(next.status))
      throw new Error(next.error || "当前任务已暂停或仍在处理，请刷新后再继续");
    current = next;
  }
  return current;
}
export function longRunError(error, stopped) {
  if (stopped)
    return "已停止当前提取；已完成段落保留。请等待进度刷新，再从未完成段继续。当前段可能已产生费用。";
  if (
    /草稿|回答连接|回答未完成|Failed to fetch|NetworkError/i.test(error.message)
  )
    return "提取连接中断，请刷新分段进度；已完成段落保留，未完成段不会自动重试。重试可能再次计费。";
  return error.message;
}
