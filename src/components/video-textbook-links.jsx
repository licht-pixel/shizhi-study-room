import { useEffect, useRef, useState } from "react";
import { api, displayDate } from "../api.js";
import { citationHref, citationPage } from "./document-links.js";
import {
  canGenerateTextbookLinks, canRetryTextbookLinks, createTextbookLinksSession,
  emptyTextbookLinksState, textbookLinkTime,
} from "./video-textbook-links.js";
import "../styles/video-textbook-links.css";

const RELATIONS = {
  supports: "AI 建议对应 / 表述一致（待核对）",
  complements: "AI 建议相关补充（待核对）",
  potential_conflict: "AI 提示疑似差异（待核对）",
};
const REVIEWS = {
  unreviewed: "未人工核对",
  confirmed: "人工已确认 · 不代表客观正确",
  rejected: "人工已排除",
};
const REVIEW_ACTIONS = [
  ["confirmed", "人工确认"], ["rejected", "排除此建议"], ["unreviewed", "恢复未核对"],
];

export function TextbookLinkRecord({ item, locked = false, onSeek, onReview }) {
  const current = item.source_status === "current";
  return (
    <article className="vtl-record" data-testid={`textbook-link-${item.id}`}>
      <header className="vtl-record-heading">
        <div>
          <h4>{item.heading}</h4>
          <p>对照教材：{item.document_title}</p>
        </div>
        <span className="vtl-meta">
          {item.assessment_origin === "model" ? "模型建议 · 非事实判定" : "检索结果 · 未调用模型"}
          {item.created_at && <time dateTime={item.created_at}>{displayDate(item.created_at)}</time>}
        </span>
      </header>
      {!current && (
        <p className="vtl-warning" role="status">
          {item.source_status === "changed" ? "来源已变化" : "来源已不可用或已删除"}。
          以下仅为历史摘录，已停用时间跳转、教材链接和人工核对。请在上方选择当前段落与教材重新对照。
        </p>
      )}
      {item.uncertainty && <p className="vtl-muted">核对提示：{item.uncertainty}</p>}
      {item.status === "no_match" && (
        <p className="vtl-empty" role="status">本次未找到可验证的对应片段，不代表教材缺少相关内容。可换一个段落或教材重新对照。</p>
      )}
      {item.candidates.map((candidate, index) => {
        const page = citationPage(candidate.citation);
        const href = current ? citationHref(candidate.citation) : null;
        return (
          <section className="vtl-candidate" key={candidate.id} data-testid={`textbook-link-candidate-${candidate.id}`} aria-label={`对照建议 ${index + 1}`}>
            <h5 className={candidate.relation === "potential_conflict" ? "vtl-conflict" : ""}>
              {index + 1}. {RELATIONS[candidate.relation] || "AI 对照建议（待核对）"}
            </h5>
            <p className="vtl-explanation">{candidate.explanation}</p>
            <div className="vtl-evidence-grid">
              <div className="vtl-evidence">
                <h6>视频字幕原文</h6>
                {candidate.video_evidence.map((evidence) => (
                  <div key={evidence.segment_id} className="vtl-video-quote">
                    <button type="button" className="vtl-time" disabled={!current || !onSeek}
                      aria-label={`跳转视频至 ${textbookLinkTime(evidence.start)}`}
                      onClick={() => onSeek?.(evidence.start)}>
                      {textbookLinkTime(evidence.start)}–{textbookLinkTime(evidence.end)}
                    </button>
                    <blockquote>{evidence.quote}</blockquote>
                  </div>
                ))}
              </div>
              <div className="vtl-evidence">
                <h6>教材原文 · {page === undefined ? "教材摘录 / 页码未知" : `第 ${page} 页`}</h6>
                <p className="vtl-source-title">{candidate.citation.title}</p>
                <blockquote>{candidate.citation.quote}</blockquote>
                {href ? (
                  <a className="vtl-citation" href={href} target="_blank" rel="noopener noreferrer" aria-label="打开教材原文（新标签页）">
                    打开教材原文（新标签页）
                  </a>
                ) : <span className="vtl-muted">教材原文链接不可用，保留历史摘录供查阅。</span>}
              </div>
            </div>
            <div className="vtl-review">
              <strong className={`vtl-review-status is-${candidate.review}`}>
                {!current && "历史标记："}{REVIEWS[candidate.review] || REVIEWS.unreviewed}
              </strong>
              <div className="vtl-actions" role="group" aria-label={`建议 ${index + 1} 的人工核对状态`}>
                {REVIEW_ACTIONS.map(([value, label]) => (
                  <button key={value} type="button" className="vtl-button" disabled={locked || !current}
                    aria-pressed={candidate.review === value} onClick={() => onReview?.(item.id, candidate.id, value)}>{label}</button>
                ))}
              </div>
            </div>
          </section>
        );
      })}
    </article>
  );
}

export function VideoTextbookLinksView({ state, sections = [], onSeek, actions = {} }) {
  const locked = state.busy || !!state.pending;
  const selectedSectionExists = sections.some((section) => section.id === state.sectionId);
  const selectedBookExists = state.books.some((book) => book.id === state.documentId);
  return (
    <section className="vtl-panel" aria-label="视频与教材对照" data-testid="video-textbook-links">
      <header className="vtl-heading">
        <div><h3>视频与教材对照</h3><p>完整 AI 笔记仍是正文；这里按所选段落补充原文对照，每次最多 3 条建议。</p></div>
        <span className="vtl-label">辅助核对</span>
      </header>
      <p className="vtl-muted">时间按钮使用现有播放定位；字幕时间可能有偏差。B站播放器不提供实时进度，这里不做自动同步。教材在新标签页打开，不中断当前笔记。</p>
      <form className="vtl-form" onSubmit={(event) => { event.preventDefault(); actions.generate?.(); }}>
        <div className="vtl-selection-grid">
          <label>笔记段落
            <select aria-label="笔记段落" value={state.sectionId} disabled={locked || !sections.length} onChange={(event) => actions.selectSection?.(event.target.value)}>
              <option value="">请选择已完成的笔记段落</option>
              {state.sectionId && !selectedSectionExists && <option value={state.sectionId}>原选择段落已不可用</option>}
              {sections.map((section, index) => <option value={section.id} key={section.id}>{index + 1}. {section.heading}</option>)}
            </select>
          </label>
          <label>对照教材
            <select aria-label="对照教材" value={state.documentId} disabled={locked || state.loadingBooks || !state.books.length} onChange={(event) => actions.selectDocument?.(event.target.value)}>
              <option value="">请选择自己的教材（不会自动选择）</option>
              {state.documentId && !selectedBookExists && <option value={state.documentId}>原选择教材已不可用</option>}
              {state.books.map((book) => <option value={book.id} key={book.id}>{book.title}</option>)}
            </select>
          </label>
        </div>
        {!sections.length && <p className="vtl-empty" role="status">暂无可对照的已完成笔记段落；草稿不参与教材对照。</p>}
        {state.loadingBooks && <p role="status">正在读取教材列表…</p>}
        {state.booksError && <div className="vtl-error" role="alert">教材列表读取失败：{state.booksError}</div>}
        {!state.loadingBooks && !state.booksError && !state.books.length && <p className="vtl-empty" role="status">知识库中暂无教材。请先在个人知识库添加教材；已有对照历史仍可阅读。</p>}
        <button className="vtl-button" type="button" onClick={actions.refreshBooks} disabled={state.loadingBooks || state.busy}>刷新教材列表</button>
        <label className="vtl-consent">
          <input type="checkbox" checked={state.consent} disabled={locked} onChange={(event) => actions.setConsent?.(event.target.checked)} />
          <span>同意将所选段落的字幕与所选教材的相关摘录发送给我配置的 AI 模型</span>
        </label>
        <p className="vtl-muted">可能产生模型费用；只在点击生成或明确重试时请求。未配置模型时仍可阅读历史、回访来源和人工核对。</p>
        <div className="vtl-actions">
          <button type="submit" className="vtl-button vtl-primary" disabled={!canGenerateTextbookLinks(state, sections)}>生成对照建议</button>
          {!state.consent && !state.pending && <span className="vtl-muted">请先选择段落、教材并勾选同意。</span>}
        </div>
      </form>
      <div aria-live="polite">
        {state.busy && <p role="status">{state.pending?.kind === "review" ? "正在保存人工核对状态…" : "正在生成对照建议…"} 请勿重复提交。</p>}
        {state.notice && <p className="vtl-notice" role="status">{state.notice}</p>}
      </div>
      {state.writeError && <div className="vtl-error" role="alert">{state.writeError}</div>}
      {state.pending && !state.busy && (
        <div className="vtl-retry">
          <p>{state.pending.kind === "generate" ? `本次固定选择：${state.pending.sectionHeading} / ${state.pending.documentTitle}。` : "本次核对请求及版本已保留。"}不会自动重试。历史读取不会调用模型。</p>
          <div className="vtl-actions">
            <button type="button" className="vtl-button" disabled={!canRetryTextbookLinks(state)} onClick={actions.retry}>{state.pending.kind === "generate" ? "重试本次生成" : "重试保存核对"}</button>
            <button type="button" className="vtl-button" onClick={actions.abandon}>放弃本次重试，重新选择</button>
          </div>
          {!canRetryTextbookLinks(state) && <p className="vtl-muted">来源或记录版本已变化，请放弃本次重试后重新核对。</p>}
        </div>
      )}
      <div className="vtl-history-heading">
        <h4>本视频的对照历史 <span>({state.items.length})</span></h4>
        <button type="button" className="vtl-button" onClick={actions.refreshHistory} disabled={state.busy || state.loadingHistory}>刷新对照历史</button>
      </div>
      {state.loadingHistory && <p role="status">正在恢复对照历史…</p>}
      {state.historyError && <div className="vtl-error" role="alert">对照历史读取失败：{state.historyError}。已有内容未清空，可手动刷新。</div>}
      {!state.loadingHistory && !state.historyError && !state.items.length && <p className="vtl-empty" role="status">还没有已保存的对照。选择一段完整笔记与教材后，可手动生成建议。</p>}
      <div className="vtl-history" data-testid="textbook-link-history">
        {state.items.map((item) => <TextbookLinkRecord item={item} key={item.id} locked={locked} onSeek={onSeek} onReview={actions.review} />)}
      </div>
      <p className="vtl-footnote">模型建议、疑似差异与人工标记均不构成客观正确性证明。请结合完整上下文和教材版本自行核对。</p>
    </section>
  );
}

function VideoTextbookLinksSession({ videoId, sections, onSeek }) {
  const [state, setState] = useState(() => emptyTextbookLinksState(videoId));
  const session = useRef(null);
  useEffect(() => {
    const current = createTextbookLinksSession({ videoId, request: api, onChange: setState });
    session.current = current;
    setState(current.getSnapshot());
    void current.start();
    return () => { current.dispose(); session.current = null; };
  }, [videoId]);
  useEffect(() => { session.current?.setSections(sections); }, [videoId, sections]);
  const actions = {
    selectSection: (id) => session.current?.selectSection(id),
    selectDocument: (id) => session.current?.selectDocument(id),
    setConsent: (value) => session.current?.setConsent(value),
    generate: () => session.current?.generate(),
    review: (link, candidate, value) => session.current?.review(link, candidate, value),
    retry: () => session.current?.retry(),
    abandon: () => session.current?.abandon(),
    refreshHistory: () => session.current?.refreshHistory(),
    refreshBooks: () => session.current?.refreshBooks(),
  };
  return <VideoTextbookLinksView state={state} sections={sections} onSeek={onSeek} actions={actions} />;
}

export function VideoTextbookLinks({ videoId, sections, onSeek }) {
  // Only this panel is keyed by video; comparison activity never remounts the player.
  return <VideoTextbookLinksSession key={videoId} videoId={videoId} sections={sections} onSeek={onSeek} />;
}
