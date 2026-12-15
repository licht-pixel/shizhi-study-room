import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWLEDGE_CARD_SECTIONS,
  exportableKnowledgeCard,
  knowledgeCardBlankTemplate,
  knowledgeCardFilename,
  knowledgeCardsMarkdown,
  downloadKnowledgeCardFile,
} from "../src/components/knowledge-card-template.js";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";

test("卡片导出白名单：不含后台解答、凭据、完整会话或来源链接", () => {
  const original = JSON.stringify(sampleCard);
  const exported = exportableKnowledgeCard(sampleCard);
  assert.equal(exported.title, sampleCard.title);
  assert.equal(exported.sources[0].index, 3);
  assert.equal(exported.sources[0].page, 7);
  assert.doesNotMatch(JSON.stringify(exported), /SECRET|citation_url|access_token|reviewed_solution|concept_id|mastery/);
  assert.equal(JSON.stringify(sampleCard), original);
});

test("单卡 Markdown 保留七栏、公式、原编号/版本/原页、回忆提示和复习记录", () => {
  const md = knowledgeCardsMarkdown([sampleCard], { goal: "识别电压符号" });
  for (const { label } of KNOWLEDGE_CARD_SECTIONS) assert.ok(md.includes(`### ${label}`), label);
  for (const text of ["$U=IR$", "[3] 合成电路教材", "edition-fixture-1", "原文第 7 页", "正面 · 先回忆", "我的复述与复习记录", "识别电压符号", sampleCard.sources[0].content]) assert.ok(md.includes(text), text);
  assert.doesNotMatch(md, /SECRET|https:\/\/private/);
  assert.ok(md.indexOf("正面 · 先回忆") < md.indexOf("背面 · 再核对讲解"));
});

test("批量 Markdown 只导出传入卡片，独立保留每张卡的局部编号", () => {
  const other = { ...sampleCard, title: "第二张：电流", sources: [{ ...sampleCard.sources[0], index: 1 }] };
  const md = knowledgeCardsMarkdown([sampleCard, other]);
  assert.match(md, /共 2 张/);
  assert.match(md, /# 1\. 电压/);
  assert.match(md, /# 2\. 第二张/);
  assert.match(md, /\[3\] 合成电路教材/);
  assert.match(md, /\[1\] 合成电路教材/);
});

test("缺失历史字段不崩溃、不伪造来源或掌握度，页码零标成未分页", () => {
  const md = knowledgeCardsMarkdown([{ title: "旧卡", key_points: null, sources: [{ index: 9, page: 0 }, null] }]);
  assert.match(md, /未记录，可自行补充/);
  assert.match(md, /未分页/);
  assert.doesNotMatch(md, /第 0 页|undefined|null/);
  const noSource = knowledgeCardsMarkdown([{ title: "无来源" }]);
  assert.match(noSource, /未记录教材来源/);
  assert.throws(() => knowledgeCardsMarkdown([]), /还没有/);
});

test("空白模板可在尚无卡片时使用，包含七栏提示、来源和手写/编辑复习表", () => {
  const template = knowledgeCardBlankTemplate();
  for (const { label, hint } of KNOWLEDGE_CARD_SECTIONS) {
    assert.ok(template.includes(label));
    assert.ok(template.includes(hint));
  }
  assert.match(template, /正面 · 先回忆/);
  assert.match(template, /教材原文与版本/);
  assert.match(template, /复习日期/);
  assert.doesNotMatch(template, /SECRET|合成电路教材/);
});

test("文件名移除路径、控制符和 Windows 禁用字符，保持中文且使用本地日期", () => {
  const name = knowledgeCardFilename([{ title: '../CON:公式/\\?*<x>\n\u202e"|' }], "markdown", new Date(2026, 9, 6, 0, 1));
  assert.match(name, /^知识复习卡-/);
  assert.match(name, /2026-10-06\.md$/);
  assert.doesNotMatch(name, /[<>:"/\\|?*\u0000-\u001f\u202e]/);
  assert.match(knowledgeCardFilename([{}, {}], "html"), /本次知识卡片-2张.*\.html$/);
  assert.match(knowledgeCardFilename([{}], "unknown"), /\.html$/);
  assert.ok(knowledgeCardFilename([{ title: "长".repeat(500) }]).length < 100);
});

test("纯前端下载用 Blob 与临时链接，不发送请求；释放节点和 object URL", async (t) => {
  const saved = Object.fromEntries(["document", "setTimeout"].map((key) => [key, globalThis[key]]));
  const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete globalThis[key] : globalThis[key] = value;
    URL.createObjectURL = oldCreate;
    URL.revokeObjectURL = oldRevoke;
  });
  const events = [];
  let content, delayed;
  const anchor = { click: () => events.push("click"), remove: () => events.push("remove") };
  globalThis.document = { createElement: () => anchor, body: { append: () => events.push("append") } };
  URL.createObjectURL = (blob) => { content = blob; return "blob:fixture"; };
  URL.revokeObjectURL = (url) => events.push(url);
  globalThis.setTimeout = (callback) => { delayed = callback; };
  downloadKnowledgeCardFile("中文 $U=IR$", "复习.md", "text/markdown");
  assert.equal(content.type, "text/markdown;charset=utf-8");
  assert.match(await content.text(), /中文 \$U=IR\$/);
  assert.equal(anchor.download, "复习.md");
  assert.equal(anchor.href, "blob:fixture");
  assert.deepEqual(events, ["append", "click", "remove"]);
  delayed();
  assert.equal(events.at(-1), "blob:fixture");
});
