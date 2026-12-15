import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureRoot = join(projectRoot, "artifacts", "frontend-isolation-tests");
const policy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-src https://player.bilibili.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

// HTTP fixtures only: these tests do not launch a browser or claim UI coverage.
async function runChecker(
  t,
  { csp = policy, extraHtml = "", omitHeader } = {},
) {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, "run-"));
  const reportPath = join(directory, "report.json");
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const headers = {
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
    };
    if (omitHeader) delete headers[omitHeader];
    for (const [name, value] of Object.entries(headers))
      response.setHeader(name, value);
    if (request.url === "/") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        `<script src="/assets/app.js"></script><link href="/assets/app.css">${extraHtml}`,
      );
    } else if (request.url === "/licenses.html") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<a href="https://mineru.net/apiManage/docs">MinerU documentation</a>
        <a href="https://github.com/mattpocock/skills/blob/24fe0ef7737efae15c87225755e9f6f5965e4888/skills/productivity/teach/SKILL.md">teach attribution</a>
        <a href="https://github.com/zrt-ai-lab/ViNote/tree/e8e46a144caa718eb85bf053619892fc261fc1f9">ViNote attribution</a>`);
    } else if (request.url === "/api/health") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true, version: "0.2.0" }));
    } else if (request.url === "/assets/app.js") {
      response.setHeader("content-type", "application/javascript");
      response.end("/* local fixture */");
    } else if (request.url === "/assets/app.css") {
      response.setHeader("content-type", "text/css");
      response.end("body { color: black; }");
    } else {
      response.writeHead(404).end();
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
    // Only delete the named generated file and its empty directory; no recursive cleanup.
    assert.equal(dirname(directory), fixtureRoot);
    await rm(reportPath, { force: true });
    await rmdir(directory);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  let result;
  try {
    const output = await exec(
      process.execPath,
      ["scripts/test-frontend-isolation.mjs"],
      {
        cwd: projectRoot,
        windowsHide: true,
        timeout: 10000,
        env: {
          ...process.env,
          FRONTEND_QA_URL: `${origin}/video-notes?fixture=1#section`,
          FRONTEND_QA_REPORT: reportPath,
        },
      },
    );
    result = { code: 0, ...output };
  } catch (error) {
    result = {
      code: error.code,
      stdout: error.stdout,
      stderr: error.stderr,
      killed: error.killed,
    };
  }
  const report = await readFile(reportPath, "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  return { ...result, report, requests, origin };
}

test("前端隔离检查接受同源与 blob 媒体策略并保存安全响应头证据", async (t) => {
  const result = await runChecker(t);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.report.baseUrl, `${result.origin}/`);
  assert.equal(result.report.rootHeaders.contentSecurityPolicy, policy);
  assert.equal(result.report.checks.mediaSelfOrBlobOnly, true);
  assert.equal(result.report.checks.cspSelfOnly, false);
  assert.equal(result.report.checks.cspSelfWithOfficialVideoFrame, true);
  assert.equal(result.report.checks.officialVideoFrameOnly, true);
  assert.deepEqual(result.requests, [
    "/",
    "/licenses.html",
    "/assets/app.js",
    "/assets/app.css",
    "/api/health",
  ]);
  assert.deepEqual(
    result.report.fetchedResources.map((resource) => resource.status),
    [200, 200],
  );
  assert.equal(result.report.externalNavigationLinks.length, 3);
  assert.ok(
    result.report.externalNavigationLinks.every(
      (link) => link.fetched === false,
    ),
  );
  assert.ok(
    result.report.notes.some((note) =>
      note.includes("does not prove audio playback"),
    ),
  );
});

for (const [label, media] of [
  ["缺少媒体指令", ""],
  ["媒体任意域名", "media-src *; "],
  ["媒体远程 HTTPS", "media-src 'self' blob: https:; "],
  ["媒体 data URL", "media-src 'self' blob: data:; "],
]) {
  test(`前端隔离检查拒绝${label}且不输出通过报告`, async (t) => {
    const result = await runChecker(t, {
      csp: policy.replace("media-src 'self' blob:; ", media),
    });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /content-security-policy expected/);
    assert.equal(result.report, null);
    assert.deepEqual(result.requests, ["/"]);
    assert.notEqual(result.killed, true);
  });
}

test("前端隔离检查拒绝远程音视频引用且不发起外部请求", async (t) => {
  const result = await runChecker(t, {
    extraHtml: '<video src="https://external.invalid/clip.mp4"></video>',
  });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Found cross-origin frontend references/);
  assert.equal(result.report, null);
  assert.deepEqual(result.requests, [
    "/",
    "/licenses.html",
    "/assets/app.js",
    "/assets/app.css",
  ]);
});

test("前端隔离检查仍拒绝缺失防嗅探响应头", async (t) => {
  const result = await runChecker(t, { omitHeader: "x-content-type-options" });
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /x-content-type-options expected/);
  assert.equal(result.report, null);
  assert.deepEqual(result.requests, ["/"]);
});

for (const frame of ["", "frame-src *; ", "frame-src https:; "]) {
  test(`前端隔离检查拒绝扩大或缺失B站frame白名单：${frame || "missing"}`, async (t) => {
    const result = await runChecker(t, {
      csp: policy.replace("frame-src https://player.bilibili.com; ", frame),
    });
    assert.notEqual(result.code, 0);
    assert.equal(result.report, null);
  });
}
