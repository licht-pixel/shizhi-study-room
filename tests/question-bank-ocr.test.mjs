import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import {
  imageHeader,
  orientationMatrix,
  validateQuestionImages,
  questionImagesToPdf,
} from "../src/components/question-bank-images.js";
import {
  questionPageText,
  quotePageRange,
} from "../server/question-bank-pages.mjs";
import { inspectPdfText } from "../server/documents/pdf-recognition.mjs";
import { prepareCloudPdf } from "../server/documents/split-pdf.mjs";
import { fixture, edition, png } from "./helpers/document-v2.mjs";
const root = resolve("artifacts/question-bank-ocr-20261012/tests");
mkdirSync(root, { recursive: true });
const photo = (name = "scan.png", w = 100, h = 60) =>
  new File([png(w, h)], name, { type: "image/png" });
test("图片导入限制：混选、空文件、超数量/大小与扩展名欺骗不会悄悄跳过", async () => {
  assert.throws(() => validateQuestionImages([]));
  assert.throws(() =>
    validateQuestionImages([photo(), new File(["x"], "paper.pdf")]),
  );
  assert.throws(() =>
    validateQuestionImages(Array.from({ length: 21 }, () => photo())),
  );
  assert.throws(() => validateQuestionImages([new File([], "empty.png")]));
  assert.throws(() =>
    validateQuestionImages([{ name: "large.png", size: 13 * 1024 * 1024 }]),
  );
  assert.throws(() =>
    validateQuestionImages(
      Array.from({ length: 9 }, () => ({
        name: "large.png",
        size: 12 * 1024 * 1024,
      })),
    ),
  );
  await assert.rejects(
    questionImagesToPdf([{ file: photo("fake.jpg") }]),
    /后缀/,
  );
  assert.throws(() => imageHeader(new Uint8Array([1, 2, 3])), /损坏/);
  const huge = new Uint8Array(png());
  new DataView(huge.buffer).setUint32(16, 16001);
  assert.throws(() => imageHeader(huge), /像素/);
  const invalid = new Uint8Array(png());
  invalid.fill(0, 41, invalid.length - 12);
  await assert.rejects(
    questionImagesToPdf([{ file: new File([invalid], "bad.png") }]),
    /无法解码/,
  );
});
test("图片按排序/旋转分页，原图哈希和文件名可追溯；取消不交付半文件", async () => {
  const first = photo("第2题.png", 100, 60),
    second = photo("第1题.png", 80, 120);
  const reports = [];
  const file = await questionImagesToPdf(
    [
      { file: first, rotation: 90 },
      { file: second, rotation: 0 },
    ],
    { onProgress: (x) => reports.push(x) },
  );
  assert.match(file.name, /2页图片.pdf$/);
  const pdf = await PDFDocument.load(await file.arrayBuffer());
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(
    pdf.getPages().map((p) => [p.getWidth(), p.getHeight()]),
    [
      [60, 100],
      [80, 120],
    ],
  );
  const meta = JSON.parse(pdf.getSubject());
  assert.deepEqual(
    meta.pages.map((p) => p.filename),
    [first.name, second.name],
  );
  assert.equal(
    meta.pages[0].sha256,
    createHash("sha256")
      .update(new Uint8Array(await first.arrayBuffer()))
      .digest("hex"),
  );
  assert.equal(reports.length, 2);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    questionImagesToPdf([{ file: first }], { signal: abort.signal }),
    { name: "AbortError" },
  );
  await assert.rejects(
    questionImagesToPdf([{ file: first, rotation: 13 }]),
    /角度/,
  );
});
test("EXIF八种方向矩阵均落在正坐标页面；JPEG短/非法EXIF不越界", () => {
  for (let n = 1; n <= 8; n++) {
    const [a, b, c, d, e, f] = orientationMatrix(n, 100, 60),
      points = [
        [0, 0],
        [100, 0],
        [0, 60],
        [100, 60],
      ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    assert.equal(Math.min(...points.map((x) => x[0])), 0);
    assert.equal(Math.min(...points.map((x) => x[1])), 0);
    assert.equal(Math.max(...points.map((x) => x[0])), n >= 5 ? 60 : 100);
    assert.equal(Math.max(...points.map((x) => x[1])), n >= 5 ? 100 : 60);
  }
  const exif = Buffer.alloc(36);
  exif[0] = 255;
  exif[1] = 216;
  exif[2] = 255;
  exif[3] = 225;
  exif.writeUInt16BE(32, 4);
  exif.write("Exif\0\0", 6, "ascii");
  exif.write("II", 12);
  exif.writeUInt16LE(42, 14);
  exif.writeUInt32LE(8, 16);
  exif.writeUInt16LE(1, 20);
  exif.writeUInt16LE(0x112, 22);
  exif.writeUInt16LE(3, 24);
  exif.writeUInt32LE(1, 26);
  exif.writeUInt16LE(6, 30);
  const sof = Buffer.from([255, 192, 0, 8, 8, 0, 60, 0, 100, 1, 255, 217]);
  assert.equal(imageHeader(Buffer.concat([exif, sof])).orientation, 6);
  exif.writeUInt32LE(0xffffffff, 16);
  assert.equal(imageHeader(Buffer.concat([exif, sof])).orientation, 1);
});
test("PDF文字层自动检测与强制OCR：扫描段启用、文本段不强制、旧缓存失效", async () => {
  const pdf = await PDFDocument.create();
  pdf
    .addPage()
    .drawText(
      "Text layer contains enough legible words and numbers 123456789.",
    );
  pdf.addPage();
  const bytes = await pdf.save(),
    dir = mkdtempSync(join(root, "plan-"));
  writeFileSync(join(dir, "input.pdf"), bytes);
  const inspection = await inspectPdfText(bytes, 2);
  assert.deepEqual(inspection.sparsePages, [2]);
  const args = {
    input: join(dir, "input.pdf"),
    output: join(dir, "parts"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    splitPolicy: "auto",
    maxPages: 1000,
    partPages: 1,
    signal: new AbortController().signal,
  };
  const plan = await prepareCloudPdf(args);
  assert.deepEqual(
    plan.parts.map((p) => p.is_ocr),
    [false, true],
  );
  const forced = await prepareCloudPdf({ ...args, tier: "ocr" });
  assert.deepEqual(
    forced.parts.map((p) => p.is_ocr),
    [true, true],
  );
  assert.notEqual(forced.signature, plan.signature);
  const broken = await inspectPdfText(Buffer.from("not a pdf"), 2);
  assert.deepEqual(broken.sparsePages, [1, 2]);
});
test("引用页码只从真实原文唯一位置确定，跨页与重复引文不猜页", () => {
  const { text, ranges } = questionPageText([
    { page_number: 3, body: "第三页题干 唯一引用" },
    { page_number: 4, body: "第四页答案 唯一引用" },
  ]);
  assert.deepEqual(quotePageRange(text, ranges, "第三页题干"), {
    page_from: 3,
    page_to: 3,
  });
  assert.deepEqual(quotePageRange(text, ranges, "第四页答案"), {
    page_from: 4,
    page_to: 4,
  });
  assert.deepEqual(quotePageRange(text, ranges, "唯一引用"), {});
  assert.deepEqual(
    quotePageRange(
      text,
      ranges,
      text.slice(text.indexOf("第三页题干"), text.indexOf("第四页答案") + 5),
    ),
    { page_from: 3, page_to: 4 },
  );
  assert.deepEqual(quotePageRange(text, ranges, "伪造引文"), {});
  assert.deepEqual(
    quotePageRange(text, ranges, "第四页答案", 0, ranges[0].end),
    {},
  );
});
test("OCR失败任务升级识别：新云同意、账号隔离、参数校验、失败后成功与不重复入库", async (t) => {
  const tiers = [];
  let pass = 0;
  const f = await fixture(t, {
    parser: async (args) => {
      tiers.push(args.tier);
      if (pass++ === 0) throw Error("CLOUD_FAILED");
      return edition(args.output, "OCR retry synthetic text");
    },
  });
  const j = await f.upload();
  await f.documents.drain();
  const path = `/document-jobs/${j.id}/retry`;
  assert.equal((await f.request(path, "POST", { tier: "ocr" })).status, 412);
  assert.equal(
    (await f.request(path, "POST", { tier: "guess", cloudConsent: true }))
      .status,
    400,
  );
  assert.equal(
    (
      await f.request(path, "POST", {
        tier: "ocr",
        fresh: "true",
        cloudConsent: true,
      })
    ).status,
    400,
  );
  assert.equal(
    (await f.request(path, "POST", { tier: "ocr", cloudConsent: true }, "bob"))
      .status,
    404,
  );
  const retried = await f.request(path, "POST", {
    tier: "ocr",
    fresh: true,
    cloudConsent: true,
  });
  assert.equal(retried.status, 200);
  assert.equal(retried.data.tier, "ocr");
  await f.documents.drain();
  const ready = (await f.request(`/document-jobs/${j.id}`)).data;
  assert.equal(ready.status, "ready");
  assert.deepEqual(tiers, ["auto", "ocr"]);
  assert.equal(
    (await f.request(path, "POST", { tier: "ocr", cloudConsent: true })).status,
    409,
  );
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM knowledge WHERE user_id='alice'").get()
      .n,
    1,
  );
});
test("强制OCR重建保留旧版：失败不切换，成功后旧版依然可用于题目对照", async (t) => {
  let pass = 0;
  const f = await fixture(t, {
    parser: async (args) => {
      assert.equal(args.tier, pass === 0 ? "auto" : "ocr");
      if (pass === 1) throw Error("CLOUD_FAILED");
      return edition(
        args.output,
        pass === 0 ? "Old original source" : "New OCR source",
      );
    },
  });
  const j = await f.upload();
  await f.documents.drain();
  const original = (await f.request(`/document-jobs/${j.id}`)).data,
    ed = original.active_edition.edition_id,
    doc = original.doc_id,
    path = `/document-jobs/${j.id}/rebuild`;
  assert.equal((await f.request(path, "POST", { tier: "ocr" })).status, 412);
  pass = 1;
  assert.equal(
    (await f.request(path, "POST", { tier: "ocr", cloudConsent: true })).status,
    200,
  );
  await f.documents.drain();
  assert.equal(
    (await f.request(`/document-jobs/${j.id}`)).data.active_edition.edition_id,
    ed,
  );
  pass = 2;
  assert.equal(
    (
      await f.request(`/document-jobs/${j.id}/retry`, "POST", {
        tier: "ocr",
        fresh: true,
        cloudConsent: true,
      })
    ).status,
    200,
  );
  await f.documents.drain();
  const now = (await f.request(`/document-jobs/${j.id}`)).data;
  assert.equal(now.status, "ready");
  assert.notEqual(now.active_edition.edition_id, ed);
  const old = (await f.request(`/knowledge/${doc}/pages/1?edition=${ed}`)).data;
  assert.match(JSON.stringify(old), /Old original source/);
  assert.match(
    JSON.stringify((await f.request(`/knowledge/${doc}/pages/1`)).data),
    /New OCR source/,
  );
});
test("题库页面接入图片排序、OCR重试、原图与来源版本对照，不使用浏览器持久存储", () => {
  const page = readFileSync(
      new URL("../src/pages/QuestionBanks.jsx", import.meta.url),
      "utf8",
    ),
    preview = readFileSync(
      new URL("../src/components/question-bank-ocr.jsx", import.meta.url),
      "utf8",
    );
  for (const token of [
    "QuestionImageList",
    "questionImagesToPdf",
    "强制 OCR 重试并预估",
    "fresh: true",
    "setConsent(false)",
    "QuestionSourcePreview",
    "multiple",
    "图片不能与 PDF",
  ])
    assert.ok(page.includes(token), token);
  assert.match(preview, /source.edition_id/);
  assert.match(preview, /revokeObjectURL/);
  assert.match(preview, /StructuredPage/);
  assert.match(preview, /OriginalPdf/);
  assert.match(preview, /<dialog/);
  assert.match(preview, /showModal/);
  assert.match(preview, /onCancel/);
  assert.match(preview, /aria-label="题目原图与识别结果核对"/);
  assert.doesNotMatch(page + preview, /localStorage|sessionStorage/);
});
