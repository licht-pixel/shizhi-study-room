import { useState, useEffect } from "react";
import {
  LayoutDashboard,
  Target,
  CheckSquare,
  Timer,
  NotebookPen,
  Library,
  Layers,
  Sparkles,
  BarChart3,
  Settings,
  Shield,
  X,
  LogOut,
  LoaderCircle,
  Menu,
  Leaf,
  CircleCheck,
  Video,
} from "lucide-react";
import { api, localDay } from "./api.js";
import { Context } from "./state/AppContext.jsx";
import { Logo, Empty, Button } from "./components/ui.jsx";
import { Dashboard } from "./pages/Dashboard.jsx";
import { Plans } from "./pages/Plans.jsx";
import { Tasks } from "./pages/Tasks.jsx";
import { Focus } from "./pages/Focus.jsx";
import { TeachBack } from "./pages/TeachBack.jsx";
import { VideoNotes, openVideoWindow } from "./pages/VideoNotes.jsx";
import { Notes } from "./pages/Notes.jsx";
import { Knowledge } from "./pages/Knowledge.jsx";
import { KnowledgeCards } from "./pages/KnowledgeCards.jsx";
import { QuestionBankWorkspace } from "./components/question-bank-workspace.jsx";
import { AIWorkspace } from "./components/ai-workspace.jsx";
import { DiagnosticsWorkspace } from "./components/diagnostics-workspace.jsx";
import { Experiments } from "./pages/Experiments.jsx";
import { StudyInsights } from "./pages/StudyInsights.jsx";
import { Statistics } from "./pages/Statistics.jsx";
import { SettingsPage } from "./pages/SettingsPage.jsx";
import { Admin } from "./pages/Admin.jsx";
import { Auth } from "./pages/Auth.jsx";

const routes = [
  ["/", "学习概览", LayoutDashboard],
  ["/plans", "目标与计划", Target],
  ["/tasks", "任务看板", CheckSquare],
  ["/focus", "专注空间", Timer],
  ["/notes", "学习笔记", NotebookPen],
  ["/video-notes", "视频笔记", Video],
  ["/knowledge", "个人知识库", Library],
  ["/ai", "AI 学伴", Sparkles],
  ["/cards", "知识卡片", Layers],
  ["/teach-back", "反向讲解", Sparkles],
  ["/question-banks", "我的题库", Library],
  ["/study-insights", "学习盲区与复习", Target],
  ["/diagnostics", "错因诊断", Target],
  ["/experiments", "原理实验室", Sparkles],
  ["/statistics", "学习统计", BarChart3],
  ["/settings", "个人设置", Settings],
];

const initialData = {
  plans: [],
  tasks: [],
  notes: [],
  checkins: [],
  focus: [],
  today: localDay(),
};

export default function App() {
  const [diagnosticSeed, setDiagnosticSeed] = useState(null);
  const [session, setSession] = useState(null);
  const [backendVersion, setBackendVersion] = useState(null);
  const [user, setUser] = useState(null);
  const [data, setData] = useState(initialData);
  const [path, setPath] = useState(location.pathname);
  const [search, setSearch] = useState(location.search);
  const [toast, setToast] = useState(null);
  const [mobile, setMobile] = useState(false);
  const [fatal, setFatal] = useState("");
  const [loading, setLoading] = useState(false);
  const notify = (message, error = false) => setToast({ message, error });
  const go = (url) => {
    if (
      !window.dispatchEvent(
        new Event("study-before-navigate", { cancelable: true }),
      )
    )
      return;
    history.pushState({}, "", url);
    setPath(location.pathname);
    setSearch(location.search);
    setMobile(false);
    window.scrollTo(0, 0);
  };
  const refresh = async () => setData(await api("/workspace"));
  const mutate = async (url, method, body, throws = false) => {
    try {
      const result = await api(url, method, body);
      await refresh();
      return result;
    } catch (e) {
      if (throws) throw e;
      notify(e.message, true);
      return null;
    }
  };
  useEffect(() => {
    Promise.all([api("/session"), api("/health")])
      .then(([s, health]) => {
        setBackendVersion(health.version);
        setSession(s);
        setUser(s.user);
      })
      .catch((e) => setFatal(e.message));
    const pop = () => { setPath(location.pathname); setSearch(location.search); };
    const expire = () => {
      setUser(null);
      setDiagnosticSeed(null);
      setData(initialData);
      notify("登录已过期，请重新登录", true);
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("session-expired", expire);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("session-expired", expire);
    };
  }, []);
  useEffect(() => {
    if (user) {
      setLoading(true);
      refresh()
        .catch((e) => notify(e.message, true))
        .finally(() => setLoading(false));
    }
  }, [user?.id]);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(null), 7000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  const context = { user, setUser, data, refresh, mutate, go, notify, diagnosticSeed, setDiagnosticSeed };
  if (fatal)
    return (
      <div className="boot">
        <h1>暂时连接不上自习室</h1>
        <p>{fatal}</p>
        <Button onClick={() => location.reload()}>重新连接</Button>
      </div>
    );
  if (!session)
    return (
      <div className="boot">
        <LoaderCircle className="spin" />
        <p>正在打开你的学习空间…</p>
      </div>
    );
  const pageMap = {
    "/": Dashboard,
    "/plans": Plans,
    "/tasks": Tasks,
    "/focus": Focus,
    "/teach-back": TeachBack,
    "/notes": Notes,
    "/video-notes": VideoNotes,
    "/knowledge": Knowledge,
    "/cards": KnowledgeCards,
    "/experiments": Experiments,
    "/study-insights": StudyInsights,
    "/statistics": Statistics,
    "/settings": SettingsPage,
    "/admin": Admin,
  };
  const Page = pageMap[path];
  return (
    <Context.Provider value={context}>
      {!user ? (
        <Auth
          session={session}
          onAuthenticated={(u) => {
            setUser(u);
            setSession({ ...session, initialized: true });
            go(["/video-notes", "/teach-back", "/focus", "/diagnostics", "/question-banks"].includes(path) ? `${path}${search}` : "/");
          }}
        />
      ) : (
        <div className={`app-shell ${path === "/video-notes" && new URLSearchParams(search).get("window") === "1" ? "video-window" : ""}`}>
          <button
            className="mobile-menu button"
            onClick={() => setMobile(!mobile)}
            aria-label="打开导航"
          >
            <Menu size={20} />
            <span>数媒自习室</span>
          </button>
          <aside
            className={`sidebar sidebar-float ${mobile ? "mobile-open" : ""}`}
          >
            <Logo />
            <div className="sidebar-caption">我的学习空间</div>
            <nav>
              {routes.map(([href, label, Icon]) => (
                <a
                  href={href}
                  key={href}
                  className={path === href ? "nav-active" : ""}
                  onClick={(e) => {
                    e.preventDefault();
                    if (href === "/video-notes") openVideoWindow(go);
                    else go(href);
                  }}
                >
                  <Icon size={19} strokeWidth={1.7} />
                  <span>{label}</span>
                  {path === href && <span className="nav-dot" />}
                </a>
              ))}
              {user.role === "admin" && (
                <a
                  href="/admin"
                  className={path === "/admin" ? "nav-active" : ""}
                  onClick={(e) => {
                    e.preventDefault();
                    go("/admin");
                  }}
                >
                  <Shield size={19} />
                  <span>平台管理</span>
                </a>
              )}
            </nav>
            <div className="sidebar-quote">
              <Leaf size={20} />
              <p>
                不急于抵达，
                <br />
                每一步都算数。
              </p>
              <small>GROW AT YOUR OWN PACE</small>
            </div>
            <div className="sidebar-user">
              <span className="avatar">{user.name[0]}</span>
              <div className="grow">
                <strong>{user.name}</strong>
                <small>{user.role === "admin" ? "空间管理员" : "学习者"}</small>
              </div>
              <button
                className="icon-button"
                aria-label="退出登录"
                onClick={async () => {
                  try {
                    await api("/logout", "POST", {});
                    setUser(null);
                    setDiagnosticSeed(null);
                    setData(initialData);
                  } catch (e) {
                    notify(e.message, true);
                  }
                }}
              >
                <LogOut size={17} />
              </button>
            </div>
          </aside>
          <main className="main">
            <header className="topbar">
              <span>
                <i className="online-dot" /> 我的独立学习空间
              </span>
              <div>
                {new Date().toLocaleDateString("zh-CN", {
                  month: "long",
                  day: "numeric",
                  weekday: "long",
                })}
                <span className="header-avatar">{user.name[0]}</span>
              </div>
            </header>
            {backendVersion === "0.1.0" && (
              <section className="card" role="status">
                <strong>文档升级已准备，后台服务待重启</strong>
                <p>
                  当前后台仍为 v0.1.0。管理员重启 3200
                  自习室服务并刷新页面后，启用本地
                  OCR、上传续传和页码引用；原有学习功能保持可用。
                </p>
              </section>
            )}
            {path === "/ai" && <div className="innovation-entry"><strong>把困惑变成一次有依据的练习</strong><Button onClick={() => go("/diagnostics")}>诊断我的解题过程</Button><Button onClick={() => go("/experiments")}>打开原理实验室</Button></div>}
            {/* Session-scoped and outside the route/loading branch: navigation must
                never dispose an in-flight learning request or its attachment draft. */}
            <AIWorkspace key={`ai:${user.id}`} entrySearch={search} active={path === "/ai" && !loading} onOpen={() => go("/ai")} />
            <QuestionBankWorkspace key={`question-banks:${user.id}`} active={path === "/question-banks" && !loading} entrySearch={search} onOpen={() => go("/question-banks")} />
            <DiagnosticsWorkspace key={`diagnostics:${user.id}`} active={path === "/diagnostics" && !loading} entrySearch={path === "/diagnostics" ? search : ""} onOpen={() => go("/diagnostics")} />
            {backendVersion === "0.1.0" && path === "/knowledge" ? (
              <Empty title="新版知识库等待后台升级">
                <p>原资料仍保存在数据库中。请先重启本工程服务，再刷新本页。</p>
                <Button onClick={() => location.reload()}>重新检查</Button>
              </Empty>
            ) : loading ? (
              <div className="boot">
                <LoaderCircle className="spin" />
                <p>正在读取学习记录…</p>
              </div>
            ) : path === "/question-banks" ? null : path === "/diagnostics" ? null : path === "/ai" ? null : Page ? (
              <Page key={path} entrySearch={search} />
            ) : (
              <Empty title="这个页面还不存在">
                <Button onClick={() => go("/")}>回到学习概览</Button>
              </Empty>
            )}
            <footer className="page-footer">
              <span>
                数媒 · 自习室 ·{" "}
                <a href="/licenses.html" target="_blank" rel="noreferrer">
                  MinerU 与组件许可
                </a>
              </span>
              <span>每一个认真学习的日子，都在让你更接近自己。</span>
            </footer>
          </main>
        </div>
      )}
      {toast && (
        <div
          className={`toast ${toast.error ? "error" : ""}`}
          role={toast.error ? "alert" : "status"}
        >
          {toast.error ? <X size={18} /> : <CircleCheck size={18} />}
          <span>{toast.message}</span>
          <button
            className="icon-button"
            onClick={() => setToast(null)}
            aria-label="关闭提示"
          >
            <X size={15} />
          </button>
        </div>
      )}
    </Context.Provider>
  );
}
