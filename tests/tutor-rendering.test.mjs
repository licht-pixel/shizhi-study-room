import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  tutorEvidence,
  parseTutorTurn,
  publicTutorState,
} from "../server/tutor.mjs";
import { tutorResult } from "./helpers/tutor.mjs";

test("桌面辅导组件：知识点进度、固定版本出处、单步输入与完成态", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { TutorProgress, TutorComposer, tutorAssessmentLabel } =
    await vite.ssrLoadModule("/src/components/tutor-guidance.jsx");
  const evidence = tutorEvidence(
    [
      {
        doc_id: "book",
        edition_id: "edition-1",
        chunk_id: "chunk-1",
        page: 3,
        title: "合成教材",
        content: "欧姆定律 U=IR",
      },
    ],
    "book",
  );
  const seed = {
    goal: "理解电流",
    document_id: "book",
    document_title: "合成教材",
    evidence,
  };
  const initial = parseTutorTurn(
    JSON.stringify(tutorResult()),
    null,
    seed,
    "start",
  );
  const active = parseTutorTurn(
    JSON.stringify(
      tutorResult({ first: false, assessment: "correct", step: 1 }),
    ),
    initial,
    null,
    "answer",
  );
  const finished = parseTutorTurn(
    JSON.stringify(
      tutorResult({ first: false, assessment: "correct", step: 2 }),
    ),
    active,
    null,
    "answer",
  );
  const render = (C, props) =>
    renderToStaticMarkup(React.createElement(C, props));
  const html = render(TutorProgress, {
    state: publicTutorState(active),
    sources: evidence,
  });
  assert.ok(html.includes("1/2 步"));
  assert.match(html, /data-status="completed"/);
  assert.match(html, /aria-current="step"/);
  assert.match(html, /edition=edition-1/);
  assert.match(html, /page=3/);
  assert.match(html, /不等于长期掌握/);
  assert.equal((html.match(/href=/g) || []).length, 2);
  const base = {
    state: publicTutorState(active),
    question: "我的思路",
    setQuestion: () => {},
    busy: false,
    onSend: () => {},
  };
  const composer = render(TutorComposer, base);
  assert.match(composer, /提交本步作答/);
  assert.match(composer, /给一点提示/);
  assert.match(composer, /<button[^>]*type="button"[^>]*>[\s\S]*?给一点提示/);
  assert.doesNotMatch(composer, /本轮教材<select/);
  const pending = render(TutorComposer, {
    ...base,
    busy: true,
    busyLabel: "辅导中…",
  });
  assert.match(pending, /<textarea[^>]*disabled/);
  assert.equal((pending.match(/<button[^>]*disabled/g) || []).length, 3);
  const complete = render(TutorComposer, {
    ...base,
    state: publicTutorState(finished),
  });
  assert.match(complete, /本轮练习已保存/);
  assert.doesNotMatch(complete, /<textarea|<button/);
  const progress = render(TutorProgress, {
    state: publicTutorState(finished),
    sources: evidence,
  });
  assert.match(progress, /本轮练习完成/);
  assert.doesNotMatch(progress, /aria-current="step"/);
  assert.equal(tutorAssessmentLabel("partial"), "部分正确 · 继续这一步");
  assert.equal(tutorAssessmentLabel("correct"), "本步作答正确");
  const start = render(TutorComposer, { ...base, state: null, question: "" });
  assert.match(start, /本轮教材/);
  assert.match(start, /教材关键词（可选）/);
  assert.match(start, /截图识题 → 校对 → 教材定位/);
  assert.match(start, /上传题目截图/);
  assert.match(start, /选择题目截图/);
  assert.match(start, /不直接解题/);
  assert.doesNotMatch(start, /给一点提示/);
});

