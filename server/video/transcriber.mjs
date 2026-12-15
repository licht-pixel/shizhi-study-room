import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { HttpError } from "../security.mjs";
import { VIDEO_REVISION } from "./content.mjs";

export function createVideoTranscriber(options = {}) {
  const root = resolve(options.serviceRoot || "services/vinote");
  const python =
    options.python ||
    process.env.VINOTE_PYTHON ||
    join(
      root,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
  const bridge = join(root, "bridge.py");
  const runtime = join(root, "runtime");
  const env = Object.fromEntries(
    [
      "PATH",
      "Path",
      "SystemRoot",
      "WINDIR",
      "COMSPEC",
      "PATHEXT",
      "HOME",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "SSL_CERT_FILE",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
  Object.assign(env, {
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    HF_HOME: join(runtime, "models"),
    XDG_CACHE_HOME: join(runtime, "cache"),
    TEMP: join(runtime, "tmp"),
    TMP: join(runtime, "tmp"),
    ASR_PROVIDER: "whisper",
    ASR_MODEL: process.env.VINOTE_ASR_MODEL || "base",
    ASR_DEVICE: "cpu",
    ASR_COMPUTE_TYPE: "int8",
  });
  let cached;
  function kill(child) {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform === "win32") {
      // Process termination only; no shell and no filesystem command composition.
      const task = spawn(
        "taskkill.exe",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore" },
      );
      task.on("error", () => child.kill());
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
  function execute(input, { signal, onProgress, probe = false } = {}) {
    if (!existsSync(python) || !existsSync(bridge))
      return Promise.reject(
        new HttpError(503, "ViNote 尚未安装，请运行 scripts/setup-vinote.ps1"),
      );
    signal?.throwIfAborted();
    mkdirSync(env.TEMP, { recursive: true });
    return new Promise((resolveResult, reject) => {
      const child = spawn(
        python,
        ["-u", bridge, ...(probe ? ["--probe"] : [])],
        {
          cwd: root,
          env,
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let buffer = "",
        bytes = 0,
        result,
        error,
        settled = false;
      const finish = (failure, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        failure ? reject(failure) : resolveResult(value);
      };
      const abort = () => {
        error = new HttpError(409, "视频任务已取消");
        kill(child);
      };
      const timer = setTimeout(
        () => {
          error = new HttpError(
            504,
            probe
              ? "ViNote 依赖检查超时"
              : "视频转录超过60分钟，原文件保留，请缩短视频后重试",
          );
          kill(child);
        },
        probe ? 15000 : 3600000,
      );
      signal?.addEventListener("abort", abort, { once: true });
      child.on("error", () =>
        finish(
          new HttpError(503, "ViNote Python 进程启动失败，请检查本机安装"),
        ),
      );
      child.stdin.on("error", () => {});
      child.stderr.on("data", () => {}); // upstream text stays private; UI gets typed events only
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        bytes += Buffer.byteLength(chunk);
        buffer += chunk;
        if (bytes > 12 * 1024 * 1024) {
          error = new HttpError(422, "转录结果过大，请分段处理");
          kill(child);
          return;
        }
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (probe) result = event;
            else if (event.type === "result") result = event;
            else if (event.type === "error")
              error = new HttpError(422, event.message);
            else if (event.type === "progress")
              onProgress?.(String(event.message).slice(0, 180));
          } catch {
            error = new HttpError(502, "ViNote 返回了无效的转录数据");
            kill(child);
          }
        }
      });
      child.on("close", (code) =>
        finish(
          error ||
            (signal?.aborted
              ? new HttpError(409, "视频任务已取消")
              : code !== 0 || !result
                ? new HttpError(502, "ViNote 转录未完成，请检查依赖或重试")
                : null),
          result,
        ),
      );
      child.stdin.end(probe ? "" : JSON.stringify(input) + "\n");
    });
  }
  return {
    async status() {
      if (!cached || Date.now() - cached.at > 15000) {
        try {
          cached = {
            at: Date.now(),
            data: await execute(null, { probe: true }),
          };
        } catch (e) {
          cached = {
            at: Date.now(),
            data: {
              ready: false,
              missing: [e.message],
              revision: VIDEO_REVISION,
            },
          };
        }
      }
      return cached.data;
    },
    transcribe: (input, hooks) => execute(input, hooks),
  };
}
