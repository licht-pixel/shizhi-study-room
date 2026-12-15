import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, PageTitle } from "../components/ui.jsx";
import { ReflectionSourcePicker, reflectionSourceInput, TeachBackTranscript, TeachBackComposer, readReflectionDraft, saveReflectionDraft } from "../components/teach-back.jsx";
import "../styles/teach-back.css";

const blank = () => ({ kind: "card", sourceId: "", topic: "", text: "", pending: null });
export function TeachBack({ entrySearch = "" }) {
  const { user, go } = useApp(), target = new URLSearchParams(entrySearch).get("session") || "new";
  const key = `study-teach-back:${user.id}`;
  const [draft, setDraft] = useState(() => readReflectionDraft(key, target) || blank());
  const [session, setSession] = useState(null), [items, setItems] = useState([]), [cursor, setCursor] = useState(null);
  const [cards, setCards] = useState([]), [documents, setDocuments] = useState([]), [error, setError] = useState("");
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [storageError, setStorageError] = useState(false);
  const generation = useRef(0);
  async function history(before) {
    const result = await api(`/teach-back${before ? `?before=${encodeURIComponent(before)}` : ""}`);
    setItems(old => before ? [...old, ...result.items] : result.items); setCursor(result.next_cursor);
  }
  async function reload() {
    try {
      if (target === "new") { const [library, books] = await Promise.all([api("/knowledge-cards"), api("/knowledge")]); setCards(library.cards); setDocuments(books); }
      else setSession(await api(`/teach-back/${encodeURIComponent(target)}`));
      setError("");
    } catch (e) { setError(e.message); }
  }
  useEffect(() => {
    if (!busy) return;
    const stay = event => { event.preventDefault(); };
    window.addEventListener("study-before-navigate", stay); window.addEventListener("beforeunload", stay);
    return () => { window.removeEventListener("study-before-navigate", stay); window.removeEventListener("beforeunload", stay); };
  }, [busy]);
  useEffect(() => {
    let live = true; const token = ++generation.current;
    setLoading(true); setBusy(false); setSession(null); setError(""); setDraft(readReflectionDraft(key, target) || blank());
    Promise.all([api("/knowledge-cards"), api("/knowledge"), api("/teach-back"), target === "new" ? null : api(`/teach-back/${encodeURIComponent(target)}`)])
      .then(([library, books, list, selected]) => { if (live && token === generation.current) { setCards(library.cards); setDocuments(books); setItems(list.items); setCursor(list.next_cursor); setSession(selected); } })
      .catch(e => { if (live) setError(e.message); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; generation.current++; };
  }, [target, key]);
  function change(value) { const next = { ...value, pending: null }; setDraft(next); setStorageError(!saveReflectionDraft(key, target, next)); }
  async function send(action, retry = false) {
    if (busy || loading || (target !== "new" && !session)) return;
    const token = generation.current;
    try {
      const pending = retry && draft.pending ? draft.pending : {
        url: session ? `/teach-back/${encodeURIComponent(session.id)}/turns` : "/teach-back",
        body: session ? { request_id: crypto.randomUUID(), version: session.version, action, text: action === "finish" ? "" : draft.text } : { request_id: crypto.randomUUID(), explanation: draft.text, ...reflectionSourceInput(draft) },
      };
      const saved = { ...draft, pending }; setDraft(saved); setStorageError(!saveReflectionDraft(key, target, saved)); setBusy(true); setError("");
      const result = await api(pending.url, "POST", pending.body);
      if (token !== generation.current) return;
      const cleared = { ...draft, text: "", pending: null }; saveReflectionDraft(key, target, cleared); saveReflectionDraft(key, result.id, cleared);
      setSession(result); setDraft(cleared);
      await history().catch(e => setError(`讲解已保存，历史列表刷新失败：${e.message}`));
      // Update the URL after releasing the in-flight navigation guard.
      setBusy(false);
      if (target === "new") { window.history.replaceState({}, "", `/teach-back?session=${encodeURIComponent(result.id)}`); window.dispatchEvent(new PopStateEvent("popstate")); }
    } catch (e) { if (token === generation.current) setError(`${e.message} 草稿及原请求已保留，可重试或重新载入。`); }
    finally { if (token === generation.current) setBusy(false); }
  }
  return <><PageTitle title="反向讲解" subtitle="你先讲，AI 同伴每次只问一个具体问题；最后保留有原话依据的定性复盘。" />
    <div className="teach-back-layout"><section>
      {error && <section className="card" role="alert"><p>{error}</p><Button disabled={busy} onClick={reload}>重新载入当前记录（保留草稿）</Button>{draft.pending && <Button disabled={busy || loading} onClick={() => send(null, true)}>使用原请求重试</Button>}</section>}
      {storageError && <p role="alert">浏览器无法保存恢复草稿，请复制文字后再离开；已保存记录仍在服务器。</p>}
      {loading ? <p role="status">正在读取来源和讲解记录…</p> : target !== "new" && !session ? <p>未载入目标记录，不会自动新建或发送草稿。</p> : <>
        {!session && <section className="card"><ReflectionSourcePicker value={draft} onChange={change} cards={cards} documents={documents} disabled={busy} /></section>}
        {session && <TeachBackTranscript session={session} />}
        <TeachBackComposer session={session} text={draft.text} onText={text => change({ ...draft, text })} busy={busy} onAction={send} />
      </>}
    </section><aside className="card teach-back-history"><h2>保存的讲解</h2><Button disabled={busy} onClick={() => go("/teach-back")}>新建讲解</Button>
      <p className="fineprint">服务器最多保留 200 次；本浏览器标签页保留最近 20 份草稿。失败时不清空当前文字。</p>
      {items.map(item => <a key={item.id} aria-current={item.id === target ? "page" : undefined} href={`/teach-back?session=${encodeURIComponent(item.id)}`} onClick={e => { e.preventDefault(); if (!busy) go(e.currentTarget.getAttribute("href")); }}>{item.topic}<small>{item.status === "finished" ? "已复盘" : "可继续"} · 版本 {item.version}</small></a>)}
      {cursor && <Button onClick={() => history(cursor).catch(e => setError(e.message))}>更多历史</Button>}
    </aside></div></>;
}
