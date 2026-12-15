import { useState, useEffect } from "react";
import { ArrowRight, X, Check, LoaderCircle, Leaf } from "lucide-react";
import Markdown from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { normalizeMathDelimiters } from "./math-text.js";
import { useApp } from "../state/AppContext.jsx";

export function Logo() {
  return (
    <div className="brand">
      <img src="/favicon.svg" alt="" />
      <div>
        <strong>
          数媒<span>自习室</span>
        </strong>
        <small>MAKE ROOM FOR GROWTH</small>
      </div>
    </div>
  );
}

export function Empty({ title, text, children, icon: Icon = Leaf }) {
  return (
    <div className="empty">
      <Icon size={32} strokeWidth={1.3} />
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}

export function Markup({ children, links = true }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkMath, remarkGfm]}
        rehypePlugins={[
          [
            rehypeKatex,
            {
              trust: false,
              strict: "ignore",
              throwOnError: false,
              maxExpand: 1000,
              maxSize: 30,
            },
          ],
        ]}
        components={{
          img: ({ alt }) => <span>[图片：{alt || "未加载远程图片"}]</span>,
          a: ({ href, children }) =>
            links ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {normalizeMathDelimiters(children)}
      </Markdown>
    </div>
  );
}

export function Button({ children, tone = "", ...props }) {
  return (
    <button className={`button ${tone}`} {...props}>
      {children}
    </button>
  );
}

export function Field({ label, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function ActionForm({ onSave, children, className = "" }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <form
      className={className}
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = Object.fromEntries(new FormData(form));
        setBusy(true);
        try {
          await onSave(data, form);
        } catch (error) {
          notify(error.message, true);
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy}>
        {children}
        {busy && (
          <span className="saving" role="status">
            <LoaderCircle size={14} className="spin" /> 处理中…
          </span>
        )}
      </fieldset>
    </form>
  );
}

export function Modal({ title, children, close, className = "" }) {
  useEffect(() => {
    const handler = (e) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [close]);
  return (
    <div className="modal-backdrop">
      <section
        className={`modal card ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="section-head">
          <h2>{title}</h2>
          <button className="icon-button" onClick={close} aria-label="关闭">
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

export function TaskRow({ task }) {
  const { data, mutate } = useApp();
  const plan = data.plans.find((p) => p.id === task.plan_id);
  return (
    <div className="task-row">
      <button
        className={`check ${task.status === "done" ? "checked" : ""}`}
        aria-label={`${task.status === "done" ? "重新打开" : "完成"}任务：${task.title}`}
        onClick={() =>
          mutate(`/tasks/${task.id}`, "PATCH", {
            status: task.status === "done" ? "todo" : "done",
          })
        }
      >
        {task.status === "done" && <Check size={14} />}
      </button>
      <div className="grow">
        <strong className={task.status === "done" ? "strike" : ""}>
          {task.title}
        </strong>
        <small>
          {plan?.title || "自由任务"}
          {task.due_date && ` · ${task.due_date}`}
        </small>
      </div>
      <span className={`tag ${task.status === "doing" ? "purple" : ""}`}>
        {{ todo: "待开始", doing: "进行中", done: "已完成" }[task.status]}
      </span>
    </div>
  );
}

export function CreateTask({ close, planId = "" }) {
  const { data, mutate } = useApp();
  return (
    <Modal title="添加学习任务" close={close}>
      <ActionForm
        onSave={async (d) => {
          await mutate("/tasks", "POST", d, true);
          close();
        }}
      >
        <Field label="任务名称">
          <input
            autoFocus
            name="title"
            required
            maxLength={200}
            placeholder="例如：完成第三章的知识梳理"
          />
        </Field>
        <Field label="所属目标">
          <select name="plan_id" defaultValue={planId}>
            <option value="">独立任务</option>
            {data.plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="计划完成日期">
          <input type="date" name="due_date" />
        </Field>
        <Button tone="dark" type="submit">
          创建任务 <ArrowRight size={16} />
        </Button>
      </ActionForm>
    </Modal>
  );
}

export function Metric({ label, value, unit, icon: Icon }) {
  return (
    <div className="card metric">
      <div>
        <span>{label}</span>
        <div>
          <b>{value}</b>
          <small>{unit}</small>
        </div>
      </div>
      <Icon size={22} strokeWidth={1.5} />
    </div>
  );
}

export function PageTitle({ title, subtitle, children }) {
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">STUDY ROOM / PERSONAL WORKSPACE</div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

export function EditTask({ task, close }) {
  const { data, mutate } = useApp();
  return (
    <Modal title="编辑学习任务" close={close}>
      <ActionForm
        onSave={async (d) => {
          await mutate("/tasks/" + task.id, "PATCH", d, true);
          close();
        }}
      >
        <Field label="任务名称">
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={task.title}
          />
        </Field>
        <Field label="所属目标">
          <select name="plan_id" defaultValue={task.plan_id || ""}>
            <option value="">独立任务</option>
            {data.plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="计划完成日期">
          <input type="date" name="due_date" defaultValue={task.due_date} />
        </Field>
        <Button tone="dark" type="submit">
          保存任务
        </Button>
      </ActionForm>
    </Modal>
  );
}
