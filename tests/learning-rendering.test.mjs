import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { parseLearningAnalysis, publicLearning } from "../server/learning.mjs";
import { learningResult, groundedTurn } from "./helpers/learning.mjs";
import { parseTutorTurn, publicTutorState } from "../server/tutor.mjs";

test("知识地图与辅导展示：用途、前置关系、固定出处、不冒称掌握、已见答案提示", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { LearningAnalysis } = await vite.ssrLoadModule(
    "/src/components/learning-analysis.jsx",
  );
  const { TutorProgress } = await vite.ssrLoadModule(
    "/src/components/tutor-guidance.jsx",
  );
  const { DocumentCitation } = await vite.ssrLoadModule(
    "/src/components/document-citation.jsx",
  );
  const candidates = [
    {
      index: 1,
      doc_id: "book",
      edition_id: "edition-1",
      chunk_id: "c",
      page: 3,
      title: "合成教材",
      content: "欧姆定律 U=IR。电压为 V，电阻为 Ω。",
    },
  ];
  const data = {
    ...parseLearningAnalysis(
      JSON.stringify(
        learningResult(
          { candidates },
          { coverage: "partial", gaps: ["适用条件需补充"] },
        ),
      ),
      candidates,
    ),
    id: "a",
    question: "求电流",
    snapshots: [{ id: "book" }],
    skill: { name: "textbook-teach" },
  };
  const analysis = publicLearning(data);
  const render = (C, props) =>
    renderToStaticMarkup(React.createElement(C, props));
  const html = render(LearningAnalysis, {
    analysis,
    sources: data.evidence,
    onLearn: () => {},
    busy: true,
  });
  assert.match(html, /本题用途/);
  assert.match(html, /先了解/);
  assert.match(html, /不表示你尚未掌握/);
  assert.match(html, /适用条件需补充/);
  assert.match(html, /edition=edition-1/);
  assert.match(html, /<button[^>]*disabled[^>]*>基于这些依据，带我学会/);
  assert.doesNotMatch(html, /教学诊断|未掌握率/);
  const multi = render(LearningAnalysis, {
    analysis: { ...analysis, can_tutor: false },
    onLearn: () => {},
  });
  assert.doesNotMatch(multi, /<button/);
  assert.match(multi, /一本教材为一轮/);
  for (const mode of ["knowledge", "mixed"]) {
    const partial = render(LearningAnalysis, {
      analysis: publicLearning({ ...data, flow: "model-led-v2", answer_mode: mode }),
      onLearn: () => {},
    });
    assert.match(partial, /本题教材依据尚不充分/);
    assert.doesNotMatch(partial, /<button|本次分析涉及多本教材/);
    if (mode === "knowledge") assert.match(partial, /完成解题复核后/);
  }
  const seed = {
    goal: "求电流",
    document_id: "book",
    document_title: "合成教材",
    learning: data,
    evidence: data.evidence,
    solution_seen: true,
  };
  const state = parseTutorTurn(
    JSON.stringify(groundedTurn({ state: null })),
    null,
    seed,
    "start",
  );
  const progress = render(TutorProgress, {
    state: publicTutorState(state),
    sources: data.evidence,
  });
  assert.match(progress, /已看过解答/);
  assert.match(progress, /不记为独立解题/);
  assert.match(progress, /前置知识/);
  assert.match(progress, /本题用途/);
  const citation = render(DocumentCitation, { source: data.evidence[0] });
  assert.match(citation, /直接依据/);
  assert.match(citation, /支撑题目计算/);
});

test("页面接通新流程及新会话转入，避免 mode 异步更新导致错发端点", () => {
  const page = readFileSync(
    new URL("../src/pages/AI.jsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /learningRequest\(\{/);
  assert.match(page, /const \{ endpoint, body \}/);
  assert.match(page, /analysis_id: m\.learning\.id/);
  assert.match(page, /conversation_id: undefined/);
  assert.match(page, /isTransfer \? \[\] : rows/);
  assert.match(page, /learning: response\.learning/);
});

test("具体材料来源面板：书名、真实页/版本、内部原文链接及模型未核验声明", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { LearningAnalysis, MaterialSources } = await vite.ssrLoadModule(
    "/src/components/learning-analysis.jsx",
  );
  const { sourceAnswerResult } = await import("./helpers/learning.mjs");
  const { parseMixedAnswer, MODEL_LED_FLOW } = await import(
    "../server/answer-policy.mjs"
  );
  const candidates = [
    {
      index: 1,
      doc_id: "circuit-book",
      edition_id: "edition-safe-20261005",
      chunk_id: "c-49",
      page_number: 49,
      title: "合成电路教材",
      content: "欧姆定律 U=IR。电压单位为 V，电阻单位为 Ω。",
    },
  ];
  const data = {
    ...parseLearningAnalysis(
      JSON.stringify(learningResult({ candidates })),
      candidates,
    ),
    id: "analysis-render",
    flow: MODEL_LED_FLOW,
    answer_mode: "mixed",
    question: "求电流",
    model: "MODEL_FIXTURE",
    snapshots: [{ id: "circuit-book" }],
    skill: { name: "textbook-teach" },
  };
  data.source_sections = parseMixedAnswer(
    JSON.stringify(sourceAnswerResult({ mixed: true })),
    data.evidence,
  ).sections;
  const analysis = publicLearning(data);
  const render = (C, props) =>
    renderToStaticMarkup(React.createElement(C, props));
  const html = render(LearningAnalysis, {
    analysis,
    sources: data.evidence,
    onLearn: () => {},
  });
  assert.match(html, /aria-label="回答的材料来源"/);
  assert.match(html, /《合成电路教材》/);
  assert.match(html, /第 49 页/);
  assert.match(html, /版本 edition-/);
  assert.match(
    html,
    /doc=circuit-book.*page=49.*edition=edition-safe-20261005/,
  );
  assert.match(html, /与本题的关系/);
  assert.match(html, /MODEL_FIXTURE/);
  assert.match(html, /本项目未检索外部材料/);
  assert.match(html, /具体书籍、论文或网页出处未核验/);
  assert.match(html, /不作为教材知识点或卡片依据/);
  assert.match(html, /已保留 2 个教材知识点与原文依据/);
  assert.match(html, /当前尚未生成卡片，也不表示已经掌握/);
  // MathML xmlns is not an external material request or link.
  assert.doesNotMatch(html, /(?:href|src)="https?:\/\//);
  const unpaged = render(MaterialSources, {
    analysis: {
      ...analysis,
      material_sources: [{ ...analysis.material_sources[0], page_number: 0 }],
    },
  });
  assert.match(unpaged, /未分页文档/);
  assert.doesNotMatch(unpaged, /第 0 页/);
  const noMaterials = render(LearningAnalysis, {
    analysis: {
      ...analysis,
      concepts: [],
      material_sources: [],
      card_seeds: [],
      can_tutor: false,
    },
  });
  assert.match(noMaterials, /回答的材料来源/);
  assert.match(noMaterials, /本轮没有可引用的教材材料/);
  assert.match(noMaterials, /未检索外部材料/);
  assert.doesNotMatch(noMaterials, /本题知识地图/);
});
