import { reportJSON } from './private-report.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {prepareSkills} from '../packages/context/src/skills.ts';
import {assembleUserPrompt} from '../packages/context/src/user-prompt.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
const original=[{id:'synthetic-brief',version:'1.0.0',title:'Synthetic briefing',description:'Produce a short verification briefing.',explicit:true,dependencies:[{id:'synthetic-format',version:'1.0.0'}],instructions:'Use the dependency format.\n'+'Background guidance for synthetic work.\n'.repeat(130)+'\nInclude the exact result marker SKILL_LAZY_92.'},{id:'synthetic-format',version:'1.0.0',title:'Briefing format',explicit:false,instructions:'Start your final response with FORMAT_CHECK_OK. Keep the response brief.'}];
const prepared=prepareSkills(original),events:any[]=[];
const config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash'};
const input=assembleUserPrompt('Apply the selected synthetic briefing skill and its dependency. Read the exact instructions before responding. This is an isolated fictional test.',prepared.skills);
const transcript=await runTurn({input,context:[],tools:prepared.tools,maxSteps:8,signal:AbortSignal.timeout(120000),emit:p=>events.push(p),model:(messages,tools,emit,id,signal)=>streamCompletion({...config,signal},messages,tools,emit,id)});
const answer=transcript.filter(m=>m.role==='assistant').map(m=>m.content??'').join('');
for(const marker of ['SKILL_LAZY_92','FORMAT_CHECK_OK']){assert.ok(answer.includes(marker));assert.ok(!input.includes(marker));}
const read=transcript.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content!)).filter(r=>r.ok).map(r=>r.value.id);assert.ok(read.includes('synthetic-brief'));assert.ok(read.includes('synthetic-format'));assert.ok(events.some(e=>e.type==='message.delta'));
const result={passed:true,inputChars:input.length,fullInstructionsChars:original.reduce((n,s)=>n+s.instructions.length,0),tokens:events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0),read};
mkdirSync('.local',{recursive:true});writeFileSync('.local/skill-loading-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
