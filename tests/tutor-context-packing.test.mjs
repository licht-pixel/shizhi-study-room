import test from 'node:test';
import assert from 'node:assert/strict';
import { fitTutorMessages, tutorMessages, publicTutorState } from '../server/tutor.mjs';
import { estimatedTokens } from '../server/conversation-context.mjs';
import { guidedFixture, ok } from './helpers/guided-learning.mjs';

for (const protocol of ['chat','responses']) test(`${protocol}: 分步预算只传一次计划，完整保留原文、当前问题、卡片与私有复核`, async(t)=>{
  const f=await guidedFixture(t,{protocol});
  const first=ok(await f.start({mode:'knowledge',scope:{mode:'single',document_ids:[f.bookId]}}));
  const row=f.db.prepare('SELECT state FROM tutor_sessions').get();
  const state=JSON.parse(row.state);
  const original=structuredClone(state);
  const question='已经理解概念，请说明单位的含义。';
  const input=JSON.parse(tutorMessages(state,null,'answer',question,[])[1].content);
  assert.equal(input.learning_analysis.concepts,undefined);
  assert.equal(input.state.learning,undefined);
  assert.equal(input.state.points,undefined);
  assert.deepEqual(input.planned_points,state.learning.concepts.filter(p=>p.kind!=='extension'));
  assert.equal(input.state.current_question,publicTutorState(state).current_question);
  assert.ok(input.private_solution_check.current.steps.length);
  for(const source of input.evidence) assert.equal(source.content,state.evidence.find(s=>s.index===source.index).content);
  assert.deepEqual(state,original,'packing must not mutate stored state');
  const next=ok(await f.turn(first,{question:'U=6 V，R=3 Ω'}));
  assert.equal(next.data.tutor.step_index,1);
  assert.ok(next.data.tutor.learning.concepts.length,'public plan remains intact');
  const call=f.calls.at(-1);
  assert.ok(estimatedTokens(call.body.input||call.body.messages)<=8000);
});

test('分步必要证据超限仍拒绝；精简只去掉派生讲解，历史按完整轮次退出',async(t)=>{
  const f=await guidedFixture(t);ok(await f.start());
  const state=JSON.parse(f.db.prepare('SELECT state FROM tutor_sessions').get().state);
  for(const p of state.learning.concepts) p.teaching={meaning:'派生解释'.repeat(2200),rule:'规则',conditions:'同一元件',application:'派生用法'.repeat(1200)};
  const history=Array.from({length:20},(_,i)=>[{role:'user',content:`问题${i}：`+'旧问'.repeat(300)},{role:'assistant',content:`回答${i}：`+'旧答'.repeat(300)}]).flat();
  const packed=fitTutorMessages(state,null,'answer','请继续解释',history,{});
  const input=JSON.parse(packed[1].content);
  assert.ok(estimatedTokens(packed)<=8000);
  assert.equal(input.planned_points[0].teaching.meaning,undefined);
  assert.equal(input.planned_points[0].teaching.rule,'规则');
  assert.deepEqual(input.private_solution_check,JSON.parse(tutorMessages(state,null,'answer','请继续解释',[])[1].content).private_solution_check);
  assert.ok(input.recent_dialogue.length<history.length);
  if(input.recent_dialogue.length){assert.equal(input.recent_dialogue[0].role,'user');assert.deepEqual(input.recent_dialogue,history.slice(-input.recent_dialogue.length));}
  const evidence={index:1,evidence_id:'large',doc_id:'book',content:'必要原文'.repeat(3000)};
  state.evidence=[evidence];state.learning.concepts[0].evidence_ids=['large'];
  assert.throws(()=>fitTutorMessages(state,null,'answer','继续',[],{}),{status:413});
});
