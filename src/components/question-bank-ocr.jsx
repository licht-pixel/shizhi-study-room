import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { api } from "../api.js";
import { Button, Markup } from "./ui.jsx";
import { StructuredPage } from "./document-blocks.jsx";
const OriginalPdf = lazy(() => import("./document-original.jsx"));
function ImagePage({ entry, index, count, onMove, onRotate, onRemove }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const next = URL.createObjectURL(entry.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [entry.file]);
  return (
    <li className="qb-image-row">
      <div className="qb-image-thumb">
        {url && (
          <img
            src={url}
            alt={`原图第${index + 1}页`}
            style={{ transform: `rotate(${entry.rotation}deg)` }}
          />
        )}
      </div>
      <div>
        <strong>
          第{index + 1}页 · {entry.file.name}
        </strong>
        <small>
          {(entry.file.size / 1024 / 1024).toFixed(2)} MiB · 旋转{" "}
          {entry.rotation}°
        </small>
        <div className="qb-image-actions">
          <Button
            type="button"
            disabled={index === 0}
            onClick={() => onMove(index, -1)}
          >
            上移
          </Button>
          <Button
            type="button"
            disabled={index === count - 1}
            onClick={() => onMove(index, 1)}
          >
            下移
          </Button>
          <Button type="button" onClick={() => onRotate(index)}>
            旋转90°
          </Button>
          <Button type="button" onClick={() => onRemove(index)}>
            移除
          </Button>
        </div>
      </div>
    </li>
  );
}
export function QuestionImageList({ entries, onChange }) {
  const move = (i, d) => {
    const next = [...entries];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <div className="qb-image-list">
      <p>
        共 {entries.length} 页，按下方顺序合成 PDF 后交给 MinerU
        OCR；不会在浏览器执行 OCR。
      </p>
      <ol>
        {entries.map((entry, i) => (
          <ImagePage
            key={entry.id}
            entry={entry}
            index={i}
            count={entries.length}
            onMove={move}
            onRotate={(index) =>
              onChange(
                entries.map((x, j) =>
                  j === index ? { ...x, rotation: (x.rotation + 90) % 360 } : x,
                ),
              )
            }
            onRemove={(index) =>
              onChange(entries.filter((_, j) => j !== index))
            }
          />
        ))}
      </ol>
    </div>
  );
}
export function QuestionSourcePreview({ source }) {
  const dialog = useRef(null);
  const [open, setOpen] = useState(false),
    [doc, setDoc] = useState(null),
    [page, setPage] = useState(null),
    [number, setNumber] = useState(source.page_from || 1),
    [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);
  useEffect(() => {
    if (doc?.file?.page_count)
      setNumber((n) => Math.max(1, Math.min(doc.file.page_count, n || 1)));
  }, [doc]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    api(`/knowledge/${encodeURIComponent(source.document_id)}`)
      .then((value) => {
        if (active) setDoc(value);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [open, source.document_id]);
  useEffect(() => {
    if (!open || !doc?.file) return;
    let active = true;
    setPage(null);
    setError("");
    const n = doc.file.page_count ? number : 0;
    api(
      `/knowledge/${encodeURIComponent(source.document_id)}/pages/${n}${source.edition_id ? `?edition=${encodeURIComponent(source.edition_id)}` : ""}`,
    )
      .then((value) => {
        if (active) setPage(value);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [open, doc, number, source.document_id, source.edition_id]);
  const pdf = /\.pdf$/i.test(doc?.file?.filename || "");
  return (
    <div className="qb-source-preview">
      <Button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        {open ? "收起原图对照" : "原图 / 识别结果对照"}
      </Button>
      <dialog
        ref={dialog}
        className="qb-source-dialog"
        aria-label="题目原图与识别结果核对"
        onCancel={() => setOpen(false)}
        onClose={() => setOpen(false)}
      >
        {open && (
          <>
            <header className="qb-source-dialog-header">
              <div>
                <h3>原题对照核查</h3>
                <p>{doc?.file?.filename || source.title || "原文件"}</p>
              </div>
              <Button type="button" onClick={() => setOpen(false)}>
                关闭原图核对
              </Button>
            </header>
            <p className="fineprint">
              原页保留图片、公式与表格；右侧为题目提取使用的文档版本。识别结果不等于已核准答案。
            </p>
            {doc?.file?.page_count > 0 && (
              <label className="qb-preview-page">
                核对原文第{" "}
                <input
                  aria-label="原图核对页码"
                  type="number"
                  min={1}
                  max={doc.file.page_count}
                  value={number}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (
                      Number.isInteger(n) &&
                      n >= 1 &&
                      n <= doc.file.page_count
                    )
                      setNumber(n);
                  }}
                />{" "}
                / {doc.file.page_count} 页
              </label>
            )}
            {error && (
              <p role="alert" className="qb-error">
                {error}
              </p>
            )}
            {doc && !doc.file && <Markup>{doc.body}</Markup>}
            {doc?.file && (
              <div className="qb-source-compare">
                <section aria-label="原图">
                  <h4>{pdf ? "原始 PDF / 图片页" : "原文件"}</h4>
                  {pdf ? (
                    <Suspense fallback={<p>正在加载原页…</p>}>
                      <OriginalPdf
                        docId={source.document_id}
                        number={number}
                        zoom={1.5}
                      />
                    </Suspense>
                  ) : (
                    <p>
                      此资料不是 PDF，请下载原文件核对。
                      <a
                        href={`/api/knowledge/${encodeURIComponent(source.document_id)}/original`}
                        download
                      >
                        下载原文件
                      </a>
                    </p>
                  )}
                </section>
                <section aria-label="OCR识别结果">
                  <h4>识别结果 · 来源版本</h4>
                  {page ? (
                    <StructuredPage page={page} />
                  ) : (
                    <p>
                      {error
                        ? "此版本读取失败，请保留原题待审核。"
                        : "正在读取…"}
                    </p>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </dialog>
    </div>
  );
}
