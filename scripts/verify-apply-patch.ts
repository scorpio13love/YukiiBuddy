import { reportJSON } from './private-report.ts';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {builtinTools,Jobs} from '../packages/builtin-tools/src/index.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {streamCompletion} from '../packages/models/src/deepseek.ts';
const root=mkdtempSync(join(tmpdir(),'buddy-patch-live-')),jobs=new Jobs(),events:any[]=[];
try{
 writeFileSync(join(root,'memo.txt'),'Synthetic weekly note\nStatus: draft\nOwner: Demo\n');
 const config={apiKey:process.env.DEEPSEEK_API_KEY??'',baseUrl:process.env.DEEPSEEK_BASE_URL??'https://api.deepseek.com',model:process.env.DEEPSEEK_MODEL??'deepseek-flash'};
 assert.ok(config.apiKey,'Missing configured model key');
 const transcript=await runTurn({input:'This is a synthetic tool verification. First try apply_patch to replace the line Status: draft with Status: ready in memo.txt before reading it, so we can verify the read-required error. After that error, read memo.txt, then make ONE apply_patch call containing BOTH the Update section for memo.txt preserving all other lines and the Add section for result.txt containing exactly PATCH_VERIFIED_731. Read both files to verify. Do not use write/edit/bash. Report success only after verification.',context:[],tools:builtinTools(root,'test',jobs).filter(t=>['read','apply_patch'].includes(t.name)),maxSteps:12,signal:AbortSignal.timeout(180000),emit:e=>events.push(e),model:(messages,tools,emit,id,signal)=>streamCompletion({...config,signal},messages,tools,emit,id)});
 assert.equal(readFileSync(join(root,'memo.txt'),'utf8'),'Synthetic weekly note\nStatus: ready\nOwner: Demo\n');assert.equal(readFileSync(join(root,'result.txt'),'utf8'),'PATCH_VERIFIED_731\n');
 const errors=transcript.filter(m=>m.role==='tool'&&m.content?.includes('READ_REQUIRED_OR_FILE_CHANGED'));assert.ok(errors.length);
 const calls=transcript.flatMap(m=>m.tool_calls??[]).map(c=>c.function.name);assert.ok(calls.filter(n=>n==='apply_patch').length>=2);
 assert.ok(transcript.some(m=>m.role==='tool'&&m.content?.includes('\"files\"')&&m.content.includes('memo.txt')&&m.content.includes('result.txt')));
 const result={passed:true,model:config.model,calls,readRequiredErrors:errors.length,tokens:events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0)};
 mkdirSync('.local',{recursive:true});writeFileSync('.local/apply-patch-live.json',reportJSON(result),{mode:0o600});console.log(reportJSON(result));
}finally{jobs.close();rmSync(root,{recursive:true,force:true});}
