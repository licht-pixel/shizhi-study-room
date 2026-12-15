import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CARD_BANK_LIMIT, uniqueBankCardIds, addBankCards, toggleBankCard, retainBankCards, cardBankHref, readCardBankEntry, shouldDeferCardEntry } from "../src/components/question-bank-card-selection.js";
import { filterKnowledgeCards } from "../src/components/knowledge-card-library.js";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";

const entries = Array.from({ length: 24 }, (_, i) => ({ id: `card:${i}`, conversation_id: `source${i % 2}`, conversation_title: `来源${i % 2}`, card: { ...sampleCard, title: `知识点${i}` } }));

test("多卡入口往返、中文和特殊字符、旧单卡链接、去重及20张上限", () => {
  const ids = ["卡片 A&B", "card:2/+?", "card:3"];
  assert.deepEqual(readCardBankEntry(cardBankHref(ids).split("?")[1]), { ids, omitted: 0 });
  assert.deepEqual(readCardBankEntry("?card=old-id").ids, ["old-id"]);
  assert.deepEqual(readCardBankEntry("?card=a&card=a&card=%20&card=b&other=ignored").ids, ["a", "b"]);
  assert.deepEqual(uniqueBankCardIds([null, 1, " a ", "a", ""]), ["a"]);
  assert.equal(cardBankHref([]), "/question-banks");
  const overflow = readCardBankEntry(entries.map(entry => `card=${encodeURIComponent(entry.id)}`).join("&"));
  assert.equal(overflow.ids.length, CARD_BANK_LIMIT);
  assert.equal(overflow.omitted, 4, "超限必须可告知，不能静默丢弃");
});

test("跨搜索/来源/分页累加选择，取消、清空、已删除卡片与读取详情相互独立", () => {
  const before = [entries[0].id];
  const visible = filterKnowledgeCards(entries, "知识点21", "source1");
  assert.equal(visible.length, 1);
  const selected = addBankCards(before, visible.map(entry => entry.id));
  assert.deepEqual(selected, [entries[0].id, entries[21].id]);
  assert.deepEqual(before, [entries[0].id], "不修改原选择");
  assert.deepEqual(retainBankCards(selected, entries), selected, "过滤仅改变可见列表，不用过滤结果清理选择");
  assert.deepEqual(toggleBankCard(selected, entries[0].id), [entries[21].id]);
  assert.deepEqual(retainBankCards(selected, entries.slice(1)), [entries[21].id], "以完整最新目录清理删除项");
  assert.deepEqual(addBankCards([], []), []);
});

test("批选剩余额度、达到上限后仍可取消，去重不会挤占20张配额", () => {
  const almost = entries.slice(0, 19).map(entry => entry.id);
  const full = addBankCards(almost, entries.slice(17).map(entry => entry.id));
  assert.equal(full.length, 20);
  assert.equal(new Set(full).size, 20);
  assert.deepEqual(toggleBankCard(full, entries[23].id), full);
  assert.equal(toggleBankCard(full, full[0]).length, 19);
  assert.equal(addBankCards(toggleBankCard(full, full[0]), [entries[23].id]).at(-1), entries[23].id);
});

test("新卡片入口不得自动覆盖运行任务、脏审核或正在保存的审核", () => {
  assert.equal(shouldDeferCardEntry(false, { dirty: false, saving: false }), false);
  for (const [busy, dirty, saving] of [[true, false, false], [false, true, false], [false, false, true]])
    assert.equal(shouldDeferCardEntry(busy, { dirty, saving }), true);
  const page = readFileSync(new URL("../src/pages/QuestionBanks.jsx", import.meta.url), "utf8");
  assert.match(page, /setPendingCardEntry\(entry\)/);
  assert.match(page, /\[entrySearch, active\]/, "任务完成不会自动采纳待接收选择");
  assert.match(page, /if \(busy \|\| !start\("cards"\)\) return false/);
  assert.match(page, /catalogState !== "ready" \|\| !selectedCards.length/);
});

test("电脑卡片列表提供独立复选框/空选禁用；选择盘显示多个来源和目标题数", async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [], entries: [] }, plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  t.after(() => vite.close());
  const { KnowledgeCardLibraryView } = await vite.ssrLoadModule("/src/pages/KnowledgeCards.jsx");
  const { BankCardSelection } = await vite.ssrLoadModule("/src/components/question-bank-card-selection.jsx");
  const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
  const html = render(KnowledgeCardLibraryView, { data: { cards: entries, total: 24, conversation_count: 2 }, onBuildBank() {} });
  assert.equal((html.match(/type="checkbox"/g) || []).length, 20);
  assert.match(html, /选择本页（20 张）/);
  assert.match(html, /disabled=""[^>]*>.*?用所选 0 张卡片生成题库/);
  assert.match(html, /加入组库选择/);
  assert.doesNotMatch(html, /<button[^>]*>[^<]*<input/, "复选框不是嵌套在阅读按钮里");
  const tray = render(BankCardSelection, { entries: [entries[0], entries[21]], perCard: 3 });
  for (const text of ["2 张知识卡片 → 1 个新题库", "共 6 道", "知识点0", "知识点21", "重复题会合并", "清空选择"]) assert.ok(tray.includes(text), text);
  assert.equal((tray.match(/移除组库卡片：/g) || []).length, 2);
  const knowledge = readFileSync(new URL("../src/pages/Knowledge.jsx", import.meta.url), "utf8");
  assert.match(knowledge, /go\("\/cards"\)/);
  assert.match(knowledge, /选择知识卡片生成题库/);
});
