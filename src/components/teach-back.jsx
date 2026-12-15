import { Button } from "./ui.jsx";

export const rubricLabels = { clarity: "讲解清晰度", conditions: "关键条件", example_reasoning: "例子与推理", misconceptions: "可能的误解", unsupported_claims: "缺少依据的说法" };
const statusLabels = { observed: "本次有表达证据", needs_work: "建议补充核对", needs_more_evidence: "表达证据不足", not_checked: "本次未核对" };
export function readReflectionDraft(key, id) {
  try { return JSON.parse(sessionStorage.getItem(key) || "{}")[id]?.value || null; } catch { return null; }
}
export function saveReflectionDraft(key, id, value) {
  try {
    const all = JSON.parse(sessionStorage.getItem(key) || "{}");
    all[id] = { value, saved: Date.now() };
    const entries = Object.entries(all).sort((a, b) => b[1].saved - a[1].saved).slice(0, 20);
    sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    return true;
  } catch { return false; }
}
export function ReflectionSourcePicker({ value, onChange, cards = [], documents = [], disabled = false }) {
  return <fieldset className="reflection-source" disabled={disabled}>
    <legend>选择讲解或回忆依据</legend>
    <label>来源方式<select value={value.kind} onChange={e => onChange({ ...value, kind: e.target.value, sourceId: "" })}>
      <option value="card">我的知识卡片</option><option value="document">教材与主题</option><option value="unguided">自由主题（无教材依据）</option>
    </select></label>
    {value.kind !== "unguided" && <label>{value.kind === "card" ? "知识卡片" : "教材"}<select value={value.sourceId} onChange={e => onChange({ ...value, sourceId: e.target.value })}>
      <option value="">请选择</option>{(value.kind === "card" ? cards : documents).map(item => <option key={item.id} value={item.id}>{item.card?.title || item.title}</option>)}
    </select></label>}
    {value.kind !== "card" && <label>具体主题<input maxLength={180} value={value.topic} onChange={e => onChange({ ...value, topic: e.target.value })} /></label>}
    <p className="fineprint">{value.kind === "unguided" ? "已明确选择无教材依据：同伴的问题与观察均为模型补充，需自行核对。" : "只读取你自己的来源；原文删除或版本变化会阻止继续生成，不会静默换用新材料。"}</p>
  </fieldset>;
}
export function reflectionSourceInput(value) {
  if (value.kind === "card") { if (!value.sourceId) throw new Error("请先选择知识卡片。"); return { card_id: value.sourceId }; }
  if (!value.topic.trim()) throw new Error("请填写具体主题。");
  if (value.kind === "document") { if (!value.sourceId) throw new Error("请先选择教材。"); return { document_id: value.sourceId, topic: value.topic.trim() }; }
  return { topic: value.topic.trim(), unguided: true };
}
function Provenance({ item }) {
  return <small>{item.origin === "reference" ? `参考原文 ${item.reference_indices.join("、")} 支持；观察仍由模型生成` : "模型补充 · 无直接教材依据"}</small>;
}
export function ReflectionReferences({ source, status, error }) {
  return <details className="reflection-references"><summary>查看固定参考原文与版本 · {["model_supplement", "self_report"].includes(source.basis) ? "无教材依据" : "来源快照"}</summary>
    {status !== "current" && <p role="alert">{error || "原来源已变化或删除，以下仅为历史快照。"}</p>}
    {!source.references.length && <p>没有可核验的教材原文，不将模型补充当作教材结论。</p>}
    {source.references.map(ref => <article key={ref.index}><strong>参考 {ref.index} · {ref.title}</strong><small>版本：{ref.edition_id || "文本快照"} · 页码：{ref.page ?? "未记录"}</small><blockquote>{ref.content}</blockquote></article>)}
  </details>;
}
export function TeachBackTranscript({ session }) {
  return <section className="card teach-back-transcript"><h2>{session.topic}</h2><p>学生先讲，同伴每次只问一个问题；说「懂了」不算讲解证据。最多 {session.max_rounds} 轮。</p>
    <p className="fineprint">{session.help_used ? "已请求同伴讲解 · 有站内讲解协助" : "未请求站内讲解 · 站外帮助未知，不等于独立完成"}</p>
    <ReflectionReferences source={session.source} status={session.source_status} error={session.source_error} />
    {session.turns.map(turn => <article className="teach-back-turn" key={turn.ordinal}>
      <h3>第 {turn.ordinal} 轮 · {turn.action === "revise" ? "修订讲解" : turn.action === "explain" ? "请求同伴讲解" : "学生讲解"}</h3>
      <blockquote>{turn.student_text || "请求解释当前疑点"}</blockquote><p>{turn.peer.observation}</p>
      {turn.peer.explanation && <div className="teach-back-explanation"><strong>已接受讲解（增加协助记录）</strong><p>{turn.peer.explanation}</p></div>}
      {turn.peer.question && <p className="teach-back-question">同伴追问：{turn.peer.question}</p>}<Provenance item={turn.peer} />
    </article>)}
    {session.summary && <section><h3>定性复盘</h3><p>{session.summary.recap}</p><p>{session.summary.notice}</p>
      {Object.entries(session.summary.rubric).map(([key, part]) => <article className="teach-back-rubric" key={key}><h4>{rubricLabels[key]} · {statusLabels[part.status]}</h4><p>{part.note}</p><Provenance item={part} />{part.quotes.map((quote, i) => <blockquote key={i}>学生第 {quote.turn} 轮原话：{quote.quote}</blockquote>)}</article>)}
      <p>下一步：{session.summary.next_step}</p></section>}
    <a href={`/api/teach-back/${encodeURIComponent(session.id)}/export`} download>导出讲解记录</a>
  </section>;
}
export function TeachBackComposer({ session, text, onText, busy, onAction }) {
  const closed = session?.status === "finished" || session?.source_status === "unavailable";
  const capped = session && session.turns.length >= session.max_rounds;
  return <section className="card teach-back-composer"><label>{session ? "补充或修订自己的讲解" : "先用自己的话讲给同伴听"}<textarea value={text} maxLength={4000} rows={7} disabled={busy || closed} onChange={e => onText(e.target.value)} placeholder="说明一个条件、例子或推理过程，而不只是说懂了。" /></label>
    <div className="reflection-actions">{!session ? <Button disabled={busy || !text.trim()} onClick={() => onAction("start")}>我讲完了，请同伴追问</Button> : <>
      <Button disabled={busy || closed || capped || !text.trim()} onClick={() => onAction("answer")}>补充回答</Button><Button disabled={busy || closed || capped || !text.trim()} onClick={() => onAction("revise")}>修订讲解</Button>
      <Button disabled={busy || closed || capped} onClick={() => onAction("explain")}>请求同伴讲解（记为协助）</Button><Button disabled={busy || closed || !!text.trim()} onClick={() => onAction("finish")}>结束并生成定性复盘</Button>
    </>}</div>{text.trim() && session && <small>先保存补充或修订，再结束复盘。</small>}{capped && <p>六轮已完成，请结束复盘；未保存文字仍可复制。</p>}
    {busy && <p role="status">同伴正在处理，本轮成功保存后才会清空草稿…</p>}
  </section>;
}
