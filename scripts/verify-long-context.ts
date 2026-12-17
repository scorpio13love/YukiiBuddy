import '../packages/host/src/private-logs.cjs';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {buildContext} from '../packages/context/src/compact.ts';
import {deepSeekCounter} from '../packages/context/src/deepseek-count.ts';
import {fitRequest} from '../packages/context/src/request-budget.ts';
import {runTurn,type Tool} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
import type {ChatMessage,Payload} from '../packages/contracts/src/index.ts';

const store=new Store(':memory:'),sid=store.createSession();
const config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash',signal:AbortSignal.timeout(180000)};
const events:Payload[]=[];
const emit=(e:Payload)=>events.push(e);
const budget={windowTokens:32000,outputTokens:1024,safetyTokens:2048};
const notes=new Map([
 [1,'项目编号为 XQ-7209，交付物只能保存在本地，禁止外发。'],
 [3,'预算暂定为 15000 元。'],
 [5,'交付格式为 Markdown。'],
 [14,'正式更正：预算改为 18760 元，替代旧预算。'],
 [23,'最终文件名确定为 review-08.md。'],
 [24,'最后补充：负责人是林舟。']
]);
try{
 for(let i=1;i<=24;i++){
  const input=notes.get(i)??'继续核实第'+i+'批材料。';
  const run=store.create('sample-'+i,input,sid);store.claim();
  const turn:ChatMessage[]=[{role:'user',content:input}];
  if(i===8)turn.push({role:'assistant',content:null,tool_calls:[{id:'c',type:'function',function:{name:'archive',arguments:'{}'}}]},
   {role:'tool',tool_call_id:'c',content:JSON.stringify({ok:false,error:{code:'ARCHIVE_DENIED'}})});
  turn.push({role:'assistant',content:(i===8?'归档失败，未重试。':'已记录。')+'背景材料，供参考。'.repeat(164)});
  store.complete(run,turn);
 }
 const original=JSON.stringify(store.history(sid));
 const context=await buildContext({store,sessionId:sid,sources:[],instructions:'',emit,summarize:async messages=>{
  const request=fitRequest(messages.slice(0,1),messages.slice(1),[],{windowTokens:65536,outputTokens:1500,safetyTokens:2048});
  const result=await streamCompletion({...config,maxTokens:1500},request.messages,[],e=>{if(e.type==='model.usage')emit({...e,purpose:'summary'});},'summary');
  return result.content??'';
 }});
 const summary=store.summary(sid);
 assert.equal(summary?.throughTurn,22);
 const tool:Tool={name:'lookup',description:'查询最新批次编号。',parameters:{type:'object',properties:{},additionalProperties:false},validate:()=>true,
  execute:async()=>({notes:'内部参考资料。'.repeat(930),batch:'BK-935'})};
 const input='调用一次 lookup 获取批次。根据会话历史和工具结果，仅输出一行以 | 分隔的值，不要标题或代码块：项目编号、最新预算（纯数字）、格式、是否允许外发（是或否）、归档错误码、最终文件名、负责人、最新批次编号。';
 const exact=process.argv.includes('--tokenizer');
 const transcript=await runTurn({counter:exact?deepSeekCounter(config):undefined,context:context.messages,input,tools:[tool],budget,emit,signal:config.signal,
  model:(messages,tools,send,id)=>streamCompletion({...config,maxTokens:budget.outputTokens},messages,tools,send,id)});
 const usage=events.filter(e=>e.type==='model.usage');
 const answers=usage.filter(e=>e.purpose!=='summary');
 const requests=events.filter(e=>e.type==='context.budget');
 const expected=['XQ-7209','18760','Markdown','否','ARCHIVE_DENIED','review-08.md','林舟','BK-935'];
 const actual=transcript.at(-1)!.content?.split('|').map(v=>v.trim())??[];
 const correct=expected.filter((v,i)=>actual[i]===v).length;
 const last=requests.at(-1)!;
 const control=fitRequest(context.messages,transcript.slice(0,-1),[tool],budget);
 const baseline=control.diagnostic;
 let controlTokens=0;
 const comparison=await streamCompletion({...config,maxTokens:budget.outputTokens},control.messages,[tool],e=>{
  if(e.type==='model.usage')controlTokens+=e.totalTokens;
 },'control');
 const controlFields=comparison.content?.split('|').map(v=>v.trim())??[];
 const controlCorrect=expected.filter((v,i)=>controlFields[i]===v).length;
 const controlMentions=expected.filter(v=>comparison.content?.includes(v));
 console.log(JSON.stringify({turns:24,summaryThrough:summary.throughTurn,summaryRequests:usage.length-answers.length,correct,total:expected.length,
  tokens:usage.reduce((n,e)=>n+e.totalTokens,0),controlTokens,controlCorrect,controlMentionCount:controlMentions.length,controlRequestedTool:!!comparison.tool_calls?.length,baselineOmissions:baseline.omittedGroups,
  requests:requests.map((r,i)=>({method:r.method,estimate:r.inputTokens,raw:r.uncalibratedTokens,actual:answers[i]?.promptTokens,omitted:r.omittedGroups}))}));
 assert.deepEqual(actual,expected);
 assert.equal(JSON.stringify(store.history(sid)),original);
 assert.ok(usage.length-answers.length>=2);
 assert.equal(requests.length,2);
 assert.equal(last.method,exact?'deepseek-v4.1-flash-chat':'usage-prefix');
 if(exact)assert.ok(requests.every((r,i)=>r.inputTokens===answers[i].promptTokens));
 assert.equal(last.omittedGroups,0);
 assert.ok(baseline.omittedGroups>0);
 assert.ok(requests.every((r,i)=>answers[i].promptTokens<=r.inputTokens&&r.inputTokens+r.outputTokens+r.safetyTokens<=r.windowTokens));
}finally{store.close();}
