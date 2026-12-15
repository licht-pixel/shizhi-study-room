import { useCallback, useEffect, useState } from "react";
import { QuestionBanks } from "../pages/QuestionBanks.jsx";
import { Button } from "./ui.jsx";
export function QuestionBankWorkspace({ active, entrySearch, onOpen }) {
  const [visited, setVisited] = useState(active),
    [task, setTask] = useState({ state: "idle" });
  const onTaskChange = useCallback((value) => setTask(value), []);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  useEffect(() => {
    if (active && !["idle", "running"].includes(task.state))
      setTask({ state: "idle" });
  }, [active, task.state]);
  return (
    <>
      {!active && task.state !== "idle" && (
        <section className="innovation-entry" aria-label="题库后台任务">
          <div className="grow">
            <strong>
              {task.state === "running"
                ? "题库正在整理中"
                : task.state === "completed"
                  ? "新题库已保存"
                  : "题库任务未完成"}
            </strong>
            <p role="status">{task.message}</p>
          </div>
          <Button onClick={onOpen}>返回题库</Button>
        </section>
      )}
      <div
        hidden={!active}
        inert={active ? undefined : ""}
        aria-hidden={!active ? true : undefined}
      >
        {(active || visited) && (
          <QuestionBanks
            active={active}
            entrySearch={entrySearch}
            onTaskChange={onTaskChange}
          />
        )}
      </div>
    </>
  );
}
