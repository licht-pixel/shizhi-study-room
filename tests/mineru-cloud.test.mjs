import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { zipSync, strToU8 } from "fflate";
import { prepareCloudPdf } from "../server/documents/split-pdf.mjs";
import { createCloudParser } from "../server/documents/parser.mjs";
import { cloudRequest, cloudUrl } from "../server/documents/cloud-http.mjs";
import { readCloudContentList } from "../server/documents/cloud-zip.mjs";
import {
  contentListPages,
  cleanDocumentText,
} from "../server/documents/text.mjs";
import { cloudCode } from "../server/documents/cloud-errors.mjs";
const root = resolve("artifacts/mineru-cloud-20261003/tests");
mkdirSync(root, { recursive: true });
const dir = () => mkdtempSync(join(root, "cloud-"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const signal = () => new AbortController().signal;
const zip = (list) =>
  Buffer.from(
    zipSync({
      "sample_content_list.json": strToU8(JSON.stringify(list)),
      "images/ignore.png": new Uint8Array([1, 2]),
    }),
  );
async function pdfFixture(n) {
  const directory = dir(),
    pdf = await PDFDocument.create();
  for (let i = 0; i < n; i++) pdf.addPage([200 + i, 400]);
  const bytes = await pdf.save(),
    input = join(directory, "source.pdf");
  writeFileSync(input, bytes);
  return {
    input,
    output: join(directory, "parts"),
    sha256: hash(bytes),
    splitPolicy: "auto",
    maxPages: 1000,
    signal: signal(),
  };
}

test("549 页真正拆为 200+200+149；保持页序、原件哈希与可恢复分段", async () => {
  const f = await pdfFixture(549),
    plan = await prepareCloudPdf(f);
  assert.deepEqual(
    plan.parts.map((p) => [p.start, p.end]),
    [
      [1, 200],
      [201, 400],
      [401, 549],
    ],
  );
  for (const p of plan.parts) {
    const bytes = readFileSync(join(f.output, p.file)),
      pdf = await PDFDocument.load(bytes);
    assert.equal(hash(bytes), p.sha256);
    assert.equal(pdf.getPageCount(), p.end - p.start + 1);
    assert.equal(pdf.getPage(0).getWidth(), 199 + p.start);
    assert.equal(pdf.getPage(pdf.getPageCount() - 1).getWidth(), 199 + p.end);
  }
  assert.equal(hash(readFileSync(f.input)), f.sha256);
  assert.deepEqual(await prepareCloudPdf(f), plan);
  writeFileSync(join(f.output, plan.parts[0].file), "tampered");
  const restored = await prepareCloudPdf(f);
  assert.equal(
    hash(readFileSync(join(f.output, restored.parts[0].file))),
    restored.parts[0].sha256,
  );
  await assert.rejects(
    prepareCloudPdf({ ...f, splitPolicy: "single" }),
    /CLOUD_SPLIT_REQUIRED/,
  );
  await assert.rejects(prepareCloudPdf({ ...f, maxPages: 548 }), /PAGE_LIMIT/);
});
test("按字节进一步二分、单页过大与损坏 PDF 安全失败", async () => {
  const f = await pdfFixture(20);
  const perPage = await prepareCloudPdf({ ...f, partPages: 1 });
  const limit = Math.max(...perPage.parts.map((p) => p.size)) + 40;
  const plan = await prepareCloudPdf({ ...f, partBytes: limit });
  assert.ok(plan.parts.length > 1);
  assert.ok(plan.parts.every((p) => p.size <= limit));
  await assert.rejects(
    prepareCloudPdf({ ...f, partBytes: 5 }),
    /CLOUD_PART_TOO_LARGE/,
  );
  writeFileSync(f.input, "not PDF");
  await assert.rejects(
    prepareCloudPdf({ ...f, sha256: hash(readFileSync(f.input)) }),
    /INVALID_PDF/,
  );
  const c = new AbortController();
  c.abort();
  await assert.rejects(prepareCloudPdf({ ...f, signal: c.signal }), {
    name: "AbortError",
  });
  await assert.rejects(
    prepareCloudPdf({ ...f, timeoutMs: 1 }),
    /PREPARE_TIMEOUT/,
  );
});
test("Base64 不计入正文，保留图注、表格、公式、原页号与空白页", () => {
  const list = [
    {
      type: "text",
      page_idx: 0,
      text: `正文 ![示意](data:image/png;base64,${"A".repeat(2100000)}) 后续 [链接](https://example.com)`,
    },
    { type: "equation", page_idx: 0, text: "E=mc^2" },
    {
      type: "table",
      page_idx: 1,
      table_caption: ["表一"],
      table_body: "<table><tr><td>面积</td><td>42</td></tr></table>",
      table_footnote: ["单位"],
    },
    {
      type: "image",
      page_idx: 1,
      img_path: "secret-image",
      image_caption: ["图注"],
    },
    {
      type: "code",
      page_idx: 1,
      code_body: "print(1)",
      code_caption: ["示例"],
    },
  ];
  const pages = contentListPages(list, { start: 201, end: 203 }, 500);
  assert.deepEqual(
    pages.map((p) => p.page_number),
    [201, 202, 203],
  );
  assert.equal(pages[2].text, "");
  assert.match(pages[0].text, /后续 \[链接\]/);
  assert.match(pages[0].text, /E=mc/);
  assert.ok(!pages[0].text.includes("base64"));
  assert.match(pages[1].text, /面积.*42/);
  assert.match(pages[1].text, /图注/);
  assert.ok(!JSON.stringify(pages).includes("secret-image"));
  assert.equal(
    cleanDocumentText("a<img src='data:image/png;base64,AAAA'>b\0"),
    "ab",
  );
  assert.throws(
    () =>
      contentListPages([{ type: "text", page_idx: 3, text: "x" }], {
        start: 1,
        end: 3,
      }),
    /INVALID/,
  );
  assert.throws(
    () =>
      contentListPages([{ type: "unknown", page_idx: 0 }], {
        start: 1,
        end: 1,
      }),
    /INVALID/,
  );
  assert.throws(
    () =>
      contentListPages(
        [{ type: "text", page_idx: 0, text: "x".repeat(50) }],
        { start: 1, end: 1 },
        40,
      ),
    /CHARACTER_LIMIT/,
  );
});
test("ZIP 仅提取唯一 content_list JSON，拒绝缺失、重复与路径穿越", async () => {
  assert.deepEqual(await readCloudContentList(zip([])), []);
  for (const files of [
    { "readme.md": strToU8("x") },
    {
      "a_content_list.json": strToU8("[]"),
      "b_content_list.json": strToU8("[]"),
    },
    { "../content_list.json": strToU8("[]") },
    { "content_list.json": strToU8("not-json") },
  ])
    await assert.rejects(
      readCloudContentList(Buffer.from(zipSync(files))),
      /INVALID/,
    );
  await assert.rejects(readCloudContentList(Buffer.from("bad zip")), /INVALID/);
});

function protocol({
  failPart = 0,
  waiting = false,
  pending = false,
  unauthorized = false,
  total = 403,
  ocrByPart = [],
} = {}) {
  const calls = [],
    batches = new Map();
  let serial = 0,
    failed = failPart,
    hold = pending;
  const prepare = async ({ output }) => {
    mkdirSync(output, { recursive: true });
    const parts = [];
    for (let start = 1; start <= total; start += 200) {
      const file = `part-${String(parts.length + 1).padStart(4, "0")}.pdf`,
        bytes = Buffer.from(`PDF-fixture-${start}`);
      writeFileSync(join(output, file), bytes);
      parts.push({
        file,
        start,
        end: Math.min(total, start + 199),
        size: bytes.length,
        sha256: hash(bytes),
        is_ocr: ocrByPart[parts.length] === true,
      });
    }
    return { pageCount: total, parts };
  };
  const request = async (options) => {
    options.signal.throwIfAborted();
    calls.push({ ...options, signal: undefined });
    const url = new URL(options.url);
    if (url.hostname === "mineru.net") {
      assert.ok(
        ["fixture-token-only", "different-fixture-cloud-token"].includes(
          options.token,
        ),
      );
      if (unauthorized)
        return {
          status: 401,
          body: Buffer.from(
            JSON.stringify({ code: "A0202", msg: "SECRET_UPSTREAM" }),
          ),
        };
      if (options.method === "POST") {
        assert.equal(url.pathname, "/api/v4/file-urls/batch");
        assert.equal(options.json.model_version, "vlm");
        assert.equal(options.json.files.length, 1);
        const id = `batch-${++serial}`;
        batches.set(id, { ...options.json.files[0], uploaded: false });
        return {
          status: 200,
          body: Buffer.from(
            JSON.stringify({
              code: 0,
              data: {
                batch_id: id,
                file_urls: [`https://upload.example/${id}`],
              },
            }),
          ),
        };
      }
      const id = url.pathname.split("/").pop(),
        b = batches.get(id);
      assert.ok(b);
      let state = hold ? "pending" : !b.uploaded ? "waiting-file" : "done";
      if (failed && b.name === `part-${String(failed).padStart(4, "0")}.pdf`) {
        state = "failed";
      }
      return {
        status: 200,
        body: Buffer.from(
          JSON.stringify({
            code: 0,
            data: {
              extract_result: [
                {
                  state,
                  data_id: b.data_id,
                  file_name: b.name,
                  full_zip_url: `https://results.example/${id}`,
                },
              ],
            },
          }),
        ),
      };
    }
    assert.equal(options.token, undefined);
    assert.equal(options.json, undefined);
    if (url.hostname === "upload.example") {
      assert.equal(options.method, "PUT");
      const b = batches.get(url.pathname.slice(1));
      if (!waiting) b.uploaded = true;
      return { status: 200, body: Buffer.alloc(0) };
    }
    const b = batches.get(url.pathname.slice(1));
    assert.ok(b);
    return {
      status: 200,
      body: zip([
        { type: "text", page_idx: 0, text: `original segment ${b.data_id}` },
      ]),
    };
  };
  return {
    request,
    prepare,
    calls,
    batches,
    setFail: (n) => (failed = n),
    setHold: (n) => (hold = n),
  };
}
function parserRun(p, output = dir(), extra = {}) {
  return {
    parser: createCloudParser({
      request: p.request,
      prepare: p.prepare,
      pollMs: 5,
      waitMs: 2000,
    }),
    args: {
      input: "fixture",
      output,
      sha256: "a".repeat(64),
      token: "fixture-token-only",
      cloudConsent: true,
      signal: signal(),
      onProgress: () => {},
      maxPages: 1000,
      maxCharacters: 2000000,
      ...extra,
    },
  };
}

test("官网协议契约：Token 只发官网，分段合并原页码，缓存重试零重复上传", async () => {
  const p = protocol(),
    { parser, args } = parserRun(p),
    progress = [];
  args.onProgress = (x) => progress.push(x);
  const result = await parser(args);
  assert.equal(result.pages.length, 403);
  assert.equal(result.pages[200].page_number, 201);
  assert.match(result.pages[400].text, /401-403/);
  assert.equal(p.batches.size, 3);
  for (const stage of [
    "preparing",
    "cloud_upload",
    "cloud_download",
    "indexing",
  ])
    assert.ok(progress.some((x) => x.stage === stage));
  assert.ok(progress.every((x) => x.done <= x.total));
  const before = p.calls.length;
  assert.deepEqual(await parser(args), result);
  assert.equal(p.calls.length, before);
  for (const file of readdirSync(join(args.output, "cloud-v2")).filter((x) =>
    x.endsWith(".json"),
  )) {
    const text = readFileSync(join(args.output, "cloud-v2", file), "utf8");
    assert.ok(!text.includes(args.token));
    if (file.endsWith("state.json"))
      assert.ok(!text.includes("upload.example"));
  }
});
test("缺少 Token/云端确认在任何上传前失败，401 不暴露上游详情", async () => {
  const p = protocol(),
    { parser, args } = parserRun(p);
  await assert.rejects(
    parser({ ...args, cloudConsent: false }),
    /CLOUD_CONFIRM_REQUIRED/,
  );
  await assert.rejects(parser({ ...args, token: "" }), /MINERU_TOKEN_REQUIRED/);
  assert.equal(p.calls.length, 0);
  const q = protocol({ unauthorized: true }),
    r = parserRun(q);
  await assert.rejects(
    r.parser(r.args),
    (e) =>
      e.message === "MINERU_TOKEN_INVALID" &&
      !JSON.stringify(e).includes("SECRET_UPSTREAM"),
  );
});
test("取消后重试续查原 batch，而不是重新上传；超时也保留恢复状态", async () => {
  const p = protocol({ pending: true, total: 1 }),
    c = new AbortController(),
    r = parserRun(p, dir(), { signal: c.signal });
  r.args.onProgress = (x) => {
    if (x.stage === "cloud_queue") c.abort();
  };
  await assert.rejects(r.parser(r.args), { name: "AbortError" });
  assert.equal(p.batches.size, 1);
  assert.equal(p.calls.filter((x) => x.method === "PUT").length, 1);
  p.setHold(false);
  const result = await r.parser({
    ...r.args,
    signal: signal(),
    onProgress: () => {},
  });
  assert.equal(result.pages.length, 1);
  assert.equal(p.batches.size, 1);
  assert.equal(p.calls.filter((x) => x.method === "PUT").length, 1);
  const q = protocol({ pending: true, total: 1 }),
    s = parserRun(q);
  await assert.rejects(
    createCloudParser({
      request: q.request,
      prepare: q.prepare,
      pollMs: 5,
      waitMs: 30,
    })(s.args),
    /CLOUD_TIMEOUT/,
  );
  assert.equal(q.batches.size, 1);
});
test("失败只重交未完成分段；已有成功分段和原页码不丢失", async () => {
  const p = protocol({ failPart: 3 }),
    r = parserRun(p);
  await assert.rejects(r.parser(r.args), /CLOUD_FAILED/);
  assert.ok(
    readdirSync(join(r.args.output, "cloud-v2")).filter((x) =>
      x.endsWith("result.json"),
    ).length >= 1,
  );
  p.setFail(0);
  const done = await r.parser(r.args);
  assert.equal(done.pages.length, 403);
  assert.equal(
    p.calls.filter(
      (x) => x.method === "POST" && x.json.files[0].name === "part-0001.pdf",
    ).length,
    1,
  );
  assert.equal(
    p.calls.filter(
      (x) => x.method === "POST" && x.json.files[0].name === "part-0003.pdf",
    ).length,
    2,
  );
});
test("waiting-file 过期/已完成状态缺上传 URL 可诊断，不盲传 undefined", async () => {
  const p = protocol({ pending: true, total: 1 }),
    c = new AbortController(),
    r = parserRun(p, dir(), { signal: c.signal });
  r.args.onProgress = (x) => {
    if (x.stage === "cloud_queue") c.abort();
  };
  await assert.rejects(r.parser(r.args));
  const path = join(r.args.output, "cloud-v2", "part-0001.pdf.state.json"),
    state = JSON.parse(readFileSync(path, "utf8"));
  state.createdAt = Date.now() - 25 * 3600000;
  writeFileSync(path, JSON.stringify(state));
  p.setHold(false);
  for (const b of p.batches.values()) b.uploaded = false;
  await assert.rejects(
    r.parser({ ...r.args, signal: signal(), onProgress: () => {} }),
    /CLOUD_UPLOAD_EXPIRED/,
  );
  assert.equal(JSON.parse(readFileSync(path, "utf8")).reset, true);
});
test("整个文档字符额度不可由多分段绕过", async () => {
  const p = protocol(),
    r = parserRun(p, dir(), { maxCharacters: 80 });
  await assert.rejects(r.parser(r.args), /CHARACTER_LIMIT/);
});
test("HTTPS URL、鉴权域名、内网 SSRF 与取消保护", async () => {
  for (const url of [
    "http://mineru.net/api/v4/a",
    "https://user:pass@mineru.net/api/v4/a",
    "https://mineru.net:444/api/v4/a",
    "https://mineru.net/api/v4/a#hash",
  ])
    assert.throws(() => cloudUrl(url), /CLOUD_NETWORK/);
  for (const url of [
    "https://evil.example/api/v4/a",
    "https://mineru.net/not-api",
    "https://mineru.net/api/v4/a?token=x",
  ])
    assert.throws(() => cloudUrl(url, true), /CLOUD_NETWORK/);
  assert.equal(
    cloudUrl("https://store.example/file?signature=x").hostname,
    "store.example",
  );
  await assert.rejects(
    cloudRequest({ url: "https://127.0.0.1/file", signal: signal() }),
    /CLOUD_NETWORK/,
  );
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    cloudRequest({ url: "https://mineru.net/api/v4/a", signal: c.signal }),
    { name: "AbortError" },
  );
  assert.equal(cloudCode(401), "MINERU_TOKEN_INVALID");
  assert.equal(cloudCode(200, -60018), "CLOUD_QUOTA");
  assert.equal(cloudCode(503), "CLOUD_NETWORK");
  assert.equal(cloudCode(200, -60012), "CLOUD_EXPIRED");
});

test("更换 Token 后未完成分段重交，完成缓存仍复用且不保存明文", async () => {
  const p = protocol({ pending: true, total: 1 });
  const c = new AbortController(),
    r = parserRun(p, dir(), { signal: c.signal });
  r.args.onProgress = (x) => {
    if (x.stage === "cloud_queue") c.abort();
  };
  await assert.rejects(r.parser(r.args), { name: "AbortError" });
  const before = p.calls.length;
  p.setHold(false);
  const next = {
    ...r.args,
    token: "different-fixture-cloud-token",
    signal: signal(),
    onProgress: () => {},
  };
  await r.parser(next);
  assert.equal(p.batches.size, 2);
  assert.ok(
    !p.calls
      .slice(before)
      .some((x) => x.url.endsWith("/extract-results/batch/batch-1")),
  );
  const after = p.calls.length;
  await r.parser({ ...next, token: "fixture-token-only" });
  assert.equal(p.calls.length, after);
  const state = readFileSync(
    join(r.args.output, "cloud-v2", "part-0001.pdf.state.json"),
    "utf8",
  );
  assert.ok(!state.includes(next.token));
  assert.ok(!state.includes(r.args.token));
});

test("ref_text 保留文字与原始页号，不再让200页分段整体失败", () => {
  const pages = contentListPages(
    [{ type: "ref_text", page_idx: 0, text: "参考文献及公式说明" }],
    { start: 201, end: 400 },
  );
  assert.equal(pages.length, 200);
  assert.equal(pages[0].page_number, 201);
  assert.match(pages[0].text, /参考文献/);
});
test("未知块失败保存完整ZIP；改写raw JSON不会绕过完整版本校验", async () => {
  const p = protocol({ total: 1 }),
    upstream = p.request;
  p.request = async (opts) =>
    new URL(opts.url).hostname === "results.example"
      ? {
          status: 200,
          body: zip([
            { type: "future_text", page_idx: 0, text: "可恢复的正文" },
          ]),
        }
      : upstream(opts);
  const r = parserRun(p);
  await assert.rejects(r.parser(r.args), /INVALID_PARSER_RESULT/);
  const path = join(r.args.output, "cloud-v2", "part-0001.pdf.raw.json"),
    raw = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(raw.list[0].type, "future_text");
  const packagePath = join(
      r.args.output,
      "cloud-v2",
      "part-0001.pdf.package.zip",
    ),
    receipt = JSON.parse(
      readFileSync(packagePath.replace(".zip", ".json"), "utf8"),
    );
  assert.equal(hash(readFileSync(packagePath)), receipt.sha256);
  raw.list[0].type = "ref_text";
  writeFileSync(path, JSON.stringify(raw));
  const before = p.calls.length;
  await assert.rejects(r.parser(r.args), /INVALID_PARSER_RESULT/);
  assert.equal(p.calls.length, before);
  assert.equal(
    JSON.parse(readFileSync(path, "utf8")).list[0].type,
    "future_text",
  );
});
test("损坏派生JSON从完整ZIP零网络恢复，v1文本缓存绝不当作v2成果", async () => {
  const p = protocol({ total: 1 }),
    r = parserRun(p),
    parts = [];
  const legacy = join(r.args.output, "cloud-v1");
  mkdirSync(legacy, { recursive: true });
  writeFileSync(
    join(legacy, "part-0001.pdf.raw.json"),
    JSON.stringify({
      list: [{ type: "text", page_idx: 0, text: "old fake text" }],
    }),
  );
  const result = await r.parser(r.args);
  assert.equal(result.schema_version, 2);
  assert.ok(p.calls.length > 0);
  const before = p.calls.length;
  writeFileSync(
    join(r.args.output, "cloud-v2", "part-0001.pdf.result.json"),
    "corrupt",
  );
  writeFileSync(
    join(r.args.output, "cloud-v2", "part-0001.pdf.raw.json"),
    "corrupt",
  );
  const replay = await r.parser({ ...r.args, onPart: (x) => parts.push(x) });
  assert.deepEqual(replay.pages, result.pages);
  assert.equal(p.calls.length, before);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].schema_version, 2);
  assert.match(
    readFileSync(join(legacy, "part-0001.pdf.raw.json"), "utf8"),
    /old fake text/,
  );
});

test("OCR协议参数：自动检测只开启扫描分段；强制OCR改变缓存签名并保留公式/表格", async () => {
  const p = protocol({ total: 201, ocrByPart: [false, true] }),
    { parser, args } = parserRun(p);
  const auto = await parser(args);
  assert.match(auto.parser, /OCR/);
  let posts = p.calls.filter((x) => x.method === "POST");
  assert.deepEqual(
    posts.map((x) => x.json.files[0].is_ocr),
    [false, true],
  );
  for (const x of posts) {
    assert.equal(x.json.enable_formula, true);
    assert.equal(x.json.enable_table, true);
  }
  await parser({ ...args, tier: "ocr" });
  posts = p.calls.filter((x) => x.method === "POST");
  assert.deepEqual(
    posts.slice(2).map((x) => x.json.files[0].is_ocr),
    [true, true],
  );
  const count = p.calls.length;
  await parser({ ...args, tier: "ocr" });
  assert.equal(p.calls.length, count);
});
