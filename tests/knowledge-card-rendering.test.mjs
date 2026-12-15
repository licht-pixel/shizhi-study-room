import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseKnowledgeCard } from "../server/knowledge-card.mjs";
import { tutorEvidence, parseTutorTurn, publicTutorState } from "../server/tutor.mjs";
import { tutorResult } from "./helpers/tutor.mjs";

test("知识卡片逐字段显示、保留教材版本链接及当前待答问题", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { TutorProgress, TutorComposer } = await vite.ssrLoadModule(
    "/src/components/tutor-guidance.jsx",
  );
  const { KnowledgeCardsPanel } = await vite.ssrLoadModule("/src/components/learning-panels.jsx");
  const evidence = tutorEvidence([
    {
      doc_id: "book",
      edition_id: "edition-1",
      chunk_id: "chunk-1",
      page: 3,
      title: "合成教材",
      content: "欧姆定律 U=IR；电压 U 的单位为伏特 V。",
    },
  ], "book");
  const initial = parseTutorTurn(JSON.stringify(tutorResult()), null, {
    goal: "理解电流",
    document_id: "book",
    document_title: "合成教材",
    evidence,
  }, "start");
  const originalQuestion = initial.assessment_question;
  const card = parseKnowledgeCard(JSON.stringify({
    definition: "电压的符号是 U，单位为伏特 V。[1]",
    plain_explanation: "把 U 看作题中标记电压的名字。[1]",
    key_points: ["先辨认题目中的电压符号 U。[1]", "再核对电压对应的伏特单位 V。[1]"],
    example: "自拟例子：看见 U=6 V 时先认出它是电压，再核对单位，得到六伏的读数。[1]",
    problem_connection: "本题先辨认给出的电压。[1]",
    common_mistake: "不要把 V 当成电阻单位。",
    quick_check: "题中哪个字母表示电压？",
  }), initial.points[0], evidence, "2026-10-05T00:00:00Z");
  const state = publicTutorState({ ...initial, cards: [card] });
  const render = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
  const progress = render(TutorProgress, { state, sources: evidence });
  assert.doesNotMatch(progress, /class="knowledge-card"|导出全部/);
  const html = render(KnowledgeCardsPanel, { state });
  for (const label of [
    "是什么", "换个说法", "抓住这几点", "自拟小例子",
    "怎么用在本题", "容易混淆", "自己试试", "查看教材原文与版本",
  ]) assert.ok(html.includes(label), label);
  assert.match(html, /<details class="knowledge-card" open=""/);
  assert.match(html, /题中哪个字母表示电压/);
  assert.match(html, /版本 edition/);
  assert.match(html, /edition=edition-1/);
  assert.match(html, /page=3/);
  assert.match(html, /未评估是否掌握/);
  assert.equal(state.current_question, originalQuestion);
  assert.equal(state.assessment, "not_evaluated");
  const composer = render(TutorComposer, {
    state,
    question: "我的作答草稿",
    setQuestion: () => {},
    busy: false,
    onSend: () => {},
  });
  assert.match(composer, /我的作答草稿/);
  assert.match(composer, /这个知识点我不懂/);
  assert.match(composer, /这一步哪里不懂/);
});
