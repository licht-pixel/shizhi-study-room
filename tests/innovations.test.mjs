import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createApp} from '../server/app.mjs';
import {bubbleFrames,roundRobin,memorySchedule} from '../src/components/experiment-engine.js';
import {parseDiagnosis,parseRepair} from '../server/routes/diagnostics.mjs';

test('冒泡排序输出有序且不修改原数组',()=>{const a=[8,3,6,2,5];assert.deepEqual(bubbleFrames(a).at(-1).values,[2,3,5,6,8]);assert.deepEqual(a,[8,3,6,2,5]);assert.deepEqual(bubbleFrames([2,2,1]).at(-1).values,[1,2,2]);});
test('轮转计算总时间与独立手算周转时间',()=>{const x=roundRobin([20,15,25],5);assert.deepEqual(x.completion,[50,40,60]);assert.equal(x.total,60);assert.deepEqual(roundRobin([2,8],5).completion,[2,10]);});
test('交叉存储考虑同一体重用与总线冲突',()=>{assert.equal(memorySchedule(8,4,200,50).total,600);assert.equal(memorySchedule(8,1,200,50,false).total,1650);const s=memorySchedule(8,2,400,10);for(let i=2;i<8;i++)assert.ok(s.segments[i].start-s.segments[i-2].start>=400);for(let i=1;i<8;i++)assert.ok(s.segments[i].transfer>=s.segments[i-1].end);});
test('不接受模型捏造错步和不存在的教材引用',()=>{assert.throws(()=>parseDiagnosis(JSON.stringify({assessment:'incorrect',first_error:'没写过',reason:'错',concept:'存储',queries:['存储']}),'原文'));assert.throws(()=>parseRepair(JSON.stringify({evidence_indices:[2]}),[{}]));});

test('真实HTTP诊断、补练、持久化和账号隔离',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'shumei-test-'));let calls=0,mode='normal';
 const fixture=async(_settings,_path,body)=>{
  calls++;const prompt=body.messages[0].content;const input=JSON.parse(body.messages.at(-1).content);let out;
  if(prompt.includes('错因诊断老师'))out={assessment:'incorrect',first_error:mode==='bad-quote'?'不存在的内容':'4×200=800ns',reason:'忽略交叉启动与总线传送，应核对时序。',concept:'低位交叉存储',queries:['低位交叉存储 存取周期 总线'],clarification:''};
  else if(prompt.includes('补救教师'))out={explanation:input.sources.length?'依据给出的材料，交叉启动与总线传送需要分别安排。':'模型补充、待核对：交叉启动与总线传送需要分别安排。',hint:'分别标出每个体的启动时间和总线传送时间。',practice:'自拟：首字启动0ns，存取200ns，启动间隔50ns，4体传4字，含最后传送共多久？',evidence_indices:input.sources.length?[1]:[],experiment:'memory'};
  else out={assessment:'correct',feedback:'400ns符合本题假设，仅表示本次练习答对。'};
  return {choices:[{message:{content:JSON.stringify(out)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:100}};
 };
 const options={dbPath:join(dir,'study.db'),documentsDir:join(dir,'docs'),masterKey:randomBytes(32),setupToken:'test-only-token',origins:[],registrationOpen:true,relayRequest:fixture,distPath:join(dir,'no-dist')};
 let service=createApp(options),server=service.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));let url=`http://127.0.0.1:${server.address().port}`;
 async function req(path,method='GET',body,cookie=''){const res=await fetch(url+'/api'+path,{method,headers:{'Content-Type':'application/json','X-Study-CSRF':'1',Cookie:cookie},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};}
 try {
  const a=await req('/setup','POST',{setupToken:'test-only-token',name:'测试用户',email:'qa@example.invalid',password:'test-password-only-123',consent:true});assert.equal(a.status,201);const cookie=a.cookie;
  assert.equal((await req('/diagnostics')).status,401);
  const noKey=await req('/diagnostics','POST',{question:'读取4字多久？',work:'4×200=800ns'},cookie);assert.equal(noKey.status,400);assert.equal(calls,0);
  assert.equal((await req('/ai/settings','PUT',{base_url:'https://example.com/v1',protocol:'chat',model:'test-fixture',api_key:'test-not-real-key'},cookie)).status,200);
  const book=await req('/knowledge','POST',{title:'存储时序测试教材',body:'低位交叉存储：多个存储体交错启动。存取周期与总线传输周期不同，同一存储体要等存取周期结束，首字在存取周期后传送。'},cookie);assert.equal(book.status,201);
  const created=await req('/diagnostics','POST',{question:'4体交叉读取4字，T=200ns，r=50ns，含末次传送多久？',work:'4×200=800ns',document_id:book.data.id},cookie);assert.equal(created.status,201,JSON.stringify(created.data));assert.equal(calls,2);assert.ok(created.data.sources.length);assert.equal(created.data.report.first_error,'4×200=800ns');assert.equal(created.data.report.experiment,'memory');
  const id=created.data.id;const attempt=await req(`/diagnostics/${id}/attempts`,'POST',{answer:'400ns'},cookie);assert.equal(attempt.status,201);assert.equal(attempt.data.feedback.assessment,'correct');assert.equal(calls,3);
  const b=await req('/register','POST',{name:'另一账号',email:'other@example.invalid',password:'test-password-only-123',consent:true});assert.equal(b.status,201);assert.deepEqual((await req('/diagnostics','GET',undefined,b.cookie)).data,[]);assert.equal((await req(`/diagnostics/${id}/attempts`,'POST',{answer:'350'},b.cookie)).status,404);assert.equal((await req(`/diagnostics/${id}`,'DELETE',{},b.cookie)).status,404);
  const missing=await req('/diagnostics','POST',{question:'其他题目',work:'4×200=800ns'},cookie);assert.equal(missing.status,201); // Existing book may still match; test separate empty owner instead.
  await req('/ai/settings','PUT',{base_url:'https://example.com/v1',protocol:'chat',model:'test-fixture',api_key:'test-not-real-key'},b.cookie);
  const empty=await req('/diagnostics','POST',{question:'其他题目',work:'4×200=800ns'},b.cookie);assert.equal(empty.status,201);assert.equal(empty.data.report.evidence_status,'missing');assert.deepEqual(empty.data.sources,[]);
  mode='bad-quote';const invalid=await req('/diagnostics','POST',{question:'原题',work:'4×200=800ns'},b.cookie);assert.equal(invalid.status,502);assert.equal((await req('/diagnostics','GET',undefined,b.cookie)).data.length,1);
  await new Promise(r=>server.close(r));await service.documents.stop();await service.vectors.stop();service.db.close();
  service=createApp(options);server=service.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));url=`http://127.0.0.1:${server.address().port}`;
  const records=(await req('/diagnostics','GET',undefined,cookie)).data;const kept=records.find(x=>x.id===id);assert.equal(kept.attempts.length,1);assert.equal(kept.attempts[0].answer,'400ns');assert.equal((await req(`/diagnostics/${id}`,'DELETE',{},cookie)).status,200);assert.ok(!(await req('/diagnostics','GET',undefined,cookie)).data.some(x=>x.id===id));
 }finally{await new Promise(r=>server.close(r));await service.documents.stop();await service.vectors.stop();service.db.close();rmSync(dir,{recursive:true,force:true});}
});
