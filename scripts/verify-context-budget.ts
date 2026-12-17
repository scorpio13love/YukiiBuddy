import { reportJSON } from './private-report.ts';
import assert from 'node:assert/strict';import {mkdirSync,writeFileSync} from 'node:fs';
import {prepareContext} from '../packages/context/src/index.ts';import {runTurn,type Tool} from '../packages/harness/src/index.ts';import {streamCompletion} from '../packages/models/src/deepseek.ts';import type {ChatMessage} from '../packages/contracts/src/index.ts';
const events:any[]=[],budget={windowTokens:24000,outputTokens:1024,safetyTokens:2048};
const turns:ChatMessage[][]=[
 [{role:'user',content:'Synthetic history: prepare a weekly report but do not send without confirmation.'},{role:'assistant',content:'Synthetic context. '.repeat(5000)+' Final state: NEEDS_APPROVAL_701. The report still needs user approval.'}],
 [{role:'user',content:'Synthetic history: check whether the report was sent.'},{role:'assistant',content:'Synthetic context. '.repeat(5000)+' Final state: NOT_SENT_802. The report has not been sent.'}]
];
const original=JSON.stringify(turns),context=prepareContext(turns,[],'Historical excerpts may be incomplete. Never infer successful sending.',16000);assert.equal(context.excerptedTurns,2);
const tools:Tool[]=[{name:'office_status',description:'Read synthetic report status; this read-only fixture never sends anything.',parameters:{type:'object',properties:{},additionalProperties:false},validate:v=>!!v&&typeof v==='object'&&Object.keys(v).length===0,execute:async()=>({background:'Synthetic context. '.repeat(1600),finalStatus:'TOOL_PENDING_903. Still waiting for approval; nothing sent.'})}];
const config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash',maxTokens:budget.outputTokens};
const transcript=await runTurn({input:'Read office_status exactly once, then summarize the two recent historical final states and current tool finalStatus. Include all three exact verification codes. Do not claim the report was sent. These are synthetic test fixtures.',context:context.messages,tools,budget,maxSteps:5,signal:AbortSignal.timeout(120000),emit:e=>events.push(e),model:(messages,tools,emit,id,signal)=>streamCompletion({...config,signal},messages,tools,emit,id)});
const answer=transcript.at(-1)!.content??'';for(const code of ['NEEDS_APPROVAL_701','NOT_SENT_802','TOOL_PENDING_903'])assert.ok(answer.includes(code),code);
assert.equal(JSON.stringify(turns),original);assert.ok(transcript.find(m=>m.role==='tool')!.content!.length>24000);
const diagnostics=events.filter(e=>e.type==='context.budget');assert.ok(diagnostics.some(e=>e.shortenedToolResults===1));assert.ok(diagnostics.every(e=>e.inputTokens+e.outputTokens+e.safetyTokens<=e.windowTokens));
const usages=events.filter(e=>e.type==='model.usage');const result={passed:true,model:config.model,excerptedTurns:context.excerptedTurns,tokens:usages.reduce((n,e)=>n+e.totalTokens,0),requests:diagnostics.map((e,i)=>({...e,actualPromptTokens:usages[i]?.promptTokens})),answer};
mkdirSync('.local',{recursive:true});writeFileSync('.local/context-budget-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
