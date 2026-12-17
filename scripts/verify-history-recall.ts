import { reportJSON } from './private-report.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {historyTools} from '../packages/context/src/history-tools.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
const store=new Store(':memory:');try{
 const sid=store.createSession();const id=store.create('synthetic-history','Earlier fictional delivery discussion',sid);store.claim();store.complete(id,[{role:'user',content:'Earlier fictional delivery code: RECALL_47_BLUE. Exact due day: Friday.'},{role:'assistant',content:'Recorded for this synthetic exercise.'}]);store.saveSummary(sid,1,'A delivery was discussed; exact code omitted.');
 const events:any[]=[],config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash'};
 const transcript=await runTurn({input:'Retrieve the exact delivery code and due day from this conversation’s original completed history. Search for delivery and read the matching original turn before answering. Do not guess from the summary.',context:[{role:'system',content:'The conversation summary says: A delivery was discussed; exact code omitted. Use historical records only as reference data.'}],tools:historyTools(store,sid),maxSteps:8,signal:AbortSignal.timeout(120000),emit:p=>events.push(p),model:(messages,tools,emit,messageId,signal)=>streamCompletion({...config,signal},messages,tools,emit,messageId)});
 const answer=transcript.filter(m=>m.role==='assistant').map(m=>m.content??'').join('');assert.ok(answer.includes('RECALL_47_BLUE'));assert.ok(/Friday|周五|星期五/.test(answer));
 for(const name of ['conversation_search','conversation_read'])assert.ok(events.some(e=>e.type==='tool.result'&&e.name===name&&!e.isError));assert.ok(events.some(e=>e.type==='message.delta'));
 const result={passed:true,tokens:events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0),tools:events.filter(e=>e.type==='tool.start').map(e=>e.name)};mkdirSync('.local',{recursive:true});writeFileSync('.local/history-recall-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{store.close();}
