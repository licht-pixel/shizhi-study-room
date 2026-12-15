import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { api } from "../api.js";
import { StructuredPage } from "./document-blocks.jsx";
import { Modal, Button, Markup } from "./ui.jsx";
export function PartialResultViewer({ job, close }) {
  const available = (job.saved_ranges || []).flatMap((r) =>
    Array.from({ length: r.end - r.start + 1 }, (_, i) => r.start + i),
  );
  const [number, setNumber] = useState(available[0]),
    [page, setPage] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setPage(null);
    setError("");
    api(`/document-jobs/${job.id}/pages/${number}`)
      .then((p) => {
        if (active) setPage(p);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [job.id, number]);
  const index = available.indexOf(number);
  return (
    <Modal title={`已保存阶段成果 · ${job.filename}`} close={close}>
      <p role="status">
        已保存 {job.saved_pages} / {job.pages_total}{" "}
        {job.status === "ready"
          ? "页。完整教材已进入正式知识库。"
          : "页。这不是完整教材，尚未进入正式知识库；重试只复用当前版本已校验的完整图文分段。"}
      </p>
      <p className="muted">
        可查看原 PDF 页段：
        {job.saved_ranges.map((r) => `${r.start}–${r.end}`).join("、")}
      </p>
      <div className="source-toolbar">
        <Button
          aria-label="上一已保存页"
          disabled={index <= 0}
          onClick={() => setNumber(available[index - 1])}
        >
          <ChevronLeft size={16} />
        </Button>
        <label>
          原 PDF 第{" "}
          <select
            aria-label="已保存页码"
            value={number}
            onChange={(e) => setNumber(Number(e.target.value))}
          >
            {available.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>{" "}
          页
        </label>
        <Button
          aria-label="下一已保存页"
          disabled={index >= available.length - 1}
          onClick={() => setNumber(available[index + 1])}
        >
          <ChevronRight size={16} />
        </Button>
        <a className="button" href={`/api/document-jobs/${job.id}/partial.txt`}>
          <Download size={15} />
          导出已保存正文
        </a>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !page ? (
        <p>正在读取…</p>
      ) : (
        <div className="document-preview">
          <StructuredPage page={page} />
        </div>
      )}
    </Modal>
  );
}
