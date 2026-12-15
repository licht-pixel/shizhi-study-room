import { useEffect, useRef, useState } from "react";
import { api, apiStream, displayDate } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Markup } from "../components/ui.jsx";
import { citationHref } from "../components/document-links.js";
import { experimentNames } from "../components/experiment-engine.js";
import { DiagnosticInquiry } from "../components/diagnostic-inquiry.jsx";

export const diagnosticLabels = { incorrect: "发现需核对的错步", partial: "部分正确，仍需核对", correct: "本次作答正确", uncertain: "信息不足，待确认" };
const summary = row => ({ id: row.id, question: row.question, concept: row.report.concept, assessment: row.report.assessment, created_at: row.created_at, attempt_count: row.attempt_count });

export function Diagnostics({ active = true, onTaskChange, entrySearch = "" }) {
  const [mode, setMode] = useState(() => new URLSearchParams(entrySearch).has("inquiry") ? "inquiry" : "report");
  const [inquiryVisited, setInquiryVisited] = useState(() => new URLSearchParams(entrySearch).has("inquiry"));
  useEffect(() => { if (new URLSearchParams(entrySearch).has("inquiry")) { setMode("inquiry"); setInquiryVisited(true); } }, [entrySearch]);
  const { go, diagnosticSeed, setDiagnosticSeed } = useApp();
  const [question, setQuestion] = useState("");
  const [work, setWork] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [books, setBooks] = useState([]);
  const [booksError, setBooksError] = useState("");
  const [history, setHistory] = useState([]);
  const [historyCursor, setHistoryCursor] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState("");
  const [current, setCurrent] = useState(null);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [copyTarget, setCopyTarget] = useState(null);
  const lock = useRef(null), job = useRef(null), historyRequest = useRef(null), historyVersion = useRef(0);
  const requests = useRef(new Set()), mounted = useRef(false);

  function controller() {
    const c = new AbortController(); requests.current.add(c); return c;
  }
  async function loadBooks() {
    const c = controller();
    setBooksError("");
    try { const data = await api("/knowledge", "GET", undefined, { signal: c.signal }); if (!c.signal.aborted) setBooks(data); }
    catch (e) { if (!c.signal.aborted) setBooksError(e.message); }
    finally { requests.current.delete(c); }
  }
  async function loadHistory(before = null) {
    historyRequest.current?.abort();
    const c = controller(), version = ++historyVersion.current; historyRequest.current = c;
    setHistoryLoading(true); setHistoryError("");
    try {
      const result = await api(`/diagnostics?view=summary${before ? `&before=${encodeURIComponent(before)}` : ""}`, "GET", undefined, { signal: c.signal });
      if (c.signal.aborted || version !== historyVersion.current) return;
      setHistory(rows => before ? [...rows, ...result.items.filter(x => !rows.some(y => y.id === x.id))] : result.items);
      setHistoryCursor(result.next_cursor);
    } catch (e) { if (!c.signal.aborted && version === historyVersion.current) setHistoryError(e.message); }
    finally { requests.current.delete(c); if (!c.signal.aborted && version === historyVersion.current) setHistoryLoading(false); }
  }
  useEffect(() => {
    mounted.current = true; loadBooks(); loadHistory();
    return () => { mounted.current = false; for (const c of requests.current) c.abort(); requests.current.clear(); job.current?.abort(); };
  }, []);
  // Refreshing/closing the browser loses only in-memory drafts; module switches do not.
  useEffect(() => {
    if (!question && !work && !answer && !busy) return;
    const warn = e => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [question, work, answer, busy]);

  function fillDraft(row) {
    setQuestion(row.question || ""); setWork(row.work || "");
    setDocumentId(row.document_id || row.report?.document_id || "");
    setCopyTarget(null); setError(""); setNotice("已填入编辑区；原诊断报告保持不变，重新提交会创建一份新记录。");
  }
  async function generate(attempt = false) {
    if (lock.current || !question.trim() && !attempt || !work.trim() && !attempt || attempt && (!current || !answer.trim())) return;
    const c = controller(), target = current;
    lock.current = attempt ? "attempt" : "diagnose"; job.current = c;
    setBusy(lock.current); setError(""); setNotice(""); setDeleteTarget(null); setCopyTarget(null);
    const started = attempt ? "正在核对补练作答…" : "正在核对题目与原始作答…";
    setProgress(started); onTaskChange?.({ state: "running", message: started });
    // Invalidate a stale list response before saving a newly generated record.
    historyRequest.current?.abort(); historyVersion.current++; setHistoryLoading(false);
    try {
      const result = await apiStream(attempt ? `/diagnostics/${target.id}/attempts` : "/diagnostics",
        attempt ? { answer } : { question, work, document_id: documentId }, {
          signal: c.signal,
          onProgress: message => { if (!c.signal.aborted) { setProgress(message); onTaskChange?.({ state: "running", message }); } },
        });
      if (!mounted.current || c.signal.aborted) return;
      if (attempt) {
        setCurrent(row => ({ ...row, attempts: [result, ...row.attempts], attempt_count: row.attempt_count + 1 }));
        setHistory(rows => rows.map(row => row.id === target.id ? { ...row, attempt_count: row.attempt_count + 1 } : row));
        setAnswer("");
      } else { setCurrent(result); setAnswer(""); await loadHistory(); }
      if (mounted.current) { setNotice("结果已保存到当前账号。"); onTaskChange?.({ state: "completed", message: "报告、原始作答与补练记录可返回查看。" }); }
    } catch (e) {
      if (!mounted.current) return;
      const message = c.signal.aborted ? "已停止请求，输入保留。若停止前已完成保存，可刷新历史记录核对。" : e.message;
      setError(message); onTaskChange?.({ state: "error", message });
    } finally {
      requests.current.delete(c);
      if (job.current === c) { job.current = null; lock.current = null; if (mounted.current) { setBusy(""); setProgress(""); } }
    }
  }
  async function operate(kind, action) {
    if (lock.current) return;
    lock.current = kind; setBusy(kind); setError(""); setNotice("");
    const c = controller();
    try { await action(c.signal); }
    catch (e) { if (!c.signal.aborted) setError(e.message); }
    finally { requests.current.delete(c); lock.current = null; if (mounted.current) setBusy(""); }
  }
  function openRecord(row) {
    if (answer.trim() && current?.id !== row.id) { setError("当前补练还有未提交的作答，请先检查作答或清空后再切换记录。"); return; }
    operate("detail", async signal => {
      const record = await api(`/diagnostics/${row.id}`, "GET", undefined, { signal });
      if (!signal.aborted) { setCurrent(record); setAnswer(""); setDeleteTarget(null); setCopyTarget(null); setNotice("已打开历史报告；左侧编辑区草稿未被覆盖。"); }
    });
  }
  function remove() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    operate("delete", async signal => {
      await api(`/diagnostics/${target.id}`, "DELETE", {}, { signal });
      if (signal.aborted) return;
      historyRequest.current?.abort(); historyVersion.current++; setHistoryLoading(false);
      setHistory(rows => rows.filter(x => x.id !== target.id));
      if (current?.id === target.id) { setCurrent(null); setAnswer(""); }
      setDeleteTarget(null); setNotice("诊断及其补练记录已删除，编辑区草稿仍保留。");
    });
  }
  function moreAttempts() {
    operate("attempt-history", async signal => {
      const result = await api(`/diagnostics/${current.id}/attempts?before=${encodeURIComponent(current.next_attempts_cursor)}`, "GET", undefined, { signal });
      if (!signal.aborted) setCurrent(row => ({ ...row, attempts: [...row.attempts, ...result.items.filter(a => !row.attempts.some(b => b.id === a.id))], next_attempts_cursor: result.next_cursor }));
    });
  }
  function navigateSource(e, href) {
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) { e.preventDefault(); go(href); }
  }
  const running = busy === "diagnose" || busy === "attempt", report = current?.report;
  const unavailableBook = documentId && !books.some(b => b.id === documentId);
  return <div className="innovation-page">
    <nav className="inquiry-mode-switch" aria-label="错因诊断模式"><Button type="button" aria-pressed={mode === "inquiry"} onClick={() => { setMode("inquiry"); setInquiryVisited(true); }}>逐轮鉴别 · 保留多个可能错因</Button><Button type="button" aria-pressed={mode === "report"} onClick={() => setMode("report")}>原诊断报告 · 两步补救</Button></nav>
    <div hidden={mode !== "inquiry"} inert={mode === "inquiry" ? undefined : ""}>{inquiryVisited && <DiagnosticInquiry active={active && mode === "inquiry"} entrySearch={entrySearch} onTaskChange={onTaskChange} books={books} booksError={booksError} onLoadBooks={loadBooks} />}</div>
    <div hidden={mode !== "report"} inert={mode === "report" ? undefined : ""}>
    <div className="innovation-hero"><span>从你的具体作答出发</span><h1>错因诊断与补救</h1><p>找出需要核对的那一步，检索相关教材，用一道新练习检查理解。</p><small>使用个人设置中保存的模型；一次诊断最多 2 次模型请求，一次补练评价 1 次。切换模块保留草稿，退出登录清空本地草稿。</small></div>
    {error && <p className="reader-note" role="alert">{error}</p>}
    {notice && <p className="lab-result" role="status">{notice}</p>}
    {running && <div className="innovation-entry"><p className="grow" role="status">{progress} 可以切换模块，完成后会提示。</p><Button type="button" onClick={() => job.current?.abort()}>停止本次请求</Button></div>}
    {diagnosticSeed && <section className="card" aria-label="待接收的学习题目"><h3>从分步学习带来的题目</h3><p>{diagnosticSeed.question}</p><p>接收后会替换左侧编辑区的题目和作答草稿，不改动历史报告。</p><div className="lab-controls"><Button disabled={!!busy} onClick={() => { fillDraft(diagnosticSeed); setDiagnosticSeed(null); }}>接收并替换编辑区</Button><Button disabled={!!busy} onClick={() => setDiagnosticSeed(null)}>保留现有草稿</Button></div></section>}
    <div className="diagnosis-layout"><div>
      <form className="card diagnosis-form" onSubmit={e => { e.preventDefault(); generate(); }}>
        <h2>把题目和你的过程放在一起</h2>
        <label>题目<textarea required disabled={!!busy} maxLength={5000} rows={4} value={question} onChange={e => setQuestion(e.target.value)} placeholder="粘贴完整题目、条件和单位" /></label>
        <label>你的解题过程或具体困惑<textarea required disabled={!!busy} maxLength={5000} rows={6} value={work} onChange={e => setWork(e.target.value)} placeholder="最好逐行写过程。只说“不懂”时，会先确认困惑，不会编造错步。" /></label>
        <label>教材检索范围<select disabled={!!busy} value={documentId} onChange={e => setDocumentId(e.target.value)}><option value="">我的整个知识库</option>{unavailableBook && <option value={documentId}>原指定教材已不可用，请重新选择</option>}{books.map(b => <option key={b.id} value={b.id}>{b.title}</option>)}</select></label>
        {booksError && <p role="alert">教材列表读取失败：{booksError} <button type="button" disabled={!!busy} onClick={loadBooks}>重试教材列表</button></p>}
        <Button type="submit" disabled={!!busy || !!unavailableBook || !question.trim() || !work.trim()}>{busy === "diagnose" ? "正在诊断…" : "诊断这份作答"}</Button>
        <p className="fineprint">没有匹配教材时明确标记为模型补充。<button type="button" className="diagnosis-text-link" onClick={() => go("/settings")}>去个人设置配置模型</button></p>
      </form>
      <section className="card diagnosis-history" aria-label="诊断历史"><div className="diagnosis-history-heading"><h3>诊断记录</h3><Button type="button" disabled={historyLoading || !!busy} onClick={() => loadHistory()}>刷新记录</Button></div>
        {historyError && <p role="alert">历史读取失败：{historyError} <button type="button" disabled={!!busy} onClick={() => loadHistory()}>重新读取</button></p>}
        {!history.length && !historyLoading && !historyError && <p>还没有诊断记录。提交一次作答后，记录会保存到你的账号。</p>}
        {history.map(row => <div className={`diagnosis-history-row ${current?.id === row.id ? "selected" : ""}`} key={row.id}><button type="button" disabled={!!busy} aria-pressed={current?.id === row.id} onClick={() => openRecord(row)}><strong>{row.concept}</strong><small className="diagnosis-question-preview">{row.question}</small><small>{diagnosticLabels[row.assessment]} · {displayDate(row.created_at)}</small><small>补练 {row.attempt_count} 次</small></button><button type="button" disabled={!!busy} aria-label={`删除诊断 ${row.concept}`} onClick={() => setDeleteTarget(row)}>删除</button></div>)}
        {historyLoading && <p role="status">正在读取诊断记录…</p>}
        {historyCursor && <Button type="button" disabled={historyLoading || !!busy} onClick={() => loadHistory(historyCursor)}>加载更早记录</Button>}
        {deleteTarget && <div className="reader-note" role="alert"><strong>确认删除这条诊断及其全部补练记录？</strong><p>{deleteTarget.question}</p><div className="lab-controls"><Button disabled={!!busy} onClick={remove}>确认删除记录</Button><Button disabled={!!busy} onClick={() => setDeleteTarget(null)}>取消删除</Button></div></div>}
      </section>
    </div>
    <section className="card diagnosis-report" aria-label="诊断结果" aria-busy={running}>
      {!current ? <><h2>不是把题目所有知识点都列出来</h2><p>这里会显示你作答中的具体片段、需要核对的概念、检索词、教材依据和一题补练。</p><ol><li>先核对题目与作答</li><li>按具体错因检索资料</li><li>针对这一点解释、演示</li><li>用新练习检验本次理解</li></ol></> : <>
        <span className="diagnosis-status">{diagnosticLabels[report.assessment]} · AI 判断，待你核对</span><h2>{report.concept}</h2>
        <p className="fineprint">报告保存于 {displayDate(current.created_at)}，对应以下原始作答，不随编辑区草稿改变。</p>
        <details open><summary>本报告对应的题目与原始作答</summary><h3>原题</h3><Markup links={false}>{current.question}</Markup><h3>原始作答</h3><Markup links={false}>{current.work}</Markup><Button disabled={!!busy} onClick={() => setCopyTarget(current)}>复制到编辑区重新诊断</Button></details>
        {copyTarget && <div className="reader-note"><p>将替换左侧编辑区草稿，历史报告仍保留。</p><div className="lab-controls"><Button disabled={!!busy} onClick={() => fillDraft(copyTarget)}>确认替换草稿</Button><Button disabled={!!busy} onClick={() => setCopyTarget(null)}>取消替换</Button></div></div>}
        {report.first_error && <><h3>需要核对的原文片段</h3><blockquote>{report.first_error}</blockquote></>}
        <Markup links={false}>{report.reason}</Markup>{report.clarification && <p className="reader-note">请先确认：{report.clarification}</p>}
        <p>错因检索词：{report.queries.join(" / ")}</p><h3>针对性补救</h3>
        {report.evidence_status !== "retrieved" && <p className="reader-note">教材依据尚不充分：以下为模型补充，请核对。可以先向知识库补充资料。</p>}
        <Markup links={false}>{report.explanation}</Markup><p className="lab-result">提示：{report.hint}</p>
        {report.experiment && <Button type="button" onClick={() => go(`/experiments?kind=${report.experiment}`)}>打开{experimentNames[report.experiment]}实验</Button>}
        <details><summary>查看教材依据（{current.sources.length} 条）</summary>{current.sources.map((s, i) => <div key={s.chunk_id || s.id}><strong>[{i + 1}] {s.title}{report.evidence_indices.includes(i + 1) ? " · 讲解引用" : ""}</strong>{citationHref(s) && <p><a href={citationHref(s)} onClick={e => navigateSource(e, citationHref(s))}>定位原文</a></p>}<Markup links={false}>{s.content}</Markup></div>)}{!current.sources.length && <p>本次没有检索到可用的教材依据。</p>}</details>
        <h3>迁移补练 · 自拟题</h3><Markup links={false}>{report.practice}</Markup>
        <form onSubmit={e => { e.preventDefault(); generate(true); }}><label>你的补练作答<textarea disabled={!!busy} required rows={4} maxLength={5000} value={answer} onChange={e => setAnswer(e.target.value)} /></label><div className="lab-controls"><Button type="submit" disabled={!!busy || !answer.trim()}>{busy === "attempt" ? "正在检查…" : "检查补练作答"}</Button><Button type="button" disabled={!!busy || !answer} onClick={() => setAnswer("")}>清空补练草稿</Button></div></form>
        <h3>补练记录 · {current.attempt_count} 次</h3>{current.attempts.map(a => <div className="diagnosis-attempt" key={a.id}><strong>{diagnosticLabels[a.feedback.assessment]} · AI 反馈</strong><p className="fineprint">{displayDate(a.created_at)}</p><details><summary>查看当时作答</summary><Markup links={false}>{a.answer}</Markup></details><Markup links={false}>{a.feedback.feedback}</Markup></div>)}
        {current.next_attempts_cursor && <Button disabled={!!busy} onClick={moreAttempts}>加载更早补练</Button>}
        <p className="fineprint">诊断和补练反馈是模型判断。一次答对不等于长期掌握，也不是考试评分。</p>
      </>}
    </section></div>
    </div>
  </div>;
}
