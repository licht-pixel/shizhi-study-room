import { Worker } from "node:worker_threads";
export async function prepareCloudPdf(options) {
  const { signal, timeoutMs = 120000, ...workerData } = options;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./split-pdf-worker.mjs", import.meta.url),
      {
        workerData,
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 768 },
      },
    );
    worker.stdout.resume();
    worker.stderr.resume();
    let finished = false;
    const end = (err, data) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker.terminate().finally(() => (err ? reject(err) : resolve(data)));
    };
    const abort = () => end(signal.reason);
    const timer = setTimeout(
      () => end(new Error("PREPARE_TIMEOUT")),
      timeoutMs,
    );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    worker.on("message", (msg) =>
      end(msg.error ? new Error(msg.error) : null, msg.result),
    );
    worker.on("error", () => end(new Error("INVALID_PDF")));
    worker.on("exit", () => {
      if (!finished) end(new Error("INVALID_PDF"));
    });
  });
}
