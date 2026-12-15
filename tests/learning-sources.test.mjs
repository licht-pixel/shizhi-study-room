import test from "node:test";
import assert from "node:assert/strict";
import { learningSources } from "../src/components/learning-sources.js";

const source = { doc_id: "book-1", edition_id: "edition-1", chunk_id: "chunk-1", page: 7, title: "合成教材", content: "电压 U 的单位为 V。", index: 1 };

test("来源总览合并同一摘录但保留每次回复及卡片内的局部编号", () => {
  const messages = [
    { role: "user", sources: [{ ...source, content: "不得列为教材的用户文字" }] },
    { role: "assistant", sources: [source] },
    { role: "assistant", sources: [{ ...source, index: 2 }] },
  ];
  const state = { cards: [{ title: "电压", sources: [{ ...source, index: 3 }, { ...source, index: 3 }] }] };
  const result = learningSources(state, messages);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].references, ["第 1 次回复 [1]", "第 2 次回复 [2]", "卡片「电压」 [3]"]);
  assert.equal(result[0].source.index, 1);
  assert.equal(state.cards[0].sources[0].index, 3);
});

test("相同书名或原文的不同版本、页面、片段、图片不互相覆盖", () => {
  const sources = [source,
    { ...source, edition_id: "edition-2" },
    { ...source, page: 8 },
    { ...source, chunk_id: "chunk-2" },
    { ...source, asset_id: "figure-1" },
    { ...source, content: "不同摘录" },
    { ...source, doc_id: "book-2" },
  ];
  const result = learningSources(null, [{ role: "assistant", sources }]);
  assert.equal(result.length, sources.length);
  assert.equal(new Set(result.map((entry) => entry.key)).size, sources.length);
});

test("空会话不残留其他会话来源，不读取卡片之外的私有字段", () => {
  assert.equal(learningSources({ cards: [{ title: "电压", sources: [source] }] }).length, 1);
  assert.deepEqual(learningSources(null), []);
  assert.deepEqual(learningSources({ cards: [], reviewed_solution: { sources: [source] }, token: "PRIVATE" }), []);
  assert.deepEqual(learningSources({ cards: [{ title: "旧卡" }] }, [{ role: "assistant" }]), []);
});

test("无分页与缺失字段不会丢来源，也不伪造来源编号", () => {
  const result = learningSources(null, [{ role: "assistant", sources: [null, { title: "未分页资料", page_number: 0, content: "原文" }] }]);
  assert.equal(result.length, 1);
  assert.equal(result[0].source.page_number, 0);
  assert.deepEqual(result[0].references, ["第 1 次回复"]);
});
