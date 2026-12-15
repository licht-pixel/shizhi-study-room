import { useCallback, useEffect, useState } from "react";
import { Diagnostics } from "../pages/Diagnostics.jsx";
import { Button } from "./ui.jsx";

// Same lifetime as the signed-in session; route changes only hide this workspace.
export function DiagnosticsWorkspace({ active, onOpen, entrySearch = "" }) {
  const [visited, setVisited] = useState(active);
  const [task, setTask] = useState({ state: "idle" });
  useEffect(() => { if (active) setVisited(true); }, [active]);
  useEffect(() => { if (active && !["running", "idle"].includes(task.state)) setTask({ state: "idle" }); }, [active, task.state]);
  const onTaskChange = useCallback(next => setTask(next), []);
  return <>
    {!active && task.state !== "idle" && <section className="innovation-entry" aria-label="错因诊断后台任务">
      <div className="grow"><strong>{task.state === "running" ? "错因诊断正在后台处理" : task.state === "completed" ? "错因诊断结果已保存" : "错因诊断已停止或未完成"}</strong><p role="status">{task.message}</p></div>
      <Button onClick={onOpen}>返回错因诊断</Button>
    </section>}
    <div hidden={!active} inert={active ? undefined : ""} aria-hidden={!active ? true : undefined}>
      {(active || visited) && <Diagnostics active={active} onTaskChange={onTaskChange} entrySearch={entrySearch} />}
    </div>
  </>;
}
