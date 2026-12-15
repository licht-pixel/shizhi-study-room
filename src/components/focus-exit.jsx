import { useEffect, useRef, useState } from "react";
import { api, duration } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button } from "./ui.jsx";
import { ReflectionSourcePicker, reflectionSourceInput, ReflectionReferences, readReflectionDraft, saveReflectionDraft } from "./teach-back.jsx";
import "../styles/teach-back.css";
import "../styles/focus-exit.css";

const confidenceLabels = { unknown: "未填写信心", confident: "比较确定", unsure: "不太确定", guess: "主要在猜" };
const assistanceLabels = { unknown: "站外帮助未知", independent: "自报未借助帮助", hint: "看过提示", explanation: "借助过讲解", answer: "看过答案" };
const empty = () => ({ kind: "unguided", topic: "", sourceId: "", answer: "", reflection: "", confidence: "unknown", assistance: "unknown", pending: null });
export function FocusExitSummary({ ticket }) {
  return <section className="focus-exit-summary"><h3>{ticket.topic}</h3>
    <p>本次专注 {duration(ticket.focus.seconds)} · 计时已结束，不等待 AI，也不会因生成失败重算。</p>
    <p className="fineprint">{ticket.prompts.origin === "template" ? "通用回忆提示（非 AI 生成、无教材依据），不是针对内容的判分。" : "AI 自拟回忆提示，不提供标准答案或自动判分。"}</p>
    <ol>{ticket.prompts.items.map((item, i) => <li key={i}><p>{item.question}</p><small>{item.origin === "reference" ? `参考原文 ${item.reference_indices.join("、")} 支持；问题由模型拟定` : item.origin === "template" ? "通用反思提示" : "模型自拟 · 无直接教材依据"}</small></li>)}</ol>
    <ReflectionReferences source={ticket.source} status={ticket.source_status} error={ticket.source_error} />
    <p>回忆与信心是自报证据；专注时长、说「懂了」和填写出门条都不等于掌握。</p>
    {["answered", "skipped"].includes(ticket.status) && <section className="focus-exit-saved"><h4>{ticket.status === "answered" ? "已保存回忆" : "本次已跳过（不记为失败）"}</h4>
      <blockquote>{ticket.answer || "没有提交回忆答案。"}</blockquote><p>{confidenceLabels[ticket.confidence]} · {assistanceLabels[ticket.assistance]}</p><p>下一次：{ticket.reflection || "尚未填写行动。"}</p>
    </section>}
  </section>;
}
export function FocusExitForm({ draft, change, busy, onAction }) {
  return <div className="focus-exit-form"><label>不看资料，写下你的回忆<textarea rows={6} maxLength={4000} value={draft.answer} disabled={busy} onChange={e => change({ ...draft, answer: e.target.value })} /></label>
    <div className="focus-exit-fields"><label>作答信心<select value={draft.confidence} disabled={busy} onChange={e => change({ ...draft, confidence: e.target.value })}>{Object.entries(confidenceLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      <label>回忆时使用的帮助（含站外）<select value={draft.assistance} disabled={busy} onChange={e => change({ ...draft, assistance: e.target.value })}>{Object.entries(assistanceLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label></div>
    <label>还不确定什么，下次如何核对？<textarea rows={3} maxLength={1000} value={draft.reflection} disabled={busy} onChange={e => change({ ...draft, reflection: e.target.value })} /></label>
    <div className="reflection-actions"><Button disabled={busy || !draft.answer.trim()} onClick={() => onAction("answer")}>保存回忆与反思（不判分）</Button><Button disabled={busy} onClick={() => onAction("defer")}>保存草稿，稍后回来</Button><Button disabled={busy} onClick={() => onAction("skip")}>本次跳过</Button></div>
  </div>;
}
export function FocusExitPanel({ ticketId, onSaved }) {
  const { user } = useApp(), key = `study-focus-exit:${user.id}`;
  const [ticket, setTicket] = useState(null), [draft, setDraft] = useState(empty), [cards, setCards] = useState([]), [books, setBooks] = useState([]);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [storageError, setStorageError] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    let live = true; ++generation.current; setTicket(null); setError(""); setLoading(true); setBusy(false);
    Promise.all([api(`/focus-exit/${encodeURIComponent(ticketId)}`), api("/knowledge-cards"), api("/knowledge")]).then(([row, library, documents]) => {
      if (!live) return; setTicket(row); setCards(library.cards); setBooks(documents);
      setDraft(readReflectionDraft(key, ticketId) || { ...empty(), topic: row.topic, answer: row.answer, confidence: row.confidence, assistance: row.assistance, reflection: row.reflection });
    }).catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; generation.current++; };
  }, [ticketId, key]);
  useEffect(() => {
    if (!busy) return;
    const stay = event => event.preventDefault();
    window.addEventListener("study-before-navigate", stay); window.addEventListener("beforeunload", stay);
    return () => { window.removeEventListener("study-before-navigate", stay); window.removeEventListener("beforeunload", stay); };
  }, [busy]);
  function change(value) { const next = { ...value, pending: null }; setDraft(next); setStorageError(!saveReflectionDraft(key, ticketId, next)); }
  async function reload() { try { setTicket(await api(`/focus-exit/${encodeURIComponent(ticketId)}`)); setError(""); } catch (e) { setError(e.message); } }
  async function submit(action, retry = false) {
    if (busy || !ticket || loading) return;
    const token = generation.current;
    try {
      const pending = retry && draft.pending ? draft.pending : {
        url: `/focus-exit/${encodeURIComponent(ticket.id)}/${action === "prompts" ? "prompts" : "actions"}`,
        body: { request_id: crypto.randomUUID(), version: ticket.version, ...(action === "prompts" ? reflectionSourceInput(draft) : { action, answer: draft.answer, confidence: draft.confidence, assistance: draft.assistance, reflection: draft.reflection }) },
      };
      const saved = { ...draft, pending }; setDraft(saved); setStorageError(!saveReflectionDraft(key, ticketId, saved)); setBusy(true); setError("");
      const row = await api(pending.url, "POST", pending.body), next = { ...draft, pending: null };
      if (token !== generation.current) return;
      saveReflectionDraft(key, ticketId, next);
      setTicket(row); setDraft(next); onSaved?.(row);
      if (pending.body.action === "defer") setError("草稿已保存到服务器，可以离开页面，稍后从历史列表回来。");
    } catch (e) { if (token === generation.current) setError(`${e.message} 计时已结束，出门条与草稿保留。`); }
    finally { if (token === generation.current) setBusy(false); }
  }
  return <section className="card focus-exit-panel"><h2>结束专注 · 回忆出门条</h2>
    {error && <div role="alert"><p>{error}</p><Button disabled={busy} onClick={reload}>重新载入票据（保留草稿）</Button>{draft.pending && <Button disabled={busy || loading || !ticket} onClick={() => submit(null, true)}>使用原请求重试</Button>}</div>}
    {storageError && <p role="alert">浏览器无法保存恢复草稿，请先复制文字，或用「保存草稿，稍后回来」存到服务器。</p>}
    {loading ? <p role="status">读取已结束专注的出门条…</p> : ticket ? <><FocusExitSummary ticket={ticket} />
      {!["answered", "skipped"].includes(ticket.status) && <>
        {ticket.prompts.origin === "template" && <details className="focus-exit-generator"><summary>可选：绑定知识卡片或教材，生成更具体的回忆问题</summary>
          <ReflectionSourcePicker value={draft} onChange={change} cards={cards} documents={books} disabled={busy} />
          <Button disabled={busy || !!draft.answer.trim() || !!draft.reflection.trim()} onClick={() => submit("prompts")}>生成 1–2 个回忆问题（最多一次）</Button><p className="fineprint">不生成也能完成出门条。开始作答后不替换问题；模型不可用时仍可使用上述通用提示。</p>
        </details>}
        <FocusExitForm draft={draft} change={change} busy={busy} onAction={submit} />
      </>}
    </> : <p>目标票据不可用，不会打开他人的记录或自动新建。</p>}
    {busy && <p role="status">正在保存或生成，请保留当前页面；失败不会清空草稿。</p>}
  </section>;
}
