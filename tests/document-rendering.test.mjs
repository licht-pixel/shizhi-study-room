import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("真实阅读组件：公式块独立排版，行内公式、图文顺序与无图注插图保留", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { StructuredPage } = await vite.ssrLoadModule(
    "/src/components/document-blocks.jsx",
  );
  const { Markup } = await vite.ssrLoadModule("/src/components/ui.jsx");
  const url =
    "/api/document-editions/11111111-1111-4111-a111-111111111111/assets/" +
    "a".repeat(64);
  const render = (Component, props) =>
    renderToStaticMarkup(React.createElement(Component, props));
  for (const text of ["$$V=IR$$", "\\[V=IR\\]", "V=IR"]) {
    const html = render(StructuredPage, {
      page: {
        schema_version: 2,
        blocks: [
          { id: "p1-b1", type: "text", text: "前文 $I=V/R$" },
          {
            id: "p1-b2",
            type: "image",
            asset_id: "a".repeat(64),
            asset_url: url,
            text: "",
          },
          { id: "p1-b3", type: "equation", text },
          { id: "p1-b4", type: "text", text: "后文" },
        ],
      },
    });
    assert.match(html, /class="katex-display"/);
    assert.match(html, /class="katex"/);
    assert.ok(html.includes(url));
    assert.match(html, /原文插图（无图注）/);
    assert.ok(html.indexOf("前文") < html.indexOf("<figure"));
    assert.ok(html.indexOf("<figure") < html.indexOf("katex-display"));
    assert.ok(html.indexOf("katex-display") < html.indexOf("后文"));
  }
  const html = render(Markup, {
    children:
      "<script>alert(1)</script>\n\n![外链](https://untrusted.invalid/pixel.png)\n\n[危险链接](javascript:alert(1))\n\n$$\\href{javascript:alert(1)}{X}$$",
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes('src="https://untrusted.invalid'));
  assert.ok(!html.includes('href="javascript:'));
  assert.match(
    render(StructuredPage, {
      page: {
        schema_version: 2,
        blocks: [
          {
            id: "p1-b1",
            type: "image",
            asset_id: "bad",
            asset_url: "https://untrusted.invalid/image",
            text: "",
          },
        ],
      },
    }),
    /尚无完整资产/,
  );
  assert.match(
    render(StructuredPage, { page: { body: "旧版文字" } }),
    /旧版文字/,
  );
});

test("引用组件：历史版本/原页绑定、DOCX 页码零、同页图片与单图问答", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { DocumentCitation } = await vite.ssrLoadModule(
    "/src/components/document-citation.jsx",
  );
  const { citationHref, citationPage, isDocumentAssetUrl } =
    await vite.ssrLoadModule("/src/components/document-links.js");
  const edition = "11111111-1111-4111-a111-111111111111";
  const url = `/api/document-editions/${edition}/assets/${"a".repeat(64)}`;
  const source = {
    index: 1,
    doc_id: "fixture-doc",
    title: "教材",
    content: "依据 $V=IR$",
    edition_id: edition,
    page: 3,
    citation_url: "https://untrusted.invalid/redirect",
    figures: [
      { asset_url: url, edition_id: edition, page_number: 3, caption: "" },
    ],
  };
  const render = (value) =>
    renderToStaticMarkup(
      React.createElement(DocumentCitation, { source: value }),
    );
  const html = render(source);
  assert.match(html, /第 3 页/);
  assert.match(html, /版本 11111111/);
  assert.match(html, /class="katex"/);
  assert.match(html, /同页关联插图（无图注）/);
  assert.equal(
    (
      html.match(
        new RegExp(`doc=fixture-doc&amp;page=3&amp;edition=${edition}`, "g"),
      ) || []
    ).length,
    2,
  );
  assert.ok(html.includes(`src="${url}"`));
  assert.ok(!html.includes("untrusted.invalid"));

  const single = render({
    ...source,
    figures: undefined,
    page: null,
    page_number: 0,
    asset_url: url,
  });
  assert.match(single, /未分页文档/);
  assert.match(single, /本次提问图片/);
  assert.match(single, /page=0&amp;edition=/);
  assert.ok(!single.includes("第 0 页"));

  const legacy = render({
    doc_id: "legacy",
    title: "旧文档",
    content: "旧引用",
    chunk: 4,
  });
  assert.match(legacy, /片段 4/);
  assert.match(legacy, /href="\/knowledge\?doc=legacy"/);
  assert.ok(!legacy.includes("edition="));
  assert.match(legacy, /此引用未记录文档版本/);
  assert.match(legacy, /链接将打开当前文档/);
  assert.ok(!single.includes("此引用未记录文档版本"));

  const invalid = render({
    ...source,
    figures: [
      null,
      { asset_url: "https://untrusted.invalid/pixel" },
      { asset_url: "data:image/png;base64,secret" },
      {
        asset_url: url.replace(edition, "22222222-2222-4222-a222-222222222222"),
      },
    ],
  });
  assert.ok(!invalid.includes("<img"));
  assert.ok(
    !render({ title: "无来源", citation_url: "javascript:alert(1)" }).includes(
      "<a",
    ),
  );
  assert.equal(citationPage({ page_number: 0, page: 8 }), 0);
  assert.equal(citationPage({ page: -1 }), undefined);
  assert.equal(citationPage({ page: "1&edition=other" }), undefined);
  const encoded = new URL(
    citationHref({
      doc_id: "x&edition=other",
      edition_id: edition,
      page_number: 0,
    }),
    "http://fixture.invalid",
  );
  assert.equal(encoded.searchParams.get("doc"), "x&edition=other");
  assert.equal(encoded.searchParams.get("edition"), edition);
  assert.equal(encoded.searchParams.getAll("edition").length, 1);
  assert.equal(isDocumentAssetUrl(url), true);
  for (const bad of [
    null,
    url + "?external=1",
    url + "/../other",
    "https://fixture.invalid" + url,
    "//fixture.invalid" + url,
    url.replace(edition, "-".repeat(36)),
  ])
    assert.equal(isDocumentAssetUrl(bad), false);
});
