import { useState } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { api } from "../api.js";
import { Logo, Button, Field, ActionForm } from "../components/ui.jsx";
import { AI } from "./AI.jsx";

export function Auth({ session, onAuthenticated }) {
  const [mode, setMode] = useState(session.initialized ? "login" : "setup");
  const setup = mode === "setup";
  const register = mode === "register";
  return (
    <div className="auth-screen">
      <div className="auth-story">
        <Logo />
        <div>
          <span className="eyebrow">A QUIET SPACE. A BRIGHTER YOU.</span>
          <h1>
            把时间，
            <br />
            留给正在成长的你。
          </h1>
          <p>
            从一个目标，到一次专注，
            <br />
            再到真正属于自己的知识。
          </p>
          <div className="auth-pills">
            <span>独立学习空间</span>
            <span>私有知识检索</span>
            <span>自选 AI 模型</span>
          </div>
        </div>
        <small>数媒自习室 · 从每一个小小的开始出发</small>
      </div>
      <section className="card auth-card">
        <span className="tag">
          <LockKeyhole size={13} />{" "}
          {setup ? "首次初始化 · 独立数据库" : "欢迎回到你的学习空间"}
        </span>
        <h2>
          {setup
            ? "创建你的管理员账号"
            : register
              ? "开启新的学习旅程"
              : "很高兴，再次见到你"}
        </h2>
        <p>
          {setup
            ? "这是全新的工程，不使用旧平台账号或数据。"
            : register
              ? "每个人，都有自己的学习节奏。"
              : "登录，接着上次的进步继续。"}
        </p>
        <ActionForm
          onSave={async (d) => {
            const response = await api(`/${mode}`, "POST", {
              ...d,
              consent: d.consent === "on",
            });
            onAuthenticated(response.user);
          }}
          key={mode}
        >
          {setup && (
            <Field label="本机初始化口令">
              <input
                name="setupToken"
                type="password"
                required
                autoComplete="off"
                placeholder="在项目目录运行 npm run setup 获取"
              />
            </Field>
          )}
          {(setup || register) && (
            <Field label="你的昵称">
              <input
                name="name"
                required
                autoComplete="nickname"
                maxLength={40}
              />
            </Field>
          )}
          <Field label="邮箱">
            <input
              name="email"
              type="email"
              required
              autoComplete="username"
              placeholder="you@example.com"
            />
          </Field>
          <Field label={mode === "login" ? "密码" : "密码（至少 12 位）"}>
            <input
              name="password"
              type="password"
              required
              minLength={mode === "login" ? 1 : 12}
              maxLength={128}
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
            />
          </Field>
          {(setup || register) && (
            <label className="consent">
              <input name="consent" type="checkbox" required />
              <span>
                我知晓：平台会记录账号、登录、计划、打卡、专注时长和 AI
                用量供管理员查看。私人正文不在管理界面展示，但部署者有数据库维护权限。
              </span>
            </label>
          )}
          <Button tone="dark" type="submit">
            {setup
              ? "初始化并进入自习室"
              : register
                ? "注册并进入"
                : "登录自习室"}
            <ArrowRight size={16} />
          </Button>
        </ActionForm>
        {!setup && session.registrationOpen && (
          <button
            className="text-button footer-link"
            onClick={() => setMode(register ? "login" : "register")}
          >
            {register ? "已经有账号？返回登录" : "第一次来？创建自己的账号"}
          </button>
        )}
        <p className="fineprint">
          <a href="/licenses.html">
            第三方组件与许可 · PDF 使用 MinerU 云端解析
          </a>
        </p>
        <p className="fineprint">
          登录信息仅用于此独立部署。邮箱当前作为账号标识，不发送验证码，也未接入邮件找回。
        </p>
      </section>
    </div>
  );
}
