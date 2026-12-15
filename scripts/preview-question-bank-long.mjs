// Desktop-only synthetic acceptance. Never reads .env, production data, or real AI/OCR.
import express from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { bankFixture, extracted } from "../tests/helpers/question-bank.mjs";

const plain = "这是一段不包含题目的课程说明。";
const sample = (number) => {
  const stem = `第 ${number} 道合成原题：易失性存储器是？`;
  return { ...extracted, stem, source_quote: `${stem}\nA. RAM\nB. ROM\n答案：A\n${extracted.explanation}` };
};
const must = (result) => {
  if (result.status < 200 || result.status >= 300) throw Error(JSON.stringify(result.data));
  return result.data;
};

export async function createLongQuestionBankPreview({ distPath, output } = {}) {
  const f = await bankFixture(null);
  let server;
  try {
    must(await f.enable());
    f.db.prepare("UPDATE users SET name=? WHERE id='alice'").run("长题库合成验收（非正式账号）");
    const multi = Array.from({ length: 205 }, (_, i) => sample(i + 1));
    const mixed = sample(9001), all = [mixed, ...multi];
    const definitions = [
      { key: "mixed", name: "合成验收 · 117页混排，仅第81页有完整题", pages: Array.from({ length: 117 }, (_, i) => plain.repeat(40) + (i === 80 ? `\n${mixed.source_quote}\n不完整题：请选择……` : "\n本页无题")) },
      { key: "empty", name: "合成验收 · 全是说明，正常跳过", pages: [plain.repeat(20)] },
      { key: "blank", name: "合成验收 · 空白117页，不调用AI", pages: Array.from({ length: 117 }, () => "   ") },
      { key: "volumes", name: "合成验收 · 205道原题，自动分卷", pages: multi.map(q => `${plain.repeat(12)}\n${q.source_quote}\n`) },
    ];
    const scenarios = [];
    for (const item of definitions) {
      const id = randomUUID();
      f.db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(id, "alice", item.name + ".pdf", item.pages.join("\n"), new Date().toISOString());
      const insert = f.db.prepare("INSERT INTO document_pages(doc_id,page_number,body,blocks) VALUES(?,?,?,'[]')");
      item.pages.forEach((body, index) => insert.run(id, index + 1, body));
      const run = must(await f.request("/question-bank-long-runs", "POST", { request_id: randomUUID(), name: item.name, format: "ai", document_id: id }));
      scenarios.push({ key: item.key, name: item.name, documentId: id, runId: run.id, pages: item.pages.length, totalParts: run.total_parts });
    }
    const control = { delayMs: 150, failure: "none" };
    f.state.hook = async ({ input, signal }) => {
      if (control.delayMs) await delay(control.delayMs, undefined, { signal });
      const failure = control.failure;
      control.failure = "none";
      if (failure === "disconnect") throw Error("合成验收：模拟本段中转站连接中断；非真实服务异常");
      if (failure === "bad-json") return '{"questions":[';
      return { questions: all.filter(q => input.text.includes(q.source_quote)), warnings: ["合成验收数据：不代表真实PDF识别质量；非题正文与残题已跳过。"] };
    };
    const token = randomBytes(24).toString("hex"), app = express();
    app.disable("x-powered-by");
    app.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    const status = () => ({ synthetic: true, realModelCalls: 0, realOcrCalls: 0, fixtureCalls: f.state.calls.length, scenarios, control: { ...control } });
    app.get("/__qa/status", (_req, res) => res.json(status()));
    app.post("/__qa/control", express.json(), (req, res) => {
      if (req.get("X-QA-Control") !== token) return res.sendStatus(403);
      if (req.body.delayMs !== undefined && (!Number.isInteger(req.body.delayMs) || req.body.delayMs < 0 || req.body.delayMs > 30000)) return res.status(400).json({ error: "delayMs must be an integer from 0 to 30000" });
      if (req.body.failure !== undefined && !["none", "disconnect", "bad-json"].includes(req.body.failure)) return res.status(400).json({ error: "Unsupported synthetic failure" });
      Object.assign(control, req.body.delayMs === undefined ? {} : { delayMs: req.body.delayMs }, req.body.failure === undefined ? {} : { failure: req.body.failure });
      res.json(status());
    });
    app.get("/__qa", (_req, res) => res.type("html").send(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>长题库电脑端隔离验收</title><style>body{max-width:960px;margin:48px auto;font:18px/1.7 system-ui}li{margin:14px 0}a{color:#075d4c}</style><h1>长题库：电脑端隔离验收</h1><p><strong>这里全部是合成资料与模型，不是正式3200，不使用真实账号、Key或OCR。</strong></p><p>已准备4个任务，预估阶段模型调用为0。空白资料已经正常结束，其他任务必须勾选同意再开始。</p><ol>${scenarios.map(s => `<li>${s.name}：${s.pages}页，${s.totalParts}段。</li>`).join("")}</ol><p><a href="/question-banks">打开题库验收页面</a> · <a href="/__qa/status">查看合成调用计数</a></p><p>验收：未同意时按钮禁用 → 开始 → 无题段继续 → 刷新只读恢复 → 明确确认后继续 → 打开待审核结果。实际AI识别质量另行验收。</p></html>`));
    app.use((req, res, next) => {
      req.headers.cookie = "study_session=alice";
      req.headers.origin = "http://localhost:3200";
      const original = res.setHeader.bind(res);
      res.setHeader = (key, value) => key.toLowerCase() === "set-cookie" ? res : original(key, value);
      next();
    });
    // Keep the preview limited to question banks. Never dispatch uploads or video work.
    app.use("/api", (req, res, next) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !/^\/question-bank(?:s|(?:-long)?-runs)(?:\/|$)/.test(req.path)) return res.status(403).json({ error: "合成验收仅允许题库操作，不使用真实资料或服务设置" });
      next();
    });
    app.use((req, res, next) => req.path.startsWith("/api/") ? f.app(req, res, next) : next());
    if (distPath) {
      const index = await readFile(join(distPath, "index.html"), "utf8");
      const banner = '<aside style="position:fixed;z-index:999999;right:18px;bottom:18px;background:#fff5c4;border:2px solid #715a16;border-radius:8px;padding:10px 16px;color:#473705;font:14px system-ui">合成隔离验收 · 非正式3200 · 零真实AI/OCR <a href="/__qa">说明</a></aside>';
      app.use(express.static(distPath, { index: false }));
      app.get("/{*path}", (_req, res) => res.type("html").send(index.replace("<body>", `<body>${banner}`)));
    }
    server = app.listen(0, "127.0.0.1");
    await new Promise((ok, fail) => { server.once("listening", ok); server.once("error", fail); });
    const url = `http://127.0.0.1:${server.address().port}`;
    const info = { url, guideUrl: url + "/__qa", pid: process.pid, fixtureDir: f.dir, token, scenarios, synthetic: true, realModelCalls: 0 };
    if (output) { await mkdir(output, { recursive: true }); await writeFile(join(output, "preview.json"), JSON.stringify(info, null, 2) + "\n"); }
    let closed = false;
    return { ...info, status, async close() { if (closed) return; closed = true; server.closeAllConnections(); await new Promise(ok => server.close(ok)); await f.close(); } };
  } catch (error) {
    if (server) { server.closeAllConnections(); await new Promise(ok => server.close(ok)); }
    await f.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = resolve("artifacts/question-bank-long-20261013/desktop-preview");
  const preview = await createLongQuestionBankPreview({ output, distPath: resolve("artifacts/question-bank-long-20261013/dist-preview") });
  console.log(JSON.stringify({ ...preview, token: "(synthetic control token saved locally only)" }, null, 2));
  const close = async () => { await preview.close(); process.exit(0); };
  process.on("SIGINT", close); process.on("SIGTERM", close);
}
