import { useApp } from "../state/AppContext.jsx";
import { ScreenshotQuestion } from "./screenshot-question.jsx";
import { transferFiles } from "./chat-attachment-utils.js";
import { useEffect, useRef, useState } from "react";
import { BookOpen, Lightbulb, Send } from "lucide-react";
import { api } from "../api.js";
import { Button, Markup } from "./ui.jsx";
import { TeachingExplanation } from "./teaching-explanation.jsx";
import { citationHref, citationPage } from "./document-links.js";
import { fitComposerInput, isComposerSendKey } from "./composer-input.js";

export const tutorAssessmentLabel = (assessment) =>
  ({
    not_evaluated: "尚未评价作答",
    correct: "本步作答正确",
    partial: "部分正确 · 继续这一步",
    incorrect: "需要修正 · 继续这一步",
    uncertain: "需要补充思路 · 继续这一步",
  })[assessment] || "待核对";

export const tutorTurnLabel = (state) => {
  if (state?.event === "knowledge_card") return "知识卡片 · 未评价作答";
  const labels = { start: "一起开始", follow_up: "交流答疑 · 进度保留", clarification: "确认你的意思 · 进度保留", acknowledgement: "继续交流 · 进度保留", hint: "一点提示 · 进度保留" };
  return labels[state?.interaction] || "AI 反馈：" + tutorAssessmentLabel(state?.assessment);
};

export function LegacyDialogueNotice({ visible, busy, onStart }) {
  if (!visible) return null;
  return <section className="reader-note" aria-label="旧对话提示">
    <strong>这段历史对话仍沿用旧版直接回答</strong>
    <p>新题目已改为一步一问。开启新的分步对话后，AI 会等你回答再继续；旧记录不会被改写。</p>
    <Button type="button" disabled={busy} onClick={onStart}>新建分步对话</Button>
  </section>;
}

export function TutorProgress({ state, sources = [] }) {
  const app = useApp();
  if (!state) return null;
  return (
    <section className="tutor-progress" aria-label="分步学习进度">
      <div className="section-head">
        <strong>
          <BookOpen size={17} /> {state.document_title}
        </strong>
        <span role="status">
          {state.status === "completed" ? "本轮练习完成" : "每次只做一步"} ·{" "}
          {state.completed_steps}/{state.total_steps} 步
        </span>
      </div>
      <p className="tutor-goal">学习目标：{state.goal}</p>
      {state.learning?.gaps?.length > 0 && (
        <p className="reader-note">
          证据待补充：{state.learning.gaps.join("；")}
        </p>
      )}
      {state.solution_seen && (
        <p className="reader-note">
          已看过解答，本轮为理解练习，不记为独立解题。
        </p>
      )}
      {app && <Button type="button" onClick={() => { app.setDiagnosticSeed({question: state.goal + (state.current_question ? "\n当前步骤：" + state.current_question : ""), work: "", document_id: state.document_id || ""}); app.go("/diagnostics"); }}>诊断我在这一步的解题过程</Button>}
      <ol>
        {state.points.map((point, index) => (
          <li
            key={point.id}
            data-status={point.status}
            aria-current={point.status === "current" ? "step" : undefined}
          >
            <span className="tutor-step-number">
              {point.status === "completed" ? "✓" : index + 1}
            </span>
            <div>
              <strong>{point.title}</strong>
              <span className="tutor-point-state">
                {point.status === "completed"
                  ? "本步已答对"
                  : point.status === "current"
                    ? "当前步骤"
                    : "待学习"}
              </span>
              {point.purpose && (
                <p className="tutor-point-purpose">本题用途：{point.purpose}</p>
              )}
              {point.status === "current" && state.current_lesson && (
                <details className="tutor-current-lesson">
                  <summary>回看本步讲解：概念、规律与本题用法</summary>
                  <TeachingExplanation teaching={state.current_lesson} />
                </details>
              )}
              {point.prerequisite_ids?.length > 0 && (
                <p className="fineprint">
                  前置知识：
                  {point.prerequisite_ids
                    .map((id) => state.points.find((p) => p.id === id)?.title)
                    .filter(Boolean)
                    .join("、")}
                </p>
              )}
              <span className="tutor-evidence-links">
                {point.evidence_ids.length ? "教材依据 " : "模型引导 · 尚无教材依据，求助时检索知识库"}
                {point.evidence_ids.map((id) => {
                  const source = sources.find((s) => s.evidence_id === id);
                  const href = source && citationHref(source);
                  return href ? (
                    <a
                      key={id}
                      href={href}
                      title={
                        source.title +
                        (citationPage(source) > 0
                          ? " · 第 " + citationPage(source) + " 页"
                          : " · 查看原文")
                      }
                    >
                      [{source.index}]
                    </a>
                  ) : null;
                })}
              </span>
            </div>
          </li>
        ))}
      </ol>
      <p className="fineprint">
        进度按本轮 AI
        作答反馈记录，不等于长期掌握；{state.flow === "guided-learning-v3"
          ? "遇到不懂会按当前知识点检索原文、整理卡片，不推进步骤；说懂了也不等于答对。"
          : "依据与首轮相同，短作答不会触发跨书检索。"}
      </p>
    </section>
  );
}

export function TutorComposer({
  state,
  question,
  setQuestion,
  busy,
  busyLabel,
  onSend,
  onRunTool,
  compact = false,
}) {
  const [books, setBooks] = useState([]);
  const [documentId, setDocumentId] = useState("");
  const [keywords, setKeywords] = useState("");
  const [confusion, setConfusion] = useState("");
  const [loading, setLoading] = useState(!state);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const formLock = useRef(false);
  const screenshotRef = useRef(null);
  const inputRef = useRef(null);
  const compactDialogue = compact && !!state;
  useEffect(() => {
    if (compactDialogue) fitComposerInput(inputRef.current);
  }, [compactDialogue, question, busy]);
  useEffect(() => {
    const input = inputRef.current;
    if (!compactDialogue || !input) return;
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      if (next > 0 && next !== width) {
        width = next;
        fitComposerInput(input);
      }
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [compactDialogue]);
  useEffect(() => {
    if (state) return;
    let current = true;
    setLoading(true);
    setError("");
    api("/knowledge")
      .then((rows) => {
        if (!current) return;
        const available = rows.filter((book) => book.chunks > 0);
        setBooks(available);
        setDocumentId((selected) =>
          available.some((book) => book.id === selected)
            ? selected
            : available.length === 1
              ? available[0].id
              : "",
        );
      })
      .catch((e) => {
        if (current) setError(e.message);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [!!state, refresh]);
  const submit = async (action) => {
    if (busy || formLock.current) return;
    formLock.current = true;
    try {
      const sent = await onSend(
        state
          ? { action, revision: state.revision, ...(action === "clarify" ? { question: confusion.trim() || "这一步我不懂" } : {}) }
          : {
              action: "start",
              document_id: documentId,
              ...(keywords.trim() ? { retrieval_query: keywords.trim() } : {}),
            },
      );
      if (sent && action === "clarify") setConfusion("");
    } finally {
      formLock.current = false;
    }
  };
  const sendButton = (
    <Button
      tone="dark"
      type="submit"
      disabled={busy || !question.trim() || (!state && (loading || !documentId))}
    >
      <Send size={16} aria-hidden="true" />
      {busy ? busyLabel || "辅导中…" : state
        ? state.flow === "guided-learning-v3" ? "发送" : "提交本步作答"
        : "开始分步辅导"}
    </Button>
  );
  const confusionDetails = state && (
    <details className="tutor-confusion-details" open={!compact}>
      <summary>{compactDialogue ? "补充困惑" : "补充哪里不懂（选填）"}</summary>
      <label className="tutor-confusion">
        这一步哪里不懂（可选，和作答草稿分开）
        <input type="text" value={confusion} maxLength={300} disabled={busy}
          onChange={(e) => setConfusion(e.target.value)}
          placeholder="例如：为什么这里要先统一单位？" />
      </label>
    </details>
  );
  if (state?.status === "completed")
    return (
      <div className="tutor-completed" role="status">
        本轮练习已保存。可以回看教材与作答；点击左侧“开始新对话”学习下一个目标。
      </div>
    );
  return (
    <form
      className={`tutor-composer${compactDialogue ? " tutor-composer-compact" : ""}`}
      onPaste={(e) => {
        if (!state) {
          const files = transferFiles(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            screenshotRef.current?.add(files);
          }
        }
      }}
      onDragOver={(e) => {
        if (!state && Array.from(e.dataTransfer.types || []).includes("Files"))
          e.preventDefault();
      }}
      onDrop={(e) => {
        if (!state) {
          const files = transferFiles(e.dataTransfer);
          if (files.length) {
            e.preventDefault();
            screenshotRef.current?.add(files);
          }
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (question.trim() && (state || documentId))
          submit(state ? "answer" : "start");
      }}
    >
      {!state && (
        <>
          <div className="tutor-fields">
            <label>
              本轮教材
              <select
                aria-label="本轮教材"
                required
                value={documentId}
                disabled={busy || loading}
                onChange={(e) => setDocumentId(e.target.value)}
              >
                <option value="">
                  {loading ? "正在读取教材…" : "选择一本已入库教材"}
                </option>
                {books.map((book) => (
                  <option key={book.id} value={book.id}>
                    {book.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              教材关键词（可选）
              <input
                aria-label="教材关键词（可选）"
                value={keywords}
                maxLength={300}
                disabled={busy}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="例如：欧姆定律；长题干可补充书中术语"
              />
            </label>
          </div>
          <ScreenshotQuestion
            ref={screenshotRef}
            busy={busy}
            documentId={documentId}
            question={question}
            keywords={keywords}
            onRunTool={onRunTool}
            onAdopt={(q, k) => {
              setQuestion(q);
              setKeywords(k);
            }}
          />
          {error && <p role="alert">{error}</p>}
          {!loading && !books.length && !error && (
            <p className="muted">
              还没有可检索教材。请先到<a href="/knowledge">知识库</a>
              上传资料，待解析完成后再开始。
            </p>
          )}
          <button
            className="text-button"
            type="button"
            disabled={busy || loading}
            onClick={() => setRefresh((x) => x + 1)}
          >
            刷新教材列表
          </button>
        </>
      )}
      <div className={compactDialogue ? "tutor-composer-context" : undefined}>
        {state?.current_question && (compactDialogue || (state.interaction && state.interaction !== "start" && state.interaction !== "answer") ? (
          <details className="reader-note" aria-label="当前待答问题">
            <summary>{compactDialogue ? "查看本步练习" : "本步练习已保留 · 想尝试时展开"}</summary>
            <Markup>{state.current_question}</Markup>
          </details>
        ) : (
          <section className="reader-note" aria-label="当前待答问题">
            <strong>回到本题 · 当前待答问题</strong>
            <Markup>{state.current_question}</Markup>
          </section>
        ))}
        {compactDialogue && confusionDetails}
      </div>
      <label className={compactDialogue ? "tutor-answer-label sr-only" : "tutor-answer-label"} htmlFor="tutor-answer">
        {state ? state.flow === "guided-learning-v3" ? "你的回答或想问的地方" : "你的作答或思路" : "学习目标或文字题干"}
      </label>
      <div className={compactDialogue ? "tutor-input-row" : undefined}>
        <textarea
          ref={inputRef}
          id="tutor-answer"
          value={question}
          maxLength={6000}
          disabled={busy}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (compactDialogue && isComposerSendKey(e)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder={state
            ? state.flow === "guided-learning-v3" ? "可以直接追问、贴代码一起看，或写下你的思路。" : "写下你的想法，也可以继续问我…"
            : "描述你想理解的知识点，或贴入题目文字。"}
          rows={compactDialogue ? 1 : 3}
        />
        {compactDialogue && sendButton}
      </div>
      {!compactDialogue && confusionDetails}
      <div className="tutor-actions">
        {!compactDialogue && <p className="fineprint">
          {state
            ? "可以要提示，或检索当前知识点做一张卡片；两者都不会推进步骤。"
            : "确认的题干和命中的教材片段将发给你配置的 AI 接口；截图识题需单独同意并校对，不会自动开始辅导。"}
        </p>}
        {state && <Button type="button" disabled={busy} onClick={() => submit("hint")}
          title="给一点提示，不推进步骤">
          <Lightbulb size={14} aria-hidden="true" /> 给一点提示
        </Button>}
        {state && <Button type="button" disabled={busy} onClick={() => submit("clarify")}
          title="检索当前知识点并整理到右侧卡片，不推进步骤">
          <BookOpen size={14} aria-hidden="true" /> 这个知识点我不懂
        </Button>}
        {compactDialogue ? <span className="tutor-input-shortcut">Ctrl / ⌘ + Enter 发送</span> : sendButton}
      </div>
    </form>
  );
}
