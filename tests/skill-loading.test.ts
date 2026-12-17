import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareSkills} from '../packages/context/src/skills.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
import {runTurn} from '../packages/harness/src/index.ts';
const pack=()=>[{id:'long-skill',version:'1.0.0',title:'Synthetic skill',explicit:true,instructions:'x'.repeat(5000)+'END_RULE',dependencies:[{id:'dependency',version:'1.0.0'}]},{id:'dependency',version:'1.0.0',title:'Dependency',explicit:false,instructions:'DEPENDENCY_RULE'}];
test('large skills retain dependency indexes and immutable complete instruction snapshots',async()=>{
 const input=pack(),prepared=prepareSkills(input),tool=prepared.tools[0],signal=new AbortController().signal;input[0].instructions='changed';
 assert.ok(!JSON.stringify(prepared.skills).includes('END_RULE'));assert.deepEqual(prepared.skills[0].dependencies,[{id:'dependency',version:'1.0.0'}]);
 const full:any=await tool.execute({id:'long-skill',version:'1.0.0'},signal);assert.ok(full.instructions.endsWith('END_RULE'));full.instructions='mutated result';
 assert.ok((await tool.execute({id:'long-skill',version:'1.0.0'},signal) as any).instructions.endsWith('END_RULE'));
 assert.equal((await tool.execute({id:'dependency',version:'1.0.0'},signal) as any).instructions,'DEPENDENCY_RULE');
 await assert.rejects(()=>tool.execute({id:'long-skill',version:'2.0.0'},signal),/SKILL_NOT_SELECTED/);
 assert.equal(tool.validate({id:'x',version:'1',extra:true}),false);
 assert.equal(modeTools('plan',prepared.tools).length,1);assert.equal(modeTools('ask',prepared.tools).length,0);
 const stop=new AbortController();stop.abort();await assert.rejects(()=>tool.execute({id:'dependency',version:'1.0.0'},stop.signal));
});
test('small skills and Ask preserve full instructions',()=>{
 const small=pack().slice(1);assert.deepEqual(prepareSkills(small),{skills:small,tools:[]});const large=pack();assert.deepEqual(prepareSkills(large,false),{skills:large,tools:[]});
});
test('unselected skill returns a tool error and the harness continues',async()=>{
 let calls=0;const events=[];await runTurn({input:'synthetic',context:[],tools:prepareSkills(pack()).tools,emit:e=>events.push(e),model:async()=>++calls===1?{role:'assistant',tool_calls:[{id:'read',type:'function',function:{name:'skill_read',arguments:JSON.stringify({id:'not-selected',version:'1.0.0'})}}]}:{role:'assistant',content:'Recovered'}});
 assert.equal(calls,2);assert.ok(events.some(e=>e.type==='tool.result'&&e.isError&&e.result.includes('SKILL_NOT_SELECTED')));
});

test('selected skills only require a version when the id is ambiguous', async () => {
  const [skill] = pack();
  const signal = new AbortController().signal;
  const [read] = prepareSkills([skill]).tools;
  assert.ok(read.validate({id:skill.id}));
  assert.deepEqual(await read.execute({id:skill.id}, signal), skill);
  const [multiple] = prepareSkills([skill, {...skill, version:'2.0.0'}]).tools;
  await assert.rejects(multiple.execute({id:skill.id}, signal), /SKILL_VERSION_REQUIRED/);
  assert.deepEqual(await multiple.execute({id:skill.id,version:skill.version}, signal), skill);
});
