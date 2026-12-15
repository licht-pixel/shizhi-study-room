import { useEffect, useRef, useState } from "react";
import { api, apiStream, displayDate } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Markup } from "./ui.jsx";
import { citationHref } from "./document-links.js";
import "../styles/diagnostic-inquiry.css";

export const hypothesisLabels = { candidate: "候选解释", supported: "原话支持，仍待核对", ruled_out: "暂时排除，可被新证据恢复", uncertain: "未确定" };
const sessionLabels = { draft: "生成未完成，可重试", active: "等待你的回答", completed: "本次鉴别已结束" };
const quoteLabels = { supports: "支持", refutes: "反证", context: "上下文，非确诊依据" };
function Evidence({ items }) {
  return items.length ? <ul className="inquiry-quotes">{items.map((item, i) => <li key={`${item.turn}:${i}`}><small>{item.turn === 0 ? "原始作答" : `第${item.turn}轮原话`} · {quoteLabels[item.effect]}</small><blockquote>{item.quote}</blockquote></li>)}</ul> : <p className="fineprint">尚无足以支持或排除的原话证据。</p>;
}
export function InquiryReport({ session, go = () => {}, busy = false, reply = "", onReply = () => {}, onSubmit = () => {}, onSaveDraft = () => {}, onRetry = () => {} }) {
  if (!session) return <section className="card" aria-label="逐轮鉴别结果"><h2>先保留不同解释，不急着定错因</h2><p>2–3个候选错因，一次一个鉴别问题；回答不足时继续澄清，矛盾证据可以恢复已排除的解释。</p><p>最多6轮，证据仍不够就保留未决，不强行确诊，也不推断长期掌握。</p></section>;
  const { state, sources } = session;
  function navigate(event, href) {
    if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) { event.preventDefault(); go(href); }
  }
  return <section className="card inquiry-report" aria-label="逐轮鉴别结果" aria-busy={busy}>
    <div className="inquiry-heading"><h2>{state.concept || "等待建立假设"}</h2><span>{sessionLabels[state.status]} · {state.round}/{state.max_rounds}轮</span></div>
    <p className="reader-note">AI推测，不是客观确诊：{state.uncertainty}</p>
    <details><summary>本次题目与原始作答（固定版本）</summary><h3>题目</h3><Markup links={false}>{session.question}</Markup><h3>原始作答</h3><Markup links={false}>{session.work}</Markup></details>
    {state.status === "draft" && <div className="reader-note"><p>仅输入已保存，尚未完成模型生成；没有假设被确认为结论。</p><Button disabled={busy || session.busy} onClick={onRetry}>重试建立假设</Button></div>}
    <div className="inquiry-hypotheses">{state.hypotheses.map(h => <article key={h.id} className={`inquiry-hypothesis inquiry-${h.status}`}><span>{h.id.toUpperCase()} · {hypothesisLabels[h.status]}</span><h3>{h.cause}</h3><Markup links={false}>{h.reason}</Markup><Evidence items={h.evidence} />{h.source_indices.length > 0 && <small>教材依据：{h.source_indices.map(n => `[${n}]`).join(" ")}</small>}</article>)}</div>
    {state.question && <section className="inquiry-question" aria-label="当前唯一追问"><span>{state.question.kind === "clarify" ? "先澄清，再判断" : "鉴别追问"} · 第{state.round + 1}轮</span><h3>{state.question.text}</h3><p><strong>为什么问这个：</strong>{state.question.why}</p><p className="fineprint">区分 {state.question.targets.map(id => id.toUpperCase()).join(" / ")}，不要求你猜老师想听的答案。</p>
      <form onSubmit={e => { e.preventDefault(); onSubmit(); }}><label>你的回答（也可以说明不知道或条件缺失）<textarea rows={4} maxLength={3000} required disabled={busy || session.busy} value={reply} onChange={e => onReply(e.target.value)} /></label><div className="lab-controls"><Button type="submit" disabled={busy || session.busy || !reply.trim()}>提交本轮回答</Button><Button type="button" disabled={busy || session.busy} onClick={onSaveDraft}>保存回答草稿</Button></div><small>提交前可保存草稿，刷新后从历史继续；提交失败时服务器保留本轮原话。</small></form>
    </section>}
    {state.summary && <section className="inquiry-summary" aria-label="鉴别小结"><h3>{state.status === "completed" ? "本次鉴别小结" : "当前暂时小结"}</h3>{state.stop_reason === "round_limit" && <p className="reader-note">已达到6轮上限；未确定的错因继续保留，不强行确认。</p>}<Markup links={false}>{state.summary.conclusion}</Markup><p>仍未确定：{state.summary.uncertainty}</p><h4>针对性的下一步</h4><Markup links={false}>{state.summary.next_step}</Markup><h4>针对性补救 · AI讲解</h4><Markup links={false}>{state.summary.remediation}</Markup>{!state.summary.source_indices.length && <p className="fineprint">模型补充、待核对；没有可引用的教材支持。</p>}<p>教材引用：{state.summary.source_indices.map(n => `[${n}]`).join(" ") || "无"}</p><small>本记录属于模型判断和讲解后的学习活动，不是独立答对或长期掌握的证明。</small></section>}
    <details className="inquiry-trail"><summary>逐轮证据与排除理由（{state.trail.length}轮）</summary>{!state.trail.length && <p>回答追问后，原话与每次判断变更会保存在这里。</p>}{state.trail.map(turn => <article key={turn.round}><h3>第{turn.round}轮：{turn.question.text}</h3><p>鉴别理由：{turn.question.why}</p><blockquote>{turn.reply}</blockquote><p>{turn.information === "insufficient" ? "信息仍不足" : turn.information === "contradictory" ? "发现矛盾，需核对" : "已收到可分析信息"} · {turn.uncertainty}</p>{turn.decisions.map(d => <section key={d.id}><strong>{d.id.toUpperCase()}：{hypothesisLabels[d.from]} → {hypothesisLabels[d.to]}</strong><p>{d.reason}</p><Evidence items={d.evidence} /></section>)}</article>)}</details>
    <details><summary>可核对的教材原文（{sources.length}条）</summary>{sources.map((s, i) => <article key={s.chunk_id}><h4>[{i + 1}] {s.title}</h4>{citationHref(s) && <a href={citationHref(s)} onClick={e => navigate(e, citationHref(s))}>定位教材原文</a>}<Markup links={false}>{s.content}</Markup></article>)}{!sources.length && <p>未检索到可用教材，本次说明是模型补充、待核对。</p>}</details>
  </section>;
}

export function DiagnosticInquiry({ active = true, entrySearch = "", onTaskChange, books = [], booksError = "", onLoadBooks }) {
  const { go } = useApp();
  const [question, setQuestion] = useState(""), [work, setWork] = useState(""), [documentId, setDocumentId] = useState("");
  const [session, setSession] = useState(null), [reply, setReply] = useState("");
  const [history, setHistory] = useState([]), [cursor, setCursor] = useState(null), [loading, setLoading] = useState(true), [historyError, setHistoryError] = useState("");
  const [busy, setBusy] = useState(""), [progress, setProgress] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [pendingOpen, setPendingOpen] = useState(null), [deleteTarget, setDeleteTarget] = useState(null);
  const mounted = useRef(false), controllers = useRef(new Set()), lock = useRef(false), job = useRef(null), retry = useRef(null), listJob = useRef(null), lastEntry = useRef("");
  const running = busy === "generate", dirty = reply !== (session?.draft?.reply || "");
  const unavailable = documentId && !books.some(b => b.id === documentId);
  function controller() { const c = new AbortController(); controllers.current.add(c); return c; }
  async function loadHistory(before = null) {
    listJob.current?.abort(); const c = controller(); listJob.current = c; setLoading(true); setHistoryError("");
    try {
      const result = await api(`/diagnostic-inquiries?limit=20${before ? `&before=${encodeURIComponent(before)}` : ""}`, "GET", undefined, { signal: c.signal });
      if (c.signal.aborted || !mounted.current) return;
      setHistory(rows => before ? [...rows, ...result.items.filter(row => !rows.some(x => x.id === row.id))] : result.items); setCursor(result.next_cursor);
    } catch (e) { if (!c.signal.aborted && mounted.current) setHistoryError(e.message); }
    finally { controllers.current.delete(c); if (!c.signal.aborted && mounted.current) setLoading(false); }
  }
  useEffect(() => { mounted.current = true; loadHistory(); return () => { mounted.current = false; for (const c of controllers.current) c.abort(); controllers.current.clear(); }; }, []);
  useEffect(() => {
    if (!dirty && !question && !work && !busy) return;
    const warn = e => { e.preventDefault(); e.returnValue = ""; }; window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, question, work, busy]);
  useEffect(() => {
    if (!active || !entrySearch) { lastEntry.current = ""; return; }
    const id = new URLSearchParams(entrySearch).get("inquiry");
    if (!id || lastEntry.current === id) return;
    lastEntry.current = id;
    if (!/^[a-zA-Z0-9_-]{16,80}$/.test(id)) { setError("鉴别链接格式无效"); return; }
    if (lock.current || dirty) setPendingOpen(id); else open(id);
  }, [entrySearch, active]);
  async function operate(kind, action) {
    if (lock.current) return; lock.current = true; setBusy(kind); setError(""); setNotice(""); const c = controller();
    try { await action(c.signal); } catch (e) { if (!c.signal.aborted && mounted.current) setError(e.message); }
    finally { controllers.current.delete(c); lock.current = false; if (mounted.current) setBusy(""); }
  }
  function open(id, confirmed = false) {
    if (!confirmed && (dirty || lock.current)) { setPendingOpen(id); return; }
    operate("open", async signal => {
      const result = await api(`/diagnostic-inquiries/${encodeURIComponent(id)}`, "GET", undefined, { signal });
      if (signal.aborted) return;
      setSession(result); setReply(result.draft.reply || ""); retry.current = null; setPendingOpen(null); setDeleteTarget(null);
      setNotice(result.busy ? "该记录仍有请求处理中；可以稍后刷新，不会自动调用模型。" : "已恢复服务器保存的状态和回答草稿；左侧新题草稿不变。");
    });
  }
  async function generate(kind = "start", target = session) {
    if (lock.current) return;
    const resuming = kind === "retry" ? retry.current : null;
    if (kind === "retry" && !resuming) return;
    if (resuming) {
      kind = resuming.kind; target = resuming.target;
      if (kind === "turn" && target.state.status === "active" && reply.trim() !== resuming.payload.reply) {
        setError("回答已修改；请提交当前回答作为新请求，或恢复原回答后重试。"); return;
      }
    }
    const initial = kind === "start", input = initial ? resuming?.payload || { question: question.trim(), work: work.trim(), document_id: documentId || null } : null;
    if (initial && (!input.question || !input.work || unavailable) || !initial && (!target || target.state.status === "active" && !reply.trim())) return;
    const draftStart = !initial && target.state.status === "draft";
    const path = initial || draftStart ? "/diagnostic-inquiries" : `/diagnostic-inquiries/${target.id}/turns`;
    const payload = initial ? input : draftStart ? { question: target.question, work: target.work, document_id: target.document_id } : { version: target.version, reply: reply.trim() };
    const fingerprint = JSON.stringify([path, payload]);
    const restoredId = !initial && (draftStart || target.draft.reply === payload.reply) ? target.draft.request_id : null;
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, request_id: restoredId || crypto.randomUUID(), kind, target, payload };
    lock.current = true; setBusy("generate"); setError(""); setNotice(""); const c = controller(); job.current = c;
    const message = "正在逐字分析，保留不同解释…"; setProgress(message); onTaskChange?.({ state: "running", message });
    try {
      const result = await apiStream(path, { ...payload, request_id: retry.current.request_id }, { signal: c.signal,
        onProgress: message => { if (!c.signal.aborted && mounted.current) { setProgress(message); onTaskChange?.({ state: "running", message }); } } });
      if (!mounted.current || c.signal.aborted) return;
      setSession(result); setReply(result.draft.reply || ""); retry.current = null;
      setNotice("本轮状态和原话已保存。模型支持某个解释不等于客观确诊。");
      onTaskChange?.({ state: "completed", message: result.state.status === "completed" ? "鉴别小结已保存，未决原因仍被保留。" : "假设与下一条鉴别问题已保存，等待你的回答。" });
      await loadHistory();
    } catch (e) {
      if (!mounted.current) return;
      const message = c.signal.aborted ? "已停止生成，未完成内容不会冒充结论；输入保留。若停止前已保存，请刷新记录核对。" : e.message;
      setError(message); onTaskChange?.({ state: "error", message });
      if (!c.signal.aborted) {
        // A failed turn still saves its draft; refresh only its version, never replace local work.
        if (!initial && !draftStart) {
          try {
            const saved = await api(`/diagnostic-inquiries/${target.id}`, "GET", undefined, { signal: c.signal });
            if (mounted.current && !c.signal.aborted && saved.version === target.version)
              setSession(current => current?.id === saved.id && current.version === saved.version
                ? { ...current, draft: saved.draft, draft_version: saved.draft_version, busy: saved.busy } : current);
          } catch { /* Keep the failed request and local reply available if the read also fails. */ }
        }
        await loadHistory();
      }
    } finally { controllers.current.delete(c); job.current = null; lock.current = false; if (mounted.current) { setBusy(""); setProgress(""); } }
  }
  function saveDraft() {
    operate("draft", async signal => {
      const result = await api(`/diagnostic-inquiries/${session.id}/draft`, "PUT", { version: session.version, draft_version: session.draft_version, reply }, { signal });
      if (!signal.aborted) { setSession(result); retry.current = null; setNotice("回答草稿已保存到账号，刷新后可继续。"); }
    });
  }
  function remove() {
    const target = deleteTarget;
    operate("delete", async signal => {
      await api(`/diagnostic-inquiries/${target.id}`, "DELETE", {}, { signal });
      if (signal.aborted) return;
      if (session?.id === target.id) { setSession(null); setReply(""); retry.current = null; }
      setDeleteTarget(null); setNotice("该鉴别、回执与对应学习证据已删除；新题草稿保留。"); await loadHistory();
    });
  }
  return <div className="inquiry-workspace"><div className="innovation-hero"><span>多错因 · 可续接 · 不强行确诊</span><h1>逐轮鉴别追问</h1><p>让学生原话逐步支持或排除候选解释，记录每次变化的理由。</p><small>建立假设1次模型请求，每个回答1次，最多6轮；沿用个人模型设置与账号预算。</small></div>
    {error && <p role="alert" className="reader-note">{error} {retry.current && <Button disabled={!!busy} onClick={() => generate("retry")}>重试同一请求</Button>}</p>}
    {notice && <p role="status" className="lab-result">{notice}</p>}
    {running && <div className="inquiry-heading"><p role="status">{progress} 切换模块不会停止请求。</p><Button onClick={() => job.current?.abort()}>停止本次生成</Button></div>}
    {pendingOpen && <div className="reader-note" role="alert"><p>新链接或记录将切换当前鉴别。未保存的本轮输入不会自动覆盖服务器草稿，请先保存草稿；左侧新题输入始终保留。</p><Button disabled={!!busy} onClick={() => open(pendingOpen, true)}>确认打开服务器记录</Button><Button disabled={!!busy} onClick={() => setPendingOpen(null)}>保留当前输入</Button></div>}
    <div className="inquiry-layout"><div><form className="card diagnosis-form" onSubmit={e => { e.preventDefault(); if (dirty) setError("当前回答尚未保存，请先保存回答草稿后新建鉴别。"); else generate(); }}><h2>开始新的多错因鉴别</h2><label>完整题目<textarea required rows={4} maxLength={5000} disabled={!!busy} value={question} onChange={e => setQuestion(e.target.value)} /></label><label>原始作答或具体困惑<textarea required rows={5} maxLength={5000} disabled={!!busy} value={work} onChange={e => setWork(e.target.value)} /></label><label>教材范围<select disabled={!!busy} value={documentId} onChange={e => setDocumentId(e.target.value)}><option value="">我的知识库（最多4条原文）</option>{unavailable && <option value={documentId}>原教材已不可用，请重新选择</option>}{books.map(b => <option key={b.id} value={b.id}>{b.title}</option>)}</select></label>{booksError && <p role="alert">教材列表读取失败：{booksError} <button type="button" onClick={onLoadBooks}>重新读取教材</button></p>}<Button type="submit" disabled={!!busy || !!unavailable || !question.trim() || !work.trim()}>保留可能错因并开始追问</Button><small>题目和原作答提交后固定保存；需要修改时新建记录。<button type="button" onClick={() => go("/settings")}>个人模型设置</button></small></form>
      <section className="card diagnosis-history" aria-label="鉴别历史"><div className="inquiry-heading"><h3>可续接的鉴别记录</h3><Button disabled={!!busy || loading} onClick={() => loadHistory()}>刷新记录</Button></div>{historyError && <p role="alert">记录读取失败：{historyError} <button disabled={!!busy} onClick={() => loadHistory()}>重试历史</button></p>}{loading && <p role="status">正在读取鉴别历史…</p>}{!history.length && !loading && !historyError && <p>还没有鉴别记录。失败或停止后的输入也可以从这里恢复。</p>}{history.map(row => <div className="diagnosis-history-row" key={row.id}><button disabled={!!busy} aria-pressed={session?.id === row.id} onClick={() => open(row.id)}><strong>{row.concept || "未完成的假设生成"}</strong><small className="diagnosis-question-preview">{row.question}</small><small>{sessionLabels[row.status]} · {row.round}/6轮 · {displayDate(row.updated_at)}</small></button><button disabled={!!busy || row.busy} onClick={() => setDeleteTarget(row)}>删除</button></div>)}{cursor && <Button disabled={!!busy || loading} onClick={() => loadHistory(cursor)}>加载更早鉴别</Button>}{deleteTarget && <div className="reader-note" role="alert"><p>确认删除此鉴别及其所有原话、草稿与对应学习证据？未保存的当前回答也会清除。</p><Button disabled={!!busy} onClick={remove}>确认删除鉴别</Button><Button disabled={!!busy} onClick={() => setDeleteTarget(null)}>取消删除</Button></div>}</section>
    </div><div>{session && <div className="inquiry-heading"><small>服务器版本 {session.version} · 草稿版本 {session.draft_version}{dirty ? " · 当前回答未保存" : ""}</small><Button disabled={!!busy} onClick={() => open(session.id)}>读取服务器最新状态</Button></div>}<InquiryReport session={session} go={go} busy={!!busy} reply={reply} onReply={setReply} onSubmit={() => generate("turn")} onRetry={() => generate("turn")} onSaveDraft={saveDraft} /></div></div>
  </div>;
}
