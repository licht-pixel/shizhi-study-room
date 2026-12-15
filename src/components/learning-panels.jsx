import { useEffect, useRef } from "react";
import { BookOpen, Layers } from "lucide-react";
import { Markup } from "./ui.jsx";
import { DocumentCitation } from "./document-citation.jsx";
import { citationPage } from "./document-links.js";
import { KnowledgeCardExportActions, KnowledgeCardTemplate } from "./knowledge-card-actions.jsx";
import { learningSources } from "./learning-sources.js";

// Historical message bodies stay untouched; card events render as a compact receipt.
export function LearningMessageContent({ message, onOpenCard }) {
  if (message.role !== "assistant" || message.tutor?.event !== "knowledge_card") {
    return <Markup>{message.content}</Markup>;
  }
  const state = message.tutor;
  const conceptId = state.points?.[state.step_index]?.id;
  const card = state.cards?.find((item) => item.concept_id === conceptId) || state.cards?.at(-1);
  return <div className="knowledge-card-receipt"
    title="已整理到右侧知识卡片；当前问题与学习进度不变。"
    aria-label="已整理到右侧知识卡片；当前问题与学习进度不变。">
    <Layers size={14} aria-hidden="true" />
    <span>{card?.title ? "「" + card.title + "」卡片已生成" : "知识卡片已生成"}</span>
    {onOpenCard ? <button type="button" className="knowledge-card-open" onClick={onOpenCard} aria-controls="learning-reference-column">阅读 / 导出</button> : <small>右侧阅读 / 导出</small>}
  </div>;
}

function KnowledgeCard({ card, current, goal }) {
  return (
    <details className="knowledge-card" open={current}>
      <summary>{card.title} · 知识卡片</summary>
      <KnowledgeCardDetails card={card} goal={goal} />
    </details>
  );
}

export function KnowledgeCardDetails({ card, goal = "" }) {
  return (
      <div className="knowledge-card-body">
        <KnowledgeCardExportActions cards={[card]} goal={goal} single />
        <h4>是什么</h4><Markup>{card.definition}</Markup>
        <h4>换个说法</h4><Markup>{card.plain_explanation}</Markup>
        <h4>抓住这几点</h4>
        <ul>{(card.key_points || []).map((item, index) => <li key={index}><Markup>{item}</Markup></li>)}</ul>
        <h4>自拟小例子</h4><Markup>{card.example}</Markup>
        <h4>怎么用在本题</h4><Markup>{card.problem_connection}</Markup>
        <h4>容易混淆</h4><Markup>{card.common_mistake}</Markup>
        <h4>自己试试</h4><Markup>{card.quick_check}</Markup>
        <details className="knowledge-card-sources">
          <summary>查看教材原文与版本 · {(card.sources || []).length} 处</summary>
          {(card.sources || []).map((source, index) => (
            <DocumentCitation key={source.evidence_id || `${source.doc_id || "source"}:${index}`} source={source} />
          ))}
        </details>
        <p className="fineprint">卡片用于理解，未评估是否掌握；辅导问题与进度保持不变。</p>
      </div>
  );
}

// Kept outside TutorProgress: scrolling the dialogue never hides or duplicates cards.
export function KnowledgeCardsPanel({ state, loading = false, active = true }) {
  const cards = state?.cards || [];
  const currentId = state?.points?.[state.step_index]?.id;
  const scrollRef = useRef(null);
  const activeRef = useRef(null);
  const latest = cards.at(-1);
  const signature = cards.map((card) => `${card.concept_id}:${card.created_at || ""}`).join("|");
  useEffect(() => {
    if (loading || !active) return;
    const frame = requestAnimationFrame(() => {
      const panel = scrollRef.current;
      const active = activeRef.current;
      if (!panel || !active) return;
      // Scroll only this pane, never the whole page or the question/composer.
      panel.scrollTop += active.getBoundingClientRect().top - panel.getBoundingClientRect().top - 10;
    });
    return () => cancelAnimationFrame(frame);
  }, [signature, loading, active]);
  return <section className="card learning-panel knowledge-cards-panel" aria-label="知识卡片" aria-busy={loading}>
    <header className="learning-panel-heading">
      <h2><Layers size={18} />知识卡片</h2>
      <span className="learning-panel-count" role="status">{loading ? "切换中…" : `${cards.length} 张`}</span>
    </header>
    <p className="learning-panel-caption">独立收好每个知识点，之后也能回来复习。</p>
    {loading ? <p className="learning-panel-empty" role="status">正在加载这段对话的卡片…</p> : <>
      {cards.length > 0 && <div className="learning-panel-tools">
        <KnowledgeCardExportActions cards={cards} goal={state?.goal} />
      </div>}
      <div className="learning-panel-scroll knowledge-cards-scroll" ref={scrollRef} tabIndex={0} aria-label="卡片内容">
        {cards.length ? cards.map((card) => <div key={card.concept_id} ref={card === latest ? activeRef : null}>
          <KnowledgeCard card={card} goal={state?.goal} current={card.concept_id === currentId || card === latest} />
        </div>) : <div className="learning-panel-empty">
          <Layers size={27} aria-hidden="true" />
          <h3>把不懂的地方，变成自己的卡片</h3>
          <p>还没有生成卡片。对当前知识点说“不懂”，AI 会检索知识库，整理成易懂的七栏卡片，显示在这里。</p>
          <p>没有教材依据时会如实说明，不编造来源。</p>
        </div>}
        <KnowledgeCardTemplate />
        {cards.length > 0 && <p className="fineprint">仅导出本次对话的卡片与引用摘录，不含完整教材。分享前请检查个人题目与资料内容。</p>}
      </div>
    </>}
  </section>;
}

export function KnowledgeSourcesPanel({ state, messages = [], loading = false }) {
  const sources = learningSources(state, messages);
  return <section className="card learning-panel knowledge-sources-panel" aria-label="知识来源" aria-busy={loading}>
    <header className="learning-panel-heading">
      <h2><BookOpen size={18} />知识来源</h2>
      <span className="learning-panel-count">{loading ? "切换中…" : `${sources.length} 处`}</span>
    </header>
    <p className="learning-panel-caption">本次对话与卡片引用的教材原文。</p>
    <div className="learning-panel-scroll" tabIndex={0} aria-label="来源内容">
      {loading ? <p className="learning-panel-empty" role="status">正在加载这段对话的来源…</p> : sources.length ? sources.map(({ key, source, references }) => <details className="learning-source" key={key}>
        <summary><span>{source.title || "教材来源"}</span><small>{citationPage(source) === 0 ? "未分页文档" : citationPage(source) > 0 ? `第 ${citationPage(source)} 页` : "原文片段"}{source.edition_id ? ` · 版本 ${source.edition_id.slice(0, 8)}` : " · 未记录版本"}</small></summary>
        <div className="learning-source-body">
          <ul className="learning-source-references" aria-label="引用位置">{references.map((label) => <li key={label}>{label}</li>)}</ul>
          <DocumentCitation source={{ ...source, index: undefined }} />
        </div>
      </details>) : <div className="learning-panel-empty">
        <p>暂未引用知识库内容</p>
        <p>检索到的书名、页码和原文会放在这里；模型引导不会标成教材来源。</p>
      </div>}
    </div>
  </section>;
}
