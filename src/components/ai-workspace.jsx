import { useCallback, useEffect, useState } from "react";
import { CircleCheck, LoaderCircle, TriangleAlert } from "lucide-react";
import { AI } from "../pages/AI.jsx";
import { Button } from "./ui.jsx";
import { backgroundTaskLabel, initialBackgroundState, updateBackgroundState } from "./ai-background.js";

export function BackgroundAIStatus({ task, onOpen }) {
  const running = task.state === "running";
  const Icon = running ? LoaderCircle : task.state === "completed" ? CircleCheck : TriangleAlert;
  return <section className="ai-background-status" aria-label="AI 后台任务">
    <Icon size={19} className={running ? "spin" : ""} aria-hidden="true" />
    <div className="grow">
      <strong role="status">{backgroundTaskLabel(task.state)}</strong>
      <p>{running ? task.progress : "返回 AI 学伴查看本轮详情，问题与学习进度已保留。"}</p>
      {task.question && <small title={task.question}>{task.question}</small>}
    </div>
    {running && <span className="ai-background-elapsed" aria-hidden="true">{task.elapsed} 秒</span>}
    <Button onClick={onOpen}>返回 AI 学伴</Button>
  </section>;
}

// Lazily mount once per login, then hide rather than unmount on module switches.
// Do not key this subtree by route/conversation or move it into App's loading branch.
export function AIWorkspace({ active, onOpen, entrySearch }) {
  const [visited, setVisited] = useState(active);
  const [background, setBackground] = useState(initialBackgroundState);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  const onTaskChange = useCallback((task) => {
    setBackground(previous => updateBackgroundState(previous, task, active));
  }, [active]);
  return <>
    {!active && (background.task.state === "running" || background.unread) &&
      <BackgroundAIStatus task={background.task} onOpen={onOpen} />}
    <div className="ai-retained-workspace" hidden={!active} inert={active ? undefined : ""} aria-hidden={!active ? true : undefined}>
      {(active || visited) && <AI active={active} entrySearch={entrySearch} onTaskChange={onTaskChange} />}
    </div>
  </>;
}
