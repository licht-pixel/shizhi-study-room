import { useEffect, useState } from "react";
import { Markup, Button } from "./ui.jsx";
import { isDocumentAssetUrl } from "./document-links.js";
export function DocumentFigure({ block, onQuestion }) {
  const [expanded, setExpanded] = useState(false),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const escape = (e) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [expanded]);
  if (!isDocumentAssetUrl(block.asset_url))
    return <p role="alert">该图片尚无完整资产，请使用原文查看。</p>;
  return (
    <figure className="document-figure">
      {failed ? (
        <p role="alert">图片读取失败，请重新打开文档或查看原 PDF。</p>
      ) : (
        <button
          type="button"
          className="figure-open"
          onClick={() => setExpanded(true)}
          aria-label="放大原文图片"
        >
          <img
            src={block.asset_url}
            alt={block.text?.slice(0, 180) || "原文插图（无图注）"}
            loading="lazy"
            onError={() => setFailed(true)}
          />
        </button>
      )}
      {block.text && (
        <figcaption>
          <Markup>{block.text}</Markup>
        </figcaption>
      )}
      <div className="row">
        <Button onClick={() => setExpanded(true)}>放大图片</Button>
        {onQuestion && (
          <Button onClick={() => onQuestion(block)}>就这张图提问</Button>
        )}
      </div>
      {expanded && (
        <div
          className="figure-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="原文图片放大查看"
        >
          <Button autoFocus onClick={() => setExpanded(false)}>
            关闭图片
          </Button>
          <div>
            <img src={block.asset_url} alt={block.text || "原文插图"} />
          </div>
        </div>
      )}
    </figure>
  );
}
function displayEquation(value) {
  let text = value.trim();
  if (
    (text.startsWith("$$") && text.endsWith("$$")) ||
    (text.startsWith("\\[") && text.endsWith("\\]"))
  )
    text = text.slice(2, -2).trim();
  return "$$\n" + text + "\n$$";
}
export function StructuredPage({ page, onFigure }) {
  if (page?.schema_version !== 2)
    return <Markup>{page?.body || "（此页未识别到文字）"}</Markup>;
  return (
    <div className="structured-page">
      {page.blocks?.length ? (
        page.blocks.map((block) => (
          <section
            className={`document-block block-${block.type}`}
            key={block.id}
            data-block-id={block.id}
          >
            {block.asset_id ? (
              <DocumentFigure block={block} onQuestion={onFigure} />
            ) : block.type === "equation" ? (
              <Markup>{displayEquation(block.text)}</Markup>
            ) : (
              <Markup>{block.text}</Markup>
            )}
          </section>
        ))
      ) : (
        <p className="muted">此页没有识别到正文或插图。可切换原 PDF 核对。</p>
      )}
    </div>
  );
}
