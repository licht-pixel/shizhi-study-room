import { parentPort, workerData } from "node:worker_threads";
import { pipeline, env } from "@huggingface/transformers";
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.cacheDir = workerData.modelPath + "/.cache";
const extractor = await pipeline(
  "feature-extraction",
  workerData.modelPath.replaceAll("\\", "/"),
  {
    dtype: "q8",
    device: "cpu",
    local_files_only: true,
    session_options: {
      intraOpNumThreads: workerData.threads || 4,
      interOpNumThreads: 1,
      logSeverityLevel: 3,
    },
  },
);
parentPort.postMessage({ ready: true });
parentPort.on("message", async ({ id, text, kind }) => {
  try {
    const prefix =
      kind === "query" ? "为这个句子生成表示以用于检索相关文章：" : "";
    const tokens = extractor.tokenizer.encode(text, {
      add_special_tokens: false,
    });
    const windows = [];
    for (let start = 0; start < tokens.length; start += 416) {
      const input =
        prefix +
        extractor.tokenizer.decode(tokens.slice(start, start + 480), {
          skip_special_tokens: true,
        });
      const tensor = await extractor(input, {
        pooling: "cls",
        normalize: true,
      });
      windows.push(tensor.tolist()[0]);
      if (start + 480 >= tokens.length) break;
    }
    parentPort.postMessage({ id, vectors: windows });
  } catch {
    parentPort.postMessage({ id, error: "EMBEDDING_FAILED" });
  }
});
