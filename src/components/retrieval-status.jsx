import { useEffect, useState } from "react";
import { api } from "../api.js";
export function RetrievalStatus() {
  const [status, setStatus] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true,
      pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const s = await api("/retrieval/status");
        if (active) {
          setStatus(s);
          setError("");
        }
      } catch (e) {
        if (active) setError(e.message);
      } finally {
        pending = false;
      }
    };
    load();
    const timer = setInterval(load, 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const jobs = status?.jobs || [],
    ready = jobs.filter((j) => j.status === "ready").length;
  return (
    <section className="card" aria-label="向量检索状态">
      <div className="section-head">
        <h2>知识库检索</h2>
        <span className="tag">
          {status?.enabled ? "语义 + 关键词混合检索" : "关键词检索"}
        </span>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !status ? (
        <p>正在读取检索状态…</p>
      ) : status.enabled ? (
        <>
          <p>
            PostgreSQL / pgvector：
            {status.database === "ready" ? "已连接" : "待连接"} · 向量就绪{" "}
            {ready} / {jobs.length} 份资料
          </p>
          <p className="muted">
            中文文本向量在本机生成，不消耗中转站 Embedding 额度，也不执行本地
            OCR。PDF 仍由 MinerU
            云端解析。向量未就绪时会明确标注使用关键词检索。
          </p>
          {status.error && (
            <p className="job-error" role="status">
              {status.error}
            </p>
          )}
        </>
      ) : (
        <p>向量服务尚未配置，本次仅提供关键词检索。</p>
      )}
    </section>
  );
}
