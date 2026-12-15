import { parentPort, workerData } from "node:worker_threads";
import { readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { saveJson, loadJson } from "./cloud-cache.mjs";
import { inspectPdfText } from "./pdf-recognition.mjs";
const hash = (data) => createHash("sha256").update(data).digest("hex");
async function prepare({
  input,
  output,
  sha256,
  splitPolicy,
  tier = "auto",
  maxPages,
  partPages = 200,
  partBytes = 200000000,
}) {
  const signature = `${sha256}:split-v2:${splitPolicy}:${tier}:${partPages}:${partBytes}`;
  mkdirSync(output, { recursive: true });
  const manifest = join(output, "plan.json");
  const cached = loadJson(manifest, 1024 * 1024);
  if (
    cached?.signature === signature &&
    Number.isInteger(cached.pageCount) &&
    cached.pageCount > 0 &&
    cached.pageCount <= maxPages &&
    Array.isArray(cached.parts) &&
    cached.parts.length <= maxPages
  ) {
    let next = 1;
    const good = cached.parts.every((p) => {
      if (
        !/^part-\d{4}\.pdf$/.test(p.file) ||
        p.start !== next ||
        !Number.isInteger(p.end) ||
        p.end < p.start ||
        p.end - p.start + 1 > partPages ||
        typeof p.is_ocr !== "boolean" ||
        p.size > partBytes
      )
        return false;
      next = p.end + 1;
      try {
        return (
          statSync(join(output, p.file)).size === p.size &&
          hash(readFileSync(join(output, p.file))) === p.sha256
        );
      } catch {
        return false;
      }
    });
    if (good && next === cached.pageCount + 1) return cached;
  }
  const bytes = readFileSync(input);
  if (hash(bytes) !== sha256) throw new Error("CHECKSUM_MISMATCH");
  let doc;
  try {
    doc = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
  } catch {
    throw new Error("INVALID_PDF");
  }
  const pageCount = doc.getPageCount();
  if (!pageCount) throw new Error("INVALID_PDF");
  if (pageCount > maxPages) throw new Error("PAGE_LIMIT");
  if (
    splitPolicy === "single" &&
    (pageCount > partPages || bytes.length > partBytes)
  )
    throw new Error("CLOUD_SPLIT_REQUIRED");
  const recognition =
    tier === "ocr"
      ? { strategy: "forced-ocr", pageCount, sparsePages: [] }
      : await inspectPdfText(bytes, pageCount);
  const sparsePages = new Set(recognition.sparsePages);
  const parts = [];
  let totalBytes = 0;
  async function emit(start, end) {
    let data;
    if (start === 1 && end === pageCount && bytes.length <= partBytes)
      data = bytes;
    else {
      const part = await PDFDocument.create();
      const pages = await part.copyPages(
        doc,
        Array.from({ length: end - start + 1 }, (_, i) => start - 1 + i),
      );
      for (const page of pages) part.addPage(page);
      data = await part.save({ useObjectStreams: true });
    }
    if (data.length > partBytes) {
      if (start === end) throw new Error("CLOUD_PART_TOO_LARGE");
      const mid = Math.floor((start + end) / 2);
      await emit(start, mid);
      await emit(mid + 1, end);
      return;
    }
    totalBytes += data.length;
    if (totalBytes > 1024 * 1024 * 1024)
      throw new Error("CLOUD_RESULT_TOO_LARGE");
    const file = `part-${String(parts.length + 1).padStart(4, "0")}.pdf`;
    writeFileSync(join(output, file), data, { mode: 0o600 });
    const is_ocr =
      tier === "ocr" ||
      Array.from({ length: end - start + 1 }, (_, i) => start + i).some((p) =>
        sparsePages.has(p),
      );
    parts.push({
      file,
      start,
      end,
      size: data.length,
      sha256: hash(data),
      is_ocr,
    });
  }
  for (let start = 1; start <= pageCount; start += partPages)
    await emit(start, Math.min(pageCount, start + partPages - 1));
  const result = { signature, pageCount, parts, recognition };
  saveJson(manifest, result);
  return result;
}
try {
  parentPort.postMessage({ result: await prepare(workerData) });
} catch (e) {
  parentPort.postMessage({
    error: [
      "CHECKSUM_MISMATCH",
      "INVALID_PDF",
      "PAGE_LIMIT",
      "CLOUD_SPLIT_REQUIRED",
      "CLOUD_PART_TOO_LARGE",
      "CLOUD_RESULT_TOO_LARGE",
    ].includes(e.message)
      ? e.message
      : "INVALID_PDF",
  });
}
