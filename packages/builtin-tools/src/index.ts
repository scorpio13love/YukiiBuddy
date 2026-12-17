import {setImmediate as yieldToIO} from 'node:timers/promises';
import { officeRoot } from './office-python.ts';
import {textPage,searchPage,excerpt} from './pages.ts';
import {applyBatch} from './patch-files.ts';
import {mkdirSync,realpathSync,lstatSync,readdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,rmdirSync,statSync} from 'node:fs';
import {resolve,dirname,join,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {ToolError,type Tool} from '../../harness/src/index.ts';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export function workspace(dbPath:string,sid:string){
 if(!/^[a-f0-9-]{36}$/.test(sid))throw Error('INVALID_SESSION');
 const root=resolve(dirname(dbPath),'workspaces',sid);mkdirSync(root,{recursive:true});return realpathSync(root);
}
export class Files {
 root:string;
 constructor(root:string){mkdirSync(root,{recursive:true});this.root=realpathSync(root);}
 path(p:string){
  if(typeof p!=='string'||!p||p.includes('\0'))throw Error('INVALID_PATH');
  const target=resolve(this.root,p),rel=relative(this.root,target);
  if(rel==='..'||rel.startsWith('..'+sep)||rel.startsWith(sep))throw Error('PATH_OUTSIDE_WORKSPACE');
  let current=this.root;
  for(const part of rel.split(sep).filter(Boolean)){current=join(current,part);try{if(lstatSync(current).isSymbolicLink())throw Error('SYMLINK_NOT_ALLOWED');}catch(e){if(e.code!=='ENOENT')throw e;}}
  return target;
 }
 read(p:string){const target=this.path(p);if(!statSync(target).isFile()||statSync(target).size>1024*1024)throw Error('FILE_TOO_LARGE_OR_NOT_TEXT');const body=readFileSync(target,'utf8');if(body.includes('\0'))throw Error('BINARY_FILE');return {path:p,body,revision:hash(body)};}
 list(visible?:(name:string)=>boolean){
  const entries:{path:string;size:number}[]=[];
  let visited=0;
  const walk=(dir:string,depth:number)=>{
   if(depth>12)return;
   for(const item of readdirSync(dir,{withFileTypes:true})){
    if(++visited>3000)return;
    if(item.isSymbolicLink()||(visible&&!visible(item.name)))continue;
    const path=join(dir,item.name);
    if(item.isDirectory())walk(path,depth+1);
    else if(item.isFile())entries.push({path:relative(this.root,path),size:statSync(path).size});
    if(entries.length>=500)return;
   }
  };
  walk(this.root,0);
  return {root:this.root,entries,limited:visited>3000||entries.length>=500};
 }
}
export {Jobs} from './jobs.ts';
import {Jobs} from './jobs.ts';
const tool=(name:string,description:string,properties:Record<string,unknown>,required:string[],execute:Tool['execute']):Tool=>({name,description,parameters:{type:'object',properties,required,additionalProperties:false},validate:(v:any)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>k in properties)&&required.every(k=>k in v)&&Object.entries(v).every(([k,value])=>typeof value===(properties[k] as any).type),execute:async(v,signal,context)=>{try{return await execute(v,signal,context);}catch(e){const code=e instanceof Error?e.message:'';const safe=['DUPLICATE_PATCH_PATH','PATCH_ROLLBACK_INCOMPLETE','INVALID_PATCH','PATCH_CONTEXT_NOT_UNIQUE','PATCH_MIXED_NEWLINES','INVALID_READ_RANGE','FILE_VERSION_CHANGED','INVALID_PATH','PATH_OUTSIDE_WORKSPACE','SYMLINK_NOT_ALLOWED','FILE_TOO_LARGE_OR_NOT_TEXT','BINARY_FILE','READ_REQUIRED_OR_FILE_CHANGED','FILE_TOO_LARGE','MATCH_NOT_UNIQUE','DESTINATION_EXISTS','ROOT_PROTECTED','EMPTY_QUERY','INVALID_COMMAND','JOB_NOT_FOUND','JOB_LIMIT','SANDBOX_UNAVAILABLE','JOB_REQUEST_CONFLICT','JOB_STORE_IN_WORKSPACE'];throw new ToolError(safe.includes(code)?code:['ENOENT','EEXIST','ENOTEMPTY','EISDIR','EACCES','ENOTDIR'].includes(e.code)?e.code:'FILE_OR_PROCESS_ERROR');}}});
export function readTool(fs?:Pick<Files,'read'>,observed?:Map<string,string>){
 const field={type:'string'};
 return tool('read','First choice for named UTF-8 files (including CSV). Pass the filename or relative path directly, without listing first. Read before editing. UTF-16 offset/limit (default/max limit 16000). Continue with nextOffset and first revision as expectedRevision.',{path:field,offset:{type:'number'},limit:{type:'number'},expectedRevision:field},['path'],async(v)=>{
  const offset=v.offset??0,limit=v.limit??16000;
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>16000)throw Error('INVALID_READ_RANGE');
  if(!fs)throw Error('FILE_OR_PROCESS_ERROR');
  const r=fs.read(v.path);
  if(v.expectedRevision!==undefined&&v.expectedRevision!==r.revision)throw Error('FILE_VERSION_CHANGED');
  if(offset>r.body.length)throw Error('INVALID_READ_RANGE');
  observed?.set(v.path,r.revision);return textPage(r,offset,limit);
 });
}
export function searchTools(fs:Pick<Files,'list'|'read'>):Tool[]{
 const field={type:'string'};
 return [
 tool('glob','Discover unknown paths or list requested files. Never preflight a named file: try read first. **/* includes root; * and ? stay in one directory. Continue with last nextOffset as offset.',{pattern:field,offset:{type:'number'}},['pattern'],async(v,signal)=>{
  signal.throwIfAborted();
  // A globstar directory can match zero levels. 根目录文件也要命中 **/*.md。
  const pattern = v.pattern.replace(/^\.\//, '').split('/').map((part, index, parts) => {
    if (part === '**' && index < parts.length - 1) return '(?:[^/]+/)*';
    const segment = part.replace(/[.+^$\x7b\x7d()|[\]\\]/g, '\\$&')
      .replace(/\*\*|\*|\?/g, token => token === '**' ? '.*' : token === '*' ? '[^/]*' : '[^/]');
    return segment + (index < parts.length - 1 ? '/' : '');
  }).join('');
  const match = new RegExp('^' + pattern + '$');
  return searchPage(fs.list().entries.filter(e=>match.test(e.path)),v.offset??0,100);
 }),
 tool('grep','Search literal text. Returns numbered lines with excerpts. If the final item has nextOffset, pass it as offset to continue.',{query:field,offset:{type:'number'}},['query'],async(v,signal)=>{
  if(!v.query)throw Error('EMPTY_QUERY');
  async function* hits(){
   // Let a remote cancel or disconnect interrupt a multi-file scan.
   let count=0;
   for(const e of fs.list().entries){
    if(++count%8===0)await yieldToIO();
    signal.throwIfAborted();
    let body:string;
    try{body=fs.read(e.path).body;}catch{continue;}
    for(const [i,line] of body.split('\n').entries()){
     const hit=excerpt(line,v.query);
     if(hit)yield {path:e.path,line:i+1,...hit};
    }
   }
  }
  return searchPage(hits(),v.offset??0,50);
 }),
 ];
}
export function builtinTools(root:string,session:string,jobs:Jobs,changed:()=>void=()=>{},runId?:string,observed=new Map<string,string>()):Tool[]{
 const fs=new Files(root);
 const field={type:'string'};
 const revision=(p:string)=>{const r=fs.read(p);if(observed.get(p)!==r.revision)throw Error('READ_REQUIRED_OR_FILE_CHANGED');return r;};
 const result=(p:string,body:string)=>{if(Buffer.byteLength(body)>1024*1024)throw Error('FILE_TOO_LARGE');writeFileSync(fs.path(p),body);observed.set(p,hash(body));changed();return {path:p,revision:hash(body)};};
 return [
 readTool(fs,observed),
 tool('write','Create a new UTF-8 file. Existing files require read first in this turn. Parent directory must exist.',{path:field,content:field},['path','content'],async(v)=>{const p=fs.path(v.path);try{lstatSync(p);revision(v.path);}catch(e){if(e.code!=='ENOENT')throw e;}return result(v.path,v.content);}),
 tool('edit','Replace one unique literal match. Read the file first; stale edits fail.',{path:field,old:field,replacement:field},['path','old','replacement'],async(v)=>{const r=revision(v.path);if(!v.old||r.body.split(v.old).length!==2)throw Error('MATCH_NOT_UNIQUE');return result(v.path,r.body.replace(v.old,()=>v.replacement));}),
 tool('apply_patch','Apply a UTF-8 patch inside this session workspace. Required syntax: *** Begin Patch, then *** Add File: relative/path (every content line starts +), OR *** Update File: relative/path (each hunk starts exactly @@; context lines start space, removals -, additions +), OR *** Delete File: relative/path, then *** End Patch. Repeat file sections for up to 32 distinct files in one Begin/End envelope, no Move or EOF markers. Read existing files first in this turn. Update hunks must match uniquely in forward order; stale versions and ambiguous context fail without writing. Parent directory must already exist. Add creates a newline-terminated file; Update preserves newline style and final newline.',{patch:field},['patch'],async(v,signal)=>{
  const files=applyBatch(fs,v.patch,revision,signal).map(({path,action,body})=>{
   if(action==='delete'){observed.delete(path);return {path,action};}
   const revision=hash(body);
   observed.set(path,revision);
   return {path,action,revision};
  });
  changed();
  return files.length===1?files[0]:{files};
 }),
 tool('mkdir','Create a directory and missing parents inside the workspace.',{path:field},['path'],async(v)=>{mkdirSync(fs.path(v.path),{recursive:true});changed();return {path:v.path};}),
 tool('move','Move a regular file to an unused path. Read source first. Never overwrites.',{path:field,destination:field},['path','destination'],async(v)=>{revision(v.path);const dest=fs.path(v.destination);try{lstatSync(dest);throw Error('DESTINATION_EXISTS');}catch(e){if(e.code!=='ENOENT')throw e;}renameSync(fs.path(v.path),dest);changed();return {path:v.destination};}),
 tool('delete','Delete one previously read file or an empty directory. No recursive deletion.',{path:field},['path'],async(v)=>{const p=fs.path(v.path);if(p===fs.root)throw Error('ROOT_PROTECTED');if(lstatSync(p).isDirectory())rmdirSync(p);else{revision(v.path);unlinkSync(p);}changed();return {deleted:v.path};}),
 ...searchTools(fs),
 tool('bash',[
  'Sandboxed Bash, workspace-relative paths only, no network or Host secrets. 120s limit. Check exitCode. For running jobs poll job_output by id.',
  officeRoot ? 'macOS Bash. python3 includes python-pptx, python-docx, openpyxl, Pillow and XlsxWriter. Local scripts and workspace-relative files supported. No package installation needed.' :
  process.platform==='darwin'
   ? 'macOS /bin/bash, BSD utilities, PATH=/usr/bin:/bin:/usr/sbin:/sbin. Prefer portable awk and sort for simple tables. Python may be a stub. TMPDIR is the workspace. LC_COLLATE=C for exact comparisons.'
   : 'Linux workspace at /workspace. Python may be absent.',
  'Use write for reusable scripts, run with bash. For simple delimited data, POSIX awk works without Python. Include the final record even if no trailing newline.',
 ].join(' '),{command:field,background:{type:'boolean'}},['command'],async(v,signal,context)=>{if(!v.command||v.command.length>16000)throw Error('INVALID_COMMAND');const j=jobs.start(session,root,v.command,signal,changed,runId&&context?runId+':'+context.callId:undefined);if(!v.background)await Promise.race([j.done,new Promise(r=>setTimeout(r,1500))]);return jobs.view(j);}),
 tool('job_list','List background commands for this session.',{},[],async()=>jobs.list(session)),
 tool('job_output','Read durable session job output and status. Optional after=0 starts paginated full output; pass nextAfter for the next page.',{id:field,after:{type:'number'}},['id'],async(v)=>{if(v.after!==undefined){if(!Number.isSafeInteger(v.after)||v.after<0)throw Error('INVALID_PATH');return jobs.output(session,v.id,v.after);}return jobs.view(jobs.get(session,v.id));}),
 tool('job_kill','Stop a session job and its process group.',{id:field},['id'],async(v)=>{const j=jobs.get(session,v.id);j.stop();await j.done;return jobs.view(j);})
 ];
}
