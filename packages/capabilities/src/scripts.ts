import {resultBlock} from './extensions.ts';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {isolatedNode,isolatedNodeAvailable} from '../../builtin-tools/src/isolated-node.ts';
import {ToolError,type Tool} from '../../harness/src/index.ts';
import {authorize} from '../../host/src/permissions.ts';
import type {Store} from '../../host/src/store.ts';
import type {Manifest} from './loader.ts';

// Only the installed module supplies code. Model input travels on stdin as data.
const driver=`
{
const chunks=[];
for await(const chunk of process.stdin)chunks.push(chunk);
const result=await run(JSON.parse(Buffer.concat(chunks).toString('utf8')));
process.stdout.write(JSON.stringify(result));
}
`;

export async function executeScript(source:string,input:string,signal:AbortSignal){
 signal.throwIfAborted();
 if(!isolatedNodeAvailable())throw new ToolError('SCRIPT_SANDBOX_UNAVAILABLE');
 const {options,cleanup}=isolatedNode(Buffer.from(source+'\n'+driver));
 try{
  const output=await new Promise<string>((resolve,reject)=>{
   const child=execFile(options.command,options.args,{
    cwd:options.cwd,env:options.env,encoding:'utf8',signal,killSignal:'SIGKILL',timeout:5000,maxBuffer:32768
   },(err,stdout)=>{
    if(!err)return resolve(stdout);
    reject(new ToolError(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'TOOL_OUTPUT_LIMIT':err.killed?'SCRIPT_TIMEOUT':'SCRIPT_FAILED'));
   });
   child.stdin?.on('error',()=>{}).end(JSON.stringify(input));
  });
  try{return JSON.parse(output);}catch{throw new ToolError('SCRIPT_INVALID_OUTPUT');}
 }finally{cleanup();}
}

export function scriptTools(store:Store,runId:string,manifests:Manifest[],active:string[]):Tool[]{
 const tools:Tool[]=[];
 for(const m of manifests){
  const key=m.id+'@'+m.version,script=m.script;
  if(!script||!active.includes(key))continue;
  const digest=createHash('sha256').update(JSON.stringify([key,script])).digest('hex').slice(0,20);
  const spec=m.extensions?.block;
  tools.push({
   renderBlock:spec?value=>resultBlock(spec,value):undefined,
   name:'script_'+digest,description:(m.title??m.id)+' · '+script.description,
   parameters:{type:'object',properties:{input:{type:'string',maxLength:8000}},required:['input'],additionalProperties:false},
   validate:v=>!!v&&typeof v==='object'&&Object.keys(v).length===1&&'input' in v&&typeof v.input==='string'&&v.input.length<=8000&&JSON.stringify(v).length<=12000,
   authorize:async(v,signal,call)=>{
    signal.throwIfAborted();store.assertRuntime();
    authorize(store,runId,call,'package:'+digest,'运行隔离脚本 · '+(m.title??m.id)+' '+m.version,v,true);
   },
   execute:(v,signal)=>executeScript(script.source,v.input,signal)
  });
 }
 return tools;
}
