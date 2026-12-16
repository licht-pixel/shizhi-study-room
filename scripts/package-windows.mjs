import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
const git = (...args) => execFileSync("git", ["-c", `safe.directory=${root.replaceAll("\\", "/")}`, "-c", "core.autocrlf=false", ...args], { cwd: root, maxBuffer: 8 * 1024 * 1024 });
// 只从已经公开的 Git 快照取运行源码。工作区中仅两个启动脚本可以入包。
const revision = git("rev-parse", "--verify", "oss-public^{commit}").toString().trim();
const source = unzipSync(git("archive", "--format=zip", revision, "--",
  "package.json", "package-lock.json", "LICENSE", "index.html", "vite.config.mjs",
  "src", "server", "public", "services/vinote/LICENSE.ViNote", "docs/THIRD-PARTY-NOTICES.md"));
const decoder = new TextDecoder("utf-8", { fatal: true });
const pkg = JSON.parse(decoder.decode(source["package.json"]));
const lock = JSON.parse(decoder.decode(source["package-lock.json"]));
if (pkg.version !== "0.2.0" || pkg.version !== lock.version || pkg.engines.node !== ">=24.19.0 <25" || pkg.scripts.build !== "vite build") {
  throw new Error("请核对公开版版本、Node.js 要求及构建命令。");
}
const name = `Shizhi-Study-Room-${pkg.version}-windows-x64`;
pkg.scripts = { build: pkg.scripts.build, start: "node scripts/portable-start.mjs --prepare", setup: "notepad.exe data\\setup-token" };
// 保留依赖树、版本与完整性摘要，仅将镜像的 tarball 地址规范为 npm 官方源。
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (!entry.integrity || !/^https:\/\/registry\.(?:npmjs\.org|npmmirror\.com)\//.test(entry.resolved)) {
    throw new Error(`请单独核查依赖：${path}`);
  }
  entry.resolved = entry.resolved.replace("https://registry.npmmirror.com/", "https://registry.npmjs.org/");
}
source["package.json"] = Buffer.from(JSON.stringify(pkg, null, 2) + "\n");
source["package-lock.json"] = Buffer.from(JSON.stringify(lock, null, 2) + "\n");
for (const file of ["start-windows.cmd", "scripts/portable-start.mjs"]) {
  const path = join(root, file);
  if (!lstatSync(path).isFile() || lstatSync(join(root, "scripts")).isSymbolicLink()) throw new Error(`不打包链接：${file}`);
  source[file] = readFileSync(path);
}
source["start-windows.cmd"] = Buffer.from(decoder.decode(source["start-windows.cmd"]).replace(/\r?\n/g, "\r\n"));
source["README.txt"] = Buffer.from(`拾知自习室 ${pkg.version} · Windows x64 本机启动版

1. 请先从 https://nodejs.org/en/download 安装含 npm 的 Windows x64 Node.js 24.x（至少 24.19.0）。
2. 将整个 ZIP 解压到一个新的、可写的短路径文件夹。不要在压缩包内运行或覆盖旧目录。
3. 双击 start-windows.cmd。首次需要联网从 npm 官方源安装锁定依赖并构建网页。下次在同一目录启动即可复用。
4. 在自动打开的网页创建管理员账号。若未自动打开，请使用窗口显示的 127.0.0.1 地址。
   用记事本打开本目录的 data/setup-token，将口令复制到网页。仅供本人初始化使用，不要发送给他人。
5. 使用期间保留窗口，按 Ctrl+C 停止。请在停止后完整备份 data 文件夹，其中包含数据库和配套密钥。
   不要把使用过的目录发给别人。需要分享时只发送原始 ZIP。

此包不含 Node.js、npm 依赖、模型、账户或预置数据。AI、云端解析、向量检索和视频转录需额外配置。
项目许可见 LICENSE，第三方许可见 public/licenses.html、public/licenses 和 docs/THIRD-PARTY-NOTICES.md。
源码：https://github.com/licht-pixel/shizhi-study-room/tree/${revision}
`);
const files = {};
const runtime = /^(?:src\/[\w/-]+(?:\.worker)?\.(?:jsx?|css)|server\/(?:[\w/-]+\.mjs|documents\/schema\.sql|skills\/teach\/(?:LICENSE|SKILL\.md|source\.json))|public\/(?:favicon\.svg|licenses\.html|licenses\/[\w./-]*LICENSE[\w.-]*|licenses\/mattpocock-teach-MIT\.txt))$/;
for (const file of Object.keys(source).sort()) {
  if (file.endsWith("/")) continue;
  if (/^(?:src|server|public)\//.test(file) && !runtime.test(file)) throw new Error(`未审核文件：${file}`);
  const bytes = source[file];
  if (bytes.length > 1024 * 1024 || /\0|\b[A-Z]:[\\/](?:Users|Workspace)[\\/]|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{20,}/i.test(decoder.decode(bytes))) {
    throw new Error(`请核查文件内容：${file}`);
  }
  files[`${name}/${file}`] = bytes;
}
const archive = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
const release = join(root, "06_交付");
mkdirSync(release, { recursive: true });
if (lstatSync(release).isSymbolicLink()) throw new Error("交付目录不能是链接。");
const filename = `${name}.zip`;
writeFileSync(join(release, filename), archive, { flag: "wx" });
console.log({ filename, revision, files: Object.keys(files).length, bytes: archive.length,
  sha256: createHash("sha256").update(archive).digest("hex") });
