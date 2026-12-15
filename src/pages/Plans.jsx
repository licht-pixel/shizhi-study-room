import { useState } from "react";
import { Target, Sparkles, Plus, Trash2 } from "lucide-react";
import { useApp } from "../state/AppContext.jsx";
import {
  Empty,
  Button,
  Field,
  ActionForm,
  Modal,
  TaskRow,
  CreateTask,
  PageTitle,
} from "../components/ui.jsx";
import { AI } from "./AI.jsx";

export function Plans() {
  const { data, mutate, go } = useApp();
  const [editing, setEditing] = useState(null);
  const [taskPlan, setTaskPlan] = useState(null);
  return (
    <>
      <PageTitle title="目标与计划" subtitle="让想做的事，有一条走得通的路。">
        <Button tone="dark" onClick={() => setEditing({})}>
          <Plus size={16} /> 新建目标
        </Button>
      </PageTitle>
      <div className="plan-grid">
        {data.plans.map((p, i) => {
          const tasks = data.tasks.filter((t) => t.plan_id === p.id);
          const done = tasks.filter((t) => t.status === "done").length;
          return (
            <article className="card plan" key={p.id}>
              <div className="section-head">
                <span className={`plan-icon palette-${i % 3}`}>
                  <Target size={23} />
                </span>
                <span className="tag">{p.due_date || "按自己的节奏"}</span>
              </div>
              <h2>{p.title}</h2>
              <p>{p.description || "为这个目标写下一点期待。"}</p>
              <div className="progress-label">
                <span>
                  {done} / {tasks.length} 项任务
                </span>
                <b>
                  {tasks.length ? Math.round((done / tasks.length) * 100) : 0}%
                </b>
              </div>
              <div className="progress-track">
                <div
                  style={{
                    width: `${tasks.length ? (done / tasks.length) * 100 : 0}%`,
                  }}
                />
              </div>
              {tasks.slice(0, 3).map((t) => (
                <TaskRow key={t.id} task={t} />
              ))}
              <div className="row plan-actions">
                <button
                  className="text-button"
                  onClick={() => setTaskPlan(p.id)}
                >
                  <Plus size={15} /> 添加任务
                </button>
                <button className="text-button" onClick={() => setEditing(p)}>
                  编辑
                </button>
                <button
                  className="icon-button"
                  aria-label={`删除目标${p.title}`}
                  onClick={() => {
                    if (confirm("删除目标？其任务将保留为独立任务。"))
                      mutate(`/plans/${p.id}`, "DELETE");
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {!data.plans.length && (
        <section className="card">
          <Empty
            title="所有进步，都始于一个想法"
            text="创建目标，再把它拆成今天能做到的小事。"
          >
            <Button onClick={() => setEditing({})}>
              <Plus size={16} /> 创建学习目标
            </Button>
            <Button onClick={() => go("/ai?mode=plan")}>
              <Sparkles size={16} /> 让 AI 帮我拆解
            </Button>
          </Empty>
        </section>
      )}
      {editing && (
        <Modal
          title={editing.id ? "编辑学习目标" : "新建学习目标"}
          close={() => setEditing(null)}
        >
          <ActionForm
            onSave={async (d) => {
              await mutate(
                editing.id ? `/plans/${editing.id}` : "/plans",
                editing.id ? "PATCH" : "POST",
                d,
                true,
              );
              setEditing(null);
            }}
          >
            <Field label="目标名称">
              <input
                autoFocus
                name="title"
                required
                maxLength={120}
                defaultValue={editing.title}
                placeholder="我想要掌握……"
              />
            </Field>
            <Field label="学习策略 / 目标描述">
              <textarea
                name="description"
                rows={4}
                maxLength={3000}
                defaultValue={editing.description}
              />
            </Field>
            <Field label="目标日期">
              <input
                name="due_date"
                type="date"
                defaultValue={editing.due_date}
              />
            </Field>
            <Button tone="dark" type="submit">
              保存目标
            </Button>
          </ActionForm>
        </Modal>
      )}
      {taskPlan !== null && (
        <CreateTask planId={taskPlan} close={() => setTaskPlan(null)} />
      )}
    </>
  );
}
