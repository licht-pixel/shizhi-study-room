import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { normalizeMathDelimiters } from "./math-text.js";
import { exportableKnowledgeCard, KNOWLEDGE_CARD_SECTIONS, KNOWLEDGE_CARD_TEMPLATE_VERSION } from "./knowledge-card-template.js";

const styles = `
:root { color-scheme: light; font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; color: #28362c; background: #f2f1ea; }
* { box-sizing: border-box; }
body { max-width: 900px; margin: 0 auto; padding: 32px 20px 60px; line-height: 1.8; overflow-wrap: anywhere; }
h1,h2,h3,p { margin-top: 0; }
h1 { font-size: 28px; line-height: 1.4; margin-bottom: 12px; }
h2 { font-size: 21px; margin-bottom: 8px; }
h3 { font-size: 15px; margin-bottom: 5px; color: #365742; }
p { margin-bottom: 10px; }
header { margin-bottom: 24px; }
.eyebrow { color: #586954; font-size: 12px; letter-spacing: 2px; margin-bottom: 8px; }
.meta,.note { font-size: 12px; color: #596257; }
.instructions { background: #e3eadc; border-left: 3px solid #58724e; padding: 12px 16px; font-size: 14px; }
.context { padding: 18px; background: white; border: 1px solid #d8ded0; border-radius: 10px; margin-bottom: 24px; }
.card { background: #fffef9; border: 1px solid #d2d9c9; border-radius: 14px; padding: 26px; margin: 24px 0; }
.front { border: 1px solid #c7d5bf; background: #eff3e7; padding: 18px; margin: 16px 0; border-radius: 8px; }
.front h3 { font-size: 16px; }
.write-line { min-height: 36px; border-bottom: 1px dashed #a4b19b; padding-top: 8px; font-size: 13px; }
.reveal { width: 18px; height: 18px; margin: 8px 9px 8px 0; accent-color: #476437; vertical-align: middle; }
.reveal-label { cursor: pointer; font-size: 14px; font-weight: 600; }
.answer { display: none; padding-top: 18px; }
.reveal:checked ~ .answer { display: block; }
.explanation { margin: 0 0 18px; padding-bottom: 14px; border-bottom: 1px solid #e1e5da; }
.markdown p:last-child { margin-bottom: 0; }
.markdown ul { padding-left: 22px; margin: 6px 0; }
.markdown pre { white-space: pre-wrap; background: #f1f1ea; padding: 10px; border-radius: 5px; }
.markdown code { font-family: Consolas, monospace; }
.markdown math[display="block"] { display: block; padding: 10px 0; max-width: 100%; overflow-x: auto; }
.markdown img { display: none; }
.markdown table, .review-table { border-collapse: collapse; width: 100%; font-size: 12px; }
th,td { border: 1px solid #cdd5c5; text-align: left; padding: 8px; vertical-align: top; }
.review-table td { height: 40px; }
.sources { margin-top: 22px; }
.source { margin: 10px 0 16px; }
.source-text { margin: 6px 0; padding: 10px 12px; border-left: 3px solid #c4ceb9; background: #f3f4ed; white-space: pre-wrap; font: inherit; font-size: 13px; }
.review { margin-top: 22px; }
.review-table { margin-top: 18px; }
footer { margin-top: 28px; font-size: 12px; color: #67725e; }
@media (max-width: 600px) { body { padding: 18px 12px; } .card { padding: 18px 14px; } h1 { font-size: 24px; } }
@page { size: A4; margin: 16mm; }
@media print {
  :root { background: white; color: #111; }
  body { max-width: none; margin: 0; padding: 0; font-size: 11pt; }
  .screen-only,.reveal,.reveal-label { display: none !important; }
  .answer { display: block !important; }
  .card { border-radius: 0; margin: 0; padding: 10px 0; border: 0; break-before: page; }
  .card:first-of-type { break-before: auto; }
  h2,h3 { break-after: avoid; }
  .front,.review-table tr { break-inside: avoid; }
  .source-text { white-space: pre-wrap; }
  .markdown math[display="block"] { overflow: visible; }
}
`;

function CardMarkup({ children }) {
  return <div className="markdown"><Markdown
    remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={[[rehypeKatex, { output: "mathml", trust: false, strict: "ignore", throwOnError: false, maxExpand: 1000, maxSize: 30 }]]}
    components={{
      a: ({ children: label }) => <span>{label}</span>,
      img: ({ alt }) => <span>[图片：{alt || "原图未打包"}]</span>,
    }}
  >{normalizeMathDelimiters(children)}</Markdown></div>;
}

function ReviewRecord() {
  return <section className="review">
    <h3>我的复述与复习记录</h3>
    <p className="note">写在打印纸上，或使用 Markdown 导出文件编辑；本 HTML 不自动保存填写记录。</p>
    <div className="write-line">不看讲解，用自己的话复述：</div>
    <div className="write-line">我仍容易混淆的地方：</div>
    <div className="write-line">下次想再试的一道题：</div>
    <table className="review-table">
      <thead><tr><th>复习日期</th><th>看讲解前的自测<br />能说清 / 有遗漏 / 需重学</th><th>本次发现的问题</th><th>下次复习日期</th></tr></thead>
      <tbody>{[0, 1, 2].map((row) => <tr key={row}><td>　</td><td>　</td><td>　</td><td>　</td></tr>)}</tbody>
    </table>
  </section>;
}

export function knowledgeCardsHtml(cards, { goal = "" } = {}) {
  const normalized = cards.map(exportableKnowledgeCard);
  if (!normalized.length) throw new Error("还没有可导出的知识卡片。先在对话中针对知识点求助。");
  const title = normalized.length === 1 ? `${normalized[0].title} · 知识复习卡` : `知识复习卡 · ${normalized.length} 张`;
  return "<!doctype html>\n" + renderToStaticMarkup(<html lang="zh-CN">
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta httpEquiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; font-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'" />
      <meta name="referrer" content="no-referrer" />
      <title>{title}</title>
      <style dangerouslySetInnerHTML={{ __html: styles }} />
    </head>
    <body>
      <header>
        <p className="eyebrow">数媒自习室 · KNOWLEDGE REVIEW</p>
        <h1>把知识点，留给下一次自己。</h1>
        <p className="meta">知识点复习卡 · {normalized.length} 张 · 模板 {KNOWLEDGE_CARD_TEMPLATE_VERSION}</p>
        <div className="instructions">先尝试回答卡片正面的回忆问题，再展开讲解核对。最后用自己的话复述，记下还容易混淆的地方。</div>
        <p className="note screen-only">离线文件，无需登录。打印 / 保存为 PDF：按 Ctrl+P（Mac 为 ⌘P）；打印时自动包含全部讲解和教材摘录。</p>
      </header>
      {typeof goal === "string" && goal.trim() && <section className="context"><h2>原题 / 学习目标</h2><CardMarkup>{goal}</CardMarkup></section>}
      <main>{normalized.map((card, index) => <article className="card" key={index}>
        <p className="eyebrow">CARD {String(index + 1).padStart(2, "0")}</p>
        <h2>{card.title}</h2>
        {card.created_at && <p className="meta">生成时间：{card.created_at}</p>}
        {card.conversation_title && <p className="meta">来源对话：{card.conversation_title}</p>}
        {card.original_goal && <section className="context"><h3>本卡原题 / 学习目标</h3><CardMarkup>{card.original_goal}</CardMarkup></section>}
        <section className="front">
          <h3>正面 · 先回忆</h3>
          <CardMarkup>{card.quick_check || "请用自己的话说清这个知识点，并举一个例子。"}</CardMarkup>
          <div className="write-line">我的回答：</div>
        </section>
        <input className="reveal" type="checkbox" id={`reveal-${index}`} aria-controls={`answer-${index}`} />
        <label className="reveal-label" htmlFor={`reveal-${index}`}>展开讲解 · 核对我的理解</label>
        <div className="answer" id={`answer-${index}`}>
          <h3>背面 · 再核对讲解</h3>
          {KNOWLEDGE_CARD_SECTIONS.map(({ key, label }) => <section className="explanation" key={key}>
            <h3>{label}</h3>
            {key === "key_points" ? (card[key].length
              ? <ul>{card[key].map((point, n) => <li key={n}><CardMarkup>{point}</CardMarkup></li>)}</ul>
              : <p>（未记录，可自行补充）</p>)
              : <CardMarkup>{card[key] || "（未记录，可自行补充）"}</CardMarkup>}
          </section>)}
          <section className="sources">
            <h3>教材原文与版本</h3>
            {card.sources.length ? card.sources.map((source, n) => <section className="source" key={n}>
              <strong>{source.index ? `[${source.index}] ` : ""}{source.title}</strong>
              <div className="meta">版本 {source.edition_id} · {source.page ? `原文第 ${source.page} 页` : "未分页 / 页码未记录"}</div>
              <pre className="source-text">{source.content}</pre>
            </section>) : <p>未记录教材来源。不要把此卡当作已有教材依据。</p>}
          </section>
        </div>
        <ReviewRecord />
      </article>)}</main>
      <footer>
        <p>此文件仅包含已显示的卡片、原题 / 学习目标及卡片引用的原文摘录，不包含完整教材、登录凭据或后台解答。导出和复习不改变辅导进度，也不代表已经掌握。</p>
        <p>分享前请检查个人题目和资料内容。教材摘录可离线阅读，原图未打包；公式使用浏览器内置 MathML 显示。</p>
      </footer>
    </body>
  </html>);
}
