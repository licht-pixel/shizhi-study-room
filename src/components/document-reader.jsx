import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "../api.js";
import { Modal, Button, Markup } from "./ui.jsx";
import { StructuredPage } from "./document-blocks.jsx";
import { FigureQuestion } from "./document-figure-question.jsx";
const OriginalPdf = lazy(() => import("./document-original.jsx"));
export function DocumentReader({
  doc,
  initialPage = 1,
  editionId,
  job,
  close,
  onRebuild,
}) {
  const pdf = doc.file?.page_count > 0;
  const [pinnedEdition, setPinnedEdition] = useState(
    editionId || doc.edition_id,
  );
  const [number, setNumber] = useState(
      pdf ? Math.min(Math.max(initialPage, 1), doc.file.page_count) : 0,
    ),
    [tab, setTab] = useState(
      doc.schema_version === 2 ? "structured" : pdf ? "original" : "structured",
    ),
    [page, setPage] = useState(null),
    [error, setError] = useState(""),
    [zoom, setZoom] = useState(1),
    [selected, setSelected] = useState(null),
    [rebuild, setRebuild] = useState(false),
    [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    setPage(null);
    setSelected(null);
    setError("");
    if (!doc.file) return;
    api(
      `/knowledge/${doc.id}/pages/${number}${pinnedEdition ? `?edition=${encodeURIComponent(pinnedEdition)}` : ""}`,
    )
      .then((p) => {
        if (active) setPage(p);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [doc.id, number, pinnedEdition]);
  const version = page?.schema_version ?? doc.schema_version;
  return (
    <Modal title={doc.title} close={close} className="document-reader">
      <div className="reader-identity">
        <span className={`tag ${version === 2 ? "green" : ""}`}>
          {version === 2 ? "完整图文版本" : "旧版纯文本"}
        </span>
        {(page?.edition_id || doc.edition_id) && (
          <small>版本 {(page?.edition_id || doc.edition_id).slice(0, 8)}</small>
        )}
        {job?.rebuilding && (
          <strong>
            新版
            {job.status === "failed"
              ? "解析失败，旧版仍可读"
              : job.status === "cancelled"
                ? "已取消，旧版仍可读"
                : "构建中，当前仍为已发布版本"}
          </strong>
        )}
      </div>
      {version !== 2 && (
        <p className="reader-note">
          此版本只保存了文字，不代表图片已解析完成。完整重解析会从保留的原文件重新生成图文成果，不补用旧文本缓存。
        </p>
      )}
      {doc.warnings?.map((warning, i) => (
        <p key={i} role="status" className="reader-note">
          {warning}
        </p>
      ))}
      <div className="source-toolbar">
        {pdf && (
          <>
            <Button
              aria-label="上一页"
              disabled={number <= 1}
              onClick={() => setNumber((n) => n - 1)}
            >
              上一页
            </Button>
            <label>
              原 PDF 页码{" "}
              <input
                className="page-number"
                aria-label="原 PDF 页码"
                type="number"
                min="1"
                max={doc.file.page_count}
                value={number}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isInteger(n) && n >= 1 && n <= doc.file.page_count)
                    setNumber(n);
                }}
              />{" "}
              / {doc.file.page_count}
            </label>
            <Button
              aria-label="下一页"
              disabled={number >= doc.file.page_count}
              onClick={() => setNumber((n) => n + 1)}
            >
              下一页
            </Button>
          </>
        )}
        {doc.file && (
          <a className="button" href={`/api/knowledge/${doc.id}/original`}>
            下载原文件
          </a>
        )}
        {doc.job_id && (
          <Button
            disabled={
              busy ||
              ["queued", "processing", "uploading"].includes(job?.status)
            }
            onClick={() => setRebuild(!rebuild)}
          >
            从原文件完整重解析
          </Button>
        )}
      </div>
      {rebuild && (
        <section className="reader-note">
          <h3>建立一个全新的完整版本</h3>
          <p>
            不拼补旧文本。正文、公式、图片及阅读顺序将一起重建，全部校验通过才切换当前版本。失败时旧版保持可读，新版已完成页段单独保留。
          </p>
          {pdf ? (
            <label className="reader-consent">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              我同意再次将原 PDF 发送至 MinerU 云端，消耗云端额度；200
              页以上按段处理。
            </label>
          ) : (
            <p>
              Word 从保留的原文件提取内嵌图片及支持的公式；TXT / Markdown
              保留其文本和公式，不自动获取外部图片。
            </p>
          )}
          <Button
            tone="dark"
            disabled={busy || (pdf && !consent)}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const result = await onRebuild(doc.job_id, {
                  cloudConsent: consent,
                  splitPolicy: "auto",
                });
                if (!pinnedEdition)
                  setPinnedEdition(result.active_edition?.edition_id);
                setRebuild(false);
                setNotice(
                  "完整重解析已排队。当前版本保持可读，可在资料处理区查看新版已完成页段。",
                );
              } catch (e) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            确认建立新版本
          </Button>
        </section>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="reader-tabs" role="tablist" aria-label="文档阅读模式">
        {pdf && (
          <button
            role="tab"
            aria-selected={tab === "original"}
            onClick={() => setTab("original")}
          >
            原 PDF
          </button>
        )}
        <button
          role="tab"
          aria-selected={tab === "structured"}
          onClick={() => setTab("structured")}
        >
          {version === 2 ? "图文与公式" : "旧版正文"}
        </button>
        {pdf && tab === "original" && (
          <label>
            缩放{" "}
            <select
              aria-label="PDF 缩放"
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            >
              {[0.6, 0.8, 1, 1.25, 1.5, 2].map((v) => (
                <option key={v} value={v}>
                  {v * 100}%
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!pdf && doc.file && (
        <p className="muted">此格式按文档流阅读，不伪造 PDF 页码。</p>
      )}
      <div className="document-preview" role="tabpanel">
        {tab === "original" && pdf ? (
          <Suspense fallback={<p>加载原文阅读器…</p>}>
            <OriginalPdf docId={doc.id} number={number} zoom={zoom} />
          </Suspense>
        ) : doc.file ? (
          page ? (
            <StructuredPage
              page={page}
              onFigure={(block) => setSelected(block)}
            />
          ) : (
            !error && <p>正在读取这一页…</p>
          )
        ) : (
          <Markup>{doc.body}</Markup>
        )}
      </div>
      {selected && page && (
        <FigureQuestion
          key={`${page.edition_id}-${page.page_number}-${selected.id}`}
          doc={doc}
          page={page}
          block={selected}
          close={() => setSelected(null)}
        />
      )}
    </Modal>
  );
}
