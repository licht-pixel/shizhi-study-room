import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cloudRequest } from "./cloud-http.mjs";
import { prepareCloudPdf } from "./split-pdf.mjs";
import { readCloudPackage } from "./cloud-zip.mjs";
import {
  DOCUMENT_SCHEMA,
  digest,
  saveBytes,
  validateEdition,
} from "./edition.mjs";
import { cleanDocumentText, contentListPages } from "./text.mjs";
import { cloudCode } from "./cloud-errors.mjs";
import { loadJson, saveJson } from "./cloud-cache.mjs";
const API = "https://mineru.net/api/v4";
export const parserAvailable = () => true;
export function createCloudParser({
  request = cloudRequest,
  prepare = prepareCloudPdf,
  pollMs = 3000,
  waitMs = 2 * 60 * 60 * 1000,
} = {}) {
  return async function parsePdf({
    input,
    output,
    sha256,
    tier = "auto",
    splitPolicy = "auto",
    token,
    cloudConsent,
    signal: parentSignal,
    onProgress,
    onPart = () => {},
    maxPages,
    maxCharacters,
  }) {
    parentSignal.throwIfAborted();
    if (!cloudConsent) throw new Error("CLOUD_CONFIRM_REQUIRED");
    if (!token) throw new Error("MINERU_TOKEN_REQUIRED");
    if (
      !["auto", "single"].includes(splitPolicy) ||
      !["auto", "ocr"].includes(tier)
    )
      throw new Error("INVALID_PARSER_RESULT");
    // Separate namespace: historic local OCR checkpoints/originals are untouched.
    const root = join(output, "cloud-v2");
    mkdirSync(root, { recursive: true });
    // Bind only in-flight batches to their credentials; completed packages remain reusable within their edition.
    const credentialFingerprint = createHash("sha256")
      .update("mineru-cloud-v2\0" + token)
      .digest("hex");
    const controller = new AbortController();
    const signal = AbortSignal.any([
      parentSignal,
      controller.signal,
      AbortSignal.timeout(waitMs),
    ]);
    try {
      onProgress({ stage: "preparing", done: 0, total: 0 });
      const plan = await prepare({
        input,
        output: root,
        sha256,
        splitPolicy,
        tier,
        maxPages,
        signal,
      });
      if (!plan?.pageCount || !Array.isArray(plan.parts) || !plan.parts.length)
        throw new Error("INVALID_PARSER_RESULT");
      const progress = plan.parts.map(() => 0),
        results = new Array(plan.parts.length);
      const report = (stage) =>
        onProgress({
          stage,
          done: progress.reduce((a, b) => a + b, 0),
          total: plan.pageCount,
        });
      async function api(path, json) {
        const response = await request({
          url: `${API}${path}`,
          method: json ? "POST" : "GET",
          token,
          json,
          signal,
        });
        let data;
        try {
          data = JSON.parse(response.body.toString("utf8"));
        } catch {
          throw new Error(cloudCode(response.status));
        }
        if (response.status !== 200 || data.code !== 0)
          throw new Error(cloudCode(response.status, data.code));
        return data.data;
      }
      async function partWork(index) {
        const part = plan.parts[index],
          count = part.end - part.start + 1;
        const useOcr = tier === "ocr" || part.is_ocr === true;
        const signature = `${sha256}:cloud-v3:vlm:${tier}:${useOcr ? "ocr" : "text"}:${part.sha256}`;
        const statePath = join(root, `${part.file}.state.json`),
          resultPath = join(root, `${part.file}.result.json`),
          rawPath = join(root, `${part.file}.raw.json`);
        const packagePath = join(root, part.file + ".package.zip");
        const receiptPath = join(root, part.file + ".package.json");
        const cached = loadJson(resultPath);
        const publishPart = (record) => {
          validateEdition(record, output, {
            startPage: part.start,
            maxCharacters,
          });
          if (record.pages.length !== count)
            throw new Error("INVALID_PARSER_RESULT");
          onPart({
            part,
            pages: record.pages,
            assets: record.assets,
            schema_version: DOCUMENT_SCHEMA,
            total: plan.pageCount,
          });
          results[index] = record;
          progress[index] = count;
          report("cloud_parsing");
        };
        if (
          cached?.signature === signature &&
          cached.schema_version === DOCUMENT_SCHEMA
        ) {
          let valid = false;
          try {
            validateEdition(cached, output, {
              startPage: part.start,
              maxCharacters,
            });
            valid = cached.pages.length === count;
          } catch {
            /* Rebuild only from this edition's complete package, never v1 text caches. */
          }
          if (valid) {
            publishPart(cached);
            return;
          }
        }
        async function acceptPackage(bytes) {
          const { list, assetMap, assets } = await readCloudPackage(
            bytes,
            output,
          );
          saveJson(rawPath, { signature, list });
          const pages = contentListPages(list, part, maxCharacters, assetMap);
          const record = {
            schema_version: DOCUMENT_SCHEMA,
            signature,
            pages,
            assets,
          };
          validateEdition(record, output, {
            startPage: part.start,
            maxCharacters,
          });
          saveJson(resultPath, record);
          publishPart(record);
        }
        const receipt = loadJson(receiptPath);
        if (receipt?.signature === signature && existsSync(packagePath)) {
          const bytes = readFileSync(packagePath);
          if (digest(bytes) === receipt.sha256) {
            await acceptPackage(bytes);
            return;
          }
        }
        let state = loadJson(statePath, 65536);
        if (
          state?.signature !== signature ||
          state.credentialFingerprint !== credentialFingerprint ||
          state.reset ||
          typeof state.batchId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(state.batchId)
        )
          state = null;
        const dataId = `${sha256.slice(0, 32)}-${part.start}-${part.end}`;
        async function upload() {
          report("cloud_upload");
          const response = await request({
            url: state.uploadUrl,
            method: "PUT",
            file: join(root, part.file),
            signal,
            maxBytes: 1024 * 1024,
            timeoutMs: 10 * 60 * 1000,
          });
          if (response.status < 200 || response.status >= 300) {
            if ([401, 403, 404].includes(response.status)) {
              state.reset = true;
              saveJson(statePath, state);
              throw new Error("CLOUD_UPLOAD_EXPIRED");
            }
            throw new Error("CLOUD_NETWORK");
          }
          state.uploadedAt = Date.now();
          saveJson(statePath, state);
        }
        if (!state) {
          report("cloud_upload");
          const batch = await api("/file-urls/batch", {
            files: [{ name: part.file, data_id: dataId, is_ocr: useOcr }],
            model_version: "vlm",
            enable_formula: true,
            enable_table: true,
            language: "ch",
          });
          if (
            !/^[a-zA-Z0-9_-]{1,128}$/.test(batch?.batch_id || "") ||
            !Array.isArray(batch?.file_urls) ||
            batch.file_urls.length !== 1 ||
            typeof batch.file_urls[0] !== "string"
          )
            throw new Error("INVALID_PARSER_RESULT");
          state = {
            signature,
            credentialFingerprint,
            batchId: batch.batch_id,
            uploadUrl: batch.file_urls[0],
            createdAt: Date.now(),
            uploadedAt: null,
          };
          saveJson(statePath, state);
          await upload();
        }
        let transient = 0;
        while (true) {
          signal.throwIfAborted();
          let batch;
          try {
            batch = await api(`/extract-results/batch/${state.batchId}`);
            transient = 0;
          } catch (e) {
            if (e.message === "CLOUD_EXPIRED") {
              state.reset = true;
              saveJson(statePath, state);
            }
            if (
              ["CLOUD_NETWORK", "CLOUD_TIMEOUT", "CLOUD_QUOTA"].includes(
                e.message,
              ) &&
              ++transient <= 3
            ) {
              await delay(Math.max(pollMs, 1000) * 2 ** transient, null, {
                signal,
              });
              continue;
            }
            throw e;
          }
          if (
            !Array.isArray(batch?.extract_result) ||
            batch.extract_result.length !== 1
          )
            throw new Error("INVALID_PARSER_RESULT");
          const item = batch.extract_result[0];
          if (
            (item.data_id !== undefined && item.data_id !== dataId) ||
            (item.file_name !== undefined && item.file_name !== part.file)
          )
            throw new Error("INVALID_PARSER_RESULT");
          if (item.state === "failed") {
            state.reset = true;
            saveJson(statePath, state);
            throw new Error("CLOUD_FAILED");
          }
          if (item.state === "done") {
            if (typeof item.full_zip_url !== "string")
              throw new Error("INVALID_PARSER_RESULT");
            report("cloud_download");
            const zip = await request({
              url: item.full_zip_url,
              signal,
              maxBytes: 256 * 1024 * 1024,
              timeoutMs: 5 * 60 * 1000,
            });
            if (zip.status !== 200) throw new Error("CLOUD_NETWORK");
            saveBytes(packagePath, zip.body);
            saveJson(receiptPath, {
              signature,
              sha256: digest(zip.body),
              size: zip.body.length,
            });
            await acceptPackage(zip.body);
            // Keep the batch ID, not obsolete signed upload capabilities, after retrieval.
            saveJson(statePath, {
              signature,
              credentialFingerprint,
              batchId: state.batchId,
              completedAt: Date.now(),
            });
            report("cloud_parsing");
            return;
          }
          if (
            !["waiting-file", "pending", "running", "converting"].includes(
              item.state,
            )
          )
            throw new Error("INVALID_PARSER_RESULT");
          if (item.state === "waiting-file") {
            if (
              !state.uploadUrl ||
              !Number.isFinite(state.createdAt) ||
              Date.now() - state.createdAt >= 24 * 60 * 60 * 1000
            ) {
              state.reset = true;
              saveJson(statePath, state);
              throw new Error("CLOUD_UPLOAD_EXPIRED");
            }
            if (!state.uploadedAt) await upload();
          }
          const done = item.extract_progress?.extracted_pages;
          if (Number.isInteger(done) && done >= 0 && done <= count)
            progress[index] = done;
          report(item.state === "running" ? "cloud_parsing" : "cloud_queue");
          await delay(pollMs, null, { signal });
        }
      }
      // Two cloud segments in flight; no local OCR workers or fallback.
      let next = 0,
        firstError;
      await Promise.all(
        Array.from({ length: Math.min(2, plan.parts.length) }, async () => {
          try {
            while (next < plan.parts.length) {
              signal.throwIfAborted();
              await partWork(next++);
            }
          } catch (e) {
            if (!firstError) firstError = e;
            controller.abort(e);
          }
        }),
      );
      if (firstError) throw firstError;
      signal.throwIfAborted();
      const pages = results
        .flatMap((record) => record.pages)
        .map((p) => ({ ...p, text: cleanDocumentText(p.text) }));
      if (pages.map((p) => p.text).join("\n\n").length > maxCharacters)
        throw new Error("CHARACTER_LIMIT");
      report("indexing");
      return {
        schema_version: DOCUMENT_SCHEMA,
        sha256,
        parser: `MinerU Cloud v4 · vlm${tier === "ocr" || plan.parts.some((p) => p.is_ocr) ? " · OCR" : ""}`,
        pages,
        assets: [
          ...new Map(
            results.flatMap((r) => r.assets).map((a) => [a.id, a]),
          ).values(),
        ],
      };
    } catch (e) {
      if (parentSignal.aborted) throw parentSignal.reason;
      if (e.name === "TimeoutError" || signal.reason?.name === "TimeoutError")
        throw new Error("CLOUD_TIMEOUT");
      throw e;
    }
  };
}
export const parsePdf = createCloudParser();
