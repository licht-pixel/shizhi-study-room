import test from "node:test";
import assert from "node:assert/strict";
import {
  learningFixture,
  learningReply,
  learningResult,
  solutionReviewResult,
} from "./helpers/learning.mjs";
import {
  fitLearningCandidates,
  fitLearningPrompt,
} from "../server/learning-context.mjs";
import { fitConversationHistory } from "../server/conversation-context.mjs";
import { HttpError } from "../server/security.mjs";
import { png } from "./helpers/document-v2.mjs";
import {
  contextInputLimit,
  estimatedTokens,
} from "../server/conversation-context.mjs";

const stages = (f) => f.calls.map((call) => call.stage);
const messages = (call) => call.body.input || call.body.messages;
const ok = (r) => assert.equal(r.status, 200, JSON.stringify(r.data));
const qa = (f, mode, extra = {}) =>
  f.qa({ learning_flow: "model-led-v2", mode, ...extra });
function checkCalls(f, expected, settings = {}) {
  assert.deepEqual(stages(f), expected);
  assert.equal(
    f.count("ai_usage"),
    expected.length,
    "no hidden retry or compression call",
  );
  for (const call of f.calls) {
    const limit =
      call.body.max_output_tokens ??
      call.body.max_completion_tokens ??
      call.body.max_tokens;
    assert.ok(
      estimatedTokens(messages(call)) <= contextInputLimit(settings, limit),
      call.stage,
    );
  }
}
function longAnalysis(input, coverage) {
  const result = learningResult(input, {
    coverage,
    gaps: coverage === "partial" ? ["部分适用范围尚未覆盖"] : [],
  });
  result.concepts = Array.from({ length: 6 }, (_, i) => ({
    ...result.concepts[i % 2],
    key: `c${i + 1}`,
    title: `电流关系核对 ${i + 1}`,
    requires: [],
    teaching: {
      meaning: "电压电流电阻是不同物理量。".repeat(30),
      rule: "欧姆定律描述电流电压电阻关系。".repeat(38),
      conditions: "适用于本题给定的同一电阻元件。".repeat(25),
      application: "先把题设物理量对应到公式中的符号。".repeat(35),
    },
  }));
  return result;
}
async function image(f) {
  const r = await f.request("/chat-attachments", "POST", {
    kind: "image",
    filename: "合成图题.png",
    base64: png().toString("base64"),
  });
  assert.equal(r.status, 201);
  return {
    attachment_ids: [r.data.id],
    imageConsent: true,
    visionConfirmed: true,
  };
}

for (const protocol of ["chat", "responses"]) {
  for (const mode of ["knowledge", "mixed"]) {
    test(`${protocol}/${mode} 长检索候选按输入预算筛选，保留连续原文和有效来源`, async (t) => {
      const f = await learningFixture(t, { protocol });
      const search = f.vectors.search;
      let retrieved;
      f.vectors.search = async (...args) => {
        const found = await search(...args);
        const base = found.sources[0];
        retrieved = Array.from({ length: 12 }, (_, i) => ({
          ...base,
          chunk_id: `budget-${i}`,
          content:
            `片段${i}：` +
            "欧姆定律中电流电压电阻必须对应同一元件。".repeat(110),
        }));
        const put = f.db.prepare("INSERT INTO chunks VALUES(?,?,?,?,?)");
        for (const [i, source] of retrieved.entries())
          put.run(source.chunk_id, f.bookId, "alice", i + 1, source.content);
        return { ...found, sources: retrieved };
      };
      const r = await qa(f, mode, await image(f));
      ok(r);
      checkCalls(f, [
        "plan",
        "analysis",
        "solution-draft",
        "solution-review",
        "answer",
      ]);
      const input = f.calls.find((c) => c.stage === "analysis").input;
      assert.ok(input.candidates.length < 12);
      assert.ok(input.candidates.length > 0);
      assert.equal(input.candidate_budget.retrieved_count, 12);
      assert.equal(
        input.candidate_budget.submitted_count,
        input.candidates.length,
      );
      assert.ok(
        input.candidates.every(
          (c, i) =>
            c.index === i + 1 && retrieved[i].content.includes(c.content),
        ),
      );
      assert.ok(
        r.data.sources.every((s) =>
          retrieved.some((c) => c.content.includes(s.content)),
        ),
      );
      assert.equal(
        r.data.retrieval.candidate_budget.submitted_count,
        input.candidates.length,
      );
    });

    for (const coverage of ["partial", "sufficient"]) {
      test(`${protocol}/${mode}/${coverage} 合法长教学分析不再撑爆复核及最终回答`, async (t) => {
        const f = await learningFixture(t, {
          protocol,
          reply: (call) => {
            if (call.stage === "analysis")
              return longAnalysis(call.input, coverage);
            if (call.stage === "solution-review") {
              const review = solutionReviewResult(call.input);
              review.steps[0].concept_ids = call.input.concepts
                .slice(0, 3)
                .map((c) => c.id);
              review.steps[1].concept_ids = call.input.concepts
                .slice(3)
                .map((c) => c.id);
              return review;
            }
            return learningReply(call);
          },
        });
        const settings =
          coverage === "sufficient" ? { context_window_tokens: 16384 } : {};
        if (settings.context_window_tokens)
          ok(
            await f.request("/ai/settings", "PUT", {
              base_url: "https://fixture.invalid/v1",
              model: "fixture-grounded",
              protocol,
              ...settings,
            }),
          );
        const r = await qa(f, mode, await image(f));
        ok(r);
        checkCalls(
          f,
          coverage === "sufficient"
            ? [
                "plan",
                "analysis",
                "solution-draft",
                "solution-review",
                "answer",
              ]
            : ["plan", "analysis", "answer"],
          settings,
        );
        assert.equal(r.data.learning.concepts.length, 6);
        assert.ok(
          r.data.learning.concepts.every(
            (c) => c.teaching.application.length > 500,
          ),
          "full teaching remains stored and public",
        );
        const final = messages(f.calls.at(-1)).at(-1).content;
        assert.doesNotMatch(
          JSON.stringify(final),
          /material_sources|card_seeds/,
        );
        assert.ok(r.data.sources.length);
        const saved = JSON.parse(
          f.db.prepare("SELECT state FROM learning_contexts").get().state,
        );
        assert.deepEqual(saved.concepts, r.data.learning.concepts);
        if (mode === "knowledge")
          assert.ok(
            r.data.learning.source_sections.every((s) => s.origin !== "model"),
          );
        else
          assert.ok(
            r.data.learning.source_sections.some((s) => s.origin === "model"),
          );
      });
    }
  }
}

test("候选装载只裁排名尾部、不改原文，装不下一个候选时明确本地拒绝", () => {
  const items = Array.from({ length: 4 }, (_, i) => ({
    index: i + 1,
    content: "连续原文".repeat(700),
  }));
  const before = structuredClone(items);
  const render = (candidates, candidate_budget) => [
    { role: "system", content: "只核对传入候选" },
    { role: "user", content: JSON.stringify({ candidates, candidate_budget }) },
  ];
  const packed = fitLearningCandidates(items, render, {});
  assert.equal(packed.candidates.length, 2);
  assert.deepEqual(packed.candidates, items.slice(0, 2));
  assert.deepEqual(items, before);
  assert.throws(
    () =>
      fitLearningCandidates(items, render, { context_window_tokens: 11000 }),
    (e) => e.status === 413 && /教材分析阶段.*本阶段未调用模型/.test(e.message),
  );
});

test("精简仅影响讲解副本；题干、图、证据、缺口和复核步骤不丢，历史整对退出", () => {
  const essential = {
    question: "保留完整当前题干",
    conditions: ["U=6 V"],
    gaps: ["禁止补造适用条件"],
    evidence: [
      {
        index: 1,
        doc_id: "book-a",
        edition_id: "edition-a",
        page: 2,
        content: "连续教材原文",
      },
    ],
    reviewed_solution: {
      steps: [{ work: "I=U/R", check: "代回检查", concept_ids: ["kp-a"] }],
    },
  };
  const before = structuredClone(essential);
  const render = (detail) => [
    { role: "system", content: "知识库模式，禁止模型补充冒充教材" },
    {
      role: "user",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...essential,
            concepts: [
              {
                id: "kp-a",
                source_indices: [1],
                ...(detail === "sources"
                  ? {}
                  : { teaching: "重复讲解".repeat(2200) }),
              },
            ],
          }),
        },
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,fixture" },
        },
      ],
    },
  ];
  const result = fitLearningPrompt(render, {});
  const input = JSON.parse(result[1].content[0].text);
  assert.deepEqual(
    Object.fromEntries(Object.entries(input).filter(([k]) => k !== "concepts")),
    before,
  );
  assert.equal(
    result[1].content[1].image_url.url,
    "data:image/png;base64,fixture",
  );
  assert.deepEqual(input.concepts, [{ id: "kp-a", source_indices: [1] }]);
  assert.deepEqual(essential, before);
  const history = [
    { role: "user", content: "旧问题".repeat(2800) },
    { role: "assistant", content: "旧回答" },
  ];
  assert.deepEqual(fitConversationHistory(history, result, {}), []);
  assert.equal(history.length, 2);
});

test("必要证据超限时不切断引文或删除图片，不以伪成功通过", () => {
  const render = () => [
    { role: "system", content: "独立复核" },
    { role: "user", content: "必要证据".repeat(2500) },
  ];
  assert.throws(
    () => fitLearningPrompt(render, {}, 8192, "solution-review"),
    (e) => e.status === 413 && /独立复核阶段.*本阶段未调用模型/.test(e.message),
  );
});

test("候选最低输入超限：JSON接口保留阶段与预算提示，不记未发出的调用", async (t) => {
  const f = await learningFixture(t);
  const imageArgs = await image(f);
  const r = await qa(f, "mixed", {
    ...imageArgs,
    question: "完整题设及必要条件。".repeat(590),
  });
  assert.equal(r.status, 413);
  assert.match(r.data.error, /阶段.*估算输入.*预算.*本阶段未调用模型/);
  assert.doesNotMatch(r.data.error, /上传内容过大/);
  assert.equal(f.calls.length, f.count("ai_usage"));
  assert.ok(f.calls.length <= 1);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("learning_contexts"), 0);
});

test("真正HTTP请求体过大仍给上传错误，而不是暴露请求体", async (t) => {
  const f = await learningFixture(t);
  const r = await qa(f, "mixed", { question: "private-body".repeat(800000) });
  assert.equal(r.status, 413);
  assert.equal(r.data.error, "上传内容过大");
  assert.equal(f.calls.length, 0);
});

test("混合模式最终输出截断明确阶段、用量保留、不自动重试或保存半成品", async (t) => {
  const f = await learningFixture(t, {
    protocol: "responses",
    reply: (call) => {
      if (call.stage === "answer") {
        const error = new HttpError(502, "模型输出达到上限，未保存为正式回答");
        error.modelFailure = {
          outcome: "incomplete",
          reason: "max_output_tokens",
          input: 1250,
          output: 8192,
        };
        throw error;
      }
      return learningReply(call);
    },
  });
  const r = await qa(f, "mixed");
  assert.equal(r.status, 502);
  assert.match(r.data.error, /正式回答阶段.*输出达到上限/);
  checkCalls(f, [
    "plan",
    "analysis",
    "solution-draft",
    "solution-review",
    "answer",
  ]);
  assert.equal(f.count("messages"), 0);
  assert.equal(f.count("learning_contexts"), 0);
  const recent = (await f.request("/ai/usage/recent")).data;
  assert.equal(recent[0].stage, "answer");
  assert.equal(recent[0].reason, "max_output_tokens");
  assert.equal(recent[0].output_tokens, 8192);
});
