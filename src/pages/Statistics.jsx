import { Target, Timer, NotebookPen, CircleCheck } from "lucide-react";
import { localDay } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Metric, PageTitle } from "../components/ui.jsx";

export function Statistics() {
  const { data } = useApp();
  const total = data.focus.reduce((s, f) => s + f.seconds, 0);
  const done = data.tasks.filter((t) => t.status === "done").length;
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - 13 + i);
    const day = localDay(d);
    return {
      day,
      minutes: Math.floor(
        data.focus
          .filter((f) => f.day === day)
          .reduce((s, f) => s + f.seconds, 0) / 60,
      ),
    };
  });
  const max = Math.max(30, ...days.map((x) => x.minutes));
  return (
    <>
      <PageTitle title="学习统计" subtitle="看见积累，也看见下一步的方向。" />
      <div className="metrics">
        <Metric
          label="累计专注"
          value={(total / 3600).toFixed(1)}
          unit="小时"
          icon={Timer}
        />
        <Metric
          label="任务完成率"
          value={
            data.tasks.length ? Math.round((done / data.tasks.length) * 100) : 0
          }
          unit="%"
          icon={Target}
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
      <section className="card">
        <div className="section-head">
          <h2>近 14 天专注趋势</h2>
          <span className="tag">北京时间 · 分钟</span>
        </div>
        <div className="bar-chart" role="img" aria-label="每日专注分钟柱状图">
          {days.map((d) => (
            <div className="bar-column" key={d.day}>
              <span>{d.minutes}</span>
              <div className="bar-track">
                <div
                  style={{ height: `${Math.max(2, (d.minutes / max) * 100)}%` }}
                />
              </div>
              <small>{d.day.slice(5)}</small>
            </div>
          ))}
        </div>
      </section>
      <div className="two-columns">
        <section className="card">
          <h2>打卡印记</h2>
          <div className="heatmap">
            {Array.from({ length: 84 }, (_, i) => {
              const date = new Date();
              date.setDate(date.getDate() - 83 + i);
              const day = localDay(date);
              const c = data.checkins.find((x) => x.day === day);
              return (
                <span
                  key={day}
                  title={`${day}${c ? ` 已打卡：${c.text}` : " 未打卡"}`}
                  className={c ? "lit" : ""}
                />
              );
            })}
          </div>
          <p className="fineprint">最近 84 天，每个格子是一日的坚持。</p>
        </section>
        <section className="card">
          <h2>复盘记录</h2>
          {data.checkins.slice(0, 5).map((c) => (
            <div className="reflection" key={c.id}>
              <small>{c.day}</small>
              <p>{c.text || "今日已完成学习打卡。"}</p>
            </div>
          ))}
          {!data.checkins.length && (
            <p>在学习概览里完成今日打卡，写下你的第一条复盘。</p>
          )}
        </section>
      </div>
    </>
  );
}
