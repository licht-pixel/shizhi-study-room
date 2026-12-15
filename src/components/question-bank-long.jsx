import { useState } from "react";
import { Button } from "./ui.jsx";
import { isLongRunFinished } from "./question-bank-long.js";

export function LongQuestionBankRuns({
  runs,
  banks,
  busy,
  activeRunId,
  onContinue,
  onRemove,
  onOpen,
  onRefresh,
}) {
  const [consents, setConsents] = useState({}),
    [showAll, setShowAll] = useState(false);
  if (!runs.length) return null;
  const shown = showAll ? runs : runs.slice(0, 6);
  return (
    <section className="card qb-long-runs" aria-label="文件分段提取任务">
      <header>
        <div>
          <span className="qb-eyebrow">长文件 · 分段保存</span>
          <h2>文件提取进度</h2>
        </div>
        <Button disabled={busy} onClick={onRefresh}>
          刷新任务进度
        </Button>
      </header>
      <p className="fineprint">
        一页不必全是题：说明、正文和未识别到的题目直接跳过；超时或返回异常会暂停，不会冒充“无题”。刷新后只恢复记录，不自动调用
        AI。
      </p>
      <div className="qb-long-list">
        {shown.map((run) => {
          const finished = isLongRunFinished(run),
            remaining = Math.max(0, run.total_parts - run.completed_parts);
          const running = run.status === "running" || activeRunId === run.id;
          const results = run.bank_ids.filter((id) =>
            banks.some((bank) => bank.id === id),
          );
          return (
            <article
              className="qb-long-item"
              key={run.id}
              aria-label={run.name}
            >
              <div className="qb-long-heading">
                <h3>{run.name}</h3>
                <span className={`qb-long-state ${run.status}`}>
                  {
                    {
                      ready: "待确认",
                      running: "处理中",
                      paused: "已暂停",
                      completed: "已建库",
                      empty: "未识别到题目",
                    }[run.status]
                  }
                </span>
              </div>
              <p className="qb-long-stats">
                第 {run.page_from}–{run.page_to} 页 · 已保存{" "}
                {run.completed_parts}/{run.total_parts} 段 · 初步识别{" "}
                {run.found_questions} 道（去重前） · 已跳过 {run.skipped_parts}{" "}
                个无题段
              </p>
              <progress
                aria-label={`${run.name}提取进度`}
                max={run.total_parts || 1}
                value={finished ? run.total_parts || 1 : run.completed_parts}
              />
              <p>{run.progress}</p>
              {run.error && <p className="qb-long-error">{run.error}</p>}
              {!finished && !running && (
                <>
                  <p className="fineprint">
                    {remaining
                      ? `剩余 ${remaining} 段，正常需 ${remaining} 次 AI 请求；失败重试另计。逐段自动继续，遇异常即暂停；可随时停止当前任务。`
                      : "所有段已保存，仅重新去重并合并题库，不再调用 AI。"}
                  </p>
                  {remaining > 0 && (
                    <label className="qb-checkbox qb-long-consent">
                      <input
                        type="checkbox"
                        checked={!!consents[run.id]}
                        disabled={busy}
                        onChange={(e) =>
                          setConsents((current) => ({
                            ...current,
                            [run.id]: e.target.checked,
                          }))
                        }
                      />
                      确认将剩余内容发给个人 AI
                      服务并计入额度；重试失败段可能再次计费。
                    </label>
                  )}
                </>
              )}
              <div className="qb-long-actions">
                {!finished && (
                  <Button
                    tone="primary"
                    disabled={
                      busy || running || (remaining > 0 && !consents[run.id])
                    }
                    onClick={() => {
                      setConsents((current) => ({
                        ...current,
                        [run.id]: false,
                      }));
                      onContinue(run);
                    }}
                  >
                    {running
                      ? "当前段处理中…"
                      : !remaining
                        ? "重试合并（不调用AI）"
                        : run.completed_parts
                          ? "确认并继续提取"
                          : "确认并开始提取"}
                  </Button>
                )}
                {results.map((id) => (
                  <Button key={id} disabled={busy} onClick={() => onOpen(id)}>
                    {run.bank_ids.length > 1
                      ? `打开第 ${run.bank_ids.indexOf(id) + 1} 卷`
                      : "打开待审核题库"}
                  </Button>
                ))}
                {finished && run.bank_ids.length > results.length && (
                  <small>部分结果题库已删除，提取记录仍保留。</small>
                )}
                <Button
                  tone="subtle"
                  disabled={busy || running}
                  onClick={() => onRemove(run)}
                >
                  移除任务记录
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      {runs.length > 6 && (
        <Button onClick={() => setShowAll(!showAll)}>
          {showAll ? "收起较早任务" : `查看全部 ${runs.length} 个任务`}
        </Button>
      )}
    </section>
  );
}
