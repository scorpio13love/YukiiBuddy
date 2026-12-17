import { reportJSON } from './private-report.ts';
import assert from 'node:assert/strict';import {mkdirSync,writeFileSync} from 'node:fs';
import {Store} from '../packages/host/src/store.ts';import {buildContext} from '../packages/context/src/compact.ts';import {streamCompletion} from '../packages/models/src/deepseek.ts';
const store=new Store(':memory:'),sid=store.createSession();let tokens=0,calls=0;
try{
 for(let i=0;i<4;i++){const run=store.create('synthetic-summary-'+i,'test',sid);store.claim();store.complete(run,[{role:'user',content:'测试任务：准备周报，发送前需要确认。'},{role:'assistant',content:'虚构背景数据。'.repeat(i===0?6000:10)+'最终状态：周报尚未发送，仍需用户确认。'}]);}
 const context=await buildContext({store,sessionId:sid,sources:[],instructions:'',threshold:2000,emit:()=>{},summarize:async messages=>{calls++;const result=await streamCompletion({apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash',maxTokens:1500,signal:AbortSignal.timeout(90000)},messages,[],e=>{if(e.type==='model.usage')tokens+=e.totalTokens;},'summary');return result.content??'';}});
 const summary=store.summary(sid);assert.equal(summary?.throughTurn,2);assert.match(summary!.body,/未发送|尚未发送|没有发送/);assert.match(summary!.body,/确认/);assert.ok(store.history(sid)[0][1].content!.length>24000);
 const result={passed:true,calls,tokens,throughTurn:summary!.throughTurn,summary:summary!.body,retainedMessages:context.messages.length};mkdirSync('.local',{recursive:true});writeFileSync('.local/large-summary-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{store.close();}
