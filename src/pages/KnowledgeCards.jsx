import { useEffect, useRef, useState } from "react";
import {
  Layers,
  Search,
  RefreshCw,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { api, displayDate } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Empty, PageTitle, Markup } from "../components/ui.jsx";
import { KnowledgeCardDetails } from "../components/learning-panels.jsx";
import {
  KnowledgeCardExportActions,
  KnowledgeCardTemplate,
} from "../components/knowledge-card-actions.jsx";
import {
  KNOWLEDGE_CARDS_CHANGED,
  filterKnowledgeCards,
  knowledgeCardConversationHref,
  libraryExportCards,
} from "../components/knowledge-card-library.js";

import { BankCardSelection } from "../components/question-bank-card-selection.jsx";
import {
  CARD_BANK_LIMIT,
  addBankCards,
  toggleBankCard,
  retainBankCards,
  cardBankHref,
} from "../components/question-bank-card-selection.js";

const PAGE_SIZE = 20;
const dateLabel = (value) =>
  Number.isFinite(Date.parse(value)) ? displayDate(value) : "时间未记录";

export function KnowledgeCardLibraryView({
  data,
  loading,
  error,
  onRefresh,
  onOpenConversation,
  onBuildBank,
}) {
  const [query, setQuery] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [page, setPage] = useState(0);
  const [checkedIds, setCheckedIds] = useState([]);
  const [selectionNotice, setSelectionNotice] = useState("");
  const entries = data?.cards || [];
  const conversations = [
    ...new Map(
      entries.map((entry) => [entry.conversation_id, entry.conversation_title]),
    ).entries(),
  ];
  // A deleted conversation must not leave an invisible, un-clearable filter.
  const effectiveConversation = conversations.some(
    ([id]) => id === conversationId,
  )
    ? conversationId
    : "";
  const filtered = filterKnowledgeCards(entries, query, effectiveConversation);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(
    currentPage * PAGE_SIZE,
    (currentPage + 1) * PAGE_SIZE,
  );
  const selected =
    visible.find((entry) => entry.id === selectedId) || visible[0];
  const checked = retainBankCards(checkedIds, entries);
  const checkedEntries = checked.map((id) =>
    entries.find((entry) => entry.id === id),
  );
  const pageCandidates = visible
    .filter((entry) => !checked.includes(entry.id))
    .slice(0, CARD_BANK_LIMIT - checked.length);
  useEffect(() => {
    if (!data) return;
    const retained = retainBankCards(checkedIds, data.cards);
    if (retained.length !== checkedIds.length) {
      setCheckedIds(retained);
      setSelectionNotice(
        `有 ${checkedIds.length - retained.length} 张已选卡片已移除，已更新选择；请确认后再生成题库。`,
      );
    }
  }, [data, checkedIds]);
  function toggleChecked(id) {
    setSelectionNotice("");
    setCheckedIds((current) => toggleBankCard(current, id));
  }
  const filterChanged = () => {
    setPage(0);
    setSelectedId("");
  };
  return (
    <div className="knowledge-library-page">
      <PageTitle
        title="知识卡片"
        subtitle="把每次弄懂的知识点，收在一起。随时回看，不必翻找对话。"
      >
        <Button onClick={onRefresh} disabled={loading}>
          <RefreshCw size={16} className={loading ? "spin" : ""} />
          {loading ? "正在读取…" : "刷新卡片"}
        </Button>
      </PageTitle>
      <section
        className="card knowledge-library-overview"
        aria-label="卡片总览"
      >
        <div className="knowledge-library-count">
          <Layers size={23} />
          <div>
            <strong>
              {data ? data.total : "—"}
              <span> 张知识卡片</span>
            </strong>
            <p>
              {data
                ? `来自 ${data.conversation_count} 段对话 · 按生成时间排列`
                : "正在汇总已保存的历史卡片"}
            </p>
          </div>
        </div>
        <p>
          自由发挥与教材辅导中的卡片，都会收在这里。
          <br />
          重复历史不重复计数，重新生成的版本分别保留。
        </p>
        {!!entries.length && (
          <KnowledgeCardExportActions cards={libraryExportCards(entries)} />
        )}
      </section>
      {onBuildBank && !!entries.length && (
        <BankCardSelection
          entries={checkedEntries}
          onRemove={toggleChecked}
          onClear={() => {
            setCheckedIds([]);
            setSelectionNotice("");
          }}
        >
          <Button
            tone="primary"
            disabled={!checked.length || loading}
            onClick={() => onBuildBank(checked)}
          >
            <Layers size={16} />
            用所选 {checked.length} 张卡片生成题库
          </Button>
        </BankCardSelection>
      )}
      {selectionNotice && (
        <p role="status" className="reader-note">
          {selectionNotice}
        </p>
      )}
      {error && (
        <div className="knowledge-library-error" role="alert">
          <p>
            {data ? "刷新失败，下面仍为上次读取的卡片。" : "卡片暂未读取成功。"}
            {error}
          </p>
          <Button onClick={onRefresh} disabled={loading}>
            重新读取
          </Button>
        </div>
      )}
      {data?.unreadable_count > 0 && (
        <p role="status" className="reader-note">
          有 {data.unreadable_count}{" "}
          条历史快照格式异常，未纳入计数；原始记录未改动。
        </p>
      )}
      {!data && loading ? (
        <div className="card">
          <Empty
            icon={Layers}
            title="正在整理你的卡片…"
            text="只读取已有记录，不会调用 AI 或重新生成卡片。"
          />
        </div>
      ) : data && !entries.length ? (
        <div className="card knowledge-library-empty">
          <Empty
            icon={Layers}
            title="还没有知识卡片"
            text="在 AI 学伴里，对不懂的知识点提问，生成的卡片会自动出现在这里。"
          >
            <Button onClick={() => onOpenConversation("")}>
              去 AI 学伴学习
            </Button>
          </Empty>
          <KnowledgeCardTemplate />
        </div>
      ) : (
        !!entries.length && (
          <div className="knowledge-library-layout">
            <aside
              className="card knowledge-library-list"
              aria-label="全部知识卡片"
            >
              <div className="knowledge-library-filters">
                <label className="knowledge-library-search">
                  <Search size={17} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索知识卡片"
                    placeholder="搜索知识点、讲解或原题"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      filterChanged();
                    }}
                  />
                </label>
                <label className="knowledge-library-conversation-filter">
                  <span>来源对话</span>
                  <select
                    aria-label="按来源对话筛选"
                    value={effectiveConversation}
                    onChange={(event) => {
                      setConversationId(event.target.value);
                      filterChanged();
                    }}
                  >
                    <option value="">全部对话</option>
                    {conversations.map(([id, title]) => (
                      <option key={id} value={id}>
                        {title}
                      </option>
                    ))}
                  </select>
                </label>
                {onBuildBank && (
                  <div className="knowledge-library-select-page">
                    <Button
                      disabled={!pageCandidates.length}
                      onClick={() => {
                        setSelectionNotice("");
                        setCheckedIds((current) =>
                          addBankCards(
                            current,
                            pageCandidates.map((entry) => entry.id),
                          ),
                        );
                      }}
                    >
                      选择本页（{pageCandidates.length} 张）
                    </Button>
                    <span>
                      {checked.length === CARD_BANK_LIMIT
                        ? "已达20张上限；仍可阅读其他卡片。"
                        : "勾选用于组库，点击标题阅读。"}
                    </span>
                  </div>
                )}
                <p role="status">
                  {query.trim() || effectiveConversation
                    ? `找到 ${filtered.length} 张 / 共 ${entries.length} 张`
                    : `全部 ${entries.length} 张`}
                </p>
              </div>
              <div className="knowledge-library-items">
                {visible.map((entry) => (
                  <div
                    key={entry.id}
                    className={
                      "knowledge-library-row" +
                      (checked.includes(entry.id) ? " is-checked" : "")
                    }
                  >
                    {onBuildBank && (
                      <label className="knowledge-library-pick">
                        <input
                          type="checkbox"
                          aria-label={`选择组库卡片：${entry.card.title}`}
                          checked={checked.includes(entry.id)}
                          disabled={
                            !checked.includes(entry.id) &&
                            checked.length >= CARD_BANK_LIMIT
                          }
                          onChange={() => toggleChecked(entry.id)}
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      className={
                        "knowledge-library-item" +
                        (entry.id === selected?.id ? " is-selected" : "")
                      }
                      aria-pressed={entry.id === selected?.id}
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <strong>{entry.card.title}</strong>
                      <span className="knowledge-library-excerpt">
                        {entry.card.definition ||
                          entry.card.plain_explanation ||
                          "展开阅读知识点讲解"}
                      </span>
                      <span className="knowledge-library-origin">
                        <BookOpen size={13} aria-hidden="true" />
                        {entry.conversation_title}
                      </span>
                      <time
                        dateTime={
                          Number.isFinite(Date.parse(entry.created_at))
                            ? entry.created_at
                            : undefined
                        }
                      >
                        {dateLabel(entry.created_at)}
                      </time>
                    </button>
                  </div>
                ))}
                {!visible.length && (
                  <Empty
                    icon={Search}
                    title="没有匹配的卡片"
                    text="换个关键词，或清除筛选再试试。"
                  >
                    <Button
                      onClick={() => {
                        setQuery("");
                        setConversationId("");
                        filterChanged();
                      }}
                    >
                      清除筛选
                    </Button>
                  </Empty>
                )}
              </div>
              {pageCount > 1 && (
                <nav
                  className="knowledge-library-pagination"
                  aria-label="卡片分页"
                >
                  <Button
                    aria-label="上一页卡片"
                    disabled={currentPage === 0}
                    onClick={() => {
                      setPage(currentPage - 1);
                      setSelectedId("");
                    }}
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <span>
                    第 {currentPage + 1} / {pageCount} 页
                  </span>
                  <Button
                    aria-label="下一页卡片"
                    disabled={currentPage + 1 >= pageCount}
                    onClick={() => {
                      setPage(currentPage + 1);
                      setSelectedId("");
                    }}
                  >
                    <ChevronRight size={16} />
                  </Button>
                </nav>
              )}
            </aside>
            {selected ? (
              <article
                key={selected.id}
                className="card knowledge-library-reader"
                aria-label="知识卡片详情"
              >
                <header>
                  <span className="knowledge-library-eyebrow">
                    知识点复习卡 · {dateLabel(selected.created_at)}
                  </span>
                  <h2>{selected.card.title}</h2>
                  <div className="knowledge-library-source">
                    <p>来自：{selected.conversation_title}</p>
                    <Button
                      tone="subtle"
                      onClick={() =>
                        onOpenConversation(selected.conversation_id)
                      }
                    >
                      <ArrowUpRight size={16} />
                      返回原对话
                    </Button>
                  </div>
                </header>
                {selected.goal && (
                  <details className="knowledge-library-goal">
                    <summary>查看原题 / 学习目标</summary>
                    <Markup>{selected.goal}</Markup>
                  </details>
                )}
                {onBuildBank && (
                  <div className="knowledge-library-reader-actions">
                    <Button
                      disabled={
                        !checked.includes(selected.id) &&
                        checked.length >= CARD_BANK_LIMIT
                      }
                      onClick={() => toggleChecked(selected.id)}
                    >
                      <Layers size={16} />
                      {checked.includes(selected.id)
                        ? "从组库选择中移除"
                        : "加入组库选择"}
                    </Button>
                    <span>可继续勾选其他卡片，再一起生成一个题库。</span>
                  </div>
                )}
                <KnowledgeCardDetails
                  card={selected.card}
                  goal={selected.goal}
                />
              </article>
            ) : (
              <div className="card knowledge-library-reader">
                <Empty
                  icon={Layers}
                  title="从左侧选择一张卡片"
                  text="完整讲解、教材来源与导出入口会显示在这里。"
                />
              </div>
            )}
          </div>
        )
      )}
      {data && entries.length > 0 && (
        <div className="knowledge-library-notes">
          <KnowledgeCardTemplate />
          <p className="fineprint">
            卡片随来源对话保存；删除对话时，其卡片也会从这里移除。想长期保留，请先导出。导出不包含整本教材，也不会改变学习进度。
          </p>
        </div>
      )}
    </div>
  );
}

export function KnowledgeCards() {
  const { go } = useApp();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  async function refresh() {
    const ticket = ++request.current;
    setLoading(true);
    setError("");
    try {
      const result = await api("/knowledge-cards");
      if (ticket === request.current) setData(result);
    } catch (e) {
      if (ticket === request.current) setError(e.message);
    } finally {
      if (ticket === request.current) setLoading(false);
    }
  }
  useEffect(() => {
    refresh();
    const onFocus = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener(KNOWLEDGE_CARDS_CHANGED, refresh);
    window.addEventListener("focus", onFocus);
    return () => {
      request.current++;
      window.removeEventListener(KNOWLEDGE_CARDS_CHANGED, refresh);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return (
    <KnowledgeCardLibraryView
      data={data}
      loading={loading}
      error={error}
      onRefresh={refresh}
      onBuildBank={(ids) => go(cardBankHref(ids))}
      onOpenConversation={(id) =>
        go(id ? knowledgeCardConversationHref(id) : "/ai")
      }
    />
  );
}
