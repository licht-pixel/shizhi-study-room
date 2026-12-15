import { useState, useEffect } from "react";
import { NotebookPen, Plus, Trash2 } from "lucide-react";
import Markdown from "react-markdown";
import { displayDate } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Markup, Button, ActionForm, PageTitle } from "../components/ui.jsx";

export function Notes() {
  const { data, mutate, notify } = useApp();
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState(false);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    const prevent = (e) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const navigate = (e) => {
      if (dirty && !confirm("笔记尚未保存，确定离开当前页面吗？"))
        e.preventDefault();
    };
    window.addEventListener("beforeunload", prevent);
    window.addEventListener("study-before-navigate", navigate);
    return () => {
      window.removeEventListener("beforeunload", prevent);
      window.removeEventListener("study-before-navigate", navigate);
    };
  }, [dirty]);
  const select = (n) => {
    if (dirty && !confirm("当前修改尚未保存，仍然切换吗？")) return;
    setId(n?.id || "");
    setTitle(n?.title || "");
    setBody(n?.body || "");
    setDirty(false);
  };
  return (
    <>
      <PageTitle
        title="学习笔记"
        subtitle="把片刻的理解，沉淀成可以再次生长的知识。"
      >
        <Button onClick={() => select(null)}>
          <Plus size={16} /> 新笔记
        </Button>
      </PageTitle>
      <div className="editor-layout">
        <aside className="card note-list">
          {data.notes.map((n) => (
            <button
              key={n.id}
              className={id === n.id ? "selected" : ""}
              onClick={() => select(n)}
            >
              <NotebookPen size={17} />
              <div>
                <strong>{n.title}</strong>
                <small>{displayDate(n.updated_at)}</small>
              </div>
            </button>
          ))}
          {!data.notes.length && <p>保存第一篇笔记后，它会出现在这里。</p>}
        </aside>
        <section className="card note-editor">
          <ActionForm
            onSave={async () => {
              const result = await mutate(
                id ? `/notes/${id}` : "/notes",
                id ? "PATCH" : "POST",
                { title, body },
                true,
              );
              if (result.id) setId(result.id);
              setDirty(false);
              notify("笔记已保存");
            }}
          >
            <div className="section-head">
              <span className="tag">
                Markdown · {dirty ? "未保存" : "已同步"}
              </span>
              <div className="row">
                <Button type="button" onClick={() => setPreview(!preview)}>
                  {preview ? "编辑" : "预览"}
                </Button>
                <Button tone="dark" type="submit">
                  保存笔记
                </Button>
              </div>
            </div>
            <input
              className="note-title"
              aria-label="笔记标题"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setDirty(true);
              }}
              placeholder="给这篇笔记起个名字"
              required
              maxLength={120}
            />
            {preview ? (
              <Markup>{body || "*还没有内容*"}</Markup>
            ) : (
              <textarea
                className="note-body"
                aria-label="笔记正文"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setDirty(true);
                }}
                maxLength={100000}
                placeholder={
                  "# 今天的理解\n\n在这里写下你的想法，支持 Markdown…"
                }
              />
            )}
          </ActionForm>
          {id && (
            <button
              className="text-button danger"
              onClick={async () => {
                if (confirm("删除这篇笔记？")) {
                  await mutate(`/notes/${id}`, "DELETE");
                  setDirty(false);
                  setId("");
                  setTitle("");
                  setBody("");
                }
              }}
            >
              <Trash2 size={15} /> 删除笔记
            </button>
          )}
        </section>
      </div>
    </>
  );
}
