import assert from "node:assert/strict";
import { acknowledgementOnly } from "../../server/tutor.mjs";
import {
  learningFixture,
  learningReply,
  groundedTurn,
  solutionDraftResult,
} from "./learning.mjs";
import { GUIDED_FLOW } from "../../server/guided-learning.mjs";

export const QUESTION = "欧姆定律：U=6 V、R=3 Ω，如何求电流？";
export const solveReply = () => ({
  ...solutionDraftResult(),
  status: "ready",
  issues: [],
});
export function reviewReply() {
  const draft = solutionDraftResult();
  return {
    ...draft,
    status: "ready",
    issues: [],
    question_summary: "辨认物理量，再按欧姆定律求电流。",
    conditions: ["U=6 V", "R=3 Ω"],
    concepts: [
      {
        key: "c1",
        title: "电压与电阻的单位",
        purpose: "正确辨认已知物理量及其单位。",
        requires: [],
      },
      {
        key: "c2",
        title: "欧姆定律",
        purpose: "用同一电阻的电压、电阻求电流。",
        requires: ["c1"],
      },
    ],
    steps: draft.steps.map((step, i) => ({
      ...step,
      concept_keys: [`c${i + 1}`],
      knowledge_use: i
        ? "先核对同一电阻两端的电压和电阻，再利用欧姆定律计算并核对单位。"
        : "本步把电压与电阻分别对应题目条件中的符号，再检查伏特与欧姆单位。",
    })),
  };
}
export function evidenceReply(input) {
  const source = input.candidates[0];
  return {
    selections: source
      ? [{ source_index: source.index, quote: source.content }]
      : [],
    support: input.concepts.map((p) => ({
      concept_id: p.concept_id,
      source_indices: source ? [source.index] : [],
    })),
  };
}
export function cardReply() {
  return {
    definition:
      "电压、电阻与电流分别用 U、R、I 表示，教材用伏特、欧姆和安培区分单位。[1]",
    plain_explanation:
      "符号就像量的名字，单位说明测量尺度；先识别是哪种量，再核对数值和单位。[1]",
    key_points: [
      "电压 U 的单位是伏特 V，不是欧姆。[1]",
      "电阻 R 的单位是欧姆 Ω，电流 I 的单位是安培 A。[1]",
    ],
    example:
      "自拟练习：给出 U=12 V 和 R=4 Ω，先把 U 对应电压、R 对应电阻，再把单位分别对应 V 与 Ω，得到电压十二伏、电阻四欧姆；这一步不求电流。[1]",
    problem_connection:
      "本题先从条件辨认 U 与 R 对应的物理量和单位，整理好再思考怎样建立关系，不急着计算。[1]",
    common_mistake:
      "不要将电压单位伏特误写成欧姆，先检查符号指的是哪个物理量。",
    quick_check: "若一只电阻标有 R=5 Ω，R 代表什么量，Ω 代表什么单位？",
  };
}
export function guidedTurn(input, overrides = {}) {
  const correct =
    input.action === "answer" &&
    ["U=6 V，R=3 Ω", "I=2 A"].includes(input.learner_input);
  const step = (input.state?.step_index || 0) + (correct ? 1 : 0);
  const output = groundedTurn(input, {
    step_index: step,
    assessment:
      !input.state || input.action === "hint"
        ? "not_evaluated"
        : correct
          ? "correct"
          : "uncertain",
    ...overrides,
  });
  const current =
    input.planned_points[
      Math.min(output.step_index, input.planned_points.length - 1)
    ];
  const cite = current.source_indices.length
    ? `[${current.source_indices[0]}]`
    : "";
  output.lesson = Object.fromEntries(
    Object.entries(output.lesson).map(([k, v]) => [
      k,
      v.replaceAll("[1]", cite),
    ]),
  );
  if (!cite) output.lesson.meaning += "（模型引导，尚无教材依据。）";
  // groundedTurn's stock question comes from the old state; supply the intended output step.
  output.question =
    output.step_index === 0
      ? "请写出题设已知的电压、电阻及其单位。"
      : output.step_index === 1
        ? "现在请用关系式求出电流，并写出单位。"
        : "";
  if (input.learning_analysis?.dialogue_schema === 1) {
    output.interaction = overrides.interaction ?? (!input.state ? "start" : input.action === "hint" ? "hint" : acknowledgementOnly(input.learner_input) ? "acknowledgement" : "answer");
    if (output.interaction === "acknowledgement" && overrides.assessment === undefined) output.assessment = "not_evaluated";
    output.guidance = output.step_index >= input.planned_points.length
      ? "你已经完成本题计算，并核对了单位。" + cite
      : "先看当前这一步，试着把你的思路写出来；需要时我会给一点提示。" + cite;
    delete output.lesson;
    delete output.explanation;
    if (overrides.guidance !== undefined) output.guidance = overrides.guidance;
    if (overrides.question !== undefined) output.question = overrides.question;
  }
  return output;
}
export function guidedReply(call) {
  if (call.input.task === "guided-solve") return solveReply();
  if (call.input.task === "guided-review") return reviewReply();
  if (call.input.task === "guided-evidence") return evidenceReply(call.input);
  if (
    call.input.planned_points &&
    call.input.learning_analysis?.flow === GUIDED_FLOW
  )
    return guidedTurn(call.input);
  if (call.stage === "card") return cardReply();
  return learningReply(call);
}
export async function guidedFixture(t, options = {}) {
  const f = await learningFixture(t, {
    ...options,
    reply: options.reply || guidedReply,
  });
  const start = (extra = {}, uid = "alice", headers = {}) =>
    f.request(
      "/ai/learn",
      "POST",
      {
        learning_flow: GUIDED_FLOW,
        mode: "chat",
        question: QUESTION,
        ...extra,
      },
      uid,
      headers,
    );
  const turn = (r, extra = {}, uid = "alice", headers = {}) =>
    f.request(
      "/ai/learn",
      "POST",
      {
        learning_flow: GUIDED_FLOW,
        conversation_id: r.data.conversation_id,
        revision: r.data.tutor.revision,
        action: "answer",
        question: "我的思路",
        ...extra,
      },
      uid,
      headers,
    );
  return { ...f, start, turn, legacyStart: f.start, legacyTurn: f.turn };
}
export const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r;
};
export const stages = (f) =>
  f.calls.map((call) => call.input.task || call.stage);
export const frozen = (r) => ({
  step: r.data.tutor.step_index,
  assessment: r.data.tutor.assessment,
  question: r.data.tutor.current_question,
  lesson: r.data.tutor.current_lesson,
});
