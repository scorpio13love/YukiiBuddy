import { reportJSON } from './private-report.ts';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {builtinTools,Jobs} from '../packages/builtin-tools/src/index.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
const root=mkdtempSync(join(tmpdir(),'buddy-read-live-')),jobs=new Jobs(),events:any[]=[];
try{
 writeFileSync(join(root,'brief.txt'),'Synthetic background.\n'.repeat(900)+'\nFinal verification code: PAGED_FILE_7931\n');
 const config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash'};
 const transcript=await runTurn({input:'Read brief.txt using the read tool and report its final verification code. Read sequential pages using nextOffset and expectedRevision; do not use bash or grep. This is synthetic test data.',context:[],tools:builtinTools(root,'test',jobs).filter(t=>t.name==='read'),maxSteps:8,signal:AbortSignal.timeout(120000),emit:e=>events.push(e),model:(messages,tools,emit,id,signal)=>streamCompletion({...config,signal},messages,tools,emit,id)});
 const calls=transcript.flatMap(m=>m.tool_calls??[]).filter(c=>c.function.name==='read').map(c=>JSON.parse(c.function.arguments));
 assert.ok(calls.some(c=>c.offset>=16000&&typeof c.expectedRevision==='string'));
 assert.ok(transcript.some(m=>m.role==='assistant'&&m.content?.includes('PAGED_FILE_7931')));
 const result={passed:true,calls,tokens:events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0)};
 mkdirSync('.local',{recursive:true});writeFileSync('.local/file-pagination-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{jobs.close();rmSync(root,{recursive:true,force:true});}
