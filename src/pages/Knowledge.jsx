import { DocumentCitation } from "../components/document-citation.jsx";
import { DocumentReader } from "../components/document-reader.jsx";
import { DocumentVectors } from "../components/document-vectors.jsx";
import { RetrievalStatus } from "../components/retrieval-status.jsx";
import { PartialResultViewer } from "../components/document-partial.jsx";
import { useState, useEffect, useRef } from "react";
import {
  ArrowUpRight,
  ArrowRight,
  Plus,
  Trash2,
  BookOpen,
  Layers,
  Search,
  Upload,
  RotateCw,
  X,
  Download,
  Pause,
  ChevronLeft,
  ChevronRight,
  Braces,
} from "lucide-react";
import { api } from "../api.js";
import {
  MineruSettings,
  DocumentImport,
  CloudRetry,
} from "../components/mineru-cloud.jsx";
import { uploadDocument } from "../components/document-upload.js";
import { useApp } from "../state/AppContext.jsx";
import {
  Empty,
  Markup,
  Button,
  ActionForm,
  Modal,
  PageTitle,
} from "../components/ui.jsx";
const stages = {
  uploading: "等待上传 / 可续传",
  queued: "等待解析",
  processing: "正在云端解析",
  checking: "校验文件",
  preparing: "准备 PDF 分段",
  cloud_upload: "发送至 MinerU 云端",
  cloud_queue: "MinerU 云端排队",
  cloud_parsing: "MinerU 云端解析中",
  cloud_download: "读取云端结果",
  indexing: "合并原页码并建立检索",
  ready: "已入库",
  failed: "解析失败",
  cancelled: "已取消",
};
const sizeOf = (value) => `${(value / 1024 / 1024).toFixed(1)} MiB`;
export function Knowledge() {
  const { notify, go } = useApp();
  const [docs, setDocs] = useState([]),
    [jobs, setJobs] = useState([]);
  const [adding, setAdding] = useState(false),
    [sources, setSources] = useState(null);
  const [view, setView] = useState(null),
    [loading, setLoading] = useState(true);
  const [transfer, setTransfer] = useState(null),
    [uploading, setUploading] = useState(false);
  const [capabilities, setCapabilities] = useState(null),
    [capError, setCapError] = useState("");
  const [searchInfo, setSearchInfo] = useState(null);
  const [partialJob, setPartialJob] = useState(null);
  const [vectorDoc, setVectorDoc] = useState(null);
  const [retryJob, setRetryJob] = useState(null),
    [resumeJob, setResumeJob] = useState(null);
  const loadCapabilities = async () => {
    try {
      setCapabilities(await api("/document-capabilities"));
      setCapError("");
    } catch (e) {
      setCapabilities(null);
      setCapError(e.message);
    }
  };
  const uploadController = useRef(null),
    viewerRequest = useRef(0);
  const refresh = async () => {
    const [d, j] = await Promise.all([
      api("/knowledge"),
      api("/document-jobs"),
    ]);
    setDocs(d);
    setJobs(j);
  };
  const openDocument = async (id, number = 1, editionId) => {
    const request = ++viewerRequest.current;
    try {
      const doc = await api(`/knowledge/${id}`);
      if (request === viewerRequest.current)
        setView({ ...doc, initialPage: number, requestedEdition: editionId });
    } catch (e) {
      notify(e.message, true);
    }
  };
  useEffect(() => {
    let active = true,
      polling = false;
    const update = async () => {
      if (polling) return;
      polling = true;
      try {
        const [d, j] = await Promise.all([
          api("/knowledge"),
          api("/document-jobs"),
        ]);
        if (active) {
          setDocs(d);
          setJobs(j);
        }
      } catch (e) {
        if (active && loading) notify(e.message, true);
      } finally {
        polling = false;
        if (active) setLoading(false);
      }
    };
    update();
    loadCapabilities();
    const interval = setInterval(update, 2500);
    const query = new URLSearchParams(location.search);
    if (query.has("doc"))
      openDocument(
        query.get("doc"),
        query.has("page") && /^\d+$/.test(query.get("page"))
          ? Number(query.get("page"))
          : 1,
        query.get("edition"),
      );
    return () => {
      active = false;
      clearInterval(interval);
      uploadController.current?.abort();
      viewerRequest.current++;
    };
  }, []);
  const transferFile = async (file, jobId, cloud = {}) => {
    if (!file || uploading) return;
    const controller = new AbortController();
    uploadController.current = controller;
    setUploading(true);
    try {
      await uploadDocument(file, {
        jobId,
        ...cloud,
        signal: controller.signal,
        onProgress: setTransfer,
      });
      notify("文件已上传，后台解析中；可以离开页面，稍后回来查看。");
      setAdding(false);
      setResumeJob(null);
    } catch (e) {
      if (e.name === "AbortError")
        notify("上传已暂停，重新选择同一文件即可续传。");
      else notify(e.message, true);
    } finally {
      setUploading(false);
      uploadController.current = null;
      await refresh().catch(() => {});
    }
  };
  const jobAction = async (id, action) => {
    try {
      await api(`/document-jobs/${id}/${action}`, "POST", {});
      await refresh();
    } catch (e) {
      notify(e.message, true);
    }
  };
  const retryCloud = async (id, body) => {
    await api(`/document-jobs/${id}/retry`, "POST", body);
    await refresh();
    notify("任务已继续；若文件未传完，请选择原文件续传。");
  };
  const pending = jobs.filter((j) => j.status !== "ready");
  return (
    <>
      <PageTitle
        title="个人知识库"
        subtitle="上传资料作为知识依据；也可选择多张知识卡片，合成一个新题库。"
      >
        <Button onClick={() => go("/cards")}>
          <Layers size={16} />
          选择知识卡片生成题库
        </Button>
        <Button tone="dark" onClick={() => setAdding(true)}>
          <Upload size={16} /> 添加资料
        </Button>
      </PageTitle>
      <div className="info-strip">
        <BookOpen size={19} />
        <div>
          <strong>上传一次，后台解析；每条引用，都能回到原页。</strong>
          <p>
            PDF / 扫描件经你确认后发送至 MinerU
            官网云端。上传前可选择自动拆分，结果保留原页码。
            已完成页段可立即查看与导出；全文入库后建立语义和关键词混合检索。
            普通知识问答仅发送命中文本；看图问答经确认后发送所选图片与附近正文。
            <a href="/licenses.html" target="_blank" rel="noreferrer">
              组件与许可
            </a>
          </p>
        </div>
      </div>
      <RetrievalStatus />
      <MineruSettings
        capabilities={capabilities}
        error={capError}
        onChanged={loadCapabilities}
      />
      {(pending.length > 0 || uploading) && (
        <section className="card ingestion-panel" aria-label="资料处理任务">
          <div className="section-head">
            <h2>资料处理</h2>
            <span className="muted">进度保留 · 关闭页面不影响后台解析</span>
          </div>
          {uploading && (
            <div className="upload-status" role="status">
              <div className="section-head">
                <strong>
                  {transfer?.stage === "fingerprint"
                    ? "正在校验文件…"
                    : `正在上传 ${transfer?.filename || ""}`}
                </strong>
                <Button onClick={() => uploadController.current?.abort()}>
                  <Pause size={14} /> 暂停上传
                </Button>
              </div>
              {transfer?.size && (
                <progress
                  aria-label="当前上传进度"
                  max={transfer.size}
                  value={transfer.received || 0}
                />
              )}
            </div>
          )}
          {pending.map((j) => (
            <article className="ingestion-job" key={j.id}>
              <div className="section-head">
                <strong>{j.filename}</strong>
                <span className={`tag ${j.status === "failed" ? "red" : ""}`}>
                  {stages[j.stage] || stages[j.status]}
                </span>
              </div>
              <p className="muted">
                {sizeOf(j.size)}
                {j.status === "uploading"
                  ? ` · 已上传 ${Math.floor((j.received / j.size) * 100)}%`
                  : j.pages_total > 0
                    ? ` · 云端报告 ${j.pages_done} / ${j.pages_total} 页 · 已保存 ${j.saved_pages || 0} 页`
                    : " · 等待读取页数"}
                {j.attempts > 0 && ` · 第 ${j.attempts} 次处理`}
                {/\.pdf$/i.test(j.filename) &&
                  ` · ${j.cloud_consent ? "云端" : "等待云端确认"} · ${j.split_policy === "single" ? "不拆分" : "自动拆分"}`}
              </p>
              {j.status === "processing" && (
                <progress
                  aria-label={`${j.filename}解析进度`}
                  {...(j.pages_total
                    ? { value: j.pages_done, max: j.pages_total }
                    : {})}
                />
              )}
              {j.error && (
                <p className="job-error" role="status">
                  {j.error}
                </p>
              )}
              {j.saved_pages > 0 && (
                <p className="muted">
                  成果已保留：原 PDF 第{" "}
                  {j.saved_ranges.map((r) => `${r.start}–${r.end}`).join("、")}{" "}
                  页。后续失败不会删除这些成果。
                </p>
              )}
              <div className="row job-actions">
                {j.saved_pages > 0 && (
                  <>
                    <Button onClick={() => setPartialJob(j)}>
                      <BookOpen size={14} />
                      查看已完成成果
                    </Button>
                    <a
                      className="button"
                      href={`/api/document-jobs/${j.id}/partial.txt`}
                    >
                      <Download size={14} />
                      导出阶段正文
                    </a>
                  </>
                )}
                {j.status === "uploading" &&
                  (/\.pdf$/i.test(j.filename) ? (
                    <Button
                      disabled={uploading}
                      onClick={() => setResumeJob(j)}
                    >
                      <Upload size={14} /> 选择原文件续传
                    </Button>
                  ) : (
                    <label className="button resume-upload">
                      <Upload size={14} /> 选择原文件续传
                      <input
                        aria-label={`续传${j.filename}`}
                        disabled={uploading}
                        type="file"
                        accept=".txt,.md,.docx"
                        onChange={(e) => {
                          transferFile(e.target.files[0], j.id);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  ))}
                {["failed", "cancelled"].includes(j.status) && (
                  <Button
                    onClick={() =>
                      /\.pdf$/i.test(j.filename)
                        ? setRetryJob(j)
                        : jobAction(j.id, "retry")
                    }
                  >
                    <RotateCw size={14} />{" "}
                    {/\.pdf$/i.test(j.filename)
                      ? j.cloud_consent
                        ? "从云端进度重试"
                        : "改用云端继续"
                      : "重试文字导入"}
                  </Button>
                )}
                {["uploading", "queued", "processing"].includes(j.status) && (
                  <Button
                    disabled={uploading && transfer?.id === j.id}
                    onClick={() => {
                      if (
                        !/\.pdf$/i.test(j.filename) ||
                        confirm(
                          "停止本站的上传与轮询？MinerU 官网已接收的任务可能继续执行。",
                        )
                      )
                        jobAction(j.id, "cancel");
                    }}
                  >
                    <X size={14} /> 取消任务
                  </Button>
                )}
                <button
                  className="text-button"
                  disabled={uploading && transfer?.id === j.id}
                  onClick={async () => {
                    if (confirm("删除任务、原文件和解析检查点？")) {
                      try {
                        await api(`/document-jobs/${j.id}`, "DELETE");
                        await refresh();
                      } catch (e) {
                        notify(e.message, true);
                      }
                    }
                  }}
                >
                  <Trash2 size={14} /> 删除
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
      <div className="card">
        <ActionForm
          onSave={async (d) => {
            const result = await api("/knowledge/search", "POST", d);
            setSources(result.sources);
            setSearchInfo(result.retrieval);
          }}
        >
          <div className="search-row">
            <Search size={18} />
            <input
              name="question"
              aria-label="知识库检索词"
              required
              placeholder="检索资料中的知识点或关键词"
            />
            <Button type="submit">检索验证</Button>
          </div>
        </ActionForm>
        {searchInfo && (
          <p role="status" className="muted">
            {searchInfo.engine === "pgvector-bm25-rrf"
              ? "本次使用：语义向量 + BM25 混合检索"
              : "本次使用：关键词检索"}
            {searchInfo.reason && ` · ${searchInfo.reason}`}
          </p>
        )}
        {sources !== null && (
          <div className="search-results">
            {sources.length ? (
              sources.map((s) => (
                <article key={`${s.doc_id}-${s.chunk}`}>
                  <DocumentCitation source={s} onOpen={openDocument} />
                </article>
              ))
            ) : (
              <p>没有匹配片段。换一个文件中出现的关键词试试。</p>
            )}
          </div>
        )}
      </div>
      <div className="section-head">
        <h2>
          我的资料{" "}
          <span className="muted">
            {docs.length} / {capabilities?.maxDocuments ?? "—"}
          </span>
        </h2>
        <button
          className="text-button"
          onClick={() => go("/ai?mode=knowledge")}
        >
          带着资料提问 <ArrowRight size={16} />
        </button>
      </div>
      <div className="document-grid">
        {docs.map((d) => (
          <article className="card document" key={d.id}>
            <div className="section-head">
              <div className="file-icon">
                <BookOpen size={25} />
              </div>
              <button
                className="icon-button"
                aria-label={`删除资料${d.title}`}
                onClick={async () => {
                  if (confirm("删除此文档、原文件及其检索片段？")) {
                    try {
                      await api(`/knowledge/${d.id}`, "DELETE");
                      setSources(null);
                      await refresh();
                    } catch (e) {
                      notify(e.message, true);
                    }
                  }
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <h3>{d.title}</h3>
            <p>
              {d.characters.toLocaleString()} 字 · {d.chunks} 个检索片段
              {d.pages > 0 && ` · ${d.pages} 页`}
            </p>
            {d.vector?.configured_model_id && (
              <p className="document-vector-meta">
                <Braces size={14} aria-hidden="true" />
                <span>
                  {d.vector.configured_model_id} · {d.vector.dimensions} 维 / 条
                </span>
              </p>
            )}
            <div className="row wrap">
              <span className={`tag ${d.schema_version === 2 ? "green" : ""}`}>
                {d.schema_version === 2
                  ? "图文版本已就绪"
                  : d.rebuild_needed
                    ? "旧版纯文本 · 待完整重解析"
                    : "纯文本资料"}
              </span>
              <span className="tag">
                {d.vector?.status === "ready"
                  ? "向量已就绪"
                  : d.vector?.status === "indexing"
                    ? `建立向量 ${d.vector.indexed_chunks}/${d.vector.total_chunks}`
                    : d.vector?.status === "failed"
                      ? "向量失败（正文保留）"
                      : d.vector?.status === "disabled"
                        ? "仅关键词"
                        : "向量等待中"}
              </span>
              {d.vector?.status === "failed" && (
                <button
                  className="text-button"
                  onClick={async () => {
                    try {
                      await api(`/knowledge/${d.id}/reindex`, "POST", {});
                      await refresh();
                    } catch (e) {
                      notify(e.message, true);
                    }
                  }}
                >
                  重试向量索引
                </button>
              )}
              <button
                className="text-button"
                onClick={() => openDocument(d.id)}
              >
                阅读原文 <ArrowUpRight size={15} />
              </button>
              <button
                className="text-button"
                aria-label={`查看《${d.title}》的向量`}
                onClick={() => setVectorDoc(d)}
              >
                <Braces size={15} /> 查看向量
              </button>
            </div>
          </article>
        ))}
      </div>
      {loading ? (
        <p role="status">正在读取资料…</p>
      ) : (
        !docs.length &&
        !pending.length && (
          <section className="card">
            <Empty
              title="让知识，有自己的归处"
              text="添加课程笔记、参考资料或学习手册，再向 AI 提问。"
            >
              <Button onClick={() => setAdding(true)}>
                <Plus size={16} /> 添加第一份资料
              </Button>
            </Empty>
          </section>
        )
      )}
      {vectorDoc && (
        <DocumentVectors
          key={vectorDoc.id}
          doc={vectorDoc}
          close={() => setVectorDoc(null)}
        />
      )}
      {partialJob && (
        <PartialResultViewer
          job={jobs.find((j) => j.id === partialJob.id) || partialJob}
          close={() => setPartialJob(null)}
        />
      )}
      {view && (
        <DocumentReader
          key={
            view.id +
            ":" +
            (view.requestedEdition || view.edition_id || "legacy")
          }
          doc={view}
          initialPage={view.initialPage}
          editionId={view.requestedEdition}
          job={jobs.find((j) => j.id === view.job_id)}
          close={() => {
            viewerRequest.current++;
            setView(null);
          }}
          onRebuild={async (id, body) => {
            const result = await api(
              `/document-jobs/${id}/rebuild`,
              "POST",
              body,
            );
            await refresh();
            return result;
          }}
        />
      )}
      {(adding || resumeJob) && (
        <DocumentImport
          capabilities={capabilities}
          busy={uploading}
          transfer={transfer}
          onUpload={transferFile}
          resumeJob={resumeJob}
          close={() => {
            setAdding(false);
            setResumeJob(null);
          }}
        />
      )}
      {retryJob && (
        <CloudRetry
          job={retryJob}
          capabilities={capabilities}
          onRetry={retryCloud}
          close={() => setRetryJob(null)}
        />
      )}
    </>
  );
}
