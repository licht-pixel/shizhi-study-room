import { useState } from "react";
import { Download, FileText } from "lucide-react";
import { Button } from "./ui.jsx";
import {
  KNOWLEDGE_CARD_SECTIONS,
  downloadKnowledgeCardFile,
  exportableKnowledgeCard,
  knowledgeCardBlankTemplate,
  knowledgeCardFilename,
  knowledgeCardsMarkdown,
} from "./knowledge-card-template.js";

export function KnowledgeCardExportActions({ cards, goal = "", single = false }) {
  const [format, setFormat] = useState("html");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const count = cards?.length || 0;
  async function exportCards() {
    if (!count || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      // Snapshot just the visible card fields before loading the optional renderer.
      const snapshot = cards.map(exportableKnowledgeCard);
      const options = { goal };
      const contents = format === "markdown"
        ? knowledgeCardsMarkdown(snapshot, options)
        : (await import("./knowledge-card-export.jsx")).knowledgeCardsHtml(snapshot, options);
      downloadKnowledgeCardFile(contents, knowledgeCardFilename(snapshot, format), format === "markdown" ? "text/markdown" : "text/html");
      setNotice(format === "markdown"
        ? "已发起 Markdown 下载，可编辑复述与复习记录。"
        : "已发起 HTML 下载。打开文件可离线回忆；按 Ctrl+P / ⌘P 可打印或保存为 PDF。");
    } catch (e) {
      setError(e?.message || "导出未完成，请重试。");
    } finally {
      setBusy(false);
    }
  }
  return <div className="knowledge-card-export">
    <div className="knowledge-card-export-actions">
      <label>导出格式
        <select aria-label={single ? "本张卡片导出格式" : "全部卡片导出格式"} value={format} disabled={busy} onChange={(event) => setFormat(event.target.value)}>
          <option value="html">离线复习卡（HTML / 可打印 PDF）</option>
          <option value="markdown">可编辑笔记（Markdown）</option>
        </select>
      </label>
      <Button type="button" tone="subtle" disabled={busy || !count} onClick={exportCards}>
        <Download size={15} />{busy ? "正在整理…" : single ? "导出本张" : `导出全部（${count}）`}
      </Button>
    </div>
    {notice && <p className="fineprint" role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

export function KnowledgeCardTemplate() {
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  function downloadTemplate() {
    setNotice("");
    setError("");
    try {
      downloadKnowledgeCardFile(knowledgeCardBlankTemplate(), "知识复习卡-空白模板.md", "text/markdown");
      setNotice("已发起空白 Markdown 模板下载，可自行填写并保存。");
    } catch (e) {
      setError(e?.message || "模板下载未完成，请重试。");
    }
  }
  return <div className="knowledge-card-template">
    <details>
      <summary>查看复习卡模板 · 先回忆，再核对</summary>
      <p className="fineprint">正面只放知识点名称和自测问题；背面保留七栏讲解、原题联系与教材出处。另留个人复述、易忘点和复习日期，不把“看过”当作“掌握”。</p>
      <ol>{KNOWLEDGE_CARD_SECTIONS.map(({ key, label, hint }) => <li key={key}><strong>{label}</strong>：{hint}</li>)}</ol>
      <p className="fineprint">离线 HTML 默认收起讲解，打印时自动展开。要填写复习记录，可编辑 Markdown 或在打印纸上记录；HTML 不自动保存填写内容。</p>
    </details>
    <Button type="button" tone="subtle" onClick={downloadTemplate}><FileText size={15} />下载空白模板</Button>
    {notice && <p className="fineprint" role="status">{notice}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}
