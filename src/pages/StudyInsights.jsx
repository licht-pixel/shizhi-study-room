import { useEffect, useId, useRef, useState } from "react";
import { CalendarDays, RefreshCw, Target } from "lucide-react";
import { api, displayDate, localDay } from "../api.js";
import { Button, Empty, Field, PageTitle } from "../components/ui.jsx";
import { useApp } from "../state/AppContext.jsx";
import "../styles/study-insights.css";

const categories = [
  { id: "blind_spot", label: "有把握却答错", note: "优先核对思路与依据" },
  { id: "needs_review", label: "需要再复习", note: "本次答错，继续梳理" },
  { id: "assisted_correct", label: "借助帮助答对", note: "离开帮助后还需验证" },
  { id: "unverified", label: "尚未核验", note: "缺少当前版本的完整证据" },
  { id: "independent_correct", label: "本次自报独立答对", note: "单次、同题结果，不等于迁移能力" },
];
const confidenceLabels = { confident: "有把握", unsure: "不确定", guess: "猜的" };
const assistanceLabels = { independent: "未借助提示", hint: "看过提示", explanation: "接受过讲解", answer: "看过答案" };
const outcomeLabels = { correct: "答对", incorrect: "答错", self_review: "需自行核对", uncertain: "尚不确定", partial: "部分证据", skipped: "已跳过" };
const originLabels = { deterministic: "规则核对", model: "模型判断 · 非权威评分", self_report: "学生自报", none: "来源未知／未评估" };
const kindLabels = { practice: "练习", diagnostic: "错因追问", teach_back: "反向讲解", focus_exit: "专注出门条" };
const categoryFor = (id) => categories.find((category) => category.id === id) || categories[3];

export function bankDetailsHref(bankId) {
  return `/question-banks?bank=${encodeURIComponent(bankId)}`;
}

export function practiceDetailsHref(bankId, questionId) { return `${bankDetailsHref(bankId)}&question=${encodeURIComponent(questionId)}`; }

function InternalLink({ href, onNavigate, children, ...props }) {
  return <a href={href} {...props} onClick={(event) => {
    if (onNavigate && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      onNavigate(href);
    }
  }}>{children}</a>;
}

export function EvidenceBoard({ status, data, error = "", onRetry, onNavigate, category = "all", bankId = "", query = "", onCategoryChange = () => {}, onBankChange = () => {}, onQueryChange = () => {}, disabled = false }) {
  if (status === "loading") return <section className="card si-state" role="status"><RefreshCw size={20} className="spin" />正在读取当前版本的作答证据…</section>;
  if (status === "error") return <section className="card si-state" role="alert"><h2>学习证据暂未读到</h2><p>{error}</p><Button onClick={onRetry} disabled={disabled}>重新读取证据</Button></section>;
  const items = data?.items || [];
  const filtered = items.filter((item) => (category === "all" || categoryFor(item.category).id === category) && (!bankId || item.bank_id === bankId) && `${item.stem} ${item.bank_name}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => (b.priority_weight || 0) - (a.priority_weight || 0) || categories.indexOf(categoryFor(a.category)) - categories.indexOf(categoryFor(b.category)));
  return <section className="si-evidence" aria-label="当前作答证据">
    <div className="si-summary">
      {categories.map((item) => <button key={item.id} type="button" className={`si-summary-card si-${item.id}`} aria-pressed={category === item.id} disabled={disabled} onClick={() => onCategoryChange(category === item.id ? "all" : item.id)}>
        <span>{item.label}</span><strong>{data?.summary?.[item.id] ?? 0}</strong><small>{item.note}</small>
      </button>)}
    </div>
    <div className="card">
      <div className="si-section-head"><div><h2>先看值得回头检查的题</h2><p>按错误、自报把握、实际协助、作答次数、间隔与同概念待核验活动动态排序；权重只服务于复习，不是掌握分数。</p></div><Button onClick={onRetry} disabled={disabled}><RefreshCw size={16} />更新证据</Button></div>
      <div className="si-filters">
        <Field label="证据类型"><select value={category} disabled={disabled} onChange={(event) => onCategoryChange(event.target.value)}><option value="all">全部证据</option>{categories.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
        <Field label="所在题库"><select value={bankId} disabled={disabled} onChange={(event) => onBankChange(event.target.value)}><option value="">全部题库</option>{(data?.banks || []).map((bank) => <option key={bank.id} value={bank.id}>{bank.name}</option>)}</select></Field>
        <Field label="查找题干或题库"><input type="search" value={query} disabled={disabled} onChange={(event) => onQueryChange(event.target.value)} placeholder="输入题干关键词" /></Field>
      </div>
      {!items.length ? <Empty title="还没有可用的作答证据" text="先在题库审核题目并完成练习；这里仅展示真实记录，不填充示例数据。"><InternalLink href="/question-banks" onNavigate={onNavigate} className="button">去我的题库</InternalLink></Empty>
        : !filtered.length ? <Empty title="没有符合筛选的题目" text="调整证据类型、题库或关键词后再看看。" />
          : <><p className="si-muted" role="status">当前显示 {filtered.length} / {items.length} 道题，以每题当前版本的最新证据为准。</p><ul className="si-evidence-list">{filtered.map((item) => {
            const evidence = categoryFor(item.category);
            return <li key={JSON.stringify([item.bank_id, item.question_id])} className={`si-evidence-item si-${evidence.id}`}>
              <div className="si-item-heading"><span className="si-badge">{evidence.label}</span><span>{item.bank_name} · 题目版本 {item.revision}</span></div>
              <p className="si-stem">{item.stem}</p>
              <dl className="si-evidence-facts"><div><dt>作答把握</dt><dd>{confidenceLabels[item.confidence] || "未记录"}</dd></div><div><dt>协助情况</dt><dd>{assistanceLabels[item.assistance] || "未记录"}</dd></div><div><dt>本次结果</dt><dd>{outcomeLabels[item.outcome] || "当前版本尚无结果"}</dd></div><div><dt>最近作答</dt><dd>{item.last_attempt_at ? displayDate(item.last_attempt_at) : "当前版本未作答"}</dd></div></dl>
              {evidence.id === "unverified" && <p className="si-muted">历史记录未填完整、题目修订后尚未重答，或简答题待自行核对，都不作为独立答对的证据。</p>}
              {item.priority_reason && <p className="si-muted">{item.priority_reason}</p>}
              <p className="si-muted">{originLabels[item.assessment_origin || "none"]} · 站内协助：{assistanceLabels[item.observed_assistance] || (item.observed_assistance === "none" ? "暂无记录（不证明独立）" : "未知")} · {item.phase === "same_question_retest" ? "同题回忆，非迁移" : "阶段以原记录为准"}</p>
              <div className="si-actions"><InternalLink href={item.reopen_url || practiceDetailsHref(item.bank_id, item.question_id)} onNavigate={onNavigate}>直接练习／恢复本题</InternalLink>{item.source_url && <InternalLink href={item.source_url} onNavigate={onNavigate}>回访同概念的来源活动</InternalLink>}<InternalLink href={bankDetailsHref(item.bank_id)} onNavigate={onNavigate}>打开所在题库（会发送答案）</InternalLink></div>
            </li>;
          })}</ul></>}
    </div>
  </section>;
}

export function ActivityEvidenceBoard({ data, onNavigate }) {
  if (!data) return null;
  return <section className="card si-activity" aria-label="跨活动证据与回访">
    <h2>四类活动，分别说明依据</h2><p>暂无站内协助记录不证明独立；模型反馈、自我反思与规则核对不会混成掌握百分比。概念按真实标识归集，不用相似措辞推断同一能力。</p>
    <div className="si-activity-counts">{Object.entries(kindLabels).map(([kind, label]) => <div key={kind}><span>{label}</span><strong>{data.activity_summary?.[kind] || 0}</strong><small>条活动证据</small></div>)}</div>
    <details><summary>按概念查看证据来源（{data.concepts?.length || 0}组）</summary><ul className="si-concepts">{(data.concepts || []).map((concept, index) => <li key={concept.concept_key || index}><strong>{concept.label}</strong><p>{concept.event_count} 条记录 · {concept.deterministic_correct_count} 次规则答对 · {concept.unresolved_count} 条未核验或错误记录</p><p className="si-muted">{concept.interpretation}</p><div className="si-actions">{concept.sources.map(source => <InternalLink key={source.reopen_url} href={source.reopen_url} onNavigate={onNavigate}>回访{kindLabels[source.kind]}</InternalLink>)}</div></li>)}</ul></details>
    {!data.events?.length ? <p>暂无跨活动证据；完成练习、追问、反向讲解或出门条后才会出现，不填充示例或掌握结论。</p> : <><h3>最近活动与不确定性</h3>{data.events_limited && <p className="si-muted">共 {data.event_count} 条，展示最近200条；概念汇总仍包含全部记录。</p>}<ol className="si-activity-list">{data.events.map(event => <li key={event.id}>
      <div className="si-item-heading"><strong>{kindLabels[event.kind]}{event.legacy ? " · 历史记录" : ""}</strong><time>{displayDate(event.created_at)}</time></div>
      <p>{originLabels[event.assessment_origin]} · {outcomeLabels[event.outcome] || "尚未核验"} · {event.phase === "same_question_retest" ? "同题延迟回忆，非迁移" : event.phase === "reflection" ? "反思活动" : "以本次记录为准"}</p>
      <p className="si-muted">自报：{assistanceLabels[event.reported_assistance] || "未知"}；站内：{assistanceLabels[event.observed_assistance] || (event.observed_assistance === "none" ? "暂无记录（不证明独立）" : "未知")}；{event.answer_previously_exposed ? "已知历史答案曝光" : "暂无已知历史曝光"}。</p>
      {event.summary && <p>{event.summary}</p>}<p className="si-muted">{event.uncertainty}</p>{event.source_available ? <InternalLink href={event.reopen_url} onNavigate={onNavigate}>回到原活动</InternalLink> : <span className="si-muted">来源已删除、版本已变化或旧记录缺少恢复入口；保留历史证据。</span>}
    </li>)}</ol></>}
  </section>;
}

export function examDateBounds(today = localDay()) {
  const noon = new Date(`${today}T12:00:00+08:00`).getTime();
  return { min: localDay(new Date(noon + 86400000)), max: localDay(new Date(noon + 90 * 86400000)) };
}

// Freeze the exact inputs shown in the preview; later form edits cannot alter a confirmation.
export function snapshotRevisionInputs(draft) {
  return Object.freeze({ bank_ids: Object.freeze([...draft.bank_ids].sort()), exam_date: draft.exam_date, daily_minutes: Number(draft.daily_minutes) });
}

// A rejected stale preview may be regenerated, but only a deliberate draft edit clears the request ID.
export function revisionPlanSubmission(preview, previous = null, createId = () => crypto.randomUUID()) {
  if (previous && previous.preview_hash === preview.result.preview_hash && previous.exam_date === preview.inputs.exam_date && previous.daily_minutes === preview.inputs.daily_minutes && JSON.stringify(previous.bank_ids) === JSON.stringify(preview.inputs.bank_ids)) return previous;
  return Object.freeze({ ...preview.inputs, preview_hash: preview.result.preview_hash, request_id: previous?.request_id || createId() });
}

export function ExamRevisionForm({ banks = [], draft, onChange, onPreview, disabled = false, previewing = false, ready = true, uncertain = false, saved = false }) {
  const helpId = useId();
  const bounds = examDateBounds();
  return <form className="si-exam-form" onSubmit={onPreview} aria-label="考前复习设置">
    <fieldset disabled={disabled || !ready}>
      <legend>1. 选择考试范围与每天的时间</legend>
      <p id={helpId} className="si-muted">选择 1—20 个有已审核题目的题库。只预览排程，不调用 AI，也不会自动创建任务。</p>
      <fieldset className="si-bank-fieldset" aria-describedby={helpId}>
        <legend>纳入复习的题库（必选，可多选）</legend>
        {!banks.length ? <p>{ready ? "还没有可选题库，请先到我的题库导入并审核题目。" : "题库随学习证据一同读取，请稍候或重试。"}</p> : <div className="si-bank-options">{banks.map((bank) => {
          const selected = draft.bank_ids.includes(bank.id);
          return <label key={bank.id} className="si-bank-option"><input type="checkbox" name="revision-banks" value={bank.id} checked={selected} disabled={!bank.approved_count || (!selected && draft.bank_ids.length >= 20)} onChange={() => onChange({ ...draft, bank_ids: selected ? draft.bank_ids.filter((id) => id !== bank.id) : [...draft.bank_ids, bank.id] })} /><span>{bank.name}<small>{bank.approved_count} 道已审核题目{!bank.approved_count && " · 暂不可排程"}</small></span></label>;
        })}</div>}
      </fieldset>
      <div className="si-form-row"><Field label="考试日期（北京时间）"><input type="date" required min={bounds.min} max={bounds.max} value={draft.exam_date} onChange={(event) => onChange({ ...draft, exam_date: event.target.value })} /></Field><Field label="每日复习预算（分钟）"><input type="number" required min={10} max={240} step={1} value={draft.daily_minutes} onChange={(event) => onChange({ ...draft, daily_minutes: event.target.value })} /></Field></div>
      <p className="si-muted">考试须在明天至未来 90 天内；每日 10—240 分钟。每项任务暂按 10 分钟估算，并非完成时长保证。</p>
      <Button type="submit" tone="primary" disabled={!draft.bank_ids.length || previewing || uncertain || saved}>{previewing ? "正在生成预览…" : saved ? "已保存，修改设置可开始新草稿" : "生成复习预览"}</Button>
    </fieldset>
    {uncertain && <p className="si-warning">保存结果尚待确认，暂时锁定原草稿。请在下方沿用同一请求重试，避免重复创建。</p>}
  </form>;
}

export function RevisionSchedule({ preview }) {
  const headingId = useId();
  if (!preview) return <div className="si-preview-empty"><CalendarDays size={26} /><h3>日程先预览，确认后再加入任务</h3><p>选择题库、考试日期和每天的预算后，这里会显示真实证据驱动的复习与复测安排。</p></div>;
  const days = new Map();
  for (const task of preview.tasks) {
    if (!days.has(task.due_date)) days.set(task.due_date, []);
    days.get(task.due_date).push(task);
  }
  return <section className="si-schedule" aria-labelledby={headingId}>
    <h3 id={headingId}>2. 检查复习日程预览</h3>
    <p>考试日期：<time dateTime={preview.exam_date}>{preview.exam_date}</time> · 每日预算 {preview.daily_minutes} 分钟</p>
    <p><strong>{preview.tasks.length} 项任务 · 预计共 {preview.total_minutes} 分钟</strong></p>
    <p className="si-muted">每项按 10 分钟估算。优先处理有把握却答错的题，再安排复习与间隔复测；复测仍为同题，不代表新题迁移验证。</p>
    {preview.unscheduled_count > 0 && <p className="si-warning" role="alert">还有 {preview.unscheduled_count} 项未排入日程。现有预算未覆盖全部候选任务；可调整范围、日期或每日预算后重新预览。</p>}
    {!!preview.warnings?.length && <ul className="si-warnings" aria-label="排程提醒">{preview.warnings.map((warning, index) => <li key={JSON.stringify([index, warning])}>{warning}</li>)}</ul>}
    {!preview.tasks.length ? <p className="si-warning">当前条件下没有可导入任务。请调整设置并重新预览；不会创建空计划。</p> : <div className="si-schedule-days">{[...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, tasks]) => <section key={date} className="si-schedule-day" aria-label={`${date} 的复习任务`}>
      <h4><time dateTime={date}>{date}</time><span>预计 {tasks.reduce((sum, task) => sum + task.minutes, 0)} 分钟</span></h4>
      <ol>{tasks.map((task) => <li key={JSON.stringify([task.bank_id, task.question_id, task.phase, task.due_date])}><span className={`si-phase si-phase-${task.phase === "retest" ? "retest" : "review"}`}>{task.phase === "retest" ? "复测（同题）" : "复习"}</span><div><strong>{task.title}</strong><p>{task.reason}</p>{task.reopen_url && <InternalLink href={task.reopen_url}>直接练习／恢复本题</InternalLink>}{task.source_url && <InternalLink href={task.source_url}>回访同概念的来源活动</InternalLink>}</div><span className="si-task-minutes">约 {task.minutes} 分钟</span></li>)}</ol>
    </section>)}</div>}
  </section>;
}

export function PlanSaveStatus({ saved, error = "", uncertain = false, refreshing = false, refreshError = "", onRefresh, onNavigate }) {
  if (saved) return <section className="si-saved" role="status"><h3>{saved.replayed ? "已确认原复习计划，无需重复创建" : "复习计划已保存"}</h3><p>已保存 {saved.task_count} 项任务到目标与计划。{refreshing ? "正在同步任务看板…" : "可以前往查看与调整。"}</p>{refreshError && <div role="alert"><p>计划已经保存，但工作区刷新失败：{refreshError}。请只重试刷新，不要再次导入。</p><Button onClick={onRefresh} disabled={refreshing}>仅重新刷新工作区</Button></div>}<div className="si-actions"><InternalLink href="/tasks" onNavigate={onNavigate} className="button">查看任务看板</InternalLink><InternalLink href="/plans" onNavigate={onNavigate} className="button">查看目标与计划</InternalLink></div></section>;
  if (error) return <div className="si-warning" role="alert"><p>{error}</p>{uncertain && <p>原预览、输入和请求标识已保留；重试只核对或完成同一份导入，不会自动发送。</p>}</div>;
  return null;
}

export function StudyInsights() {
  const { user } = useApp();
  return <StudyInsightsWorkspace key={user?.id || "guest"} />;
}

function StudyInsightsWorkspace() {
  const { go, notify, refresh } = useApp();
  const [read, setRead] = useState({ status: "loading", data: null, error: "" });
  const [reload, setReload] = useState(0);
  const [category, setCategory] = useState("all"), [bankId, setBankId] = useState(""), [query, setQuery] = useState("");
  const [draft, setDraft] = useState({ bank_ids: [], exam_date: "", daily_minutes: "30" });
  const [preview, setPreview] = useState(null), [previewing, setPreviewing] = useState(false), [previewError, setPreviewError] = useState("");
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState(""), [uncertain, setUncertain] = useState(false);
  const [saved, setSaved] = useState(null), [refreshing, setRefreshing] = useState(false), [refreshError, setRefreshError] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const alive = useRef(true), previewRequest = useRef(null), previewTicket = useRef(0), writeLock = useRef(false), submission = useRef(null), refreshLock = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; previewTicket.current++; previewRequest.current?.abort(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setRead({ status: "loading", data: null, error: "" });
    api("/study-insights", "GET", undefined, { signal: controller.signal }).then((data) => {
      if (!Array.isArray(data?.items) || !Array.isArray(data?.banks) || !data?.summary) throw new Error("学习证据返回格式不完整，请重新读取");
      if (current) setRead({ status: "ready", data, error: "" });
    }).catch((error) => {
      if (current && error.name !== "AbortError") setRead({ status: "error", data: null, error: error.message });
    });
    return () => { current = false; controller.abort(); };
  }, [reload]);
  useEffect(() => {
    const beforeLeave = (event) => {
      if (saving) { event.preventDefault(); notify("正在确认保存结果，请稍候再离开。", true); }
      else if (uncertain && !window.confirm("保存结果尚未确认。离开会丢失本次重试标识，请优先沿用同一请求重试。仍要离开吗？")) event.preventDefault();
    };
    const beforeUnload = (event) => { if (saving || uncertain) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("study-before-navigate", beforeLeave);
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("study-before-navigate", beforeLeave); window.removeEventListener("beforeunload", beforeUnload); };
  }, [saving, uncertain, notify]);
  const busy = saving || previewing || refreshing;
  function changeDraft(next) {
    if (writeLock.current || previewing || uncertain || refreshing) return;
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    previewRequest.current?.abort();
    previewTicket.current++;
    setDraft(next);
    setPreview(null);
    setPreviewError("");
    setSaveError("");
    setRefreshError("");
    if (saved) setDraftNotice("原计划仍保留在目标与计划中；本次编辑开始新的草稿，不会修改已保存的任务。");
    setSaved(null);
    submission.current = null;
  }
  async function generatePreview(event) {
    event.preventDefault();
    if (writeLock.current || previewRequest.current || uncertain || refreshing || saved) return;
    const inputs = snapshotRevisionInputs(draft);
    const bounds = examDateBounds();
    if (!inputs.bank_ids.length || inputs.bank_ids.length > 20 || inputs.bank_ids.some((id) => !read.data?.banks.some((bank) => bank.id === id && bank.approved_count > 0)) || !Number.isInteger(inputs.daily_minutes) || inputs.daily_minutes < 10 || inputs.daily_minutes > 240 || !/^\d{4}-\d{2}-\d{2}$/.test(inputs.exam_date) || inputs.exam_date < bounds.min || inputs.exam_date > bounds.max) {
      setPreviewError("请选 1—20 个有已审核题目的题库，填写未来 90 天内的考试日期和 10—240 分钟的每日整数预算。");
      return;
    }
    const controller = new AbortController(), ticket = ++previewTicket.current;
    previewRequest.current = controller;
    setPreviewing(true);
    setPreviewError("");
    setSaveError("");
    setPreview(null);
    try {
      const result = await api("/study-insights/preview", "POST", inputs, { signal: controller.signal });
      if (!result?.preview_hash || !Array.isArray(result.tasks)) throw new Error("排程预览返回格式不完整，请重新生成；尚未创建任务");
      if (alive.current && ticket === previewTicket.current) setPreview({ inputs, result });
    } catch (error) {
      if (alive.current && ticket === previewTicket.current && error.name !== "AbortError") setPreviewError(error.message);
    } finally {
      if (previewRequest.current === controller) previewRequest.current = null;
      if (alive.current && ticket === previewTicket.current) setPreviewing(false);
    }
  }
  async function refreshWorkspace() {
    if (refreshLock.current) return;
    refreshLock.current = true;
    setRefreshing(true);
    setRefreshError("");
    try { await refresh(); }
    catch (error) { if (alive.current) setRefreshError(error.message); }
    finally { refreshLock.current = false; if (alive.current) setRefreshing(false); }
  }
  async function confirmPlan() {
    if (writeLock.current || previewRequest.current || saved || !preview?.result.tasks.length) return;
    writeLock.current = true;
    setSaving(true);
    setSaveError("");
    // Persist the acknowledgement before refreshing the workspace: a refresh failure is not a failed import.
    submission.current = revisionPlanSubmission(preview, submission.current);
    let acknowledged = false;
    try {
      const result = await api("/study-insights/plan", "POST", submission.current);
      if (!result?.plan_id || !Number.isInteger(result.task_count)) throw new Error("保存响应不完整，尚未确认导入结果");
      acknowledged = true;
      if (alive.current) { setSaved(result); setUncertain(false); notify(result.replayed ? "已找到原复习计划，没有重复创建" : "复习计划已保存"); }
    } catch (error) {
      if (!alive.current) return;
      if (error.status === 409) {
        setPreview(null);
        setUncertain(false);
        setSaveError("预览已过期：作答证据、题目版本或日期可能已变化。请重新生成预览，检查日程后再确认。");
      } else {
        const ambiguous = !error.status || error.status >= 500 || error.code === "INVALID_RESPONSE";
        setUncertain(ambiguous);
        setSaveError(ambiguous ? `尚未确认是否已保存：${error.message}。请沿用同一请求重试。` : error.message);
      }
    } finally {
      writeLock.current = false;
      if (alive.current) setSaving(false);
    }
    if (acknowledged && alive.current) await refreshWorkspace();
  }
  return <div className="study-insights-page">
    <PageTitle title="学习盲区与复习" subtitle="把一次作答的把握与帮助讲清楚，再决定考前先复习什么。" />
    <section className="si-hero"><Target size={26} aria-hidden="true" /><div><h2>看的是证据，不给自己贴标签</h2><p>信心与协助情况来自你提交前的自报，不是监控，也不是对能力的永久评价。答对一次不代表掌握；重复同一道题不等于在新题上完成迁移。</p><p>题目修订后，旧版本记录不会继续证明当前版本；未记录元数据的历史作答与待自行核对的简答题显示为「尚未核验」。同题历史结果已展示答案时，服务端会按「看过答案」记录。</p></div></section>
    <EvidenceBoard {...read} category={category} bankId={bankId} query={query} onCategoryChange={setCategory} onBankChange={setBankId} onQueryChange={setQuery} onRetry={() => setReload((value) => value + 1)} onNavigate={go} disabled={busy} />
    <ActivityEvidenceBoard data={read.data} onNavigate={go} />
    <section className="card si-planner" aria-label="考前复习安排"><div className="si-section-head"><div><h2>依据作答证据安排考前复习</h2><p>先预览、再确认；只有明确确认后才创建目标与任务。</p></div><CalendarDays size={25} aria-hidden="true" /></div>
      <div className="si-planner-layout"><div><ExamRevisionForm banks={read.data?.banks || []} ready={read.status === "ready"} draft={draft} onChange={changeDraft} onPreview={generatePreview} disabled={busy || uncertain} previewing={previewing} uncertain={uncertain} saved={!!saved} />{draftNotice && <p className="si-muted" role="status">{draftNotice}</p>}{previewError && <p className="si-warning" role="alert">{previewError}</p>}</div>
        <div className="si-preview"><RevisionSchedule preview={preview?.result} /><PlanSaveStatus saved={saved} error={saveError} uncertain={uncertain} refreshing={refreshing} refreshError={refreshError} onRefresh={refreshWorkspace} onNavigate={go} />
          {preview && !saved && <div className="si-confirm"><p>将创建 1 个复习目标和 {preview.result.tasks.length} 项任务，不会覆盖已有计划。请核对上方日期、优先级和未排入提醒。</p><Button tone="primary" disabled={busy || !preview.result.tasks.length} onClick={confirmPlan}>{saving ? "正在确认保存…" : uncertain ? "沿用同一请求重试" : "确认并加入目标与任务"}</Button></div>}
        </div>
      </div>
    </section>
  </div>;
}
