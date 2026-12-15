import { useEffect, useRef, useState } from "react";
import {
  Video,
  Plus,
  ArrowUpRight,
  Link2,
  Upload,
  FileText,
  Clock3,
  Sparkles,
  Download,
  Save,
  RotateCcw,
  X,
  Trash2,
  Play,
  Check,
  LoaderCircle,
} from "lucide-react";
import { api } from "../api.js";
import { VideoPlayback } from "../components/video-playback.jsx";
import { VideoTextbookLinks } from "../components/video-textbook-links.jsx";
import { bilibiliEmbedUrl } from "../components/video-playback.js";
import {
  pollVideoNotes,
  videoReadError,
} from "../components/video-notes-polling.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Markup } from "../components/ui.jsx";

const ACTIVE = ["queued", "transcribing", "notes", "highlights"];
const LABELS = {
  uploading: "待续传",
  ready: "待分析",
  queued: "排队中",
  transcribing: "转录中",
  notes: "整理笔记",
  highlights: "提炼重点",
  completed: "已完成",
  failed: "需重试",
  interrupted: "已中断",
  cancelled: "已取消",
};
export function videoTime(seconds) {
  const ticks = Math.round(seconds * 1000),
    n = Math.floor(ticks / 1000);
  return (
    (n >= 3600 ? `${Math.floor(n / 3600)}:` : "") +
    `${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}` +
    (ticks % 1000 ? `.${String(ticks % 1000).padStart(3, "0")}` : "")
  );
}
export function openVideoWindow(fallback) {
  const popup = window.open(
    "/video-notes?window=1",
    "study-video-notes",
    "popup,width=1440,height=920,resizable=yes,scrollbars=yes",
  );
  if (popup) {
    popup.opener = null;
    popup.focus();
  } else fallback("/video-notes?window=1");
}
function timedLink(url, time) {
  const u = new URL(url);
  u.searchParams.set("t", String(Math.floor(time)));
  return u.href;
}

export function VideoNotes({ entrySearch = "" }) {
  const { notify, refresh, go } = useApp();
  const [history, setHistory] = useState([]),
    [selected, setSelected] = useState(
      () => new URLSearchParams(entrySearch).get("id") || "",
    );
  const [job, setJob] = useState(null),
    [cap, setCap] = useState(null),
    [loading, setLoading] = useState(false),
    [readErrors, setReadErrors] = useState({});
  const [kind, setKind] = useState("url"),
    [url, setUrl] = useState(""),
    [title, setTitle] = useState(""),
    [subtitles, setSubtitles] = useState(""),
    [file, setFile] = useState(null);
  const [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [uploadProgress, setUploadProgress] = useState(null),
    [nonce, setNonce] = useState(0);
  const [tab, setTab] = useState("notes"),
    [position, setPosition] = useState(0),
    [transcriptPage, setTranscriptPage] = useState(0),
    [filter, setFilter] = useState(""),
    [theater, setTheater] = useState(true),
    [seekRequest, setSeekRequest] = useState(null);
  const player = useRef(null),
    uploadController = useRef(null),
    mounted = useRef(true);
  const readableNotes = job?.result || job?.draft,
    isDraft = !!job?.draft && !job?.result,
    showingPoints = tab === "points" && !!job?.result;
  const embeddedPlayback = !!bilibiliEmbedUrl(job?.source_url);
  const active = job && ACTIVE.includes(job.status),
    standalone = new URLSearchParams(entrySearch).get("window") === "1",
    hasSavedAnalysis = !!(
      job?.resume?.completedBatches || job?.resume?.hasNotes
    );
  useEffect(() => {
    const location = new URL(window.location.href);
    if (selected) location.searchParams.set("id", selected);
    else location.searchParams.delete("id");
    window.history.replaceState(
      window.history.state,
      "",
      location.pathname + location.search,
    );
  }, [selected]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      uploadController.current?.abort();
    };
  }, []);
  useEffect(() => {
    const errorFor = (key, scope) => (error, retry) =>
      setReadErrors((previous) => ({
        ...previous,
        [key]: videoReadError(scope, error, retry),
      }));
    const historyError = errorFor("history", "历史列表"),
      capabilitiesError = errorFor("capabilities", "环境检查");
    const stopHistory = pollVideoNotes({
      load: (signal) => api("/video-notes", "GET", undefined, { signal }),
      onData: (records) => {
        setHistory(records);
        historyError(null);
      },
      onError: historyError,
      interval: 4000,
    });
    const stopCapabilities = pollVideoNotes({
      load: (signal) =>
        api("/video-notes/capabilities", "GET", undefined, { signal }),
      onData: (data) => {
        setCap(data);
        capabilitiesError(null);
      },
      onError: capabilitiesError,
      shouldContinue: () => false,
    });
    return () => {
      stopHistory();
      stopCapabilities();
    };
  }, [nonce]);
  useEffect(() => {
    // Reading again (for example after saving) must not reset the player's
    // position, transcript search, or the user's chosen reading tab.
    setJob(null);
    setTab("notes");
    setPosition(0);
    setSeekRequest(null);
    setTranscriptPage(0);
    setFilter("");
    setReadErrors((previous) => ({ ...previous, detail: "" }));
  }, [selected]);
  useEffect(() => {
    if (!selected) {
      setLoading(false);
      return;
    }
    setLoading(true);
    return pollVideoNotes({
      load: (signal) =>
        api(`/video-notes/${selected}`, "GET", undefined, { signal }),
      onData: (data) => {
        setJob(data);
        setLoading(false);
        setReadErrors((previous) => ({ ...previous, detail: "" }));
      },
      onError: (error, retry) => {
        setLoading(false);
        setReadErrors((previous) => ({
          ...previous,
          detail: videoReadError("任务详情", error, retry),
        }));
      },
      shouldContinue: (data) =>
        ACTIVE.includes(data.status) || data.status === "uploading",
    });
  }, [selected, nonce]);
  async function action(fn) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      if (mounted.current) setNonce((n) => n + 1);
    } catch (e) {
      if (mounted.current && e.name !== "AbortError") notify(e.message, true);
    } finally {
      if (mounted.current) {
        setBusy(false);
        setUploadProgress(null);
      }
    }
  }
  async function upload(id, localFile, offset = 0) {
    const controller = new AbortController();
    uploadController.current = controller;
    try {
      const size = cap?.limits?.chunkBytes || 4 * 1024 * 1024;
      while (offset < localFile.size) {
        const response = await fetch(
          `/api/video-notes/${id}/content?offset=${offset}`,
          {
            method: "PUT",
            credentials: "same-origin",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/octet-stream",
              "X-Study-CSRF": "1",
            },
            body: localFile.slice(offset, offset + size),
          },
        );
        const body = await response.json();
        if (!response.ok) {
          if (response.status === 401)
            window.dispatchEvent(new Event("session-expired"));
          throw new Error(body.error || "视频上传未完成");
        }
        offset = body.received_bytes;
        setUploadProgress(Math.round((offset / localFile.size) * 100));
      }
    } finally {
      if (uploadController.current === controller)
        uploadController.current = null;
    }
  }
  const start = (id) =>
    api(`/video-notes/${id}/start`, "POST", { aiConsent: consent });
  const create = () =>
    action(async () => {
      if (!consent) throw new Error("请先勾选 AI 文字处理确认");
      if (!cap?.model) throw new Error("请先在个人设置中配置 AI");
      if (kind === "local" && !file) throw new Error("请选择本地视频或音频");
      const task = await api("/video-notes", "POST", {
        kind,
        title,
        url,
        subtitles,
        ...(file && kind === "local"
          ? { filename: file.name, size: file.size }
          : {}),
      });
      setSelected(task.id);
      setJob(task);
      setNonce((n) => n + 1);
      if (kind === "local") await upload(task.id, file);
      await start(task.id);
    });
  const retry = () =>
    action(async () => {
      await start(job.id);
    });
  const seek = (seconds) => {
    setPosition(seconds);
    setFilter("");
    const index = job.segments.findIndex(
      (s) => s.start <= seconds && s.end > seconds,
    );
    if (index >= 0) setTranscriptPage(Math.floor(index / 60));
    if (embeddedPlayback) {
      setSeekRequest((previous) => ({
        jobId: job.id,
        seconds,
        revision: (previous?.revision || 0) + 1,
      }));
    } else if (job.source_kind === "local" && player.current) {
      const video = player.current;
      const move = () => {
        video.currentTime = seconds;
        video.play().catch(() => notify("已定位，请点击播放器播放"));
      };
      if (video.readyState >= 1) move();
      else {
        video.addEventListener("loadedmetadata", move, { once: true });
        video.load();
      }
    } else if (job.source_url)
      window.open(
        timedLink(job.source_url, seconds),
        "_blank",
        "noopener,noreferrer",
      );
  };
  const timeButtons = (ranges, prefix) => (
    <div className="vn-times">
      {ranges.map((r, i) => (
        <button
          type="button"
          className="vn-time"
          key={`${prefix}-${i}`}
          onClick={() => seek(r.start)}
          title={
            embeddedPlayback
              ? "在当前B站播放器定位（重新加载到该时间）"
              : job.source_kind === "local"
                ? "定位并播放本地视频"
                : job.source_url
                  ? "打开原视频时间位置"
                  : "定位原始字幕片段"
          }
        >
          <Play size={12} />
          {videoTime(r.start)}–{videoTime(r.end)}
        </button>
      ))}
    </div>
  );
  const allSegments = job?.segments || [],
    filtered = filter
      ? allSegments.filter((s) =>
          s.text.toLowerCase().includes(filter.toLowerCase()),
        )
      : allSegments;
  const shownSegments = filtered.slice(
    transcriptPage * 60,
    (transcriptPage + 1) * 60,
  );
  const consentBox = (
    <label className="vn-consent">
      <input
        type="checkbox"
        checked={consent}
        onChange={(e) => setConsent(e.target.checked)}
        disabled={busy}
      />
      <span>
        将转录文字发送至我配置的 AI 服务，整理笔记并分析重点；本地视频不发送给
        AI。
        {cap?.model && (
          <small>
            当前模型：{cap.model} ·
            每段内容至少调用2次；连接中断最多自动重试1次， 额外调用也计入现有 AI
            用量。
          </small>
        )}
      </span>
    </label>
  );
  return (
    <section className="video-notes">
      <header className="vn-header">
        <div className="vn-title">
          <span className="vn-brand-icon">
            <Video size={25} />
          </span>
          <div>
            <span className="vn-eyebrow">VIDEO NOTES / 视频学习工作台</span>
            <h1>把视频，变成可回看的知识</h1>
            <p>AI 先写完整笔记，再补重点与自测；时间链接对应原始字幕。</p>
          </div>
        </div>
        <div className="vn-header-actions">
          {standalone ? (
            <a className="button" href="/" target="_blank" rel="noreferrer">
              返回自习室
              <ArrowUpRight size={16} />
            </a>
          ) : (
            <Button onClick={() => openVideoWindow(go)}>
              独立窗口
              <ArrowUpRight size={16} />
            </Button>
          )}
          <Button
            tone="primary"
            disabled={busy}
            onClick={() => {
              setSelected("");
              setTitle("");
              setUrl("");
              setSubtitles("");
              setFile(null);
            }}
          >
            <Plus size={16} />
            新建视频笔记
          </Button>
        </div>
      </header>
      {Object.values(readErrors).some(Boolean) && (
        <div className="vn-alert" role="alert">
          <div>
            {Object.entries(readErrors)
              .filter(([, message]) => message)
              .map(([scope, message]) => (
                <p key={scope}>{message}</p>
              ))}
          </div>
          <Button onClick={() => setNonce((n) => n + 1)}>重新连接</Button>
        </div>
      )}
      <div className="vn-layout">
        <aside className="vn-history">
          <div className="vn-history-heading">
            <strong>我的视频</strong>
            <span>{history.length}/50</span>
          </div>
          <p>任务和结果保存在自习室</p>
          <div className="vn-history-list">
            {history.map((h) => (
              <button
                type="button"
                className={`vn-history-item ${selected === h.id ? "selected" : ""}`}
                key={h.id}
                disabled={busy}
                onClick={() => {
                  setSelected(h.id);
                  setTab("notes");
                }}
              >
                <span className="vn-history-title">{h.title}</span>
                <span className={`vn-status ${h.status}`}>
                  <i />
                  {LABELS[h.status] || h.status}
                </span>
                <small>
                  {new Date(h.created_at).toLocaleDateString("zh-CN")} ·{" "}
                  {h.source_kind === "local"
                    ? "本地媒体"
                    : h.source_kind === "url"
                      ? "在线视频"
                      : "时间轴字幕"}
                </small>
              </button>
            ))}
            {!history.length && (
              <div className="vn-history-empty">
                <FileText size={24} />
                <p>
                  第一份视频笔记，
                  <br />
                  从右侧开始。
                </p>
              </div>
            )}
          </div>
          <div className="vn-runtime">
            <span>
              <i className={cap?.runtime?.ready ? "ready" : ""} />
              {cap
                ? cap.runtime.ready
                  ? "ViNote 转录环境已就绪"
                  : "ViNote 转录待安装"
                : "检查转录环境…"}
            </span>
            <small>字幕优先 · 无字幕时本机 ASR</small>
            <small>首次 ASR 会下载 Whisper 模型</small>
            {cap && !cap.runtime.ready && (
              <>
                <code>scripts/setup-vinote.ps1</code>
                <small>{cap.runtime.missing?.join("；")}</small>
              </>
            )}
            <button type="button" onClick={() => setNonce((n) => n + 1)}>
              重新检查环境
            </button>
          </div>
        </aside>
        <div className="vn-content">
          {!selected ? (
            <div className="vn-compose">
              <div className="vn-compose-heading">
                <span className="vn-step">01 / 导入内容</span>
                <h2>这次，想学点什么？</h2>
                <p>支持 B站、YouTube、本地视频，以及已有时间轴的字幕。</p>
              </div>
              <div
                className="vn-source-tabs"
                role="tablist"
                aria-label="视频来源"
              >
                {[
                  ["url", "视频链接", Link2],
                  ["local", "本地媒体", Upload],
                  ["subtitles", "导入字幕", FileText],
                ].map(([key, label, Icon]) => (
                  <button
                    role="tab"
                    aria-selected={kind === key}
                    disabled={busy}
                    key={key}
                    onClick={() => setKind(key)}
                  >
                    <Icon size={18} />
                    {label}
                  </button>
                ))}
              </div>
              <label className="vn-field">
                笔记标题 <small>选填</small>
                <input
                  value={title}
                  maxLength={120}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：数字图像处理 · 采样与量化"
                  disabled={busy}
                />
              </label>
              {kind === "url" && (
                <label className="vn-field">
                  视频链接
                  <input
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="粘贴 https://www.bilibili.com/video/BV… 或 YouTube 链接"
                    disabled={busy}
                  />
                  <small>
                    支持单个视频，B站分P保留 p
                    参数；需要登录、付费或地域限制的视频可能提取失败。
                  </small>
                </label>
              )}
              {kind === "local" && (
                <label className="vn-file-zone">
                  <Upload size={28} />
                  <strong>{file ? file.name : "选择电脑中的视频或音频"}</strong>
                  <span>
                    {file
                      ? `${(file.size / 1024 / 1024).toFixed(1)} MB`
                      : "单文件最高512MB · MP4 / WebM / MOV / MKV / MP3 / WAV 等"}
                  </span>
                  <input
                    type="file"
                    accept=".mp4,.webm,.mov,.mkv,.m4v,.mp3,.wav,.m4a"
                    disabled={busy}
                    onChange={(e) => setFile(e.target.files?.[0] || null)}
                  />
                  <small>
                    推荐 MP4（H.264）以便浏览器回放；其他格式仍可转录。
                  </small>
                </label>
              )}
              {kind === "local" && (
                <label className="vn-field">
                  原视频链接 <small>选填，保留来源与分集，方便回看画面</small>
                  <input
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="B站或 YouTube 视频链接"
                    disabled={busy}
                  />
                  <small>
                    上传音频只有声音；需要在此回看画面，请上传含视频轨道的 MP4。
                  </small>
                </label>
              )}
              {kind === "subtitles" && (
                <>
                  <label className="vn-field">
                    带时间轴字幕
                    <input
                      type="file"
                      accept=".srt,.vtt,.md,.txt"
                      disabled={busy}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        if (f.size > 2000000)
                          return notify("字幕文件过大，请分段处理", true);
                        setSubtitles(await f.text());
                        if (!title) setTitle(f.name.slice(0, 120));
                      }}
                    />
                    <textarea
                      rows={8}
                      value={subtitles}
                      onChange={(e) => setSubtitles(e.target.value)}
                      placeholder={
                        "1\n00:00:05,000 --> 00:00:12,500\n带原始时间位置的字幕内容…"
                      }
                      disabled={busy}
                    />
                    <small>
                      支持 SRT、VTT、ViNote
                      原始时间轴转录；普通笔记不用于推测时间。
                    </small>
                  </label>
                  <label className="vn-field">
                    原视频链接 <small>选填，用于跳转回看</small>
                    <input
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="B站或 YouTube 视频链接"
                      disabled={busy}
                    />
                  </label>
                </>
              )}
              <div className="vn-pipeline">
                <span>
                  <FileText size={17} />
                  ViNote 转录
                </span>
                <b>→</b>
                <span>
                  <Sparkles size={17} />
                  AI 整理笔记
                </span>
                <b>→</b>
                <span>
                  <Clock3 size={17} />
                  重点与时间定位
                </span>
              </div>
              {consentBox}
              {cap && !cap.model && (
                <p className="vn-warning">
                  尚未配置 AI。
                  <a href="/settings" target="_blank" rel="noreferrer">
                    前往个人设置
                  </a>
                  ，保存后点击“重新检查环境”。
                </p>
              )}
              <Button
                tone="primary"
                disabled={
                  busy ||
                  !consent ||
                  !cap?.model ||
                  (kind !== "subtitles" && !cap?.runtime?.ready)
                }
                onClick={create}
              >
                {busy ? (
                  <LoaderCircle size={18} className="spin" />
                ) : (
                  <Sparkles size={18} />
                )}
                生成笔记与重点
              </Button>
              <p className="vn-footnote">
                时间由原始字幕 / ASR 片段计算，不由 AI
                编造。转录启动后，关闭窗口也不影响后台任务。
              </p>
            </div>
          ) : loading && !job ? (
            <div className="vn-empty">
              <LoaderCircle className="spin" />
              <p>读取视频笔记…</p>
            </div>
          ) : job ? (
            <>
              <div className="vn-job-heading">
                <div>
                  <span className="vn-step">
                    {LABELS[job.status]} ·{" "}
                    {job.result
                      ? `${job.result.sections.length} 节 AI 笔记 / ${job.result.points.length} 个辅助重点`
                      : "视频笔记"}
                  </span>
                  <h2>{job.title}</h2>
                </div>
                <div className="vn-job-actions">
                  {job.status === "completed" && (
                    <>
                      <a
                        className="button"
                        href={`/api/video-notes/${job.id}/export`}
                        title="下载 UTF-8 Markdown 文件，包含完整笔记、重点、时间位置、原文依据和自测题"
                        download
                      >
                        <Download size={15} />
                        导出笔记（.md）
                      </a>
                      <a
                        className="button"
                        href={`/api/video-notes/${job.id}/export?format=json`}
                        download
                      >
                        JSON
                      </a>
                      <Button
                        disabled={busy}
                        onClick={() =>
                          action(async () => {
                            await api(
                              `/video-notes/${job.id}/save`,
                              "POST",
                              {},
                            );
                            await refresh();
                            notify("已存入学习笔记，可继续编辑");
                          })
                        }
                      >
                        <Save size={15} />
                        {job.saved_note_id ? "已存入笔记" : "存入学习笔记"}
                      </Button>
                    </>
                  )}
                  <Button
                    disabled={busy || !!active}
                    title="删除原视频、转录与分析结果；已保存的学习笔记保留"
                    onClick={() => {
                      if (
                        window.confirm(
                          "删除这份视频任务及原文件？已存入的学习笔记会保留。",
                        )
                      )
                        action(async () => {
                          await api(`/video-notes/${job.id}`, "DELETE");
                          setSelected("");
                        });
                    }}
                  >
                    <Trash2 size={15} />
                  </Button>
                </div>
              </div>
              {job.status !== "completed" && (
                <div
                  className={`vn-progress-panel ${job.status === "failed" ? "failed" : ""}`}
                  role="status"
                >
                  <div>
                    <strong>
                      {uploadProgress !== null
                        ? `上传中 ${uploadProgress}%`
                        : job.message || LABELS[job.status]}
                    </strong>
                    <span>
                      {uploadProgress !== null ? uploadProgress : job.progress}%
                    </span>
                  </div>
                  <progress max={100} value={uploadProgress ?? job.progress} />
                  {job.error && <p className="vn-error">{job.error}</p>}
                  {hasSavedAnalysis && (
                    <p className="vn-resume">
                      已保存 AI 笔记 {job.resume.completedNoteBatches}/
                      {job.resume.totalBatches} 批， 重点已完成{" "}
                      {job.resume.completedBatches}{" "}
                      批；同一模型配置下可从中断步骤继续。
                    </p>
                  )}
                  {(active || busy) && (
                    <Button
                      onClick={async () => {
                        uploadController.current?.abort();
                        try {
                          await api(
                            `/video-notes/${job.id}/cancel`,
                            "POST",
                            {},
                          );
                          setNonce((n) => n + 1);
                        } catch (e) {
                          notify(e.message, true);
                        }
                      }}
                    >
                      <X size={15} />
                      取消任务
                    </Button>
                  )}
                  {!active && !busy && (
                    <>
                      {consentBox}
                      {job.received_bytes < job.expected_bytes ? (
                        <label className="vn-field">
                          选择同一文件继续上传（已收到{" "}
                          {(job.received_bytes / 1024 / 1024).toFixed(1)}MB）
                          <input
                            type="file"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              action(async () => {
                                if (!consent)
                                  throw new Error("请先勾选 AI 处理确认");
                                if (
                                  f.name !== job.filename ||
                                  f.size !== job.expected_bytes
                                )
                                  throw new Error(
                                    "请选择与原任务文件名和大小一致的文件",
                                  );
                                await upload(job.id, f, job.received_bytes);
                                await start(job.id);
                              });
                            }}
                          />
                        </label>
                      ) : (
                        <Button
                          tone="primary"
                          disabled={!consent}
                          onClick={retry}
                        >
                          <RotateCcw size={15} />
                          {hasSavedAnalysis
                            ? "继续分析笔记与重点"
                            : job.segments.length
                              ? "重新分析笔记与重点"
                              : "开始转录与分析"}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
              <div className={`vn-study-grid${theater ? " is-theater" : ""}`}>
                <div className="vn-source-column">
                  <VideoPlayback
                    key={
                      embeddedPlayback
                        ? `${job.id}:bilibili`
                        : `${job.id}:${job.filename}:${job.received_bytes}`
                    }
                    ref={player}
                    job={job}
                    seekRequest={seekRequest}
                    expanded={theater}
                    onToggleExpanded={() => setTheater((value) => !value)}
                    onTimeUpdate={(e) =>
                      setPosition(e.currentTarget.currentTime)
                    }
                  />
                  <div className="vn-source-panel">
                    <div className="vn-transcript-heading">
                      <h3>
                        原始转录 <small>{allSegments.length} 段</small>
                      </h3>
                      <span
                        title={
                          embeddedPlayback
                            ? "最近点击的字幕/笔记时间；不是B站播放器的实时进度"
                            : "当前播放进度"
                        }
                      >
                        <Clock3 size={13} />
                        {embeddedPlayback && "最近定位 "}
                        {videoTime(position)}
                      </span>
                    </div>
                    <input
                      className="vn-search"
                      value={filter}
                      onChange={(e) => {
                        setFilter(e.target.value);
                        setTranscriptPage(0);
                      }}
                      placeholder="搜索字幕原文"
                      aria-label="搜索字幕原文"
                    />
                    <div className="vn-transcript">
                      {shownSegments.map((s) => (
                        <button
                          type="button"
                          key={s.id}
                          className={`vn-cue ${position >= s.start && position < s.end ? "current" : ""}`}
                          onClick={() => seek(s.start)}
                        >
                          <time>{videoTime(s.start)}</time>
                          <span>{s.text}</span>
                        </button>
                      ))}
                      {!shownSegments.length && (
                        <p className="vn-muted">
                          {allSegments.length
                            ? "没有匹配的字幕"
                            : "转录完成后，将在这里显示带时间轴的原文。"}
                        </p>
                      )}
                    </div>
                    {filtered.length > 60 && (
                      <div className="vn-paging">
                        <Button
                          disabled={!transcriptPage}
                          onClick={() => setTranscriptPage((p) => p - 1)}
                        >
                          上一页
                        </Button>
                        <span>
                          {transcriptPage + 1}/{Math.ceil(filtered.length / 60)}
                        </span>
                        <Button
                          disabled={
                            (transcriptPage + 1) * 60 >= filtered.length
                          }
                          onClick={() => setTranscriptPage((p) => p + 1)}
                        >
                          下一页
                        </Button>
                      </div>
                    )}
                    <p className="vn-footnote">
                      {job.provenance.engine || "ViNote"} ·
                      时间对应字幕片段；ASR 与字幕本身可能存在偏差。
                    </p>
                  </div>
                </div>
                <div className="vn-analysis-panel">
                  <div
                    className="vn-result-tabs"
                    role="tablist"
                    aria-label="分析结果"
                  >
                    <button
                      role="tab"
                      aria-selected={!showingPoints}
                      onClick={() => setTab("notes")}
                    >
                      <FileText size={16} />
                      完整笔记
                    </button>
                    <button
                      role="tab"
                      aria-selected={showingPoints}
                      disabled={!job.result}
                      title={
                        !job.result
                          ? "先阅读 AI 笔记，全部分析完成后可查看重点"
                          : undefined
                      }
                      onClick={() => setTab("points")}
                    >
                      <Sparkles size={16} />
                      学习重点 {job.result?.points.length || ""}
                    </button>
                  </div>
                  {readableNotes ? (
                    <div className="vn-results">
                      {isDraft && (
                        <div className="vn-draft-notice" role="note">
                          <strong>AI 笔记草稿 · 任务尚未完成</strong>
                          <p>
                            已保存 {job.resume.completedNoteBatches}/
                            {job.resume.totalBatches} 批正文，可先阅读。
                            {job.resume.completedNoteBatches <
                            job.resume.totalBatches
                              ? "其余正文和重点尚未完成。"
                              : "正文已全部生成，辅助重点尚未全部完成。"}
                            完成全部分析后才能导出或存入学习笔记。
                          </p>
                        </div>
                      )}
                      <details className="vn-summary">
                        <summary className="vn-step">
                          内容摘要 · 辅助阅读
                        </summary>
                        <Markup>{readableNotes.summary}</Markup>
                      </details>
                      {showingPoints
                        ? job.result.points.map((p, i) => (
                            <article className="vn-point" key={p.id}>
                              <div className="vn-point-top">
                                <span className="vn-point-number">
                                  {String(i + 1).padStart(2, "0")}
                                </span>
                                <h3>{p.title}</h3>
                                <span
                                  className={`vn-importance ${p.importance}`}
                                >
                                  {p.importance === "core" ? "核心" : "理解"}
                                </span>
                              </div>
                              {timeButtons(p.ranges, p.id)}
                              <Markup>{p.explanation}</Markup>
                              <blockquote>
                                <span>原文依据</span>
                                {p.quote}
                              </blockquote>
                              <details>
                                <summary>自测一下</summary>
                                <p>{p.review_question}</p>
                              </details>
                              <button
                                className="vn-note-jump"
                                onClick={() => {
                                  setTab("notes");
                                  setTimeout(
                                    () =>
                                      document
                                        .getElementById(`vn-${p.section_id}`)
                                        ?.scrollIntoView({
                                          block: "center",
                                          behavior: "smooth",
                                        }),
                                    0,
                                  );
                                }}
                              >
                                查看对应笔记
                                <ArrowUpRight size={13} />
                              </button>
                            </article>
                          ))
                        : readableNotes.sections.map((s) => (
                            <article
                              id={`vn-${s.id}`}
                              className="vn-note-section"
                              key={s.id}
                            >
                              <h3>{s.heading}</h3>
                              {timeButtons(s.ranges, s.id)}
                              <Markup>{s.content}</Markup>
                            </article>
                          ))}
                      <p className="vn-footnote">
                        <Check size={13} />
                        {isDraft
                          ? "已核对正文引用的字幕 ID 与时间区间；不代表内容已人工核验"
                          : "已核对字幕 ID、重点原文摘录和时间区间；不代表内容已人工核验"}{" "}
                        · {readableNotes.model}
                      </p>
                    </div>
                  ) : (
                    <div className="vn-empty">
                      <Sparkles size={30} />
                      <h3>让 AI 把视频写成学习笔记</h3>
                      <p>
                        AI 先完成全部笔记正文，再补充重点与自测。
                        <br />
                        已保存的正文可先阅读，时间链接始终对应原始字幕。
                      </p>
                      {active && <LoaderCircle className="spin" size={20} />}
                    </div>
                  )}
                </div>
              </div>
              {job.status === "completed" && job.result && job.id === selected && (
                <VideoTextbookLinks
                  videoId={job.id}
                  sections={job.result.sections}
                  onSeek={seek}
                />
              )}
            </>
          ) : (
            <div className="vn-empty">
              <p>请选择视频任务，或重新连接。</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
