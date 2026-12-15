import test from "node:test";
import assert from "node:assert/strict";
import { apiStream } from "../src/api.js";
import { normalizeMathDelimiters } from "../src/components/math-text.js";

test("公式分隔符归一化，保留代码块/代码片段/转义/现有美元公式和价格", () => {
  assert.equal(
    normalizeMathDelimiters(String.raw`电流 \(I=U/R\)。`),
    "电流 $I=U/R$。",
  );
  assert.match(
    normalizeMathDelimiters(String.raw`\[\frac{a}{b}\]`),
    /\$\$\n\\frac\{a\}\{b\}\n\$\$/,
  );
  for (const value of [
    "`\\(code\\)`",
    "``a ` \\(code\\)``",
    "```tex\n\\[code\\]\n```",
    "~~~tex\n\\(code\\)\n~~~",
    "    \\(code\\)\n",
    "\t\\[code\\]\n",
    String.raw`\\(literal\\)`,
    "$I=2$ and $$V=IR$$",
    "$20 / $30",
    String.raw`\(unclosed`,
  ])
    assert.equal(normalizeMathDelimiters(value), value);
});
function response(text) {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new Response(
    new ReadableStream({
      pull(c) {
        if (i === bytes.length) c.close();
        else c.enqueue(bytes.slice(i, (i += 1)));
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );
}
test("浏览器NDJSON逐字节解码、进度/增量/终态且不回显心跳", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.headers.Accept, "application/x-ndjson");
    assert.equal(options.headers["X-Study-CSRF"], "1");
    return response(
      [
        { type: "progress", message: "识题中" },
        { type: "ping" },
        { type: "delta", text: "中文答案" },
        { type: "result", data: { content: "中文答案" } },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    );
  });
  const delta = [],
    progress = [];
  const result = await apiStream(
    "/ai/chat",
    { question: "x" },
    { onDelta: (x) => delta.push(x), onProgress: (x) => progress.push(x) },
  );
  assert.deepEqual(delta, ["中文答案"]);
  assert.deepEqual(progress, ["识题中"]);
  assert.equal(result.content, "中文答案");
});
for (const text of [
  '{"type":"delta","text":"partial"}\n',
  "broken-json\n",
  '{"type":"error","error":"模型中断"}\n',
])
  test(`浏览器流式异常保留草稿 ${text.slice(0, 15)}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => response(text));
    await assert.rejects(apiStream("/ai/chat", {}), /草稿|模型中断/);
  });
test("浏览器兼容JSON成功和校验错误", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ content: "OK" }),
  );
  assert.equal((await apiStream("/ai/chat", {})).content, "OK");
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ error: "先同意图片发送" }, { status: 412 }),
  );
  await assert.rejects(apiStream("/ai/chat", {}), /先同意图片发送/);
});
