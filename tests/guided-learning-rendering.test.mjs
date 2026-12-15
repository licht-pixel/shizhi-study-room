import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseGuidedReview } from "../server/guided-learning.mjs";
import { parseKnowledgeCard } from "../server/knowledge-card.mjs";
import {
  parseTutorTurn,
  publicTutorState,
  tutorEvidence,
  tutorMessages,
} from "../server/tutor.mjs";
import {
  reviewReply,
  guidedTurn,
  cardReply,
  QUESTION,
} from "./helpers/guided-learning.mjs";

const render = (Component, props) =>
  renderToStaticMarkup(React.createElement(Component, props));
test("统一分步学习 UI：自由模式来源提示、七栏卡片与原文版本、回到当前问题", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { TutorProgress, TutorComposer, LegacyDialogueNotice } = await vite.ssrLoadModule(
    "/src/components/tutor-guidance.jsx",
  );
  const { KnowledgeCardsPanel } = await vite.ssrLoadModule("/src/components/learning-panels.jsx");
  const learning = parseGuidedReview(
    JSON.stringify(reviewReply()),
    QUESTION,
    "chat",
    { mode: "auto", documentIds: [] },
    [],
    "fixture-model",
  );
  const seed = {
    goal: QUESTION,
    document_id: null,
    document_title: "分步学习 · 自由发挥",
    evidence: [],
    learning,
    solution_seen: false,
  };
  const input = JSON.parse(
    tutorMessages(null, seed, "start", QUESTION, [])[1].content,
  );
  const initial = parseTutorTurn(
    JSON.stringify(guidedTurn(input)),
    null,
    seed,
    "start",
    QUESTION,
  );
  const state = publicTutorState(initial);
  const legacy=render(LegacyDialogueNotice,{visible:true});
  assert.match(legacy,/旧版直接回答/); assert.match(legacy,/新建分步对话/);
  assert.equal(render(LegacyDialogueNotice,{visible:false}),"");
  const html = render(TutorProgress, { state });
  assert.match(html, /每次只做一步/);
  assert.match(html, /模型引导 · 尚无教材依据，求助时检索知识库/);
  assert.match(html, /说懂了也不等于答对/);
  assert.doesNotMatch(html, /I=2 A|reviewed_solution|knowledge_use|conclusion/);
  const evidence = tutorEvidence(
    [
      {
        doc_id: "fixture-book",
        edition_id: "edition-v3",
        chunk_id: "chunk-1",
        page: 3,
        title: "合成教材",
        content: "电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。",
      },
    ],
    "fixture-book",
  );
  const point = {
    ...initial.points[0],
    origin: "knowledge",
    source_indices: [1],
    evidence_ids: [evidence[0].evidence_id],
  };
  const card = parseKnowledgeCard(
    JSON.stringify(cardReply()),
    point,
    evidence,
    "2026-10-06T00:00:00Z",
  );
  const cardState = publicTutorState({
    ...initial,
    points: [point, initial.points[1]],
    evidence,
    cards: [card],
  });
  const cardHtml = render(KnowledgeCardsPanel, {
    state: cardState,
    sources: evidence,
  });
  for (const label of [
    "是什么",
    "换个说法",
    "抓住这几点",
    "自拟小例子",
    "怎么用在本题",
    "容易混淆",
    "自己试试",
    "查看教材原文与版本",
  ])
    assert.ok(cardHtml.includes(label), label);
  assert.match(cardHtml, /<details class="knowledge-card" open=""/);
  assert.match(cardHtml, /符号就像量的名字/);
  assert.match(cardHtml, /电压单位为伏特 V/);
  assert.match(cardHtml, /edition=edition-v3/);
  assert.match(cardHtml, /page=3/);
  assert.match(cardHtml, /未评估是否掌握/);
  assert.equal(cardState.current_question, state.current_question);
  assert.equal(cardState.step_index, state.step_index);
  const composer = render(TutorComposer, {
    state: cardState,
    question: "我的作答草稿",
    setQuestion: () => {},
    busy: false,
    onSend: () => {},
  });
  assert.match(composer, /我的作答草稿/);
  assert.match(composer, /这个知识点我不懂/);
  assert.ok(composer.includes(state.current_question));
});
