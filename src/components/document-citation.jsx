import { Markup } from "./ui.jsx";
import {
  citationHref,
  citationPage,
  isDocumentAssetUrl,
} from "./document-links.js";

export function DocumentCitation({ source, onOpen }) {
  const page = citationPage(source);
  const href = citationHref(source);
  const singleFigure = isDocumentAssetUrl(source.asset_url);
  const candidates = singleFigure
    ? [{ ...source, caption: "本次提问图片" }]
    : Array.isArray(source.figures)
      ? source.figures
      : [];
  const figures = candidates
    .filter(
      (figure) =>
        figure &&
        isDocumentAssetUrl(figure.asset_url) &&
        (!source.edition_id ||
          figure.asset_url.startsWith(
            `/api/document-editions/${source.edition_id}/`,
          )),
    )
    .slice(0, 6);
  const open = (event, target) => {
    if (
      onOpen &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      onOpen(target.doc_id, citationPage(target) ?? 1, target.edition_id);
    }
  };
  return (
    <div className="document-citation">
      <b>
        {source.index != null && `[${source.index}] `}
        {source.title} ·{" "}
        {page === 0
          ? "未分页文档"
          : page !== undefined
            ? `第 ${page} 页`
            : source.chunk != null
              ? `片段 ${source.chunk}`
              : "原文"}
        {source.edition_id && ` · 版本 ${source.edition_id.slice(0, 8)}`}
      </b>
      {source.selection_reason && (
        <p className="citation-selection">
          {{
            direct: "直接依据",
            prerequisite: "前置知识",
            extension: "补充理解",
          }[source.evidence_role] || "相关依据"}
          ：{source.selection_reason}
        </p>
      )}
      <Markup>{source.content || ""}</Markup>
      {href && figures.length > 0 && (
        <div
          className="source-figures"
          aria-label={singleFigure ? "本次提问图片" : "该页关联插图"}
        >
          {figures.map((figure, index) => {
            const target = {
              doc_id: source.doc_id,
              edition_id: figure.edition_id || source.edition_id,
              page_number: citationPage(figure) ?? page,
            };
            return (
              <a
                className="source-figure"
                key={`${figure.asset_url}:${index}`}
                href={citationHref(target)}
                onClick={(event) => open(event, target)}
              >
                <img
                  src={figure.asset_url}
                  alt={figure.caption || "同页关联插图（无图注）"}
                  loading="lazy"
                />
                <span>
                  {singleFigure
                    ? "本次提问图片 · 查看原文"
                    : "同页插图 · 打开查看 / 提问"}
                </span>
              </a>
            );
          })}
        </div>
      )}
      {href && !source.edition_id && (
        <p className="reader-note">
          此引用未记录文档版本；链接将打开当前文档，内容可能已更新。
        </p>
      )}
      {href && (
        <a
          className="text-button"
          href={href}
          onClick={(event) => open(event, source)}
        >
          查看引用原文 →
        </a>
      )}
    </div>
  );
}
