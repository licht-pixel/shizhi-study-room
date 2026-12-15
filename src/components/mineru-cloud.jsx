import { useEffect, useState } from "react";
import { Cloud, KeyRound, Upload } from "lucide-react";
import { api } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Field, ActionForm, Modal } from "./ui.jsx";

export function MineruSettings({ capabilities, error, onChanged }) {
  const { notify } = useApp();
  const [editing, setEditing] = useState(false);
  const [tokenDraft, setTokenDraft] = useState("");
  const closeTokenEditor = () => {
    setTokenDraft("");
    setEditing(false);
  };
  return (
    <section className="card mineru-settings" aria-label="MinerU 云端设置">
      <div className="section-head">
        <div className="row">
          <Cloud size={21} />
          <h2>MinerU 云端解析</h2>
        </div>
        <span className={`tag ${capabilities?.configured ? "green" : ""}`}>
          {error
            ? "配置读取失败"
            : capabilities
              ? capabilities.configured
                ? "Token 已配置"
                : "待配置 Token"
              : "读取配置中…"}
        </span>
      </div>
      <p>
        PDF 与扫描件统一使用官网云端 API，不运行本地
        MinerU，也不自动回退。请使用你自己的 MinerU Token。
      </p>
      <div className="row">
        <Button
          disabled={!capabilities}
          onClick={() => {
            setTokenDraft("");
            setEditing(true);
          }}
        >
          <KeyRound size={15} />
          {capabilities?.configured ? "更换 Token" : "配置 Token"}
        </Button>
        {capabilities?.configured && (
          <Button
            onClick={async () => {
              if (
                !confirm(
                  "移除本站保存的 MinerU Token？官网已接收的任务不会因此撤销。",
                )
              )
                return;
              try {
                await api("/mineru-settings", "DELETE");
                await onChanged();
                notify("已移除本站保存的 Token");
              } catch (e) {
                notify(e.message, true);
              }
            }}
          >
            移除 Token
          </Button>
        )}
        <a
          href="https://mineru.net/apiManage/docs"
          target="_blank"
          rel="noreferrer"
        >
          前往官网获取 Token ↗
        </a>
      </div>
      {error && (
        <p role="alert" className="job-error">
          {error}{" "}
          <button className="text-button" onClick={onChanged}>
            重新读取
          </button>
        </p>
      )}
      <p className="muted">
        Token
        按账号加密保存，不回显。已配置仅表示保存成功；有效性与额度以官网请求结果为准。
      </p>
      {editing && (
        <Modal title="配置 MinerU 云端 Token" close={closeTokenEditor}>
          <p>只保存在你当前账号下。请在此输入，不要把 Token 发到聊天里。</p>
          <ActionForm
            onSave={async (data, form) => {
              await api("/mineru-settings", "PUT", {
                token: data.mineruApiToken,
              });
              form.reset();
              closeTokenEditor();
              await onChanged();
              notify("MinerU Token 已加密保存");
            }}
          >
            <Field label="MinerU API Token">
              <input
                name="mineruApiToken"
                type="password"
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
                required
                minLength={10}
                maxLength={4096}
                autoComplete="new-password"
                spellCheck={false}
                placeholder="粘贴自己的 Token"
              />
            </Field>
            <Button tone="dark" type="submit">
              加密保存
            </Button>
          </ActionForm>
        </Modal>
      )}
    </section>
  );
}

function SplitChoice({ value, onChange }) {
  return (
    <Field label="PDF 拆分方式（上传前选择）">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        name="splitPolicy"
      >
        <option value="auto">
          自动拆分（推荐，每段不超过 200 页 / 200MB）
        </option>
        <option value="single">不拆分（仅限 200 页且 200MB 以内）</option>
      </select>
    </Field>
  );
}
function CloudConsent({ checked, onChange }) {
  return (
    <label className="cloud-consent">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        required
      />
      <span>
        我确认将此 PDF（含自动拆分的各段）发送至 MinerU
        官网云端，使用当前账号配置的 Token 解析。
      </span>
    </label>
  );
}
function TokenHint({ capabilities }) {
  return !capabilities ? (
    <p role="alert" className="job-error">
      请先等待云端配置读取完成。
    </p>
  ) : !capabilities.configured ? (
    <p role="alert" className="job-error">
      请先关闭此窗口，在“MinerU 云端解析”中配置自己的 Token。
    </p>
  ) : null;
}
function PlanPreview({ pages, bytes, splitPolicy }) {
  if (!pages) return null;
  const count = Math.ceil(pages / 200);
  return (
    <div className="split-preview" role="status">
      <strong>
        {pages} 页 ·{" "}
        {splitPolicy === "auto" ? `预计 ${count} 个云端分段` : "整份发送"}
      </strong>
      <p>
        {splitPolicy === "auto"
          ? `按原页顺序每 200 页分段；若某段超过 200MB，会进一步拆分。`
          : "后台会再次校验单文件页数和大小。"}{" "}
        最终合并为一份资料，引用保留原 PDF 页码。
      </p>
      {(pages > 1000 ||
        (splitPolicy === "single" && (pages > 200 || bytes > 200000000))) && (
        <p className="job-error">
          {pages > 1000
            ? "超过本站 1000 页上限，请先缩小文件。"
            : "超过官网单文件限制，请选择自动拆分。"}
        </p>
      )}
    </div>
  );
}

export function DocumentImport({
  capabilities,
  busy,
  transfer,
  onUpload,
  close,
  resumeJob = null,
}) {
  const [file, setFile] = useState(null),
    [split, setSplit] = useState(resumeJob?.split_policy || "auto"),
    [consent, setConsent] = useState(false);
  const [preview, setPreview] = useState({});
  const pdf = file ? /\.pdf$/i.test(file.name) : true;
  useEffect(() => {
    setConsent(false);
    if (!file || !/\.pdf$/i.test(file.name)) {
      setPreview({});
      return;
    }
    if (file.size > 200 * 1024 * 1024) {
      setPreview({ error: "PDF 超过本站 200MiB 上传上限。" });
      return;
    }
    setPreview({ loading: true });
    let active = true;
    const worker = new Worker(
      new URL("./pdf-inspect.worker.js", import.meta.url),
      { type: "module" },
    );
    const finish = (value) => {
      if (active) setPreview(value);
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(
      () => finish({ error: "读取页数超时，请重新选择或缩小 PDF。" }),
      60000,
    );
    worker.onmessage = ({ data }) => finish(data);
    worker.onerror = () => finish({ error: "读取页数失败，请重新选择文件。" });
    file
      .arrayBuffer()
      .then((bytes) => {
        if (active) worker.postMessage(bytes, [bytes]);
      })
      .catch(() => finish({ error: "文件读取失败，请重新选择。" }));
    return () => {
      active = false;
      clearTimeout(timer);
      worker.terminate();
    };
  }, [file]);
  const invalid =
    !file ||
    (pdf &&
      (!capabilities?.configured ||
        !consent ||
        !preview.pages ||
        preview.error ||
        preview.pages > 1000 ||
        (split === "single" &&
          (preview.pages > 200 || file.size > 200000000))));
  return (
    <Modal
      title={resumeJob ? "确认云端解析并续传" : "添加学习资料"}
      close={close}
    >
      <p>
        PDF / 扫描件：MinerU
        云端解析。自动拆分默认开启，上传前就能确认处理方式。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onUpload(file, resumeJob?.id, {
            splitPolicy: split,
            cloudConsent: pdf && consent,
          });
        }}
      >
        <fieldset disabled={busy}>
          <SplitChoice value={split} onChange={setSplit} />
          <Field
            label={
              resumeJob ? `选择原文件：${resumeJob.filename}` : "选择学习资料"
            }
          >
            <input
              required
              type="file"
              accept=".pdf,.txt,.md,.docx"
              onChange={(e) => setFile(e.target.files[0] || null)}
            />
          </Field>
          {pdf && (
            <>
              <TokenHint capabilities={capabilities} />
              {preview.loading && (
                <p role="status">
                  正在读取 PDF 页数（仅检查结构，不进行本地 OCR）…
                </p>
              )}
              {preview.error && (
                <p className="job-error" role="alert">
                  {preview.error}
                </p>
              )}
              <PlanPreview
                pages={preview.pages}
                bytes={file?.size || 0}
                splitPolicy={split}
              />
              <CloudConsent checked={consent} onChange={setConsent} />
            </>
          )}
          {!pdf && (
            <p className="muted">
              TXT / Markdown / DOCX 仅导入已有文字，不调用 MinerU，不消耗云端
              Token 额度。
            </p>
          )}
          <p className="muted">
            PDF 最大 200MiB / 1000 页；TXT/MD 8MiB、DOCX 5MiB。全库累计 200
            万字符、100 份资料、原件 500MiB；拆分不增加额度。
          </p>
          <Button tone="dark" type="submit" disabled={invalid}>
            <Upload size={16} />
            {pdf ? "上传并开始云端解析" : "上传并导入文字"}
          </Button>
        </fieldset>
      </form>
      {busy && (
        <p role="status">
          {transfer?.stage === "fingerprint"
            ? "正在校验文件…"
            : `正在上传 ${Math.floor(((transfer?.received || 0) / (transfer?.size || 1)) * 100)}%`}{" "}
          · 上传完成后可离开页面
        </p>
      )}
    </Modal>
  );
}

export function CloudRetry({ job, capabilities, onRetry, close }) {
  const [split, setSplit] = useState(job.split_policy || "auto"),
    [consent, setConsent] = useState(false);
  return (
    <Modal
      title={job.cloud_consent ? "继续云端任务" : "改用云端继续"}
      close={close}
    >
      <p>{job.filename}</p>
      <p>
        {job.cloud_consent
          ? "继续查询已有云端任务，复用已完成的云端分段；失败或过期的分段会重新提交。"
          : "这是旧的本地解析任务。原件与旧检查点保留；确认后将从原件开始云端解析，不混用旧本地 OCR 结果。"}
      </p>
      <ActionForm
        onSave={async () => {
          await onRetry(job.id, { splitPolicy: split, cloudConsent: consent });
          close();
        }}
      >
        <TokenHint capabilities={capabilities} />
        <SplitChoice value={split} onChange={setSplit} />
        <PlanPreview
          pages={job.pages_total}
          bytes={job.size}
          splitPolicy={split}
        />
        <CloudConsent checked={consent} onChange={setConsent} />
        <p className="muted">
          更改拆分方式可能重新生成分段。取消本站任务会停止上传与轮询，但官网已接收的解析可能继续执行。
        </p>
        <Button
          tone="dark"
          type="submit"
          disabled={
            !capabilities?.configured ||
            !consent ||
            (split === "single" &&
              (job.pages_total > 200 || job.size > 200000000))
          }
        >
          确认并继续
        </Button>
      </ActionForm>
    </Modal>
  );
}
