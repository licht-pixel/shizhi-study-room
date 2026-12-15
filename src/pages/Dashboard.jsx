import { useState } from "react";
import {
  Target,
  CheckSquare,
  Timer,
  NotebookPen,
  Sparkles,
  ArrowUpRight,
  ArrowRight,
  Plus,
  Check,
  Play,
  Leaf,
  CircleCheck,
} from "lucide-react";
import { useApp } from "../state/AppContext.jsx";
import {
  Empty,
  Button,
  ActionForm,
  TaskRow,
  CreateTask,
  Metric,
} from "../components/ui.jsx";
import { AI } from "./AI.jsx";

export function Dashboard() {
  const { user, data, go, mutate } = useApp();
  const [newTask, setNewTask] = useState(false);
  const pending = data.tasks.filter((t) => t.status !== "done");
  const done = data.tasks.length - pending.length;
  const minutes = Math.floor(
    data.focus
      .filter((f) => f.day === data.today)
      .reduce((s, f) => s + f.seconds, 0) / 60,
  );
  const checked = data.checkins.some((c) => c.day === data.today);
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">YOUR OWN PACE, YOUR OWN SPACE</div>
          <h1>
            你好，{user.name}
            <span className="greeting-dot">.</span>
          </h1>
          <p>给热爱的事留一点时间。今天，也向前一步。</p>
        </div>
        <Button onClick={() => go("/focus")} tone="dark">
          <Play size={15} /> 开始专注
        </Button>
      </div>
      <div className="dashboard-grid">
        <section className="hero card">
          <div className="hero-content">
            <span className="tag light">
              <Leaf size={13} /> 沉下来，慢慢生长
            </span>
            <h2>
              把远方的目标，
              <br />
              变成今天的一小步。
            </h2>
            <p>
              计划有方向，学习有依据，
              <br />
              每一次专注都值得被看见。
            </p>
            <button className="text-button" onClick={() => go("/plans")}>
              进入我的学习计划 <ArrowUpRight size={18} />
            </button>
          </div>
          <div className="sculpture" aria-hidden="true">
            <div className="orb" />
            <div className="arch" />
            <div className="step s1" />
            <div className="step s2" />
            <div className="step s3" />
            <div className="sprout">
              <i />
              <i />
              <i />
            </div>
            <span className="art-label">
              ONE STEP
              <br />
              AT A TIME.
            </span>
          </div>
        </section>
        <section className="card today-card">
          <div className="section-head">
            <span className="eyebrow">TODAY'S RHYTHM</span>
            <Timer size={18} />
          </div>
          <div
            className="progress-orb"
            style={{
              "--progress": `${data.tasks.length ? Math.round((done / data.tasks.length) * 100) : 0}%`,
            }}
          >
            <div>
              <b>
                {minutes}
                <small>min</small>
              </b>
              <span>今日已专注</span>
            </div>
          </div>
          <div className="today-bottom">
            <span>
              {done} / {data.tasks.length} 个任务完成
            </span>
            <span className="tag">保持节奏</span>
          </div>
        </section>
      </div>
      <div className="metrics">
        <Metric
          label="进行中的目标"
          value={
            data.plans.filter(
              (p) =>
                data.tasks
                  .filter((t) => t.plan_id === p.id)
                  .some((t) => t.status !== "done") ||
                !data.tasks.some((t) => t.plan_id === p.id),
            ).length
          }
          unit="个"
          icon={Target}
        />
        <Metric
          label="等待完成的任务"
          value={pending.length}
          unit="项"
          icon={CheckSquare}
        />
        <Metric
          label="累计打卡"
          value={data.checkins.length}
          unit="天"
          icon={CircleCheck}
        />
        <Metric
          label="学习笔记"
          value={data.notes.length}
          unit="篇"
          icon={NotebookPen}
        />
      </div>
      <div className="two-columns">
        <section className="card">
          <div className="section-head">
            <div>
              <span className="eyebrow">SMALL STEPS</span>
              <h2>接下来，做这几件事</h2>
            </div>
            <button
              className="icon-button"
              onClick={() => setNewTask(true)}
              aria-label="添加任务"
            >
              <Plus size={20} />
            </button>
          </div>
          {pending.length ? (
            pending.slice(0, 4).map((t) => <TaskRow key={t.id} task={t} />)
          ) : (
            <Empty
              title="今天，从一个小目标开始"
              text="不必一次安排很多，先写下最重要的一件事。"
            >
              <Button onClick={() => setNewTask(true)}>
                <Plus size={15} /> 添加第一个任务
              </Button>
            </Empty>
          )}
          <button
            className="text-button footer-link"
            onClick={() => go("/tasks")}
          >
            查看全部任务 <ArrowRight size={15} />
          </button>
        </section>
        <section className="card checkin-card">
          <span className="eyebrow">A MOMENT TO REFLECT</span>
          <h2>留住今天的收获</h2>
          <p>
            不用很长。一点发现、一个突破，
            <br />
            都是属于你的成长记录。
          </p>
          {checked ? (
            <div className="success-block">
              <CircleCheck size={24} />
              <div>
                <strong>今天已经打卡</strong>
                <p>
                  {data.checkins.find((c) => c.day === data.today)?.text ||
                    "认真度过的时间，自有回响。"}
                </p>
              </div>
            </div>
          ) : (
            <ActionForm onSave={(d) => mutate("/checkins", "POST", d, true)}>
              <textarea
                name="text"
                aria-label="今天的收获"
                placeholder="今天我学到了……"
                maxLength={1000}
                rows={3}
              />
              <Button tone="dark" type="submit">
                完成今日打卡 <Check size={15} />
              </Button>
            </ActionForm>
          )}
        </section>
      </div>
      <section className="card companion-banner">
        <div className="ai-icon">
          <Sparkles />
        </div>
        <div className="grow">
          <h3>不只是回答问题，更是一起理解知识。</h3>
          <p>上传自己的资料，让 AI 学伴带着出处为你解惑。</p>
        </div>
        <Button onClick={() => go("/ai")}>
          和学伴聊聊 <ArrowUpRight size={17} />
        </Button>
      </section>
      {newTask && <CreateTask close={() => setNewTask(false)} />}
    </>
  );
}
