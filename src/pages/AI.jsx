import {
  TutorProgress,
  TutorComposer,
  LegacyDialogueNotice,
  tutorTurnLabel,
} from "../components/tutor-guidance.jsx";
import { useState, useEffect, useRef } from "react";
import { createChatRequestGate } from "../components/chat-request-gate.js";
import { learningTaskSnapshot, emptyWorkspaceEntryMode } from "../components/ai-background.js";
import {
  Target,
  Sparkles,
  Plus,
  Trash2,
  Check,
  LoaderCircle,
  History,
  BookOpen,
  ArrowLeft,
} from "lucide-react";
import { api, apiStream } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import {
  Empty,
  Markup,
  Button,
  ActionForm,
  Modal,
  PageTitle,
} from "../components/ui.jsx";

import {
  ChatComposer,
  MessageAttachments,
} from "../components/ChatComposer.jsx";
import { LearningAnalysis } from "../components/learning-analysis.jsx";
import { GUIDED_FLOW, learningRequest, tutorSources } from "../components/guided-flow.js";
import { KNOWLEDGE_CARDS_CHANGED, pendingCardConversation } from "../components/knowledge-card-library.js";
import { groupRecentUsage } from "../components/ai-usage.js";
import { DocumentCitation } from "../components/document-citation.jsx";
import { KnowledgeCardsPanel, KnowledgeSourcesPanel, LearningMessageContent } from "../components/learning-panels.jsx";

function planFrom(text) {
  try {
    const value = JSON.parse(
      text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""),
    );
    if (
      typeof value.title === "string" &&
      Array.isArray(value.tasks) &&
      value.tasks.length &&
      value.tasks.every((t) => typeof t === "string")
    )
      return value;
  } catch {
    /* Display ordinary answer when it is not a structured plan. */
  }
  return null;
}

export function AI({ active = true, onTaskChange, entrySearch = "" }) {
  const { notify, mutate } = useApp();
  const [conversations, setConversations] = useState([]);
  const [id, setId] = useState("");
  const [messages, setMessages] = useState([]);
  const [pendingSource, setPendingSource] = useState("");
  const [sourceError, setSourceError] = useState("");
  const sourceEntryRef = useRef(null);
  useEffect(() => {
    if (!active) { sourceEntryRef.current = null; return; }
    if (sourceEntryRef.current === entrySearch) return;
    sourceEntryRef.current = entrySearch;
    setPendingSource(pendingCardConversation(entrySearch, id));
    setSourceError("");
  }, [active, entrySearch, id]);
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState(
    new URLSearchParams(location.search).get("mode") || "chat",
  );
  const gateRef = useRef(null);
  if (!gateRef.current) gateRef.current = createChatRequestGate();
  const gate = gateRef.current;
  const [activity, setActivity] = useState("");
  const busy = activity === "send" || activity === "recognize";
  const processing = !!activity && !["load", "delete"].includes(activity);
  const controllerRef = useRef(null);
  const [progress, setProgress] = useState("");
  const [partial, setPartial] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [taskOutcome, setTaskOutcome] = useState(null);
  // AIWorkspace retains this component across module navigation. Only explicit
  // stop, logout/session expiry, or closing the application disposes the request.
  useEffect(() => () => controllerRef.current?.abort(), []);
  useEffect(() => {
    if (!processing) return;
    const start = Date.now();
    setElapsed(0);
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer);
  }, [processing]);
  const locked = activity !== "" && activity !== "load";
  const composerBusy = activity !== "";
  useEffect(() => () => gate.dispose(), [gate]);
  const wasActive = useRef(false);
  useEffect(() => {
    const entering = active && !wasActive.current;
    wasActive.current = active;
    if (!entering) return;
    const entryMode = emptyWorkspaceEntryMode({
      search: location.search, conversationId: id, messageCount: messages.length, activity,
    });
    if (entryMode) setMode(entryMode);
  }, [active, id, messages.length, activity]);
  const [draft, setDraft] = useState(null);
  const [lastQuestion, setLastQuestion] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    onTaskChange?.(learningTaskSnapshot({
      activity, progress, elapsed, question: lastQuestion, outcome: taskOutcome,
    }));
  }, [activity, progress, elapsed, lastQuestion, taskOutcome, onTaskChange]);
  const [budget, setBudget] = useState(null);
  const [recentUsage, setRecentUsage] = useState([]);
  const usageBatches = groupRecentUsage(recentUsage);
  const refreshUsage = () => {
    api("/ai/budget").then(setBudget).catch(() => {});
    api("/ai/usage/recent").then(setRecentUsage).catch(() => {});
  };
  const [retrieval, setRetrieval] = useState(null);
  const [tutor, setTutor] = useState(null);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const referenceRef = useRef(null);
  useEffect(() => {
    if (!active || !referenceOpen) return;
    const frame = requestAnimationFrame(() => referenceRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [active, referenceOpen]);
  const messagesRef = useRef(null);
  const historyRef = useRef(null);
  useEffect(() => {
    // Wait until the history dropdown and loading state have finished relayout.
    if (!active || !tutor || activity === "load") return;
    const frame = requestAnimationFrame(() => {
      const pane = messagesRef.current;
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    return () => cancelAnimationFrame(frame);
  }, [active, id, messages, tutor, activity, referenceOpen]);
  const [composerKey, setComposerKey] = useState(0);
  const [reuse, setReuse] = useState(null);
  const resetComposer = () => {
    setReferenceOpen(false);
    setComposerKey((x) => x + 1);
    setReuse(null);
    setQuestion("");
  };
  const startNewDialogue = () => {
    if (!gate.reset()) return;
    setTaskOutcome(null);
    setPendingSource("");
    setSourceError("");
    setActivity("");
    if (historyRef.current) historyRef.current.open = false;
    resetComposer();
    setId("");
    setMessages([]);
    setRetrieval(null);
    setTutor(null);
    setError("");
    setPartial("");
    setProgress("");
  };
  useEffect(() => {
    refreshUsage();
    api("/conversations")
      .then(setConversations)
      .catch((e) => notify(e.message, true));
  }, []);
  const loadConversation = async (conversationId) => {
    const ticket = gate.begin("load");
    if (!ticket) return;
    setActivity("load");
    setSourceError("");
    try {
      const items = await api("/conversations/" + encodeURIComponent(conversationId));
      if (!gate.isCurrent(ticket)) return;
      const savedTutor = items.findLast((message) => message.tutor)?.tutor || null;
      resetComposer();
      setId(conversationId);
      setMessages(items);
      setMode(savedTutor
        ? savedTutor.flow === GUIDED_FLOW ? savedTutor.answer_mode : "tutor"
        : items.findLast((m) => m.role === "assistant")?.learning?.answer_mode ||
          (items.findLast((m) => m.role === "assistant")?.sources?.length ? "knowledge" : "chat"));
      // A card may originate in a conversation beyond the latest 100 entries.
      setConversations(rows => rows.some(row => row.id === conversationId) ? rows : [{
        id: conversationId,
        title: (savedTutor?.goal || items.find(message => message.role === "user")?.content || "来源对话").slice(0, 80),
      }, ...rows]);
      setRetrieval(null);
      setTutor(savedTutor);
      setError("");
      setPendingSource("");
      setSourceError("");
      setTaskOutcome(null);
      if (historyRef.current) historyRef.current.open = false;
    } catch (e) {
      if (gate.isCurrent(ticket)) { setSourceError(e.message); notify(e.message, true); }
    } finally {
      if (gate.finish(ticket)) setActivity("");
    }
  };
  const send = async (attachmentRequest) => {
    const ticket = gate.begin("send");
    if (!ticket) return false;
    setActivity("send");
    setTaskOutcome(null);
    setError("");
    setPartial("");
    setProgress("正在准备请求…");
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestMode = attachmentRequest?.mode || mode;
    const isTransfer =
      requestMode === "tutor" && !!attachmentRequest?.analysis_id;
    const isHint =
      (!!tutor || requestMode === "tutor") && attachmentRequest?.action === "hint";
    const isClarify =
      (!!tutor || requestMode === "tutor") && attachmentRequest?.action === "clarify";
    setLastQuestion(
      isHint
        ? "当前步骤提示"
        : attachmentRequest?.question || question || "所附图片",
    );
    try {
      const { endpoint, body } = learningRequest({
        mode, conversationId: id, tutor, question, request: attachmentRequest,
      });
      const response = await apiStream(
        endpoint,
        body,
        {
          signal: controller.signal,
          onDelta: (text) => {
            if (gate.isCurrent(ticket)) setPartial((value) => value + text);
          },
          onProgress: (text) => {
            if (gate.isCurrent(ticket)) setProgress(text);
          },
        },
      );
      if (!gate.isCurrent(ticket)) return false;
      setMode(response.answer_mode || requestMode);
      if (isTransfer) resetComposer();
      setRetrieval(response.retrieval || null);
      setTutor(response.tutor || null);
      setId(response.conversation_id);
      if (!isHint && !isClarify) setQuestion("");
      setMessages((rows) => [
        ...(isTransfer ? [] : rows),
        {
          id: crypto.randomUUID(),
          role: "user",
          content: response.question || question || "所附图片提问",
          attachments: response.attachments,
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: response.content,
          sources: response.sources,
          tutor: response.tutor,
          learning: response.learning,
        },
      ]);
      try {
        const savedMessages = await api(
          "/conversations/" + response.conversation_id,
        );
        if (!gate.isCurrent(ticket)) return false;
        setMessages(savedMessages);
        const savedConversations = await api("/conversations");
        if (!gate.isCurrent(ticket)) return false;
        setConversations(savedConversations);
      } catch {
        if (gate.isCurrent(ticket))
          notify("回答已保存；历史列表刷新失败，稍后重新打开对话即可。", true);
      }
      window.dispatchEvent(new Event(KNOWLEDGE_CARDS_CHANGED));
      setTaskOutcome("completed");
      return true;
    } catch (e) {
      if (gate.isCurrent(ticket))
        setTaskOutcome(controller.signal.aborted ? "cancelled" : "error");
      if (gate.isCurrent(ticket))
        setError(
          controller.signal.aborted
            ? "已停止本轮请求，问题和附件已保留。"
            : e.message,
        );
      return false;
    } finally {
      if (gate.finish(ticket)) {
        controllerRef.current = null;
        setPartial("");
        refreshUsage();

        setActivity("");
      }
    }
  };
  const recognizeImages = async (body) => {
    const ticket = gate.begin("send");
    if (!ticket) throw new Error("上一项操作仍在处理中，请稍后重试。");
    const controller = new AbortController();
    controllerRef.current = controller;
    setActivity("recognize");
    setTaskOutcome(null);
    setError("");
    setPartial("");
    setProgress("正在识别图片中的题干和公式…");
    setLastQuestion("截图识题");
    try {
      const data = await apiStream(
        "/ai/recognize-question",
        {
          ...body,
          conversation_id: id || undefined,
        },
        {
          signal: controller.signal,
          onProgress: (text) => {
            if (gate.isCurrent(ticket)) setProgress(text);
          },
        },
      );
      if (!gate.isCurrent(ticket)) throw new Error("识题操作已结束");
      setTaskOutcome("completed");
      return data;
    } catch (error) {
      if (gate.isCurrent(ticket))
        setTaskOutcome(controller.signal.aborted ? "cancelled" : "error");
      if (controller.signal.aborted)
        throw new Error("已停止识题，原问题和图片已保留。");
      throw error;
    } finally {
      if (gate.finish(ticket)) {
        controllerRef.current = null;
        setActivity("");
        refreshUsage();

      }
    }
  };
  const runTutorTool = async (kind, task) => {
    const ticket = gate.begin("send");
    if (!ticket) throw new Error("上一项操作仍在处理中，请稍后重试。");
    setActivity(kind);
    setTaskOutcome(null);
    setProgress(kind === "recognize" ? "正在识别截图…" : "正在定位教材内容…");
    setLastQuestion(kind === "recognize" ? "截图识题" : "教材定位");
    try {
      const result = await task(() => gate.isCurrent(ticket));
      if (gate.isCurrent(ticket)) setTaskOutcome("completed");
      return result;
    } catch (error) {
      if (gate.isCurrent(ticket)) setTaskOutcome("error");
      throw error;
    } finally {
      if (gate.finish(ticket)) {
        setActivity("");
        refreshUsage();

      }
    }
  };
  return (
    <div className="ai-page">
      <PageTitle title="AI 学伴" subtitle="带着问题出发，让理解多走一步。" />
      {budget && (
        <div className="learning-usage-overview">
          <p className="muted">
            今日 AI 请求 {budget.used} / {budget.limit} 次 · UTC 零点重置 ·
            实际费用以中转站账单为准
          </p>
          <details className="sources learning-usage">
            <summary>最近模型调用明细 · {recentUsage.length} 笔 / {usageBatches.length} 批</summary>
            <div className="learning-usage-body">
            <p className="fineprint">
              每阶段是独立模型调用，不是自动重试；识题另成一批。只展示最近 30 笔新版记录，批次可能被截断；以下仅汇总已返回的 token，不是中转站账单。
            </p>
            {usageBatches.length ? (
              <ul>
                {usageBatches.map((batch) => (
                  <li key={batch.traceId}>
                    批次 {batch.traceId.slice(0, 8)} · 本页 {batch.calls.length} 笔 ·
                    输入已知 {batch.inputKnown} token
                    {batch.inputUnknown ? `（${batch.inputUnknown} 笔未知）` : ""} ·
                    输出已知 {batch.outputKnown} token
                    {batch.outputUnknown ? `（${batch.outputUnknown} 笔未知）` : ""}
                    <ul>
                      {batch.calls.map((call, index) => (
                        <li key={`${call.stage}-${index}`}>
                          {new Date(call.created_at).toLocaleString()} · {({
                            recognition: "识题", plan: "题意规划", analysis: "教材分析",
                            "analysis-refine": "补查精筛", "solution-draft": "解题草稿",
                            "solution-review": "独立复核", answer: "正式回答",
                            tutor: "辅导", "knowledge-card": "知识卡片",
                            "connection-test": "连接测试",
                            "bank-extract": "原题提取", "bank-compose": "知识卡片组库",
                            "guided-solve": "内部解题", "guided-review": "解答复核与知识点映射",
                            "guided-evidence": "知识点原文核对",
                          })[call.stage] || call.stage} · {call.protocol === "responses" ? "Responses" : "Chat"} · {({
                            completed: "完成", incomplete: "未完成", failed: "失败",
                            started: "结果未确认",
                          })[call.outcome] || call.outcome}
                          {call.reason === "max_output_tokens" ? "（输出达到上限）" :
                            call.reason === "content_filter" ? "（内容过滤）" :
                              call.reason === "unknown" ? "（原因未知）" : ""}
                          {" · 输入 "}{call.input_tokens == null ? "上游未返回" : call.input_tokens}
                          {" token · 输出 "}{call.output_tokens == null ? "上游未返回" : call.output_tokens}{" token"}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="fineprint">暂无新版调用记录。</p>
            )}
            </div>
          </details>
        </div>
      )}
      <div className="learning-toolbar">
          <Button
            disabled={locked}
            onClick={startNewDialogue}
          >
            <Plus size={16} /> 开始新对话
          </Button>
          <details className="conversation-history" ref={historyRef}>
            <summary><History size={16} />历史对话 · {conversations.length}</summary>
            <aside className="card conversation-list" aria-label="历史对话">
              {!conversations.length && <p className="fineprint">还没有对话，从一道题开始吧。</p>}
          {conversations.map((c) => (
            <div
              className={`conversation ${id === c.id ? "selected" : ""}`}
              key={c.id}
            >
              <button
                disabled={locked}
                onClick={() => loadConversation(c.id)}
              >
                {c.title}
              </button>
              <button
                className="icon-button"
                aria-label={`删除对话${c.title}`}
                disabled={composerBusy}
                onClick={async () => {
                  if (!confirm("删除这段对话？")) return;
                  const ticket = gate.begin("delete");
                  if (!ticket) return;
                  setActivity("delete");
                  try {
                    await api("/conversations/" + c.id, "DELETE");
                    if (!gate.isCurrent(ticket)) return;
                    window.dispatchEvent(new Event(KNOWLEDGE_CARDS_CHANGED));
                    setConversations((rows) =>
                      rows.filter((row) => row.id !== c.id),
                    );
                    if (id === c.id) {
                      resetComposer();
                      setId("");
                      setMessages([]);
                      setRetrieval(null);
                      setTutor(null);
                      setError("");
                    }
                  } catch (e) {
                    if (gate.isCurrent(ticket)) notify(e.message, true);
                  } finally {
                    if (gate.finish(ticket)) setActivity("");
                  }
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
            </aside>
          </details>
          <p className="active-conversation" title={conversations.find((c) => c.id === id)?.title || "新的学习对话"}>{conversations.find((c) => c.id === id)?.title || "新的学习对话"}</p>
        <Button className="button learning-reference-toggle" aria-controls="learning-reference-column" aria-expanded={referenceOpen} onClick={() => setReferenceOpen(!referenceOpen)}>
          {referenceOpen ? <ArrowLeft size={15} /> : <BookOpen size={15} />}
          {referenceOpen ? "返回对话" : `卡片与引用${tutor?.cards?.length ? ` · ${tutor.cards.length}` : ""}`}
        </Button>
      </div>
      {pendingSource && <section className="card knowledge-source-switch" aria-label="打开卡片来源对话">
        <div><strong>已找到这张卡片的来源对话</strong><p>{composerBusy
          ? "当前操作仍在进行，完成后可手动切换；后台回答不会被打断。"
          : "打开后将切换对话，并清空当前未发送的文字和附件；需要保留时请先发送或复制。"}</p>
          {sourceError && <p role="alert">{sourceError} 当前对话保持不变，可重新打开或取消。</p>}</div>
        <Button disabled={composerBusy} onClick={() => loadConversation(pendingSource)}>打开来源对话</Button>
        <Button onClick={() => { setPendingSource(""); setSourceError(""); }}>留在当前对话</Button>
      </section>}
      <div className={`chat-layout learning-workspace${referenceOpen ? " references-open" : ""}`}>
        <section className="card chat-main" aria-label="问答">
          <div className="section-head">
            <span className="row">
              <Sparkles size={19} />
              <h2>问答</h2><span className="learning-chat-hint">可以追问，也可以试着作答</span>
            </span>
            <select
              aria-label="AI 对话模式"
              value={mode}
              onChange={(e) => {
                if (e.target.value === "tutor" && mode !== "tutor") {
                  if (!gate.reset()) return;
                  resetComposer();
                  setId("");
                  setMessages([]);
                  setRetrieval(null);
                  setTutor(null);
                  setError("");
                }
                setMode(e.target.value);
              }}
              disabled={composerBusy || !!tutor}
            >
              <option value="chat">自由发挥（同样分步引导）</option>
              <option value="knowledge">仅知识库</option>
              <option value="mixed">知识库＋大模型补充</option>
              <option value="tutor">教材分步辅导</option>
              <option value="plan">学习计划拆解</option>
            </select>
          </div>
          <div className="learning-chat-context">
          <details className="learning-mode-note">
            <summary>查看当前模式与学习流程</summary>
          <p className="fineprint" role="note">
            {mode === "chat"
              ? "自由发挥：先在后台解题、复核每步知识点，再由 teach 一步步引导；说不懂时仍会查知识库并整理知识卡片。"
              : mode === "knowledge"
                ? "仅知识库：后台解题和复核后，核对每步知识点的教材依据，再逐步引导；说不懂时检索对应原文，整理易懂的知识卡片。"
                : mode === "mixed"
                  ? "混合模式：同样先解题、复核和映射知识点，再逐步引导；教材未覆盖处标明模型补充。不懂时查库制作有来源的卡片，不把补充冒称教材。"
                  : "教材分步辅导也从后台解题和复核开始；学习计划拆解不进入解题流程。"}
          </p>
          </details>
          {activity === "load" && (
            <p className="muted" role="status">
              正在切换对话；完成前暂停输入和发送。
            </p>
          )}
          {activity === "delete" && (
            <p className="muted" role="status">
              正在删除对话…
            </p>
          )}
          {retrieval && (
            <details className="learning-mode-note">
            <summary>本次检索说明</summary>
            <p className="muted" role="status">
              本次检索：
              {["pinned-tutor-evidence", "pinned-learning-analysis"].includes(
                retrieval.engine,
              )
                ? "固定教材证据"
                : retrieval.engine === "model-planned" &&
                    !retrieval.planned_queries?.length
                  ? "本题未检索教材"
                  : retrieval.engine === "pgvector-bm25-rrf"
                    ? "向量＋关键词混合检索"
                    : "关键词检索"}
              {retrieval.refinement &&
                retrieval.refinement_performed !== false &&
                ` · 大模型精筛 ${retrieval.evidence_count} 个依据片段`}
              {retrieval.candidate_budget?.omitted_count > 0 &&
                ` · 按输入预算送审 ${retrieval.candidate_budget.submitted_count}/${retrieval.candidate_budget.retrieved_count} 个候选（其余未核对）`}
              {retrieval.reason ? " · " + retrieval.reason : ""}
            </p>
            </details>
          )}
          {tutor && (
            <details className="learning-progress-overview">
            <summary>学习路线 · {tutor.completed_steps}/{tutor.total_steps} 步<span>{tutor.status === "completed" ? "本轮练习完成" : tutor.points?.[tutor.step_index]?.title}</span></summary>
            <TutorProgress
              state={tutor}
              onRunTool={runTutorTool}
              sources={
                tutorSources(tutor, messages)
              }
            />
            </details>
          )}
          </div>
          <div className="chat-messages" aria-live="polite" tabIndex={0} aria-label="对话内容" ref={messagesRef}>
            {!messages.length && !composerBusy && (
              <Empty
                icon={Sparkles}
                title={
                  mode === "tutor"
                    ? "对着教材，一步一步学会"
                    : mode === "knowledge"
                      ? "依据你的资料，一步步学会解题"
                      : mode === "mixed"
                        ? "教材与大模型一起用，来源分清楚"
                        : mode === "plan"
                          ? "把一个目标，拆成可执行的行动"
                          : "你好，今天想一起探索什么？"
                }
                text={
                  mode === "tutor"
                    ? "先选一本教材，提交题目。后台先解完并复核，再由 teach 引导；每次只做一步，不先展示完整答案。"
                    : mode === "knowledge"
                      ? "先内部解题，再独立复核并映射知识点，核对教材后只提出当前问题。无依据不编教材；每阶段模型调用单独计请求。"
                      : mode === "mixed"
                        ? "后台先解题和复核，知识库与模型共同支持逐步引导。教材未覆盖处明确标注；说不懂时从知识库整理七栏知识卡片。"
                        : mode === "plan"
                          ? "描述你想学什么、可用时间和当前基础。生成后由你确认创建。"
                          : "把题目发过来：我先在后台解完、复核知识点，再带你一步步做。遇到不懂的知识点，会检索知识库整理成易懂的卡片。"
                }
              />
            )}
            {messages.map((m) => (
              <article className={`message ${m.role}${m.role === "assistant" && m.tutor?.event === "knowledge_card" ? " knowledge-card-event" : ""}`} key={m.id}>
                <span className={m.role === "assistant" && m.tutor?.event === "knowledge_card" ? "sr-only" : "message-label"}>
                  {m.role === "user" ? "你" : "AI 学伴"}
                </span>
                {m.tutor && m.tutor.event !== "knowledge_card" && (
                  <p className="tutor-assessment">
                    {tutorTurnLabel(m.tutor)} · 记录{" "}
                    {m.tutor.revision}
                  </p>
                )}
                <LearningMessageContent message={m} onOpenCard={() => setReferenceOpen(true)} />
                <MessageAttachments
                  items={m.attachments}
                  busy={composerBusy}
                  onReuse={(attachment) =>
                    setReuse({ attachment, nonce: crypto.randomUUID() })
                  }
                />
                {m.sources?.length > 0 && (
                  <details className="sources">
                    <summary>本条引用 · {m.sources.length} 个片段（右上方汇总）</summary>
                    {m.sources.map((s) => (
                      <DocumentCitation
                        key={`${s.doc_id}-${s.edition_id || "legacy"}-${s.chunk ?? s.asset_id}`}
                        source={s}
                      />
                    ))}
                  </details>
                )}
                {m.role === "assistant" && m.learning && (
                  <LearningAnalysis
                    analysis={m.learning}
                    sources={m.sources || []}
                    busy={composerBusy}
                    onLearn={() =>
                      send({
                        mode: "tutor",
                        action: "start",
                        analysis_id: m.learning.id,
                        question: m.learning.question,
                        conversation_id: undefined,
                      })
                    }
                  />
                )}
                {m.role === "assistant" && planFrom(m.content) && (
                  <Button onClick={() => setDraft(planFrom(m.content))}>
                    <Target size={16} /> 预览并创建计划
                  </Button>
                )}
              </article>
            ))}
            {busy && (
              <article className="message assistant">
                <span className="row">
                  <LoaderCircle className="spin" size={16} />{" "}
                  {progress || "正在思考…"} · {elapsed} 秒
                </span>
                <p className="fineprint">
                  {lastQuestion.slice(0, 50)}
                  {elapsed >= 30 &&
                    " · 图片或复核可能较慢；内部解答不会提前展示。"}
                </p>
                <p className="fineprint">可以切换到其他模块，本轮会继续处理；返回后可接着查看。请保持当前网页打开。</p>
                {partial && (
                  <>
                    <small>生成中，完成后才保存</small>
                    <Markup>{partial}</Markup>
                  </>
                )}
                <Button onClick={() => controllerRef.current?.abort()}>
                  停止等待，保留草稿
                </Button>
              </article>
            )}
            {error && (
              <div className="error-panel" role="alert">
                {error}
                <p>
                  问题和附件仍保留在输入框中。可直接重试；连接或模型配置错误时再检查设置。
                </p>
              </div>
            )}
          </div>
          <LegacyDialogueNotice
            visible={!!id && !tutor && mode !== "plan"}
            busy={composerBusy}
            onStart={startNewDialogue}
          />
          {tutor || mode === "tutor" ? (
            <TutorComposer
              compact
              key={composerKey}
              state={tutor}
              onRunTool={runTutorTool}
              question={question}
              setQuestion={setQuestion}
              busy={composerBusy}
              busyLabel={activity === "load" ? "切换中…" : "辅导中…"}
              onSend={send}
            />
          ) : (
            <ChatComposer
              key={composerKey}
              question={question}
              setQuestion={setQuestion}
              mode={mode}
              guided={!id}
              busy={composerBusy}
              busyLabel={
                activity === "load"
                  ? "切换中…"
                  : activity === "delete"
                    ? "删除中…"
                    : activity === "recognize"
                      ? "识题中…"
                      : "回答中…"
              }
              onSend={send}
              onRecognize={recognizeImages}
              reuse={reuse}
            />
          )}
          <p className="fineprint">
            AI
            可能出错，请核对重要信息。引用展示的是检索片段，不是事实真实性保证。
          </p>
        </section>
        <aside id="learning-reference-column" className="learning-reference-column" aria-label="学习资料" ref={referenceRef} tabIndex={-1}>
          <KnowledgeSourcesPanel key={`sources-${id}-${composerKey}`} state={tutor} messages={messages} loading={activity === "load"} />
          <KnowledgeCardsPanel key={`cards-${id}-${composerKey}`} state={tutor} loading={activity === "load"} active={active} />
        </aside>
      </div>
      {draft && active && (
        <Modal title="确认学习计划" close={() => setDraft(null)}>
          <h3>{draft.title}</h3>
          <p>{draft.description}</p>
          <ol>
            {draft.tasks.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ol>
          <ActionForm
            onSave={async () => {
              await mutate("/plans/import", "POST", draft, true);
              setDraft(null);
              notify("学习目标和任务已创建");
            }}
          >
            <Button tone="dark" type="submit">
              <Check size={16} /> 确认创建，不覆盖已有计划
            </Button>
          </ActionForm>
        </Modal>
      )}
    </div>
  );
}
