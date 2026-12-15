import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  RefreshCw,
} from "lucide-react";
import { api } from "../api.js";
import { Button, Modal, Markup } from "./ui.jsx";

const stateNames = {
  disabled: "未启用向量服务",
  queued: "等待建立向量",
  indexing: "正在建立向量",
  ready: "向量索引已就绪",
  failed: "索引失败 · 已保存向量仍可查看",
};

export function vectorExport(data, chunk, vector) {
  return JSON.stringify(
    {
      document_id: data.document.id,
      document_title: data.document.title,
      edition_id: data.document.edition_id,
      model_id: data.model_id,
      dimensions: data.dimensions,
      chunk_id: chunk.chunk_id,
      chunk_number: chunk.ordinal + 1,
      page: chunk.page,
      content: chunk.content,
      content_hash: chunk.content_hash,
      window_number: vector.window_no + 1,
      values: vector.values,
    },
    null,
    2,
  );
}

export function VectorText({ content, preview = false }) {
  return (
    <div className={preview ? "vector-chunk-preview" : "vector-content"}>
      <Markup links={!preview}>{content}</Markup>
    </div>
  );
}

export function VectorValues({ values }) {
  const maximum = Math.max(...values.map(Math.abs));
  const lines = [];
  for (let i = 0; i < values.length; i += 8)
    lines.push(values.slice(i, i + 8).join(", "));
  return (
    <>
      <h3>完整向量 · {values.length} 维</h3>
      <pre
        className="vector-values"
        tabIndex={0}
        aria-label={`完整 ${values.length} 维向量数值`}
      >
        [{lines.join(",\n ")}]
      </pre>
      <p className="vector-caption">
        这里展示数据库中已保存的全部数值，没有用示例替代或省略维度。
      </p>
      <details className="vector-distribution">
        <summary>查看逐维分布图 · {values.length} 维</summary>
        <div
          className="vector-map"
          role="img"
          aria-label={`${values.length} 维向量分布，逐维数值见上方完整数组`}
        >
          {values.map((value, index) => (
            <span
              key={index}
              title={`第 ${index + 1} 维：${value}`}
              style={{
                backgroundColor: `rgba(${value < 0 ? "119, 88, 148" : "69, 112, 84"}, ${0.14 + (maximum ? Math.abs(value) / maximum : 0) * 0.86})`,
              }}
            />
          ))}
        </div>
        <p className="vector-caption">
          从左到右、从上到下为第 1–{values.length}{" "}
          维；绿为正、紫为负，颜色越深绝对值越大。各维没有预设的“主题名称”。
        </p>
      </details>
    </>
  );
}
export function DocumentVectors({ doc, close }) {
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const [windowIndex, setWindowIndex] = useState(0);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setData(null);
    setFeedback("");
    api(`/knowledge/${encodeURIComponent(doc.id)}/vectors?page=${page}&limit=5`)
      .then((result) => {
        if (!active) return;
        setData(result);
        setSelected(0);
        setWindowIndex(0);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [doc.id, page, reload]);
  const chunk = data?.items[selected];
  const vector = chunk?.vectors[windowIndex];
  const choose = (index) => {
    setSelected(index);
    setWindowIndex(0);
    setFeedback("");
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([vectorExport(data, chunk, vector)], {
        type: "application/json;charset=utf-8",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `vector-chunk-${chunk.ordinal + 1}-window-${vector.window_no + 1}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <Modal title="书籍向量" close={close} className="vector-inspector">
      <div className="vector-heading">
        <div>
          <h3>{doc.title}</h3>
          <p>
            一本书 → 多个文本片段 →
            每个片段的一条或多条向量。这里查看的是实际保存的文本向量，不是整本书的单个向量，也不是图片向量。
          </p>
        </div>
        <Button disabled={loading} onClick={() => setReload((n) => n + 1)}>
          <RefreshCw size={15} /> 刷新向量
        </Button>
      </div>
      {loading && <p role="status">正在读取已保存的向量…</p>}
      {error && (
        <div className="vector-empty" role="alert">
          <strong>向量读取未完成</strong>
          <p>{error}</p>
        </div>
      )}
      {data && (
        <>
          <div className="vector-summary">
            <div className="vector-model">
              <span>文本向量模型</span>
              <strong>{data.model_id || "未配置"}</strong>
            </div>
            <div>
              <span>每条向量</span>
              <strong>{data.dimensions ? `${data.dimensions} 维` : "—"}</strong>
            </div>
            <div>
              <span>全书文本片段</span>
              <strong>{data.total_chunks.toLocaleString()}</strong>
            </div>
            <div>
              <span>本页已保存向量</span>
              <strong>{data.vectors_on_page.toLocaleString()} 条</strong>
            </div>
          </div>
          <div className="row wrap vector-state">
            <span className={`tag ${data.status === "ready" ? "green" : ""}`}>
              {stateNames[data.status] || "等待建立向量"}
            </span>
            <small>只读查看 · 不重新计算 · 不调用外部模型</small>
          </div>
          {!data.enabled ? (
            <div className="vector-empty">
              <strong>这本书暂时仅使用关键词检索</strong>
              <p>当前未启用文本向量服务，没有可展示的向量数值。</p>
            </div>
          ) : !data.items.length ? (
            <div className="vector-empty">
              <strong>还没有文本片段</strong>
              <p>资料解析和片段索引完成后，再来查看对应向量。</p>
            </div>
          ) : (
            <>
              <div className="vector-workbench">
                <nav className="vector-chunks" aria-label="选择文本片段">
                  {data.items.map((item, index) => (
                    <button
                      key={item.chunk_id}
                      className={index === selected ? "selected" : ""}
                      aria-pressed={index === selected}
                      onClick={() => choose(index)}
                    >
                      <strong>
                        片段 {item.ordinal + 1}
                        <span>
                          {item.vectors.length
                            ? `${item.vectors.length} 条向量`
                            : "待生成"}
                        </span>
                      </strong>
                      <small>
                        {item.page ? `原文第 ${item.page} 页` : "无固定页码"}
                      </small>
                      <VectorText content={item.content} preview />
                    </button>
                  ))}
                </nav>
                {chunk && (
                  <section className="vector-detail" aria-label="片段向量详情">
                    <h3>片段 {chunk.ordinal + 1} · 对应正文</h3>
                    <VectorText content={chunk.content} />
                    <p className="vector-caption">
                      长片段会按 token
                      窗口拆分，多个窗口分别有自己的向量；上方是整个片段的正文。
                    </p>
                    {vector ? (
                      <>
                        <div className="vector-toolbar">
                          <label>
                            向量窗口{" "}
                            <select
                              aria-label="选择向量窗口"
                              value={windowIndex}
                              onChange={(e) => {
                                setWindowIndex(Number(e.target.value));
                                setFeedback("");
                              }}
                            >
                              {chunk.vectors.map((v, index) => (
                                <option key={v.window_no} value={index}>
                                  窗口 {v.window_no + 1} /{" "}
                                  {chunk.vectors.length}
                                </option>
                              ))}
                            </select>
                          </label>
                          <div className="row wrap">
                            <button
                              className="text-button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(
                                    vectorExport(data, chunk, vector),
                                  );
                                  setFeedback("已复制完整向量及对应片段信息。");
                                } catch {
                                  setFeedback(
                                    "复制未成功，可选中完整数值，或下载 JSON。",
                                  );
                                }
                              }}
                            >
                              <Copy size={14} /> 复制 JSON
                            </button>
                            <button className="text-button" onClick={download}>
                              <Download size={14} /> 下载 JSON
                            </button>
                          </div>
                        </div>
                        {feedback && (
                          <p role="status" className="vector-caption">
                            {feedback}
                          </p>
                        )}
                        <VectorValues values={vector.values} />
                      </>
                    ) : (
                      <div className="vector-empty">
                        <strong>这个片段尚无匹配当前正文的已存向量</strong>
                        <p>
                          {data.status === "failed"
                            ? "本书的向量索引任务失败，可关闭面板后点击“重试向量索引”。"
                            : data.status === "ready"
                              ? "索引记录与实际保存结果不一致；未展示旧正文或其他模型的向量。"
                              : "向量生成中或等待建立，稍后点击“刷新向量”查看；不会用示例数值填充。"}
                        </p>
                      </div>
                    )}
                  </section>
                )}
              </div>
              <div className="vector-pagination">
                <Button
                  disabled={data.page <= 1}
                  onClick={() => setPage(data.page - 1)}
                >
                  <ChevronLeft size={16} /> 上一页片段
                </Button>
                <form
                  key={data.page}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const value = Number(
                      new FormData(e.currentTarget).get("page"),
                    );
                    if (
                      Number.isSafeInteger(value) &&
                      value >= 1 &&
                      value <= data.total_pages
                    )
                      setPage(value);
                  }}
                >
                  <label>
                    第{" "}
                    <input
                      aria-label="片段列表页码"
                      name="page"
                      type="number"
                      min={1}
                      max={data.total_pages}
                      defaultValue={data.page}
                      required
                    />{" "}
                    / {data.total_pages} 页
                  </label>
                  <button className="text-button" type="submit">
                    跳转
                  </button>
                </form>
                <Button
                  disabled={data.page >= data.total_pages}
                  onClick={() => setPage(data.page + 1)}
                >
                  下一页片段 <ChevronRight size={16} />
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
