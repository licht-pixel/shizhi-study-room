import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const project = resolve(".");
const root = resolve("artifacts/standard-entry-tests");
mkdirSync(root, { recursive: true });
async function launch(t, { override }) {
  const dir = mkdtempSync(join(root, "entry-"));
  const data = join(dir, "data"),
    dist = join(dir, override ? "isolated-build" : "dist");
  mkdirSync(dist);
  writeFileSync(
    join(dist, "index.html"),
    "<!doctype html><title>isolated-entry-fixture</title>",
  );
  const hook = join(dir, "stop-hook.mjs");
  writeFileSync(
    hook,
    'process.on("message", message => { if(message === "test:shutdown") process.emit("SIGTERM"); });',
  );
  const env = {
    ...process.env,
    DATA_DIR: data,
    PORT: "0",
    HOST: "127.0.0.1",
    REGISTRATION_OPEN: "false",
  };
  delete env.MASTER_KEY;
  delete env.DIST_PATH;
  if (override) env.DIST_PATH = dist;
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(hook).href, join(project, "server/index.mjs")],
    {
      cwd: override ? project : dir,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  let output = "";
  child.stderr.on("data", (data) => {
    output += data;
  });
  const exited = new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (child.exitCode !== null || child.signalCode) return exited;
    const force = setTimeout(() => child.kill(), 12000);
    try {
      child.send("test:shutdown");
      return await exited;
    } finally {
      clearTimeout(force);
    }
  };
  t.after(stop);
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("standard entry startup timed out: " + output)),
      15000,
    );
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`standard entry exited ${code}: ${output}`));
    });
    child.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[0]);
      }
    });
  });
  return { dir, data, child, origin, stop };
}
for (const override of [true, false]) {
  test(`标准入口：${override ? "DIST_PATH 隔离前端" : "未指定时保留 cwd/dist 默认"}，OCR worker真实持锁且正常关闭`, async (t) => {
    const app = await launch(t, { override });
    const response = await fetch(app.origin, {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /isolated-entry-fixture/);
    const health = await fetch(app.origin + "/api/health", {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(health.status, 200);
    const db = new DatabaseSync(join(app.data, "study.db"), { readOnly: true });
    try {
      assert.equal(
        db.prepare("SELECT pid FROM document_runner_lock WHERE id=1").get()
          ?.pid,
        app.child.pid,
      );
    } finally {
      db.close();
    }
    assert.deepEqual(await app.stop(), { code: 0, signal: null });
    const after = new DatabaseSync(join(app.data, "study.db"), {
      readOnly: true,
    });
    try {
      assert.equal(
        after.prepare("SELECT count(*) n FROM document_runner_lock").get().n,
        0,
      );
    } finally {
      after.close();
    }
  });
}
