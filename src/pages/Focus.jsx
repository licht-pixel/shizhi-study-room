import { useState, useEffect } from "react";
import { Timer, Play, Square } from "lucide-react";
import { api, displayDate, duration } from "../api.js";
import { FocusExitPanel } from "../components/focus-exit.jsx";
import { useApp } from "../state/AppContext.jsx";
import { Empty, Button, PageTitle } from "../components/ui.jsx";

export function Focus({ entrySearch = "" }) {
  const { data, refresh, go, notify } = useApp();
  const ticketId = new URLSearchParams(entrySearch).get("ticket");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [tickets, setTickets] = useState([]), [cursor, setCursor] = useState(null);
  async function loadTickets(before) {
    const result = await api(`/focus-exit${before ? `?before=${encodeURIComponent(before)}` : ""}`);
    setTickets(old => before ? [...old, ...result.items] : result.items); setCursor(result.next_cursor);
  }
  useEffect(() => { loadTickets().catch(e => setError(e.message)); }, []);
  async function toggleTimer() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await api(active ? "/focus/stop" : "/focus/start", "POST", active ? { focus_id: active.id } : { label: label || "自由专注" });
      // A workspace refresh failure must not hide a successfully stopped timer.
      await refresh().catch(e => notify(`记录已保存，列表刷新失败：${e.message}`, true));
      if (result.ticket_id) { go(`/focus?ticket=${encodeURIComponent(result.ticket_id)}`); await loadTickets(); }
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function openExit(focusId) {
    try { const ticket = await api("/focus-exit", "POST", { focus_id: focusId }); go(`/focus?ticket=${encodeURIComponent(ticket.id)}`); await loadTickets(); }
    catch (e) { setError(e.message); }
  }
  const active = data.focus.find((f) => f.ended_at === null);
  const [time, setTime] = useState(Date.now());
  const [label, setLabel] = useState("");
  useEffect(() => {
    const t = setInterval(() => setTime(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const seconds = active
    ? Math.min(
        14400,
        Math.max(0, Math.floor((time - active.started_at) / 1000)),
      )
    : 0;
  return (
    <>
      <PageTitle
        title="专注空间"
        subtitle="暂时放下杂念，只和眼前的这一件事相处。"
      />
      <section className="card focus-card">
        <span className="tag">
          <span className="status-dot doing" />{" "}
          {active ? "专注进行中 · 关闭页面后仍保留计时" : "准备好开始了吗"}
        </span>
        <div className="focus-time">{duration(seconds)}</div>
        {active ? (
          <h3>{active.label}</h3>
        ) : (
          <input
            className="focus-label"
            aria-label="专注主题"
            value={label}
            maxLength={120}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="这一段时间，你想专注做什么？"
          />
        )}
        <Button
          tone="dark"
          disabled={busy}
          onClick={toggleTimer}
        >
          {active ? (
            <>
              <Square size={16} /> 结束并记录
            </>
          ) : (
            <>
              <Play size={16} /> 开始这一段专注
            </>
          )}
        </Button>
        <p className="fineprint">
          时长由服务器记录 · 单次最多计入 4 小时 · 非自动学习行为验证
        </p>
      </section>
      {error && <p role="alert">{error} <Button onClick={() => { refresh().catch(e => setError(e.message)); loadTickets().catch(e => setError(e.message)); }}>刷新已保存记录</Button></p>}
      {ticketId && <FocusExitPanel key={ticketId} ticketId={ticketId} onSaved={() => loadTickets().catch(e => setError(e.message))} />}
      <section className="card focus-exit-history"><h2>保存的出门条</h2><p className="fineprint">可以稍后回来；计时不是学习效果证明，回忆不自动判分。</p>
        {tickets.map(ticket => <a key={ticket.id} href={`/focus?ticket=${encodeURIComponent(ticket.id)}`} onClick={e => { e.preventDefault(); go(e.currentTarget.getAttribute("href")); }}>{ticket.topic} · {{ pending: "待回忆", deferred: "稍后回来", answered: "已保存回忆", skipped: "已跳过" }[ticket.status]}</a>)}
        {cursor && <Button onClick={() => loadTickets(cursor).catch(e => setError(e.message))}>更多出门条</Button>}
      </section>
      <section className="card">
        <h2>最近的专注</h2>
        {data.focus
          .filter((f) => f.ended_at !== null)
          .slice(0, 10)
          .map((f) => (
            <div className="list-row" key={f.id}>
              <Timer size={18} />
              <div className="grow">
                <strong>{f.label}</strong>
                <small>{displayDate(f.started_at)}</small>
              </div>
              <b>{duration(f.seconds)}</b>
              <Button onClick={() => openExit(f.id)}>回忆出门条</Button>
            </div>
          ))}
        {!data.focus.some((f) => f.ended_at !== null) && (
          <Empty
            title="第一段专注，等你开启"
            text="把学习时光，一段一段积累起来。"
          />
        )}
      </section>
    </>
  );
}
