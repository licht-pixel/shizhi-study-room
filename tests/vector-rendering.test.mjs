import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("向量显示组件：逐维热图、全部768维原始数值和完整JSON导出", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { VectorValues, vectorExport } = await vite.ssrLoadModule(
    "/src/components/document-vectors.jsx",
  );
  const values = Array.from({ length: 768 }, (_, i) => (i - 380) / 100003);
  const html = renderToStaticMarkup(
    React.createElement(VectorValues, { values }),
  );
  assert.equal((html.match(/title="第 \d+ 维：/g) || []).length, 768);
  assert.match(html, /完整 768 维向量数值/);
  const text = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/)[1];
  assert.deepEqual(JSON.parse(text), values);
  assert.match(html, /没有预设的/);
  assert.ok(html.indexOf("<pre") < html.indexOf("<details"));
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:[\s=>])/);
  const data = {
    document: { id: "book", title: "电路教材", edition_id: "edition-2" },
    model_id: "fixture-768",
    dimensions: 768,
  };
  const chunk = {
    chunk_id: "chunk",
    ordinal: 8,
    page: null,
    content: "正文",
    content_hash: "hash",
  };
  const result = JSON.parse(
    vectorExport(data, chunk, { window_no: 1, values }),
  );
  assert.equal(result.chunk_number, 9);
  assert.equal(result.window_number, 2);
  assert.equal(result.edition_id, "edition-2");
  assert.equal(result.page, null);
  assert.deepEqual(result.values, values);
});

test("向量正文与未截断的预览均渲染 LaTeX，预览链接不嵌套按钮", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { VectorText } = await vite.ssrLoadModule(
    "/src/components/document-vectors.jsx",
  );
  const content =
    "完整长预览。".repeat(15) +
    String.raw` 电流 \(I=\frac{U}{R}\)。 $$\alpha=\frac{\beta}{1+\beta}$$ [链接](https://example.com)`;
  for (const preview of [true, false]) {
    const html = renderToStaticMarkup(
      React.createElement(VectorText, { content, preview }),
    );
    assert.match(html, /class="katex"/);
    assert.equal((html.match(/class="katex"/g) || []).length, 2);
    assert.doesNotMatch(html, /katex-error/);
    if (preview) assert.doesNotMatch(html, /<a\b/);
  }
});
