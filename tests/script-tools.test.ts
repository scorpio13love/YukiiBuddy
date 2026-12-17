import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {parseManifest} from '../packages/capabilities/src/loader.ts';
import {executeScript,scriptTools} from '../packages/capabilities/src/scripts.ts';
import {isolatedNodeAvailable} from '../packages/builtin-tools/src/isolated-node.ts';
import {modeTools} from '../packages/harness/src/modes.ts';

const script={description:'echo',source:'function run(input){return input}'};
const skill=parseManifest({id:'echo',kind:'skill',version:'1.0.0',script});
test('scripts require explicit selection, fixed source and default mode',()=>{
 for(const bad of [{kind:'bundle'},{script:{...script,path:'entry.js'}},{script:{...script,source:'中'.repeat(3000)}}])
  assert.throws(()=>parseManifest({...skill,...bad}),/INVALID_SCRIPT/);
 const tools=(m=skill,active=['echo@1.0.0'])=>scriptTools({} as any,'run',[m],active);
 assert.deepEqual(tools(skill,[]),[]);
 const [tool]=tools();
 assert.ok(tool.validate({input:'a'}));
 assert.ok(!tool.validate({input:'a',source:'other'}));
 assert.ok(!JSON.stringify(tool).includes(script.source));
 assert.notEqual(tool.name,tools({...skill,script:{...script,source:script.source+' '}})[0].name);
 for(const mode of ['ask','plan'] as const)assert.deepEqual(modeTools(mode,[tool]),[]);
});

const sandbox={skip:!isolatedNodeAvailable()};
test('script input stays data and host files and environment are inaccessible',sandbox,async()=>{
 const signal=new AbortController().signal;
 const input='中文\n${process.exit()}';
 assert.equal(await executeScript(script.source,input,signal),input);
 const probe=`import {readFileSync} from 'node:fs';
 function run(path){
  try{readFileSync(path);return 'read'}catch(e){return [e.code,!!process.env.YUKII_TEST_SENTINEL]}
 }`;
 process.env.YUKII_TEST_SENTINEL='synthetic';
 try{assert.deepEqual(await executeScript(probe,resolve('package.json'),signal),['EPERM',false]);}
 finally{delete process.env.YUKII_TEST_SENTINEL;}
});
test('script failures and oversized output return bounded errors',sandbox,async()=>{
 const signal=new AbortController().signal;
 await assert.rejects(executeScript('function run(){throw Error("private")}','',signal),/SCRIPT_FAILED/);
 await assert.rejects(executeScript('function run(){return "a".repeat(40000)}','',signal),/TOOL_OUTPUT_LIMIT/);
 const controller=new AbortController();
 const pending=executeScript('function run(){while(true){}}','',controller.signal);
 controller.abort();
 await assert.rejects(pending);
});
