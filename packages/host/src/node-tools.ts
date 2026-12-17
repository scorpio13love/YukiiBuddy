import {officeRoot} from '../../builtin-tools/src/office-python.ts';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {readTool,searchTools,type Files,type Jobs} from '../../builtin-tools/src/index.ts';
import {ToolError,type Tool} from '../../harness/src/index.ts';
import {createSheet,nodeOfficeTools} from './office.ts';

type Local={files:Files;guard:()=>void;jobs?:Jobs};

// The Runtime uses the same schemas as the node, without receiving a local path.
export function workspaceTools(grants:string[],local?:Local,active:string[]=[]):Tool[]{
  function access(){
    if(!local)throw new ToolError('NODE_UNAVAILABLE');
    local.guard();
    return local;
  }
  const read=readTool({read:path=>access().files.read(path)});
  const tools:Tool[]=[{...read,validate:(v:any)=>read.validate(v)&&!isAbsolute(v.path)
    && !v.path.split(/[\\/]/).some((part:string)=>part.startsWith('.'))
    && !v.path.includes(':')}];
  if(grants.includes('office-read')){
    tools.push(...nodeOfficeTools(local?.files,active,access,
      !local&&grants.includes('office-save')));
  }
  if(grants.includes('search')){
    // Filter before descending so private directories never enter search results.
    const search=searchTools({
      list:()=>access().files.list(name=>!name.startsWith('.')&&!/[:\\]/.test(name)),
      read:path=>access().files.read(path)
    });
    const [glob,grep]=search;
    // Bound wildcard complexity on the node's shared event loop.
    tools.push({...glob,validate:(v:any)=>glob.validate(v)&&v.pattern.length<=512
      &&(v.pattern.match(/\*+/g)?.length??0)<=4&&!v.pattern.includes('***')},grep);
  }
  if(grants.includes('create')){
    tools.push({
      name:'write',description:'Create a new UTF-8 .txt, .md, .csv or .tsv file in the node workspace. Filename only. Never overwrites.',
      parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false},
      validate:v=>!!v&&typeof v==='object'&&'path' in v&&typeof v.path==='string'
        &&/^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]{0,119}\.(txt|md|csv|tsv)$/i.test(v.path)
        &&'content' in v&&typeof v.content==='string'&&!v.content.includes('\0')&&Object.keys(v).length===2,
      async execute({path,content},signal){
        signal.throwIfAborted();
        const {files}=access();
        try{writeFileSync(files.path(path),content,{flag:'wx',mode:0o600});}
        catch(e){throw new ToolError((e as NodeJS.ErrnoException).code==='EEXIST'?'DESTINATION_EXISTS':'FILE_OR_PROCESS_ERROR');}
        return {path,revision:createHash('sha256').update(content).digest('hex')};
      }
    },createSheet(local?.files,()=>{},access));
  }
  if(grants.includes('bash'))tools.push({
    name:'bash',description:'Run foreground Bash inside the node workspace sandbox. The working directory is already the project. Use relative paths here for inputs and outputs. For temporary files use $TMPDIR or Python tempfile, not a hardcoded /tmp. No network, package installation or access to other directories. Maximum 25 seconds. Check status and exitCode. For Office files, use python3 with python-docx, python-pptx or openpyxl when available.',
    parameters:{type:'object',properties:{command:{type:'string'}},required:['command'],additionalProperties:false},
    validate:v=>!!v&&typeof v==='object'&&'command' in v&&typeof v.command==='string'
      &&v.command.length>0&&v.command.length<=16000&&Object.keys(v).length===1,
    defaultTimeoutMs:()=>25000,
    async execute({command},signal,context){
      const {jobs,files}=access();
      if(!jobs||!context)throw new ToolError('SANDBOX_UNAVAILABLE');
      try{
        const job=jobs.start(context.callId,files.root,command,signal,()=>{});
        await job.done;
        signal.throwIfAborted();
        access();
        const result=jobs.view(job);
        // Redact known host prefixes before any output reaches the Gateway or model.
        // 只处理已知路径，脚本输出仍可能包含工作区资料。
        if(officeRoot)result.output=result.output.replaceAll(officeRoot,'<office-runtime>');
        result.output=result.output.replaceAll(files.root,'.');
        if(result.exitCode!==0&&/Operation not permitted|Permission denied|\b(?:EPERM|EACCES)\b/i.test(result.output)){
          result.hint='Access denied. Check the failing operation and path. Use workspace-relative files and writable $TMPDIR or Python tempfile. Network and external writes are unavailable.';
        }
        if(result.outputPolicy)result.outputPolicy='Tail only. Earlier output is not retained on this node.';
        return result;
      }catch(e){
        throw new ToolError(e instanceof Error&&e.message==='SANDBOX_UNAVAILABLE'?'SANDBOX_UNAVAILABLE':'NODE_JOB_FAILED');
      }finally{
        // Remote jobs are foreground-only. No command or console history is needed for polling.
        const db=jobs.store.db;
        db.prepare('DELETE FROM shell_output WHERE job IN (SELECT id FROM shell_jobs WHERE session=?)').run(context.callId);
        db.prepare('DELETE FROM shell_jobs WHERE session=?').run(context.callId);
      }
    }
  });
  return tools;
}
