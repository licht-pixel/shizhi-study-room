import { resolve, join } from "node:path";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createApp } from "./app.mjs";
const dataDir = resolve(process.env.DATA_DIR || "data");
mkdirSync(dataDir, { recursive: true });
const keyPath = join(dataDir, "master.key");
if (!process.env.MASTER_KEY && !existsSync(keyPath)) {
  if (existsSync(join(dataDir, "study.db")))
    throw new Error(
      "已有数据库但缺少 master.key；请从备份恢复密钥，禁止自动覆盖",
    );
  writeFileSync(keyPath, randomBytes(32).toString("hex"), {
    mode: 0o600,
    flag: "wx",
  });
}
const masterKey = Buffer.from(
  process.env.MASTER_KEY || readFileSync(keyPath, "utf8").trim(),
  "hex",
);
const setupPath = join(dataDir, "setup-token");
if (!existsSync(setupPath))
  writeFileSync(setupPath, randomBytes(24).toString("base64url"), {
    mode: 0o600,
    flag: "wx",
  });
const port = Number(process.env.PORT || 3200);
const host = process.env.HOST || "127.0.0.1";
const vectorConfigPath = join(dataDir, "vector", "config.json");
const vectorConfig = existsSync(vectorConfigPath)
  ? JSON.parse(readFileSync(vectorConfigPath, "utf8"))
  : null;
const { app, db, documents, vectors, videos } = createApp({
  vectorConfig,
  distPath: process.env.DIST_PATH || undefined,
  dbPath: join(dataDir, "study.db"),
  documentsDir: join(dataDir, "documents"),
  masterKey,
  setupToken: readFileSync(setupPath, "utf8").trim(),
  origins: (
    process.env.APP_ORIGIN ||
    `http://localhost:${port},http://127.0.0.1:${port},http://localhost:3201,http://127.0.0.1:3201`
  )
    .split(",")
    .map((s) => s.trim()),
  secureCookies: process.env.SECURE_COOKIES === "true",
  trustProxy: process.env.TRUST_PROXY === "true",
  registrationOpen: process.env.REGISTRATION_OPEN !== "false",
});
documents.start();
vectors.start();
const server = app.listen(port, host, () =>
  console.log(
    `数媒自习室 http://${host}:${server.address().port} · 数据目录 ${dataDir}\n首次启动请运行 npm run setup 获取初始化口令。`,
  ),
);
server.requestTimeout = 120000;
server.headersTimeout = 15000;
function shutdown() {
  server.close(() => {
    Promise.all([documents.stop(), vectors.stop(), videos.stop()]).then(() => {
      db.close();
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
