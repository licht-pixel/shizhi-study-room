import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("桌面讲解渲染：学生先讲、请求协助、来源版本与定性原话", async t => {
  const vite = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, appType: "custom" });
  t.after(() => vite.close());
  const ui = await vite.ssrLoadModule("/src/components/teach-back.jsx");
  const render = (C, props) => renderToStaticMarkup(React.createElement(C, props));
  const session = { id: "abc", topic: "<script>unsafe</script>", max_rounds: 6, status: "active", source_status: "current", source: { basis: "model_supplement", references: [] }, turns: [{ ordinal: 1, action: "start", student_text: "RAM断电丢失内容", peer: { observation: "有条件描述", question: "断电后呢？", origin: "model", reference_indices: [] } }] };
  const transcript = render(ui.TeachBackTranscript, { session });
  assert.match(transcript, /懂了.*不算讲解证据/); assert.match(transcript, /站外帮助未知/); assert.match(transcript, /无直接教材依据/); assert.doesNotMatch(transcript, /<script>/);
  const composer = render(ui.TeachBackComposer, { session, text: "保留草稿", onText() {}, onAction() {}, busy: false });
  assert.match(composer, /请求同伴讲解（记为协助）/); assert.match(composer, /先保存补充或修订/); assert.match(composer, /disabled=""[^>]*>结束并生成定性复盘/);
  assert.match(render(ui.TeachBackComposer, { text: "", onText() {}, onAction() {}, busy: false }), /先用自己的话/);
  const picker = render(ui.ReflectionSourcePicker, { value: { kind: "unguided", topic: "RAM" }, onChange() {} });
  assert.match(picker, /无教材依据/);
  const page = readFileSync(new URL("../src/pages/TeachBack.jsx", import.meta.url), "utf8");
  assert.match(page, /get\("session"\)/); assert.match(page, /使用原请求重试/); assert.match(page, /target !== "new" && !session/);
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /"\/teach-back": TeachBack/);
});
