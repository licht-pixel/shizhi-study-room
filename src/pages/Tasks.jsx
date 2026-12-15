import { useState } from "react";
import { Plus, Trash2, NotebookPen } from "lucide-react";
import { useApp } from "../state/AppContext.jsx";
import { Button, CreateTask, EditTask, PageTitle } from "../components/ui.jsx";

export function Tasks() {
  const { data, mutate } = useApp();
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  return (
    <>
      <PageTitle
        title="任务看板"
        subtitle="清晰地开始，专注地推进，踏实地完成。"
      >
        <Button tone="dark" onClick={() => setCreating(true)}>
          <Plus size={16} /> 添加任务
        </Button>
      </PageTitle>
      <div className="toolbar">
        <select
          aria-label="按目标筛选"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">全部目标</option>
          {data.plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </div>
      <div className="kanban">
        {[
          ["todo", "待开始"],
          ["doing", "进行中"],
          ["done", "已完成"],
        ].map(([status, label]) => {
          const tasks = data.tasks.filter(
            (t) => t.status === status && (!filter || t.plan_id === filter),
          );
          return (
            <section className="kanban-column" key={status}>
              <div className="section-head">
                <h2>
                  <i className={`status-dot ${status}`} />
                  {label}
                </h2>
                <span>{tasks.length}</span>
              </div>
              {tasks.map((t) => (
                <article className="card kanban-task" key={t.id}>
                  <small>
                    {data.plans.find((p) => p.id === t.plan_id)?.title ||
                      "独立任务"}
                  </small>
                  <h3>{t.title}</h3>
                  {t.due_date && <p>计划于 {t.due_date}</p>}
                  <div className="row">
                    <select
                      aria-label={`任务状态：${t.title}`}
                      value={status}
                      onChange={(e) =>
                        mutate(`/tasks/${t.id}`, "PATCH", {
                          status: e.target.value,
                        })
                      }
                    >
                      <option value="todo">待开始</option>
                      <option value="doing">进行中</option>
                      <option value="done">已完成</option>
                    </select>
                    <button
                      className="icon-button"
                      aria-label={`编辑任务${t.title}`}
                      onClick={() => setEditing(t)}
                    >
                      <NotebookPen size={15} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label={`删除任务${t.title}`}
                      onClick={() => {
                        if (confirm("删除这个任务？"))
                          mutate(`/tasks/${t.id}`, "DELETE");
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </article>
              ))}
              {!tasks.length && (
                <p className="column-empty">给进步留一点空间</p>
              )}
            </section>
          );
        })}
      </div>
      {editing && <EditTask task={editing} close={() => setEditing(null)} />}
      {creating && <CreateTask close={() => setCreating(false)} />}
    </>
  );
}
