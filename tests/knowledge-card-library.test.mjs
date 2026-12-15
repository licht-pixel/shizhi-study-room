import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers/document-v2.mjs";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";
import { libraryCard, readKnowledgeCardLibrary } from "../server/knowledge-card-library.mjs";
import { filterKnowledgeCards, libraryExportCards, pendingCardConversation, knowledgeCardConversationHref } from "../src/components/knowledge-card-library.js";
import { knowledgeCardsMarkdown, exportableKnowledgeCard } from "../src/components/knowledge-card-template.js";
import { readFileSync } from "node:fs";

const card = (extra = {}) => ({ ...sampleCard, ...extra });
function conversation(db, id, uid = "alice", date = "2025-01-01T00:00:00Z") {
  db.prepare("INSERT INTO conversations VALUES(?,?,?,?)").run(id, uid, `来源 ${id}`, date);
}
function turn(db, id, cid, cards, extra = {}) {
  db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)").run(id, cid, "assistant", "已生成卡片", "[]", "2026-10-06T08:00:00Z");
  db.prepare("INSERT INTO tutor_turns VALUES(?,?)").run(id, JSON.stringify({ cards, goal: `原题 ${cid}`, ...extra }));
}

test("知识卡片总览：全量、去重、版本、权限及只读边界", async t => {
  let calls = 0;
  const f = await fixture(t, { relay: async () => { calls++; throw new Error("总览不得调用模型"); } });
  conversation(f.db, "old");
  turn(f.db, "first", "old", [card()], { private_solution: "SECRET_PRIVATE", access_token: "SECRET_ACCESS" });
  turn(f.db, "repeat", "old", [card()]);
  turn(f.db, "regenerated", "old", [card({ plain_explanation: "新版本讲解", created_at: "2026-10-06T09:00:00Z" })]);
  for (let i = 0; i < 105; i++) conversation(f.db, "new-" + i, "alice", "2026-10-06T10:00:00Z");
  turn(f.db, "other", "new-0", [card()]);
  f.db.prepare("INSERT INTO tutor_sessions VALUES(?,?,?,?,?)").run("old", "alice", 1, JSON.stringify({ cards: [card({ plain_explanation: "新版本讲解", created_at: "2026-10-06T09:00:00Z" })], private_solution: "SECRET_PRIVATE" }), "2026-10-06T10:00:00Z");
  f.db.prepare("INSERT INTO tutor_sessions VALUES(?,?,?,?,?)").run("new-1", "alice", 1, JSON.stringify({ cards: [card({ title: "只有当前会话快照", created_at: "2026-10-06T11:00:00Z" })], goal: "补全原题", private_solution: "SECRET_PRIVATE" }), "2026-10-06T11:00:00Z");
  conversation(f.db, "bob", "bob");
  turn(f.db, "bob-message", "bob", [card({ title: "BOB_PRIVATE_CARD" })]);
  const before = f.db.prepare("SELECT total_changes() n").get().n;
  const response = await f.request("/knowledge-cards");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.data.total, 4);
  assert.equal(response.data.conversation_count, 3);
  assert.equal(response.data.unreadable_count, 0);
  assert.equal(response.data.cards[0].card.title, "只有当前会话快照");
  assert.equal(response.data.cards.find(e => e.card.plain_explanation === sampleCard.plain_explanation && e.conversation_id === "old").message_id, "first");
  assert.equal(f.db.prepare("SELECT total_changes() n").get().n, before);
  assert.equal(calls, 0);
  assert.doesNotMatch(JSON.stringify(response.data), /SECRET_|BOB_PRIVATE|private_solution|provider/);
  assert.deepEqual(readKnowledgeCardLibrary(f.db, "alice"), response.data, "稳定排序、稳定 ID");
  assert.equal((await f.request("/conversations")).data.length, 100);
  assert.equal((await f.request("/conversations/old")).status, 200, "旧来源可直接读取");
  const bob = await f.request("/knowledge-cards", "GET", undefined, "bob");
  assert.equal(bob.data.total, 1);
  assert.equal(bob.data.cards[0].card.title, "BOB_PRIVATE_CARD");
  assert.equal((await f.request("/knowledge-cards", "GET", undefined, "missing")).status, 401);
  assert.equal((await f.request("/conversations/old", "GET", undefined, "bob")).status, 404);
  assert.equal((await f.request("/conversations/old", "DELETE")).status, 200);
  assert.equal((await f.request("/knowledge-cards")).data.total, 2, "删源对话后同步去掉相关版本");
});

test("损坏快照不阻断正常卡片；空态和 public whitelist", async t => {
  const f = await fixture(t);
  assert.equal((await f.request("/knowledge-cards")).data.total, 0);
  conversation(f.db, "corrupt");
  turn(f.db, "bad-json", "corrupt", []);
  f.db.prepare("UPDATE tutor_turns SET state=? WHERE message_id=?").run("{broken", "bad-json");
  turn(f.db, "bad-array", "corrupt", "not-array");
  turn(f.db, "bad-card", "corrupt", [null, [], { title: "" }, card()]);
  const result = await f.request("/knowledge-cards");
  assert.equal(result.status, 200);
  assert.equal(result.data.total, 1);
  assert.equal(result.data.unreadable_count, 5);
  assert.equal(libraryCard(null), null);
  const normalized = libraryCard(card({ key_points: ["正常", null, {secret:"no"}], sources: [null, {title:"教材",page:NaN,token:"SECRET"}] }));
  assert.deepEqual(normalized.key_points, ["正常"]);
  assert.doesNotMatch(JSON.stringify(normalized), /SECRET|NaN/);
});

test("搜索、来源筛选、跨对话导出上下文、来源入口", () => {
  const entries = [
    { id:"a",conversation_id:"c-a",conversation_title:"电路讨论",goal:"原题甲",card:card() },
    { id:"b",conversation_id:"c-b",conversation_title:"类与对象",goal:"原题乙",card:card({title:"Student 与实例",definition:"类型、对象",sources:[]}) },
  ];
  assert.deepEqual(filterKnowledgeCards(entries, "STUDENT 对象").map(e=>e.id), ["b"]);
  assert.equal(filterKnowledgeCards(entries, "原题甲").length, 1);
  assert.equal(filterKnowledgeCards(entries, "", "c-a").length, 1);
  assert.equal(filterKnowledgeCards(entries, "Student", "c-a").length, 0);
  const exported = libraryExportCards(entries);
  const md = knowledgeCardsMarkdown(exported);
  for (const text of ["电路讨论","原题甲","类与对象","原题乙"]) assert.ok(md.includes(text));
  assert.doesNotMatch(md, /SECRET_/);
  assert.equal(exportableKnowledgeCard(exported[0]).original_goal, "原题甲");
  assert.equal(knowledgeCardConversationHref("a b/中"), "/ai?conversation=a%20b%2F%E4%B8%AD");
  assert.equal(pendingCardConversation("?conversation=old", "old"), "");
  assert.equal(pendingCardConversation("?conversation=old", "current"), "old");
  assert.equal(pendingCardConversation("?mode=chat", "current"), "");
});

test("来源入口显式切换、后台生成和删除通知、用户级常驻路由", () => {
  const ai = readFileSync(new URL("../src/pages/AI.jsx", import.meta.url), "utf8");
  assert.match(ai, /pendingCardConversation\(entrySearch, id\)/);
  assert.match(ai, /disabled=\{composerBusy\} onClick=\{\(\) => loadConversation\(pendingSource\)\}/);
  assert.match(ai, /gate.begin\("load"\)/);
  assert.equal((ai.match(/dispatchEvent\(new Event\(KNOWLEDGE_CARDS_CHANGED\)\)/g) || []).length, 2);
  const page = readFileSync(new URL("../src/pages/KnowledgeCards.jsx", import.meta.url), "utf8");
  assert.match(page, /addEventListener\(KNOWLEDGE_CARDS_CHANGED, refresh\)/);
  assert.match(page, /request.current\+\+/);
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /\["\/cards", "知识卡片", Layers\]/);
  assert.match(app, /entrySearch=\{search\}/);
});
