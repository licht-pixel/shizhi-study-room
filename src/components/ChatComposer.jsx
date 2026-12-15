import { useState, useRef, useEffect } from "react";
import {
  Paperclip,
  Send,
  X,
  FileText,
  Image,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import { api } from "../api.js";
import { Button } from "./ui.jsx";
import { uploadDocument } from "./document-upload.js";
import {
  CHAT_ACCEPT,
  transferFiles,
  classifyChatFile,
  canSendAttachments,
  fileDataUrl,
  waitForPoll,
} from "./chat-attachment-utils.js";

export function MessageAttachments({ items = [], onReuse, busy }) {
  if (!items.length) return null;
  return (
    <div className="message-attachments" aria-label="本轮附件">
      {items.map((item) => (
        <div className="message-attachment" key={item.id}>
          {item.kind === "image" ? (
            <a href={item.url} target="_blank" rel="noreferrer">
              <img src={item.url} alt={item.filename} loading="lazy" />
            </a>
          ) : (
            <FileText size={20} />
          )}
          <span>
            {item.filename}
            {!item.available && "（资料已删除）"}
          </span>
          {onReuse && item.available && (
            <Button disabled={busy} onClick={() => onReuse(item)}>
              再次附加
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export function ChatComposer({
  question,
  setQuestion,
  mode,
  guided = false,
  busy,
  busyLabel = "回答中…",
  onSend,
  onRecognize,
  reuse,
}) {
  const [entries, setEntries] = useState([]);
  const [recognition, setRecognition] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const submitting = useRef(false);
  const imageKey = entries
    .filter((x) => x.kind === "image")
    .map((x) => x.attachment?.id || x.key)
    .join(",");
  useEffect(() => {
    setRecognition(null);
    setConfirmed(false);
  }, [imageKey, mode]);
  useEffect(() => {
    setConfirmed(false);
  }, [question]);
  const live = useRef([]);
  const alive = useRef(true);
  const picker = useRef(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [libraryConsent, setLibraryConsent] = useState(false);
  const [cloudConsent, setCloudConsent] = useState(false);
  const [imageConsent, setImageConsent] = useState(false);
  const change = (fn) => {
    live.current = fn(live.current);
    if (alive.current) setEntries(live.current);
  };
  const patch = (key, updates) =>
    change((rows) =>
      rows.map((x) => (x.key === key ? { ...x, ...updates } : x)),
    );
  function clean(entry) {
    entry.controller?.abort();
    if (entry.attachment && !entry.sent && !entry.reused)
      api(`/chat-attachments/${entry.attachment.id}`, "DELETE").catch(() => {});
    // A complete upload may continue parsing in the knowledge library. Never delete an imported book here.
    if (entry.job?.status === "uploading")
      api(`/document-jobs/${entry.job.id}/cancel`, "POST", {}).catch(() => {});
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      live.current.forEach(clean);
    };
  }, []);
  useEffect(() => {
    if (!reuse?.attachment || busy) return;
    const item = reuse.attachment;
    if (live.current.some((x) => x.attachment?.id === item.id)) return;
    if (
      live.current.length >= 5 ||
      (item.kind === "image" &&
        live.current.filter((x) => x.kind === "image").length >= 3)
    ) {
      setError("每轮最多 5 个附件，其中图片最多 3 张。");
      return;
    }
    change((rows) => [
      ...rows,
      {
        key: crypto.randomUUID(),
        kind: item.kind,
        name: item.filename,
        status: "ready",
        attachment: item,
        reused: true,
      },
    ]);
    if (item.kind === "image") setImageConsent(false);
  }, [reuse]);
  async function run(entry) {
    const current = live.current.find((x) => x.key === entry.key);
    if (
      !alive.current ||
      !current ||
      !["staged", "error"].includes(current.status)
    )
      return;
    entry = current;
    const controller = new AbortController();
    patch(entry.key, { status: "uploading", controller, error: "" });
    const signal = controller.signal;
    const active = () =>
      !signal.aborted &&
      alive.current &&
      live.current.some((x) => x.key === entry.key);
    let attachment;
    try {
      if (entry.kind === "image") {
        const data = await fileDataUrl(entry.file);
        signal.throwIfAborted();
        patch(entry.key, { preview: data });
        attachment = await api("/chat-attachments", "POST", {
          kind: "image",
          filename: entry.name,
          base64: data.split(",")[1],
        });
      } else {
        const progress = (job) => {
          if (active())
            patch(entry.key, {
              job: {
                ...live.current.find((x) => x.key === entry.key)?.job,
                ...job,
              },
              status:
                job.status === "uploading" || job.stage === "fingerprint"
                  ? "uploading"
                  : "processing",
            });
          else if (job.id && job.status === "uploading")
            api(`/document-jobs/${job.id}/cancel`, "POST", {}).catch(() => {});
        };
        let job = entry.job?.id
          ? await api(`/document-jobs/${entry.job.id}`)
          : null;
        signal.throwIfAborted();
        if (job && ["failed", "cancelled"].includes(job.status))
          job = await api(`/document-jobs/${job.id}/retry`, "POST", {
            cloudConsent,
            splitPolicy: "auto",
          });
        signal.throwIfAborted();
        if (!job || job.status === "uploading")
          job = await uploadDocument(entry.file, {
            jobId: job?.id,
            cloudConsent,
            signal,
            onProgress: progress,
          });
        progress(job);
        while (job.status !== "ready") {
          if (["failed", "cancelled"].includes(job.status))
            throw new Error(
              job.error || "解析已取消，可重试或到知识库查看任务。",
            );
          await waitForPoll(signal);
          job = await api(`/document-jobs/${job.id}`);
          progress(job);
        }
        signal.throwIfAborted();
        attachment = await api("/chat-attachments", "POST", {
          kind: "document",
          doc_id: job.doc_id,
        });
      }
      if (!active()) {
        api(`/chat-attachments/${attachment.id}`, "DELETE").catch(() => {});
        return;
      }
      patch(entry.key, { status: "ready", attachment, preview: undefined });
    } catch (e) {
      if (active())
        patch(entry.key, {
          status: "error",
          error: e.message || "附件处理失败，请重试。",
        });
    }
  }
  function add(files) {
    if (busy) return;
    if (!["chat", "knowledge", "mixed"].includes(mode)) {
      setError("请切换到自由发挥、仅知识库或混合模式后添加附件。");
      return;
    }
    const errors = [];
    for (const file of files) {
      try {
        const type = classifyChatFile(file);
        if (
          live.current.length >= 5 ||
          (type.kind === "image" &&
            live.current.filter((x) => x.kind === "image").length >= 3)
        )
          throw new Error("每轮最多 5 个附件，其中图片最多 3 张。");
        const entry = {
          key: crypto.randomUUID(),
          name: file.name,
          file,
          ...type,
          status: "staged",
        };
        change((rows) => [...rows, entry]);
        if (type.kind === "image") {
          setImageConsent(false);
          run(entry);
        }
      } catch (e) {
        errors.push(e.message);
      }
    }
    setError(errors.join(" "));
  }
  const documents = entries.filter((x) => x.kind === "document");
  const pendingDocs = documents.filter((x) =>
    ["staged", "error"].includes(x.status),
  );
  const hasImages = entries.some((x) => x.kind === "image");
  const canPrepare =
    libraryConsent && (!pendingDocs.some((x) => x.pdf) || cloudConsent);
  const needsRecognition =
    hasImages &&
    (["knowledge", "mixed"].includes(mode) || documents.length > 0);
  const allowed =
    canSendAttachments({
      entries,
      question:
        needsRecognition && !recognition
          ? question || "识别截图题干"
          : question,
      mode,
      guided,
      imageConsent,
      busy,
    }) &&
    (!needsRecognition || !recognition || confirmed);
  const status = (entry) => {
    if (entry.status === "ready")
      return entry.kind === "image"
        ? "图片已就绪 · 发送时才交给模型"
        : "资料已入库 · 本轮仅检索所附资料";
    if (entry.status === "staged") return "待确认入库";
    if (entry.status === "error") return entry.error;
    if (entry.status === "processing")
      return `正在解析 · ${entry.job?.pages_done || 0} 页完成`;
    if (entry.job?.size)
      return `上传中 · ${Math.round((100 * entry.job.received) / entry.job.size)}%`;
    return "读取并上传中…";
  };
  return (
    <form
      className={`chat-composer attachment-composer${dragging ? " is-dragging" : ""}`}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false);
      }}
      onDrop={(e) => {
        const files = transferFiles(e.dataTransfer);
        setDragging(false);
        if (files.length) {
          e.preventDefault();
          add(files);
        }
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!allowed || submitting.current) return;
        submitting.current = true;
        setError("");
        try {
          if (needsRecognition && !recognition) {
            if (!onRecognize) throw new Error("请刷新页面后重试截图识题。");
            const data = await onRecognize({
              attachment_ids: entries
                .filter((x) => x.kind === "image")
                .map((x) => x.attachment.id),
              image_consent: imageConsent,
            });
            if (!alive.current) return;
            if (data.status === "not_a_question")
              throw new Error(
                data.uncertainties?.join("；") ||
                  "未识别到题目，请换一张清晰截图。",
              );
            const recognized =
              data.question +
              (data.diagram_notes
                ? "\n\n图形条件（请核对）：\n" + data.diagram_notes
                : "");
            const combined = question.trim()
              ? question.trim() + "\n\n截图题干：\n" + recognized
              : recognized;
            if (combined.length > 6000)
              throw new Error(
                "题干与原提问合计超过6000字，请先缩短输入或裁剪到单题，未自动截断。",
              );
            setQuestion(combined);
            setRecognition(data);
            setConfirmed(false);
            return;
          }
          const ok = await onSend({
            attachment_ids: entries.map((x) => x.attachment.id),
            imageConsent: hasImages && imageConsent,
            visionConfirmed: hasImages && imageConsent,
          });
          if (ok && alive.current) {
            change((rows) => rows.map((x) => ({ ...x, sent: true })));
            live.current.forEach(clean);
            change(() => []);
            setImageConsent(false);
            setLibraryConsent(false);
            setCloudConsent(false);
            setRecognition(null);
            setConfirmed(false);
            setError("");
          }
        } catch (error) {
          if (alive.current) setError(error.message);
        } finally {
          submitting.current = false;
        }
      }}
    >
      {entries.length > 0 && (
        <ul className="attachment-tray" aria-label="待发送附件">
          {entries.map((entry) => (
            <li key={entry.key} className={`attachment-chip ${entry.status}`}>
              {entry.kind === "image" &&
              (entry.attachment?.url || entry.preview) ? (
                <img
                  src={entry.attachment?.url || entry.preview}
                  alt={entry.name}
                />
              ) : entry.kind === "image" ? (
                <Image size={24} />
              ) : (
                <FileText size={24} />
              )}
              <div className="attachment-info">
                <strong title={entry.name}>{entry.name}</strong>
                <small role="status">{status(entry)}</small>
              </div>
              {["uploading", "processing"].includes(entry.status) && (
                <LoaderCircle size={16} className="spin" />
              )}
              {entry.status === "error" && entry.kind === "image" && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`重试${entry.name}`}
                  disabled={busy}
                  onClick={() => run(entry)}
                >
                  <RotateCcw size={16} />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={`移除${entry.name}`}
                disabled={busy}
                onClick={() => {
                  clean(entry);
                  change((rows) => rows.filter((x) => x.key !== entry.key));
                }}
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pendingDocs.length > 0 && (
        <div className="attachment-consent">
          <label>
            <input
              type="checkbox"
              checked={libraryConsent}
              disabled={busy}
              onChange={(e) => setLibraryConsent(e.target.checked)}
            />
            确认将资料导入个人知识库；移除附件或删除对话不会删除已入库资料。
          </label>
          {pendingDocs.some((x) => x.pdf) && (
            <label>
              <input
                type="checkbox"
                checked={cloudConsent}
                disabled={busy}
                onChange={(e) => setCloudConsent(e.target.checked)}
              />
              同意将 PDF 发送至 MinerU 云端解析（使用设置中的
              Token，可能产生费用）。
            </label>
          )}
          <Button
            type="button"
            disabled={busy || !canPrepare}
            onClick={() => pendingDocs.forEach(run)}
          >
            开始解析 / 重试资料
          </Button>
        </div>
      )}
      {hasImages && (
        <div className="attachment-consent">
          <label>
            <input
              type="checkbox"
              checked={imageConsent}
              disabled={busy}
              onChange={(e) => setImageConsent(e.target.checked)}
            />
            我已选择支持图片的模型，同意发送本轮图片到设置中的 AI 接口。
          </label>
        </div>
      )}
      {documents.length > 0 && (
        <p className="attachment-hint">
          {mode === "chat"
            ? guided ? "自由发挥仍会分步引导；说不懂时，知识卡片只检索本轮所附资料。" : "这段历史对话不检索资料附件；请新建对话使用分步学习。"
            : "本轮只在所附资料内检索；多份资料按多书对照处理，模式不会自动改变。"}
        </p>
      )}
      {["knowledge", "mixed"].includes(mode) &&
        hasImages &&
        !documents.length && (
          <p className="attachment-hint">
            截图先识题并由你核对，再内部解题、独立复核与知识点映射，最后逐步引导。识题单独计一次调用，新流程首轮通常为 3–4 次调用，知识卡片另计；混合模式的非教材内容会标明。
          </p>
        )}
      {needsRecognition && recognition && (
        <section className="chat-recognition" aria-label="核对截图题干">
          <strong>题干已识别，请核对下方输入框再回答</strong>
          {recognition.keywords?.length > 0 && (
            <p>检索参考词：{recognition.keywords.join("、")}</p>
          )}
          {recognition.diagram_notes && (
            <p>图形说明：{recognition.diagram_notes}</p>
          )}
          {recognition.uncertainties?.length > 0 && (
            <p role="alert">需要核对：{recognition.uncertainties.join("；")}</p>
          )}
          <label className="consent-check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            我已核对题干、公式数字和图形条件（修改题干后需重新核对）
          </label>
        </section>
      )}
      {entries.length > 0 && !["chat", "knowledge", "mixed"].includes(mode) && (
        <p role="alert">
          附件仅用于自由发挥、仅知识库或混合模式，请切换模式或移除附件。
        </p>
      )}
      {error && (
        <p className="attachment-error" role="alert">
          {error}
        </p>
      )}
      <textarea
        aria-label="发送给 AI 的问题"
        value={question}
        maxLength={6000}
        onChange={(e) => setQuestion(e.target.value)}
        onPaste={(e) => {
          const files = transferFiles(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            add(files);
          }
        }}
        placeholder="输入问题，或 Ctrl+V 粘贴截图；也可将文件拖到这里…"
        rows={2}
        disabled={busy}
      />
      <div className="composer-toolbar">
        <input
          ref={picker}
          type="file"
          accept={CHAT_ACCEPT}
          multiple
          hidden
          aria-label="选择聊天附件"
          onChange={(e) => {
            add(Array.from(e.target.files || []));
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          disabled={busy || !["chat", "knowledge", "mixed"].includes(mode)}
          onClick={() => picker.current.click()}
        >
          <Paperclip size={17} />
          添加附件
        </Button>
        <span className="attachment-hint">
          最多 5 个 · 图片最多 3 张，每张 4MiB
        </span>
        <Button type="submit" tone="dark" disabled={!allowed}>
          <Send size={17} />
          <span>
            {busy
              ? busyLabel
              : needsRecognition
                ? recognition
                  ? "确认题干并回答"
                  : "先识别截图题干"
                : "发送"}
          </span>
        </Button>
      </div>
      <p className="attachment-hint">
        附件仅用于本轮；追问时可点击历史消息中的“再次附加”。图片不自动入库。PDF
        ≤200MiB，DOCX ≤5MiB，TXT/MD ≤8MiB。
      </p>
    </form>
  );
}
