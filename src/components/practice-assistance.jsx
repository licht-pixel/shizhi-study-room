import { useEffect, useId, useRef, useState } from "react";
import { api, displayDate } from "../api.js";
import { Button, Field, Markup } from "./ui.jsx";
import "../styles/practice-assistance.css";

const confidenceLabels = { confident: "有把握", unsure: "不确定", guess: "猜的", unknown: "未记录" };
const assistanceLabels = { independent: "未借助外部帮助", none: "未记录到站内协助", hint: "看过提示", explanation: "接受过讲解", answer: "看过答案", unknown: "未记录" };
const provenanceLabels = { bank_review: "审核页已发送答案", bank_export: "导出已发送答案", question_authoring: "编辑／审核过答案", bank_build_result: "建库结果已发送答案", attempt_result: "作答结果已发送答案", legacy_attempt: "历史作答已发送答案", practice_answer: "主动展示过答案", practice_explanation: "展示过含答案可能的讲解", session_restore: "恢复过含答案的会话", attempt_history: "作答历史已发送答案", hint_answer_content: "提示含答案线索" };
const types = { single: "单选题", multiple: "多选题", true_false: "判断题", short_answer: "简答题" };
const initialDraft = { answer: "", confidence: "unknown", assistance: "unknown" };
export function readPracticeEntry(search) {
  const params = new URLSearchParams(search), bankId = params.get("bank"), questionId = params.get("question");
  return bankId && questionId ? { bankId, questionId, sessionId: params.get("session") || null } : null;
}
export function practiceMutation(session, kind, body, previous, createId = () => crypto.randomUUID()) {
  const signature = JSON.stringify([session.id, session.session_revision, kind, body]);
  if (previous?.signature === signature) return previous;
  return { signature, path: `/practice-sessions/${encodeURIComponent(session.id)}/${kind}`,
    body: { ...body, request_id: createId(), session_revision: session.session_revision } };
}

export function PracticeEvidenceSummary({ session, result = session?.result }) {
  const evidence = result?.evidence;
  const prior = evidence?.answer_previously_exposed ?? session?.answer_previously_exposed;
  const observed = evidence?.observed_assistance || session?.observed_assistance || "none";
  return <section className="pa-evidence" aria-label="可追溯学习证据">
    <h4>站内记录 · 自报 · 历史曝光</h4>
    <dl><div><dt>站内记录</dt><dd>{assistanceLabels[observed]}</dd></div>
      <div><dt>自报外部帮助</dt><dd>{assistanceLabels[evidence?.reported_assistance] || "提交前主动选择"}</dd></div>
      <div><dt>历史曝光</dt><dd>{prior ? "曾发送过这道题的答案内容" : "暂无已知答案发送记录"}</dd></div>
      {evidence && <><div><dt>自报把握</dt><dd>{confidenceLabels[evidence.confidence]}</dd></div>
        <div><dt>核对来源</dt><dd>{evidence.assessment_origin === "deterministic" ? "已审核客观题 · 规则核对" : "简答题自行核对 · 未自动评分"}</dd></div></>}
    </dl>
    {!!session?.exposure_provenance?.length && <details><summary>查看历史曝光来源</summary><ul>{session.exposure_provenance.map((item, i) => <li key={i}>{provenanceLabels[item.provenance] || "历史答案内容"} · 第{item.revision}版 · {displayDate(item.last_at)}</li>)}</ul></details>}
    {(session?.phase === "same_question_retest" || evidence?.phase === "same_question_retest") && <p>这是同题延迟回忆，不是新题独立迁移。距上次作答约 {Math.floor((session?.same_question_delay_seconds || 0) / 60)} 分钟。</p>}
    <p>记录的是站内内容发送，不是眼动监控；站外帮助依赖自报。暂无站内记录不证明独立作答，个人题库也不是防泄题考试。</p>
    {evidence && <p>{evidence.outcome === "self_review" ? "简答结果尚待自行核对。" : evidence.outcome === "incorrect" ? "本次答案不一致，建议先检查理由。" : "本次答对仅是一条学习证据，不等于长期掌握。"} 服务端计时 {evidence.elapsed_seconds} 秒（含停留，最高4小时；暂停不计时）。</p>}
  </section>;
}

export function PracticeAssistancePanel({ session, disabled, onRequest }) {
  const [consent, setConsent] = useState(false), count = session?.hints?.length || 0;
  return <aside className="pa-assistance" aria-label="按需练习协助">
    <h3>卡住时，一次打开一步</h3>
    <p>只有你主动申请才生成提示；讲解可能包含答案，站内记录会保守按「看过答案」保存。</p>
    <label className="pa-consent"><input type="checkbox" checked={consent} disabled={disabled} onChange={event => setConsent(event.target.checked)} />同意把本题题干与选项发送至个人 AI 服务，每级最多一次请求；不发送标准答案和你的草稿。</label>
    <div className="pa-actions"><Button disabled={disabled || !consent || count >= 3} onClick={() => onRequest("hint", count + 1)}>{count >= 3 ? "三级提示已全部打开" : `申请第 ${count + 1} 级提示`}</Button>
      <Button disabled={disabled || session?.explanation !== undefined} onClick={() => onRequest("explanation")}>查看已审核讲解</Button>
      <Button disabled={disabled || session?.reference_answer !== undefined} onClick={() => onRequest("answer")}>主动看答案</Button></div>
    {!!session?.hints?.length && <ol className="pa-hints">{session.hints.map(hint => <li key={hint.level}><strong>第 {hint.level} 级 · AI 补充提示，未经审核</strong><p>{hint.text}</p>{hint.observed_assistance === "answer" && <p>此提示出现答案线索，服务端已按答案级协助记录。</p>}</li>)}</ol>}
    {session?.explanation !== undefined && <section><h4>已审核讲解 · 答案级协助</h4><Markup>{session.explanation}</Markup></section>}
    {session?.reference_answer !== undefined && <section><h4>主动揭晓的答案</h4><Markup>{session.reference_answer}</Markup></section>}
    <p>AI 提示不是标准解答，可能出错或泄露线索；请据实自报使用情况。</p>
  </aside>;
}

export function PracticeWorkspace({ bankId, questions, initialQuestionId, onClose, onStateChange = () => {}, initialSession = null, initialSessionId = null, active = true }) {
  const initialIndex = Math.max(0, questions.findIndex(question => question.id === initialQuestionId));
  const [index, setIndex] = useState(initialIndex), [session, setSession] = useState(initialSession),
    [draft, setDraft] = useState(initialSession?.draft || initialDraft), [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(!initialSession), [error, setError] = useState(""), [uncertain, setUncertain] = useState(false),
    [saved, setSaved] = useState(!!initialSession), [starting, setStarting] = useState(false);
  const alive = useRef(true), lock = useRef(false), sessionRef = useRef(initialSession), draftRef = useRef(draft),
    request = useRef(null), startId = useRef(null), generation = useRef(0), stateCallback = useRef(onStateChange);
  stateCallback.current = onStateChange;
  const helpId = useId(), q = session?.question || questions[index], result = session?.result;
  const dirty = JSON.stringify(draft) !== JSON.stringify(session?.draft || initialDraft);
  const blocked = busy || loading || uncertain || !!session?.pending_action;
  function accept(value, preserveDraft = false) {
    sessionRef.current = value;
    if (!preserveDraft || value.status !== "active") draftRef.current = value.draft;
    setSession(value); setDraft(draftRef.current); setSaved(JSON.stringify(draftRef.current) === JSON.stringify(value.draft));
  }
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; generation.current++; stateCallback.current({ dirty: false, saving: false }); };
  }, []);
  useEffect(() => { stateCallback.current({ dirty, saving: busy || uncertain || !!session?.pending_action }); }, [dirty, busy, uncertain, session?.pending_action?.id]);
  useEffect(() => {
    const beforeNavigate = event => {
      if (active && (lock.current || uncertain || sessionRef.current?.pending_action)) event.preventDefault();
    };
    window.addEventListener("study-before-navigate", beforeNavigate);
    return () => window.removeEventListener("study-before-navigate", beforeNavigate);
  }, [active, uncertain]);
  useEffect(() => {
    if (active && session && window.location.pathname === "/question-banks")
      window.history.replaceState(null, "", `/question-banks?bank=${encodeURIComponent(bankId)}&question=${encodeURIComponent(session.question_id)}&session=${encodeURIComponent(session.id)}`);
  }, [active, bankId, session?.id]);
  useEffect(() => {
    if (initialSession && initialSession.question_id === questions[index].id) return;
    let current = true; const ticket = ++generation.current;
    setLoading(true); setError(""); setSession(null); sessionRef.current = null; setDraft(initialDraft); draftRef.current = initialDraft;
    request.current = null; startId.current = null; setUncertain(false);
    (initialSessionId && index === initialIndex
      ? api(`/practice-sessions/${encodeURIComponent(initialSessionId)}`).then(value => {
        if (value.bank_id !== bankId || value.question_id !== questions[index].id || value.revision !== questions[index].revision)
          throw new Error("会话与指定题库、题目或版本不一致，未替换为另一题");
        return { session: value };
      })
      : api(`/question-banks/${encodeURIComponent(bankId)}/questions/${encodeURIComponent(questions[index].id)}/practice-sessions`))
      .then(value => { if (current && alive.current && ticket === generation.current) { if (value.session) accept(value.session); else setSaved(false); } })
      .catch(error => { if (current && alive.current) setError(error.message); })
      .finally(() => { if (current && alive.current) setLoading(false); });
    return () => { current = false; };
  }, [bankId, index]);
  async function reload() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const value = sessionRef.current ? await api(`/practice-sessions/${encodeURIComponent(sessionRef.current.id)}`)
        : initialSessionId && index === initialIndex ? await api(`/practice-sessions/${encodeURIComponent(initialSessionId)}`)
        : (await api(`/question-banks/${encodeURIComponent(bankId)}/questions/${encodeURIComponent(q.id)}/practice-sessions`)).session;
      if (value && (value.bank_id !== bankId || value.question_id !== q.id || value.revision !== q.revision))
        throw new Error("会话与指定题库、题目或版本不一致，未替换为另一题");
      if (alive.current) { if (value) accept(value, dirty); request.current = null; setUncertain(false); }
    } catch (error) { if (alive.current) setError(error.message); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  useEffect(() => {
    if (!session?.pending_action) return;
    const timer = setTimeout(() => { if (!lock.current) reload(); }, 1800);
    return () => clearTimeout(timer);
  }, [session?.pending_action?.id, session?.updated_at, busy]);
  async function begin() {
    if (lock.current) return;
    lock.current = true; setStarting(true); setBusy(true); setError("");
    startId.current ||= crypto.randomUUID();
    try {
      const value = await api(`/question-banks/${encodeURIComponent(bankId)}/questions/${encodeURIComponent(q.id)}/practice-sessions`, "POST", { request_id: startId.current, revision: q.revision });
      if (alive.current) { accept(value); setUncertain(false); }
    } catch (error) { if (alive.current) setError(error.message); }
    finally { lock.current = false; if (alive.current) { setBusy(false); setStarting(false); } }
  }
  async function mutate(kind, body = {}, retry = false) {
    if (lock.current || (!retry && uncertain) || !sessionRef.current) return false;
    lock.current = true; setBusy(true); setError("");
    if (!retry) request.current = practiceMutation(sessionRef.current, kind, body, request.current);
    const pending = request.current;
    try {
      const value = await api(pending.path, "POST", pending.body);
      if (!alive.current) return false;
      if (kind === "submit") {
        accept({ ...sessionRef.current, status: "completed", pending_action: null, result: value, draft: { ...draftRef.current } });
      } else accept(value);
      request.current = null; setUncertain(false); return true;
    } catch (error) {
      if (alive.current) {
        setError(error.message);
        setUncertain(!error.status || error.status >= 500 || error.status === 409);
        if (error.status && error.status < 500) request.current = null;
      }
      return false;
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  function change(key, value) { const next = { ...draftRef.current, [key]: value }; draftRef.current = next; setDraft(next); setSaved(false); }
  useEffect(() => {
    if (!active || !dirty || blocked || error || !session || session.status !== "active") return;
    const timer = setTimeout(() => mutate("draft", draftRef.current), 1000);
    return () => clearTimeout(timer);
  }, [active, draft, dirty, blocked, error, session?.id, session?.status]);
  useEffect(() => {
    if (!active && session?.status === "active" && !blocked && !error) mutate("abandon", draftRef.current);
  }, [active, blocked, error, session?.status]);
  async function assistance(kind, level) {
    if (kind !== "hint" && !window.confirm("这一步可能直接展示答案，站内协助将永久记录为答案级。继续吗？")) return;
    if (dirty && !await mutate("draft", draftRef.current)) return;
    await mutate("assistance", { kind, ...(level ? { level, ai_consent: true } : {}) });
  }
  async function submit(event) {
    event.preventDefault();
    if (!draft.answer.trim() || draft.confidence === "unknown" || draft.assistance === "unknown") { setError("请完成作答，并主动选择把握与站外协助情况。"); return; }
    await mutate("submit", draftRef.current);
  }
  async function close() {
    if (session?.status === "active" && !await mutate("abandon", draftRef.current)) return;
    onClose();
  }
  const canAnswer = active && session?.status === "active" && !blocked;
  return <section className="card pa-workspace" aria-label="可恢复单题练习">
    <header><div><span className="qb-eyebrow">已审核题目 · {index + 1} / {questions.length} · 第 {q.revision} 版</span><h2>{types[q.type]} · 一次专注一道</h2></div><Button disabled={blocked} onClick={close}>{session?.status === "active" ? "保存并暂停，返回审核" : "返回题库审核"}</Button></header>
    <div className="pa-status" role="status">{loading ? "正在恢复会话，不会自动调用 AI…" : session ? `${session.status === "completed" ? "已恢复最后提交结果" : session.status === "abandoned" ? "上次已暂停，可继续原会话" : "会话已保存，可刷新恢复"} · ${saved ? "草稿已同步" : "草稿待同步"}` : "准备就绪，点击开始记录本题"}</div>
    {session && <small className="pa-session-id">会话 {session.id} · 服务端版本 {session.session_revision}</small>}
    {error && <div className="qb-error" role="alert"><p>{error}</p>{uncertain && <p>{request.current ? "保存结果尚未确认，输入和原请求ID保持不变。可沿用同一请求重试，或读取已提交状态。" : "会话状态已变化，本地草稿保留。请重新读取会话，核对站内协助和最新版本后继续。"}</p>}
      {uncertain && request.current && <Button disabled={busy} onClick={() => mutate(request.current.path.split("/").at(-1), {}, true)}>沿用原请求重试</Button>}<Button disabled={busy} onClick={reload}>重新读取会话</Button></div>}
    {session?.pending_action && <p role="status">提示正在生成，暂时锁定作答提交；恢复页面只读取进度，不重复调用模型。</p>}
    <div className="pa-columns"><main><Markup>{q.stem}</Markup>
      {!session && <Button tone="primary" disabled={busy || loading || !!error} onClick={begin}>{starting ? "正在保存开始记录…" : "开始本题"}</Button>}
      {session?.status === "abandoned" && <Button tone="primary" disabled={blocked} onClick={() => mutate("resume")}>继续这次练习</Button>}
      <form onSubmit={submit}><fieldset disabled={!canAnswer} className="qb-fields">
        {["single", "multiple"].includes(q.type) ? q.options.map((option, i) => { const letter = String.fromCharCode(65 + i); return <label className="qb-answer-option" key={letter}><input type={q.type === "single" ? "radio" : "checkbox"} name={`answer-${helpId}`} checked={draft.answer.includes(letter)} onChange={() => change("answer", q.type === "single" ? letter : (draft.answer.includes(letter) ? [...draft.answer].filter(item => item !== letter) : [...draft.answer, letter]).sort().join(""))} /><span><b>{letter}.</b> {option}</span></label>; })
          : q.type === "true_false" ? ["true", "false"].map(value => <label className="qb-answer-option" key={value}><input type="radio" name={`answer-${helpId}`} checked={draft.answer === value} onChange={() => change("answer", value)} />{value === "true" ? "正确" : "错误"}</label>)
            : <Field label="你的作答"><textarea rows={6} maxLength={4000} value={draft.answer} onChange={event => change("answer", event.target.value)} /></Field>}
        <fieldset><legend>自报把握（必选，不预选）</legend><div className="pa-choice-row">{Object.entries(confidenceLabels).filter(([key]) => key !== "unknown").map(([value, label]) => <label key={value}><input type="radio" required name={`confidence-${helpId}`} checked={draft.confidence === value} onChange={() => change("confidence", value)} />{label}</label>)}</div></fieldset>
        <fieldset><legend>自报站外帮助（必选，站内操作另行记录）</legend><div className="pa-choice-row">{["independent", "hint", "explanation", "answer"].map(value => <label key={value}><input type="radio" required name={`assistance-${helpId}`} checked={draft.assistance === value} onChange={() => change("assistance", value)} />{assistanceLabels[value]}</label>)}</div><p>也包括 AI 提示中意外看到完整答案时，请如实选「看过答案」。自报不能降低已有站内协助等级。</p></fieldset>
      </fieldset>{!result && <div className="pa-actions"><Button type="submit" tone="primary" disabled={!canAnswer || !draft.answer.trim() || draft.confidence === "unknown" || draft.assistance === "unknown"}>提交作答</Button><Button type="button" disabled={!canAnswer || !dirty} onClick={() => mutate("draft", draftRef.current)}>保存草稿</Button></div>}</form>
      {result && <section className="qb-feedback" role="status"><h3>{result.outcome === "correct" ? "本次作答正确" : result.outcome === "incorrect" ? "这道题需要再复习" : "请自行核对简答题"}</h3><p>{result.feedback}</p><h4>参考答案 · 提交后展示</h4><Markup>{result.reference_answer}</Markup><h4>已审核解析</h4><Markup>{result.explanation || "未提供解析"}</Markup>
        <div className="pa-actions"><Button disabled={busy} onClick={() => { startId.current = null; begin(); }}>再次回忆同题（非迁移）</Button>{index + 1 < questions.length && <Button disabled={busy} onClick={() => setIndex(index + 1)}>下一题</Button>}<a className="button" href="/study-insights">查看学习盲区与复习</a></div></section>}
    </main><div><PracticeEvidenceSummary session={session} /><PracticeAssistancePanel session={session} disabled={!canAnswer} onRequest={assistance} /></div></div>
  </section>;
}
