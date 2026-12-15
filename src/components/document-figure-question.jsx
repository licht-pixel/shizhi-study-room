import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Markup, Button } from "./ui.jsx";
export function FigureQuestion({ doc, page, block, close }) {
  const [question, setQuestion] = useState(
      "请解释这张图，并说明它与本页正文的关系。",
    ),
    [consent, setConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [answer, setAnswer] = useState(null),
    [settings, setSettings] = useState(null);
  useEffect(() => {
    let active = true;
    api("/ai/settings")
      .then((x) => {
        if (active) setSettings(x);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="figure-question card" aria-label="看图问答">
      <div className="section-head">
        <h3>仅就所选图片提问</h3>
        <Button onClick={close}>收起</Button>
      </div>
      <img
        className="selected-figure"
        src={block.asset_url}
        alt="本次问答的唯一图片"
      />
      <p className="muted">
        {doc.title} ·{" "}
        {page.page_number > 0
          ? `原 PDF 第 ${page.page_number} 页`
          : "Word / 文本流"}{" "}
        · 图文版本 {page.edition_id?.slice(0, 8)}
      </p>
      <p>
        将发送这张图片和相邻正文，不上传整本书。普通正文检索不会自动发送图片。
      </p>
      <p className="muted">
        当前模型：{settings?.model || "未配置"}
        。需要支持图像输入；文本向量模型不用于看图。图片中细小符号请与原文核对。
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            setAnswer(
              await api("/ai/chat", "POST", {
                mode: "figure",
                question,
                imageConsent: consent,
                visionConfirmed: consent,
                figure: {
                  doc_id: doc.id,
                  edition_id: page.edition_id,
                  page_number: page.page_number,
                  asset_id: block.asset_id,
                },
              }),
            );
          } catch (e) {
            setError(
              e.message +
                " 若接口不接受图片，请在设置中选择支持图像输入的模型。",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field">
          <span>关于这张图的问题</span>
          <textarea
            aria-label="关于这张图的问题"
            value={question}
            maxLength={6000}
            required
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <label className="reader-consent">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          我已配置支持图像输入的模型，并同意将所选图片及相邻正文发送到我的 AI
          接口。
        </label>
        <Button
          tone="dark"
          disabled={busy || !consent || !settings?.has_key || !settings?.model}
        >
          {busy ? "正在解释图片…" : "发送看图问题"}
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {answer && (
        <div className="figure-answer">
          <Markup>{answer.content}</Markup>
          <p className="muted">
            [1] {doc.title} ·{" "}
            {page.page_number > 0
              ? `原 PDF 第 ${page.page_number} 页`
              : "文档流"}{" "}
            · 版本 {page.edition_id?.slice(0, 8)}（回答保留在 AI 会话中）
          </p>
        </div>
      )}
    </section>
  );
}
