import { randomUUID } from "node:crypto";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import yauzl from "yauzl";
import { SaxesParser } from "saxes";
import { HttpError } from "./security.mjs";

export function chunksOf(text, size = 850, overlap = 100) {
  const chunks = [];
  for (let start = 0; start < text.length; start += size - overlap) {
    chunks.push(text.slice(start, start + size));
    if (start + size >= text.length) break;
  }
  return chunks;
}
export { termsOf } from "./search-text.mjs";
export { retrieve } from "./retrieval.mjs";
export function addDocument(db, userId, title, body) {
  const id = randomUUID();
  db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(
    id,
    userId,
    title,
    body,
    new Date().toISOString(),
  );
  chunksOf(body).forEach((content, ordinal) =>
    db
      .prepare("INSERT INTO chunks VALUES(?,?,?,?,?)")
      .run(randomUUID(), id, userId, ordinal, content),
  );
  return id;
}
function docxText(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, validateEntrySizes: true },
      (error, zip) => {
        if (error) return reject(error);
        let total = 0,
          entries = 0,
          result = "";
        zip.on("error", reject);
        zip.on("entry", (entry) => {
          total += entry.uncompressedSize;
          if (
            ++entries > 2000 ||
            total > 24 * 1024 * 1024 ||
            entry.uncompressedSize > 8 * 1024 * 1024
          ) {
            zip.close();
            return reject(new Error("DOCX 解压尺寸超出限制"));
          }
          if (entry.fileName !== "word/document.xml") return zip.readEntry();
          zip.openReadStream(entry, (err, stream) => {
            if (err) return reject(err);
            const parts = [];
            stream.on("error", reject);
            stream.on("data", (b) => parts.push(b));
            stream.on("end", () => {
              try {
                const parser = new SaxesParser();
                let inText = false;
                parser.on("doctype", () => {
                  throw new Error("不支持文档自定义实体");
                });
                parser.on("opentag", (tag) => {
                  if (tag.name === "w:t") inText = true;
                  if (tag.name === "w:tab") result += "\t";
                });
                parser.on("closetag", (tag) => {
                  if (tag.name === "w:t") inText = false;
                  if (tag.name === "w:p") result += "\n";
                });
                parser.on("text", (t) => {
                  if (inText) result += t;
                });
                parser.write(Buffer.concat(parts).toString("utf8")).close();
                zip.readEntry();
              } catch (e) {
                zip.close();
                reject(e);
              }
            });
          });
        });
        zip.on("end", () => resolve(result));
        zip.readEntry();
      },
    );
  });
}
async function extractInternal(filename, buffer) {
  const ext = filename.toLowerCase().split(".").pop();
  if (["txt", "md"].includes(ext))
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  if (ext === "docx") return docxText(buffer);
  if (ext === "pdf")
    throw new Error("PDF 请通过知识库的 MinerU 云端上传入口导入");
  throw new Error(
    "此入口支持 TXT、Markdown 和 DOCX；PDF 请使用 MinerU 云端上传",
  );
}
export async function extractFile(filename, base64) {
  if (typeof base64 !== "string" || base64.length > 7 * 1024 * 1024)
    throw new HttpError(400, "文件最多 5MB");
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > 5 * 1024 * 1024) throw new HttpError(400, "文件最多 5MB");
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { filename, buffer },
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    const timeout = setTimeout(() => {
      worker.terminate();
      reject(new HttpError(400, "文档解析超过 20 秒，请拆分后重试"));
    }, 20000);
    const done = () => clearTimeout(timeout);
    worker.on("message", (message) => {
      done();
      if (message.error) reject(new HttpError(400, message.error));
      else resolve(message.text);
      worker.terminate();
    });
    worker.on("error", () => {
      done();
      reject(new HttpError(400, "文档解析失败，请检查文件或转为 TXT"));
    });
    worker.on("exit", (code) => {
      done();
      if (code !== 0) reject(new HttpError(400, "文档解析进程已中止"));
    });
  });
}
if (!isMainThread) {
  try {
    const text = await extractInternal(
      workerData.filename,
      Buffer.from(workerData.buffer),
    );
    parentPort.postMessage({ text });
  } catch (e) {
    parentPort.postMessage({ error: e.message.slice(0, 160) });
  }
}
