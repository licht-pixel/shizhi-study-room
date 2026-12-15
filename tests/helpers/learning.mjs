import assert from "node:assert/strict";
import { fixture } from "./document-v2.mjs";
import { relayEnvelope, tutorResult } from "./tutor.mjs";

export function learningResult(input, overrides = {}) {
  const source = input.candidates[0];
  return {
    question_summary: "辨认电压、电阻与电流的关系，利用题目条件求电流。",
    conditions: ["U=6 V", "R=3 Ω"],
    coverage: "sufficient",
    gaps: [],
    queries: [],
    selections: [
      {
        source_index: source.index,
        quote: source.content.slice(0, 1600),
        role: "direct",
        reason: "提供电量单位及欧姆定律，支撑题目计算。",
      },
    ],
    concepts: [
      {
        key: "c1",
        title: "明确已知量与单位",
        purpose: "把题设条件对应到物理量。",
        kind: "prerequisite",
        source_indices: [source.index],
        requires: [],
        teaching: {
          meaning:
            "物理量符号说明测量的对象，单位说明数值的尺度：U 表示电压，R 表示电阻，I 表示电流。",
          rule: "电压用 V、电阻用 Ω、电流用 A；同一算式里的量应使用相配的单位。",
          conditions:
            "先按题目给出的单位读数，不把电压值当成电阻值；单位不一致时先换算。",
          application:
            "在本题条件中分别找到 U 和 R，先说明它们是什么量、用什么单位，下一步再列计算式。",
        },
      },
      {
        key: "c2",
        title: "用欧姆定律求电流",
        purpose: "建立本题的计算关系并核对单位。",
        kind: "core",
        source_indices: [source.index],
        requires: ["c1"],
        teaching: {
          meaning:
            "欧姆定律把同一电阻两端的电压、流过它的电流与电阻值联系起来。",
          rule: "关系为 $U=IR$；求电流时两边除以电阻，得 $I=\\frac{U}{R}$。U、I、R 的单位分别是 V、A、Ω。",
          conditions:
            "本题以给定电阻适用这一关系为前提；不要将不同元件的电压和电阻混入同一算式。",
          application:
            "把题设电压对应 U、电阻对应 R，先写出求 I 的关系，代入后用 A 表示结果。",
        },
      },
    ],
    ...overrides,
  };
}
export function groundedTurn(input, overrides = {}) {
  const turn = tutorResult({
    first: !input.state,
    step: input.state?.step_index || 0,
    assessment:
      input.state && input.action === "answer" ? "uncertain" : "not_evaluated",
  });
  delete turn.knowledge_points;
  const result = { ...turn, ...overrides };
  const schema =
    input.learning_analysis?.teaching_schema ??
    input.state?.learning?.teaching_schema ??
    2;
  if (schema === 2 && !Object.hasOwn(overrides, "explanation")) {
    delete result.explanation;
    const step = result.step_index;
    result.lesson = {
      meaning:
        step === 0
          ? "符号指明物理量，单位说明数值尺度。U 是电压、R 是电阻、I 是电流。[1]"
          : "欧姆定律联系同一电阻两端的电压和流过它的电流。[1]",
      rule:
        step === 0
          ? "电压单位为 V，电阻单位为 Ω，电流单位为 A。读数时要把符号、数值、单位对应起来。[1]"
          : "由 $U=IR$ 两边除以 R 得到 $I=\\frac{U}{R}$；U 用 V，R 用 Ω，结果 I 用 A。[1]",
      conditions:
        step === 0
          ? "不同的量不要混淆；代入公式前先确认题目给的单位。[1]"
          : "先确认 U 与 R 对应同一个电阻，再在本题适用给定关系的前提下计算。[1]",
      application:
        step === 0
          ? "回到本题，找出两个已知量对应的符号和单位，先完成整理，再做计算。"
          : step === 1
            ? "把本题的电压、电阻代入求电流关系，先列式，再自己算出数值并带上电流单位。"
            : "本题已完成：用 I=U/R=6/3=2 A 核对电流，代回 U=IR 得 6 V，与题设一致。[1]",
      ...overrides.lesson,
    };
  }
  return result;
}
export function problemPlanResult(overrides = {}) {
  return {
    question_summary: "依据电路图和已知条件求电流。",
    conditions: ["U=6 V", "R=3 Ω"],
    solution_outline:
      "候选方法为欧姆定律；先核对适用条件，再按电压与电阻关系求电流。",
    queries: ["欧姆定律"],
    uncertainties: [],
    ...overrides,
  };
}
export function sourceAnswerResult({ mixed = false, noEvidence = false } = {}) {
  return {
    answer_kind: "solution",
    sections: noEvidence
      ? [
          {
            purpose: "answer",
            origin: "model",
            text: "本题电流为 2 A；以下为模型推算，未找到教材依据。",
            source_indices: [],
          },
          {
            purpose: "step",
            origin: "model",
            text: "假设给定电阻适用 U=IR，由此 I=U/R=6/3=2 A；代回得 2×3=6 V，与题设一致。",
            source_indices: [],
          },
        ]
      : [
          {
            purpose: "concept",
            origin: "knowledge",
            text: "教材给出的关系是 U=IR。U 是电压、I 是电流、R 是电阻，单位分别为 V、A、Ω。",
            source_indices: [1],
          },
          {
            purpose: "answer",
            origin: "derived",
            text: "在本题电路满足该关系的前提下，电流 I=2 A。",
            source_indices: [1],
          },
          {
            purpose: "step",
            origin: "derived",
            text: "已知 U=6 V、R=3 Ω；由 U=IR 两边除以 R 得 I=U/R，代入 I=6/3=2 A。代回 U=IR=2×3=6 V，与题设相符。",
            source_indices: [1],
          },
          ...(mixed
            ? [
                {
                  purpose: "concept",
                  origin: "model",
                  text: "也可以用计算器核对算术；这不是检索教材的内容。",
                  source_indices: [],
                },
              ]
            : []),
        ],
  };
}
export function solutionDraftResult() {
  return {
    conclusion: "本题电流为 2 A；前提是题设的同一电阻满足 U=IR。",
    steps: [
      { goal: "辨认已知量", work: "题设给出电压 U=6 V、电阻 R=3 Ω，要求电流 I。", check: "U 的单位为 V，R 的单位为 Ω。" },
      { goal: "建立关系并求电流", work: "在同一电阻满足 U=IR 的条件下，I=U/R=6/3=2 A。", check: "代回 U=IR 得 2 A×3 Ω=6 V，符合题设。" },
    ],
  };
}
export function solutionReviewResult(input) {
  const ids = input.concepts.filter((point) => point.kind !== "extension").map((point) => point.id);
  const draft = solutionDraftResult();
  return {
    status: "ready",
    issues: [],
    conclusion: draft.conclusion,
    steps: draft.steps.map((step, index) => ({
      ...step,
      concept_ids: [ids[index] || ids[0]],
      knowledge_use: index === 0
        ? "先辨认题中 U=6 V 是电压、R=3 Ω 是电阻；同一算式前核对单位，不能将二者混淆。"
        : "确认 U、R 对应同一电阻后，由 U=IR 变形 I=U/R，用伏特与欧姆计算得到安培，再代回检验。",
    })),
  };
}
export function learningReply(call) {
  if (call.stage === "plan") return problemPlanResult();
  if (call.stage === "analysis") return learningResult(call.input);
  if (call.stage === "solution-draft") return solutionDraftResult();
  if (call.stage === "solution-review") return solutionReviewResult(call.input);
  if (call.stage === "tutor") return groundedTurn(call.input);
  const system = (call.body.messages || call.body.input)[0].content;
  if (
    system.includes("本轮为知识库＋大模型补充模式") ||
    system.includes("本轮为仅知识库模式")
  )
    return sourceAnswerResult({
      mixed: system.includes("本轮为知识库＋大模型补充模式"),
      noEvidence: !call.input.answer_prompt.includes("引用资料"),
    });
  return "依据教材 U=IR [1]，把题目条件代入 I=U/R，得到 I=2 A。此数值是基于教材关系的推导。";
}

export async function learningFixture(
  t,
  { protocol = "chat", reply, parser } = {},
) {
  const calls = [];
  const f = await fixture(t, {
    parser,
    relay: async (settings, endpoint, body, options) => {
      const content = (body.messages || body.input).at(-1).content;
      const last = Array.isArray(content)
        ? content
            .filter((p) => ["text", "input_text"].includes(p.type))
            .map((p) => p.text)
            .join("\n")
        : content;
      let input;
      try {
        input = JSON.parse(last);
      } catch {
        input = { answer_prompt: last };
      }
      const stage =
        input.task === "problem-plan"
          ? "plan"
          : input.task === "solution-draft"
            ? "solution-draft"
            : input.task === "solution-review"
              ? "solution-review"
              : input.candidates
            ? "analysis"
            : input.planned_points
              ? "tutor"
              : input.concept && input.evidence && input.current_question
                ? "card"
                : "answer";
      const call = { stage, input, endpoint, body, options };
      calls.push(call);
      const value = reply
        ? await reply(call, calls.length, f)
        : learningReply(call);
      return relayEnvelope(protocol, value);
    },
  });
  const settings = await f.request("/ai/settings", "PUT", {
    base_url: "https://fixture.invalid/v1",
    api_key: "fixture-key",
    model: "fixture-grounded",
    protocol,
  });
  assert.equal(settings.status, 200);
  const book = await f.request("/knowledge", "POST", {
    title: "合成电路教材（隔离测试）",
    body: "欧姆定律 U=IR。电压单位为伏特 V，电流单位为安培 A，电阻单位为欧姆 Ω。以上仅为合成测试材料。",
  });
  assert.equal(book.status, 201);
  const qa = (extra = {}, uid = "alice", headers = {}) =>
    f.request(
      "/ai/chat",
      "POST",
      {
        mode: "knowledge",
        learning_flow: "grounded-v1",
        question: "欧姆定律：U=6 V、R=3 Ω，如何求电流？",
        document_ids: [book.data.id],
        retrieval_mode: "single",
        ...extra,
      },
      uid,
      headers,
    );
  const start = (extra = {}, uid = "alice", headers = {}) =>
    f.request(
      "/ai/tutor",
      "POST",
      {
        learning_flow: "grounded-v1",
        question: "欧姆定律：U=6 V、R=3 Ω，如何求电流？",
        document_id: book.data.id,
        ...extra,
      },
      uid,
      headers,
    );
  const turn = (r, extra = {}, uid = "alice") =>
    f.request(
      "/ai/tutor",
      "POST",
      {
        learning_flow: "grounded-v1",
        conversation_id: r.data.conversation_id,
        revision: r.data.tutor.revision,
        action: "answer",
        question: "我的思路",
        ...extra,
      },
      uid,
    );
  const count = (table) =>
    f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  return { ...f, calls, bookId: book.data.id, qa, start, turn, count };
}
