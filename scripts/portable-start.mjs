import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { execFile, execFileSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (process.platform !== "win32" || process.arch !== "x64") {
  console.error("此启动包仅面向 Windows x64 电脑。其他电脑请使用源码版。");
  process.exit(1);
}
const prepare = process.argv.includes("--prepare");
if (prepare && JSON.parse(readFileSync("package.json", "utf8")).scripts.start !== "node scripts/portable-start.mjs --prepare") {
  throw new Error("请在完整解压的 Windows 发行包中启动，不要在原工程目录运行。");
}
const data = join(root, "data");
mkdirSync(data, { recursive: true });
const lock = join(data, ".portable-lock.json");
if (existsSync(lock)) {
  let old;
  try { old = JSON.parse(readFileSync(lock, "utf8")); }
  catch { throw new Error("启动锁文件损坏，请确认本目录的旧程序已关闭，再删除 data/.portable-lock.json。"); }
  let alive = true;
  try { process.kill(old.pid, 0); } catch (e) { if (e.code === "ESRCH") alive = false; }
  if (alive) throw new Error("这份自习室可能已经启动，请先查看原启动窗口；不要重复打开。");
  unlinkSync(lock);
}
writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: "wx" });
process.on("exit", () => { try { unlinkSync(lock); } catch {} });
// Keep preparation under the same lock as startup. Never let npm ci clear an existing installation.
if (prepare) {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 19) throw new Error("请从 https://nodejs.org/ 安装含 npm 的 Node.js 24.19.0 或更高的 24.x 版本。");
  const cache = join(root, ".npm-cache");
  mkdirSync(cache, { recursive: true });
  const env = {
    ...process.env, TEMP: cache, TMP: cache, NODE_ENV: "development",
    npm_config_cache: cache, npm_config_userconfig: join(cache, "npmrc"),
    npm_config_update_notifier: "false", npm_config_registry: "https://registry.npmjs.org/",
  };
  const npm = args => execFileSync("cmd.exe", ["/d", "/c", "npm.cmd", ...args], { env, stdio: "inherit" });
  if (!existsSync("node_modules")) {
    console.log("首次运行：正在从 npm 官方源安装锁定的依赖，请保持网络连接。");
    npm(["ci", "--no-audit", "--no-fund", "--include=dev"]);
  }
  if (!existsSync("node_modules/.bin/vite.cmd") || !existsSync("node_modules/express/package.json")) {
    throw new Error("依赖不完整。请将原始 ZIP 解压到新的空目录后重试，保留原目录中的 data。");
  }
  if (!existsSync("dist/index.html")) {
    if (existsSync("dist")) throw new Error("已有 dist 目录但缺少首页。请解压到新目录后重试。");
    console.log("正在构建拾知自习室网页…");
    npm(["run", "build"]);
  }
}
const portIsFree = port => new Promise(resolve => {
  const probe = createServer();
  probe.once("error", () => resolve(false));
  probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
});
let port = 3210;
while (port < 3260 && !(await portIsFree(port))) port++;
if (port === 3260) throw new Error("3210–3259 端口均被占用，请关闭不需要的程序后再启动。");
const url = `http://127.0.0.1:${port}`;
// Express checks the absolute SPA fallback path for dotfiles, but serves index.html relative to dist.
const homeUrl = /[\\/]\./.test(root) ? `${url}/index.html` : url;
// Every portable copy has its own database and encryption key. Ignore host deployment credentials.
delete process.env.MASTER_KEY;
delete process.env.AI_HTTPS_PROXY;
delete process.env.VINOTE_PYTHON;
delete process.env.VINOTE_SERVICE_ROOT;
delete process.env.VINOTE_ASR_MODEL;
Object.assign(process.env, {
  HOST: "127.0.0.1", PORT: String(port), DATA_DIR: data, DIST_PATH: join(root, "dist"),
  APP_ORIGIN: `${url},http://localhost:${port}`,
  SECURE_COOKIES: "false", TRUST_PROXY: "false", REGISTRATION_OPEN: "true",
  AI_DAILY_REQUEST_LIMIT: "100",
});
await import("../server/index.mjs");
let ready = false;
for (let attempt = 0; attempt < 100; attempt++) {
  try {
    const r = await fetch(`${url}/api/session`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) throw new Error("Not ready");
    const session = await r.json();
    console.log(`\n拾知自习室已启动：${homeUrl}`);
    if (homeUrl !== url) console.warn("所在目录含点号开头的文件夹，刷新子页面可能报 404。建议停止后将完整目录移到普通文件夹。");
    if (!session.initialized) {
      console.log("\n【首次使用】请在网页中创建你自己的管理员账号。");
      console.log("用记事本打开本目录中的 data/setup-token，将口令填入网页。账号密码至少 12 个字符。请勿转发口令。\n");
    }
    console.log("使用期间请保留此窗口；按 Ctrl+C 停止。若浏览器未打开，请手动访问上面的地址。");
    console.log(`个人数据保存在：${data}\n请不要将使用后的整个目录转发给别人，应分享原始 ZIP 压缩包。\n`);
    if (!process.argv.includes("--no-open")) {
      execFile("rundll32.exe", ["url.dll,FileProtocolHandler", homeUrl], { windowsHide: true }, error => {
        if (error) console.log("浏览器未能自动打开，请复制上方地址到电脑浏览器。");
      });
    }
    ready = true;
    break;
  } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
}
if (!ready) { console.error("启动检查未通过，请保留报错并关闭窗口后重试。"); process.exit(1); }
