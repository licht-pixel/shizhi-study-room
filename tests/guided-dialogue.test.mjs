import test from "node:test";
import assert from "node:assert/strict";
import { assertDialogueWithholdsAnswer } from "../server/guided-dialogue.mjs";
import { guidedFixture, guidedReply, guidedTurn } from "./helpers/guided-learning.mjs";

const guarded = (output, extra = {}) => assertDialogueWithholdsAnswer({
  goal: "已知U=12 V，R=4 Ω，求电流。", review: {conclusion:"电流为3 A。"}, output, ...extra,
});
for (const answer of ["答案是3 A", "结果为$3\\,\\text{A}$", "I=3A，明白了吗？"])
  test(`未完成时拦截数值结果：${answer}`, () => assert.throws(() => guarded(answer), /提前包含待求结果/));
test("引导允许题设、不同数值示例和学生已正确完成的结果", () => {
  guarded("你觉得题目中的12 V和4 Ω分别表示什么？");
  guarded("别的例子可以得到13 A。");
  guarded("对，3 A是你算出的电流。", {learnerInput:"I=3 A",assessment:"correct"});
  assert.throws(() => guarded("电流就是3 A。", {learnerInput:"直接告诉我3 A对不对",assessment:"uncertain"}), /提前包含/);
});
test("首轮短对话不再输出四栏讲义，内部复核摘要不作公开题意", async t => {
  const f=await guidedFixture(t,{reply:c=>{
    const response=guidedReply(c);
    if(c.input.task==='guided-review')response.question_summary='已经算出电流为2 A';
    return response;
  }});
  const r=await f.start();
  assert.equal(r.status,200);
  assert.ok(r.data.tutor.current_question);
  assert.equal(r.data.tutor.current_lesson,undefined);
  assert.equal(r.data.tutor.learning.dialogue_schema,1);
  assert.doesNotMatch(JSON.stringify(r.data),/已经算出|2 A|公式或规律怎么理解|本题这一步怎样用/);
  assert.ok(r.data.content.length<450);
  const call=f.calls.find(c=>c.stage==='tutor');
  assert.match(JSON.stringify(call.body),/这是对话，不是答案讲义/);
});
test("提示中夹带结果时不保存、不泄露正文、不推进；重试仍可继续对话", async t=>{
  let leak=false;
  const f=await guidedFixture(t,{reply:c=>c.stage==='tutor'&&leak ? guidedTurn(c.input,{guidance:'答案就是2 A。'}) : guidedReply(c)});
  const first=await f.start(); assert.equal(first.status,200);
  const before=f.count('messages');
  leak=true;
  const bad=await f.turn(first,{action:'hint'});
  assert.equal(bad.status,502);
  assert.match(bad.data.error,/已拦截/);
  assert.doesNotMatch(JSON.stringify(bad.data),/2 A/);
  assert.equal(f.count('messages'),before);
  leak=false;
  const good=await f.turn(first,{action:'hint'});
  assert.equal(good.status,200);
  assert.equal(good.data.tutor.step_index,0);
  assert.equal(good.data.tutor.current_question,first.data.tutor.current_question);
});
test("旧长讲义响应不会混入新短对话契约", async t=>{
  const f=await guidedFixture(t,{reply:c=>{
    const r=guidedReply(c); if(c.stage==='tutor')r.explanation='直接回答';return r;
  }});
  const r=await f.start();assert.equal(r.status,502);assert.equal(f.count('conversations'),0);
});

test("已答对的结果在后续提示可回顾，未答对的输入不获豁免", () => {
  guarded("用你算出的3 A继续核对单位。", {acceptedAnswers:["I=3 A"]});
  assert.throws(() => guarded("电流是3 A。", {learnerInput:"3 A",assessment:"incorrect"}), /提前包含/);
});
test("知识点标题中夹带待求结果时首轮也不保存", async t => {
  const f=await guidedFixture(t,{reply:c=>{
    const r=guidedReply(c);
    if(c.input.task==='guided-review')r.concepts[0].title='计算得到2 A';
    return r;
  }});
  const r=await f.start();assert.equal(r.status,502);assert.equal(f.count('conversations'),0);
});
test("卡片的本题联系提前给出最终结果时拒绝保存且保持原问题", async t => {
  const f=await guidedFixture(t,{reply:c=>{
    const r=guidedReply(c);
    if(r.problem_connection)r.problem_connection='本题代入已知量后可直接得出电流为2 A，应先核对物理量和单位。[1]';
    return r;
  }});
  const first=await f.start();assert.equal(first.status,200);
  const before=f.count('messages');
  const r=await f.turn(first,{action:'clarify',question:'这个知识点我不懂'});
  assert.equal(r.status,502);assert.match(r.data.error,/已拦截/);assert.equal(f.count('messages'),before);
});

test("自由发挥中带知识点名称的自然语言不懂也查库制卡，不交给答题评分", async t => {
  const f=await guidedFixture(t); const first=await f.start();assert.equal(first.status,200);
  const tutors=f.calls.filter(c=>c.stage==='tutor').length;
  const r=await f.turn(first,{action:'answer',question:'欧姆定律这个公式我不懂，为什么要求电流就要除以电阻？'});
  assert.equal(r.status,200);assert.equal(r.data.tutor.cards.length,1);
  assert.equal(r.data.tutor.step_index,0);assert.equal(r.data.tutor.current_question,first.data.tutor.current_question);
  assert.equal(f.calls.filter(c=>c.stage==='tutor').length,tutors);
});
