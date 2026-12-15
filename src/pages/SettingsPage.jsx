import { useState, useEffect } from "react";
import { Download, LoaderCircle, LockKeyhole, RefreshCw } from "lucide-react";
import { api } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Button, Field, ActionForm, PageTitle } from "../components/ui.jsx";
import { AI } from "./AI.jsx";
import { ModelPicker } from "../components/ModelPicker.jsx";

export function SettingsPage() {
  const { user, setUser, notify } = useApp();
  const [settings, setSettings] = useState(null);
  const [models, setModels] = useState([]);
  const [model, setModel] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connectionResult, setConnectionResult] = useState("");
  useEffect(() => {
    api("/ai/settings")
      .then((saved) => {
        setSettings(saved);
        setModel(saved.model || "");
        setContextWindow(saved.context_window_tokens || "");
      })
      .catch((e) => notify(e.message, true));
  }, []);
  return (
    <>
      <PageTitle title="个人设置" subtitle="你的空间，按你的习惯连接和使用。" />
      <div className="settings-grid">
        <section className="card">
          <div className="section-head">
            <h2>AI 连接</h2>
            <span className="tag">
              <LockKeyhole size={13} /> Key 仅保存在服务端
            </span>
          </div>
          {settings && (
            <ActionForm
              key={`${settings.base_url}-${settings.has_key}`}
              onSave={async (d) => {
                await api("/ai/settings", "PUT", d);
                const saved = await api("/ai/settings");
                if (saved.base_url !== settings.base_url || d.api_key)
                  setModels([]);
                setSettings(saved);
                setModel(saved.model || "");
                setContextWindow(saved.context_window_tokens || "");
                setConnectionResult("");
                notify("AI 配置已保存");
              }}
            >
              <Field label="中转站 API Base URL">
                <input
                  name="base_url"
                  type="url"
                  required
                  defaultValue={settings.base_url}
                  placeholder="https://你的中转站/v1"
                  maxLength={1500}
                />
              </Field>
              <p className="fineprint">
                填接口根地址，通常以 /v1 结尾；不锁定域名。公网接口仅允许
                HTTPS，修改地址需重新输入 Key。
              </p>
              <Field
                label={
                  settings.has_key
                    ? "API Key（已保存；留空保持原 Key）"
                    : "API Key"
                }
              >
                <input
                  name="api_key"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    settings.has_key ? "已加密保存，不回显" : "填写你自己的 Key"
                  }
                  maxLength={4000}
                />
              </Field>
              <Field label="接口协议">
                <select name="protocol" defaultValue={settings.protocol}>
                  <option value="chat">Chat Completions</option>
                  <option value="responses">Responses</option>
                </select>
              </Field>
              <ModelPicker
                models={models}
                value={model}
                onChange={(value) => {
                  setModel(value);
                  setContextWindow(value === settings.model ? settings.context_window_tokens || "" : "");
                }}
                detecting={detecting}
              />
              <Field label="模型支持的上下文窗口（tokens，可选）">
                <input
                  name="context_window_tokens"
                  type="number" min="16384" max="2000000" step="1"
                  value={contextWindow}
                  onChange={(event) => setContextWindow(event.target.value)}
                  placeholder="从模型服务商资料核对，例如 128000"
                />
              </Field>
              <p className="fineprint">
                当前单轮输入目标：约 {settings.context_input_target_tokens?.toLocaleString() || "8,000"} tokens。
                填写的窗口由你核对，模型列表和连接测试不会验证它；系统为输出及误差预留空间，单轮总输入（系统指令、题目、教材证据和本对话历史）最多约 100,000 tokens，历史占用剩余预算。
                未填写时仅使用较短的估算预算。超长旧消息滚动退出，不跨对话读取，也不保证模型能有效利用全部文本。
              </p>
              <div className="row wrap">
                <Button tone="dark" type="submit">
                  保存配置
                </Button>
                <Button
                  type="button"
                  disabled={detecting || testing || !settings.has_key}
                  onClick={async () => {
                    setDetecting(true);
                    setModels([]);
                    try {
                      const result = await api("/ai/models", "POST", {});
                      setModels(result.models);
                      notify(
                        `检测到 ${result.models.length} 个模型，请展开“检测到的模型”列表选择后保存`,
                      );
                    } catch (e) {
                      notify(e.message, true);
                    } finally {
                      setDetecting(false);
                    }
                  }}
                >
                  {detecting ? (
                    <LoaderCircle size={16} className="spin" />
                  ) : (
                    <RefreshCw size={16} />
                  )}{" "}
                  检测已保存地址的模型
                </Button>
                <Button
                  type="button"
                  disabled={testing || detecting || !settings.has_key}
                  onClick={async () => {
                    setTesting(true);
                    setConnectionResult("");
                    try {
                      const result = await api("/ai/test", "POST", {});
                      setConnectionResult(
                        `聊天连接成功：${result.model}（${result.protocol}），已收到模型文本。`,
                      );
                    } catch (e) {
                      setConnectionResult(e.message);
                    } finally {
                      setTesting(false);
                    }
                  }}
                >
                  {testing && <LoaderCircle size={16} className="spin" />}
                  {testing ? "正在测试聊天…" : "测试已保存的聊天连接"}
                </Button>
              </div>
              <p className="fineprint">
                检测模型不是使用 AI 的前置条件。可直接填写服务商支持的模型 ID
                并保存。
                聊天测试使用已保存配置，发送一句固定测试文本，可能产生少量 API
                费用，并计入 AI 用量；不发送笔记、资料或聊天记录。
              </p>
              {connectionResult && (
                <p className="fineprint" role="status">
                  {connectionResult}
                </p>
              )}
              {settings.has_key && (
                <button
                  type="button"
                  className="text-button danger footer-link"
                  onClick={async () => {
                    if (confirm("清除本账号的 AI 连接配置？")) {
                      try {
                        await api("/ai/settings", "DELETE");
                        setSettings(await api("/ai/settings"));
                        setModel("");
                        setContextWindow("");
                        setModels([]);
                        setConnectionResult("");
                      } catch (e) {
                        notify(e.message, true);
                      }
                    }
                  }}
                >
                  清除已保存 Key 和配置
                </button>
              )}
            </ActionForm>
          )}
          <p className="fineprint">
            AI
            请求和匹配到的知识片段会发送给你选择的中转站；本平台不控制该服务商的数据留存规则。
          </p>
        </section>
        <div>
          <section className="card">
            <h2>个人资料</h2>
            <ActionForm
              onSave={async (d) => {
                const result = await api("/profile", "PATCH", d);
                setUser(result.user);
                notify("个人资料已更新");
              }}
            >
              <Field label="昵称">
                <input
                  name="name"
                  required
                  defaultValue={user.name}
                  maxLength={40}
                />
              </Field>
              <Field label="登录邮箱">
                <input value={user.email} disabled />
              </Field>
              <details>
                <summary>修改密码</summary>
                <Field label="原密码">
                  <input
                    name="currentPassword"
                    type="password"
                    autoComplete="current-password"
                  />
                </Field>
                <Field label="新密码（至少 12 位）">
                  <input
                    name="newPassword"
                    type="password"
                    minLength={12}
                    maxLength={128}
                    autoComplete="new-password"
                  />
                </Field>
              </details>
              <Button type="submit">保存个人资料</Button>
            </ActionForm>
          </section>
          <section className="card">
            <h2>数据归属与记录</h2>
            <p>
              学习数据存放在此平台部署者的数据库中，不连接旧平台或 Base44 云端。
            </p>
            <p>
              管理员可查看注册、登录、计划标题、打卡次数、专注时长及 AI
              用量；后台不提供私人笔记、资料正文、对话正文或 Key
              查看功能。服务器维护者仍有数据库访问能力。
            </p>
            <a className="button" href="/api/export" download>
              <Download size={16} /> 导出我的数据
            </a>
          </section>
        </div>
      </div>
    </>
  );
}
