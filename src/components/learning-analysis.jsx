import { Button, Markup } from "./ui.jsx";
import { TeachingExplanation } from "./teaching-explanation.jsx";
import { citationHref, citationPage } from "./document-links.js";

function materialLabel(source) {
  const page = citationPage(source);
  return (
    "[" +
    source.index +
    "] 《" +
    source.title +
    "》 · " +
    (page === 0
      ? "未分页文档"
      : page !== undefined
        ? "第 " + page + " 页"
        : "原文片段") +
    (source.edition_id ? " · 版本 " + source.edition_id.slice(0, 8) : "")
  );
}

export function MaterialSources({ analysis }) {
  if (!analysis?.source_trace) return null;
  const materials = analysis.material_sources || [];
  const trace = analysis.source_trace;
  return (
    <details
      className="learning-analysis learning-materials"
      aria-label="回答的材料来源"
    >
      <summary>具体材料出处 · {materials.length} 条教材依据</summary>
      {materials.length ? (
        <ul>
          {materials.map((source) => {
            const href = citationHref(source);
            return (
              <li key={source.id}>
                {href ? (
                  <a href={href}>{materialLabel(source)}</a>
                ) : (
                  materialLabel(source)
                )}
                {source.relevance && (
                  <p className="fineprint">与本题的关系：{source.relevance}</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="reader-note">本轮没有可引用的教材材料。</p>
      )}
      {trace.has_model_supplement && (
        <p className="reader-note">
          模型补充来自
          {trace.model_name ? "「" + trace.model_name + "」" : "当前模型"}
          的已有知识；
          本项目未检索外部材料，具体书籍、论文或网页出处未核验，不作为教材知识点或卡片依据。
        </p>
      )}
      <p className="fineprint">
        教材段落中的编号对应以上材料，可点开原文核对；具体连续摘录见“检索依据”。
      </p>
    </details>
  );
}

export function LearningAnalysis({
  analysis,
  sources = [],
  busy = false,
  onLearn,
}) {
  if (!analysis) return null;
  const concepts = analysis.concepts || [];
  if (!concepts.length)
    return (
      <>
        <MaterialSources analysis={analysis} />
        {analysis.answer_mode === "mixed" ? (
          <p className="reader-note">
            本次没有可关联的教材知识点；大模型补充不算教材依据。
          </p>
        ) : null}
      </>
    );
  return (
    <>
      <section className="learning-analysis" aria-label="本题知识地图">
        <h4>本题知识点：讲清内容，再看怎样用</h4>
        <Markup links={false}>{analysis.question_summary}</Markup>
        <p className="fineprint">
          这是本题需要的知识，不表示你尚未掌握；可以对照教材确认。
        </p>
        {analysis.conditions?.length > 0 && (
          <p className="fineprint">
            题目条件：{analysis.conditions.join("；")}
          </p>
        )}
        <ol className="learning-concepts">
          {concepts.map((point) => (
            <li key={point.id}>
              <strong>{point.title}</strong>
              <small>
                {
                  {
                    core: "核心知识",
                    prerequisite: "前置知识",
                    extension: "补充理解（非必学）",
                  }[point.kind]
                }
              </small>
              <p>本题用途：{point.purpose}</p>
              {point.teaching ? (
                <TeachingExplanation teaching={point.teaching} />
              ) : (
                <details className="learning-legacy-content">
                  <summary>查看已保存的教材原文</summary>
                  <p className="fineprint">
                    这条历史记录只保存了知识点提纲，未保存分项讲解；以下是当时的原文依据，不是新生成的解答。
                  </p>
                  {sources
                    .filter((s) => point.evidence_ids?.includes(s.evidence_id))
                    .map((s) => (
                      <blockquote key={s.evidence_id}>
                        <Markup links={false}>{s.content}</Markup>
                      </blockquote>
                    ))}
                </details>
              )}
              {point.prerequisite_ids?.length > 0 && (
                <p className="fineprint">
                  先了解：
                  {point.prerequisite_ids
                    .map((id) => concepts.find((p) => p.id === id)?.title)
                    .filter(Boolean)
                    .join("、")}
                </p>
              )}
              <span className="tutor-evidence-links">
                教材依据{" "}
                {point.evidence_ids.map((id) => {
                  const source = sources.find((s) => s.evidence_id === id);
                  const href = source && citationHref(source);
                  return href ? (
                    <a
                      key={id}
                      href={href}
                      title={materialLabel(source)}
                      aria-label={materialLabel(source)}
                    >
                      [{source.index}]{" "}
                      {citationPage(source) > 0
                        ? `第 ${citationPage(source)} 页`
                        : "原文"}
                    </a>
                  ) : null;
                })}
              </span>
            </li>
          ))}
        </ol>
        {analysis.card_seeds?.length > 0 && (
          <p className="fineprint">
            已保留 {analysis.card_seeds.length}{" "}
            个教材知识点与原文依据，供后续知识卡片复用；当前尚未生成卡片，也不表示已经掌握。
          </p>
        )}
        {analysis.gaps?.length > 0 && (
          <p className="reader-note">
            教材证据尚不完整：{analysis.gaps.join("；")}
          </p>
        )}
        {analysis.can_tutor && onLearn ? (
          <>
            <Button type="button" disabled={busy} onClick={onLearn}>
              基于这些依据，带我学会
            </Button>
            <p className="fineprint">
              另开一段辅导，保留当前回答；沿用这份教材证据和知识点，每次只做一步。
            </p>
          </>
        ) : !analysis.can_tutor ? (
          <p className="fineprint">
            {(analysis.answer_mode === "mixed" || analysis.flow === "model-led-v2") &&
            analysis.coverage !== "sufficient"
              ? analysis.answer_mode === "mixed"
                ? "本题教材依据尚不充分；大模型补充不自动纳入教材辅导，请补充相关教材后开始。"
                : "本题教材依据尚不充分；请补充条件或相关教材，完成解题复核后再开始分步辅导。"
              : "本次分析涉及多本教材；分步辅导目前以一本教材为一轮，请选择教材后开始。"}
          </p>
        ) : null}
      </section>
      <MaterialSources analysis={analysis} />
    </>
  );
}
