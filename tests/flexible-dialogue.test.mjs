import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dialogueReferenceContext, isCardFollowUp } from "../server/dialogue-policy.mjs";
import { guidedFixture, guidedReply, guidedTurn, ok } from "./helpers/guided-learning.mjs";

const dialogue = (input, overrides = {}) => guidedTurn(input, {
  interaction: "follow_up", assessment: "not_evaluated", step_index: input.state.step_index,
  feedback: "如果你指的是刚才那段写法，我们可以先讨论它的含义。", guidance: "", question: "", ...overrides,
});
const fixture = (t, response) => guidedFixture(t, { reply: c => c.stage === "tutor" && c.input.state ? response(c.input) : guidedReply(c) });

for (const mode of ["chat", "mixed", "knowledge"]) test(`${mode}：追问不是作答，不强制重复原题，历史恢复交流状态`, async t => {
  const f = await fixture(t, input => dialogue(input));
  const first = ok(await f.start({mode, ...(mode !== "chat" ? {document_ids:[f.bookId]} : {})}));
  const next = ok(await f.turn(first, {question:"能这样写吗"}));
  assert.equal(next.data.tutor.interaction, "follow_up");
  assert.equal(next.data.tutor.assessment, "not_evaluated");
  assert.equal(next.data.tutor.step_index, 0);
  assert.equal(next.data.tutor.current_question, first.data.tutor.current_question);
  assert.equal(next.data.tutor.reply_question, "");
  assert.doesNotMatch(next.data.content, /作答反馈|这一步请你试试|第 1|请写出题设|按.*格式/);
  const input = f.calls.at(-1).input;
  assert.equal(input.dialogue_contract, "flexible-v1");
  assert.equal(input.reference_context.assessment_target, first.data.tutor.current_question);
  assert.ok(input.recent_dialogue.length);
  const history = ok(await f.request(`/conversations/${first.data.conversation_id}`));
  assert.deepEqual(history.data.at(-1).tutor, next.data.tutor);
  assert.doesNotMatch(JSON.stringify(history.data), /private_solution_check|reviewed_solution|accepted_answers/);
});

test("澄清小问题不替换原学习目标；原目标答对后才推进", async t => {
  const f = await fixture(t, input => input.learner_input === "U=6 V，R=3 Ω" ? guidedTurn(input) : dialogue(input, {
    interaction: input.learner_input === "能这样写吗" ? "clarification" : "follow_up",
    feedback: "我们先确认你指的是什么。", question: input.learner_input === "能这样写吗" ? "你指的是哪个符号？" : "",
  }));
  const first = ok(await f.start());
  const clarify = ok(await f.turn(first, {question:"能这样写吗"}));
  assert.equal(clarify.data.tutor.reply_question, "你指的是哪个符号？");
  const small = ok(await f.turn(clarify, {question:"我指的是 U"}));
  assert.equal(f.calls.at(-1).input.reference_context.last_visible_question, "你指的是哪个符号？");
  assert.equal(small.data.tutor.current_question, first.data.tutor.current_question);
  assert.equal(small.data.tutor.step_index, 0);
  const correct = ok(await f.turn(small, {question:"U=6 V，R=3 Ω"}));
  assert.equal(correct.data.tutor.step_index, 1);
  assert.equal(correct.data.tutor.assessment, "correct");
  assert.notEqual(correct.data.tutor.current_question, first.data.tutor.current_question);
});

for (const [label, overrides] of [
  ["追问伪装评分", {assessment:"correct",step_index:1}],
  ["未评价却跳步", {step_index:1}],
  ["未知意图", {interaction:"anything"}],
  ["正文全空", {feedback:"",guidance:"",question:""}],
  ["伪造引用", {guidance:"看原文[999]。"}],
  ["提前泄漏结果", {guidance:"答案就是2 A。"}],
]) test(`${label}被拦截，不落库不推进`, async t => {
  const f = await fixture(t, input => dialogue(input, overrides));
  const first = ok(await f.start()); const messages = f.count("messages");
  const bad = await f.turn(first, {question:"为什么"});
  assert.equal(bad.status,502);
  assert.equal(f.count("messages"), messages);
  const history = ok(await f.request(`/conversations/${first.data.conversation_id}`));
  assert.equal(history.data.at(-1).tutor.revision, first.data.tutor.revision);
});

test("懂了即使被模型误判正确，也不评分、不推进或偷换问题", async t => {
  const f = await fixture(t, input => dialogue(input, {interaction:"answer", assessment:"correct", step_index:1, question:"新目标"}));
  const first = ok(await f.start());
  const next = ok(await f.turn(first, {question:"懂了"}));
  assert.equal(next.data.tutor.interaction, "acknowledgement");
  assert.equal(next.data.tutor.assessment, "not_evaluated");
  assert.equal(next.data.tutor.step_index, 0);
  assert.equal(next.data.tutor.current_question, first.data.tutor.current_question);
  assert.equal(next.data.tutor.reply_question, "");
  assert.doesNotMatch(next.data.content, /新目标|仅确认理解不记为答对/);
});

test("卡片后的继续困惑进入交流，保留卡片；明确制卡按钮仍重新检索", async t => {
  const f = await fixture(t, input => dialogue(input, {guidance:"换个说法：符号是名字，单位是计量的尺度。[1]"}));
  const first = ok(await f.start());
  const card = ok(await f.turn(first, {question:"这一步我不懂"}));
  const callCount = f.calls.length;
  const next = ok(await f.turn(card, {question:"看完卡片还是不懂"}));
  assert.equal(f.calls.length, callCount + 1);
  assert.equal(f.calls.at(-1).stage, "tutor");
  assert.equal(next.data.tutor.interaction, "follow_up");
  assert.deepEqual(next.data.tutor.cards, card.data.tutor.cards);
  const context = f.calls.at(-1).input.reference_context;
  assert.equal(context.current_card.title, card.data.card.title);
  assert.match(context.current_card.plain_explanation, /符号就像量的名字/);
  const updated = ok(await f.turn(next, {action:"clarify",question:"卡片里的单位我还是不懂"}));
  assert.equal(updated.data.tutor.event, "knowledge_card");
  assert.equal(updated.data.tutor.cards.length, 1);
});

test("卡片引用转换成会话编号、限制公开字段、识别空代码块", () => {
  const base = {step_index:0, points:[{id:"current"}], evidence:[{evidence_id:"b",index:4}],
    assessment_question:"原目标",turn:{question:"小追问"}, learning:{dialogue_schema:1},
    cards:[{concept_id:"current",title:"类", definition:"类的定义[1]。缺失来源[2]。",plain_explanation:"抽象描述",example:"class Student: pass",quick_check:"辨认类",sources:[{index:1,evidence_id:"b"},{index:2,evidence_id:"missing"}],private_solution_check:"SECRET",unknown:"SECRET"}]};
  const context = dialogueReferenceContext(base, "能这样写吗\n```txt\n\n```");
  assert.equal(context.empty_code_block, true);
  assert.equal(context.current_card.definition, "类的定义[4]。缺失来源。");
  assert.equal(context.last_visible_question, "小追问");
  assert.doesNotMatch(JSON.stringify(context), /SECRET|unknown/);
  assert.equal(dialogueReferenceContext(base,"```py\ns1 = Student()\n```").empty_code_block, false);
  assert.equal(isCardFollowUp(base, "卡片我还是不懂"), true);
  assert.equal(isCardFollowUp({...base,cards:[]}, "卡片我还是不懂"), false);
});

test("旧协议无interaction仍可解析，不要求迁移历史会话", async t => {
  const f = await guidedFixture(t, {reply:c=>{const r=guidedReply(c);if(c.stage==="tutor")delete r.interaction;return r;}});
  const first = ok(await f.start());
  assert.equal(first.data.tutor.interaction, undefined);
  const next = ok(await f.turn(first,{question:"U=6 V，R=3 Ω"}));
  assert.equal(next.data.tutor.step_index,1);
});

test("电脑UI：交流标签不判错，练习折叠但保留，输入框允许追问与代码", async t => {
  const vite = await createServer({configFile:false,optimizeDeps:{noDiscovery:true,include:[],entries:[]},plugins:[react()],server:{middlewareMode:true,hmr:false,watch:null},appType:"custom"});
  t.after(()=>vite.close());
  const {tutorTurnLabel,TutorComposer} = await vite.ssrLoadModule("/src/components/tutor-guidance.jsx");
  const state = {flow:"guided-learning-v3",learning:{dialogue_schema:1},status:"active",interaction:"follow_up",assessment:"not_evaluated",current_question:"原学习目标",cards:[],points:[],step_index:0};
  assert.equal(tutorTurnLabel(state),"交流答疑 · 进度保留");
  assert.doesNotMatch(tutorTurnLabel(state), /补充思路|反馈|错误/);
  const html=renderToStaticMarkup(React.createElement(TutorComposer,{state,question:"",setQuestion:()=>{},busy:false,onSend:()=>{}}));
  assert.match(html,/<details class="reader-note" aria-label="当前待答问题">/);
  assert.match(html,/原学习目标/);
  assert.match(html,/可以直接追问、贴代码一起看/);
  assert.doesNotMatch(html,/发送回答|<details class="reader-note"[^>]* open/);
});
