import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ImagePlus, ScanText, Search, X } from "lucide-react";
import { api } from "../api.js";
import { Button } from "./ui.jsx";
import { classifyChatFile, fileDataUrl } from "./chat-attachment-utils.js";
import { DocumentCitation } from "./document-citation.jsx";

// Recognition is a reviewable draft, never an implicit send or a tutor answer.
export const ScreenshotQuestion = forwardRef(function ScreenshotQuestion(
  { busy, documentId, question, keywords, onAdopt, onRunTool },
  ref,
) {
  const [image, setImage] = useState(null),
    [consent, setConsent] = useState(false);
  const [result, setResult] = useState(null),
    [stem, setStem] = useState(""),
    [terms, setTerms] = useState("");
  const [confirmed, setConfirmed] = useState(false),
    [error, setError] = useState("");
  const [progress, setProgress] = useState(""),
    [located, setLocated] = useState(null);
  const fileInput = useRef(null),
    lock = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (image?.preview) URL.revokeObjectURL(image.preview);
    },
    [image?.preview],
  );
  const add = (files) => {
    if (busy || lock.current || !files.length) return;
    try {
      if (files.length !== 1)
        throw new Error("每次识别一张截图；多题请分开截取。");
      const file = files[0];
      if (classifyChatFile(file).kind !== "image")
        throw new Error(
          "这里请上传 PNG、JPEG 或 WebP 截图；教材文件请在知识库入库。",
        );
      setImage({ file, preview: URL.createObjectURL(file) });
      setConsent(false);
      setResult(null);
      setConfirmed(false);
      setLocated(null);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  };
  useImperativeHandle(ref, () => ({ add }));
  const run = async (kind, operation) => {
    if (busy || lock.current || !onRunTool) return;
    lock.current = true;
    setProgress(kind);
    setError("");
    try {
      await onRunTool(kind, async (isCurrent) => {
        const active = () => mounted.current && isCurrent();
        await operation(active);
      });
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      lock.current = false;
      if (mounted.current) setProgress("");
    }
  };
  const recognize = () =>
    run("recognize", async (active) => {
      let attachment = image.attachment;
      if (!attachment) {
        const data = await fileDataUrl(image.file);
        if (!active()) return;
        attachment = await api("/chat-attachments", "POST", {
          kind: "image",
          filename: image.file.name,
          base64: data.split(",")[1],
        });
        if (!active()) return;
        setImage((current) => ({ ...current, attachment }));
      }
      const data = await api("/ai/recognize-question", "POST", {
        attachment_ids: [attachment.id],
        image_consent: true,
      });
      if (!active()) return;
      setResult(data);
      setStem(
        data.question +
          (data.diagram_notes
            ? "\n\n图形条件（请核对）：" + data.diagram_notes
            : ""),
      );
      setTerms(data.keywords.join(" "));
      setConfirmed(false);
      setLocated(null);
    });
  const locate = () =>
    run("locate", async (active) => {
      const q = stem.trim(),
        k = terms.trim();
      if (
        !confirmed ||
        !q ||
        q.length > 6000 ||
        q.includes("【看不清】") ||
        !documentId
      )
        throw new Error("请先完成题干校对，且总长度不超过 6000 字。");
      const data = await api("/knowledge/search", "POST", {
        question: k || q.slice(-1000),
        document_ids: [documentId],
        retrieval_mode: "single",
      });
      if (!active()) return;
      onAdopt(q, k);
      setLocated({ documentId, question: q, keywords: k, data });
    });
  const stale =
    located &&
    (located.documentId !== documentId ||
      located.question !== question ||
      located.keywords !== keywords ||
      stem.trim() !== located.question ||
      terms.trim() !== located.keywords);
  return (
    <section
      className="screenshot-intake"
      aria-label="截图识题与教材定位"
      onKeyDown={(e) => {
        if (
          e.key === "Enter" &&
          e.target.tagName !== "TEXTAREA" &&
          e.target.tagName !== "BUTTON"
        )
          e.preventDefault();
      }}
    >
      <div className="section-head">
        <strong>
          <ScanText size={17} /> 截图识题 → 校对 → 教材定位
        </strong>
        <span className="muted">不直接解题</span>
      </div>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept=".png,.jpg,.jpeg,.webp"
        aria-label="上传题目截图"
        disabled={busy}
        onChange={(e) => {
          add(Array.from(e.target.files || []));
          e.target.value = "";
        }}
      />
      <div className="screenshot-input-row">
        <Button
          type="button"
          disabled={busy}
          onClick={() => fileInput.current.click()}
        >
          <ImagePlus size={16} />
          选择题目截图
        </Button>
        <span className="fineprint">
          可拖到输入区，或在输入框 Ctrl+V；单张不超过 4MiB。
        </span>
      </div>
      {image && (
        <>
          <div className="screenshot-preview">
            <img src={image.preview} alt="待识别题目截图" />
            <span>{image.file.name}</span>
            <a href={image.preview} target="_blank" rel="noreferrer">
              查看原图
            </a>
            <button
              type="button"
              className="icon-button"
              aria-label="移除题目截图"
              disabled={busy}
              onClick={() => {
                setImage(null);
                setResult(null);
                setConsent(false);
                setLocated(null);
                setError("");
              }}
            >
              <X size={16} />
            </button>
          </div>
          <label className="screenshot-check">
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => setConsent(e.target.checked)}
            />
            我同意将此截图发送到已配置的 AI 接口识题（消耗一次 AI 请求）。
          </label>
          <Button type="button" disabled={busy || !consent} onClick={recognize}>
            <ScanText size={16} />
            {progress === "recognize" ? "正在识题…" : "识别题干和检索词"}
          </Button>
        </>
      )}
      {error && (
        <p className="error-panel" role="alert">
          {error} 原有学习目标仍保留。
        </p>
      )}
      {result && (
        <div className="recognition-review">
          <strong>
            {result.status === "not_a_question"
              ? "没有识别到完整题目"
              : result.status === "needs_review"
                ? "识别结果需核对，请确认后采用"
                : "识别完成 · 请先校对，尚未采用"}
          </strong>
          {result.uncertainties.length > 0 && (
            <ul className="recognition-warnings">
              {result.uncertainties.map((v, i) => (
                <li key={i}>{v}</li>
              ))}
            </ul>
          )}
          {result.diagram_notes && (
            <p>图形观察（请核对）：{result.diagram_notes}</p>
          )}
          {result.status !== "not_a_question" && (
            <>
              <label>
                识别题干（可修改）
                <textarea
                  aria-label="识别题干（可修改）"
                  rows={4}
                  maxLength={6000}
                  value={stem}
                  disabled={busy}
                  onChange={(e) => {
                    setStem(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <label>
                识别检索词（可修改）
                <input
                  aria-label="识别检索词（可修改）"
                  value={terms}
                  maxLength={300}
                  disabled={busy}
                  onChange={(e) => {
                    setTerms(e.target.value);
                    setConfirmed(false);
                  }}
                />
              </label>
              <p className="fineprint">
                题干含图形条件共 {stem.length}/6000 字；
                {stem.length > 6000
                  ? "请精简到 6000 字内后采用，识别内容不会被静默截断。"
                  : "请保留所有数字、单位与必要条件。"}
              </p>
              <label className="screenshot-check">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={busy}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                我已核对题干、数字、单位、公式及图形条件；不清晰处已补齐。
              </label>
              <Button
                type="button"
                disabled={
                  busy ||
                  !documentId ||
                  !confirmed ||
                  !stem.trim() ||
                  stem.length > 6000 ||
                  stem.includes("【看不清】")
                }
                onClick={locate}
              >
                <Search size={16} />
                {progress === "locate" ? "正在定位教材…" : "采用题干并检索本书"}
              </Button>
              {!documentId && (
                <p className="fineprint">
                  请先选择本轮教材；检索不会扩展到其他书。
                </p>
              )}
            </>
          )}
        </div>
      )}
      {located &&
        (stale ? (
          <p className="reader-note">
            题干、关键词或教材已变化，之前的定位结果已失效，请重新检索。
          </p>
        ) : (
          <div className="recognized-evidence" role="status">
            <strong>
              {located.data.sources.length
                ? `已定位 ${located.data.sources.length} 个教材片段`
                : "所选教材没有匹配片段"}
            </strong>
            <p className="fineprint">
              {located.data.sources.length
                ? "这是检索预览，不是引用准确性的自动认证。开始辅导时会重新检索并固定实际使用的教材版本。"
                : "题干已采用；请检查检索词或选择对应教材，不会编造出处。"}
            </p>
            {located.data.retrieval?.reason && (
              <p className="fineprint">{located.data.retrieval.reason}</p>
            )}
            {located.data.sources.map((s) => (
              <DocumentCitation
                key={s.chunk_id || `${s.doc_id}-${s.chunk}`}
                source={s}
              />
            ))}
          </div>
        ))}
    </section>
  );
});
