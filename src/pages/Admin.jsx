import { useState, useEffect } from "react";
import { Target, Shield } from "lucide-react";
import { api, displayDate } from "../api.js";
import { useApp } from "../state/AppContext.jsx";
import { Empty, Button, PageTitle } from "../components/ui.jsx";
import { AI } from "./AI.jsx";

export function Admin() {
  const { notify, user } = useApp();
  const [report, setReport] = useState(null);
  const [page, setPage] = useState(0);
  const refresh = () => api(`/admin?page=${page}`).then(setReport);
  useEffect(() => {
    refresh().catch((e) => notify(e.message, true));
  }, [page]);
  if (user.role !== "admin") return <Empty title="该页面仅供管理员访问" />;
  return (
    <>
      <PageTitle
        title="平台管理"
        subtitle="账号与运行记录，仅管理员可见；不读取用户的私人内容。"
      />
      {!report ? (
        <p role="status">读取平台记录…</p>
      ) : (
        <>
          <div className="info-strip">
            <Shield size={20} />
            <p>
              当前有 {report.total}{" "}
              个独立账号。下面是本平台的真实记录，不包含旧站用户；普通用户的接口请求也会被服务端拒绝。
            </p>
          </div>
          <section className="card table-card">
            <h2>账号概况</h2>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      "用户 / 邮箱",
                      "身份",
                      "目标",
                      "完成任务",
                      "打卡",
                      "专注分钟",
                      "AI 请求",
                      "操作",
                    ].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <strong>{u.name}</strong>
                        <small>{u.email}</small>
                      </td>
                      <td>{u.role === "admin" ? "管理员" : "普通用户"}</td>
                      <td>{u.plans}</td>
                      <td>{u.completed_tasks}</td>
                      <td>{u.checkins}</td>
                      <td>{Math.floor(u.focus_seconds / 60)}</td>
                      <td>{u.ai_calls}</td>
                      <td>
                        {u.id === user.id ? (
                          "当前账号"
                        ) : (
                          <Button
                            onClick={async () => {
                              try {
                                await api(`/admin/users/${u.id}`, "PATCH", {
                                  disabled: !u.disabled,
                                });
                                await refresh();
                              } catch (e) {
                                notify(e.message, true);
                              }
                            }}
                          >
                            {u.disabled ? "启用" : "停用"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row footer-link">
              <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
                上一页
              </Button>
              <span>第 {page + 1} 页</span>
              <Button
                disabled={(page + 1) * 50 >= report.total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </Button>
            </div>
          </section>
          <div className="two-columns">
            <section className="card table-card">
              <h2>最近的账号事件</h2>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>用户</th>
                      <th>事件</th>
                      <th>时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.events.map((e) => (
                      <tr key={e.id}>
                        <td>{e.email}</td>
                        <td>
                          {{
                            setup: "初始化",
                            register: "注册",
                            login: "登录",
                            login_failed: "登录失败",
                            admin_disabled: "停用",
                            admin_enabled: "启用",
                            password_changed: "修改密码",
                          }[e.action] || e.action}
                        </td>
                        <td>{displayDate(e.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <section className="card table-card">
              <h2>最近的 AI 用量</h2>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>用户 / 模型</th>
                      <th>输入 / 输出 token</th>
                      <th>结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.usage.map((e) => (
                      <tr key={e.id}>
                        <td>
                          {e.email}
                          <small>{e.model}</small>
                        </td>
                        <td>
                          {e.input_tokens ?? "未返回"} /{" "}
                          {e.output_tokens ?? "未返回"}
                        </td>
                        <td>{e.success ? "成功" : "失败"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!report.usage.length && <p>还没有外部 AI 调用记录。</p>}
              </div>
            </section>
          </div>
          <section className="card">
            <h2>最近的学习计划</h2>
            {report.plans.map((p) => (
              <div className="list-row" key={p.id}>
                <Target size={18} />
                <strong className="grow">{p.title}</strong>
                <small>{p.email}</small>
              </div>
            ))}
          </section>
        </>
      )}
    </>
  );
}
